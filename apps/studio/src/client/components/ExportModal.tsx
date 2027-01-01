import type {
  ExportFitMode,
  ExportPlatformPreset,
  ExportQuality,
  VideoEncoderKind,
} from "@shilp/core";
import { useEffect, useRef, useState } from "react";
import type { StudioExportsOverview } from "../../shared/types.js";
import { studioApi } from "../api.js";
import { useStudioStore } from "../store.js";
import { formatTimecode, formatVersionKind } from "../timecode.js";
import {
  AlertIcon,
  CameraIcon,
  CopyIcon,
  DownloadIcon,
  FilmIcon,
  SparklesIcon,
  SpinnerIcon,
  XIcon,
} from "./Icons.js";
import { useModalDialog } from "./useModalDialog.js";

const PLATFORM_PRESETS: Array<{
  id: ExportPlatformPreset;
  label: string;
  dim: string;
}> = [
  { id: "source", label: "Original", dim: "Source aspect" },
  { id: "reels_tiktok", label: "Reels / TikTok", dim: "9:16 · 1080×1920" },
  { id: "youtube_shorts", label: "YouTube Shorts", dim: "9:16 · 1080×1920" },
  { id: "youtube_16_9", label: "YouTube 16:9", dim: "16:9 · 1920×1080" },
  { id: "linkedin_4_5", label: "LinkedIn / IG", dim: "4:5 · 1080×1350" },
  { id: "square_1_1", label: "Square", dim: "1:1 · 1080×1080" },
];

function fmtBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

