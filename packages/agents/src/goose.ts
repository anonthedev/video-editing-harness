import { writeFile } from "node:fs/promises";
import path from "node:path";
import { ensureWorkspaceLayout, workspacePaths } from "@shilp/core";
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

function quoteExtensionToken(token: string): string {
  if (/^[A-Za-z0-9_./:=,@+-]+$/.test(token)) {
    return token;
  }
  return `"${token.replace(/["\\$`]/g, "\\$&")}"`;
}

export function buildGooseExtensionCommand(
  command: string,
  args: readonly string[],
): string {
  return [command, ...args].map(quoteExtensionToken).join(" ");
}

export interface ParsedGooseLine {
  events: AgentTraceEvent[];
  usage?: AgentUsage;
  assistantText?: string;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function parseGooseJsonLine(line: string): ParsedGooseLine {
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
  const kind = String(parsed.kind ?? parsed.type ?? "");
  const events: AgentTraceEvent[] = [];
  let usage: AgentUsage | undefined;
  let assistantText: string | undefined;

  if (kind === "message-start") {
    events.push({
      timestamp: now,
      kind: "meta",
      summary: "turn started",
      raw: parsed,
    });
  } else if (kind === "block" || kind === "message") {
    const blocks =
      kind === "message" && Array.isArray(asRecord(parsed.message)?.content)
        ? (asRecord(parsed.message)!.content as unknown[])
        : [asRecord(parsed.block) ?? parsed];

    const texts: string[] = [];
    for (const rawBlock of blocks) {
      const block = asRecord(rawBlock);
      if (!block) {
        continue;
      }
      const blockType = String(block.type ?? block.block_type ?? "");
      if (blockType === "toolRequest" || blockType === "tool_use" || blockType === "tool_call") {
        const call = asRecord(block.toolCall) ?? asRecord(block.value) ?? block;
        const callVal = asRecord(call.value) ?? call;
        const toolName = String(callVal.name ?? block.name ?? "tool");
        const args = callVal.arguments ?? block.input ?? block.arguments;
        const argPreview = args ? truncateTrace(JSON.stringify(args), 120) : "";
        events.push({
          timestamp: now,
          kind: "tool_start",
          summary: `tool -> ${toolName}(${argPreview})`,
          raw: parsed,
        });
      } else if (blockType === "toolResponse" || blockType === "tool_result") {
        const status = block.is_error ? "error" : "completed";
        events.push({
          timestamp: now,
          kind: "tool_end",
          summary: `tool <- ${String(block.name ?? block.id ?? "tool")} [${status}]`,
          raw: parsed,
        });
      } else if (blockType === "thinking" && typeof block.thinking === "string") {
        events.push({
          timestamp: now,
          kind: "reasoning",
          summary: `reasoning: ${truncateTrace(block.thinking, 180)}`,
          raw: parsed,
        });
      } else if (typeof block.text === "string" && block.text.trim()) {
        texts.push(block.text);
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
  } else if (kind === "usage") {
    const raw = asRecord(parsed.usage) ?? parsed;
    const inputTokens =
      typeof raw.input_tokens === "number"
        ? raw.input_tokens
        : typeof raw.inputTokens === "number"
          ? raw.inputTokens
          : undefined;
    const outputTokens =
      typeof raw.output_tokens === "number"
        ? raw.output_tokens
        : typeof raw.outputTokens === "number"
          ? raw.outputTokens
          : undefined;
    if (inputTokens !== undefined || outputTokens !== undefined) {
      usage = {
        ...(inputTokens !== undefined ? { inputTokens } : {}),
        ...(outputTokens !== undefined ? { outputTokens } : {}),
      };
      events.push({
        timestamp: now,
        kind: "usage",
        summary: `usage: in=${usage.inputTokens ?? 0} (cached=0) out=${usage.outputTokens ?? 0} reasoning=0`,
        raw: parsed,
      });
    }
  } else if (kind === "error") {
    const msg =
      typeof parsed.message === "string"
        ? parsed.message
        : typeof parsed.error === "string"
          ? parsed.error
          : JSON.stringify(parsed);
    events.push({
      timestamp: now,
      kind: "warning",
      summary: `error: ${truncateTrace(msg, 200)}`,
      raw: parsed,
    });
  }

  return { events, usage, assistantText };
}

export class GooseAdapter implements AgentAdapter {
  readonly name = "goose" as const;
  readonly displayName = "Goose";
  readonly binary = "goose";
  readonly binaries = ["goose"] as const;
  readonly transport = "cli" as const;
  readonly authHint = "Run `goose configure` in your terminal first.";

  resolveBinary(
    pathEnv?: string,
  ): { binary: string; resolvedPath: string } | null {
    return findFirstExecutableOnPath(this.binaries, pathEnv);
  }

  isAvailable(pathEnv?: string): boolean {
    return this.resolveBinary(pathEnv) !== null;
  }

  buildArgs(input: RunEditInput, promptFilePath: string): string[] {
    const extCmd = buildGooseExtensionCommand(
      input.mcpServerCommand,
      input.mcpServerArgs,
    );
    const args = [
      "run",
      "--no-session",
      "--with-extension",
      extCmd,
      "--output-format",
      "stream-json",
      "-i",
      promptFilePath,
    ];
    if (input.model) {
      args.push("--model", input.model);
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
    const promptPath = path.join(paths.cacheDir, "goose-prompt.md");
    const tracePath = path.join(paths.cacheDir, "goose-trace.jsonl");

    const prompt = buildAgentEditPrompt(input);
    await writeFile(promptPath, prompt, "utf8");
    const args = this.buildArgs(input, promptPath);
    const resolvedModelLabel = input.model ?? "goose default";

    const traces: AgentTraceEvent[] = [];
    const emit = (event: AgentTraceEvent): void => {
      traces.push(event);
      input.onTrace?.(event);
    };

    emit({
      timestamp: new Date().toISOString(),
      kind: "meta",
      summary: `starting goose (model=${resolvedModelLabel}, workspace=${input.workspaceDir})`,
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

    let usage: AgentUsage | undefined;
    const assistantParts: string[] = [];
    const rawTraceLines: string[] = [];

    const { exitCode, stdout, stderr, wasAborted } = await spawnAgentProcess({
      command: found.resolvedPath,
      args,
      cwd: path.resolve(input.cwd ?? input.workspaceDir),
      env: { GOOSE_MODE: "auto" },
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
        const parsed = parseGooseJsonLine(trimmed);
        if (parsed.usage) {
          usage = parsed.usage;
        }
        if (parsed.assistantText) {
          assistantParts.push(parsed.assistantText);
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
        model: resolvedModelLabel,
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
      const detail = (stderr || stdout).trim().slice(-1000);
      throw new Error(
        `Agent CLI \`${this.name}\` exited with code ${exitCode}${detail ? `: ${detail}` : ""}`,
      );
    }

    const finalMessage = (
      assistantParts.length > 0
        ? assistantParts.join("\n")
        : rawTraceLines.length === 0
          ? stdout.trim()
          : ""
    ).trim();

    return {
      agent: this.name,
      model: resolvedModelLabel,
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
