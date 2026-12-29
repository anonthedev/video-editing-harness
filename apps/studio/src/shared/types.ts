import type { AgentName, AgentTraceEvent, AgentUsage } from "@veh/agents";
import type {
  BrollDocument,
  DraftPlaybackPlan,
  EdlDocument,
  FaceTrackDocument,
  HyperframesRenderMode,
  ProjectManifest,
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
  | "agent_chat";

export interface ActiveStudioJob {
  id: string;
  kind: StudioJobKind;
  label: string;
  startedAt: string;
  cancellable: boolean;
}

export interface StudioAssetItem {
  category: "stock" | "web" | "generated";
  fileName: string;
  relativePath: string;
  absolutePath: string;
  kind: "video" | "image";
  sizeBytes: number;
  url: string;
}

export interface StudioCompositionSummary {
  name: string;
  files: string[];
  hasIndexHtml: boolean;
  previewUrl: string;
}

export interface StudioAgentAvailability {
  name: AgentName;
  available: boolean;
}

export interface StudioChatMessage {
  id: string;
  role: "user" | "assistant";
  agent?: AgentName;
  model?: string;
  baseVersionId?: string;
  text: string;
  status: "running" | "completed" | "stopped" | "error";
  timestamp: string;
  traces: AgentTraceEvent[];
  committedVersionIds?: string[];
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
  manifest: ProjectManifest;
  versions: VersionTreeDocument;
  versionNodes: StudioVersionTreeNodeInfo[];
  activeVersion: StudioVersionTreeNodeInfo;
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
  chatMessages: StudioChatMessage[];
  updatedAt: string;
}

export type StudioSseEvent =
  | { type: "hello"; timestamp: string }
  | { type: "state_changed"; reason: string; timestamp: string }
  | { type: "job_updated"; activeJob: ActiveStudioJob | null; timestamp: string }
  | {
      type: "agent_trace";
      messageId: string;
      event: AgentTraceEvent;
    }
  | {
      type: "chat_updated";
      message: StudioChatMessage;
    };

export interface StudioRenderHyperframesPayload {
  mode?: HyperframesRenderMode;
  baseVersionId?: string;
  label?: string;
  preserveBaseAudio?: boolean;
  skipCheck?: boolean;
}
