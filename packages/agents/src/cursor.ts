import { writeFile } from "node:fs/promises";
import path from "node:path";
import { ensureWorkspaceLayout, workspacePaths } from "@shilp/core";
import {
  buildStandardMcpConfigJson,
  withScopedWorkspaceFile,
} from "./mcp-config.js";
import { spawnAgentProcess, truncateTrace } from "./spawn.js";
import {
  buildAgentEditPrompt,
  type AgentAdapter,
  type AgentTraceEvent,
  type AgentUsage,
  type RunEditInput,
  type RunEditResult,
} from "./types.js";
import { findFirstExecutableOnPath } from "./which.js";

export interface ParsedCursorLine {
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

function extractCursorToolInfo(parsed: Record<string, unknown>): {
  name: string;
  argsPreview: string;
} {
  const directTool = asRecord(parsed.tool);
  if (directTool && typeof directTool.name === "string") {
    const argsVal = directTool.arguments ?? directTool.args ?? directTool.input;
    return {
      name: directTool.name,
      argsPreview: argsVal ? truncateTrace(JSON.stringify(argsVal), 120) : "",
    };
  }

  const nested = asRecord(parsed.tool_call);
  if (nested) {
    const keys = Object.keys(nested);
    const firstKey = keys[0];
    if (firstKey) {
      const inner = asRecord(nested[firstKey]);
      const innerArgs = asRecord(inner?.args);
      const toolName =
        (typeof innerArgs?.toolName === "string" && innerArgs.toolName) ||
        (typeof innerArgs?.name === "string" && innerArgs.name) ||
        (typeof inner?.name === "string" && inner.name) ||
        firstKey;
      const argsVal = innerArgs?.args ?? inner?.args ?? inner;
      return {
        name: toolName,
        argsPreview: argsVal ? truncateTrace(JSON.stringify(argsVal), 120) : "",
      };
    }
  }

  return {
    name: typeof parsed.name === "string" ? parsed.name : "tool",
    argsPreview: "",
  };
}

function extractCursorUsage(parsed: Record<string, unknown>): AgentUsage | undefined {
  const raw = asRecord(parsed.token_usage) ?? asRecord(parsed.usage);
  if (!raw) {
    return undefined;
  }
  const inputTokens =
    typeof raw.input_tokens === "number"
      ? raw.input_tokens
      : typeof raw.inputTokens === "number"
        ? raw.inputTokens
        : undefined;
  const cachedInputTokens =
    typeof raw.cached_input_tokens === "number"
      ? raw.cached_input_tokens
      : typeof raw.cache_read_tokens === "number"
        ? raw.cache_read_tokens
        : undefined;
  const outputTokens =
    typeof raw.output_tokens === "number"
      ? raw.output_tokens
      : typeof raw.outputTokens === "number"
        ? raw.outputTokens
        : undefined;
  const reasoningOutputTokens =
    typeof raw.reasoning_output_tokens === "number"
      ? raw.reasoning_output_tokens
      : typeof raw.reasoning_tokens === "number"
        ? raw.reasoning_tokens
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

export function parseCursorJsonLine(line: string): ParsedCursorLine {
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
  const subtype = String(parsed.subtype ?? "");
  const events: AgentTraceEvent[] = [];

  const threadId =
    typeof parsed.session_id === "string" && parsed.session_id.trim()
      ? parsed.session_id.trim()
      : undefined;
  const model =
    typeof parsed.model === "string" && parsed.model.trim()
      ? parsed.model.trim()
      : undefined;

  let usage: AgentUsage | undefined;
  let assistantText: string | undefined;
  let finalResult: string | undefined;
  let isErrorResult = false;

  if (type === "system") {
    events.push({
      timestamp: now,
      kind: "thread",
      summary: `session started${threadId ? ` (${threadId})` : ""}`,
      raw: parsed,
    });
  } else if (type === "thinking") {
    const text =
      typeof parsed.text === "string"
        ? parsed.text
        : typeof parsed.thinking === "string"
          ? parsed.thinking
          : "";
    if (text.trim()) {
      events.push({
        timestamp: now,
        kind: "reasoning",
        summary: `reasoning: ${truncateTrace(text, 180)}`,
        raw: parsed,
      });
    }
  } else if (type === "tool_call") {
    const info = extractCursorToolInfo(parsed);
    if (subtype === "completed" || subtype === "failed" || subtype === "error") {
      events.push({
        timestamp: now,
        kind: "tool_end",
        summary: `tool <- ${info.name} [${subtype}]`,
        raw: parsed,
      });
    } else {
      events.push({
        timestamp: now,
        kind: "tool_start",
        summary: `tool -> ${info.name}(${info.argsPreview})`,
        raw: parsed,
      });
    }
  } else if (type === "assistant") {
    const msg = asRecord(parsed.message);
    const content = Array.isArray(msg?.content) ? msg.content : [];
    const texts: string[] = [];
    for (const item of content) {
      const rec = asRecord(item);
      if (rec?.type === "text" && typeof rec.text === "string" && rec.text.trim()) {
        texts.push(rec.text);
      }
    }
    if (texts.length > 0) {
      assistantText = texts.join("\n");
      events.push({
        timestamp: now,
        kind: "message",
        summary: `message: ${truncateTrace(assistantText, 180)}`,
        raw: parsed,
      });
    }
  } else if (type === "result") {
    isErrorResult = Boolean(parsed.is_error);
    if (typeof parsed.result === "string") {
      finalResult = parsed.result;
    }
    usage = extractCursorUsage(parsed);
    if (usage) {
      events.push({
        timestamp: now,
        kind: "usage",
        summary: `usage: in=${usage.inputTokens ?? 0} (cached=${usage.cachedInputTokens ?? 0}) out=${usage.outputTokens ?? 0} reasoning=${usage.reasoningOutputTokens ?? 0}`,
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

export class CursorAdapter implements AgentAdapter {
  readonly name = "cursor" as const;
  readonly displayName = "Cursor (Grok Build)";
  readonly binary = "cursor-agent";
  readonly binaries = ["cursor-agent", "agent"] as const;
  readonly transport = "cli" as const;
  readonly aliases = ["cursor-agent", "grok-build"] as const;
  readonly authHint = "Run `cursor-agent login` (or `agent login`) in your terminal first.";

  resolveBinary(
    pathEnv?: string,
  ): { binary: string; resolvedPath: string } | null {
    return findFirstExecutableOnPath(this.binaries, pathEnv);
  }

  isAvailable(pathEnv?: string): boolean {
    return this.resolveBinary(pathEnv) !== null;
  }

  buildArgs(input: RunEditInput, prompt: string): string[] {
    const resolvedCwd = path.resolve(input.cwd ?? input.workspaceDir);
    const args = [
      "--print",
      "--output-format",
      "stream-json",
      "--force",
      "--approve-mcps",
      "--trust",
      "--workspace",
      resolvedCwd,
    ];
    if (input.model) {
      args.push("--model", input.model);
    }
    args.push(prompt);
    return args;
  }

  async runEdit(input: RunEditInput): Promise<RunEditResult> {
    const found = this.resolveBinary(input.pathEnv);
    if (!found) {
      throw new Error(
        `Agent CLI \`${this.name}\` (${this.binaries.join(" or ")}) is not available on PATH.`,
      );
    }

    await ensureWorkspaceLayout(input.workspaceDir);
    const paths = workspacePaths(input.workspaceDir);
    const tracePath = path.join(paths.cacheDir, "cursor-trace.jsonl");
    const resolvedCwd = path.resolve(input.cwd ?? input.workspaceDir);
    const cursorMcpPath = path.join(resolvedCwd, ".cursor", "mcp.json");
    const mcpConfigJson = buildStandardMcpConfigJson(
      input.mcpServerCommand,
      input.mcpServerArgs,
    );

    const prompt = buildAgentEditPrompt(input);
    const args = this.buildArgs(input, prompt);
    const resolvedModelLabel = input.model ?? "cursor default";

    const traces: AgentTraceEvent[] = [];
    const emit = (event: AgentTraceEvent): void => {
      traces.push(event);
      input.onTrace?.(event);
    };

    emit({
      timestamp: new Date().toISOString(),
      kind: "meta",
      summary: `starting cursor via ${found.binary} (model=${resolvedModelLabel}, workspace=${input.workspaceDir})`,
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

    const { exitCode, stdout, stderr, wasAborted } = await withScopedWorkspaceFile(
      cursorMcpPath,
      mcpConfigJson,
      () =>
        spawnAgentProcess({
          command: found.resolvedPath,
          args,
          cwd: resolvedCwd,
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
            const parsed = parseCursorJsonLine(trimmed);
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
        }),
    );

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
      const authSuffix =
        /auth|login|sign in|unauthorized/i.test(detail)
          ? ` ${this.authHint}`
          : "";
      throw new Error(
        `Agent CLI \`${this.name}\` exited with code ${exitCode}${detail ? `: ${detail}` : ""}${authSuffix}`,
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
