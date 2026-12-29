import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ensureWorkspaceLayout, workspacePaths } from "@veh/core";
import {
  buildAgentEditPrompt,
  type AgentAdapter,
  type AgentTraceEvent,
  type AgentUsage,
  type RunEditInput,
  type RunEditResult,
} from "./types.js";
import { findExecutableOnPath } from "./which.js";

function tomlString(value: string): string {
  return JSON.stringify(value);
}

function tomlStringArray(values: string[]): string {
  return `[${values.map((v) => tomlString(v)).join(", ")}]`;
}

export interface CodexConfigDefaults {
  model?: string;
  reasoningEffort?: string;
}

/**
 * Reads only non-secret model preferences from ~/.codex/config.toml so that
 * --ignore-user-config can skip unrelated user MCP servers while still
 * honoring the user's preferred Codex model.
 */
export function readCodexConfigDefaults(
  configPath = path.join(
    process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex"),
    "config.toml",
  ),
): CodexConfigDefaults {
  if (!existsSync(configPath)) {
    return {};
  }
  try {
    const content = readFileSync(configPath, "utf8");
    const result: CodexConfigDefaults = {};
    // Only inspect top-level keys before the first [section] header.
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) {
        continue;
      }
      if (line.startsWith("[")) {
        break;
      }
      const modelMatch = line.match(/^model\s*=\s*["']([^"']+)["']/);
      if (modelMatch?.[1]) {
        result.model = modelMatch[1];
      }
      const effortMatch = line.match(
        /^model_reasoning_effort\s*=\s*["']([^"']+)["']/,
      );
      if (effortMatch?.[1]) {
        result.reasoningEffort = effortMatch[1];
      }
    }
    return result;
  } catch {
    return {};
  }
}

export interface ParsedCodexLine {
  events: AgentTraceEvent[];
  threadId?: string;
  usage?: AgentUsage;
  model?: string;
}

