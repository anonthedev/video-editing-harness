import { create } from "zustand";
import type {
  StudioCheckResult,
  StudioLauncherState,
  StudioSseEvent,
  StudioWorkspaceState,
} from "../shared/types.js";
import { setActiveThreadIdProvider, studioApi } from "./api.js";
import {
  computeDefaultRightOpen,
  getDefaultLayoutPrefs,
  loadLayoutPrefs,
  saveLayoutPrefs,
  type StudioLayoutPrefs,
  type ToolMode,
} from "./layout.js";

export type PreviewMode = "committed" | "draft" | "hyperframes" | "compare";

export interface StudioToast {
  kind: "info" | "success" | "error";
  text: string;
}

interface StudioStore {
  state: StudioWorkspaceState | null;
  launcherMode: boolean;
  launcherState: StudioLauncherState | null;
  workspaceEpoch: number;
  stateSyncSeq: number;
  threadEpoch: number;

  activeThreadId: string | null;
  loading: boolean;
  connected: boolean;
  error: string | null;
  toast: StudioToast | null;

  // 3-zone workbench layout
  leftMode: ToolMode;
  leftOpen: boolean;
  leftWidth: number;
  rightOpen: boolean;
  rightWidth: number;
  rightOpenPinned: boolean;
  focusMode: boolean;
  preFocusSnapshot: { leftOpen: boolean; rightOpen: boolean } | null;

  // Preview & playback
  previewMode: PreviewMode;
  previewModePinned: boolean;
  compareReturnState: { mode: PreviewMode; pinned: boolean } | null;
  compareVersionA: string | null;
  compareVersionB: string | null;
  playheadMs: number;
  seekRequest: { timeMs: number; seq: number } | null;
  isPlaying: boolean;
  isMuted: boolean;
  playbackRate: number;
  showSafeZones: boolean;
  showFaceBoxes: boolean;
  showFaceLandmarks: boolean;

  // Workspace editing context
  branchBaseVersionId: string | null;
  selectedComposition: string | null;
  hfPreviewRevision: number;
  hfCheckResult: StudioCheckResult | null;
  chatPromptRequest: { text: string; seq: number } | null;
  pendingCheckoutVersionId: string | null;

  boot: () => Promise<void>;
  refreshLauncher: () => Promise<void>;
  enterWorkspaceState: (next: StudioWorkspaceState) => void;
  returnToLauncher: () => Promise<void>;

  refresh: (threadIdOverride?: string) => Promise<void>;
  selectThread: (threadId: string) => Promise<void>;
  applyServerState: (
    next: StudioWorkspaceState,
    options?: {
      autoSwitchDraft?: boolean;
      preferCommitted?: boolean;
      fromRefresh?: boolean;
    },
  ) => void;
  handleSseEvent: (event: StudioSseEvent) => void;
  setConnected: (connected: boolean) => void;
  setToast: (toast: StudioToast | null) => void;

  // Layout actions
  selectToolMode: (mode: ToolMode, options?: { toggleIfActive?: boolean }) => void;
  setLeftOpen: (open: boolean) => void;
  setLeftWidth: (width: number) => void;
  setRightOpen: (open: boolean, pinned?: boolean) => void;
  setRightWidth: (width: number) => void;
  setDrawerWidths: (leftWidth: number, rightWidth: number) => void;
  toggleFocusMode: () => void;
  exitFocusMode: () => void;
  resetLayout: () => void;

  // Preview actions
  setPreviewMode: (mode: PreviewMode, pinned?: boolean) => void;
  exitCompare: () => void;
  setCompareVersions: (a: string | null, b: string | null) => void;
  openCompare: (versionA: string, versionB?: string) => void;
  setPlayheadMs: (ms: number) => void;
  seekToMs: (ms: number) => void;
  setIsPlaying: (playing: boolean) => void;
  setIsMuted: (muted: boolean) => void;
  setPlaybackRate: (rate: number) => void;
  setShowSafeZones: (show: boolean) => void;
  setShowFaceBoxes: (show: boolean) => void;
  setShowFaceLandmarks: (show: boolean) => void;

