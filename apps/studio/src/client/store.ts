import { create } from "zustand";
import type {
  StudioCheckResult,
  StudioSseEvent,
  StudioWorkspaceState,
} from "../shared/types.js";
import { studioApi } from "./api.js";

export type PreviewMode = "committed" | "draft" | "hyperframes";

export interface StudioToast {
  kind: "info" | "success" | "error";
  text: string;
}

interface StudioStore {
  state: StudioWorkspaceState | null;
  activeThreadId: string | null;
  loading: boolean;
  connected: boolean;
  error: string | null;
  toast: StudioToast | null;

  previewMode: PreviewMode;
  previewModePinned: boolean;
  playheadMs: number;
  seekRequest: { timeMs: number; seq: number } | null;
  isPlaying: boolean;
  playbackRate: number;
  showSafeZones: boolean;
  showFaceBoxes: boolean;

  branchBaseVersionId: string | null;
  selectedComposition: string | null;
  hfPreviewRevision: number;
  hfCheckResult: StudioCheckResult | null;
  chatPromptRequest: { text: string; seq: number } | null;

  refresh: (threadIdOverride?: string) => Promise<void>;
  selectThread: (threadId: string) => Promise<void>;
  applyServerState: (
    next: StudioWorkspaceState,
    options?: { autoSwitchDraft?: boolean; preferCommitted?: boolean },
  ) => void;
  handleSseEvent: (event: StudioSseEvent) => void;
  setConnected: (connected: boolean) => void;
  setToast: (toast: StudioToast | null) => void;

  setPreviewMode: (mode: PreviewMode, pinned?: boolean) => void;
  setPlayheadMs: (ms: number) => void;
  seekToMs: (ms: number) => void;
  setIsPlaying: (playing: boolean) => void;
  setPlaybackRate: (rate: number) => void;
  setShowSafeZones: (show: boolean) => void;
  setShowFaceBoxes: (show: boolean) => void;

  setBranchBaseVersionId: (id: string | null) => void;
  setSelectedComposition: (name: string | null) => void;
  bumpHfPreviewRevision: () => void;
  setHfCheckResult: (res: StudioCheckResult | null) => void;
  requestChatPrompt: (text: string) => void;
}

function chooseDefaultPreviewMode(
  state: StudioWorkspaceState,
  currentMode: PreviewMode,
  pinned: boolean,
  selectedComposition: string | null,
): PreviewMode {
  if (state.isEmpty) {
    return "committed";
  }
  if (pinned) {
    if (currentMode === "draft" && !state.draftPlan) {
      return "committed";
    }
    if (currentMode === "hyperframes" && !selectedComposition) {
      return "committed";
    }
    return currentMode;
  }
  if (state.isEdlDirty && state.draftPlan) {
    return "draft";
  }
  if (currentMode === "hyperframes" && selectedComposition) {
    return "hyperframes";
  }
  return "committed";
}

