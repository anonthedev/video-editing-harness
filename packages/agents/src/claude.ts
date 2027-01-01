import { writeFile } from "node:fs/promises";
import path from "node:path";
import { ensureWorkspaceLayout, workspacePaths } from "@shilp/core";
import { buildStandardMcpConfigJson } from "./mcp-config.js";
import { spawnAgentProcess, truncateTrace } from "./spawn.js";
import {
  buildAgentEditPrompt,
  SHILP_MCP_TOOL_NAMES,
  type AgentAdapter,
  type AgentTraceEvent,
  type AgentUsage,
  type RunEditInput,
  type RunEditResult,
} from "./types.js";
import { findExecutableOnPath, findFirstExecutableOnPath } from "./which.js";

const CLAUDE_ALLOWED_TOOLS = SHILP_MCP_TOOL_NAMES.map(
  (tool) => `mcp__shilp__${tool}`,
).join(",");

export interface ParsedStreamJsonLine {
  events: AgentTraceEvent[];
  threadId?: string;
  model?: string;
  usage?: AgentUsage;
  assistantText?: string;
  finalResult?: string;
  isErrorResult?: boolean;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function parseUsageObject(raw: unknown): AgentUsage | undefined {
  const rec = asRecord(raw);
  if (!rec) {
    return undefined;
  }
  const inputTokens =
    typeof rec.input_tokens === "number" ? rec.input_tokens : undefined;
  const cachedInputTokens =
    typeof rec.cache_read_input_tokens === "number"
      ? rec.cache_read_input_tokens
      : typeof rec.cached_input_tokens === "number"
        ? rec.cached_input_tokens
        : undefined;
  const outputTokens =
    typeof rec.output_tokens === "number" ? rec.output_tokens : undefined;
  const reasoningOutputTokens =
    typeof rec.reasoning_output_tokens === "number"
      ? rec.reasoning_output_tokens
      : typeof rec.thinking_tokens === "number"
        ? rec.thinking_tokens
        : undefined;

  if (
    inputTokens === undefined &&
    cachedInputTokens === undefined &&
    outputTokens === undefined &&
    reasoningOutputTokens === undefined
  ) {
    return undefined;
  }
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(reasoningOutputTokens !== undefined ? { reasoningOutputTokens } : {}),
  };
}

/**
 * Parses one NDJSON line emitted by Claude Code (`--output-format stream-json --verbose`)
 * or Amp (`--stream-json`), which share the same `system` / `assistant` / `user` / `result`
 * event schema.
 */
