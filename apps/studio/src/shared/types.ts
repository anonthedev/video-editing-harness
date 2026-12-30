import type {
  AgentName,
  AgentTraceEvent,
  AgentTransport,
  AgentUsage,
} from "@veh/agents";
import type {
  AudioMixDocument,
  BrollDocument,
  DraftPlaybackPlan,
  EdlDocument,
  FaceTrackDocument,
  HyperframesRenderMode,
  ProjectManifest,
  SourceClipsDocument,
  TranscriptDocument,
  VersionNode,
  VersionTreeDocument,
} from "@veh/core";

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
