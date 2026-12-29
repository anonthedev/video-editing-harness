import { Button } from "@hyperframes/studio/ui";
import { useMemo, useState } from "react";
import type { StudioVersionTreeNodeInfo } from "../../shared/types.js";
import { studioApi } from "../api.js";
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
        <div className="veh-empty">Loading version tree…</div>
      </div>
    );
  }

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
      <div className="veh-panel-toolbar">
        <span className="veh-mono" style={{ fontSize: 12 }}>
          Head: <strong>{state.versions.headId}</strong>
        </span>
        <span className="veh-muted" style={{ fontSize: 11 }}>
          ({state.versionNodes.length} versions)
        </span>
        <div className="veh-spacer" />
        {branchBaseVersionId && (
          <>
            <span className="veh-pill veh-pill--amber">
              Branching from {branchBaseVersionId}
            </span>
            <button
              type="button"
              className="veh-btn veh-btn--sm"
              onClick={() => setBranchBaseVersionId(null)}
            >
              Clear
            </button>
          </>
        )}
      </div>

      <div className="veh-panel-body">
        {panelError && <div className="veh-error-banner">{panelError}</div>}

        {rows.map(({ node, depth }) => {
          const isHead = node.id === state.versions.headId;
          const isRoot = node.id === "v0";
          const isBranchBase = branchBaseVersionId === node.id;
          const deleteReason = isRoot
            ? "Cannot delete root version `v0`."
            : isHead
              ? "Checkout another version before deleting the active head."
              : undefined;

          return (
            <div
              key={node.id}
              className={`veh-version-card ${isHead ? "veh-version-card--head" : ""} ${isBranchBase ? "veh-version-card--branch" : ""}`}
              style={{ marginLeft: Math.min(depth, 6) * 14 }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <span className="veh-mono" style={{ fontWeight: 700 }}>
                  {isHead ? `* ${node.id}` : node.id}
                </span>
                <span className="veh-pill">{node.kind}</span>
                {isHead && (
                  <span className="veh-pill veh-pill--accent">HEAD</span>
                )}
                {node.label && (
                  <span className="veh-pill veh-pill--emerald">
                    {node.label}
                  </span>
                )}
                <span className="veh-muted veh-mono" style={{ fontSize: 11 }}>
                  {(node.metadata.durationMs / 1000).toFixed(2)}s ·{" "}
                  {node.metadata.width}×{node.metadata.height}
                </span>
                <span
                  className={`veh-pill ${node.transcriptAligned ? "" : "veh-pill--amber"}`}
                  style={{ fontSize: 10 }}
                >
                  {node.transcriptAligned ? "aligned" : "unaligned"}
                </span>
              </div>

              {node.reason && (
                <div
                  className="veh-muted"
                  style={{ fontSize: 11, marginTop: 4 }}
                >
                  {node.reason}
                </div>
              )}

              {editingLabelId === node.id ? (
                <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
                  <input
                    className="veh-input"
                    style={{ flex: 1 }}
                    value={labelDraft}
                    placeholder="Version label (empty clears)"
                    onChange={(e) => setLabelDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        void handleSaveLabel(node.id);
                      } else if (e.key === "Escape") {
                        setEditingLabelId(null);
                      }
                    }}
                  />
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={isDisabled}
                    onClick={() => void handleSaveLabel(node.id)}
                  >
                    Save
                  </Button>
                  <button
                    type="button"
                    className="veh-btn veh-btn--sm"
                    onClick={() => setEditingLabelId(null)}
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="veh-btn veh-btn--sm"
                    disabled={isDisabled || isHead}
                    onClick={() => void handleCheckout(node.id)}
                  >
                    Checkout
                  </button>
                  <button
                    type="button"
                    className={`veh-btn veh-btn--sm ${isBranchBase ? "veh-btn--active" : ""}`}
                    disabled={isDisabled}
                    onClick={() =>
                      setBranchBaseVersionId(isBranchBase ? null : node.id)
                    }
                  >
                    {isBranchBase ? "Branch base" : "Branch from"}
                  </button>
                  <button
                    type="button"
                    className="veh-btn veh-btn--sm"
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
                        className="veh-btn veh-btn--sm veh-btn--danger"
                        disabled={isDisabled}
                        onClick={() => void handleDelete(node.id)}
                      >
                        Confirm delete
                      </button>
                      <button
                        type="button"
                        className="veh-btn veh-btn--sm"
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="veh-btn veh-btn--sm veh-btn--danger"
                      disabled={isDisabled || Boolean(deleteReason)}
                      title={deleteReason}
                      onClick={() => setConfirmDeleteId(node.id)}
                    >
                      Delete
                    </button>
                  )}
                </div>
              )}

              {deleteReason && (
                <div className="veh-muted" style={{ fontSize: 10, marginTop: 4 }}>
                  {deleteReason}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
