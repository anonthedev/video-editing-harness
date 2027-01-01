import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { bundledRnnoiseModelPath } from "./audio.js";
import { tryResolveEnvKey } from "./env.js";
import { defaultYuNetModelPath } from "./faces.js";
import { runProcess } from "./ffmpeg.js";
import { detectVideoEncoders, type DetectedEncoderInfo } from "./hwaccel.js";
import {
  assertHyperframesNodeVersion,
  resolveHyperframesNodeBin,
} from "./hyperframes.js";

const require = createRequire(import.meta.url);

export type DoctorCheckStatus = "ok" | "warn" | "fail";

export interface DoctorCheckItem {
  id: string;
  category: "runtime" | "media" | "models" | "keys" | "agents";
  label: string;
  status: DoctorCheckStatus;
  summary: string;
  detail?: string;
  fixHint?: string;
}

export interface DoctorAgentSummary {
  name: string;
  displayName: string;
  binary: string;
  transport: string;
  available: boolean;
  resolvedPath: string | null;
  authHint?: string;
}

export interface DoctorReport {
  ok: boolean;
  timestamp: string;
  platform: string;
  arch: string;
  nodeVersion: string;
  preferredEncoder: string;
  encoders: DetectedEncoderInfo[];
  availableAgents: string[];
  checks: DoctorCheckItem[];
  summary: {
    ok: number;
    warn: number;
    fail: number;
  };
}

function checkAgentAuthHeuristic(agentName: string): string | undefined {
  const home = os.homedir();
  switch (agentName) {
    case "codex":
      return existsSync(path.join(process.env.CODEX_HOME ?? path.join(home, ".codex"), "auth.json"))
        ? "auth.json present"
        : "no ~/.codex/auth.json detected";
    case "claude":
      return existsSync(path.join(home, ".claude"))
        ? "~/.claude present"
        : undefined;
    case "opencode":
      return existsSync(path.join(home, ".local/share/opencode/auth.json")) ||
        existsSync(path.join(home, ".config/opencode"))
        ? "config present"
        : undefined;
    case "cursor":
      return existsSync(path.join(home, ".cursor"))
        ? "~/.cursor present"
        : undefined;
    default:
      return undefined;
  }
}

