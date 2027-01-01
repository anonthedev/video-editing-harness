import crypto from "node:crypto";
import { createReadStream, existsSync, watch, type FSWatcher } from "node:fs";
import { mkdir, readdir, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { getMimeType, openRangeEnd } from "@hyperframes/studio-server";
import {
  getAgentAdapter,
  getAgentInfo,
  listAgentInfo,
  listSupportedAgents,
  resolveDefaultAgent,
  type AgentAdapter,
  type AgentName,
  type AttachedMediaReference,
  type ConversationTurn,
} from "@shilp/agents";
import {
  applyEdlOps,
  buildDraftPlaybackPlan,
  compileEdlToSegments,
  createInitialEdl,
  ensureWorkspaceLayout,
  formatMsAsSeconds,
  generateStarterSocialCopy,
  getVersionChildren,
  getVersionLineage,
  HYPERFRAMES_BOUNDARY_ERROR,
  inferBrollAssetKind,
  isEdlDirtyAgainstVersion,
  readAudioMixDocument,
  readBrollDocument,
  readEdl,
  readFaceTrack,
  readPreviousEdlRevision,
  readProjectManifest,
  readRmsEnvelope,
  readSourceClipsDocument,
  readTranscript,
  readVadTimeline,
  readVersionEdl,
  readVersionTree,
  sanitizeCompositionName,
  workspacePaths,
  writeEdl,
  type AudioEnhancePreset,
  type AudioEnhanceProvider,
  type AudioEnhanceSettings,
  type AudioSfxCue,
  type BrollLayout,
  type BrollOp,
  type EdlOp,
  type ExportFitMode,
  type ExportPlatformPreset,
  type ExportQuality,
  type HyperframesRenderMode,
  type HyperframesTemplate,
  type SourceClipRole,
  type SourceClipsDocument,
  type VideoEncoderKind,
  type WebCaptureAction,
} from "@shilp/core";
import {
  addSourceClip,
  analyzeVideo,
  assembleClips,
  backupWorkingState,
  captureWebBroll,
  checkHyperframesComposition,
  checkoutVersion,
  classifyMediaExtension,
  deleteVersion,
  detectVideoEncoders,
  downloadStockBroll,
  enhanceAudio,
  ensureVersionTree,
  exportSubtitles,
  exportVideo,
  extractThumbnail,
  getVersionAlignedTranscript,
  getVersionDetails,
  hasElevenLabsApiKey,
  initHyperframesComposition,
  labelVersion,
  listWorkspaceExports,
  mutateBrollPlan,
  probeAssetFile,
  readHyperframesFile,
  removeSourceClip,
  renderBroll,
  renderHyperframesComposition,
  renderRoughCut,
  reorderSourceClips,
  resolveBaseVersion,
  resolveVersionVideoPath,
  restoreDeclarativeStateForVersion,
  restoreWorkingStateBackup,
  runDoctor,
  sanitizeFileName,
  scanWorkspaceSources,
  searchStockBroll,
  syncHyperframesContext,
  trackFaces,
  updateSourceClip,
  writeHyperframesFile,
  type HyperframesRunner,
  type StockOrientation,
  type StockProviderChoice,
} from "@shilp/media";
import { Hono, type Context } from "hono";
import type {
  StudioAssetCategory,
  StudioAssetItem,
  StudioChatAttachment,
  StudioChatMessage,
  StudioCheckDiagnostic,
  StudioCheckResult,
  StudioCompositionSummary,
  StudioSseEvent,
  StudioVersionTreeNodeInfo,
  StudioWorkspaceState,
} from "../shared/types.js";
import { StudioDatabase } from "./db.js";
import {
  assertSameOriginMutation,
  StudioHttpError,
  WorkspaceJobLock,
} from "./security.js";

export interface ShilpStudioDeps {
  analyzeVideo: typeof analyzeVideo;
  trackFaces: typeof trackFaces;
  renderRoughCut: typeof renderRoughCut;
  mutateBrollPlan: typeof mutateBrollPlan;
  renderBroll: typeof renderBroll;
  searchStockBroll: typeof searchStockBroll;
  downloadStockBroll: typeof downloadStockBroll;
  captureWebBroll: typeof captureWebBroll;
  enhanceAudio: typeof enhanceAudio;
  exportVideo: typeof exportVideo;
  exportSubtitles: typeof exportSubtitles;
  extractThumbnail: typeof extractThumbnail;
  scanWorkspaceSources: typeof scanWorkspaceSources;
  addSourceClip: typeof addSourceClip;
  removeSourceClip: typeof removeSourceClip;
  reorderSourceClips: typeof reorderSourceClips;
  updateSourceClip: typeof updateSourceClip;
  assembleClips: typeof assembleClips;
  checkoutVersion: typeof checkoutVersion;
  labelVersion: typeof labelVersion;
  deleteVersion: typeof deleteVersion;
  initHyperframesComposition: typeof initHyperframesComposition;
  syncHyperframesContext: typeof syncHyperframesContext;
  readHyperframesFile: typeof readHyperframesFile;
  writeHyperframesFile: typeof writeHyperframesFile;
  checkHyperframesComposition: typeof checkHyperframesComposition;
  renderHyperframesComposition: typeof renderHyperframesComposition;
  getAgentAdapter: (name: string) => AgentAdapter;
  listSupportedAgents: typeof listSupportedAgents;
  hyperframesRunner?: HyperframesRunner;
}

export interface CreateShilpStudioAppOptions {
  workspaceDir: string;
  port: number;
  defaultAgent?: AgentName;
  defaultModel?: string;
  mcpServerCommand?: string;
  mcpServerArgs?: string[];
  watchFiles?: boolean;
  deps?: Partial<ShilpStudioDeps>;
}

export interface ShilpStudioInstance {
  app: Hono;
  db: StudioDatabase;
  jobLock: WorkspaceJobLock;
  broadcast: (event: StudioSseEvent) => void;
  close: () => void;
}

interface UploadedFileLike {
  name: string;
  size: number;
  arrayBuffer: () => Promise<ArrayBuffer>;
}

function isUploadedFile(value: unknown): value is UploadedFileLike {
  return (
    typeof value === "object" &&
    value !== null &&
    "name" in value &&
    typeof (value as { name?: unknown }).name === "string" &&
    "arrayBuffer" in value &&
    typeof (value as { arrayBuffer?: unknown }).arrayBuffer === "function"
  );
}

function isSubPath(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(parentDir, candidatePath);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function inferStudioMediaKind(filePath: string): "video" | "image" | "audio" {
  return classifyMediaExtension(filePath) ?? inferBrollAssetKind(filePath);
}

async function listTextFilesRecursive(
  dir: string,
  baseDir: string,
): Promise<string[]> {
  if (!existsSync(dir)) {
    return [];
  }
  const results: string[] = [];
  const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "media") {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await listTextFilesRecursive(full, baseDir)));
    } else if (entry.isFile()) {
      results.push(path.relative(baseDir, full).replace(/\\/g, "/"));
    }
  }
  return results;
}

async function listWorkspaceAssets(
  workspaceDir: string,
  sources: SourceClipsDocument,
): Promise<StudioAssetItem[]> {
  const paths = workspacePaths(workspaceDir);
  const items: StudioAssetItem[] = [];
  const seenAbs = new Set<string>();

  for (const clip of sources.clips) {
    const abs = path.resolve(workspaceDir, clip.absolutePath);
    if (!existsSync(abs)) {
      continue;
    }
    seenAbs.add(abs);
    items.push({
      category: "source",
      fileName: clip.fileName,
      relativePath: clip.relativePath,
      absolutePath: abs,
      kind: clip.kind,
      sizeBytes: clip.sizeBytes,
      ...(clip.durationMs > 0 ? { durationMs: clip.durationMs } : {}),
      ...(clip.width ? { width: clip.width } : {}),
      ...(clip.height ? { height: clip.height } : {}),
      ...(clip.fps ? { fps: clip.fps } : {}),
      tags: [clip.id, clip.role, ...(clip.label ? [clip.label] : [])],
      url: `/api/media/source-clip/${encodeURIComponent(clip.id)}`,
    });
  }

  const categories: Array<[StudioAssetCategory, string]> = [
    ["stock", paths.stockAssetsDir],
    ["web", paths.webAssetsDir],
    ["generated", paths.generatedAssetsDir],
    ["uploads", paths.uploadAssetsDir],
    ["audio", paths.audioAssetsDir],
  ];

  for (const [category, dirPath] of categories) {
    if (!existsSync(dirPath)) {
      continue;
    }
    const names = (await readdir(dirPath)).sort();
    for (const fileName of names) {
      if (fileName.startsWith(".")) {
        continue;
      }
      const absPath = path.resolve(dirPath, fileName);
      if (seenAbs.has(absPath)) {
        continue;
      }
      const st = await stat(absPath).catch(() => null);
      if (!st || !st.isFile()) {
        continue;
      }
      const rel = `assets/${category}/${fileName}`;
      items.push({
        category,
        fileName,
        relativePath: rel,
        absolutePath: absPath,
        kind: inferStudioMediaKind(absPath),
        sizeBytes: st.size,
        url: `/api/media/assets/${category}/${encodeURIComponent(fileName)}`,
      });
    }
  }
  return items;
}

