import type { AgentTraceEvent } from "@shilp/agents";
import type { StudioChatMessage } from "../../shared/types.js";

export interface AgentToolStep {
  type: "tool";
  id: string;
  rawToolName: string;
  label: string;
  argsPreview?: string;
  rawArgs?: string;
  status: "running" | "completed" | "error";
  error?: string;
  startedAt: string;
  endedAt?: string;
  durationMs?: number;
}

export interface AgentThoughtStep {
  type: "thought";
  id: string;
  text: string;
  timestamp: string;
}

export interface AgentNoteStep {
  type: "note";
  id: string;
  kind: "plan" | "warning" | "narration";
  text: string;
  timestamp: string;
}

export type AgentLoopStep = AgentToolStep | AgentThoughtStep | AgentNoteStep;

export interface AgentRunView {
  steps: AgentLoopStep[];
  toolCount: number;
  thoughtCount: number;
  activeToolLabel: string | null;
  isThinking: boolean;
  elapsedMs: number | null;
  rawCount: number;
}

const TOOL_LABELS: Record<string, string> = {
  analyze_video: "Analyze video & transcribe",
  get_transcript: "Read transcript",
  get_edl: "Inspect rough-cut EDL",
  apply_edl_ops: "Update rough-cut EDL",
  render_rough_cut: "Render rough cut",
  run_ffprobe: "Inspect media streams",
  run_ffmpeg: "Process media with FFmpeg",
  track_faces: "Track speaker faces",
  reframe_video: "Reframe video",
  render_contact_sheet: "Render visual contact sheet",
  search_stock_broll: "Search stock B-roll",
  download_stock_broll: "Download stock B-roll",
  capture_web_broll: "Capture web demo",
  render_html_asset: "Render graphic asset",
  get_broll_plan: "Inspect B-roll plan",
  apply_broll_ops: "Update B-roll placements",
  render_broll: "Composite B-roll",
  list_versions: "Inspect version tree",
  get_version: "Inspect version details",
  init_hyperframes_composition: "Scaffold HyperFrames composition",
  sync_hyperframes_context: "Sync HyperFrames context",
  read_hyperframes_file: "Read composition file",
  write_hyperframes_file: "Edit composition file",
  check_hyperframes: "Validate HyperFrames composition",
  render_hyperframes: "Render HyperFrames video",
  enhance_audio: "Enhance voice & audio mix",
  list_source_clips: "Inspect source clips",
  add_source_clip: "Add source clip",
  assemble_clips: "Assemble multi-clip timeline",
};

export function normalizeToolName(rawName: string): {
  shortName: string;
  label: string;
} {
  const cleaned = rawName
    .trim()
    .replace(/^mcp__shilp__/, "")
    .replace(/^shilp[.:/]/, "")
    .replace(/^mcp\./, "");

  if (TOOL_LABELS[cleaned]) {
    return { shortName: cleaned, label: TOOL_LABELS[cleaned]! };
  }

  // Fallback: turn snake_case or camelCase into readable Title Case
  const human = cleaned
    .replace(/[_-]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
  const capitalized = human
    ? `${human[0]!.toUpperCase()}${human.slice(1)}`
    : rawName;

  return { shortName: cleaned || rawName, label: capitalized };
}

function summarizeArgsObject(rawArgs: string): string | undefined {
  const trimmed = rawArgs.trim();
  if (!trimmed || trimmed === "{}") {
    return undefined;
  }
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return trimmed.slice(0, 90);
    }
    const skip = new Set(["workspaceDir", "videoPath", "content", "html"]);
    const parts: string[] = [];
    for (const [k, v] of Object.entries(parsed)) {
      if (skip.has(k) || v === undefined || v === null) {
        continue;
      }
      if (Array.isArray(v)) {
        parts.push(`${k}: ${v.length} item${v.length === 1 ? "" : "s"}`);
      } else if (typeof v === "string") {
        const compact = v.length > 44 ? `${v.slice(0, 41)}…` : v;
        parts.push(`${k}: ${compact}`);
      } else if (typeof v === "number" || typeof v === "boolean") {
        parts.push(`${k}: ${String(v)}`);
      }
      if (parts.length >= 3) {
        break;
      }
    }
    return parts.length > 0 ? parts.join(" · ") : undefined;
  } catch {
    const compact = trimmed.replace(/\s+/g, " ");
    return compact.length > 90 ? `${compact.slice(0, 87)}…` : compact;
  }
}

