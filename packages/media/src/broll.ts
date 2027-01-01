import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  applyBrollOps,
  buildBrollFilterGraph,
  createInitialBrollDocument,
  EMPTY_BROLL_RENDER_ERROR,
  ensureWorkspaceLayout,
  getVersionNode,
  readBrollDocument,
  readProjectManifest,
  readVersionTree,
  workspacePaths,
  writeBrollDocument,
  type BrollDocument,
  type BrollOp,
  type ProbedBrollPlacementInput,
} from "@shilp/core";
import {
  assertFfmpegAvailable,
  computeSafeFfmpegThreads,
  probeVideoMetadata,
  runProcess,
} from "./ffmpeg.js";
import { runFfmpegEncodeWithFallback } from "./hwaccel.js";
import { assertSafeWorkspaceOutputPath } from "./ffmpeg-tools.js";
import { matchesStockFrame, stockTargetRatio, visibleFraction } from "./stock-fit.js";
import { probeAssetFile } from "./stock.js";
import {
  commitRenderedVersion,
  createStagingOutputPath,
  resolveBaseVersion,
  shouldCommitRender,
} from "./versions.js";

export async function getBrollPlan(
  workspaceDir: string,
): Promise<BrollDocument> {
  const ws = path.resolve(workspaceDir);
  const existing = await readBrollDocument(ws);
  return existing ?? createInitialBrollDocument();
}

export interface MutateBrollPlanOptions {
  workspaceDir: string;
  ops: BrollOp[];
  reason?: string;
}

export async function mutateBrollPlan(
  options: MutateBrollPlanOptions,
): Promise<BrollDocument> {
  const ws = path.resolve(options.workspaceDir);
  await ensureWorkspaceLayout(ws);
  const paths = workspacePaths(ws);

  const current = (await readBrollDocument(ws)) ?? createInitialBrollDocument();
  let videoDurationMs: number | undefined;
  const tree = await readVersionTree(ws);
  if (tree) {
    const headNode = getVersionNode(tree, tree.headId);
    videoDurationMs = headNode.metadata.durationMs;
  } else if (existsSync(paths.projectJson)) {
    const manifest = await readProjectManifest(ws);
    videoDurationMs = manifest.metadata.durationMs;
  }

  // Resolve and verify every asset path referenced in add_clip / update_clip.
  const normalizedOps: BrollOp[] = options.ops.map((op) => {
    if (op.type === "add_clip") {
      const resolvedAsset = path.resolve(ws, op.assetPath);
      if (!existsSync(resolvedAsset)) {
        throw new Error(`B-roll asset not found: ${resolvedAsset}`);
      }
      return { ...op, assetPath: resolvedAsset };
    }
    if (op.type === "update_clip" && op.assetPath !== undefined) {
      const resolvedAsset = path.resolve(ws, op.assetPath);
      if (!existsSync(resolvedAsset)) {
        throw new Error(`B-roll asset not found: ${resolvedAsset}`);
      }
      return { ...op, assetPath: resolvedAsset };
    }
    return op;
  });

  const next = applyBrollOps(current, normalizedOps, {
    videoDurationMs,
    reason: options.reason,
  });
  await writeBrollDocument(ws, next);
  return next;
}

export interface RenderBrollOptions {
  workspaceDir: string;
  inputVideoPath?: string;
  outputPath?: string;
  allowedOutputPaths?: string[];
  baseVersionId?: string;
  commit?: boolean;
  label?: string;
  reason?: string;
  prompt?: string;
}

export interface RenderBrollResult {
  workspaceDir: string;
  inputVideoPath: string;
  outputPath: string;
  clipCount: number;
  durationMs: number;
  width: number;
  height: number;
  mixedBrollAudio: boolean;
  versionId?: string;
  parentId?: string;
  currentOutputPath?: string;
  exportedOutputPath?: string;
}

