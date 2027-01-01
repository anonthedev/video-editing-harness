import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeProjectManifest } from "@shilp/core";
import {
  FFMPEG_OUTPUT_OUTSIDE_WORKSPACE_ERROR,
  FFMPEG_PROTECTED_PATH_ERROR,
  FFPROBE_WRITE_FLAG_ERROR,
  probeMedia,
  runGuardedFfmpeg,
  runGuardedFfprobe,
  runProcess,
} from "../src/index.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

async function createSampleClip(
  outPath: string,
  durationSec: number,
  freqHz = 440,
): Promise<void> {
  await runProcess("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    `testsrc=duration=${durationSec}:size=320x240:rate=25`,
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=${freqHz}:duration=${durationSec}:sample_rate=48000`,
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    outPath,
  ]);
}

describe("guarded ffmpeg and ffprobe tools", () => {
  it("probes media with runGuardedFfprobe and blocks file-writing flags", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "shilp-fftools-"));
    tempDirs.push(dir);
    const clip = path.join(dir, "clip.mp4");
    await createSampleClip(clip, 2);

    const probed = await runGuardedFfprobe({
      args: [
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        clip,
      ],
    });
    const parsed = JSON.parse(probed.stdout) as {
      streams: Array<{ codec_type: string }>;
    };
    expect(parsed.streams.some((s) => s.codec_type === "video")).toBe(true);
    expect(parsed.streams.some((s) => s.codec_type === "audio")).toBe(true);

    await expect(
      runGuardedFfprobe({ args: ["-o", path.join(dir, "dump.txt"), clip] }),
    ).rejects.toThrow(FFPROBE_WRITE_FLAG_ERROR);

    await expect(
      runGuardedFfprobe({ args: ["-report", clip] }),
    ).rejects.toThrow(FFPROBE_WRITE_FLAG_ERROR);
  });

  it("speeds up a clip, merges two clips via tempFiles, and runs null analysis passes", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "shilp-fftools-"));
    tempDirs.push(dir);
    const clipA = path.join(dir, "a.mp4");
    const clipB = path.join(dir, "b.mp4");
    const workspaceDir = path.join(dir, "a.shilp");

    await createSampleClip(clipA, 2, 440);
    await createSampleClip(clipB, 2, 660);

    // 1. Speed up clipA by 2x
    const spedUp = await runGuardedFfmpeg({
      workspaceDir,
      args: [
        "-v",
        "error",
        "-i",
        clipA,
        "-vf",
        "setpts=0.5*PTS",
        "-af",
        "atempo=2.0",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-c:a",
        "aac",
      ],
      outputPath: "output/fast.mp4",
    });
    expect(spedUp.outputPath).toBe(path.join(workspaceDir, "output", "fast.mp4"));
    expect(spedUp.sizeBytes).toBeGreaterThan(0);

    const fastMeta = await probeMedia(spedUp.outputPath!);
    expect(fastMeta.durationMs).toBeGreaterThan(700);
    expect(fastMeta.durationMs).toBeLessThan(1300);

    // 2. Merge clipA + clipB using concat demuxer with tempFiles in .cache/
    const concatList = `file '${clipA}'\nfile '${clipB}'\n`;
    const merged = await runGuardedFfmpeg({
      workspaceDir,
      tempFiles: { "concat.txt": concatList },
      args: [
        "-v",
        "error",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        ".cache/concat.txt",
        "-c",
        "copy",
      ],
      outputPath: "output/merged.mp4",
    });
    expect(merged.writtenTempFiles).toEqual([
      path.join(workspaceDir, ".cache", "concat.txt"),
    ]);
    const mergedMeta = await probeMedia(merged.outputPath!);
    expect(mergedMeta.durationMs).toBeGreaterThan(3600);
    expect(mergedMeta.durationMs).toBeLessThan(4400);

    // 3. Null analysis pass (volumedetect)
    const analysis = await runGuardedFfmpeg({
      workspaceDir,
      args: ["-i", clipA, "-af", "volumedetect", "-f", "null"],
      outputPath: "-",
    });
    expect(analysis.outputPath).toBeNull();
    expect(analysis.stderr).toContain("mean_volume");
  });

  it("enforces workspace write boundary and protects source footage and metadata", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "shilp-ffguard-"));
    tempDirs.push(dir);
    const sourceClip = path.join(dir, "source.mp4");
    const workspaceDir = path.join(dir, "source.shilp");
    await createSampleClip(sourceClip, 1);

    const meta = await probeMedia(sourceClip);
    await writeProjectManifest(workspaceDir, {
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      sourcePath: sourceClip,
      workspaceDir,
      metadata: meta,
    });

    // Block writing outside workspace
    await expect(
      runGuardedFfmpeg({
        workspaceDir,
        args: ["-i", sourceClip, "-c", "copy"],
        outputPath: path.join(dir, "escaped.mp4"),
      }),
    ).rejects.toThrow(FFMPEG_OUTPUT_OUTSIDE_WORKSPACE_ERROR);

    await expect(
      runGuardedFfmpeg({
        workspaceDir,
        args: ["-i", sourceClip, "-c", "copy"],
        outputPath: "../escaped.mp4",
      }),
    ).rejects.toThrow(FFMPEG_OUTPUT_OUTSIDE_WORKSPACE_ERROR);

    // Block overwriting sourcePath even if passed in allowedOutputPaths
    await expect(
      runGuardedFfmpeg({
        workspaceDir,
        args: ["-i", sourceClip, "-c", "copy"],
        outputPath: sourceClip,
        allowedOutputPaths: [sourceClip],
      }),
    ).rejects.toThrow(FFMPEG_PROTECTED_PATH_ERROR);

    // Block overwriting an -i input inside the workspace
    const wsClip = path.join(workspaceDir, "output", "draft.mp4");
    await runGuardedFfmpeg({
      workspaceDir,
      args: ["-v", "error", "-i", sourceClip, "-c", "copy"],
      outputPath: wsClip,
    });
    await expect(
      runGuardedFfmpeg({
        workspaceDir,
        args: ["-i", wsClip, "-c", "copy"],
        outputPath: wsClip,
      }),
    ).rejects.toThrow(FFMPEG_PROTECTED_PATH_ERROR);

    // Block overwriting workspace JSON / revisions metadata
    for (const protectedTarget of [
      "project.json",
      "transcript.json",
      "edl.json",
      "rms.json",
      "vad.json",
      "revisions/rev-0000.json",
    ]) {
      await expect(
        runGuardedFfmpeg({
          workspaceDir,
          args: ["-i", sourceClip, "-c", "copy"],
          outputPath: protectedTarget,
        }),
      ).rejects.toThrow(FFMPEG_PROTECTED_PATH_ERROR);
    }

    // Block symlink escaping workspace
    const externalDir = path.join(dir, "outside");
    await writeFile(path.join(dir, "sentinel.txt"), "keep");
    await symlink(dir, path.join(workspaceDir, "output", "escape-link"));
    await expect(
      runGuardedFfmpeg({
        workspaceDir,
        args: ["-i", sourceClip, "-c", "copy"],
        outputPath: "output/escape-link/pwn.mp4",
      }),
    ).rejects.toThrow(FFMPEG_OUTPUT_OUTSIDE_WORKSPACE_ERROR);
    expect(externalDir).toBeTruthy();

    // Block protocol tricks like file: and -f tee
    await expect(
      runGuardedFfmpeg({
        workspaceDir,
        args: ["-i", sourceClip, "-c", "copy"],
        outputPath: `file:${path.join(dir, "sneaky.mp4")}`,
      }),
    ).rejects.toThrow(/Blocked ffmpeg output protocol/);

    await expect(
      runGuardedFfmpeg({
        workspaceDir,
        args: ["-i", sourceClip, "-f", "tee"],
        outputPath: "output/out.mp4",
      }),
    ).rejects.toThrow(/Blocked ffmpeg muxer/);

    // Block sidecar-writing flags
    await expect(
      runGuardedFfmpeg({
        workspaceDir,
        args: ["-report", "-i", sourceClip, "-c", "copy"],
        outputPath: "output/out.mp4",
      }),
    ).rejects.toThrow(/Blocked ffmpeg flag/);

    // Block smuggling an extra positional output in args
    await expect(
      runGuardedFfmpeg({
        workspaceDir,
        args: ["-i", sourceClip, "-an", path.join(dir, "smuggled.mp4")],
        outputPath: "output/out.mp4",
      }),
    ).rejects.toThrow(/Unexpected positional argument/);

    // Block path traversal in tempFiles
    await expect(
      runGuardedFfmpeg({
        workspaceDir,
        tempFiles: { "../evil.txt": "nope" },
        args: ["-i", sourceClip, "-c", "copy"],
        outputPath: "output/out.mp4",
      }),
    ).rejects.toThrow(/escapes workspace \.cache/);

    // Allow explicit external outputPath when not a source/input file
    const explicitOut = path.join(dir, "custom-final.mp4");
    const allowedRes = await runGuardedFfmpeg({
      workspaceDir,
      args: ["-v", "error", "-i", sourceClip, "-c", "copy"],
      outputPath: explicitOut,
      allowedOutputPaths: [explicitOut],
    });
    expect(allowedRes.outputPath).toBe(explicitOut);
    expect(allowedRes.sizeBytes).toBeGreaterThan(0);
  });
});
