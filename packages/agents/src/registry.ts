import { ClaudeAdapter } from "./claude.js";
import { CodexAdapter } from "./codex.js";
import type { AgentAdapter, AgentName } from "./types.js";

const ADAPTERS: Record<AgentName, () => AgentAdapter> = {
  codex: () => new CodexAdapter(),
  claude: () => new ClaudeAdapter(),
};

export function listSupportedAgents(): AgentName[] {
  return ["codex", "claude"];
}

export function getAgentAdapter(name: string): AgentAdapter {
  const normalized = name.trim().toLowerCase() as AgentName;
  const factory = ADAPTERS[normalized];
  if (!factory) {
    throw new Error(
      `Unsupported agent \`${name}\`. Supported agents: ${listSupportedAgents().join(", ")}.`,
    );
  }
  return factory();
}

export function assertAgentAvailable(
  name: string,
  pathEnv?: string,
): AgentAdapter {
  const adapter = getAgentAdapter(name);
  if (!adapter.isAvailable(pathEnv)) {
    throw new Error(`Agent CLI \`${adapter.name}\` is not available on PATH.`);
  }
  return adapter;
}
