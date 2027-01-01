import { useEffect, useMemo, useState } from "react";
import { studioApi } from "../api.js";
import { useStudioStore } from "../store.js";
import {
  buildVersionGraphRows,
  formatShortDuration,
  formatVersionKind,
} from "../timecode.js";

const LANE_WIDTH = 14;
const GRAPH_PAD = 10;

export function VersionTreePanel() {
  const state = useStudioStore((s) => s.state);
  const branchBaseVersionId = useStudioStore((s) => s.branchBaseVersionId);
  const setBranchBaseVersionId = useStudioStore((s) => s.setBranchBaseVersionId);
  const openCompare = useStudioStore((s) => s.openCompare);
  const requestCheckoutVersion = useStudioStore((s) => s.requestCheckoutVersion);
  const applyServerState = useStudioStore((s) => s.applyServerState);
  const setToast = useStudioStore((s) => s.setToast);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingLabelId, setEditingLabelId] = useState<string | null>(null);
  const [labelDraft, setLabelDraft] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const headId = state?.versions?.headId ?? null;

  useEffect(() => {
    if (headId && !selectedId) {
      setSelectedId(headId);
    }
  }, [headId, selectedId]);

  const rows = useMemo(
    () => (state ? buildVersionGraphRows(state.versionNodes, headId) : []),
    [state, headId],
  );

  if (!state) {
    return (
      <div className="shilp-panel">
        <div className="shilp-empty">Loading history…</div>
      </div>
    );
  }

  if (!state.versions || state.versionNodes.length === 0) {
    return (
      <div className="shilp-panel">
        <div className="shilp-drawer-header">
          <span className="shilp-drawer-title">History</span>
        </div>
        <div className="shilp-panel-body">
          <div className="shilp-empty">
            <strong>No versions yet</strong>
            <span>
              Add a source video to create <code>v0</code> and track every
              non-destructive edit.
            </span>
          </div>
        </div>
      </div>
    );
  }

  const isDisabled = busy || Boolean(state.activeJob);
  const graphColWidth = Math.max(
    24,
    GRAPH_PAD * 2 + (rows[0]?.maxLane ?? 0) * LANE_WIDTH + 4,
  );

  const handleSaveLabel = async (versionId: string) => {
    setPanelError(null);
    setBusy(true);
    try {
      const res = await studioApi.labelVersion(versionId, labelDraft.trim());
      applyServerState(res.state);
      setEditingLabelId(null);
      setToast({ kind: "success", text: `Updated label for ${versionId}.` });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (versionId: string) => {
    setPanelError(null);
    setBusy(true);
    try {
      const res = await studioApi.deleteVersion(versionId);
      applyServerState(res.state);
      setConfirmDeleteId(null);
      if (selectedId === versionId) {
        setSelectedId(res.state.versions?.headId ?? null);
      }
      setToast({ kind: "info", text: `Deleted ${versionId}.` });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="shilp-panel">
      <div className="shilp-drawer-header">
        <span className="shilp-drawer-title">History</span>
        <span className="shilp-muted shilp-mono" style={{ fontSize: 11.5 }}>
          {state.versionNodes.length}v
        </span>
        <div className="shilp-spacer" />
        {branchBaseVersionId && (
          <span className="shilp-chip shilp-chip--mark">
            <span>from {branchBaseVersionId}</span>
            <button
              type="button"
              className="shilp-chip-clear"
              onClick={() => setBranchBaseVersionId(null)}
              aria-label="Clear branch base"
            >
              ×
            </button>
          </span>
        )}
      </div>

      <div className="shilp-panel-body shilp-history-body">
        {panelError && <div className="shilp-error-banner">{panelError}</div>}

        <div className="shilp-history-list" role="list">
          {rows.map((row) => {
            const {
              node,
              lane,
              incomingTop,
              outgoingBottom,
              forkOutLanes,
              passThroughLanes,
              bottomLanes,
            } = row;
            const isHead = node.id === headId;
            const isRoot = node.id === "v0";
            const isBranchBase = branchBaseVersionId === node.id;
            const isSelected = selectedId === node.id;
            const deleteReason = isRoot
              ? "Cannot delete root version `v0`."
              : isHead
                ? "Checkout another version before deleting the active head."
                : null;
            const cx = GRAPH_PAD + lane * LANE_WIDTH;

            return (
              <div
                key={node.id}
                role="listitem"
                className={[
                  "shilp-history-item",
                  isSelected ? "shilp-history-item--selected" : "",
                  isHead ? "shilp-history-item--head" : "",
                  isBranchBase ? "shilp-history-item--branch" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
              >
                <button
                  type="button"
                  className="shilp-history-row"
                  aria-expanded={isSelected}
                  onClick={() => {
                    setSelectedId(node.id);
                    setConfirmDeleteId(null);
                  }}
                >
                  {/* Truthful git-log branch graph gutter */}
                  <svg
                    className="shilp-graph-gutter"
                    width={graphColWidth}
                    height="46"
                    viewBox={`0 0 ${graphColWidth} 46`}
                    aria-hidden="true"
                  >
                    {passThroughLanes.map((l) => {
                      const px = GRAPH_PAD + l * LANE_WIDTH;
                      return (
                        <line
                          key={`pt-${l}`}
                          x1={px}
                          y1={0}
                          x2={px}
                          y2={46}
                          stroke="rgba(255,255,255,0.22)"
                          strokeWidth="1"
                        />
                      );
                    })}
                    {incomingTop && (
                      <line
                        x1={cx}
                        y1={0}
                        x2={cx}
                        y2={17}
                        stroke="rgba(255,255,255,0.28)"
                        strokeWidth="1"
                      />
                    )}
                    {outgoingBottom && (
                      <line
                        x1={cx}
                        y1={25}
                        x2={cx}
                        y2={46}
                        stroke="rgba(255,255,255,0.28)"
                        strokeWidth="1"
                      />
                    )}
                    {forkOutLanes.map((targetLane) => {
                      const tx = GRAPH_PAD + targetLane * LANE_WIDTH;
                      return (
                        <path
                          key={`fork-${targetLane}`}
                          d={`M ${cx} 25 C ${cx} 36, ${tx} 32, ${tx} 46`}
                          fill="none"
                          stroke="rgba(255,255,255,0.22)"
                          strokeWidth="1"
                        />
                      );
                    })}
                    <circle
                      cx={cx}
                      cy={21}
                      r={isHead ? 4 : 3.5}
                      fill={isHead ? "#F0F0F0" : "#161616"}
                      stroke={
                        isBranchBase
                          ? "#E0A84E"
                          : isHead
                            ? "#F0F0F0"
                            : "rgba(255,255,255,0.56)"
                      }
                      strokeWidth="1.5"
                    />
                  </svg>

                  <div className="shilp-history-content">
                    <div className="shilp-history-line1">
                      <span className="shilp-mono shilp-history-id">{node.id}</span>
                      <span className="shilp-history-title">
                        {node.label || formatVersionKind(node.kind)}
                      </span>
                      {isHead && <span className="shilp-head-tag">HEAD</span>}
                      {isBranchBase && (
                        <span className="shilp-chip shilp-chip--mark">base</span>
                      )}
                      <span className="shilp-history-dur shilp-mono">
                        {formatShortDuration(node.metadata.durationMs)}
                      </span>
                    </div>

                    <div className="shilp-history-line2">
                      <span className="shilp-history-reason">
                        {node.label
                          ? `${formatVersionKind(node.kind)}${node.reason ? ` · ${node.reason}` : ""}`
                          : (node.reason || formatVersionKind(node.kind))}
                      </span>
                      <span className="shilp-history-dim shilp-mono">
                        {node.metadata.width}×{node.metadata.height}
                        {" · "}
                        {node.transcriptAligned ? "aligned" : "unaligned"}
                      </span>
                    </div>
                  </div>
                </button>

                {/* Stable selected-row action strip with continuous rail pass-through */}
                {isSelected && (
                  <div className="shilp-history-drawer-wrap">
                    <svg
                      className="shilp-graph-gutter shilp-graph-gutter--stretch"
                      width={graphColWidth}
                      preserveAspectRatio="none"
                      viewBox={`0 0 ${graphColWidth} 100`}
                      aria-hidden="true"
                    >
                      {bottomLanes.map((l) => {
                        const px = GRAPH_PAD + l * LANE_WIDTH;
                        return (
                          <line
                            key={`ext-${l}`}
                            x1={px}
                            y1={0}
                            x2={px}
                            y2={100}
                            stroke="rgba(255,255,255,0.22)"
                            strokeWidth="1"
                            vectorEffect="non-scaling-stroke"
                          />
                        );
                      })}
                    </svg>

                    <div className="shilp-history-drawer">
                      {node.reason && (
                        <div className="shilp-history-full-reason">{node.reason}</div>
                      )}

                      {editingLabelId === node.id ? (
                        <div className="shilp-history-label-edit">
                          <input
                            className="shilp-input shilp-input--compact"
                            style={{ flex: 1 }}
                            value={labelDraft}
                            placeholder="Label (empty clears)"
                            autoFocus
                            onChange={(e) => setLabelDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                void handleSaveLabel(node.id);
                              } else if (e.key === "Escape") {
                                setEditingLabelId(null);
                              }
                            }}
                          />
                          <button
                            type="button"
                            className="shilp-btn shilp-btn--xs"
                            disabled={isDisabled}
                            onClick={() => void handleSaveLabel(node.id)}
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            className="shilp-btn shilp-btn--ghost shilp-btn--xs"
                            onClick={() => setEditingLabelId(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      ) : confirmDeleteId === node.id ? (
                        <div className="shilp-history-delete-confirm">
                          <span style={{ fontSize: 11.5 }}>
                            Delete <strong>{node.id}</strong> from disk?
                            {node.children.length > 0
                              ? ` Reparents ${node.children.length} child${node.children.length === 1 ? "" : "ren"} to ${node.parentId ?? "v0"}.`
                              : ""}
                          </span>
                          <div className="shilp-history-actions">
                            <button
                              type="button"
                              className="shilp-btn shilp-btn--danger shilp-btn--xs"
                              disabled={isDisabled}
                              onClick={() => void handleDelete(node.id)}
                            >
                              Delete {node.id}
                            </button>
                            <button
                              type="button"
                              className="shilp-btn shilp-btn--ghost shilp-btn--xs"
                              onClick={() => setConfirmDeleteId(null)}
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="shilp-history-actions">
                          <button
                            type="button"
                            className="shilp-btn shilp-btn--xs"
                            disabled={isDisabled || isHead}
                            onClick={() => void requestCheckoutVersion(node.id)}
                          >
                            {isHead ? "Active" : "Check out"}
                          </button>
                          <button
                            type="button"
                            className={`shilp-btn shilp-btn--xs ${isBranchBase ? "shilp-btn--active" : ""}`}
                            disabled={isDisabled}
                            onClick={() =>
                              setBranchBaseVersionId(isBranchBase ? null : node.id)
                            }
                          >
                            {isBranchBase ? "Branching" : "Branch"}
                          </button>
                          {!isHead && state.versionNodes.length >= 2 && headId && (
                            <button
                              type="button"
                              className="shilp-btn shilp-btn--ghost shilp-btn--xs"
                              disabled={isDisabled}
                              onClick={() => openCompare(node.id, headId)}
                            >
                              Compare
                            </button>
                          )}
                          <button
                            type="button"
                            className="shilp-btn shilp-btn--ghost shilp-btn--xs"
                            disabled={isDisabled}
                            onClick={() => {
                              setEditingLabelId(node.id);
                              setLabelDraft(node.label ?? "");
                            }}
                          >
                            Label
                          </button>
                          <button
                            type="button"
                            className="shilp-btn shilp-btn--ghost shilp-btn--xs shilp-btn--danger-text"
                            disabled={isDisabled || Boolean(deleteReason)}
                            title={deleteReason ?? `Delete ${node.id}`}
                            onClick={() => setConfirmDeleteId(node.id)}
                          >
                            Delete
                          </button>
                        </div>
                      )}

                      {deleteReason && (
                        <div className="shilp-history-delete-note">{deleteReason}</div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
