import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  buildClipAssemblyFilterGraph,
  createInitialVersionTree,
  DEFAULT_WORKING_MAX_SHORT_EDGE,
  ensureWorkspaceLayout,
  readProjectManifest,
  readSourceClipsDocument,
  readVersionTree,
  workspacePaths,
  writeProjectManifest,
  writeSourceClipsDocument,
  writeVersionTree,
  type AssemblyClipInput,
  type ProjectManifest,
  type SourceClipEntry,
  type SourceClipRole,
  type SourceClipsDocument,
} from "@shilp/core";
import {
  assertFfmpegAvailable,
  computeSafeFfmpegThreads,
  probeVideoMetadata,
  runProcess,
} from "./ffmpeg.js";
import { runFfmpegEncodeWithFallback } from "./hwaccel.js";
import { probeAssetFile } from "./stock.js";
import {
  commitRenderedVersion,
  createStagingOutputPath,
  ensureVersionTree,
  syncCurrentOutputSymlink,
} from "./versions.js";

const VIDEO_EXTS = new Set([".mp4", ".mov", ".mkv", ".webm", ".m4v", ".avi"]);
const AUDIO_EXTS = new Set([".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac"]);
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp"]);

export function classifyMediaExtension(
  filePath: string,
): "video" | "audio" | "image" | null {
  const ext = path.extname(filePath).toLowerCase();
  if (VIDEO_EXTS.has(ext)) return "video";
  if (AUDIO_EXTS.has(ext)) return "audio";
  if (IMAGE_EXTS.has(ext)) return "image";
  return null;
}

export function sanitizeFileName(rawName: string, fallbackExt = ".mp4"): string {
  const parsed = path.parse(path.basename(rawName));
  const cleanBase =
    parsed.name
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "clip";
  const ext = parsed.ext ? parsed.ext.toLowerCase() : fallbackExt;
  return `${cleanBase}${ext}`;
}

function allocateNextClipId(clips: readonly SourceClipEntry[]): string {
  let maxNum = 0;
  for (const c of clips) {
    const m = c.id.match(/^c(\d+)$/);
    if (m?.[1]) {
      maxNum = Math.max(maxNum, Number.parseInt(m[1], 10));
    }
  }
  return `c${String(maxNum + 1).padStart(3, "0")}`;
}

function toPosixRel(fromDir: string, target: string): string {
  return path.relative(fromDir, target).split(path.sep).join("/");
}

async function probeSourceClipFile(
  workspaceDir: string,
  absPath: string,
  role: SourceClipRole,
  existingId?: string,
  label?: string,
): Promise<SourceClipEntry> {
  const kind = classifyMediaExtension(absPath) ?? "video";
  const st = await stat(absPath);
  let durationMs = 0;
  let width: number | undefined;
  let height: number | undefined;
  let fps: number | undefined;
  let hasAudio = kind === "audio";

  if (kind === "video") {
    const meta = await probeVideoMetadata(absPath, { requireAudio: false });
    durationMs = meta.durationMs;
    width = meta.width;
    height = meta.height;
    fps = meta.fps;
    hasAudio = meta.hasAudio;
  } else if (kind === "image") {
    const asset = await probeAssetFile(absPath);
    width = asset.width;
    height = asset.height;
    durationMs = 0;
    hasAudio = false;
  } else if (kind === "audio") {
    const res = await runProcess("ffprobe", [
      "-v",
      "error",
      "-print_format",
      "json",
      "-show_format",
      absPath,
    ]);
    try {
      const parsed = JSON.parse(res.stdout.toString("utf8")) as {
        format?: { duration?: string };
      };
      const sec = Number(parsed.format?.duration ?? 0);
      durationMs = Number.isFinite(sec) ? Math.round(sec * 1000) : 0;
    } catch {
      durationMs = 0;
    }
    hasAudio = true;
  }

  return {
    id: existingId ?? "c001",
    fileName: path.basename(absPath),
    relativePath: toPosixRel(workspaceDir, absPath),
    absolutePath: path.resolve(absPath),
    role: kind === "audio" ? "audio" : role,
    kind,
    durationMs,
    ...(width ? { width } : {}),
    ...(height ? { height } : {}),
    ...(fps ? { fps } : {}),
    hasAudio,
    sizeBytes: st.size,
    ...(label ? { label } : {}),
    addedAt: new Date().toISOString(),
  };
}

