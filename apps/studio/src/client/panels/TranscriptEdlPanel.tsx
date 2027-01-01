import type { EdlOp } from "@shilp/core";
import { mapDraftTimeToSourceMs } from "@shilp/core/studio";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { studioApi } from "../api.js";
import {
  MoreHorizontalIcon,
  ScissorsIcon,
  UndoIcon,
} from "../components/Icons.js";
import { useStudioStore } from "../store.js";

export function TranscriptEdlPanel() {
  const state = useStudioStore((s) => s.state);
  const previewMode = useStudioStore((s) => s.previewMode);
  const playheadMs = useStudioStore((s) => s.playheadMs);
  const isPlaying = useStudioStore((s) => s.isPlaying);
  const seekToMs = useStudioStore((s) => s.seekToMs);
  const selectToolMode = useStudioStore((s) => s.selectToolMode);
  const branchBaseVersionId = useStudioStore((s) => s.branchBaseVersionId);
  const setBranchBaseVersionId = useStudioStore((s) => s.setBranchBaseVersionId);
  const applyServerState = useStudioStore((s) => s.applyServerState);
  const setToast = useStudioStore((s) => s.setToast);

  // Safe default: Seek on first click; Cut mode is one click or `C` away.
  const [clickMode, setClickMode] = useState<"seek" | "cut">("seek");
  const [selectionRange, setSelectionRange] = useState<[number, number] | null>(
    null,
  );
  const [anchorIndex, setAnchorIndex] = useState<number | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [followPaused, setFollowPaused] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const menuRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const flowRef = useRef<HTMLDivElement | null>(null);
  const activeWordElRef = useRef<HTMLSpanElement | null>(null);
  const programmaticScrollRef = useRef(false);

  const droppedSet = useMemo(
    () => new Set(state?.edl?.droppedWordIds ?? []),
    [state?.edl?.droppedWordIds],
  );

  const gapAfterWordId = useMemo(() => {
    const map = new Map<
      string,
      { kind: "silence" | "breath" | "audio"; durationMs: number }
    >();
    if (!state?.transcript) {
      return map;
    }
    for (const gap of state.transcript.gaps) {
      if (gap.afterWordId) {
        map.set(gap.afterWordId, {
          kind: gap.kind,
          durationMs: gap.durationMs,
        });
      }
    }
    return map;
  }, [state?.transcript]);

  const activeWordId = useMemo(() => {
    if (!state?.transcript || previewMode === "compare") {
      return null;
    }
    if (previewMode === "draft" && state.draftPlan) {
      const sourceMs = mapDraftTimeToSourceMs(state.draftPlan, playheadMs);
      const hit = state.transcript.words.find(
        (w) => sourceMs >= w.startMs && sourceMs <= w.endMs,
      );
      return hit?.id ?? null;
    }
    const targetTranscript =
      state.projectedTranscript?.transcriptAligned
        ? state.projectedTranscript.transcript
        : state.transcript;
    const hit = targetTranscript.words.find(
      (w) => playheadMs >= w.startMs && playheadMs <= w.endMs,
    );
    return hit?.id ?? null;
  }, [
    state?.transcript,
    state?.projectedTranscript,
    state?.draftPlan,
    previewMode,
    playheadMs,
  ]);

  // Clear selection when transcript identity changes.
  const wordCount = state?.transcript?.words.length ?? 0;
  useEffect(() => {
    setSelectionRange(null);
    setAnchorIndex(null);
  }, [wordCount, state?.workspaceDir]);

  // Dismiss Tighten menu on outside click / Escape.
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  // Global `C` toggles Seek/Cut latch when Script is visible & no modal/input is active.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey
      ) {
        return;
      }
      if (document.querySelector(".shilp-modal-backdrop")) {
        return;
      }
      const store = useStudioStore.getState();
      if (!store.leftOpen || store.leftMode !== "script") {
        return;
      }
      const t = e.target as HTMLElement | null;
      if (
        t &&
        (t.tagName === "INPUT" ||
          t.tagName === "TEXTAREA" ||
          t.tagName === "SELECT" ||
          t.isContentEditable)
      ) {
        return;
      }
      if (e.key.toLowerCase() === "c") {
        e.preventDefault();
        setClickMode((m) => (m === "seek" ? "cut" : "seek"));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Smart playhead follow: only scroll when active word exits middle 60%; pause on manual scroll.
  useEffect(() => {
    if (!isPlaying || followPaused || !activeWordId) {
      return;
    }
    const container = scrollRef.current;
    const wordEl = activeWordElRef.current;
    if (!container || !wordEl) return;

    const cRect = container.getBoundingClientRect();
    const wRect = wordEl.getBoundingClientRect();
    const upperBound = cRect.top + cRect.height * 0.2;
    const lowerBound = cRect.bottom - cRect.height * 0.2;

    if (wRect.top < upperBound || wRect.bottom > lowerBound) {
      programmaticScrollRef.current = true;
      const targetTop =
        container.scrollTop + (wRect.top - cRect.top) - cRect.height * 0.42;
      container.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
      window.setTimeout(() => {
        programmaticScrollRef.current = false;
      }, 320);
    }
  }, [activeWordId, isPlaying, followPaused]);

  const runEdlOps = useCallback(
    async (ops: EdlOp[], reason: string) => {
      setPanelError(null);
      setBusy(true);
      try {
        const res = await studioApi.applyEdlOps(ops, reason);
        applyServerState(res.state, { autoSwitchDraft: true });
      } catch (err) {
        setPanelError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [applyServerState],
  );

  const handleUndo = useCallback(async () => {
    setPanelError(null);
    setBusy(true);
    try {
      const res = await studioApi.undoEdl();
      applyServerState(res.state, { autoSwitchDraft: true });
      setToast({ kind: "info", text: "Undid last EDL edit." });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [applyServerState, setToast]);

  const handleReset = useCallback(async () => {
    setPanelError(null);
    setBusy(true);
    try {
      const res = await studioApi.resetEdl();
      applyServerState(res.state, { autoSwitchDraft: true });
      setSelectionRange(null);
      setToast({ kind: "info", text: "Reset EDL to keep all words." });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [applyServerState, setToast]);

  const handleRenderRoughCut = useCallback(async () => {
    setPanelError(null);
    setBusy(true);
    try {
      const res = await studioApi.renderRoughCut({
        baseVersionId: branchBaseVersionId ?? undefined,
      });
      applyServerState(res.state, { preferCommitted: true });
      setBranchBaseVersionId(null);
      setToast({
        kind: "success",
        text: `Committed ${res.state.activeVersion?.id ?? "new version"} (rough cut).`,
      });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [branchBaseVersionId, applyServerState, setBranchBaseVersionId, setToast]);

  const handleAnalyze = async () => {
    setPanelError(null);
    setBusy(true);
    try {
      const res = await studioApi.analyzeVideo(false);
      applyServerState(res.state);
      setToast({ kind: "success", text: "Transcript ready." });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (!state) {
    return (
      <div className="shilp-panel">
        <div className="shilp-empty">Loading script…</div>
      </div>
    );
  }

  const isDisabled = busy || Boolean(state.activeJob);

  if (state.isEmpty) {
    return (
      <div className="shilp-panel">
        <div className="shilp-drawer-header">
          <span className="shilp-drawer-title">Script</span>
        </div>
        <div className="shilp-panel-body">
          <div className="shilp-empty">
            <strong>Waiting for footage</strong>
            <span>
              Drop videos on the monitor or add clips in Media to transcribe.
            </span>
            <button
              type="button"
              className="shilp-btn shilp-btn--sm"
              onClick={() => selectToolMode("media")}
            >
              Open Media
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!state.transcript || !state.edl) {
    return (
      <div className="shilp-panel">
        <div className="shilp-drawer-header">
          <span className="shilp-drawer-title">Script</span>
        </div>
        <div className="shilp-panel-body">
          {panelError && <div className="shilp-error-banner">{panelError}</div>}
          <div className="shilp-empty">
            <strong>Transcript not generated yet</strong>
            <span>
              Transcribe speech, detect fillers and breaths, and edit by word.
            </span>
            <button
              type="button"
              className="shilp-btn shilp-btn--primary"
              disabled={isDisabled}
              onClick={() => void handleAnalyze()}
            >
              {busy ? "Analyzing…" : "Analyze video"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const words = state.transcript.words;

  const seekToWord = (wordId: string, sourceStartMs: number) => {
    if (previewMode === "draft" && state.draftPlan) {
      const seg = state.draftPlan.segments.find((s) =>
        s.wordIds.includes(wordId),
      );
      if (seg) {
        const offset = Math.max(0, sourceStartMs - seg.sourceStartMs);
        seekToMs(seg.draftStartMs + offset);
        return;
      }
    }
    const projectedWord = state.projectedTranscript?.transcriptAligned
      ? state.projectedTranscript.transcript.words.find((w) => w.id === wordId)
      : undefined;
    seekToMs(projectedWord ? projectedWord.startMs : sourceStartMs);
  };

  const selectedIds = (() => {
    if (!selectionRange) return [];
    const [lo, hi] = selectionRange;
    return words.slice(lo, hi + 1).map((w) => w.id);
  })();
  const selectionHasKept = selectedIds.some((id) => !droppedSet.has(id));
  const selectionHasDropped = selectedIds.some((id) => droppedSet.has(id));

  const applySelectionOp = (opType: "drop_words" | "keep_words") => {
    if (selectedIds.length === 0 || isDisabled) return;
    void runEdlOps(
      [{ type: opType, wordIds: selectedIds }],
      `Studio ${opType} (${selectedIds[0]}..${selectedIds[selectedIds.length - 1]})`,
    );
  };

  const handleWordClick = (
    wordIndex: number,
    e: React.MouseEvent<HTMLSpanElement>,
  ) => {
    const word = words[wordIndex]!;
    seekToWord(word.id, word.startMs);
    flowRef.current?.focus({ preventScroll: true });

    if (clickMode === "seek") {
      if (e.shiftKey && anchorIndex !== null) {
        setSelectionRange([
          Math.min(anchorIndex, wordIndex),
          Math.max(anchorIndex, wordIndex),
        ]);
      } else {
        setSelectionRange([wordIndex, wordIndex]);
        setAnchorIndex(wordIndex);
      }
      return;
    }

    if (isDisabled) return;
    const isDropped = droppedSet.has(word.id);
    if (e.shiftKey && anchorIndex !== null) {
      const lo = Math.min(anchorIndex, wordIndex);
      const hi = Math.max(anchorIndex, wordIndex);
      const ids = words.slice(lo, hi + 1).map((w) => w.id);
      const opType = isDropped ? "keep_words" : "drop_words";
      void runEdlOps(
        [{ type: opType, wordIds: ids }],
        `Studio range ${opType} (${ids[0]}..${ids[ids.length - 1]})`,
      );
    } else {
      const opType = isDropped ? "keep_words" : "drop_words";
      void runEdlOps(
        [{ type: opType, wordIds: [word.id] }],
        `Studio toggle ${word.id}`,
      );
    }
    setAnchorIndex(wordIndex);
  };

  const handleWordDoubleClick = (wordIndex: number) => {
    if (isDisabled || clickMode === "cut") return;
    const word = words[wordIndex]!;
    const opType = droppedSet.has(word.id) ? "keep_words" : "drop_words";
    void runEdlOps(
      [{ type: opType, wordIds: [word.id] }],
      `Studio toggle ${word.id}`,
    );
  };

  const handleScriptKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (document.querySelector(".shilp-modal-backdrop")) {
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
      if (state.canUndoEdl && !isDisabled) {
        e.preventDefault();
        void handleUndo();
      }
      return;
    }
    if (e.key === "Escape" && selectionRange) {
      e.preventDefault();
      setSelectionRange(null);
      return;
    }
    if ((e.key === "Delete" || e.key === "Backspace") && selectedIds.length > 0) {
      e.preventDefault();
      applySelectionOp(selectionHasKept ? "drop_words" : "keep_words");
      return;
    }
    if (e.key.toLowerCase() === "r" && selectedIds.length > 0 && selectionHasDropped) {
      e.preventDefault();
      applySelectionOp("keep_words");
      return;
    }
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      if (words.length === 0) return;
      e.preventDefault();
      const delta = e.key === "ArrowRight" ? 1 : -1;
      const curIdx = selectionRange ? selectionRange[1] : 0;
      const nextIdx = Math.max(0, Math.min(words.length - 1, curIdx + delta));
      if (e.shiftKey && anchorIndex !== null) {
        setSelectionRange([
          Math.min(anchorIndex, nextIdx),
          Math.max(anchorIndex, nextIdx),
        ]);
      } else {
        setSelectionRange([nextIdx, nextIdx]);
        setAnchorIndex(nextIdx);
      }
      const w = words[nextIdx]!;
      seekToWord(w.id, w.startMs);
    }
  };

  const keptCount = words.length - droppedSet.size;
  const droppedCount = droppedSet.size;

  return (
    <div className="shilp-panel">
      {/* 36px Clean Single-Line Header */}
      <div className="shilp-drawer-header">
        <span className="shilp-drawer-title">Script</span>
        <div className="shilp-spacer" />

        <div className="shilp-segmented" role="group" aria-label="Word click mode">
          <button
            type="button"
            className={`shilp-seg-btn ${clickMode === "seek" ? "shilp-seg-btn--active" : ""}`}
            onClick={() => setClickMode("seek")}
            title="Click words to seek & select; Delete cuts (C toggles)"
          >
            Seek
          </button>
          <button
            type="button"
            className={`shilp-seg-btn ${clickMode === "cut" ? "shilp-seg-btn--active shilp-seg-btn--mark" : ""}`}
            onClick={() => setClickMode("cut")}
            title="Click words to cut or keep immediately (C toggles)"
          >
            Cut
          </button>
        </div>

        <button
          type="button"
          className="shilp-icon-btn"
          disabled={isDisabled || !state.canUndoEdl}
          onClick={() => void handleUndo()}
          aria-label="Undo last EDL edit"
          title="Undo (⌘Z)"
        >
          <UndoIcon size={13} />
        </button>

        <div className="shilp-popover-anchor" ref={menuRef}>
          <button
            type="button"
            className="shilp-icon-btn"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label="Script actions"
            title="Tighten & rough-cut actions"
            onClick={() => setMenuOpen((v) => !v)}
          >
            <MoreHorizontalIcon size={14} />
          </button>

          {menuOpen && (
            <div className="shilp-menu shilp-menu--right" role="menu" aria-label="Script actions">
              <div className="shilp-menu-section">Tighten</div>
              <button
                type="button"
                role="menuitem"
                className="shilp-menu-item"
                disabled={isDisabled}
                onClick={() => {
                  setMenuOpen(false);
                  void runEdlOps([{ type: "drop_fillers" }], "Studio drop fillers");
                }}
              >
                <span>Drop fillers (um/uh)</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="shilp-menu-item"
                disabled={isDisabled}
                onClick={() => {
                  setMenuOpen(false);
                  void runEdlOps(
                    [{ type: "trim_pauses", maxPauseMs: 250, trimBreaths: true }],
                    "Studio trim pauses",
                  );
                }}
              >
                <span>Trim pauses (&gt;250ms &amp; breaths)</span>
              </button>
              <div className="shilp-menu-divider" />
              <button
                type="button"
                role="menuitem"
                className="shilp-menu-item"
                disabled={isDisabled}
                onClick={() => {
                  setMenuOpen(false);
                  void handleRenderRoughCut();
                }}
              >
                <ScissorsIcon size={12} />
                <span>Render rough cut</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="shilp-menu-item"
                disabled={isDisabled}
                onClick={() => {
                  setMenuOpen(false);
                  void handleReset();
                }}
              >
                <span>Reset EDL (keep all)</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 28px Quiet Status / Contextual Selection Bar */}
      <div className="shilp-script-subbar">
        {selectedIds.length > 0 ? (
          <>
            <span className="shilp-mono" style={{ fontSize: 11.5 }}>
              {selectedIds.length} selected
            </span>
            <div className="shilp-spacer" />
            {selectionHasKept && (
              <button
                type="button"
                className="shilp-btn shilp-btn--xs"
                disabled={isDisabled}
                onClick={() => applySelectionOp("drop_words")}
              >
                Cut
              </button>
            )}
            {selectionHasDropped && (
              <button
                type="button"
                className="shilp-btn shilp-btn--xs"
                disabled={isDisabled}
                onClick={() => applySelectionOp("keep_words")}
              >
                Restore
              </button>
            )}
            <button
              type="button"
              className="shilp-btn shilp-btn--ghost shilp-btn--xs"
              onClick={() => setSelectionRange(null)}
            >
              Esc
            </button>
          </>
        ) : (
          <>
            <span className="shilp-mono shilp-muted" style={{ fontSize: 11.5 }}>
              {keptCount} of {words.length} kept
              {droppedCount > 0 ? ` · ${droppedCount} dropped` : ""}
            </span>
            <div className="shilp-spacer" />
            <span className="shilp-muted" style={{ fontSize: 11 }}>
              {clickMode === "cut" ? "Click toggles cut" : "Double-click cuts"}
            </span>
          </>
        )}
      </div>

      {/* Continuous Editorial Prose Body */}
      <div
        ref={scrollRef}
        className="shilp-panel-body shilp-script-body"
        onScroll={() => {
          if (!programmaticScrollRef.current && isPlaying) {
            setFollowPaused(true);
          }
        }}
      >
        {panelError && <div className="shilp-error-banner">{panelError}</div>}

        <div
          ref={flowRef}
          className={`shilp-transcript-flow ${clickMode === "cut" ? "shilp-transcript-flow--cut" : ""}`}
          tabIndex={0}
          role="region"
          aria-label="Editable video transcript"
          onKeyDown={handleScriptKeyDown}
        >
          {words.map((word, idx) => {
            const isDropped = droppedSet.has(word.id);
            const isActive = activeWordId === word.id;
            const isSelected =
              selectionRange !== null &&
              idx >= selectionRange[0] &&
              idx <= selectionRange[1];
            const gap = gapAfterWordId.get(word.id);

            return (
              <Fragment key={word.id}>
                <span
                  ref={isActive ? activeWordElRef : undefined}
                  role="button"
                  className={[
                    "shilp-word",
                    isDropped ? "shilp-word--dropped" : "",
                    word.isFiller ? "shilp-word--filler" : "",
                    isActive ? "shilp-word--active" : "",
                    isSelected ? "shilp-word--selected" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  title={`${(word.startMs / 1000).toFixed(2)}s–${(word.endMs / 1000).toFixed(2)}s${word.isFiller ? " · filler" : ""}`}
                  onClick={(e) => handleWordClick(idx, e)}
                  onDoubleClick={() => handleWordDoubleClick(idx)}
                >
                  {word.punctuatedText}
                </span>
                {gap ? (
                  <>
                    {" "}
                    <span
                      className={`shilp-gap-mark ${gap.kind === "breath" ? "shilp-gap-mark--breath" : ""}`}
                      title={`${gap.kind} · ${gap.durationMs}ms`}
                    >
                      {gap.kind === "breath"
                        ? `~${(gap.durationMs / 1000).toFixed(1)}s`
                        : `·${(gap.durationMs / 1000).toFixed(1)}s`}
                    </span>{" "}
                  </>
                ) : (
                  " "
                )}
              </Fragment>
            );
          })}
        </div>

        {followPaused && isPlaying && (
          <button
            type="button"
            className="shilp-follow-pill"
            onClick={() => setFollowPaused(false)}
          >
            Follow playhead
          </button>
        )}
      </div>
    </div>
  );
}
