import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildFaceTrackDocument,
  buildFfmpegCropExpression,
  computeBoxIoU,
  DEFAULT_CONTACT_SHEET_COLS,
  DEFAULT_CONTACT_SHEET_ROWS,
  DEFAULT_EYE_LINE_RATIO,
  DEFAULT_FACE_CONF_THRESHOLD,
  DEFAULT_FACE_NMS_IOU_THRESHOLD,
  DEFAULT_FACE_SAMPLE_FPS,
  DEFAULT_REFRAME_ASPECT,
  ensureWorkspaceLayout,
  evaluateCropAtTimeMs,
  planFaceCrop,
  readFaceTrack,
  readProjectManifest,
  recommendFramingMode,
  resolveWorkspaceDir,
  SAFE_ZONE_9_16,
  workspacePaths,
  writeFaceTrack,
  writeProjectManifest,
  writeReframeDocument,
  type CropPlan,
  type FaceFrame,
  type FaceLandmarks,
  type FaceTrackDocument,
  type FramingMode,
  type MediaMetadata,
  type NormalizedBox,
  type ProjectManifest,
  type RawFaceDetection,
  type RawFaceFrame,
  type ReframeDocument,
} from "@shilp/core";
import {
  assertFfmpegAvailable,
  computeSafeFfmpegThreads,
  probeVideoMetadata,
  runProcess,
} from "./ffmpeg.js";
import { runFfmpegEncodeWithFallback } from "./hwaccel.js";
import { assertSafeWorkspaceOutputPath } from "./ffmpeg-tools.js";
import {
  commitRenderedVersion,
  createStagingOutputPath,
  ensureVersionTree,
  resolveBaseVersion,
  shouldCommitRender,
} from "./versions.js";

export const YUNET_MODEL_NAME = "yunet-2023mar";
export const YUNET_INPUT_SIZE = 640;
const YUNET_STRIDES = [8, 16, 32] as const;

export function defaultYuNetModelPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "../models/face_detection_yunet_2023mar.onnx");
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

export interface YuNetTensorMap {
  [name: string]: {
    data: ArrayLike<number>;
    dims?: readonly number[];
  };
}

export interface DecodeYuNetOptions {
  inputWidth?: number;
  inputHeight?: number;
  scaledWidth: number;
  scaledHeight: number;
  confThreshold?: number;
  nmsThreshold?: number;
}

/**
 * Pure YuNet ONNX multi-scale output decoder (`cls_{8,16,32}`, `obj_{8,16,32}`,
 * `bbox_{8,16,32}`, `kps_{8,16,32}`) with `sqrt(cls * obj)` scoring, IoU NMS,
 * and mapping from unpadded `(scaledWidth, scaledHeight)` to normalized `[0..1]`.
 */
