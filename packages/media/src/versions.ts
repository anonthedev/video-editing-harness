import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import {
  copyFile,
  link,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import {
  addVersionNode,
  allocateNextVersionId,
  checkoutVersionNode,
  compositionPaths,
  computeWorkingDimensions,
  createInitialEdl,
  createInitialVersionTree,
  DEFAULT_COMPOSITION_NAME,
  DEFAULT_WORKING_MAX_SHORT_EDGE,
  deleteVersionNode,
  ensureWorkspaceLayout,
  getVersionChildren,
  getVersionLineage,
  getVersionNode,
  labelVersionNode,
  projectTranscriptToSegments,
  readProjectManifest,
  readTranscript,
  readVersionSegments,
  readVersionTree,
  ROOT_VERSION_ID,
  versionPaths,
  versionVideoMissingError,
  workspacePaths,
  writeEdl,
  writeVersionSegments,
  writeVersionTree,
  type AudioMixDocument,
  type BrollDocument,
  type EdlDocument,
  type HyperframesRenderMode,
  type PlannedSegment,
  type ReframeDocument,
  type SourceClipsDocument,
  type TranscriptDocument,
  type VersionKind,
  type VersionNode,
  type VersionStateFile,
  type VersionTreeDocument,
} from "@shilp/core";
import {
  computeSafeFfmpegThreads,
  probeVideoMetadata,
  runProcess,
} from "./ffmpeg.js";

const DURATION_ALIGNMENT_TOLERANCE_MS = 100;

export function workspaceNotInitializedError(workspaceDir: string): string {
  return `Workspace is not initialized (\`project.json\` not found in \`${path.resolve(workspaceDir)}\`). Run \`shilp analyze\` or \`shilp edit\` first.`;
}

export function isPathInsideCache(
  workspaceDir: string,
  targetPath: string,
): boolean {
  const paths = workspacePaths(workspaceDir);
  const absCache = path.resolve(paths.cacheDir);
  const absTarget = path.resolve(workspaceDir, targetPath);
  const rel = path.relative(absCache, absTarget);
  return (
    rel !== "" &&
    rel !== "." &&
    !rel.startsWith("..") &&
    !path.isAbsolute(rel)
  );
}

export function shouldCommitRender(
  workspaceDir: string,
  options: {
    commit?: boolean;
    outputPath?: string;
    defaultCommit?: boolean;
  },
): boolean {
  if (options.outputPath && isPathInsideCache(workspaceDir, options.outputPath)) {
    return false;
  }
  if (options.commit !== undefined) {
    return options.commit;
  }
  return options.defaultCommit ?? true;
}

export function resolveVersionVideoPath(
  workspaceDir: string,
  node: Pick<VersionNode, "id" | "videoPath">,
): string {
  if (node.id === ROOT_VERSION_ID || path.isAbsolute(node.videoPath)) {
    return path.resolve(node.videoPath);
  }
  return path.resolve(workspaceDir, node.videoPath);
}

function toPosixRelative(fromDir: string, toFile: string): string {
  return path.relative(fromDir, toFile).split(path.sep).join("/");
}

async function moveFile(src: string, dest: string): Promise<void> {
  try {
    await rename(src, dest);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EXDEV") {
      await copyFile(src, dest);
      await rm(src, { force: true });
      return;
    }
    throw err;
  }
}

export async function syncCurrentOutputSymlink(
  workspaceDir: string,
  targetVideoPath: string,
): Promise<string> {
  const ws = path.resolve(workspaceDir);
  const paths = await ensureWorkspaceLayout(ws);
  const absTarget = path.resolve(targetVideoPath);

  const relFromWs = path.relative(ws, absTarget);
  const insideWorkspace =
    relFromWs !== "" &&
    relFromWs !== "." &&
    !relFromWs.startsWith("..") &&
    !path.isAbsolute(relFromWs);

  const linkTarget = insideWorkspace
    ? path.relative(paths.outputDir, absTarget)
    : absTarget;

  const tmpLink = path.join(
    paths.outputDir,
    `.current.mp4.tmp.${process.pid}.${randomBytes(4).toString("hex")}`,
  );

  try {
    await symlink(linkTarget, tmpLink);
    await rename(tmpLink, paths.currentOutputMp4);
  } catch (err) {
    await rm(tmpLink, { force: true }).catch(() => {});
    throw err;
  }

  return paths.currentOutputMp4;
}

