import type { HyperframesRenderMode, HyperframesTemplate } from "@shilp/core";
import { useEffect, useState } from "react";
import { studioApi } from "../api.js";
import {
  AlertIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CodeIcon,
  EyeIcon,
  FilmIcon,
  PlusIcon,
  RefreshIcon,
  ShieldCheckIcon,
  SparklesIcon,
} from "../components/Icons.js";
import { useStudioStore } from "../store.js";

const TEMPLATES: Array<{
  id: HyperframesTemplate;
  title: string;
  tag: string;
  description: string;
}> = [
  {
    id: "overlay",
    title: "Kinetic Captions",
    tag: "overlay",
    description:
      "Transparent word-highlighted captions composited over your video.",
  },
  {
    id: "pip",
    title: "Face Bubble + Demo",
    tag: "pip",
    description:
      "Full-screen product or B-roll with tracked circular face bubble.",
  },
  {
    id: "blank",
    title: "Custom Motion Scene",
    tag: "blank",
    description:
      "Blank HTML/CSS/GSAP canvas for animated intros, cards, or outros.",
  },
];

export function HyperframesPanel() {
  const state = useStudioStore((s) => s.state);
  const previewMode = useStudioStore((s) => s.previewMode);
  const selectedComposition = useStudioStore((s) => s.selectedComposition);
  const setSelectedComposition = useStudioStore((s) => s.setSelectedComposition);
  const setPreviewMode = useStudioStore((s) => s.setPreviewMode);
  const bumpHfPreviewRevision = useStudioStore((s) => s.bumpHfPreviewRevision);
  const hfCheckResult = useStudioStore((s) => s.hfCheckResult);
  const setHfCheckResult = useStudioStore((s) => s.setHfCheckResult);
  const branchBaseVersionId = useStudioStore((s) => s.branchBaseVersionId);
  const setBranchBaseVersionId = useStudioStore((s) => s.setBranchBaseVersionId);
  const applyServerState = useStudioStore((s) => s.applyServerState);
  const setToast = useStudioStore((s) => s.setToast);
  const requestChatPrompt = useStudioStore((s) => s.requestChatPrompt);

  const [newName, setNewName] = useState("main");
  const [newTemplate, setNewTemplate] = useState<HyperframesTemplate>("overlay");
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [renderMode, setRenderMode] = useState<HyperframesRenderMode>("overlay");
  const [preserveAudio, setPreserveAudio] = useState(true);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [showFiles, setShowFiles] = useState(false);
  const [activeFile, setActiveFile] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState("");
  const [fileDirty, setFileDirty] = useState(false);
  const [fileLoading, setFileLoading] = useState(false);
  const [pendingSwitchFile, setPendingSwitchFile] = useState<string | null>(null);
  const [pendingSwitchComp, setPendingSwitchComp] = useState<string | null>(null);
  const [pendingNewComp, setPendingNewComp] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const activeComp = state?.compositions.find(
    (c) => c.name === selectedComposition,
  );

  useEffect(() => {
    setActiveFile(null);
    setFileContent("");
    setFileDirty(false);
    setPendingSwitchFile(null);
    setPendingSwitchComp(null);
    setPendingNewComp(false);
  }, [selectedComposition]);

  if (!state) {
    return (
      <div className="shilp-panel">
        <div className="shilp-empty">Loading motion…</div>
      </div>
    );
  }

  if (state.isEmpty) {
    return (
      <div className="shilp-panel">
        <div className="shilp-drawer-header">
          <span className="shilp-drawer-title">Motion</span>
        </div>
        <div className="shilp-panel-body">
          <div className="shilp-empty">
            <strong>Add footage first</strong>
            <span>
              Load a source video to scaffold synced captions, PiP demos, or
              motion graphics.
            </span>
          </div>
        </div>
      </div>
    );
  }

  const isDisabled = busy || Boolean(state.activeJob);
  const isLivePreview = previewMode === "hyperframes";
  const targetBase = branchBaseVersionId ?? state.activeVersion?.id ?? "v0";

  const handleCreateComposition = async () => {
    setPanelError(null);
    setBusy(true);
    try {
      const res = await studioApi.initHyperframes({
        name: newName.trim() || "main",
        template: newTemplate,
        baseVersionId: branchBaseVersionId ?? undefined,
      });
      applyServerState(res.state);
      setSelectedComposition(res.result.compositionName);
      setRenderMode(
        newTemplate === "pip" || newTemplate === "blank"
          ? "composition"
          : "overlay",
      );
      setShowCreateForm(false);
      setPreviewMode("hyperframes", true);
      bumpHfPreviewRevision();
      setToast({
        kind: "success",
        text: `Created "${res.result.compositionName}" and opened live preview.`,
      });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSyncContext = async () => {
    if (!selectedComposition) return;
    setPanelError(null);
    setBusy(true);
    try {
      const res = await studioApi.syncHyperframes(
        selectedComposition,
        branchBaseVersionId ?? undefined,
      );
      applyServerState(res.state);
      setHfCheckResult(null);
      bumpHfPreviewRevision();
      setToast({
        kind: "success",
        text: `Synced context from ${targetBase}.`,
      });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRunCheck = async () => {
    if (!selectedComposition) return;
    setPanelError(null);
    setBusy(true);
    try {
      const res = await studioApi.checkHyperframes(
        selectedComposition,
        renderMode,
      );
      setHfCheckResult(res.result);
      setShowDiagnostics(!res.result.ok);
      setToast({
        kind: res.result.ok ? "success" : "error",
        text: res.result.ok
          ? "Check passed — ready to render."
          : `Found ${res.result.lintErrorCount + res.result.checkErrorCount} error(s).`,
      });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRender = async () => {
    if (!selectedComposition) return;
    setPanelError(null);
    setBusy(true);
    try {
      const res = await studioApi.renderHyperframes(selectedComposition, {
        mode: renderMode,
        baseVersionId: branchBaseVersionId ?? undefined,
        preserveBaseAudio: preserveAudio,
      });
      applyServerState(res.state, { preferCommitted: true });
      setBranchBaseVersionId(null);
      setToast({
        kind: "success",
        text: `Committed ${res.state.activeVersion?.id ?? "new version"} (motion).`,
      });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const loadFileNow = async (relPath: string) => {
    if (!selectedComposition) return;
    setPanelError(null);
    setFileLoading(true);
    setPendingSwitchFile(null);
    try {
      const res = await studioApi.readHyperframesFile(
        selectedComposition,
        relPath,
      );
      setActiveFile(res.filePath);
      setFileContent(res.content);
      setFileDirty(false);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setFileLoading(false);
    }
  };

  const handleSelectFile = (relPath: string) => {
    if (relPath === activeFile) return;
    if (fileDirty) {
      setPendingSwitchFile(relPath);
      return;
    }
    void loadFileNow(relPath);
  };

  const handleSaveFile = async () => {
    if (!selectedComposition || !activeFile) return;
    setPanelError(null);
    setFileLoading(true);
    try {
      await studioApi.writeHyperframesFile(
        selectedComposition,
        activeFile,
        fileContent,
      );
      setFileDirty(false);
      setHfCheckResult(null);
      bumpHfPreviewRevision();
      setToast({ kind: "success", text: `Saved ${activeFile} & reloaded live preview.` });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setFileLoading(false);
    }
  };

  if (state.compositions.length === 0 || showCreateForm) {
    return (
      <div className="shilp-panel">
        <div className="shilp-drawer-header">
          <span className="shilp-drawer-title">
            {state.compositions.length === 0 ? "Motion" : "New Composition"}
          </span>
          <div className="shilp-spacer" />
          {state.compositions.length > 0 && (
            <button
              type="button"
              className="shilp-btn shilp-btn--ghost shilp-btn--xs"
              onClick={() => setShowCreateForm(false)}
            >
              Cancel
            </button>
          )}
        </div>

        <div className="shilp-panel-body shilp-drawer-scroll">
          {panelError && <div className="shilp-error-banner">{panelError}</div>}

          <div className="shilp-drawer-section">
            <span className="shilp-section-label">
              {state.compositions.length === 0
                ? "No HyperFrames compositions yet"
                : "Choose template"}
            </span>
            <div className="shilp-radio-list">
              {TEMPLATES.map((tpl) => {
                const selected = newTemplate === tpl.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    className={`shilp-radio-row ${selected ? "shilp-radio-row--selected" : ""}`}
                    onClick={() => setNewTemplate(tpl.id)}
                  >
                    <div className="shilp-radio-row-top">
                      <span className="shilp-radio-title">{tpl.title}</span>
                      <span className="shilp-chip">{tpl.tag}</span>
                    </div>
                    <span className="shilp-radio-desc">{tpl.description}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="shilp-inline-row">
            <input
              className="shilp-input"
              aria-label="Composition name"
              style={{ flex: 1 }}
              value={newName}
              placeholder="main"
              onChange={(e) => setNewName(e.target.value)}
            />
            <button
              type="button"
              className="shilp-btn shilp-btn--sm"
              disabled={isDisabled}
              onClick={() => void handleCreateComposition()}
            >
              Create composition
            </button>
          </div>

          <button
            type="button"
            className="shilp-btn shilp-btn--ghost shilp-btn--sm"
            disabled={isDisabled}
            style={{ alignSelf: "flex-start" }}
            onClick={() =>
              requestChatPrompt(
                newTemplate === "pip"
                  ? "Create a HyperFrames PiP composition with a circular face bubble and kinetic captions, check it, and render."
                  : "Create a HyperFrames overlay composition with bold word-highlighted kinetic captions synced to my transcript, check it, and render.",
              )
            }
          >
            <SparklesIcon size={12} />
            <span>Ask Agent to build it</span>
          </button>
        </div>
      </div>
    );
  }

  const checkTotalErrors = hfCheckResult
    ? hfCheckResult.lintErrorCount + hfCheckResult.checkErrorCount
    : 0;
  const checkTotalWarnings = hfCheckResult
    ? hfCheckResult.lintWarningCount + hfCheckResult.checkWarningCount
    : 0;

  return (
    <div className="shilp-panel">
      <div className="shilp-drawer-header">
        <select
          className="shilp-select shilp-select--compact"
          aria-label="Composition"
          value={selectedComposition ?? ""}
          onChange={(e) => {
            const nextComp = e.target.value;
            if (nextComp === selectedComposition) return;
            if (fileDirty) {
              setPendingSwitchComp(nextComp);
              return;
            }
            setSelectedComposition(nextComp);
          }}
        >
          {state.compositions.map((c) => (
            <option key={c.name} value={c.name}>
              {c.name}
            </option>
          ))}
        </select>

        <button
          type="button"
          className="shilp-icon-btn"
          disabled={isDisabled}
          onClick={() => {
            if (fileDirty) {
              setPendingNewComp(true);
              return;
            }
            setShowCreateForm(true);
          }}
          title="New composition"
          aria-label="New composition"
        >
          <PlusIcon size={13} />
        </button>

        <div className="shilp-spacer" />

        <button
          type="button"
          className={`shilp-btn shilp-btn--xs ${isLivePreview ? "shilp-btn--active" : ""}`}
          onClick={() =>
            setPreviewMode(isLivePreview ? "committed" : "hyperframes", true)
          }
          title="Toggle live HyperFrames preview on the monitor"
        >
          <EyeIcon size={11} />
          <span>{isLivePreview ? "Live" : "Preview"}</span>
        </button>
      </div>

      <div className="shilp-panel-body shilp-drawer-scroll">
        {panelError && <div className="shilp-error-banner">{panelError}</div>}

        {pendingNewComp && (
          <div className="shilp-notice-banner">
            <span>
              Discard unsaved edits in <code>{activeFile}</code> to create a new
              composition?
            </span>
            <div style={{ display: "flex", gap: 6, marginLeft: "auto" }}>
              <button
                type="button"
                className="shilp-btn shilp-btn--xs"
                onClick={() => {
                  setPendingNewComp(false);
                  setFileDirty(false);
                  setShowCreateForm(true);
                }}
              >
                Discard
              </button>
              <button
                type="button"
                className="shilp-btn shilp-btn--ghost shilp-btn--xs"
                onClick={() => setPendingNewComp(false)}
              >
                Keep
              </button>
            </div>
          </div>
        )}

        {pendingSwitchComp && (
          <div className="shilp-notice-banner">
            <span>
              Discard unsaved edits in <code>{activeFile}</code> and switch to{" "}
              <strong>{pendingSwitchComp}</strong>?
            </span>
            <div style={{ display: "flex", gap: 6, marginLeft: "auto" }}>
              <button
                type="button"
                className="shilp-btn shilp-btn--xs"
                onClick={() => {
                  const target = pendingSwitchComp;
                  setPendingSwitchComp(null);
                  setFileDirty(false);
                  setSelectedComposition(target);
                }}
              >
                Discard
              </button>
              <button
                type="button"
                className="shilp-btn shilp-btn--ghost shilp-btn--xs"
                onClick={() => setPendingSwitchComp(null)}
              >
                Keep
              </button>
            </div>
          </div>
        )}

        {/* Render Mode & Audio */}
        <div className="shilp-drawer-section">
          <div className="shilp-section-row">
            <span className="shilp-section-label">Render mode</span>
            <div className="shilp-segmented" role="group" aria-label="Render mode">
              <button
                type="button"
                className={`shilp-seg-btn ${renderMode === "overlay" ? "shilp-seg-btn--active" : ""}`}
                onClick={() => {
                  setRenderMode("overlay");
                  setHfCheckResult(null);
                }}
              >
                Overlay
              </button>
              <button
                type="button"
                className={`shilp-seg-btn ${renderMode === "composition" ? "shilp-seg-btn--active" : ""}`}
                onClick={() => {
                  setRenderMode("composition");
                  setHfCheckResult(null);
                }}
              >
                Full scene
              </button>
            </div>
          </div>

          <label className="shilp-check-label">
            <input
              type="checkbox"
              checked={preserveAudio}
              onChange={(e) => setPreserveAudio(e.target.checked)}
            />
            <span>Keep original voice audio</span>
          </label>
        </div>

        {/* Independent Compact Action Rows */}
        <div className="shilp-action-stack">
          <button
            type="button"
            className="shilp-action-row"
            disabled={isDisabled}
            onClick={() => void handleSyncContext()}
          >
            <RefreshIcon size={13} className="shilp-muted" />
            <span className="shilp-action-row-main">
              <strong>Sync context</strong>
              <span className="shilp-muted">
                Mirror media &amp; words from{" "}
                <span className="shilp-mono">{targetBase}</span>
              </span>
            </span>
          </button>

          <button
            type="button"
            className={`shilp-action-row ${
              hfCheckResult
                ? hfCheckResult.ok
                  ? "shilp-action-row--ok"
                  : "shilp-action-row--err"
                : ""
            }`}
            disabled={isDisabled}
            onClick={() => void handleRunCheck()}
          >
            {hfCheckResult ? (
              hfCheckResult.ok ? (
                <CheckIcon size={13} className="shilp-ink-ok" />
              ) : (
                <AlertIcon size={13} className="shilp-ink-danger" />
              )
            ) : (
              <ShieldCheckIcon size={13} className="shilp-muted" />
            )}
            <span className="shilp-action-row-main">
              <strong>
                {hfCheckResult
                  ? hfCheckResult.ok
                    ? "Check passed"
                    : `${checkTotalErrors} error${checkTotalErrors === 1 ? "" : "s"}`
                  : "Run check"}
              </strong>
              <span className="shilp-muted">
                {hfCheckResult
                  ? `${checkTotalWarnings} warning${checkTotalWarnings === 1 ? "" : "s"}`
                  : "Lint & headless verify"}
              </span>
            </span>
          </button>
        </div>

        {/* Agent & Inspector Disclosure */}
        <div className="shilp-inline-wrap">
          <button
            type="button"
            className="shilp-btn shilp-btn--ghost shilp-btn--xs"
            onClick={() =>
              requestChatPrompt(
                `Update HyperFrames composition "${selectedComposition}" to refine the caption typography, word highlight timing, and safe-zone placement, then run check.`,
              )
            }
          >
            <SparklesIcon size={11} />
            <span>Style with Agent</span>
          </button>

          {hfCheckResult && !hfCheckResult.ok && (
            <button
              type="button"
              className="shilp-btn shilp-btn--danger shilp-btn--xs"
              onClick={() =>
                requestChatPrompt(
                  `Fix the HyperFrames check errors in composition "${selectedComposition}" and re-run check_hyperframes:\n` +
                    hfCheckResult.diagnostics
                      .slice(0, 6)
                      .map((d) => `- [${d.source}] ${d.message}`)
                      .join("\n"),
                )
              }
            >
              <SparklesIcon size={11} />
              <span>Fix with Agent</span>
            </button>
          )}

          {hfCheckResult && hfCheckResult.diagnostics.length > 0 && (
            <button
              type="button"
              className="shilp-btn shilp-btn--ghost shilp-btn--xs"
              onClick={() => setShowDiagnostics((v) => !v)}
            >
              {showDiagnostics ? (
                <ChevronDownIcon size={11} />
              ) : (
                <ChevronRightIcon size={11} />
              )}
              <span>Diagnostics ({hfCheckResult.diagnostics.length})</span>
            </button>
          )}

          {activeComp && (
            <button
              type="button"
              className={`shilp-btn shilp-btn--ghost shilp-btn--xs ${showFiles ? "shilp-btn--active" : ""}`}
              onClick={() => setShowFiles((v) => !v)}
            >
              <CodeIcon size={11} />
              <span>Files ({activeComp.files.length})</span>
            </button>
          )}
        </div>

        {showDiagnostics &&
          hfCheckResult &&
          hfCheckResult.diagnostics.length > 0 && (
            <div
              className={
                hfCheckResult.ok ? "shilp-notice-banner" : "shilp-error-banner"
              }
              style={{ flexDirection: "column", alignItems: "stretch" }}
            >
              {hfCheckResult.diagnostics.map((d, i) => (
                <div key={i} className="shilp-mono" style={{ fontSize: 11 }}>
                  [{d.source}:{d.severity}] {d.code ? `${d.code}: ` : ""}
                  {d.message}
                </div>
              ))}
            </div>
          )}

        {showFiles && activeComp && (
          <div className="shilp-subcard">
            <div className="shilp-file-tabs">
              {activeComp.files.map((file) => (
                <button
                  key={file}
                  type="button"
                  className={`shilp-file-tab ${activeFile === file ? "shilp-file-tab--active" : ""}`}
                  onClick={() => handleSelectFile(file)}
                >
                  {file}
                </button>
              ))}
            </div>

            {pendingSwitchFile && (
              <div className="shilp-notice-banner" style={{ marginBottom: 0 }}>
                <span>Discard unsaved edits in {activeFile}?</span>
                <div style={{ display: "flex", gap: 6, marginLeft: "auto" }}>
                  <button
                    type="button"
                    className="shilp-btn shilp-btn--xs"
                    onClick={() => void loadFileNow(pendingSwitchFile)}
                  >
                    Discard
                  </button>
                  <button
                    type="button"
                    className="shilp-btn shilp-btn--ghost shilp-btn--xs"
                    onClick={() => setPendingSwitchFile(null)}
                  >
                    Keep
                  </button>
                </div>
              </div>
            )}

            {activeFile && (
              <div className="shilp-code-editor">
                <div className="shilp-section-row">
                  <span className="shilp-mono shilp-muted" style={{ fontSize: 11 }}>
                    {activeFile}
                    {fileDirty ? " · unsaved" : ""}
                  </span>
                  <button
                    type="button"
                    className="shilp-btn shilp-btn--xs"
                    disabled={!fileDirty || fileLoading}
                    onClick={() => void handleSaveFile()}
                  >
                    {fileLoading ? "Saving…" : "Save"}
                  </button>
                </div>
                <textarea
                  className="shilp-code-area"
                  spellCheck={false}
                  value={fileContent}
                  onChange={(e) => {
                    setFileContent(e.target.value);
                    setFileDirty(true);
                  }}
                />
              </div>
            )}
          </div>
        )}
      </div>

      <div className="shilp-drawer-footer">
        <span className="shilp-muted shilp-mono" style={{ fontSize: 11.5 }}>
          Base: {targetBase}
        </span>
        <button
          type="button"
          className="shilp-btn shilp-btn--sm"
          disabled={isDisabled}
          onClick={() => void handleRender()}
          title={`Render "${selectedComposition}" (${renderMode}) and commit new version`}
        >
          <FilmIcon size={12} />
          <span>Render</span>
        </button>
      </div>
    </div>
  );
}