async function listWorkspaceCompositions(
  workspaceDir: string,
): Promise<StudioCompositionSummary[]> {
  const paths = workspacePaths(workspaceDir);
  if (!existsSync(paths.compositionsDir)) {
    return [];
  }
  const entries = (
    await readdir(paths.compositionsDir, { withFileTypes: true })
  ).sort((a, b) => a.name.localeCompare(b.name));

  const compositions: StudioCompositionSummary[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) {
      continue;
    }
    const compDir = path.join(paths.compositionsDir, entry.name);
    const files = await listTextFilesRecursive(compDir, compDir);
    compositions.push({
      name: entry.name,
      files,
      hasIndexHtml: files.includes("index.html"),
      previewUrl: `/api/compositions/${encodeURIComponent(entry.name)}/preview/index.html`,
    });
  }
  return compositions;
}

function normalizeCheckDiagnostics(result: {
  compositionName: string;
  ok: boolean;
  lint: { errorCount: number; warningCount: number; findings: unknown[] };
  check: { errorCount: number; warningCount: number; findings: unknown[] };
}): StudioCheckResult {
  const diagnostics: StudioCheckDiagnostic[] = [];
  const pushFindings = (source: "lint" | "check", list: unknown[]) => {
    for (const item of list) {
      if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        const rawSev = String(rec.severity ?? "error").toLowerCase();
        const severity: StudioCheckDiagnostic["severity"] =
          rawSev === "warning" || rawSev === "warn"
            ? "warning"
            : rawSev === "info"
              ? "info"
              : "error";
        diagnostics.push({
          source,
          severity,
          ...(rec.code ? { code: String(rec.code) } : {}),
          message: String(rec.message ?? JSON.stringify(rec)),
        });
      } else {
        diagnostics.push({
          source,
          severity: "error",
          message: String(item),
        });
      }
    }
  };
  pushFindings("lint", result.lint.findings);
  pushFindings("check", result.check.findings);

  return {
    compositionName: result.compositionName,
    ok: result.ok,
    lintErrorCount: result.lint.errorCount,
    lintWarningCount: result.lint.warningCount,
    checkErrorCount: result.check.errorCount,
    checkWarningCount: result.check.warningCount,
    diagnostics,
  };
}

async function streamFileWithRange(
  filePath: string,
  rangeHeader: string | undefined,
): Promise<Response> {
  if (!existsSync(filePath)) {
    return new Response("File not found", { status: 404 });
  }
  const st = await stat(filePath);
  if (!st.isFile()) {
    return new Response("Not a file", { status: 404 });
  }
  const size = st.size;
  const contentType = getMimeType(filePath) || "application/octet-stream";

  if (rangeHeader) {
    const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
    if (!match) {
      return new Response("Invalid Range header", {
        status: 416,
        headers: { "Content-Range": `bytes */${size}` },
      });
    }
    const startRaw = match[1];
    const endRaw = match[2];
    let start: number;
    let end: number;

    if (!startRaw && endRaw) {
      const suffixLength = Number.parseInt(endRaw, 10);
      start = Math.max(0, size - suffixLength);
      end = Math.max(0, size - 1);
    } else {
      start = startRaw ? Number.parseInt(startRaw, 10) : 0;
      end = endRaw
        ? Math.min(size - 1, Number.parseInt(endRaw, 10))
        : openRangeEnd(start, size - 1, contentType);
    }

    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      start >= size ||
      end < start
    ) {
      return new Response("Range Not Satisfiable", {
        status: 416,
        headers: { "Content-Range": `bytes */${size}` },
      });
    }

    const chunkSize = end - start + 1;
    const nodeStream = createReadStream(filePath, { start, end });
    const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;

    return new Response(webStream, {
      status: 206,
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(chunkSize),
        "Content-Range": `bytes ${start}-${end}/${size}`,
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-store",
      },
    });
  }

  const nodeStream = createReadStream(filePath);
  const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
  return new Response(webStream, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(size),
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
    },
  });
}

function errorStatusForMessage(err: unknown): { status: number; message: string } {
  if (err instanceof StudioHttpError) {
    return { status: err.status, message: err.message };
  }
  const message = err instanceof Error ? err.message : String(err);
  if (message.includes(HYPERFRAMES_BOUNDARY_ERROR)) {
    return { status: 400, message };
  }
  if (
    message.includes("Unknown version id") ||
    message.includes("Unknown source clip id") ||
    message.includes("not found") ||
    message.includes("does not exist")
  ) {
    return { status: 404, message };
  }
  if (
    message.includes("Cannot delete") ||
    message.includes("Overlapping") ||
    message.includes("Cannot render") ||
    message.includes("Cannot enhance") ||
    message.includes("already exists") ||
    message.includes("Invalid") ||
    message.includes("Unsupported") ||
    message.includes("Refusing to overwrite") ||
    message.includes("is missing") ||
    message.includes("API key found") ||
    message.includes("No video source clips")
  ) {
    return { status: 400, message };
  }
  return { status: 500, message };
}

function autoTitleFromPrompt(prompt: string): string {
  const clean = prompt.replace(/\s+/g, " ").trim();
  if (clean.length <= 48) {
    return clean;
  }
  return `${clean.slice(0, 45).trimEnd()}…`;
}

