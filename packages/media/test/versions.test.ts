import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyEdlOps,
  readBrollDocument,
  readEdl,
  readReframeDocument,
  readVersionSegments,
  readVersionTree,
  workspacePaths,
  writeEdl,
  writeProjectManifest,
} from "@shilp/core";
import {
  analyzeVideo,
  checkoutVersion,
  deleteVersion,
  ensureVersionTree,
  FFMPEG_PROTECTED_PATH_ERROR,
  getVersionAlignedTranscript,
  getVersionDetails,
  mutateBrollPlan,
  probeVideoMetadata,
  reframeVideo,
  renderBroll,
  renderRoughCut,
  runGuardedFfmpeg,
  runProcess,
  type FaceDetector,
  type Transcriber,
} from "../src/index.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

async function createSampleMp4(
  outPath: string,
  durationSec = 4,
  size = "640x360",
): Promise<void> {
  await runProcess("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    `testsrc2=duration=${durationSec}:size=${size}:rate=25`,
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=440:duration=${durationSec}:sample_rate=48000`,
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

const stubFaceDetector: FaceDetector = {
  modelName: "stub-yunet",
  async detectVideo(_videoPath, metadata, opts) {
    const fps = opts?.sampleFps ?? 4;
    const total = Math.max(2, Math.round((metadata.durationMs / 1000) * fps));
    return Array.from({ length: total }, (_, index) => ({
      index,
      timeMs: Math.round((index / fps) * 1000),
      detections: [
        {
          score: 0.96,
          box: { x: 0.35, y: 0.2, width: 0.25, height: 0.35 },
        },
      ],
    }));
  },
};

describe("workspace versioning, staged edits, symlinks, and guardrails", () => {
  it("lazily migrates a pre-existing workspace with project.json and no versions.json without modifying existing output files", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "shilp-ver-migrate-"));
    tempDirs.push(dir);
    const sourceMp4 = path.join(dir, "legacy.mp4");
    await createSampleMp4(sourceMp4, 2, "320x240");

    const wsDir = path.join(dir, "legacy.shilp");
    const meta = await probeVideoMetadata(sourceMp4);
    await writeProjectManifest(wsDir, {
      version: 1,
      createdAt: "2026-12-29T00:00:00.000Z",
      updatedAt: "2026-12-29T00:00:00.000Z",
      sourcePath: sourceMp4,
      workspaceDir: wsDir,
      metadata: meta,
    });

    const paths = workspacePaths(wsDir);
    await mkdir(paths.outputDir, { recursive: true });
    const legacyOut = path.join(paths.outputDir, "rough-cut.mp4");
    await writeFile(legacyOut, "legacy-output-bytes", "utf8");

    expect(existsSync(paths.versionsJson)).toBe(false);

    const { tree, bootstrapped } = await ensureVersionTree(wsDir);
    expect(bootstrapped).toBe(true);
    expect(tree.headId).toBe("v0");
    expect(tree.nextId).toBe(1);
    expect(tree.nodes).toHaveLength(1);
    expect(existsSync(paths.versionsJson)).toBe(true);

    // output/current.mp4 is a symlink resolving to sourceMp4
    const linkStats = await lstat(paths.currentOutputMp4);
    expect(linkStats.isSymbolicLink()).toBe(true);
    expect(await realpath(paths.currentOutputMp4)).toBe(await realpath(sourceMp4));

    // Existing output/rough-cut.mp4 is completely untouched
    const existingText = await import("node:fs/promises").then((fs) =>
      fs.readFile(legacyOut, "utf8"),
    );
    expect(existingText).toBe("legacy-output-bytes");
  });

  it("commits versions across render commands, skips commit on --no-commit or .cache/, syncs current.mp4 symlink, and enforces protected paths", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "shilp-ver-commits-"));
    tempDirs.push(dir);
    const sourceMp4 = path.join(dir, "talk.mp4");
    const overlayPng = path.join(dir, "badge.png");
    await createSampleMp4(sourceMp4, 4, "640x360");
    await runProcess("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=0x1d4ed8:s=120x80:d=0.1",
      "-frames:v",
      "1",
      overlayPng,
    ]);

    const analyzed = await analyzeVideo({
      videoPath: sourceMp4,
      transcriber: stubTranscriber,
    });
    const ws = analyzed.workspaceDir;
    const paths = workspacePaths(ws);

    // Analyzing alone keeps head at v0
    expect((await readVersionTree(ws))!.headId).toBe("v0");

    // Declarative EDL mutation creates no version
    const edited = applyEdlOps(analyzed.edl, analyzed.transcript, [
      { type: "drop_fillers", reason: "Drop um" },
      { type: "trim_pauses", trimLongPauses: true, trimBreaths: true },
    ]);
    await writeEdl(ws, edited, true);
    expect((await readVersionTree(ws))!.nodes).toHaveLength(1);

    // Scratch render to .cache/ skips commit
    const cacheCut = await renderRoughCut({
      workspaceDir: ws,
      outputPath: ".cache/scratch-cut.mp4",
    });
    expect(cacheCut.versionId).toBeUndefined();
    expect((await readVersionTree(ws))!.nodes).toHaveLength(1);

    // Explicit commit: false (--no-commit) skips commit
    const noCommitCut = await renderRoughCut({
      workspaceDir: ws,
      commit: false,
      outputPath: "output/preview-cut.mp4",
    });
    expect(noCommitCut.versionId).toBeUndefined();
    expect(existsSync(noCommitCut.outputPath)).toBe(true);
    expect((await readVersionTree(ws))!.headId).toBe("v0");

    // Committing renderRoughCut -> v1
    const v1 = await renderRoughCut({
      workspaceDir: ws,
      label: "tight-cut",
      outputPath: "output/exported-v1.mp4",
    });
    expect(v1.versionId).toBe("v1");
    expect(v1.parentId).toBe("v0");
    expect(v1.outputPath).toMatch(/versions\/v1\/output\.mp4$/);
    expect(v1.exportedOutputPath).toMatch(/output\/exported-v1\.mp4$/);
    expect(existsSync(v1.exportedOutputPath!)).toBe(true);
    expect(await realpath(paths.currentOutputMp4)).toBe(await realpath(v1.outputPath));

    // Committing reframeVideo -> v2 off v1
    const v2 = await reframeVideo({
      workspaceDir: ws,
      aspect: "9:16",
      mode: "static",
      detector: stubFaceDetector,
    });
    expect(v2.versionId).toBe("v2");
    expect(v2.parentId).toBe("v1");
    expect(v2.width).toBe(1080);
    expect(v2.height).toBe(1920);
    expect(await realpath(paths.currentOutputMp4)).toBe(await realpath(v2.outputPath));

    // Committing renderBroll -> v3 off v2
    await mutateBrollPlan({
      workspaceDir: ws,
      ops: [
        {
          type: "add_clip",
          assetPath: overlayPng,
          startMs: 100,
          endMs: 900,
          layout: "card",
          kenBurns: false,
        },
      ],
    });
    const v3 = await renderBroll({ workspaceDir: ws });
    expect(v3.versionId).toBe("v3");
    expect(v3.parentId).toBe("v2");
    expect(v3.width).toBe(1080);
    expect(v3.height).toBe(1920);
    expect(await realpath(paths.currentOutputMp4)).toBe(await realpath(v3.outputPath));

    // Default run_ffmpeg does NOT commit; commit: true commits v4
    const ffNoCommit = await runGuardedFfmpeg({
      workspaceDir: ws,
      args: ["-i", v3.outputPath, "-c", "copy"],
      outputPath: "output/scratch-copy.mp4",
    });
    expect(ffNoCommit.versionId).toBeUndefined();
    expect((await readVersionTree(ws))!.headId).toBe("v3");

    const ffCommit = await runGuardedFfmpeg({
      workspaceDir: ws,
      args: ["-i", v3.outputPath, "-c", "copy"],
      outputPath: "output/custom-copy.mp4",
      commit: true,
      reason: "Identity copy",
    });
    expect(ffCommit.versionId).toBe("v4");
    expect(ffCommit.parentId).toBe("v3");
    expect(await realpath(paths.currentOutputMp4)).toBe(
      await realpath(ffCommit.outputPath!),
    );

    // Guardrails block overwriting versions.json, versions/**, reframe.json, and output/current.mp4
    for (const protectedTarget of [
      paths.versionsJson,
      v1.outputPath,
      paths.reframeJson,
      paths.currentOutputMp4,
    ]) {
      await expect(
        runGuardedFfmpeg({
          workspaceDir: ws,
          args: ["-i", sourceMp4, "-c", "copy"],
          outputPath: protectedTarget,
        }),
      ).rejects.toThrow(FFMPEG_PROTECTED_PATH_ERROR);
    }
  }, 45000);

  it("branches off v1 after v2/v3/v5 exist without mutating descendants, restores state on checkout, and keeps reparented outputs intact on delete", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "shilp-ver-branch-"));
    tempDirs.push(dir);
    const sourceMp4 = path.join(dir, "talk.mp4");
    const overlayPng = path.join(dir, "card.png");
    await createSampleMp4(sourceMp4, 4, "640x360");
    await runProcess("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=0x16a34a:s=120x80:d=0.1",
      "-frames:v",
      "1",
      overlayPng,
    ]);

    const analyzed = await analyzeVideo({
      videoPath: sourceMp4,
      transcriber: stubTranscriber,
    });
    const ws = analyzed.workspaceDir;
    const paths = workspacePaths(ws);

    // v1: rough cut dropping filler w0002
    const edlV1 = applyEdlOps(analyzed.edl, analyzed.transcript, [
      { type: "drop_fillers", reason: "Drop filler" },
    ]);
    await writeEdl(ws, edlV1, true);
    const v1 = await renderRoughCut({ workspaceDir: ws });
    expect(v1.versionId).toBe("v1");

    // v2 off v1: B-roll attempt 1
    await mutateBrollPlan({
      workspaceDir: ws,
      ops: [
        {
          type: "add_clip",
          assetPath: overlayPng,
          startMs: 100,
          endMs: 800,
          layout: "card",
          kenBurns: false,
        },
      ],
    });
    const v2 = await renderBroll({ workspaceDir: ws, baseVersionId: "v1" });
    expect(v2.versionId).toBe("v2");
    expect(v2.parentId).toBe("v1");

    // v3 off v1: 9:16 reframe
    const v3 = await reframeVideo({
      workspaceDir: ws,
      baseVersionId: "v1",
      aspect: "9:16",
      mode: "static",
      detector: stubFaceDetector,
    });
    expect(v3.versionId).toBe("v3");
    expect(v3.parentId).toBe("v1");

    // v4 off v3: B-roll on top of 9:16 reframe (renamed conceptually like v5 in example)
    const v4 = await renderBroll({ workspaceDir: ws, baseVersionId: "v3" });
    expect(v4.versionId).toBe("v4");
    expect(v4.parentId).toBe("v3");

    // Checkout v1 -> restores v1's EDL (w0002 dropped) and removes broll.json & reframe.json
    const checked = await checkoutVersion(ws, "v1");
    expect(checked.node.id).toBe("v1");
    expect(await realpath(paths.currentOutputMp4)).toBe(await realpath(v1.outputPath));
    expect((await readEdl(ws)).droppedWordIds).toEqual(["w0002"]);
    expect(await readBrollDocument(ws)).toBeUndefined();
    expect(await readReframeDocument(ws)).toBeUndefined();

    // Restore previously dropped word w0002 and render -> creates v5 under v1 without touching v2/v3/v4
    const restoredEdl = applyEdlOps(await readEdl(ws), analyzed.transcript, [
      { type: "keep_words", wordIds: ["w0002"], reason: "Restore filler" },
    ]);
    await writeEdl(ws, restoredEdl, true);
    const v5 = await renderRoughCut({ workspaceDir: ws });
    expect(v5.versionId).toBe("v5");
    expect(v5.parentId).toBe("v1");
    expect(v5.outputDurationMs).toBeGreaterThan(v1.outputDurationMs);

    // Siblings and descendants remain completely intact
    expect(existsSync(v2.outputPath)).toBe(true);
    expect(existsSync(v3.outputPath)).toBe(true);
    expect(existsSync(v4.outputPath)).toBe(true);

    // Delete interior node v3 -> v4 is reparented to v1 and v4's output.mp4 stays playable
    const delRes = await deleteVersion(ws, "v3");
    expect(delRes.reparentedChildIds).toEqual(["v4"]);
    expect(delRes.newParentId).toBe("v1");
    expect(existsSync(v3.outputPath)).toBe(false);
    expect(existsSync(v4.outputPath)).toBe(true);

    const v4Details = await getVersionDetails(ws, "v4");
    expect(v4Details.lineage).toEqual(["v0", "v1", "v4"]);
    const v4Meta = await probeVideoMetadata(v4.outputPath);
    expect(v4Meta.width).toBe(1080);
    expect(v4Meta.height).toBe(1920);
  }, 45000);

  it("preserves transcript alignment & segments across reframe/broll and marks transcriptAligned=false when custom ffmpeg shifts duration >100ms", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "shilp-ver-align-"));
    tempDirs.push(dir);
    const sourceMp4 = path.join(dir, "talk.mp4");
    const overlayPng = path.join(dir, "card.png");
    await createSampleMp4(sourceMp4, 4, "640x360");
    await runProcess("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=0xef4444:s=120x80:d=0.1",
      "-frames:v",
      "1",
      overlayPng,
    ]);

    const analyzed = await analyzeVideo({
      videoPath: sourceMp4,
      transcriber: stubTranscriber,
    });
    const ws = analyzed.workspaceDir;

    const edl = applyEdlOps(analyzed.edl, analyzed.transcript, [
      { type: "drop_fillers" },
      { type: "trim_pauses", trimLongPauses: true, trimBreaths: true },
    ]);
    await writeEdl(ws, edl, true);
    const v1 = await renderRoughCut({ workspaceDir: ws });
    expect(await readVersionSegments(ws, "v1")).toHaveLength(2);

    // Reframe v1 -> v2 inherits segments.json and stays transcriptAligned: true
    const v2 = await reframeVideo({
      workspaceDir: ws,
      aspect: "source",
      mode: "static",
      zoom: 1.1,
      detector: stubFaceDetector,
    });
    expect(v2.versionId).toBe("v2");
    expect(await readVersionSegments(ws, "v2")).toHaveLength(2);

    // B-roll on v2 -> v3 inherits segments.json and projects transcript timestamps
    await mutateBrollPlan({
      workspaceDir: ws,
      ops: [
        {
          type: "add_clip",
          assetPath: overlayPng,
          startMs: 100,
          endMs: 700,
          layout: "card",
          kenBurns: false,
        },
      ],
    });
    const v3 = await renderBroll({ workspaceDir: ws });
    expect(v3.versionId).toBe("v3");
    const alignedV3 = await getVersionAlignedTranscript(ws);
    expect(alignedV3.versionId).toBe("v3");
    expect(alignedV3.transcriptAligned).toBe(true);
    expect(alignedV3.isProjected).toBe(true);
    expect(alignedV3.transcript.words.map((w) => w.id)).toEqual(["w0001", "w0003"]);
    expect(alignedV3.transcript.durationMs).toBeLessThan(3000);

    // Custom 2x speedup commit -> shifts duration by >100ms -> transcriptAligned: false
    const v4 = await runGuardedFfmpeg({
      workspaceDir: ws,
      args: [
        "-i",
        v3.outputPath,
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
      outputPath: "output/fast-v4.mp4",
      commit: true,
      reason: "2x speed up",
    });
    expect(v4.versionId).toBe("v4");

    const v4Details = await getVersionDetails(ws, "v4");
    expect(v4Details.node.transcriptAligned).toBe(false);
    const unaligned = await getVersionAlignedTranscript(ws, "v4");
    expect(unaligned.transcriptAligned).toBe(false);
    expect(unaligned.isProjected).toBe(false);
  }, 45000);
});
