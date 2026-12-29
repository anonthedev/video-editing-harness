import path from "node:path";
import {
  DEFAULT_BROLL_CARD_POSITION,
  DEFAULT_BROLL_FADE_MS,
  DEFAULT_BROLL_KEN_BURNS,
  DEFAULT_BROLL_KEN_BURNS_ZOOM,
  DEFAULT_BROLL_LAYOUT,
  DEFAULT_BROLL_VOLUME,
  EMPTY_BROLL_RENDER_ERROR,
  OVERLAPPING_BROLL_ERROR,
} from "./constants.js";
import {
  BrollPlacementSchema,
  type BrollAssetKind,
  type BrollDocument,
  type BrollOp,
  type BrollPlacement,
} from "./schema.js";

const IMAGE_EXTENSIONS = new Set<string>([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".bmp",
  ".gif",
  ".tif",
  ".tiff",
  ".avif",
]);

export function inferBrollAssetKind(filePath: string): BrollAssetKind {
  const ext = path.extname(filePath).toLowerCase();
  return IMAGE_EXTENSIONS.has(ext) ? "image" : "video";
}

export function createInitialBrollDocument(): BrollDocument {
  return {
    version: 1,
    revision: 0,
    placements: [],
    history: [
      {
        revision: 0,
        timestamp: new Date().toISOString(),
        reason: "Initial empty B-roll plan",
        opCount: 0,
      },
    ],
  };
}

function nextClipId(existing: BrollPlacement[]): string {
  let maxNum = 0;
  for (const p of existing) {
    const match = p.id.match(/^b(\d+)$/);
    if (match?.[1]) {
      maxNum = Math.max(maxNum, Number(match[1]));
    }
  }
  return `b${String(maxNum + 1).padStart(4, "0")}`;
}

function validatePlacementBounds(
  placement: BrollPlacement,
  videoDurationMs?: number,
): void {
  if (placement.endMs <= placement.startMs) {
    throw new Error(
      `Invalid B-roll window for ${placement.id}: endMs (${placement.endMs}) must be greater than startMs (${placement.startMs}).`,
    );
  }
  if (videoDurationMs !== undefined && placement.endMs > videoDurationMs + 50) {
    throw new Error(
      `B-roll placement ${placement.id} endMs (${placement.endMs}) exceeds video duration (${videoDurationMs} ms).`,
    );
  }
}

