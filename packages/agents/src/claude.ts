import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { ensureWorkspaceLayout, workspacePaths } from "@veh/core";
import {
  buildAgentEditPrompt,
  type AgentAdapter,
  type AgentTraceEvent,
  type RunEditInput,
  type RunEditResult,
} from "./types.js";
import { findExecutableOnPath } from "./which.js";

const CLAUDE_ALLOWED_TOOLS = [
  "mcp__veh__analyze_video",
  "mcp__veh__get_transcript",
  "mcp__veh__get_edl",
  "mcp__veh__apply_edl_ops",
  "mcp__veh__render_rough_cut",
  "mcp__veh__run_ffprobe",
  "mcp__veh__run_ffmpeg",
  "mcp__veh__track_faces",
  "mcp__veh__reframe_video",
  "mcp__veh__render_contact_sheet",
  "mcp__veh__search_stock_broll",
  "mcp__veh__download_stock_broll",
  "mcp__veh__capture_web_broll",
  "mcp__veh__render_html_asset",
  "mcp__veh__get_broll_plan",
  "mcp__veh__apply_broll_ops",
  "mcp__veh__render_broll",
  "mcp__veh__list_versions",
  "mcp__veh__get_version",
  "mcp__veh__init_hyperframes_composition",
  "mcp__veh__sync_hyperframes_context",
  "mcp__veh__read_hyperframes_file",
  "mcp__veh__write_hyperframes_file",
  "mcp__veh__check_hyperframes",
  "mcp__veh__render_hyperframes",
].join(",");

export class ClaudeAdapter implements AgentAdapter {
  readonly name = "claude" as const;
  readonly binary = "claude";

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
      "text",
    ];
    if (input.model) {
      args.push("--model", input.model);
    }
    return args;
  }

  async runEdit(input: RunEditInput): Promise<RunEditResult> {
    if (!this.isAvailable(input.pathEnv)) {
      throw new Error(`Agent CLI \`${this.name}\` is not available on PATH.`);
    }

    await ensureWorkspaceLayout(input.workspaceDir);
    const paths = workspacePaths(input.workspaceDir);
    const mcpConfigPath = path.join(paths.cacheDir, "claude-mcp-config.json");

    const mcpConfig = {
      mcpServers: {
        veh: {
          command: input.mcpServerCommand,
          args: input.mcpServerArgs,
        },
      },
    };
    await writeFile(mcpConfigPath, `${JSON.stringify(mcpConfig, null, 2)}\n`, "utf8");

    const prompt = buildAgentEditPrompt(input);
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
        stdio: ["ignore", "pipe", "pipe"],
      });

      const outChunks: Buffer[] = [];
      const errChunks: Buffer[] = [];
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

      child.stdout.on("data", (d: Buffer) => outChunks.push(d));
      child.stderr.on("data", (d: Buffer) => errChunks.push(d));
      child.on("error", (err) => {
        cleanup();
        reject(err);
      });
      child.on("close", (code) => {
        cleanup();
        resolve({
          exitCode: code ?? (wasAborted ? 130 : 1),
          stdout: Buffer.concat(outChunks).toString("utf8"),
          stderr: Buffer.concat(errChunks).toString("utf8"),
        });
      });
    });

    if (wasAborted) {
      return {
        agent: this.name,
        model: resolvedModelLabel,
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

    const finalMessage = stdout.trim();
    if (finalMessage) {
      emit({
        timestamp: new Date().toISOString(),
        kind: "message",
        summary: finalMessage.slice(0, 160),
      });
    }

    return {
      agent: this.name,
      model: resolvedModelLabel,
      traces,
      exitCode,
      finalMessage,
      stdout,
      stderr,
    };
  }
}
