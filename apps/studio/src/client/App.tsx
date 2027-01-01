import {
  Component,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { StudioSseEvent } from "../shared/types.js";
import { studioApi } from "./api.js";
import { CheckoutConfirmModal } from "./components/CheckoutConfirmModal.js";
import { DoctorModal } from "./components/DoctorModal.js";
import { ExportModal } from "./components/ExportModal.js";
import {
  ActivityIcon,
  AudioWaveIcon,
  ChevronDownIcon,
  DownloadIcon,
  FilmIcon,
  FolderIcon,
  GitBranchIcon,
  HelpCircleIcon,
  LayersIcon,
  PanelRightIcon,
  RefreshIcon,
  ScriptIcon,
  SpinnerIcon,
  StopIcon,
} from "./components/Icons.js";
import { ProjectLauncher } from "./components/ProjectLauncher.js";
import { ShortcutsModal } from "./components/ShortcutsModal.js";
import {
  AUTO_COLLAPSE_RIGHT_BELOW,
  clampStudioWidths,
  LEFT_DEFAULT_WIDTH,
  LEFT_MAX_WIDTH,
  LEFT_MIN_WIDTH,
  RIGHT_DEFAULT_WIDTH,
  RIGHT_MAX_WIDTH,
  RIGHT_MIN_WIDTH,
  type ToolMode,
} from "./layout.js";
import { AgentChatPanel } from "./panels/AgentChatPanel.js";
import { AudioPanel } from "./panels/AudioPanel.js";
import { HyperframesPanel } from "./panels/HyperframesPanel.js";
import { MediaBrollPanel } from "./panels/MediaBrollPanel.js";
import { PreviewPanel } from "./panels/PreviewPanel.js";
import { TranscriptEdlPanel } from "./panels/TranscriptEdlPanel.js";
import { VersionTreePanel } from "./panels/VersionTreePanel.js";
import { useStudioStore } from "./store.js";
import { formatShortDuration, formatVersionKind } from "./timecode.js";

class PanelErrorBoundary extends Component<
  { name: string; children: ReactNode },
  { error: string | null }
> {
  state: { error: string | null } = { error: null };

  static getDerivedStateFromError(err: unknown) {
    return { error: err instanceof Error ? err.message : String(err) };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="shilp-panel">
          <div className="shilp-panel-body">
            <div className="shilp-error-banner">
              <strong>{this.props.name} encountered an error</strong>
              <span className="shilp-mono" style={{ fontSize: 11.5 }}>
                {this.state.error}
              </span>
              <div>
                <button
                  type="button"
                  className="shilp-btn shilp-btn--sm"
                  onClick={() => this.setState({ error: null })}
                >
                  Reload panel
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const RAIL_ITEMS: Array<{
  mode: ToolMode;
  label: string;
  keyHint: string;
  icon: (props: { size?: number }) => ReactNode;
}> = [
  { mode: "script", label: "Script", keyHint: "1", icon: (p) => <ScriptIcon {...p} /> },
  { mode: "media", label: "Media", keyHint: "2", icon: (p) => <FilmIcon {...p} /> },
  { mode: "audio", label: "Audio", keyHint: "3", icon: (p) => <AudioWaveIcon {...p} /> },
  { mode: "motion", label: "Motion", keyHint: "4", icon: (p) => <LayersIcon {...p} /> },
  { mode: "history", label: "History", keyHint: "5", icon: (p) => <GitBranchIcon {...p} /> },
];

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

function ActiveJobCapsule() {
  const activeJob = useStudioStore((s) => s.state?.activeJob ?? null);
  const setToast = useStudioStore((s) => s.setToast);
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (!activeJob) {
      setElapsedSec(0);
      return;
    }
    const startMs = Date.parse(activeJob.startedAt);
    const update = () => {
      const diff = Number.isFinite(startMs)
        ? Math.max(0, Math.floor((Date.now() - startMs) / 1000))
        : 0;
      setElapsedSec(diff);
    };
    update();
    const id = window.setInterval(update, 1000);
    return () => window.clearInterval(id);
  }, [activeJob]);

  if (!activeJob) {
    return null;
  }

  const mins = Math.floor(elapsedSec / 60);
  const secs = elapsedSec % 60;
  const clock =
    mins > 0
      ? `${mins}:${String(secs).padStart(2, "0")}`
      : `${secs}s`;

  const handleStop = async () => {
    try {
      await studioApi.stopAgentChat();
      setToast({ kind: "info", text: "Stopping agent run…" });
    } catch (err) {
      setToast({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  return (
    <div className="shilp-job-capsule" role="status" aria-live="polite">
      <SpinnerIcon size={12} className="shilp-ink-mark" />
      <span className="shilp-job-capsule-label">{activeJob.label}</span>
      <span className="shilp-job-capsule-time shilp-mono">{clock}</span>
      {activeJob.cancellable && (
        <button
          type="button"
          className="shilp-job-stop-btn"
          onClick={() => void handleStop()}
          title="Stop active agent run"
        >
          <StopIcon size={10} />
          <span>Stop</span>
        </button>
      )}
    </div>
  );
}

export function App() {
  const state = useStudioStore((s) => s.state);
  const launcherMode = useStudioStore((s) => s.launcherMode);
  const workspaceEpoch = useStudioStore((s) => s.workspaceEpoch);
  const error = useStudioStore((s) => s.error);
  const connected = useStudioStore((s) => s.connected);
  const toast = useStudioStore((s) => s.toast);

  const leftMode = useStudioStore((s) => s.leftMode);
  const leftOpen = useStudioStore((s) => s.leftOpen);
  const leftWidth = useStudioStore((s) => s.leftWidth);
  const rightOpen = useStudioStore((s) => s.rightOpen);
  const rightWidth = useStudioStore((s) => s.rightWidth);
  const focusMode = useStudioStore((s) => s.focusMode);

  const branchBaseVersionId = useStudioStore((s) => s.branchBaseVersionId);
  const showSafeZones = useStudioStore((s) => s.showSafeZones);
  const pendingCheckoutVersionId = useStudioStore((s) => s.pendingCheckoutVersionId);

  const boot = useStudioStore((s) => s.boot);
  const returnToLauncher = useStudioStore((s) => s.returnToLauncher);
  const handleSseEvent = useStudioStore((s) => s.handleSseEvent);
  const setConnected = useStudioStore((s) => s.setConnected);
  const setToast = useStudioStore((s) => s.setToast);
  const selectToolMode = useStudioStore((s) => s.selectToolMode);
  const setLeftWidth = useStudioStore((s) => s.setLeftWidth);
  const setRightOpen = useStudioStore((s) => s.setRightOpen);
  const setRightWidth = useStudioStore((s) => s.setRightWidth);
  const setDrawerWidths = useStudioStore((s) => s.setDrawerWidths);
  const toggleFocusMode = useStudioStore((s) => s.toggleFocusMode);
  const exitFocusMode = useStudioStore((s) => s.exitFocusMode);
  const resetLayout = useStudioStore((s) => s.resetLayout);
  const setBranchBaseVersionId = useStudioStore((s) => s.setBranchBaseVersionId);
  const setShowSafeZones = useStudioStore((s) => s.setShowSafeZones);
  const openCompare = useStudioStore((s) => s.openCompare);
  const requestCheckoutVersion = useStudioStore((s) => s.requestCheckoutVersion);
  const confirmPendingCheckout = useStudioStore((s) => s.confirmPendingCheckout);
  const cancelPendingCheckout = useStudioStore((s) => s.cancelPendingCheckout);

  const [exportOpen, setExportOpen] = useState(false);
  const [doctorOpen, setDoctorOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  const [versionMenuOpen, setVersionMenuOpen] = useState(false);
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth : 1440,
  );
  const [resizingSide, setResizingSide] = useState<"left" | "right" | null>(null);

  const workspaceMenuRef = useRef<HTMLDivElement | null>(null);
  const versionMenuRef = useRef<HTMLDivElement | null>(null);
  const wasConnectedRef = useRef(false);

  // Boot studio.
  useEffect(() => {
    void boot();
  }, [boot]);

  // Track viewport width and protect center monitor floor.
  useEffect(() => {
    const onResize = () => {
      const vw = window.innerWidth;
      setViewportWidth(vw);

      const store = useStudioStore.getState();
      if (
        vw < AUTO_COLLAPSE_RIGHT_BELOW &&
        store.rightOpen &&
        !store.rightOpenPinned &&
        store.state?.activeJob?.kind !== "agent_chat"
      ) {
        const active = document.activeElement;
        const inAgent =
          active instanceof HTMLElement && Boolean(active.closest(".shilp-agent-drawer"));
        if (!inAgent) {
          store.setRightOpen(false, false);
        }
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Connect live SSE whenever a workspace is active.
  const hasWorkspaceState = Boolean(state);
  useEffect(() => {
    if (launcherMode || !hasWorkspaceState) {
      setConnected(false);
      wasConnectedRef.current = false;
      return;
    }

    const es = new EventSource("/api/events");
    es.onopen = () => {
      const reconnecting = wasConnectedRef.current;
      wasConnectedRef.current = true;
      setConnected(true);
      if (reconnecting) {
        void useStudioStore.getState().refresh();
      }
    };
    es.onerror = () => setConnected(false);

    const onEvent = (raw: MessageEvent) => {
      try {
        const parsed = JSON.parse(String(raw.data)) as StudioSseEvent;
        handleSseEvent(parsed);
      } catch {
        // Ignore malformed SSE frame.
      }
    };

    es.addEventListener("hello", () => {
      wasConnectedRef.current = true;
      setConnected(true);
    });
    es.addEventListener("state_changed", onEvent);
    es.addEventListener("job_updated", onEvent);
    es.addEventListener("agent_trace", onEvent);
    es.addEventListener("chat_updated", onEvent);

    return () => {
      es.close();
    };
  }, [launcherMode, hasWorkspaceState, workspaceEpoch, handleSseEvent, setConnected]);

  // Dismiss header popovers on outside click.
  useEffect(() => {
    if (!workspaceMenuOpen && !versionMenuOpen) {
      return;
    }
    const onPointerDown = (e: MouseEvent) => {
      if (
        workspaceMenuOpen &&
        workspaceMenuRef.current &&
        !workspaceMenuRef.current.contains(e.target as Node)
      ) {
        setWorkspaceMenuOpen(false);
      }
      if (
        versionMenuOpen &&
        versionMenuRef.current &&
        !versionMenuRef.current.contains(e.target as Node)
      ) {
        setVersionMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, [workspaceMenuOpen, versionMenuOpen]);

  // Global keyboard shortcuts (strictly scoped outside inputs, IME, and modals).
  useEffect(() => {
    if (launcherMode) {
      return;
    }
    const anyModalOpen =
      exportOpen || doctorOpen || shortcutsOpen || Boolean(pendingCheckoutVersionId);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) {
        return;
      }

      if (e.key === "Escape") {
        if (workspaceMenuOpen) {
          e.preventDefault();
          setWorkspaceMenuOpen(false);
          return;
        }
        if (versionMenuOpen) {
          e.preventDefault();
          setVersionMenuOpen(false);
          return;
        }
        if (!anyModalOpen && focusMode) {
          e.preventDefault();
          exitFocusMode();
          return;
        }
        return;
      }

      if (anyModalOpen || isEditableTarget(e.target)) {
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }

      // Let focused native buttons/links handle Space natively only when not canvas play.
      if (e.code === "Space") {
        const el = e.target as HTMLElement | null;
        if (el && (el.tagName === "BUTTON" || el.tagName === "A")) {
          return;
        }
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("shilp:toggle-play"));
        return;
      }

      if (e.key === "?") {
        e.preventDefault();
        setShortcutsOpen(true);
        return;
      }

      if (e.key >= "1" && e.key <= "5") {
        const item = RAIL_ITEMS[Number(e.key) - 1];
        if (item) {
          e.preventDefault();
          selectToolMode(item.mode);
        }
        return;
      }

      const lower = e.key.toLowerCase();
      if (lower === "f") {
        e.preventDefault();
        toggleFocusMode();
        return;
      }
      if (lower === "s") {
        e.preventDefault();
        setShowSafeZones(!showSafeZones);
        return;
      }

      // Let sliders, menus, lists, and focused script own arrow keys.
      const targetEl = e.target as HTMLElement | null;
      if (
        targetEl?.closest(
          '[role="slider"], [role="menu"], [role="listbox"], .shilp-transcript-flow',
        )
      ) {
        return;
      }

      if (e.key === "ArrowLeft") {
        e.preventDefault();
        window.dispatchEvent(
          new CustomEvent("shilp:step", {
            detail: { delta: e.shiftKey ? -5000 : "frame-back" },
          }),
        );
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        window.dispatchEvent(
          new CustomEvent("shilp:step", {
            detail: { delta: e.shiftKey ? 5000 : "frame-forward" },
          }),
        );
      } else if (e.key === "Home") {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("shilp:step", { detail: { delta: "start" } }));
      } else if (e.key === "End") {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("shilp:step", { detail: { delta: "end" } }));
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    launcherMode,
    exportOpen,
    doctorOpen,
    shortcutsOpen,
    pendingCheckoutVersionId,
    workspaceMenuOpen,
    versionMenuOpen,
    focusMode,
    showSafeZones,
    exitFocusMode,
    selectToolMode,
    toggleFocusMode,
    setShowSafeZones,
  ]);

  // Auto-dismiss toasts.
  useEffect(() => {
    if (!toast) {
      return;
    }
    const timer = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(timer);
  }, [toast, setToast]);

  const clamped = useMemo(
    () =>
      clampStudioWidths({
        viewportWidth,
        leftOpen,
        leftWidth,
        rightOpen,
        rightWidth,
        priority: resizingSide === "right" ? "right" : "left",
      }),
    [viewportWidth, leftOpen, leftWidth, rightOpen, rightWidth, resizingSide],
  );

  const startResize = useCallback(
    (side: "left" | "right", startClientX: number) => {
      const startW = side === "left" ? clamped.leftWidth : clamped.rightWidth;
      setResizingSide(side);
      const onMove = (ev: PointerEvent) => {
        const dx = ev.clientX - startClientX;
        const rawNext = side === "left" ? startW + dx : startW - dx;
        const next = clampStudioWidths({
          viewportWidth: window.innerWidth,
          leftOpen,
          leftWidth: side === "left" ? rawNext : leftWidth,
          rightOpen,
          rightWidth: side === "right" ? rawNext : rightWidth,
          priority: side,
        });
        setDrawerWidths(next.leftWidth, next.rightWidth);
      };
      const onUp = () => {
        setResizingSide(null);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [clamped.leftWidth, clamped.rightWidth, leftOpen, leftWidth, rightOpen, rightWidth, setDrawerWidths],
  );

  const handleSeparatorKey = (
    side: "left" | "right",
    e: React.KeyboardEvent<HTMLDivElement>,
  ) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") {
      return;
    }
    e.preventDefault();
    const step = e.shiftKey ? 32 : 8;
    const sign =
      side === "left"
        ? e.key === "ArrowRight"
          ? 1
          : -1
        : e.key === "ArrowLeft"
          ? 1
          : -1;
    const cur = side === "left" ? clamped.leftWidth : clamped.rightWidth;
    const next = clampStudioWidths({
      viewportWidth,
      leftOpen,
      leftWidth: side === "left" ? cur + sign * step : leftWidth,
      rightOpen,
      rightWidth: side === "right" ? cur + sign * step : rightWidth,
      priority: side,
    });
    setDrawerWidths(next.leftWidth, next.rightWidth);
  };

  if (launcherMode) {
    return (
      <>
        <ProjectLauncher onOpenDoctor={() => setDoctorOpen(true)} />
        {doctorOpen && <DoctorModal onClose={() => setDoctorOpen(false)} />}
        {toast && (
          <div className={`shilp-toast shilp-toast--${toast.kind}`} role="status">
            {toast.text}
          </div>
        )}
      </>
    );
  }

  const workspaceLabel = state
    ? state.workspaceDir.split("/").filter(Boolean).pop() ?? state.workspaceDir
    : "Loading…";
  const activeVersion = state?.activeVersion ?? null;
  const isAgentRunning = state?.activeJob?.kind === "agent_chat";
  const anyModalPrimaryActive =
    exportOpen || Boolean(pendingCheckoutVersionId);

  return (
    <div className={`shilp-shell ${resizingSide ? "shilp-shell--resizing" : ""}`}>
      {/* 40px Calm Top Bar — 4 resting interactive items */}
      <header className="shilp-topbar">
        <div className="shilp-topbar-group shilp-topbar-left">
          <span className="shilp-wordmark" aria-label="shilp studio">
            <FilmIcon size={13} />
            <span>shilp</span>
          </span>
          <span className="shilp-topbar-sep" aria-hidden="true">
            /
          </span>

          {/* Item 1: Workspace Menu */}
          <div className="shilp-popover-anchor" ref={workspaceMenuRef}>
            <button
              type="button"
              className={`shilp-topbar-trigger ${workspaceMenuOpen ? "shilp-topbar-trigger--open" : ""}`}
              aria-haspopup="menu"
              aria-expanded={workspaceMenuOpen}
              title={state?.workspaceDir ?? "Workspace menu"}
              onClick={() => {
                setWorkspaceMenuOpen((v) => !v);
                setVersionMenuOpen(false);
              }}
            >
              <span className="shilp-workspace-name">{workspaceLabel}</span>
              <ChevronDownIcon size={11} className="shilp-trigger-caret" />
            </button>

            {workspaceMenuOpen && (
              <div className="shilp-menu" role="menu" aria-label="Workspace actions">
                {state?.workspaceDir && (
                  <div className="shilp-menu-path shilp-mono" title={state.workspaceDir}>
                    {state.workspaceDir}
                  </div>
                )}
                <button
                  type="button"
                  role="menuitem"
                  className="shilp-menu-item"
                  onClick={() => {
                    setWorkspaceMenuOpen(false);
                    void returnToLauncher();
                  }}
                >
                  <FolderIcon size={13} />
                  <span>Switch project…</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="shilp-menu-item"
                  onClick={() => {
                    setWorkspaceMenuOpen(false);
                    setDoctorOpen(true);
                  }}
                >
                  <ActivityIcon size={13} />
                  <span>System Health (Doctor)</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="shilp-menu-item"
                  onClick={() => {
                    setWorkspaceMenuOpen(false);
                    setShortcutsOpen(true);
                  }}
                >
                  <HelpCircleIcon size={13} />
                  <span>Keyboard shortcuts</span>
                  <kbd className="shilp-kbd shilp-menu-kbd">?</kbd>
                </button>
                <div className="shilp-menu-divider" />
                <button
                  type="button"
                  role="menuitem"
                  className="shilp-menu-item"
                  onClick={() => {
                    setWorkspaceMenuOpen(false);
                    resetLayout();
                  }}
                >
                  <RefreshIcon size={13} />
                  <span>Reset layout</span>
                </button>
              </div>
            )}
          </div>

          {/* Item 2: Version Quick-Switcher */}
          {activeVersion ? (
            <div className="shilp-popover-anchor" ref={versionMenuRef}>
              <button
                type="button"
                className={`shilp-version-trigger ${versionMenuOpen ? "shilp-version-trigger--open" : ""}`}
                aria-haspopup="menu"
                aria-expanded={versionMenuOpen}
                onClick={() => {
                  setVersionMenuOpen((v) => !v);
                  setWorkspaceMenuOpen(false);
                }}
                title="Switch committed version or open History"
              >
                <span className="shilp-mono shilp-version-trigger-id">
                  {activeVersion.id}
                </span>
                <span className="shilp-version-trigger-kind">
                  {activeVersion.label || formatVersionKind(activeVersion.kind)}
                </span>
                <ChevronDownIcon size={11} className="shilp-trigger-caret" />
              </button>

              {versionMenuOpen && state && (
                <div
                  className="shilp-menu shilp-version-popover"
                  role="menu"
                  aria-label="Switch version"
                >
                  <div className="shilp-menu-section">
                    Versions ({state.versionNodes.length})
                  </div>
                  <div className="shilp-version-popover-list">
                    {[...state.versionNodes].reverse().map((node) => {
                      const isHead = node.id === activeVersion.id;
                      return (
                        <button
                          key={node.id}
                          type="button"
                          role="menuitem"
                          className={`shilp-version-popover-row ${isHead ? "shilp-version-popover-row--head" : ""}`}
                          disabled={Boolean(state.activeJob) || isHead}
                          onClick={() => {
                            setVersionMenuOpen(false);
                            void requestCheckoutVersion(node.id);
                          }}
                        >
                          <span
                            className={`shilp-vdot ${isHead ? "shilp-vdot--head" : ""}`}
                          />
                          <span className="shilp-mono shilp-vpop-id">{node.id}</span>
                          <span className="shilp-vpop-kind">
                            {node.label || formatVersionKind(node.kind)}
                          </span>
                          <span className="shilp-mono shilp-vpop-dur">
                            {formatShortDuration(node.metadata.durationMs)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="shilp-menu-divider" />
                  <div className="shilp-version-popover-footer">
                    {state.versionNodes.length >= 2 && (
                      <button
                        type="button"
                        className="shilp-btn shilp-btn--ghost shilp-btn--xs"
                        onClick={() => {
                          setVersionMenuOpen(false);
                          const other =
                            state.versionNodes.find(
                              (n) => n.id !== activeVersion.id,
                            )?.id ?? "v0";
                          openCompare(other, activeVersion.id);
                        }}
                      >
                        Compare with HEAD
                      </button>
                    )}
                    <button
                      type="button"
                      className="shilp-btn shilp-btn--ghost shilp-btn--xs"
                      style={{ marginLeft: "auto" }}
                      onClick={() => {
                        setVersionMenuOpen(false);
                        selectToolMode("history");
                      }}
                    >
                      Open History →
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : state?.isEmpty ? (
            <span className="shilp-chip">
              Empty · {state.sources.clips.length} clip
              {state.sources.clips.length === 1 ? "" : "s"}
            </span>
          ) : null}

          {state && state.sources.clips.length > 1 && (
            <button
              type="button"
              className="shilp-chip shilp-chip--interactive"
              onClick={() => selectToolMode("media")}
              title="Open source clips"
            >
              {state.sources.clips.length} sources
            </button>
          )}

          {branchBaseVersionId && (
            <span className="shilp-chip shilp-chip--mark">
              <span>from {branchBaseVersionId}</span>
              <button
                type="button"
                className="shilp-chip-clear"
                onClick={() => setBranchBaseVersionId(null)}
                aria-label="Clear branch base"
                title="Clear pending branch base"
              >
                ×
              </button>
            </span>
          )}
        </div>

        {/* Center: Live job capsule ONLY when running */}
        <div className="shilp-topbar-center">
          <ActiveJobCapsule />
        </div>

        {/* Right: Conditional Reconnecting + Agent toggle + Export CTA */}
        <div className="shilp-topbar-group shilp-topbar-right">
          {hasWorkspaceState && !connected && (
            <span className="shilp-chip shilp-chip--danger" role="status">
              <span className="shilp-dot-danger" />
              <span>Reconnecting</span>
            </span>
          )}

          {/* Item 3: Agent Drawer Toggle */}
          <button
            type="button"
            className={`shilp-btn shilp-btn--ghost shilp-btn--sm shilp-agent-toggle ${rightOpen ? "shilp-agent-toggle--active" : ""}`}
            aria-pressed={rightOpen}
            onClick={() => setRightOpen(!rightOpen, true)}
            title={rightOpen ? "Hide Agent drawer" : "Show Agent drawer"}
          >
            <PanelRightIcon size={14} />
            <span>Agent</span>
            {isAgentRunning && !rightOpen && (
              <span className="shilp-dot-mark" aria-label="Agent running" />
            )}
          </button>

          {/* Item 4: Sole Resting Primary CTA (Export) */}
          {state && !state.isEmpty && (
            <button
              type="button"
              className={`shilp-btn shilp-btn--sm ${anyModalPrimaryActive ? "" : "shilp-btn--primary"}`}
              onClick={() => setExportOpen(true)}
              title="Export MP4, subtitles, and thumbnail"
            >
              <DownloadIcon size={13} />
              <span>Export</span>
            </button>
          )}
        </div>
      </header>

      {error && (
        <div className="shilp-global-error">
          <div className="shilp-error-banner" style={{ marginBottom: 0 }}>
            {error}
          </div>
        </div>
      )}

      {/* Main 3-Zone Studio Workbench */}
      <div className="shilp-workbench">
        {/* 44px Left Tool Rail */}
        <nav className="shilp-rail" aria-label="Studio tools">
          <div className="shilp-rail-items">
            {RAIL_ITEMS.map((item) => {
              const active = leftOpen && !focusMode && leftMode === item.mode;
              return (
                <button
                  key={item.mode}
                  type="button"
                  className={`shilp-rail-btn ${active ? "shilp-rail-btn--active" : ""}`}
                  aria-label={`${item.label} (${item.keyHint})`}
                  aria-pressed={active}
                  title={`${item.label} (${item.keyHint})`}
                  onClick={() =>
                    selectToolMode(item.mode, { toggleIfActive: true })
                  }
                >
                  {item.icon({ size: 17 })}
                </button>
              );
            })}
          </div>

          <div className="shilp-rail-footer">
            <button
              type="button"
              className="shilp-rail-btn"
              aria-label="Keyboard shortcuts (?)"
              title="Keyboard shortcuts (?)"
              onClick={() => setShortcutsOpen(true)}
            >
              <HelpCircleIcon size={16} />
            </button>
          </div>
        </nav>

        {/* Left Focused Tool Drawer (all 5 tools stay mounted to preserve unsaved buffers & session state) */}
        <aside
          className={`shilp-drawer shilp-left-drawer ${!leftOpen ? "shilp-drawer--hidden" : ""}`}
          style={{ width: clamped.leftWidth }}
          hidden={!leftOpen}
          aria-hidden={!leftOpen}
          aria-label={
            RAIL_ITEMS.find((r) => r.mode === leftMode)?.label ?? "Tool"
          }
        >
          <div className={`shilp-drawer-pane ${leftMode !== "script" ? "shilp-drawer-pane--hidden" : ""}`} hidden={leftMode !== "script"}>
            <PanelErrorBoundary name="Script">
              <TranscriptEdlPanel />
            </PanelErrorBoundary>
          </div>
          <div className={`shilp-drawer-pane ${leftMode !== "media" ? "shilp-drawer-pane--hidden" : ""}`} hidden={leftMode !== "media"}>
            <PanelErrorBoundary name="Media">
              <MediaBrollPanel />
            </PanelErrorBoundary>
          </div>
          <div className={`shilp-drawer-pane ${leftMode !== "audio" ? "shilp-drawer-pane--hidden" : ""}`} hidden={leftMode !== "audio"}>
            <PanelErrorBoundary name="Audio">
              <AudioPanel />
            </PanelErrorBoundary>
          </div>
          <div className={`shilp-drawer-pane ${leftMode !== "motion" ? "shilp-drawer-pane--hidden" : ""}`} hidden={leftMode !== "motion"}>
            <PanelErrorBoundary name="Motion">
              <HyperframesPanel />
            </PanelErrorBoundary>
          </div>
          <div className={`shilp-drawer-pane ${leftMode !== "history" ? "shilp-drawer-pane--hidden" : ""}`} hidden={leftMode !== "history"}>
            <PanelErrorBoundary name="History">
              <VersionTreePanel />
            </PanelErrorBoundary>
          </div>
        </aside>

        {leftOpen && (
          <div
            className={`shilp-splitter ${resizingSide === "left" ? "shilp-splitter--active" : ""}`}
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize tool drawer"
            aria-valuemin={LEFT_MIN_WIDTH}
            aria-valuemax={LEFT_MAX_WIDTH}
            aria-valuenow={clamped.leftWidth}
            tabIndex={0}
            onPointerDown={(e) => {
              e.preventDefault();
              startResize("left", e.clientX);
            }}
            onDoubleClick={() => setLeftWidth(LEFT_DEFAULT_WIDTH)}
            onKeyDown={(e) => handleSeparatorKey("left", e)}
          />
        )}

        {/* Full-Height Center Cinema Stage */}
        <main className="shilp-stage-host" aria-label="Video monitor">
          <PanelErrorBoundary name="Preview">
            <PreviewPanel />
          </PanelErrorBoundary>
        </main>

        {/* Right Collapsible Agent Drawer (kept mounted to preserve unsent prompts, attachments & settings) */}
        {rightOpen && (
          <div
            className={`shilp-splitter ${resizingSide === "right" ? "shilp-splitter--active" : ""}`}
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize agent drawer"
            aria-valuemin={RIGHT_MIN_WIDTH}
            aria-valuemax={RIGHT_MAX_WIDTH}
            aria-valuenow={clamped.rightWidth}
            tabIndex={0}
            onPointerDown={(e) => {
              e.preventDefault();
              startResize("right", e.clientX);
            }}
            onDoubleClick={() => setRightWidth(RIGHT_DEFAULT_WIDTH)}
            onKeyDown={(e) => handleSeparatorKey("right", e)}
          />
        )}

        <aside
          className={`shilp-drawer shilp-agent-drawer ${!rightOpen ? "shilp-drawer--hidden" : ""}`}
          style={{ width: clamped.rightWidth }}
          hidden={!rightOpen}
          aria-hidden={!rightOpen}
          aria-label="Agent chat"
        >
          <PanelErrorBoundary name="Agent Chat">
            <AgentChatPanel />
          </PanelErrorBoundary>
        </aside>
      </div>

      {exportOpen && <ExportModal onClose={() => setExportOpen(false)} />}
      {doctorOpen && <DoctorModal onClose={() => setDoctorOpen(false)} />}
      {shortcutsOpen && (
        <ShortcutsModal
          onClose={() => setShortcutsOpen(false)}
          onResetLayout={resetLayout}
        />
      )}
      {pendingCheckoutVersionId && activeVersion && (
        <CheckoutConfirmModal
          targetVersionId={pendingCheckoutVersionId}
          currentHeadId={activeVersion.id}
          onConfirm={() => void confirmPendingCheckout()}
          onCancel={cancelPendingCheckout}
        />
      )}

      {toast && (
        <div className={`shilp-toast shilp-toast--${toast.kind}`} role="status">
          {toast.text}
        </div>
      )}
    </div>
  );
}
