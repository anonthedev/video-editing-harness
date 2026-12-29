import { describe, expect, it } from "vitest";
import {
  applyEdlOps,
  buildTranscriptDocument,
  compileEdlToSegments,
  createInitialEdl,
  EMPTY_EDIT_ERROR,
  summarizeEdl,
  type RmsEnvelope,
} from "../src/index.js";

function buildFixture() {
  const durationMs = 4000;
  const framesDbfs = Array.from({ length: 400 }, () => -60);
  // Speech frames
  for (let i = 20; i < 60; i++) framesDbfs[i] = -10; // w1: 200-600
  for (let i = 80; i < 110; i++) framesDbfs[i] = -12; // w2 (um): 800-1100
  for (let i = 130; i < 170; i++) framesDbfs[i] = -10; // w3: 1300-1700
  // Breath in 1700-2500 gap
  for (let i = 195; i < 225; i++) framesDbfs[i] = -30;
  for (let i = 250; i < 290; i++) framesDbfs[i] = -10; // w4: 2500-2900
  for (let i = 300; i < 340; i++) framesDbfs[i] = -10; // w5: 3000-3400

  // Carve explicit quietest valleys near expected padded cut boundaries:
  // w1 ends 600, +50ms padding -> 650ms; put deepest valley at 675ms (frame 67)
  framesDbfs[67] = -95;
  // w3 starts 1300, -50ms padding -> 1250ms; put deepest valley at 1235ms (frame 123)
  framesDbfs[123] = -95;

  const rms: RmsEnvelope = {
    version: 1,
    frameMs: 10,
    sampleRate: 16000,
    durationMs,
    speechPeakDbfs: -10,
    framesDbfs,
  };

  const transcript = buildTranscriptDocument({
    provider: "deepgram",
    model: "nova-2",
    durationMs,
    rms,
    rawWords: [
      { word: "today", punctuatedWord: "Today.", startSec: 0.2, endSec: 0.6 },
      { word: "um", punctuatedWord: "um", startSec: 0.8, endSec: 1.1 },
      { word: "we", punctuatedWord: "we", startSec: 1.3, endSec: 1.7 },
      { word: "ship", punctuatedWord: "ship", startSec: 2.5, endSec: 2.9 },
      { word: "fast", punctuatedWord: "fast.", startSec: 3.0, endSec: 3.4 },
    ],
  });

  return { rms, transcript };
}