function truncate(text: string, max = 160): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 3)}...` : clean;
}

export function parseCodexJsonLine(line: string): ParsedCodexLine {
  const trimmed = line.trim();
  if (!trimmed) {
    return { events: [] };
  }

  const now = new Date().toISOString();
  if (!trimmed.startsWith("{")) {
    return { events: [] };
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return { events: [] };
  }

  const type = String(parsed.type ?? "");
  const events: AgentTraceEvent[] = [];
  let threadId: string | undefined;
  let usage: AgentUsage | undefined;
  let model: string | undefined;

  if (typeof parsed.model === "string" && parsed.model.trim()) {
    model = parsed.model.trim();
  }

  if (type === "thread.started") {
    threadId =
      typeof parsed.thread_id === "string" ? parsed.thread_id : undefined;
    events.push({
      timestamp: now,
      kind: "thread",
      summary: `thread started${threadId ? ` (${threadId})` : ""}`,
      raw: parsed,
    });
  } else if (type === "turn.started") {
    events.push({
      timestamp: now,
      kind: "meta",
      summary: "turn started",
      raw: parsed,
    });
  } else if (type === "item.started" || type === "item.completed") {
    const item = (parsed.item ?? {}) as Record<string, unknown>;
    const itemType = String(item.type ?? "");

    if (itemType === "mcp_tool_call") {
      const server = String(item.server ?? "mcp");
      const tool = String(item.tool ?? "unknown");
      const status = String(item.status ?? "");
      if (type === "item.started") {
        const argPreview = item.arguments
          ? truncate(JSON.stringify(item.arguments), 120)
          : "";
        events.push({
          timestamp: now,
          kind: "tool_start",
          summary: `tool -> ${server}.${tool}(${argPreview})`,
          raw: parsed,
        });
      } else {
        const errObj = item.error as Record<string, unknown> | undefined;
        const errMsg = errObj?.message ? ` error=${String(errObj.message)}` : "";
        events.push({
          timestamp: now,
          kind: "tool_end",
          summary: `tool <- ${server}.${tool} [${status || "completed"}]${errMsg}`,
          raw: parsed,
        });
      }
    } else if (itemType === "reasoning") {
      const text = String(item.text ?? "");
      if (text.trim()) {
        events.push({
          timestamp: now,
          kind: "reasoning",
          summary: `reasoning: ${truncate(text, 180)}`,
          raw: parsed,
        });
      }
    } else if (itemType === "command_execution") {
      const cmd = String(item.command ?? "");
      if (type === "item.started") {
        events.push({
          timestamp: now,
          kind: "tool_start",
          summary: `shell -> ${truncate(cmd, 120)}`,
          raw: parsed,
        });
      } else {
        events.push({
          timestamp: now,
          kind: "tool_end",
          summary: `shell <- exit ${String(item.exit_code ?? "?")}`,
          raw: parsed,
        });
      }
    } else if (itemType === "agent_message" && type === "item.completed") {
      const text = String(item.text ?? "");
      if (text.trim()) {
        events.push({
          timestamp: now,
          kind: "message",
          summary: `message: ${truncate(text, 180)}`,
          raw: parsed,
        });
      }
    }
  } else if (type === "turn.completed") {
    const rawUsage = (parsed.usage ?? {}) as Record<string, unknown>;
    usage = {
      inputTokens:
        typeof rawUsage.input_tokens === "number"
          ? rawUsage.input_tokens
          : undefined,
      cachedInputTokens:
        typeof rawUsage.cached_input_tokens === "number"
          ? rawUsage.cached_input_tokens
          : undefined,
      outputTokens:
        typeof rawUsage.output_tokens === "number"
          ? rawUsage.output_tokens
          : undefined,
      reasoningOutputTokens:
        typeof rawUsage.reasoning_output_tokens === "number"
          ? rawUsage.reasoning_output_tokens
          : undefined,
    };
    events.push({
      timestamp: now,
      kind: "usage",
      summary: `usage: in=${usage.inputTokens ?? 0} (cached=${usage.cachedInputTokens ?? 0}) out=${usage.outputTokens ?? 0} reasoning=${usage.reasoningOutputTokens ?? 0}`,
      raw: parsed,
    });
  } else if (type === "error" || type === "turn.failed") {
    const msg =
      typeof parsed.message === "string"
        ? parsed.message
        : JSON.stringify(parsed);
    events.push({
      timestamp: now,
      kind: "warning",
      summary: `error: ${truncate(msg, 200)}`,
      raw: parsed,
    });
  }

  return { events, threadId, usage, model };
}

const VEH_MCP_TOOLS = [
  "analyze_video",
  "get_transcript",
  "get_edl",
  "apply_edl_ops",
  "render_rough_cut",
  "run_ffprobe",
  "run_ffmpeg",
  "track_faces",
  "reframe_video",
  "render_contact_sheet",
  "search_stock_broll",
  "download_stock_broll",
  "capture_web_broll",
  "render_html_asset",
  "get_broll_plan",
  "apply_broll_ops",
  "render_broll",
  "list_versions",
  "get_version",
  "init_hyperframes_composition",
  "sync_hyperframes_context",
  "read_hyperframes_file",
  "write_hyperframes_file",
  "check_hyperframes",
  "render_hyperframes",
] as const;

export class CodexAdapter implements AgentAdapter {
  readonly name = "codex" as const;
  readonly binary = "codex";

  isAvailable(pathEnv?: string): boolean {
    return findExecutableOnPath(this.binary, pathEnv) !== null;
  }

  buildArgs(
    input: RunEditInput,
    lastMessagePath: string,
    configDefaults: CodexConfigDefaults = {},
  ): string[] {
    const effectiveModel = input.model ?? configDefaults.model;
    const args = [
      "exec",
      "--json",
      "--ignore-user-config",
      "--skip-git-repo-check",
      "--ephemeral",
      "-c",
      'approval_policy="never"',
      "-s",
      "workspace-write",
      "-C",
      path.resolve(input.cwd ?? input.workspaceDir),
      "-o",
      lastMessagePath,
      "-c",
      `mcp_servers.veh.command=${tomlString(input.mcpServerCommand)}`,
      "-c",
      `mcp_servers.veh.args=${tomlStringArray(input.mcpServerArgs)}`,
      "-c",
      "mcp_servers.veh.enabled=true",
    ];

    for (const toolName of VEH_MCP_TOOLS) {
      args.push("-c", `mcp_servers.veh.tools.${toolName}.approval_mode="approve"`);
    }

    if (effectiveModel) {
      args.push("-m", effectiveModel);
    }
    if (configDefaults.reasoningEffort) {
      args.push("--effort", configDefaults.reasoningEffort);
    }

    // Read prompt from stdin.
    args.push("-");
    return args;
  }

  async runEdit(input: RunEditInput): Promise<RunEditResult> {
    if (!this.isAvailable(input.pathEnv)) {
      throw new Error(`Agent CLI \`${this.name}\` is not available on PATH.`);
    }

    await ensureWorkspaceLayout(input.workspaceDir);
    const paths = workspacePaths(input.workspaceDir);
    const lastMessagePath = path.join(paths.cacheDir, "codex-last-message.txt");
    const tracePath = path.join(paths.cacheDir, "codex-trace.jsonl");
    const configDefaults = readCodexConfigDefaults();
    const resolvedModelLabel =
      input.model ?? configDefaults.model ?? "codex default";

    const args = this.buildArgs(input, lastMessagePath, configDefaults);
    const prompt = buildAgentEditPrompt(input);

    const traces: AgentTraceEvent[] = [];
    const emit = (event: AgentTraceEvent): void => {
      traces.push(event);
      input.onTrace?.(event);
    };

    emit({
      timestamp: new Date().toISOString(),
      kind: "meta",
      summary: `starting codex (model=${resolvedModelLabel}, workspace=${input.workspaceDir})`,
    });

    let threadId: string | undefined;
    let detectedModel: string | undefined;
    let usage: AgentUsage | undefined;
    const rawTraceLines: string[] = [];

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

    let wasAborted = false;

    const { exitCode, stdout, stderr } = await new Promise<{
      exitCode: number;
      stdout: string;
      stderr: string;
    }>((resolve, reject) => {
      const child = spawn(this.binary, args, {
        cwd: path.resolve(input.cwd ?? input.workspaceDir),
        stdio: ["pipe", "pipe", "pipe"],
      });

      const outChunks: Buffer[] = [];
      const errChunks: Buffer[] = [];
      let stdoutLineBuf = "";
      let killTimer: ReturnType<typeof setTimeout> | undefined;

      const onAbort = (): void => {
        if (wasAborted) {
          return;
        }
        wasAborted = true;
        emit({
          timestamp: new Date().toISOString(),
          kind: "warning",
          summary: "Agent run stopped by user.",
        });
        child.kill("SIGTERM");
        killTimer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // Child already exited.
          }
        }, 2000);
        killTimer.unref();
      };

      input.signal?.addEventListener("abort", onAbort, { once: true });

      const cleanup = (): void => {
        input.signal?.removeEventListener("abort", onAbort);
        if (killTimer) {
          clearTimeout(killTimer);
          killTimer = undefined;
        }
      };

      const handleLine = (line: string): void => {
        const trimmed = line.trim();
        if (!trimmed) {
          return;
        }
        if (trimmed.startsWith("{")) {
          rawTraceLines.push(trimmed);
        }
        const parsed = parseCodexJsonLine(trimmed);
        if (parsed.threadId) {
          threadId = parsed.threadId;
        }
        if (parsed.model) {
          detectedModel = parsed.model;
        }
        if (parsed.usage) {
          usage = parsed.usage;
        }
        for (const ev of parsed.events) {
          emit(ev);
        }
      };

      child.stdout.on("data", (d: Buffer) => {
        outChunks.push(d);
        stdoutLineBuf += d.toString("utf8");
        const lines = stdoutLineBuf.split(/\r?\n/);
        stdoutLineBuf = lines.pop() ?? "";
        for (const line of lines) {
          handleLine(line);
        }
      });

      child.stderr.on("data", (d: Buffer) => {
        errChunks.push(d);
        const text = d.toString("utf8");
        const modelMatch = text.match(/^\s*model:\s*(.+)$/m);
        if (modelMatch?.[1]) {
          detectedModel = modelMatch[1].trim();
        }
      });

      child.on("error", (err) => {
        cleanup();
        reject(err);
      });
      child.on("close", (code) => {
        cleanup();
        if (stdoutLineBuf.trim()) {
          handleLine(stdoutLineBuf);
        }
        resolve({
          exitCode: code ?? (wasAborted ? 130 : 1),
          stdout: Buffer.concat(outChunks).toString("utf8"),
          stderr: Buffer.concat(errChunks).toString("utf8"),
        });
      });

      child.stdin.write(prompt);
      child.stdin.end();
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
      const detail = (stderr || stdout).trim().slice(-1000);
      throw new Error(
        `Agent CLI \`${this.name}\` exited with code ${exitCode}${detail ? `: ${detail}` : ""}`,
      );
    }

    const finalMessage = await readFile(lastMessagePath, "utf8")
      .then((s) => s.trim())
      .catch(() => stdout.trim());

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
