import type { AgentName } from "@shilp/agents";
import type {
  AudioEnhancePreset,
  AudioEnhanceProvider,
  AudioEnhanceSettings,
  AudioSfxCue,
  BrollLayout,
  BrollOp,
  EdlOp,
  ExportPlatformPreset,
  HyperframesRenderMode,
  HyperframesTemplate,
  SourceClipRole,
} from "@shilp/core";
import type {
  StudioAssetItem,
  StudioChatAttachment,
  StudioChatMessage,
  StudioChatThreadSummary,
  StudioCheckResult,
  StudioDoctorReport,
  StudioExportFileInfo,
  StudioExportsOverview,
  StudioExportVideoPayload,
  StudioLauncherState,
  StudioWorkspaceState,
} from "../shared/types.js";

export interface StockCandidateItem {
  provider: string;
  id: string;
  kind: "video" | "image";
  title?: string;
  tags?: string[];
  width: number;
  height: number;
  durationSec?: number;
  previewUrl?: string;
  downloadUrl: string;
  pageUrl?: string;
}

export interface StockSearchResponse {
  provider: string;
  query: string;
  kind: "video" | "image";
  targetRatio?: number;
  results: StockCandidateItem[];
}

async function parseApiResponse<T>(res: Response): Promise<T> {
  const text = await res.text();
  let parsed: Record<string, unknown> | null = null;
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
  }
  if (!res.ok) {
    const message =
      (parsed && typeof parsed.error === "string" && parsed.error) ||
      text ||
      `Request failed with HTTP ${res.status}`;
    throw new Error(message);
  }
  return (parsed ?? {}) as T;
}

let activeThreadIdProvider: (() => string | null) | null = null;

export function setActiveThreadIdProvider(fn: () => string | null): void {
  activeThreadIdProvider = fn;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const activeThreadId = activeThreadIdProvider?.();
  const res = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(activeThreadId ? { "X-Shilp-Thread-Id": activeThreadId } : {}),
      ...(init?.headers ?? {}),
    },
  });
  return parseApiResponse<T>(res);
}

