import { z } from "zod";
import {
  DEFAULT_CROSSFADE_MS,
  DEFAULT_MAX_PAUSE_MS,
  DEFAULT_MIN_MERGE_GAP_MS,
  DEFAULT_NORMALIZE_AUDIO,
  DEFAULT_RMS_FRAME_MS,
  DEFAULT_SNAP_WINDOW_MS,
  DEFAULT_TARGET_LUFS,
  DEFAULT_WORD_PADDING_MS,
} from "./constants.js";

export const MediaMetadataSchema = z.object({
  sourcePath: z.string().min(1),
  durationMs: z.number().nonnegative(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fps: z.number().positive(),
  videoCodec: z.string().min(1),
  audioCodec: z.string().min(1),
  audioSampleRate: z.number().int().positive(),
  audioChannels: z.number().int().positive(),
  hasAudio: z.boolean(),
});
export type MediaMetadata = z.infer<typeof MediaMetadataSchema>;

export const ProjectManifestSchema = z.object({
  version: z.literal(1),
  createdAt: z.string(),
  updatedAt: z.string(),
  sourcePath: z.string().min(1),
  workspaceDir: z.string().min(1),
  metadata: MediaMetadataSchema,
});
export type ProjectManifest = z.infer<typeof ProjectManifestSchema>;

export const RmsEnvelopeSchema = z.object({
  version: z.literal(1),
  frameMs: z.number().int().positive().default(DEFAULT_RMS_FRAME_MS),
  sampleRate: z.number().int().positive(),
  durationMs: z.number().nonnegative(),
  speechPeakDbfs: z.number(),
  framesDbfs: z.array(z.number()),
});
export type RmsEnvelope = z.infer<typeof RmsEnvelopeSchema>;

export const VadSegmentSchema = z.object({
  startMs: z.number().nonnegative(),
  endMs: z.number().nonnegative(),
  durationMs: z.number().nonnegative(),
  peakProb: z.number().min(0).max(1),
});
export type VadSegment = z.infer<typeof VadSegmentSchema>;

export const VadTimelineSchema = z.object({
  version: z.literal(1),
  model: z.string().min(1),
  sampleRate: z.number().int().positive(),
  frameMs: z.number().positive(),
  durationMs: z.number().nonnegative(),
  threshold: z.number().min(0).max(1),
  frameProbs: z.array(z.number().min(0).max(1)),
  speechSegments: z.array(VadSegmentSchema),
});
export type VadTimeline = z.infer<typeof VadTimelineSchema>;

export const WordTokenSchema = z.object({
  id: z.string().min(1),
  index: z.number().int().nonnegative(),
  text: z.string().min(1),
  punctuatedText: z.string().min(1),
  startMs: z.number().nonnegative(),
  endMs: z.number().nonnegative(),
  confidence: z.number().min(0).max(1),
  isFiller: z.boolean(),
  speaker: z.number().int().nonnegative().optional(),
});
export type WordToken = z.infer<typeof WordTokenSchema>;

export const GapKindSchema = z.enum(["silence", "breath", "audio"]);
export type GapKind = z.infer<typeof GapKindSchema>;

export const GapEventSchema = z.object({
  id: z.string().min(1),
  afterWordId: z.string().nullable(),
  beforeWordId: z.string().nullable(),
  startMs: z.number().nonnegative(),
  endMs: z.number().nonnegative(),
  durationMs: z.number().nonnegative(),
  kind: GapKindSchema,
  peakDbfs: z.number(),
  meanDbfs: z.number(),
});
export type GapEvent = z.infer<typeof GapEventSchema>;

export const TranscriptDocumentSchema = z.object({
  version: z.literal(1),
  provider: z.string().min(1),
  model: z.string().min(1),
  language: z.string().optional(),
  durationMs: z.number().nonnegative(),
  words: z.array(WordTokenSchema),
  gaps: z.array(GapEventSchema),
});
export type TranscriptDocument = z.infer<typeof TranscriptDocumentSchema>;

export const RenderOptionsSchema = z.object({
  wordPaddingMs: z.number().nonnegative().default(DEFAULT_WORD_PADDING_MS),
  maxPauseMs: z.number().nonnegative().default(DEFAULT_MAX_PAUSE_MS),
  crossfadeMs: z.number().nonnegative().default(DEFAULT_CROSSFADE_MS),
  normalizeAudio: z.boolean().default(DEFAULT_NORMALIZE_AUDIO),
  targetLufs: z.number().max(0).default(DEFAULT_TARGET_LUFS),
  minMergeGapMs: z.number().nonnegative().default(DEFAULT_MIN_MERGE_GAP_MS),
  snapWindowMs: z.number().nonnegative().default(DEFAULT_SNAP_WINDOW_MS),
});
export type RenderOptions = z.infer<typeof RenderOptionsSchema>;

export const EdlHistoryEntrySchema = z.object({
  revision: z.number().int().nonnegative(),
  timestamp: z.string(),
  reason: z.string().optional(),
  opCount: z.number().int().nonnegative(),
});
export type EdlHistoryEntry = z.infer<typeof EdlHistoryEntrySchema>;

export const EdlDocumentSchema = z.object({
  version: z.literal(1),
  revision: z.number().int().nonnegative(),
  droppedWordIds: z.array(z.string()),
  pauseOverridesMs: z.record(z.string(), z.number().nonnegative()),
  trimLongPauses: z.boolean(),
  trimBreaths: z.boolean(),
  renderOptions: RenderOptionsSchema,
  history: z.array(EdlHistoryEntrySchema),
});
export type EdlDocument = z.infer<typeof EdlDocumentSchema>;

export const EdlOpSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("drop_words"),
    wordIds: z.array(z.string().min(1)).optional(),
    fromWordId: z.string().min(1).optional(),
    toWordId: z.string().min(1).optional(),
    reason: z.string().optional(),
  }),
  z.object({
    type: z.literal("keep_words"),
    wordIds: z.array(z.string().min(1)).optional(),
    fromWordId: z.string().min(1).optional(),
    toWordId: z.string().min(1).optional(),
    reason: z.string().optional(),
  }),
  z.object({
    type: z.literal("drop_fillers"),
    reason: z.string().optional(),
  }),
  z.object({
    type: z.literal("trim_pauses"),
    maxPauseMs: z.number().nonnegative().optional(),
    trimLongPauses: z.boolean().optional(),
    trimBreaths: z.boolean().optional(),
    reason: z.string().optional(),
  }),
  z.object({
    type: z.literal("set_pause_after"),
    wordId: z.string().min(1),
    pauseMs: z.number().nonnegative().nullable(),
    reason: z.string().optional(),
  }),
  z.object({
    type: z.literal("set_render_options"),
    options: RenderOptionsSchema.partial(),
    reason: z.string().optional(),
  }),
  z.object({
    type: z.literal("reset"),
    reason: z.string().optional(),
  }),
]);
export type EdlOp = z.infer<typeof EdlOpSchema>;

