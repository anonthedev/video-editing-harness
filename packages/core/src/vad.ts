import { DEFAULT_VAD_THRESHOLD } from "./constants.js";
import { computeVoiceThresholdDbfs, refineWordEndMs, refineWordStartMs } from "./rms.js";
import type { RmsEnvelope, VadSegment, VadTimeline } from "./schema.js";

export interface ExtractVadSegmentsOptions {
  startThreshold?: number;
  endThreshold?: number;
  maxBridgeGapMs?: number;
  minSpeechMs?: number;
}

/**
 * Extracts contiguous neural speech segments from per-frame Silero VAD probabilities
 * using hysteresis so brief consonant/plosive dips inside words do not split speech.
 */
export function extractSpeechSegmentsFromProbs(
  frameProbs: number[],
  frameMs: number,
  durationMs: number,
  options: ExtractVadSegmentsOptions = {},
): VadSegment[] {
  const startThreshold = options.startThreshold ?? 0.45;
  const endThreshold = options.endThreshold ?? 0.25;
  const maxBridgeGapMs = options.maxBridgeGapMs ?? 128;
  const minSpeechMs = options.minSpeechMs ?? 64;

  const raw: VadSegment[] = [];
  let inSpeech = false;
  let segStartIdx = 0;
  let peakProb = 0;

  for (let i = 0; i < frameProbs.length; i++) {
    const p = frameProbs[i]!;
    if (!inSpeech) {
      if (p >= startThreshold) {
        inSpeech = true;
        segStartIdx = i;
        peakProb = p;
      }
    } else {
      if (p > peakProb) {
        peakProb = p;
      }
      if (p < endThreshold) {
        const startMs = Math.round(segStartIdx * frameMs);
        const endMs = Math.min(durationMs, Math.round(i * frameMs));
        if (endMs > startMs) {
          raw.push({
            startMs,
            endMs,
            durationMs: endMs - startMs,
            peakProb: Math.round(peakProb * 1000) / 1000,
          });
        }
        inSpeech = false;
        peakProb = 0;
      }
    }
  }

  if (inSpeech) {
    const startMs = Math.round(segStartIdx * frameMs);
    const endMs = Math.min(durationMs, Math.round(frameProbs.length * frameMs));
    if (endMs > startMs) {
      raw.push({
        startMs,
        endMs,
        durationMs: endMs - startMs,
        peakProb: Math.round(peakProb * 1000) / 1000,
      });
    }
  }

  // Merge segments separated by very short dips (plosives / stop consonants).
  const merged: VadSegment[] = [];
  for (const seg of raw) {
    const prev = merged[merged.length - 1];
    if (prev && seg.startMs - prev.endMs <= maxBridgeGapMs) {
      prev.endMs = Math.max(prev.endMs, seg.endMs);
      prev.durationMs = prev.endMs - prev.startMs;
      prev.peakProb = Math.max(prev.peakProb, seg.peakProb);
    } else {
      merged.push({ ...seg });
    }
  }

  return merged.filter((s) => s.durationMs >= minSpeechMs);
}

export function buildVadTimeline(params: {
  model: string;
  sampleRate: number;
  frameMs: number;
  durationMs: number;
  frameProbs: number[];
  threshold?: number;
}): VadTimeline {
  const threshold = params.threshold ?? DEFAULT_VAD_THRESHOLD;
  const roundedProbs = params.frameProbs.map((p) =>
    Math.max(0, Math.min(1, Math.round(p * 1000) / 1000)),
  );
  const speechSegments = extractSpeechSegmentsFromProbs(
    roundedProbs,
    params.frameMs,
    params.durationMs,
  );
  return {
    version: 1,
    model: params.model,
    sampleRate: params.sampleRate,
    frameMs: params.frameMs,
    durationMs: Math.round(params.durationMs),
    threshold,
    frameProbs: roundedProbs,
    speechSegments,
  };
}

