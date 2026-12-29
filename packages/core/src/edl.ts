import {
  DEFAULT_CROSSFADE_MS,
  DEFAULT_MAX_PAUSE_MS,
  DEFAULT_MIN_MERGE_GAP_MS,
  DEFAULT_NORMALIZE_AUDIO,
  DEFAULT_SNAP_WINDOW_MS,
  DEFAULT_TARGET_LUFS,
  DEFAULT_WORD_PADDING_MS,
} from "./constants.js";
import {
  computeVoiceThresholdDbfs,
  estimateNoiseFloorDbfs,
  findQuietestTimestampMs,
} from "./rms.js";
import {
  findFillerBoundaryValleyMs,
  findLeadingFillerValleyMs,
  findNextVadSpeechStartMs,
  getMaxVadProbInRange,
  refineWordEndWithVad,
  refineWordStartWithVad,
} from "./vad.js";
import {
  RenderOptionsSchema,
  type EdlDocument,
  type EdlOp,
  type EdlSummary,
  type GapEvent,
  type PlannedSegment,
  type RenderOptions,
  type RmsEnvelope,
  type RoughCutWarning,
  type TranscriptDocument,
  type VadTimeline,
  type WordToken,
} from "./schema.js";

export const EMPTY_EDIT_ERROR =
  "Cannot render an empty edit; at least one word must remain.";

export function defaultRenderOptions(
  overrides?: Partial<RenderOptions>,
): RenderOptions {
  return RenderOptionsSchema.parse({
    wordPaddingMs: DEFAULT_WORD_PADDING_MS,
    maxPauseMs: DEFAULT_MAX_PAUSE_MS,
    crossfadeMs: DEFAULT_CROSSFADE_MS,
    normalizeAudio: DEFAULT_NORMALIZE_AUDIO,
    targetLufs: DEFAULT_TARGET_LUFS,
    minMergeGapMs: DEFAULT_MIN_MERGE_GAP_MS,
    snapWindowMs: DEFAULT_SNAP_WINDOW_MS,
    ...overrides,
  });
}

export function createInitialEdl(
  options?: Partial<RenderOptions>,
): EdlDocument {
  return {
    version: 1,
    revision: 0,
    droppedWordIds: [],
    pauseOverridesMs: {},
    trimLongPauses: false,
    trimBreaths: false,
    renderOptions: defaultRenderOptions(options),
    history: [
      {
        revision: 0,
        timestamp: new Date().toISOString(),
        reason: "Initial keep-all EDL",
        opCount: 0,
      },
    ],
  };
}

function resolveTargetWordIds(
  transcript: TranscriptDocument,
  op: { wordIds?: string[]; fromWordId?: string; toWordId?: string },
): string[] {
  const indexById = new Map<string, number>();
  for (const w of transcript.words) {
    indexById.set(w.id, w.index);
  }

  const resolved = new Set<string>();

  if (op.wordIds) {
    for (const id of op.wordIds) {
      if (!indexById.has(id)) {
        throw new Error(`Unknown word id: ${id}`);
      }
      resolved.add(id);
    }
  }

  if (op.fromWordId !== undefined || op.toWordId !== undefined) {
    if (!op.fromWordId || !op.toWordId) {
      throw new Error("Both fromWordId and toWordId are required for a range.");
    }
    const startIdx = indexById.get(op.fromWordId);
    const endIdx = indexById.get(op.toWordId);
    if (startIdx === undefined) {
      throw new Error(`Unknown word id: ${op.fromWordId}`);
    }
    if (endIdx === undefined) {
      throw new Error(`Unknown word id: ${op.toWordId}`);
    }
    const lo = Math.min(startIdx, endIdx);
    const hi = Math.max(startIdx, endIdx);
    for (let i = lo; i <= hi; i++) {
      resolved.add(transcript.words[i]!.id);
    }
  }

  return [...resolved];
}

