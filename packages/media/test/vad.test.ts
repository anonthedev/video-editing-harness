import { describe, expect, it } from "vitest";
import { analyzeSileroVad } from "../src/index.js";

describe("Silero VAD v5 ONNX inference", () => {
  it("runs local silero_vad_v5.onnx on 16 kHz PCM and returns low probabilities for silence", async () => {
    const sampleRate = 16000;
    const silentPcm = new Int16Array(sampleRate); // 1 second of silence
    const vad = await analyzeSileroVad(silentPcm, sampleRate);

    expect(vad.model).toBe("silero-vad-v5");
    expect(vad.frameMs).toBe(32);
    expect(vad.frameProbs.length).toBeGreaterThanOrEqual(31);
    expect(vad.speechSegments).toHaveLength(0);
    expect(Math.max(...vad.frameProbs)).toBeLessThan(0.35);
  });
});