export function getMaxVadProbInRange(
  vad: VadTimeline | undefined,
  startMs: number,
  endMs: number,
): number {
  if (!vad || vad.frameProbs.length === 0 || endMs <= startMs) {
    return 0;
  }
  const startIdx = Math.max(0, Math.floor(startMs / vad.frameMs));
  const endIdx = Math.min(
    vad.frameProbs.length - 1,
    Math.max(startIdx, Math.ceil(endMs / vad.frameMs) - 1),
  );
  let maxProb = 0;
  for (let i = startIdx; i <= endIdx; i++) {
    const p = vad.frameProbs[i]!;
    if (p > maxProb) {
      maxProb = p;
    }
  }
  return maxProb;
}

/**
 * Finds the next Silero VAD speech segment that starts strictly after afterMs
 * (ignoring any segment that already overlaps afterMs).
 */
export function findNextVadSpeechStartMs(
  vad: VadTimeline | undefined,
  afterMs: number,
): number | undefined {
  if (!vad) {
    return undefined;
  }
  for (const seg of vad.speechSegments) {
    if (seg.startMs > afterMs) {
      return seg.startMs;
    }
  }
  return undefined;
}

/**
 * Refines an ASR word start timestamp using Silero VAD onset (neural speech
 * probability >= 0.30) fine-tuned with 10ms RMS onset inside the active frame.
 */
export function refineWordStartWithVad(
  vad: VadTimeline | undefined,
  rms: RmsEnvelope,
  wordStartMs: number,
  wordEndMs: number,
): number {
  if (!vad || vad.frameProbs.length === 0 || wordEndMs - wordStartMs < 60) {
    return refineWordStartMs(rms, wordStartMs, wordEndMs);
  }

  const maxScanMs = wordEndMs - 20;
  const startIdx = Math.max(0, Math.floor(wordStartMs / vad.frameMs));
  const endIdx = Math.min(
    vad.frameProbs.length - 1,
    Math.floor(maxScanMs / vad.frameMs),
  );

  let vadOnsetMs: number | null = null;
  for (let i = startIdx; i <= endIdx; i++) {
    if (vad.frameProbs[i]! >= 0.3) {
      vadOnsetMs = Math.max(wordStartMs, Math.round(i * vad.frameMs));
      break;
    }
  }

  if (vadOnsetMs === null) {
    return refineWordStartMs(rms, wordStartMs, wordEndMs);
  }

  // Walk backward from the VAD onset across contiguous voiced 10ms RMS frames so
  // crisp consonant/fricative attacks (e.g. "th", "s", "p") that begin before
  // Silero VAD crosses 0.30 are never clipped.
  const voiceThreshold = computeVoiceThresholdDbfs(rms);
  const wordStartIdx = Math.max(0, Math.floor(wordStartMs / rms.frameMs));
  const vadRmsIdx = Math.min(
    rms.framesDbfs.length - 1,
    Math.max(wordStartIdx, Math.floor(vadOnsetMs / rms.frameMs)),
  );
  const maxScanIdx = Math.min(
    rms.framesDbfs.length - 1,
    Math.floor(Math.min(wordEndMs - 20, vadOnsetMs + vad.frameMs) / rms.frameMs),
  );

  // Locate the first active RMS frame at or right after vadOnsetMs if VAD triggered slightly early.
  let activeIdx = -1;
  if (rms.framesDbfs[vadRmsIdx]! >= voiceThreshold) {
    activeIdx = vadRmsIdx;
  } else {
    for (let i = vadRmsIdx + 1; i <= maxScanIdx; i++) {
      if (rms.framesDbfs[i]! >= voiceThreshold) {
        activeIdx = i;
        break;
      }
    }
    if (activeIdx === -1) {
      const minBackIdx = Math.max(
        wordStartIdx,
        Math.floor((vadOnsetMs - vad.frameMs) / rms.frameMs),
      );
      for (let i = vadRmsIdx - 1; i >= minBackIdx; i--) {
        if (rms.framesDbfs[i]! >= voiceThreshold) {
          activeIdx = i;
          break;
        }
      }
    }
  }

  if (activeIdx === -1) {
    return vadOnsetMs;
  }

  // Walk backward through contiguous active RMS frames (tolerating a single 10ms dip
  // for stop-consonant closure when preceded by voiced energy).
  let onsetIdx = activeIdx;
  while (onsetIdx > wordStartIdx) {
    if (rms.framesDbfs[onsetIdx - 1]! >= voiceThreshold) {
      onsetIdx -= 1;
    } else if (
      onsetIdx - 2 >= wordStartIdx &&
      rms.framesDbfs[onsetIdx - 2]! >= voiceThreshold
    ) {
      onsetIdx -= 2;
    } else {
      break;
    }
  }

  return Math.max(wordStartMs, onsetIdx * rms.frameMs);
}