export async function renderBroll(
  options: RenderBrollOptions,
): Promise<RenderBrollResult> {
  await assertFfmpegAvailable();
  const ws = path.resolve(options.workspaceDir);
  const paths = await ensureWorkspaceLayout(ws);

  const doc = await readBrollDocument(ws);
  if (!doc || doc.placements.length === 0) {
    throw new Error(EMPTY_BROLL_RENDER_ERROR);
  }

  const base = await resolveBaseVersion(ws, options.baseVersionId);

  const inputVideo = options.inputVideoPath
    ? path.resolve(ws, options.inputVideoPath)
    : base.videoPath;
  if (!existsSync(inputVideo)) {
    throw new Error(`Input video not found: ${inputVideo}`);
  }

  const mainMeta = await probeVideoMetadata(inputVideo, { requireAudio: false });

  const probedItems: ProbedBrollPlacementInput[] = [];
  const allInputPaths: string[] = [inputVideo];

  for (const placement of doc.placements) {
    const absAsset = path.resolve(ws, placement.assetPath);
    if (!existsSync(absAsset)) {
      throw new Error(`B-roll asset not found: ${absAsset}`);
    }
    allInputPaths.push(absAsset);
    const assetMeta = await probeAssetFile(absAsset);
    // A saved plan or a provider's actual file may differ from search metadata.
    // Validate against the render input, which may already have been reframed.
    if (absAsset.startsWith(paths.stockAssetsDir + path.sep)) {
      const ratio = stockTargetRatio(mainMeta.width / mainMeta.height, placement.layout);
      const { width, height } = assetMeta;
      if (ratio !== undefined && !matchesStockFrame(width, height, ratio)) {
        const loss = Math.round(100 * (1 - visibleFraction(width, height, ratio)));
        throw new Error(
          `Stock B-roll ${placement.id} (${path.basename(absAsset)}, ${width}x${height}) would lose ${loss}% of its frame in the ${placement.layout} layout on ${mainMeta.width}x${mainMeta.height}. Search for matching stock or change this placement to a card.`,
        );
      }
    }
    probedItems.push({
      placement: { ...placement, assetPath: absAsset },
      assetWidth: assetMeta.width,
      assetHeight: assetMeta.height,
      assetDurationMs: assetMeta.durationMs,
      assetHasAudio: assetMeta.hasAudio,
    });
  }

  const willCommit = shouldCommitRender(ws, {
    commit: options.commit,
    outputPath: options.outputPath,
    defaultCommit: true,
  });

  const validatedExplicitOut = options.outputPath
    ? await assertSafeWorkspaceOutputPath({
        workspaceDir: ws,
        outputPath: options.outputPath,
        inputPaths: allInputPaths,
        allowedOutputPaths: options.allowedOutputPaths,
      })
    : undefined;

  const targetOutput = willCommit
    ? createStagingOutputPath(ws, "broll")
    : (validatedExplicitOut ??
      (await assertSafeWorkspaceOutputPath({
        workspaceDir: ws,
        outputPath: paths.defaultBrollMp4,
        inputPaths: allInputPaths,
        allowedOutputPaths: options.allowedOutputPaths,
      })));

  const built = buildBrollFilterGraph({
    mainWidth: mainMeta.width,
    mainHeight: mainMeta.height,
    mainFps: Math.round(mainMeta.fps || 30),
    mainHasAudio: mainMeta.hasAudio,
    items: probedItems,
  });

  const filterScriptPath = path.join(paths.cacheDir, "broll.filtergraph.txt");
  await writeFile(filterScriptPath, `${built.filterComplex}\n`, "utf8");

  const ffmpegArgs: string[] = [
    "-nostdin",
    "-y",
    "-v",
    "error",
    "-i",
    inputVideo,
  ];

  const mainFps = Math.max(1, Math.round(mainMeta.fps || 30));
  for (let i = 0; i < probedItems.length; i++) {
    const item = probedItems[i]!;
    const needsLoop = built.inputNeedsLoop[i]!;
    const p = item.placement;
    const boundedInputSec = (
      (Math.max(50, p.endMs - p.startMs) + p.assetStartMs) / 1000 +
      0.5
    ).toFixed(3);
    if (p.assetKind === "image") {
      if (needsLoop) {
        ffmpegArgs.push(
          "-loop",
          "1",
          "-framerate",
          String(mainFps),
          "-t",
          boundedInputSec,
        );
      }
      ffmpegArgs.push("-i", p.assetPath);
    } else {
      if (needsLoop) {
        ffmpegArgs.push("-stream_loop", "-1", "-t", boundedInputSec);
      }
      ffmpegArgs.push("-i", p.assetPath);
    }
  }

  ffmpegArgs.push(
    "-filter_complex_script",
    path.resolve(filterScriptPath),
    "-map",
    built.videoOutLabel,
  );

  if (built.audioOutLabel) {
    ffmpegArgs.push("-map", built.audioOutLabel, "-c:a", "aac", "-b:a", "192k");
  } else if (mainMeta.hasAudio) {
    ffmpegArgs.push("-map", "0:a?", "-c:a", "copy");
  } else {
    ffmpegArgs.push("-an");
  }

  const safeThreads = computeSafeFfmpegThreads();
  try {
    await runFfmpegEncodeWithFallback({
      threads: safeThreads,
      buildArgs: (encSpec) => [
        ...ffmpegArgs,
        ...encSpec.videoArgs,
        "-movflags",
        "+faststart",
        targetOutput,
      ],
    });
  } catch (err) {
    if (willCommit) {
      await rm(targetOutput, { force: true }).catch(() => {});
    }
    throw err;
  }

  if (willCommit) {
    try {
      const latestReason =
        options.reason ??
        [...doc.history].reverse().find((h) => h.reason)?.reason ??
        `Composite ${probedItems.length} B-roll clip(s)`;
      const committed = await commitRenderedVersion({
        workspaceDir: ws,
        parentId: base.node.id,
        kind: "broll",
        stagedVideoPath: targetOutput,
        exportOutputPath: validatedExplicitOut,
        label: options.label,
        reason: latestReason,
        prompt: options.prompt,
        brollSnapshot: doc,
      });

      const outMeta = await probeVideoMetadata(committed.videoPath, {
        requireAudio: false,
      });

      return {
        workspaceDir: ws,
        inputVideoPath: inputVideo,
        outputPath: committed.videoPath,
        clipCount: probedItems.length,
        durationMs: outMeta.durationMs,
        width: outMeta.width,
        height: outMeta.height,
        mixedBrollAudio: Boolean(built.audioOutLabel),
        versionId: committed.node.id,
        parentId: base.node.id,
        currentOutputPath: committed.currentOutputPath,
        ...(committed.exportedOutputPath
          ? { exportedOutputPath: committed.exportedOutputPath }
          : {}),
      };
    } catch (err) {
      await rm(targetOutput, { force: true }).catch(() => {});
      throw err;
    }
  }

  const outMeta = await probeVideoMetadata(targetOutput, {
    requireAudio: false,
  });

  return {
    workspaceDir: ws,
    inputVideoPath: inputVideo,
    outputPath: targetOutput,
    clipCount: probedItems.length,
    durationMs: outMeta.durationMs,
    width: outMeta.width,
    height: outMeta.height,
    mixedBrollAudio: Boolean(built.audioOutLabel),
  };
}