describe("EDL mutations and RMS-snapped segment compilation", () => {
  it("initializes keep-all EDL, applies all edit ops, and rejects empty edits", () => {
    const { transcript } = buildFixture();
    const initial = createInitialEdl();
    expect(initial.revision).toBe(0);
    expect(initial.droppedWordIds).toEqual([]);
    expect(initial.renderOptions.wordPaddingMs).toBe(50);
    expect(initial.renderOptions.maxPauseMs).toBe(250);
    expect(initial.renderOptions.crossfadeMs).toBe(30);
    expect(initial.renderOptions.normalizeAudio).toBe(true);
    expect(initial.renderOptions.targetLufs).toBe(-14);

    const afterOps = applyEdlOps(initial, transcript, [
      { type: "drop_fillers" },
      { type: "drop_words", wordIds: ["w0005"] },
      { type: "trim_pauses", maxPauseMs: 200, trimBreaths: true },
      { type: "set_pause_after", wordId: "w0003", pauseMs: 180 },
    ]);

    expect(afterOps.revision).toBe(1);
    expect(afterOps.droppedWordIds).toEqual(["w0002", "w0005"]);
    expect(afterOps.trimLongPauses).toBe(true);
    expect(afterOps.trimBreaths).toBe(true);
    expect(afterOps.renderOptions.maxPauseMs).toBe(200);
    expect(afterOps.pauseOverridesMs).toEqual({ w0003: 180 });

    const restored = applyEdlOps(afterOps, transcript, [
      { type: "keep_words", wordIds: ["w0005"] },
    ]);
    expect(restored.droppedWordIds).toEqual(["w0002"]);

    const reset = applyEdlOps(restored, transcript, [{ type: "reset" }]);
    expect(reset.droppedWordIds).toEqual([]);
    expect(reset.pauseOverridesMs).toEqual({});
    expect(reset.trimLongPauses).toBe(false);

    expect(() =>
      applyEdlOps(reset, transcript, [
        { type: "drop_words", fromWordId: "w0001", toWordId: "w0005" },
      ]),
    ).toThrow(EMPTY_EDIT_ERROR);
  });

  it("snaps cuts to lowest RMS valley within +-40ms after 50ms padding without intruding into dropped words, and merges <40ms gaps", () => {
    const { rms, transcript } = buildFixture();
    const edl = applyEdlOps(createInitialEdl(), transcript, [
      { type: "drop_fillers" },
      { type: "trim_pauses", trimLongPauses: true, trimBreaths: true },
    ]);

    const segments = compileEdlToSegments(edl, transcript, rms);
    // Expect 3 segments: [w1], [w3], [w4, w5] (w4 and w5 stay merged since 100ms < 250ms)
    expect(segments).toHaveLength(3);
    expect(segments[0]!.wordIds).toEqual(["w0001"]);
    expect(segments[1]!.wordIds).toEqual(["w0003"]);
    expect(segments[2]!.wordIds).toEqual(["w0004", "w0005"]);

    // w1 end snaps from 650ms to the -95 dBFS valley at 675ms, never crossing dropped w2 start (800ms)
    expect(segments[0]!.endMs).toBe(675);
    expect(segments[0]!.endMs).toBeLessThanOrEqual(800);

    // w3 start snaps from 1250ms to the -95 dBFS valley at 1235ms, never crossing dropped w2 end (1100ms)
    expect(segments[1]!.startMs).toBe(1235);
    expect(segments[1]!.startMs).toBeGreaterThanOrEqual(1100);

    // Now test merging when a dropped word sits so tightly that padded segments are <40ms apart
    const tightTranscript = buildTranscriptDocument({
      provider: "deepgram",
      model: "nova-2",
      durationMs: 2000,
      rms,
      rawWords: [
        { word: "one", punctuatedWord: "one", startSec: 0.2, endSec: 0.5 },
        { word: "uh", punctuatedWord: "uh", startSec: 0.51, endSec: 0.53 },
        { word: "two", punctuatedWord: "two", startSec: 0.54, endSec: 0.9 },
      ],
    });
    const tightEdl = applyEdlOps(createInitialEdl(), tightTranscript, [
      { type: "drop_fillers" },
    ]);
    const mergedSegments = compileEdlToSegments(tightEdl, tightTranscript, rms);
    // Gap between w1 hardMax (510ms) and w3 hardMin (530ms) is 20ms (<40ms) -> merged into 1 segment
    expect(mergedSegments).toHaveLength(1);
    expect(mergedSegments[0]!.wordIds).toEqual(["w0001", "w0003"]);
  });

  it("leaves a ~220ms room-tone outro on the final segment before any trailing breath bump and flags active-speech rough cuts", () => {
    // 2000ms clip: w1 "tournament" (200..700ms), w2 "or" (700..900ms), w3 "something." (900..1300ms)
    // continuous speech 200..1300ms (-28 dB), clean room tone 1300..1680ms (-70 dB), breath bump at 1720ms (-38 dB)
    const framesDbfs = Array.from({ length: 200 }, () => -70);
    for (let i = 20; i < 130; i++) framesDbfs[i] = -28;
    for (let i = 172; i < 180; i++) framesDbfs[i] = -38;

    const rms: RmsEnvelope = {
      version: 1,
      frameMs: 10,
      sampleRate: 16000,
      durationMs: 2000,
      speechPeakDbfs: -28,
      framesDbfs,
    };

    const transcript = buildTranscriptDocument({
      provider: "deepgram",
      model: "nova-3",
      durationMs: 2000,
      rms,
      rawWords: [
        { word: "tournament", punctuatedWord: "tournament", startSec: 0.2, endSec: 0.7 },
        { word: "or", punctuatedWord: "or", startSec: 0.7, endSec: 0.9 },
        { word: "something", punctuatedWord: "something.", startSec: 0.9, endSec: 1.3 },
      ],
    });

    // Keeping the natural ending leaves ~220ms room tone (~1520ms) and stops well before the 1720ms bump
    const keepSummary = summarizeEdl(createInitialEdl(), transcript, rms);
    expect(keepSummary.roughCuts).toHaveLength(0);
    expect(keepSummary.segments[0]!.endMs).toBeGreaterThanOrEqual(1480);
    expect(keepSummary.segments[0]!.endMs).toBeLessThanOrEqual(1680);

    // Dropping trailing coarticulated "or something." triggers an isFinalEnding rough-cut warning
    const choppedEdl = applyEdlOps(createInitialEdl(), transcript, [
      { type: "drop_words", wordIds: ["w0002", "w0003"] },
    ]);
    const choppedSummary = summarizeEdl(choppedEdl, transcript, rms);
    expect(choppedSummary.roughCuts).toHaveLength(1);
    expect(choppedSummary.roughCuts[0]!.isFinalEnding).toBe(true);
    expect(choppedSummary.roughCuts[0]!.wordId).toBe("w0001");
  });
});
