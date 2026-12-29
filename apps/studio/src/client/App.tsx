import {
  DockviewReact,
  type DockviewApi,
  type DockviewReadyEvent,
} from "dockview-react";
import { useEffect, useRef } from "react";
import type { StudioSseEvent } from "../shared/types.js";
import { AgentChatPanel } from "./panels/AgentChatPanel.js";
import { HyperframesPanel } from "./panels/HyperframesPanel.js";
import { PreviewPanel } from "./panels/PreviewPanel.js";
import { TranscriptEdlPanel } from "./panels/TranscriptEdlPanel.js";
import { VersionTreePanel } from "./panels/VersionTreePanel.js";
import { useStudioStore } from "./store.js";

const PANEL_COMPONENTS = {
  preview: PreviewPanel,
  transcript: TranscriptEdlPanel,
  versions: VersionTreePanel,
  hyperframes: HyperframesPanel,
  chat: AgentChatPanel,
};

function applyDefaultDockLayout(api: DockviewApi) {
  api.clear();

  const preview = api.addPanel({
    id: "preview",
    component: "preview",
    title: "Preview",
  });

  const transcript = api.addPanel({
    id: "transcript",
    component: "transcript",
    title: "Transcript & EDL",
    position: { referencePanel: preview, direction: "left" },
  });

  api.addPanel({
    id: "versions",
    component: "versions",
    title: "Version Tree",
    position: { referencePanel: transcript, direction: "below" },
  });

  api.addPanel({
    id: "hyperframes",
    component: "hyperframes",
    title: "HyperFrames",
    position: { referencePanel: preview, direction: "below" },
  });

  api.addPanel({
    id: "chat",
    component: "chat",
    title: "Agent Chat",
    position: { referencePanel: preview, direction: "right" },
  });

  preview.api.setActive();
}

export function App() {
  const state = useStudioStore((s) => s.state);
  const error = useStudioStore((s) => s.error);
  const connected = useStudioStore((s) => s.connected);
  const toast = useStudioStore((s) => s.toast);
  const branchBaseVersionId = useStudioStore((s) => s.branchBaseVersionId);
  const setBranchBaseVersionId = useStudioStore((s) => s.setBranchBaseVersionId);
  const refresh = useStudioStore((s) => s.refresh);
  const handleSseEvent = useStudioStore((s) => s.handleSseEvent);
  const setConnected = useStudioStore((s) => s.setConnected);
  const setToast = useStudioStore((s) => s.setToast);

  const dockApiRef = useRef<DockviewApi | null>(null);

  // Initial load + SSE live workspace sync.
  useEffect(() => {
    void refresh();

    const es = new EventSource("/api/events");
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);

    const onEvent = (raw: MessageEvent) => {
      try {
        const parsed = JSON.parse(String(raw.data)) as StudioSseEvent;
        handleSseEvent(parsed);
      } catch {
        // Ignore malformed SSE frame.
      }
    };

    es.addEventListener("hello", () => setConnected(true));
    es.addEventListener("state_changed", onEvent);
    es.addEventListener("job_updated", onEvent);
    es.addEventListener("agent_trace", onEvent);
    es.addEventListener("chat_updated", onEvent);

    return () => {
      es.close();
    };
  }, [refresh, handleSseEvent, setConnected]);

  // Global Spacebar play/pause shortcut outside text inputs & CodeMirror.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      window.dispatchEvent(new CustomEvent("veh:toggle-play"));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Auto-dismiss toasts.
  useEffect(() => {
    if (!toast) {
      return;
    }
    const timer = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(timer);
  }, [toast, setToast]);

  const onDockReady = (event: DockviewReadyEvent) => {
    dockApiRef.current = event.api;
    applyDefaultDockLayout(event.api);
  };

  const workspaceLabel = state
    ? state.workspaceDir.split("/").filter(Boolean).pop() ?? state.workspaceDir
    : "Loading…";

  return (
    <div className="veh-shell">
      <header className="veh-header">
        <div className="veh-header-group">
          <span className="veh-brand">veh studio</span>
          <span className="veh-pill">{workspaceLabel}</span>
          {state && (
            <span className="veh-pill veh-pill--accent">
              {state.activeVersion.id} [{state.activeVersion.kind}]
            </span>
          )}
          {branchBaseVersionId && (
            <>
              <span className="veh-pill veh-pill--amber">
                Branching from {branchBaseVersionId}
              </span>
              <button
                type="button"
                className="veh-btn veh-btn--sm"
                onClick={() => setBranchBaseVersionId(null)}
              >
                Clear
              </button>
            </>
          )}
        </div>

        <div className="veh-header-group">
          {state?.activeJob && (
            <span className="veh-pill veh-pill--amber">
              {state.activeJob.label}…
            </span>
          )}
          <span
            className={`veh-pill ${connected ? "veh-pill--emerald" : "veh-pill--red"}`}
          >
            {connected ? "Live" : "Reconnecting"}
          </span>
          <button
            type="button"
            className="veh-btn veh-btn--sm"
            onClick={() => {
              if (dockApiRef.current) {
                applyDefaultDockLayout(dockApiRef.current);
              }
            }}
          >
            Reset layout
          </button>
        </div>
      </header>

      {error && (
        <div style={{ padding: "8px 12px 0" }}>
          <div className="veh-error-banner">{error}</div>
        </div>
      )}

      <main className="veh-dock-host">
        <DockviewReact
          className="dockview-theme-abyss"
          components={PANEL_COMPONENTS}
          onReady={onDockReady}
        />
      </main>

      {toast && <div className="veh-toast">{toast.text}</div>}
    </div>
  );
}
