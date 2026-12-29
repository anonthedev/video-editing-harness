import { Button } from "@hyperframes/studio/ui";
import type { HyperframesRenderMode, HyperframesTemplate } from "@veh/core";
import { useState } from "react";
import { studioApi } from "../api.js";
import { useStudioStore } from "../store.js";

export function HyperframesPanel() {
  const state = useStudioStore((s) => s.state);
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

  const [newName, setNewName] = useState("main");
  const [newTemplate, setNewTemplate] = useState<HyperframesTemplate>("overlay");
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [renderMode, setRenderMode] = useState<HyperframesRenderMode>("overlay");
  const [preserveAudio, setPreserveAudio] = useState(true);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const activeComp = state?.compositions.find(
    (c) => c.name === selectedComposition,
  );

  if (!state) {
    return (
      <div className="veh-panel">
        <div className="veh-empty">Loading HyperFrames…</div>
      </div>
    );
  }

  const isDisabled = busy || Boolean(state.activeJob);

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
      setShowCreateForm(false);
      setPreviewMode("hyperframes", true);
      bumpHfPreviewRevision();
      setToast({
        kind: "success",
        text: `Created composition "${res.result.compositionName}".`,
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
      setToast({ kind: "success", text: "Synced context.json & media links." });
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
        text: `Committed ${res.state.activeVersion.id} (hyperframes).`,
      });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (state.compositions.length === 0 || showCreateForm) {
    return (
      <div className="veh-panel">
        <div className="veh-panel-body">
          {panelError && <div className="veh-error-banner">{panelError}</div>}
          <div className="veh-empty">
            <strong>
              {state.compositions.length === 0
                ? "No HyperFrames compositions yet"
                : "Create HyperFrames composition"}
            </strong>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
              <input
                className="veh-input"
                aria-label="Composition name"
                value={newName}
                placeholder="main"
                onChange={(e) => setNewName(e.target.value)}
              />
              <select
                className="veh-select"
                aria-label="Composition template"
                value={newTemplate}
                onChange={(e) =>
                  setNewTemplate(e.target.value as HyperframesTemplate)
                }
              >
                <option value="overlay">overlay (kinetic captions)</option>
                <option value="pip">pip (face bubble + app demo)</option>
                <option value="blank">blank</option>
              </select>
              <Button
                size="sm"
                variant="primary"
                disabled={isDisabled}
                onClick={() => void handleCreateComposition()}
              >
                Create composition
              </Button>
              {state.compositions.length > 0 && (
                <button
                  type="button"
                  className="veh-btn veh-btn--sm"
                  onClick={() => setShowCreateForm(false)}
                >
                  Cancel
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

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
          className="veh-btn veh-btn--sm"
          disabled={isDisabled}
          onClick={() => void handleSyncContext()}
        >
          Sync context
        </button>

        <button
          type="button"
          className="veh-btn veh-btn--sm"
          onClick={() => setPreviewMode("hyperframes", true)}
        >
          Live preview
        </button>

        <button
          type="button"
          className="veh-btn veh-btn--sm"
          disabled={isDisabled}
          onClick={() => void handleRunCheck()}
        >
          Run check
        </button>

        <div className="veh-spacer" />

        <select
          className="veh-select"
          aria-label="Render mode"
          value={renderMode}
          onChange={(e) =>
            setRenderMode(e.target.value as HyperframesRenderMode)
          }
        >
          <option value="overlay">overlay</option>
          <option value="composition">composition</option>
        </select>

        <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11 }}>
          <input
            type="checkbox"
            checked={preserveAudio}
            onChange={(e) => setPreserveAudio(e.target.checked)}
          />
          Audio
        </label>

        <Button
          size="sm"
          variant="primary"
          disabled={isDisabled}
          onClick={() => void handleRender()}
        >
          Render
        </Button>
      </div>

      <div className="veh-panel-body" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {panelError && <div className="veh-error-banner">{panelError}</div>}

        {activeComp && (
          <div className="veh-card" style={{ marginBottom: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <strong className="veh-mono">compositions/{activeComp.name}/</strong>
              <span className="veh-pill">{activeComp.files.length} files</span>
              <span className="veh-muted" style={{ fontSize: 11 }}>
                Ask Agent Chat to author captions, PiP layouts, or motion tweaks,
                then preview live and render here.
              </span>
            </div>
          </div>
        )}

        {hfCheckResult && (
          <div
            className={
              hfCheckResult.ok ? "veh-info-banner" : "veh-error-banner"
            }
            style={{
              flexDirection: "column",
              alignItems: "stretch",
              marginBottom: 0,
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <strong>
                Check ({hfCheckResult.compositionName}):{" "}
                {hfCheckResult.ok ? "PASS" : "FAIL"}
              </strong>
              <span className="veh-mono" style={{ fontSize: 11 }}>
                lint {hfCheckResult.lintErrorCount}E/{hfCheckResult.lintWarningCount}W ·
                check {hfCheckResult.checkErrorCount}E/{hfCheckResult.checkWarningCount}W
              </span>
            </div>
            {hfCheckResult.diagnostics.map((d, i) => (
              <div key={i} className="veh-mono" style={{ fontSize: 11 }}>
                [{d.source}:{d.severity}] {d.code ? `${d.code}: ` : ""}
                {d.message}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
