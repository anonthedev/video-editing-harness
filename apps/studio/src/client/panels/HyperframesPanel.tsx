import type { HyperframesRenderMode, HyperframesTemplate } from "@veh/core";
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
  LayersIcon,
  RefreshIcon,
  ShieldCheckIcon,
  SparklesIcon,
} from "../components/Icons.js";
import { useStudioStore } from "../store.js";

const TEMPLATE_CARDS: Array<{
  id: HyperframesTemplate;
  title: string;
  badge: string;
  description: string;
}> = [
  {
    id: "overlay",
    title: "Kinetic Captions",
    badge: "overlay",
    description:
      "Transparent animated captions & callouts composited over your talking-head video.",
  },
  {
    id: "pip",
    title: "Face Bubble + Demo",
    badge: "pip",
    description:
      "Full-screen app or B-roll showcase with your face tracked in a circular bubble.",
  },
  {
    id: "blank",
    title: "Custom Motion Scene",
    badge: "blank",
    description:
      "Blank HTML/CSS/GSAP canvas for animated intros, outros, or title cards.",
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
  const [panelError, setPanelError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const activeComp = state?.compositions.find(
    (c) => c.name === selectedComposition,
  );

  // Reset file viewer when composition changes.
  useEffect(() => {
    setActiveFile(null);
    setFileContent("");
    setFileDirty(false);
  }, [selectedComposition]);

  if (!state) {
    return (
      <div className="veh-panel">
        <div className="veh-empty">Loading Captions &amp; Motion…</div>
      </div>
    );
  }

  if (state.isEmpty) {
    return (
      <div className="veh-panel">
        <div className="veh-panel-body">
          <div className="veh-empty">
            <strong>Add a source video first</strong>
            <span>
              Once your footage is loaded, scaffold synced kinetic captions,
              PiP demos, or animated motion scenes here.
            </span>
          </div>
        </div>
      </div>
    );
  }

  const isDisabled = busy || Boolean(state.activeJob);
  const isLivePreview = previewMode === "hyperframes";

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
      setRenderMode(newTemplate === "pip" || newTemplate === "blank" ? "composition" : "overlay");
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
    if (!selectedComposition) {
      return;
    }
    setPanelError(null);
    setBusy(true);
    try {
      const res = await studioApi.syncHyperframes(
        selectedComposition,
        branchBaseVersionId ?? undefined,
      );
      applyServerState(res.state);
      bumpHfPreviewRevision();
      setToast({
        kind: "success",
        text: "Synced latest video, transcript words & face anchor.",
      });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRunCheck = async () => {
    if (!selectedComposition) {
      return;
    }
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
          ? "Composition check passed — ready to export."
          : `Found ${res.result.lintErrorCount + res.result.checkErrorCount} error(s).`,
      });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRender = async () => {
    if (!selectedComposition) {
      return;
    }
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
        text: `Exported & committed ${res.state.activeVersion?.id ?? "new version"}.`,
      });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleOpenFile = async (relPath: string) => {
    if (!selectedComposition) {
      return;
    }
    setPanelError(null);
    setFileLoading(true);
    try {
      const res = await studioApi.readHyperframesFile(selectedComposition, relPath);
      setActiveFile(res.filePath);
      setFileContent(res.content);
      setFileDirty(false);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setFileLoading(false);
    }
  };

  const handleSaveFile = async () => {
    if (!selectedComposition || !activeFile) {
      return;
    }
    setPanelError(null);
    setFileLoading(true);
    try {
      await studioApi.writeHyperframesFile(
        selectedComposition,
        activeFile,
        fileContent,
      );
      setFileDirty(false);
      bumpHfPreviewRevision();
      setToast({ kind: "success", text: `Saved ${activeFile} & reloaded preview.` });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setFileLoading(false);
    }
  };

  if (state.compositions.length === 0 || showCreateForm) {
    return (
      <div className="veh-panel">
        <div className="veh-panel-body veh-hf-body">
          {panelError && <div className="veh-error-banner">{panelError}</div>}

          <div className="veh-hf-intro">
            <div className="veh-hf-intro-head">
              <LayersIcon size={15} />
              <strong>
                {state.compositions.length === 0
                  ? "Captions & Motion Graphics"
                  : "New Composition"}
              </strong>
              {state.compositions.length > 0 && (
                <button
                  type="button"
                  className="veh-btn veh-btn--ghost veh-btn--xs"
                  style={{ marginLeft: "auto" }}
                  onClick={() => setShowCreateForm(false)}
                >
                  Cancel
                </button>
              )}
            </div>
            <p className="veh-hf-intro-sub">
              Pick a starting layout synced to your video &amp; word timings, or
              ask Agent Chat to design it for you.
            </p>
          </div>

          <div className="veh-hf-template-grid">
            {TEMPLATE_CARDS.map((tpl) => {
              const selected = newTemplate === tpl.id;
              return (
                <button
                  key={tpl.id}
                  type="button"
                  className={`veh-hf-tpl-card ${selected ? "veh-hf-tpl-card--selected" : ""}`}
                  onClick={() => setNewTemplate(tpl.id)}
                >
                  <div className="veh-hf-tpl-top">
                    <span className="veh-hf-tpl-title">{tpl.title}</span>
                    <span className="veh-pill">{tpl.badge}</span>
                  </div>
                  <span className="veh-hf-tpl-desc">{tpl.description}</span>
                </button>
              );
            })}
          </div>

          <div className="veh-hf-create-row">
            <input
              className="veh-input"
              aria-label="Composition name"
              style={{ width: 140 }}
              value={newName}
              placeholder="main"
              onChange={(e) => setNewName(e.target.value)}
            />
            <button
              type="button"
              className="veh-btn veh-btn--primary"
              disabled={isDisabled}
              onClick={() => void handleCreateComposition()}
            >
              Create &amp; preview
            </button>
            <button
              type="button"
              className="veh-btn veh-btn--ghost"
              disabled={isDisabled}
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
    <div className="veh-panel">
      <div className="veh-panel-toolbar">
        <select
          className="veh-select"
          aria-label="Composition"
          value={selectedComposition ?? ""}
          onChange={(e) => setSelectedComposition(e.target.value)}
        >
          {state.compositions.map((c) => (
            <option key={c.name} value={c.name}>
              {c.name}
            </option>
          ))}
        </select>

        <button
          type="button"
          className="veh-btn veh-btn--sm"
          disabled={isDisabled}
          onClick={() => setShowCreateForm(true)}
        >
          + New
        </button>

        <button
          type="button"
          className={`veh-btn veh-btn--sm ${isLivePreview ? "veh-btn--active" : ""}`}
          onClick={() =>
            setPreviewMode(isLivePreview ? "committed" : "hyperframes", true)
          }
          title="Toggle live interactive HyperFrames preview in the main stage"
        >
          <EyeIcon size={12} />
          <span>{isLivePreview ? "Previewing live" : "Preview live"}</span>
        </button>

        <div className="veh-spacer" />

        <div className="veh-segmented" role="group" aria-label="Render mode">
          <button
            type="button"
            className={`veh-seg-btn ${renderMode === "overlay" ? "veh-seg-btn--active" : ""}`}
            onClick={() => setRenderMode("overlay")}
            title="Render transparent captions/graphics layered over your active video"
          >
            Overlay
          </button>
          <button
            type="button"
            className={`veh-seg-btn ${renderMode === "composition" ? "veh-seg-btn--active" : ""}`}
            onClick={() => setRenderMode("composition")}
            title="Render the full HyperFrames canvas (for PiP demos or standalone scenes)"
          >
            Full scene
          </button>
        </div>
      </div>

      <div className="veh-panel-body veh-hf-body">
        {panelError && <div className="veh-error-banner">{panelError}</div>}

        {/* Guided 3-step export pipeline */}
        <div className="veh-hf-pipeline">
          <button
            type="button"
            className="veh-hf-step-btn"
            disabled={isDisabled}
            onClick={() => void handleSyncContext()}
            title="Refresh media/base.mp4, projected word timestamps, and face position from the active version"
          >
            <span className="veh-hf-step-num">1</span>
            <RefreshIcon size={12} />
            <span className="veh-hf-step-text">
              <strong>Sync video &amp; words</strong>
              <small>Update context from {state.activeVersion?.id ?? "v0"}</small>
            </span>
          </button>

          <button
            type="button"
            className={`veh-hf-step-btn ${
              hfCheckResult
                ? hfCheckResult.ok
                  ? "veh-hf-step-btn--ok"
                  : "veh-hf-step-btn--err"
                : ""
            }`}
            disabled={isDisabled}
            onClick={() => void handleRunCheck()}
            title="Run HyperFrames lint and headless browser check before rendering"
          >
            <span className="veh-hf-step-num">2</span>
            {hfCheckResult ? (
              hfCheckResult.ok ? (
                <CheckIcon size={12} />
              ) : (
                <AlertIcon size={12} />
              )
            ) : (
              <ShieldCheckIcon size={12} />
            )}
            <span className="veh-hf-step-text">
              <strong>
                {hfCheckResult
                  ? hfCheckResult.ok
                    ? "Check passed"
                    : `${checkTotalErrors} error${checkTotalErrors === 1 ? "" : "s"}`
                  : "Check layout"}
              </strong>
              <small>
                {hfCheckResult
                  ? `${checkTotalWarnings} warning${checkTotalWarnings === 1 ? "" : "s"}`
                  : "Verify HTML & timing"}
              </small>
            </span>
          </button>

          <button
            type="button"
            className="veh-hf-step-btn veh-hf-step-btn--primary"
            disabled={isDisabled}
            onClick={() => void handleRender()}
            title={`Render "${selectedComposition}" in ${renderMode} mode and commit a new video version`}
          >
            <span className="veh-hf-step-num">3</span>
            <FilmIcon size={12} />
            <span className="veh-hf-step-text">
              <strong>Export to video</strong>
              <small>
                {renderMode === "overlay"
                  ? "Layer over video"
                  : "Render full canvas"}
              </small>
            </span>
          </button>
        </div>

        {/* Secondary options & Quick Agent actions */}
        <div className="veh-hf-meta-row">
          <label className="veh-check-label">
            <input
              type="checkbox"
              checked={preserveAudio}
              onChange={(e) => setPreserveAudio(e.target.checked)}
            />
            <span>Keep original voice audio</span>
          </label>

          <div className="veh-hf-quick-actions">
            <button
              type="button"
              className="veh-pill-btn"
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
                className="veh-pill-btn veh-pill-btn--danger"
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
                <span>Fix errors with Agent</span>
              </button>
            )}

            {hfCheckResult && hfCheckResult.diagnostics.length > 0 && (
              <button
                type="button"
                className="veh-pill-btn"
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
                className={`veh-pill-btn ${showFiles ? "veh-pill-btn--active" : ""}`}
                onClick={() => setShowFiles((v) => !v)}
              >
                <CodeIcon size={11} />
                <span>Files ({activeComp.files.length})</span>
              </button>
            )}
          </div>
        </div>

        {/* Collapsible diagnostics */}
        {showDiagnostics && hfCheckResult && hfCheckResult.diagnostics.length > 0 && (
          <div
            className={hfCheckResult.ok ? "veh-info-banner" : "veh-error-banner"}
            style={{ flexDirection: "column", alignItems: "stretch", marginBottom: 0 }}
          >
            {hfCheckResult.diagnostics.map((d, i) => (
              <div key={i} className="veh-mono" style={{ fontSize: 11 }}>
                [{d.source}:{d.severity}] {d.code ? `${d.code}: ` : ""}
                {d.message}
              </div>
            ))}
          </div>
        )}

        {/* Collapsible file inspector / editor */}
        {showFiles && activeComp && (
          <div className="veh-hf-files-drawer">
            <div className="veh-hf-file-tabs">
              {activeComp.files.map((file) => (
                <button
                  key={file}
                  type="button"
                  className={`veh-hf-file-tab ${activeFile === file ? "veh-hf-file-tab--active" : ""}`}
                  onClick={() => void handleOpenFile(file)}
                >
                  {file}
                </button>
              ))}
            </div>
            {activeFile && (
              <div className="veh-hf-editor">
                <div className="veh-hf-editor-bar">
                  <span className="veh-mono" style={{ fontSize: 11 }}>
                    compositions/{activeComp.name}/{activeFile}
                  </span>
                  <button
                    type="button"
                    className="veh-btn veh-btn--primary veh-btn--xs"
                    disabled={!fileDirty || fileLoading}
                    onClick={() => void handleSaveFile()}
                  >
                    {fileLoading ? "Saving…" : "Save & reload preview"}
                  </button>
                </div>
                <textarea
                  className="veh-hf-code-area"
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
    </div>
  );
}
