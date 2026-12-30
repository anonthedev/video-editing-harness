import { computeWorkingDimensions } from "./hyperframes.js";

export interface AssemblyClipInput {
  index: number;
  width: number;
  height: number;
  fps: number;
  durationMs: number;
  hasAudio: boolean;
  inMs?: number;
  outMs?: number;
}

export interface BuiltClipAssemblyGraph {
  filterComplex: string;
  videoOutLabel: string;
  audioOutLabel: string;
  targetWidth: number;
  targetHeight: number;
  targetFps: number;
  estimatedDurationMs: number;
}

function makeEven(n: number): number {
  return Math.max(2, Math.round(n / 2) * 2);
}

export function resolveAssemblyTargetDimensions(
  clips: readonly AssemblyClipInput[],
  options?: { width?: number; height?: number; fps?: number; maxShortEdge?: number },
): { width: number; height: number; fps: number } {
  const first = clips[0];
  if (!first) {
    throw new Error("At least one video clip is required to assemble a timeline.");
  }

  let width = options?.width ?? first.width;
  let height = options?.height ?? first.height;

  if (!options?.width && !options?.height && options?.maxShortEdge && options.maxShortEdge > 0) {
    const working = computeWorkingDimensions(width, height, options.maxShortEdge);
    width = working.width;
    height = working.height;
  }

  const fps = Math.max(15, Math.min(60, Math.round(options?.fps ?? first.fps ?? 30)));
  return {
    width: makeEven(width),
    height: makeEven(height),
    fps,
  };
}

export function buildClipAssemblyFilterGraph(
  clips: readonly AssemblyClipInput[],
  options?: { width?: number; height?: number; fps?: number; maxShortEdge?: number },
): BuiltClipAssemblyGraph {
  if (clips.length === 0) {
    throw new Error("At least one video clip is required to assemble a timeline.");
  }

  const target = resolveAssemblyTargetDimensions(clips, options);
  const lines: string[] = [];
  const concatInputs: string[] = [];
  let estimatedDurationMs = 0;

  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i]!;
    const startMs = Math.max(0, clip.inMs ?? 0);
    const endMs = Math.min(
      clip.durationMs,
      clip.outMs !== undefined ? Math.max(startMs + 50, clip.outMs) : clip.durationMs,
    );
    const segDurMs = Math.max(50, endMs - startMs);
    estimatedDurationMs += segDurMs;

    const startSec = (startMs / 1000).toFixed(3);
    const endSec = (endMs / 1000).toFixed(3);
    const durSec = (segDurMs / 1000).toFixed(3);

    const vLabel = `[v${i}]`;
    const aLabel = `[a${i}]`;

    const vParts: string[] = [];
    if (clip.inMs !== undefined || clip.outMs !== undefined) {
      vParts.push(`trim=start=${startSec}:end=${endSec}`, "setpts=PTS-STARTPTS");
    } else {
      vParts.push("setpts=PTS-STARTPTS");
    }
    vParts.push(
      `scale=${target.width}:${target.height}:force_original_aspect_ratio=decrease:flags=lanczos`,
      `pad=${target.width}:${target.height}:(ow-iw)/2:(oh-ih)/2:color=black`,
      "setsar=1",
      `fps=${target.fps}`,
      "format=yuv420p",
    );
    lines.push(`[${i}:v]${vParts.join(",")}${vLabel}`);

    if (clip.hasAudio) {
      const aParts: string[] = [];
      if (clip.inMs !== undefined || clip.outMs !== undefined) {
        aParts.push(`atrim=start=${startSec}:end=${endSec}`, "asetpts=PTS-STARTPTS");
      } else {
        aParts.push("asetpts=PTS-STARTPTS");
      }
      aParts.push("aresample=48000", "aformat=sample_rates=48000:channel_layouts=stereo");
      lines.push(`[${i}:a]${aParts.join(",")}${aLabel}`);
    } else {
      lines.push(
        `anullsrc=r=48000:cl=stereo,atrim=duration=${durSec},asetpts=PTS-STARTPTS${aLabel}`,
      );
    }

    concatInputs.push(vLabel, aLabel);
  }

  lines.push(
    `${concatInputs.join("")}concat=n=${clips.length}:v=1:a=1[vout][aout]`,
  );

  return {
    filterComplex: lines.join(";\n"),
    videoOutLabel: "[vout]",
    audioOutLabel: "[aout]",
    targetWidth: target.width,
    targetHeight: target.height,
    targetFps: target.fps,
    estimatedDurationMs,
  };
}
