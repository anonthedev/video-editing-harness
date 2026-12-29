import {
  DEFAULT_BREATH_FLOOR_DBFS,
  DEFAULT_RMS_FRAME_MS,
  MIN_DBFS,
} from "./constants.js";
import type { GapKind, RmsEnvelope, VadTimeline } from "./schema.js";

export function linearToDbfs(linear: number): number {
  if (!Number.isFinite(linear) || linear <= 0) {
    return MIN_DBFS;
  }
  const db = 20 * Math.log10(linear);
  return Math.max(MIN_DBFS, Math.round(db * 100) / 100);
}

/**
 * Computes a fixed-step RMS dBFS envelope from mono 16-bit signed little-endian PCM.
 */
export function computeRmsEnvelope(
  pcmInput: Buffer | Int16Array,
  sampleRate: number,
  frameMs = DEFAULT_RMS_FRAME_MS,
): RmsEnvelope {
  if (sampleRate <= 0) {
    throw new Error("sampleRate must be positive");
  }
  if (frameMs <= 0) {
    throw new Error("frameMs must be positive");
  }

  const samples =
    pcmInput instanceof Int16Array
      ? pcmInput
      : new Int16Array(
          pcmInput.buffer,
          pcmInput.byteOffset,
          Math.floor(pcmInput.byteLength / 2),
        );

  const samplesPerFrame = Math.max(1, Math.round((sampleRate * frameMs) / 1000));
  const framesDbfs: number[] = [];

  for (let offset = 0; offset < samples.length; offset += samplesPerFrame) {
    const end = Math.min(samples.length, offset + samplesPerFrame);
    let sumSq = 0;
    for (let i = offset; i < end; i++) {
      const normalized = samples[i]! / 32768;
      sumSq += normalized * normalized;
    }
    const count = end - offset;
    const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
    framesDbfs.push(linearToDbfs(rms));
  }

  const durationMs = Math.round((samples.length / sampleRate) * 1000);
  const speechPeakDbfs = estimateSpeechPeakDbfs(framesDbfs);

  return {
    version: 1,
    frameMs,
    sampleRate,
    durationMs,
    speechPeakDbfs,
    framesDbfs,
  };
}

export function estimateSpeechPeakDbfs(framesDbfs: number[]): number {
  if (framesDbfs.length === 0) {
    return MIN_DBFS;
  }
  const active = framesDbfs
    .filter((db) => db > DEFAULT_BREATH_FLOOR_DBFS)
    .sort((a, b) => a - b);

  if (active.length === 0) {
    return Math.max(...framesDbfs);
  }
  const p95Index = Math.min(
    active.length - 1,
    Math.floor(active.length * 0.95),
  );
  return active[p95Index]!;
}

/**
 * Estimates room noise floor as the 15th percentile of non-digital-zero frames.
 */
export function estimateNoiseFloorDbfs(framesDbfs: number[]): number {
  const nonZero = framesDbfs
    .filter((db) => db > MIN_DBFS + 5)
    .sort((a, b) => a - b);
  if (nonZero.length === 0) {
    return -70;
  }
  const p15 = nonZero[Math.floor(nonZero.length * 0.15)]!;
  return Math.max(-75, Math.min(-35, p15));
}

/**
 * Adaptive voice activity threshold sitting clearly above room noise floor
 * and well below speech peaks so consonants and soft onsets are preserved.
 */
export function computeVoiceThresholdDbfs(rms: RmsEnvelope): number {
  const noiseFloor = estimateNoiseFloorDbfs(rms.framesDbfs);
  const floorBased = Math.max(noiseFloor + 10, -48);
  const peakBased = rms.speechPeakDbfs - 12;
  return Math.round(Math.min(peakBased, floorBased) * 100) / 100;
}

/**
 * Refines an ASR word start timestamp forward to the actual vocal onset when
 * ASR reports an early timestamp sitting in room silence.
 */
export function refineWordStartMs(
  rms: RmsEnvelope,
  wordStartMs: number,
  wordEndMs: number,
): number {
  if (rms.framesDbfs.length === 0 || wordEndMs - wordStartMs < 60) {
    return wordStartMs;
  }

  const threshold = computeVoiceThresholdDbfs(rms);
  const maxScanMs = Math.min(wordEndMs - 20, wordStartMs + 250);
  const startIdx = Math.max(0, Math.floor(wordStartMs / rms.frameMs));
  const endIdx = Math.min(
    rms.framesDbfs.length - 1,
    Math.floor(maxScanMs / rms.frameMs),
  );

  for (let i = startIdx; i <= endIdx; i++) {
    if (rms.framesDbfs[i]! >= threshold) {
      return Math.max(wordStartMs, i * rms.frameMs);
    }
  }

  return wordStartMs;
}

/**
 * Refines an ASR word end timestamp backward to the actual vocal offset when
 * ASR trails into room silence after the word finishes.
 */