export const PlannedSegmentSchema = z.object({
  index: z.number().int().nonnegative(),
  startMs: z.number().nonnegative(),
  endMs: z.number().nonnegative(),
  durationMs: z.number().positive(),
  wordIds: z.array(z.string().min(1)).min(1),
});
export type PlannedSegment = z.infer<typeof PlannedSegmentSchema>;

export interface RoughCutWarning {
  segmentIndex: number;
  edge: "start" | "end";
  wordId: string;
  wordText: string;
  adjacentDroppedWordId: string;
  adjacentDroppedWordText: string;
  cutMs: number;
  rmsDbfs: number;
  vadProb: number;
  isFinalEnding: boolean;
  message: string;
}

export interface EdlSummary {
  sourceDurationMs: number;
  estimatedOutputDurationMs: number;
  savedMs: number;
  savedPercent: number;
  totalWordCount: number;
  keptWordCount: number;
  droppedWordCount: number;
  segmentCount: number;
  cutCount: number;
  segments: PlannedSegment[];
  roughCuts: RoughCutWarning[];
}

export const NormalizedPointSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});
export type NormalizedPoint = z.infer<typeof NormalizedPointSchema>;

export const NormalizedBoxSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0).max(1),
  height: z.number().min(0).max(1),
});
export type NormalizedBox = z.infer<typeof NormalizedBoxSchema>;

