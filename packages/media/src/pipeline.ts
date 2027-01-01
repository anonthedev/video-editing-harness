import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import {
  buildTranscriptDocument,
  compileEdlToSegments,
  computeRmsEnvelope,
  computeWorkingDimensions,
  createInitialEdl,
  DEFAULT_WORKING_MAX_SHORT_EDGE,
  EdlDocumentSchema,
  ensureWorkspaceLayout,
  estimateOutputDurationMs,
  readEdl,
  readProjectManifest,
  readRmsEnvelope,
  readTranscript,
  readVadTimeline,
  resolveWorkspaceDir,
  ROOT_VERSION_ID,
  versionPaths,
  workspacePaths,
  writeEdl,
  writeProjectManifest,
  writeRmsEnvelope,
  writeTranscript,
  writeVadTimeline,
  type EdlDocument,
  type MediaMetadata,
  type PlannedSegment,
  type ProjectManifest,
  type RenderOptions,
  type RmsEnvelope,
  type TranscriptDocument,
  type VadTimeline,
} from "@shilp/core";
import { resolveDeepgramApiKey, SHILP_REPO_ROOT_DIR } from "./env.js";
import {
  extractAsrAudioFlac,
  extractMonoPcm16,
  probeMedia,
  probeVideoMetadata,
  renderSegmentsWithFfmpeg,
} from "./ffmpeg.js";
import { assertSafeWorkspaceOutputPath } from "./ffmpeg-tools.js";
import { DeepgramTranscriber, type Transcriber } from "./transcribe.js";
import { SileroVadAnalyzer, type VadAnalyzer } from "./vad.js";
import {
  commitRenderedVersion,
  createStagingOutputPath,
  ensureVersionTree,
  resolveBaseVersion,
  shouldCommitRender,
} from "./versions.js";

export interface EnsureProjectWorkspaceOptions {
  videoPath: string;
  workspaceDir?: string;
  requireAudio?: boolean;
}

export interface EnsureProjectWorkspaceResult {
  workspaceDir: string;
  manifest: ProjectManifest;
  hasTranscript: boolean;
  hasFaces: boolean;
}

/**
 * Lazily initializes `<workspace>/project.json` via local ffprobe without
 * invoking ASR transcription or face detection, allowing pure visual/ffmpeg
 * edits to run completely offline.
 */
export async function ensureProjectWorkspace(
  options: EnsureProjectWorkspaceOptions,
): Promise<EnsureProjectWorkspaceResult> {
  const absVideo = path.resolve(options.videoPath);
  if (!existsSync(absVideo)) {
    throw new Error(`Input video not found: ${absVideo}`);
  }

  const workspaceDir = resolveWorkspaceDir(absVideo, options.workspaceDir);
  const paths = await ensureWorkspaceLayout(workspaceDir);

  let manifest: ProjectManifest;
  if (existsSync(paths.projectJson)) {
    manifest = await readProjectManifest(workspaceDir);
  } else {
    const metadata = await probeVideoMetadata(absVideo, {
      requireAudio: options.requireAudio ?? false,
    });
    const now = new Date().toISOString();
    manifest = {
      version: 1,
      createdAt: now,
      updatedAt: now,
      sourcePath: absVideo,
      workspaceDir,
      metadata,
    };
    await writeProjectManifest(workspaceDir, manifest);
  }

  await ensureVersionTree(workspaceDir);

  return {
    workspaceDir,
    manifest,
    hasTranscript:
      existsSync(paths.transcriptJson) &&
      existsSync(paths.rmsJson) &&
      existsSync(paths.edlJson),
    hasFaces: existsSync(paths.facesJson),
  };
}

export interface AnalyzeVideoOptions {
  videoPath: string;
  workspaceDir?: string;
  transcriber?: Transcriber;
  vadAnalyzer?: VadAnalyzer;
  force?: boolean;
}

export interface AnalyzeVideoResult {
  workspaceDir: string;
  manifest: ProjectManifest;
  transcript: TranscriptDocument;
  rms: RmsEnvelope;
  vad?: VadTimeline;
  edl: EdlDocument;
  reusedExistingTranscript: boolean;
}

