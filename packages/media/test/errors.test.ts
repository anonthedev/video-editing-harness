import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DeepgramTranscriber,
  MISSING_DEEPGRAM_KEY_ERROR,
  NO_AUDIO_STREAM_ERROR,
  probeMedia,
  resolveDeepgramApiKey,
  runProcess,
} from "../src/index.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("fail-fast error handling", () => {
  it("fails fast when DEEPGRAM_API_KEY is missing", () => {
    const previous = process.env.DEEPGRAM_API_KEY;
    delete process.env.DEEPGRAM_API_KEY;
    try {
      expect(() => resolveDeepgramApiKey([os.tmpdir()])).toThrow(
        MISSING_DEEPGRAM_KEY_ERROR,
      );
    } finally {
      if (previous !== undefined) {
        process.env.DEEPGRAM_API_KEY = previous;
      }
    }
  });

  it("fails fast with HTTP status when Deepgram returns an error", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "shilp-dg-err-"));
    tempDirs.push(dir);
    const dummyAudio = path.join(dir, "sample.flac");
    await writeFile(dummyAudio, Buffer.from("fake-flac"));

    const transcriber = new DeepgramTranscriber({
      apiKey: "test-key",
      fetchImpl: async () =>
        new Response("Unauthorized", { status: 401, statusText: "Unauthorized" }),
    });

    await expect(transcriber.transcribe(dummyAudio)).rejects.toThrow(/HTTP 401/);
  });

  it("fails fast when input video has no audio stream", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "shilp-noaudio-"));
    tempDirs.push(dir);
    const silentMp4 = path.join(dir, "silent.mp4");

    await runProcess("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=black:s=320x240:d=1:r=24",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      silentMp4,
    ]);

    await expect(probeMedia(silentMp4)).rejects.toThrow(NO_AUDIO_STREAM_ERROR);
  });
});
