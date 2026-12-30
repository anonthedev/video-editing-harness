import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { ensureWorkspaceLayout, workspacePaths } from "@veh/core";
import {
  buildStandardMcpConfigJson,
  withScopedWorkspaceFile,
} from "./mcp-config.js";
import { sanitizeAgentFileSlug, truncateTrace } from "./spawn.js";
import {
  buildAgentEditPrompt,
  type AgentAdapter,
  type AgentName,
  type AgentTraceEvent,
  type AgentUsage,
  type CustomAcpAgentName,
  type RunEditInput,
  type RunEditResult,
} from "./types.js";
import { findFirstExecutableOnPath } from "./which.js";

export interface AcpAdapterConfig {
  name: AgentName;
  displayName: string;
  binaries: readonly string[];
  acpArgs: readonly string[];
  aliases?: readonly string[];
  authHint?: string;
  /**
   * Optional CLI flag used to pass `--model` directly when spawning the ACP
   * server (e.g. `-m` or `--model`), in addition to ACP session config options.
   */
  modelFlag?: string;
  /**
   * Optional CLI flag that accepts a path to a temporary JSON MCP config file
   * (e.g. `--mcp-config` for Auggie), written inside `.cache/`.
   */
  mcpConfigFlag?: string;
  /**
   * Optional workspace-relative MCP config path (e.g. `.factory/mcp.json`) to
   * write temporarily and restore after the run as belt-and-suspenders for ACP
   * agents that also consult project-level MCP files.
   */
  workspaceMcpConfigRelativePath?: string;
  workspaceMcpIncludeTypeStdio?: boolean;
  /** Optional extra environment variables passed to the ACP subprocess. */
  env?: Record<string, string>;
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: {
    code?: number;
    message?: string;
    data?: unknown;
  };
}

interface PendingRpc {
  method: string;
  resolve: (result: Record<string, unknown>) => void;
  reject: (err: Error) => void;
}