async function bootstrapRootFromVideo(
  workspaceDir: string,
  videoPath: string,
): Promise<ProjectManifest> {
  const ws = path.resolve(workspaceDir);
  const absVideo = path.resolve(videoPath);
  const metadata = await probeVideoMetadata(absVideo, { requireAudio: false });
  const now = new Date().toISOString();
  const manifest: ProjectManifest = {
    version: 1,
    createdAt: now,
    updatedAt: now,
    sourcePath: absVideo,
    workspaceDir: ws,
    metadata,
  };
  await writeProjectManifest(ws, manifest);
  const existingTree = await readVersionTree(ws);
  if (!existingTree) {
    const tree = createInitialVersionTree(manifest);
    await writeVersionTree(ws, tree);
    await syncCurrentOutputSymlink(ws, absVideo);
  }
  return manifest;
}

export async function scanWorkspaceSources(
  workspaceDir: string,
): Promise<SourceClipsDocument> {
  const ws = path.resolve(workspaceDir);
  const paths = await ensureWorkspaceLayout(ws);
  await Promise.all([
    mkdir(paths.sourcesDir, { recursive: true }),
    mkdir(paths.uploadAssetsDir, { recursive: true }),
    mkdir(paths.audioAssetsDir, { recursive: true }),
  ]);

  const existing = (await readSourceClipsDocument(ws)) ?? {
    version: 1 as const,
    updatedAt: new Date().toISOString(),
    primaryClipId: null,
    clips: [],
  };

  // Keep existing entries whose files still exist on disk.
  const kept: SourceClipEntry[] = existing.clips.filter((c) =>
    existsSync(path.resolve(ws, c.absolutePath)),
  );
  const knownAbs = new Set(kept.map((c) => path.resolve(c.absolutePath)));

  // If project.json already exists with a sourcePath outside/inside workspace, ensure it's listed.
  if (existsSync(paths.projectJson)) {
    try {
      const manifest = await readProjectManifest(ws);
      const absSource = path.resolve(manifest.sourcePath);
      if (
        existsSync(absSource) &&
        !knownAbs.has(absSource) &&
        path.basename(absSource) !== "assembled-master.mp4"
      ) {
        const entry = await probeSourceClipFile(
          ws,
          absSource,
          "aroll",
          allocateNextClipId(kept),
        );
        kept.push(entry);
        knownAbs.add(absSource);
      }
    } catch {
      // Ignore invalid manifest.
    }
  }

  // Scan <workspace>/sources/ and top-level video files dropped directly in <workspace>/.
  const candidateFiles: Array<{ absPath: string; defaultRole: SourceClipRole }> = [];

  if (existsSync(paths.sourcesDir)) {
    const entries = (await readdir(paths.sourcesDir, { withFileTypes: true })).sort(
      (a, b) => a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "assembled-master.mp4") {
        continue;
      }
      if (!entry.isFile()) continue;
      const full = path.join(paths.sourcesDir, entry.name);
      const kind = classifyMediaExtension(full);
      if (kind === "video" || kind === "audio") {
        candidateFiles.push({
          absPath: path.resolve(full),
          defaultRole: kind === "audio" ? "audio" : "aroll",
        });
      }
    }
  }

  const rootEntries = (await readdir(ws, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of rootEntries) {
    if (entry.name.startsWith(".") || !entry.isFile()) continue;
    const full = path.join(ws, entry.name);
    const kind = classifyMediaExtension(full);
    if (kind === "video") {
      candidateFiles.push({
        absPath: path.resolve(full),
        defaultRole: "aroll",
      });
    }
  }

  for (const cand of candidateFiles) {
    if (knownAbs.has(cand.absPath)) {
      continue;
    }
    try {
      const entry = await probeSourceClipFile(
        ws,
        cand.absPath,
        cand.defaultRole,
        allocateNextClipId(kept),
      );
      kept.push(entry);
      knownAbs.add(cand.absPath);
    } catch {
      // Skip unreadable/incomplete media file (e.g. still copying into folder).
    }
  }

  let primaryClipId = existing.primaryClipId;
  if (primaryClipId && !kept.some((c) => c.id === primaryClipId)) {
    primaryClipId = null;
  }
  const firstVideo = kept.find((c) => c.kind === "video");
  if (!primaryClipId && firstVideo) {
    primaryClipId = firstVideo.id;
  }

  // If the workspace was empty and now has a video clip, bootstrap project.json + v0!
  if (!existsSync(paths.projectJson) && firstVideo) {
    await bootstrapRootFromVideo(ws, firstVideo.absolutePath);
  }

  const doc: SourceClipsDocument = {
    version: 1,
    updatedAt: new Date().toISOString(),
    primaryClipId,
    clips: kept,
  };
  await writeSourceClipsDocument(ws, doc);
  return doc;
}