export function applyEdlOps(
  edl: EdlDocument,
  transcript: TranscriptDocument,
  ops: EdlOp[],
  batchReason?: string,
): EdlDocument {
  const wordIdSet = new Set(transcript.words.map((w) => w.id));
  const dropped = new Set<string>(edl.droppedWordIds);
  let pauseOverridesMs: Record<string, number> = { ...edl.pauseOverridesMs };
  let trimLongPauses = edl.trimLongPauses;
  let trimBreaths = edl.trimBreaths;
  let renderOptions: RenderOptions = { ...edl.renderOptions };

  for (const op of ops) {
    switch (op.type) {
      case "drop_words": {
        for (const id of resolveTargetWordIds(transcript, op)) {
          dropped.add(id);
        }
        break;
      }
      case "keep_words": {
        for (const id of resolveTargetWordIds(transcript, op)) {
          dropped.delete(id);
        }
        break;
      }
      case "drop_fillers": {
        for (const w of transcript.words) {
          if (w.isFiller) {
            dropped.add(w.id);
          }
        }
        break;
      }
      case "trim_pauses": {
        if (op.maxPauseMs !== undefined) {
          renderOptions = RenderOptionsSchema.parse({
            ...renderOptions,
            maxPauseMs: op.maxPauseMs,
          });
        }
        trimLongPauses = op.trimLongPauses ?? true;
        if (op.trimBreaths !== undefined) {
          trimBreaths = op.trimBreaths;
        }
        break;
      }
      case "set_pause_after": {
        if (!wordIdSet.has(op.wordId)) {
          throw new Error(`Unknown word id: ${op.wordId}`);
        }
        if (op.pauseMs === null) {
          delete pauseOverridesMs[op.wordId];
        } else {
          pauseOverridesMs[op.wordId] = op.pauseMs;
        }
        break;
      }
      case "set_render_options": {
        renderOptions = RenderOptionsSchema.parse({
          ...renderOptions,
          ...op.options,
        });
        break;
      }
      case "reset": {
        dropped.clear();
        pauseOverridesMs = {};
        trimLongPauses = false;
        trimBreaths = false;
        renderOptions = defaultRenderOptions();
        break;
      }
    }
  }

  const keptCount = transcript.words.filter((w) => !dropped.has(w.id)).length;
  if (transcript.words.length > 0 && keptCount === 0) {
    throw new Error(EMPTY_EDIT_ERROR);
  }

  const orderedDropped = transcript.words
    .filter((w) => dropped.has(w.id))
    .map((w) => w.id);

  const nextRevision = edl.revision + 1;
  const reason =
    batchReason ??
    ops
      .map((o) => o.reason)
      .filter((r): r is string => Boolean(r))
      .join("; ") ??
    undefined;

  return {
    version: 1,
    revision: nextRevision,
    droppedWordIds: orderedDropped,
    pauseOverridesMs,
    trimLongPauses,
    trimBreaths,
    renderOptions,
    history: [
      ...edl.history,
      {
        revision: nextRevision,
        timestamp: new Date().toISOString(),
        ...(reason ? { reason } : {}),
        opCount: ops.length,
      },
    ],
  };
}

interface KeptGroup {
  words: WordToken[];
  explicitTrailingPauseMs?: number;
  tightLeadIn: boolean;
  tightLeadOut: boolean;
}