export function applyBrollOps(
  doc: BrollDocument,
  ops: BrollOp[],
  options: { videoDurationMs?: number; reason?: string } = {},
): BrollDocument {
  let placements = doc.placements.map((p) => ({ ...p }));

  for (const op of ops) {
    switch (op.type) {
      case "add_clip": {
        const id = op.id ?? nextClipId(placements);
        if (placements.some((p) => p.id === id)) {
          throw new Error(`Duplicate B-roll placement id: ${id}`);
        }
        const assetKind = op.assetKind ?? inferBrollAssetKind(op.assetPath);
        const placement = BrollPlacementSchema.parse({
          id,
          assetPath: op.assetPath,
          assetKind,
          startMs: op.startMs,
          endMs: op.endMs,
          assetStartMs: op.assetStartMs ?? 0,
          layout: op.layout ?? DEFAULT_BROLL_LAYOUT,
          cardPosition: op.cardPosition ?? DEFAULT_BROLL_CARD_POSITION,
          fadeMs: op.fadeMs ?? DEFAULT_BROLL_FADE_MS,
          kenBurns: op.kenBurns ?? (assetKind === "image" ? DEFAULT_BROLL_KEN_BURNS : false),
          brollVolume: op.brollVolume ?? DEFAULT_BROLL_VOLUME,
          ...(op.note ? { note: op.note } : {}),
        });
        validatePlacementBounds(placement, options.videoDurationMs);
        placements.push(placement);
        break;
      }
      case "update_clip": {
        const idx = placements.findIndex((p) => p.id === op.id);
        if (idx === -1) {
          throw new Error(`Unknown B-roll placement id: ${op.id}`);
        }
        const prev = placements[idx]!;
        const nextAssetPath = op.assetPath ?? prev.assetPath;
        const nextAssetKind =
          op.assetKind ??
          (op.assetPath ? inferBrollAssetKind(nextAssetPath) : prev.assetKind);
        const updated = BrollPlacementSchema.parse({
          ...prev,
          assetPath: nextAssetPath,
          assetKind: nextAssetKind,
          startMs: op.startMs ?? prev.startMs,
          endMs: op.endMs ?? prev.endMs,
          assetStartMs: op.assetStartMs ?? prev.assetStartMs,
          layout: op.layout ?? prev.layout,
          cardPosition: op.cardPosition ?? prev.cardPosition,
          fadeMs: op.fadeMs ?? prev.fadeMs,
          kenBurns: op.kenBurns ?? prev.kenBurns,
          brollVolume: op.brollVolume ?? prev.brollVolume,
          ...(op.note !== undefined ? { note: op.note } : {}),
        });
        validatePlacementBounds(updated, options.videoDurationMs);
        placements[idx] = updated;
        break;
      }
      case "remove_clip": {
        const idx = placements.findIndex((p) => p.id === op.id);
        if (idx === -1) {
          throw new Error(`Unknown B-roll placement id: ${op.id}`);
        }
        placements.splice(idx, 1);
        break;
      }
      case "clear": {
        placements = [];
        break;
      }
    }
  }

  placements.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);

  for (let i = 1; i < placements.length; i++) {
    const prev = placements[i - 1]!;
    const cur = placements[i]!;
    if (cur.startMs < prev.endMs) {
      throw new Error(
        `${OVERLAPPING_BROLL_ERROR} (${prev.id} [${prev.startMs}..${prev.endMs}] overlaps ${cur.id} [${cur.startMs}..${cur.endMs}]).`,
      );
    }
  }

  const nextRevision = doc.revision + 1;
  const reason =
    options.reason ??
    ops
      .map((o) => o.reason)
      .filter((r): r is string => Boolean(r))
      .join("; ");

  return {
    version: 1,
    revision: nextRevision,
    placements,
    history: [
      ...doc.history,
      {
        revision: nextRevision,
        timestamp: new Date().toISOString(),
        ...(reason ? { reason } : {}),
        opCount: ops.length,
      },
    ],
  };
}

export interface ProbedBrollPlacementInput {
  placement: BrollPlacement;
  assetWidth: number;
  assetHeight: number;
  assetDurationMs?: number;
  assetHasAudio: boolean;
}

export interface BuildBrollFilterGraphParams {
  mainWidth: number;
  mainHeight: number;
  mainFps: number;
  mainHasAudio: boolean;
  items: ProbedBrollPlacementInput[];
}

export interface BuiltBrollFilterGraph {
  filterComplex: string;
  videoOutLabel: string;
  audioOutLabel: string | null;
  inputNeedsLoop: boolean[];
}

function toEven(n: number, min = 2): number {
  const rounded = Math.round(n);
  const even = rounded % 2 === 0 ? rounded : rounded - 1;
  return Math.max(min, even);
}

function fmtSec(ms: number): string {
  return (ms / 1000).toFixed(4);
}

function fitDimensions(
  srcW: number,
  srcH: number,
  maxW: number,
  maxH: number,
): { width: number; height: number } {
  const scale = Math.min(maxW / Math.max(1, srcW), maxH / Math.max(1, srcH));
  return {
    width: Math.min(maxW, toEven(srcW * scale)),
    height: Math.min(maxH, toEven(srcH * scale)),
  };
}

/**
 * Pure single-pass FFmpeg filter_complex builder for compositing multiple
 * B-roll placements (`cutaway`, `card`, `split`) with alpha fades, Ken Burns
 * zoom on stills, and optional audio mixing.
 */
