import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyEdlOps,
  compositionAlreadyExistsError,
  compositionPaths,
  HYPERFRAMES_BOUNDARY_ERROR,
  hyperframesNodeVersionError,
  readVersionTree,
  versionPaths,
  workspacePaths,
  writeEdl,
} from "@shilp/core";
import {
  analyzeVideo,
  assertHyperframesNodeVersion,
  assertSafeCompositionFilePath,
  checkHyperframesComposition,
  checkoutVersion,
  computeSafeHyperframesRenderBudget,
  getVersionDetails,
  initHyperframesComposition,
  probeVideoMetadata,
  readHyperframesFile,
  renderHyperframesComposition,
  renderRoughCut,
  runProcess,
  syncHyperframesContext,
  writeHyperframesFile,
  type HyperframesRunner,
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
  durationSec = 3,
  size = "320x240",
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

function createSyntheticHyperframesRunner(options: {
  checkOk?: boolean;
  compDurationSec?: number;
  width?: number;
  height?: number;
} = {}): HyperframesRunner {
  const w = options.width ?? 320;
  const h = options.height ?? 240;
  const checkOk = options.checkOk ?? true;

  return {
    async lint() {
      return {
        ok: checkOk,
        errorCount: checkOk ? 0 : 1,
        warningCount: 0,
        findings: checkOk ? [] : [{ message: "Synthetic lint error" }],
        raw: "",
      };
    },
    async check() {
      return {
        ok: checkOk,
        errorCount: checkOk ? 0 : 1,
        warningCount: 0,
        findings: checkOk ? [] : [{ message: "Synthetic check error" }],
        raw: "",
      };
    },
    async render({ outputPath, format, fps }) {
      const dur = options.compDurationSec ?? 1.5;
      if (format === "mov") {
        // Transparent ProRes 4444 overlay with semi-transparent lower banner
        await runProcess("ffmpeg", [
          "-y",
          "-v",
          "error",
          "-f",
          "lavfi",
          "-i",
          `color=c=0x000000@0.0:s=${w}x${h}:r=${fps}:d=${dur},format=rgba,drawbox=x=20:y=${h - 60}:w=${w - 40}:h=40:color=0xfacc15@0.9:t=fill`,
          "-c:v",
          "prores_ks",
          "-profile:v",
          "4444",
          "-pix_fmt",
          "yuva444p10le",
          outputPath,
        ]);
      } else {
        await runProcess("ffmpeg", [
          "-y",
          "-v",
          "error",
          "-f",
          "lavfi",
          "-i",
          `color=c=0x1e293b:s=${w}x${h}:r=${fps}:d=${dur}`,
          "-c:v",
          "libx264",
          "-preset",
          "ultrafast",
          "-pix_fmt",
          "yuv420p",
          outputPath,
        ]);
      }
    },
    async preview() {},
  };
}

const stubTranscriber: Transcriber = {
  async transcribe() {
    return {
      provider: "stub",
      model: "test",
      words: [
        { word: "hello", punctuatedWord: "Hello", startSec: 0.2, endSec: 0.6 },
        { word: "um", punctuatedWord: "um", startSec: 0.9, endSec: 1.3 },
        { word: "world", punctuatedWord: "world!", startSec: 1.9, endSec: 2.5 },
      ],
    };
  },
};

describe("HyperFrames runner, guardrails, compositing, and version snapshots", () => {
  it("enforces Node.js >=22.19.0 and strict workspace compositions/ path containment", async () => {
    expect(() => assertHyperframesNodeVersion("22.16.0")).toThrow(
      hyperframesNodeVersionError("22.16.0"),
    );
    expect(() => assertHyperframesNodeVersion("22.19.0")).not.toThrow();
    expect(() => assertHyperframesNodeVersion("24.4.1")).not.toThrow();

    const dir = await mkdtemp(path.join(os.tmpdir(), "shilp-hf-bounds-"));
    tempDirs.push(dir);
    const ws = path.join(dir, "clip.shilp");

    await expect(
      assertSafeCompositionFilePath(ws, "main", "../escape.html"),
    ).rejects.toThrow(HYPERFRAMES_BOUNDARY_ERROR);

    await expect(
      assertSafeCompositionFilePath(ws, "main", path.join(dir, "abs.html")),
    ).rejects.toThrow(HYPERFRAMES_BOUNDARY_ERROR);

    await expect(
      assertSafeCompositionFilePath(ws, "main", "media/base.mp4"),
    ).rejects.toThrow(HYPERFRAMES_BOUNDARY_ERROR);

    // Symlink escape inside composition directory
    const comp = compositionPaths(ws, "main");
    await mkdir(comp.dir, { recursive: true });
    await symlink(dir, path.join(comp.dir, "escape-link"));
    await expect(
      assertSafeCompositionFilePath(ws, "main", "escape-link/pwn.html"),
    ).rejects.toThrow(HYPERFRAMES_BOUNDARY_ERROR);
  });

  it("scaffolds and syncs against a rough-cut version with projected timings and creates zero versions on non-render commands", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "shilp-hf-init-"));
    tempDirs.push(dir);
    const inputMp4 = path.join(dir, "clip.mp4");
    await createSampleMp4(inputMp4, 3, "320x240");

    const analyzed = await analyzeVideo({
      videoPath: inputMp4,
      transcriber: stubTranscriber,
    });
    const ws = analyzed.workspaceDir;

    const edl = applyEdlOps(analyzed.edl, analyzed.transcript, [
      { type: "drop_fillers" },
      { type: "trim_pauses", trimLongPauses: true, trimBreaths: true },
    ]);
    await writeEdl(ws, edl, true);
    const v1 = await renderRoughCut({ workspaceDir: ws });
    expect(v1.versionId).toBe("v1");

    // Add a workspace asset and verify ./media/ mirrors both base.mp4 and assets/ inside comp.dir via hard links
    const sampleAsset = path.join(workspacePaths(ws).generatedAssetsDir, "badge.png");
    await mkdir(path.dirname(sampleAsset), { recursive: true });
    await writeFile(sampleAsset, Buffer.from("png-placeholder"));

    const initRes = await initHyperframesComposition({
      workspaceDir: ws,
      name: "captions",
      template: "overlay",
    });
    expect(initRes.baseVersionId).toBe("v1");
    expect(initRes.context.words.map((w) => w.id)).toEqual(["w0001", "w0003"]);
    expect(initRes.context.transcriptAligned).toBe(true);
    expect(initRes.context.durationMs).toBeLessThan(2600);

    // ./media/base.mp4 and ./media/assets/... hard-link cleanly inside comp.dir
    const comp = compositionPaths(ws, "captions");
    const realCompDir = await realpath(comp.dir);
    expect((await realpath(comp.baseVideoLink)).startsWith(realCompDir)).toBe(true);
    expect((await stat(comp.baseVideoLink)).ino).toBe((await stat(v1.outputPath)).ino);
    const mirroredAsset = path.join(comp.assetsLink, "generated", "badge.png");
    expect(existsSync(mirroredAsset)).toBe(true);
    expect((await stat(mirroredAsset)).ino).toBe((await stat(sampleAsset)).ino);

    // Duplicate init fails without force
    await expect(
      initHyperframesComposition({ workspaceDir: ws, name: "captions" }),
    ).rejects.toThrow(compositionAlreadyExistsError("captions"));

    // Write, read, sync, check create zero versions
    await writeHyperframesFile({
      workspaceDir: ws,
      name: "captions",
      filePath: "note.txt",
      content: "custom-note",
    });
    const readRes = await readHyperframesFile({
      workspaceDir: ws,
      name: "captions",
      filePath: "note.txt",
    });
    expect(readRes.content).toBe("custom-note");

    await syncHyperframesContext({ workspaceDir: ws, name: "captions" });
    const checkRes = await checkHyperframesComposition({
      workspaceDir: ws,
      name: "captions",
      mode: "overlay",
      runner: createSyntheticHyperframesRunner(),
    });
    expect(checkRes.ok).toBe(true);

    const tree = await readVersionTree(ws);
    expect(tree!.headId).toBe("v1");
    expect(tree!.nodes).toHaveLength(2); // only v0 and v1
  }, 30000);

  it("gates render on check, composites transparent MOV overlay with bit-exact audio, handles composition mode + duration alignment, and restores snapshots on checkout", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "shilp-hf-render-"));
    tempDirs.push(dir);
    const inputMp4 = path.join(dir, "clip.mp4");
    await createSampleMp4(inputMp4, 2, "320x240");

    const analyzed = await analyzeVideo({
      videoPath: inputMp4,
      transcriber: stubTranscriber,
    });
    const ws = analyzed.workspaceDir;
    const paths = workspacePaths(ws);

    await initHyperframesComposition({
      workspaceDir: ws,
      name: "main",
      template: "overlay",
    });

    // Failing check blocks render unless skipCheck: true
    await expect(
      renderHyperframesComposition({
        workspaceDir: ws,
        name: "main",
        mode: "overlay",
        runner: createSyntheticHyperframesRunner({ checkOk: false }),
      }),
    ).rejects.toThrow(/HyperFrames check failed/);

    expect((await readVersionTree(ws))!.nodes).toHaveLength(1);

    // Overlay render composites transparent MOV over base MP4 with bit-exact audio -> commits v1
    await writeHyperframesFile({
      workspaceDir: ws,
      name: "main",
      filePath: "marker.txt",
      content: "version-1-marker",
    });
    const v1 = await renderHyperframesComposition({
      workspaceDir: ws,
      name: "main",
      mode: "overlay",
      label: "kinetic-overlay",
      runner: createSyntheticHyperframesRunner({ compDurationSec: 2 }),
    });
    expect(v1.versionId).toBe("v1");
    expect(v1.parentId).toBe("v0");
    expect(v1.preservedBaseAudio).toBe(true);
    expect(v1.outputPath).toMatch(/versions\/v1\/output\.mp4$/);
    expect(await realpath(paths.currentOutputMp4)).toBe(await realpath(v1.outputPath));

    // Snapshot copied composition files excluding media/ symlinks
    const v1Paths = versionPaths(ws, "v1");
    expect(existsSync(path.join(v1Paths.compositionSnapshotDir, "index.html"))).toBe(true);
    expect(existsSync(path.join(v1Paths.compositionSnapshotDir, "marker.txt"))).toBe(true);
    expect(existsSync(path.join(v1Paths.compositionSnapshotDir, "media"))).toBe(false);

    // Verify bit-exact audio hash vs source inputMp4
    const hashAudio = async (file: string) =>
      (
        await runProcess("ffmpeg", [
          "-v",
          "error",
          "-i",
          file,
          "-map",
          "0:a",
          "-c:a",
          "copy",
          "-f",
          "hash",
          "-",
        ])
      ).stdout.toString("utf8").trim();
    expect(await hashAudio(v1.outputPath)).toBe(await hashAudio(inputMp4));

    // Composition mode matching duration preserves base audio & stays transcriptAligned: true -> v2
    await writeHyperframesFile({
      workspaceDir: ws,
      name: "main",
      filePath: "marker.txt",
      content: "version-2-marker",
    });
    const v2 = await renderHyperframesComposition({
      workspaceDir: ws,
      name: "main",
      mode: "composition",
      baseVersionId: "v0",
      runner: createSyntheticHyperframesRunner({ compDurationSec: 2 }),
    });
    expect(v2.versionId).toBe("v2");
    expect(v2.preservedBaseAudio).toBe(true);
    const v2Details = await getVersionDetails(ws, "v2");
    expect(v2Details.node.kind).toBe("hyperframes");
    expect(v2Details.node.transcriptAligned).toBe(true);

    // Composition mode altering duration by >100ms marks transcriptAligned: false -> v3
    const v3 = await renderHyperframesComposition({
      workspaceDir: ws,
      name: "main",
      mode: "composition",
      baseVersionId: "v0",
      runner: createSyntheticHyperframesRunner({ compDurationSec: 3.5 }),
    });
    expect(v3.versionId).toBe("v3");
    expect(v3.preservedBaseAudio).toBe(false);
    const v3Details = await getVersionDetails(ws, "v3");
    expect(v3Details.node.transcriptAligned).toBe(false);
    const v3Meta = await probeVideoMetadata(v3.outputPath, { requireAudio: false });
    expect(v3Meta.durationMs).toBeGreaterThan(3200);

    // commit: false (--no-commit) and .cache/ output skip committing
    const noCommit = await renderHyperframesComposition({
      workspaceDir: ws,
      name: "main",
      mode: "overlay",
      commit: false,
      outputPath: "output/hf-preview.mp4",
      runner: createSyntheticHyperframesRunner({ compDurationSec: 2 }),
    });
    expect(noCommit.versionId).toBeUndefined();
    expect(existsSync(noCommit.outputPath)).toBe(true);

    const cacheOnly = await renderHyperframesComposition({
      workspaceDir: ws,
      name: "main",
      mode: "overlay",
      outputPath: ".cache/hf-scratch.mp4",
      runner: createSyntheticHyperframesRunner({ compDurationSec: 2 }),
    });
    expect(cacheOnly.versionId).toBeUndefined();
    expect((await readVersionTree(ws))!.headId).toBe("v3");

    // Checkout v1 restores v1's snapshotted composition files and re-links ./media/
    const checked = await checkoutVersion(ws, "v1");
    expect(checked.restoredStateFiles).toContain("composition");
    const comp = compositionPaths(ws, "main");
    expect(await readFile(path.join(comp.dir, "marker.txt"), "utf8")).toBe(
      "version-1-marker",
    );
    expect((await stat(comp.baseVideoLink)).ino).toBe((await stat(inputMp4)).ino);
  }, 45000);

  it("caps HyperFrames workers and enables low-memory-mode based on RAM and canvas resolution", () => {
    const GiB = 1024 * 1024 * 1024;

    // 4K on a 16-core / 15 GiB machine pins strictly to 1 worker + low-memory-mode
    const fourK = computeSafeHyperframesRenderBudget({
      width: 3840,
      height: 2160,
      format: "mp4",
      cpuCount: 16,
      totalMemoryBytes: 15 * GiB,
      availableMemoryBytes: 9.2 * GiB,
      envWorkersOverride: "",
    });
    expect(fourK.workers).toBe(1);
    expect(fourK.lowMemoryMode).toBe(true);

    // 1080p on 16-core / 15 GiB with plenty of available RAM caps at 2 workers
    const hd = computeSafeHyperframesRenderBudget({
      width: 1080,
      height: 1920,
      format: "mp4",
      cpuCount: 16,
      totalMemoryBytes: 15 * GiB,
      availableMemoryBytes: 9.2 * GiB,
      envWorkersOverride: "",
    });
    expect(hd.workers).toBe(2);
    expect(hd.lowMemoryMode).toBe(false);

    // 1080p under memory pressure drops to 1 worker + low-memory-mode
    const hdTight = computeSafeHyperframesRenderBudget({
      width: 1080,
      height: 1920,
      format: "mov",
      cpuCount: 16,
      totalMemoryBytes: 15 * GiB,
      availableMemoryBytes: 4.5 * GiB,
      envWorkersOverride: "",
    });
    expect(hdTight.workers).toBe(1);
    expect(hdTight.lowMemoryMode).toBe(true);

    // Low-res mobile preview allows up to 4 workers on 16-core / 15 GiB
    const mobile = computeSafeHyperframesRenderBudget({
      width: 478,
      height: 850,
      format: "mp4",
      cpuCount: 16,
      totalMemoryBytes: 15 * GiB,
      availableMemoryBytes: 9.2 * GiB,
      envWorkersOverride: "",
    });
    expect(mobile.workers).toBe(4);
    expect(mobile.lowMemoryMode).toBe(false);

    // Explicit env override is honored
    const explicit = computeSafeHyperframesRenderBudget({
      width: 3840,
      height: 2160,
      format: "mp4",
      envWorkersOverride: "3",
    });
    expect(explicit.workers).toBe(3);
    expect(explicit.lowMemoryMode).toBe(false);
  });
});
