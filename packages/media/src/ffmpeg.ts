import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  MediaMetadata,
  PlannedSegment,
  RenderOptions,
} from "@shilp/core";

export const MISSING_FFMPEG_ERROR =
  "ffmpeg and ffprobe are required on PATH.";
export const NO_AUDIO_STREAM_ERROR = "No audio stream found in input video.";

/**
 * Returns a desktop-safe FFmpeg thread count so heavy H.264/4K encodes do not
 * saturate every CPU core and freeze the OS compositor. Honors `SHILP_FFMPEG_THREADS`.
 */
export function computeSafeFfmpegThreads(
  cpuCount = Math.max(1, os.cpus().length),
  envOverride = process.env.SHILP_FFMPEG_THREADS,
): number {
  if (envOverride !== undefined && envOverride.trim() !== "") {
    const parsed = Number(envOverride.trim());
    if (Number.isInteger(parsed) && parsed >= 1) {
      return Math.min(64, parsed);
    }
  }
  if (cpuCount <= 2) return 1;
  if (cpuCount <= 4) return 2;
  return Math.max(2, Math.min(8, Math.floor(cpuCount / 2)));
}

export interface CommandResult {
  stdout: Buffer;
  stderr: string;
}

export function runProcess(
  command: string,
  args: string[],
  options?: { cwd?: string },
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options?.cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));

    child.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") {
        reject(new Error(MISSING_FFMPEG_ERROR));
        return;
      }
      reject(err);
    });

    child.on("close", (code) => {
      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      if (code !== 0) {
        reject(
          new Error(
            `${command} exited with code ${code}: ${stderr.trim().slice(-800)}`,
          ),
        );
        return;
      }
      resolve({
        stdout: Buffer.concat(stdoutChunks),
        stderr,
      });
    });
  });
}

export async function assertFfmpegAvailable(): Promise<void> {
  try {
    await runProcess("ffmpeg", ["-version"]);
    await runProcess("ffprobe", ["-version"]);
  } catch (err) {
    if (err instanceof Error && err.message === MISSING_FFMPEG_ERROR) {
      throw err;
    }
    throw new Error(MISSING_FFMPEG_ERROR);
  }
}

function parseFrameRate(rateStr: string | undefined): number {
  if (!rateStr || rateStr === "0/0") {
    return 30;
  }
  const parts = rateStr.split("/");
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0 && num > 0) {
      return Math.round((num / den) * 1000) / 1000;
    }
  }
  const direct = Number(rateStr);
  return Number.isFinite(direct) && direct > 0 ? direct : 30;
}

interface FfprobeSideData {
  side_data_type?: string;
  rotation?: number | string;
}

export interface FfprobeVideoStreamLike {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  sample_rate?: string;
  channels?: number;
  duration?: string;
  tags?: {
    rotate?: string;
  };
  side_data_list?: FfprobeSideData[];
}

/**
 * Resolves effective display dimensions for a video stream, swapping width and
 * height when container metadata specifies a ±90° or ±270° rotation (common on
 * vertical smartphone 4K/1080p footage where FFmpeg auto-rotates on decode).
 */
export function resolveDisplayDimensions(
  stream: Pick<FfprobeVideoStreamLike, "width" | "height" | "tags" | "side_data_list">,
  fallbackWidth = 1920,
  fallbackHeight = 1080,
): { width: number; height: number; rotation: number } {
  const rawW = stream.width ?? fallbackWidth;
  const rawH = stream.height ?? fallbackHeight;

  let rotation = 0;
  if (Array.isArray(stream.side_data_list)) {
    for (const sd of stream.side_data_list) {
      if (sd && sd.rotation !== undefined) {
        const parsed = Number(sd.rotation);
        if (Number.isFinite(parsed)) {
          rotation = parsed;
          break;
        }
      }
    }
  }
  if (rotation === 0 && stream.tags?.rotate !== undefined) {
    const parsed = Number(stream.tags.rotate);
    if (Number.isFinite(parsed)) {
      rotation = parsed;
    }
  }

  const normalizedQuarterTurns = Math.abs(Math.round(rotation)) % 180;
  if (normalizedQuarterTurns === 90) {
    return { width: rawH, height: rawW, rotation };
  }
  return { width: rawW, height: rawH, rotation };
}

