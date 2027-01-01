import { existsSync } from "node:fs";
import type { ExportQuality, VideoEncoderKind } from "@shilp/core";
import { computeSafeFfmpegThreads, runProcess } from "./ffmpeg.js";

export type ConcreteVideoEncoder = Exclude<VideoEncoderKind, "auto">;

export interface DetectedEncoderInfo {
  encoder: ConcreteVideoEncoder;
  label: string;
  available: boolean;
  hardware: boolean;
  device?: string;
  detail?: string;
}

export interface VideoEncoderDetectionResult {
  preferred: DetectedEncoderInfo;
  dropInPreferred: DetectedEncoderInfo;
  encoders: DetectedEncoderInfo[];
}

export interface BuiltH264EncodeSpec {
  encoder: ConcreteVideoEncoder;
  hardware: boolean;
  inputPrefixArgs: string[];
  videoArgs: string[];
  /**
   * For VAAPI, must be appended to the final video filter chain before encoding
   * (e.g. `,format=nv12,hwupload`). Undefined for software, NVENC, VideoToolbox, QSV.
   */
  vaapiFilterSuffix?: string;
}

const ENCODER_META: Record<
  ConcreteVideoEncoder,
  { label: string; hardware: boolean }
> = {
  h264_nvenc: { label: "NVIDIA NVENC (GPU)", hardware: true },
  h264_videotoolbox: { label: "Apple VideoToolbox (GPU)", hardware: true },
  h264_vaapi: { label: "VA-API (GPU)", hardware: true },
  h264_qsv: { label: "Intel Quick Sync (GPU)", hardware: true },
  libx264: { label: "x264 (CPU)", hardware: false },
};

let cachedDetection: VideoEncoderDetectionResult | null = null;

export function resetVideoEncoderCache(): void {
  cachedDetection = null;
}

function normalizeEnvEncoder(
  raw: string | undefined,
): VideoEncoderKind | null {
  if (!raw) return null;
  const norm = raw.trim().toLowerCase();
  if (!norm || norm === "auto") return "auto";
  if (norm === "libx264" || norm === "x264" || norm === "cpu") return "libx264";
  if (norm === "nvenc" || norm === "h264_nvenc") return "h264_nvenc";
  if (norm === "videotoolbox" || norm === "h264_videotoolbox" || norm === "vt") {
    return "h264_videotoolbox";
  }
  if (norm === "vaapi" || norm === "h264_vaapi") return "h264_vaapi";
  if (norm === "qsv" || norm === "h264_qsv") return "h264_qsv";
  return null;
}

