import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { StudioDoctorReport } from "../../shared/types.js";
import { studioApi } from "../api.js";
import {
  ActivityIcon,
  AlertIcon,
  CheckIcon,
  RefreshIcon,
  SpinnerIcon,
  XIcon,
} from "./Icons.js";
import { useModalDialog } from "./useModalDialog.js";

const STATUS_RANK = { fail: 0, warn: 1, ok: 2 } as const;

export function DoctorModal({ onClose }: { onClose: () => void }) {
  const [report, setReport] = useState<StudioDoctorReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const runCheck = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await studioApi.getDoctor();
      setReport(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalDialog(dialogRef, onClose);

  // Run once on mount (decoupled from onClose callback identity).
  useEffect(() => {
    void runCheck();
  }, [runCheck]);

  const sortedChecks = useMemo(() => {
    if (!report) return [];
    return [...report.checks].sort(
      (a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status],
    );
  }, [report]);

  return (
    <div className="shilp-modal-backdrop" onMouseDown={onClose}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="shilp-modal shilp-modal--md"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="System Health"
      >
        <div className="shilp-modal-header">
          <div className="shilp-modal-title">
            <ActivityIcon size={14} />
            <span>System Health</span>
            {report && (
              <span
                className={`shilp-chip ${report.summary.fail > 0 ? "shilp-chip--danger" : report.summary.warn > 0 ? "shilp-chip--mark" : "shilp-chip--ok"}`}
              >
                {report.summary.ok} ok · {report.summary.warn} warn ·{" "}
                {report.summary.fail} fail
              </span>
            )}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              className="shilp-btn shilp-btn--ghost shilp-btn--xs"
              disabled={loading}
              onClick={() => void runCheck()}
            >
              <RefreshIcon size={12} />
              <span>Re-check</span>
            </button>
            <button
              type="button"
              className="shilp-icon-btn"
              onClick={onClose}
              aria-label="Close diagnostics"
            >
              <XIcon size={14} />
            </button>
          </div>
        </div>

        <div className="shilp-modal-body">
          {error && <div className="shilp-error-banner">{error}</div>}
          {loading && !report ? (
            <div className="shilp-empty" style={{ padding: 36 }}>
              <SpinnerIcon size={18} />
              <span>Probing runtime, FFmpeg, GPU encoders, models &amp; agents…</span>
            </div>
          ) : report ? (
            <>
              <div className="shilp-doctor-meta shilp-mono">
                {report.platform}/{report.arch} · Node {report.nodeVersion} ·
                Encoder: <strong>{report.preferredEncoder}</strong>
              </div>
              <div className="shilp-doctor-list">
                {sortedChecks.map((c) => (
                  <div
                    key={c.id}
                    className={`shilp-doctor-row shilp-doctor-row--${c.status}`}
                  >
                    <span className="shilp-doctor-badge">
                      {c.status === "ok" ? (
                        <CheckIcon size={12} />
                      ) : (
                        <AlertIcon size={12} />
                      )}
                    </span>
                    <div className="shilp-doctor-info">
                      <div className="shilp-doctor-head">
                        <strong>{c.label}</strong>
                        <span className="shilp-doctor-summary">{c.summary}</span>
                      </div>
                      {c.detail && (
                        <div className="shilp-doctor-detail shilp-mono">
                          {c.detail}
                        </div>
                      )}
                      {c.fixHint && c.status !== "ok" && (
                        <div className="shilp-doctor-hint">Fix: {c.fixHint}</div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
