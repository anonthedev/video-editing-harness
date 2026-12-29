import {
  DEFAULT_BREATH_FLOOR_DBFS,
  DEFAULT_MAX_PAUSE_MS,
  FILLER_WORDS,
} from "./constants.js";
import { analyzeGapEnergy } from "./rms.js";
import type {
  EdlDocument,
  GapEvent,
  PlannedSegment,
  RmsEnvelope,
  TranscriptDocument,
  VadTimeline,
  WordToken,
} from "./schema.js";

export interface RawAsrWord {
  word: string;
  punctuatedWord?: string;
  startSec: number;
  endSec: number;
  confidence?: number;
  speaker?: number;
}

export interface BuildTranscriptInput {
  provider: string;
  model: string;
  language?: string;
  durationMs: number;
  rawWords: RawAsrWord[];
  rms: RmsEnvelope;
  vad?: VadTimeline;
  minPauseMs?: number;
  breathFloorDbfs?: number;
}

export function normalizeTokenForFillerCheck(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, "")
    .trim();
}

export function isFillerToken(raw: string): boolean {
  const normalized = normalizeTokenForFillerCheck(raw);
  return FILLER_WORDS.has(normalized);
}

export function formatWordId(index: number): string {
  return `w${String(index + 1).padStart(4, "0")}`;
}

export function formatGapId(index: number): string {
  return `g${String(index + 1).padStart(4, "0")}`;
}

export function buildTranscriptDocument(
  input: BuildTranscriptInput,
): TranscriptDocument {
  const minPauseMs = input.minPauseMs ?? DEFAULT_MAX_PAUSE_MS;
  const breathFloorDbfs = input.breathFloorDbfs ?? DEFAULT_BREATH_FLOOR_DBFS;

  const sortedRaw = [...input.rawWords].sort((a, b) => a.startSec - b.startSec);

  const words: WordToken[] = sortedRaw.map((item, idx) => {
    const startMs = Math.max(0, Math.round(item.startSec * 1000));
    const endMs = Math.max(startMs, Math.round(item.endSec * 1000));
    const text = item.word.trim() || (item.punctuatedWord ?? "").trim() || "_";
    const punctuatedText = (item.punctuatedWord ?? item.word).trim() || text;
    return {
      id: formatWordId(idx),
      index: idx,
      text,
      punctuatedText,
      startMs,
      endMs,
      confidence: Math.max(0, Math.min(1, item.confidence ?? 1)),
      isFiller: isFillerToken(text) || isFillerToken(punctuatedText),
      ...(item.speaker !== undefined ? { speaker: item.speaker } : {}),
    };
  });

  const gaps: GapEvent[] = [];
  const pushGapIfQualifies = (
    afterWordId: string | null,
    beforeWordId: string | null,
    startMs: number,
    endMs: number,
  ): void => {
    const durationMs = Math.round(endMs - startMs);
    if (durationMs < minPauseMs) {
      return;
    }
    const energy = analyzeGapEnergy(
      input.rms,
      startMs,
      endMs,
      breathFloorDbfs,
      input.vad,
    );
    gaps.push({
      id: formatGapId(gaps.length),
      afterWordId,
      beforeWordId,
      startMs: Math.round(startMs),
      endMs: Math.round(endMs),
      durationMs,
      kind: energy.kind,
      peakDbfs: energy.peakDbfs,
      meanDbfs: energy.meanDbfs,
    });
  };

  if (words.length > 0) {
    const first = words[0]!;
    if (first.startMs >= minPauseMs) {
      pushGapIfQualifies(null, first.id, 0, first.startMs);
    }

    for (let i = 0; i < words.length - 1; i++) {
      const current = words[i]!;
      const next = words[i + 1]!;
      if (next.startMs > current.endMs) {
        pushGapIfQualifies(current.id, next.id, current.endMs, next.startMs);
      }
    }

    const last = words[words.length - 1]!;
    if (input.durationMs > last.endMs) {
      pushGapIfQualifies(last.id, null, last.endMs, input.durationMs);
    }
  } else if (input.durationMs >= minPauseMs) {
    pushGapIfQualifies(null, null, 0, input.durationMs);
  }

  return {
    version: 1,
    provider: input.provider,
    model: input.model,
    ...(input.language ? { language: input.language } : {}),
    durationMs: Math.round(input.durationMs),
    words,
    gaps,
  };
}