/**
 * Refines an ASR word end timestamp using Silero VAD across the full word:
 * - Pulls late ASR endings back to the actual Silero VAD speech release.
 * - Extends early ASR endings forward to the end of the active Silero VAD
 *   speech segment (clamped by maxAllowedEndMs) so quiet trailing fricatives
 *   like "s", "sh", and "t" are preserved.
 */
export function refineWordEndWithVad(
  vad: VadTimeline | undefined,
  rms: RmsEnvelope,
  wordStartMs: number,
  wordEndMs: number,
  maxAllowedEndMs = wordEndMs,
): number {
  if (!vad || vad.frameProbs.length === 0 || wordEndMs - wordStartMs < 60) {
    return refineWordEndMs(rms, wordStartMs, wordEndMs);
  }

  // If ASR ended while Silero VAD is still actively inside the same speech segment,
  // follow VAD until speech drops below 0.22 (bounded by maxAllowedEndMs and +200ms).
  const endFrameIdx = Math.min(
    vad.frameProbs.length - 1,
    Math.max(0, Math.floor(wordEndMs / vad.frameMs)),
  );
  if (
    maxAllowedEndMs > wordEndMs &&
    vad.frameProbs[endFrameIdx]! >= 0.25
  ) {
    const extensionLimitMs = Math.min(maxAllowedEndMs, wordEndMs + 220);
    const maxExtIdx = Math.min(
      vad.frameProbs.length - 1,
      Math.floor(extensionLimitMs / vad.frameMs),
    );
    let lastActiveIdx = endFrameIdx;
    for (let i = endFrameIdx + 1; i <= maxExtIdx; i++) {
      if (vad.frameProbs[i]! >= 0.22) {
        lastActiveIdx = i;
      } else {
        break;
      }
    }
    return Math.min(
      maxAllowedEndMs,
      Math.max(wordEndMs, Math.round((lastActiveIdx + 1) * vad.frameMs)),
    );
  }

  // Otherwise scan backward across the entire word to pull late ASR timestamps back to speech release.
  const startIdx = Math.max(0, Math.floor((wordStartMs + 20) / vad.frameMs));
  const endIdx = Math.min(
    vad.frameProbs.length - 1,
    Math.floor(wordEndMs / vad.frameMs),
  );

  for (let i = endIdx; i >= startIdx; i--) {
    if (vad.frameProbs[i]! >= 0.22) {
      return Math.max(
        wordStartMs + 20,
        Math.min(wordEndMs, Math.round((i + 1) * vad.frameMs) + 15),
      );
    }
  }

  return refineWordEndMs(rms, wordStartMs, wordEndMs);
}

/**
 * When a kept word is immediately followed by a dropped filler ("It" + "uh"),
 * ASR models can place the boundary late so part of "uh" leaks into the end of
 * the kept word. Scans inside the kept word for a clear >=12 dB RMS valley
 * separating two distinct vocal peaks (the word and the leaked filler onset).
 */
