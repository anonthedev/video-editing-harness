import { describe, expect, it } from "vitest";
import {
  analyzeGapEnergy,
  computeRmsEnvelope,
  findQuietestTimestampMs,
  refineWordEndMs,
  refineWordStartMs,
} from "../src/index.js";

function makeSinePcm(
  durationMs: number,
  sampleRate: number,
  segments: Array<{ startMs: number; endMs: number; amplitude: number }>,
): Int16Array {
  const totalSamples = Math.round((durationMs / 1000) * sampleRate);
  const out = new Int16Array(totalSamples);
  for (const seg of segments) {
    const startSample = Math.max(0, Math.round((seg.startMs / 1000) * sampleRate));
    const endSample = Math.min(
      totalSamples,
      Math.round((seg.endMs / 1000) * sampleRate),
    );
    for (let i = startSample; i < endSample; i++) {
      const sample = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * seg.amplitude;
      out[i] = Math.round(sample * 32767);
    }
  }
  return out;
}

describe("RMS energy and breath detection", () => {
  it("computes 10ms RMS dBFS frames and distinguishes silent gaps from breath bumps", () => {
    const sampleRate = 16000;
    // 0-500ms: speech (-6 dBFS), 500-1000ms: pure silence, 1000-1500ms: speech,
    // 1500-2000ms: audible breath (-28 dBFS), 2000-2500ms: speech
    const pcm = makeSinePcm(2500, sampleRate, [
      { startMs: 0, endMs: 500, amplitude: 0.5 },
      { startMs: 1000, endMs: 1500, amplitude: 0.5 },
      { startMs: 1650, endMs: 1850, amplitude: 0.04 },
      { startMs: 2000, endMs: 2500, amplitude: 0.5 },
    ]);

    const rms = computeRmsEnvelope(pcm, sampleRate, 10);
    expect(rms.frameMs).toBe(10);
    expect(rms.framesDbfs).toHaveLength(250);
    expect(rms.speechPeakDbfs).toBeGreaterThan(-15);

    const silentGap = analyzeGapEnergy(rms, 500, 1000);
    expect(silentGap.kind).toBe("silence");
    expect(silentGap.peakDbfs).toBeLessThan(-45);

    const breathGap = analyzeGapEnergy(rms, 1500, 2000);
    expect(breathGap.kind).toBe("breath");
    expect(breathGap.peakDbfs).toBeGreaterThan(-45);
    expect(breathGap.peakDbfs).toBeLessThan(rms.speechPeakDbfs);
  });

  it("finds the quietest RMS valley inside a bounded window", () => {
    const rms = {
      version: 1 as const,
      frameMs: 10,
      sampleRate: 16000,
      durationMs: 200,
      speechPeakDbfs: -10,
      // Quietest frame at index 12 (125ms)
      framesDbfs: [
        -12, -12, -12, -15, -20, -25, -30, -35, -40, -45, -50, -55, -80, -50,
        -40, -30, -20, -15, -12, -12,
      ],
    };

    const snapped = findQuietestTimestampMs(rms, 100, 80, 150);
    expect(snapped).toBe(125);
  });

  it("refines early ASR word starts and late ends to vocal energy and classifies loud non-word audio", () => {
    // 1000ms envelope: noise floor -58 dBFS, actual voice at 320..580ms (-22 dBFS),
    // loud untranscribed sound at 750..900ms (-12 dBFS)
    const framesDbfs = Array.from({ length: 100 }, () => -58);
    for (let i = 32; i < 58; i++) framesDbfs[i] = -22;
    for (let i = 75; i < 90; i++) framesDbfs[i] = -12;

    const rms = {
      version: 1 as const,
      frameMs: 10,
      sampleRate: 16000,
      durationMs: 1000,
      speechPeakDbfs: -20,
      framesDbfs,
    };

    // ASR said 200..660ms -> refines to 320..580ms
    expect(refineWordStartMs(rms, 200, 660)).toBe(320);
    expect(refineWordEndMs(rms, 200, 660)).toBe(580);

    const loudGap = analyzeGapEnergy(rms, 700, 950);
    expect(loudGap.kind).toBe("audio");
  });
});
