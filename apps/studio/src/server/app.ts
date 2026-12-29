import crypto from "node:crypto";
import { createReadStream, existsSync, watch, type FSWatcher } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { getMimeType, openRangeEnd } from "@hyperframes/studio-server";
import {
  getAgentAdapter,
  listSupportedAgents,
  type AgentAdapter,
  type AgentName,
} from "@veh/agents";
import {
  applyEdlOps,
  buildDraftPlaybackPlan,
  compileEdlToSegments,
  createInitialEdl,
  formatMsAsSeconds,
  getVersionChildren,
  getVersionLineage,
  HYPERFRAMES_BOUNDARY_ERROR,
  inferBrollAssetKind,
  isEdlDirtyAgainstVersion,
  readBrollDocument,
  readEdl,
  readFaceTrack,
  readPreviousEdlRevision,
  readProjectManifest,
  readRmsEnvelope,
  readTranscript,
  readVadTimeline,
  readVersionEdl,
  readVersionTree,
  sanitizeCompositionName,
  workspacePaths,
  writeEdl,
  type BrollOp,
  type EdlOp,
  type HyperframesRenderMode,
  type HyperframesTemplate,
} from "@veh/core";
import {
  analyzeVideo,
  backupWorkingState,
  checkHyperframesComposition,
  checkoutVersion,
  deleteVersion,
  ensureVersionTree,
  getVersionAlignedTranscript,
  getVersionDetails,
  initHyperframesComposition,
  labelVersion,
  mutateBrollPlan,
  readHyperframesFile,
  renderBroll,
  renderHyperframesComposition,
  renderRoughCut,
  resolveBaseVersion,
  resolveVersionVideoPath,
  restoreDeclarativeStateForVersion,
  restoreWorkingStateBackup,
  syncHyperframesContext,
  trackFaces,
  writeHyperframesFile,
  type HyperframesRunner,
} from "@veh/media";
import { Hono } from "hono";
import type {
  StudioAssetItem,
  StudioChatMessage,
  StudioCheckDiagnostic,
  StudioCheckResult,
  StudioCompositionSummary,
  StudioSseEvent,
  StudioVersionTreeNodeInfo,
  StudioWorkspaceState,
} from "../shared/types.js";
import {
  assertSameOriginMutation,
  StudioHttpError,
  WorkspaceJobLock,
} from "./security.js";

