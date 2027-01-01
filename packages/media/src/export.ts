import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  buildSubtitleCues,
  ensureWorkspaceLayout,
  EXPORT_PLATFORM_PRESETS,
  generateSrt,
  generateStarterSocialCopy,
  generateVtt,
  readFaceTrack,
  workspacePaths,
  type ExportFitMode,
  type ExportPlatformPreset,
  type ExportQuality,
  type StarterSocialCopy,
  type VideoEncoderKind,
} from "@shilp/core";
import {
  assertFfmpegAvailable,
  computeSafeFfmpegThreads,
  probeVideoMetadata,
  runProcess,
} from "./ffmpeg.js";
import { assertSafeWorkspaceOutputPath } from "./ffmpeg-tools.js";
import {
  runFfmpegEncodeWithFallback,
  type ConcreteVideoEncoder,
} from "./hwaccel.js";
import { sanitizeFileName } from "./multiclip.js";
import { getVersionAlignedTranscript, resolveBaseVersion } from "./versions.js";

export interface ExportSubtitlesOptions {
  workspaceDir: string;
  versionId?: string;
  format?: "srt" | "vtt" | "both";
  outputDir?: string;
  baseName?: string;
  maxWordsPerCue?: number;
}

export interface ExportSubtitlesResult {
  workspaceDir: string;
  versionId: string;
  transcriptAligned: boolean;
  cueCount: number;
  srtPath?: string;
  vttPath?: string;
  srtContent?: string;
  vttContent?: string;
}

export async function exportSubtitles(
  options: ExportSubtitlesOptions,
): Promise<ExportSubtitlesResult> {
  const ws = path.resolve(options.workspaceDir);
  const paths = await ensureWorkspaceLayout(ws);
  const aligned = await getVersionAlignedTranscript(ws, options.versionId);

  const outDir = options.outputDir ? path.resolve(options.outputDir) : paths.exportsDir;
  await mkdir(outDir, { recursive: true });

  const format = options.format ?? "both";
  const stem = sanitizeFileName(
    options.baseName ?? `${aligned.versionId}-subtitles`,
    "",
  ).replace(/\.[^.]+$/, "");

  const cues = buildSubtitleCues(aligned.transcript, {
    maxWordsPerCue: options.maxWordsPerCue,
  });

  let srtPath: string | undefined;
  let vttPath: string | undefined;
  let srtContent: string | undefined;
  let vttContent: string | undefined;

  if (format === "srt" || format === "both") {
    srtContent = generateSrt(aligned.transcript, {
      maxWordsPerCue: options.maxWordsPerCue,
    });
    srtPath = path.join(outDir, `${stem}.srt`);
    await writeFile(srtPath, srtContent, "utf8");
  }
  if (format === "vtt" || format === "both") {
    vttContent = generateVtt(aligned.transcript, {
      maxWordsPerCue: options.maxWordsPerCue,
    });
    vttPath = path.join(outDir, `${stem}.vtt`);
    await writeFile(vttPath, vttContent, "utf8");
  }

  return {
    workspaceDir: ws,
    versionId: aligned.versionId,
    transcriptAligned: aligned.transcriptAligned,
    cueCount: cues.length,
    ...(srtPath ? { srtPath } : {}),
    ...(vttPath ? { vttPath } : {}),
    ...(srtContent !== undefined ? { srtContent } : {}),
    ...(vttContent !== undefined ? { vttContent } : {}),
  };
}

export interface ExtractThumbnailOptions {
  workspaceDir: string;
  versionId?: string;
  timeMs?: number;
  width?: number;
  outputPath?: string;
  allowedOutputPaths?: string[];
}

export interface ExtractThumbnailResult {
  workspaceDir: string;
  versionId: string;
  timeMs: number;
  outputPath: string;
  relativePath: string;
  sizeBytes: number;
}

