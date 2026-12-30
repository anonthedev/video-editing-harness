import { createCustomAcpAdapter, parseCustomAcpAgentSpec } from "./acp.js";
import {
  ACP_AGENT_PROFILES,
  createAcpProfileAdapter,
  type AcpBuiltInAgentName,
} from "./acp-profiles.js";
import { AmpAdapter } from "./amp.js";
import { ClaudeAdapter } from "./claude.js";
import { CodexAdapter } from "./codex.js";
import { CursorAdapter } from "./cursor.js";
import { GooseAdapter } from "./goose.js";
import {
  BUILT_IN_AGENT_NAMES,
  type AgentAdapter,
  type AgentInfo,
  type BuiltInAgentName,
} from "./types.js";
import { findFirstExecutableOnPath } from "./which.js";

const ADAPTERS: Record<BuiltInAgentName, () => AgentAdapter> = {
  codex: () => new CodexAdapter(),
  claude: () => new ClaudeAdapter(),
  opencode: () => createAcpProfileAdapter("opencode"),
  antigravity: () => createAcpProfileAdapter("antigravity"),
  cursor: () => new CursorAdapter(),
  gemini: () => createAcpProfileAdapter("gemini"),
  copilot: () => createAcpProfileAdapter("copilot"),
  kiro: () => createAcpProfileAdapter("kiro"),
  goose: () => new GooseAdapter(),
  amp: () => new AmpAdapter(),
  droid: () => createAcpProfileAdapter("droid"),
  qwen: () => createAcpProfileAdapter("qwen"),
  cline: () => createAcpProfileAdapter("cline"),
  kilo: () => createAcpProfileAdapter("kilo"),
  vibe: () => createAcpProfileAdapter("vibe"),
  auggie: () => createAcpProfileAdapter("auggie"),
  kimi: () => createAcpProfileAdapter("kimi"),
  junie: () => createAcpProfileAdapter("junie"),
  devin: () => createAcpProfileAdapter("devin"),
  pi: () => createAcpProfileAdapter("pi"),
};

const ALIASES: Record<string, BuiltInAgentName> = (() => {
  const map: Record<string, BuiltInAgentName> = {
    "claude-code": "claude",
    "cursor-agent": "cursor",
    "grok-build": "cursor",
  };
  for (const key of Object.keys(ACP_AGENT_PROFILES) as AcpBuiltInAgentName[]) {
    const profile = ACP_AGENT_PROFILES[key];
    for (const alias of profile.aliases ?? []) {
      map[alias.toLowerCase()] = key;
    }
  }
  return map;
})();

export function listSupportedAgents(): BuiltInAgentName[] {
  return [...BUILT_IN_AGENT_NAMES];
}

export function getAgentAdapter(name: string): AgentAdapter {
  const trimmed = name.trim();
  if (parseCustomAcpAgentSpec(trimmed)) {
    return createCustomAcpAdapter(trimmed);
  }

  const normalized = trimmed.toLowerCase();
  const canonical =
    (normalized in ADAPTERS
      ? (normalized as BuiltInAgentName)
      : ALIASES[normalized]) ?? null;

  if (!canonical) {
    throw new Error(
      `Unsupported agent \`${name}\`. Supported agents: ${listSupportedAgents().join(", ")}, or custom ACP via \`acp:<command> [args...]\`.`,
    );
  }
  return ADAPTERS[canonical]();
}

export function getAgentInfo(
  adapter: AgentAdapter,
  pathEnv?: string,
): AgentInfo {
  const binaries = adapter.binaries
    ? [...adapter.binaries]
    : [adapter.binary];
  const resolved = adapter.resolveBinary
    ? adapter.resolveBinary(pathEnv)
    : findFirstExecutableOnPath(binaries, pathEnv);
  const available = resolved !== null || adapter.isAvailable(pathEnv);

  return {
    name: adapter.name,
    displayName: adapter.displayName ?? adapter.name,
    binary: resolved?.binary ?? adapter.binary,
    binaries,
    transport: adapter.transport ?? "cli",
    aliases: adapter.aliases ? [...adapter.aliases] : [],
    available,
    resolvedPath: resolved?.resolvedPath ?? null,
    ...(adapter.authHint ? { authHint: adapter.authHint } : {}),
  };
}

export function listAgentInfo(pathEnv?: string): AgentInfo[] {
  return listSupportedAgents().map((name) =>
    getAgentInfo(getAgentAdapter(name), pathEnv),
  );
}

export function resolveDefaultAgent(pathEnv?: string): BuiltInAgentName {
  for (const name of BUILT_IN_AGENT_NAMES) {
    if (getAgentAdapter(name).isAvailable(pathEnv)) {
      return name;
    }
  }
  return "codex";
}

export function assertAgentAvailable(
  name: string,
  pathEnv?: string,
): AgentAdapter {
  const adapter = getAgentAdapter(name);
  if (!adapter.isAvailable(pathEnv)) {
    const binaries = adapter.binaries ? [...adapter.binaries] : [adapter.binary];
    const binaryNote =
      binaries.length === 1 && binaries[0] === adapter.name
        ? ""
        : ` (expected binary: ${binaries.join(" or ")})`;
    throw new Error(
      `Agent CLI \`${adapter.name}\` is not available on PATH${binaryNote}.`,
    );
  }
  return adapter;
}