export const FaceLandmarksSchema = z.object({
  rightEye: NormalizedPointSchema,
  leftEye: NormalizedPointSchema,
  nose: NormalizedPointSchema,
  rightMouth: NormalizedPointSchema,
  leftMouth: NormalizedPointSchema,
});
export type FaceLandmarks = z.infer<typeof FaceLandmarksSchema>;

export const DetectedFaceSchema = z.object({
  trackId: z.string().min(1),
  score: z.number().min(0).max(1),
  box: NormalizedBoxSchema,
  landmarks: FaceLandmarksSchema.optional(),
});
export type DetectedFace = z.infer<typeof DetectedFaceSchema>;

export const FaceFrameSchema = z.object({
  index: z.number().int().nonnegative(),
  timeMs: z.number().nonnegative(),
  faces: z.array(DetectedFaceSchema),
});
export type FaceFrame = z.infer<typeof FaceFrameSchema>;

export const FaceTrackSummarySchema = z.object({
  trackId: z.string().min(1),
  frameCount: z.number().int().positive(),
  firstSeenMs: z.number().nonnegative(),
  lastSeenMs: z.number().nonnegative(),
  coverageRatio: z.number().min(0).max(1),
  meanArea: z.number().min(0).max(1),
  medianCenterX: z.number().min(0).max(1),
  medianCenterY: z.number().min(0).max(1),
  travelX: z.number().min(0).max(1),
  travelY: z.number().min(0).max(1),
});
export type FaceTrackSummary = z.infer<typeof FaceTrackSummarySchema>;

export const FaceTrackDocumentSchema = z.object({
  version: z.literal(1),
  model: z.string().min(1),
  sourceWidth: z.number().int().positive(),
  sourceHeight: z.number().int().positive(),
  durationMs: z.number().nonnegative(),
  sampleFps: z.number().positive(),
  frames: z.array(FaceFrameSchema),
  tracks: z.array(FaceTrackSummarySchema),
  primaryTrackId: z.string().min(1).nullable(),
});
export type FaceTrackDocument = z.infer<typeof FaceTrackDocumentSchema>;

export const FramingModeSchema = z.enum(["auto", "static", "smooth_follow"]);
export type FramingMode = z.infer<typeof FramingModeSchema>;

export const CropKeyframeSchema = z.object({
  timeMs: z.number().nonnegative(),
  x: z.number().nonnegative(),
  y: z.number().nonnegative(),
});
export type CropKeyframe = z.infer<typeof CropKeyframeSchema>;

export const CropPlanSchema = z.object({
  aspect: z.string().min(1),
  requestedMode: FramingModeSchema,
  resolvedMode: z.enum(["static", "smooth_follow"]),
  zoom: z.number().min(1).max(3),
  eyeLineRatio: z.number().min(0.1).max(0.9),
  trackId: z.string().min(1).nullable(),
  sourceWidth: z.number().int().positive(),
  sourceHeight: z.number().int().positive(),
  cropWidth: z.number().int().positive(),
  cropHeight: z.number().int().positive(),
  outputWidth: z.number().int().positive(),
  outputHeight: z.number().int().positive(),
  keyframes: z.array(CropKeyframeSchema).min(1),
  warning: z.string().optional(),
});
export type CropPlan = z.infer<typeof CropPlanSchema>;

export const BrollLayoutSchema = z.enum(["cutaway", "card", "split"]);
export type BrollLayout = z.infer<typeof BrollLayoutSchema>;

export const BrollCardPositionSchema = z.enum(["top", "center", "bottom"]);
export type BrollCardPosition = z.infer<typeof BrollCardPositionSchema>;

export const BrollAssetKindSchema = z.enum(["video", "image"]);
export type BrollAssetKind = z.infer<typeof BrollAssetKindSchema>;

