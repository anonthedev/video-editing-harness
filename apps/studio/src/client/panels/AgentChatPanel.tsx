import { Button } from "@hyperframes/studio/ui";
import type { AgentName } from "@veh/agents";
import { useEffect, useRef, useState } from "react";
import { studioApi } from "../api.js";
import { useStudioStore } from "../store.js";

export function AgentChatPanel() {
  const state = useStudioStore((s) => s.state);
  const branchBaseVersionId = useStudioStore((s) => s.branchBaseVersionId);
  const setBranchBaseVersionId = useStudioStore((s) => s.setBranchBaseVersionId);
  const applyServerState = useStudioStore((s) => s.applyServerState);
  const setToast = useStudioStore((s) => s.setToast);

  const [agent, setAgent] = useState<AgentName>(
    state?.defaultAgent ?? "codex",
  );
  const [model, setModel] = useState(state?.defaultModel ?? "");
  const [prompt, setPrompt] = useState("");
  const [panelError, setPanelError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const listEndRef = useRef<HTMLDivElement | null>(null);
  const initializedDefaultsRef = useRef(false);

  useEffect(() => {
    if (state && !initializedDefaultsRef.current) {
      initializedDefaultsRef.current = true;
      setAgent(state.defaultAgent);
      setModel(state.defaultModel ?? "");
    }
  }, [state]);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [state?.chatMessages.length, state?.chatMessages.at(-1)?.traces.length]);

  if (!state) {
    return (
      <div className="veh-panel">
        <div className="veh-empty">Loading agent chat…</div>
      </div>
    );
  }

  const isAgentRunning =
    sending || state.activeJob?.kind === "agent_chat";
  const isOtherJobRunning =
    Boolean(state.activeJob) && state.activeJob?.kind !== "agent_chat";

  const handleSend = async () => {
    const trimmed = prompt.trim();
    if (!trimmed) {
      return;
    }
    setPanelError(null);
    setSending(true);
    setPrompt("");
    try {
      const res = await studioApi.sendAgentChat({
        prompt: trimmed,
        agent,
        model: model.trim() || undefined,
        baseVersionId: branchBaseVersionId ?? undefined,
      });
      applyServerState(res.state);
      if ((res.message.committedVersionIds?.length ?? 0) > 0) {
        setBranchBaseVersionId(null);
      }
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  const handleStop = async () => {
    try {
      await studioApi.stopAgentChat();
      setToast({ kind: "info", text: "Stopping agent run…" });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCheckoutCommitted = async (versionId: string) => {
    try {
      const res = await studioApi.checkoutVersion(versionId);
      applyServerState(res.state, { preferCommitted: true });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="veh-panel">
      <div className="veh-panel-toolbar">
        <select
          className="veh-select"
          aria-label="Agent CLI"
          value={agent}
          disabled={isAgentRunning}
          onChange={(e) => setAgent(e.target.value as AgentName)}
        >
          {state.agents.map((a) => (
            <option key={a.name} value={a.name}>
              {a.name} {a.available ? "(ready)" : "(not on PATH)"}
            </option>
          ))}
        </select>

        <input
          className="veh-input"
          style={{ flex: 1, minWidth: 110 }}
          placeholder="Model (optional)"
          value={model}
          disabled={isAgentRunning}
          onChange={(e) => setModel(e.target.value)}
        />
      </div>

      {branchBaseVersionId && (
        <div style={{ padding: "8px 10px 0" }}>
          <div className="veh-info-banner" style={{ marginBottom: 0 }}>
            <span>
              Branching from <code>{branchBaseVersionId}</code>
            </span>
            <button
              type="button"
              className="veh-btn veh-btn--sm"
              onClick={() => setBranchBaseVersionId(null)}
            >
              Clear
            </button>
          </div>
        </div>
      )}

      <div className="veh-chat-list">
        {panelError && <div className="veh-error-banner">{panelError}</div>}

        {state.chatMessages.length === 0 ? (
          <div className="veh-empty">
            <strong>Agent Chat</strong>
            <span>
              Ask <code>{agent}</code> to cut fillers and retakes, reframe to
              9:16, source B-roll, or author HyperFrames captions and overlays.
            </span>
          </div>
        ) : (
          state.chatMessages.map((msg) => (
            <div
              key={msg.id}
              className={`veh-chat-msg ${msg.role === "user" ? "veh-chat-msg--user" : ""}`}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  marginBottom: 4,
                  fontSize: 11,
                }}
              >
                <strong>
                  {msg.role === "user" ? "You" : (msg.agent ?? "agent")}
                </strong>
                {msg.baseVersionId && (
                  <span className="veh-pill">base {msg.baseVersionId}</span>
                )}
                {msg.status === "running" && (
                  <span className="veh-pill veh-pill--accent">Running</span>
                )}
                {msg.status === "stopped" && (
                  <span className="veh-pill veh-pill--amber">Stopped</span>
                )}
                {msg.status === "error" && (
                  <span className="veh-pill veh-pill--red">Error</span>
                )}
              </div>

              {msg.text && (
                <div style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                  {msg.text}
                </div>
              )}

              {msg.committedVersionIds && msg.committedVersionIds.length > 0 && (
                <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap" }}>
                  {msg.committedVersionIds.map((vid) => (
                    <button
                      key={vid}
                      type="button"
                      className="veh-btn veh-btn--sm veh-btn--active"
                      onClick={() => void handleCheckoutCommitted(vid)}
                    >
                      Committed {vid}
                    </button>
                  ))}
                </div>
              )}

              {msg.traces.length > 0 && (
                <div className="veh-trace-list">
                  {msg.traces.map((tr, i) => (
                    <div key={`${msg.id}-t-${i}`} className="veh-trace-row">
                      [{tr.kind}] {tr.summary}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))
        )}
        <div ref={listEndRef} />
      </div>

      <div className="veh-chat-composer">
        <textarea
          className="veh-textarea"
          placeholder={`Ask ${agent} to edit this video… (Ctrl+Enter to send)`}
          value={prompt}
          disabled={isAgentRunning || isOtherJobRunning}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              void handleSend();
            }
          }}
        />
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
          {isAgentRunning ? (
            <Button
              size="sm"
              variant="danger"
              onClick={() => void handleStop()}
            >
              Stop
            </Button>
          ) : (
            <Button
              size="sm"
              variant="primary"
              disabled={!prompt.trim() || isOtherJobRunning}
              onClick={() => void handleSend()}
            >
              Send
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