interface FfprobeJson {
  streams?: FfprobeVideoStreamLike[];
  format?: {
    duration?: string;
  };
}

export async function probeVideoMetadata(
  videoPath: string,
  options: { requireAudio?: boolean } = {},
): Promise<MediaMetadata> {
  await assertFfmpegAvailable();
  const absPath = path.resolve(videoPath);
  const { stdout } = await runProcess("ffprobe", [
    "-v",
    "error",
    "-print_format",
    "json",
    "-show_format",
    "-show_streams",
    absPath,
  ]);

  const parsed = JSON.parse(stdout.toString("utf8")) as FfprobeJson;
  const streams = parsed.streams ?? [];
  const videoStream = streams.find((s) => s.codec_type === "video");
  const audioStream = streams.find((s) => s.codec_type === "audio");

  if (!videoStream) {
    throw new Error(`No video stream found in ${absPath}.`);
  }
  const requireAudio = options.requireAudio ?? true;
  if (requireAudio && !audioStream) {
    throw new Error(NO_AUDIO_STREAM_ERROR);
  }

  const durationSec = Number(
    parsed.format?.duration ??
      videoStream.duration ??
      audioStream?.duration ??
      0,
  );
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    throw new Error(`Unable to determine media duration for ${absPath}.`);
  }

  const displayDims = resolveDisplayDimensions(videoStream);

  return {
    sourcePath: absPath,
    durationMs: Math.round(durationSec * 1000),
    width: displayDims.width,
    height: displayDims.height,
    fps: parseFrameRate(videoStream.avg_frame_rate ?? videoStream.r_frame_rate),
    videoCodec: videoStream.codec_name ?? "unknown",
    audioCodec: audioStream?.codec_name ?? "none",
    audioSampleRate: Number(audioStream?.sample_rate ?? 48000),
    audioChannels: audioStream?.channels ?? 1,
    hasAudio: Boolean(audioStream),
  };
}

export async function probeMedia(videoPath: string): Promise<MediaMetadata> {
  return probeVideoMetadata(videoPath, { requireAudio: true });
}

/**
 * Extracts mono 16 kHz signed 16-bit little-endian PCM directly to a Buffer for RMS analysis.
 */
export async function extractMonoPcm16(
  videoPath: string,
  sampleRate = 16000,
): Promise<Buffer> {
  await assertFfmpegAvailable();
  const { stdout } = await runProcess("ffmpeg", [
    "-v",
    "error",
    "-i",
    path.resolve(videoPath),
    "-vn",
    "-ac",
    "1",
    "-ar",
    String(sampleRate),
    "-f",
    "s16le",
    "-acodec",
    "pcm_s16le",
    "pipe:1",
  ]);
  return stdout;
}

/**
 * Extracts mono 16 kHz FLAC audio to a file for fast, lossless Deepgram upload.
 */
export async function extractAsrAudioFlac(
  videoPath: string,
  outputPath: string,
  sampleRate = 16000,
): Promise<string> {
  await assertFfmpegAvailable();
  const absOut = path.resolve(outputPath);
  await runProcess("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-i",
    path.resolve(videoPath),
    "-vn",
    "-ac",
    "1",
    "-ar",
    String(sampleRate),
    "-c:a",
    "flac",
    absOut,
  ]);
  return absOut;
}

function fmtSec(ms: number): string {
  return (ms / 1000).toFixed(4);
}

export interface LoudnormMeasurement {
  inputI: string;
  inputTp: string;
  inputLra: string;
  inputThresh: string;
  targetOffset: string;
}

export interface BuiltFilterGraph {
  filterComplex: string;
  videoOutLabel: string;
  audioOutLabel: string;
}

