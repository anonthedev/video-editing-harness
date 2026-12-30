import { AcpAgentAdapter, type AcpAdapterConfig } from "./acp.js";
import type { BuiltInAgentName } from "./types.js";

export type AcpBuiltInAgentName = Exclude<
  BuiltInAgentName,
  "codex" | "claude" | "cursor" | "amp" | "goose"
>;

export const ACP_AGENT_PROFILES: Record<AcpBuiltInAgentName, AcpAdapterConfig> = {
  opencode: {
    name: "opencode",
    displayName: "OpenCode",
    binaries: ["opencode"],
    acpArgs: ["acp"],
    authHint: "Run `opencode auth login` in your terminal first.",
  },
  antigravity: {
    name: "antigravity",
    displayName: "Antigravity",
    binaries: ["agy"],
    acpArgs: ["acp", "--dangerously-skip-permissions"],
    aliases: ["agy"],
    authHint: "Run `agy login` in your terminal first.",
  },
  gemini: {
    name: "gemini",
    displayName: "Gemini CLI",
    binaries: ["gemini"],
    acpArgs: ["--acp", "--approval-mode=yolo"],
    aliases: ["gemini-cli"],
    modelFlag: "-m",
    authHint: "Run `gemini` to sign in (or set GEMINI_API_KEY).",
  },
  copilot: {
    name: "copilot",
    displayName: "GitHub Copilot",
    binaries: ["copilot"],
    acpArgs: ["--acp", "--stdio", "--allow-all"],
    aliases: ["github-copilot"],
    modelFlag: "--model",
    authHint: "Run `copilot login` in your terminal first.",
  },
  kiro: {
    name: "kiro",
    displayName: "Kiro CLI",
    binaries: ["kiro-cli"],
    acpArgs: ["acp"],
    aliases: ["kiro-cli"],
    authHint: "Run `kiro-cli login` in your terminal first.",
  },
  droid: {
    name: "droid",
    displayName: "Factory Droid",
    binaries: ["droid"],
    acpArgs: ["exec", "--output-format", "acp-daemon"],
    aliases: ["factory", "factory-droid"],
    workspaceMcpConfigRelativePath: ".factory/mcp.json",
    workspaceMcpIncludeTypeStdio: true,
    env: {
      DROID_DISABLE_AUTO_UPDATE: "true",
      FACTORY_DROID_AUTO_UPDATE_ENABLED: "false",
    },
    authHint: "Run `droid` to authenticate first.",
  },
  qwen: {
    name: "qwen",
    displayName: "Qwen Code",
    binaries: ["qwen", "qwen-code"],
    acpArgs: ["--acp", "--yolo"],
    aliases: ["qwen-code"],
    modelFlag: "-m",
    authHint: "Run `qwen` to authenticate first.",
  },
  cline: {
    name: "cline",
    displayName: "Cline",
    binaries: ["cline"],
    acpArgs: ["--acp"],
    authHint: "Run `cline auth` in your terminal first.",
  },
  kilo: {
    name: "kilo",
    displayName: "Kilo Code",
    binaries: ["kilo", "kilocode"],
    acpArgs: ["acp"],
    aliases: ["kilocode"],
    authHint: "Run `kilo auth` in your terminal first.",
  },
  vibe: {
    name: "vibe",
    displayName: "Mistral Vibe",
    binaries: ["vibe-acp"],
    acpArgs: [],
    aliases: ["mistral-vibe", "vibe-acp"],
    authHint: "Run `vibe` to configure Mistral authentication first.",
  },
  auggie: {
    name: "auggie",
    displayName: "Auggie CLI",
    binaries: ["auggie"],
    acpArgs: ["--acp"],
    aliases: ["augment"],
    mcpConfigFlag: "--mcp-config",
    env: {
      AUGMENT_DISABLE_AUTO_UPDATE: "1",
    },
    authHint: "Run `auggie login` in your terminal first.",
  },
  kimi: {
    name: "kimi",
    displayName: "Kimi Code",
    binaries: ["kimi", "kimi-code"],
    acpArgs: ["acp"],
    aliases: ["kimi-code"],
    authHint: "Run `kimi login` in your terminal first.",
  },
  junie: {
    name: "junie",
    displayName: "JetBrains Junie",
    binaries: ["junie"],
    acpArgs: ["--acp=true"],
    authHint: "Run `junie` to sign in with JetBrains first.",
  },
  devin: {
    name: "devin",
    displayName: "Devin CLI",
    binaries: ["devin"],
    acpArgs: ["acp"],
    authHint: "Run `devin login` in your terminal first.",
  },
  pi: {
    name: "pi",
    displayName: "Pi Coding Agent",
    binaries: ["pi-acp"],
    acpArgs: [],
    aliases: ["pi-acp"],
    authHint: "Configure your Pi provider credentials first.",
  },
};

export function createAcpProfileAdapter(
  name: AcpBuiltInAgentName,
): AcpAgentAdapter {
  return new AcpAgentAdapter(ACP_AGENT_PROFILES[name]);
}