export async function ensureVersionTree(workspaceDir: string): Promise<{
  workspaceDir: string;
  tree: VersionTreeDocument;
  bootstrapped: boolean;
}> {
  const ws = path.resolve(workspaceDir);
  const paths = workspacePaths(ws);

  if (!existsSync(paths.projectJson)) {
    throw new Error(workspaceNotInitializedError(ws));
  }

  const existing = await readVersionTree(ws);
  if (existing) {
    const headNode = getVersionNode(existing, existing.headId);
    const hasCurrentLink = await lstat(paths.currentOutputMp4)
      .then(() => true)
      .catch(() => false);
    if (!hasCurrentLink) {
      const targetVideo = resolveVersionVideoPath(ws, headNode);
      if (existsSync(targetVideo)) {
        await syncCurrentOutputSymlink(ws, targetVideo);
      }
    }
    return { workspaceDir: ws, tree: existing, bootstrapped: false };
  }

  const manifest = await readProjectManifest(ws);
  const tree = createInitialVersionTree(manifest);
  await writeVersionTree(ws, tree);
  if (existsSync(manifest.sourcePath)) {
    await syncCurrentOutputSymlink(ws, manifest.sourcePath);
  }
  return { workspaceDir: ws, tree, bootstrapped: true };
}

export interface ResolvedBaseVersion {
  workspaceDir: string;
  tree: VersionTreeDocument;
  node: VersionNode;
  videoPath: string;
}

export async function resolveBaseVersion(
  workspaceDir: string,
  baseVersionId?: string,
): Promise<ResolvedBaseVersion> {
  const { workspaceDir: ws, tree } = await ensureVersionTree(workspaceDir);
  const targetId = baseVersionId ?? tree.headId;
  const node = getVersionNode(tree, targetId);
  const videoPath = resolveVersionVideoPath(ws, node);
  if (!existsSync(videoPath)) {
    throw new Error(versionVideoMissingError(node.id, videoPath));
  }
  return { workspaceDir: ws, tree, node, videoPath };
}

export function createStagingOutputPath(
  workspaceDir: string,
  prefix: string,
  ext = ".mp4",
): string {
  const paths = workspacePaths(workspaceDir);
  const nonce = randomBytes(5).toString("hex");
  return path.join(paths.cacheDir, `staging-${prefix}-${nonce}${ext}`);
}

export interface CommitRenderedVersionOptions {
  workspaceDir: string;
  parentId: string;
  kind: Exclude<VersionKind, "source">;
  stagedVideoPath: string;
  moveStagedFile?: boolean;
  exportOutputPath?: string;
  label?: string;
  reason?: string;
  prompt?: string;
  segments?: PlannedSegment[];
  edlSnapshot?: EdlDocument;
  brollSnapshot?: BrollDocument;
  reframeSnapshot?: ReframeDocument;
  audioSnapshot?: AudioMixDocument;
  sourcesSnapshot?: SourceClipsDocument;
  compositionSnapshotDir?: string;
  compositionName?: string;
  compositionMode?: HyperframesRenderMode;
}

const SKIPPED_COMPOSITION_ENTRIES = new Set([
  "media",
  ".hyperframes",
  "renders",
  "node_modules",
]);

