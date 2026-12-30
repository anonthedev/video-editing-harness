import type { AgentName } from "@veh/agents";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  StudioChatAttachment,
  StudioChatMessage,
} from "../../shared/types.js";
import { studioApi } from "../api.js";
import {
  buildAgentRunView,
  formatCompactTokens,
  formatDurationMs,
  type AgentLoopStep,
  type AgentToolStep,
} from "../components/agentTraceView.js";
import {
  AlertIcon,
  BrainIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FilmIcon,
  MessageSquareIcon,
  PaperclipIcon,
  PlusIcon,
  SendIcon,
  SparklesIcon,
  SpinnerIcon,
  StopIcon,
  TrashIcon,
  WrenchIcon,
} from "../components/Icons.js";
import { MarkdownContent } from "../components/MarkdownContent.js";
import { useStudioStore } from "../store.js";

const CUSTOM_ACP_VALUE = "__custom_acp__";

const STARTER_PROMPTS = [
  {
    label: "Clean rough cut",
    prompt:
      "Remove filler words (um/uh), audible breaths, dead air, and retakes, then render a clean rough cut.",
  },
  {
    label: "Isolate voice (BG removal)",
    prompt:
      "Isolate my foreground voice and strip background voices/chatter using enhance_audio (ElevenLabs Voice Isolation), keeping video lossless.",
  },
  {
    label: "Reframe to 9:16",
    prompt:
      "Track my face and reframe the video to 9:16 vertical for Reels/TikTok with smooth framing, then verify with a contact sheet.",
  },
  {
    label: "Kinetic captions",
    prompt:
      "Add bold, modern word-highlighted kinetic captions using HyperFrames, check them, and render.",
  },
];

const EMPTY_PROJECT_PROMPTS = [
  {
    label: "Stitch dropped takes",
    prompt:
      "List all source clips in this project folder, assemble them in order into one unified timeline, then transcribe and remove filler words.",
  },
  {
    label: "Clean voice + rough cut",
    prompt:
      "Assemble my source clips, remove background voices with isolate_voice, and trim dead air and fillers.",
  },
];

function ToolStepRow({ step }: { step: AgentToolStep }) {
  const [expanded, setExpanded] = useState(false);
  const hasDetails = Boolean(step.rawArgs || step.error);

  return (
    <div className={`veh-loop-step veh-loop-step--${step.status}`}>
      <button
        type="button"
        className="veh-loop-step-row"
        disabled={!hasDetails}
        onClick={() => hasDetails && setExpanded((v) => !v)}
      >
        <span className="veh-loop-step-icon">
          {step.status === "running" ? (
            <SpinnerIcon size={12} />
          ) : step.status === "error" ? (
            <AlertIcon size={12} />
          ) : (
            <CheckIcon size={12} />
          )}
        </span>
        <span className="veh-loop-step-label">{step.label}</span>
        {step.argsPreview && (
          <span className="veh-loop-step-args">{step.argsPreview}</span>
        )}
        <span className="veh-loop-step-meta">
          {step.durationMs !== undefined ? formatDurationMs(step.durationMs) : ""}
          {hasDetails && (
            <span className="veh-loop-step-caret">
              {expanded ? (
                <ChevronDownIcon size={11} />
              ) : (
                <ChevronRightIcon size={11} />
              )}
            </span>
          )}
        </span>
      </button>

      {expanded && hasDetails && (
        <div className="veh-loop-step-detail">
          <div className="veh-loop-step-detail-name">{step.rawToolName}</div>
          {step.rawArgs && (
            <pre className="veh-loop-step-detail-pre">{step.rawArgs}</pre>
          )}
          {step.error && (
            <div className="veh-loop-step-detail-err">{step.error}</div>
          )}
        </div>
      )}
    </div>
  );
}