function endsSentence(word: WordToken): boolean {
  return /[.!?]["'”’)]*$/.test(word.punctuatedText.trim());
}

export function compileEdlToSegments(
  edl: EdlDocument,
  transcript: TranscriptDocument,
  rms: RmsEnvelope,
  vad?: VadTimeline,
): PlannedSegment[] {
  const dropped = new Set(edl.droppedWordIds);
  const keptWords = transcript.words.filter((w) => !dropped.has(w.id));

  if (keptWords.length === 0) {
    throw new Error(EMPTY_EDIT_ERROR);
  }

  const gapByAfterWord = new Map<string, GapEvent>();
  for (const gap of transcript.gaps) {
    if (gap.afterWordId) {
      gapByAfterWord.set(gap.afterWordId, gap);
    }
  }

  const opts = edl.renderOptions;
  const groups: KeptGroup[] = [];
  let currentGroup: KeptGroup = {
    words: [keptWords[0]!],
    tightLeadIn: false,
    tightLeadOut: false,
  };

  for (let i = 1; i < keptWords.length; i++) {
    const prev = keptWords[i - 1]!;
    const next = keptWords[i]!;
    const hasDroppedBetween = next.index - prev.index > 1;
    const actualGapMs = Math.max(0, next.startMs - prev.endMs);
    const gapEvent = gapByAfterWord.get(prev.id);
    const overridePauseMs = edl.pauseOverridesMs[prev.id];

    let shouldSplit = false;
    let explicitTrailingPauseMs: number | undefined;

    if (hasDroppedBetween) {
      shouldSplit = true;
    } else if (overridePauseMs !== undefined) {
      if (actualGapMs > overridePauseMs + opts.minMergeGapMs) {
        shouldSplit = true;
        explicitTrailingPauseMs = overridePauseMs;
      }
    } else {
      if (edl.trimBreaths && gapEvent?.kind === "breath") {
        shouldSplit = true;
      }
      if (edl.trimLongPauses && actualGapMs > opts.maxPauseMs) {
        shouldSplit = true;
      }
    }

    if (shouldSplit) {
      if (explicitTrailingPauseMs !== undefined) {
        currentGroup.explicitTrailingPauseMs = explicitTrailingPauseMs;
      }
      // Mid-clause filler/retake cuts should stay tight so speech flows naturally
      // instead of inserting an awkward dead-air stumble between two linked words.
      const isMidClauseCut =
        hasDroppedBetween &&
        explicitTrailingPauseMs === undefined &&
        !endsSentence(prev);
      currentGroup.tightLeadOut = isMidClauseCut;
      groups.push(currentGroup);
      currentGroup = {
        words: [next],
        tightLeadIn: isMidClauseCut,
        tightLeadOut: false,
      };
    } else {
      currentGroup.words.push(next);
    }
  }
  groups.push(currentGroup);

  const rawSegments: PlannedSegment[] = groups.map((group, idx) => {
    const firstWord = group.words[0]!;
    const lastWord = group.words[group.words.length - 1]!;

    const prevTranscriptWord =
      firstWord.index > 0 ? transcript.words[firstWord.index - 1] : undefined;
    const nextTranscriptWord =
      lastWord.index < transcript.words.length - 1
        ? transcript.words[lastWord.index + 1]
        : undefined;

    const trailingGap = gapByAfterWord.get(lastWord.id);
    const isFinalGroup = idx === groups.length - 1;

    // Hard boundaries prevent padding/snapping from intruding into adjacent dropped words
    // or trailing untranscribed speech/audio (such as bloopers after the last word).
    const hardMinStartMs =
      prevTranscriptWord && dropped.has(prevTranscriptWord.id)
        ? prevTranscriptWord.endMs
        : 0;

    let hardMaxEndMs: number;
    if (nextTranscriptWord && dropped.has(nextTranscriptWord.id)) {
      hardMaxEndMs = nextTranscriptWord.startMs;
    } else if (isFinalGroup && trailingGap?.kind === "audio") {
      // If Silero VAD separates the final word's speech segment from a later speech
      // segment (e.g. a trailing blooper), allow the final word's full fricative tail
      // while stopping cleanly before the later speech starts.
      const nextVadStart = findNextVadSpeechStartMs(vad, lastWord.endMs);
      hardMaxEndMs =
        nextVadStart !== undefined
          ? Math.max(lastWord.endMs, nextVadStart - 35)
          : Math.min(transcript.durationMs, trailingGap.startMs + 25);
    } else {
      hardMaxEndMs = transcript.durationMs;
    }

    // Refine ASR boundaries against Silero VAD (if present) + RMS envelope to remove
    // early-onset drift while protecting soft trailing fricatives ("s", "sh", "t").
    const prevIsDroppedFiller =
      Boolean(prevTranscriptWord) &&
      dropped.has(prevTranscriptWord!.id) &&
      prevTranscriptWord!.isFiller &&
      prevTranscriptWord!.endMs - prevTranscriptWord!.startMs >= 60 &&
      firstWord.startMs - prevTranscriptWord!.endMs <= 60;

    const leadingFillerSplitMs = prevIsDroppedFiller
      ? findLeadingFillerValleyMs(rms, firstWord.startMs, firstWord.endMs)
      : null;

    const refinedFirstStartMs =
      leadingFillerSplitMs !== null
        ? leadingFillerSplitMs
        : refineWordStartWithVad(
            vad,
            rms,
            firstWord.startMs,
            firstWord.endMs,
          );

    // When a kept word is immediately followed by a dropped filler (e.g. "It" + "uh"),
    // ASR models can shift the split late so part of "uh" leaks into the kept word.
    // Detect an internal >=12 dB RMS valley separating the word from the leaked filler.
    const nextIsDroppedFiller =
      Boolean(nextTranscriptWord) &&
      dropped.has(nextTranscriptWord!.id) &&
      nextTranscriptWord!.isFiller &&
      nextTranscriptWord!.startMs - lastWord.endMs <= 60;

    const fillerSplitMs = nextIsDroppedFiller
      ? findFillerBoundaryValleyMs(rms, refinedFirstStartMs, lastWord.endMs)
      : null;

    if (fillerSplitMs !== null) {
      hardMaxEndMs = Math.min(hardMaxEndMs, fillerSplitMs + 10);
    }

    const nextIsDroppedWord =
      Boolean(nextTranscriptWord) && dropped.has(nextTranscriptWord!.id);

    const vadEndCapMs = nextIsDroppedWord ? lastWord.endMs : hardMaxEndMs;

    const refinedLastEndMs =
      fillerSplitMs !== null
        ? fillerSplitMs
        : refineWordEndWithVad(
            vad,
            rms,
            lastWord.startMs,
            lastWord.endMs,
            vadEndCapMs,
          );

    // For the final segment ending in natural room tone (no dropped trailing words),
    // leave a gentle ~220ms outro settle stopped cleanly before any trailing breath or noise bump.
    let finalOutroCapMs = hardMaxEndMs;
    if (isFinalGroup && !nextIsDroppedWord && rms.framesDbfs.length > 0) {
      const noiseFloor = estimateNoiseFloorDbfs(rms.framesDbfs);
      const bumpThreshold = Math.max(noiseFloor + 12, -45);
      const scanStartIdx = Math.max(
        0,
        Math.floor((refinedLastEndMs + 40) / rms.frameMs),
      );
      const scanEndIdx = Math.min(
        rms.framesDbfs.length - 1,
        Math.floor(Math.min(hardMaxEndMs, refinedLastEndMs + 320) / rms.frameMs),
      );
      let sawQuiet = false;
      for (let i = scanStartIdx; i <= scanEndIdx; i++) {
        const db = rms.framesDbfs[i]!;
        if (db < bumpThreshold - 3) {
          sawQuiet = true;
        } else if (sawQuiet && db >= bumpThreshold) {
          finalOutroCapMs = Math.min(
            hardMaxEndMs,
            Math.max(refinedLastEndMs + opts.wordPaddingMs, i * rms.frameMs - 20),
          );
          break;
        }
      }
    }

    const leadInPadMs =
      leadingFillerSplitMs !== null
        ? 0
        : group.tightLeadIn
          ? Math.min(opts.wordPaddingMs, 25)
          : opts.wordPaddingMs;
    const leadOutPadMs =
      fillerSplitMs !== null
        ? 0
        : isFinalGroup && !nextIsDroppedWord
          ? Math.max(opts.wordPaddingMs, 220)
          : group.tightLeadOut
            ? Math.min(opts.wordPaddingMs, 25)
            : isFinalGroup
              ? Math.max(opts.wordPaddingMs, 65)
              : idx < groups.length - 1 && endsSentence(lastWord)
                ? Math.max(opts.wordPaddingMs, 95)
                : opts.wordPaddingMs;

    const nominalStartMs = Math.max(
      hardMinStartMs,
      refinedFirstStartMs - leadInPadMs,
    );

    const desiredTrailingMs =
      group.explicitTrailingPauseMs !== undefined
        ? Math.max(
            leadOutPadMs,
            group.explicitTrailingPauseMs - opts.wordPaddingMs + opts.crossfadeMs,
          )
        : leadOutPadMs;

    const effectiveHardMaxEndMs = isFinalGroup
      ? Math.min(hardMaxEndMs, finalOutroCapMs)
      : hardMaxEndMs;

    const nominalEndMs = Math.min(
      effectiveHardMaxEndMs,
      refinedLastEndMs + desiredTrailingMs,
    );

    const snapWindowStart =
      leadingFillerSplitMs !== null
        ? 10
        : group.tightLeadIn
          ? Math.min(opts.snapWindowMs, 20)
          : opts.snapWindowMs;
    const snapWindowEnd = group.tightLeadOut
      ? Math.min(opts.snapWindowMs, 20)
      : opts.snapWindowMs;

    const startSearchMin = Math.max(
      leadingFillerSplitMs !== null ? leadingFillerSplitMs - 10 : hardMinStartMs,
      nominalStartMs - snapWindowStart,
    );
    const startSearchMax = Math.min(
      refinedFirstStartMs,
      nominalStartMs + snapWindowStart,
    );
    const snappedStartMs = findQuietestTimestampMs(
      rms,
      nominalStartMs,
      startSearchMin,
      startSearchMax,
    );

    const endSearchMin = Math.max(
      refinedLastEndMs,
      nominalEndMs - snapWindowEnd,
    );
    const endSearchMax = Math.min(
      effectiveHardMaxEndMs,
      nominalEndMs + snapWindowEnd,
    );
    const snappedEndMs = findQuietestTimestampMs(
      rms,
      nominalEndMs,
      endSearchMin,
      endSearchMax,
    );

    const startMs = Math.max(
      hardMinStartMs,
      Math.min(snappedStartMs, refinedFirstStartMs),
    );
    const endMs = Math.min(
      effectiveHardMaxEndMs,
      Math.max(snappedEndMs, refinedLastEndMs, startMs + 1),
    );

    return {
      index: idx,
      startMs,
      endMs,
      durationMs: endMs - startMs,
      wordIds: group.words.map((w) => w.id),
    };
  });

  // Merge segments that overlap or sit closer than minMergeGapMs.
  const merged: PlannedSegment[] = [];
  for (const seg of rawSegments) {
    const prev = merged[merged.length - 1];
    if (prev && seg.startMs - prev.endMs < opts.minMergeGapMs) {
      prev.endMs = Math.max(prev.endMs, seg.endMs);
      prev.durationMs = prev.endMs - prev.startMs;
      prev.wordIds = [...prev.wordIds, ...seg.wordIds];
    } else {
      merged.push({ ...seg, index: merged.length });
    }
  }

  return merged.map((seg, i) => ({
    ...seg,
    index: i,
    durationMs: Math.max(1, seg.endMs - seg.startMs),
  }));
}

export function estimateOutputDurationMs(
  segments: PlannedSegment[],
  _crossfadeMs = 0,
): number {
  if (segments.length === 0) {
    return 0;
  }
  // Audio crossfades extend symmetrically by crossfadeMs/2 on each side of a cut,
  // so the rendered output duration equals the exact sum of video segment durations.
  const rawTotal = segments.reduce((sum, s) => sum + s.durationMs, 0);
  return Math.max(0, Math.round(rawTotal));
}

function minRmsNearMs(rms: RmsEnvelope, timeMs: number, radiusMs = 15): number {
  if (rms.framesDbfs.length === 0) {
    return -100;
  }
  const lo = Math.max(0, Math.floor((timeMs - radiusMs) / rms.frameMs));
  const hi = Math.min(
    rms.framesDbfs.length - 1,
    Math.floor((timeMs + radiusMs) / rms.frameMs),
  );
  let minDb = Number.POSITIVE_INFINITY;
  for (let i = lo; i <= hi; i++) {
    if (rms.framesDbfs[i]! < minDb) {
      minDb = rms.framesDbfs[i]!;
    }
  }
  return Number.isFinite(minDb) ? minDb : -100;
}

export function detectRoughCutWarnings(
  edl: EdlDocument,
  transcript: TranscriptDocument,
  segments: PlannedSegment[],
  rms: RmsEnvelope,
  vad?: VadTimeline,
): RoughCutWarning[] {
  if (segments.length === 0 || rms.framesDbfs.length === 0) {
    return [];
  }

  const dropped = new Set(edl.droppedWordIds);
  const wordById = new Map(transcript.words.map((w) => [w.id, w]));
  const voiceThreshold = computeVoiceThresholdDbfs(rms);
  const hotCutThreshold = Math.max(voiceThreshold + 2, -44);
  const warnings: RoughCutWarning[] = [];

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    const firstWord = wordById.get(seg.wordIds[0]!);
    const lastWord = wordById.get(seg.wordIds[seg.wordIds.length - 1]!);
    const isFinal = i === segments.length - 1;

    if (firstWord && firstWord.index > 0) {
      const prevWord = transcript.words[firstWord.index - 1]!;
      if (dropped.has(prevWord.id) && !prevWord.isFiller) {
        const rmsDb = minRmsNearMs(rms, seg.startMs);
        const vadProb = getMaxVadProbInRange(
          vad,
          Math.max(0, seg.startMs - 20),
          seg.startMs + 20,
        );
        if (rmsDb >= hotCutThreshold && (vad === undefined || vadProb >= 0.3)) {
          warnings.push({
            segmentIndex: i,
            edge: "start",
            wordId: firstWord.id,
            wordText: firstWord.punctuatedText,
            adjacentDroppedWordId: prevWord.id,
            adjacentDroppedWordText: prevWord.punctuatedText,
            cutMs: seg.startMs,
            rmsDbfs: rmsDb,
            vadProb,
            isFinalEnding: false,
            message: `Rough cut entering ${firstWord.id} ("${firstWord.punctuatedText}") at ${seg.startMs}ms: lands in active coarticulated speech (${rmsDb} dBFS, VAD ${vadProb.toFixed(2)}) right after dropped ${prevWord.id} ("${prevWord.punctuatedText}"). Consider keeping the connected phrase.`,
          });
        }
      }
    }

    if (lastWord && lastWord.index < transcript.words.length - 1) {
      const nextWord = transcript.words[lastWord.index + 1]!;
      if (dropped.has(nextWord.id) && (!nextWord.isFiller || isFinal)) {
        const rmsDb = minRmsNearMs(rms, seg.endMs);
        const vadProb = getMaxVadProbInRange(
          vad,
          Math.max(0, seg.endMs - 20),
          seg.endMs + 20,
        );
        if (rmsDb >= hotCutThreshold && (vad === undefined || vadProb >= 0.3)) {
          warnings.push({
            segmentIndex: i,
            edge: "end",
            wordId: lastWord.id,
            wordText: lastWord.punctuatedText,
            adjacentDroppedWordId: nextWord.id,
            adjacentDroppedWordText: nextWord.punctuatedText,
            cutMs: seg.endMs,
            rmsDbfs: rmsDb,
            vadProb,
            isFinalEnding: isFinal,
            message: isFinal
              ? `Rough video ending after ${lastWord.id} ("${lastWord.punctuatedText}") at ${seg.endMs}ms: trailing word ${nextWord.id} ("${nextWord.punctuatedText}") was dropped mid-speech (${rmsDb} dBFS, VAD ${vadProb.toFixed(2)}), chopping off the final sentence cadence.`
              : `Rough cut leaving ${lastWord.id} ("${lastWord.punctuatedText}") at ${seg.endMs}ms: lands in active coarticulated speech (${rmsDb} dBFS, VAD ${vadProb.toFixed(2)}) right before dropped ${nextWord.id} ("${nextWord.punctuatedText}"). Consider keeping the connected phrase.`,
          });
        }
      }
    }
  }

  return warnings;
}

export function summarizeEdl(
  edl: EdlDocument,
  transcript: TranscriptDocument,
  rms: RmsEnvelope,
  vad?: VadTimeline,
): EdlSummary {
  const segments = compileEdlToSegments(edl, transcript, rms, vad);
  const estimatedOutputDurationMs = estimateOutputDurationMs(
    segments,
    edl.renderOptions.crossfadeMs,
  );
  const sourceDurationMs = transcript.durationMs;
  const savedMs = Math.max(0, sourceDurationMs - estimatedOutputDurationMs);
  const savedPercent =
    sourceDurationMs > 0
      ? Math.round((savedMs / sourceDurationMs) * 1000) / 10
      : 0;
  const roughCuts = detectRoughCutWarnings(edl, transcript, segments, rms, vad);

  return {
    sourceDurationMs,
    estimatedOutputDurationMs,
    savedMs,
    savedPercent,
    totalWordCount: transcript.words.length,
    keptWordCount: transcript.words.length - edl.droppedWordIds.length,
    droppedWordCount: edl.droppedWordIds.length,
    segmentCount: segments.length,
    cutCount: Math.max(0, segments.length - 1),
    segments,
    roughCuts,
  };
}