export interface FilterGraphExtras {
  targetFps?: number;
  loudnorm?: LoudnormMeasurement | null;
  audioInputIndex?: number;
  scaleTo?: { width: number; height: number } | null;
}

function computeBoundaryFadesMs(
  segments: PlannedSegment[],
  crossfadeMs: number,
): number[] {
  const fades: number[] = [];
  for (let i = 0; i < segments.length - 1; i++) {
    const left = segments[i]!;
    const right = segments[i + 1]!;
    const maxAllowed = Math.floor(
      Math.min(left.durationMs / 3, right.durationMs / 3),
    );
    fades.push(Math.max(0, Math.min(crossfadeMs, maxAllowed)));
  }
  return fades;
}

function buildAudioJoinLines(
  segments: PlannedSegment[],
  sourceDurationMs: number,
  options: RenderOptions,
  audioInputIndex = 0,
): { lines: string[]; joinedLabel: string; totalDurationMs: number } {
  const lines: string[] = [];
  const totalDurationMs = segments.reduce((sum, s) => sum + s.durationMs, 0);
  const audioIn = `[${audioInputIndex}:a]`;

  if (segments.length === 1) {
    const seg = segments[0]!;
    lines.push(
      `${audioIn}atrim=start=${fmtSec(seg.startMs)}:end=${fmtSec(seg.endMs)},asetpts=PTS-STARTPTS[amixed]`,
    );
    return { lines, joinedLabel: "[amixed]", totalDurationMs };
  }

  const n = segments.length;
  const boundaryFadeMs = computeBoundaryFadesMs(segments, options.crossfadeMs);

  for (let i = 0; i < n; i++) {
    const seg = segments[i]!;
    const leftPadMs = i > 0 ? boundaryFadeMs[i - 1]! / 2 : 0;
    const rightPadMs = i < n - 1 ? boundaryFadeMs[i]! / 2 : 0;
    const aStartMs = Math.max(0, seg.startMs - leftPadMs);
    const aEndMs = Math.min(sourceDurationMs, seg.endMs + rightPadMs);
    lines.push(
      `${audioIn}atrim=start=${fmtSec(aStartMs)}:end=${fmtSec(aEndMs)},asetpts=PTS-STARTPTS[a${i}]`,
    );
  }

  let prevLabel = "[a0]";
  for (let i = 1; i < n; i++) {
    const fadeMs = boundaryFadeMs[i - 1]!;
    const outLabel = i === n - 1 ? "[amixed]" : `[ax${i}]`;
    if (fadeMs > 0) {
      // Equal-power quarter-sine crossfade prevents a perceived -3 dB dip at the cut midpoint.
      lines.push(
        `${prevLabel}[a${i}]acrossfade=d=${fmtSec(fadeMs)}:c1=qsin:c2=qsin${outLabel}`,
      );
    } else {
      lines.push(`${prevLabel}[a${i}]concat=n=2:v=0:a=1${outLabel}`);
    }
    prevLabel = outLabel;
  }

  return { lines, joinedLabel: "[amixed]", totalDurationMs };
}

function buildEdgeFadeSuffix(totalDurationMs: number): string {
  const fadeInMs = 15;
  const fadeOutMs = 40;
  if (totalDurationMs < fadeOutMs * 4) {
    return "";
  }
  const fadeOutStartMs = Math.max(0, totalDurationMs - fadeOutMs);
  return `,atrim=duration=${fmtSec(totalDurationMs)},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=${fmtSec(fadeInMs)},afade=t=out:st=${fmtSec(fadeOutStartMs)}:d=${fmtSec(fadeOutMs)}`;
}

/**
 * Pure builder for pass-1 loudnorm measurement (audio only).
 */
export function buildLoudnormMeasureFilterGraph(
  segments: PlannedSegment[],
  sourceDurationMs: number,
  options: RenderOptions,
): string {
  const { lines, joinedLabel } = buildAudioJoinLines(
    segments,
    sourceDurationMs,
    options,
  );
  lines.push(
    `${joinedLabel}loudnorm=I=${options.targetLufs}:TP=-1.5:LRA=11:print_format=json[ameasured]`,
  );
  return lines.join(";\n");
}

