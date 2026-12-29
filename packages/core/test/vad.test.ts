import { describe, expect, it } from "vitest";
import {
  analyzeGapEnergy,
  buildVadTimeline,
  findFillerBoundaryValleyMs,
  findLeadingFillerValleyMs,
  refineWordEndWithVad,
  refineWordStartWithVad,
  type RmsEnvelope,
} from "../src/index.js";

describe("Silero VAD timeline integration", () => {
  it("extracts hysteresis speech segments, refines word boundaries without clipping fricative tails, and flags untranscribed speech gaps", () => {
    // 1000ms timeline at 32ms frames (~32 frames)
    const frameProbs = Array.from({ length: 32 }, () => 0.02);
    // Speech word at frames 8..16 (256..544ms)
    for (let i = 8; i <= 15; i++) frameProbs[i] = 0.88;
    frameProbs[16] = 0.28; // soft trailing fricative ("s")
    // Untranscribed speech outtake at frames 24..29 (768..960ms)
    for (let i = 24; i <= 29; i++) frameProbs[i] = 0.91;

    const vad = buildVadTimeline({
      model: "silero-vad-v5",
      sampleRate: 16000,
      frameMs: 32,
      durationMs: 1024,
      frameProbs,
    });

    expect(vad.speechSegments).toHaveLength(2);
    expect(vad.speechSegments[0]!.startMs).toBe(256);

    // RMS drops to -52 dBFS during the quiet trailing fricative (500..560ms)
    const framesDbfs = Array.from({ length: 103 }, () => -58);
    for (let i = 26; i < 50; i++) framesDbfs[i] = -22;
    for (let i = 50; i < 56; i++) framesDbfs[i] = -52;
    const rms: RmsEnvelope = {
      version: 1,
      frameMs: 10,
      sampleRate: 16000,
      durationMs: 1024,
      speechPeakDbfs: -20,
      framesDbfs,
    };

    // ASR reported 150..560ms: VAD+RMS tightens start to 260ms while keeping soft tail through 559ms
    expect(refineWordStartWithVad(vad, rms, 150, 560)).toBe(260);
    expect(refineWordEndWithVad(vad, rms, 150, 560)).toBe(559);

    // Gap at 700..1000ms has high Silero VAD probability -> classified as "audio"
    const gap = analyzeGapEnergy(rms, 700, 1000, -45, vad);
    expect(gap.kind).toBe("audio");

    // Early ASR end (480ms) extends to VAD speech end (544ms) when maxAllowedEndMs permits
    expect(refineWordEndWithVad(vad, rms, 256, 480, 650)).toBe(544);
  });

  it("detects an internal RMS valley when a dropped filler leaks into the end of a kept word", () => {
    // 600ms window: word peak at 100..220ms (-22 dBFS), valley at 250..270ms (-46 dBFS),
    // leaked filler peak at 300..500ms (-25 dBFS)
    const framesDbfs = Array.from({ length: 60 }, () => -58);
    for (let i = 10; i < 23; i++) framesDbfs[i] = -22;
    for (let i = 23; i < 28; i++) framesDbfs[i] = -46;
    for (let i = 28; i < 52; i++) framesDbfs[i] = -25;

    const rms: RmsEnvelope = {
      version: 1,
      frameMs: 10,
      sampleRate: 16000,
      durationMs: 600,
      speechPeakDbfs: -22,
      framesDbfs,
    };

    const split = findFillerBoundaryValleyMs(rms, 80, 520);
    expect(split).not.toBeNull();
    expect(split!).toBeGreaterThanOrEqual(230);
    expect(split!).toBeLessThanOrEqual(280);
  });

  it("walks backward across contiguous voiced RMS when Silero VAD lags behind consonant onset, and splits leading leaked fillers", () => {
    // Word reported 0..400ms; silence 0..150ms (-65 dB), consonant+vowel 160..360ms (-30 dB),
    // but Silero VAD doesn't cross 0.30 until frame 9 (288ms) — >120ms late.
    const frameProbs = Array.from({ length: 14 }, () => 0.02);
    frameProbs[9] = 0.42;
    frameProbs[10] = 0.65;
    const vad = buildVadTimeline({
      model: "silero-vad-v5",
      sampleRate: 16000,
      frameMs: 32,
      durationMs: 448,
      frameProbs,
    });
    const framesDbfs = Array.from({ length: 45 }, () => -65);
    for (let i = 16; i < 36; i++) framesDbfs[i] = -30;
    const rms: RmsEnvelope = {
      version: 1,
      frameMs: 10,
      sampleRate: 16000,
      durationMs: 450,
      speechPeakDbfs: -25,
      framesDbfs,
    };

    expect(refineWordStartWithVad(vad, rms, 0, 400)).toBe(160);

    // Leading leaked filler ("uh" tail at 0..40ms -31 dB, valley at 60..70ms -40 dB, "who" peak at 100..220ms -26 dB)
    const leadFrames = Array.from({ length: 30 }, () => -65);
    for (let i = 0; i < 5; i++) leadFrames[i] = -31;
    leadFrames[5] = -37;
    leadFrames[6] = -40;
    leadFrames[7] = -39;
    for (let i = 8; i < 24; i++) leadFrames[i] = -26;
    const leadRms: RmsEnvelope = {
      version: 1,
      frameMs: 10,
      sampleRate: 16000,
      durationMs: 300,
      speechPeakDbfs: -26,
      framesDbfs: leadFrames,
    };
    const leadSplit = findLeadingFillerValleyMs(leadRms, 0, 240);
    expect(leadSplit).not.toBeNull();
    expect(leadSplit!).toBeGreaterThanOrEqual(55);
    expect(leadSplit!).toBeLessThanOrEqual(80);
  });
});
