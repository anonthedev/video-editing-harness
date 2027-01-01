import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  readVersionTree,
  writeTranscript,
  type TranscriptDocument,
} from "@shilp/core";
import {
  buildH264EncodeArgs,
  detectVideoEncoders,
  exportSubtitles,
  exportVideo,
  extractThumbnail,
  formatDoctorReport,
  initProjectFolder,
  listWorkspaceExports,
  probeVideoMetadata,
  resetVideoEncoderCache,
  runDoctor,
} from "../src/index.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function generateLandscapeClip(outPath: string, durationSec = 2): void {
  const res = spawnSync(
    "ffmpeg",
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      `color=c=0x1e293b:s=640x360:r=25:d=${durationSec}`,
      "-f",
      "lavfi",
      "-i",
      `sine=frequency=440:sample_rate=48000:duration=${durationSec}`,
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-preset",
      "ultrafast",
      "-c:a",
      "aac",
      "-shortest",
      outPath,
    ],
    { encoding: "utf8" },
  );
  if (res.status !== 0) {
    throw new Error(`ffmpeg synthetic clip failed: ${res.stderr}`);
  }
}

describe("hardware encoder detection, Export Kit (MP4 + SRT/VTT + thumbnail), and shilp doctor", () => {
  it("probes available encoders and builds valid FFmpeg flags for GPU and CPU codecs", async () => {
    resetVideoEncoderCache();
    const detected = await detectVideoEncoders();
    expect(detected.encoders.length).toBeGreaterThanOrEqual(1);
    expect(detected.preferred.available).toBe(true);

    expect(buildH264EncodeArgs("h264_nvenc", { quality: "high" }).videoArgs).toContain(
      "h264_nvenc",
    );
    expect(buildH264EncodeArgs("h264_videotoolbox").videoArgs).toContain(
      "h264_videotoolbox",
    );
    const vaapi = buildH264EncodeArgs("h264_vaapi");
    expect(vaapi.inputPrefixArgs).toContain("-vaapi_device");
    expect(vaapi.vaapiFilterSuffix).toContain("hwupload");
    expect(buildH264EncodeArgs("libx264", { quality: "compact" }).videoArgs).toContain(
      "libx264",
    );
  }, 20_000);

  it("exports platform preset MP4 (cover & blurred contain), aligned SRT/VTT, and thumbnail without mutating versions.json", async () => {
    const tmp = await makeTempDir("shilp-export-");
    const projectDir = path.join(tmp, "export-demo");
    const clip = path.join(tmp, "clip.mp4");
    generateLandscapeClip(clip, 2);

    await initProjectFolder({ folderPath: projectDir, sourceFiles: [clip] });
    const transcript: TranscriptDocument = {
      version: 1,
      provider: "deepgram",
      model: "nova-3",
      language: "en",
      durationMs: 2000,
      words: [
        { id: "w0001", index: 0, text: "hello", punctuatedText: "Hello", startMs: 100, endMs: 500, confidence: 0.99, isFiller: false },
        { id: "w0002", index: 1, text: "export", punctuatedText: "export", startMs: 550, endMs: 1050, confidence: 0.99, isFiller: false },
        { id: "w0003", index: 2, text: "world", punctuatedText: "world.", startMs: 1100, endMs: 1700, confidence: 0.99, isFiller: false },
      ],
      gaps: [],
    };
    await writeTranscript(projectDir, transcript);

    // 1. Export to Reels 9:16 with cover crop + SRT + VTT + thumbnail
    const exp1 = await exportVideo({
      workspaceDir: projectDir,
      preset: "reels_tiktok",
      quality: "balanced",
      fitMode: "cover",
      includeSrt: true,
      includeVtt: true,
      thumbnailTimeMs: 500,
    });

    expect(exp1.width).toBe(1080);
    expect(exp1.height).toBe(1920);
    expect(existsSync(exp1.outputPath)).toBe(true);
    expect(exp1.srtPath && existsSync(exp1.srtPath)).toBe(true);
    expect(exp1.vttPath && existsSync(exp1.vttPath)).toBe(true);
    expect(exp1.thumbnailPath && existsSync(exp1.thumbnailPath)).toBe(true);

    const srtText = await readFile(exp1.srtPath!, "utf8");
    expect(srtText).toContain("Hello export world.");

    const outMeta = await probeVideoMetadata(exp1.outputPath);
    expect(outMeta.width).toBe(1080);
    expect(outMeta.height).toBe(1920);
    expect(outMeta.hasAudio).toBe(true);

    // 2. Export to Square 1:1 with blurred-backdrop contain mode
    const exp2 = await exportVideo({
      workspaceDir: projectDir,
      preset: "square_1_1",
      quality: "compact",
      fitMode: "contain",
    });
    expect(exp2.width).toBe(1080);
    expect(exp2.height).toBe(1080);

    // 3. Standalone subtitles & thumbnail helpers + exports listing
    const subs = await exportSubtitles({ workspaceDir: projectDir, format: "srt" });
    expect(subs.cueCount).toBe(1);
    const thumb = await extractThumbnail({ workspaceDir: projectDir, timeMs: 800, width: 320 });
    expect(existsSync(thumb.outputPath)).toBe(true);
    expect(thumb.sizeBytes).toBeGreaterThan(200);

    const listed = await listWorkspaceExports(projectDir);
    expect(listed.some((f) => f.kind === "video")).toBe(true);
    expect(listed.some((f) => f.kind === "subtitle")).toBe(true);
    expect(listed.some((f) => f.kind === "image")).toBe(true);

    // versions.json must still only contain v0 (exports never mutate version tree)
    const tree = await readVersionTree(projectDir);
    expect(tree?.nodes).toHaveLength(1);
  }, 30_000);

  it("runs shilp doctor diagnostics cleanly without leaking API key values", async () => {
    const report = await runDoctor({
      agents: [
        {
          name: "codex",
          displayName: "Codex",
          binary: "codex",
          transport: "cli",
          available: true,
          resolvedPath: "/usr/bin/codex",
        },
      ],
    });
    expect(report.checks.some((c) => c.id === "ffmpeg" && c.status === "ok")).toBe(true);
    expect(report.checks.some((c) => c.id === "models" && c.status === "ok")).toBe(true);
    expect(report.checks.some((c) => c.id === "hwaccel")).toBe(true);
    expect(report.availableAgents).toEqual(["codex"]);

    const formatted = formatDoctorReport(report);
    expect(formatted).toContain("shilp doctor");
    expect(formatted).toContain("FFmpeg & FFprobe");
    // Ensure secret values are never echoed in formatted output
    if (process.env.ELEVENLABS_API_KEY) {
      expect(formatted).not.toContain(process.env.ELEVENLABS_API_KEY);
    }
  }, 20_000);
});
