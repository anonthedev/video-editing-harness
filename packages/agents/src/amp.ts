import { writeFile } from "node:fs/promises";
import path from "node:path";
import { ensureWorkspaceLayout, workspacePaths } from "@shilp/core";
import { parseClaudeJsonLine, type ParsedStreamJsonLine } from "./claude.js";
import { spawnAgentProcess } from "./spawn.js";
import {
  buildAgentEditPrompt,
  type AgentAdapter,
  type AgentTraceEvent,
  type AgentUsage,
  type RunEditInput,
  type RunEditResult,
} from "./types.js";
import { findFirstExecutableOnPath } from "./which.js";

export function parseAmpJsonLine(
  line: string,
  toolNamesById?: Map<string, string>,
): ParsedStreamJsonLine {
  return parseClaudeJsonLine(line, toolNamesById);
}

export class AmpAdapter implements AgentAdapter {
  readonly name = "amp" as const;
  readonly displayName = "Amp";
  readonly binary = "amp";
  readonly binaries = ["amp"] as const;
  readonly transport = "cli" as const;
  readonly authHint = "Run `amp login` in your terminal first.";

  resolveBinary(
    pathEnv?: string,
  ): { binary: string; resolvedPath: string } | null {
    return findFirstExecutableOnPath(this.binaries, pathEnv);
  }

  isAvailable(pathEnv?: string): boolean {
    return this.resolveBinary(pathEnv) !== null;
  }

  buildArgs(input: RunEditInput, prompt: string): string[] {
    const mcpInline = JSON.stringify({
      shilp: {
        command: input.mcpServerCommand,
        args: input.mcpServerArgs,
      },
    });
    const args = [
      "--dangerously-allow-all",
      "--stream-json",
      "--mcp-config",
      mcpInline,
    ];
    if (input.model) {
      args.push("--model", input.model);
    }
    args.push("-x", prompt);
    return args;
  }

  async runEdit(input: RunEditInput): Promise<RunEditResult> {
    const found = this.resolveBinary(input.pathEnv);
    if (!found) {
      throw new Error(`Agent CLI \`${this.name}\` is not available on PATH.`);
    }

    await ensureWorkspaceLayout(input.workspaceDir);
    const paths = workspacePaths(input.workspaceDir);
    const tracePath = path.join(paths.cacheDir, "amp-trace.jsonl");

    const prompt = buildAgentEditPrompt(input);
    const args = this.buildArgs(input, prompt);
    const resolvedModelLabel = input.model ?? "amp default";

    const traces: AgentTraceEvent[] = [];
    const emit = (event: AgentTraceEvent): void => {
      traces.push(event);
      input.onTrace?.(event);
    };

    emit({
      timestamp: new Date().toISOString(),
      kind: "meta",
      summary: `starting amp (model=${resolvedModelLabel}, workspace=${input.workspaceDir})`,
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
        const parsed = parseAmpJsonLine(trimmed, toolNamesById);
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
