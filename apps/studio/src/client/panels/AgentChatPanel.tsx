import type { AgentName } from "@shilp/agents";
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
  ColumnsIcon,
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
    meta: "Fillers, breaths & pauses",
    prompt:
      "Remove filler words (um/uh), audible breaths, dead air, and retakes, then render a clean rough cut.",
  },
  {
    label: "Isolate voice",
    meta: "Uses ElevenLabs",
    prompt:
      "Isolate my foreground voice and strip background voices/chatter using enhance_audio (ElevenLabs Voice Isolation), keeping video lossless.",
  },
  {
    label: "Reframe to 9:16",
    meta: "Face tracking",
    prompt:
      "Track my face and reframe the video to 9:16 vertical for Reels/TikTok with smooth framing, then verify with a contact sheet.",
  },
  {
    label: "Kinetic captions",
    meta: "Motion overlay",
    prompt:
      "Add bold, modern word-highlighted kinetic captions using HyperFrames, check them, and render.",
  },
];

const EMPTY_PROJECT_PROMPTS = [
  {
    label: "Stitch dropped takes",
    meta: "Assemble + rough cut",
    prompt:
      "List all source clips in this project folder, assemble them in order into one unified timeline, then transcribe and remove filler words.",
  },
  {
    label: "Clean voice + rough cut",
    meta: "Assemble + audio",
    prompt:
      "Assemble my source clips, remove background voices with isolate_voice, and trim dead air and fillers.",
  },
];

