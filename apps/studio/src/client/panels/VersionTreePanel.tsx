import { useMemo, useState } from "react";
import type { StudioVersionTreeNodeInfo } from "../../shared/types.js";
import { studioApi } from "../api.js";
import { GitBranchIcon } from "../components/Icons.js";
import { useStudioStore } from "../store.js";

interface FlatTreeRow {
  node: StudioVersionTreeNodeInfo;
  depth: number;
}

function flattenTree(nodes: StudioVersionTreeNodeInfo[]): FlatTreeRow[] {
  const byParent = new Map<string | null, StudioVersionTreeNodeInfo[]>();
  for (const node of nodes) {
    const list = byParent.get(node.parentId) ?? [];
    list.push(node);
    byParent.set(node.parentId, list);
  }
  const rows: FlatTreeRow[] = [];
  const visit = (parentId: string | null, depth: number) => {
    const children = byParent.get(parentId) ?? [];
    for (const child of children) {
      rows.push({ node: child, depth });
      visit(child.id, depth + 1);
    }
  };
  visit(null, 0);
  return rows;
}

export function VersionTreePanel() {
  const state = useStudioStore((s) => s.state);
  const branchBaseVersionId = useStudioStore((s) => s.branchBaseVersionId);
  const setBranchBaseVersionId = useStudioStore((s) => s.setBranchBaseVersionId);
  const applyServerState = useStudioStore((s) => s.applyServerState);
  const setToast = useStudioStore((s) => s.setToast);

  const [editingLabelId, setEditingLabelId] = useState<string | null>(null);
  const [labelDraft, setLabelDraft] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const rows = useMemo(
    () => (state ? flattenTree(state.versionNodes) : []),
    [state],
  );

  if (!state) {
    return (
      <div className="veh-panel">
        <div className="veh-empty">Loading versions…</div>
      </div>
    );
  }

  if (!state.versions || state.versionNodes.length === 0) {
    return (
      <div className="veh-panel">
        <div className="veh-panel-body">
          <div className="veh-empty">
            <strong>No versions yet</strong>
            <span>
              Drop or upload a source video to initialize <code>v0</code> and
              track every non-destructive edit here.
            </span>
          </div>
        </div>
      </div>
    );
  }

  const headId = state.versions.headId;
  const isDisabled = busy || Boolean(state.activeJob);

  const handleCheckout = async (versionId: string) => {
    setPanelError(null);
    setBusy(true);
    try {
      const res = await studioApi.checkoutVersion(versionId);
      applyServerState(res.state, { preferCommitted: true });
      setToast({ kind: "success", text: `Checked out ${versionId}.` });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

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
      setToast({ kind: "info", text: `Deleted ${versionId}.` });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="veh-panel">
      <div className="veh-subbar">
        <GitBranchIcon size={12} />
        <span className="veh-mono">
          Head <strong>{headId}</strong>
        </span>
        <span className="veh-muted">· {state.versionNodes.length} versions</span>
        <div className="veh-spacer" />
        {branchBaseVersionId && (
          <span className="veh-pill veh-pill--amber">
            Branch: {branchBaseVersionId}
            <button
              type="button"
              className="veh-pill-close"
              onClick={() => setBranchBaseVersionId(null)}
            >
              ×
            </button>
          </span>
        )}
      </div>

      <div className="veh-panel-body">
        {panelError && <div className="veh-error-banner">{panelError}</div>}

        <div className="veh-version-list">
          {rows.map(({ node, depth }) => {
            const isHead = node.id === headId;
            const isRoot = node.id === "v0";
            const isBranchBase = branchBaseVersionId === node.id;
            const deleteReason = isRoot
              ? "Cannot delete source root v0"
              : isHead
                ? "Checkout another version before deleting active HEAD"
                : undefined;

            return (
              <div
                key={node.id}
                className={`veh-version-card ${isHead ? "veh-version-card--head" : ""} ${isBranchBase ? "veh-version-card--branch" : ""}`}
                style={{ marginLeft: Math.min(depth, 5) * 14 }}
              >
                <div className="veh-version-top">
                  <span
                    className={`veh-version-dot ${isHead ? "veh-version-dot--head" : ""}`}
                  />
                  <span className="veh-mono veh-version-id">{node.id}</span>
                  <span className="veh-pill">{node.kind}</span>
                  {isHead && (
                    <span className="veh-pill veh-pill--accent">HEAD</span>
                  )}
                  {node.label && (
                    <span className="veh-pill veh-pill--emerald">
                      {node.label}
                    </span>
                  )}
                  <span className="veh-muted veh-mono veh-version-meta">
                    {(node.metadata.durationMs / 1000).toFixed(1)}s ·{" "}
                    {node.metadata.width}×{node.metadata.height}
                  </span>
                </div>

                {node.reason && (
                  <div className="veh-version-reason">{node.reason}</div>
                )}

                {editingLabelId === node.id ? (
                  <div className="veh-version-actions">
                    <input
                      className="veh-input veh-input--compact"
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
                      className="veh-btn veh-btn--primary veh-btn--xs"
                      disabled={isDisabled}
                      onClick={() => void handleSaveLabel(node.id)}
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      className="veh-btn veh-btn--ghost veh-btn--xs"
                      onClick={() => setEditingLabelId(null)}
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <div className="veh-version-actions">
                    <button
                      type="button"
                      className="veh-btn veh-btn--xs"
                      disabled={isDisabled || isHead}
                      onClick={() => void handleCheckout(node.id)}
                    >
                      {isHead ? "Active" : "Checkout"}
                    </button>
                    <button
                      type="button"
                      className={`veh-btn veh-btn--xs ${isBranchBase ? "veh-btn--active" : ""}`}
                      disabled={isDisabled}
                      onClick={() =>
                        setBranchBaseVersionId(isBranchBase ? null : node.id)
                      }
                    >
                      {isBranchBase ? "Branching" : "Branch"}
                    </button>
                    <button
                      type="button"
                      className="veh-btn veh-btn--ghost veh-btn--xs"
                      disabled={isDisabled}
                      onClick={() => {
                        setEditingLabelId(node.id);
                        setLabelDraft(node.label ?? "");
                      }}
                    >
                      Label
                    </button>
                    {confirmDeleteId === node.id ? (
                      <>
                        <button
                          type="button"
                          className="veh-btn veh-btn--danger veh-btn--xs"
                          disabled={isDisabled}
                          onClick={() => void handleDelete(node.id)}
                        >
                          Confirm
                        </button>
                        <button
                          type="button"
                          className="veh-btn veh-btn--ghost veh-btn--xs"
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      !deleteReason && (
                        <button
                          type="button"
                          className="veh-btn veh-btn--ghost veh-btn--xs veh-btn--danger-text"
                          disabled={isDisabled}
                          onClick={() => setConfirmDeleteId(node.id)}
                        >
                          Delete
                        </button>
                      )
                    )}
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
