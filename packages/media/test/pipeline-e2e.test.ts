import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyEdlOps, writeEdl } from "@shilp/core";
import {
  analyzeVideo,
  probeMedia,
  renderRoughCut,
  runProcess,
  type Transcriber,
} from "../src/index.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("deterministic end-to-end rough-cut render", () => {
  it("analyzes a synthetic MP4, drops a filler + long pause, and renders a shortened synchronized MP4", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "shilp-e2e-"));
    tempDirs.push(dir);
    const inputMp4 = path.join(dir, "talking.mp4");

    // 4-second synthetic test video with audio tone (440 Hz)
    await runProcess("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=4:size=320x240:rate=25",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=4:sample_rate=48000",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      inputMp4,
    ]);

    const stubTranscriber: Transcriber = {
      async transcribe() {
        return {
          provider: "stub",
          model: "test",
          words: [
            { word: "hello", punctuatedWord: "Hello", startSec: 0.2, endSec: 0.7 },
            { word: "um", punctuatedWord: "um", startSec: 1.0, endSec: 1.4 },
            { word: "world", punctuatedWord: "world!", startSec: 2.8, endSec: 3.5 },
          ],
        };
      },
    };

    const analyzed = await analyzeVideo({
      videoPath: inputMp4,
      transcriber: stubTranscriber,
    });

    expect(analyzed.transcript.words).toHaveLength(3);
    expect(analyzed.transcript.words[1]!.isFiller).toBe(true);

    const edited = applyEdlOps(analyzed.edl, analyzed.transcript, [
      { type: "drop_fillers", reason: "Remove filler" },
      { type: "trim_pauses", trimLongPauses: true, trimBreaths: true },
    ]);
    await writeEdl(analyzed.workspaceDir, edited, true);

    const rendered = await renderRoughCut({
      workspaceDir: analyzed.workspaceDir,
    });

    expect(rendered.segmentCount).toBe(2);
    expect(rendered.cutCount).toBe(1);
    expect(rendered.outputDurationMs).toBeLessThan(3000);
    expect(rendered.outputDurationMs).toBeGreaterThan(1000);

    const outMeta = await probeMedia(rendered.outputPath);
    expect(outMeta.hasAudio).toBe(true);
    expect(Math.abs(outMeta.durationMs - rendered.estimatedOutputDurationMs)).toBeLessThan(250);
  });
});