export function ExportModal({ onClose }: { onClose: () => void }) {
  const state = useStudioStore((s) => s.state);
  const previewMode = useStudioStore((s) => s.previewMode);
  const playheadMs = useStudioStore((s) => s.playheadMs);
  const setToast = useStudioStore((s) => s.setToast);
  const requestChatPrompt = useStudioStore((s) => s.requestChatPrompt);

  const [overview, setOverview] = useState<StudioExportsOverview | null>(null);
  const [versionId, setVersionId] = useState<string>(
    state?.activeVersion?.id ?? "v0",
  );
  const [preset, setPreset] = useState<ExportPlatformPreset>("source");
  const [quality, setQuality] = useState<ExportQuality>("high");
  const [fitMode, setFitMode] = useState<ExportFitMode>("cover");
  const [encoder, setEncoder] = useState<VideoEncoderKind>("auto");
  const [includeSrt, setIncludeSrt] = useState(Boolean(state?.transcript));
  const [includeVtt, setIncludeVtt] = useState(false);
  const [includeThumb, setIncludeThumb] = useState(true);
  const [thumbTimeMs, setThumbTimeMs] = useState<number>(() =>
    Math.round(playheadMs),
  );
  const [thumbPreviewUrl, setThumbPreviewUrl] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState("");
  const [captionDraft, setCaptionDraft] = useState("");
  const [hashtagsDraft, setHashtagsDraft] = useState("");
  const [exporting, setExporting] = useState(false);
  const [grabbingThumb, setGrabbingThumb] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void studioApi
      .getExports(preset)
      .then((res) => {
        if (!active) return;
        setOverview(res);
        setTitleDraft((prev) => prev || res.socialCopy.title);
        setCaptionDraft((prev) => prev || res.socialCopy.caption);
        setHashtagsDraft((prev) => prev || res.socialCopy.hashtags.join(" "));
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      active = false;
    };
  }, [preset]);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalDialog(dialogRef, onClose);

  if (!state) return null;

  const isBusy = exporting || Boolean(state.activeJob);
  const selectedNode =
    state.versionNodes.find((n) => n.id === versionId) ?? state.activeVersion;
  const maxThumbMs = selectedNode?.metadata.durationMs ?? 0;
  const clampedThumbMs =
    maxThumbMs > 0 ? Math.min(thumbTimeMs, maxThumbMs) : thumbTimeMs;

  const handleGrabThumbnail = async () => {
    setError(null);
    setGrabbingThumb(true);
    try {
      const res = await studioApi.extractThumbnail({
        versionId,
        timeMs: Math.round(clampedThumbMs),
      });
      setThumbPreviewUrl(res.thumbnailUrl);
      setOverview((prev) => (prev ? { ...prev, exports: res.exports } : prev));
      setToast({
        kind: "success",
        text: `Saved thumbnail at ${formatTimecode(res.result.timeMs)}.`,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setGrabbingThumb(false);
    }
  };

  const handleExportSubtitlesOnly = async () => {
    setError(null);
    setExporting(true);
    try {
      const res = await studioApi.exportSubtitles({
        versionId,
        format: "both",
      });
      setOverview((prev) => (prev ? { ...prev, exports: res.exports } : prev));
      setToast({
        kind: "success",
        text: `Exported ${res.result.cueCount} subtitle cues (.srt & .vtt).`,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  };

  const handleExportVideo = async () => {
    setError(null);
    setExporting(true);
    try {
      const res = await studioApi.exportVideo({
        versionId,
        preset,
        quality,
        fitMode,
        encoder,
        includeSrt,
        includeVtt,
        ...(includeThumb ? { thumbnailTimeMs: Math.round(clampedThumbMs) } : {}),
      });
      setOverview((prev) => (prev ? { ...prev, exports: res.exports } : prev));
      if (res.result.thumbnailPath) {
        const thumbName = res.result.thumbnailPath.split("/").pop();
        if (thumbName) {
          setThumbPreviewUrl(
            `/api/export/download/${encodeURIComponent(thumbName)}?inline=1&t=${Date.now()}`,
          );
        }
      }
      setToast({
        kind: "success",
        text: `Exported ${res.result.preset} (${res.result.encoderUsed}${res.result.hardwareAccelerated ? " GPU" : ""}) · ${fmtBytes(res.result.sizeBytes)}.`,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  };

  const handleCopyPostText = async () => {
    const combined = [titleDraft, captionDraft, hashtagsDraft]
      .filter(Boolean)
      .join("\n\n");
    try {
      await navigator.clipboard.writeText(combined);
      setToast({ kind: "info", text: "Copied post title, caption & hashtags." });
    } catch {
      setToast({ kind: "error", text: "Clipboard copy failed." });
    }
  };

  const handleDraftWithAgent = () => {
    const presetLabel =
      PLATFORM_PRESETS.find((p) => p.id === preset)?.label ?? preset;
    requestChatPrompt(
      `Read the transcript for version ${versionId} and write 3 punchy ${presetLabel} title/hook options, an engaging post caption, and 5 targeted hashtags. Do not render a new video.`,
    );
    onClose();
  };

  const availableEncoders = overview?.encoders.filter((e) => e.available) ?? [];
  const preferredEnc = overview?.preferredEncoder;
  const viewingNonCommitted = previewMode !== "committed";

  return (
    <div className="shilp-modal-backdrop" onMouseDown={onClose}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="shilp-modal shilp-modal--lg"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={`Export ${versionId}`}
      >
        <div className="shilp-modal-header">
          <div className="shilp-modal-title">
            <DownloadIcon size={14} />
            <span>Export {versionId}</span>
            {preferredEnc && (
              <span
                className={`shilp-chip ${preferredEnc.hardware ? "shilp-chip--ok" : ""}`}
              >
                {preferredEnc.hardware
                  ? `GPU · ${preferredEnc.label}`
                  : "CPU · libx264"}
              </span>
            )}
          </div>
          <button
            type="button"
            className="shilp-icon-btn"
            onClick={onClose}
            aria-label="Close export dialog"
          >
            <XIcon size={14} />
          </button>
        </div>

        <div className="shilp-modal-body shilp-export-grid">
          {error && (
            <div className="shilp-error-banner" style={{ gridColumn: "1 / -1" }}>
              {error}
            </div>
          )}

          {(viewingNonCommitted || state.isEdlDirty) && (
            <div
              className="shilp-notice-banner"
              style={{ gridColumn: "1 / -1" }}
            >
              <AlertIcon size={13} className="shilp-ink-mark" />
              <span>
                Export encodes committed version{" "}
                <strong className="shilp-mono">{versionId}</strong>
                {state.isEdlDirty
                  ? " — unrendered EDL edits are not included until you render a rough cut."
                  : " (live preview layers require rendering first)."}
              </span>
            </div>
          )}

          <div className="shilp-export-col">
            <div className="shilp-field">
              <label className="shilp-field-label" htmlFor="shilp-export-version">
                Source version
              </label>
              <select
                id="shilp-export-version"
                className="shilp-select"
                value={versionId}
                onChange={(e) => setVersionId(e.target.value)}
              >
                {state.versionNodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.id} · {formatVersionKind(n.kind)}
                    {n.label ? ` — ${n.label}` : ""} (
                    {(n.metadata.durationMs / 1000).toFixed(1)}s ·{" "}
                    {n.metadata.width}×{n.metadata.height})
                  </option>
                ))}
              </select>
            </div>

            <div className="shilp-field">
              <span className="shilp-field-label">Platform preset</span>
              <div className="shilp-export-preset-grid">
                {PLATFORM_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`shilp-choice-tile ${preset === p.id ? "shilp-choice-tile--active" : ""}`}
                    onClick={() => setPreset(p.id)}
                  >
                    <span className="shilp-choice-tile-title">{p.label}</span>
                    <span className="shilp-choice-tile-sub shilp-mono">{p.dim}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="shilp-field-row-2">
              <div className="shilp-field">
                <label className="shilp-field-label" htmlFor="shilp-export-quality">
                  Quality
                </label>
                <select
                  id="shilp-export-quality"
                  className="shilp-select"
                  value={quality}
                  onChange={(e) => setQuality(e.target.value as ExportQuality)}
                >
                  <option value="high">High (master)</option>
                  <option value="balanced">Balanced (fast upload)</option>
                  <option value="compact">Compact (smaller file)</option>
                </select>
              </div>
              <div className="shilp-field">
                <label className="shilp-field-label" htmlFor="shilp-export-encoder">
                  Encoder
                </label>
                <select
                  id="shilp-export-encoder"
                  className="shilp-select"
                  value={encoder}
                  onChange={(e) => setEncoder(e.target.value as VideoEncoderKind)}
                >
                  <option value="auto">
                    Auto ({preferredEnc?.label ?? "detecting…"})
                  </option>
                  {availableEncoders.map((e) => (
                    <option key={e.encoder} value={e.encoder}>
                      {e.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {preset !== "source" && (
              <div className="shilp-field">
                <span className="shilp-field-label">Aspect fit</span>
                <div className="shilp-segmented">
                  <button
                    type="button"
                    className={`shilp-seg-btn ${fitMode === "cover" ? "shilp-seg-btn--active" : ""}`}
                    onClick={() => setFitMode("cover")}
                  >
                    Cover (face-centered crop)
                  </button>
                  <button
                    type="button"
                    className={`shilp-seg-btn ${fitMode === "contain" ? "shilp-seg-btn--active" : ""}`}
                    onClick={() => setFitMode("contain")}
                  >
                    Contain (blurred backdrop)
                  </button>
                </div>
              </div>
            )}

            <div className="shilp-export-checks">
              <label className="shilp-check-label">
                <input
                  type="checkbox"
                  checked={includeSrt}
                  disabled={!state.transcript}
                  onChange={(e) => setIncludeSrt(e.target.checked)}
                />
                <span>.srt subtitles</span>
              </label>
              <label className="shilp-check-label">
                <input
                  type="checkbox"
                  checked={includeVtt}
                  disabled={!state.transcript}
                  onChange={(e) => setIncludeVtt(e.target.checked)}
                />
                <span>.vtt subtitles</span>
              </label>
              <label className="shilp-check-label">
                <input
                  type="checkbox"
                  checked={includeThumb}
                  onChange={(e) => setIncludeThumb(e.target.checked)}
                />
                <span>Thumbnail</span>
              </label>
              {includeThumb && (
                <div className="shilp-thumb-time-wrap">
                  <input
                    className="shilp-input shilp-input--compact shilp-mono"
                    style={{ width: 68 }}
                    type="number"
                    min={0}
                    max={Math.max(0, Math.round(maxThumbMs / 100) / 10)}
                    step={0.1}
                    aria-label="Thumbnail timestamp in seconds"
                    value={Number((clampedThumbMs / 1000).toFixed(1))}
                    onChange={(e) =>
                      setThumbTimeMs(
                        Math.max(0, Math.round((Number(e.target.value) || 0) * 1000)),
                      )
                    }
                  />
                  <span className="shilp-muted" style={{ fontSize: 11.5 }}>
                    s
                  </span>
                </div>
              )}
            </div>

            {selectedNode && !selectedNode.transcriptAligned && (includeSrt || includeVtt) && (
              <div className="shilp-muted" style={{ fontSize: 11.5 }}>
                Note: {versionId} is not transcript-aligned; exported subtitle
                timings may drift.
              </div>
            )}

            <div className="shilp-export-actions">
              <button
                type="button"
                className="shilp-btn shilp-btn--primary"
                disabled={isBusy}
                onClick={() => void handleExportVideo()}
              >
                {exporting ? <SpinnerIcon size={13} /> : <FilmIcon size={13} />}
                <span>{exporting ? "Exporting…" : `Export ${versionId}`}</span>
              </button>
              <button
                type="button"
                className="shilp-btn"
                disabled={isBusy || grabbingThumb}
                onClick={() => void handleGrabThumbnail()}
              >
                <CameraIcon size={13} />
                <span>Grab @ {formatTimecode(clampedThumbMs)}</span>
              </button>
              {state.transcript && (
                <button
                  type="button"
                  className="shilp-btn shilp-btn--ghost"
                  disabled={isBusy}
                  onClick={() => void handleExportSubtitlesOnly()}
                >
                  SRT/VTT only
                </button>
              )}
            </div>
          </div>

          <div className="shilp-export-col">
            {thumbPreviewUrl && (
              <div className="shilp-thumb-preview-box">
                <img
                  src={thumbPreviewUrl}
                  alt="Extracted thumbnail"
                  className="shilp-thumb-preview-img"
                />
              </div>
            )}

            <div className="shilp-field">
              <div className="shilp-section-row">
                <span className="shilp-field-label">Post copy &amp; hook</span>
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    className="shilp-btn shilp-btn--ghost shilp-btn--xs"
                    onClick={() => void handleCopyPostText()}
                  >
                    <CopyIcon size={11} />
                    <span>Copy</span>
                  </button>
                  <button
                    type="button"
                    className="shilp-btn shilp-btn--ghost shilp-btn--xs"
                    onClick={handleDraftWithAgent}
                  >
                    <SparklesIcon size={11} />
                    <span>Draft with Agent</span>
                  </button>
                </div>
              </div>
              <input
                className="shilp-input"
                placeholder="Video title / hook…"
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
              />
              <textarea
                className="shilp-input shilp-export-textarea"
                rows={3}
                placeholder="Post caption…"
                value={captionDraft}
                onChange={(e) => setCaptionDraft(e.target.value)}
              />
              <input
                className="shilp-input shilp-mono"
                style={{ fontSize: 11.5 }}
                placeholder="#hashtags"
                value={hashtagsDraft}
                onChange={(e) => setHashtagsDraft(e.target.value)}
              />
            </div>

            <div className="shilp-field">
              <div className="shilp-section-row">
                <span className="shilp-field-label">
                  Deliverables ({overview?.exports.length ?? 0})
                </span>
              </div>
              {!overview || overview.exports.length === 0 ? (
                <div className="shilp-empty-inline">
                  No exports yet. Click Export to write deliverables into{" "}
                  <code>exports/</code>.
                </div>
              ) : (
                <div className="shilp-export-files-list">
                  {overview.exports.map((file) => (
                    <div key={file.fileName} className="shilp-list-row">
                      <span className="shilp-chip">{file.kind}</span>
                      <div className="shilp-list-row-info">
                        <div
                          className="shilp-list-row-name"
                          title={file.relativePath}
                        >
                          {file.fileName}
                        </div>
                        <div className="shilp-list-row-meta shilp-mono">
                          {fmtBytes(file.sizeBytes)}
                        </div>
                      </div>
                      <a
                        className="shilp-btn shilp-btn--xs"
                        href={file.downloadUrl}
                        download={file.fileName}
                      >
                        <DownloadIcon size={11} />
                        <span>Save</span>
                      </a>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