export function findFillerBoundaryValleyMs(
  rms: RmsEnvelope,
  wordStartMs: number,
  wordEndMs: number,
): number | null {
  if (rms.framesDbfs.length === 0 || wordEndMs - wordStartMs < 140) {
    return null;
  }

  const startIdx = Math.max(0, Math.floor(wordStartMs / rms.frameMs));
  const endIdx = Math.min(
    rms.framesDbfs.length - 1,
    Math.floor(wordEndMs / rms.frameMs),
  );

  // Need enough frames for: word peak -> valley -> leaked filler rise.
  if (endIdx - startIdx < 12) {
    return null;
  }

  let bestValleyIdx = -1;
  let bestProminence = 0;

  // Search interior frames (skipping the first 40ms of the word and last 30ms).
  const searchLo = startIdx + Math.max(4, Math.floor((endIdx - startIdx) * 0.2));
  const searchHi = endIdx - 3;

  for (let i = searchLo; i <= searchHi; i++) {
    const valleyDb = rms.framesDbfs[i]!;
    let leftPeak = -120;
    for (let l = startIdx; l < i; l++) {
      if (rms.framesDbfs[l]! > leftPeak) {
        leftPeak = rms.framesDbfs[l]!;
      }
    }
    let rightPeak = -120;
    for (let r = i + 1; r <= endIdx; r++) {
      if (rms.framesDbfs[r]! > rightPeak) {
        rightPeak = rms.framesDbfs[r]!;
      }
    }

    const prominence = Math.min(leftPeak - valleyDb, rightPeak - valleyDb);
    if (prominence >= 12 && prominence > bestProminence) {
      bestProminence = prominence;
      bestValleyIdx = i;
    }
  }

  if (bestValleyIdx === -1) {
    return null;
  }

  return Math.round(bestValleyIdx * rms.frameMs + rms.frameMs / 2);
}

/**
 * Symmetric check for a dropped filler immediately preceding a kept word
 * ("uh" + "who"): when ASR shifts the boundary early so the tail of "uh" leaks
 * into the start of the kept word, locates the RMS valley separating the leaked
 * filler energy from the kept word's main peak.
 */
export function findLeadingFillerValleyMs(
  rms: RmsEnvelope,
  wordStartMs: number,
  wordEndMs: number,
): number | null {
  if (rms.framesDbfs.length === 0 || wordEndMs - wordStartMs < 140) {
    return null;
  }

  const startIdx = Math.max(0, Math.floor(wordStartMs / rms.frameMs));
  const endIdx = Math.min(
    rms.framesDbfs.length - 1,
    Math.floor(wordEndMs / rms.frameMs),
  );

  if (endIdx - startIdx < 10) {
    return null;
  }

  const voiceThreshold = computeVoiceThresholdDbfs(rms);
  const maxLeadFrames = Math.max(4, Math.floor(120 / rms.frameMs));
  const searchLo = startIdx + 2;
  const searchHi = Math.min(
    endIdx - 4,
    startIdx + Math.min(maxLeadFrames, Math.floor((endIdx - startIdx) * 0.5)),
  );

  let bestValleyIdx = -1;
  let bestScore = 0;

  for (let i = searchLo; i <= searchHi; i++) {
    const valleyDb = rms.framesDbfs[i]!;
    let leftPeak = -120;
    for (let l = startIdx; l < i; l++) {
      if (rms.framesDbfs[l]! > leftPeak) {
        leftPeak = rms.framesDbfs[l]!;
      }
    }
    let rightPeak = -120;
    for (let r = i + 1; r <= endIdx; r++) {
      if (rms.framesDbfs[r]! > rightPeak) {
        rightPeak = rms.framesDbfs[r]!;
      }
    }

    const leftDrop = leftPeak - valleyDb;
    const rightDrop = rightPeak - valleyDb;
    if (
      leftPeak >= voiceThreshold &&
      leftDrop >= 6 &&
      rightDrop >= 9
    ) {
      const score = Math.min(leftDrop, rightDrop);
      if (score > bestScore) {
        bestScore = score;
        bestValleyIdx = i;
      }
    }
  }

  if (bestValleyIdx === -1) {
    return null;
  }

  return Math.round(bestValleyIdx * rms.frameMs + rms.frameMs / 2);
}
