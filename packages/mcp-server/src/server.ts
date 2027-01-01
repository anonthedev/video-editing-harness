import { readFile } from "node:fs/promises";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  applyEdlOps,
  AudioEnhancePresetSchema,
  AudioEnhanceProviderSchema,
  AudioSfxCueSchema,
  BrollAssetKindSchema,
  BrollLayoutSchema,
  BrollOpSchema,
  buildVersionTreeHierarchy,
  EdlOpSchema,
  ExportFitModeSchema,
  ExportPlatformPresetSchema,
  ExportQualitySchema,
  formatCompactTranscript,
  formatVersionTree,
  FramingModeSchema,
  HyperframesRenderModeSchema,
  HyperframesTemplateSchema,
  readEdl,
  readRmsEnvelope,
  readTranscript,
  readVadTimeline,
  SourceClipRoleSchema,
  summarizeEdl,
  VideoEncoderKindSchema,
  WebCaptureActionsSchema,
  writeEdl,
  type BrollOp,
  type EdlOp,
} from "@shilp/core";
import {
  addSourceClip,
  analyzeVideo,
  assembleClips,
  checkHyperframesComposition,
  defaultHyperframesRunner,
  defaultPlaywrightAssetRenderer,
  defaultStockMediaClient,
  enhanceAudio,
  ensureVersionTree,
  exportSubtitles,
  exportVideo,
  extractThumbnail,
  getBrollPlan,
  getVersionAlignedTranscript,
  getVersionDetails,
  initHyperframesComposition,
  mutateBrollPlan,
  readHyperframesFile,
  readWebCapturePreview,
  reframeVideo,
  renderBroll,
  renderContactSheet,
  renderHyperframesComposition,
  renderRoughCut,
  runGuardedFfmpeg,
  runGuardedFfprobe,
  scanWorkspaceSources,
  syncHyperframesContext,
  trackFaces,
  writeHyperframesFile,
  type FaceDetector,
  type HyperframesRunner,
  type PlaywrightAssetRenderer,
  type StockMediaClient,
  type Transcriber,
} from "@shilp/media";

export interface ShilpMcpDependencies {
  transcriber?: Transcriber;
  faceDetector?: FaceDetector;
  stockClient?: StockMediaClient;
  defaultWorkspaceDir?: string;
  playwrightRenderer?: PlaywrightAssetRenderer;
  hyperframesRunner?: HyperframesRunner;
  allowedOutputPaths?: string[];
  defaultCommit?: boolean;
  baseVersionId?: string;
  defaultLabel?: string;
  defaultPrompt?: string;
}