function ThoughtStepBlock({
  text,
  defaultOpen,
}: {
  text: string;
  defaultOpen: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const preview = text.replace(/\s+/g, " ").trim();

  return (
    <div className="veh-thought-card">
      <button
        type="button"
        className="veh-thought-toggle"
        onClick={() => setOpen((v) => !v)}
      >
        <BrainIcon size={12} className="veh-thought-icon" />
        <span className="veh-thought-title">Thinking</span>
        {!open && (
          <span className="veh-thought-preview">
            {preview.length > 72 ? `${preview.slice(0, 69)}…` : preview}
          </span>
        )}
        <span className="veh-loop-step-caret">
          {open ? <ChevronDownIcon size={11} /> : <ChevronRightIcon size={11} />}
        </span>
      </button>
      {open && <div className="veh-thought-body">{text}</div>}
    </div>
  );
}

function LoopStepItem({
  step,
  isRunning,
}: {
  step: AgentLoopStep;
  isRunning: boolean;
}) {
  if (step.type === "tool") {
    return <ToolStepRow step={step} />;
  }
  if (step.type === "thought") {
    return <ThoughtStepBlock text={step.text} defaultOpen={isRunning} />;
  }
  if (step.kind === "warning") {
    return (
      <div className="veh-loop-note veh-loop-note--warning">
        <AlertIcon size={12} />
        <span>{step.text}</span>
      </div>
    );
  }
  if (step.kind === "plan") {
    return (
      <div className="veh-loop-note veh-loop-note--plan">
        <SparklesIcon size={12} />
        <span>{step.text}</span>
      </div>
    );
  }
  return (
    <div className="veh-loop-note">
      <span>{step.text}</span>
    </div>
  );
}

function AssistantActivityBlock({ msg }: { msg: StudioChatMessage }) {
  const isRunning = msg.status === "running";
  const view = useMemo(() => buildAgentRunView(msg), [msg]);
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const [showRaw, setShowRaw] = useState(false);

  const isOpen = userExpanded !== null ? userExpanded : isRunning;

  if (!isRunning && view.steps.length === 0 && view.rawCount === 0) {
    return null;
  }

  const summaryParts: string[] = [];
  if (isRunning) {
    if (view.activeToolLabel) {
      summaryParts.push(view.activeToolLabel);
    } else if (view.isThinking) {
      summaryParts.push("Thinking…");
    } else {
      summaryParts.push("Working…");
    }
  } else {
    if (view.elapsedMs !== null) {
      summaryParts.push(`Worked ${formatDurationMs(view.elapsedMs)}`);
    } else {
      summaryParts.push("Activity");
    }
  }

  if (view.toolCount > 0) {
    summaryParts.push(
      `${view.toolCount} tool${view.toolCount === 1 ? "" : "s"}`,
    );
  }
  if (view.thoughtCount > 0) {
    summaryParts.push(
      `${view.thoughtCount} thought${view.thoughtCount === 1 ? "" : "s"}`,
    );
  }

  return (
    <div className={`veh-activity ${isRunning ? "veh-activity--running" : ""}`}>
      <button
        type="button"
        className="veh-activity-header"
        onClick={() => setUserExpanded(!isOpen)}
      >
        <span className="veh-activity-status-icon">
          {isRunning ? (
            <SpinnerIcon size={12} />
          ) : view.toolCount > 0 ? (
            <WrenchIcon size={12} />
          ) : (
            <BrainIcon size={12} />
          )}
        </span>
        <span className="veh-activity-summary">
          {summaryParts.join(" · ")}
        </span>
        <span className="veh-activity-chevron">
          {isOpen ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
        </span>
      </button>

      {isOpen && (
        <div className="veh-activity-body">
          {view.steps.length > 0 ? (
            <div className="veh-loop-timeline">
              {view.steps.map((step) => (
                <LoopStepItem key={step.id} step={step} isRunning={isRunning} />
              ))}
            </div>
          ) : isRunning ? (
            <div className="veh-loop-thinking-live">
              <span className="veh-pulse-dot" />
              <span>Analyzing request and planning edits…</span>
            </div>
          ) : null}

          {view.rawCount > 0 && (
            <div className="veh-raw-toggle-wrap">
              <button
                type="button"
                className="veh-raw-toggle"
                onClick={() => setShowRaw((v) => !v)}
              >
                {showRaw
                  ? "Hide raw events"
                  : `Inspect raw events (${view.rawCount})`}
              </button>
              {showRaw && (
                <div className="veh-raw-log">
                  {msg.traces.map((tr, i) => (
                    <div key={`${msg.id}-raw-${i}`} className="veh-raw-log-row">
                      <span className="veh-raw-log-kind">{tr.kind}</span>
                      <span>{tr.summary}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function AgentChatPanel() {
  const state = useStudioStore((s) => s.state);
  const branchBaseVersionId = useStudioStore((s) => s.branchBaseVersionId);
  const setBranchBaseVersionId = useStudioStore((s) => s.setBranchBaseVersionId);
  const applyServerState = useStudioStore((s) => s.applyServerState);
  const selectThread = useStudioStore((s) => s.selectThread);
  const setToast = useStudioStore((s) => s.setToast);
  const chatPromptRequest = useStudioStore((s) => s.chatPromptRequest);

  const [selectedOption, setSelectedOption] = useState<string>(
    state?.defaultAgent ?? "codex",
  );
  const [agentMenuOpen, setAgentMenuOpen] = useState(false);
  const [threadMenuOpen, setThreadMenuOpen] = useState(false);
  const [showUnavailableAgents, setShowUnavailableAgents] = useState(false);
  const [customAcpCommand, setCustomAcpCommand] = useState("");
  const [model, setModel] = useState(state?.defaultModel ?? "");
  const [showModelInput, setShowModelInput] = useState(Boolean(state?.defaultModel));
  const [prompt, setPrompt] = useState("");
  const [pendingAttachments, setPendingAttachments] = useState<
    StudioChatAttachment[]
  >([]);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [dragOverComposer, setDragOverComposer] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const listEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const threadPickerRef = useRef<HTMLDivElement | null>(null);
  const attachInputRef = useRef<HTMLInputElement | null>(null);
  const initializedDefaultsRef = useRef(false);

  useEffect(() => {
    if (!agentMenuOpen && !threadMenuOpen) {
      return;
    }
    const onPointerDown = (e: MouseEvent) => {
      if (
        agentMenuOpen &&
        pickerRef.current &&
        !pickerRef.current.contains(e.target as Node)
      ) {
        setAgentMenuOpen(false);
      }
      if (
        threadMenuOpen &&
        threadPickerRef.current &&
        !threadPickerRef.current.contains(e.target as Node)
      ) {
        setThreadMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setAgentMenuOpen(false);
        setThreadMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [agentMenuOpen, threadMenuOpen]);

  useEffect(() => {
    if (state && !initializedDefaultsRef.current) {
      initializedDefaultsRef.current = true;
      const defaultEntry = state.agents.find(
        (a) => a.name === state.defaultAgent,
      );
      if (defaultEntry?.available) {
        setSelectedOption(defaultEntry.name);
      } else {
        const firstReady = state.agents.find((a) => a.available);
        setSelectedOption(firstReady?.name ?? state.defaultAgent);
      }
      if (state.defaultModel) {
        setModel(state.defaultModel);
        setShowModelInput(true);
      }
    }
  }, [state]);

  // Accept prompt handoffs from other panels.
  useEffect(() => {
    if (!chatPromptRequest) {
      return;
    }
    setPrompt(chatPromptRequest.text);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
  }, [chatPromptRequest]);

  // Auto-grow composer textarea.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) {
      return;
    }
    el.style.height = "auto";
    el.style.height = `${Math.min(160, Math.max(40, el.scrollHeight))}px`;
  }, [prompt]);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [
    state?.activeThreadId,
    state?.chatMessages.length,
    state?.chatMessages.at(-1)?.traces.length,
    state?.chatMessages.at(-1)?.status,
  ]);

  if (!state) {
    return (
      <div className="veh-panel">
        <div className="veh-empty">Loading agent chat…</div>
      </div>
    );
  }

  const activeThread =
    state.threads.find((t) => t.id === state.activeThreadId) ?? state.threads[0];

  const isCustomAcp = selectedOption === CUSTOM_ACP_VALUE;
  const trimmedCustom = customAcpCommand.trim();
  const effectiveAgent: AgentName = isCustomAcp
    ? ((trimmedCustom.toLowerCase().startsWith("acp:")
        ? trimmedCustom
        : `acp:${trimmedCustom}`) as AgentName)
    : (selectedOption as AgentName);

  const selectedMeta = isCustomAcp
    ? null
    : (state.agents.find((a) => a.name === selectedOption) ?? null);
  const activeAgentLabel = isCustomAcp
    ? trimmedCustom
      ? `ACP (${trimmedCustom})`
      : "custom ACP agent"
    : (selectedMeta?.displayName ?? selectedOption);

  const readyAgents = state.agents.filter((a) => a.available);
  const missingAgents = state.agents.filter((a) => !a.available);

  const isAgentRunning = sending || state.activeJob?.kind === "agent_chat";
  const isOtherJobRunning =
    Boolean(state.activeJob) && state.activeJob?.kind !== "agent_chat";

  const agentDisplayNameFor = (name?: AgentName): string => {
    if (!name) return "Agent";
    const found = state.agents.find((a) => a.name === name);
    return found?.displayName ?? name;
  };

  const handleAttachFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setPanelError(null);
    setUploadingFiles(true);
    try {
      const res = await studioApi.uploadMediaFiles(files, {
        target: "auto",
        threadId: state.activeThreadId,
      });
      applyServerState(res.state);
      setPendingAttachments((prev) => [...prev, ...res.uploaded]);
      setToast({
        kind: "success",
        text: `Attached ${res.uploaded.length} file${res.uploaded.length === 1 ? "" : "s"} to project & message.`,
      });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploadingFiles(false);
    }
  };

  const handleCreateThread = async () => {
    setPanelError(null);
    try {
      const res = await studioApi.createThread({
        agent: effectiveAgent,
        model: model.trim() || undefined,
      });
      applyServerState(res.state);
      setThreadMenuOpen(false);
      setPendingAttachments([]);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteThread = async (threadId: string) => {
    setPanelError(null);
    try {
      const res = await studioApi.deleteThread(threadId);
      applyServerState(res.state);
      setThreadMenuOpen(false);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSend = async (overridePrompt?: string) => {
    const trimmed = (overridePrompt ?? prompt).trim();
    if (!trimmed) {
      return;
    }
    if (isCustomAcp && !trimmedCustom) {
      setPanelError(
        'Enter an ACP command (e.g. `my-agent --acp`) before sending.',
      );
      return;
    }
    setPanelError(null);
    setSending(true);
    const attachmentsToSend = [...pendingAttachments];
    setPrompt("");
    setPendingAttachments([]);
    try {
      const res = await studioApi.sendAgentChat({
        prompt: trimmed,
        agent: effectiveAgent,
        model: model.trim() || undefined,
        threadId: state.activeThreadId,
        baseVersionId: branchBaseVersionId ?? undefined,
        attachments:
          attachmentsToSend.length > 0 ? attachmentsToSend : undefined,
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
      setToast({ kind: "success", text: `Switched preview to ${versionId}.` });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    }
  };

  const activeStarters = state.isEmpty ? EMPTY_PROJECT_PROMPTS : STARTER_PROMPTS;

  return (
    <div
      className="veh-panel veh-chat-panel"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDragOverComposer(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) {
          setDragOverComposer(false);
        }
      }}
      onDrop={(e) => {
        if (e.dataTransfer.files?.length) {
          e.preventDefault();
          setDragOverComposer(false);
          void handleAttachFiles(e.dataTransfer.files);
        }
      }}
    >
      <input
        ref={attachInputRef}
        type="file"
        multiple
        accept="video/*,image/*,audio/*"
        style={{ display: "none" }}
        onChange={(e) => {
          if (e.target.files?.length) {
            void handleAttachFiles(e.target.files);
            e.target.value = "";
          }
        }}
      />

      {/* Persistent SQLite Thread Bar */}
      <div className="veh-thread-bar">
        <div className="veh-thread-picker" ref={threadPickerRef}>
          <button
            type="button"
            className="veh-thread-trigger"
            onClick={() => setThreadMenuOpen((v) => !v)}
            title="Switch conversation thread (saved in studio.db)"
          >
            <MessageSquareIcon size={12} style={{ opacity: 0.7, flexShrink: 0 }} />
            <span className="veh-thread-trigger-title">
              {activeThread?.title ?? "Main chat"}
            </span>
            {activeThread?.agentSessionId && (
              <span
                className="veh-thread-session-dot"
                title="Active session resume enabled"
              />
            )}
            <ChevronDownIcon size={11} style={{ opacity: 0.6, flexShrink: 0 }} />
          </button>

          {threadMenuOpen && (
            <div className="veh-thread-menu" role="listbox" aria-label="Chat threads">
              <div className="veh-agent-section">
                Saved Threads ({state.threads.length})
              </div>
              {state.threads.map((thr) => {
                const isActive = thr.id === state.activeThreadId;
                return (
                  <div
                    key={thr.id}
                    className={`veh-thread-option-row ${isActive ? "veh-thread-option-row--active" : ""}`}
                  >
                    <button
                      type="button"
                      className="veh-thread-option-main"
                      onClick={() => {
                        setThreadMenuOpen(false);
                        void selectThread(thr.id);
                      }}
                    >
                      <span className="veh-thread-option-title">{thr.title}</span>
                      <span className="veh-thread-option-meta">
                        {agentDisplayNameFor(thr.agent)} · {thr.messageCount} msg
                      </span>
                    </button>
                    {state.threads.length > 1 && (
                      <button
                        type="button"
                        className="veh-icon-btn veh-icon-btn--danger"
                        title="Delete thread"
                        onClick={() => void handleDeleteThread(thr.id)}
                      >
                        <TrashIcon size={11} />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <button
          type="button"
          className="veh-btn veh-btn--ghost veh-btn--xs"
          disabled={isAgentRunning}
          onClick={() => void handleCreateThread()}
          title="Start a new chat thread"
        >
          <PlusIcon size={11} />
          <span>New</span>
        </button>
      </div>

      {branchBaseVersionId && (
        <div className="veh-chat-branch-bar">
          <span>
            Branching next edit from <code>{branchBaseVersionId}</code>
          </span>
          <button
            type="button"
            className="veh-btn veh-btn--ghost veh-btn--xs"
            onClick={() => setBranchBaseVersionId(null)}
          >
            Clear
          </button>
        </div>
      )}

      <div className="veh-chat-list">
        {panelError && <div className="veh-error-banner">{panelError}</div>}

        {state.chatMessages.length === 0 ? (
          <div className="veh-chat-empty">
            <div className="veh-chat-empty-badge">
              <SparklesIcon size={18} />
            </div>
            <div className="veh-chat-empty-title">
              Edit with {activeAgentLabel}
            </div>
            <p className="veh-chat-empty-sub">
              {state.isEmpty
                ? "Drop or attach source videos right here, then tell the agent how to stitch, clean audio, and style your video."
                : "Describe cuts, voice cleanup, framing, B-roll, or kinetic captions in plain language. Conversation history persists across restarts in studio.db."}
            </p>
            <div className="veh-starter-grid">
              {activeStarters.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  className="veh-starter-chip"
                  disabled={isAgentRunning || isOtherJobRunning}
                  onClick={() => {
                    setPrompt(item.prompt);
                    requestAnimationFrame(() => textareaRef.current?.focus());
                  }}
                >
                  <span className="veh-starter-chip-title">{item.label}</span>
                  <span className="veh-starter-chip-sub">{item.prompt}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          state.chatMessages.map((msg) => {
            if (msg.role === "user") {
              return (
                <div key={msg.id} className="veh-msg-row veh-msg-row--user">
                  <div className="veh-user-bubble">
                    {msg.attachments && msg.attachments.length > 0 && (
                      <div className="veh-msg-attachments">
                        {msg.attachments.map((att) => (
                          <span
                            key={att.relativePath}
                            className="veh-attach-chip veh-attach-chip--sent"
                          >
                            <PaperclipIcon size={10} />
                            <span>{att.fileName}</span>
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="veh-user-bubble-text">{msg.text}</div>
                    {msg.baseVersionId && (
                      <div className="veh-user-bubble-meta">
                        from <code>{msg.baseVersionId}</code>
                      </div>
                    )}
                  </div>
                </div>
              );
            }

            const hasUsage =
              msg.usage &&
              (msg.usage.inputTokens !== undefined ||
                msg.usage.outputTokens !== undefined);

            return (
              <div key={msg.id} className="veh-msg-row veh-msg-row--assistant">
                <div className="veh-assistant-header">
                  <span className="veh-assistant-avatar">
                    <SparklesIcon size={11} />
                  </span>
                  <span className="veh-assistant-name">
                    {agentDisplayNameFor(msg.agent)}
                  </span>
                  {msg.model && (
                    <span className="veh-assistant-model">{msg.model}</span>
                  )}
                  {msg.status === "running" && (
                    <span className="veh-status-dot veh-status-dot--accent">
                      Running
                    </span>
                  )}
                  {msg.status === "stopped" && (
                    <span className="veh-status-dot veh-status-dot--amber">
                      Stopped
                    </span>
                  )}
                  {msg.status === "error" && (
                    <span className="veh-status-dot veh-status-dot--red">
                      Error
                    </span>
                  )}
                </div>

                <AssistantActivityBlock msg={msg} />

                {msg.text && msg.status !== "error" && (
                  <div className="veh-assistant-body">
                    <MarkdownContent content={msg.text} />
                  </div>
                )}

                {msg.status === "error" && msg.text && (
                  <div
                    className="veh-error-banner"
                    style={{ marginTop: 6, marginBottom: 0 }}
                  >
                    {msg.text}
                  </div>
                )}

                {(hasUsage ||
                  (msg.committedVersionIds &&
                    msg.committedVersionIds.length > 0)) && (
                  <div className="veh-assistant-footer">
                    {msg.committedVersionIds &&
                      msg.committedVersionIds.length > 0 && (
                        <div className="veh-committed-chips">
                          {msg.committedVersionIds.map((vid) => (
                            <button
                              key={vid}
                              type="button"
                              className="veh-committed-chip"
                              onClick={() => void handleCheckoutCommitted(vid)}
                            >
                              <FilmIcon size={11} />
                              <span>Preview {vid}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    {hasUsage && msg.usage && (
                      <span className="veh-usage-pill">
                        {formatCompactTokens(msg.usage.inputTokens ?? 0)} in ·{" "}
                        {formatCompactTokens(msg.usage.outputTokens ?? 0)} out
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
        <div ref={listEndRef} />
      </div>

      <div className="veh-composer-wrap">
        <div
          className={`veh-composer-box ${dragOverComposer ? "veh-composer-box--drop" : ""}`}
        >
          {pendingAttachments.length > 0 && (
            <div className="veh-composer-attachments">
              {pendingAttachments.map((att, idx) => (
                <span key={`${att.relativePath}-${idx}`} className="veh-attach-chip">
                  <PaperclipIcon size={10} />
                  <span>{att.fileName}</span>
                  <button
                    type="button"
                    className="veh-pill-close"
                    onClick={() =>
                      setPendingAttachments((prev) =>
                        prev.filter((_, i) => i !== idx),
                      )
                    }
                    title="Detach from message"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}

          <textarea
            ref={textareaRef}
            className="veh-composer-input"
            rows={1}
            placeholder={
              dragOverComposer
                ? "Drop videos, images, or audio to attach…"
                : state.isEmpty
                  ? `Attach source videos or ask ${activeAgentLabel} to start…`
                  : `Ask ${activeAgentLabel} to edit this video…`
            }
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

          {isCustomAcp && (
            <div className="veh-composer-extra">
              <input
                className="veh-input veh-input--compact"
                style={{ width: "100%" }}
                placeholder="ACP command (e.g. my-agent --acp)"
                value={customAcpCommand}
                disabled={isAgentRunning}
                onChange={(e) => setCustomAcpCommand(e.target.value)}
              />
            </div>
          )}

          {showModelInput && (
            <div className="veh-composer-extra">
              <input
                className="veh-input veh-input--compact"
                style={{ width: "100%" }}
                placeholder="Model override (leave blank for agent default)"
                value={model}
                disabled={isAgentRunning}
                onChange={(e) => setModel(e.target.value)}
              />
            </div>
          )}

          <div className="veh-composer-footer">
            <div className="veh-composer-controls">
              <button
                type="button"
                className="veh-icon-btn"
                disabled={isAgentRunning || uploadingFiles}
                onClick={() => attachInputRef.current?.click()}
                title="Attach video, image, or audio files"
              >
                {uploadingFiles ? (
                  <SpinnerIcon size={12} />
                ) : (
                  <PaperclipIcon size={13} />
                )}
              </button>

              <div className="veh-agent-picker" ref={pickerRef}>
                <button
                  type="button"
                  className="veh-agent-trigger"
                  aria-label="Coding Agent"
                  aria-haspopup="listbox"
                  aria-expanded={agentMenuOpen}
                  disabled={isAgentRunning}
                  onClick={() => setAgentMenuOpen((v) => !v)}
                >
                  <span
                    className={`veh-agent-dot ${selectedMeta?.available || isCustomAcp ? "veh-agent-dot--ready" : ""}`}
                  />
                  <span className="veh-agent-trigger-label">
                    {isCustomAcp
                      ? trimmedCustom
                        ? `ACP: ${trimmedCustom}`
                        : "Custom ACP"
                      : (selectedMeta?.displayName ?? selectedOption)}
                  </span>
                  <ChevronDownIcon
                    size={11}
                    style={{ opacity: 0.65, flexShrink: 0 }}
                  />
                </button>

                {agentMenuOpen && (
                  <div
                    className="veh-agent-menu"
                    role="listbox"
                    aria-label="Choose coding agent"
                  >
                    {readyAgents.length > 0 && (
                      <>
                        <div className="veh-agent-section">
                          Installed ({readyAgents.length})
                        </div>
                        {readyAgents.map((a) => {
                          const isSelected = selectedOption === a.name;
                          return (
                            <button
                              key={a.name}
                              type="button"
                              role="option"
                              aria-selected={isSelected}
                              className={`veh-agent-option ${isSelected ? "veh-agent-option--active" : ""}`}
                              onClick={() => {
                                setSelectedOption(a.name);
                                setAgentMenuOpen(false);
                              }}
                            >
                              <span className="veh-agent-dot veh-agent-dot--ready" />
                              <span className="veh-agent-option-name">
                                {a.displayName}
                              </span>
                              <span className="veh-agent-option-badge">
                                {a.transport}
                              </span>
                              {isSelected && <CheckIcon size={12} />}
                            </button>
                          );
                        })}
                      </>
                    )}

                    {missingAgents.length > 0 && (
                      <>
                        <div className="veh-agent-divider" />
                        <button
                          type="button"
                          className="veh-agent-section-toggle"
                          onClick={() => setShowUnavailableAgents((v) => !v)}
                        >
                          <span>Not on PATH ({missingAgents.length})</span>
                          {showUnavailableAgents ? (
                            <ChevronDownIcon size={11} />
                          ) : (
                            <ChevronRightIcon size={11} />
                          )}
                        </button>
                        {showUnavailableAgents &&
                          missingAgents.map((a) => {
                            const isSelected = selectedOption === a.name;
                            return (
                              <button
                                key={a.name}
                                type="button"
                                role="option"
                                aria-selected={isSelected}
                                className={`veh-agent-option veh-agent-option--missing ${isSelected ? "veh-agent-option--active" : ""}`}
                                onClick={() => {
                                  setSelectedOption(a.name);
                                  setAgentMenuOpen(false);
                                }}
                              >
                                <span className="veh-agent-dot" />
                                <span className="veh-agent-option-name">
                                  {a.displayName}
                                </span>
                                <span className="veh-agent-option-badge">
                                  {a.binary}
                                </span>
                              </button>
                            );
                          })}
                      </>
                    )}

                    <div className="veh-agent-divider" />
                    <button
                      type="button"
                      role="option"
                      aria-selected={isCustomAcp}
                      className={`veh-agent-option ${isCustomAcp ? "veh-agent-option--active" : ""}`}
                      onClick={() => {
                        setSelectedOption(CUSTOM_ACP_VALUE);
                        setAgentMenuOpen(false);
                      }}
                    >
                      <WrenchIcon size={12} style={{ opacity: 0.7 }} />
                      <span className="veh-agent-option-name">
                        Custom ACP command…
                      </span>
                      {isCustomAcp && <CheckIcon size={12} />}
                    </button>
                  </div>
                )}
              </div>

              <button
                type="button"
                className={`veh-composer-pill-btn ${showModelInput || model.trim() ? "veh-composer-pill-btn--active" : ""}`}
                disabled={isAgentRunning}
                onClick={() => setShowModelInput((v) => !v)}
                title="Override model for this agent"
              >
                {model.trim() ? model.trim() : "Model"}
              </button>
            </div>

            <div className="veh-composer-actions">
              <span className="veh-composer-hint">⌘↵</span>
              {isAgentRunning ? (
                <button
                  type="button"
                  className="veh-send-btn veh-send-btn--stop"
                  onClick={() => void handleStop()}
                  title="Stop agent run"
                >
                  <StopIcon size={12} />
                </button>
              ) : (
                <button
                  type="button"
                  className="veh-send-btn"
                  disabled={
                    isOtherJobRunning ||
                    !prompt.trim() ||
                    (isCustomAcp && !trimmedCustom)
                  }
                  onClick={() => void handleSend()}
                  title="Send prompt"
                >
                  <SendIcon size={13} />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