export function decodeYuNetOutputs(
  outputs: YuNetTensorMap,
  options: DecodeYuNetOptions,
): RawFaceDetection[] {
  const inputW = options.inputWidth ?? YUNET_INPUT_SIZE;
  const inputH = options.inputHeight ?? YUNET_INPUT_SIZE;
  const scaledW = Math.max(1, options.scaledWidth);
  const scaledH = Math.max(1, options.scaledHeight);
  const confThreshold = options.confThreshold ?? DEFAULT_FACE_CONF_THRESHOLD;
  const nmsThreshold = options.nmsThreshold ?? DEFAULT_FACE_NMS_IOU_THRESHOLD;

  const candidates: RawFaceDetection[] = [];

  for (const stride of YUNET_STRIDES) {
    const clsTensor = outputs[`cls_${stride}`];
    const objTensor = outputs[`obj_${stride}`];
    const bboxTensor = outputs[`bbox_${stride}`];
    const kpsTensor = outputs[`kps_${stride}`];

    if (!clsTensor || !objTensor || !bboxTensor) {
      continue;
    }

    const gridW = Math.floor(inputW / stride);
    const gridH = Math.floor(inputH / stride);
    const cls = clsTensor.data;
    const obj = objTensor.data;
    const bbox = bboxTensor.data;
    const kps = kpsTensor?.data;

    for (let r = 0; r < gridH; r++) {
      for (let c = 0; c < gridW; c++) {
        const idx = r * gridW + c;
        const cScore = clamp01(Number(cls[idx] ?? 0));
        const oScore = clamp01(Number(obj[idx] ?? 0));
        const score = Math.sqrt(cScore * oScore);
        if (score < confThreshold) {
          continue;
        }

        const bOff = idx * 4;
        const cx = (c + Number(bbox[bOff] ?? 0)) * stride;
        const cy = (r + Number(bbox[bOff + 1] ?? 0)) * stride;
        const bw = Math.exp(Number(bbox[bOff + 2] ?? 0)) * stride;
        const bh = Math.exp(Number(bbox[bOff + 3] ?? 0)) * stride;

        const x1 = clamp01((cx - bw / 2) / scaledW);
        const y1 = clamp01((cy - bh / 2) / scaledH);
        const x2 = clamp01((cx + bw / 2) / scaledW);
        const y2 = clamp01((cy + bh / 2) / scaledH);
        const normW = Math.max(0, x2 - x1);
        const normH = Math.max(0, y2 - y1);

        if (normW <= 0.001 || normH <= 0.001) {
          continue;
        }

        const box: NormalizedBox = {
          x: Math.round(x1 * 10000) / 10000,
          y: Math.round(y1 * 10000) / 10000,
          width: Math.round(normW * 10000) / 10000,
          height: Math.round(normH * 10000) / 10000,
        };

        let landmarks: FaceLandmarks | undefined;
        if (kps) {
          const kOff = idx * 10;
          const pt = (k: number) => ({
            x:
              Math.round(
                clamp01(((c + Number(kps[kOff + k * 2] ?? 0)) * stride) / scaledW) *
                  10000,
              ) / 10000,
            y:
              Math.round(
                clamp01(
                  ((r + Number(kps[kOff + k * 2 + 1] ?? 0)) * stride) / scaledH,
                ) * 10000,
              ) / 10000,
          });
          landmarks = {
            rightEye: pt(0),
            leftEye: pt(1),
            nose: pt(2),
            rightMouth: pt(3),
            leftMouth: pt(4),
          };
        }

        candidates.push({
          score: Math.round(score * 10000) / 10000,
          box,
          ...(landmarks ? { landmarks } : {}),
        });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const kept: RawFaceDetection[] = [];
  for (const cand of candidates) {
    const suppressed = kept.some(
      (existing) => computeBoxIoU(existing.box, cand.box) > nmsThreshold,
    );
    if (!suppressed) {
      kept.push(cand);
    }
  }
  return kept;
}

export interface SampledBgrFrameBatch {
  inputWidth: number;
  inputHeight: number;
  scaledWidth: number;
  scaledHeight: number;
  sampleFps: number;
  frameBuffers: Buffer[];
}

export function computeLetterboxScale(
  sourceWidth: number,
  sourceHeight: number,
  inputSize = YUNET_INPUT_SIZE,
): { scaledWidth: number; scaledHeight: number } {
  const scale = Math.min(inputSize / sourceWidth, inputSize / sourceHeight);
  const scaledWidth = Math.max(
    2,
    Math.min(inputSize, Math.round(sourceWidth * scale)),
  );
  const scaledHeight = Math.max(
    2,
    Math.min(inputSize, Math.round(sourceHeight * scale)),
  );
  return { scaledWidth, scaledHeight };
}

/**
 * Extracts evenly sampled BGR24 frames scaled with preserved aspect ratio and
 * bottom/right black padding into a 640×640 canvas for YuNet ONNX inference.
 */
export async function extractSampledBgrFrames(
  videoPath: string,
  metadata: Pick<MediaMetadata, "width" | "height">,
  sampleFps = DEFAULT_FACE_SAMPLE_FPS,
  inputSize = YUNET_INPUT_SIZE,
): Promise<SampledBgrFrameBatch> {
  await assertFfmpegAvailable();
  const { scaledWidth, scaledHeight } = computeLetterboxScale(
    metadata.width,
    metadata.height,
    inputSize,
  );

  const vf = `fps=${sampleFps},scale=${scaledWidth}:${scaledHeight}:flags=bilinear,pad=${inputSize}:${inputSize}:0:0:black`;
  const { stdout } = await runProcess("ffmpeg", [
    "-v",
    "error",
    "-i",
    path.resolve(videoPath),
    "-an",
    "-vf",
    vf,
    "-f",
    "rawvideo",
    "-pix_fmt",
    "bgr24",
    "pipe:1",
  ]);

  const bytesPerFrame = inputSize * inputSize * 3;
  const frameCount = Math.floor(stdout.length / bytesPerFrame);
  const frameBuffers: Buffer[] = [];
  for (let i = 0; i < frameCount; i++) {
    const start = i * bytesPerFrame;
    frameBuffers.push(stdout.subarray(start, start + bytesPerFrame));
  }

  return {
    inputWidth: inputSize,
    inputHeight: inputSize,
    scaledWidth,
    scaledHeight,
    sampleFps,
    frameBuffers,
  };
}

export interface FaceDetector {
  readonly modelName: string;
  detectVideo(
    videoPath: string,
    metadata: MediaMetadata,
    options?: {
      sampleFps?: number;
      confThreshold?: number;
      nmsThreshold?: number;
    },
  ): Promise<RawFaceFrame[]>;
}

interface OrtModule {
  InferenceSession: {
    create(
      modelPath: string,
      options?: { executionProviders?: string[] },
    ): Promise<{
      inputNames: string[];
      run(
        feeds: Record<string, unknown>,
      ): Promise<Record<string, { data: Float32Array; dims: number[] }>>;
      release?: () => Promise<void>;
    }>;
  };
  Tensor: new (
    type: string,
    data: Float32Array,
    dims: number[],
  ) => unknown;
}

function loadOnnxRuntime(): OrtModule {
  const reqFromHere = createRequire(import.meta.url);
  try {
    return reqFromHere("onnxruntime-node") as OrtModule;
  } catch {
    const avrVadEntry = reqFromHere.resolve("avr-vad");
    const reqFromAvr = createRequire(avrVadEntry);
    return reqFromAvr("onnxruntime-node") as OrtModule;
  }
}

/**
 * Local CPU YuNet ONNX face detector outputting normalized bounding boxes and
 * 5 facial landmarks with zero cloud or network dependencies.
 */
export class YuNetFaceDetector implements FaceDetector {
  readonly modelName = YUNET_MODEL_NAME;
  private readonly modelPath: string;

  constructor(modelPath = defaultYuNetModelPath()) {
    this.modelPath = modelPath;
  }

  async detectVideo(
    videoPath: string,
    metadata: MediaMetadata,
    options?: {
      sampleFps?: number;
      confThreshold?: number;
      nmsThreshold?: number;
    },
  ): Promise<RawFaceFrame[]> {
    if (!existsSync(this.modelPath)) {
      throw new Error(`YuNet ONNX model not found at ${this.modelPath}.`);
    }

    const sampleFps = options?.sampleFps ?? DEFAULT_FACE_SAMPLE_FPS;
    const batch = await extractSampledBgrFrames(
      videoPath,
      metadata,
      sampleFps,
      YUNET_INPUT_SIZE,
    );

    const ort = loadOnnxRuntime();
    const session = await ort.InferenceSession.create(this.modelPath, {
      executionProviders: ["cpu"],
    });
    const inputName = session.inputNames[0] ?? "input";

    const planeSize = batch.inputWidth * batch.inputHeight;
    const tensorData = new Float32Array(3 * planeSize);
    const rawFrames: RawFaceFrame[] = [];

    try {
      for (let i = 0; i < batch.frameBuffers.length; i++) {
        const buf = batch.frameBuffers[i]!;
        // Convert interleaved HWC BGR bytes to NCHW Float32 [0..255] expected by YuNet.
        for (let p = 0; p < planeSize; p++) {
          const off = p * 3;
          tensorData[p] = buf[off]!;
          tensorData[planeSize + p] = buf[off + 1]!;
          tensorData[2 * planeSize + p] = buf[off + 2]!;
        }

        const inputTensor = new ort.Tensor("float32", tensorData, [
          1,
          3,
          batch.inputHeight,
          batch.inputWidth,
        ]);
        const outputs = await session.run({ [inputName]: inputTensor });

        const detections = decodeYuNetOutputs(outputs, {
          inputWidth: batch.inputWidth,
          inputHeight: batch.inputHeight,
          scaledWidth: batch.scaledWidth,
          scaledHeight: batch.scaledHeight,
          confThreshold: options?.confThreshold,
          nmsThreshold: options?.nmsThreshold,
        });

        const timeMs = Math.min(
          metadata.durationMs,
          Math.round((i / sampleFps) * 1000),
        );
        rawFrames.push({ index: i, timeMs, detections });
      }
    } finally {
      if (typeof session.release === "function") {
        await session.release();
      }
    }

    return rawFrames;
  }
}

async function resolveVideoAndWorkspace(params: {
  videoPath?: string;
  workspaceDir?: string;
  baseVersionId?: string;
}): Promise<{
  workspaceDir: string;
  videoPath: string;
  manifest: ProjectManifest;
  baseVersionId: string;
}> {
  if (params.workspaceDir && !params.videoPath) {
    const ws = path.resolve(params.workspaceDir);
    const manifest = await readProjectManifest(ws);
    const base = await resolveBaseVersion(ws, params.baseVersionId);
    return {
      workspaceDir: ws,
      videoPath: base.videoPath,
      manifest,
      baseVersionId: base.node.id,
    };
  }

  if (!params.videoPath) {
    throw new Error("Either videoPath or workspaceDir is required.");
  }

  let absVideo = path.resolve(params.videoPath);
  if (
    !existsSync(absVideo) &&
    params.workspaceDir &&
    !path.isAbsolute(params.videoPath)
  ) {
    const wsRelative = path.resolve(params.workspaceDir, params.videoPath);
    if (existsSync(wsRelative)) {
      absVideo = wsRelative;
    }
  }
  if (!existsSync(absVideo)) {
    throw new Error(`Input video not found: ${absVideo}`);
  }

  const workspaceDir = resolveWorkspaceDir(absVideo, params.workspaceDir);
  const paths = await ensureWorkspaceLayout(workspaceDir);

  let manifest: ProjectManifest;
  if (existsSync(paths.projectJson)) {
    manifest = await readProjectManifest(workspaceDir);
  } else {
    const metadata = await probeVideoMetadata(absVideo, { requireAudio: false });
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

  const { tree } = await ensureVersionTree(workspaceDir);
  return {
    workspaceDir,
    videoPath: absVideo,
    manifest,
    baseVersionId: params.baseVersionId ?? tree.headId,
  };
}

export interface TrackFacesOptions {
  videoPath?: string;
  workspaceDir?: string;
  baseVersionId?: string;
  sampleFps?: number;
  confThreshold?: number;
  nmsThreshold?: number;
  force?: boolean;
  detector?: FaceDetector;
}

export interface TrackFacesResult {
  workspaceDir: string;
  videoPath: string;
  facesJsonPath: string;
  reusedExisting: boolean;
  recommendedMode: "static" | "smooth_follow";
  faceTrack: FaceTrackDocument;
}

export async function trackFaces(
  options: TrackFacesOptions,
): Promise<TrackFacesResult> {
  const { workspaceDir, videoPath } = await resolveVideoAndWorkspace({
    videoPath: options.videoPath,
    workspaceDir: options.workspaceDir,
    baseVersionId: options.baseVersionId,
  });
  const paths = workspacePaths(workspaceDir);

  const sampleFps = options.sampleFps ?? DEFAULT_FACE_SAMPLE_FPS;
  if (!Number.isFinite(sampleFps) || sampleFps <= 0) {
    throw new Error(`sampleFps must be a positive number (received ${String(sampleFps)}).`);
  }

  const metadata = await probeVideoMetadata(videoPath, { requireAudio: false });

  if (!options.force) {
    const existing = await readFaceTrack(workspaceDir);
    if (
      existing &&
      existing.sourceWidth === metadata.width &&
      existing.sourceHeight === metadata.height &&
      Math.abs(existing.durationMs - metadata.durationMs) <= 250 &&
      Math.abs(existing.sampleFps - sampleFps) < 0.001
    ) {
      return {
        workspaceDir,
        videoPath,
        facesJsonPath: paths.facesJson,
        reusedExisting: true,
        recommendedMode: recommendFramingMode(existing),
        faceTrack: existing,
      };
    }
  }

  const detector = options.detector ?? new YuNetFaceDetector();
  const rawFrames = await detector.detectVideo(videoPath, metadata, {
    sampleFps,
    confThreshold: options.confThreshold,
    nmsThreshold: options.nmsThreshold,
  });

  const faceTrack = buildFaceTrackDocument({
    model: detector.modelName,
    sourceWidth: metadata.width,
    sourceHeight: metadata.height,
    durationMs: metadata.durationMs,
    sampleFps,
    rawFrames,
  });

  await writeFaceTrack(workspaceDir, faceTrack);

  return {
    workspaceDir,
    videoPath,
    facesJsonPath: paths.facesJson,
    reusedExisting: false,
    recommendedMode: recommendFramingMode(faceTrack),
    faceTrack,
  };
}

export interface ReframeVideoOptions {
  workspaceDir?: string;
  videoPath?: string;
  outputPath?: string;
  aspect?: string;
  mode?: FramingMode;
  zoom?: number;
  eyeLineRatio?: number;
  trackId?: string;
  outputWidth?: number;
  outputHeight?: number;
  sampleFps?: number;
  forceTrack?: boolean;
  detector?: FaceDetector;
  allowedOutputPaths?: string[];
  baseVersionId?: string;
  commit?: boolean;
  label?: string;
  reason?: string;
  prompt?: string;
}

export interface ReframeVideoResult {
  workspaceDir: string;
  inputVideoPath: string;
  outputPath: string;
  plan: CropPlan;
  durationMs: number;
  width: number;
  height: number;
  warning?: string;
  versionId?: string;
  parentId?: string;
  currentOutputPath?: string;
  exportedOutputPath?: string;
}

export async function reframeVideo(
  options: ReframeVideoOptions,
): Promise<ReframeVideoResult> {
  const { workspaceDir, videoPath, baseVersionId } =
    await resolveVideoAndWorkspace({
      videoPath: options.videoPath,
      workspaceDir: options.workspaceDir,
      baseVersionId: options.baseVersionId,
    });
  const paths = await ensureWorkspaceLayout(workspaceDir);

  const tracked = await trackFaces({
    workspaceDir,
    videoPath,
    sampleFps: options.sampleFps,
    force: options.forceTrack,
    detector: options.detector,
  });

  const plan = planFaceCrop(tracked.faceTrack, {
    aspect: options.aspect ?? DEFAULT_REFRAME_ASPECT,
    mode: options.mode ?? "auto",
    zoom: options.zoom ?? 1.0,
    eyeLineRatio: options.eyeLineRatio ?? DEFAULT_EYE_LINE_RATIO,
    trackId: options.trackId,
    outputWidth: options.outputWidth,
    outputHeight: options.outputHeight,
  });

  const willCommit = shouldCommitRender(workspaceDir, {
    commit: options.commit,
    outputPath: options.outputPath,
    defaultCommit: true,
  });

  const validatedExplicitOut = options.outputPath
    ? await assertSafeWorkspaceOutputPath({
        workspaceDir,
        outputPath: options.outputPath,
        inputPaths: [videoPath],
        allowedOutputPaths: options.allowedOutputPaths,
      })
    : undefined;

  const targetOutput = willCommit
    ? createStagingOutputPath(workspaceDir, "reframe")
    : (validatedExplicitOut ??
      (await assertSafeWorkspaceOutputPath({
        workspaceDir,
        outputPath: paths.defaultReframedMp4,
        inputPaths: [videoPath],
        allowedOutputPaths: options.allowedOutputPaths,
      })));

  const videoFilter = buildFfmpegCropExpression(plan);
  const filterGraph = `[0:v]${videoFilter}[vout]`;
  const filterScriptPath = path.join(paths.cacheDir, "reframe.filtergraph.txt");
  await writeFile(filterScriptPath, `${filterGraph}\n`, "utf8");

  const meta = await probeVideoMetadata(videoPath, { requireAudio: false });
  const ffmpegArgs = [
    "-nostdin",
    "-y",
    "-v",
    "error",
    "-i",
    path.resolve(videoPath),
    "-filter_complex_script",
    path.resolve(filterScriptPath),
    "-map",
    "[vout]",
  ];

  if (meta.hasAudio) {
    ffmpegArgs.push("-map", "0:a?", "-c:a", "copy");
  } else {
    ffmpegArgs.push("-an");
  }

  const safeThreads = computeSafeFfmpegThreads();
  try {
    await runFfmpegEncodeWithFallback({
      threads: safeThreads,
      buildArgs: (encSpec) => [
        ...ffmpegArgs,
        ...encSpec.videoArgs,
        "-movflags",
        "+faststart",
        targetOutput,
      ],
    });
  } catch (err) {
    if (willCommit) {
      await rm(targetOutput, { force: true }).catch(() => {});
    }
    throw err;
  }

  const reframeDoc: ReframeDocument = {
    version: 1,
    updatedAt: new Date().toISOString(),
    inputVideoPath: videoPath,
    plan,
  };
  await writeReframeDocument(workspaceDir, reframeDoc);

  if (willCommit) {
    try {
      const committed = await commitRenderedVersion({
        workspaceDir,
        parentId: baseVersionId,
        kind: "reframe",
        stagedVideoPath: targetOutput,
        exportOutputPath: validatedExplicitOut,
        label: options.label,
        reason:
          options.reason ??
          `Reframe ${plan.aspect} (${plan.resolvedMode}, zoom ${plan.zoom}x)`,
        prompt: options.prompt,
        reframeSnapshot: reframeDoc,
      });

      const outMeta = await probeVideoMetadata(committed.videoPath, {
        requireAudio: false,
      });

      return {
        workspaceDir,
        inputVideoPath: videoPath,
        outputPath: committed.videoPath,
        plan,
        durationMs: outMeta.durationMs,
        width: outMeta.width,
        height: outMeta.height,
        ...(plan.warning ? { warning: plan.warning } : {}),
        versionId: committed.node.id,
        parentId: baseVersionId,
        currentOutputPath: committed.currentOutputPath,
        ...(committed.exportedOutputPath
          ? { exportedOutputPath: committed.exportedOutputPath }
          : {}),
      };
    } catch (err) {
      await rm(targetOutput, { force: true }).catch(() => {});
      throw err;
    }
  }

  const outMeta = await probeVideoMetadata(targetOutput, {
    requireAudio: false,
  });

  return {
    workspaceDir,
    inputVideoPath: videoPath,
    outputPath: targetOutput,
    plan,
    durationMs: outMeta.durationMs,
    width: outMeta.width,
    height: outMeta.height,
    ...(plan.warning ? { warning: plan.warning } : {}),
  };
}

export interface RenderContactSheetOptions {
  workspaceDir?: string;
  videoPath?: string;
  baseVersionId?: string;
  outputPath?: string;
  cols?: number;
  rows?: number;
  aspect?: string;
  mode?: FramingMode;
  zoom?: number;
  eyeLineRatio?: number;
  trackId?: string;
  drawFaceBoxes?: boolean;
  drawSafeZones?: boolean;
  allowedOutputPaths?: string[];
}

export interface RenderContactSheetResult {
  workspaceDir: string;
  videoPath: string;
  outputPath: string;
  cols: number;
  rows: number;
  frameCount: number;
  timestampsMs: number[];
  drewFaceBoxes: boolean;
  drewCropBoxes: boolean;
  drewSafeZones: boolean;
}

function formatTimestampLabel(ms: number): string {
  const totalSec = ms / 1000;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec - mins * 60;
  const secStr = secs.toFixed(1).padStart(4, "0");
  return `${String(mins).padStart(2, "0")}:${secStr}`;
}

function escapeDrawtext(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/:/g, "\\:").replace(/'/g, "\\'");
}

function findNearestFaceFrame(
  frames: FaceFrame[],
  timeMs: number,
  maxDeltaMs: number,
): FaceFrame | undefined {
  let best: FaceFrame | undefined;
  let bestDist = Infinity;
  for (const frame of frames) {
    const dist = Math.abs(frame.timeMs - timeMs);
    if (dist < bestDist) {
      bestDist = dist;
      best = frame;
    }
  }
  return best && bestDist <= maxDeltaMs ? best : undefined;
}

export async function renderContactSheet(
  options: RenderContactSheetOptions,
): Promise<RenderContactSheetResult> {
  const { workspaceDir, videoPath } = await resolveVideoAndWorkspace({
    videoPath: options.videoPath,
    workspaceDir: options.workspaceDir,
    baseVersionId: options.baseVersionId,
  });
  const paths = await ensureWorkspaceLayout(workspaceDir);

  const cols = options.cols ?? DEFAULT_CONTACT_SHEET_COLS;
  const rows = options.rows ?? DEFAULT_CONTACT_SHEET_ROWS;
  if (!Number.isInteger(cols) || cols < 1 || !Number.isInteger(rows) || rows < 1) {
    throw new Error("Contact sheet cols and rows must be positive integers.");
  }

  const targetOutput = await assertSafeWorkspaceOutputPath({
    workspaceDir,
    outputPath: options.outputPath ?? paths.defaultContactSheetPng,
    inputPaths: [videoPath],
    allowedOutputPaths: options.allowedOutputPaths,
  });

  const meta = await probeVideoMetadata(videoPath, { requireAudio: false });
  const frameCount = cols * rows;
  const timestampsMs: number[] = [];
  for (let i = 0; i < frameCount; i++) {
    const t = Math.round(((i + 0.5) / frameCount) * meta.durationMs);
    timestampsMs.push(Math.max(0, Math.min(Math.max(0, meta.durationMs - 1), t)));
  }

  const faceTrack = options.drawFaceBoxes
    ? await readFaceTrack(workspaceDir)
    : undefined;
  const hasUsableFaces =
    Boolean(faceTrack) &&
    faceTrack!.sourceWidth === meta.width &&
    faceTrack!.sourceHeight === meta.height;

  let cropPlan: CropPlan | undefined;
  if (hasUsableFaces && faceTrack) {
    cropPlan = planFaceCrop(faceTrack, {
      aspect: options.aspect ?? DEFAULT_REFRAME_ASPECT,
      mode: options.mode ?? "auto",
      zoom: options.zoom ?? 1.0,
      eyeLineRatio: options.eyeLineRatio ?? DEFAULT_EYE_LINE_RATIO,
      trackId: options.trackId,
    });
  }

  // Scale tiles to crisp inspection size while preserving aspect ratio (even dims).
  const maxTileDim = 420;
  const scale = Math.min(maxTileDim / meta.width, maxTileDim / meta.height, 1);
  const tileW = Math.max(
    64,
    Math.floor((meta.width * scale) / 2) * 2,
  );
  const tileH = Math.max(
    64,
    Math.floor((meta.height * scale) / 2) * 2,
  );

  const inputArgs: string[] = [];
  const filterLines: string[] = [];
  const tileLabels: string[] = [];

  for (let i = 0; i < frameCount; i++) {
    const tMs = timestampsMs[i]!;
    inputArgs.push("-ss", (tMs / 1000).toFixed(3), "-i", path.resolve(videoPath));

    const chain: string[] = ["trim=end_frame=1", "setpts=PTS-STARTPTS"];

    if (hasUsableFaces && faceTrack) {
      const maxDeltaMs = Math.max(600, Math.round((1500 / faceTrack.sampleFps)));
      const nearest = findNearestFaceFrame(faceTrack.frames, tMs, maxDeltaMs);
      if (nearest) {
        for (const face of nearest.faces) {
          const fx = Math.round(face.box.x * meta.width);
          const fy = Math.round(face.box.y * meta.height);
          const fw = Math.max(2, Math.round(face.box.width * meta.width));
          const fh = Math.max(2, Math.round(face.box.height * meta.height));
          const color =
            face.trackId === (cropPlan?.trackId ?? faceTrack.primaryTrackId)
              ? "lime@0.9"
              : "yellow@0.8";
          chain.push(`drawbox=x=${fx}:y=${fy}:w=${fw}:h=${fh}:color=${color}:t=3`);
        }
      }
    }

    if (cropPlan) {
      const rect = evaluateCropAtTimeMs(cropPlan, tMs);
      const cx = Math.round(rect.x);
      const cy = Math.round(rect.y);
      const cw = Math.max(2, Math.round(rect.width));
      const ch = Math.max(2, Math.round(rect.height));
      chain.push(`drawbox=x=${cx}:y=${cy}:w=${cw}:h=${ch}:color=cyan@0.95:t=4`);
    }

    chain.push(`scale=${tileW}:${tileH}:flags=lanczos`, "setsar=1");

    if (options.drawSafeZones) {
      const topH = Math.round(tileH * SAFE_ZONE_9_16.top);
      const botY = Math.round(tileH * (1 - SAFE_ZONE_9_16.bottom));
      const botH = tileH - botY;
      const leftW = Math.round(tileW * SAFE_ZONE_9_16.left);
      const rightX = Math.round(tileW * (1 - SAFE_ZONE_9_16.right));
      const rightW = tileW - rightX;
      const midH = Math.max(2, botY - topH);
      const safeW = Math.max(2, rightX - leftW);

      chain.push(
        `drawbox=x=0:y=0:w=${tileW}:h=${topH}:color=red@0.18:t=fill`,
        `drawbox=x=0:y=${botY}:w=${tileW}:h=${botH}:color=red@0.18:t=fill`,
        `drawbox=x=${rightX}:y=${topH}:w=${rightW}:h=${midH}:color=red@0.18:t=fill`,
        `drawbox=x=0:y=${topH}:w=${leftW}:h=${midH}:color=red@0.18:t=fill`,
        `drawbox=x=${leftW}:y=${topH}:w=${safeW}:h=${midH}:color=lime@0.85:t=2`,
      );
    }

    const label = escapeDrawtext(formatTimestampLabel(tMs));
    chain.push(
      `drawtext=text='${label}':x=8:y=8:fontsize=16:fontcolor=white:box=1:boxcolor=black@0.65:boxborderw=4`,
    );

    const outLabel = `[t${i}]`;
    tileLabels.push(outLabel);
    filterLines.push(`[${i}:v]${chain.join(",")}${outLabel}`);
  }

  filterLines.push(
    `${tileLabels.join("")}concat=n=${frameCount}:v=1:a=0,tile=${cols}x${rows}:padding=6:margin=6:color=black[sheet]`,
  );

  const filterScriptPath = path.join(
    paths.cacheDir,
    "contact-sheet.filtergraph.txt",
  );
  await writeFile(filterScriptPath, `${filterLines.join(";\n")}\n`, "utf8");

  await runProcess("ffmpeg", [
    "-nostdin",
    "-y",
    "-v",
    "error",
    ...inputArgs,
    "-filter_complex_script",
    path.resolve(filterScriptPath),
    "-map",
    "[sheet]",
    "-frames:v",
    "1",
    targetOutput,
  ]);

  return {
    workspaceDir,
    videoPath,
    outputPath: targetOutput,
    cols,
    rows,
    frameCount,
    timestampsMs,
    drewFaceBoxes: Boolean(hasUsableFaces),
    drewCropBoxes: Boolean(cropPlan),
    drewSafeZones: Boolean(options.drawSafeZones),
  };
}
