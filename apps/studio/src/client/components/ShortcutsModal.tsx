import { useRef } from "react";
import { XIcon } from "./Icons.js";
import { useModalDialog } from "./useModalDialog.js";

const SHORTCUT_GROUPS: Array<{
  title: string;
  items: Array<{ keys: string[]; label: string }>;
}> = [
  {
    title: "Playback",
    items: [
      { keys: ["Space"], label: "Play or pause" },
      { keys: ["←", "→"], label: "Step one frame" },
      { keys: ["Shift", "←/→"], label: "Jump 5 seconds" },
      { keys: ["Home", "End"], label: "Jump to start or end" },
      { keys: ["S"], label: "Toggle 9:16 safe zones" },
    ],
  },
  {
    title: "Workspace",
    items: [
      { keys: ["1", "–", "5"], label: "Switch tool (Script, Media, Audio, Motion, History)" },
      { keys: ["F"], label: "Toggle cinema focus mode" },
      { keys: ["Esc"], label: "Close menu, dialog, or focus mode" },
      { keys: ["?"], label: "Show keyboard shortcuts" },
    ],
  },
  {
    title: "Script",
    items: [
      { keys: ["C"], label: "Toggle Seek / Cut click mode" },
      { keys: ["Shift", "Click"], label: "Select or toggle word range" },
      { keys: ["Delete"], label: "Cut or restore selected words" },
      { keys: ["R"], label: "Restore selected dropped words" },
      { keys: ["⌘/Ctrl", "Z"], label: "Undo last EDL edit (in Script)" },
    ],
  },
  {
    title: "Agent Chat",
    items: [
      { keys: ["Enter"], label: "Send message" },
      { keys: ["Shift", "Enter"], label: "Insert newline" },
      { keys: ["⌘/Ctrl", "Enter"], label: "Send message (alternate)" },
    ],
  },
];

export function ShortcutsModal({
  onClose,
  onResetLayout,
}: {
  onClose: () => void;
  onResetLayout: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalDialog(dialogRef, onClose);

  return (
    <div className="shilp-modal-backdrop" onMouseDown={onClose}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="shilp-modal shilp-modal--sm"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
      >
        <div className="shilp-modal-header">
          <div className="shilp-modal-title">
            <span>Keyboard shortcuts</span>
          </div>
          <button
            type="button"
            className="shilp-icon-btn"
            onClick={onClose}
            aria-label="Close shortcuts"
          >
            <XIcon size={14} />
          </button>
        </div>

        <div className="shilp-modal-body shilp-shortcuts-body">
          {SHORTCUT_GROUPS.map((group) => (
            <div key={group.title} className="shilp-shortcuts-group">
              <div className="shilp-shortcuts-heading">{group.title}</div>
              <div className="shilp-shortcuts-list">
                {group.items.map((item) => (
                  <div key={item.label} className="shilp-shortcut-row">
                    <span className="shilp-shortcut-label">{item.label}</span>
                    <span className="shilp-shortcut-keys">
                      {item.keys.map((k, idx) =>
                        k === "–" ? (
                          <span key={idx} className="shilp-muted">
                            –
                          </span>
                        ) : (
                          <kbd key={idx} className="shilp-kbd">
                            {k}
                          </kbd>
                        ),
                      )}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}

          <div className="shilp-shortcuts-footer">
            <span className="shilp-muted" style={{ fontSize: 12 }}>
              Single-key shortcuts pause while typing in any text field.
            </span>
            <button
              type="button"
              className="shilp-btn shilp-btn--sm"
              onClick={() => {
                onResetLayout();
                onClose();
              }}
            >
              Reset layout
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