export function createShilpStudioApp(
  options: CreateShilpStudioAppOptions,
): ShilpStudioInstance {
  const workspaceDir = path.resolve(options.workspaceDir);
  const defaultAgent: AgentName =
    options.defaultAgent ?? resolveDefaultAgent();
  const defaultModel = options.defaultModel;
  const port = options.port;

  const deps: ShilpStudioDeps = {
    analyzeVideo,
    trackFaces,
    renderRoughCut,
    mutateBrollPlan,
    renderBroll,
    searchStockBroll,
    downloadStockBroll,
    captureWebBroll,
    enhanceAudio,
    exportVideo,
    exportSubtitles,
    extractThumbnail,
    scanWorkspaceSources,
    addSourceClip,
    removeSourceClip,
    reorderSourceClips,
    updateSourceClip,
    assembleClips,
    checkoutVersion,
    labelVersion,
    deleteVersion,
    initHyperframesComposition,
    syncHyperframesContext,
    readHyperframesFile,
    writeHyperframesFile,
    checkHyperframesComposition,
    renderHyperframesComposition,
    getAgentAdapter,
    listSupportedAgents,
    ...options.deps,
  };

  const wsPaths = workspacePaths(workspaceDir);
  const db = new StudioDatabase(wsPaths.studioDb);
  // Ensure at least one thread exists immediately.
  db.getOrCreateDefaultThread(defaultAgent, defaultModel);

  const jobLock = new WorkspaceJobLock();
  const sseListeners = new Set<(event: StudioSseEvent) => void>();
  const sseClosers = new Set<() => void>();

  const broadcast = (event: StudioSseEvent): void => {
    for (const listener of sseListeners) {
      try {
        listener(event);
      } catch {
        // Ignore broken SSE subscriber.
      }
    }
  };

  const notifyStateChanged = (reason: string): void => {
    broadcast({
      type: "state_changed",
      reason,
      timestamp: new Date().toISOString(),
    });
  };

  const notifyJobUpdated = (): void => {
    broadcast({
      type: "job_updated",
      activeJob: jobLock.getActive(),
      timestamp: new Date().toISOString(),
    });
  };

  const watchers: FSWatcher[] = [];
  let watchDebounce: ReturnType<typeof setTimeout> | undefined;

  if (options.watchFiles !== false && existsSync(workspaceDir)) {
    const scheduleWatchBroadcast = (
      reason: string,
      fileName?: string | null,
      rescanSources = false,
    ) => {
      if (
        fileName &&
        (fileName.startsWith(".cache") ||
          fileName.startsWith("studio.db") ||
          fileName === "sources.json")
      ) {
        return;
      }
      if (watchDebounce) {
        clearTimeout(watchDebounce);
      }
      watchDebounce = setTimeout(() => {
        const trigger = () =>
          notifyStateChanged(`${reason}:${fileName ?? "workspace"}`);
        if (rescanSources) {
          void deps.scanWorkspaceSources(workspaceDir).catch(() => {}).finally(trigger);
        } else {
          trigger();
        }
      }, 250);
      watchDebounce.unref();
    };

    try {
      watchers.push(
        watch(workspaceDir, { persistent: false }, (_eventType, fileName) => {
          const isVideoDrop =
            typeof fileName === "string" &&
            classifyMediaExtension(fileName) === "video";
          scheduleWatchBroadcast("fs", fileName, isVideoDrop);
        }),
      );
    } catch {
      // Non-fatal if fs.watch is unavailable.
    }

    const extraWatchDirs: Array<[string, string, boolean]> = [
      [wsPaths.sourcesDir, "fs_sources", true],
      [wsPaths.uploadAssetsDir, "fs_uploads", false],
      [wsPaths.audioAssetsDir, "fs_audio", false],
    ];
    for (const [dir, label, rescan] of extraWatchDirs) {
      if (existsSync(dir)) {
        try {
          watchers.push(
            watch(dir, { persistent: false }, (_eventType, fileName) => {
              scheduleWatchBroadcast(label, fileName, rescan);
            }),
          );
        } catch {
          // Non-fatal.
        }
      }
    }
  }

  async function buildWorkspaceState(
    requestedThreadId?: string,
  ): Promise<StudioWorkspaceState> {
    const paths = workspacePaths(workspaceDir);
    const sources = await deps.scanWorkspaceSources(workspaceDir);
    const hasProject = existsSync(paths.projectJson);

    const agentsRaw: AgentName[] = [...deps.listSupportedAgents()];
    if (!agentsRaw.includes(defaultAgent)) {
      agentsRaw.unshift(defaultAgent);
    }
    const rawAgents = agentsRaw.map((name) => {
      try {
        const adapter = deps.getAgentAdapter(name);
        const info = getAgentInfo(adapter);
        return {
          name: adapter.name,
          displayName: info.displayName,
          binary: info.binary,
          transport: info.transport,
          available: info.available,
        };
      } catch {
        return {
          name,
          displayName: String(name),
          binary: String(name),
          transport: (String(name).startsWith("acp:") ? "acp" : "cli") as
            | "cli"
            | "acp",
          available: false,
        };
      }
    });
    const agents = [
      ...rawAgents.filter((a) => a.available),
      ...rawAgents.filter((a) => !a.available),
    ];

    const assets = await listWorkspaceAssets(workspaceDir, sources);
    db.syncMediaIndex(assets);

    let threads = db.listThreads();
    if (threads.length === 0) {
      const created = db.getOrCreateDefaultThread(defaultAgent, defaultModel);
      threads = [created];
    }
    const activeThread =
      (requestedThreadId
        ? threads.find((t) => t.id === requestedThreadId)
        : undefined) ?? threads[0]!;
    const chatMessages = db.listMessages(activeThread.id);

    const [audioMix, compositions] = await Promise.all([
      readAudioMixDocument(workspaceDir).then((v) => v ?? null),
      listWorkspaceCompositions(workspaceDir),
    ]);

    const audioProviders = {
      elevenlabsAvailable: hasElevenLabsApiKey([workspaceDir, process.cwd()]),
    };

    if (!hasProject) {
      return {
        workspaceDir,
        isEmpty: true,
        manifest: null,
        versions: null,
        versionNodes: [],
        activeVersion: null,
        sources,
        audioMix,
        audioProviders,
        transcript: null,
        projectedTranscript: null,
        edl: null,
        committedEdl: null,
        draftPlan: null,
        isEdlDirty: false,
        canUndoEdl: false,
        broll: null,
        faces: null,
        assets,
        compositions,
        activeJob: jobLock.getActive(),
        agents,
        defaultAgent,
        ...(defaultModel ? { defaultModel } : {}),
        threads,
        activeThreadId: activeThread.id,
        chatMessages,
        updatedAt: new Date().toISOString(),
      };
    }

    const manifest = await readProjectManifest(workspaceDir);
    const { tree } = await ensureVersionTree(workspaceDir);

    const versionNodes: StudioVersionTreeNodeInfo[] = tree.nodes.map((node) => ({
      ...node,
      lineage: getVersionLineage(tree, node.id).map((n) => n.id),
      children: getVersionChildren(tree, node.id).map((n) => n.id),
      videoUrl: `/api/media/video/${encodeURIComponent(node.id)}?v=${encodeURIComponent(node.createdAt)}`,
    }));

    const activeVersion =
      versionNodes.find((n) => n.id === tree.headId) ?? versionNodes[0]!;

    const hasTranscript = existsSync(paths.transcriptJson);
    const hasEdl = existsSync(paths.edlJson);
    const hasRms = existsSync(paths.rmsJson);

    const [transcript, edl, rms, vad, committedEdl, broll, faces] =
      await Promise.all([
        hasTranscript ? readTranscript(workspaceDir) : Promise.resolve(null),
        hasEdl ? readEdl(workspaceDir) : Promise.resolve(null),
        hasRms ? readRmsEnvelope(workspaceDir) : Promise.resolve(null),
        readVadTimeline(workspaceDir),
        readVersionEdl(workspaceDir, activeVersion.id).then((v) => v ?? null),
        readBrollDocument(workspaceDir).then((v) => v ?? null),
        readFaceTrack(workspaceDir).then((v) => v ?? null),
      ]);

    const projectedTranscript = hasTranscript
      ? await getVersionAlignedTranscript(workspaceDir, activeVersion.id)
          .then((res) => ({
            versionId: res.versionId,
            transcriptAligned: res.transcriptAligned,
            transcript: res.transcript,
          }))
          .catch(() => null)
      : null;

    let draftPlan = null;
    if (transcript && edl && rms) {
      try {
        const segments = compileEdlToSegments(edl, transcript, rms, vad);
        draftPlan = buildDraftPlaybackPlan(segments, transcript.durationMs);
      } catch {
        draftPlan = null;
      }
    }

    const isEdlDirty = isEdlDirtyAgainstVersion(
      edl ?? undefined,
      committedEdl ?? undefined,
    );

    const canUndoEdl = edl
      ? Boolean(await readPreviousEdlRevision(workspaceDir, edl.revision))
      : false;

    return {
      workspaceDir,
      isEmpty: false,
      manifest,
      versions: tree,
      versionNodes,
      activeVersion,
      sources,
      audioMix,
      audioProviders,
      transcript,
      projectedTranscript,
      edl,
      committedEdl,
      draftPlan,
      isEdlDirty,
      canUndoEdl,
      broll,
      faces,
      assets,
      compositions,
      activeJob: jobLock.getActive(),
      agents,
      defaultAgent,
      ...(defaultModel ? { defaultModel } : {}),
      threads,
      activeThreadId: activeThread.id,
      chatMessages,
      updatedAt: new Date().toISOString(),
    };
  }

  const app = new Hono();

  const requestedThreadIdFrom = (c: Context): string | undefined =>
    c.req.query("threadId") || c.req.header("x-shilp-thread-id") || undefined;

  async function finalizeStateMutation(
    reason: string,
    requestedThreadId?: string,
  ): Promise<StudioWorkspaceState> {
    const state = await buildWorkspaceState(requestedThreadId);
    notifyStateChanged(reason);
    return state;
  }

  // Origin check middleware on all mutating /api/* routes.
  app.use("/api/*", async (c, next) => {
    try {
      assertSameOriginMutation(c.req.method, c.req.header("origin"), port);
      await next();
    } catch (err) {
      const { status, message } = errorStatusForMessage(err);
      return c.json({ error: message }, status as 400 | 403 | 404 | 409 | 500);
    }
  });

  app.onError((err, c) => {
    const { status, message } = errorStatusForMessage(err);
    return c.json({ error: message }, status as 400 | 403 | 404 | 409 | 500);
  });

  // --- State & SSE ---

  app.get("/api/state", async (c) => {
    const state = await buildWorkspaceState(requestedThreadIdFrom(c));
    return c.json(state);
  });

  app.get("/api/events", (c) => {
    const encoder = new TextEncoder();
    let cleanupListener: (() => void) | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        const send = (event: StudioSseEvent) => {
          if (closed) {
            return;
          }
          controller.enqueue(
            encoder.encode(
              `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
            ),
          );
        };

        const closeStream = () => {
          if (closed) {
            return;
          }
          closed = true;
          sseListeners.delete(send);
          sseClosers.delete(closeStream);
          if (heartbeat) {
            clearInterval(heartbeat);
            heartbeat = undefined;
          }
          try {
            controller.close();
          } catch {
            // Stream already closed.
          }
        };

        cleanupListener = closeStream;
        sseListeners.add(send);
        sseClosers.add(closeStream);
        send({ type: "hello", timestamp: new Date().toISOString() });

        heartbeat = setInterval(() => {
          if (closed) {
            return;
          }
          try {
            controller.enqueue(encoder.encode(": keepalive\n\n"));
          } catch {
            closeStream();
          }
        }, 20_000);
        heartbeat.unref();

        c.req.raw.signal?.addEventListener("abort", () => {
          closeStream();
        });
      },
      cancel() {
        cleanupListener?.();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    });
  });

  // --- Media, Uploads & Preview Serving ---

  app.get("/api/media/video/:versionId", async (c) => {
    const versionId = c.req.param("versionId");
    const paths = workspacePaths(workspaceDir);
    if (!existsSync(paths.projectJson)) {
      throw new StudioHttpError(404, "No source video loaded in workspace yet.");
    }
    const { tree } = await ensureVersionTree(workspaceDir);
    const node = tree.nodes.find((n) => n.id === versionId);
    if (!node) {
      throw new StudioHttpError(404, `Unknown version id: \`${versionId}\`.`);
    }
    const videoPath = resolveVersionVideoPath(workspaceDir, node);
    return streamFileWithRange(videoPath, c.req.header("range"));
  });

  app.get("/api/media/source-clip/:clipId", async (c) => {
    const clipId = c.req.param("clipId");
    const sources = await deps.scanWorkspaceSources(workspaceDir);
    const clip = sources.clips.find((cl) => cl.id === clipId);
    if (!clip) {
      throw new StudioHttpError(404, `Unknown source clip id: \`${clipId}\`.`);
    }
    const targetPath = path.resolve(workspaceDir, clip.absolutePath);
    if (!existsSync(targetPath)) {
      throw new StudioHttpError(404, "Source clip file not found.");
    }
    return streamFileWithRange(targetPath, c.req.header("range"));
  });

  app.get("/api/media/sources/*", async (c) => {
    const prefix = "/api/media/sources/";
    const pathname = new URL(c.req.url).pathname;
    const rawRel = decodeURIComponent(pathname.slice(prefix.length));
    if (
      !rawRel ||
      path.isAbsolute(rawRel) ||
      rawRel.split("/").some((seg) => seg === ".." || seg === "")
    ) {
      throw new StudioHttpError(400, "Invalid source path.");
    }
    const sourcesRoot = path.resolve(workspacePaths(workspaceDir).sourcesDir);
    const targetPath = path.resolve(sourcesRoot, rawRel);
    if (!isSubPath(sourcesRoot, targetPath) || !existsSync(targetPath)) {
      throw new StudioHttpError(404, "Source file not found.");
    }
    const realRoot = await realpath(sourcesRoot);
    const realTarget = await realpath(targetPath);
    if (!isSubPath(realRoot, realTarget)) {
      throw new StudioHttpError(403, "Source path escapes workspace sources/.");
    }
    return streamFileWithRange(realTarget, c.req.header("range"));
  });

  app.get("/api/media/assets", async (c) => {
    const q = c.req.query("q") ?? "";
    const category = c.req.query("category") || undefined;
    const sources = await deps.scanWorkspaceSources(workspaceDir);
    const assets = await listWorkspaceAssets(workspaceDir, sources);
    db.syncMediaIndex(assets);
    const matched = db.searchMedia(q, category);
    return c.json({ assets: matched });
  });

  app.get("/api/media/assets/*", async (c) => {
    const prefix = "/api/media/assets/";
    const pathname = new URL(c.req.url).pathname;
    const rawRel = decodeURIComponent(pathname.slice(prefix.length));
    if (
      !rawRel ||
      path.isAbsolute(rawRel) ||
      rawRel.split("/").some((seg) => seg === ".." || seg === "")
    ) {
      throw new StudioHttpError(400, "Invalid asset path.");
    }
    const assetsRoot = path.resolve(workspacePaths(workspaceDir).assetsDir);
    const targetPath = path.resolve(assetsRoot, rawRel);
    if (!isSubPath(assetsRoot, targetPath) || !existsSync(targetPath)) {
      throw new StudioHttpError(404, "Asset not found.");
    }
    const realRoot = await realpath(assetsRoot);
    const realTarget = await realpath(targetPath);
    if (!isSubPath(realRoot, realTarget)) {
      throw new StudioHttpError(403, "Asset path escapes workspace assets/.");
    }
    return streamFileWithRange(realTarget, c.req.header("range"));
  });

  app.post("/api/media/upload", async (c) => {
    const body = await c.req.parseBody({ all: true });
    const rawTarget =
      typeof body.target === "string" ? body.target.toLowerCase() : "auto";
    const rawRole =
      typeof body.role === "string" ? (body.role as SourceClipRole) : undefined;
    const threadId =
      typeof body.threadId === "string" && body.threadId
        ? body.threadId
        : undefined;

    const rawEntries: unknown[] = [];
    for (const key of ["files", "file"]) {
      const val = body[key];
      if (Array.isArray(val)) {
        rawEntries.push(...val);
      } else if (val !== undefined) {
        rawEntries.push(val);
      }
    }
    const files = rawEntries.filter(isUploadedFile);
    if (files.length === 0) {
      throw new StudioHttpError(
        400,
        "No media files attached. Send multipart form field `files` or `file`.",
      );
    }

    const paths = await ensureWorkspaceLayout(workspaceDir);
    await Promise.all([
      mkdir(paths.sourcesDir, { recursive: true }),
      mkdir(paths.uploadAssetsDir, { recursive: true }),
      mkdir(paths.audioAssetsDir, { recursive: true }),
    ]);

    const uploaded: StudioChatAttachment[] = [];

    for (const file of files) {
      const kind = classifyMediaExtension(file.name);
      if (!kind) {
        throw new StudioHttpError(
          400,
          `Unsupported file type: \`${file.name}\`. Upload video (.mp4/.mov/.mkv/.webm), image (.png/.jpg/.webp), or audio (.mp3/.wav/.m4a).`,
        );
      }

      let destDir: string;
      let category: StudioAssetCategory;
      let registerAsSource = false;

      if (rawTarget === "source") {
        if (kind === "audio") {
          destDir = paths.audioAssetsDir;
          category = "audio";
          registerAsSource = true;
        } else {
          destDir = paths.sourcesDir;
          category = "source";
          registerAsSource = true;
        }
      } else if (rawTarget === "audio") {
        destDir = paths.audioAssetsDir;
        category = "audio";
      } else if (rawTarget === "broll" || rawTarget === "uploads") {
        destDir = paths.uploadAssetsDir;
        category = "uploads";
      } else {
        // auto: videos -> sources/ (bootstrapping empty projects), audio -> assets/audio/, images -> assets/uploads/
        if (kind === "video") {
          destDir = paths.sourcesDir;
          category = "source";
          registerAsSource = true;
        } else if (kind === "audio") {
          destDir = paths.audioAssetsDir;
          category = "audio";
        } else {
          destDir = paths.uploadAssetsDir;
          category = "uploads";
        }
      }

      const cleanName = sanitizeFileName(
        file.name,
        kind === "audio" ? ".mp3" : kind === "image" ? ".png" : ".mp4",
      );
      let destPath = path.join(destDir, cleanName);
      if (existsSync(destPath)) {
        const parsed = path.parse(cleanName);
        destPath = path.join(
          destDir,
          `${parsed.name}-${Date.now().toString(36)}${parsed.ext}`,
        );
      }

      const buffer = Buffer.from(await file.arrayBuffer());
      await writeFile(destPath, buffer);

      const finalFileName = path.basename(destPath);
      const relativePath = path
        .relative(workspaceDir, destPath)
        .split(path.sep)
        .join("/");

      if (registerAsSource) {
        const added = await deps.addSourceClip({
          workspaceDir,
          filePath: destPath,
          role: rawRole ?? (kind === "audio" ? "audio" : "aroll"),
          copyIntoSources: false,
        });
        uploaded.push({
          fileName: added.clip.fileName,
          relativePath: added.clip.relativePath,
          absolutePath: added.clip.absolutePath,
          kind: added.clip.kind,
          category: kind === "audio" ? "audio" : "source",
          ...(added.clip.durationMs > 0
            ? { durationMs: added.clip.durationMs }
            : {}),
          ...(added.clip.width ? { width: added.clip.width } : {}),
          ...(added.clip.height ? { height: added.clip.height } : {}),
          url: `/api/media/source-clip/${encodeURIComponent(added.clip.id)}`,
        });
      } else {
        let width: number | undefined;
        let height: number | undefined;
        let durationMs: number | undefined;
        if (kind === "video" || kind === "image") {
          const probed = await probeAssetFile(destPath).catch(() => null);
          if (probed) {
            width = probed.width;
            height = probed.height;
            durationMs = probed.durationMs;
          }
        }
        uploaded.push({
          fileName: finalFileName,
          relativePath,
          absolutePath: path.resolve(destPath),
          kind,
          category,
          ...(durationMs && durationMs > 0 ? { durationMs } : {}),
          ...(width ? { width } : {}),
          ...(height ? { height } : {}),
          url: `/api/media/assets/${category}/${encodeURIComponent(finalFileName)}`,
        });
      }
    }

    const state = await finalizeStateMutation(
      "media_upload",
      threadId ?? requestedThreadIdFrom(c),
    );
    return c.json({ uploaded, state });
  });

  app.get("/api/compositions/:name/preview/*", async (c) => {
    const compName = sanitizeCompositionName(c.req.param("name"));
    const prefix = `/api/compositions/${c.req.param("name")}/preview/`;
    const pathname = new URL(c.req.url).pathname;
    const rawRel = decodeURIComponent(pathname.slice(prefix.length)) || "index.html";
    if (
      path.isAbsolute(rawRel) ||
      rawRel.split("/").some((seg) => seg === "..")
    ) {
      throw new StudioHttpError(400, HYPERFRAMES_BOUNDARY_ERROR);
    }

    const compDir = path.resolve(
      workspacePaths(workspaceDir).compositionsDir,
      compName,
    );
    const targetPath = path.resolve(compDir, rawRel);
    if (!isSubPath(compDir, targetPath) || !existsSync(targetPath)) {
      throw new StudioHttpError(404, "Composition file not found.");
    }

    const realComp = await realpath(compDir);
    const realTarget = await realpath(targetPath);
    const normalizedRel = path.posix.normalize(rawRel.replace(/\\/g, "/"));
    const isMediaRel =
      normalizedRel === "media" || normalizedRel.startsWith("media/");

    if (!isSubPath(realComp, realTarget)) {
      if (!isMediaRel) {
        throw new StudioHttpError(403, HYPERFRAMES_BOUNDARY_ERROR);
      }
      const manifest = await readProjectManifest(workspaceDir);
      const realWs = await realpath(workspaceDir);
      const realSource = existsSync(manifest.sourcePath)
        ? await realpath(manifest.sourcePath)
        : path.resolve(manifest.sourcePath);
      if (!isSubPath(realWs, realTarget) && realTarget !== realSource) {
        throw new StudioHttpError(403, HYPERFRAMES_BOUNDARY_ERROR);
      }
    }

    return streamFileWithRange(realTarget, c.req.header("range"));
  });

  // --- Multi-Clip Source Management ---

  app.post("/api/sources/scan", async (c) => {
    const sources = await deps.scanWorkspaceSources(workspaceDir);
    const state = await finalizeStateMutation(
      "sources_scan",
      requestedThreadIdFrom(c),
    );
    return c.json({ sources, state });
  });

  app.post("/api/sources/reorder", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      clipIds?: string[];
    };
    if (!Array.isArray(body.clipIds)) {
      throw new StudioHttpError(400, "clipIds array is required.");
    }
    const sources = await deps.reorderSourceClips(workspaceDir, body.clipIds);
    const state = await finalizeStateMutation(
      "sources_reorder",
      requestedThreadIdFrom(c),
    );
    return c.json({ sources, state });
  });

  app.patch("/api/sources/:id", async (c) => {
    const clipId = c.req.param("id");
    const body = (await c.req.json().catch(() => ({}))) as {
      role?: SourceClipRole;
      label?: string;
      inMs?: number;
      outMs?: number;
    };
    const sources = await deps.updateSourceClip(workspaceDir, clipId, body);
    const state = await finalizeStateMutation(
      `sources_update:${clipId}`,
      requestedThreadIdFrom(c),
    );
    return c.json({ sources, state });
  });

  app.delete("/api/sources/:id", async (c) => {
    const clipId = c.req.param("id");
    const sources = await deps.removeSourceClip(workspaceDir, clipId);
    const state = await finalizeStateMutation(
      `sources_remove:${clipId}`,
      requestedThreadIdFrom(c),
    );
    return c.json({ sources, state });
  });

  app.post("/api/sources/assemble", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      clipIds?: string[];
      quality?: "working" | "source";
      width?: number;
      height?: number;
      fps?: number;
      label?: string;
    };
    const lock = jobLock.acquire(
      "assemble_clips",
      "Assembling source clips into timeline",
    );
    notifyJobUpdated();
    try {
      const result = await deps.assembleClips({
        workspaceDir,
        clipIds: body.clipIds,
        quality: body.quality,
        width: body.width,
        height: body.height,
        fps: body.fps,
        label: body.label,
      });
      const state = await finalizeStateMutation(
        "sources_assemble",
        requestedThreadIdFrom(c),
      );
      return c.json({ result, state });
    } finally {
      lock.release();
      notifyJobUpdated();
    }
  });

  // --- Pro Voice Cleanup & Audio Mastering ---

  app.post("/api/audio/enhance", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      provider?: AudioEnhanceProvider;
      preset?: AudioEnhancePreset;
      settings?: Partial<AudioEnhanceSettings>;
      musicPath?: string;
      musicVolumeDb?: number;
      musicDucking?: boolean;
      musicFadeInMs?: number;
      musicFadeOutMs?: number;
      sfx?: AudioSfxCue[];
      baseVersionId?: string;
      label?: string;
    };
    const labelProvider =
      body.provider === "elevenlabs" ||
      (body.provider !== "local" &&
        hasElevenLabsApiKey([workspaceDir, process.cwd()]))
        ? "ElevenLabs Voice Isolation"
        : `local audio (${body.preset ?? "clean_voice"})`;
    const lock = jobLock.acquire("enhance_audio", `Enhancing voice · ${labelProvider}`);
    notifyJobUpdated();
    try {
      const result = await deps.enhanceAudio({
        workspaceDir,
        provider: body.provider,
        preset: body.preset,
        settings: body.settings,
        musicPath: body.musicPath,
        musicVolumeDb: body.musicVolumeDb,
        musicDucking: body.musicDucking,
        musicFadeInMs: body.musicFadeInMs,
        musicFadeOutMs: body.musicFadeOutMs,
        sfx: body.sfx,
        baseVersionId: body.baseVersionId,
        label: body.label,
        commit: true,
      });
      const state = await finalizeStateMutation(
        "audio_enhance",
        requestedThreadIdFrom(c),
      );
      return c.json({ result, state });
    } finally {
      lock.release();
      notifyJobUpdated();
    }
  });

  // --- Export Kit & Diagnostics ---

  app.get("/api/doctor", async (c) => {
    const report = await runDoctor({
      searchDirs: [workspaceDir, process.cwd()],
      agents: listAgentInfo(),
    });
    return c.json(report);
  });

  app.get("/api/exports", async (c) => {
    const presetParam = (c.req.query("preset") as ExportPlatformPreset | undefined) ?? "reels_tiktok";
    const [exports, enc, transcript] = await Promise.all([
      listWorkspaceExports(workspaceDir),
      detectVideoEncoders(),
      existsSync(workspacePaths(workspaceDir).transcriptJson)
        ? readTranscript(workspaceDir).catch(() => null)
        : Promise.resolve(null),
    ]);
    return c.json({
      exports,
      preferredEncoder: enc.preferred,
      encoders: enc.encoders,
      socialCopy: generateStarterSocialCopy(transcript, presetParam),
    });
  });

  app.post("/api/export/video", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      versionId?: string;
      preset?: ExportPlatformPreset;
      quality?: ExportQuality;
      fitMode?: ExportFitMode;
      encoder?: VideoEncoderKind;
      includeSrt?: boolean;
      includeVtt?: boolean;
      thumbnailTimeMs?: number;
    };
    const lock = jobLock.acquire(
      "export",
      `Exporting ${body.preset ?? "source"} MP4`,
    );
    notifyJobUpdated();
    try {
      const result = await deps.exportVideo({
        workspaceDir,
        versionId: body.versionId,
        preset: body.preset,
        quality: body.quality,
        fitMode: body.fitMode,
        encoder: body.encoder,
        includeSrt: body.includeSrt,
        includeVtt: body.includeVtt,
        thumbnailTimeMs: body.thumbnailTimeMs,
      });
      const exports = await listWorkspaceExports(workspaceDir);
      notifyStateChanged("export_video");
      return c.json({ result, exports });
    } finally {
      lock.release();
      notifyJobUpdated();
    }
  });

  app.post("/api/export/subtitles", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      versionId?: string;
      format?: "srt" | "vtt" | "both";
      maxWordsPerCue?: number;
    };
    const result = await deps.exportSubtitles({
      workspaceDir,
      versionId: body.versionId,
      format: body.format ?? "both",
      maxWordsPerCue: body.maxWordsPerCue,
    });
    const exports = await listWorkspaceExports(workspaceDir);
    return c.json({ result, exports });
  });

  app.post("/api/export/thumbnail", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      versionId?: string;
      timeMs?: number;
      width?: number;
    };
    const result = await deps.extractThumbnail({
      workspaceDir,
      versionId: body.versionId,
      timeMs: body.timeMs,
      width: body.width,
    });
    const exports = await listWorkspaceExports(workspaceDir);
    const fileName = path.basename(result.outputPath);
    return c.json({
      result,
      thumbnailUrl: `/api/export/download/${encodeURIComponent(fileName)}?inline=1&t=${Date.now()}`,
      exports,
    });
  });

  app.get("/api/export/download/:fileName", async (c) => {
    const fileName = c.req.param("fileName");
    if (!fileName || fileName.includes("/") || fileName.includes("\\") || fileName.includes("..")) {
      throw new StudioHttpError(400, "Invalid export filename.");
    }
    const exportsRoot = path.resolve(workspacePaths(workspaceDir).exportsDir);
    const targetPath = path.resolve(exportsRoot, fileName);
    if (!isSubPath(exportsRoot, targetPath) || !existsSync(targetPath)) {
      throw new StudioHttpError(404, "Export file not found.");
    }
    const realRoot = await realpath(exportsRoot);
    const realTarget = await realpath(targetPath);
    if (!isSubPath(realRoot, realTarget)) {
      throw new StudioHttpError(403, "Export path escapes workspace exports/.");
    }
    const res = await streamFileWithRange(realTarget, c.req.header("range"));
    if (c.req.query("inline") !== "1" && res.status === 200) {
      const headers = new Headers(res.headers);
      headers.set("Content-Disposition", `attachment; filename="${fileName.replace(/"/g, "")}"`);
      return new Response(res.body, { status: res.status, headers });
    }
    return res;
  });

  // --- Version Tree Mutations ---

  app.post("/api/versions/:id/checkout", async (c) => {
    const versionId = c.req.param("id");
    const result = await deps.checkoutVersion(workspaceDir, versionId);
    const state = await finalizeStateMutation(
      `checkout:${versionId}`,
      requestedThreadIdFrom(c),
    );
    return c.json({ result, state });
  });

  app.patch("/api/versions/:id/label", async (c) => {
    const versionId = c.req.param("id");
    const body = (await c.req.json().catch(() => ({}))) as { label?: string };
    const result = await deps.labelVersion(
      workspaceDir,
      versionId,
      body.label ?? "",
    );
    const state = await finalizeStateMutation(
      `label:${versionId}`,
      requestedThreadIdFrom(c),
    );
    return c.json({ result, state });
  });

  app.delete("/api/versions/:id", async (c) => {
    const versionId = c.req.param("id");
    const result = await deps.deleteVersion(workspaceDir, versionId);
    const state = await finalizeStateMutation(
      `delete:${versionId}`,
      requestedThreadIdFrom(c),
    );
    return c.json({ result, state });
  });

  // --- Analysis, Face Tracking, EDL & Rough-Cut Render ---

  app.post("/api/analyze", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { force?: boolean };
    const lock = jobLock.acquire("analyze", "Analyzing video & transcribing");
    notifyJobUpdated();
    try {
      const manifest = await readProjectManifest(workspaceDir);
      const result = await deps.analyzeVideo({
        videoPath: manifest.sourcePath,
        workspaceDir,
        force: Boolean(body.force),
      });
      const state = await finalizeStateMutation(
        "analyze",
        requestedThreadIdFrom(c),
      );
      return c.json({ result, state });
    } finally {
      lock.release();
      notifyJobUpdated();
    }
  });

  app.post("/api/faces", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      fps?: number;
      force?: boolean;
      baseVersionId?: string;
    };
    const lock = jobLock.acquire("faces", "Tracking faces offline (YuNet)");
    notifyJobUpdated();
    try {
      const result = await deps.trackFaces({
        workspaceDir,
        sampleFps: body.fps,
        force: Boolean(body.force),
        baseVersionId: body.baseVersionId,
      });
      const state = await finalizeStateMutation(
        "faces",
        requestedThreadIdFrom(c),
      );
      return c.json({ result, state });
    } finally {
      lock.release();
      notifyJobUpdated();
    }
  });

  app.post("/api/edl/ops", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      ops?: EdlOp[];
      reason?: string;
    };
    if (!Array.isArray(body.ops) || body.ops.length === 0) {
      throw new StudioHttpError(400, "ops must be a non-empty array.");
    }
    const [edl, transcript] = await Promise.all([
      readEdl(workspaceDir),
      readTranscript(workspaceDir),
    ]);
    const nextEdl = applyEdlOps(
      edl,
      transcript,
      body.ops,
      body.reason ?? "Studio EDL edit",
    );
    await writeEdl(workspaceDir, nextEdl, true);
    const state = await finalizeStateMutation(
      "edl_ops",
      requestedThreadIdFrom(c),
    );
    return c.json({ edl: nextEdl, state });
  });

  app.post("/api/edl/undo", async (c) => {
    const current = await readEdl(workspaceDir);
    const previous = await readPreviousEdlRevision(
      workspaceDir,
      current.revision,
    );
    if (!previous) {
      throw new StudioHttpError(400, "No previous EDL revision to undo.");
    }
    await writeEdl(workspaceDir, previous, false);
    const state = await finalizeStateMutation(
      "edl_undo",
      requestedThreadIdFrom(c),
    );
    return c.json({ edl: previous, state });
  });

  app.post("/api/edl/reset", async (c) => {
    const paths = workspacePaths(workspaceDir);
    if (!existsSync(paths.transcriptJson)) {
      throw new StudioHttpError(400, "Transcript not generated yet.");
    }
    const [current, transcript] = await Promise.all([
      existsSync(paths.edlJson)
        ? readEdl(workspaceDir)
        : Promise.resolve(createInitialEdl()),
      readTranscript(workspaceDir),
    ]);
    const nextEdl = applyEdlOps(
      current,
      transcript,
      [{ type: "reset", reason: "Studio reset EDL" }],
      "Studio reset EDL",
    );
    await writeEdl(workspaceDir, nextEdl, true);
    const state = await finalizeStateMutation(
      "edl_reset",
      requestedThreadIdFrom(c),
    );
    return c.json({ edl: nextEdl, state });
  });

  app.post("/api/render/rough-cut", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      baseVersionId?: string;
      label?: string;
      normalizeAudio?: boolean;
    };
    const lock = jobLock.acquire("render_rough_cut", "Rendering rough cut");
    notifyJobUpdated();
    try {
      const result = await deps.renderRoughCut({
        workspaceDir,
        baseVersionId: body.baseVersionId,
        label: body.label,
        ...(body.normalizeAudio !== undefined
          ? { renderOptionsOverride: { normalizeAudio: body.normalizeAudio } }
          : {}),
        commit: true,
        reason: body.label ?? "Studio rough-cut render",
      });
      const state = await finalizeStateMutation(
        "render_rough_cut",
        requestedThreadIdFrom(c),
      );
      return c.json({ result, state });
    } finally {
      lock.release();
      notifyJobUpdated();
    }
  });

  // --- B-Roll Sourcing, Mutations & Render ---

  app.post("/api/broll/search", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      query?: string;
      provider?: StockProviderChoice;
      kind?: "video" | "image";
      layout?: BrollLayout;
      orientation?: StockOrientation;
      aspect?: string;
      limit?: number;
    };
    if (!body.query?.trim()) {
      throw new StudioHttpError(400, "query is required.");
    }
    const result = await deps.searchStockBroll({
      query: body.query.trim(),
      workspaceDir: existsSync(workspacePaths(workspaceDir).projectJson)
        ? workspaceDir
        : undefined,
      provider: body.provider,
      kind: body.kind,
      layout: body.layout,
      orientation: body.orientation,
      aspect: body.aspect,
      limit: body.limit ?? 8,
    });
    return c.json({ result });
  });

  app.post("/api/broll/download", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      url?: string;
      fileName?: string;
    };
    if (!body.url?.trim()) {
      throw new StudioHttpError(400, "url is required.");
    }
    const result = await deps.downloadStockBroll({
      workspaceDir,
      url: body.url.trim(),
      fileName: body.fileName,
    });
    const state = await finalizeStateMutation(
      "broll_download",
      requestedThreadIdFrom(c),
    );
    return c.json({ result, state });
  });

  app.post("/api/broll/capture-web", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      url?: string;
      mode?: "video" | "image";
      durationSec?: number;
      scrollPx?: number;
      width?: number;
      height?: number;
      name?: string;
      actions?: WebCaptureAction[];
    };
    if (!body.url?.trim()) {
      throw new StudioHttpError(400, "url is required.");
    }
    const lock = jobLock.acquire("capture_web", `Capturing ${body.url.trim()}`);
    notifyJobUpdated();
    try {
      const result = await deps.captureWebBroll({
        workspaceDir,
        url: body.url.trim(),
        mode: body.mode ?? "video",
        durationSec: body.durationSec ?? 5,
        scrollPx: body.scrollPx,
        width: body.width ?? 450,
        height: body.height ?? 800,
        fileName: body.name,
        actions: body.actions,
      });
      const state = await finalizeStateMutation(
        "broll_capture_web",
        requestedThreadIdFrom(c),
      );
      return c.json({ result, state });
    } finally {
      lock.release();
      notifyJobUpdated();
    }
  });

  app.post("/api/broll/ops", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      ops?: BrollOp[];
      reason?: string;
    };
    if (!Array.isArray(body.ops) || body.ops.length === 0) {
      throw new StudioHttpError(400, "ops must be a non-empty array.");
    }
    const broll = await deps.mutateBrollPlan({
      workspaceDir,
      ops: body.ops,
      reason: body.reason ?? "Studio B-roll edit",
    });
    const state = await finalizeStateMutation(
      "broll_ops",
      requestedThreadIdFrom(c),
    );
    return c.json({ broll, state });
  });

  app.post("/api/render/broll", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      baseVersionId?: string;
      label?: string;
    };
    const lock = jobLock.acquire("render_broll", "Rendering B-roll composite");
    notifyJobUpdated();
    try {
      const result = await deps.renderBroll({
        workspaceDir,
        baseVersionId: body.baseVersionId,
        label: body.label,
        commit: true,
        reason: body.label ?? "Studio B-roll render",
      });
      const state = await finalizeStateMutation(
        "render_broll",
        requestedThreadIdFrom(c),
      );
      return c.json({ result, state });
    } finally {
      lock.release();
      notifyJobUpdated();
    }
  });

  // --- HyperFrames Authoring, Check & Render ---

  app.post("/api/hf/init", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      name?: string;
      template?: HyperframesTemplate;
      baseVersionId?: string;
      force?: boolean;
      width?: number;
      height?: number;
      durationSec?: number;
      fps?: number;
    };
    const result = await deps.initHyperframesComposition({
      workspaceDir,
      name: body.name,
      template: body.template,
      baseVersionId: body.baseVersionId,
      force: Boolean(body.force),
      width: body.width,
      height: body.height,
      durationSec: body.durationSec,
      fps: body.fps,
    });
    const state = await finalizeStateMutation(
      `hf_init:${result.compositionName}`,
      requestedThreadIdFrom(c),
    );
    return c.json({ result, state });
  });

  app.post("/api/hf/:name/sync", async (c) => {
    const name = c.req.param("name");
    const body = (await c.req.json().catch(() => ({}))) as {
      baseVersionId?: string;
    };
    const result = await deps.syncHyperframesContext({
      workspaceDir,
      name,
      baseVersionId: body.baseVersionId,
    });
    const state = await finalizeStateMutation(
      `hf_sync:${result.compositionName}`,
      requestedThreadIdFrom(c),
    );
    return c.json({ result, state });
  });

  app.get("/api/hf/:name/files", async (c) => {
    const name = sanitizeCompositionName(c.req.param("name"));
    const compDir = path.join(workspacePaths(workspaceDir).compositionsDir, name);
    if (!existsSync(compDir)) {
      throw new StudioHttpError(404, `Composition \`${name}\` not found.`);
    }
    const files = await listTextFilesRecursive(compDir, compDir);
    return c.json({ compositionName: name, files });
  });

  app.get("/api/hf/:name/file", async (c) => {
    const name = c.req.param("name");
    const relPath = c.req.query("path") ?? "";
    const result = await deps.readHyperframesFile({
      workspaceDir,
      name,
      filePath: relPath,
    });
    return c.json(result);
  });

  app.put("/api/hf/:name/file", async (c) => {
    const name = c.req.param("name");
    const body = (await c.req.json().catch(() => ({}))) as {
      path?: string;
      content?: string;
    };
    if (typeof body.path !== "string" || typeof body.content !== "string") {
      throw new StudioHttpError(400, "path and content strings are required.");
    }
    const result = await deps.writeHyperframesFile({
      workspaceDir,
      name,
      filePath: body.path,
      content: body.content,
    });
    notifyStateChanged(`hf_write:${name}/${body.path}`);
    return c.json(result);
  });

  app.post("/api/hf/:name/check", async (c) => {
    const name = c.req.param("name");
    const body = (await c.req.json().catch(() => ({}))) as {
      mode?: HyperframesRenderMode;
    };
    const lock = jobLock.acquire(
      "check_hyperframes",
      `Checking composition ${name}`,
    );
    notifyJobUpdated();
    try {
      const raw = await deps.checkHyperframesComposition({
        workspaceDir,
        name,
        mode: body.mode,
        runner: deps.hyperframesRunner,
      });
      const result = normalizeCheckDiagnostics(raw);
      return c.json({ result });
    } finally {
      lock.release();
      notifyJobUpdated();
    }
  });

  app.post("/api/hf/:name/render", async (c) => {
    const name = c.req.param("name");
    const body = (await c.req.json().catch(() => ({}))) as {
      mode?: HyperframesRenderMode;
      baseVersionId?: string;
      label?: string;
      preserveBaseAudio?: boolean;
      skipCheck?: boolean;
    };
    const lock = jobLock.acquire(
      "render_hyperframes",
      `Rendering HyperFrames (${name})`,
    );
    notifyJobUpdated();
    try {
      const result = await deps.renderHyperframesComposition({
        workspaceDir,
        name,
        mode: body.mode ?? "overlay",
        baseVersionId: body.baseVersionId,
        label: body.label,
        preserveBaseAudio: body.preserveBaseAudio,
        skipCheck: Boolean(body.skipCheck),
        commit: true,
        runner: deps.hyperframesRunner,
      });
      const state = await finalizeStateMutation(
        `hf_render:${name}`,
        requestedThreadIdFrom(c),
      );
      return c.json({ result, state });
    } finally {
      lock.release();
      notifyJobUpdated();
    }
  });

  // --- Persistent SQLite Chat Threads & Agent Chat ---

  app.get("/api/chat/threads", (c) => {
    return c.json({ threads: db.listThreads() });
  });

  app.post("/api/chat/threads", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      title?: string;
      agent?: AgentName;
      model?: string;
    };
    const thread = db.createThread({
      title: body.title,
      agent: body.agent ?? defaultAgent,
      model: body.model ?? defaultModel,
    });
    const state = await finalizeStateMutation(
      `thread_created:${thread.id}`,
      thread.id,
    );
    return c.json({
      thread,
      state,
    });
  });

  app.delete("/api/chat/threads/:id", async (c) => {
    const threadId = c.req.param("id");
    const deleted = db.deleteThread(threadId);
    if (!deleted) {
      throw new StudioHttpError(404, `Thread \`${threadId}\` not found.`);
    }
    const preferredThreadId = requestedThreadIdFrom(c);
    const preservedThread =
      preferredThreadId && preferredThreadId !== threadId
        ? db.getThread(preferredThreadId)
        : null;
    const nextThread =
      preservedThread ??
      db.getOrCreateDefaultThread(defaultAgent, defaultModel);
    const state = await finalizeStateMutation(
      `thread_deleted:${threadId}`,
      nextThread.id,
    );
    return c.json({
      deleted: true,
      state,
    });
  });

  app.post("/api/agent/chat", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      prompt?: string;
      agent?: AgentName;
      model?: string;
      threadId?: string;
      baseVersionId?: string;
      label?: string;
      noCommit?: boolean;
      attachments?: Array<string | StudioChatAttachment>;
    };
    const prompt = body.prompt?.trim();
    if (!prompt) {
      throw new StudioHttpError(400, "prompt is required.");
    }
    const agentName: AgentName = body.agent ?? defaultAgent;
    let adapter: AgentAdapter;
    try {
      adapter = deps.getAgentAdapter(agentName);
    } catch (err) {
      throw new StudioHttpError(
        400,
        err instanceof Error ? err.message : String(err),
      );
    }
    if (!adapter.isAvailable()) {
      throw new StudioHttpError(
        400,
        `Agent CLI \`${adapter.name}\` is not available on PATH.`,
      );
    }

    const thread = body.threadId
      ? db.getThread(body.threadId)
      : db.getOrCreateDefaultThread(agentName, body.model ?? defaultModel);
    if (!thread) {
      throw new StudioHttpError(404, `Chat thread \`${body.threadId}\` not found.`);
    }

    const priorMessages = db.listMessages(thread.id);
    const conversationHistory: ConversationTurn[] = priorMessages
      .filter(
        (m) =>
          m.role === "user" ||
          (m.role === "assistant" && m.status === "completed" && m.text.trim().length > 0),
      )
      .slice(-10)
      .map((m) => ({ role: m.role, text: m.text }));

    const resumeSessionId =
      thread.agent === agentName && thread.agentSessionId
        ? thread.agentSessionId
        : undefined;

    if (
      priorMessages.length === 0 &&
      (thread.title === "Main chat" || thread.title === "New chat")
    ) {
      db.updateThread(thread.id, {
        title: autoTitleFromPrompt(prompt),
        agent: agentName,
        model: body.model ?? defaultModel ?? null,
      });
    } else if (thread.agent !== agentName) {
      // Agent switched within the same thread -> reset native session id and rely on history.
      db.updateThread(thread.id, {
        agent: agentName,
        model: body.model ?? defaultModel ?? null,
        agentSessionId: null,
      });
    }

    const lock = jobLock.acquire(
      "agent_chat",
      `Running ${agentName} agent`,
      true,
    );
    notifyJobUpdated();

    const paths = workspacePaths(workspaceDir);
    const hasAttachments =
      Array.isArray(body.attachments) && body.attachments.length > 0;
    const hasProjectBefore = existsSync(paths.projectJson);
    const cachedSources = await readSourceClipsDocument(workspaceDir);
    const sources =
      cachedSources ??
      (!hasProjectBefore || hasAttachments
        ? await deps.scanWorkspaceSources(workspaceDir)
        : {
            version: 1 as const,
            updatedAt: new Date().toISOString(),
            primaryClipId: null,
            clips: [],
          });
    const allAssets = hasAttachments
      ? await listWorkspaceAssets(workspaceDir, sources)
      : [];

    // Resolve any attached media references.
    const resolvedAttachments: StudioChatAttachment[] = [];
    const attachedForAgent: AttachedMediaReference[] = [];
    if (Array.isArray(body.attachments)) {
      for (const att of body.attachments) {
        if (typeof att === "string") {
          const found = allAssets.find(
            (a) => a.relativePath === att || a.absolutePath === att,
          );
          if (found) {
            resolvedAttachments.push({
              fileName: found.fileName,
              relativePath: found.relativePath,
              absolutePath: found.absolutePath,
              kind: found.kind,
              category: found.category,
              durationMs: found.durationMs,
              width: found.width,
              height: found.height,
              url: found.url,
            });
            attachedForAgent.push({
              path: found.absolutePath,
              fileName: found.fileName,
              kind: found.kind,
              role: found.category,
              durationMs: found.durationMs,
              width: found.width,
              height: found.height,
            });
          }
        } else if (att && typeof att === "object" && att.absolutePath) {
          resolvedAttachments.push(att);
          attachedForAgent.push({
            path: att.absolutePath,
            fileName: att.fileName,
            kind: att.kind,
            role: att.category,
            durationMs: att.durationMs,
            width: att.width,
            height: att.height,
          });
        }
      }
    }

    const base = hasProjectBefore
      ? await resolveBaseVersion(workspaceDir, body.baseVersionId)
      : null;
    const beforeHeadId = base?.tree.headId;
    const beforeNextId = base?.tree.nextId ?? 0;
    const branchedFromOtherNode =
      Boolean(base) &&
      Boolean(body.baseVersionId) &&
      body.baseVersionId !== beforeHeadId;
    const workingBackup = hasProjectBefore
      ? await backupWorkingState(workspaceDir)
      : null;

    const userMsg: StudioChatMessage = {
      id: `msg-${crypto.randomUUID().slice(0, 8)}`,
      threadId: thread.id,
      role: "user",
      agent: agentName,
      model: body.model ?? defaultModel,
      ...(base ? { baseVersionId: base.node.id } : {}),
      text: prompt,
      status: "completed",
      timestamp: new Date().toISOString(),
      traces: [],
      ...(resolvedAttachments.length > 0
        ? { attachments: resolvedAttachments }
        : {}),
    };
    const assistantMsg: StudioChatMessage = {
      id: `msg-${crypto.randomUUID().slice(0, 8)}`,
      threadId: thread.id,
      role: "assistant",
      agent: agentName,
      model: body.model ?? defaultModel,
      ...(base ? { baseVersionId: base.node.id } : {}),
      text: "",
      status: "running",
      timestamp: new Date().toISOString(),
      traces: [],
    };
    db.upsertMessage(thread.id, userMsg);
    db.upsertMessage(thread.id, assistantMsg);
    broadcast({ type: "chat_updated", threadId: thread.id, message: userMsg });
    broadcast({
      type: "chat_updated",
      threadId: thread.id,
      message: assistantMsg,
    });

    try {
      if (base && branchedFromOtherNode) {
        await restoreDeclarativeStateForVersion(workspaceDir, base.node.id);
      }

      const manifest = hasProjectBefore
        ? await readProjectManifest(workspaceDir)
        : null;
      let activeVersionSummary: string | undefined;
      if (base) {
        const baseDetails = await getVersionDetails(workspaceDir, base.node.id);
        activeVersionSummary = [
          `kind=${base.node.kind}`,
          `lineage=${baseDetails.lineage.join("->")}`,
          `${formatMsAsSeconds(base.node.metadata.durationMs)}`,
          `${base.node.metadata.width}x${base.node.metadata.height}`,
          ...(base.node.label ? [`label="${base.node.label}"`] : []),
        ].join(", ");
      }

      const mcpArgs = [
        ...(options.mcpServerArgs ?? []),
        "--workspace",
        workspaceDir,
        "--prompt",
        prompt,
      ];
      if (base && body.baseVersionId) {
        mcpArgs.push("--from", base.node.id);
      }
      if (body.label) {
        mcpArgs.push("--label", body.label);
      }
      if (body.noCommit) {
        mcpArgs.push("--no-commit");
      }

      const runResult = lock.signal.aborted
        ? {
            agent: agentName,
            model: body.model ?? defaultModel ?? "default",
            traces: [],
            exitCode: 130,
            aborted: true,
            finalMessage: "Stopped.",
            stdout: "",
            stderr: "",
          }
        : await adapter.runEdit({
        workspaceDir,
        videoPath: manifest?.sourcePath ?? "",
        userPrompt: prompt,
        hasTranscript: existsSync(paths.transcriptJson),
        hasFaces: existsSync(paths.facesJson),
        ...(base ? { activeVersionId: base.node.id } : {}),
        ...(base ? { activeVideoPath: base.videoPath } : {}),
        ...(activeVersionSummary ? { activeVersionSummary } : {}),
        noCommit: Boolean(body.noCommit),
        isEmptyProject: !hasProjectBefore,
        sourceClipCount: sources.clips.length,
        ...(attachedForAgent.length > 0
          ? { attachedFiles: attachedForAgent }
          : {}),
        ...(resumeSessionId ? { resumeSessionId } : {}),
        ...(conversationHistory.length > 0 ? { conversationHistory } : {}),
        mcpServerCommand: options.mcpServerCommand ?? process.execPath,
        mcpServerArgs: mcpArgs,
        cwd: workspaceDir,
        model: body.model ?? defaultModel,
        signal: lock.signal,
        onTrace: (event) => {
          assistantMsg.traces.push(event);
          db.appendTrace(assistantMsg.id, event);
          broadcast({
            type: "agent_trace",
            threadId: thread.id,
            messageId: assistantMsg.id,
            event,
          });
          if (event.kind === "tool_end") {
            notifyStateChanged("agent_tool");
          }
        },
      });

      let committedIds: string[] = [];
      if (existsSync(paths.projectJson)) {
        const { tree: afterTree } = await ensureVersionTree(workspaceDir);
        const committedNodes = afterTree.nodes.filter((n) => {
          const num = Number(n.id.replace(/^v/, ""));
          return Number.isFinite(num) && num >= beforeNextId;
        });
        committedIds = committedNodes.map((n) => n.id);
        if (committedIds.length === 0 && branchedFromOtherNode && workingBackup) {
          await restoreWorkingStateBackup(workspaceDir, workingBackup);
        }
      }

      assistantMsg.model = runResult.model;
      assistantMsg.usage = runResult.usage;
      assistantMsg.committedVersionIds = committedIds;
      assistantMsg.status = runResult.aborted ? "stopped" : "completed";
      assistantMsg.text = runResult.aborted
        ? "Stopped."
        : runResult.finalMessage || "Completed.";

      db.upsertMessage(thread.id, assistantMsg);
      db.updateThread(thread.id, {
        agent: agentName,
        model: runResult.model,
        ...(runResult.threadId ? { agentSessionId: runResult.threadId } : {}),
      });

      broadcast({
        type: "chat_updated",
        threadId: thread.id,
        message: { ...assistantMsg },
      });
      const state = await finalizeStateMutation("agent_chat", thread.id);

      return c.json({
        message: assistantMsg,
        state,
      });
    } catch (err) {
      if (workingBackup) {
        const afterErrTree = await readVersionTree(workspaceDir);
        if (!afterErrTree || afterErrTree.nextId === beforeNextId) {
          await restoreWorkingStateBackup(workspaceDir, workingBackup);
        }
      }
      const message = err instanceof Error ? err.message : String(err);
      assistantMsg.status = "error";
      assistantMsg.error = message;
      assistantMsg.text = message;
      db.upsertMessage(thread.id, assistantMsg);
      broadcast({
        type: "chat_updated",
        threadId: thread.id,
        message: { ...assistantMsg },
      });
      throw err;
    } finally {
      lock.release();
      notifyJobUpdated();
    }
  });

  app.post("/api/agent/stop", (c) => {
    const aborted = jobLock.abortActive();
    if (!aborted) {
      return c.json({ stopped: false });
    }
    notifyJobUpdated();
    return c.json({ stopped: true, job: aborted });
  });

  const close = (): void => {
    if (watchDebounce) {
      clearTimeout(watchDebounce);
      watchDebounce = undefined;
    }
    for (const w of watchers) {
      try {
        w.close();
      } catch {
        // Ignore watcher close errors.
      }
    }
    watchers.length = 0;
    for (const closeStream of [...sseClosers]) {
      closeStream();
    }
    sseListeners.clear();
    db.close();
  };

  return { app, db, jobLock, broadcast, close };
}