export function refineWordEndMs(
  rms: RmsEnvelope,
  wordStartMs: number,
  wordEndMs: number,
): number {
  if (rms.framesDbfs.length === 0 || wordEndMs - wordStartMs < 60) {
    return wordEndMs;
  }

  const threshold = computeVoiceThresholdDbfs(rms);
  const minScanMs = Math.max(wordStartMs + 20, wordEndMs - 250);
  const startIdx = Math.max(0, Math.floor(minScanMs / rms.frameMs));
  const endIdx = Math.min(
    rms.framesDbfs.length - 1,
    Math.floor(wordEndMs / rms.frameMs),
  );

  for (let i = endIdx; i >= startIdx; i--) {
    if (rms.framesDbfs[i]! >= threshold) {
      return Math.min(wordEndMs, (i + 1) * rms.frameMs);
    }
  }

  return wordEndMs;
}

export interface GapEnergyAnalysis {
  kind: GapKind;
  peakDbfs: number;
  meanDbfs: number;
}

/**
 * Classifies a non-word gap:
 * - "audio": loud untranscribed audio or neural speech (VAD >= 0.50)
 * - "breath": non-speech energy bump above silence floor and below speech peak
 * - "silence": stays at or below the silence floor without neural speech
 */
export function analyzeGapEnergy(
  rms: RmsEnvelope,
  startMs: number,
  endMs: number,
  floorDbfs = DEFAULT_BREATH_FLOOR_DBFS,
  vad?: VadTimeline,
): GapEnergyAnalysis {
  if (rms.framesDbfs.length === 0 || endMs <= startMs) {
    return { kind: "silence", peakDbfs: MIN_DBFS, meanDbfs: MIN_DBFS };
  }

  // Inset by one frame on both ends for longer gaps to avoid bleed from neighboring words.
  const insetMs = endMs - startMs >= rms.frameMs * 6 ? rms.frameMs : 0;
  const effectiveStart = startMs + insetMs;
  const effectiveEnd = Math.max(effectiveStart + rms.frameMs, endMs - insetMs);

  const startIdx = Math.max(0, Math.floor(effectiveStart / rms.frameMs));
  const endIdx = Math.min(
    rms.framesDbfs.length - 1,
    Math.max(startIdx, Math.ceil(effectiveEnd / rms.frameMs) - 1),
  );

  let peakDbfs = MIN_DBFS;
  let sumDbfs = 0;
  let count = 0;

  for (let i = startIdx; i <= endIdx; i++) {
    const db = rms.framesDbfs[i]!;
    if (db > peakDbfs) {
      peakDbfs = db;
    }
    sumDbfs += db;
    count++;
  }

  const meanDbfs =
    count > 0 ? Math.round((sumDbfs / count) * 100) / 100 : MIN_DBFS;

  // Check Silero VAD inside the gap inset (with 32ms inset to avoid neighboring word bleed).
  let maxVadProb = 0;
  if (vad && vad.frameProbs.length > 0) {
    const vadInset = endMs - startMs >= vad.frameMs * 4 ? vad.frameMs : 0;
    const vStart = Math.max(0, Math.floor((startMs + vadInset) / vad.frameMs));
    const vEnd = Math.min(
      vad.frameProbs.length - 1,
      Math.max(vStart, Math.ceil((endMs - vadInset) / vad.frameMs) - 1),
    );
    for (let i = vStart; i <= vEnd; i++) {
      if (vad.frameProbs[i]! > maxVadProb) {
        maxVadProb = vad.frameProbs[i]!;
      }
    }
  }

  if (
    maxVadProb >= 0.5 ||
    (rms.speechPeakDbfs > floorDbfs && peakDbfs >= rms.speechPeakDbfs)
  ) {
    return { kind: "audio", peakDbfs, meanDbfs };
  }

  if (peakDbfs <= floorDbfs) {
    return { kind: "silence", peakDbfs, meanDbfs };
  }

  return {
    kind: "breath",
    peakDbfs,
    meanDbfs,
  };
}

/**
 * Finds the timestamp (ms) with the lowest RMS energy within [minMs, maxMs],
 * breaking ties toward targetMs.
 */
export function findQuietestTimestampMs(
  rms: RmsEnvelope,
  targetMs: number,
  minMs: number,
  maxMs: number,
): number {
  const clampedMin = Math.max(0, Math.min(minMs, maxMs));
  const clampedMax = Math.min(rms.durationMs, Math.max(minMs, maxMs));
  const clampedTarget = Math.max(clampedMin, Math.min(clampedMax, targetMs));

  if (rms.framesDbfs.length === 0 || clampedMax <= clampedMin) {
    return Math.round(clampedTarget);
  }

  const startIdx = Math.max(0, Math.floor(clampedMin / rms.frameMs));
  const endIdx = Math.min(
    rms.framesDbfs.length - 1,
    Math.floor(clampedMax / rms.frameMs),
  );

  let bestDb = Number.POSITIVE_INFINITY;
  let bestTs = clampedTarget;
  let bestDist = Number.POSITIVE_INFINITY;

  for (let i = startIdx; i <= endIdx; i++) {
    const db = rms.framesDbfs[i]!;
    const frameCenter = Math.max(
      clampedMin,
      Math.min(clampedMax, i * rms.frameMs + rms.frameMs / 2),
    );
    const dist = Math.abs(frameCenter - clampedTarget);

    if (
      db < bestDb - 0.05 ||
      (Math.abs(db - bestDb) <= 0.05 && dist < bestDist)
    ) {
      bestDb = db;
      bestTs = frameCenter;
      bestDist = dist;
    }
  }

  return Math.round(bestTs);
}