export async function extractThumbnail(
  options: ExtractThumbnailOptions,
): Promise<ExtractThumbnailResult> {
  await assertFfmpegAvailable();
  const ws = path.resolve(options.workspaceDir);
  const paths = await ensureWorkspaceLayout(ws);
  const base = await resolveBaseVersion(ws, options.versionId);
  const meta = await probeVideoMetadata(base.videoPath, { requireAudio: false });

  const clampedMs = Math.max(
    0,
    Math.min(
      Math.max(0, meta.durationMs - 50),
      Math.round(options.timeMs ?? Math.min(1000, meta.durationMs * 0.25)),
    ),
  );

  const defaultOut = path.join(
    paths.exportsDir,
    `thumb-${base.node.id}-${clampedMs}ms.png`,
  );
  const targetOut = options.outputPath
    ? await assertSafeWorkspaceOutputPath({
        workspaceDir: ws,
        outputPath: path.resolve(options.outputPath),
        inputPaths: [base.videoPath],
        allowedOutputPaths: options.allowedOutputPaths,
      })
    : defaultOut;

  await mkdir(path.dirname(targetOut), { recursive: true });

  const vfArgs = options.width
    ? ["-vf", `scale=${Math.max(160, Math.round(options.width))}:-2:flags=lanczos`]
    : [];

  await runProcess("ffmpeg", [
    "-nostdin",
    "-y",
    "-v",
    "error",
    "-ss",
    (clampedMs / 1000).toFixed(3),
    "-i",
    base.videoPath,
    "-frames:v",
    "1",
    ...vfArgs,
    targetOut,
  ]);

  const st = await stat(targetOut);
  return {
    workspaceDir: ws,
    versionId: base.node.id,
    timeMs: clampedMs,
    outputPath: targetOut,
    relativePath: path.relative(ws, targetOut).split(path.sep).join("/"),
    sizeBytes: st.size,
  };
}

export interface ExportVideoOptions {
  workspaceDir: string;
  versionId?: string;
  preset?: ExportPlatformPreset;
  quality?: ExportQuality;
  fitMode?: ExportFitMode;
  encoder?: VideoEncoderKind;
  includeSrt?: boolean;
  includeVtt?: boolean;
  thumbnailTimeMs?: number;
  baseName?: string;
  outputPath?: string;
  allowedOutputPaths?: string[];
}

export interface ExportVideoResult {
  workspaceDir: string;
  versionId: string;
  preset: ExportPlatformPreset;
  quality: ExportQuality;
  encoderUsed: ConcreteVideoEncoder | "copy";
  hardwareAccelerated: boolean;
  outputPath: string;
  relativePath: string;
  exportedCopyPath?: string;
  width: number;
  height: number;
  fps: number;
  durationMs: number;
  sizeBytes: number;
  srtPath?: string;
  vttPath?: string;
  thumbnailPath?: string;
  socialCopy: StarterSocialCopy;
}

function buildAspectFitFilter(params: {
  sourceWidth: number;
  sourceHeight: number;
  targetWidth: number;
  targetHeight: number;
  targetFps: number;
  fitMode: ExportFitMode;
  faceCenterX?: number;
  faceCenterY?: number;
}): { filterComplex: string; videoOutLabel: string } {
  const {
    sourceWidth,
    sourceHeight,
    targetWidth,
    targetHeight,
    targetFps,
    fitMode,
  } = params;

  if (fitMode === "contain") {
    // Blurred full-bleed backdrop + sharp centered foreground so there are no black pillarboxes.
    const fc = [
      `[0:v]split=2[bg_in][fg_in]`,
      `[bg_in]scale=${targetWidth}:${targetHeight}:force_original_aspect_ratio=increase:flags=bilinear,crop=${targetWidth}:${targetHeight},boxblur=24:2,eq=brightness=-0.12:saturation=0.85[bg]`,
      `[fg_in]scale=${targetWidth}:${targetHeight}:force_original_aspect_ratio=decrease:flags=lanczos[fg]`,
      `[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1,fps=${targetFps}[vpre]`,
    ].join(";\n");
    return { filterComplex: fc, videoOutLabel: "[vpre]" };
  }

  // Cover mode: scale to cover target frame and crop around primary speaker face if known.
  const srcRatio = sourceWidth / sourceHeight;
  const dstRatio = targetWidth / targetHeight;
  let scaledW = targetWidth;
  let scaledH = targetHeight;
  if (srcRatio > dstRatio) {
    scaledH = targetHeight;
    scaledW = Math.max(targetWidth, Math.round(targetHeight * srcRatio));
  } else {
    scaledW = targetWidth;
    scaledH = Math.max(targetHeight, Math.round(targetWidth / srcRatio));
  }
  const cx = params.faceCenterX ?? 0.5;
  const cy = params.faceCenterY ?? 0.38;
  const maxCropX = Math.max(0, scaledW - targetWidth);
  const maxCropY = Math.max(0, scaledH - targetHeight);
  const cropX = Math.round(Math.max(0, Math.min(maxCropX, cx * scaledW - targetWidth / 2)));
  const cropY = Math.round(Math.max(0, Math.min(maxCropY, cy * scaledH - targetHeight * 0.38)));

  const fc = `[0:v]scale=${scaledW}:${scaledH}:flags=lanczos,crop=${targetWidth}:${targetHeight}:${cropX}:${cropY},setsar=1,fps=${targetFps}[vpre]`;
  return { filterComplex: fc, videoOutLabel: "[vpre]" };
}

