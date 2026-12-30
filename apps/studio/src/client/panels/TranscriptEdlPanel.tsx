import type { EdlOp } from "@veh/core";
import { mapDraftTimeToSourceMs } from "@veh/core/studio";
import { useMemo, useState } from "react";
import { studioApi } from "../api.js";
import { ScissorsIcon } from "../components/Icons.js";
import { useStudioStore } from "../store.js";

export function TranscriptEdlPanel() {
  const state = useStudioStore((s) => s.state);
  const previewMode = useStudioStore((s) => s.previewMode);
  const playheadMs = useStudioStore((s) => s.playheadMs);
  const seekToMs = useStudioStore((s) => s.seekToMs);
  const branchBaseVersionId = useStudioStore((s) => s.branchBaseVersionId);
  const setBranchBaseVersionId = useStudioStore((s) => s.setBranchBaseVersionId);
  const applyServerState = useStudioStore((s) => s.applyServerState);
  const setToast = useStudioStore((s) => s.setToast);

  const [clickMode, setClickMode] = useState<"toggle" | "seek">("toggle");
  const [anchorIndex, setAnchorIndex] = useState<number | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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
    if (!state?.transcript) {
      return null;
    }
    if (previewMode === "draft" && state.draftPlan) {
      const sourceMs = mapDraftTimeToSourceMs(state.draftPlan, playheadMs);
      const hit = state.transcript.words.find(
        (w) => sourceMs >= w.startMs && sourceMs <= w.endMs,
      );
      return hit?.id ?? null;
    }
    const targetTranscript = state.projectedTranscript?.transcript ?? state.transcript;
    const hit = targetTranscript.words.find(
      (w) => playheadMs >= w.startMs && playheadMs <= w.endMs,
    );
    return hit?.id ?? null;
  }, [state?.transcript, state?.projectedTranscript, state?.draftPlan, previewMode, playheadMs]);

  if (!state) {
    return (
      <div className="veh-panel">
        <div className="veh-empty">Loading transcript…</div>
      </div>
    );
  }

  const isDisabled = busy || Boolean(state.activeJob);

  const handleAnalyze = async () => {
    setPanelError(null);
    setBusy(true);
    try {
      const res = await studioApi.analyzeVideo(false);
      applyServerState(res.state);
      setToast({ kind: "success", text: "Video analyzed and transcript ready." });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (state.isEmpty) {
    return (
      <div className="veh-panel">
        <div className="veh-panel-body">
          <div className="veh-empty">
            <strong>Waiting for source footage</strong>
            <span>
              Drop videos into the Preview stage, attach them in Agent Chat, or
              place them in <code>sources/</code> to begin transcribing.
            </span>
          </div>
        </div>
      </div>
    );
  }

  if (!state.transcript || !state.edl) {
    return (
      <div className="veh-panel">
        <div className="veh-panel-body">
          {panelError && <div className="veh-error-banner">{panelError}</div>}
          <div className="veh-empty">
            <strong>Transcript not generated yet</strong>
            <span>
              Transcribe words, detect fillers and breaths, and unlock
              click-to-cut rough-cut editing.
            </span>
            <button
              type="button"
              className="veh-btn veh-btn--primary"
              disabled={isDisabled}
              onClick={() => void handleAnalyze()}
            >
              Analyze video
            </button>
          </div>
        </div>
      </div>
    );
  }

  const runEdlOps = async (ops: EdlOp[], reason: string) => {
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
  };

  const handleUndo = async () => {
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
  };

  const handleReset = async () => {
    setPanelError(null);
    setBusy(true);
    try {
      const res = await studioApi.resetEdl();
      applyServerState(res.state, { autoSwitchDraft: true });
      setToast({ kind: "info", text: "Reset EDL to keep all words." });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRenderRoughCut = async () => {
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
        text: `Committed ${res.state.activeVersion?.id ?? "new version"} (rough-cut).`,
      });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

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
    const projectedWord = state.projectedTranscript?.transcript.words.find(
      (w) => w.id === wordId,
    );
    seekToMs(projectedWord ? projectedWord.startMs : sourceStartMs);
  };

  const handleWordClick = (
    wordIndex: number,
    e: React.MouseEvent<HTMLButtonElement>,
  ) => {
    const words = state.transcript!.words;
    const word = words[wordIndex]!;
    seekToWord(word.id, word.startMs);

    if (clickMode === "seek") {
      setAnchorIndex(wordIndex);
      return;
    }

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

  const keptCount = state.transcript.words.length - droppedSet.size;

  return (
    <div className="veh-panel">
      <div className="veh-panel-toolbar">
        <button
          type="button"
          className="veh-btn veh-btn--sm"
          disabled={isDisabled}
          onClick={() =>
            void runEdlOps(
              [{ type: "drop_fillers" }],
              "Studio drop fillers",
            )
          }
          title="Drop all detected filler words (um/uh)"
        >
          Drop fillers
        </button>
        <button
          type="button"
          className="veh-btn veh-btn--sm"
          disabled={isDisabled}
          onClick={() =>
            void runEdlOps(
              [{ type: "trim_pauses", maxPauseMs: 250, trimBreaths: true }],
              "Studio trim pauses",
            )
          }
          title="Trim audible breaths and pauses longer than 250ms"
        >
          Trim pauses
        </button>
        <button
          type="button"
          className="veh-btn veh-btn--ghost veh-btn--sm"
          disabled={isDisabled || !state.canUndoEdl}
          onClick={() => void handleUndo()}
        >
          Undo
        </button>
        <button
          type="button"
          className="veh-btn veh-btn--ghost veh-btn--sm"
          disabled={isDisabled}
          onClick={() => void handleReset()}
        >
          Reset
        </button>

        <div className="veh-spacer" />

        <button
          type="button"
          className="veh-btn veh-btn--primary veh-btn--sm"
          disabled={isDisabled}
          onClick={() => void handleRenderRoughCut()}
        >
          <ScissorsIcon size={12} />
          <span>Render</span>
        </button>
      </div>

      <div className="veh-subbar">
        <span className="veh-mono">
          {keptCount}/{state.transcript.words.length} words
        </span>
        {state.draftPlan && (
          <span className="veh-mono veh-muted">
            {(state.draftPlan.totalDraftDurationMs / 1000).toFixed(1)}s /{" "}
            {(state.draftPlan.sourceDurationMs / 1000).toFixed(1)}s
            {state.draftPlan.savedMs > 0
              ? ` (-${(state.draftPlan.savedMs / 1000).toFixed(1)}s)`
              : ""}
          </span>
        )}
        <div className="veh-spacer" />
        <div className="veh-segmented" role="group" aria-label="Word click mode">
          <button
            type="button"
            className={`veh-seg-btn ${clickMode === "toggle" ? "veh-seg-btn--active" : ""}`}
            onClick={() => setClickMode("toggle")}
            title="Click (or Shift+click range) to cut/keep words"
          >
            Cut
          </button>
          <button
            type="button"
            className={`veh-seg-btn ${clickMode === "seek" ? "veh-seg-btn--active" : ""}`}
            onClick={() => setClickMode("seek")}
            title="Click words to seek playhead only"
          >
            Seek
          </button>
        </div>
      </div>

      <div className="veh-panel-body">
        {panelError && <div className="veh-error-banner">{panelError}</div>}

        <div className="veh-transcript-flow">
          {state.transcript.words.map((word, idx) => {
            const isDropped = droppedSet.has(word.id);
            const isActive = activeWordId === word.id;
            const gap = gapAfterWordId.get(word.id);

            return (
              <span
                key={word.id}
                style={{ display: "inline-flex", alignItems: "center", gap: 3 }}
              >
                <button
                  type="button"
                  className={`veh-word ${isDropped ? "veh-word--dropped" : ""} ${word.isFiller ? "veh-word--filler" : ""} ${isActive ? "veh-word--active" : ""}`}
                  title={`${word.id} · ${(word.startMs / 1000).toFixed(2)}s–${(word.endMs / 1000).toFixed(2)}s${word.isFiller ? " [filler]" : ""}`}
                  disabled={isDisabled}
                  onClick={(e) => handleWordClick(idx, e)}
                >
                  <span>{word.punctuatedText}</span>
                </button>
                {gap && (
                  <span
                    className={`veh-gap-chip ${gap.kind === "breath" ? "veh-gap-chip--breath" : ""}`}
                    title={`${gap.kind} (${gap.durationMs}ms)`}
                  >
                    {gap.kind === "breath" ? "breath" : "·"}{" "}
                    {(gap.durationMs / 1000).toFixed(1)}s
                  </span>
                )}
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
}