export const useStudioStore = create<StudioStore>((set, get) => ({
  state: null,
  activeThreadId: null,
  loading: true,
  connected: false,
  error: null,
  toast: null,

  previewMode: "committed",
  previewModePinned: false,
  playheadMs: 0,
  seekRequest: null,
  isPlaying: false,
  playbackRate: 1,
  showSafeZones: false,
  showFaceBoxes: false,

  branchBaseVersionId: null,
  selectedComposition: null,
  hfPreviewRevision: 1,
  hfCheckResult: null,
  chatPromptRequest: null,

  refresh: async (threadIdOverride?: string) => {
    try {
      const targetThreadId = threadIdOverride ?? get().activeThreadId ?? undefined;
      const next = await studioApi.getState(targetThreadId);
      get().applyServerState(next);
    } catch (err) {
      set({
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  selectThread: async (threadId: string) => {
    set({ activeThreadId: threadId });
    await get().refresh(threadId);
  },

  applyServerState: (next, options = {}) => {
    const prev = get();
    const existingComp =
      prev.selectedComposition &&
      next.compositions.some((c) => c.name === prev.selectedComposition)
        ? prev.selectedComposition
        : (next.compositions[0]?.name ?? null);

    let nextMode: PreviewMode;
    let nextPinned = prev.previewModePinned;
    if (options.preferCommitted) {
      nextMode = "committed";
      nextPinned = false;
    } else if (options.autoSwitchDraft && next.draftPlan) {
      nextMode = "draft";
      nextPinned = false;
    } else {
      nextMode = chooseDefaultPreviewMode(
        next,
        prev.previewMode,
        prev.previewModePinned,
        existingComp,
      );
    }

    const validBranchBase =
      prev.branchBaseVersionId &&
      next.versions?.nodes.some((n) => n.id === prev.branchBaseVersionId)
        ? prev.branchBaseVersionId
        : null;

    set({
      state: next,
      activeThreadId: next.activeThreadId,
      loading: false,
      error: null,
      selectedComposition: existingComp,
      previewMode: nextMode,
      previewModePinned: nextPinned,
      branchBaseVersionId: validBranchBase,
    });
  },

  handleSseEvent: (event) => {
    if (event.type === "state_changed") {
      if (
        event.reason.startsWith("hf_write:") ||
        event.reason.startsWith("hf_sync:")
      ) {
        set((s) => ({ hfPreviewRevision: s.hfPreviewRevision + 1 }));
      }
      void get().refresh();
      return;
    }
    if (event.type === "job_updated") {
      set((s) =>
        s.state ? { state: { ...s.state, activeJob: event.activeJob } } : s,
      );
      return;
    }
    if (event.type === "chat_updated") {
      set((s) => {
        if (!s.state) {
          return s;
        }
        if (event.threadId && event.threadId !== s.state.activeThreadId) {
          return s;
        }
        const existingIdx = s.state.chatMessages.findIndex(
          (m) => m.id === event.message.id,
        );
        const nextMessages = [...s.state.chatMessages];
        if (existingIdx >= 0) {
          nextMessages[existingIdx] = event.message;
        } else {
          nextMessages.push(event.message);
        }
        return { state: { ...s.state, chatMessages: nextMessages } };
      });
      return;
    }
    if (event.type === "agent_trace") {
      set((s) => {
        if (!s.state) {
          return s;
        }
        if (event.threadId && event.threadId !== s.state.activeThreadId) {
          return s;
        }
        const nextMessages = s.state.chatMessages.map((m) =>
          m.id === event.messageId
            ? { ...m, traces: [...m.traces, event.event] }
            : m,
        );
        return { state: { ...s.state, chatMessages: nextMessages } };
      });
    }
  },

  setConnected: (connected) => set({ connected }),
  setToast: (toast) => set({ toast }),

  setPreviewMode: (mode, pinned = true) =>
    set({ previewMode: mode, previewModePinned: pinned, isPlaying: false }),
  setPlayheadMs: (playheadMs) => set({ playheadMs }),
  seekToMs: (timeMs) =>
    set((s) => ({
      playheadMs: Math.max(0, timeMs),
      seekRequest: {
        timeMs: Math.max(0, timeMs),
        seq: (s.seekRequest?.seq ?? 0) + 1,
      },
    })),
  setIsPlaying: (isPlaying) => set({ isPlaying }),
  setPlaybackRate: (playbackRate) => set({ playbackRate }),
  setShowSafeZones: (showSafeZones) => set({ showSafeZones }),
  setShowFaceBoxes: (showFaceBoxes) => set({ showFaceBoxes }),

  setBranchBaseVersionId: (branchBaseVersionId) => set({ branchBaseVersionId }),
  setSelectedComposition: (selectedComposition) =>
    set({
      selectedComposition,
      hfCheckResult: null,
    }),
  bumpHfPreviewRevision: () =>
    set((s) => ({ hfPreviewRevision: s.hfPreviewRevision + 1 })),
  setHfCheckResult: (hfCheckResult) => set({ hfCheckResult }),
  requestChatPrompt: (text) =>
    set((s) => ({
      chatPromptRequest: {
        text,
        seq: (s.chatPromptRequest?.seq ?? 0) + 1,
      },
    })),
}));
