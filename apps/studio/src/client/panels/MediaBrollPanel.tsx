import type {
  BrollCardPosition,
  BrollLayout,
  SourceClipRole,
} from "@shilp/core";
import { useEffect, useMemo, useRef, useState } from "react";
import type { StudioAssetItem } from "../../shared/types.js";
import { studioApi, type StockCandidateItem } from "../api.js";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  FilmIcon,
  GlobeIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  SparklesIcon,
  TrashIcon,
  UploadIcon,
} from "../components/Icons.js";
import { useStudioStore } from "../store.js";
import { formatShortDuration, formatTimecode } from "../timecode.js";

type MediaSubTab = "sources" | "broll";

function findNonOverlappingSlot(
  desiredStartMs: number,
  desiredDurationMs: number,
  totalDurationMs: number,
  existing: Array<{ startMs: number; endMs: number }>,
): { startMs: number; endMs: number; shifted: boolean } | null {
  const minClipMs = 500;
  if (totalDurationMs < minClipMs) {
    return null;
  }
  const dur = Math.max(minClipMs, Math.min(desiredDurationMs, totalDurationMs));
  const initialStart = Math.max(
    0,
    Math.min(Math.round(desiredStartMs), Math.max(0, totalDurationMs - dur)),
  );

  const sorted = [...existing].sort((a, b) => a.startMs - b.startMs);
  const fits = (s: number, e: number): boolean =>
    s >= 0 &&
    e <= totalDurationMs &&
    e - s >= minClipMs &&
    sorted.every((p) => e <= p.startMs || s >= p.endMs);

  // 1. Try desired position directly.
  if (fits(initialStart, initialStart + dur)) {
    return { startMs: initialStart, endMs: initialStart + dur, shifted: false };
  }

  // 2. Scan all open gaps inside [0, totalDurationMs], preferring the gap nearest initialStart.
  const gaps: Array<{ start: number; end: number }> = [];
  let cursor = 0;
  for (const p of sorted) {
    const gapStart = cursor;
    const gapEnd = Math.min(totalDurationMs, p.startMs);
    if (gapEnd - gapStart >= minClipMs) {
      gaps.push({ start: gapStart, end: gapEnd });
    }
    cursor = Math.max(cursor, p.endMs + 100);
  }
  if (totalDurationMs - cursor >= minClipMs) {
    gaps.push({ start: cursor, end: totalDurationMs });
  }
  if (gaps.length === 0) {
    return null;
  }

  let best: { startMs: number; endMs: number; dist: number } | null = null;
  for (const g of gaps) {
    const clampedStart = Math.max(
      g.start,
      Math.min(initialStart, g.end - Math.min(dur, g.end - g.start)),
    );
    const clampedEnd = Math.min(g.end, clampedStart + dur);
    if (clampedEnd - clampedStart < minClipMs) continue;
    const dist = Math.abs(clampedStart - initialStart);
    if (!best || dist < best.dist) {
      best = {
        startMs: Math.round(clampedStart),
        endMs: Math.round(clampedEnd),
        dist,
      };
    }
  }
  if (!best) return null;
  return {
    startMs: best.startMs,
    endMs: best.endMs,
    shifted: Math.abs(best.startMs - initialStart) > 50,
  };
}