export function parseClaudeJsonLine(
  line: string,
  toolNamesById?: Map<string, string>,
): ParsedStreamJsonLine {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.startsWith("{")) {
    return { events: [] };
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return { events: [] };
  }

  const now = new Date().toISOString();
  const type = String(parsed.type ?? "");
  const events: AgentTraceEvent[] = [];
  let threadId =
    typeof parsed.session_id === "string" && parsed.session_id.trim()
      ? parsed.session_id.trim()
      : undefined;
  let model =
    typeof parsed.model === "string" && parsed.model.trim()
      ? parsed.model.trim()
      : undefined;
  let usage: AgentUsage | undefined;
  let assistantText: string | undefined;
  let finalResult: string | undefined;
  let isErrorResult = false;

  if (type === "system") {
    const subtype = String(parsed.subtype ?? "");
    if (subtype === "init" || threadId) {
      events.push({
        timestamp: now,
        kind: "thread",
        summary: `session started${threadId ? ` (${threadId})` : ""}`,
        raw: parsed,
      });
    }
    const mcpErrors = Array.isArray(parsed.mcp_server_errors)
      ? parsed.mcp_server_errors
      : [];
    for (const err of mcpErrors) {
      events.push({
        timestamp: now,
        kind: "warning",
        summary: `mcp warning: ${truncateTrace(typeof err === "string" ? err : JSON.stringify(err), 160)}`,
        raw: parsed,
      });
    }
  } else if (type === "assistant") {
    const msg = asRecord(parsed.message);
    if (typeof msg?.model === "string" && msg.model.trim()) {
      model = msg.model.trim();
    }
    const msgUsage = parseUsageObject(msg?.usage);
    if (msgUsage) {
      usage = msgUsage;
    }
    const blocks = Array.isArray(msg?.content) ? msg.content : [];
    const textParts: string[] = [];

    for (const rawBlock of blocks) {
      const block = asRecord(rawBlock);
      if (!block) {
        continue;
      }
      const blockType = String(block.type ?? "");
      if (blockType === "thinking" && typeof block.thinking === "string" && block.thinking.trim()) {
        events.push({
          timestamp: now,
          kind: "reasoning",
          summary: `reasoning: ${truncateTrace(block.thinking, 180)}`,
          raw: parsed,
        });
      } else if (blockType === "tool_use") {
        const name = String(block.name ?? "tool");
        const id = typeof block.id === "string" ? block.id : undefined;
        if (id && toolNamesById) {
          toolNamesById.set(id, name);
        }
        const argPreview =
          block.input !== undefined
            ? truncateTrace(JSON.stringify(block.input), 120)
            : "";
        events.push({
          timestamp: now,
          kind: "tool_start",
          summary: `tool -> ${name}(${argPreview})`,
          raw: parsed,
        });
      } else if (blockType === "text" && typeof block.text === "string" && block.text.trim()) {
        textParts.push(block.text);
        events.push({
          timestamp: now,
          kind: "message",
          summary: `message: ${truncateTrace(block.text, 180)}`,
          raw: parsed,
        });
      }
    }

    if (textParts.length > 0) {
      assistantText = textParts.join("\n");
    }
  } else if (type === "user") {
    const msg = asRecord(parsed.message);
    const blocks = Array.isArray(msg?.content) ? msg.content : [];
    for (const rawBlock of blocks) {
      const block = asRecord(rawBlock);
      if (!block) {
        continue;
      }
      if (block.type === "tool_result") {
        const toolUseId =
          typeof block.tool_use_id === "string" ? block.tool_use_id : undefined;
        const toolName =
          (toolUseId && toolNamesById?.get(toolUseId)) || "tool";
        const status = block.is_error ? "error" : "completed";
        events.push({
          timestamp: now,
          kind: "tool_end",
          summary: `tool <- ${toolName} [${status}]`,
          raw: parsed,
        });
      }
    }
  } else if (type === "result") {
    isErrorResult = Boolean(parsed.is_error);
    if (typeof parsed.result === "string") {
      finalResult = parsed.result;
    }
    const resUsage = parseUsageObject(parsed.usage) ?? parseUsageObject(parsed);
    if (resUsage) {
      usage = resUsage;
      events.push({
        timestamp: now,
        kind: "usage",
        summary: `usage: in=${resUsage.inputTokens ?? 0} (cached=${resUsage.cachedInputTokens ?? 0}) out=${resUsage.outputTokens ?? 0} reasoning=${resUsage.reasoningOutputTokens ?? 0}`,
        raw: parsed,
      });
    }
    if (isErrorResult && finalResult) {
      events.push({
        timestamp: now,
        kind: "warning",
        summary: `error: ${truncateTrace(finalResult, 200)}`,
        raw: parsed,
      });
    }
  } else if (type === "error") {
    const msg =
      typeof parsed.message === "string"
        ? parsed.message
        : JSON.stringify(parsed);
    events.push({
      timestamp: now,
      kind: "warning",
      summary: `error: ${truncateTrace(msg, 200)}`,
      raw: parsed,
    });
  }

  return {
    events,
    threadId,
    model,
    usage,
    assistantText,
    finalResult,
    isErrorResult,
  };
}

export class ClaudeAdapter implements AgentAdapter {
  readonly name = "claude" as const;
  readonly displayName = "Claude Code";
  readonly binary = "claude";
  readonly binaries = ["claude"] as const;
  readonly transport = "cli" as const;
  readonly aliases = ["claude-code"] as const;
  readonly authHint = "Run `claude` in your terminal to sign in first.";

  resolveBinary(
    pathEnv?: string,
  ): { binary: string; resolvedPath: string } | null {
    return findFirstExecutableOnPath(this.binaries, pathEnv);
  }

  isAvailable(pathEnv?: string): boolean {
    return findExecutableOnPath(this.binary, pathEnv) !== null;
  }

  buildArgs(input: RunEditInput, mcpConfigPath: string, prompt: string): string[] {
    const args = [
      "-p",
      prompt,
      "--mcp-config",
      mcpConfigPath,
      "--allowedTools",
      CLAUDE_ALLOWED_TOOLS,
      "--output-format",
      "stream-json",
      "--verbose",
    ];
    if (input.model) {
      args.push("--model", input.model);
    }
    if (input.resumeSessionId) {
      args.push("--resume", input.resumeSessionId);
    }
    return args;
  }

