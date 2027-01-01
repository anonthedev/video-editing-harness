import { useRef } from "react";
import { AlertIcon, XIcon } from "./Icons.js";
import { useModalDialog } from "./useModalDialog.js";

export function CheckoutConfirmModal({
  targetVersionId,
  currentHeadId,
  onConfirm,
  onCancel,
}: {
  targetVersionId: string;
  currentHeadId: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalDialog(dialogRef, onCancel);

  return (
    <div className="shilp-modal-backdrop" onMouseDown={onCancel}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="shilp-modal shilp-modal--xs"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={`Check out ${targetVersionId}`}
      >
        <div className="shilp-modal-header">
          <div className="shilp-modal-title">
            <AlertIcon size={14} className="shilp-ink-mark" />
            <span>Unrendered EDL changes</span>
          </div>
          <button
            type="button"
            className="shilp-icon-btn"
            onClick={onCancel}
            aria-label="Cancel checkout"
          >
            <XIcon size={14} />
          </button>
        </div>

        <div className="shilp-modal-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <p className="shilp-modal-copy">
            Checking out <strong className="shilp-mono">{targetVersionId}</strong> moves
            HEAD from <strong className="shilp-mono">{currentHeadId}</strong> and
            replaces your working EDL with that version&apos;s snapshot.
          </p>
          <div className="shilp-modal-footer-actions">
            <button type="button" className="shilp-btn" onClick={onCancel}>
              Cancel
            </button>
            <button
              type="button"
              className="shilp-btn shilp-btn--primary"
              onClick={onConfirm}
            >
              Check out {targetVersionId}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