export interface VehStudioDeps {
  analyzeVideo: typeof analyzeVideo;
  trackFaces: typeof trackFaces;
  renderRoughCut: typeof renderRoughCut;
  mutateBrollPlan: typeof mutateBrollPlan;
  renderBroll: typeof renderBroll;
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

export interface CreateVehStudioAppOptions {
  workspaceDir: string;
  port: number;
  defaultAgent?: AgentName;
  defaultModel?: string;
  mcpServerCommand?: string;
  mcpServerArgs?: string[];
  watchFiles?: boolean;
  deps?: Partial<VehStudioDeps>;
}

export interface VehStudioInstance {
  app: Hono;
  jobLock: WorkspaceJobLock;
  broadcast: (event: StudioSseEvent) => void;
  close: () => void;
}

function isSubPath(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(parentDir, candidatePath);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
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
): Promise<StudioAssetItem[]> {
  const paths = workspacePaths(workspaceDir);
  const categories = [
    ["stock", paths.stockAssetsDir],
    ["web", paths.webAssetsDir],
    ["generated", paths.generatedAssetsDir],
  ] as const;

  const items: StudioAssetItem[] = [];
  for (const [category, dirPath] of categories) {
    if (!existsSync(dirPath)) {
      continue;
    }
    const names = (await readdir(dirPath)).sort();
    for (const fileName of names) {
      if (fileName.startsWith(".")) {
        continue;
      }
      const absPath = path.join(dirPath, fileName);
      const st = await stat(absPath).catch(() => null);
      if (!st || !st.isFile()) {
        continue;
      }
      const rel = `${category}/${fileName}`;
      items.push({
        category,
        fileName,
        relativePath: rel,
        absolutePath: absPath,
        kind: inferBrollAssetKind(absPath),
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
    message.includes("not found") ||
    message.includes("does not exist")
  ) {
    return { status: 404, message };
  }
  if (
    message.includes("Cannot delete") ||
    message.includes("Overlapping") ||
    message.includes("Cannot render") ||
    message.includes("already exists") ||
    message.includes("Invalid") ||
    message.includes("Refusing to overwrite") ||
    message.includes("is missing")
  ) {
    return { status: 400, message };
  }
  return { status: 500, message };
}

export function createVehStudioApp(
  options: CreateVehStudioAppOptions,
): VehStudioInstance {
  const workspaceDir = path.resolve(options.workspaceDir);
  const defaultAgent: AgentName = options.defaultAgent ?? "codex";
  const defaultModel = options.defaultModel;
  const port = options.port;

  const deps: VehStudioDeps = {
    analyzeVideo,
    trackFaces,
    renderRoughCut,
    mutateBrollPlan,
    renderBroll,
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

  const jobLock = new WorkspaceJobLock();
  const chatMessages: StudioChatMessage[] = [];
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
    const scheduleWatchBroadcast = (fileName?: string | null) => {
      if (fileName && fileName.startsWith(".cache")) {
        return;
      }
      if (watchDebounce) {
        clearTimeout(watchDebounce);
      }
      watchDebounce = setTimeout(() => {
        notifyStateChanged(`fs:${fileName ?? "workspace"}`);
      }, 200);
      watchDebounce.unref();
    };
    try {
      watchers.push(
        watch(workspaceDir, { persistent: false }, (_eventType, fileName) => {
          scheduleWatchBroadcast(fileName);
        }),
      );
    } catch {
      // Non-fatal if fs.watch is unavailable on a filesystem.
    }
  }

  async function buildWorkspaceState(): Promise<StudioWorkspaceState> {
    const manifest = await readProjectManifest(workspaceDir);
    const { tree } = await ensureVersionTree(workspaceDir);
    const paths = workspacePaths(workspaceDir);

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

    const [transcript, edl, rms, vad, committedEdl, broll, faces, assets, compositions] =
      await Promise.all([
        hasTranscript ? readTranscript(workspaceDir) : Promise.resolve(null),
        hasEdl ? readEdl(workspaceDir) : Promise.resolve(null),
        hasRms ? readRmsEnvelope(workspaceDir) : Promise.resolve(null),
        readVadTimeline(workspaceDir),
        readVersionEdl(workspaceDir, activeVersion.id).then((v) => v ?? null),
        readBrollDocument(workspaceDir).then((v) => v ?? null),
        readFaceTrack(workspaceDir).then((v) => v ?? null),
        listWorkspaceAssets(workspaceDir),
        listWorkspaceCompositions(workspaceDir),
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

    const agents = deps.listSupportedAgents().map((name) => {
      try {
        const adapter = deps.getAgentAdapter(name);
        return { name, available: adapter.isAvailable() };
      } catch {
        return { name, available: false };
      }
    });

    return {
      workspaceDir,
      manifest,
      versions: tree,
      versionNodes,
      activeVersion,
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
      chatMessages: chatMessages.map((m) => ({ ...m, traces: [...m.traces] })),
      updatedAt: new Date().toISOString(),
    };
  }

  const app = new Hono();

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
    const state = await buildWorkspaceState();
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

  // --- Media & Preview Serving ---

  app.get("/api/media/video/:versionId", async (c) => {
    const versionId = c.req.param("versionId");
    const { tree } = await ensureVersionTree(workspaceDir);
    const node = tree.nodes.find((n) => n.id === versionId);
    if (!node) {
      throw new StudioHttpError(404, `Unknown version id: \`${versionId}\`.`);
    }
    const videoPath = resolveVersionVideoPath(workspaceDir, node);
    return streamFileWithRange(videoPath, c.req.header("range"));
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

    // Verify realpath stays inside composition dir OR (for read-only media/ links)
    // inside the workspace or the project's sourcePath.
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
      if (
        !isSubPath(realWs, realTarget) &&
        realTarget !== realSource
      ) {
        throw new StudioHttpError(403, HYPERFRAMES_BOUNDARY_ERROR);
      }
    }

    return streamFileWithRange(realTarget, c.req.header("range"));
  });

  // --- Version Tree Mutations ---

  app.post("/api/versions/:id/checkout", async (c) => {
    const versionId = c.req.param("id");
    const result = await deps.checkoutVersion(workspaceDir, versionId);
    notifyStateChanged(`checkout:${versionId}`);
    return c.json({ result, state: await buildWorkspaceState() });
  });

  app.patch("/api/versions/:id/label", async (c) => {
    const versionId = c.req.param("id");
    const body = (await c.req.json().catch(() => ({}))) as { label?: string };
    const result = await deps.labelVersion(
      workspaceDir,
      versionId,
      body.label ?? "",
    );
    notifyStateChanged(`label:${versionId}`);
    return c.json({ result, state: await buildWorkspaceState() });
  });

  app.delete("/api/versions/:id", async (c) => {
    const versionId = c.req.param("id");
    const result = await deps.deleteVersion(workspaceDir, versionId);
    notifyStateChanged(`delete:${versionId}`);
    return c.json({ result, state: await buildWorkspaceState() });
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
      notifyStateChanged("analyze");
      return c.json({ result, state: await buildWorkspaceState() });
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
      notifyStateChanged("faces");
      return c.json({ result, state: await buildWorkspaceState() });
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
    notifyStateChanged("edl_ops");
    return c.json({ edl: nextEdl, state: await buildWorkspaceState() });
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
    notifyStateChanged("edl_undo");
    return c.json({ edl: previous, state: await buildWorkspaceState() });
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
    notifyStateChanged("edl_reset");
    return c.json({ edl: nextEdl, state: await buildWorkspaceState() });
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
      notifyStateChanged("render_rough_cut");
      return c.json({ result, state: await buildWorkspaceState() });
    } finally {
      lock.release();
      notifyJobUpdated();
    }
  });

  // --- B-Roll Mutations & Render ---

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
    notifyStateChanged("broll_ops");
    return c.json({ broll, state: await buildWorkspaceState() });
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
      notifyStateChanged("render_broll");
      return c.json({ result, state: await buildWorkspaceState() });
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
    notifyStateChanged(`hf_init:${result.compositionName}`);
    return c.json({ result, state: await buildWorkspaceState() });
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
    notifyStateChanged(`hf_sync:${result.compositionName}`);
    return c.json({ result, state: await buildWorkspaceState() });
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
      notifyStateChanged(`hf_render:${name}`);
      return c.json({ result, state: await buildWorkspaceState() });
    } finally {
      lock.release();
      notifyJobUpdated();
    }
  });

  // --- Agent Chat ---

  app.post("/api/agent/chat", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      prompt?: string;
      agent?: AgentName;
      model?: string;
      baseVersionId?: string;
      label?: string;
      noCommit?: boolean;
    };
    const prompt = body.prompt?.trim();
    if (!prompt) {
      throw new StudioHttpError(400, "prompt is required.");
    }
    const agentName: AgentName = body.agent ?? defaultAgent;
    const adapter = deps.getAgentAdapter(agentName);
    if (!adapter.isAvailable()) {
      throw new StudioHttpError(
        400,
        `Agent CLI \`${adapter.name}\` is not available on PATH.`,
      );
    }

    const lock = jobLock.acquire(
      "agent_chat",
      `Running ${agentName} agent`,
      true,
    );
    notifyJobUpdated();

    const base = await resolveBaseVersion(workspaceDir, body.baseVersionId);
    const beforeHeadId = base.tree.headId;
    const beforeNextId = base.tree.nextId;
    const branchedFromOtherNode =
      Boolean(body.baseVersionId) && body.baseVersionId !== beforeHeadId;
    const workingBackup = await backupWorkingState(workspaceDir);

    const userMsg: StudioChatMessage = {
      id: `msg-${crypto.randomUUID().slice(0, 8)}`,
      role: "user",
      agent: agentName,
      model: body.model ?? defaultModel,
      baseVersionId: base.node.id,
      text: prompt,
      status: "completed",
      timestamp: new Date().toISOString(),
      traces: [],
    };
    const assistantMsg: StudioChatMessage = {
      id: `msg-${crypto.randomUUID().slice(0, 8)}`,
      role: "assistant",
      agent: agentName,
      model: body.model ?? defaultModel,
      baseVersionId: base.node.id,
      text: "",
      status: "running",
      timestamp: new Date().toISOString(),
      traces: [],
    };
    chatMessages.push(userMsg, assistantMsg);
    broadcast({ type: "chat_updated", message: userMsg });
    broadcast({ type: "chat_updated", message: assistantMsg });

    try {
      if (branchedFromOtherNode) {
        await restoreDeclarativeStateForVersion(workspaceDir, base.node.id);
      }

      const manifest = await readProjectManifest(workspaceDir);
      const paths = workspacePaths(workspaceDir);
      const baseDetails = await getVersionDetails(workspaceDir, base.node.id);
      const activeVersionSummary = [
        `kind=${base.node.kind}`,
        `lineage=${baseDetails.lineage.join("->")}`,
        `${formatMsAsSeconds(base.node.metadata.durationMs)}`,
        `${base.node.metadata.width}x${base.node.metadata.height}`,
        ...(base.node.label ? [`label="${base.node.label}"`] : []),
      ].join(", ");

      const mcpArgs = [
        ...(options.mcpServerArgs ?? []),
        "--workspace",
        workspaceDir,
        "--prompt",
        prompt,
      ];
      if (body.baseVersionId) {
        mcpArgs.push("--from", base.node.id);
      }
      if (body.label) {
        mcpArgs.push("--label", body.label);
      }
      if (body.noCommit) {
        mcpArgs.push("--no-commit");
      }

      const runResult = await adapter.runEdit({
        workspaceDir,
        videoPath: manifest.sourcePath,
        userPrompt: prompt,
        hasTranscript: existsSync(paths.transcriptJson),
        hasFaces: existsSync(paths.facesJson),
        activeVersionId: base.node.id,
        activeVideoPath: base.videoPath,
        activeVersionSummary,
        noCommit: Boolean(body.noCommit),
        mcpServerCommand: options.mcpServerCommand ?? process.execPath,
        mcpServerArgs: mcpArgs,
        cwd: workspaceDir,
        model: body.model ?? defaultModel,
        signal: lock.signal,
        onTrace: (event) => {
          assistantMsg.traces.push(event);
          broadcast({
            type: "agent_trace",
            messageId: assistantMsg.id,
            event,
          });
          if (event.kind === "tool_end") {
            notifyStateChanged("agent_tool");
          }
        },
      });

      const { tree: afterTree } = await ensureVersionTree(workspaceDir);
      const committedNodes = afterTree.nodes.filter((n) => {
        const num = Number(n.id.replace(/^v/, ""));
        return Number.isFinite(num) && num >= beforeNextId;
      });

      if (committedNodes.length === 0 && branchedFromOtherNode) {
        await restoreWorkingStateBackup(workspaceDir, workingBackup);
      }

      assistantMsg.model = runResult.model;
      assistantMsg.usage = runResult.usage;
      assistantMsg.committedVersionIds = committedNodes.map((n) => n.id);
      assistantMsg.status = runResult.aborted ? "stopped" : "completed";
      assistantMsg.text = runResult.aborted
        ? "Stopped."
        : runResult.finalMessage || "Completed.";

      broadcast({ type: "chat_updated", message: { ...assistantMsg } });
      notifyStateChanged("agent_chat");

      return c.json({
        message: assistantMsg,
        state: await buildWorkspaceState(),
      });
    } catch (err) {
      const afterErrTree = await readVersionTree(workspaceDir);
      if (!afterErrTree || afterErrTree.nextId === beforeNextId) {
        await restoreWorkingStateBackup(workspaceDir, workingBackup);
      }
      const message = err instanceof Error ? err.message : String(err);
      assistantMsg.status = "error";
      assistantMsg.error = message;
      assistantMsg.text = message;
      broadcast({ type: "chat_updated", message: { ...assistantMsg } });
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
  };

  return { app, jobLock, broadcast, close };
}
