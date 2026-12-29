import { describe, expect, it } from "vitest";
import {
  buildTranscriptDocument,
  createInitialEdl,
  formatCompactTranscript,
  type RmsEnvelope,
} from "../src/index.js";

function makeRms(durationMs: number, overrides: Record<number, number> = {}): RmsEnvelope {
  const count = Math.ceil(durationMs / 10);
  const framesDbfs = Array.from({ length: count }, (_, idx) => overrides[idx] ?? -90);
  return {
    version: 1,
    frameMs: 10,
    sampleRate: 16000,
    durationMs,
    speechPeakDbfs: -10,
    framesDbfs,
  };
}

describe("transcript normalization and formatting", () => {
  it("marks filler tokens, classifies pauses >= 250ms, and formats compact transcript", () => {
    // Breath bump inside 1.0s-1.5s gap (frames 115..135 at -30 dBFS)
    const overrides: Record<number, number> = {};
    for (let i = 10; i < 40; i++) overrides[i] = -10;
    for (let i = 60; i < 100; i++) overrides[i] = -10;
    for (let i = 115; i < 135; i++) overrides[i] = -30;
    for (let i = 150; i < 190; i++) overrides[i] = -10;
    for (let i = 240; i < 280; i++) overrides[i] = -10;

    const rms = makeRms(3000, overrides);
    const transcript = buildTranscriptDocument({
      provider: "deepgram",
      model: "nova-2",
      durationMs: 3000,
      rms,
      rawWords: [
        { word: "hello", punctuatedWord: "Hello,", startSec: 0.1, endSec: 0.4 },
        { word: "umm", punctuatedWord: "umm,", startSec: 0.6, endSec: 1.0 },
        { word: "world", punctuatedWord: "world.", startSec: 1.5, endSec: 1.9 },
        { word: "done", punctuatedWord: "Done.", startSec: 2.4, endSec: 2.8 },
      ],
    });

    expect(transcript.words).toHaveLength(4);
    expect(transcript.words[0]!.id).toBe("w0001");
    expect(transcript.words[0]!.isFiller).toBe(false);
    expect(transcript.words[1]!.id).toBe("w0002");
    expect(transcript.words[1]!.isFiller).toBe(true);

    // 0.4-0.6s is 200ms (<250ms) so NOT recorded as a long pause;
    // 1.0-1.5s is 500ms breath; 1.9-2.4s is 500ms silence.
    expect(transcript.gaps).toHaveLength(2);
    expect(transcript.gaps[0]!.kind).toBe("breath");
    expect(transcript.gaps[0]!.durationMs).toBe(500);
    expect(transcript.gaps[1]!.kind).toBe("silence");
    expect(transcript.gaps[1]!.durationMs).toBe(500);

    const compact = formatCompactTranscript(transcript, createInitialEdl());
    expect(compact).toContain("[w0002 0.60s-1.00s] umm, [filler]");
    expect(compact).toContain("[breath: 500ms]");
    expect(compact).toContain("[silence: 500ms]");
  });
});
