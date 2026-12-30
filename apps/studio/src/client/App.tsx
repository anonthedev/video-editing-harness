import {
  DockviewReact,
  type DockviewApi,
  type DockviewReadyEvent,
} from "dockview-react";
import { Component, type ReactNode, useEffect, useRef } from "react";
import type { StudioSseEvent } from "../shared/types.js";
import { FilmIcon, SpinnerIcon } from "./components/Icons.js";
import { AgentChatPanel } from "./panels/AgentChatPanel.js";
import { HyperframesPanel } from "./panels/HyperframesPanel.js";
import { MediaBrollPanel } from "./panels/MediaBrollPanel.js";
import { PreviewPanel } from "./panels/PreviewPanel.js";
import { TranscriptEdlPanel } from "./panels/TranscriptEdlPanel.js";
import { VersionTreePanel } from "./panels/VersionTreePanel.js";
import { useStudioStore } from "./store.js";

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
        <div className="veh-panel">
          <div className="veh-panel-body">
            <div className="veh-error-banner" style={{ flexDirection: "column", alignItems: "flex-start", gap: 8 }}>
              <strong>{this.props.name} encountered an error</strong>
              <span className="veh-mono" style={{ fontSize: 11 }}>{this.state.error}</span>
              <button
                type="button"
                className="veh-btn veh-btn--sm"
                onClick={() => this.setState({ error: null })}
              >
                Reload panel
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const PANEL_COMPONENTS = {
  preview: () => (
    <PanelErrorBoundary name="Preview">
      <PreviewPanel />
    </PanelErrorBoundary>
  ),
  transcript: () => (
    <PanelErrorBoundary name="Transcript & EDL">
      <TranscriptEdlPanel />
    </PanelErrorBoundary>
  ),
  versions: () => (
    <PanelErrorBoundary name="Versions">
      <VersionTreePanel />
    </PanelErrorBoundary>
  ),
  media: () => (
    <PanelErrorBoundary name="Media & Audio">
      <MediaBrollPanel />
    </PanelErrorBoundary>
  ),
  hyperframes: () => (
    <PanelErrorBoundary name="Captions & Motion">
      <HyperframesPanel />
    </PanelErrorBoundary>
  ),
  chat: () => (
    <PanelErrorBoundary name="Agent Chat">
      <AgentChatPanel />
    </PanelErrorBoundary>
  ),
};

function applyDefaultDockLayout(api: DockviewApi) {
  api.clear();

  const totalW = api.width > 400 ? api.width : 1440;
  const totalH = api.height > 300 ? api.height : 900;

  const preview = api.addPanel({
    id: "preview",
    component: "preview",
    title: "Preview",
  });

  const transcript = api.addPanel({
    id: "transcript",
    component: "transcript",
    title: "Transcript & EDL",
    initialWidth: Math.round(totalW * 0.27),
    position: { referencePanel: preview, direction: "left" },
  });

  // Add Agent Chat right of Preview BEFORE splitting Preview vertically so
  // Agent Chat spans the full right-hand height while Media & Captions stay
  // tucked neatly beneath the Preview stage.
  api.addPanel({
    id: "chat",
    component: "chat",
    title: "Agent Chat",
    initialWidth: Math.round(totalW * 0.33),
    position: { referencePanel: preview, direction: "right" },
  });

  api.addPanel({
    id: "versions",
    component: "versions",
    title: "Versions",
    initialHeight: Math.round(totalH * 0.36),
    position: { referencePanel: transcript, direction: "below" },
  });

  const media = api.addPanel({
    id: "media",
    component: "media",
    title: "Media & Audio",
    initialHeight: Math.round(totalH * 0.30),
    position: { referencePanel: preview, direction: "below" },
  });

  api.addPanel({
    id: "hyperframes",
    component: "hyperframes",
    title: "Captions & Motion",
    position: { referencePanel: media, direction: "within" },
  });

  media.api.setActive();
  preview.api.setActive();
}

export function App() {
  const state = useStudioStore((s) => s.state);
  const error = useStudioStore((s) => s.error);
  const connected = useStudioStore((s) => s.connected);
  const toast = useStudioStore((s) => s.toast);
  const branchBaseVersionId = useStudioStore((s) => s.branchBaseVersionId);
  const setBranchBaseVersionId = useStudioStore((s) => s.setBranchBaseVersionId);
  const chatPromptRequest = useStudioStore((s) => s.chatPromptRequest);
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

  // Focus Agent Chat panel when another panel hands off a prompt.
  useEffect(() => {
    if (!chatPromptRequest) {
      return;
    }
    dockApiRef.current?.getPanel("chat")?.api.setActive();
  }, [chatPromptRequest]);

  // Global Spacebar play/pause shortcut outside text inputs.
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
          <div className="veh-brand-wrap">
            <span className="veh-brand-mark">
              <FilmIcon size={13} />
            </span>
            <span className="veh-brand">veh</span>
          </div>
          <span className="veh-header-sep">/</span>
          <span className="veh-workspace-name" title={state?.workspaceDir}>
            {workspaceLabel}
          </span>
          {state && state.activeVersion ? (
            <span className="veh-pill veh-pill--accent">
              {state.activeVersion.id} · {state.activeVersion.kind}
            </span>
          ) : state?.isEmpty ? (
            <span className="veh-pill">
              Empty project · {state.sources.clips.length} clip
              {state.sources.clips.length === 1 ? "" : "s"}
            </span>
          ) : null}
          {state && state.sources.clips.length > 1 && (
            <span className="veh-pill">
              {state.sources.clips.length} sources
            </span>
          )}
          {branchBaseVersionId && (
            <span className="veh-pill veh-pill--amber">
              Branching from {branchBaseVersionId}
              <button
                type="button"
                className="veh-pill-close"
                onClick={() => setBranchBaseVersionId(null)}
                title="Clear branch target"
              >
                ×
              </button>
            </span>
          )}
        </div>

        <div className="veh-header-group">
          {state?.activeJob && (
            <span className="veh-pill veh-pill--amber">
              <SpinnerIcon size={11} />
              <span>{state.activeJob.label}</span>
            </span>
          )}
          <span
            className={`veh-conn-indicator ${connected ? "veh-conn-indicator--live" : "veh-conn-indicator--off"}`}
          >
            <span className="veh-conn-dot" />
            <span>{connected ? "Live" : "Offline"}</span>
          </span>
          <button
            type="button"
            className="veh-btn veh-btn--ghost veh-btn--sm"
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
          className="dockview-theme-abyss veh-dockview"
          components={PANEL_COMPONENTS}
          onReady={onDockReady}
        />
      </main>

      {toast && (
        <div className={`veh-toast veh-toast--${toast.kind}`}>{toast.text}</div>
      )}
    </div>
  );
}