export function tokenizeCommandSpec(raw: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaping = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escaping = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }

  if (escaping) {
    current += "\\";
  }
  if (quote) {
    throw new Error(`Unterminated quote in custom ACP command: \`${raw}\`.`);
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

export function parseCustomAcpAgentSpec(
  rawName: string,
): { name: CustomAcpAgentName; command: string; args: string[] } | null {
  const trimmed = rawName.trim();
  if (!/^acp:/i.test(trimmed)) {
    return null;
  }
  const rest = trimmed.slice(4).trim();
  if (!rest) {
    throw new Error(
      'Custom ACP agent requires a command after `acp:`, e.g. `--agent "acp:my-agent --acp"`.',
    );
  }
  const tokens = tokenizeCommandSpec(rest);
  const [command, ...args] = tokens;
  if (!command) {
    throw new Error(
      'Custom ACP agent requires a command after `acp:`, e.g. `--agent "acp:my-agent --acp"`.',
    );
  }
  return {
    name: `acp:${rest}` as CustomAcpAgentName,
    command,
    args,
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content.map((item) => extractTextFromContent(item)).join("");
  }
  const rec = asRecord(content);
  if (!rec) {
    return "";
  }
  if (typeof rec.text === "string") {
    return rec.text;
  }
  if (rec.content !== undefined) {
    return extractTextFromContent(rec.content);
  }
  return "";
}

function extractNumber(
  obj: Record<string, unknown>,
  keys: readonly string[],
): number | undefined {
  for (const key of keys) {
    const v = obj[key];
    if (typeof v === "number" && Number.isFinite(v)) {
      return v;
    }
  }
  return undefined;
}

export function extractAcpUsage(source: unknown): AgentUsage | undefined {
  const rec = asRecord(source);
  if (!rec) {
    return undefined;
  }
  const candidates: Array<Record<string, unknown> | undefined> = [
    rec,
    asRecord(rec.usage),
    asRecord(asRecord(rec._meta)?.usage),
    asRecord(asRecord(asRecord(rec._meta)?.antigravity)?.turnUsage),
    asRecord(asRecord(rec.meta)?.usage),
  ];

  for (const cand of candidates) {
    if (!cand) {
      continue;
    }
    const inputTokens = extractNumber(cand, [
      "inputTokens",
      "input_tokens",
      "promptTokens",
      "prompt_tokens",
    ]);
    const cachedInputTokens = extractNumber(cand, [
      "cachedInputTokens",
      "cached_input_tokens",
      "cacheReadTokens",
      "cache_read_tokens",
      "cachedReadTokens",
      "cached_read_tokens",
    ]);
    const outputTokens = extractNumber(cand, [
      "outputTokens",
      "output_tokens",
      "completionTokens",
      "completion_tokens",
    ]);
    const reasoningOutputTokens = extractNumber(cand, [
      "reasoningOutputTokens",
      "reasoning_output_tokens",
      "thinkingTokens",
      "thinking_tokens",
      "reasoningTokens",
      "reasoning_tokens",
    ]);
    if (
      inputTokens !== undefined ||
      cachedInputTokens !== undefined ||
      outputTokens !== undefined ||
      reasoningOutputTokens !== undefined
    ) {
      return {
        ...(inputTokens !== undefined ? { inputTokens } : {}),
        ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
        ...(outputTokens !== undefined ? { outputTokens } : {}),
        ...(reasoningOutputTokens !== undefined ? { reasoningOutputTokens } : {}),
      };
    }
  }
  return undefined;
}

export function selectAcpPermissionOption(
  options: unknown,
): string | null {
  if (!Array.isArray(options) || options.length === 0) {
    return null;
  }
  const normalized = options
    .map((o) => asRecord(o))
    .filter((o): o is Record<string, unknown> => Boolean(o))
    .map((o) => ({
      optionId:
        typeof o.optionId === "string"
          ? o.optionId
          : typeof o.option_id === "string"
            ? o.option_id
            : typeof o.id === "string"
              ? o.id
              : "",
      kind: typeof o.kind === "string" ? o.kind.toLowerCase() : "",
      name: typeof o.name === "string" ? o.name.toLowerCase() : "",
    }))
    .filter((o) => o.optionId.length > 0);

  if (normalized.length === 0) {
    return null;
  }

  const pick =
    normalized.find((o) => o.kind === "allow_always") ??
    normalized.find((o) => o.kind === "allow_once") ??
    normalized.find(
      (o) =>
        /allow|approve|accept/i.test(o.optionId) ||
        /allow|approve|accept/i.test(o.name),
    ) ??
    normalized.find((o) => !o.kind.startsWith("reject"));

  return pick?.optionId ?? null;
}

export interface AcpUpdateParseState {
  activeTools: Map<string, { title: string; finished: boolean }>;
  assistantChunks: string[];
  pendingMessage: string;
  pendingThought: string;
  usage?: AgentUsage;
  detectedModel?: string;
}

export function createAcpUpdateParseState(): AcpUpdateParseState {
  return {
    activeTools: new Map(),
    assistantChunks: [],
    pendingMessage: "",
    pendingThought: "",
  };
}

export function flushAcpBufferedTraces(
  state: AcpUpdateParseState,
  emit: (event: AgentTraceEvent) => void,
): void {
  const thought = state.pendingThought.trim();
  if (thought) {
    state.pendingThought = "";
    emit({
      timestamp: new Date().toISOString(),
      kind: "reasoning",
      summary: `reasoning: ${truncateTrace(thought, 180)}`,
    });
  }
  const msg = state.pendingMessage.trim();
  if (msg) {
    state.pendingMessage = "";
    emit({
      timestamp: new Date().toISOString(),
      kind: "message",
      summary: `message: ${truncateTrace(msg, 180)}`,
    });
  }
}

export function handleAcpSessionUpdate(
  params: Record<string, unknown>,
  state: AcpUpdateParseState,
  emit: (event: AgentTraceEvent) => void,
): void {
  const update = asRecord(params.update) ?? params;
  const kind = String(
    update.sessionUpdate ?? update.session_update ?? update.type ?? "",
  );
  const now = new Date().toISOString();

  if (kind === "agent_message_chunk") {
    const text = extractTextFromContent(update.content ?? update.text);
    if (text) {
      state.assistantChunks.push(text);
      state.pendingMessage += text;
    }
    return;
  }

  if (kind === "agent_thought_chunk") {
    const text = extractTextFromContent(update.content ?? update.text);
    if (text) {
      state.pendingThought += text;
      if (state.pendingThought.includes("\n") && state.pendingThought.trim().length >= 80) {
        const thought = state.pendingThought.trim();
        state.pendingThought = "";
        emit({
          timestamp: now,
          kind: "reasoning",
          summary: `reasoning: ${truncateTrace(thought, 180)}`,
          raw: update,
        });
      }
    }
    return;
  }

  if (kind === "tool_call" || kind === "tool_call_update") {
    flushAcpBufferedTraces(state, emit);
    const toolCallId = String(
      update.toolCallId ?? update.tool_call_id ?? update.id ?? "",
    );
    const existing = toolCallId ? state.activeTools.get(toolCallId) : undefined;
    const title = String(
      update.title ??
        update.name ??
        existing?.title ??
        update.kind ??
        "tool",
    );
    const status = String(update.status ?? "").toLowerCase();
    const rawInput = update.rawInput ?? update.raw_input ?? update.input ?? update.arguments;

    const isTerminal =
      status === "completed" ||
      status === "failed" ||
      status === "error" ||
      status === "cancelled";

    if (!existing) {
      if (toolCallId) {
        state.activeTools.set(toolCallId, { title, finished: false });
      }
      if (kind === "tool_call" || !isTerminal) {
        const argPreview =
          rawInput !== undefined && rawInput !== null
            ? truncateTrace(
                typeof rawInput === "string"
                  ? rawInput
                  : JSON.stringify(rawInput),
                120,
              )
            : "";
        emit({
          timestamp: now,
          kind: "tool_start",
          summary: `tool -> ${title}${argPreview ? `(${argPreview})` : ""}`,
          raw: update,
        });
      }
    } else if (title && existing.title !== title) {
      existing.title = title;
    }

    if (isTerminal) {
      const entry = toolCallId ? state.activeTools.get(toolCallId) : undefined;
      if (!entry || !entry.finished) {
        if (entry) {
          entry.finished = true;
        }
        emit({
          timestamp: now,
          kind: "tool_end",
          summary: `tool <- ${title} [${status}]`,
          raw: update,
        });
      }
    }
    return;
  }

  if (kind === "plan") {
    flushAcpBufferedTraces(state, emit);
    const entries = Array.isArray(update.entries) ? update.entries : [];
    const preview = entries
      .slice(0, 3)
      .map((e) => {
        const rec = asRecord(e);
        return typeof rec?.content === "string" ? rec.content : "";
      })
      .filter(Boolean)
      .join(" | ");
    emit({
      timestamp: now,
      kind: "meta",
      summary: `plan (${entries.length}): ${truncateTrace(preview || "updated", 140)}`,
      raw: update,
    });
    return;
  }

  if (kind === "usage_update") {
    const parsedUsage = extractAcpUsage(update);
    if (parsedUsage) {
      state.usage = parsedUsage;
      emit({
        timestamp: now,
        kind: "usage",
        summary: `usage: in=${parsedUsage.inputTokens ?? 0} (cached=${parsedUsage.cachedInputTokens ?? 0}) out=${parsedUsage.outputTokens ?? 0} reasoning=${parsedUsage.reasoningOutputTokens ?? 0}`,
        raw: update,
      });
    }
    return;
  }

  if (kind === "config_option_update" || kind === "config_options_update") {
    const options = Array.isArray(update.configOptions)
      ? update.configOptions
      : Array.isArray(update.config_options)
        ? update.config_options
        : [];
    const modelOpt = findModelConfigOption(options);
    if (modelOpt?.currentValue) {
      state.detectedModel = modelOpt.currentValue;
    }
  }
}

function findModelConfigOption(
  configOptions: unknown,
): { id: string; currentValue?: string } | null {
  if (!Array.isArray(configOptions)) {
    return null;
  }
  for (const raw of configOptions) {
    const rec = asRecord(raw);
    if (!rec) {
      continue;
    }
    const id = typeof rec.id === "string" ? rec.id : "";
    const category =
      typeof rec.category === "string" ? rec.category.toLowerCase() : "";
    if (category === "model" || id.toLowerCase() === "model") {
      const currentValue =
        typeof rec.currentValue === "string"
          ? rec.currentValue
          : typeof rec.current_value === "string"
            ? rec.current_value
            : undefined;
      return { id: id || "model", currentValue };
    }
  }
  return null;
}

export class AcpAgentAdapter implements AgentAdapter {
  readonly name: AgentName;
  readonly displayName: string;
  readonly binary: string;
  readonly binaries: readonly string[];
  readonly transport = "acp" as const;
  readonly aliases: readonly string[];
  readonly authHint?: string;
  private readonly config: AcpAdapterConfig;

  constructor(config: AcpAdapterConfig) {
    this.config = config;
    this.name = config.name;
    this.displayName = config.displayName;
    this.binaries = [...config.binaries];
    this.binary = config.binaries[0] ?? String(config.name);
    this.aliases = [...(config.aliases ?? [])];
    this.authHint = config.authHint;
  }

  resolveBinary(
    pathEnv?: string,
  ): { binary: string; resolvedPath: string } | null {
    return findFirstExecutableOnPath(this.binaries, pathEnv);
  }

  isAvailable(pathEnv?: string): boolean {
    return this.resolveBinary(pathEnv) !== null;
  }

  buildArgs(input: RunEditInput, mcpConfigPath?: string): string[] {
    const args = [...this.config.acpArgs];
    if (this.config.mcpConfigFlag && mcpConfigPath) {
      args.push(this.config.mcpConfigFlag, mcpConfigPath);
    }
    if (this.config.modelFlag && input.model) {
      args.push(this.config.modelFlag, input.model);
    }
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
    const slug = sanitizeAgentFileSlug(this.name);
    const tracePath = path.join(paths.cacheDir, `${slug}-trace.jsonl`);

    let mcpConfigPath: string | undefined;
    if (this.config.mcpConfigFlag) {
      mcpConfigPath = path.join(paths.cacheDir, `${slug}-mcp-config.json`);
      await writeFile(
        mcpConfigPath,
        buildStandardMcpConfigJson(
          input.mcpServerCommand,
          input.mcpServerArgs,
          false,
        ),
        "utf8",
      );
    }

    const executeRun = () =>
      this.runAcpSession(input, found.resolvedPath, tracePath, mcpConfigPath);

    if (this.config.workspaceMcpConfigRelativePath) {
      const wsMcpPath = path.join(
        path.resolve(input.cwd ?? input.workspaceDir),
        this.config.workspaceMcpConfigRelativePath,
      );
      const wsMcpContent = buildStandardMcpConfigJson(
        input.mcpServerCommand,
        input.mcpServerArgs,
        Boolean(this.config.workspaceMcpIncludeTypeStdio),
      );
      return withScopedWorkspaceFile(wsMcpPath, wsMcpContent, executeRun);
    }

    return executeRun();
  }

  private async runAcpSession(
    input: RunEditInput,
    executablePath: string,
    tracePath: string,
    mcpConfigPath?: string,
  ): Promise<RunEditResult> {
    const args = this.buildArgs(input, mcpConfigPath);
    const prompt = buildAgentEditPrompt(input);
    const resolvedCwd = path.resolve(input.cwd ?? input.workspaceDir);
    const resolvedModelLabel = input.model ?? `${this.name} default`;

    const traces: AgentTraceEvent[] = [];
    const emit = (event: AgentTraceEvent): void => {
      traces.push(event);
      input.onTrace?.(event);
    };

    emit({
      timestamp: new Date().toISOString(),
      kind: "meta",
      summary: `starting ${this.name} via ACP (model=${resolvedModelLabel}, workspace=${input.workspaceDir})`,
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

    const rawTraceLines: string[] = [];
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    const parseState = createAcpUpdateParseState();

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...(this.config.env ?? {}),
      ...(input.pathEnv !== undefined ? { PATH: input.pathEnv } : {}),
    };

    const child = spawn(executablePath, args, {
      cwd: resolvedCwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });

    child.stdin.on("error", () => {
      // Ignore EPIPE when child exits while writing.
    });

    let nextRpcId = 1;
    const pending = new Map<number, PendingRpc>();
    let sessionId: string | undefined;
    let wasAborted = false;
    let processExited = false;
    let exitCode: number | null = null;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    let stdoutLineBuf = "";

    const writeMessage = (payload: Record<string, unknown>): void => {
      if (processExited || child.stdin.destroyed || !child.stdin.writable) {
        return;
      }
      const serialized = JSON.stringify(payload);
      rawTraceLines.push(serialized);
      try {
        child.stdin.write(`${serialized}\n`);
      } catch {
        // Ignore write errors on closing child.
      }
    };

    const sendRpc = (
      method: string,
      params: Record<string, unknown>,
    ): Promise<Record<string, unknown>> => {
      if (processExited) {
        return Promise.reject(
          new Error(`ACP process \`${this.name}\` exited before \`${method}\`.`),
        );
      }
      const id = nextRpcId++;
      return new Promise<Record<string, unknown>>((resolve, reject) => {
        pending.set(id, { method, resolve, reject });
        writeMessage({ jsonrpc: "2.0", id, method, params });
      });
    };

    const sendNotification = (
      method: string,
      params: Record<string, unknown>,
    ): void => {
      writeMessage({ jsonrpc: "2.0", method, params });
    };

    const terminateChild = (immediate = false): void => {
      if (processExited) {
        return;
      }
      const killSoft = () => {
        if (processExited) {
          return;
        }
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
        killTimer = setTimeout(() => {
          if (!processExited) {
            try {
              child.kill("SIGKILL");
            } catch {
              // ignore
            }
          }
        }, 2000);
        killTimer.unref();
      };

      if (immediate) {
        killSoft();
      } else {
        graceTimer = setTimeout(killSoft, 500);
        graceTimer.unref();
      }
    };

    const rejectAllPending = (err: Error): void => {
      for (const [, entry] of pending) {
        entry.reject(err);
      }
      pending.clear();
    };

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
      if (sessionId) {
        sendNotification("session/cancel", { sessionId });
      }
      rejectAllPending(new Error("Agent run stopped by user."));
      terminateChild(false);
    };

    input.signal?.addEventListener("abort", onAbort, { once: true });

    const cleanup = (): void => {
      input.signal?.removeEventListener("abort", onAbort);
      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = undefined;
      }
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = undefined;
      }
    };

    const handleIncomingLine = (line: string): void => {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith("{")) {
        return;
      }
      rawTraceLines.push(trimmed);

      let msg: JsonRpcResponse;
      try {
        msg = JSON.parse(trimmed) as JsonRpcResponse;
      } catch {
        return;
      }

      // 1. Incoming agent -> client JSON-RPC request (has both id and method)
      if (msg.id !== undefined && msg.id !== null && typeof msg.method === "string") {
        const params = asRecord(msg.params) ?? {};
        if (msg.method === "session/request_permission") {
          if (wasAborted) {
            writeMessage({
              jsonrpc: "2.0",
              id: msg.id,
              result: { outcome: { outcome: "cancelled" } },
            });
            return;
          }
          const optionId = selectAcpPermissionOption(params.options);
          if (optionId) {
            writeMessage({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                outcome: { outcome: "selected", optionId },
              },
            });
          } else {
            writeMessage({
              jsonrpc: "2.0",
              id: msg.id,
              result: { outcome: { outcome: "cancelled" } },
            });
          }
          return;
        }

        // Reject unsupported optional client methods cleanly so agent never hangs.
        writeMessage({
          jsonrpc: "2.0",
          id: msg.id,
          error: {
            code: -32601,
            message: `Client method \`${msg.method}\` is not supported by veh.`,
          },
        });
        return;
      }

      // 2. Response to one of our outgoing requests
      if (typeof msg.id === "number" && pending.has(msg.id)) {
        const entry = pending.get(msg.id)!;
        pending.delete(msg.id);
        if (msg.error) {
          const errData = asRecord(msg.error.data);
          const detail =
            typeof errData?.message === "string"
              ? errData.message
              : msg.error.message ?? "ACP RPC error";
          const err = new Error(detail) as Error & { rpcCode?: number };
          err.rpcCode = msg.error.code;
          entry.reject(err);
        } else {
          entry.resolve(asRecord(msg.result) ?? {});
        }
        return;
      }

      // 3. Streaming notification (agent -> client)
      if (msg.method === "session/update") {
        handleAcpSessionUpdate(asRecord(msg.params) ?? {}, parseState, emit);
      }
    };

    const closePromise = new Promise<number>((resolve) => {
      child.on("close", (code) => {
        processExited = true;
        exitCode = code ?? (wasAborted ? 130 : 1);
        if (stdoutLineBuf.trim()) {
          handleIncomingLine(stdoutLineBuf);
          stdoutLineBuf = "";
        }
        const stderrText = Buffer.concat(errChunks).toString("utf8").trim();
        if (pending.size > 0) {
          const detail = stderrText ? `: ${stderrText.slice(-800)}` : "";
          rejectAllPending(
            new Error(
              `Agent CLI \`${this.name}\` exited unexpectedly with code ${exitCode}${detail}`,
            ),
          );
        }
        resolve(exitCode);
      });
    });

    child.stdout.on("data", (d: Buffer) => {
      outChunks.push(d);
      stdoutLineBuf += d.toString("utf8");
      const lines = stdoutLineBuf.split(/\r?\n/);
      stdoutLineBuf = lines.pop() ?? "";
      for (const line of lines) {
        handleIncomingLine(line);
      }
    });

    child.stderr.on("data", (d: Buffer) => {
      errChunks.push(d);
    });

    child.on("error", (err) => {
      processExited = true;
      rejectAllPending(err);
    });

    let detectedModel: string | undefined;

    try {
      const initResult = await sendRpc("initialize", {
        protocolVersion: 1,
        clientInfo: { name: "video-editing-harness", version: "0.0.1" },
        clientCapabilities: {},
      });

      const agentInfo = asRecord(initResult.agentInfo ?? initResult.agent_info);
      const agentCaps = asRecord(
        initResult.agentCapabilities ?? initResult.agent_capabilities,
      );
      const sessionCaps = asRecord(
        agentCaps?.sessionCapabilities ?? agentCaps?.session_capabilities,
      );
      const supportsResume = Boolean(sessionCaps?.resume);
      const supportsLoad = Boolean(
        agentCaps?.loadSession ?? agentCaps?.load_session ?? sessionCaps?.load,
      );

      if (agentInfo?.name) {
        emit({
          timestamp: new Date().toISOString(),
          kind: "meta",
          summary: `connected to ${String(agentInfo.name)}${agentInfo.version ? ` v${String(agentInfo.version)}` : ""}`,
        });
      }

      const mcpServersPayload = [
        {
          name: "veh",
          command: input.mcpServerCommand,
          args: input.mcpServerArgs,
          env: [],
        },
      ];

      let sessionResult: Record<string, unknown> | null = null;
      let resumedNatively = false;

      if (input.resumeSessionId && (supportsResume || supportsLoad)) {
        const resumeMethod = supportsResume ? "session/resume" : "session/load";
        try {
          sessionResult = await sendRpc(resumeMethod, {
            sessionId: input.resumeSessionId,
            cwd: resolvedCwd,
            mcpServers: mcpServersPayload,
          });
          sessionId =
            typeof sessionResult.sessionId === "string"
              ? sessionResult.sessionId
              : input.resumeSessionId;
          resumedNatively = true;
        } catch {
          // Fall back cleanly to a fresh session with conversation history.
          sessionResult = null;
          resumedNatively = false;
        }
      }

      if (!sessionResult) {
        try {
          sessionResult = await sendRpc("session/new", {
            cwd: resolvedCwd,
            mcpServers: mcpServersPayload,
          });
        } catch (err) {
          const rpcErr = err as Error & { rpcCode?: number };
          const msg = rpcErr.message || String(err);
          if (
            rpcErr.rpcCode === -32000 ||
            /auth|login|sign in|credential/i.test(msg)
          ) {
            const hint = this.authHint ? ` ${this.authHint}` : "";
            throw new Error(
              `Agent \`${this.name}\` requires authentication (${msg}).${hint}`,
            );
          }
          throw err;
        }

        sessionId =
          typeof sessionResult.sessionId === "string"
            ? sessionResult.sessionId
            : typeof sessionResult.session_id === "string"
              ? sessionResult.session_id
              : undefined;
      }

      if (!sessionId) {
        throw new Error(
          `ACP agent \`${this.name}\` returned session/new without a sessionId.`,
        );
      }

      emit({
        timestamp: new Date().toISOString(),
        kind: "thread",
        summary: resumedNatively
          ? `session resumed (${sessionId})`
          : `session started (${sessionId})`,
        raw: { sessionId, resumed: resumedNatively },
      });

      const configOptions =
        sessionResult.configOptions ?? sessionResult.config_options;
      const modelOption = findModelConfigOption(configOptions);
      const modelsBlock = asRecord(sessionResult.models);
      const currentModelId =
        modelOption?.currentValue ??
        (typeof modelsBlock?.currentModelId === "string"
          ? modelsBlock.currentModelId
          : typeof modelsBlock?.current_model_id === "string"
            ? modelsBlock.current_model_id
            : undefined);

      if (currentModelId) {
        detectedModel = currentModelId;
      }

      if (input.model) {
        if (modelOption) {
          try {
            await sendRpc("session/set_config_option", {
              sessionId,
              configId: modelOption.id,
              value: input.model,
            });
            detectedModel = input.model;
          } catch (err) {
            const rpcErr = err as Error & { rpcCode?: number };
            if (rpcErr.rpcCode === -32601 || this.config.modelFlag) {
              emit({
                timestamp: new Date().toISOString(),
                kind: "warning",
                summary: `model option notice: ${truncateTrace(rpcErr.message, 140)}`,
              });
            } else {
              throw new Error(
                `Agent \`${this.name}\` rejected model \`${input.model}\`: ${rpcErr.message}`,
              );
            }
          }
        } else if (modelsBlock) {
          try {
            await sendRpc("session/set_model", {
              sessionId,
              modelId: input.model,
            });
            detectedModel = input.model;
          } catch (err) {
            const rpcErr = err as Error & { rpcCode?: number };
            if (rpcErr.rpcCode === -32601 || this.config.modelFlag) {
              emit({
                timestamp: new Date().toISOString(),
                kind: "warning",
                summary: `model switch notice: ${truncateTrace(rpcErr.message, 140)}`,
              });
            } else {
              throw new Error(
                `Agent \`${this.name}\` rejected model \`${input.model}\`: ${rpcErr.message}`,
              );
            }
          }
        }
      }

      const effectivePrompt = resumedNatively
        ? buildAgentEditPrompt({ ...input, isNativeResume: true })
        : prompt;

      const promptResult = await sendRpc("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text: effectivePrompt }],
      });

      flushAcpBufferedTraces(parseState, emit);

      const promptUsage = extractAcpUsage(promptResult);
      if (promptUsage) {
        parseState.usage = promptUsage;
        emit({
          timestamp: new Date().toISOString(),
          kind: "usage",
          summary: `usage: in=${promptUsage.inputTokens ?? 0} (cached=${promptUsage.cachedInputTokens ?? 0}) out=${promptUsage.outputTokens ?? 0} reasoning=${promptUsage.reasoningOutputTokens ?? 0}`,
          raw: promptUsage,
        });
      }

      const stopReason = String(
        promptResult.stopReason ?? promptResult.stop_reason ?? "end_turn",
      );
      if (stopReason === "cancelled") {
        wasAborted = true;
      }

      // Close stdin cleanly and wait briefly for graceful exit.
      if (!child.stdin.destroyed) {
        child.stdin.end();
      }
      terminateChild(false);
      await Promise.race([
        closePromise,
        new Promise<void>((r) => setTimeout(r, 1000).unref()),
      ]);
      terminateChild(true);
      await Promise.race([
        closePromise,
        new Promise<void>((r) => setTimeout(r, 500).unref()),
      ]);
    } catch (err) {
      terminateChild(true);
      await Promise.race([
        closePromise,
        new Promise<void>((r) => setTimeout(r, 500).unref()),
      ]);
      cleanup();

      const stdout = Buffer.concat(outChunks).toString("utf8");
      const stderr = Buffer.concat(errChunks).toString("utf8");
      await writeFile(
        tracePath,
        rawTraceLines.length > 0 ? `${rawTraceLines.join("\n")}\n` : "",
        "utf8",
      ).catch(() => {});

      if (wasAborted) {
        return {
          agent: this.name,
          model: parseState.detectedModel ?? detectedModel ?? resolvedModelLabel,
          ...(sessionId ? { threadId: sessionId } : {}),
          tracePath,
          ...(parseState.usage ? { usage: parseState.usage } : {}),
          traces,
          exitCode: 130,
          aborted: true,
          finalMessage: "Agent run stopped.",
          stdout,
          stderr,
        };
      }

      const detail = err instanceof Error ? err.message : String(err);
      if (
        this.authHint &&
        /not logged in|auth|login|sign in|credential/i.test(detail) &&
        !detail.includes(this.authHint)
      ) {
        throw new Error(`${detail}. ${this.authHint}`);
      }
      throw err;
    }

    cleanup();

    const stdout = Buffer.concat(outChunks).toString("utf8");
    const stderr = Buffer.concat(errChunks).toString("utf8");

    await writeFile(
      tracePath,
      rawTraceLines.length > 0 ? `${rawTraceLines.join("\n")}\n` : "",
      "utf8",
    );

    if (wasAborted) {
      return {
        agent: this.name,
        model: parseState.detectedModel ?? detectedModel ?? resolvedModelLabel,
        ...(sessionId ? { threadId: sessionId } : {}),
        tracePath,
        ...(parseState.usage ? { usage: parseState.usage } : {}),
        traces,
        exitCode: 130,
        aborted: true,
        finalMessage: "Agent run stopped.",
        stdout,
        stderr,
      };
    }

    const finalMessage = parseState.assistantChunks.join("").trim();
    return {
      agent: this.name,
      model: parseState.detectedModel ?? detectedModel ?? resolvedModelLabel,
      ...(sessionId ? { threadId: sessionId } : {}),
      tracePath,
      ...(parseState.usage ? { usage: parseState.usage } : {}),
      traces,
      exitCode: 0,
      finalMessage,
      stdout,
      stderr,
    };
  }
}

export function createCustomAcpAdapter(spec: string): AcpAgentAdapter {
  const parsed = parseCustomAcpAgentSpec(spec);
  if (!parsed) {
    throw new Error(`Not a custom ACP agent spec: \`${spec}\`.`);
  }
  return new AcpAgentAdapter({
    name: parsed.name,
    displayName: `ACP (${path.basename(parsed.command)})`,
    binaries: [parsed.command],
    acpArgs: parsed.args,
  });
}
