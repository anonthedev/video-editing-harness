import {
  DEFAULT_CAMERA_DEADZONE_RATIO,
  DEFAULT_CAMERA_SMOOTH_ALPHA,
  DEFAULT_CROP_SIMPLIFY_TOLERANCE_PX,
  DEFAULT_EYE_LINE_RATIO,
  DEFAULT_REFRAME_ASPECT,
  NO_FACE_FALLBACK_WARNING,
} from "./constants.js";
import type {
  CropKeyframe,
  CropPlan,
  DetectedFace,
  FaceFrame,
  FaceLandmarks,
  FaceTrackDocument,
  FaceTrackSummary,
  FramingMode,
  NormalizedBox,
} from "./schema.js";

export interface RawFaceDetection {
  score: number;
  box: NormalizedBox;
  landmarks?: FaceLandmarks;
}

export interface RawFaceFrame {
  index: number;
  timeMs: number;
  detections: RawFaceDetection[];
}

export interface BuildFaceTrackInput {
  model: string;
  sourceWidth: number;
  sourceHeight: number;
  durationMs: number;
  sampleFps: number;
  rawFrames: RawFaceFrame[];
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function toEven(n: number, min = 2): number {
  const rounded = Math.round(n);
  const even = rounded % 2 === 0 ? rounded : rounded - 1;
  return Math.max(min, even);
}

function median(values: number[]): number {
  if (values.length === 0) {
    return 0.5;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function computeBoxIoU(a: NormalizedBox, b: NormalizedBox): number {
  const ax2 = a.x + a.width;
  const ay2 = a.y + a.height;
  const bx2 = b.x + b.width;
  const by2 = b.y + b.height;

  const ix1 = Math.max(a.x, b.x);
  const iy1 = Math.max(a.y, b.y);
  const ix2 = Math.min(ax2, bx2);
  const iy2 = Math.min(ay2, by2);

  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  if (inter <= 0) {
    return 0;
  }
  const union = a.width * a.height + b.width * b.height - inter;
  return union > 0 ? inter / union : 0;
}

interface ActiveTrackState {
  trackId: string;
  lastBox: NormalizedBox;
  lastTimeMs: number;
}

/**
 * Links per-frame detections into persistent face tracks (`f1`, `f2`, ...),
 * summarizes each track, and selects the dominant track (`primaryTrackId`).
 */
export function buildFaceTrackDocument(
  input: BuildFaceTrackInput,
): FaceTrackDocument {
  const maxGapMs = 1500;
  const activeTracks: ActiveTrackState[] = [];
  let nextTrackNum = 1;

  const frames: FaceFrame[] = [];
  const observations = new Map<
    string,
    Array<{ timeMs: number; box: NormalizedBox }>
  >();

  for (const rawFrame of input.rawFrames) {
    const detections = [...rawFrame.detections].sort((a, b) => b.score - a.score);
    const liveTracks = activeTracks.filter(
      (t) => rawFrame.timeMs - t.lastTimeMs <= maxGapMs,
    );

    const usedTrackIds = new Set<string>();
    const usedDetIndices = new Set<number>();
    const assignedIds = new Array<string>(detections.length);

    // Score every valid (track, detection) pair and assign greedily best-first.
    const candidates: Array<{
      track: ActiveTrackState;
      detIdx: number;
      affinity: number;
    }> = [];

    for (const track of liveTracks) {
      const tCx = track.lastBox.x + track.lastBox.width / 2;
      const tCy = track.lastBox.y + track.lastBox.height / 2;

      for (let d = 0; d < detections.length; d++) {
        const det = detections[d]!;
        const iou = computeBoxIoU(track.lastBox, det.box);
        const dCx = det.box.x + det.box.width / 2;
        const dCy = det.box.y + det.box.height / 2;
        const dist = Math.hypot(dCx - tCx, dCy - tCy);
        const maxAllowedDist = Math.max(
          0.18,
          1.5 *
            Math.max(
              track.lastBox.width,
              track.lastBox.height,
              det.box.width,
              det.box.height,
            ),
        );

        if (iou >= 0.2 || dist <= maxAllowedDist) {
          const affinity = iou * 2 - dist;
          candidates.push({ track, detIdx: d, affinity });
        }
      }
    }

    candidates.sort((a, b) => b.affinity - a.affinity);
    for (const cand of candidates) {
      if (
        usedTrackIds.has(cand.track.trackId) ||
        usedDetIndices.has(cand.detIdx)
      ) {
        continue;
      }
      usedTrackIds.add(cand.track.trackId);
      usedDetIndices.add(cand.detIdx);
      assignedIds[cand.detIdx] = cand.track.trackId;
      cand.track.lastBox = detections[cand.detIdx]!.box;
      cand.track.lastTimeMs = rawFrame.timeMs;
    }

    const trackedFaces: DetectedFace[] = [];
    for (let d = 0; d < detections.length; d++) {
      const det = detections[d]!;
      let trackId = assignedIds[d];
      if (!trackId) {
        trackId = `f${nextTrackNum++}`;
        activeTracks.push({
          trackId,
          lastBox: det.box,
          lastTimeMs: rawFrame.timeMs,
        });
      }

      const face: DetectedFace = {
        trackId,
        score: clamp(det.score, 0, 1),
        box: det.box,
        ...(det.landmarks ? { landmarks: det.landmarks } : {}),
      };
      trackedFaces.push(face);

      let list = observations.get(trackId);
      if (!list) {
        list = [];
        observations.set(trackId, list);
      }
      list.push({ timeMs: rawFrame.timeMs, box: det.box });
    }

    frames.push({
      index: rawFrame.index,
      timeMs: rawFrame.timeMs,
      faces: trackedFaces,
    });
  }

  const totalFrames = Math.max(1, frames.length);
  const tracks: FaceTrackSummary[] = [];

  for (const [trackId, obs] of observations.entries()) {
    const cxs = obs.map((o) => o.box.x + o.box.width / 2);
    const cys = obs.map((o) => o.box.y + o.box.height / 2);
    const meanArea =
      obs.reduce((sum, o) => sum + o.box.width * o.box.height, 0) / obs.length;
    const minX = Math.min(...cxs);
    const maxX = Math.max(...cxs);
    const minY = Math.min(...cys);
    const maxY = Math.max(...cys);

    tracks.push({
      trackId,
      frameCount: obs.length,
      firstSeenMs: obs[0]!.timeMs,
      lastSeenMs: obs[obs.length - 1]!.timeMs,
      coverageRatio: Math.round((obs.length / totalFrames) * 10000) / 10000,
      meanArea: Math.round(meanArea * 100000) / 100000,
      medianCenterX: Math.round(median(cxs) * 10000) / 10000,
      medianCenterY: Math.round(median(cys) * 10000) / 10000,
      travelX: Math.round((maxX - minX) * 10000) / 10000,
      travelY: Math.round((maxY - minY) * 10000) / 10000,
    });
  }

  // Rank dominant speaker by area * temporal coverage (ASD overrides per-segment later).
  tracks.sort(
    (a, b) => b.meanArea * b.coverageRatio - a.meanArea * a.coverageRatio,
  );

  return {
    version: 1,
    model: input.model,
    sourceWidth: input.sourceWidth,
    sourceHeight: input.sourceHeight,
    durationMs: input.durationMs,
    sampleFps: input.sampleFps,
    frames,
    tracks,
    primaryTrackId: tracks[0]?.trackId ?? null,
  };
}

export interface ParsedAspectRatio {
  label: string;
  width: number;
  height: number;
  ratio: number;
}

export function parseAspectRatio(
  aspect: string,
  sourceWidth: number,
  sourceHeight: number,
): ParsedAspectRatio {
  const trimmed = aspect.trim().toLowerCase();
  if (trimmed === "source") {
    return {
      label: "source",
      width: sourceWidth,
      height: sourceHeight,
      ratio: sourceWidth / sourceHeight,
    };
  }

  const match = trimmed.match(/^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/);
  if (!match) {
    throw new Error(
      `Invalid aspect ratio \`${aspect}\`. Use "source" or "<width>:<height>" (e.g. "9:16", "1:1", "4:5", "16:9").`,
    );
  }
  const w = Number(match[1]);
  const h = Number(match[2]);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    throw new Error(`Aspect ratio dimensions must be positive: \`${aspect}\`.`);
  }
  return {
    label: `${match[1]}:${match[2]}`,
    width: w,
    height: h,
    ratio: w / h,
  };
}

export function defaultOutputDimensionsForAspect(
  aspect: string,
  sourceWidth: number,
  sourceHeight: number,
  overrideWidth?: number,
  overrideHeight?: number,
): { width: number; height: number } {
  const parsed = parseAspectRatio(aspect, sourceWidth, sourceHeight);

  if (overrideWidth !== undefined && overrideHeight !== undefined) {
    if (overrideWidth <= 0 || overrideHeight <= 0) {
      throw new Error("Output width and height must be positive integers.");
    }
    return {
      width: toEven(overrideWidth),
      height: toEven(overrideHeight),
    };
  }
  if (overrideWidth !== undefined) {
    if (overrideWidth <= 0) {
      throw new Error("Output width must be a positive integer.");
    }
    return {
      width: toEven(overrideWidth),
      height: toEven(overrideWidth / parsed.ratio),
    };
  }
  if (overrideHeight !== undefined) {
    if (overrideHeight <= 0) {
      throw new Error("Output height must be a positive integer.");
    }
    return {
      width: toEven(overrideHeight * parsed.ratio),
      height: toEven(overrideHeight),
    };
  }

  if (parsed.label === "source") {
    return {
      width: toEven(sourceWidth),
      height: toEven(sourceHeight),
    };
  }
  if (parsed.label === "9:16") {
    return { width: 1080, height: 1920 };
  }
  if (parsed.label === "1:1") {
    return { width: 1080, height: 1080 };
  }
  if (parsed.label === "4:5") {
    return { width: 1080, height: 1350 };
  }
  if (parsed.label === "16:9") {
    return { width: 1920, height: 1080 };
  }

  // Generic positive aspect ratio: 1080px on the shorter side.
  if (parsed.ratio >= 1) {
    return {
      width: toEven(1080 * parsed.ratio),
      height: 1080,
    };
  }
  return {
    width: 1080,
    height: toEven(1080 / parsed.ratio),
  };
}

export interface PlanFaceCropOptions {
  aspect?: string;
  mode?: FramingMode;
  zoom?: number;
  eyeLineRatio?: number;
  trackId?: string;
  outputWidth?: number;
  outputHeight?: number;
  deadzoneRatio?: number;
  smoothAlpha?: number;
  simplifyTolerancePx?: number;
}

function pointLineErrorPx(
  pt: CropKeyframe,
  start: CropKeyframe,
  end: CropKeyframe,
): number {
  const dt = end.timeMs - start.timeMs;
  if (dt <= 0) {
    return Math.hypot(pt.x - start.x, pt.y - start.y);
  }
  const u = (pt.timeMs - start.timeMs) / dt;
  const interpX = start.x + (end.x - start.x) * u;
  const interpY = start.y + (end.y - start.y) * u;
  return Math.hypot(pt.x - interpX, pt.y - interpY);
}

/**
 * Douglas-Peucker keyframe simplification preserving temporal interpolation accuracy
 * within `tolerancePx` pixels.
 */
function simplifyCropKeyframes(
  points: CropKeyframe[],
  tolerancePx: number,
): CropKeyframe[] {
  if (points.length <= 2) {
    return points;
  }

  let maxErr = -1;
  let splitIdx = -1;
  const first = points[0]!;
  const last = points[points.length - 1]!;

  for (let i = 1; i < points.length - 1; i++) {
    const err = pointLineErrorPx(points[i]!, first, last);
    if (err > maxErr) {
      maxErr = err;
      splitIdx = i;
    }
  }

  if (maxErr > tolerancePx && splitIdx !== -1) {
    const left = simplifyCropKeyframes(
      points.slice(0, splitIdx + 1),
      tolerancePx,
    );
    const right = simplifyCropKeyframes(
      points.slice(splitIdx),
      tolerancePx,
    );
    return [...left.slice(0, -1), ...right];
  }

  return [first, last];
}

function computeCropSize(
  sourceWidth: number,
  sourceHeight: number,
  targetRatio: number,
  zoom: number,
): { cropWidth: number; cropHeight: number } {
  const sourceRatio = sourceWidth / sourceHeight;
  let baseW: number;
  let baseH: number;

  if (sourceRatio > targetRatio) {
    baseH = sourceHeight;
    baseW = sourceHeight * targetRatio;
  } else {
    baseW = sourceWidth;
    baseH = sourceWidth / targetRatio;
  }

  const cropWidth = Math.min(toEven(sourceWidth), toEven(baseW / zoom));
  const cropHeight = Math.min(toEven(sourceHeight), toEven(baseH / zoom));
  return { cropWidth, cropHeight };
}

function extractAnchorPx(
  face: DetectedFace,
  sourceWidth: number,
  sourceHeight: number,
): { anchorX: number; anchorY: number } {
  const boxCx = (face.box.x + face.box.width / 2) * sourceWidth;
  if (face.landmarks) {
    const eyeCx =
      ((face.landmarks.leftEye.x + face.landmarks.rightEye.x) / 2) *
      sourceWidth;
    const eyeCy =
      ((face.landmarks.leftEye.y + face.landmarks.rightEye.y) / 2) *
      sourceHeight;
    return {
      anchorX: 0.6 * boxCx + 0.4 * eyeCx,
      anchorY: eyeCy,
    };
  }
  return {
    anchorX: boxCx,
    anchorY: (face.box.y + face.box.height * 0.38) * sourceHeight,
  };
}

export function recommendFramingMode(
  faceTrack: FaceTrackDocument,
  trackId?: string,
  deadzoneRatio = DEFAULT_CAMERA_DEADZONE_RATIO,
): "static" | "smooth_follow" {
  const effectiveId = trackId ?? faceTrack.primaryTrackId;
  if (!effectiveId) {
    return "static";
  }
  const summary = faceTrack.tracks.find((t) => t.trackId === effectiveId);
  if (!summary) {
    return "static";
  }
  return summary.travelX <= deadzoneRatio && summary.travelY <= deadzoneRatio
    ? "static"
    : "smooth_follow";
}

export function planFaceCrop(
  faceTrack: FaceTrackDocument,
  options: PlanFaceCropOptions = {},
): CropPlan {
  const aspect = options.aspect ?? DEFAULT_REFRAME_ASPECT;
  const requestedMode: FramingMode = options.mode ?? "auto";
  const zoom = options.zoom ?? 1.0;
  const eyeLineRatio = options.eyeLineRatio ?? DEFAULT_EYE_LINE_RATIO;
  const deadzoneRatio = options.deadzoneRatio ?? DEFAULT_CAMERA_DEADZONE_RATIO;
  const smoothAlpha = options.smoothAlpha ?? DEFAULT_CAMERA_SMOOTH_ALPHA;
  const simplifyTolerancePx =
    options.simplifyTolerancePx ?? DEFAULT_CROP_SIMPLIFY_TOLERANCE_PX;

  if (!Number.isFinite(zoom) || zoom < 1.0 || zoom > 3.0) {
    throw new Error(
      `Zoom factor must be between 1.0 and 3.0 (received ${String(zoom)}).`,
    );
  }
  if (
    !Number.isFinite(eyeLineRatio) ||
    eyeLineRatio < 0.1 ||
    eyeLineRatio > 0.9
  ) {
    throw new Error(
      `Eye-line ratio must be between 0.1 and 0.9 (received ${String(eyeLineRatio)}).`,
    );
  }

  const parsedAspect = parseAspectRatio(
    aspect,
    faceTrack.sourceWidth,
    faceTrack.sourceHeight,
  );
  const outDims = defaultOutputDimensionsForAspect(
    parsedAspect.label,
    faceTrack.sourceWidth,
    faceTrack.sourceHeight,
    options.outputWidth,
    options.outputHeight,
  );

  const { cropWidth, cropHeight } = computeCropSize(
    faceTrack.sourceWidth,
    faceTrack.sourceHeight,
    parsedAspect.ratio,
    zoom,
  );

  const maxX = Math.max(0, faceTrack.sourceWidth - cropWidth);
  const maxY = Math.max(0, faceTrack.sourceHeight - cropHeight);

  let targetTrackId = faceTrack.primaryTrackId;
  if (options.trackId !== undefined) {
    const exists = faceTrack.tracks.some((t) => t.trackId === options.trackId);
    if (!exists) {
      throw new Error(`Unknown face track id: ${options.trackId}.`);
    }
    targetTrackId = options.trackId;
  }

  if (!targetTrackId) {
    const centerX = Math.round(maxX / 2);
    const centerY = Math.round(maxY / 2);
    return {
      aspect: parsedAspect.label,
      requestedMode,
      resolvedMode: "static",
      zoom,
      eyeLineRatio,
      trackId: null,
      sourceWidth: faceTrack.sourceWidth,
      sourceHeight: faceTrack.sourceHeight,
      cropWidth,
      cropHeight,
      outputWidth: outDims.width,
      outputHeight: outDims.height,
      keyframes: [{ timeMs: 0, x: centerX, y: centerY }],
      warning: NO_FACE_FALLBACK_WARNING,
    };
  }

  const targetSummary = faceTrack.tracks.find(
    (t) => t.trackId === targetTrackId,
  )!;

  const detectedTargets: Array<{
    frameIdx: number;
    timeMs: number;
    tx: number;
    ty: number;
  }> = [];

  for (let i = 0; i < faceTrack.frames.length; i++) {
    const frame = faceTrack.frames[i]!;
    const face = frame.faces.find((f) => f.trackId === targetTrackId);
    if (!face) {
      continue;
    }
    const { anchorX, anchorY } = extractAnchorPx(
      face,
      faceTrack.sourceWidth,
      faceTrack.sourceHeight,
    );
    const tx = clamp(anchorX - cropWidth / 2, 0, maxX);
    const ty = clamp(anchorY - cropHeight * eyeLineRatio, 0, maxY);
    detectedTargets.push({ frameIdx: i, timeMs: frame.timeMs, tx, ty });
  }

  const resolvedMode: "static" | "smooth_follow" =
    requestedMode === "auto"
      ? targetSummary.travelX <= deadzoneRatio &&
        targetSummary.travelY <= deadzoneRatio
        ? "static"
        : "smooth_follow"
      : requestedMode;

  if (resolvedMode === "static" || detectedTargets.length <= 1) {
    const medX = Math.round(
      clamp(median(detectedTargets.map((d) => d.tx)), 0, maxX),
    );
    const medY = Math.round(
      clamp(median(detectedTargets.map((d) => d.ty)), 0, maxY),
    );
    return {
      aspect: parsedAspect.label,
      requestedMode,
      resolvedMode: "static",
      zoom,
      eyeLineRatio,
      trackId: targetTrackId,
      sourceWidth: faceTrack.sourceWidth,
      sourceHeight: faceTrack.sourceHeight,
      cropWidth,
      cropHeight,
      outputWidth: outDims.width,
      outputHeight: outDims.height,
      keyframes: [{ timeMs: 0, x: medX, y: medY }],
    };
  }

  // Build dense per-frame targets, linearly interpolating across interior occlusions
  // and holding the nearest valid coordinate on leading/trailing gaps.
  const denseTargets: Array<{ timeMs: number; tx: number; ty: number }> = [];
  let detCursor = 0;

  for (let i = 0; i < faceTrack.frames.length; i++) {
    const frame = faceTrack.frames[i]!;
    while (
      detCursor + 1 < detectedTargets.length &&
      detectedTargets[detCursor + 1]!.frameIdx <= i
    ) {
      detCursor += 1;
    }

    const cur = detectedTargets[detCursor]!;
    if (i <= detectedTargets[0]!.frameIdx) {
      denseTargets.push({
        timeMs: frame.timeMs,
        tx: detectedTargets[0]!.tx,
        ty: detectedTargets[0]!.ty,
      });
    } else if (cur.frameIdx === i || detCursor === detectedTargets.length - 1) {
      denseTargets.push({
        timeMs: frame.timeMs,
        tx: cur.tx,
        ty: cur.ty,
      });
    } else {
      const next = detectedTargets[detCursor + 1]!;
      const span = Math.max(1, next.timeMs - cur.timeMs);
      const u = clamp((frame.timeMs - cur.timeMs) / span, 0, 1);
      denseTargets.push({
        timeMs: frame.timeMs,
        tx: cur.tx + (next.tx - cur.tx) * u,
        ty: cur.ty + (next.ty - cur.ty) * u,
      });
    }
  }

  // Apply virtual-camera deadzone + exponential smoothing.
  const deadzonePxX = faceTrack.sourceWidth * deadzoneRatio;
  const deadzonePxY = faceTrack.sourceHeight * deadzoneRatio;

  let camX = denseTargets[0]!.tx;
  let camY = denseTargets[0]!.ty;
  const smoothed: CropKeyframe[] = [
    {
      timeMs: denseTargets[0]!.timeMs,
      x: Math.round(camX * 10) / 10,
      y: Math.round(camY * 10) / 10,
    },
  ];

  for (let i = 1; i < denseTargets.length; i++) {
    const { timeMs, tx, ty } = denseTargets[i]!;
    const dx = tx - camX;
    const dy = ty - camY;

    if (Math.abs(dx) > deadzonePxX) {
      const edgeTargetX = tx - Math.sign(dx) * deadzonePxX;
      camX = clamp(camX + smoothAlpha * (edgeTargetX - camX), 0, maxX);
    }
    if (Math.abs(dy) > deadzonePxY) {
      const edgeTargetY = ty - Math.sign(dy) * deadzonePxY;
      camY = clamp(camY + smoothAlpha * (edgeTargetY - camY), 0, maxY);
    }

    smoothed.push({
      timeMs,
      x: Math.round(camX * 10) / 10,
      y: Math.round(camY * 10) / 10,
    });
  }

  const simplified = simplifyCropKeyframes(smoothed, simplifyTolerancePx);

  // If simplification collapsed all motion to effectively a single position, emit static.
  const allEqual = simplified.every(
    (kf) =>
      Math.abs(kf.x - simplified[0]!.x) < 0.5 &&
      Math.abs(kf.y - simplified[0]!.y) < 0.5,
  );
  if (allEqual) {
    return {
      aspect: parsedAspect.label,
      requestedMode,
      resolvedMode: "static",
      zoom,
      eyeLineRatio,
      trackId: targetTrackId,
      sourceWidth: faceTrack.sourceWidth,
      sourceHeight: faceTrack.sourceHeight,
      cropWidth,
      cropHeight,
      outputWidth: outDims.width,
      outputHeight: outDims.height,
      keyframes: [
        {
          timeMs: 0,
          x: Math.round(simplified[0]!.x),
          y: Math.round(simplified[0]!.y),
        },
      ],
    };
  }

  return {
    aspect: parsedAspect.label,
    requestedMode,
    resolvedMode: "smooth_follow",
    zoom,
    eyeLineRatio,
    trackId: targetTrackId,
    sourceWidth: faceTrack.sourceWidth,
    sourceHeight: faceTrack.sourceHeight,
    cropWidth,
    cropHeight,
    outputWidth: outDims.width,
    outputHeight: outDims.height,
    keyframes: simplified,
  };
}

function fmtNum(v: number): string {
  return Number(v.toFixed(3)).toString();
}

function buildPiecewiseLinearExpr(
  keyframes: CropKeyframe[],
  axis: "x" | "y",
): string {
  const n = keyframes.length;
  if (n === 1) {
    return fmtNum(keyframes[0]![axis]);
  }

  const isConstant = keyframes.every(
    (kf) => Math.abs(kf[axis] - keyframes[0]![axis]) < 0.25,
  );
  if (isConstant) {
    return fmtNum(keyframes[0]![axis]);
  }

  // Build nested if(lt(t, t1), seg0, if(lt(t, t2), seg1, ... lastVal)) from back to front.
  let expr = fmtNum(keyframes[n - 1]![axis]);
  for (let i = n - 2; i >= 0; i--) {
    const a = keyframes[i]!;
    const b = keyframes[i + 1]!;
    const t0 = a.timeMs / 1000;
    const t1 = b.timeMs / 1000;
    const v0 = a[axis];
    const v1 = b[axis];
    const dt = t1 - t0;

    let segExpr: string;
    if (dt <= 0.0001 || Math.abs(v1 - v0) < 0.05) {
      segExpr = fmtNum(v0);
    } else {
      const slope = (v1 - v0) / dt;
      const offsetExpr =
        t0 === 0 ? "t" : `(t-${fmtNum(t0)})`;
      segExpr = `${fmtNum(v0)}+${fmtNum(slope)}*${offsetExpr}`;
    }

    expr = `if(lt(t,${fmtNum(t1)}),${segExpr},${expr})`;
  }

  const first = keyframes[0]!;
  if (first.timeMs > 0) {
    expr = `if(lt(t,${fmtNum(first.timeMs / 1000)}),${fmtNum(first[axis])},${expr})`;
  }
  return expr;
}

/**
 * Evaluates a CropPlan at a specific timestamp in ms (useful for contact-sheet overlays and tests).
 */
export function evaluateCropAtTimeMs(
  plan: CropPlan,
  timeMs: number,
): { x: number; y: number; width: number; height: number } {
  const kfs = plan.keyframes;
  if (kfs.length === 1 || timeMs <= kfs[0]!.timeMs) {
    return {
      x: kfs[0]!.x,
      y: kfs[0]!.y,
      width: plan.cropWidth,
      height: plan.cropHeight,
    };
  }
  const last = kfs[kfs.length - 1]!;
  if (timeMs >= last.timeMs) {
    return {
      x: last.x,
      y: last.y,
      width: plan.cropWidth,
      height: plan.cropHeight,
    };
  }
  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i]!;
    const b = kfs[i + 1]!;
    if (timeMs >= a.timeMs && timeMs <= b.timeMs) {
      const dt = Math.max(1, b.timeMs - a.timeMs);
      const u = (timeMs - a.timeMs) / dt;
      return {
        x: a.x + (b.x - a.x) * u,
        y: a.y + (b.y - a.y) * u,
        width: plan.cropWidth,
        height: plan.cropHeight,
      };
    }
  }
  return {
    x: last.x,
    y: last.y,
    width: plan.cropWidth,
    height: plan.cropHeight,
  };
}

/**
 * Builds an FFmpeg video filter string for a CropPlan (`crop=...[,scale=...],setsar=1`).
 */
export function buildFfmpegCropExpression(plan: CropPlan): string {
  let cropFilter: string;
  if (plan.resolvedMode === "static" || plan.keyframes.length === 1) {
    const kf = plan.keyframes[0]!;
    cropFilter = `crop=${plan.cropWidth}:${plan.cropHeight}:${Math.round(kf.x)}:${Math.round(kf.y)}`;
  } else {
    const xExpr = buildPiecewiseLinearExpr(plan.keyframes, "x");
    const yExpr = buildPiecewiseLinearExpr(plan.keyframes, "y");
    cropFilter = `crop=w=${plan.cropWidth}:h=${plan.cropHeight}:x='${xExpr}':y='${yExpr}'`;
  }

  const needsScale =
    plan.outputWidth !== plan.cropWidth ||
    plan.outputHeight !== plan.cropHeight;
  const scaleSuffix = needsScale
    ? `,scale=${plan.outputWidth}:${plan.outputHeight}:flags=lanczos`
    : "";

  return `${cropFilter}${scaleSuffix},setsar=1`;
}