export interface InitProjectFolderOptions {
  folderPath: string;
  sourceFiles?: string[];
  copySources?: boolean;
}

export interface InitProjectFolderResult {
  workspaceDir: string;
  sources: SourceClipsDocument;
  manifest: ProjectManifest | null;
  isEmpty: boolean;
}

export async function initProjectFolder(
  options: InitProjectFolderOptions,
): Promise<InitProjectFolderResult> {
  const ws = path.resolve(options.folderPath);
  const paths = await ensureWorkspaceLayout(ws);
  await Promise.all([
    mkdir(paths.sourcesDir, { recursive: true }),
    mkdir(paths.stockAssetsDir, { recursive: true }),
    mkdir(paths.webAssetsDir, { recursive: true }),
    mkdir(paths.generatedAssetsDir, { recursive: true }),
    mkdir(paths.uploadAssetsDir, { recursive: true }),
    mkdir(paths.audioAssetsDir, { recursive: true }),
  ]);

  if (options.sourceFiles && options.sourceFiles.length > 0) {
    for (const rawFile of options.sourceFiles) {
      await addSourceClip({
        workspaceDir: ws,
        filePath: rawFile,
        copyIntoSources: options.copySources ?? true,
      });
    }
  }

  const sources = await scanWorkspaceSources(ws);
  const manifest = existsSync(paths.projectJson)
    ? await readProjectManifest(ws)
    : null;

  if (manifest) {
    await ensureVersionTree(ws);
  }

  return {
    workspaceDir: ws,
    sources,
    manifest,
    isEmpty: !manifest,
  };
}

export interface AddSourceClipOptions {
  workspaceDir: string;
  filePath: string;
  role?: SourceClipRole;
  copyIntoSources?: boolean;
  label?: string;
}

export async function addSourceClip(
  options: AddSourceClipOptions,
): Promise<{ clip: SourceClipEntry; sources: SourceClipsDocument; bootstrapped: boolean }> {
  const ws = path.resolve(options.workspaceDir);
  const paths = await ensureWorkspaceLayout(ws);
  await mkdir(paths.sourcesDir, { recursive: true });
  const hadManifestBefore = existsSync(paths.projectJson);

  const absSrc = path.resolve(options.filePath);
  if (!existsSync(absSrc)) {
    throw new Error(`Source file not found: ${absSrc}`);
  }
  const kind = classifyMediaExtension(absSrc);
  if (!kind) {
    throw new Error(
      `Unsupported media file extension for \`${path.basename(absSrc)}\`.`,
    );
  }

  let targetPath = absSrc;
  const shouldCopy = options.copyIntoSources ?? false;
  if (shouldCopy) {
    const destDir = kind === "audio" ? paths.audioAssetsDir : paths.sourcesDir;
    await mkdir(destDir, { recursive: true });
    const baseName = sanitizeFileName(path.basename(absSrc));
    let candidate = path.join(destDir, baseName);
    if (existsSync(candidate) && path.resolve(candidate) !== absSrc) {
      const parsed = path.parse(baseName);
      candidate = path.join(destDir, `${parsed.name}-${Date.now()}${parsed.ext}`);
    }
    if (path.resolve(candidate) !== absSrc) {
      await copyFile(absSrc, candidate);
    }
    targetPath = candidate;
  }

  const current = await scanWorkspaceSources(ws);
  const existingIdx = current.clips.findIndex(
    (c) => path.resolve(c.absolutePath) === path.resolve(targetPath),
  );

  let clip: SourceClipEntry;
  const nextClips = [...current.clips];
  if (existingIdx >= 0) {
    const prev = nextClips[existingIdx]!;
    clip = {
      ...prev,
      ...(options.role ? { role: options.role } : {}),
      ...(options.label !== undefined ? { label: options.label || undefined } : {}),
    };
    nextClips[existingIdx] = clip;
  } else {
    clip = await probeSourceClipFile(
      ws,
      targetPath,
      options.role ?? (kind === "audio" ? "audio" : "aroll"),
      allocateNextClipId(nextClips),
      options.label,
    );
    nextClips.push(clip);
  }

  let bootstrapped = !hadManifestBefore && existsSync(paths.projectJson);
  if (!existsSync(paths.projectJson) && clip.kind === "video") {
    await bootstrapRootFromVideo(ws, clip.absolutePath);
    bootstrapped = true;
  }

  const doc: SourceClipsDocument = {
    version: 1,
    updatedAt: new Date().toISOString(),
    primaryClipId:
      current.primaryClipId ?? (clip.kind === "video" ? clip.id : null),
    clips: nextClips,
  };
  await writeSourceClipsDocument(ws, doc);
  return { clip, sources: doc, bootstrapped };
}

