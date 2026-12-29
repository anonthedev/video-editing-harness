import type { EdlDocument, PlannedSegment } from "./schema.js";

export interface DraftPlaybackSegment {
  index: number;
  sourceStartMs: number;
  sourceEndMs: number;
  draftStartMs: number;
  draftEndMs: number;
  durationMs: number;
  wordIds: string[];
}

export interface DraftPlaybackPlan {
  sourceDurationMs: number;
  totalDraftDurationMs: number;
  savedMs: number;
  savedPercent: number;
  segments: DraftPlaybackSegment[];
}

export interface DraftPlaybackPosition {
  draftMs: number;
  segmentIndex: number;
  inGap: boolean;
  skipToSourceMs: number | null;
  reachedEnd: boolean;
}

export function buildDraftPlaybackPlan(
  segments: PlannedSegment[],
  sourceDurationMs: number,
): DraftPlaybackPlan {
  const draftSegments: DraftPlaybackSegment[] = [];
  let cursorMs = 0;

  for (const seg of segments) {
    const durationMs = Math.max(0, Math.round(seg.endMs - seg.startMs));
    if (durationMs <= 0) {
      continue;
    }
    const draftStartMs = cursorMs;
    const draftEndMs = cursorMs + durationMs;
    draftSegments.push({
      index: draftSegments.length,
      sourceStartMs: seg.startMs,
      sourceEndMs: seg.endMs,
      draftStartMs,
      draftEndMs,
      durationMs,
      wordIds: [...seg.wordIds],
    });
    cursorMs = draftEndMs;
  }

  const totalDraftDurationMs = cursorMs;
  const safeSourceDurationMs = Math.max(0, Math.round(sourceDurationMs));
  const savedMs = Math.max(0, safeSourceDurationMs - totalDraftDurationMs);
  const savedPercent =
    safeSourceDurationMs > 0
      ? Math.round((savedMs / safeSourceDurationMs) * 1000) / 10
      : 0;

  return {
    sourceDurationMs: safeSourceDurationMs,
    totalDraftDurationMs,
    savedMs,
    savedPercent,
    segments: draftSegments,
  };
}

export function mapDraftTimeToSourceMs(
  plan: DraftPlaybackPlan,
  draftMs: number,
): number {
  if (plan.segments.length === 0) {
    return 0;
  }
  const clamped = Math.max(0, Math.min(plan.totalDraftDurationMs, draftMs));
  for (const seg of plan.segments) {
    if (clamped < seg.draftEndMs) {
      return seg.sourceStartMs + (clamped - seg.draftStartMs);
    }
  }
  const last = plan.segments[plan.segments.length - 1]!;
  return last.sourceEndMs;
}

export function mapSourceTimeToDraftMs(
  plan: DraftPlaybackPlan,
  sourceMs: number,
  options: { leadMs?: number } = {},
): DraftPlaybackPosition {
  if (plan.segments.length === 0) {
    return {
      draftMs: 0,
      segmentIndex: -1,
      inGap: true,
      skipToSourceMs: null,
      reachedEnd: true,
    };
  }

  const leadMs = Math.max(0, options.leadMs ?? 0);
  const first = plan.segments[0]!;
  if (sourceMs < first.sourceStartMs) {
    return {
      draftMs: 0,
      segmentIndex: 0,
      inGap: true,
      skipToSourceMs: first.sourceStartMs,
      reachedEnd: false,
    };
  }

  for (let i = 0; i < plan.segments.length; i++) {
    const seg = plan.segments[i]!;
    const effectiveEnd = Math.max(seg.sourceStartMs, seg.sourceEndMs - leadMs);

    if (sourceMs >= seg.sourceStartMs && sourceMs < effectiveEnd) {
      return {
        draftMs: seg.draftStartMs + (sourceMs - seg.sourceStartMs),
        segmentIndex: i,
        inGap: false,
        skipToSourceMs: null,
        reachedEnd: false,
      };
    }

    const next = plan.segments[i + 1];
    if (next) {
      if (sourceMs >= effectiveEnd && sourceMs < next.sourceStartMs) {
        return {
          draftMs: next.draftStartMs,
          segmentIndex: i + 1,
          inGap: true,
          skipToSourceMs: next.sourceStartMs,
          reachedEnd: false,
        };
      }
      continue;
    }

    return {
      draftMs: plan.totalDraftDurationMs,
      segmentIndex: i,
      inGap: true,
      skipToSourceMs: null,
      reachedEnd: true,
    };
  }

  return {
    draftMs: plan.totalDraftDurationMs,
    segmentIndex: plan.segments.length - 1,
    inGap: true,
    skipToSourceMs: null,
    reachedEnd: true,
  };
}