export const BrollPlacementSchema = z.object({
  id: z.string().min(1),
  assetPath: z.string().min(1),
  assetKind: BrollAssetKindSchema,
  startMs: z.number().nonnegative(),
  endMs: z.number().positive(),
  assetStartMs: z.number().nonnegative().default(0),
  layout: BrollLayoutSchema.default("cutaway"),
  cardPosition: BrollCardPositionSchema.default("top"),
  fadeMs: z.number().min(0).max(1000).default(200),
  kenBurns: z.boolean().default(true),
  brollVolume: z.number().min(0).max(1).default(0),
  note: z.string().optional(),
});
export type BrollPlacement = z.infer<typeof BrollPlacementSchema>;

export const BrollHistoryEntrySchema = z.object({
  revision: z.number().int().nonnegative(),
  timestamp: z.string(),
  reason: z.string().optional(),
  opCount: z.number().int().nonnegative(),
});
export type BrollHistoryEntry = z.infer<typeof BrollHistoryEntrySchema>;

export const BrollDocumentSchema = z.object({
  version: z.literal(1),
  revision: z.number().int().nonnegative(),
  placements: z.array(BrollPlacementSchema),
  history: z.array(BrollHistoryEntrySchema),
});
export type BrollDocument = z.infer<typeof BrollDocumentSchema>;

export const BrollOpSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("add_clip"),
    id: z.string().min(1).optional(),
    assetPath: z.string().min(1),
    assetKind: BrollAssetKindSchema.optional(),
    startMs: z.number().nonnegative(),
    endMs: z.number().positive(),
    assetStartMs: z.number().nonnegative().optional(),
    layout: BrollLayoutSchema.optional(),
    cardPosition: BrollCardPositionSchema.optional(),
    fadeMs: z.number().min(0).max(1000).optional(),
    kenBurns: z.boolean().optional(),
    brollVolume: z.number().min(0).max(1).optional(),
    note: z.string().optional(),
    reason: z.string().optional(),
  }),
  z.object({
    type: z.literal("update_clip"),
    id: z.string().min(1),
    assetPath: z.string().min(1).optional(),
    assetKind: BrollAssetKindSchema.optional(),
    startMs: z.number().nonnegative().optional(),
    endMs: z.number().positive().optional(),
    assetStartMs: z.number().nonnegative().optional(),
    layout: BrollLayoutSchema.optional(),
    cardPosition: BrollCardPositionSchema.optional(),
    fadeMs: z.number().min(0).max(1000).optional(),
    kenBurns: z.boolean().optional(),
    brollVolume: z.number().min(0).max(1).optional(),
    note: z.string().optional(),
    reason: z.string().optional(),
  }),
  z.object({
    type: z.literal("remove_clip"),
    id: z.string().min(1),
    reason: z.string().optional(),
  }),
  z.object({
    type: z.literal("clear"),
    reason: z.string().optional(),
  }),
]);
export type BrollOp = z.infer<typeof BrollOpSchema>;

export const ReframeDocumentSchema = z.object({
  version: z.literal(1),
  updatedAt: z.string(),
  inputVideoPath: z.string().min(1),
  plan: CropPlanSchema,
});
export type ReframeDocument = z.infer<typeof ReframeDocumentSchema>;

export const HyperframesTemplateSchema = z.enum(["overlay", "pip", "blank"]);
export type HyperframesTemplate = z.infer<typeof HyperframesTemplateSchema>;

export const HyperframesRenderModeSchema = z.enum(["overlay", "composition"]);
export type HyperframesRenderMode = z.infer<typeof HyperframesRenderModeSchema>;

export const HyperframesFaceAnchorSchema = z.object({
  trackId: z.string().min(1),
  medianCenterX: z.number().min(0).max(1),
  medianCenterY: z.number().min(0).max(1),
  eyeLineRatio: z.number().min(0.1).max(0.9),
});
export type HyperframesFaceAnchor = z.infer<typeof HyperframesFaceAnchorSchema>;