export async function removeSourceClip(
  workspaceDir: string,
  clipId: string,
): Promise<SourceClipsDocument> {
  const ws = path.resolve(workspaceDir);
  const current = await scanWorkspaceSources(ws);
  const nextClips = current.clips.filter((c) => c.id !== clipId);
  if (nextClips.length === current.clips.length) {
    throw new Error(`Unknown source clip id: \`${clipId}\`.`);
  }
  const primaryClipId =
    current.primaryClipId === clipId
      ? (nextClips.find((c) => c.kind === "video")?.id ?? null)
      : current.primaryClipId;

  const doc: SourceClipsDocument = {
    version: 1,
    updatedAt: new Date().toISOString(),
    primaryClipId,
    clips: nextClips,
  };
  await writeSourceClipsDocument(ws, doc);
  return doc;
}

export async function reorderSourceClips(
  workspaceDir: string,
  orderedClipIds: string[],
): Promise<SourceClipsDocument> {
  const ws = path.resolve(workspaceDir);
  const current = await scanWorkspaceSources(ws);
  const byId = new Map(current.clips.map((c) => [c.id, c]));
  const reordered: SourceClipEntry[] = [];
  for (const id of orderedClipIds) {
    const clip = byId.get(id);
    if (clip) {
      reordered.push(clip);
      byId.delete(id);
    }
  }
  for (const leftover of byId.values()) {
    reordered.push(leftover);
  }
  const doc: SourceClipsDocument = {
    version: 1,
    updatedAt: new Date().toISOString(),
    primaryClipId: current.primaryClipId,
    clips: reordered,
  };
  await writeSourceClipsDocument(ws, doc);
  return doc;
}

export async function updateSourceClip(
  workspaceDir: string,
  clipId: string,
  patch: Partial<Pick<SourceClipEntry, "role" | "label" | "inMs" | "outMs">>,
): Promise<SourceClipsDocument> {
  const ws = path.resolve(workspaceDir);
  const current = await scanWorkspaceSources(ws);
  const idx = current.clips.findIndex((c) => c.id === clipId);
  if (idx < 0) {
    throw new Error(`Unknown source clip id: \`${clipId}\`.`);
  }
  const nextClips = [...current.clips];
  nextClips[idx] = { ...nextClips[idx]!, ...patch };
  const doc: SourceClipsDocument = {
    version: 1,
    updatedAt: new Date().toISOString(),
    primaryClipId: current.primaryClipId,
    clips: nextClips,
  };
  await writeSourceClipsDocument(ws, doc);
  return doc;
}

export interface AssembleClipsOptions {
  workspaceDir: string;
  clipIds?: string[];
  quality?: "working" | "source";
  width?: number;
  height?: number;
  fps?: number;
  /**
   * When true (default when workspace has only v0 and no downstream versions),
   * writes `sources/assembled-master.mp4` as the project's `v0` baseline so
   * `analyze_video` and `render_rough_cut` operate across the entire multi-clip
   * assembly. When downstream versions already exist, commits a new `assembly`
   * version node instead so history is never mutated.
   */
  replaceRootIfFresh?: boolean;
  label?: string;
  reason?: string;
  prompt?: string;
  commit?: boolean;
}

export interface AssembleClipsResult {
  workspaceDir: string;
  clipIds: string[];
  outputPath: string;
  width: number;
  height: number;
  fps: number;
  durationMs: number;
  versionId: string;
  replacedRoot: boolean;
  currentOutputPath: string;
}