function normalizeRecordEntries(record: Record<string, number>): string {
  return JSON.stringify(
    Object.entries(record).sort(([a], [b]) => a.localeCompare(b)),
  );
}

export function isEdlDirtyAgainstVersion(
  workingEdl: EdlDocument | undefined,
  committedEdl: EdlDocument | undefined,
): boolean {
  if (!workingEdl) {
    return false;
  }
  if (!committedEdl) {
    return (
      workingEdl.droppedWordIds.length > 0 ||
      Object.keys(workingEdl.pauseOverridesMs).length > 0 ||
      workingEdl.trimLongPauses ||
      workingEdl.trimBreaths
    );
  }

  const workDrops = [...workingEdl.droppedWordIds].sort();
  const baseDrops = [...committedEdl.droppedWordIds].sort();
  if (workDrops.length !== baseDrops.length) {
    return true;
  }
  for (let i = 0; i < workDrops.length; i++) {
    if (workDrops[i] !== baseDrops[i]) {
      return true;
    }
  }

  if (
    workingEdl.trimLongPauses !== committedEdl.trimLongPauses ||
    workingEdl.trimBreaths !== committedEdl.trimBreaths
  ) {
    return true;
  }

  if (
    normalizeRecordEntries(workingEdl.pauseOverridesMs) !==
    normalizeRecordEntries(committedEdl.pauseOverridesMs)
  ) {
    return true;
  }

  const a = workingEdl.renderOptions;
  const b = committedEdl.renderOptions;
  return (
    a.wordPaddingMs !== b.wordPaddingMs ||
    a.maxPauseMs !== b.maxPauseMs ||
    a.crossfadeMs !== b.crossfadeMs ||
    a.targetLufs !== b.targetLufs ||
    a.normalizeAudio !== b.normalizeAudio ||
    a.minMergeGapMs !== b.minMergeGapMs ||
    a.snapWindowMs !== b.snapWindowMs
  );
}

export interface CompanionAudioSyncInput {
  compositionHasOwnAudio: boolean;
  playerPaused: boolean;
  playerTimeSec: number;
  audioTimeSec: number;
  audioDurationSec: number | null;
  audioPaused: boolean;
  driftThresholdSec?: number;
}

export interface CompanionAudioSyncDecision {
  shouldPlay: boolean;
  shouldPause: boolean;
  seekToSec: number | null;
}

export function computeCompanionAudioSync(
  input: CompanionAudioSyncInput,
): CompanionAudioSyncDecision {
  if (input.compositionHasOwnAudio) {
    return {
      shouldPlay: false,
      shouldPause: !input.audioPaused,
      seekToSec: null,
    };
  }

  const safeTarget = Math.max(0, Number.isFinite(input.playerTimeSec) ? input.playerTimeSec : 0);
  const hasDuration =
    input.audioDurationSec !== null &&
    Number.isFinite(input.audioDurationSec) &&
    input.audioDurationSec > 0;
  const clampedTarget = hasDuration
    ? Math.min(safeTarget, input.audioDurationSec!)
    : safeTarget;

  if (hasDuration && safeTarget >= input.audioDurationSec!) {
    return {
      shouldPlay: false,
      shouldPause: !input.audioPaused,
      seekToSec: null,
    };
  }

  const drift = Math.abs((Number.isFinite(input.audioTimeSec) ? input.audioTimeSec : 0) - clampedTarget);

  if (input.playerPaused) {
    return {
      shouldPlay: false,
      shouldPause: !input.audioPaused,
      seekToSec: drift > 0.08 ? clampedTarget : null,
    };
  }

  const threshold = input.driftThresholdSec ?? 0.18;
  return {
    shouldPlay: input.audioPaused,
    shouldPause: false,
    seekToSec: drift >= threshold ? clampedTarget : null,
  };
}
