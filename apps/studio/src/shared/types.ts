import type {
  AgentName,
  AgentTraceEvent,
  AgentTransport,
  AgentUsage,
} from "@shilp/agents";
import type {
  AudioMixDocument,
  BrollDocument,
  DraftPlaybackPlan,
  EdlDocument,
  ExportFitMode,
  ExportPlatformPreset,
  ExportQuality,
  FaceTrackDocument,
  HyperframesRenderMode,
  ProjectManifest,
  SourceClipsDocument,
  StarterSocialCopy,
  TranscriptDocument,
  VersionNode,
  VersionTreeDocument,
  VideoEncoderKind,
} from "@shilp/core";

export type StudioJobKind =
  | "analyze"
  | "faces"
  | "render_rough_cut"
  | "render_broll"
  | "render_hyperframes"
  | "check_hyperframes"
  | "enhance_audio"
  | "assemble_clips"
  | "capture_web"
  | "export"
  | "agent_chat";

export interface ActiveStudioJob {
  id: string;
  kind: StudioJobKind;
  label: string;
  startedAt: string;
  cancellable: boolean;
}

export type StudioAssetCategory =
  | "source"
  | "stock"
  | "web"
  | "generated"
  | "uploads"
  | "audio";

export interface StudioAssetItem {
  category: StudioAssetCategory;
  fileName: string;
  relativePath: string;
  absolutePath: string;
  kind: "video" | "image" | "audio";
  sizeBytes: number;
  durationMs?: number;
  width?: number;
  height?: number;
  fps?: number;
  tags?: string[];
  url: string;
}

export interface StudioChatAttachment {
  fileName: string;
  relativePath: string;
  absolutePath: string;
  kind: "video" | "image" | "audio";
  category: StudioAssetCategory;
  durationMs?: number;
  width?: number;
  height?: number;
  url: string;
}

export interface StudioChatThreadSummary {
  id: string;
  title: string;
  agent: AgentName;
  model?: string;
  agentSessionId?: string;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface StudioCompositionSummary {
  name: string;
  files: string[];
  hasIndexHtml: boolean;
  previewUrl: string;
}

export interface StudioAgentAvailability {
  name: AgentName;
  displayName: string;
  binary: string;
  transport: AgentTransport;
  available: boolean;
}

export interface StudioChatMessage {
  id: string;
  threadId?: string;
  role: "user" | "assistant";
  agent?: AgentName;
  model?: string;
  baseVersionId?: string;
  text: string;
  status: "running" | "completed" | "stopped" | "error";
  timestamp: string;
  traces: AgentTraceEvent[];
  committedVersionIds?: string[];
  attachments?: StudioChatAttachment[];
  usage?: AgentUsage;
  error?: string;
}

export interface StudioCheckDiagnostic {
  source: "lint" | "check";
  severity: "error" | "warning" | "info";
  code?: string;
  message: string;
}

export interface StudioCheckResult {
  compositionName: string;
  ok: boolean;
  lintErrorCount: number;
  lintWarningCount: number;
  checkErrorCount: number;
  checkWarningCount: number;
  diagnostics: StudioCheckDiagnostic[];
}

export interface StudioVersionTreeNodeInfo extends VersionNode {
  lineage: string[];
  children: string[];
  videoUrl: string;
}

export interface StudioWorkspaceState {
  workspaceDir: string;
  isEmpty: boolean;
  manifest: ProjectManifest | null;
  versions: VersionTreeDocument | null;
  versionNodes: StudioVersionTreeNodeInfo[];
  activeVersion: StudioVersionTreeNodeInfo | null;
  sources: SourceClipsDocument;
  audioMix: AudioMixDocument | null;
  audioProviders: {
    elevenlabsAvailable: boolean;
  };
  transcript: TranscriptDocument | null;
  projectedTranscript: {
    versionId: string;
    transcriptAligned: boolean;
    transcript: TranscriptDocument;
  } | null;
  edl: EdlDocument | null;
  committedEdl: EdlDocument | null;
  draftPlan: DraftPlaybackPlan | null;
  isEdlDirty: boolean;
  canUndoEdl: boolean;
  broll: BrollDocument | null;
  faces: FaceTrackDocument | null;
  assets: StudioAssetItem[];
  compositions: StudioCompositionSummary[];
  activeJob: ActiveStudioJob | null;
  agents: StudioAgentAvailability[];
  defaultAgent: AgentName;
  defaultModel?: string;
  threads: StudioChatThreadSummary[];
  activeThreadId: string;
  chatMessages: StudioChatMessage[];
  updatedAt: string;
}

export type StudioSseEvent =
  | { type: "hello"; timestamp: string }
  | { type: "state_changed"; reason: string; timestamp: string }
  | { type: "job_updated"; activeJob: ActiveStudioJob | null; timestamp: string }
  | {
      type: "agent_trace";
      threadId?: string;
      messageId: string;
      event: AgentTraceEvent;
    }
  | {
      type: "chat_updated";
      threadId?: string;
      message: StudioChatMessage;
    };

export interface StudioRenderHyperframesPayload {
  mode?: HyperframesRenderMode;
  baseVersionId?: string;
  label?: string;
  preserveBaseAudio?: boolean;
  skipCheck?: boolean;
}

export interface StudioEncoderInfo {
  encoder: Exclude<VideoEncoderKind, "auto">;
  label: string;
  available: boolean;
  hardware: boolean;
  device?: string;
  detail?: string;
}

export interface StudioExportFileInfo {
  fileName: string;
  relativePath: string;
  absolutePath: string;
  kind: "video" | "subtitle" | "image" | "other";
  sizeBytes: number;
  updatedAt: string;
  downloadUrl: string;
}

export interface StudioExportsOverview {
  exports: StudioExportFileInfo[];
  preferredEncoder: StudioEncoderInfo;
  encoders: StudioEncoderInfo[];
  socialCopy: StarterSocialCopy;
}

export interface StudioExportVideoPayload {
  versionId?: string;
  preset?: ExportPlatformPreset;
  quality?: ExportQuality;
  fitMode?: ExportFitMode;
  encoder?: VideoEncoderKind;
  includeSrt?: boolean;
  includeVtt?: boolean;
  thumbnailTimeMs?: number;
}

export interface StudioLauncherProjectItem {
  name: string;
  workspaceDir: string;
  isEmpty: boolean;
  versionCount: number;
  headId: string | null;
  clipCount: number;
  durationMs: number;
  width?: number;
  height?: number;
  updatedAt: string;
  source: "recent" | "discovered";
}

export interface StudioLauncherState {
  activeWorkspaceDir: string | null;
  defaultParentDir: string;
  projects: StudioLauncherProjectItem[];
}

export interface StudioDoctorCheckItem {
  id: string;
  category: "runtime" | "media" | "models" | "keys" | "agents";
  label: string;
  status: "ok" | "warn" | "fail";
  summary: string;
  detail?: string;
  fixHint?: string;
}

export interface StudioDoctorReport {
  ok: boolean;
  timestamp: string;
  platform: string;
  arch: string;
  nodeVersion: string;
  preferredEncoder: string;
  encoders: StudioEncoderInfo[];
  availableAgents: string[];
  checks: StudioDoctorCheckItem[];
  summary: {
    ok: number;
    warn: number;
    fail: number;
  };
}