export function createShilpMcpServer(deps: ShilpMcpDependencies = {}): McpServer {
  const server = new McpServer({
    name: "shilp",
    version: "0.0.1",
  });

  // Initial --from base applies until the first committed render advances head.
  let pendingBaseVersionId = deps.baseVersionId;

  const resolveCommitFlag = (
    requested: boolean | undefined,
    fallback: boolean,
  ): boolean => {
    if (deps.defaultCommit === false) {
      return false;
    }
    return requested ?? fallback;
  };

  server.tool(
    "analyze_video",
    "Analyze a solo talking-head video: probe metadata, compute 10ms RMS energy, transcribe words with fillers preserved, flag breaths and pauses, and initialize a keep-all EDL.",
    {
      videoPath: z.string().min(1).describe("Path to the source video file."),
      workspaceDir: z
        .string()
        .optional()
        .describe("Optional workspace directory override."),
      force: z
        .boolean()
        .optional()
        .describe("Re-run transcription even if workspace files already exist."),
    },
    async ({ videoPath, workspaceDir, force }) => {
      const result = await analyzeVideo({
        videoPath,
        workspaceDir,
        force,
        transcriber: deps.transcriber,
      });

      const payload = {
        workspaceDir: result.workspaceDir,
        reusedExistingTranscript: result.reusedExistingTranscript,
        durationMs: result.manifest.metadata.durationMs,
        wordCount: result.transcript.words.length,
        fillerCount: result.transcript.words.filter((w) => w.isFiller).length,
        breathCount: result.transcript.gaps.filter((g) => g.kind === "breath")
          .length,
        longPauseCount: result.transcript.gaps.filter(
          (g) => g.kind === "silence",
        ).length,
      };

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(payload, null, 2),
          },
        ],
      };
    },
  );

  server.tool(
    "get_transcript",
    "Return the compact word-indexed transcript with word ids, filler tags, flagged breath and pause gaps, and current dropped state. Automatically projects timestamps onto the active version's post-cut timeline when a rough cut is in its lineage.",
    {
      workspaceDir: z
        .string()
        .min(1)
        .describe("Path to the .shilp workspace directory."),
      versionId: z
        .string()
        .min(1)
        .optional()
        .describe("Optional version id to align transcript timestamps to (defaults to active head)."),
    },
    async ({ workspaceDir, versionId }) => {
      const [aligned, edl] = await Promise.all([
        getVersionAlignedTranscript(
          workspaceDir,
          versionId ?? pendingBaseVersionId,
        ),
        readEdl(workspaceDir).catch(() => undefined),
      ]);

      const activeTranscript = aligned.transcript;
      const compact = formatCompactTranscript(
        activeTranscript,
        aligned.isProjected ? undefined : edl,
      );
      const headerNote = aligned.isProjected
        ? `[Aligned to version ${aligned.versionId} post-cut timeline]\n`
        : !aligned.transcriptAligned
          ? `[WARNING: Version ${aligned.versionId} altered duration via custom FFmpeg; source timestamps may not align]\n`
          : "";

      const summary = {
        workspaceDir,
        versionId: aligned.versionId,
        transcriptAligned: aligned.transcriptAligned,
        isProjected: aligned.isProjected,
        durationMs: activeTranscript.durationMs,
        sourceDurationMs: aligned.sourceTranscript.durationMs,
        wordCount: activeTranscript.words.length,
        droppedWordCount: edl?.droppedWordIds.length ?? 0,
        fillers: activeTranscript.words
          .filter((w) => w.isFiller)
          .map((w) => ({ id: w.id, text: w.text, startMs: w.startMs, endMs: w.endMs })),
        gaps: activeTranscript.gaps,
      };

      return {
        content: [
          {
            type: "text",
            text: `${headerNote}${compact}\n\n---\n${JSON.stringify(summary, null, 2)}`,
          },
        ],
      };
    },
  );

  server.tool(
    "get_edl",
    "Return the current edit decision list (EDL), planned cut segments, duration statistics, and active render options.",
    {
      workspaceDir: z
        .string()
        .min(1)
        .describe("Path to the .shilp workspace directory."),
    },
    async ({ workspaceDir }) => {
      const [edl, transcript, rms, vad] = await Promise.all([
        readEdl(workspaceDir),
        readTranscript(workspaceDir),
        readRmsEnvelope(workspaceDir),
        readVadTimeline(workspaceDir),
      ]);
      const summary = summarizeEdl(edl, transcript, rms, vad);

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ edl, summary }, null, 2),
          },
        ],
      };
    },
  );

  server.tool(
    "apply_edl_ops",
    "Apply structured editing operations (drop_words, keep_words, drop_fillers, trim_pauses, set_pause_after, set_render_options, reset) to the workspace EDL and save a revision snapshot.",
    {
      workspaceDir: z
        .string()
        .min(1)
        .describe("Path to the .shilp workspace directory."),
      ops: z
        .array(EdlOpSchema)
        .min(1)
        .describe("Ordered list of EDL operations to apply."),
      reason: z
        .string()
        .optional()
        .describe("Short editorial explanation recorded in revision history."),
    },
    async ({ workspaceDir, ops, reason }) => {
      const [edl, transcript, rms, vad] = await Promise.all([
        readEdl(workspaceDir),
        readTranscript(workspaceDir),
        readRmsEnvelope(workspaceDir),
        readVadTimeline(workspaceDir),
      ]);

      const nextEdl = applyEdlOps(edl, transcript, ops as EdlOp[], reason);
      await writeEdl(workspaceDir, nextEdl, true);
      const summary = summarizeEdl(nextEdl, transcript, rms, vad);

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ edl: nextEdl, summary }, null, 2),
          },
        ],
      };
    },
  );

  server.tool(
    "render_rough_cut",
    "Compile the workspace EDL into RMS-snapped segments and render the rough cut with audio crossfades and loudness normalization. Commits a new version node in versions.json and updates output/current.mp4 unless commit=false or writing to .cache/.",
    {
      workspaceDir: z
        .string()
        .min(1)
        .describe("Path to the .shilp workspace directory."),
      outputPath: z
        .string()
        .optional()
        .describe("Optional output MP4 file path (copied alongside commit when committing, or direct target when commit=false or inside .cache/)."),
      normalizeAudio: z
        .boolean()
        .optional()
        .describe("Override loudness normalization (-14 LUFS) for this render."),
      quality: z
        .enum(["working", "source"])
        .optional()
        .describe("Resolution policy for >1080p sources: 'working' (default, crisp 1080p Lanczos cap) or 'source' (preserve native 4K)."),
      baseVersionId: z
        .string()
        .min(1)
        .optional()
        .describe("Optional parent version id to branch from (defaults to active head)."),
      commit: z
        .boolean()
        .optional()
        .describe("Commit a new immutable version node (default: true; forced false for .cache/ outputs)."),
      label: z
        .string()
        .optional()
        .describe("Optional short label for the committed version."),
      reason: z
        .string()
        .optional()
        .describe("Optional editorial summary recorded on the committed version."),
    },
    async ({
      workspaceDir,
      outputPath,
      normalizeAudio,
      quality,
      baseVersionId,
      commit,
      label,
      reason,
    }) => {
      const result = await renderRoughCut({
        workspaceDir,
        outputPath,
        quality,
        renderOptionsOverride:
          normalizeAudio !== undefined ? { normalizeAudio } : undefined,
        baseVersionId: baseVersionId ?? pendingBaseVersionId,
        commit: resolveCommitFlag(commit, true),
        label: label ?? deps.defaultLabel,
        reason,
        prompt: deps.defaultPrompt,
        allowedOutputPaths: deps.allowedOutputPaths,
      });
      if (result.versionId) {
        pendingBaseVersionId = undefined;
      }

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    },
  );

  server.tool(
    "run_ffprobe",
    "Run read-only ffprobe to inspect any video, audio, or image file (streams, codecs, resolution, fps, duration, audio layout, metadata).",
    {
      args: z
        .array(z.string().min(1))
        .min(1)
        .describe(
          "Arguments passed to ffprobe (without the leading 'ffprobe' binary name), e.g. ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', '/path/to/video.mp4'].",
        ),
      workspaceDir: z
        .string()
        .optional()
        .describe(
          "Optional workspace directory used as cwd so relative paths inside the workspace resolve cleanly.",
        ),
    },
    async ({ args, workspaceDir }) => {
      const result = await runGuardedFfprobe({ args, workspaceDir });

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    },
  );

  server.tool(
    "run_ffmpeg",
    "Run a guarded ffmpeg command for utility media prep (trimming/concatenating raw B-roll clips, speeding up or slowing down, audio mixing, frame extraction, or analysis passes). Do NOT use run_ffmpeg for captions (ass=/subtitles=/drawtext=) or split-screen/PiP layouts (vstack/hstack) — use HyperFrames (init_hyperframes_composition -> write_hyperframes_file -> check_hyperframes -> render_hyperframes) instead. Enforces that outputs stay inside workspaceDir (or an explicitly allowed output path) and NEVER overwrite source footage, input files, or workspace metadata.",
    {
      workspaceDir: z
        .string()
        .min(1)
        .describe(
          "Path to the .shilp workspace directory. Used as cwd and write boundary.",
        ),
      args: z
        .array(z.string().min(1))
        .min(1)
        .describe(
          "Arguments passed to ffmpeg (without 'ffmpeg' and excluding the final outputPath), e.g. ['-i', '/abs/input.mp4', '-vf', 'setpts=0.5*PTS', '-af', 'atempo=2.0'].",
        ),
      outputPath: z
        .string()
        .min(1)
        .describe(
          "Target output file path (relative to workspaceDir or absolute within workspaceDir, e.g. 'output/edited.mp4' or 'output/frame-%03d.png'). Pass '-' ONLY when using '-f null' for an analysis pass.",
        ),
      tempFiles: z
        .record(z.string(), z.string())
        .optional()
        .describe(
          "Optional helper text files written into <workspaceDir>/.cache/ before invoking ffmpeg (e.g. {'concat.txt': \"file '/abs/a.mp4'\\nfile '/abs/b.mp4'\\n\"} referenced as '.cache/concat.txt').",
        ),
      overwrite: z
        .boolean()
        .optional()
        .describe("Pass '-y' to overwrite an existing output inside the workspace (default: true)."),
      commit: z
        .boolean()
        .optional()
        .describe("Set true to commit this custom FFmpeg render as a new `custom` version node in versions.json (default: false)."),
      baseVersionId: z
        .string()
        .min(1)
        .optional()
        .describe("Optional parent version id when commit=true (defaults to active head)."),
      label: z
        .string()
        .optional()
        .describe("Optional short label when commit=true."),
      reason: z
        .string()
        .optional()
        .describe("Optional summary recorded on the committed version when commit=true."),
    },
    async ({
      workspaceDir,
      args,
      outputPath,
      tempFiles,
      overwrite,
      commit,
      baseVersionId,
      label,
      reason,
    }) => {
      const result = await runGuardedFfmpeg({
        workspaceDir,
        args,
        outputPath,
        tempFiles,
        overwrite,
        allowedOutputPaths: deps.allowedOutputPaths,
        commit: resolveCommitFlag(commit, false),
        baseVersionId: baseVersionId ?? pendingBaseVersionId,
        label: label ?? deps.defaultLabel,
        reason,
        prompt: deps.defaultPrompt,
      });
      if (result.versionId) {
        pendingBaseVersionId = undefined;
      }

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    },
  );

  server.tool(
    "track_faces",
    "Run local YuNet ONNX face detection and multi-frame tracking (4 fps default, offline) on a workspace video, write faces.json, and return track summaries, primaryTrackId, travel range, and recommended framing mode.",
    {
      workspaceDir: z
        .string()
        .optional()
        .describe("Path to the .shilp workspace directory."),
      videoPath: z
        .string()
        .optional()
        .describe("Optional explicit video path to track (defaults to active version video)."),
      baseVersionId: z
        .string()
        .min(1)
        .optional()
        .describe("Optional version id to track faces on (defaults to active head)."),
      sampleFps: z
        .number()
        .positive()
        .optional()
        .describe("Frame sampling rate in fps (default: 4)."),
      force: z
        .boolean()
        .optional()
        .describe("Re-run face detection even if cached faces.json exists."),
    },
    async ({ workspaceDir, videoPath, baseVersionId, sampleFps, force }) => {
      const result = await trackFaces({
        workspaceDir,
        videoPath,
        baseVersionId: videoPath
          ? baseVersionId
          : (baseVersionId ?? pendingBaseVersionId),
        sampleFps,
        force,
        detector: deps.faceDetector,
      });

      const payload = {
        workspaceDir: result.workspaceDir,
        videoPath: result.videoPath,
        facesJsonPath: result.facesJsonPath,
        reusedExisting: result.reusedExisting,
        model: result.faceTrack.model,
        sourceWidth: result.faceTrack.sourceWidth,
        sourceHeight: result.faceTrack.sourceHeight,
        durationMs: result.faceTrack.durationMs,
        sampleFps: result.faceTrack.sampleFps,
        frameCount: result.faceTrack.frames.length,
        primaryTrackId: result.faceTrack.primaryTrackId,
        recommendedMode: result.recommendedMode,
        tracks: result.faceTrack.tracks,
      };

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(payload, null, 2),
          },
        ],
      };
    },
  );

  server.tool(
    "reframe_video",
    "Plan and render a face-tracked reframed MP4 (running local face tracking first if faces.json is absent). Keeps original aspect ratio by default ('source'), or reframes to '9:16', '1:1', '4:5', '16:9', or '<w>:<h>' with optional zoom punch-in and eye-line anchor.",
    {
      workspaceDir: z
        .string()
        .optional()
        .describe("Path to the .shilp workspace directory."),
      videoPath: z
        .string()
        .optional()
        .describe("Optional input video path (defaults to workspace source video)."),
      outputPath: z
        .string()
        .optional()
        .describe("Target output MP4 path inside workspaceDir (default: output/reframed.mp4)."),
      aspect: z
        .string()
        .optional()
        .describe("Target aspect ratio: 'source' (default, keeps original aspect ratio & dimensions), '9:16', '1:1', '4:5', '16:9', or '<w>:<h>'."),
      mode: FramingModeSchema.optional().describe(
        "Camera motion mode: 'auto' (default: static if speaker moves <=6%, smooth_follow otherwise), 'static', or 'smooth_follow'.",
      ),
      zoom: z
        .number()
        .min(1)
        .max(3)
        .optional()
        .describe("Punch-in zoom factor from 1.0 (default) up to 3.0."),
      eyeLineRatio: z
        .number()
        .min(0.1)
        .max(0.9)
        .optional()
        .describe("Vertical eye-line anchor from top of crop frame (default: 0.35)."),
      trackId: z
        .string()
        .optional()
        .describe("Explicit face track id (e.g. 'f1') instead of primaryTrackId."),
      outputWidth: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Optional output width override in pixels."),
      outputHeight: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Optional output height override in pixels."),
      sampleFps: z
        .number()
        .positive()
        .optional()
        .describe("Optional face sampling fps if face tracking runs."),
      baseVersionId: z
        .string()
        .min(1)
        .optional()
        .describe("Optional parent version id to reframe from (defaults to active head)."),
      commit: z
        .boolean()
        .optional()
        .describe("Commit a new immutable version node (default: true; forced false for .cache/ outputs)."),
      label: z
        .string()
        .optional()
        .describe("Optional short label for the committed version."),
      reason: z
        .string()
        .optional()
        .describe("Optional editorial summary recorded on the committed version."),
    },
    async (args) => {
      const result = await reframeVideo({
        ...args,
        baseVersionId: args.videoPath
          ? args.baseVersionId
          : (args.baseVersionId ?? pendingBaseVersionId),
        commit: resolveCommitFlag(args.commit, true),
        label: args.label ?? deps.defaultLabel,
        prompt: deps.defaultPrompt,
        detector: deps.faceDetector,
        allowedOutputPaths: deps.allowedOutputPaths,
      });
      if (result.versionId) {
        pendingBaseVersionId = undefined;
      }

      const payload = {
        workspaceDir: result.workspaceDir,
        inputVideoPath: result.inputVideoPath,
        outputPath: result.outputPath,
        durationMs: result.durationMs,
        width: result.width,
        height: result.height,
        aspect: result.plan.aspect,
        resolvedMode: result.plan.resolvedMode,
        zoom: result.plan.zoom,
        eyeLineRatio: result.plan.eyeLineRatio,
        trackId: result.plan.trackId,
        cropWidth: result.plan.cropWidth,
        cropHeight: result.plan.cropHeight,
        keyframeCount: result.plan.keyframes.length,
        ...(result.warning ? { warning: result.warning } : {}),
        ...(result.versionId ? { versionId: result.versionId } : {}),
        ...(result.parentId ? { parentId: result.parentId } : {}),
        ...(result.currentOutputPath
          ? { currentOutputPath: result.currentOutputPath }
          : {}),
        ...(result.exportedOutputPath
          ? { exportedOutputPath: result.exportedOutputPath }
          : {}),
      };

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(payload, null, 2),
          },
        ],
      };
    },
  );

  server.tool(
    "render_contact_sheet",
    "Render a timestamped keyframe grid PNG for visual verification, optionally overlaying tracked face boxes, planned crop boxes, and 9:16 platform safe-zone guides.",
    {
      workspaceDir: z
        .string()
        .optional()
        .describe("Path to the .shilp workspace directory."),
      videoPath: z
        .string()
        .optional()
        .describe("Optional video path to sample (defaults to active version video)."),
      baseVersionId: z
        .string()
        .min(1)
        .optional()
        .describe("Optional version id to sample when videoPath is omitted (defaults to active head)."),
      outputPath: z
        .string()
        .optional()
        .describe("Output PNG path inside workspaceDir (default: .cache/contact-sheet.png)."),
      cols: z.number().int().positive().optional().describe("Grid columns (default: 4)."),
      rows: z.number().int().positive().optional().describe("Grid rows (default: 3)."),
      aspect: z
        .string()
        .optional()
        .describe("Crop preview aspect ratio when drawFaceBoxes is true (default: 'source')."),
      mode: FramingModeSchema.optional().describe("Crop preview framing mode."),
      zoom: z.number().min(1).max(3).optional().describe("Crop preview zoom factor."),
      eyeLineRatio: z.number().min(0.1).max(0.9).optional().describe("Crop preview eye-line ratio."),
      trackId: z.string().optional().describe("Explicit track id to highlight."),
      drawFaceBoxes: z
        .boolean()
        .optional()
        .describe("Overlay detected face boxes and planned crop rectangle if faces.json exists."),
      drawSafeZones: z
        .boolean()
        .optional()
        .describe("Overlay 9:16 Reels/TikTok/Shorts safe-zone margin guides."),
    },
    async (args) => {
      const result = await renderContactSheet({
        ...args,
        baseVersionId: args.videoPath
          ? args.baseVersionId
          : (args.baseVersionId ?? pendingBaseVersionId),
        allowedOutputPaths: deps.allowedOutputPaths,
      });

      const pngBytes = await readFile(result.outputPath);

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
          {
            type: "image",
            data: pngBytes.toString("base64"),
            mimeType: "image/png",
          },
        ],
      };
    },
  );

  const stockClient = deps.stockClient ?? defaultStockMediaClient;
  const pwRenderer = deps.playwrightRenderer ?? defaultPlaywrightAssetRenderer;

  server.tool(
    "search_stock_broll",
    "Search Pixabay (PIXABAY_API_KEY) or Pexels (PEXELS_API_KEY) for stock B-roll videos or images and return normalized candidate metadata and download URLs.",
    {
      query: z.string().min(1).describe("Search keywords for stock B-roll."),
      provider: z
        .enum(["auto", "pixabay", "pexels"])
        .optional()
        .describe("Stock provider (default: 'auto', picks Pixabay if PIXABAY_API_KEY is set, else Pexels)."),
      kind: BrollAssetKindSchema.optional().describe(
        "Media kind: 'video' (default) or 'image'.",
      ),
      workspaceDir: z.string().min(1).optional().describe(
        "Match the source frame in this workspace. Defaults to the current edit workspace.",
      ),
      aspect: z.string().min(1).optional().describe(
        "Final video aspect ratio, e.g. '9:16' after reframing. Defaults to 'source' with a workspace.",
      ),
      layout: BrollLayoutSchema.optional().describe(
        "Match the full frame for cutaway (default), half frame for split, or any ratio for card.",
      ),
      orientation: z
        .enum(["any", "vertical", "horizontal"])
        .optional()
        .describe("Optional orientation filter ('any', 'vertical', 'horizontal')."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(20)
        .optional()
        .describe("Maximum results to return (default: 5)."),
    },
    async (params) => {
      const result = await stockClient.search({
        ...params,
        workspaceDir: params.workspaceDir ?? deps.defaultWorkspaceDir,
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    },
  );

  server.tool(
    "download_stock_broll",
    "Download a stock video or image URL into <workspaceDir>/assets/stock/ and probe its dimensions and duration.",
    {
      workspaceDir: z
        .string()
        .min(1)
        .describe("Path to the .shilp workspace directory."),
      url: z.string().min(1).describe("http:// or https:// download URL."),
      fileName: z
        .string()
        .optional()
        .describe("Optional filename inside assets/stock/."),
    },
    async ({ workspaceDir, url, fileName }) => {
      const result = await stockClient.download({
        workspaceDir,
        url,
        fileName,
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    },
  );

  server.tool(
    "capture_web_broll",
    "Capture a live website demo in assets/web/. Preview controls, then complete the public demo flow, including safe search or demo form submissions. Scripted videos return the final recorded frame and resulting controls. Avoid real-world commitments or account changes.",
    {
      workspaceDir: z
        .string()
        .min(1)
        .describe("Path to the .shilp workspace directory."),
      url: z.string().min(1).describe("http:// or https:// URL to capture."),
      mode: z
        .enum(["video", "image"])
        .optional()
        .describe("Capture mode: 'video' (default, MP4) or 'image' (PNG)."),
      durationSec: z
        .number()
        .positive()
        .max(60)
        .optional()
        .describe("Recording duration in seconds for mode='video' (default: 4)."),
      actions: WebCaptureActionsSchema.optional().describe(
        "Ordered demo actions replacing automatic scroll. Use atMs relative to clip start. After a click, use waitFor with selector or text and holdMs to show the result. Continue with further actions as needed. Use clickAt for custom controls without selectors.",
      ),
      scrollPx: z
        .number()
        .optional()
        .describe("Vertical smooth scroll distance in pixels for mode='video' (default: 600; 0 for static)."),
      width: z.number().int().positive().optional().describe("Viewport width in pixels (default: 1080)."),
      height: z.number().int().positive().optional().describe("Viewport height in pixels (default: 1920)."),
      fileName: z.string().optional().describe("Optional filename inside assets/web/."),
    },
    async (args) => {
      const result = await pwRenderer.captureWeb(args);
      if (result.mode === "image" || args.actions) {
        const pngBytes = await readWebCapturePreview(result);
        return {
          content: [
            { type: "text", text: JSON.stringify(result, null, 2) },
            {
              type: "image",
              data: pngBytes.toString("base64"),
              mimeType: "image/png",
            },
          ],
        };
      }
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    },
  );

  server.tool(
    "render_html_asset",
    "Render agent-authored SVG or self-contained HTML/CSS/JS offline in headless Chromium (all external network requests aborted) strictly inside <workspaceDir>/assets/generated/ as a crisp 2x PNG image (default, with inline preview) or MP4 video.",
    {
      workspaceDir: z
        .string()
        .min(1)
        .describe("Path to the .shilp workspace directory."),
      html: z
        .string()
        .min(1)
        .describe("Raw <svg>...</svg> or self-contained HTML/CSS/JS markup to render."),
      fileName: z
        .string()
        .min(1)
        .describe("Relative filename strictly inside assets/generated/ (e.g. 'chart.png' or 'diagram.mp4')."),
      mode: z
        .enum(["image", "video"])
        .optional()
        .describe("Output mode: 'image' (default, 2x PNG) or 'video' (30fps MP4)."),
      durationSec: z
        .number()
        .positive()
        .max(60)
        .optional()
        .describe("Recording duration in seconds when mode='video' (default: 3)."),
      width: z.number().int().positive().optional().describe("Viewport width in pixels (default: 1080)."),
      height: z.number().int().positive().optional().describe("Viewport height in pixels (default: 1080)."),
      transparent: z
        .boolean()
        .optional()
        .describe("Use transparent background for PNG output (default: false)."),
    },
    async (args) => {
      const result = await pwRenderer.renderHtml(args);
      if (result.mode === "image") {
        const pngBytes = await readFile(result.filePath);
        return {
          content: [
            { type: "text", text: JSON.stringify(result, null, 2) },
            {
              type: "image",
              data: pngBytes.toString("base64"),
              mimeType: "image/png",
            },
          ],
        };
      }
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    },
  );

  server.tool(
    "get_broll_plan",
    "Return the workspace's declarative broll.json placements, layouts, time windows, and revision history.",
    {
      workspaceDir: z
        .string()
        .min(1)
        .describe("Path to the .shilp workspace directory."),
    },
    async ({ workspaceDir }) => {
      const plan = await getBrollPlan(workspaceDir);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(plan, null, 2),
          },
        ],
      };
    },
  );

  server.tool(
    "apply_broll_ops",
    "Apply structured operations (add_clip, update_clip, remove_clip, clear) to <workspaceDir>/broll.json with validation for non-overlapping windows and asset existence.",
    {
      workspaceDir: z
        .string()
        .min(1)
        .describe("Path to the .shilp workspace directory."),
      ops: z
        .array(BrollOpSchema)
        .min(1)
        .describe("Ordered list of B-roll plan operations."),
      reason: z
        .string()
        .optional()
        .describe("Short editorial note recorded in broll.json history."),
    },
    async ({ workspaceDir, ops, reason }) => {
      const next = await mutateBrollPlan({
        workspaceDir,
        ops: ops as BrollOp[],
        reason,
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(next, null, 2),
          },
        ],
      };
    },
  );

  server.tool(
    "render_broll",
    "Composite B-roll from <workspaceDir>/broll.json in a single FFmpeg pass with fades, Ken Burns on stills and muted B-roll audio by default. Commits a new version node in versions.json and updates output/current.mp4 unless commit=false or writing to .cache/. Stock cutaways and splits that would crop more than 5% are rejected. Replace the stock or use a card.",
    {
      workspaceDir: z
        .string()
        .min(1)
        .describe("Path to the .shilp workspace directory."),
      inputVideoPath: z
        .string()
        .optional()
        .describe("Optional input video path (defaults to active head or baseVersionId video)."),
      outputPath: z
        .string()
        .optional()
        .describe("Optional output MP4 path (copied alongside commit when committing, or direct target when commit=false or inside .cache/)."),
      baseVersionId: z
        .string()
        .min(1)
        .optional()
        .describe("Optional parent version id to composite onto (defaults to active head)."),
      commit: z
        .boolean()
        .optional()
        .describe("Commit a new immutable version node (default: true; forced false for .cache/ outputs)."),
      label: z
        .string()
        .optional()
        .describe("Optional short label for the committed version."),
      reason: z
        .string()
        .optional()
        .describe("Optional editorial summary recorded on the committed version."),
    },
    async ({
      workspaceDir,
      inputVideoPath,
      outputPath,
      baseVersionId,
      commit,
      label,
      reason,
    }) => {
      const result = await renderBroll({
        workspaceDir,
        inputVideoPath,
        outputPath,
        baseVersionId: baseVersionId ?? pendingBaseVersionId,
        commit: resolveCommitFlag(commit, true),
        label: label ?? deps.defaultLabel,
        reason,
        prompt: deps.defaultPrompt,
        allowedOutputPaths: deps.allowedOutputPaths,
      });
      if (result.versionId) {
        pendingBaseVersionId = undefined;
      }
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    },
  );

  server.tool(
    "list_versions",
    "List all nodes in the workspace version tree rooted at v0, including active headId, lineage parent pointers, kinds, labels, dimensions, durations, and an ASCII tree view.",
    {
      workspaceDir: z
        .string()
        .min(1)
        .describe("Path to the .shilp workspace directory."),
    },
    async ({ workspaceDir }) => {
      const { workspaceDir: ws, tree } = await ensureVersionTree(workspaceDir);
      const payload = {
        workspaceDir: ws,
        headId: tree.headId,
        nextId: tree.nextId,
        asciiTree: formatVersionTree(tree),
        nodes: tree.nodes,
        tree: buildVersionTreeHierarchy(tree),
      };
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(payload, null, 2),
          },
        ],
      };
    },
  );

  server.tool(
    "get_version",
    "Return full metadata, v0-to-node lineage path, direct children, absolute video path, and snapshotted state files for a version id (defaults to active head).",
    {
      workspaceDir: z
        .string()
        .min(1)
        .describe("Path to the .shilp workspace directory."),
      versionId: z
        .string()
        .min(1)
        .optional()
        .describe("Version id to inspect (e.g. 'v0', 'v1'; defaults to active head)."),
    },
    async ({ workspaceDir, versionId }) => {
      const details = await getVersionDetails(
        workspaceDir,
        versionId ?? pendingBaseVersionId,
      );
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(details, null, 2),
          },
        ],
      };
    },
  );

  const hfRunner = deps.hyperframesRunner ?? defaultHyperframesRunner;

  server.tool(
    "init_hyperframes_composition",
    "Scaffold a HyperFrames HTML/CSS/GSAP composition inside <workspaceDir>/compositions/<name>/, auto-exporting context.json (projected word timings, cached face anchor, workspace assets) and ./media/ symlinks without committing a version.",
    {
      workspaceDir: z
        .string()
        .min(1)
        .describe("Path to the .shilp workspace directory."),
      name: z
        .string()
        .min(1)
        .optional()
        .describe("Lowercase slug composition name (default: 'main')."),
      template: HyperframesTemplateSchema.optional().describe(
        "Starter template: 'overlay' (default, transparent kinetic captions), 'pip' (full-screen app + circular face bubble PiP + captions), or 'blank'.",
      ),
      baseVersionId: z
        .string()
        .min(1)
        .optional()
        .describe("Base version id for timings and media links (defaults to active head)."),
      width: z.number().int().positive().optional().describe("Optional canvas width override."),
      height: z.number().int().positive().optional().describe("Optional canvas height override."),
      durationSec: z.number().positive().optional().describe("Optional duration override in seconds."),
      fps: z.number().positive().optional().describe("Optional fps override."),
      force: z
        .boolean()
        .optional()
        .describe("Overwrite an existing composition's index.html (default: false)."),
    },
    async (args) => {
      const result = await initHyperframesComposition({
        ...args,
        baseVersionId: args.baseVersionId ?? pendingBaseVersionId,
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    },
  );

  server.tool(
    "sync_hyperframes_context",
    "Refresh <workspaceDir>/compositions/<name>/context.json, context.js, and ./media/ symlinks from the active version without overwriting authored HTML/CSS/JS.",
    {
      workspaceDir: z
        .string()
        .min(1)
        .describe("Path to the .shilp workspace directory."),
      name: z
        .string()
        .min(1)
        .optional()
        .describe("Composition name (default: 'main')."),
      baseVersionId: z
        .string()
        .min(1)
        .optional()
        .describe("Base version id to sync from (defaults to active head)."),
    },
    async ({ workspaceDir, name, baseVersionId }) => {
      const result = await syncHyperframesContext({
        workspaceDir,
        name,
        baseVersionId: baseVersionId ?? pendingBaseVersionId,
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    },
  );

  server.tool(
    "read_hyperframes_file",
    "Read a UTF-8 file strictly inside <workspaceDir>/compositions/<name>/ (e.g. 'index.html' or 'context.json').",
    {
      workspaceDir: z
        .string()
        .min(1)
        .describe("Path to the .shilp workspace directory."),
      name: z
        .string()
        .min(1)
        .optional()
        .describe("Composition name (default: 'main')."),
      filePath: z
        .string()
        .min(1)
        .describe("Relative path inside the composition directory (e.g. 'index.html')."),
    },
    async ({ workspaceDir, name, filePath }) => {
      const result = await readHyperframesFile({ workspaceDir, name, filePath });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    },
  );

  server.tool(
    "write_hyperframes_file",
    "Write or update a UTF-8 HTML, CSS, JS, or JSON file strictly inside <workspaceDir>/compositions/<name>/ without committing a version.",
    {
      workspaceDir: z
        .string()
        .min(1)
        .describe("Path to the .shilp workspace directory."),
      name: z
        .string()
        .min(1)
        .optional()
        .describe("Composition name (default: 'main')."),
      filePath: z
        .string()
        .min(1)
        .describe("Relative file path inside the composition directory (e.g. 'index.html')."),
      content: z.string().describe("Full UTF-8 file contents to write."),
    },
    async ({ workspaceDir, name, filePath, content }) => {
      const result = await writeHyperframesFile({
        workspaceDir,
        name,
        filePath,
        content,
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    },
  );

  server.tool(
    "check_hyperframes",
    "Run HyperFrames structural lint and headless-browser check on <workspaceDir>/compositions/<name>/ before rendering.",
    {
      workspaceDir: z
        .string()
        .min(1)
        .describe("Path to the .shilp workspace directory."),
      name: z
        .string()
        .min(1)
        .optional()
        .describe("Composition name (default: 'main')."),
      mode: HyperframesRenderModeSchema.optional().describe(
        "Target render mode ('overlay' or 'composition') to tune check passes.",
      ),
    },
    async ({ workspaceDir, name, mode }) => {
      const result = await checkHyperframesComposition({
        workspaceDir,
        name,
        mode,
        runner: hfRunner,
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    },
  );

  server.tool(
    "render_hyperframes",
    "Validate via hyperframes check (unless skipCheck=true), render either a transparent alpha overlay composited onto the base video (mode='overlay', bit-exact base audio) or a full HyperFrames MP4 (mode='composition', e.g. circular face-bubble PiP over full-screen app demos or animated scenes), and commit a 'hyperframes' version node with a composition snapshot unless commit=false or targeting .cache/.",
    {
      workspaceDir: z
        .string()
        .min(1)
        .describe("Path to the .shilp workspace directory."),
      name: z
        .string()
        .min(1)
        .optional()
        .describe("Composition name (default: 'main')."),
      mode: HyperframesRenderModeSchema.optional().describe(
        "Render mode: 'overlay' (default, transparent alpha composited over base video) or 'composition' (full MP4).",
      ),
      quality: z
        .enum(["working", "source"])
        .optional()
        .describe("Resolution policy for >1080p sources: 'working' (default, crisp 1080p) or 'source' (preserve native 4K)."),
      baseVersionId: z
        .string()
        .min(1)
        .optional()
        .describe("Parent version id to composite onto or branch from (defaults to active head)."),
      outputPath: z
        .string()
        .optional()
        .describe("Optional export MP4 path (copied alongside commit, or direct target when commit=false or inside .cache/)."),
      preserveBaseAudio: z
        .boolean()
        .optional()
        .describe("In composition mode, keep base version audio via -c:a copy when durations match within 100ms (default: true)."),
      skipCheck: z
        .boolean()
        .optional()
        .describe("Skip pre-render hyperframes check gate (default: false)."),
      commit: z
        .boolean()
        .optional()
        .describe("Commit a new immutable 'hyperframes' version node (default: true; forced false for .cache/ outputs)."),
      label: z.string().optional().describe("Optional short label for the committed version."),
      reason: z.string().optional().describe("Optional summary recorded on the committed version."),
    },
    async (args) => {
      const result = await renderHyperframesComposition({
        ...args,
        baseVersionId: args.baseVersionId ?? pendingBaseVersionId,
        commit: resolveCommitFlag(args.commit, true),
        label: args.label ?? deps.defaultLabel,
        prompt: deps.defaultPrompt,
        allowedOutputPaths: deps.allowedOutputPaths,
        runner: hfRunner,
      });
      if (result.versionId) {
        pendingBaseVersionId = undefined;
      }
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    },
  );

  server.tool(
    "enhance_audio",
    "Isolate foreground speech and clean up background voices/chatter/room noise — automatically using ElevenLabs Audio Isolation API when ELEVENLABS_API_KEY is configured (provider='auto' or 'elevenlabs') or falling back to offline FFmpeg/RNNoise (provider='local') — plus optional -14 LUFS loudness leveling, voice-ducked background music, and timed SFX. Uses bit-exact video stream copy (-c:v copy) and commits an 'audio' version node.",
    {
      workspaceDir: z
        .string()
        .min(1)
        .describe("Path to the workspace directory."),
      provider: AudioEnhanceProviderSchema.optional().describe(
        "Voice isolation engine: 'auto' (default: ElevenLabs when ELEVENLABS_API_KEY is set, else local FFmpeg), 'elevenlabs' (studio-grade BG voice & noise removal via ElevenLabs API), or 'local' (offline FFmpeg/RNNoise).",
      ),
      preset: AudioEnhancePresetSchema.optional().describe(
        "Local FFmpeg preset (ignored for voice cleanup when using ElevenLabs, still sets loudness defaults): 'isolate_voice', 'clean_voice', 'podcast_studio', 'light_cleanup', or 'custom'.",
      ),
      removeBackgroundVoices: z
        .boolean()
        .optional()
        .describe("Use speech-in-chatter RNNoise model (bd.rnnn) to suppress distant background voices (default: true for isolate_voice/clean_voice)."),
      voiceGate: z
        .boolean()
        .optional()
        .describe("Apply adaptive foreground-voice gate calibrated to the speaker's peak level."),
      musicPath: z
        .string()
        .min(1)
        .optional()
        .describe("Optional background music audio file path (relative to workspace or absolute) to loop & mix under the voice."),
      musicVolumeDb: z
        .number()
        .min(-40)
        .max(0)
        .optional()
        .describe("Background music level in dB (default: -18)."),
      musicDucking: z
        .boolean()
        .optional()
        .describe("Automatically duck background music whenever the speaker talks via sidechain compression (default: true)."),
      sfx: z
        .array(AudioSfxCueSchema)
        .optional()
        .describe("Optional timed SFX cues [{ path, atMs, volumeDb }]."),
      baseVersionId: z
        .string()
        .min(1)
        .optional()
        .describe("Parent version id to process (defaults to active head)."),
      outputPath: z
        .string()
        .optional()
        .describe("Optional export MP4 path."),
      commit: z
        .boolean()
        .optional()
        .describe("Commit a new immutable 'audio' version node (default: true)."),
      label: z.string().optional().describe("Optional short label for the committed version."),
      reason: z.string().optional().describe("Optional editorial summary recorded on the committed version."),
    },
    async (args) => {
      const result = await enhanceAudio({
        workspaceDir: args.workspaceDir,
        provider: args.provider,
        preset: args.preset,
        settings: {
          ...(args.removeBackgroundVoices !== undefined
            ? { removeBackgroundVoices: args.removeBackgroundVoices }
            : {}),
          ...(args.voiceGate !== undefined ? { voiceGate: args.voiceGate } : {}),
        },
        musicPath: args.musicPath,
        musicVolumeDb: args.musicVolumeDb,
        musicDucking: args.musicDucking,
        sfx: args.sfx,
        baseVersionId: args.baseVersionId ?? pendingBaseVersionId,
        outputPath: args.outputPath,
        commit: resolveCommitFlag(args.commit, true),
        label: args.label ?? deps.defaultLabel,
        reason: args.reason,
        prompt: deps.defaultPrompt,
        allowedOutputPaths: deps.allowedOutputPaths,
      });
      if (result.versionId) {
        pendingBaseVersionId = undefined;
      }
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    },
  );

  server.tool(
    "list_source_clips",
    "Scan <workspace>/sources/ and return all registered source clips (takes, screen recordings, audio tracks) with probed duration, dimensions, fps, role, and trim points.",
    {
      workspaceDir: z
        .string()
        .min(1)
        .describe("Path to the workspace directory."),
    },
    async ({ workspaceDir }) => {
      const doc = await scanWorkspaceSources(workspaceDir);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(doc, null, 2),
          },
        ],
      };
    },
  );

  server.tool(
    "add_source_clip",
    "Register a local video or audio file as a project source clip (optionally copying it into <workspace>/sources/). Automatically initializes v0 if this is the first video in an empty folder project.",
    {
      workspaceDir: z
        .string()
        .min(1)
        .describe("Path to the workspace directory."),
      filePath: z
        .string()
        .min(1)
        .describe("Path to the source video or audio file."),
      role: SourceClipRoleSchema.optional().describe(
        "Clip role: 'aroll' (default), 'broll', 'screen', or 'audio'.",
      ),
      copyIntoSources: z
        .boolean()
        .optional()
        .describe("Copy the file into <workspace>/sources/ (default: false)."),
      label: z.string().optional().describe("Optional short label (e.g. 'Take 1 - intro')."),
    },
    async (args) => {
      const result = await addSourceClip(args);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    },
  );

  server.tool(
    "assemble_clips",
    "Normalize resolution/fps/audio across multiple source clips and stitch them in order into a unified timeline. Sets the assembled master as v0 on fresh projects or commits a new immutable 'assembly' version node when history exists.",
    {
      workspaceDir: z
        .string()
        .min(1)
        .describe("Path to the workspace directory."),
      clipIds: z
        .array(z.string().min(1))
        .optional()
        .describe("Ordered list of source clip ids to concatenate (defaults to all 'aroll' video clips in order)."),
      quality: z
        .enum(["working", "source"])
        .optional()
        .describe("Resolution cap: 'working' (default, 1080p) or 'source'."),
      width: z.number().int().positive().optional().describe("Optional explicit output width."),
      height: z.number().int().positive().optional().describe("Optional explicit output height."),
      fps: z.number().positive().optional().describe("Optional explicit output fps."),
      label: z.string().optional().describe("Optional label for the resulting version."),
      reason: z.string().optional().describe("Optional summary recorded on the version."),
    },
    async (args) => {
      const result = await assembleClips({
        ...args,
        label: args.label ?? deps.defaultLabel,
        prompt: deps.defaultPrompt,
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    },
  );

  server.tool(
    "export_video",
    "Export a platform-ready deliverable MP4 (Reels/TikTok 9:16, YouTube Shorts, YouTube 16:9, LinkedIn 4:5, Square 1:1, or source) into <workspace>/exports/ using auto-detected GPU hardware acceleration when available, plus optional .srt/.vtt subtitles and thumbnail PNG. Does not mutate versions.json.",
    {
      workspaceDir: z.string().min(1).describe("Path to the workspace directory."),
      versionId: z.string().min(1).optional().describe("Version id to export (defaults to active head)."),
      preset: ExportPlatformPresetSchema.optional().describe("Platform preset (default: 'source')."),
      quality: ExportQualitySchema.optional().describe("Quality tier: 'high' (default), 'balanced', or 'compact'."),
      fitMode: ExportFitModeSchema.optional().describe("Aspect conversion mode: 'cover' (face-centered crop, default) or 'contain' (blurred backdrop)."),
      encoder: VideoEncoderKindSchema.optional().describe("H.264 encoder override ('auto' uses detected GPU with libx264 fallback)."),
      includeSrt: z.boolean().optional().describe("Also export aligned .srt subtitles."),
      includeVtt: z.boolean().optional().describe("Also export aligned .vtt subtitles."),
      thumbnailTimeMs: z.number().nonnegative().optional().describe("Optional timestamp in ms to extract a companion thumbnail PNG."),
      outputPath: z.string().optional().describe("Optional extra copy destination path."),
    },
    async (args) => {
      const result = await exportVideo({
        ...args,
        versionId: args.versionId ?? pendingBaseVersionId,
        allowedOutputPaths: deps.allowedOutputPaths,
      });
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  server.tool(
    "export_subtitles",
    "Generate aligned .srt and/or .vtt subtitle files from the active version's projected transcript into <workspace>/exports/.",
    {
      workspaceDir: z.string().min(1).describe("Path to the workspace directory."),
      versionId: z.string().min(1).optional().describe("Version id to align timestamps to (defaults to active head)."),
      format: z.enum(["srt", "vtt", "both"]).optional().describe("Subtitle format (default: 'both')."),
      maxWordsPerCue: z.number().int().min(1).max(20).optional().describe("Maximum words per subtitle cue (default: 6)."),
    },
    async (args) => {
      const result = await exportSubtitles({
        ...args,
        versionId: args.versionId ?? pendingBaseVersionId,
      });
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  server.tool(
    "extract_thumbnail",
    "Extract a crisp PNG thumbnail frame at a specified timestamp (ms) from a video version into <workspace>/exports/.",
    {
      workspaceDir: z.string().min(1).describe("Path to the workspace directory."),
      versionId: z.string().min(1).optional().describe("Version id to sample (defaults to active head)."),
      timeMs: z.number().nonnegative().optional().describe("Timestamp in ms to capture."),
      width: z.number().int().positive().optional().describe("Optional target width in pixels."),
      outputPath: z.string().optional().describe("Optional output PNG path."),
    },
    async (args) => {
      const result = await extractThumbnail({
        ...args,
        versionId: args.versionId ?? pendingBaseVersionId,
        allowedOutputPaths: deps.allowedOutputPaths,
      });
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  return server;
}

export async function startStdioMcpServer(
  deps: ShilpMcpDependencies = {},
): Promise<void> {
  const server = createShilpMcpServer(deps);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