export function parseLoudnormJson(stderr: string): LoudnormMeasurement | null {
  const matches = stderr.match(/\{[\s\S]*?"input_i"[\s\S]*?\}/g);
  if (!matches || matches.length === 0) {
    return null;
  }
  try {
    const parsed = JSON.parse(matches[matches.length - 1]!) as Record<
      string,
      unknown
    >;
    const inputI = String(parsed.input_i ?? "");
    const inputTp = String(parsed.input_tp ?? "");
    const inputLra = String(parsed.input_lra ?? "");
    const inputThresh = String(parsed.input_thresh ?? "");
    const targetOffset = String(parsed.target_offset ?? "");

    if (
      !Number.isFinite(Number(inputI)) ||
      !Number.isFinite(Number(inputTp)) ||
      !Number.isFinite(Number(inputLra)) ||
      !Number.isFinite(Number(inputThresh)) ||
      !Number.isFinite(Number(targetOffset))
    ) {
      return null;
    }

    return { inputI, inputTp, inputLra, inputThresh, targetOffset };
  } catch {
    return null;
  }
}

/**
 * Pure builder for a zero-drift FFmpeg filter_complex graph with equal-power
 * crossfades, optional CFR normalization, edge micro-fades, and two-pass linear loudnorm.
 */
export function buildRoughCutFilterGraph(
  segments: PlannedSegment[],
  sourceDurationMs: number,
  options: RenderOptions,
  extras: FilterGraphExtras = {},
): BuiltFilterGraph {
  if (segments.length === 0) {
    throw new Error("Cannot build filter graph with zero segments.");
  }

  const lines: string[] = [];
  const scaleSuffix =
    extras.scaleTo && extras.scaleTo.width > 0 && extras.scaleTo.height > 0
      ? `,scale=${extras.scaleTo.width}:${extras.scaleTo.height}:flags=lanczos,setsar=1`
      : "";
  const fpsSuffix =
    extras.targetFps && extras.targetFps > 0
      ? `,fps=${Math.round(extras.targetFps)}`
      : "";

  if (segments.length === 1) {
    const seg = segments[0]!;
    lines.push(
      `[0:v]trim=start=${fmtSec(seg.startMs)}:end=${fmtSec(seg.endMs)},setpts=PTS-STARTPTS${scaleSuffix}${fpsSuffix}[vout]`,
    );
  } else {
    // Stream kept frames in O(1) RAM via single-pass `select` + exact per-segment
    // timestamp shift (`setpts`) instead of N-way `[0:v]trim` + `concat=n=N`
    // (which inserts an implicit `split=N` that buffers uncompressed 4K frames in RAM).
    let keptBeforeMs = 0;
    const selectTerms: string[] = [];
    const offsetTerms: string[] = [];
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]!;
      const startSec = fmtSec(seg.startMs);
      const endSec = fmtSec(seg.endMs);
      const endOp = i === segments.length - 1 ? "lte" : "lt";
      const removedBeforeSec = fmtSec(Math.max(0, seg.startMs - keptBeforeMs));
      selectTerms.push(`gte(t,${startSec})*${endOp}(t,${endSec})`);
      offsetTerms.push(
        `${removedBeforeSec}*gte(T,${startSec})*${endOp}(T,${endSec})`,
      );
      keptBeforeMs += seg.durationMs;
    }
    lines.push(
      `[0:v]select='${selectTerms.join("+")}',setpts='(T-(${offsetTerms.join("+")}))/TB'${scaleSuffix}${fpsSuffix}[vout]`,
    );
  }

  const { lines: audioLines, joinedLabel, totalDurationMs } =
    buildAudioJoinLines(
      segments,
      sourceDurationMs,
      options,
      extras.audioInputIndex ?? 0,
    );
  lines.push(...audioLines);

  const edgeFade = buildEdgeFadeSuffix(totalDurationMs);

  if (options.normalizeAudio) {
    const m = extras.loudnorm;
    const loudnormFilter = m
      ? `loudnorm=I=${options.targetLufs}:TP=-1.5:LRA=11:measured_I=${m.inputI}:measured_TP=${m.inputTp}:measured_LRA=${m.inputLra}:measured_thresh=${m.inputThresh}:offset=${m.targetOffset}:linear=true`
      : `loudnorm=I=${options.targetLufs}:TP=-1.5:LRA=11`;
    lines.push(`${joinedLabel}${loudnormFilter}${edgeFade}[aout]`);
  } else {
    lines.push(`${joinedLabel}anull${edgeFade}[aout]`);
  }

  return {
    filterComplex: lines.join(";\n"),
    videoOutLabel: "[vout]",
    audioOutLabel: "[aout]",
  };
}