function findVaapiDevice(): string | undefined {
  for (const candidate of [
    process.env.SHILP_VAAPI_DEVICE,
    "/dev/dri/renderD128",
    "/dev/dri/renderD129",
  ]) {
    if (candidate && existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

async function probeSingleEncoder(
  encoder: ConcreteVideoEncoder,
  listedEncoders: Set<string>,
): Promise<DetectedEncoderInfo> {
  const meta = ENCODER_META[encoder];
  if (encoder === "libx264") {
    const ok = listedEncoders.has("libx264");
    return {
      encoder,
      label: meta.label,
      available: ok,
      hardware: false,
      detail: ok ? "Software H.264 encoder available" : "libx264 not listed by ffmpeg",
    };
  }

  if (!listedEncoders.has(encoder)) {
    return {
      encoder,
      label: meta.label,
      available: false,
      hardware: true,
      detail: "Not compiled into installed ffmpeg",
    };
  }

  if (encoder === "h264_vaapi") {
    const device = findVaapiDevice();
    if (!device) {
      return {
        encoder,
        label: meta.label,
        available: false,
        hardware: true,
        detail: "No /dev/dri/renderD* device found",
      };
    }
    try {
      await runProcess("ffmpeg", [
        "-nostdin",
        "-hide_banner",
        "-v",
        "error",
        "-vaapi_device",
        device,
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=256x256:r=25:d=0.08",
        "-vf",
        "format=nv12,hwupload",
        "-c:v",
        "h264_vaapi",
        "-f",
        "null",
        "-",
      ]);
      return {
        encoder,
        label: meta.label,
        available: true,
        hardware: true,
        device,
        detail: `Verified on ${device}`,
      };
    } catch (err) {
      return {
        encoder,
        label: meta.label,
        available: false,
        hardware: true,
        device,
        detail: err instanceof Error ? err.message.slice(0, 120) : "Probe failed",
      };
    }
  }

  try {
    const pixFmt = encoder === "h264_qsv" ? "nv12" : "yuv420p";
    await runProcess("ffmpeg", [
      "-nostdin",
      "-hide_banner",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=black:s=256x256:r=25:d=0.08",
      "-pix_fmt",
      pixFmt,
      "-c:v",
      encoder,
      "-f",
      "null",
      "-",
    ]);
    return {
      encoder,
      label: meta.label,
      available: true,
      hardware: true,
      detail: "Verified with 1-frame hardware encode",
    };
  } catch (err) {
    return {
      encoder,
      label: meta.label,
      available: false,
      hardware: true,
      detail: err instanceof Error ? err.message.slice(0, 120) : "Probe failed",
    };
  }
}

/**
 * Probes FFmpeg for genuinely working hardware H.264 encoders on this machine
 * via a tiny 1-frame lavfi encode (never blindly trusting `ffmpeg -encoders`).
 */
export async function detectVideoEncoders(options?: {
  force?: boolean;
}): Promise<VideoEncoderDetectionResult> {
  if (cachedDetection && !options?.force) {
    return cachedDetection;
  }

  const listed = new Set<string>();
  try {
    const { stdout } = await runProcess("ffmpeg", ["-hide_banner", "-encoders"]);
    const text = stdout.toString("utf8");
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*V\S+\s+(\S+)/);
      if (m?.[1]) {
        listed.add(m[1]);
      }
    }
  } catch {
    // ffmpeg unavailable — return libx264 fallback marked unavailable.
    const fallback: DetectedEncoderInfo = {
      encoder: "libx264",
      label: ENCODER_META.libx264.label,
      available: false,
      hardware: false,
      detail: "ffmpeg unavailable",
    };
    return {
      preferred: fallback,
      dropInPreferred: fallback,
      encoders: [fallback],
    };
  }

  const order: ConcreteVideoEncoder[] =
    process.platform === "darwin"
      ? ["h264_videotoolbox", "libx264"]
      : ["h264_nvenc", "h264_vaapi", "h264_qsv", "libx264"];

  const encoders: DetectedEncoderInfo[] = [];
  for (const enc of order) {
    encoders.push(await probeSingleEncoder(enc, listed));
  }

  const cpuFallback =
    encoders.find((e) => e.encoder === "libx264") ?? {
      encoder: "libx264" as const,
      label: ENCODER_META.libx264.label,
      available: true,
      hardware: false,
    };

  const envPref = normalizeEnvEncoder(process.env.SHILP_VIDEO_ENCODER);
  const envMatch =
    envPref && envPref !== "auto"
      ? encoders.find((e) => e.encoder === envPref && e.available)
      : undefined;

  const preferred =
    envMatch ?? encoders.find((e) => e.available) ?? cpuFallback;

  // Drop-in encoders accept standard software yuv420p/nv12 frames without VAAPI hwupload filter rewriting.
  const dropInPreferred =
    (envMatch && envMatch.encoder !== "h264_vaapi" ? envMatch : undefined) ??
    encoders.find((e) => e.available && e.encoder !== "h264_vaapi") ??
    cpuFallback;

  const result: VideoEncoderDetectionResult = {
    preferred,
    dropInPreferred,
    encoders,
  };
  cachedDetection = result;
  return result;
}

export function buildH264EncodeArgs(
  encoder: ConcreteVideoEncoder,
  options: {
    quality?: ExportQuality;
    crf?: number;
    threads?: number;
    vaapiDevice?: string;
  } = {},
): BuiltH264EncodeSpec {
  const quality = options.quality ?? "balanced";
  const safeThreads = options.threads ?? computeSafeFfmpegThreads();

  if (encoder === "h264_nvenc") {
    const cq =
      options.crf ??
      (quality === "high" ? 17 : quality === "compact" ? 24 : 19);
    const preset = quality === "high" ? "p5" : quality === "compact" ? "p3" : "p4";
    return {
      encoder,
      hardware: true,
      inputPrefixArgs: [],
      videoArgs: [
        "-c:v",
        "h264_nvenc",
        "-preset",
        preset,
        "-rc",
        "vbr",
        "-cq",
        String(cq),
        "-b:v",
        "0",
        "-pix_fmt",
        "yuv420p",
      ],
    };
  }

  if (encoder === "h264_videotoolbox") {
    const qv = quality === "high" ? 75 : quality === "compact" ? 55 : 65;
    return {
      encoder,
      hardware: true,
      inputPrefixArgs: [],
      videoArgs: [
        "-c:v",
        "h264_videotoolbox",
        "-q:v",
        String(qv),
        "-pix_fmt",
        "yuv420p",
      ],
    };
  }

  if (encoder === "h264_qsv") {
    const gq =
      options.crf ??
      (quality === "high" ? 18 : quality === "compact" ? 25 : 21);
    return {
      encoder,
      hardware: true,
      inputPrefixArgs: [],
      videoArgs: [
        "-c:v",
        "h264_qsv",
        "-preset",
        "faster",
        "-global_quality",
        String(gq),
        "-pix_fmt",
        "nv12",
      ],
    };
  }

  if (encoder === "h264_vaapi") {
    const device = options.vaapiDevice ?? findVaapiDevice() ?? "/dev/dri/renderD128";
    const qp =
      options.crf ??
      (quality === "high" ? 18 : quality === "compact" ? 25 : 21);
    return {
      encoder,
      hardware: true,
      inputPrefixArgs: ["-vaapi_device", device],
      vaapiFilterSuffix: ",format=nv12,hwupload",
      videoArgs: ["-c:v", "h264_vaapi", "-qp", String(qp)],
    };
  }

  const crf =
    options.crf ??
    (quality === "high" ? 16 : quality === "compact" ? 23 : 18);
  const preset = quality === "high" ? "medium" : quality === "compact" ? "veryfast" : "fast";
  return {
    encoder: "libx264",
    hardware: false,
    inputPrefixArgs: [],
    videoArgs: [
      "-c:v",
      "libx264",
      "-threads",
      String(safeThreads),
      "-preset",
      preset,
      "-crf",
      String(crf),
      "-pix_fmt",
      "yuv420p",
    ],
  };
}

/**
 * Resolves the best drop-in H.264 encoder for software filtergraphs (NVENC,
 * VideoToolbox, QSV, or libx264). Respects `SHILP_VIDEO_ENCODER`.
 */
export async function resolveDropInH264Spec(options?: {
  requested?: VideoEncoderKind;
  quality?: ExportQuality;
  crf?: number;
  threads?: number;
}): Promise<BuiltH264EncodeSpec> {
  const req =
    options?.requested && options.requested !== "auto"
      ? options.requested
      : undefined;
  const detected = await detectVideoEncoders();

  if (req && req !== "h264_vaapi") {
    const found = detected.encoders.find(
      (e) => e.encoder === req && e.available,
    );
    if (found) {
      return buildH264EncodeArgs(found.encoder, options);
    }
    return buildH264EncodeArgs("libx264", options);
  }

  return buildH264EncodeArgs(detected.dropInPreferred.encoder, options);
}

/**
 * Runs an FFmpeg encode using a preferred hardware encoder, automatically
 * falling back to `libx264` if the GPU encoder rejects the job (e.g. driver
 * limit or unusual frame size).
 */
export async function runFfmpegEncodeWithFallback(params: {
  buildArgs: (spec: BuiltH264EncodeSpec) => string[];
  requestedEncoder?: VideoEncoderKind;
  quality?: ExportQuality;
  crf?: number;
  threads?: number;
  allowVaapi?: boolean;
}): Promise<{ encoderUsed: ConcreteVideoEncoder; hardware: boolean }> {
  const detected = await detectVideoEncoders();
  let chosenInfo: DetectedEncoderInfo;

  if (params.requestedEncoder && params.requestedEncoder !== "auto") {
    const match = detected.encoders.find(
      (e) => e.encoder === params.requestedEncoder && e.available,
    );
    chosenInfo =
      match && (params.allowVaapi || match.encoder !== "h264_vaapi")
        ? match
        : {
            encoder: "libx264",
            label: ENCODER_META.libx264.label,
            available: true,
            hardware: false,
          };
  } else {
    chosenInfo = params.allowVaapi
      ? detected.preferred
      : detected.dropInPreferred;
  }

  const primarySpec = buildH264EncodeArgs(chosenInfo.encoder, {
    quality: params.quality,
    crf: params.crf,
    threads: params.threads,
    vaapiDevice: chosenInfo.device,
  });

  try {
    await runProcess("ffmpeg", params.buildArgs(primarySpec));
    return { encoderUsed: primarySpec.encoder, hardware: primarySpec.hardware };
  } catch (err) {
    if (!primarySpec.hardware) {
      throw err;
    }
    const fallbackSpec = buildH264EncodeArgs("libx264", {
      quality: params.quality,
      crf: params.crf,
      threads: params.threads,
    });
    await runProcess("ffmpeg", params.buildArgs(fallbackSpec));
    return { encoderUsed: "libx264", hardware: false };
  }
}