export async function exportVideo(
  options: ExportVideoOptions,
): Promise<ExportVideoResult> {
  await assertFfmpegAvailable();
  const ws = path.resolve(options.workspaceDir);
  const paths = await ensureWorkspaceLayout(ws);
  const base = await resolveBaseVersion(ws, options.versionId);
  const meta = await probeVideoMetadata(base.videoPath, { requireAudio: false });

  const preset: ExportPlatformPreset = options.preset ?? "source";
  const quality: ExportQuality = options.quality ?? "high";
  const fitMode: ExportFitMode = options.fitMode ?? "cover";
  const spec = EXPORT_PLATFORM_PRESETS[preset];

  const workspaceSlug = sanitizeFileName(
    options.baseName ?? path.basename(ws).replace(/\.(shilp|veh)$/i, ""),
    "",
  ).replace(/\.[^.]+$/, "");
  const fileStem = `${workspaceSlug}-${base.node.id}-${preset}`;
  const defaultExportMp4 = path.join(paths.exportsDir, `${fileStem}.mp4`);

  const targetMp4 = defaultExportMp4;
  const explicitCopyOut = options.outputPath
    ? await assertSafeWorkspaceOutputPath({
        workspaceDir: ws,
        outputPath: path.resolve(options.outputPath),
        inputPaths: [base.videoPath],
        allowedOutputPaths: options.allowedOutputPaths,
      })
    : undefined;

  const needsScaleOrCrop =
    spec.width !== null &&
    spec.height !== null &&
    (spec.width !== meta.width || spec.height !== meta.height);

  const canStreamCopy =
    preset === "source" &&
    quality === "high" &&
    (!options.encoder || options.encoder === "auto");

  let encoderUsed: ConcreteVideoEncoder | "copy" = "copy";
  let hardwareAccelerated = false;

  if (canStreamCopy) {
    await runProcess("ffmpeg", [
      "-nostdin",
      "-y",
      "-v",
      "error",
      "-i",
      base.videoPath,
      "-c",
      "copy",
      "-movflags",
      "+faststart",
      targetMp4,
    ]);
  } else {
    const targetW = spec.width ?? meta.width;
    const targetH = spec.height ?? meta.height;
    const targetFps = spec.fps ?? Math.max(24, Math.min(60, Math.round(meta.fps || 30)));

    let faceCenterX: number | undefined;
    let faceCenterY: number | undefined;
    if (needsScaleOrCrop && fitMode === "cover") {
      const faces = await readFaceTrack(ws).catch(() => undefined);
      const primary = faces?.tracks.find(
        (t) => t.trackId === faces.primaryTrackId,
      );
      if (primary) {
        faceCenterX = primary.medianCenterX;
        faceCenterY = primary.medianCenterY;
      }
    }

    const filterInfo = needsScaleOrCrop
      ? buildAspectFitFilter({
          sourceWidth: meta.width,
          sourceHeight: meta.height,
          targetWidth: targetW,
          targetHeight: targetH,
          targetFps,
          fitMode,
          faceCenterX,
          faceCenterY,
        })
      : {
          filterComplex: `[0:v]setsar=1,fps=${targetFps}[vpre]`,
          videoOutLabel: "[vpre]",
        };

    const audioBitrate = quality === "compact" ? "128k" : "192k";
    const safeThreads = computeSafeFfmpegThreads();

    const encodeRes = await runFfmpegEncodeWithFallback({
      requestedEncoder: options.encoder ?? "auto",
      quality,
      threads: safeThreads,
      allowVaapi: true,
      buildArgs: (encSpec) => {
        const finalFilter = encSpec.vaapiFilterSuffix
          ? `${filterInfo.filterComplex};\n${filterInfo.videoOutLabel}${encSpec.vaapiFilterSuffix.replace(/^,/, "")}[vout]`
          : `${filterInfo.filterComplex};\n${filterInfo.videoOutLabel}format=yuv420p[vout]`;

        const args: string[] = [
          "-nostdin",
          "-y",
          "-v",
          "error",
          ...encSpec.inputPrefixArgs,
          "-i",
          base.videoPath,
          "-filter_complex",
          finalFilter,
          "-map",
          "[vout]",
        ];

        if (meta.hasAudio) {
          args.push("-map", "0:a?", "-c:a", "aac", "-b:a", audioBitrate);
        } else {
          args.push("-an");
        }

        args.push(...encSpec.videoArgs, "-movflags", "+faststart", targetMp4);
        return args;
      },
    });

    encoderUsed = encodeRes.encoderUsed;
    hardwareAccelerated = encodeRes.hardware;
  }

  if (explicitCopyOut && path.resolve(explicitCopyOut) !== path.resolve(targetMp4)) {
    await mkdir(path.dirname(explicitCopyOut), { recursive: true });
    await copyFile(targetMp4, explicitCopyOut);
  }

  // Optional sidecar subtitles (.srt / .vtt)
  let srtPath: string | undefined;
  let vttPath: string | undefined;
  const wantSrt = Boolean(options.includeSrt);
  const wantVtt = Boolean(options.includeVtt);
  let alignedTranscript = null;

  if (existsSync(paths.transcriptJson)) {
    alignedTranscript = await getVersionAlignedTranscript(ws, base.node.id)
      .then((a) => a.transcript)
      .catch(() => null);
  }

  if ((wantSrt || wantVtt) && alignedTranscript) {
    const subRes = await exportSubtitles({
      workspaceDir: ws,
      versionId: base.node.id,
      format: wantSrt && wantVtt ? "both" : wantSrt ? "srt" : "vtt",
      outputDir: paths.exportsDir,
      baseName: fileStem,
    });
    srtPath = subRes.srtPath;
    vttPath = subRes.vttPath;
  }

  // Optional thumbnail frame extraction
  let thumbnailPath: string | undefined;
  if (options.thumbnailTimeMs !== undefined) {
    const thumb = await extractThumbnail({
      workspaceDir: ws,
      versionId: base.node.id,
      timeMs: options.thumbnailTimeMs,
      outputPath: path.join(paths.exportsDir, `${fileStem}-thumb.png`),
    });
    thumbnailPath = thumb.outputPath;
  }

  const outMeta = await probeVideoMetadata(targetMp4, { requireAudio: false });
  const outStat = await stat(targetMp4);

  return {
    workspaceDir: ws,
    versionId: base.node.id,
    preset,
    quality,
    encoderUsed,
    hardwareAccelerated,
    outputPath: targetMp4,
    relativePath: path.relative(ws, targetMp4).split(path.sep).join("/"),
    ...(explicitCopyOut ? { exportedCopyPath: explicitCopyOut } : {}),
    width: outMeta.width,
    height: outMeta.height,
    fps: outMeta.fps,
    durationMs: outMeta.durationMs,
    sizeBytes: outStat.size,
    ...(srtPath ? { srtPath } : {}),
    ...(vttPath ? { vttPath } : {}),
    ...(thumbnailPath ? { thumbnailPath } : {}),
    socialCopy: generateStarterSocialCopy(alignedTranscript, preset),
  };
}