  async runEdit(input: RunEditInput): Promise<RunEditResult> {
    const found = this.resolveBinary(input.pathEnv);
    if (!found) {
      throw new Error(`Agent CLI \`${this.name}\` is not available on PATH.`);
    }

    await ensureWorkspaceLayout(input.workspaceDir);
    const paths = workspacePaths(input.workspaceDir);
    const mcpConfigPath = path.join(paths.cacheDir, "claude-mcp-config.json");
    const tracePath = path.join(paths.cacheDir, "claude-trace.jsonl");

    await writeFile(
      mcpConfigPath,
      buildStandardMcpConfigJson(input.mcpServerCommand, input.mcpServerArgs),
      "utf8",
    );

    const prompt = buildAgentEditPrompt({
      ...input,
      isNativeResume: Boolean(input.resumeSessionId),
    });
    const args = this.buildArgs(input, mcpConfigPath, prompt);
    const resolvedModelLabel = input.model ?? "claude default";

    const traces: AgentTraceEvent[] = [];
    const emit = (event: AgentTraceEvent): void => {
      traces.push(event);
      input.onTrace?.(event);
    };

    emit({
      timestamp: new Date().toISOString(),
      kind: "meta",
      summary: `starting claude (model=${resolvedModelLabel}, workspace=${input.workspaceDir})`,
    });

    if (input.signal?.aborted) {
      emit({
        timestamp: new Date().toISOString(),
        kind: "warning",
        summary: "Agent run stopped by user.",
      });
      return {
        agent: this.name,
        model: resolvedModelLabel,
        tracePath,
        traces,
        exitCode: 130,
        aborted: true,
        finalMessage: "Agent run stopped.",
        stdout: "",
        stderr: "",
      };
    }

    let threadId: string | undefined;
    let detectedModel: string | undefined;
    let usage: AgentUsage | undefined;
    let finalResult: string | undefined;
    const assistantParts: string[] = [];
    const rawTraceLines: string[] = [];
    const toolNamesById = new Map<string, string>();

    const { exitCode, stdout, stderr, wasAborted } = await spawnAgentProcess({
      command: found.resolvedPath,
      args,
      cwd: path.resolve(input.cwd ?? input.workspaceDir),
      pathEnv: input.pathEnv,
      signal: input.signal,
      emit,
      onStdoutLine: (line) => {
        const trimmed = line.trim();
        if (!trimmed) {
          return;
        }
        if (trimmed.startsWith("{")) {
          rawTraceLines.push(trimmed);
        }
        const parsed = parseClaudeJsonLine(trimmed, toolNamesById);
        if (parsed.threadId) {
          threadId = parsed.threadId;
        }
        if (parsed.model) {
          detectedModel = parsed.model;
        }
        if (parsed.usage) {
          usage = parsed.usage;
        }
        if (parsed.assistantText) {
          assistantParts.push(parsed.assistantText);
        }
        if (parsed.finalResult !== undefined) {
          finalResult = parsed.finalResult;
        }
        for (const ev of parsed.events) {
          emit(ev);
        }
      },
    });

    await writeFile(
      tracePath,
      rawTraceLines.length > 0 ? `${rawTraceLines.join("\n")}\n` : "",
      "utf8",
    );

    if (wasAborted) {
      return {
        agent: this.name,
        model: detectedModel ?? resolvedModelLabel,
        ...(threadId ? { threadId } : {}),
        tracePath,
        ...(usage ? { usage } : {}),
        traces,
        exitCode: 130,
        aborted: true,
        finalMessage: "Agent run stopped.",
        stdout,
        stderr,
      };
    }

    if (exitCode !== 0) {
      const detail = (stderr || finalResult || stdout).trim().slice(-1000);
      throw new Error(
        `Agent CLI \`${this.name}\` exited with code ${exitCode}${detail ? `: ${detail}` : ""}`,
      );
    }

    const finalMessage = (
      finalResult ??
      (assistantParts.length > 0
        ? assistantParts[assistantParts.length - 1]!
        : rawTraceLines.length === 0
          ? stdout.trim()
          : "")
    ).trim();

    if (finalMessage && !traces.some((t) => t.kind === "message")) {
      emit({
        timestamp: new Date().toISOString(),
        kind: "message",
        summary: truncateTrace(finalMessage, 160),
      });
    }

    return {
      agent: this.name,
      model: detectedModel ?? resolvedModelLabel,
      ...(threadId ? { threadId } : {}),
      tracePath,
      ...(usage ? { usage } : {}),
      traces,
      exitCode,
      finalMessage,
      stdout,
      stderr,
    };
  }
}