function parseToolStartSummary(summary: string): {
  rawToolName: string;
  rawArgs?: string;
} {
  const shellMatch = summary.match(/^shell\s*->\s*(.+)$/);
  if (shellMatch) {
    return { rawToolName: "shell", rawArgs: shellMatch[1] };
  }
  const toolMatch = summary.match(/^tool\s*->\s*([^\s(]+)(?:\((.*)\))?$/s);
  if (toolMatch) {
    return {
      rawToolName: toolMatch[1]!,
      rawArgs: toolMatch[2]?.trim() || undefined,
    };
  }
  return { rawToolName: summary.trim() };
}

function parseToolEndSummary(summary: string): {
  rawToolName?: string;
  status: "completed" | "error";
  error?: string;
} {
  const shellMatch = summary.match(/^shell\s*<-\s*exit\s+(\S+)/);
  if (shellMatch) {
    const ok = shellMatch[1] === "0";
    return {
      rawToolName: "shell",
      status: ok ? "completed" : "error",
      ...(ok ? {} : { error: `exit ${shellMatch[1]}` }),
    };
  }
  const toolMatch = summary.match(
    /^tool\s*<-\s*([^\s[]+)(?:\s*\[([^\]]+)\])?(?:\s+error=(.+))?$/s,
  );
  if (toolMatch) {
    const statusText = (toolMatch[2] ?? "completed").toLowerCase();
    const hasErr =
      Boolean(toolMatch[3]) ||
      statusText.includes("fail") ||
      statusText.includes("error") ||
      statusText.includes("cancel");
    return {
      rawToolName: toolMatch[1],
      status: hasErr ? "error" : "completed",
      ...(toolMatch[3] ? { error: toolMatch[3].trim() } : {}),
    };
  }
  return { status: "completed" };
}

function stripPrefix(text: string, prefix: RegExp): string {
  return text.replace(prefix, "").trim();
}

function isLifecycleNoise(tr: AgentTraceEvent): boolean {
  if (tr.kind === "thread" || tr.kind === "usage") {
    return true;
  }
  if (tr.kind === "meta") {
    return /^(starting |connected to |turn started)/i.test(tr.summary.trim());
  }
  return false;
}

export function formatDurationMs(ms: number): string {
  if (ms < 1000) {
    return `${Math.max(1, Math.round(ms))}ms`;
  }
  const sec = ms / 1000;
  if (sec < 60) {
    return `${sec.toFixed(1)}s`;
  }
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${mins}m ${rem}s`;
}

export function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) {
    return `${(n / 1_000_000).toFixed(1)}M`;
  }
  if (n >= 1_000) {
    return `${(n / 1_000).toFixed(1)}k`;
  }
  return String(n);
}

/**
 * Turns a message's flat trace log into a structured, human-readable agent loop
 * timeline (thoughts, paired tool calls with duration & status, plans, warnings).
 */
export function buildAgentRunView(msg: StudioChatMessage): AgentRunView {
  const steps: AgentLoopStep[] = [];
  const openTools: AgentToolStep[] = [];
  const isRunning = msg.status === "running";
  const finalTextNorm = msg.text.replace(/\s+/g, " ").trim().slice(0, 120);

  let toolCount = 0;
  let thoughtCount = 0;

  for (let i = 0; i < msg.traces.length; i++) {
    const tr = msg.traces[i]!;
    if (isLifecycleNoise(tr)) {
      continue;
    }

    if (tr.kind === "reasoning") {
      const text = stripPrefix(tr.summary, /^reasoning:\s*/i);
      if (!text) {
        continue;
      }
      const prev = steps[steps.length - 1];
      if (prev && prev.type === "thought") {
        prev.text = `${prev.text}\n${text}`;
      } else {
        thoughtCount++;
        steps.push({
          type: "thought",
          id: `${msg.id}-th-${i}`,
          text,
          timestamp: tr.timestamp,
        });
      }
      continue;
    }

    if (tr.kind === "tool_start") {
      const { rawToolName, rawArgs } = parseToolStartSummary(tr.summary);
      const { label } = normalizeToolName(rawToolName);
      const step: AgentToolStep = {
        type: "tool",
        id: `${msg.id}-tl-${i}`,
        rawToolName,
        label,
        ...(rawArgs ? { rawArgs, argsPreview: summarizeArgsObject(rawArgs) } : {}),
        status: "running",
        startedAt: tr.timestamp,
      };
      toolCount++;
      steps.push(step);
      openTools.push(step);
      continue;
    }

    if (tr.kind === "tool_end") {
      const parsed = parseToolEndSummary(tr.summary);
      const targetNorm = parsed.rawToolName
        ? normalizeToolName(parsed.rawToolName).shortName
        : null;

      let matchIdx = -1;
      for (let j = openTools.length - 1; j >= 0; j--) {
        const cand = openTools[j]!;
        if (
          !targetNorm ||
          normalizeToolName(cand.rawToolName).shortName === targetNorm
        ) {
          matchIdx = j;
          break;
        }
      }
      if (matchIdx < 0 && openTools.length > 0) {
        matchIdx = openTools.length - 1;
      }

      if (matchIdx >= 0) {
        const matched = openTools.splice(matchIdx, 1)[0]!;
        matched.status = parsed.status;
        matched.endedAt = tr.timestamp;
        if (parsed.error) {
          matched.error = parsed.error;
        }
        const startMs = Date.parse(matched.startedAt);
        const endMs = Date.parse(tr.timestamp);
        if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
          matched.durationMs = endMs - startMs;
        }
      } else {
        const rawToolName = parsed.rawToolName ?? "tool";
        const { label } = normalizeToolName(rawToolName);
        toolCount++;
        steps.push({
          type: "tool",
          id: `${msg.id}-tl-${i}`,
          rawToolName,
          label,
          status: parsed.status,
          ...(parsed.error ? { error: parsed.error } : {}),
          startedAt: tr.timestamp,
          endedAt: tr.timestamp,
        });
      }
      continue;
    }

    if (tr.kind === "meta" && /^plan\b/i.test(tr.summary.trim())) {
      steps.push({
        type: "note",
        id: `${msg.id}-pl-${i}`,
        kind: "plan",
        text: stripPrefix(tr.summary, /^plan(?:\s*\(\d+\))?:\s*/i),
        timestamp: tr.timestamp,
      });
      continue;
    }

    if (tr.kind === "warning") {
      steps.push({
        type: "note",
        id: `${msg.id}-wn-${i}`,
        kind: "warning",
        text: stripPrefix(tr.summary, /^error:\s*/i),
        timestamp: tr.timestamp,
      });
      continue;
    }

    if (tr.kind === "message") {
      const text = stripPrefix(tr.summary, /^message:\s*/i);
      if (!text) {
        continue;
      }
      // Skip duplicate of final assistant reply once completed
      const textNorm = text.replace(/\s+/g, " ").trim().slice(0, 120);
      if (
        !isRunning &&
        finalTextNorm &&
        (finalTextNorm.startsWith(textNorm.replace(/\.\.\.$/, "")) ||
          textNorm.startsWith(finalTextNorm.slice(0, 60)))
      ) {
        continue;
      }
      steps.push({
        type: "note",
        id: `${msg.id}-nt-${i}`,
        kind: "narration",
        text,
        timestamp: tr.timestamp,
      });
    }
  }

  // If the overall run is no longer running, mark any dangling open tools as completed/error
  if (!isRunning) {
    for (const open of openTools) {
      open.status = msg.status === "error" ? "error" : "completed";
    }
  }

  const activeTool = isRunning ? openTools[openTools.length - 1] ?? null : null;
  const lastStep = steps[steps.length - 1];
  const isThinking =
    isRunning &&
    !activeTool &&
    (lastStep?.type === "thought" || steps.length === 0);

  let elapsedMs: number | null = null;
  if (msg.traces.length >= 2) {
    const first = Date.parse(msg.traces[0]!.timestamp);
    const last = Date.parse(msg.traces[msg.traces.length - 1]!.timestamp);
    if (Number.isFinite(first) && Number.isFinite(last) && last >= first) {
      elapsedMs = last - first;
    }
  }

  return {
    steps,
    toolCount,
    thoughtCount,
    activeToolLabel: activeTool?.label ?? null,
    isThinking,
    elapsedMs,
    rawCount: msg.traces.length,
  };
}