export interface WorkspaceExportFile {
  fileName: string;
  relativePath: string;
  absolutePath: string;
  kind: "video" | "subtitle" | "image" | "other";
  sizeBytes: number;
  updatedAt: string;
  downloadUrl: string;
}

export async function listWorkspaceExports(
  workspaceDir: string,
): Promise<WorkspaceExportFile[]> {
  const ws = path.resolve(workspaceDir);
  const exportsDir = workspacePaths(ws).exportsDir;
  if (!existsSync(exportsDir)) {
    return [];
  }
  const names = await readdir(exportsDir);
  const items: WorkspaceExportFile[] = [];
  for (const fileName of names) {
    if (fileName.startsWith(".")) continue;
    const abs = path.join(exportsDir, fileName);
    const st = await stat(abs).catch(() => null);
    if (!st || !st.isFile()) continue;
    const ext = path.extname(fileName).toLowerCase();
    const kind: WorkspaceExportFile["kind"] =
      ext === ".mp4" || ext === ".mov" || ext === ".webm"
        ? "video"
        : ext === ".srt" || ext === ".vtt"
          ? "subtitle"
          : ext === ".png" || ext === ".jpg" || ext === ".jpeg" || ext === ".webp"
            ? "image"
            : "other";
    items.push({
      fileName,
      relativePath: `exports/${fileName}`,
      absolutePath: abs,
      kind,
      sizeBytes: st.size,
      updatedAt: st.mtime.toISOString(),
      downloadUrl: `/api/export/download/${encodeURIComponent(fileName)}`,
    });
  }
  items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return items;
}