export async function assembleClips(
  options: AssembleClipsOptions,
): Promise<AssembleClipsResult> {
  await assertFfmpegAvailable();
  const ws = path.resolve(options.workspaceDir);
  const paths = await ensureWorkspaceLayout(ws);
  const sources = await scanWorkspaceSources(ws);

  const selectedClips: SourceClipEntry[] = options.clipIds?.length
    ? options.clipIds.map((id) => {
        const found = sources.clips.find((c) => c.id === id);
        if (!found) {
          throw new Error(`Unknown source clip id: \`${id}\`.`);
        }
        if (found.kind !== "video") {
          throw new Error(
            `Clip \`${id}\` (${found.fileName}) is a ${found.kind}, not a video clip.`,
          );
        }
        return found;
      })
    : sources.clips.filter((c) => c.kind === "video" && c.role === "aroll");

  if (selectedClips.length === 0) {
    throw new Error(
      "No video source clips available to assemble. Add at least one video clip first.",
    );
  }

  const graphInputs: AssemblyClipInput[] = [];
  for (let i = 0; i < selectedClips.length; i++) {
    const c = selectedClips[i]!;
    if (!existsSync(c.absolutePath)) {
      throw new Error(`Source clip file missing: ${c.absolutePath}`);
    }
    const meta = await probeVideoMetadata(c.absolutePath, {
      requireAudio: false,
    });
    graphInputs.push({
      index: i,
      width: meta.width,
      height: meta.height,
      fps: meta.fps,
      durationMs: meta.durationMs,
      hasAudio: meta.hasAudio,
      inMs: c.inMs,
      outMs: c.outMs,
    });
  }

  const built = buildClipAssemblyFilterGraph(graphInputs, {
    width: options.width,
    height: options.height,
    fps: options.fps,
    maxShortEdge:
      options.quality === "source" ? 0 : DEFAULT_WORKING_MAX_SHORT_EDGE,
  });

  const filterScriptPath = path.join(paths.cacheDir, "assembly.filtergraph.txt");
  await writeFile(filterScriptPath, `${built.filterComplex}\n`, "utf8");

  const existingTree = existsSync(paths.projectJson)
    ? await readVersionTree(ws)
    : undefined;
  const isFresh = !existingTree || existingTree.nodes.length <= 1;
  const replaceRoot =
    (options.replaceRootIfFresh ?? true) && isFresh && options.commit !== false;

  const stagedPath = createStagingOutputPath(ws, "assembly");
  const safeThreads = computeSafeFfmpegThreads();
  const baseFfmpegArgs: string[] = ["-nostdin", "-y", "-v", "error"];
  for (const clip of selectedClips) {
    baseFfmpegArgs.push("-i", clip.absolutePath);
  }
  baseFfmpegArgs.push(
    "-filter_complex_script",
    path.resolve(filterScriptPath),
    "-map",
    built.videoOutLabel,
    "-map",
    built.audioOutLabel,
  );

  try {
    await runFfmpegEncodeWithFallback({
      threads: safeThreads,
      buildArgs: (encSpec) => [
        ...baseFfmpegArgs,
        ...encSpec.videoArgs,
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        stagedPath,
      ],
    });
  } catch (err) {
    await rm(stagedPath, { force: true }).catch(() => {});
    throw err;
  }

  if (replaceRoot) {
    const masterPath = paths.assembledSourceMp4;
    await mkdir(path.dirname(masterPath), { recursive: true });
    await copyFile(stagedPath, masterPath);
    await rm(stagedPath, { force: true }).catch(() => {});

    const meta = await probeVideoMetadata(masterPath, { requireAudio: false });
    const now = new Date().toISOString();
    const manifest: ProjectManifest = {
      version: 1,
      createdAt: now,
      updatedAt: now,
      sourcePath: masterPath,
      workspaceDir: ws,
      metadata: meta,
    };
    await writeProjectManifest(ws, manifest);
    const tree = createInitialVersionTree(manifest);
    tree.nodes[0]!.reason =
      options.reason ??
      `Assembled ${selectedClips.length} clips (${selectedClips.map((c) => c.id).join(" + ")})`;
    if (options.label) {
      tree.nodes[0]!.label = options.label;
    }
    await writeVersionTree(ws, tree);
    const currentOutputPath = await syncCurrentOutputSymlink(ws, masterPath);

    return {
      workspaceDir: ws,
      clipIds: selectedClips.map((c) => c.id),
      outputPath: masterPath,
      width: meta.width,
      height: meta.height,
      fps: meta.fps,
      durationMs: meta.durationMs,
      versionId: "v0",
      replacedRoot: true,
      currentOutputPath,
    };
  }

  // Workspace already has version history -> commit an immutable `assembly` node.
  const { tree } = await ensureVersionTree(ws);
  const committed = await commitRenderedVersion({
    workspaceDir: ws,
    parentId: tree.headId,
    kind: "assembly",
    stagedVideoPath: stagedPath,
    label: options.label,
    reason:
      options.reason ??
      `Assembled ${selectedClips.length} clips (${selectedClips.map((c) => c.id).join(" + ")})`,
    prompt: options.prompt,
    sourcesSnapshot: sources,
  });

  const outMeta = await probeVideoMetadata(committed.videoPath, {
    requireAudio: false,
  });

  return {
    workspaceDir: ws,
    clipIds: selectedClips.map((c) => c.id),
    outputPath: committed.videoPath,
    width: outMeta.width,
    height: outMeta.height,
    fps: outMeta.fps,
    durationMs: outMeta.durationMs,
    versionId: committed.node.id,
    replacedRoot: false,
    currentOutputPath: committed.currentOutputPath,
  };
}