function ToolStepRow({ step }: { step: AgentToolStep }) {
  const [expanded, setExpanded] = useState(false);
  const hasDetails = Boolean(step.rawArgs || step.error);

  return (
    <div className={`shilp-loop-step shilp-loop-step--${step.status}`}>
      <button
        type="button"
        className="shilp-loop-step-row"
        disabled={!hasDetails}
        onClick={() => hasDetails && setExpanded((v) => !v)}
      >
        <span className="shilp-loop-step-icon">
          {step.status === "running" ? (
            <SpinnerIcon size={11} />
          ) : step.status === "error" ? (
            <AlertIcon size={11} />
          ) : (
            <CheckIcon size={11} />
          )}
        </span>
        <span className="shilp-loop-step-label">{step.label}</span>
        {step.argsPreview && (
          <span className="shilp-loop-step-args">{step.argsPreview}</span>
        )}
        <span className="shilp-loop-step-meta">
          {step.durationMs !== undefined ? formatDurationMs(step.durationMs) : ""}
          {hasDetails && (
            <span className="shilp-loop-step-caret">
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
        <div className="shilp-loop-step-detail">
          <div className="shilp-loop-step-detail-name">{step.rawToolName}</div>
          {step.rawArgs && (
            <pre className="shilp-loop-step-detail-pre">{step.rawArgs}</pre>
          )}
          {step.error && (
            <div className="shilp-loop-step-detail-err">{step.error}</div>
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
    <div className="shilp-thought-card">
      <button
        type="button"
        className="shilp-thought-toggle"
        onClick={() => setOpen((v) => !v)}
      >
        <BrainIcon size={11} className="shilp-muted" />
        <span className="shilp-thought-title">Thinking</span>
        {!open && (
          <span className="shilp-thought-preview">
            {preview.length > 64 ? `${preview.slice(0, 61)}…` : preview}
          </span>
        )}
        <span className="shilp-loop-step-caret">
          {open ? <ChevronDownIcon size={11} /> : <ChevronRightIcon size={11} />}
        </span>
      </button>
      {open && <div className="shilp-thought-body">{text}</div>}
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
      <div className="shilp-loop-note shilp-loop-note--warning">
        <AlertIcon size={11} />
        <span>{step.text}</span>
      </div>
    );
  }
  if (step.kind === "plan") {
    return (
      <div className="shilp-loop-note">
        <SparklesIcon size={11} />
        <span>{step.text}</span>
      </div>
    );
  }
  return (
    <div className="shilp-loop-note">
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
  } else if (view.elapsedMs !== null) {
    summaryParts.push(`Worked ${formatDurationMs(view.elapsedMs)}`);
  } else {
    summaryParts.push("Activity");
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
    <div className={`shilp-activity ${isRunning ? "shilp-activity--running" : ""}`}>
      <button
        type="button"
        className="shilp-activity-header"
        onClick={() => setUserExpanded(!isOpen)}
      >
        <span className="shilp-activity-status-icon">
          {isRunning ? (
            <SpinnerIcon size={11} />
          ) : view.toolCount > 0 ? (
            <WrenchIcon size={11} />
          ) : (
            <BrainIcon size={11} />
          )}
        </span>
        <span className="shilp-activity-summary">
          {summaryParts.join(" · ")}
        </span>
        <span className="shilp-activity-chevron">
          {isOpen ? <ChevronDownIcon size={11} /> : <ChevronRightIcon size={11} />}
        </span>
      </button>

      {isOpen && (
        <div className="shilp-activity-body">
          {view.steps.length > 0 ? (
            <div className="shilp-loop-timeline">
              {view.steps.map((step) => (
                <LoopStepItem key={step.id} step={step} isRunning={isRunning} />
              ))}
            </div>
          ) : isRunning ? (
            <div className="shilp-loop-thinking-live">
              <SpinnerIcon size={11} />
              <span>Planning edits…</span>
            </div>
          ) : null}

          {view.rawCount > 0 && (
            <div className="shilp-raw-toggle-wrap">
              <button
                type="button"
                className="shilp-raw-toggle"
                onClick={() => setShowRaw((v) => !v)}
              >
                {showRaw
                  ? "Hide raw events"
                  : `Raw events (${view.rawCount})`}
              </button>
              {showRaw && (
                <div className="shilp-raw-log">
                  {msg.traces.map((tr, i) => (
                    <div key={`${msg.id}-raw-${i}`} className="shilp-raw-log-row">
                      <span className="shilp-raw-log-kind">{tr.kind}</span>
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
  const consumeChatPrompt = useStudioStore((s) => s.consumeChatPrompt);
  const requestCheckoutVersion = useStudioStore((s) => s.requestCheckoutVersion);
  const openCompare = useStudioStore((s) => s.openCompare);

  const [selectedOption, setSelectedOption] = useState<string>(
    state?.defaultAgent ?? "codex",
  );
  const [agentMenuOpen, setAgentMenuOpen] = useState(false);
  const [threadMenuOpen, setThreadMenuOpen] = useState(false);
  const [confirmDeleteThreadId, setConfirmDeleteThreadId] = useState<string | null>(
    null,
  );
  const [showUnavailableAgents, setShowUnavailableAgents] = useState(false);
  const [customAcpCommand, setCustomAcpCommand] = useState("");
  const [model, setModel] = useState(state?.defaultModel ?? "");
  const [showModelInput, setShowModelInput] = useState(
    Boolean(state?.defaultModel),
  );
  const [prompt, setPrompt] = useState("");
  const [pendingAttachments, setPendingAttachments] = useState<
    StudioChatAttachment[]
  >([]);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [dragOverComposer, setDragOverComposer] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [creatingThread, setCreatingThread] = useState(false);
  const [deletingThreadId, setDeletingThreadId] = useState<string | null>(null);
  const [showJumpLatest, setShowJumpLatest] = useState(false);

  const scrollListRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const threadPickerRef = useRef<HTMLDivElement | null>(null);
  const attachInputRef = useRef<HTMLInputElement | null>(null);
  const initializedDefaultsRef = useRef(false);
  const nearBottomRef = useRef(true);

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
        setConfirmDeleteThreadId(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setAgentMenuOpen(false);
        setThreadMenuOpen(false);
        setConfirmDeleteThreadId(null);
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

  // Consume prompt handoffs exactly once and focus composer.
  useEffect(() => {
    if (!chatPromptRequest) {
      return;
    }
    const incoming = chatPromptRequest.text;
    consumeChatPrompt();
    setPrompt((prev) => (prev.trim() ? `${prev.trim()}\n\n${incoming}` : incoming));
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
  }, [chatPromptRequest, consumeChatPrompt]);

  // Auto-grow composer textarea cleanly.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(150, Math.max(40, el.scrollHeight))}px`;
  }, [prompt]);

  // Follow new messages ONLY when user is within 48px of bottom (never fight manual scroll).
  const msgCount = state?.chatMessages.length ?? 0;
  const lastTraceCount = state?.chatMessages.at(-1)?.traces.length ?? 0;
  const lastStatus = state?.chatMessages.at(-1)?.status;

  useEffect(() => {
    const el = scrollListRef.current;
    if (!el) return;
    if (nearBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      setShowJumpLatest(false);
    } else if (msgCount > 0) {
      setShowJumpLatest(true);
    }
  }, [state?.activeThreadId, msgCount, lastTraceCount, lastStatus]);

  if (!state) {
    return (
      <div className="shilp-panel">
        <div className="shilp-empty">Loading agent…</div>
      </div>
    );
  }

  const activeThread =
    state.threads.find((t) => t.id === state.activeThreadId) ?? state.threads[0];
  const headId = state.activeVersion?.id ?? null;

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
      : "custom ACP"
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
        text: `Imported & attached ${res.uploaded.length} file${res.uploaded.length === 1 ? "" : "s"}.`,
      });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploadingFiles(false);
    }
  };

  const handleCreateThread = async () => {
    if (creatingThread || isAgentRunning) return;
    setPanelError(null);
    setCreatingThread(true);
    try {
      const res = await studioApi.createThread({
        agent: effectiveAgent,
        model: model.trim() || undefined,
      });
      applyServerState(res.state);
      setThreadMenuOpen(false);
      setConfirmDeleteThreadId(null);
      setPendingAttachments([]);
      setShowJumpLatest(false);
      nearBottomRef.current = true;
      requestAnimationFrame(() => textareaRef.current?.focus());
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingThread(false);
    }
  };

  const handleDeleteThread = async (threadId: string) => {
    if (deletingThreadId) return;
    setPanelError(null);
    setDeletingThreadId(threadId);
    try {
      const res = await studioApi.deleteThread(threadId);
      applyServerState(res.state);
      setConfirmDeleteThreadId(null);
      setThreadMenuOpen(false);
      setShowJumpLatest(false);
      nearBottomRef.current = true;
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingThreadId(null);
    }
  };

  const handleSend = async (overridePrompt?: string) => {
    if (isAgentRunning || isOtherJobRunning || uploadingFiles) {
      return;
    }
    const trimmed = (overridePrompt ?? prompt).trim();
    if (!trimmed) return;
    if (isCustomAcp && !trimmedCustom) {
      setPanelError(
        "Enter an ACP command (e.g. `my-agent --acp`) before sending.",
      );
      return;
    }
    setPanelError(null);
    setSending(true);
    const prevPrompt = prompt;
    const attachmentsToSend = [...pendingAttachments];
    setPrompt("");
    setPendingAttachments([]);
    nearBottomRef.current = true;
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
      // Restore draft on failure so the user can retry without retyping.
      setPrompt((cur) => (cur.trim() ? cur : prevPrompt));
      setPendingAttachments((cur) =>
        cur.length > 0 ? cur : attachmentsToSend,
      );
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

  const activeStarters = state.isEmpty ? EMPTY_PROJECT_PROMPTS : STARTER_PROMPTS;
  const canSend =
    !isAgentRunning &&
    !isOtherJobRunning &&
    !uploadingFiles &&
    Boolean(prompt.trim()) &&
    (!isCustomAcp || Boolean(trimmedCustom));

  return (
    <div
      className="shilp-panel shilp-chat-panel"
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

      {/* 36px Thread Header */}
      <div className="shilp-drawer-header">
        <div className="shilp-popover-anchor" ref={threadPickerRef} style={{ minWidth: 0, flex: 1 }}>
          <button
            type="button"
            className="shilp-thread-trigger"
            aria-haspopup="listbox"
            aria-expanded={threadMenuOpen}
            onClick={() => setThreadMenuOpen((v) => !v)}
            title="Switch chat thread"
          >
            <MessageSquareIcon size={12} className="shilp-muted" style={{ flexShrink: 0 }} />
            <span className="shilp-thread-trigger-title">
              {activeThread?.title ?? "Main chat"}
            </span>
            {activeThread?.agentSessionId && (
              <span
                className="shilp-session-dot"
                title="Resumable agent session"
              />
            )}
            <ChevronDownIcon size={11} className="shilp-trigger-caret" />
          </button>

          {threadMenuOpen && (
            <div className="shilp-menu shilp-thread-menu" role="listbox" aria-label="Chat threads">
              <div className="shilp-menu-section">
                Threads ({state.threads.length})
              </div>
              {state.threads.map((thr) => {
                const isActive = thr.id === state.activeThreadId;
                const confirming = confirmDeleteThreadId === thr.id;
                return (
                  <div
                    key={thr.id}
                    className={`shilp-thread-option-row ${isActive ? "shilp-thread-option-row--active" : ""}`}
                  >
                    <button
                      type="button"
                      className="shilp-thread-option-main"
                      onClick={() => {
                        setThreadMenuOpen(false);
                        setConfirmDeleteThreadId(null);
                        setShowJumpLatest(false);
                        nearBottomRef.current = true;
                        void selectThread(thr.id);
                      }}
                    >
                      <span className="shilp-thread-option-title">
                        {thr.title}
                      </span>
                      <span className="shilp-thread-option-meta">
                        {agentDisplayNameFor(thr.agent)} · {thr.messageCount}
                      </span>
                    </button>
                    {state.threads.length > 1 &&
                      (confirming ? (
                        <button
                          type="button"
                          className="shilp-btn shilp-btn--danger shilp-btn--xs"
                          disabled={deletingThreadId === thr.id}
                          onClick={() => void handleDeleteThread(thr.id)}
                        >
                          Delete
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="shilp-icon-btn shilp-icon-btn--danger"
                          title="Delete thread"
                          aria-label={`Delete thread ${thr.title}`}
                          onClick={() => setConfirmDeleteThreadId(thr.id)}
                        >
                          <TrashIcon size={11} />
                        </button>
                      ))}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <button
          type="button"
          className="shilp-icon-btn"
          disabled={isAgentRunning || creatingThread}
          onClick={() => void handleCreateThread()}
          title="New chat thread"
          aria-label="New chat thread"
        >
          <PlusIcon size={14} />
        </button>
      </div>

      {/* Message Stream */}
      <div
        ref={scrollListRef}
        className="shilp-chat-list"
        onScroll={(e) => {
          const el = e.currentTarget;
          const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
          const isNear = distFromBottom <= 48;
          nearBottomRef.current = isNear;
          if (isNear && showJumpLatest) {
            setShowJumpLatest(false);
          }
        }}
      >
        {state.chatMessages.length === 0 ? (
          <div className="shilp-chat-empty">
            <div className="shilp-chat-empty-heading">
              Ask {activeAgentLabel} to edit
            </div>
            <p className="shilp-chat-empty-sub">
              {state.isEmpty
                ? "Attach source footage or describe how to assemble your timeline."
                : "Describe cuts, voice cleanup, framing, B-roll, or captions."}
            </p>
            <div className="shilp-starter-list">
              <div className="shilp-section-label">Examples</div>
              {activeStarters.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  className="shilp-starter-row"
                  disabled={isAgentRunning || isOtherJobRunning}
                  onClick={() => {
                    setPrompt(item.prompt);
                    requestAnimationFrame(() => textareaRef.current?.focus());
                  }}
                >
                  <span className="shilp-starter-row-label">{item.label}</span>
                  <span className="shilp-starter-row-meta">{item.meta}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          state.chatMessages.map((msg) => {
            if (msg.role === "user") {
              return (
                <div key={msg.id} className="shilp-msg-row shilp-msg-row--user">
                  <div className="shilp-user-bubble">
                    {msg.attachments && msg.attachments.length > 0 && (
                      <div className="shilp-msg-attachments">
                        {msg.attachments.map((att) => (
                          <span
                            key={att.relativePath}
                            className="shilp-attach-chip"
                          >
                            <PaperclipIcon size={10} />
                            <span>{att.fileName}</span>
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="shilp-user-bubble-text">{msg.text}</div>
                    {msg.baseVersionId && (
                      <div className="shilp-user-bubble-meta shilp-mono">
                        from {msg.baseVersionId}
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
              <div key={msg.id} className="shilp-msg-row shilp-msg-row--assistant">
                <div className="shilp-assistant-header">
                  <span className="shilp-assistant-name">
                    {agentDisplayNameFor(msg.agent)}
                  </span>
                  {msg.model && (
                    <span className="shilp-assistant-model shilp-mono">
                      {msg.model}
                    </span>
                  )}
                  {msg.status === "running" && (
                    <span className="shilp-status-tag shilp-status-tag--running">
                      Running
                    </span>
                  )}
                  {msg.status === "stopped" && (
                    <span className="shilp-status-tag shilp-status-tag--mark">
                      Stopped
                    </span>
                  )}
                  {msg.status === "error" && (
                    <span className="shilp-status-tag shilp-status-tag--danger">
                      Error
                    </span>
                  )}
                </div>

                <AssistantActivityBlock msg={msg} />

                {msg.text && msg.status !== "error" && (
                  <div className="shilp-assistant-body">
                    <MarkdownContent content={msg.text} />
                  </div>
                )}

                {msg.status === "error" && msg.text && (
                  <div
                    className="shilp-error-banner"
                    style={{ marginTop: 6, marginBottom: 0 }}
                  >
                    {msg.text}
                  </div>
                )}

                {(hasUsage ||
                  (msg.committedVersionIds &&
                    msg.committedVersionIds.length > 0)) && (
                  <div className="shilp-assistant-footer">
                    {msg.committedVersionIds &&
                      msg.committedVersionIds.length > 0 && (
                        <div className="shilp-committed-chips">
                          {msg.committedVersionIds.map((vid) => {
                            const isHead = vid === headId;
                            return (
                              <span key={vid} className="shilp-committed-group">
                                <button
                                  type="button"
                                  className="shilp-committed-chip"
                                  disabled={isHead}
                                  onClick={() =>
                                    void requestCheckoutVersion(vid)
                                  }
                                  title={
                                    isHead
                                      ? `${vid} is the active HEAD`
                                      : `Check out ${vid} as active HEAD`
                                  }
                                >
                                  <FilmIcon size={11} />
                                  <span>
                                    {isHead ? `${vid} (HEAD)` : `Check out ${vid}`}
                                  </span>
                                </button>
                                {headId && !isHead && (
                                  <button
                                    type="button"
                                    className="shilp-committed-compare"
                                    onClick={() => openCompare(vid, headId)}
                                    title={`Compare ${vid} against ${headId}`}
                                    aria-label={`Compare ${vid} against ${headId}`}
                                  >
                                    <ColumnsIcon size={11} />
                                  </button>
                                )}
                              </span>
                            );
                          })}
                        </div>
                      )}
                    {hasUsage && msg.usage && (
                      <span className="shilp-usage-pill shilp-mono">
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

        {showJumpLatest && (
          <button
            type="button"
            className="shilp-jump-latest"
            onClick={() => {
              const el = scrollListRef.current;
              if (el) {
                el.scrollTop = el.scrollHeight;
              }
              nearBottomRef.current = true;
              setShowJumpLatest(false);
            }}
          >
            Jump to latest ↓
          </button>
        )}
      </div>

      {/* Inset Composer */}
      <div className="shilp-composer-wrap">
        {panelError && (
          <div className="shilp-error-banner" style={{ marginBottom: 8 }}>
            {panelError}
          </div>
        )}

        <div
          className={`shilp-composer-box ${dragOverComposer ? "shilp-composer-box--drop" : ""}`}
        >
          {pendingAttachments.length > 0 && (
            <div className="shilp-composer-attachments">
              {pendingAttachments.map((att, idx) => (
                <span
                  key={`${att.relativePath}-${idx}`}
                  className="shilp-attach-chip"
                >
                  <PaperclipIcon size={10} />
                  <span>{att.fileName}</span>
                  <button
                    type="button"
                    className="shilp-chip-clear"
                    onClick={() =>
                      setPendingAttachments((prev) =>
                        prev.filter((_, i) => i !== idx),
                      )
                    }
                    title="Detach from message (file remains in workspace)"
                    aria-label={`Detach ${att.fileName}`}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}

          <textarea
            ref={textareaRef}
            className="shilp-composer-input"
            rows={1}
            placeholder={
              dragOverComposer
                ? "Drop media to import & attach…"
                : `Ask ${activeAgentLabel} to edit…`
            }
            value={prompt}
            disabled={isAgentRunning || isOtherJobRunning}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.repeat) return;
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                void handleSend();
                return;
              }
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
          />

          {isCustomAcp && (
            <div className="shilp-composer-extra">
              <input
                className="shilp-input shilp-input--compact"
                style={{ width: "100%" }}
                placeholder="ACP command (e.g. my-agent --acp)"
                value={customAcpCommand}
                disabled={isAgentRunning}
                onChange={(e) => setCustomAcpCommand(e.target.value)}
              />
            </div>
          )}

          {showModelInput && (
            <div className="shilp-composer-extra">
              <input
                className="shilp-input shilp-input--compact"
                style={{ width: "100%" }}
                placeholder="Model override (blank = agent default)"
                value={model}
                disabled={isAgentRunning}
                onChange={(e) => setModel(e.target.value)}
              />
            </div>
          )}

          <div className="shilp-composer-footer">
            <div className="shilp-composer-controls">
              <button
                type="button"
                className="shilp-icon-btn"
                disabled={isAgentRunning || uploadingFiles}
                onClick={() => attachInputRef.current?.click()}
                title="Import & attach media"
                aria-label="Import and attach media"
              >
                {uploadingFiles ? (
                  <SpinnerIcon size={12} />
                ) : (
                  <PaperclipIcon size={13} />
                )}
              </button>

              <div className="shilp-popover-anchor" ref={pickerRef}>
                <button
                  type="button"
                  className="shilp-agent-trigger"
                  aria-label="Coding Agent"
                  aria-haspopup="listbox"
                  aria-expanded={agentMenuOpen}
                  disabled={isAgentRunning}
                  onClick={() => setAgentMenuOpen((v) => !v)}
                >
                  <span
                    className={`shilp-agent-dot ${selectedMeta?.available || isCustomAcp ? "shilp-agent-dot--ready" : ""}`}
                  />
                  <span className="shilp-agent-trigger-label">
                    {isCustomAcp
                      ? trimmedCustom
                        ? `ACP: ${trimmedCustom}`
                        : "Custom ACP"
                      : (selectedMeta?.displayName ?? selectedOption)}
                  </span>
                  <ChevronDownIcon size={11} className="shilp-trigger-caret" />
                </button>

                {agentMenuOpen && (
                  <div
                    className="shilp-menu shilp-agent-menu"
                    role="listbox"
                    aria-label="Choose coding agent"
                  >
                    {readyAgents.length > 0 && (
                      <>
                        <div className="shilp-menu-section">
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
                              className={`shilp-menu-item ${isSelected ? "shilp-menu-item--active" : ""}`}
                              onClick={() => {
                                setSelectedOption(a.name);
                                setAgentMenuOpen(false);
                              }}
                            >
                              <span className="shilp-agent-dot shilp-agent-dot--ready" />
                              <span className="shilp-agent-option-name">
                                {a.displayName}
                              </span>
                              <span className="shilp-agent-option-badge shilp-mono">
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
                        <div className="shilp-menu-divider" />
                        <button
                          type="button"
                          className="shilp-menu-section-toggle"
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
                                className={`shilp-menu-item shilp-menu-item--muted ${isSelected ? "shilp-menu-item--active" : ""}`}
                                onClick={() => {
                                  setSelectedOption(a.name);
                                  setAgentMenuOpen(false);
                                }}
                              >
                                <span className="shilp-agent-dot" />
                                <span className="shilp-agent-option-name">
                                  {a.displayName}
                                </span>
                                <span className="shilp-agent-option-badge shilp-mono">
                                  {a.binary}
                                </span>
                              </button>
                            );
                          })}
                      </>
                    )}

                    <div className="shilp-menu-divider" />
                    <button
                      type="button"
                      role="option"
                      aria-selected={isCustomAcp}
                      className={`shilp-menu-item ${isCustomAcp ? "shilp-menu-item--active" : ""}`}
                      onClick={() => {
                        setSelectedOption(CUSTOM_ACP_VALUE);
                        setAgentMenuOpen(false);
                      }}
                    >
                      <WrenchIcon size={12} className="shilp-muted" />
                      <span className="shilp-agent-option-name">
                        Custom ACP command…
                      </span>
                      {isCustomAcp && <CheckIcon size={12} />}
                    </button>
                  </div>
                )}
              </div>

              <button
                type="button"
                className={`shilp-model-btn ${showModelInput || model.trim() ? "shilp-model-btn--active" : ""}`}
                disabled={isAgentRunning}
                onClick={() => setShowModelInput((v) => !v)}
                title={model.trim() || "Override model"}
              >
                {model.trim() ? model.trim() : "Model"}
              </button>
            </div>

            <div className="shilp-composer-actions">
              {isAgentRunning ? (
                <button
                  type="button"
                  className="shilp-send-btn shilp-send-btn--stop"
                  onClick={() => void handleStop()}
                  title="Stop agent run"
                  aria-label="Stop agent run"
                >
                  <StopIcon size={11} />
                </button>
              ) : (
                <button
                  type="button"
                  className="shilp-send-btn"
                  disabled={!canSend}
                  onClick={() => void handleSend()}
                  title="Send (Enter)"
                  aria-label="Send prompt"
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