export async function runDoctor(options?: {
  searchDirs?: string[];
  agents?: DoctorAgentSummary[];
  forceEncoderProbe?: boolean;
}): Promise<DoctorReport> {
  const checks: DoctorCheckItem[] = [];
  const searchDirs = options?.searchDirs;

  // 1. Node.js runtime + HyperFrames >=22.19.0 binary resolution
  const currentNode = process.versions.node;
  let currentSupported = true;
  try {
    assertHyperframesNodeVersion(currentNode);
  } catch {
    currentSupported = false;
  }
  let hfNodeDetail: string | undefined;
  let hfNodeOk = currentSupported;
  if (!currentSupported) {
    try {
      const altBin = resolveHyperframesNodeBin();
      hfNodeOk = true;
      hfNodeDetail = `Current Node is v${currentNode}; auto-detected Node >=22.19 at ${altBin}`;
    } catch (err) {
      hfNodeDetail = err instanceof Error ? err.message : String(err);
    }
  }
  checks.push({
    id: "node",
    category: "runtime",
    label: "Node.js Runtime",
    status: currentSupported ? "ok" : hfNodeOk ? "warn" : "fail",
    summary: currentSupported
      ? `v${currentNode} (>=22.19.0)`
      : hfNodeOk
        ? `v${currentNode} (fallback Node >=22.19 found)`
        : `v${currentNode} (HyperFrames requires >=22.19.0)`,
    ...(hfNodeDetail ? { detail: hfNodeDetail } : {}),
    ...(!currentSupported
      ? { fixHint: "Install Node >=22.19.0 via nvm/fnm/mise or set HYPERFRAMES_NODE_BIN." }
      : {}),
  });

  // 2. FFmpeg & FFprobe
  let ffmpegVersion = "";
  let ffmpegOk = false;
  try {
    const [ff, fp] = await Promise.all([
      runProcess("ffmpeg", ["-version"]),
      runProcess("ffprobe", ["-version"]),
    ]);
    ffmpegVersion =
      ff.stdout.toString("utf8").split(/\r?\n/)[0]?.trim() ?? "ffmpeg available";
    ffmpegOk = fp.stdout.length > 0;
  } catch {
    ffmpegOk = false;
  }
  checks.push({
    id: "ffmpeg",
    category: "media",
    label: "FFmpeg & FFprobe",
    status: ffmpegOk ? "ok" : "fail",
    summary: ffmpegOk ? ffmpegVersion : "Missing ffmpeg or ffprobe on PATH",
    ...(!ffmpegOk
      ? { fixHint: "Install ffmpeg (e.g. `sudo apt install ffmpeg` or `brew install ffmpeg`)." }
      : {}),
  });

  // 3. Hardware Video Encoders
  const encDetection = await detectVideoEncoders({
    force: options?.forceEncoderProbe,
  });
  const hwAvail = encDetection.encoders.filter((e) => e.hardware && e.available);
  checks.push({
    id: "hwaccel",
    category: "media",
    label: "Hardware H.264 Encoding",
    status: hwAvail.length > 0 ? "ok" : "warn",
    summary:
      hwAvail.length > 0
        ? `GPU ready: ${hwAvail.map((e) => e.label).join(", ")}`
        : "No GPU encoder active — using CPU libx264",
    detail: encDetection.encoders
      .map((e) => `${e.encoder}=${e.available ? "ok" : "unavailable"}`)
      .join(" · "),
    ...(hwAvail.length === 0
      ? { fixHint: "CPU libx264 works everywhere; override with SHILP_VIDEO_ENCODER if you have GPU drivers." }
      : {}),
  });

  // 4. Playwright Chromium
  let chromiumPath = "";
  let chromiumOk = false;
  try {
    const { chromium } = await import("playwright");
    chromiumPath = chromium.executablePath();
    chromiumOk = Boolean(chromiumPath && existsSync(chromiumPath));
  } catch {
    chromiumOk = false;
  }
  checks.push({
    id: "playwright",
    category: "media",
    label: "Playwright Chromium",
    status: chromiumOk ? "ok" : "warn",
    summary: chromiumOk
      ? `Installed (${path.basename(chromiumPath)})`
      : "Chromium browser binary not installed",
    ...(chromiumPath ? { detail: chromiumPath } : {}),
    ...(!chromiumOk
      ? { fixHint: "Run `npx playwright install chromium` for web capture & HTML asset rendering." }
      : {}),
  });

  // 5. Bundled offline AI models
  let sileroOk = false;
  try {
    const avrPath = require.resolve("avr-vad");
    sileroOk = existsSync(avrPath);
  } catch {
    sileroOk = false;
  }
  const modelFiles = [
    ["YuNet face detector", existsSync(defaultYuNetModelPath())],
    ["Silero VAD v5", sileroOk],
    ["RNNoise (BG chatter)", existsSync(bundledRnnoiseModelPath("bd"))],
    ["RNNoise (general)", existsSync(bundledRnnoiseModelPath("sh"))],
  ] as const;
  const missingModels = modelFiles.filter(([, ok]) => !ok);
  checks.push({
    id: "models",
    category: "models",
    label: "Bundled Offline Models",
    status: missingModels.length === 0 ? "ok" : "fail",
    summary:
      missingModels.length === 0
        ? `All ${modelFiles.length} local models present (YuNet, Silero VAD, RNNoise)`
        : `Missing ${missingModels.map(([n]) => n).join(", ")}`,
  });

  // 6. API Keys (presence only — never leak values!)
  const keySpecs: Array<{
    env: string;
    label: string;
    purpose: string;
    recommended?: boolean;
  }> = [
    {
      env: "DEEPGRAM_API_KEY",
      label: "Deepgram ASR",
      purpose: "word-level transcription (`shilp analyze`)",
      recommended: true,
    },
    {
      env: "ELEVENLABS_API_KEY",
      label: "ElevenLabs Voice Isolation",
      purpose: "studio background-voice & noise removal (`shilp audio`)",
      recommended: true,
    },
    {
      env: "PIXABAY_API_KEY",
      label: "Pixabay Stock B-Roll",
      purpose: "stock video & image search",
    },
    {
      env: "PEXELS_API_KEY",
      label: "Pexels Stock B-Roll",
      purpose: "stock video & image search fallback",
    },
  ];

  for (const ks of keySpecs) {
    const present = Boolean(tryResolveEnvKey(ks.env, searchDirs));
    checks.push({
      id: `key_${ks.env.toLowerCase()}`,
      category: "keys",
      label: `${ks.label} (${ks.env})`,
      status: present ? "ok" : "warn",
      summary: present
        ? "Configured"
        : `Not set (optional — needed for ${ks.purpose})`,
      ...(!present
        ? { fixHint: `Add ${ks.env}=... to your .env file.` }
        : {}),
    });
  }

  // 7. Installed Local Coding Agents
  const agents = options?.agents ?? [];
  const availableAgents = agents.filter((a) => a.available);
  if (agents.length > 0) {
    const detailList = availableAgents.map((a) => {
      const authNote = checkAgentAuthHeuristic(a.name);
      return `${a.displayName} (${a.transport}${authNote ? `, ${authNote}` : ""})`;
    });
    checks.push({
      id: "agents",
      category: "agents",
      label: "Local Coding Agents",
      status: availableAgents.length > 0 ? "ok" : "warn",
      summary:
        availableAgents.length > 0
          ? `${availableAgents.length}/${agents.length} installed on PATH`
          : "No supported coding agent CLI found on PATH",
      ...(detailList.length > 0 ? { detail: detailList.join(" · ") } : {}),
      ...(availableAgents.length === 0
        ? {
            fixHint:
              "Install and log in to codex, claude, opencode, agy, cursor-agent, or another supported CLI.",
          }
        : {}),
    });
  }

  const summary = {
    ok: checks.filter((c) => c.status === "ok").length,
    warn: checks.filter((c) => c.status === "warn").length,
    fail: checks.filter((c) => c.status === "fail").length,
  };

  return {
    ok: summary.fail === 0,
    timestamp: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    nodeVersion: `v${currentNode}`,
    preferredEncoder: encDetection.preferred.encoder,
    encoders: encDetection.encoders,
    availableAgents: availableAgents.map((a) => a.name),
    checks,
    summary,
  };
}

export function formatDoctorReport(report: DoctorReport): string {
  const icon = (s: DoctorCheckStatus) =>
    s === "ok" ? "[OK]  " : s === "warn" ? "[WARN]" : "[FAIL]";
  const lines = [
    `shilp doctor — ${report.platform}/${report.arch} · Node ${report.nodeVersion}`,
    "",
  ];
  for (const c of report.checks) {
    lines.push(`${icon(c.status)} ${c.label}: ${c.summary}`);
    if (c.detail) {
      lines.push(`       ${c.detail}`);
    }
    if (c.fixHint && c.status !== "ok") {
      lines.push(`       Fix: ${c.fixHint}`);
    }
  }
  lines.push(
    "",
    `Summary: ${report.summary.ok} ok, ${report.summary.warn} warnings, ${report.summary.fail} failures`,
  );
  return lines.join("\n");
}