export async function analyzeVideo(
  options: AnalyzeVideoOptions,
): Promise<AnalyzeVideoResult> {
  const absVideo = path.resolve(options.videoPath);
  if (!existsSync(absVideo)) {
    throw new Error(`Input video not found: ${absVideo}`);
  }

  const workspaceDir = resolveWorkspaceDir(absVideo, options.workspaceDir);
  const paths = workspacePaths(workspaceDir);

  if (
    !options.force &&
    existsSync(paths.projectJson) &&
    existsSync(paths.transcriptJson) &&
    existsSync(paths.rmsJson) &&
    existsSync(paths.edlJson)
  ) {
    const [manifest, transcript, rms, vad, edl] = await Promise.all([
      readProjectManifest(workspaceDir),
      readTranscript(workspaceDir),
      readRmsEnvelope(workspaceDir),
      readVadTimeline(workspaceDir),
      readEdl(workspaceDir),
    ]);
    await ensureVersionTree(workspaceDir);
    return {
      workspaceDir,
      manifest,
      transcript,
      rms,
      ...(vad ? { vad } : {}),
      edl,
      reusedExistingTranscript: true,
    };
  }

  // Validate Deepgram API key up front before any heavy media work when using the default transcriber.
  const transcriber =
    options.transcriber ??
    new DeepgramTranscriber({
      apiKey: resolveDeepgramApiKey([
        process.cwd(),
        path.dirname(absVideo),
        SHILP_REPO_ROOT_DIR,
      ]),
    });
  const vadAnalyzer = options.vadAnalyzer ?? new SileroVadAnalyzer();

  const metadata: MediaMetadata = await probeMedia(absVideo);
  await ensureWorkspaceLayout(workspaceDir);

  const sampleRate = 16000;
  const pcmBuffer = await extractMonoPcm16(absVideo, sampleRate);
  const rms = computeRmsEnvelope(pcmBuffer, sampleRate);
  const vad = await vadAnalyzer.analyze(pcmBuffer, sampleRate);

  const asrAudioPath = path.join(paths.cacheDir, "asr-input.flac");
  await extractAsrAudioFlac(absVideo, asrAudioPath, sampleRate);

  // Transcribe before overwriting any existing transcript/EDL so failures leave prior state intact.
  const asrResult = await transcriber.transcribe(asrAudioPath, "audio/flac");

  const transcript = buildTranscriptDocument({
    provider: asrResult.provider,
    model: asrResult.model,
    language: asrResult.language,
    durationMs: metadata.durationMs,
    rawWords: asrResult.words,
    rms,
    vad,
  });

  const now = new Date().toISOString();
  const manifest: ProjectManifest = {
    version: 1,
    createdAt: now,
    updatedAt: now,
    sourcePath: absVideo,
    workspaceDir,
    metadata,
  };

  const edl = createInitialEdl();

  await Promise.all([
    writeProjectManifest(workspaceDir, manifest),
    writeRmsEnvelope(workspaceDir, rms),
    writeVadTimeline(workspaceDir, vad),
    writeTranscript(workspaceDir, transcript),
    writeEdl(workspaceDir, edl, true),
  ]);
  await ensureVersionTree(workspaceDir);

  return {
    workspaceDir,
    manifest,
    transcript,
    rms,
    vad,
    edl,
    reusedExistingTranscript: false,
  };
}

export interface RenderRoughCutOptions {
  workspaceDir: string;
  outputPath?: string;
  renderOptionsOverride?: Partial<RenderOptions>;
  /**
   * Output resolution policy for >1080p sources (e.g. 4K phone videos):
   * - `"working"` (default): caps short edge to 1080p (e.g. 2160x3840 -> 1080x1920)
   *   for crisp Full HD delivery and 4x faster/lighter downstream editing.
   * - `"source"`: preserves native source resolution (e.g. full 4K).
   */
  quality?: "working" | "source";
  baseVersionId?: string;
  commit?: boolean;
  label?: string;
  reason?: string;
  prompt?: string;
  useBaseEdlSnapshot?: boolean;
  allowedOutputPaths?: string[];
}

export interface RenderRoughCutResult {
  workspaceDir: string;
  outputPath: string;
  sourceDurationMs: number;
  outputDurationMs: number;
  estimatedOutputDurationMs: number;
  savedMs: number;
  savedPercent: number;
  segmentCount: number;
  cutCount: number;
  segments: PlannedSegment[];
  versionId?: string;
  parentId?: string;
  currentOutputPath?: string;
  exportedOutputPath?: string;
}

