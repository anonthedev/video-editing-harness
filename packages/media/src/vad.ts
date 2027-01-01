import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import {
  buildVadTimeline,
  DEFAULT_VAD_FRAME_MS,
  type VadTimeline,
} from "@shilp/core";

export interface VadAnalyzer {
  analyze(pcmBuffer: Buffer | Int16Array, sampleRate: number): Promise<VadTimeline>;
}

interface SileroV5Instance {
  process(audioFrame: Float32Array): Promise<{ isSpeech: number; notSpeech: number }>;
  destroy(): Promise<void>;
}

interface SileroV5Static {
  ["new"]: (
    ortInstance: unknown,
    modelFetcher: () => Promise<ArrayBuffer>,
  ) => Promise<SileroV5Instance>;
}

const SILERO_V5_FRAME_SAMPLES = 512; // 32ms at 16 kHz

/**
 * Runs Silero VAD v5 locally on CPU via onnxruntime-node (bundled through avr-vad)
 * on mono 16 kHz 16-bit signed PCM and returns 32ms frame probabilities + speech segments.
 */
export class SileroVadAnalyzer implements VadAnalyzer {
  async analyze(
    pcmInput: Buffer | Int16Array,
    sampleRate = 16000,
  ): Promise<VadTimeline> {
    if (sampleRate !== 16000) {
      throw new Error(
        `SileroVadAnalyzer requires 16000 Hz PCM (received ${sampleRate} Hz).`,
      );
    }

    const reqFromHere = createRequire(import.meta.url);
    const avrVadEntry = reqFromHere.resolve("avr-vad");
    const avrVadDistDir = path.dirname(avrVadEntry);
    const reqFromAvr = createRequire(avrVadEntry);

    const ort = reqFromAvr("onnxruntime-node") as unknown;
    const { SileroV5 } = reqFromAvr(
      path.join(avrVadDistDir, "common", "models", "v5.js"),
    ) as { SileroV5: SileroV5Static };

    const modelPath = path.join(avrVadDistDir, "silero_vad_v5.onnx");
    const modelFetcher = async (): Promise<ArrayBuffer> => {
      const buf = await readFile(modelPath);
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    };

    const samples =
      pcmInput instanceof Int16Array
        ? pcmInput
        : new Int16Array(
            pcmInput.buffer,
            pcmInput.byteOffset,
            Math.floor(pcmInput.byteLength / 2),
          );

    const durationMs = Math.round((samples.length / sampleRate) * 1000);
    const frameProbs: number[] = [];

    const model = await SileroV5.new(ort, modelFetcher);
    try {
      const frame = new Float32Array(SILERO_V5_FRAME_SAMPLES);
      for (let offset = 0; offset < samples.length; offset += SILERO_V5_FRAME_SAMPLES) {
        frame.fill(0);
        const end = Math.min(samples.length, offset + SILERO_V5_FRAME_SAMPLES);
        for (let i = offset; i < end; i++) {
          frame[i - offset] = samples[i]! / 32768;
        }
        const { isSpeech } = await model.process(frame);
        frameProbs.push(Number.isFinite(isSpeech) ? isSpeech : 0);
      }
    } finally {
      await model.destroy();
    }

    return buildVadTimeline({
      model: "silero-vad-v5",
      sampleRate,
      frameMs: DEFAULT_VAD_FRAME_MS,
      durationMs,
      frameProbs,
    });
  }
}

export async function analyzeSileroVad(
  pcmInput: Buffer | Int16Array,
  sampleRate = 16000,
): Promise<VadTimeline> {
  const analyzer = new SileroVadAnalyzer();
  return analyzer.analyze(pcmInput, sampleRate);
}