  setBranchBaseVersionId: (id: string | null) => void;
  setSelectedComposition: (name: string | null) => void;
  bumpHfPreviewRevision: () => void;
  setHfCheckResult: (res: StudioCheckResult | null) => void;
  requestChatPrompt: (text: string) => void;
  consumeChatPrompt: () => void;
  requestCheckoutVersion: (versionId: string) => Promise<void>;
  confirmPendingCheckout: () => Promise<void>;
  cancelPendingCheckout: () => void;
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
    if (currentMode === "compare" && state.versionNodes.length < 2) {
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

function persistLayout(get: () => StudioStore) {
  const s = get();
  const prefs: StudioLayoutPrefs = {
    leftMode: s.leftMode,
    leftOpen: s.leftOpen,
    leftWidth: s.leftWidth,
    rightOpen: s.rightOpen,
    rightWidth: s.rightWidth,
    rightOpenPinned: s.rightOpenPinned,
  };
  saveLayoutPrefs(prefs);
}

const initialViewportWidth =
  typeof window !== "undefined" ? window.innerWidth : 1440;
const initialPrefs = loadLayoutPrefs(initialViewportWidth);

export const useStudioStore = create<StudioStore>((set, get) => ({
  state: null,
  launcherMode: false,
  launcherState: null,
  workspaceEpoch: 1,
  stateSyncSeq: 0,
  threadEpoch: 0,

  activeThreadId: null,
  loading: true,
  connected: false,
  error: null,
  toast: null,

  leftMode: initialPrefs.leftMode,
  leftOpen: initialPrefs.leftOpen,
  leftWidth: initialPrefs.leftWidth,
  rightOpen: initialPrefs.rightOpen,
  rightWidth: initialPrefs.rightWidth,
  rightOpenPinned: initialPrefs.rightOpenPinned,
  focusMode: false,
  preFocusSnapshot: null,

  previewMode: "committed",
  previewModePinned: false,
  compareReturnState: null,
  compareVersionA: null,
  compareVersionB: null,
  playheadMs: 0,
  seekRequest: null,
  isPlaying: false,
  isMuted: false,
  playbackRate: 1,
  showSafeZones: false,
  showFaceBoxes: false,
  showFaceLandmarks: true,

  branchBaseVersionId: null,
  selectedComposition: null,
  hfPreviewRevision: 1,
  hfCheckResult: null,
  chatPromptRequest: null,
  pendingCheckoutVersionId: null,

  boot: async () => {
    set({ loading: true, error: null });
    try {
      const launcher = await studioApi.getLauncherProjects();
      set({ launcherState: launcher });
      if (!launcher.activeWorkspaceDir) {
        set({ launcherMode: true, state: null, loading: false });
        return;
      }
      set({ launcherMode: false });
      await get().refresh();
    } catch {
      set({ launcherMode: false });
      await get().refresh();
    }
  },

  refreshLauncher: async () => {
    try {
      const launcher = await studioApi.getLauncherProjects();
      set({ launcherState: launcher });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  enterWorkspaceState: (next) => {
    const viewportW =
      typeof window !== "undefined" ? window.innerWidth : 1440;
    const width = next.activeVersion?.metadata.width ?? next.manifest?.metadata.width ?? 1080;
    const height = next.activeVersion?.metadata.height ?? next.manifest?.metadata.height ?? 1920;
    const isPortrait = height >= width;
    const cur = get();

    set((s) => ({
      launcherMode: false,
      workspaceEpoch: s.workspaceEpoch + 1,
      stateSyncSeq: s.stateSyncSeq + 1,
      threadEpoch: s.threadEpoch + 1,
      activeThreadId: next.activeThreadId,
      compareVersionA: null,
      compareVersionB: null,
      compareReturnState: null,
      branchBaseVersionId: null,
      hfCheckResult: null,
      chatPromptRequest: null,
      pendingCheckoutVersionId: null,
      playheadMs: 0,
      seekRequest: null,
      isPlaying: false,
      focusMode: false,
      preFocusSnapshot: null,
      rightOpen: cur.rightOpenPinned
        ? cur.rightOpen
        : computeDefaultRightOpen(
            viewportW,
            isPortrait,
            next.chatMessages.length > 0,
          ),
    }));
    get().applyServerState(next, {
      preferCommitted: !(next.isEdlDirty && next.draftPlan),
    });
    void get().refreshLauncher();
  },

  returnToLauncher: async () => {
    try {
      await studioApi.closeLauncherProject();
      const launcher = await studioApi.getLauncherProjects();
      set((s) => ({
        launcherMode: true,
        launcherState: launcher,
        workspaceEpoch: s.workspaceEpoch + 1,
        stateSyncSeq: s.stateSyncSeq + 1,
        threadEpoch: s.threadEpoch + 1,
        state: null,
        activeThreadId: null,
        connected: false,
        loading: false,
        error: null,
        isPlaying: false,
        focusMode: false,
        preFocusSnapshot: null,
        pendingCheckoutVersionId: null,
      }));
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  refresh: async (threadIdOverride?: string) => {
    if (get().launcherMode) {
      return;
    }
    const startState = get();
    const epoch = startState.workspaceEpoch;
    const tEpoch = startState.threadEpoch;
    const seq = startState.stateSyncSeq + 1;
    set({ stateSyncSeq: seq });
    try {
      const targetThreadId =
        threadIdOverride ?? startState.activeThreadId ?? undefined;
      const next = await studioApi.getState(targetThreadId);
      const cur = get();
      if (
        cur.workspaceEpoch !== epoch ||
        cur.launcherMode ||
        cur.stateSyncSeq !== seq ||
        cur.threadEpoch !== tEpoch
      ) {
        return;
      }
      if (
        targetThreadId &&
        cur.activeThreadId &&
        cur.activeThreadId !== targetThreadId
      ) {
        return;
      }
      get().applyServerState(next, { fromRefresh: true });
    } catch (err) {
      const cur = get();
      if (cur.workspaceEpoch !== epoch || cur.stateSyncSeq !== seq) {
        return;
      }
      set({
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  selectThread: async (threadId: string) => {
    set((s) => ({
      activeThreadId: threadId,
      threadEpoch: s.threadEpoch + 1,
    }));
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

    const nodes = next.versionNodes;
    const headId = next.activeVersion?.id ?? nodes[nodes.length - 1]?.id ?? null;
    const prevAValid =
      prev.compareVersionA && nodes.some((n) => n.id === prev.compareVersionA);
    const prevBValid =
      prev.compareVersionB && nodes.some((n) => n.id === prev.compareVersionB);

    let validB = prevBValid ? prev.compareVersionB : headId;
    let validA = prevAValid
      ? prev.compareVersionA
      : (nodes.find((n) => n.id !== validB)?.id ?? nodes[0]?.id ?? null);

    // Ensure distinct A/B whenever >= 2 versions exist (prevents v0 vs v0 after first commit).
    if (nodes.length >= 2 && validA === validB) {
      validB = headId;
      validA =
        nodes.find((n) => n.id === "v0" && n.id !== validB)?.id ??
        nodes.find((n) => n.id !== validB)?.id ??
        nodes[0]?.id ??
        null;
    }

    // On first workspace load when right drawer wasn't explicitly pinned by the user,
    // honor portrait/landscape ergonomics.
    let nextRightOpen = prev.rightOpen;
    if (!prev.state && !prev.rightOpenPinned && !prev.focusMode) {
      const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
      const w = next.activeVersion?.metadata.width ?? next.manifest?.metadata.width ?? 1080;
      const h = next.activeVersion?.metadata.height ?? next.manifest?.metadata.height ?? 1920;
      nextRightOpen = computeDefaultRightOpen(
        vw,
        h >= w,
        next.chatMessages.length > 0,
      );
    }

    const threadChanged = prev.activeThreadId !== next.activeThreadId;
    set({
      state: next,
      activeThreadId: next.activeThreadId,
      stateSyncSeq: options.fromRefresh
        ? prev.stateSyncSeq
        : prev.stateSyncSeq + 1,
      threadEpoch: threadChanged ? prev.threadEpoch + 1 : prev.threadEpoch,
      loading: false,
      error: null,
      selectedComposition: existingComp,
      previewMode: nextMode,
      previewModePinned: nextPinned,
      branchBaseVersionId: validBranchBase,
      compareVersionA: validA,
      compareVersionB: validB,
      rightOpen: nextRightOpen,
    });
  },

  handleSseEvent: (event) => {
    if (event.type === "state_changed") {
      if (
        event.reason.startsWith("hf_write:") ||
        event.reason.startsWith("hf_sync:")
      ) {
        set((s) => ({
          hfPreviewRevision: s.hfPreviewRevision + 1,
          hfCheckResult: null,
        }));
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

  // --- Layout actions ---

  selectToolMode: (mode, options = {}) => {
    const s = get();
    if (s.focusMode) {
      set({
        focusMode: false,
        preFocusSnapshot: null,
        leftMode: mode,
        leftOpen: true,
      });
      persistLayout(get);
      return;
    }
    if (options.toggleIfActive && s.leftMode === mode && s.leftOpen) {
      set({ leftOpen: false });
      persistLayout(get);
      return;
    }
    set({ leftMode: mode, leftOpen: true });
    persistLayout(get);
  },

  setLeftOpen: (open) => {
    set({ leftOpen: open, focusMode: false, preFocusSnapshot: null });
    persistLayout(get);
  },

  setLeftWidth: (leftWidth) => {
    set({ leftWidth });
    persistLayout(get);
  },

  setRightOpen: (open, pinned = true) => {
    set((s) => ({
      rightOpen: open,
      rightOpenPinned: pinned ? true : s.rightOpenPinned,
      focusMode: open ? false : s.focusMode,
      preFocusSnapshot: open ? null : s.preFocusSnapshot,
    }));
    persistLayout(get);
  },

  setRightWidth: (rightWidth) => {
    set({ rightWidth });
    persistLayout(get);
  },

  setDrawerWidths: (leftWidth, rightWidth) => {
    set({ leftWidth, rightWidth });
    persistLayout(get);
  },

  toggleFocusMode: () => {
    const s = get();
    if (s.focusMode) {
      const snap = s.preFocusSnapshot;
      set({
        focusMode: false,
        preFocusSnapshot: null,
        leftOpen: snap ? snap.leftOpen : true,
        rightOpen: snap ? snap.rightOpen : s.rightOpen,
      });
      persistLayout(get);
    } else {
      set({
        focusMode: true,
        preFocusSnapshot: { leftOpen: s.leftOpen, rightOpen: s.rightOpen },
        leftOpen: false,
        rightOpen: false,
      });
    }
  },

  exitFocusMode: () => {
    const s = get();
    if (!s.focusMode) return;
    const snap = s.preFocusSnapshot;
    set({
      focusMode: false,
      preFocusSnapshot: null,
      leftOpen: snap ? snap.leftOpen : true,
      rightOpen: snap ? snap.rightOpen : s.rightOpen,
    });
    persistLayout(get);
  },

  resetLayout: () => {
    const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
    const s = get();
    const w = s.state?.activeVersion?.metadata.width ?? s.state?.manifest?.metadata.width ?? 1080;
    const h = s.state?.activeVersion?.metadata.height ?? s.state?.manifest?.metadata.height ?? 1920;
    const defaults = {
      ...getDefaultLayoutPrefs(vw),
      rightOpen: computeDefaultRightOpen(
        vw,
        h >= w,
        (s.state?.chatMessages.length ?? 0) > 0,
      ),
    };
    set({
      ...defaults,
      focusMode: false,
      preFocusSnapshot: null,
    });
    saveLayoutPrefs(defaults);
  },

  // --- Preview actions ---

  setPreviewMode: (mode, pinned = true) =>
    set((s) => {
      if (s.previewMode === mode) {
        return { previewModePinned: pinned };
      }
      const leavingCompare = s.previewMode === "compare" && mode !== "compare";
      const enteringCompare = mode === "compare" && s.previewMode !== "compare";
      return {
        previewMode: mode,
        previewModePinned: pinned,
        isPlaying: false,
        compareReturnState: enteringCompare
          ? { mode: s.previewMode, pinned: s.previewModePinned }
          : leavingCompare
            ? null
            : s.compareReturnState,
      };
    }),

  exitCompare: () =>
    set((s) => {
      if (s.previewMode !== "compare") return s;
      const ret = s.compareReturnState;
      const nextMode =
        ret &&
        (ret.mode === "committed" ||
          (ret.mode === "draft" && s.state?.draftPlan) ||
          (ret.mode === "hyperframes" && s.selectedComposition))
          ? ret.mode
          : "committed";
      return {
        previewMode: nextMode,
        previewModePinned: ret ? ret.pinned : false,
        compareReturnState: null,
        isPlaying: false,
      };
    }),

  setCompareVersions: (compareVersionA, compareVersionB) =>
    set({ compareVersionA, compareVersionB, isPlaying: false }),

  openCompare: (versionA, versionB) => {
    const s = get();
    const headId = s.state?.activeVersion?.id ?? null;
    set({
      compareVersionA: versionA,
      compareVersionB: versionB ?? headId,
      compareReturnState:
        s.previewMode === "compare"
          ? s.compareReturnState
          : { mode: s.previewMode, pinned: s.previewModePinned },
      previewMode: "compare",
      previewModePinned: true,
      isPlaying: false,
    });
  },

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
  setIsMuted: (isMuted) => set({ isMuted }),
  setPlaybackRate: (playbackRate) => set({ playbackRate }),
  setShowSafeZones: (showSafeZones) => set({ showSafeZones }),
  setShowFaceBoxes: (showFaceBoxes) => set({ showFaceBoxes }),
  setShowFaceLandmarks: (showFaceLandmarks) => set({ showFaceLandmarks }),

  setBranchBaseVersionId: (branchBaseVersionId) =>
    set({ branchBaseVersionId, hfCheckResult: null }),
  setSelectedComposition: (selectedComposition) =>
    set({
      selectedComposition,
      hfCheckResult: null,
    }),
  bumpHfPreviewRevision: () =>
    set((s) => ({ hfPreviewRevision: s.hfPreviewRevision + 1 })),
  setHfCheckResult: (hfCheckResult) => set({ hfCheckResult }),

  requestChatPrompt: (text) => {
    set((s) => ({
      rightOpen: true,
      focusMode: false,
      preFocusSnapshot: null,
      chatPromptRequest: {
        text,
        seq: (s.chatPromptRequest?.seq ?? 0) + 1,
      },
    }));
    persistLayout(get);
  },

  consumeChatPrompt: () => set({ chatPromptRequest: null }),

  requestCheckoutVersion: async (versionId: string) => {
    const s = get();
    if (!s.state || s.state.activeVersion?.id === versionId) {
      return;
    }
    if (s.state.isEdlDirty) {
      set({ pendingCheckoutVersionId: versionId });
      return;
    }
    try {
      const res = await studioApi.checkoutVersion(versionId);
      get().applyServerState(res.state, { preferCommitted: true });
      set({
        playheadMs: 0,
        isPlaying: false,
        toast: { kind: "success", text: `Checked out ${versionId}.` },
      });
    } catch (err) {
      set({
        toast: {
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
        },
      });
    }
  },

  confirmPendingCheckout: async () => {
    const versionId = get().pendingCheckoutVersionId;
    if (!versionId) return;
    set({ pendingCheckoutVersionId: null });
    try {
      const res = await studioApi.checkoutVersion(versionId);
      get().applyServerState(res.state, { preferCommitted: true });
      set({
        playheadMs: 0,
        isPlaying: false,
        toast: { kind: "success", text: `Checked out ${versionId}.` },
      });
    } catch (err) {
      set({
        toast: {
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
        },
      });
    }
  },

  cancelPendingCheckout: () => set({ pendingCheckoutVersionId: null }),
}));

setActiveThreadIdProvider(() => useStudioStore.getState().activeThreadId);
