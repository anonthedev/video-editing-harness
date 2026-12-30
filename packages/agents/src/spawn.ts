import { spawn } from "node:child_process";
import type { AgentTraceEvent } from "./types.js";

export function truncateTrace(text: string, max = 160): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 3)}...` : clean;
}

export function sanitizeAgentFileSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "agent";
}

export interface SpawnAgentProcessOptions {
  command: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  pathEnv?: string;
  stdinText?: string;
  signal?: AbortSignal;
  onStdoutLine?: (line: string) => void;
  onStderrChunk?: (chunk: string) => void;
  emit: (event: AgentTraceEvent) => void;
}

export interface SpawnAgentProcessResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  wasAborted: boolean;
}

export async function spawnAgentProcess(
  options: SpawnAgentProcessOptions,
): Promise<SpawnAgentProcessResult> {
  let wasAborted = false;

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...(options.env ?? {}),
    ...(options.pathEnv !== undefined ? { PATH: options.pathEnv } : {}),
  };

  const useStdin = options.stdinText !== undefined;

  const { exitCode, stdout, stderr } = await new Promise<{
    exitCode: number;
    stdout: string;
    stderr: string;
  }>((resolve, reject) => {
    const child = spawn(options.command, options.args, {
      cwd: options.cwd,
      env,
      stdio: [useStdin ? "pipe" : "ignore", "pipe", "pipe"],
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
      options.emit({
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

    options.signal?.addEventListener("abort", onAbort, { once: true });

    const cleanup = (): void => {
      options.signal?.removeEventListener("abort", onAbort);
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = undefined;
      }
    };

    child.stdout?.on("data", (d: Buffer) => {
      outChunks.push(d);
      if (options.onStdoutLine) {
        stdoutLineBuf += d.toString("utf8");
        const lines = stdoutLineBuf.split(/\r?\n/);
        stdoutLineBuf = lines.pop() ?? "";
        for (const line of lines) {
          options.onStdoutLine(line);
        }
      }
    });

    child.stderr?.on("data", (d: Buffer) => {
      errChunks.push(d);
      if (options.onStderrChunk) {
        options.onStderrChunk(d.toString("utf8"));
      }
    });

    child.on("error", (err) => {
      cleanup();
      reject(err);
    });

    child.on("close", (code) => {
      cleanup();
      if (options.onStdoutLine && stdoutLineBuf.trim()) {
        options.onStdoutLine(stdoutLineBuf);
      }
      resolve({
        exitCode: code ?? (wasAborted ? 130 : 1),
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: Buffer.concat(errChunks).toString("utf8"),
      });
    });

    if (useStdin && child.stdin) {
      child.stdin.write(options.stdinText!);
      child.stdin.end();
    }
  });

  return { exitCode, stdout, stderr, wasAborted };
}