export const HyperframesAssetEntrySchema = z.object({
  category: z.enum(["web", "stock", "generated"]),
  fileName: z.string().min(1),
  mediaPath: z.string().min(1),
  assetKind: BrollAssetKindSchema,
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  durationMs: z.number().nonnegative().optional(),
});
export type HyperframesAssetEntry = z.infer<typeof HyperframesAssetEntrySchema>;

export const HyperframesContextDocumentSchema = z.object({
  version: z.literal(1),
  generatedAt: z.string(),
  compositionName: z.string().min(1),
  versionId: z.string().min(1),
  baseMediaPath: z.string().min(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fps: z.number().positive(),
  durationMs: z.number().nonnegative(),
  hasAudio: z.boolean(),
  transcriptAligned: z.boolean(),
  sourceDurationMs: z.number().nonnegative(),
  words: z.array(WordTokenSchema),
  gaps: z.array(GapEventSchema),
  face: HyperframesFaceAnchorSchema.nullable(),
  assets: z.array(HyperframesAssetEntrySchema),
});
export type HyperframesContextDocument = z.infer<
  typeof HyperframesContextDocumentSchema
>;

export const VersionKindSchema = z.enum([
  "source",
  "assembly",
  "rough_cut",
  "audio",
  "reframe",
  "broll",
  "hyperframes",
  "custom",
]);
export type VersionKind = z.infer<typeof VersionKindSchema>;

export const VersionStateFileSchema = z.enum([
  "edl.json",
  "broll.json",
  "reframe.json",
  "audio.json",
  "sources.json",
  "segments.json",
  "composition",
]);
export type VersionStateFile = z.infer<typeof VersionStateFileSchema>;

export const VersionMetadataSchema = z.object({
  durationMs: z.number().nonnegative(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fps: z.number().positive(),
  hasAudio: z.boolean(),
});
export type VersionMetadata = z.infer<typeof VersionMetadataSchema>;

export const VersionNodeSchema = z.object({
  id: z.string().min(1),
  parentId: z.string().min(1).nullable(),
  createdAt: z.string(),
  kind: VersionKindSchema,
  label: z.string().optional(),
  reason: z.string().optional(),
  prompt: z.string().optional(),
  compositionName: z.string().min(1).optional(),
  compositionMode: HyperframesRenderModeSchema.optional(),
  videoPath: z.string().min(1),
  metadata: VersionMetadataSchema,
  stateFiles: z.array(VersionStateFileSchema),
  transcriptAligned: z.boolean(),
});
export type VersionNode = z.infer<typeof VersionNodeSchema>;

export const VersionTreeDocumentSchema = z.object({
  version: z.literal(1),
  nextId: z.number().int().positive(),
  headId: z.string().min(1),
  nodes: z.array(VersionNodeSchema).min(1),
});
export type VersionTreeDocument = z.infer<typeof VersionTreeDocumentSchema>;

export const VersionSegmentsDocumentSchema = z.object({
  version: z.literal(1),
  segments: z.array(PlannedSegmentSchema),
});
export type VersionSegmentsDocument = z.infer<
  typeof VersionSegmentsDocumentSchema
>;

export const AudioEnhanceProviderSchema = z.enum([
  "auto",
  "elevenlabs",
  "local",
]);
export type AudioEnhanceProvider = z.infer<typeof AudioEnhanceProviderSchema>;

export const AudioEnhancePresetSchema = z.enum([
  "isolate_voice",
  "clean_voice",
  "podcast_studio",
  "light_cleanup",
  "custom",
]);
export type AudioEnhancePreset = z.infer<typeof AudioEnhancePresetSchema>;

export const AudioSfxCueSchema = z.object({
  path: z.string().min(1),
  atMs: z.number().nonnegative(),
  volumeDb: z.number().min(-40).max(12).default(-6),
});
export type AudioSfxCue = z.infer<typeof AudioSfxCueSchema>;

export const AudioEnhanceSettingsSchema = z.object({
  provider: AudioEnhanceProviderSchema.default("auto"),
  preset: AudioEnhancePresetSchema.default("clean_voice"),
  highpassHz: z.number().min(20).max(300).default(80),
  declick: z.boolean().default(true),
  removeBackgroundVoices: z.boolean().default(true),
  rnnoiseMix: z.number().min(0).max(1).default(0.85),
  fftDenoiseNr: z.number().min(0).max(40).default(10),
  voiceGate: z.boolean().default(true),
  gateThresholdOffsetDb: z.number().min(8).max(40).default(22),
  gateRangeDb: z.number().min(-60).max(-6).default(-24),
  deess: z.boolean().default(true),
  vocalEq: z.boolean().default(true),
  compress: z.boolean().default(true),
  normalizeLoudness: z.boolean().default(true),
  targetLufs: z.number().min(-24).max(-6).default(-14),
  musicPath: z.string().min(1).optional(),
  musicVolumeDb: z.number().min(-40).max(0).default(-18),
  musicDucking: z.boolean().default(true),
  musicDuckRatio: z.number().min(1.5).max(16).default(6),
  musicFadeInMs: z.number().min(0).max(10_000).default(600),
  musicFadeOutMs: z.number().min(0).max(10_000).default(1200),
  sfx: z.array(AudioSfxCueSchema).default([]),
});
export type AudioEnhanceSettings = z.infer<typeof AudioEnhanceSettingsSchema>;

export const AudioMixDocumentSchema = z.object({
  version: z.literal(1),
  updatedAt: z.string(),
  inputVideoPath: z.string().min(1),
  speechPeakDbfs: z.number().optional(),
  settings: AudioEnhanceSettingsSchema,
});
export type AudioMixDocument = z.infer<typeof AudioMixDocumentSchema>;

export const SourceClipRoleSchema = z.enum([
  "aroll",
  "broll",
  "screen",
  "audio",
]);
export type SourceClipRole = z.infer<typeof SourceClipRoleSchema>;

export const SourceClipEntrySchema = z.object({
  id: z.string().min(1),
  fileName: z.string().min(1),
  relativePath: z.string().min(1),
  absolutePath: z.string().min(1),
  role: SourceClipRoleSchema.default("aroll"),
  kind: z.enum(["video", "image", "audio"]).default("video"),
  durationMs: z.number().nonnegative().default(0),
  width: z.number().int().nonnegative().optional(),
  height: z.number().int().nonnegative().optional(),
  fps: z.number().positive().optional(),
  hasAudio: z.boolean().default(false),
  sizeBytes: z.number().nonnegative().default(0),
  inMs: z.number().nonnegative().optional(),
  outMs: z.number().positive().optional(),
  label: z.string().optional(),
  addedAt: z.string(),
});
export type SourceClipEntry = z.infer<typeof SourceClipEntrySchema>;

export const SourceClipsDocumentSchema = z.object({
  version: z.literal(1),
  updatedAt: z.string(),
  primaryClipId: z.string().min(1).nullable().default(null),
  clips: z.array(SourceClipEntrySchema),
});
export type SourceClipsDocument = z.infer<typeof SourceClipsDocumentSchema>;

export const ExportPlatformPresetSchema = z.enum([
  "source",
  "reels_tiktok",
  "youtube_shorts",
  "youtube_16_9",
  "linkedin_4_5",
  "square_1_1",
]);
export type ExportPlatformPreset = z.infer<typeof ExportPlatformPresetSchema>;

export const ExportQualitySchema = z.enum(["high", "balanced", "compact"]);
export type ExportQuality = z.infer<typeof ExportQualitySchema>;

export const ExportFitModeSchema = z.enum(["cover", "contain"]);
export type ExportFitMode = z.infer<typeof ExportFitModeSchema>;

export const VideoEncoderKindSchema = z.enum([
  "auto",
  "libx264",
  "h264_nvenc",
  "h264_videotoolbox",
  "h264_vaapi",
  "h264_qsv",
]);
export type VideoEncoderKind = z.infer<typeof VideoEncoderKindSchema>;