export function buildBrollFilterGraph(
  params: BuildBrollFilterGraphParams,
): BuiltBrollFilterGraph {
  if (params.items.length === 0) {
    throw new Error(EMPTY_BROLL_RENDER_ERROR);
  }

  const mainW = toEven(params.mainWidth);
  const mainH = toEven(params.mainHeight);
  const fps = Math.max(1, Math.round(params.mainFps || 30));
  const isPortrait = mainH >= mainW;
  const splitHalfW = isPortrait ? mainW : toEven(mainW / 2);
  const splitHalfH = isPortrait ? toEven(mainH / 2) : mainH;

  const lines: string[] = [];
  const inputNeedsLoop: boolean[] = [];

  const splitPlacements = params.items.filter(
    (item) => item.placement.layout === "split",
  );

  // Split main video only if needed by one or more split-screen placements.
  let currentVideoLabel = "[vbase]";
  if (splitPlacements.length > 0) {
    const splitLabels = [
      "[vbase]",
      ...splitPlacements.map((_, idx) => `[vspksrc${idx}]`),
    ];
    lines.push(
      `[0:v]fps=${fps},setsar=1,split=${splitLabels.length}${splitLabels.join("")}`,
    );
  } else {
    lines.push(`[0:v]fps=${fps},setsar=1[vbase]`);
  }

  let splitCursor = 0;
  const audibleInputs: string[] = [];

  for (let i = 0; i < params.items.length; i++) {
    const item = params.items[i]!;
    const p = item.placement;
    const inIdx = i + 1;
    const durMs = Math.max(50, p.endMs - p.startMs);
    const durSec = fmtSec(durMs);
    const startSec = fmtSec(p.startMs);
    const endSec = fmtSec(p.endMs);
    const assetStartSec = fmtSec(p.assetStartMs);
    const totalFrames = Math.max(1, Math.round((durMs / 1000) * fps));

    const maxFadeMs = Math.floor(durMs / 2.5);
    const effFadeMs = Math.max(0, Math.min(p.fadeMs, maxFadeMs));
    const fadeSec = fmtSec(effFadeMs);
    const fadeOutStartSec = fmtSec(Math.max(0, durMs - effFadeMs));
    const alphaFadeSuffix =
      effFadeMs > 0
        ? `,fade=t=in:st=0:d=${fadeSec}:alpha=1,fade=t=out:st=${fadeOutStartSec}:d=${fadeSec}:alpha=1`
        : "";

    const isImage = p.assetKind === "image";
    const useKenBurns = isImage && p.kenBurns;

    // Input looping flags:
    // - Still images (both static and Ken Burns): single-frame input expanded inside filtergraph (guaranteed finite EOF)
    // - Video shorter than required window: pass `-stream_loop -1`
    if (isImage) {
      inputNeedsLoop.push(false);
    } else {
      const neededMs = durMs + p.assetStartMs;
      const needsVideoLoop =
        item.assetDurationMs !== undefined && item.assetDurationMs < neededMs;
      inputNeedsLoop.push(needsVideoLoop);
    }

    let targetW: number;
    let targetH: number;
    if (p.layout === "cutaway") {
      targetW = mainW;
      targetH = mainH;
    } else if (p.layout === "split") {
      targetW = splitHalfW;
      targetH = splitHalfH;
    } else {
      const maxCardW = toEven(mainW * 0.82);
      const maxCardH = toEven(mainH * 0.46);
      const fitted = fitDimensions(
        item.assetWidth,
        item.assetHeight,
        maxCardW,
        maxCardH,
      );
      targetW = fitted.width;
      targetH = fitted.height;
    }

    const prepLabel = `[bprep${i}]`;
    const isCoverCrop = p.layout === "cutaway" || p.layout === "split";
    const borderSuffix =
      p.layout === "card"
        ? `,drawbox=x=0:y=0:w=iw:h=ih:color=0x18181b@0.85:t=4`
        : "";

    if (useKenBurns) {
      const zoomDelta = (DEFAULT_BROLL_KEN_BURNS_ZOOM - 1).toFixed(4);
      const scaleW2 = targetW * 2;
      const scaleH2 = targetH * 2;
      const preScale = isCoverCrop
        ? `scale=${scaleW2}:${scaleH2}:force_original_aspect_ratio=increase,crop=${scaleW2}:${scaleH2}`
        : `scale=${scaleW2}:${scaleH2}`;
      lines.push(
        `[${inIdx}:v]${preScale},setsar=1,zoompan=z='1+${zoomDelta}*(on/${totalFrames})':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${totalFrames}:s=${targetW}x${targetH}:fps=${fps}${borderSuffix}[bprep${i}]`,
      );
    } else if (isImage) {
      const scaleExpr = isCoverCrop
        ? `scale=${targetW}:${targetH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH}`
        : `scale=${targetW}:${targetH}`;
      const repeatFrames = Math.max(0, totalFrames - 1);
      lines.push(
        `[${inIdx}:v]${scaleExpr},setsar=1,loop=loop=${repeatFrames}:size=1:start=0,setpts=N/(${fps}*TB)${borderSuffix}${prepLabel}`,
      );
    } else {
      const scaleExpr = isCoverCrop
        ? `scale=${targetW}:${targetH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH}`
        : `scale=${targetW}:${targetH}`;
      lines.push(
        `[${inIdx}:v]trim=start=${assetStartSec}:duration=${durSec},setpts=PTS-STARTPTS,fps=${fps},${scaleExpr},setsar=1${borderSuffix}${prepLabel}`,
      );
    }

    const overlayInputLabel = `[bov${i}]`;
    const nextVideoLabel =
      i === params.items.length - 1 ? "[vout]" : `[vstep${i}]`;

    if (p.layout === "split") {
      const spkSrc = `[vspksrc${splitCursor++}]`;
      const spkPrep = `[vspkprep${i}]`;
      const stackOp = isPortrait ? "vstack=inputs=2" : "hstack=inputs=2";
      lines.push(
        `${spkSrc}trim=start=${startSec}:end=${endSec},setpts=PTS-STARTPTS,scale=${splitHalfW}:${splitHalfH}:force_original_aspect_ratio=increase,crop=${splitHalfW}:${splitHalfH},setsar=1${spkPrep}`,
      );
      lines.push(
        `${prepLabel}${spkPrep}${stackOp},format=rgba${alphaFadeSuffix},setpts=PTS+(${startSec})/TB${overlayInputLabel}`,
      );
      lines.push(
        `${currentVideoLabel}${overlayInputLabel}overlay=x=0:y=0:enable='between(t,${startSec},${endSec})':eof_action=pass${nextVideoLabel}`,
      );
    } else if (p.layout === "cutaway") {
      lines.push(
        `${prepLabel}format=rgba${alphaFadeSuffix},setpts=PTS+(${startSec})/TB${overlayInputLabel}`,
      );
      lines.push(
        `${currentVideoLabel}${overlayInputLabel}overlay=x=0:y=0:enable='between(t,${startSec},${endSec})':eof_action=pass${nextVideoLabel}`,
      );
    } else {
      let yExpr: string;
      if (p.cardPosition === "top") {
        yExpr = String(Math.round(mainH * 0.14));
      } else if (p.cardPosition === "bottom") {
        yExpr = `${Math.round(mainH * 0.8)}-h`;
      } else {
        yExpr = "(H-h)/2";
      }
      lines.push(
        `${prepLabel}format=rgba${alphaFadeSuffix},setpts=PTS+(${startSec})/TB${overlayInputLabel}`,
      );
      lines.push(
        `${currentVideoLabel}${overlayInputLabel}overlay=x=(W-w)/2:y=${yExpr}:enable='between(t,${startSec},${endSec})':eof_action=pass${nextVideoLabel}`,
      );
    }

    currentVideoLabel = nextVideoLabel;

    if (
      !isImage &&
      item.assetHasAudio &&
      p.brollVolume > 0 &&
      params.mainHasAudio
    ) {
      const baLabel = `[ba${i}]`;
      const audioFade =
        effFadeMs > 0
          ? `,afade=t=in:st=0:d=${fadeSec},afade=t=out:st=${fadeOutStartSec}:d=${fadeSec}`
          : "";
      const delayMs = Math.round(p.startMs);
      lines.push(
        `[${inIdx}:a]atrim=start=${assetStartSec}:duration=${durSec},asetpts=PTS-STARTPTS,volume=${p.brollVolume.toFixed(3)}${audioFade},adelay=${delayMs}|${delayMs}${baLabel}`,
      );
      audibleInputs.push(baLabel);
    }
  }

  let audioOutLabel: string | null = null;
  if (audibleInputs.length > 0 && params.mainHasAudio) {
    lines.push(
      `[0:a]${audibleInputs.join("")}amix=inputs=${1 + audibleInputs.length}:duration=first:dropout_transition=0:normalize=0[aout]`,
    );
    audioOutLabel = "[aout]";
  }

  return {
    filterComplex: lines.join(";\n"),
    videoOutLabel: currentVideoLabel,
    audioOutLabel,
    inputNeedsLoop,
  };
}