export async function renderRoughCut(
  options: RenderRoughCutOptions,
): Promise<RenderRoughCutResult> {
  const workspaceDir = path.resolve(options.workspaceDir);
  const paths = await ensureWorkspaceLayout(workspaceDir);

  const base = await resolveBaseVersion(workspaceDir, options.baseVersionId);

  const [manifest, transcript, rms, vad] = await Promise.all([
    readProjectManifest(workspaceDir),
    readTranscript(workspaceDir),
    readRmsEnvelope(workspaceDir),
    readVadTimeline(workspaceDir),
  ]);

  let edl: EdlDocument;
  if (
    options.useBaseEdlSnapshot &&
    options.baseVersionId &&
    options.baseVersionId !== base.tree.headId
  ) {
    if (options.baseVersionId === ROOT_VERSION_ID) {
      edl = createInitialEdl();
    } else {
      const vp = versionPaths(workspaceDir, options.baseVersionId);
      if (existsSync(vp.edlJson)) {
        edl = EdlDocumentSchema.parse(
          JSON.parse(await readFile(vp.edlJson, "utf8")),
        );
      } else {
        edl = await readEdl(workspaceDir);
      }
    }
  } else {
    edl = await readEdl(workspaceDir);
  }

  const effectiveOptions: RenderOptions = {
    ...edl.renderOptions,
    ...options.renderOptionsOverride,
  };
  const effectiveEdl: EdlDocument = {
    ...edl,
    renderOptions: effectiveOptions,
  };

  const segments = compileEdlToSegments(effectiveEdl, transcript, rms, vad);
  const estimatedOutputDurationMs = estimateOutputDurationMs(
    segments,
    effectiveOptions.crossfadeMs,
  );

  const willCommit = shouldCommitRender(workspaceDir, {
    commit: options.commit,
    outputPath: options.outputPath,
    defaultCommit: true,
  });

  const validatedExplicitOut = options.outputPath
    ? await assertSafeWorkspaceOutputPath({
        workspaceDir,
        outputPath: options.outputPath,
        inputPaths: [manifest.sourcePath],
        allowedOutputPaths: options.allowedOutputPaths,
      })
    : undefined;

  const filterScriptPath = path.join(paths.cacheDir, "render.filtergraph.txt");

  // Re-probe source dimensions if needed so rotated vertical 4K footage gets
  // accurate portrait display dimensions when computing the 1080p working cap.
  const sourceMeta = existsSync(manifest.sourcePath)
    ? await probeMedia(manifest.sourcePath).catch(() => manifest.metadata)
    : manifest.metadata;
  const maxShortEdge =
    options.quality === "source" ? 0 : DEFAULT_WORKING_MAX_SHORT_EDGE;
  const workingDims = computeWorkingDimensions(
    sourceMeta.width,
    sourceMeta.height,
    maxShortEdge,
  );
  const scaleTo = workingDims.scaled
    ? { width: workingDims.width, height: workingDims.height }
    : null;

  if (willCommit) {
    const stagedPath = createStagingOutputPath(workspaceDir, "rough-cut");
    try {
      await renderSegmentsWithFfmpeg({
        sourcePath: manifest.sourcePath,
        outputPath: stagedPath,
        filterScriptPath,
        segments,
        sourceDurationMs: sourceMeta.durationMs,
        options: effectiveOptions,
        targetFps: Math.round(sourceMeta.fps || 30),
        scaleTo,
      });

      const latestReason =
        options.reason ??
        [...effectiveEdl.history].reverse().find((h) => h.reason)?.reason ??
        "Rough cut render";

      const committed = await commitRenderedVersion({
        workspaceDir,
        parentId: base.node.id,
        kind: "rough_cut",
        stagedVideoPath: stagedPath,
        exportOutputPath: validatedExplicitOut,
        label: options.label,
        reason: latestReason,
        prompt: options.prompt,
        segments,
        edlSnapshot: effectiveEdl,
      });

      const outMeta = await probeMedia(committed.videoPath);
      const savedMs = Math.max(
        0,
        manifest.metadata.durationMs - outMeta.durationMs,
      );
      const savedPercent =
        manifest.metadata.durationMs > 0
          ? Math.round((savedMs / manifest.metadata.durationMs) * 1000) / 10
          : 0;

      return {
        workspaceDir,
        outputPath: committed.videoPath,
        sourceDurationMs: manifest.metadata.durationMs,
        outputDurationMs: outMeta.durationMs,
        estimatedOutputDurationMs,
        savedMs,
        savedPercent,
        segmentCount: segments.length,
        cutCount: Math.max(0, segments.length - 1),
        segments,
        versionId: committed.node.id,
        parentId: base.node.id,
        currentOutputPath: committed.currentOutputPath,
        ...(committed.exportedOutputPath
          ? { exportedOutputPath: committed.exportedOutputPath }
          : {}),
      };
    } catch (err) {
      await rm(stagedPath, { force: true }).catch(() => {});
      throw err;
    }
  }

  const outputPath =
    validatedExplicitOut ??
    (await assertSafeWorkspaceOutputPath({
      workspaceDir,
      outputPath: paths.defaultOutputMp4,
      inputPaths: [manifest.sourcePath],
      allowedOutputPaths: options.allowedOutputPaths,
    }));

  await renderSegmentsWithFfmpeg({
    sourcePath: manifest.sourcePath,
    outputPath,
    filterScriptPath,
    segments,
    sourceDurationMs: sourceMeta.durationMs,
    options: effectiveOptions,
    targetFps: Math.round(sourceMeta.fps || 30),
    scaleTo,
  });

  const outMeta = await probeMedia(outputPath);
  const savedMs = Math.max(0, manifest.metadata.durationMs - outMeta.durationMs);
  const savedPercent =
    manifest.metadata.durationMs > 0
      ? Math.round((savedMs / manifest.metadata.durationMs) * 1000) / 10
      : 0;

  return {
    workspaceDir,
    outputPath,
    sourceDurationMs: manifest.metadata.durationMs,
    outputDurationMs: outMeta.durationMs,
    estimatedOutputDurationMs,
    savedMs,
    savedPercent,
    segmentCount: segments.length,
    cutCount: Math.max(0, segments.length - 1),
    segments,
  };
}