export async function measureLoudnormPass1(params: {
  sourcePath: string;
  measureFilterScriptPath: string;
  segments: PlannedSegment[];
  sourceDurationMs: number;
  options: RenderOptions;
}): Promise<LoudnormMeasurement | null> {
  const filterGraph = buildLoudnormMeasureFilterGraph(
    params.segments,
    params.sourceDurationMs,
    params.options,
  );
  await writeFile(params.measureFilterScriptPath, `${filterGraph}\n`, "utf8");

  const { stderr } = await runProcess("ffmpeg", [
    "-y",
    "-hide_banner",
    "-loglevel",
    "info",
    "-vn",
    "-i",
    path.resolve(params.sourcePath),
    "-filter_complex_script",
    path.resolve(params.measureFilterScriptPath),
    "-map",
    "[ameasured]",
    "-f",
    "null",
    "-",
  ]);

  return parseLoudnormJson(stderr);
}

export async function renderSegmentsWithFfmpeg(params: {
  sourcePath: string;
  outputPath: string;
  filterScriptPath: string;
  segments: PlannedSegment[];
  sourceDurationMs: number;
  options: RenderOptions;
  targetFps?: number;
  scaleTo?: { width: number; height: number } | null;
}): Promise<void> {
  await assertFfmpegAvailable();

  let measuredLoudnorm: LoudnormMeasurement | null = null;
  if (params.options.normalizeAudio) {
    const measurePath = `${params.filterScriptPath}.measure.txt`;
    measuredLoudnorm = await measureLoudnormPass1({
      sourcePath: params.sourcePath,
      measureFilterScriptPath: measurePath,
      segments: params.segments,
      sourceDurationMs: params.sourceDurationMs,
      options: params.options,
    }).catch(() => null);
  }

  const built = buildRoughCutFilterGraph(
    params.segments,
    params.sourceDurationMs,
    params.options,
    {
      targetFps: params.targetFps,
      loudnorm: measuredLoudnorm,
      audioInputIndex: 1,
      scaleTo: params.scaleTo,
    },
  );
  await writeFile(params.filterScriptPath, `${built.filterComplex}\n`, "utf8");

  const safeThreads = computeSafeFfmpegThreads();
  const absSource = path.resolve(params.sourcePath);
  const { runFfmpegEncodeWithFallback } = await import("./hwaccel.js");

  await runFfmpegEncodeWithFallback({
    threads: safeThreads,
    buildArgs: (encSpec) => [
      "-y",
      "-v",
      "error",
      "-threads",
      String(safeThreads),
      "-an",
      "-i",
      absSource,
      "-vn",
      "-i",
      absSource,
      "-filter_complex_script",
      path.resolve(params.filterScriptPath),
      "-map",
      built.videoOutLabel,
      "-map",
      built.audioOutLabel,
      "-fps_mode",
      "cfr",
      ...encSpec.videoArgs,
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-shortest",
      "-movflags",
      "+faststart",
      path.resolve(params.outputPath),
    ],
  });
}