export function MediaBrollPanel() {
  const state = useStudioStore((s) => s.state);
  const playheadMs = useStudioStore((s) => s.playheadMs);
  const previewMode = useStudioStore((s) => s.previewMode);
  const branchBaseVersionId = useStudioStore((s) => s.branchBaseVersionId);
  const setBranchBaseVersionId = useStudioStore((s) => s.setBranchBaseVersionId);
  const setPreviewMode = useStudioStore((s) => s.setPreviewMode);
  const applyServerState = useStudioStore((s) => s.applyServerState);
  const setToast = useStudioStore((s) => s.setToast);
  const requestChatPrompt = useStudioStore((s) => s.requestChatPrompt);

  const [tab, setTab] = useState<MediaSubTab>("sources");
  const [panelError, setPanelError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [sourceDragOver, setSourceDragOver] = useState(false);
  const [brollDragOver, setBrollDragOver] = useState(false);

  const [assetQuery, setAssetQuery] = useState("");
  const [assetCategory, setAssetCategory] = useState<string>("all");
  const [searchedAssets, setSearchedAssets] = useState<StudioAssetItem[] | null>(
    null,
  );
  const [showStockDrawer, setShowStockDrawer] = useState(false);
  const [showWebDrawer, setShowWebDrawer] = useState(false);
  const [stockQuery, setStockQuery] = useState("");
  const [stockKind, setStockKind] = useState<"video" | "image">("video");
  const [stockCandidates, setStockCandidates] = useState<StockCandidateItem[]>([]);
  const [stockSearching, setStockSearching] = useState(false);
  const [webUrl, setWebUrl] = useState("");
  const [webDuration, setWebDuration] = useState("5");

  const sourceInputRef = useRef<HTMLInputElement | null>(null);
  const brollInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!state) return;
    const q = assetQuery.trim();
    if (!q && assetCategory === "all") {
      setSearchedAssets(null);
      return;
    }
    const timer = window.setTimeout(() => {
      void studioApi
        .searchMediaAssets(q, assetCategory)
        .then((res) => setSearchedAssets(res.assets))
        .catch(() => {
          // Offline fallback handled by local state.assets.
        });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [assetQuery, assetCategory, state?.updatedAt]);

  const brollAssets = useMemo(() => {
    const base = searchedAssets ?? state?.assets ?? [];
    return base.filter((a) => a.kind !== "audio" && a.category !== "audio");
  }, [searchedAssets, state?.assets]);

  if (!state) {
    return (
      <div className="shilp-panel">
        <div className="shilp-empty">Loading media…</div>
      </div>
    );
  }

  const isDisabled = busy || Boolean(state.activeJob);
  const videoSources = state.sources.clips.filter((c) => c.kind === "video");
  const arollSources = videoSources.filter((c) => c.role === "aroll");
  const assembleCount =
    arollSources.length > 0 ? arollSources.length : videoSources.length;
  const willReplaceV0 = state.versionNodes.length <= 1;
  const placements = state.broll?.placements ?? [];
  const activeDurationMs =
    state.activeVersion?.metadata.durationMs ??
    state.manifest?.metadata.durationMs ??
    10_000;
  const headId = state.activeVersion?.id ?? "v0";

  const handleUploadFiles = async (
    fileList: FileList | File[],
    target: "source" | "broll",
  ) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setPanelError(null);
    setBusy(true);
    try {
      const res = await studioApi.uploadMediaFiles(files, {
        target,
        threadId: state.activeThreadId,
      });
      applyServerState(res.state);
      setToast({
        kind: "success",
        text: `Added ${res.uploaded.length} file${res.uploaded.length === 1 ? "" : "s"}.`,
      });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRescanSources = async () => {
    setPanelError(null);
    setBusy(true);
    try {
      const res = await studioApi.scanSources();
      applyServerState(res.state);
      setToast({
        kind: "info",
        text: `Found ${res.state.sources.clips.length} source clip(s).`,
      });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleMoveSource = async (index: number, delta: -1 | 1) => {
    const ids = state.sources.clips.map((c) => c.id);
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= ids.length) return;
    const copy = [...ids];
    const [moved] = copy.splice(index, 1);
    copy.splice(nextIdx, 0, moved!);
    setPanelError(null);
    setBusy(true);
    try {
      const res = await studioApi.reorderSources(copy);
      applyServerState(res.state);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRoleChange = async (clipId: string, role: SourceClipRole) => {
    setPanelError(null);
    setBusy(true);
    try {
      const res = await studioApi.updateSource(clipId, { role });
      applyServerState(res.state);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveSource = async (clipId: string) => {
    setPanelError(null);
    setBusy(true);
    try {
      const res = await studioApi.removeSource(clipId);
      applyServerState(res.state);
      setToast({ kind: "info", text: `Removed clip ${clipId}.` });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleAssemble = async () => {
    setPanelError(null);
    setBusy(true);
    try {
      const idsToUse =
        arollSources.length > 0
          ? arollSources.map((c) => c.id)
          : videoSources.map((c) => c.id);
      const res = await studioApi.assembleClips({ clipIds: idsToUse });
      applyServerState(res.state, { preferCommitted: true });
      setToast({
        kind: "success",
        text: `Assembled ${res.result.clipIds.length} clip(s) into ${res.result.versionId}.`,
      });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleStockSearch = async () => {
    if (!stockQuery.trim()) return;
    setPanelError(null);
    setStockSearching(true);
    try {
      const res = await studioApi.searchStockBroll({
        query: stockQuery.trim(),
        kind: stockKind,
        limit: 8,
      });
      const items = Array.isArray(res.result?.results) ? res.result.results : [];
      setStockCandidates(items);
      if (items.length === 0) {
        setToast({ kind: "info", text: "No matching stock clips found." });
      }
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setStockSearching(false);
    }
  };

  const handleDownloadStock = async (cand: StockCandidateItem) => {
    setPanelError(null);
    setBusy(true);
    try {
      const ext = cand.kind === "image" ? ".jpg" : ".mp4";
      const fileName = `${cand.provider}-${cand.id}${ext}`;
      const res = await studioApi.downloadStockBroll(cand.downloadUrl, fileName);
      applyServerState(res.state);
      setToast({ kind: "success", text: `Saved ${fileName} to B-Roll bin.` });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCaptureWeb = async () => {
    if (!webUrl.trim()) return;
    setPanelError(null);
    setBusy(true);
    try {
      const sec = Math.max(2, Math.min(20, Number(webDuration) || 5));
      const res = await studioApi.captureWebBroll({
        url: webUrl.trim(),
        mode: "video",
        durationSec: sec,
      });
      applyServerState(res.state);
      setShowWebDrawer(false);
      setWebUrl("");
      setToast({ kind: "success", text: "Recorded web demo into B-Roll bin." });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePlaceAssetAtPlayhead = async (asset: StudioAssetItem) => {
    if (state.isEmpty) {
      setPanelError("Add a source video before placing B-roll onto the timeline.");
      return;
    }
    setPanelError(null);
    setBusy(true);
    try {
      const desiredDur = Math.min(
        3500,
        asset.durationMs && asset.durationMs > 500 ? asset.durationMs : 3000,
      );
      const targetPlayheadMs =
        previewMode === "committed"
          ? playheadMs
          : Math.min(playheadMs, Math.max(0, activeDurationMs - 500));
      const slot = findNonOverlappingSlot(
        targetPlayheadMs,
        desiredDur,
        activeDurationMs,
        placements,
      );
      if (!slot) {
        setPanelError(
          `No non-overlapping room left on ${headId} (${formatShortDuration(activeDurationMs)}). Remove or shorten an existing placement.`,
        );
        setBusy(false);
        return;
      }
      const res = await studioApi.applyBrollOps(
        [
          {
            type: "add_clip",
            assetPath: asset.relativePath,
            assetKind: asset.kind === "image" ? "image" : "video",
            startMs: slot.startMs,
            endMs: slot.endMs,
            layout: "cutaway",
            kenBurns: asset.kind === "image",
          },
        ],
        `Place ${asset.fileName} at ${(slot.startMs / 1000).toFixed(1)}s`,
      );
      applyServerState(res.state);
      setToast({
        kind: "success",
        text: slot.shifted
          ? `Placed ${asset.fileName} on ${headId} at ${formatTimecode(slot.startMs)} (shifted to avoid overlap).`
          : `Placed ${asset.fileName} on ${headId} at ${formatTimecode(slot.startMs)}.`,
      });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleUpdatePlacement = async (
    id: string,
    patch: { layout?: BrollLayout; cardPosition?: BrollCardPosition },
  ) => {
    setPanelError(null);
    setBusy(true);
    try {
      const res = await studioApi.applyBrollOps(
        [{ type: "update_clip", id, ...patch }],
        `Update B-roll ${id}`,
      );
      applyServerState(res.state);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRemovePlacement = async (id: string) => {
    setPanelError(null);
    setBusy(true);
    try {
      const res = await studioApi.applyBrollOps(
        [{ type: "remove_clip", id }],
        `Remove B-roll ${id}`,
      );
      applyServerState(res.state);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRenderBroll = async () => {
    setPanelError(null);
    setBusy(true);
    try {
      const res = await studioApi.renderBroll({
        baseVersionId: branchBaseVersionId ?? undefined,
      });
      applyServerState(res.state, { preferCommitted: true });
      setBranchBaseVersionId(null);
      setToast({
        kind: "success",
        text: `Rendered B-roll → ${res.state.activeVersion?.id ?? "new version"}.`,
      });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="shilp-panel">
      <input
        ref={sourceInputRef}
        type="file"
        multiple
        accept="video/*,audio/*"
        style={{ display: "none" }}
        onChange={(e) => {
          if (e.target.files?.length) {
            void handleUploadFiles(e.target.files, "source");
            e.target.value = "";
          }
        }}
      />
      <input
        ref={brollInputRef}
        type="file"
        multiple
        accept="video/*,image/*"
        style={{ display: "none" }}
        onChange={(e) => {
          if (e.target.files?.length) {
            void handleUploadFiles(e.target.files, "broll");
            e.target.value = "";
          }
        }}
      />

      {/* 36px Clean Header */}
      <div className="shilp-drawer-header">
        <div className="shilp-segmented" role="tablist" aria-label="Media sections">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "sources"}
            className={`shilp-seg-btn ${tab === "sources" ? "shilp-seg-btn--active" : ""}`}
            onClick={() => setTab("sources")}
          >
            Sources ({state.sources.clips.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "broll"}
            className={`shilp-seg-btn ${tab === "broll" ? "shilp-seg-btn--active" : ""}`}
            onClick={() => setTab("broll")}
          >
            B-Roll{placements.length > 0 ? ` (${placements.length})` : ""}
          </button>
        </div>

        <div className="shilp-spacer" />

        {tab === "sources" ? (
          <>
            <button
              type="button"
              className="shilp-icon-btn"
              disabled={isDisabled}
              onClick={() => sourceInputRef.current?.click()}
              title="Add source clips"
              aria-label="Add source clips"
            >
              <PlusIcon size={14} />
            </button>
            <button
              type="button"
              className="shilp-icon-btn"
              disabled={isDisabled}
              onClick={() => void handleRescanSources()}
              title="Rescan sources/ folder"
              aria-label="Rescan sources folder"
            >
              <RefreshIcon size={13} />
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className={`shilp-icon-btn ${showStockDrawer ? "shilp-icon-btn--active" : ""}`}
              onClick={() => {
                setShowStockDrawer((v) => !v);
                setShowWebDrawer(false);
              }}
              title="Search stock B-roll"
              aria-label="Search stock B-roll"
            >
              <SearchIcon size={13} />
            </button>
            <button
              type="button"
              className={`shilp-icon-btn ${showWebDrawer ? "shilp-icon-btn--active" : ""}`}
              onClick={() => {
                setShowWebDrawer((v) => !v);
                setShowStockDrawer(false);
              }}
              title="Record webpage demo"
              aria-label="Record webpage demo"
            >
              <GlobeIcon size={13} />
            </button>
            <button
              type="button"
              className="shilp-icon-btn"
              disabled={isDisabled}
              onClick={() => brollInputRef.current?.click()}
              title="Upload B-roll files"
              aria-label="Upload B-roll files"
            >
              <UploadIcon size={13} />
            </button>
          </>
        )}
      </div>

      <div className="shilp-panel-body shilp-drawer-scroll">
        {panelError && <div className="shilp-error-banner">{panelError}</div>}

        {tab === "sources" && (
          <div
            className={`shilp-drop-region ${sourceDragOver ? "shilp-drop-region--active" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              setSourceDragOver(true);
            }}
            onDragLeave={() => setSourceDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setSourceDragOver(false);
              if (e.dataTransfer.files?.length) {
                void handleUploadFiles(e.dataTransfer.files, "source");
              }
            }}
          >
            {state.sources.clips.length === 0 ? (
              <div className="shilp-empty">
                <strong>No source clips</strong>
                <span>
                  Drop takes here, click <strong>+</strong>, or place videos in{" "}
                  <code>sources/</code>.
                </span>
              </div>
            ) : (
              <div className="shilp-hairline-list">
                {state.sources.clips.map((clip, idx) => (
                  <div key={clip.id} className="shilp-list-row shilp-clip-row">
                    <span className="shilp-clip-index shilp-mono">{idx + 1}</span>
                    <div className="shilp-list-row-info">
                      <div className="shilp-list-row-name" title={clip.relativePath}>
                        {clip.fileName}
                      </div>
                      <div className="shilp-list-row-meta shilp-mono">
                        {clip.id} · {formatShortDuration(clip.durationMs)}
                        {clip.width && clip.height
                          ? ` · ${clip.width}×${clip.height}`
                          : ""}
                      </div>
                    </div>
                    <select
                      className="shilp-select shilp-select--compact shilp-role-select"
                      aria-label={`Role for ${clip.fileName}`}
                      value={clip.role}
                      disabled={isDisabled}
                      onChange={(e) =>
                        void handleRoleChange(
                          clip.id,
                          e.target.value as SourceClipRole,
                        )
                      }
                    >
                      <option value="aroll">A-roll</option>
                      <option value="broll">B-roll</option>
                      <option value="screen">Screen</option>
                      <option value="audio">Audio</option>
                    </select>
                    <div className="shilp-row-hover-actions">
                      <button
                        type="button"
                        className="shilp-icon-btn"
                        disabled={isDisabled || idx === 0}
                        onClick={() => void handleMoveSource(idx, -1)}
                        title="Move earlier"
                        aria-label={`Move ${clip.fileName} earlier`}
                      >
                        <ArrowUpIcon size={11} />
                      </button>
                      <button
                        type="button"
                        className="shilp-icon-btn"
                        disabled={
                          isDisabled || idx === state.sources.clips.length - 1
                        }
                        onClick={() => void handleMoveSource(idx, 1)}
                        title="Move later"
                        aria-label={`Move ${clip.fileName} later`}
                      >
                        <ArrowDownIcon size={11} />
                      </button>
                      <button
                        type="button"
                        className="shilp-icon-btn shilp-icon-btn--danger"
                        disabled={isDisabled}
                        onClick={() => void handleRemoveSource(clip.id)}
                        title="Remove from project list"
                        aria-label={`Remove ${clip.fileName}`}
                      >
                        <TrashIcon size={11} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === "broll" && (
          <div
            className={`shilp-drop-region ${brollDragOver ? "shilp-drop-region--active" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              setBrollDragOver(true);
            }}
            onDragLeave={() => setBrollDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setBrollDragOver(false);
              if (e.dataTransfer.files?.length) {
                void handleUploadFiles(e.dataTransfer.files, "broll");
              }
            }}
          >
            {showStockDrawer && (
              <div className="shilp-subcard">
                <div className="shilp-inline-row">
                  <input
                    className="shilp-input"
                    style={{ flex: 1 }}
                    placeholder="Search Pixabay / Pexels stock…"
                    value={stockQuery}
                    onChange={(e) => setStockQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void handleStockSearch();
                    }}
                  />
                  <select
                    className="shilp-select shilp-select--compact"
                    aria-label="Stock media type"
                    value={stockKind}
                    onChange={(e) =>
                      setStockKind(e.target.value as "video" | "image")
                    }
                  >
                    <option value="video">Video</option>
                    <option value="image">Image</option>
                  </select>
                  <button
                    type="button"
                    className="shilp-btn shilp-btn--sm"
                    disabled={stockSearching || !stockQuery.trim()}
                    onClick={() => void handleStockSearch()}
                  >
                    {stockSearching ? "…" : "Search"}
                  </button>
                </div>

                {stockCandidates.length > 0 && (
                  <div className="shilp-stock-grid">
                    {stockCandidates.map((cand) => (
                      <div
                        key={`${cand.provider}-${cand.id}`}
                        className="shilp-stock-card"
                      >
                        {cand.previewUrl && (
                          <img
                            className="shilp-stock-thumb"
                            src={cand.previewUrl}
                            alt={cand.tags?.slice(0, 3).join(", ") || cand.id}
                            loading="lazy"
                          />
                        )}
                        <div className="shilp-stock-card-meta shilp-mono">
                          <span>{cand.provider}</span>
                          <span>
                            {cand.width}×{cand.height}
                            {cand.durationSec ? ` · ${cand.durationSec}s` : ""}
                          </span>
                        </div>
                        <div className="shilp-stock-card-title">
                          {cand.title || cand.tags?.slice(0, 3).join(", ") || cand.id}
                        </div>
                        <button
                          type="button"
                          className="shilp-btn shilp-btn--xs"
                          disabled={isDisabled}
                          onClick={() => void handleDownloadStock(cand)}
                        >
                          Download
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {showWebDrawer && (
              <div className="shilp-subcard">
                <div className="shilp-inline-row">
                  <input
                    className="shilp-input"
                    style={{ flex: 1 }}
                    placeholder="https://example.com"
                    value={webUrl}
                    onChange={(e) => setWebUrl(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void handleCaptureWeb();
                    }}
                  />
                  <input
                    className="shilp-input shilp-input--compact shilp-mono"
                    style={{ width: 52 }}
                    type="number"
                    min={2}
                    max={20}
                    value={webDuration}
                    onChange={(e) => setWebDuration(e.target.value)}
                    title="Duration (2–20s)"
                    aria-label="Recording duration seconds"
                  />
                  <span className="shilp-muted" style={{ fontSize: 11 }}>
                    s
                  </span>
                  <button
                    type="button"
                    className="shilp-btn shilp-btn--sm"
                    disabled={isDisabled || !webUrl.trim()}
                    onClick={() => void handleCaptureWeb()}
                  >
                    Record
                  </button>
                </div>
              </div>
            )}

            {/* Search + Category filter */}
            <div className="shilp-inline-row">
              <div className="shilp-search-wrap" style={{ flex: 1 }}>
                <SearchIcon size={12} className="shilp-search-icon" />
                <input
                  className="shilp-input shilp-input--search"
                  placeholder="Filter workspace assets…"
                  value={assetQuery}
                  onChange={(e) => setAssetQuery(e.target.value)}
                />
              </div>
              <select
                className="shilp-select shilp-select--compact"
                aria-label="Filter asset category"
                value={assetCategory}
                onChange={(e) => setAssetCategory(e.target.value)}
              >
                <option value="all">All</option>
                <option value="uploads">Uploads</option>
                <option value="stock">Stock</option>
                <option value="web">Web</option>
                <option value="generated">Generated</option>
                <option value="source">Source</option>
              </select>
            </div>

            {previewMode !== "committed" && (
              <div className="shilp-notice-banner" style={{ marginBottom: 0 }}>
                <span>
                  B-roll timings target committed{" "}
                  <strong className="shilp-mono">{headId}</strong>.
                </span>
                <button
                  type="button"
                  className="shilp-btn shilp-btn--xs"
                  style={{ marginLeft: "auto" }}
                  onClick={() => setPreviewMode("committed", true)}
                >
                  View {headId}
                </button>
              </div>
            )}

            {brollAssets.length === 0 ? (
              <div className="shilp-empty-inline">
                Drop B-roll videos or images here, or use Stock / Web capture
                above.
              </div>
            ) : (
              <div className="shilp-asset-grid">
                {brollAssets.map((asset) => (
                  <div key={asset.relativePath} className="shilp-asset-card">
                    {asset.kind === "image" && asset.url && (
                      <img
                        src={asset.url}
                        alt={asset.fileName}
                        className="shilp-asset-thumb"
                        loading="lazy"
                      />
                    )}
                    <div className="shilp-asset-card-head">
                      <span className="shilp-chip">{asset.category}</span>
                      <span className="shilp-mono shilp-muted" style={{ fontSize: 10.5 }}>
                        {asset.durationMs
                          ? formatShortDuration(asset.durationMs)
                          : asset.kind}
                      </span>
                    </div>
                    <div
                      className="shilp-asset-card-name"
                      title={asset.relativePath}
                    >
                      {asset.fileName}
                    </div>
                    <button
                      type="button"
                      className="shilp-btn shilp-btn--xs"
                      disabled={isDisabled || state.isEmpty}
                      onClick={() => void handlePlaceAssetAtPlayhead(asset)}
                      title={`Place on ${headId} at ${formatTimecode(playheadMs)}`}
                    >
                      <PlusIcon size={10} />
                      <span>Place @ {formatTimecode(playheadMs)}</span>
                    </button>
                  </div>
                ))}
              </div>
            )}

            {placements.length > 0 && (
              <div className="shilp-drawer-section">
                <div className="shilp-section-row">
                  <span className="shilp-section-label">
                    Timeline Placements ({placements.length})
                  </span>
                  <button
                    type="button"
                    className="shilp-btn shilp-btn--ghost shilp-btn--xs"
                    onClick={() =>
                      requestChatPrompt(
                        "Review my current B-roll placements, align them precisely to matching spoken phrases in the transcript, and render the B-roll pass.",
                      )
                    }
                  >
                    <SparklesIcon size={11} />
                    <span>Align with Agent</span>
                  </button>
                </div>

                <div className="shilp-hairline-list">
                  {placements.map((p) => (
                    <div key={p.id} className="shilp-list-row">
                      <span
                        className="shilp-mono shilp-muted"
                        style={{ fontSize: 11, flexShrink: 0 }}
                      >
                        {(p.startMs / 1000).toFixed(1)}–{(p.endMs / 1000).toFixed(1)}s
                      </span>
                      <div className="shilp-list-row-info">
                        <div className="shilp-list-row-name" title={p.assetPath}>
                          {p.assetPath.split("/").pop()}
                        </div>
                      </div>
                      <select
                        className="shilp-select shilp-select--compact"
                        aria-label={`Layout for ${p.id}`}
                        value={p.layout}
                        disabled={isDisabled}
                        onChange={(e) =>
                          void handleUpdatePlacement(p.id, {
                            layout: e.target.value as BrollLayout,
                          })
                        }
                      >
                        <option value="cutaway">Cutaway</option>
                        <option value="card">Card</option>
                        <option value="split">Split</option>
                      </select>
                      {p.layout === "card" && (
                        <select
                          className="shilp-select shilp-select--compact"
                          aria-label={`Card position for ${p.id}`}
                          value={p.cardPosition}
                          disabled={isDisabled}
                          onChange={(e) =>
                            void handleUpdatePlacement(p.id, {
                              cardPosition: e.target.value as BrollCardPosition,
                            })
                          }
                        >
                          <option value="top">Top</option>
                          <option value="center">Center</option>
                          <option value="bottom">Bottom</option>
                        </select>
                      )}
                      <button
                        type="button"
                        className="shilp-icon-btn shilp-icon-btn--danger"
                        disabled={isDisabled}
                        onClick={() => void handleRemovePlacement(p.id)}
                        title="Remove placement"
                        aria-label={`Remove ${p.id}`}
                      >
                        <TrashIcon size={11} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Contextual Sticky Footer */}
      {tab === "sources" && videoSources.length > 0 && (
        <div className="shilp-drawer-footer">
          <span className="shilp-muted" style={{ fontSize: 11.5 }}>
            {willReplaceV0
              ? "Updates v0 source"
              : `Commits child of ${headId}`}
          </span>
          <button
            type="button"
            className="shilp-btn shilp-btn--sm"
            disabled={isDisabled}
            onClick={() => void handleAssemble()}
            title="Normalize and stitch selected clips into one timeline"
          >
            <FilmIcon size={12} />
            <span>Assemble ({assembleCount})</span>
          </button>
        </div>
      )}

      {tab === "broll" && placements.length > 0 && (
        <div className="shilp-drawer-footer">
          <span className="shilp-muted shilp-mono" style={{ fontSize: 11.5 }}>
            Base: {branchBaseVersionId ?? headId}
          </span>
          <button
            type="button"
            className="shilp-btn shilp-btn--sm"
            disabled={isDisabled || state.isEmpty}
            onClick={() => void handleRenderBroll()}
          >
            <FilmIcon size={12} />
            <span>Render B-Roll</span>
          </button>
        </div>
      )}
    </div>
  );
}