export function formatMsAsSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(2)}s`;
}

export function formatCompactTranscript(
  transcript: TranscriptDocument,
  edl?: EdlDocument,
): string {
  const droppedSet = new Set(edl?.droppedWordIds ?? []);
  const fillerCount = transcript.words.filter((w) => w.isFiller).length;
  const breathCount = transcript.gaps.filter((g) => g.kind === "breath").length;
  const silenceCount = transcript.gaps.filter(
    (g) => g.kind === "silence",
  ).length;

  const lines: string[] = [
    `Duration: ${formatMsAsSeconds(transcript.durationMs)} | Words: ${transcript.words.length} | Fillers: ${fillerCount} | Breaths: ${breathCount} | Long pauses: ${silenceCount}`,
  ];

  const gapBeforeFirst = transcript.gaps.find(
    (g) => g.afterWordId === null && g.beforeWordId !== null,
  );
  const gapAfterWord = new Map<string, GapEvent>();
  for (const gap of transcript.gaps) {
    if (gap.afterWordId) {
      gapAfterWord.set(gap.afterWordId, gap);
    }
  }

  const tokens: string[] = [];
  if (gapBeforeFirst) {
    tokens.push(`[${gapBeforeFirst.kind}: ${gapBeforeFirst.durationMs}ms]`);
  }

  for (const word of transcript.words) {
    const isDropped = droppedSet.has(word.id);
    const fillerTag = word.isFiller ? " [filler]" : "";
    const dropTag = isDropped ? " [dropped]" : "";
    const token = `[${word.id} ${formatMsAsSeconds(word.startMs)}-${formatMsAsSeconds(word.endMs)}] ${word.punctuatedText}${fillerTag}${dropTag}`;
    tokens.push(token);

    const trailingGap = gapAfterWord.get(word.id);
    if (trailingGap) {
      const override = edl?.pauseOverridesMs[word.id];
      const overrideTag =
        override !== undefined ? ` -> keep ${override}ms` : "";
      tokens.push(
        `[${trailingGap.kind}: ${trailingGap.durationMs}ms${overrideTag}]`,
      );
    }
  }

  lines.push("");
  for (const token of tokens) {
    lines.push(token);
  }

  return lines.join("\n");
}

export function projectTranscriptToSegments(
  transcript: TranscriptDocument,
  segments: PlannedSegment[],
  minPauseMs = DEFAULT_MAX_PAUSE_MS,
): TranscriptDocument {
  const wordById = new Map<string, WordToken>();
  for (const word of transcript.words) {
    wordById.set(word.id, word);
  }

  const origGapByPair = new Map<string, GapEvent>();
  for (const gap of transcript.gaps) {
    origGapByPair.set(
      `${gap.afterWordId ?? ""}->${gap.beforeWordId ?? ""}`,
      gap,
    );
  }

  const projectedWords: WordToken[] = [];
  const wordSegmentIdx = new Map<string, number>();
  let outCursorMs = 0;

  for (let segIdx = 0; segIdx < segments.length; segIdx++) {
    const seg = segments[segIdx]!;
    const segEndOutMs = outCursorMs + seg.durationMs;

    for (const wordId of seg.wordIds) {
      const orig = wordById.get(wordId);
      if (!orig) {
        continue;
      }
      const startMs = Math.round(
        Math.max(
          outCursorMs,
          Math.min(segEndOutMs, outCursorMs + (orig.startMs - seg.startMs)),
        ),
      );
      const endMs = Math.round(
        Math.max(
          startMs,
          Math.min(segEndOutMs, outCursorMs + (orig.endMs - seg.startMs)),
        ),
      );
      projectedWords.push({
        ...orig,
        index: projectedWords.length,
        startMs,
        endMs,
      });
      wordSegmentIdx.set(orig.id, segIdx);
    }

    outCursorMs = segEndOutMs;
  }

  const totalDurationMs = Math.round(outCursorMs);
  const projectedGaps: GapEvent[] = [];

  const pushProjectedGap = (
    afterWordId: string | null,
    beforeWordId: string | null,
    startMs: number,
    endMs: number,
    sameSegment: boolean,
  ): void => {
    const durationMs = Math.round(endMs - startMs);
    if (durationMs < minPauseMs) {
      return;
    }
    const orig = sameSegment
      ? origGapByPair.get(`${afterWordId ?? ""}->${beforeWordId ?? ""}`)
      : undefined;
    projectedGaps.push({
      id: formatGapId(projectedGaps.length),
      afterWordId,
      beforeWordId,
      startMs: Math.round(startMs),
      endMs: Math.round(endMs),
      durationMs,
      kind: orig?.kind ?? "silence",
      peakDbfs: orig?.peakDbfs ?? -60,
      meanDbfs: orig?.meanDbfs ?? -60,
    });
  };

  if (projectedWords.length > 0) {
    const first = projectedWords[0]!;
    if (first.startMs >= minPauseMs) {
      pushProjectedGap(null, first.id, 0, first.startMs, true);
    }

    for (let i = 0; i < projectedWords.length - 1; i++) {
      const prev = projectedWords[i]!;
      const next = projectedWords[i + 1]!;
      if (next.startMs > prev.endMs) {
        const sameSeg =
          wordSegmentIdx.get(prev.id) === wordSegmentIdx.get(next.id);
        pushProjectedGap(prev.id, next.id, prev.endMs, next.startMs, sameSeg);
      }
    }

    const last = projectedWords[projectedWords.length - 1]!;
    if (totalDurationMs > last.endMs) {
      pushProjectedGap(last.id, null, last.endMs, totalDurationMs, true);
    }
  } else if (totalDurationMs >= minPauseMs) {
    pushProjectedGap(null, null, 0, totalDurationMs, false);
  }

  return {
    version: 1,
    provider: transcript.provider,
    model: transcript.model,
    ...(transcript.language ? { language: transcript.language } : {}),
    durationMs: totalDurationMs,
    words: projectedWords,
    gaps: projectedGaps,
  };
}