async function copyCompositionTree(srcDir: string, destDir: string): Promise<void> {
  await mkdir(destDir, { recursive: true });
  const entries = await readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (SKIPPED_COMPOSITION_ENTRIES.has(entry.name)) {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isSymbolicLink()) {
      continue;
    }
    if (entry.isDirectory()) {
      await copyCompositionTree(srcPath, destPath);
    } else if (entry.isFile()) {
      await copyFile(srcPath, destPath);
    }
  }
}

async function hardLinkOrCopyAtomic(
  srcPath: string,
  destPath: string,
): Promise<void> {
  const realSrc = await realpath(path.resolve(srcPath));
  await mkdir(path.dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  try {
    try {
      await link(realSrc, tmpPath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (
        code === "EXDEV" ||
        code === "EPERM" ||
        code === "EACCES" ||
        code === "EMLINK"
      ) {
        await copyFile(realSrc, tmpPath);
      } else {
        throw err;
      }
    }
    await rename(tmpPath, destPath);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

async function mirrorAssetsDirectory(
  srcDir: string,
  destDir: string,
): Promise<void> {
  const existingInfo = await lstat(destDir).catch(() => null);
  if (
    existingInfo &&
    (existingInfo.isSymbolicLink() || !existingInfo.isDirectory())
  ) {
    await rm(destDir, { recursive: true, force: true });
  }
  await mkdir(destDir, { recursive: true });

  const keepNames = new Set<string>();
  if (existsSync(srcDir)) {
    const entries = await readdir(srcDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      keepNames.add(entry.name);
      const srcPath = path.join(srcDir, entry.name);
      const destPath = path.join(destDir, entry.name);
      if (entry.isDirectory()) {
        await mirrorAssetsDirectory(srcPath, destPath);
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        const realInfo = await stat(srcPath).catch(() => null);
        if (realInfo?.isFile()) {
          const destInfo = await lstat(destPath).catch(() => null);
          if (
            destInfo &&
            destInfo.isFile() &&
            !destInfo.isSymbolicLink() &&
            destInfo.dev === realInfo.dev &&
            destInfo.ino === realInfo.ino
          ) {
            continue;
          }
          await hardLinkOrCopyAtomic(srcPath, destPath);
        }
      }
    }
  }

  const stale = await readdir(destDir).catch(() => []);
  for (const name of stale) {
    if (!keepNames.has(name)) {
      await rm(path.join(destDir, name), { recursive: true, force: true });
    }
  }
}

/**
 * When a base video exceeds `maxShortEdge` (e.g. 4K 2160x3840 phone video),
 * creates or reuses a cached 1080p Lanczos working proxy inside `.cache/` so
 * HyperFrames Chrome playback/rendering stays fast and lightweight while
 * leaving the original source footage untouched.
 */
async function ensureWorkingProxyVideo(
  workspaceDir: string,
  videoPath: string,
  maxShortEdge: number,
): Promise<string> {
  if (!Number.isFinite(maxShortEdge) || maxShortEdge <= 0) {
    return videoPath;
  }
  const realSrc = await realpath(path.resolve(videoPath));
  const meta = await probeVideoMetadata(realSrc, { requireAudio: false }).catch(
    () => null,
  );
  if (!meta) {
    return realSrc;
  }
  const working = computeWorkingDimensions(meta.width, meta.height, maxShortEdge);
  if (!working.scaled) {
    return realSrc;
  }

  const paths = workspacePaths(workspaceDir);
  await mkdir(paths.cacheDir, { recursive: true });
  const srcStat = await stat(realSrc);
  const key = createHash("sha256")
    .update(`${realSrc}|${srcStat.size}|${srcStat.mtimeMs}|${working.width}x${working.height}`)
    .digest("hex")
    .slice(0, 16);
  const proxyPath = path.join(
    paths.cacheDir,
    `proxy-${working.width}x${working.height}-${key}.mp4`,
  );
  if (existsSync(proxyPath)) {
    return proxyPath;
  }

  const tmpProxy = path.join(
    paths.cacheDir,
    `.tmp-proxy-${process.pid}-${randomBytes(4).toString("hex")}.mp4`,
  );
  const safeThreads = computeSafeFfmpegThreads();
  try {
    const args = [
      "-nostdin",
      "-y",
      "-v",
      "error",
      "-threads",
      String(safeThreads),
      "-i",
      realSrc,
      "-vf",
      `scale=${working.width}:${working.height}:flags=lanczos,setsar=1`,
      "-c:v",
      "libx264",
      "-threads",
      String(safeThreads),
      "-preset",
      "fast",
      "-crf",
      "18",
      "-pix_fmt",
      "yuv420p",
      ...(meta.hasAudio ? ["-c:a", "copy"] : ["-an"]),
      "-movflags",
      "+faststart",
      tmpProxy,
    ];
    await runProcess("ffmpeg", args);
    await rename(tmpProxy, proxyPath);
    return proxyPath;
  } catch (err) {
    await rm(tmpProxy, { force: true }).catch(() => {});
    throw err;
  }
}

/**
 * Mirrors the active base video and workspace `assets/` into
 * `<workspace>/compositions/<name>/media/` using hard links (zero extra disk
 * space on the same filesystem, falling back to file copy on cross-device
 * mounts) so every referenced file resolves strictly inside the composition
 * directory and satisfies HyperFrames's `isSafePath` project-root guard across
 * `check`, `preview`, and `render`. For >1080p base videos (e.g. 4K), links a
 * cached 1080p working proxy by default unless `maxShortEdge <= 0`.
 */
export async function syncCompositionMediaLinks(
  workspaceDir: string,
  compositionName: string,
  baseVideoPath: string,
  options?: { maxShortEdge?: number },
): Promise<{ baseVideoLink: string; assetsLink: string }> {
  const ws = path.resolve(workspaceDir);
  const paths = workspacePaths(ws);
  const comp = compositionPaths(ws, compositionName);
  await mkdir(comp.mediaDir, { recursive: true });
  await mkdir(paths.assetsDir, { recursive: true });

  const maxShortEdge =
    options?.maxShortEdge ?? DEFAULT_WORKING_MAX_SHORT_EDGE;
  const effectiveBaseVideo = await ensureWorkingProxyVideo(
    ws,
    baseVideoPath,
    maxShortEdge,
  );
  const realBase = await realpath(path.resolve(effectiveBaseVideo));
  const baseInfo = await stat(realBase);
  const existingBase = await lstat(comp.baseVideoLink).catch(() => null);
  const alreadyLinked =
    existingBase &&
    existingBase.isFile() &&
    !existingBase.isSymbolicLink() &&
    existingBase.dev === baseInfo.dev &&
    existingBase.ino === baseInfo.ino;

  if (!alreadyLinked) {
    await hardLinkOrCopyAtomic(realBase, comp.baseVideoLink);
  }

  // Also mirror `./media/face.mp4` (same hard-linked inode, zero extra disk space)
  // so `pip` compositions can keep full-screen `./media/base.mp4` and circular
  // face-bubble `./media/face.mp4` without duplicate-source lint warnings.
  const faceVideoLink = path.join(comp.mediaDir, "face.mp4");
  const existingFace = await lstat(faceVideoLink).catch(() => null);
  const faceAlreadyLinked =
    existingFace &&
    existingFace.isFile() &&
    !existingFace.isSymbolicLink() &&
    existingFace.dev === baseInfo.dev &&
    existingFace.ino === baseInfo.ino;
  if (!faceAlreadyLinked) {
    await hardLinkOrCopyAtomic(realBase, faceVideoLink);
  }

  await mirrorAssetsDirectory(paths.assetsDir, comp.assetsLink);

  return {
    baseVideoLink: comp.baseVideoLink,
    assetsLink: comp.assetsLink,
  };
}

export interface CommitRenderedVersionResult {
  workspaceDir: string;
  tree: VersionTreeDocument;
  node: VersionNode;
  videoPath: string;
  currentOutputPath: string;
  exportedOutputPath?: string;
}

async function copyIfExists(src: string, dest: string): Promise<boolean> {
  if (!existsSync(src)) {
    return false;
  }
  await copyFile(src, dest);
  return true;
}

async function writeSnapshotJson(filePath: string, data: unknown): Promise<void> {
  await writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

export async function commitRenderedVersion(
  options: CommitRenderedVersionOptions,
): Promise<CommitRenderedVersionResult> {
  const { workspaceDir: ws, tree } = await ensureVersionTree(
    options.workspaceDir,
  );
  const paths = workspacePaths(ws);
  const parentNode = getVersionNode(tree, options.parentId);
  const parentVp =
    parentNode.id !== ROOT_VERSION_ID
      ? versionPaths(ws, parentNode.id)
      : undefined;

  const nextId = allocateNextVersionId(tree);
  const vp = versionPaths(ws, nextId);
  await mkdir(vp.dir, { recursive: true });

  try {
    if (options.moveStagedFile === false) {
      await copyFile(options.stagedVideoPath, vp.outputMp4);
    } else {
      await moveFile(options.stagedVideoPath, vp.outputMp4);
    }

    const meta = await probeVideoMetadata(vp.outputMp4, {
      requireAudio: false,
    });

    const stateFiles: VersionStateFile[] = [];

    // Snapshot EDL when applicable
    if (options.edlSnapshot) {
      await writeSnapshotJson(vp.edlJson, options.edlSnapshot);
      stateFiles.push("edl.json");
    } else if (options.kind === "rough_cut") {
      if (await copyIfExists(paths.edlJson, vp.edlJson)) {
        stateFiles.push("edl.json");
      }
    } else if (parentVp && (await copyIfExists(parentVp.edlJson, vp.edlJson))) {
      stateFiles.push("edl.json");
    } else if (await copyIfExists(paths.edlJson, vp.edlJson)) {
      stateFiles.push("edl.json");
    }

    // Snapshot B-roll plan when applicable
    if (options.brollSnapshot) {
      await writeSnapshotJson(vp.brollJson, options.brollSnapshot);
      stateFiles.push("broll.json");
    } else if (options.kind === "broll") {
      if (await copyIfExists(paths.brollJson, vp.brollJson)) {
        stateFiles.push("broll.json");
      }
    } else if (
      options.kind !== "rough_cut" &&
      parentVp &&
      (await copyIfExists(parentVp.brollJson, vp.brollJson))
    ) {
      stateFiles.push("broll.json");
    }

    // Snapshot reframe plan when applicable
    if (options.reframeSnapshot) {
      await writeSnapshotJson(vp.reframeJson, options.reframeSnapshot);
      stateFiles.push("reframe.json");
    } else if (
      options.kind !== "rough_cut" &&
      parentVp &&
      (await copyIfExists(parentVp.reframeJson, vp.reframeJson))
    ) {
      stateFiles.push("reframe.json");
    }

    // Snapshot audio mix & source clips when provided
    if (options.audioSnapshot) {
      await writeSnapshotJson(vp.audioJson, options.audioSnapshot);
      stateFiles.push("audio.json");
    } else if (
      parentVp &&
      (await copyIfExists(parentVp.audioJson, vp.audioJson))
    ) {
      stateFiles.push("audio.json");
    }

    if (options.sourcesSnapshot) {
      await writeSnapshotJson(vp.sourcesJson, options.sourcesSnapshot);
      stateFiles.push("sources.json");
    }

    // Snapshot composition directory when committing a HyperFrames render
    if (
      options.compositionSnapshotDir &&
      existsSync(options.compositionSnapshotDir)
    ) {
      await copyCompositionTree(
        options.compositionSnapshotDir,
        vp.compositionSnapshotDir,
      );
      stateFiles.push("composition");
    }

    // Segments & transcript alignment tracking
    let transcriptAligned: boolean;
    if (options.kind === "rough_cut") {
      if (options.segments) {
        await writeVersionSegments(ws, nextId, options.segments);
        stateFiles.push("segments.json");
      }
      transcriptAligned = true;
    } else if (
      options.kind === "reframe" ||
      options.kind === "broll" ||
      options.kind === "audio"
    ) {
      transcriptAligned = parentNode.transcriptAligned;
      if (
        transcriptAligned &&
        parentVp &&
        (await copyIfExists(parentVp.segmentsJson, vp.segmentsJson))
      ) {
        stateFiles.push("segments.json");
      }
    } else {
      // Custom FFmpeg or HyperFrames render: preserve alignment only if parent was aligned and duration didn't shift > 100ms
      const durationDeltaMs = Math.abs(
        meta.durationMs - parentNode.metadata.durationMs,
      );
      transcriptAligned =
        parentNode.transcriptAligned &&
        durationDeltaMs <= DURATION_ALIGNMENT_TOLERANCE_MS;
      if (
        transcriptAligned &&
        parentVp &&
        (await copyIfExists(parentVp.segmentsJson, vp.segmentsJson))
      ) {
        stateFiles.push("segments.json");
      }
    }

    const relVideoPath = toPosixRelative(ws, vp.outputMp4);
    const { tree: nextTree, node } = addVersionNode(tree, {
      parentId: parentNode.id,
      kind: options.kind,
      videoPath: relVideoPath,
      metadata: {
        durationMs: meta.durationMs,
        width: meta.width,
        height: meta.height,
        fps: meta.fps,
        hasAudio: meta.hasAudio,
      },
      stateFiles,
      transcriptAligned,
      label: options.label,
      reason: options.reason,
      prompt: options.prompt,
      compositionName: options.compositionName,
      compositionMode: options.compositionMode,
    });

    await writeVersionTree(ws, nextTree);
    const currentOutputPath = await syncCurrentOutputSymlink(ws, vp.outputMp4);

    let exportedOutputPath: string | undefined;
    if (options.exportOutputPath) {
      const absExport = path.resolve(ws, options.exportOutputPath);
      if (absExport !== path.resolve(vp.outputMp4)) {
        await mkdir(path.dirname(absExport), { recursive: true });
        await copyFile(vp.outputMp4, absExport);
        exportedOutputPath = absExport;
      }
    }

    return {
      workspaceDir: ws,
      tree: nextTree,
      node,
      videoPath: vp.outputMp4,
      currentOutputPath,
      ...(exportedOutputPath ? { exportedOutputPath } : {}),
    };
  } catch (err) {
    await rm(vp.dir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

export interface WorkingStateBackup {
  edlRaw?: string;
  brollRaw?: string;
  reframeRaw?: string;
}

export async function backupWorkingState(
  workspaceDir: string,
): Promise<WorkingStateBackup> {
  const paths = workspacePaths(workspaceDir);
  const readOpt = async (p: string): Promise<string | undefined> =>
    existsSync(p) ? readFile(p, "utf8") : undefined;

  const [edlRaw, brollRaw, reframeRaw] = await Promise.all([
    readOpt(paths.edlJson),
    readOpt(paths.brollJson),
    readOpt(paths.reframeJson),
  ]);
  return { edlRaw, brollRaw, reframeRaw };
}

export async function restoreWorkingStateBackup(
  workspaceDir: string,
  backup: WorkingStateBackup,
): Promise<void> {
  const paths = workspacePaths(workspaceDir);
  const syncFile = async (p: string, content: string | undefined) => {
    if (content !== undefined) {
      await writeFile(p, content, "utf8");
    } else if (existsSync(p)) {
      await rm(p, { force: true });
    }
  };

  await Promise.all([
    syncFile(paths.edlJson, backup.edlRaw),
    syncFile(paths.brollJson, backup.brollRaw),
    syncFile(paths.reframeJson, backup.reframeRaw),
  ]);
}

export async function restoreDeclarativeStateForVersion(
  workspaceDir: string,
  versionId: string,
): Promise<VersionStateFile[]> {
  const ws = path.resolve(workspaceDir);
  const paths = workspacePaths(ws);
  const restored: VersionStateFile[] = [];

  if (versionId === ROOT_VERSION_ID) {
    if (existsSync(paths.transcriptJson)) {
      await writeEdl(ws, createInitialEdl(), false);
      restored.push("edl.json");
    }
    if (existsSync(paths.brollJson)) {
      await rm(paths.brollJson, { force: true });
    }
    if (existsSync(paths.reframeJson)) {
      await rm(paths.reframeJson, { force: true });
    }
    return restored;
  }

  const vp = versionPaths(ws, versionId);

  if (existsSync(vp.edlJson)) {
    await copyFile(vp.edlJson, paths.edlJson);
    restored.push("edl.json");
  } else if (existsSync(paths.transcriptJson)) {
    await writeEdl(ws, createInitialEdl(), false);
    restored.push("edl.json");
  }

  if (existsSync(vp.brollJson)) {
    await copyFile(vp.brollJson, paths.brollJson);
    restored.push("broll.json");
  } else if (existsSync(paths.brollJson)) {
    await rm(paths.brollJson, { force: true });
  }

  if (existsSync(vp.reframeJson)) {
    await copyFile(vp.reframeJson, paths.reframeJson);
    restored.push("reframe.json");
  } else if (existsSync(paths.reframeJson)) {
    await rm(paths.reframeJson, { force: true });
  }

  if (existsSync(vp.compositionSnapshotDir)) {
    const tree = await readVersionTree(ws);
    const node = tree ? getVersionNode(tree, versionId) : undefined;
    const compName = node?.compositionName ?? DEFAULT_COMPOSITION_NAME;
    const comp = compositionPaths(ws, compName);
    await mkdir(comp.dir, { recursive: true });

    // Remove stale authored files before copying snapshot (preserving media/ for re-linking).
    const existingEntries = await readdir(comp.dir, { withFileTypes: true });
    for (const entry of existingEntries) {
      if (SKIPPED_COMPOSITION_ENTRIES.has(entry.name)) {
        continue;
      }
      await rm(path.join(comp.dir, entry.name), { recursive: true, force: true });
    }

    await copyCompositionTree(vp.compositionSnapshotDir, comp.dir);

    if (tree && node) {
      const parentId = node.parentId ?? ROOT_VERSION_ID;
      const parentNode = getVersionNode(tree, parentId);
      const parentVideo = resolveVersionVideoPath(ws, parentNode);
      if (existsSync(parentVideo)) {
        await syncCompositionMediaLinks(ws, compName, parentVideo);
      }
    }
    restored.push("composition");
  }

  return restored;
}

export interface CheckoutVersionResult {
  workspaceDir: string;
  tree: VersionTreeDocument;
  node: VersionNode;
  videoPath: string;
  currentOutputPath: string;
  restoredStateFiles: VersionStateFile[];
}

export async function checkoutVersion(
  workspaceDir: string,
  versionId: string,
): Promise<CheckoutVersionResult> {
  const { workspaceDir: ws, tree } = await ensureVersionTree(workspaceDir);
  const nextTree = checkoutVersionNode(tree, versionId);
  const node = getVersionNode(nextTree, versionId);
  const videoPath = resolveVersionVideoPath(ws, node);
  if (!existsSync(videoPath)) {
    throw new Error(versionVideoMissingError(node.id, videoPath));
  }

  const restoredStateFiles = await restoreDeclarativeStateForVersion(
    ws,
    versionId,
  );
  await writeVersionTree(ws, nextTree);
  const currentOutputPath = await syncCurrentOutputSymlink(ws, videoPath);

  return {
    workspaceDir: ws,
    tree: nextTree,
    node,
    videoPath,
    currentOutputPath,
    restoredStateFiles,
  };
}

export interface LabelVersionResult {
  workspaceDir: string;
  tree: VersionTreeDocument;
  node: VersionNode;
}

export async function labelVersion(
  workspaceDir: string,
  versionId: string,
  label: string,
): Promise<LabelVersionResult> {
  const { workspaceDir: ws, tree } = await ensureVersionTree(workspaceDir);
  const { tree: nextTree, node } = labelVersionNode(tree, versionId, label);
  await writeVersionTree(ws, nextTree);
  return { workspaceDir: ws, tree: nextTree, node };
}

export interface DeleteWorkspaceVersionResult {
  workspaceDir: string;
  tree: VersionTreeDocument;
  deleted: VersionNode;
  reparentedChildIds: string[];
  newParentId: string;
}

export async function deleteVersion(
  workspaceDir: string,
  versionId: string,
): Promise<DeleteWorkspaceVersionResult> {
  const { workspaceDir: ws, tree } = await ensureVersionTree(workspaceDir);
  const result = deleteVersionNode(tree, versionId);
  await writeVersionTree(ws, result.tree);

  const vp = versionPaths(ws, versionId);
  await rm(vp.dir, { recursive: true, force: true });

  return {
    workspaceDir: ws,
    tree: result.tree,
    deleted: result.deleted,
    reparentedChildIds: result.reparentedChildIds,
    newParentId: result.newParentId,
  };
}

export interface VersionDetails {
  workspaceDir: string;
  headId: string;
  isHead: boolean;
  node: VersionNode;
  videoPath: string;
  lineage: string[];
  childIds: string[];
  currentOutputPath: string;
}

export async function getVersionDetails(
  workspaceDir: string,
  versionId?: string,
): Promise<VersionDetails> {
  const { workspaceDir: ws, tree } = await ensureVersionTree(workspaceDir);
  const targetId = versionId ?? tree.headId;
  const node = getVersionNode(tree, targetId);
  const lineage = getVersionLineage(tree, node.id).map((n) => n.id);
  const childIds = getVersionChildren(tree, node.id).map((n) => n.id);
  const videoPath = resolveVersionVideoPath(ws, node);
  const paths = workspacePaths(ws);

  return {
    workspaceDir: ws,
    headId: tree.headId,
    isHead: tree.headId === node.id,
    node,
    videoPath,
    lineage,
    childIds,
    currentOutputPath: paths.currentOutputMp4,
  };
}

export interface VersionAlignedTranscript {
  transcript: TranscriptDocument;
  sourceTranscript: TranscriptDocument;
  versionId: string;
  transcriptAligned: boolean;
  isProjected: boolean;
}

export async function getVersionAlignedTranscript(
  workspaceDir: string,
  versionId?: string,
): Promise<VersionAlignedTranscript> {
  const ws = path.resolve(workspaceDir);
  const paths = workspacePaths(ws);
  const sourceTranscript = await readTranscript(ws);

  if (!existsSync(paths.projectJson)) {
    return {
      transcript: sourceTranscript,
      sourceTranscript,
      versionId: ROOT_VERSION_ID,
      transcriptAligned: true,
      isProjected: false,
    };
  }

  const { tree } = await ensureVersionTree(ws);
  const node = getVersionNode(tree, versionId ?? tree.headId);

  if (!node.transcriptAligned) {
    return {
      transcript: sourceTranscript,
      sourceTranscript,
      versionId: node.id,
      transcriptAligned: false,
      isProjected: false,
    };
  }

  if (node.id !== ROOT_VERSION_ID) {
    const segments = await readVersionSegments(ws, node.id);
    if (segments) {
      return {
        transcript: projectTranscriptToSegments(sourceTranscript, segments),
        sourceTranscript,
        versionId: node.id,
        transcriptAligned: true,
        isProjected: true,
      };
    }
  }

  return {
    transcript: sourceTranscript,
    sourceTranscript,
    versionId: node.id,
    transcriptAligned: true,
    isProjected: false,
  };
}