export const studioApi = {
  getState: (threadId?: string) =>
    requestJson<StudioWorkspaceState>(
      threadId
        ? `/api/state?threadId=${encodeURIComponent(threadId)}`
        : "/api/state",
    ),

  analyzeVideo: (force = false) =>
    requestJson<{ state: StudioWorkspaceState }>("/api/analyze", {
      method: "POST",
      body: JSON.stringify({ force }),
    }),

  trackFaces: (
    options: { fps?: number; force?: boolean; baseVersionId?: string } = {},
  ) =>
    requestJson<{ state: StudioWorkspaceState }>("/api/faces", {
      method: "POST",
      body: JSON.stringify(options),
    }),

  applyEdlOps: (ops: EdlOp[], reason?: string) =>
    requestJson<{ state: StudioWorkspaceState }>("/api/edl/ops", {
      method: "POST",
      body: JSON.stringify({ ops, reason }),
    }),

  undoEdl: () =>
    requestJson<{ state: StudioWorkspaceState }>("/api/edl/undo", {
      method: "POST",
      body: JSON.stringify({}),
    }),

  resetEdl: () =>
    requestJson<{ state: StudioWorkspaceState }>("/api/edl/reset", {
      method: "POST",
      body: JSON.stringify({}),
    }),

  renderRoughCut: (
    options: {
      baseVersionId?: string;
      label?: string;
      normalizeAudio?: boolean;
    } = {},
  ) =>
    requestJson<{ state: StudioWorkspaceState }>("/api/render/rough-cut", {
      method: "POST",
      body: JSON.stringify(options),
    }),

  checkoutVersion: (versionId: string) =>
    requestJson<{ state: StudioWorkspaceState }>(
      `/api/versions/${encodeURIComponent(versionId)}/checkout`,
      { method: "POST", body: JSON.stringify({}) },
    ),

  labelVersion: (versionId: string, label: string) =>
    requestJson<{ state: StudioWorkspaceState }>(
      `/api/versions/${encodeURIComponent(versionId)}/label`,
      { method: "PATCH", body: JSON.stringify({ label }) },
    ),

  deleteVersion: (versionId: string) =>
    requestJson<{ state: StudioWorkspaceState }>(
      `/api/versions/${encodeURIComponent(versionId)}`,
      { method: "DELETE" },
    ),

  // --- Media Upload, Search, Multi-Clip Sources & Audio ---

  uploadMediaFiles: async (
    files: File[],
    options: {
      target?: "auto" | "source" | "broll" | "audio";
      role?: SourceClipRole;
      threadId?: string;
    } = {},
  ) => {
    const form = new FormData();
    form.append("target", options.target ?? "auto");
    if (options.role) {
      form.append("role", options.role);
    }
    if (options.threadId) {
      form.append("threadId", options.threadId);
    }
    for (const file of files) {
      form.append("files", file, file.name);
    }
    const activeThreadId = options.threadId ?? activeThreadIdProvider?.() ?? undefined;
    const res = await fetch("/api/media/upload", {
      method: "POST",
      headers: activeThreadId ? { "X-Shilp-Thread-Id": activeThreadId } : undefined,
      body: form,
    });
    return parseApiResponse<{
      uploaded: StudioChatAttachment[];
      state: StudioWorkspaceState;
    }>(res);
  },

  searchMediaAssets: (query: string, category?: string) => {
    const params = new URLSearchParams();
    if (query.trim()) params.set("q", query.trim());
    if (category && category !== "all") params.set("category", category);
    const qs = params.toString();
    return requestJson<{ assets: StudioAssetItem[] }>(
      `/api/media/assets${qs ? `?${qs}` : ""}`,
    );
  },

  scanSources: () =>
    requestJson<{ state: StudioWorkspaceState }>("/api/sources/scan", {
      method: "POST",
      body: JSON.stringify({}),
    }),

  reorderSources: (clipIds: string[]) =>
    requestJson<{ state: StudioWorkspaceState }>("/api/sources/reorder", {
      method: "POST",
      body: JSON.stringify({ clipIds }),
    }),

  updateSource: (
    clipId: string,
    patch: { role?: SourceClipRole; label?: string; inMs?: number; outMs?: number },
  ) =>
    requestJson<{ state: StudioWorkspaceState }>(
      `/api/sources/${encodeURIComponent(clipId)}`,
      { method: "PATCH", body: JSON.stringify(patch) },
    ),

  removeSource: (clipId: string) =>
    requestJson<{ state: StudioWorkspaceState }>(
      `/api/sources/${encodeURIComponent(clipId)}`,
      { method: "DELETE" },
    ),

  assembleClips: (
    options: {
      clipIds?: string[];
      quality?: "working" | "source";
      label?: string;
    } = {},
  ) =>
    requestJson<{
      result: { versionId: string; durationMs: number; clipIds: string[] };
      state: StudioWorkspaceState;
    }>("/api/sources/assemble", {
      method: "POST",
      body: JSON.stringify(options),
    }),

  searchStockBroll: (options: {
    query: string;
    provider?: "auto" | "pixabay" | "pexels";
    kind?: "video" | "image";
    layout?: BrollLayout;
    orientation?: "any" | "vertical" | "horizontal";
    limit?: number;
  }) =>
    requestJson<{ result: StockSearchResponse }>("/api/broll/search", {
      method: "POST",
      body: JSON.stringify(options),
    }),

  downloadStockBroll: (url: string, fileName?: string) =>
    requestJson<{ state: StudioWorkspaceState }>("/api/broll/download", {
      method: "POST",
      body: JSON.stringify({ url, fileName }),
    }),

  captureWebBroll: (options: {
    url: string;
    mode?: "video" | "image";
    durationSec?: number;
    scrollPx?: number;
    width?: number;
    height?: number;
    name?: string;
  }) =>
    requestJson<{ state: StudioWorkspaceState }>("/api/broll/capture-web", {
      method: "POST",
      body: JSON.stringify(options),
    }),

  applyBrollOps: (ops: BrollOp[], reason?: string) =>
    requestJson<{ state: StudioWorkspaceState }>("/api/broll/ops", {
      method: "POST",
      body: JSON.stringify({ ops, reason }),
    }),

  renderBroll: (options: { baseVersionId?: string; label?: string } = {}) =>
    requestJson<{ state: StudioWorkspaceState }>("/api/render/broll", {
      method: "POST",
      body: JSON.stringify(options),
    }),

  enhanceAudio: (options: {
    provider?: AudioEnhanceProvider;
    preset?: AudioEnhancePreset;
    settings?: Partial<AudioEnhanceSettings>;
    musicPath?: string;
    musicVolumeDb?: number;
    musicDucking?: boolean;
    sfx?: AudioSfxCue[];
    baseVersionId?: string;
    label?: string;
  }) =>
    requestJson<{
      result: {
        versionId?: string;
        providerUsed: "elevenlabs" | "local";
        preset: string;
        durationMs: number;
      };
      state: StudioWorkspaceState;
    }>("/api/audio/enhance", {
      method: "POST",
      body: JSON.stringify(options),
    }),

  // --- HyperFrames ---

  initHyperframes: (options: {
    name?: string;
    template?: HyperframesTemplate;
    baseVersionId?: string;
    force?: boolean;
  }) =>
    requestJson<{
      result: { compositionName: string };
      state: StudioWorkspaceState;
    }>("/api/hf/init", {
      method: "POST",
      body: JSON.stringify(options),
    }),

  syncHyperframes: (name: string, baseVersionId?: string) =>
    requestJson<{ state: StudioWorkspaceState }>(
      `/api/hf/${encodeURIComponent(name)}/sync`,
      {
        method: "POST",
        body: JSON.stringify({ baseVersionId }),
      },
    ),

  checkHyperframes: (name: string, mode?: HyperframesRenderMode) =>
    requestJson<{ result: StudioCheckResult }>(
      `/api/hf/${encodeURIComponent(name)}/check`,
      {
        method: "POST",
        body: JSON.stringify({ mode }),
      },
    ),

  readHyperframesFile: (name: string, filePath: string) =>
    requestJson<{
      compositionName: string;
      filePath: string;
      content: string;
    }>(
      `/api/hf/${encodeURIComponent(name)}/file?path=${encodeURIComponent(filePath)}`,
    ),

  writeHyperframesFile: (name: string, filePath: string, content: string) =>
    requestJson<{
      compositionName: string;
      filePath: string;
      bytes: number;
    }>(`/api/hf/${encodeURIComponent(name)}/file`, {
      method: "PUT",
      body: JSON.stringify({ path: filePath, content }),
    }),

  renderHyperframes: (
    name: string,
    options: {
      mode?: HyperframesRenderMode;
      baseVersionId?: string;
      label?: string;
      preserveBaseAudio?: boolean;
      skipCheck?: boolean;
    },
  ) =>
    requestJson<{ state: StudioWorkspaceState }>(
      `/api/hf/${encodeURIComponent(name)}/render`,
      {
        method: "POST",
        body: JSON.stringify(options),
      },
    ),

  // --- Chat Threads & Agent ---

  createThread: (options: {
    title?: string;
    agent?: AgentName;
    model?: string;
  } = {}) =>
    requestJson<{
      thread: StudioChatThreadSummary;
      state: StudioWorkspaceState;
    }>("/api/chat/threads", {
      method: "POST",
      body: JSON.stringify(options),
    }),

  deleteThread: (threadId: string) =>
    requestJson<{ deleted: boolean; state: StudioWorkspaceState }>(
      `/api/chat/threads/${encodeURIComponent(threadId)}`,
      { method: "DELETE" },
    ),

  sendAgentChat: (options: {
    prompt: string;
    agent: AgentName;
    model?: string;
    threadId?: string;
    baseVersionId?: string;
    label?: string;
    attachments?: StudioChatAttachment[];
  }) =>
    requestJson<{ message: StudioChatMessage; state: StudioWorkspaceState }>(
      "/api/agent/chat",
      {
        method: "POST",
        body: JSON.stringify(options),
      },
    ),

  stopAgentChat: () =>
    requestJson<{ stopped: boolean }>("/api/agent/stop", {
      method: "POST",
      body: JSON.stringify({}),
    }),

  // --- Export Kit ---

  getExports: (preset?: ExportPlatformPreset) =>
    requestJson<StudioExportsOverview>(
      preset
        ? `/api/exports?preset=${encodeURIComponent(preset)}`
        : "/api/exports",
    ),

  exportVideo: (payload: StudioExportVideoPayload) =>
    requestJson<{
      result: {
        outputPath: string;
        relativePath: string;
        versionId: string;
        preset: string;
        encoderUsed: string;
        hardwareAccelerated: boolean;
        width: number;
        height: number;
        durationMs: number;
        sizeBytes: number;
        srtPath?: string;
        vttPath?: string;
        thumbnailPath?: string;
      };
      exports: StudioExportFileInfo[];
    }>("/api/export/video", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  exportSubtitles: (options: {
    versionId?: string;
    format?: "srt" | "vtt" | "both";
    maxWordsPerCue?: number;
  }) =>
    requestJson<{
      result: {
        versionId: string;
        cueCount: number;
        srtPath?: string;
        vttPath?: string;
      };
      exports: StudioExportFileInfo[];
    }>("/api/export/subtitles", {
      method: "POST",
      body: JSON.stringify(options),
    }),

  extractThumbnail: (options: {
    versionId?: string;
    timeMs?: number;
    width?: number;
  }) =>
    requestJson<{
      result: { timeMs: number; outputPath: string; relativePath: string };
      thumbnailUrl: string;
      exports: StudioExportFileInfo[];
    }>("/api/export/thumbnail", {
      method: "POST",
      body: JSON.stringify(options),
    }),

  // --- Project Launcher & Doctor ---

  getLauncherProjects: () =>
    requestJson<StudioLauncherState>("/api/launcher/projects"),

  openLauncherProject: (targetPath: string) =>
    requestJson<{ workspaceDir: string; state: StudioWorkspaceState }>(
      "/api/launcher/open",
      {
        method: "POST",
        body: JSON.stringify({ targetPath }),
      },
    ),

  createLauncherProject: (name: string, parentDir?: string) =>
    requestJson<{ workspaceDir: string; state: StudioWorkspaceState }>(
      "/api/launcher/create",
      {
        method: "POST",
        body: JSON.stringify({ name, parentDir }),
      },
    ),

  uploadNewLauncherProject: async (
    files: File[],
    name?: string,
    parentDir?: string,
  ) => {
    const form = new FormData();
    if (name?.trim()) form.append("name", name.trim());
    if (parentDir?.trim()) form.append("parentDir", parentDir.trim());
    for (const f of files) {
      form.append("files", f, f.name);
    }
    const res = await fetch("/api/launcher/upload-new", {
      method: "POST",
      body: form,
    });
    return parseApiResponse<{
      workspaceDir: string;
      state: StudioWorkspaceState;
    }>(res);
  },

  closeLauncherProject: () =>
    requestJson<{ activeWorkspaceDir: null }>("/api/launcher/close", {
      method: "POST",
      body: JSON.stringify({}),
    }),

  removeRecentProject: (workspaceDir: string) =>
    requestJson<{ projects: StudioLauncherState["projects"] }>(
      "/api/launcher/recent",
      {
        method: "DELETE",
        body: JSON.stringify({ workspaceDir }),
      },
    ),

  getDoctor: () => requestJson<StudioDoctorReport>("/api/doctor"),
};
