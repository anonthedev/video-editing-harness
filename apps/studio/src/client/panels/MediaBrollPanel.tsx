import type {
  AudioEnhancePreset,
  AudioEnhanceProvider,
  BrollCardPosition,
  BrollLayout,
  SourceClipRole,
} from "@veh/core";
import { useEffect, useMemo, useRef, useState } from "react";
import type { StudioAssetItem } from "../../shared/types.js";
import { studioApi, type StockCandidateItem } from "../api.js";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  AudioWaveIcon,
  FilmIcon,
  GlobeIcon,
  MusicIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  SparklesIcon,
  TrashIcon,
  UploadIcon,
} from "../components/Icons.js";
import { useStudioStore } from "../store.js";

type MediaSubTab = "sources" | "broll" | "audio";

const AUDIO_PRESET_CARDS: Array<{
  id: AudioEnhancePreset;
  title: string;
  badge: string;
  summary: string;
  removeBgVoices: boolean;
  voiceGate: boolean;
  vocalEq: boolean;
}> = [
  {
    id: "isolate_voice",
    title: "Isolate Voice",
    badge: "BG removal",
    summary: "Suppress background voices & room chatter (RNNoise + adaptive gate).",
    removeBgVoices: true,
    voiceGate: true,
    vocalEq: true,
  },
  {
    id: "clean_voice",
    title: "Clean Voice",
    badge: "Balanced",
    summary: "Denoise room/fan hum, crisp vocal EQ, de-ess & -14 LUFS loudness.",
    removeBgVoices: false,
    voiceGate: true,
    vocalEq: true,
  },
  {
    id: "podcast_studio",
    title: "Podcast Studio",
    badge: "Broadcast",
    summary: "Warm vocal body, tighter compression & broadcast-ready leveling.",
    removeBgVoices: false,
    voiceGate: true,
    vocalEq: true,
  },
  {
    id: "light_cleanup",
    title: "Light Cleanup",
    badge: "Natural",
    summary: "Subtle high-pass rumble cut & gentle noise cleanup preserving room.",
    removeBgVoices: false,
    voiceGate: false,
    vocalEq: false,
  },
];

function fmtSec(ms: number | undefined): string {
  if (!ms || ms <= 0) return "—";
  return `${(ms / 1000).toFixed(1)}s`;
}

function findNonOverlappingSlot(
  desiredStartMs: number,
  desiredDurationMs: number,
  totalDurationMs: number,
  existing: Array<{ startMs: number; endMs: number }>,
): { startMs: number; endMs: number } {
  const maxEnd = Math.max(desiredStartMs + 500, totalDurationMs || desiredStartMs + desiredDurationMs);
  let start = Math.max(0, Math.min(desiredStartMs, Math.max(0, maxEnd - 500)));
  let end = Math.min(maxEnd, start + desiredDurationMs);

  const sorted = [...existing].sort((a, b) => a.startMs - b.startMs);
  for (const p of sorted) {
    if (start < p.endMs && end > p.startMs) {
      start = p.endMs + 100;
      end = Math.min(maxEnd, start + desiredDurationMs);
    }
  }
  if (end <= start) {
    end = start + 1000;
  }
  return { startMs: Math.round(start), endMs: Math.round(end) };
}

export function MediaBrollPanel() {
  const state = useStudioStore((s) => s.state);
  const playheadMs = useStudioStore((s) => s.playheadMs);
  const branchBaseVersionId = useStudioStore((s) => s.branchBaseVersionId);
  const setBranchBaseVersionId = useStudioStore((s) => s.setBranchBaseVersionId);
  const applyServerState = useStudioStore((s) => s.applyServerState);
  const setToast = useStudioStore((s) => s.setToast);
  const requestChatPrompt = useStudioStore((s) => s.requestChatPrompt);

  const [tab, setTab] = useState<MediaSubTab>("sources");
  const [panelError, setPanelError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Drag-and-drop state
  const [sourceDragOver, setSourceDragOver] = useState(false);
  const [brollDragOver, setBrollDragOver] = useState(false);

  // B-Roll search & sourcing state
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

  // Voice & Audio state
  const [audioProvider, setAudioProvider] = useState<"elevenlabs" | "local">("elevenlabs");
  const audioProviderInitRef = useRef(false);
  const [audioPreset, setAudioPreset] = useState<AudioEnhancePreset>("isolate_voice");
  const [removeBgVoices, setRemoveBgVoices] = useState(true);
  const [voiceGate, setVoiceGate] = useState(true);
  const [vocalEq, setVocalEq] = useState(true);
  const [normalizeLoudness, setNormalizeLoudness] = useState(true);
  const [selectedMusicPath, setSelectedMusicPath] = useState("");
  const [musicVolumeDb, setMusicVolumeDb] = useState(-18);
  const [musicDucking, setMusicDucking] = useState(true);

  useEffect(() => {
    if (state && !audioProviderInitRef.current) {
      audioProviderInitRef.current = true;
      setAudioProvider(
        state.audioProviders?.elevenlabsAvailable ? "elevenlabs" : "local",
      );
    }
  }, [state]);

  const sourceInputRef = useRef<HTMLInputElement | null>(null);
  const brollInputRef = useRef<HTMLInputElement | null>(null);
  const musicInputRef = useRef<HTMLInputElement | null>(null);

  // Debounced SQLite media search when typing in B-Roll search bar.
  useEffect(() => {
    if (!state) return;
    const q = assetQuery.trim();
    if (!q && assetCategory === "all") {
      setSearchedAssets(null);
      return;
    }
    const timer = setTimeout(() => {
      void studioApi
        .searchMediaAssets(q, assetCategory)
        .then((res) => setSearchedAssets(res.assets))
        .catch(() => {
          // Fall back to client filter if offline.
        });
    }, 150);
    return () => clearTimeout(timer);
  }, [assetQuery, assetCategory, state?.updatedAt]);

  const brollAssets = useMemo(() => {
    const base = searchedAssets ?? state?.assets ?? [];
    return base.filter((a) => a.kind !== "audio" && a.category !== "audio");
  }, [searchedAssets, state?.assets]);

  const audioAssets = useMemo(() => {
    return (state?.assets ?? []).filter(
      (a) => a.category === "audio" || a.kind === "audio",
    );
  }, [state?.assets]);

  if (!state) {
    return (
      <div className="veh-panel">
        <div className="veh-empty">Loading Media &amp; Audio…</div>
      </div>
    );
  }

  const isDisabled = busy || Boolean(state.activeJob);
  const videoSources = state.sources.clips.filter((c) => c.kind === "video");
  const placements = state.broll?.placements ?? [];
  const activeDurationMs =
    state.activeVersion?.metadata.durationMs ??
    state.manifest?.metadata.durationMs ??
    10_000;

  // --- Source clip handlers ---

  const handleUploadFiles = async (
    fileList: FileList | File[],
    target: "source" | "broll" | "audio",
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
      if (target === "audio" && res.uploaded[0]) {
        setSelectedMusicPath(res.uploaded[0].relativePath);
      }
      setToast({
        kind: "success",
        text: `Uploaded ${res.uploaded.length} file${res.uploaded.length === 1 ? "" : "s"}.`,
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
      const arollIds = state.sources.clips
        .filter((c) => c.kind === "video" && c.role === "aroll")
        .map((c) => c.id);
      const idsToUse =
        arollIds.length > 0 ? arollIds : videoSources.map((c) => c.id);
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

  // --- B-Roll handlers ---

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
      const slot = findNonOverlappingSlot(
        playheadMs,
        desiredDur,
        activeDurationMs,
        placements,
      );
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
        text: `Placed ${asset.fileName} at ${(slot.startMs / 1000).toFixed(1)}s.`,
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
        text: `Rendered B-roll -> ${res.state.activeVersion?.id ?? "new version"}.`,
      });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  // --- Audio handlers ---

  const handleSelectAudioPreset = (presetId: AudioEnhancePreset) => {
    setAudioPreset(presetId);
    const meta = AUDIO_PRESET_CARDS.find((p) => p.id === presetId);
    if (meta) {
      setRemoveBgVoices(meta.removeBgVoices);
      setVoiceGate(meta.voiceGate);
      setVocalEq(meta.vocalEq);
    }
  };

  const handleEnhanceAudio = async () => {
    if (state.isEmpty) {
      setPanelError("Add a source video before running voice enhancement.");
      return;
    }
    setPanelError(null);
    setBusy(true);
    try {
      const providerChoice: AudioEnhanceProvider = audioProvider;
      const res = await studioApi.enhanceAudio({
        provider: providerChoice,
        preset: audioPreset,
        settings:
          audioProvider === "elevenlabs"
            ? { normalizeLoudness }
            : {
                removeBackgroundVoices: removeBgVoices,
                voiceGate,
                deess: vocalEq,
                vocalEq,
                normalizeLoudness,
              },
        musicPath: selectedMusicPath || undefined,
        musicVolumeDb: selectedMusicPath ? musicVolumeDb : undefined,
        musicDucking: selectedMusicPath ? musicDucking : undefined,
        baseVersionId: branchBaseVersionId ?? undefined,
      });
      applyServerState(res.state, { preferCommitted: true });
      setBranchBaseVersionId(null);
      setToast({
        kind: "success",
        text:
          res.result.providerUsed === "elevenlabs"
            ? `ElevenLabs Voice Isolation committed -> ${res.result.versionId ?? "ready"}.`
            : `Enhanced audio (${res.result.preset}) -> ${res.result.versionId ?? "ready"}.`,
      });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="veh-panel">
      {/* Shared hidden file inputs */}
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
      <input
        ref={musicInputRef}
        type="file"
        accept="audio/*"
        style={{ display: "none" }}
        onChange={(e) => {
          if (e.target.files?.length) {
            void handleUploadFiles(e.target.files, "audio");
            e.target.value = "";
          }
        }}
      />

      {/* Sub-navigation toolbar */}
      <div className="veh-panel-toolbar">
        <div className="veh-segmented" role="tablist" aria-label="Media & Audio sections">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "sources"}
            className={`veh-seg-btn ${tab === "sources" ? "veh-seg-btn--active" : ""}`}
            onClick={() => setTab("sources")}
          >
            Sources ({state.sources.clips.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "broll"}
            className={`veh-seg-btn ${tab === "broll" ? "veh-seg-btn--active" : ""}`}
            onClick={() => setTab("broll")}
          >
            B-Roll{placements.length > 0 ? ` (${placements.length})` : ""}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "audio"}
            className={`veh-seg-btn ${tab === "audio" ? "veh-seg-btn--active" : ""}`}
            onClick={() => setTab("audio")}
          >
            Voice &amp; Audio
          </button>
        </div>

        <div className="veh-spacer" />

        {tab === "sources" && (
          <>
            <button
              type="button"
              className="veh-btn veh-btn--sm"
              disabled={isDisabled}
              onClick={() => sourceInputRef.current?.click()}
            >
              <UploadIcon size={12} />
              <span>Add clips</span>
            </button>
            <button
              type="button"
              className="veh-btn veh-btn--ghost veh-btn--sm"
              disabled={isDisabled}
              onClick={() => void handleRescanSources()}
              title="Rescan workspace sources/ folder for newly dropped videos"
            >
              <RefreshIcon size={12} />
            </button>
            <button
              type="button"
              className="veh-btn veh-btn--primary veh-btn--sm"
              disabled={isDisabled || videoSources.length === 0}
              onClick={() => void handleAssemble()}
              title="Normalize & stitch ordered A-roll clips into one timeline"
            >
              <FilmIcon size={12} />
              <span>Assemble ({videoSources.length})</span>
            </button>
          </>
        )}

        {tab === "broll" && (
          <>
            <button
              type="button"
              className={`veh-btn veh-btn--sm ${showStockDrawer ? "veh-btn--active" : ""}`}
              onClick={() => {
                setShowStockDrawer((v) => !v);
                setShowWebDrawer(false);
              }}
            >
              <SearchIcon size={12} />
              <span>Stock</span>
            </button>
            <button
              type="button"
              className={`veh-btn veh-btn--sm ${showWebDrawer ? "veh-btn--active" : ""}`}
              onClick={() => {
                setShowWebDrawer((v) => !v);
                setShowStockDrawer(false);
              }}
            >
              <GlobeIcon size={12} />
              <span>Web capture</span>
            </button>
            <button
              type="button"
              className="veh-btn veh-btn--sm"
              disabled={isDisabled}
              onClick={() => brollInputRef.current?.click()}
            >
              <UploadIcon size={12} />
              <span>Upload</span>
            </button>
            {placements.length > 0 && (
              <button
                type="button"
                className="veh-btn veh-btn--primary veh-btn--sm"
                disabled={isDisabled || state.isEmpty}
                onClick={() => void handleRenderBroll()}
              >
                <FilmIcon size={12} />
                <span>Render B-Roll</span>
              </button>
            )}
          </>
        )}

        {tab === "audio" && (
          <>
            <div className="veh-segmented" role="group" aria-label="Voice isolation engine">
              <button
                type="button"
                className={`veh-seg-btn ${audioProvider === "elevenlabs" ? "veh-seg-btn--active" : ""}`}
                onClick={() => setAudioProvider("elevenlabs")}
                title="Studio-grade voice isolation via ElevenLabs API (removes background voices, chatter & room noise)"
              >
                <span
                  className={`veh-agent-dot ${state.audioProviders?.elevenlabsAvailable ? "veh-agent-dot--ready" : ""}`}
                  style={{ display: "inline-block", marginRight: 5 }}
                />
                ElevenLabs
              </button>
              <button
                type="button"
                className={`veh-seg-btn ${audioProvider === "local" ? "veh-seg-btn--active" : ""}`}
                onClick={() => setAudioProvider("local")}
                title="Offline local FFmpeg/RNNoise cleanup"
              >
                Local
              </button>
            </div>
            <button
              type="button"
              className="veh-btn veh-btn--primary veh-btn--sm"
              disabled={
                isDisabled ||
                state.isEmpty ||
                (audioProvider === "elevenlabs" &&
                  !state.audioProviders?.elevenlabsAvailable)
              }
              onClick={() => void handleEnhanceAudio()}
              title={
                audioProvider === "elevenlabs"
                  ? "Isolate foreground speech with ElevenLabs Audio Isolation API + lossless video copy"
                  : "Run offline FFmpeg/RNNoise cleanup + lossless video copy"
              }
            >
              <AudioWaveIcon size={12} />
              <span>
                {audioProvider === "elevenlabs" ? "Isolate Voice" : "Enhance Audio"}
              </span>
            </button>
          </>
        )}
      </div>

      <div className="veh-panel-body veh-media-body">
        {panelError && <div className="veh-error-banner">{panelError}</div>}

        {/* ==================== SOURCES TAB ==================== */}
        {tab === "sources" && (
          <div
            className={`veh-drop-region ${sourceDragOver ? "veh-drop-region--active" : ""}`}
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
              <div className="veh-media-empty-strip">
                <UploadIcon size={16} />
                <span>
                  Drag &amp; drop takes here, click <strong>Add clips</strong>, or
                  copy videos into <code>sources/</code>
                </span>
              </div>
            ) : (
              <div className="veh-clip-list">
                {state.sources.clips.map((clip, idx) => (
                  <div key={clip.id} className="veh-clip-row">
                    <span className="veh-clip-index veh-mono">
                      {idx + 1}
                    </span>
                    <div className="veh-clip-info">
                      <div className="veh-clip-name" title={clip.relativePath}>
                        {clip.fileName}
                      </div>
                      <div className="veh-clip-meta veh-mono">
                        {clip.id} · {fmtSec(clip.durationMs)}
                        {clip.width && clip.height
                          ? ` · ${clip.width}×${clip.height}`
                          : ""}
                      </div>
                    </div>
                    <select
                      className="veh-select veh-select--compact"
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
                    <div className="veh-clip-actions">
                      <button
                        type="button"
                        className="veh-icon-btn"
                        disabled={isDisabled || idx === 0}
                        onClick={() => void handleMoveSource(idx, -1)}
                        title="Move clip earlier"
                      >
                        <ArrowUpIcon size={11} />
                      </button>
                      <button
                        type="button"
                        className="veh-icon-btn"
                        disabled={
                          isDisabled || idx === state.sources.clips.length - 1
                        }
                        onClick={() => void handleMoveSource(idx, 1)}
                        title="Move clip later"
                      >
                        <ArrowDownIcon size={11} />
                      </button>
                      <button
                        type="button"
                        className="veh-icon-btn veh-icon-btn--danger"
                        disabled={isDisabled}
                        onClick={() => void handleRemoveSource(clip.id)}
                        title="Remove clip from project list"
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

        {/* ==================== B-ROLL & SEARCH TAB ==================== */}
        {tab === "broll" && (
          <div
            className={`veh-drop-region ${brollDragOver ? "veh-drop-region--active" : ""}`}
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
            {/* Stock search drawer */}
            {showStockDrawer && (
              <div className="veh-inline-drawer">
                <div className="veh-inline-drawer-row">
                  <input
                    className="veh-input"
                    style={{ flex: 1 }}
                    placeholder="Search Pixabay / Pexels stock B-roll (e.g. coding laptop, chess board)…"
                    value={stockQuery}
                    onChange={(e) => setStockQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        void handleStockSearch();
                      }
                    }}
                  />
                  <select
                    className="veh-select veh-select--compact"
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
                    className="veh-btn veh-btn--primary veh-btn--sm"
                    disabled={stockSearching || !stockQuery.trim()}
                    onClick={() => void handleStockSearch()}
                  >
                    {stockSearching ? "Searching…" : "Search"}
                  </button>
                </div>

                {stockCandidates.length > 0 && (
                  <div className="veh-stock-grid">
                    {stockCandidates.map((cand) => (
                      <div key={`${cand.provider}-${cand.id}`} className="veh-stock-card">
                        {cand.previewUrl && (
                          <img
                            className="veh-stock-thumb"
                            src={cand.previewUrl}
                            alt={cand.tags?.slice(0, 3).join(", ") || cand.id}
                            loading="lazy"
                          />
                        )}
                        <div className="veh-stock-card-top">
                          <span className="veh-pill">{cand.provider}</span>
                          <span className="veh-mono veh-muted" style={{ fontSize: 10 }}>
                            {cand.width}×{cand.height}
                            {cand.durationSec ? ` · ${cand.durationSec}s` : ""}
                          </span>
                        </div>
                        <div className="veh-stock-card-title">
                          {cand.title || cand.tags?.slice(0, 3).join(", ") || cand.id}
                        </div>
                        <button
                          type="button"
                          className="veh-btn veh-btn--xs veh-btn--primary"
                          disabled={isDisabled}
                          onClick={() => void handleDownloadStock(cand)}
                        >
                          Download to bin
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Web capture drawer */}
            {showWebDrawer && (
              <div className="veh-inline-drawer">
                <div className="veh-inline-drawer-row">
                  <input
                    className="veh-input"
                    style={{ flex: 1 }}
                    placeholder="https://example.com (records interactive/scrolling demo)"
                    value={webUrl}
                    onChange={(e) => setWebUrl(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        void handleCaptureWeb();
                      }
                    }}
                  />
                  <input
                    className="veh-input veh-input--compact"
                    style={{ width: 58 }}
                    type="number"
                    min={2}
                    max={20}
                    value={webDuration}
                    onChange={(e) => setWebDuration(e.target.value)}
                    title="Recording duration in seconds"
                  />
                  <span className="veh-muted" style={{ fontSize: 11 }}>
                    sec
                  </span>
                  <button
                    type="button"
                    className="veh-btn veh-btn--primary veh-btn--sm"
                    disabled={isDisabled || !webUrl.trim()}
                    onClick={() => void handleCaptureWeb()}
                  >
                    Record
                  </button>
                </div>
              </div>
            )}

            {/* Local bin search & category filters */}
            <div className="veh-broll-search-bar">
              <div className="veh-search-input-wrap">
                <SearchIcon size={12} className="veh-search-icon" />
                <input
                  className="veh-input veh-input--search"
                  placeholder="Search workspace assets (filename, tag, category)…"
                  value={assetQuery}
                  onChange={(e) => setAssetQuery(e.target.value)}
                />
              </div>
              <div className="veh-filter-pills">
                {(["all", "uploads", "stock", "web", "generated", "source"] as const).map(
                  (cat) => (
                    <button
                      key={cat}
                      type="button"
                      className={`veh-pill-btn ${assetCategory === cat ? "veh-pill-btn--active" : ""}`}
                      onClick={() => setAssetCategory(cat)}
                    >
                      {cat === "all" ? "All" : cat}
                    </button>
                  ),
                )}
              </div>
            </div>

            {/* Asset grid */}
            {brollAssets.length === 0 ? (
              <div className="veh-media-empty-strip">
                <UploadIcon size={15} />
                <span>
                  Drag &amp; drop B-roll videos or images here, or use{" "}
                  <strong>Stock</strong> / <strong>Web capture</strong> above.
                </span>
              </div>
            ) : (
              <div className="veh-asset-grid">
                {brollAssets.map((asset) => (
                  <div key={asset.relativePath} className="veh-asset-card">
                    <div className="veh-asset-card-head">
                      <span className="veh-pill">{asset.category}</span>
                      <span className="veh-mono veh-muted" style={{ fontSize: 10 }}>
                        {asset.kind}
                        {asset.durationMs ? ` · ${fmtSec(asset.durationMs)}` : ""}
                      </span>
                    </div>
                    <div className="veh-asset-card-name" title={asset.relativePath}>
                      {asset.fileName}
                    </div>
                    <div className="veh-asset-card-actions">
                      <button
                        type="button"
                        className="veh-btn veh-btn--xs"
                        disabled={isDisabled || state.isEmpty}
                        onClick={() => void handlePlaceAssetAtPlayhead(asset)}
                        title={`Place on timeline at ${(playheadMs / 1000).toFixed(1)}s`}
                      >
                        <PlusIcon size={10} />
                        <span>Place @ {(playheadMs / 1000).toFixed(1)}s</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Scheduled B-Roll placements */}
            {placements.length > 0 && (
              <div className="veh-placements-section">
                <div className="veh-section-micro-head">
                  <span>Timeline B-Roll Placements ({placements.length})</span>
                  <button
                    type="button"
                    className="veh-pill-btn"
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
                <div className="veh-clip-list">
                  {placements.map((p) => (
                    <div key={p.id} className="veh-clip-row">
                      <span className="veh-mono veh-muted" style={{ fontSize: 10.5 }}>
                        {(p.startMs / 1000).toFixed(1)}–{(p.endMs / 1000).toFixed(1)}s
                      </span>
                      <div className="veh-clip-info">
                        <div className="veh-clip-name" title={p.assetPath}>
                          {p.assetPath.split("/").pop()}
                        </div>
                      </div>
                      <select
                        className="veh-select veh-select--compact"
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
                          className="veh-select veh-select--compact"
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
                        className="veh-icon-btn veh-icon-btn--danger"
                        disabled={isDisabled}
                        onClick={() => void handleRemovePlacement(p.id)}
                        title="Remove placement"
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

        {/* ==================== VOICE & AUDIO TAB ==================== */}
        {tab === "audio" && (
          <div className="veh-audio-panel-body">
            {audioProvider === "elevenlabs" ? (
              <div className="veh-el-audio-card">
                <div className="veh-el-audio-head">
                  <div className="veh-el-audio-title">
                    <SparklesIcon size={13} style={{ color: "#93c5fd" }} />
                    <strong>ElevenLabs Voice Isolation</strong>
                    {state.audioProviders?.elevenlabsAvailable ? (
                      <span className="veh-pill veh-pill--emerald">API ready</span>
                    ) : (
                      <span className="veh-pill veh-pill--amber">
                        Set ELEVENLABS_API_KEY in .env
                      </span>
                    )}
                  </div>
                  <label className="veh-check-label">
                    <input
                      type="checkbox"
                      checked={normalizeLoudness}
                      onChange={(e) => setNormalizeLoudness(e.target.checked)}
                    />
                    <span>Normalize -14 LUFS</span>
                  </label>
                </div>
                <p className="veh-el-audio-desc">
                  Removes overlapping background voices, room chatter, reverb, and
                  ambient noise via ElevenLabs Audio Isolation, then muxes cleanly
                  back onto your video with lossless <code>-c:v copy</code>.
                </p>
              </div>
            ) : (
              <>
                <div className="veh-audio-preset-grid">
                  {AUDIO_PRESET_CARDS.map((p) => {
                    const selected = audioPreset === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        className={`veh-hf-tpl-card ${selected ? "veh-hf-tpl-card--selected" : ""}`}
                        onClick={() => handleSelectAudioPreset(p.id)}
                      >
                        <div className="veh-hf-tpl-top">
                          <span className="veh-hf-tpl-title">{p.title}</span>
                          <span className="veh-pill">{p.badge}</span>
                        </div>
                        <span className="veh-hf-tpl-desc">{p.summary}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="veh-audio-controls-row">
                  <label className="veh-check-label">
                    <input
                      type="checkbox"
                      checked={removeBgVoices}
                      onChange={(e) => setRemoveBgVoices(e.target.checked)}
                    />
                    <span>BG voice removal (RNNoise)</span>
                  </label>
                  <label className="veh-check-label">
                    <input
                      type="checkbox"
                      checked={voiceGate}
                      onChange={(e) => setVoiceGate(e.target.checked)}
                    />
                    <span>Foreground voice gate</span>
                  </label>
                  <label className="veh-check-label">
                    <input
                      type="checkbox"
                      checked={vocalEq}
                      onChange={(e) => setVocalEq(e.target.checked)}
                    />
                    <span>De-ess &amp; vocal EQ</span>
                  </label>
                </div>
              </>
            )}

            <div className="veh-audio-music-row">
              <MusicIcon size={13} style={{ color: "var(--veh-text-muted)", flexShrink: 0 }} />
              <select
                className="veh-select"
                style={{ minWidth: 160, flex: 1 }}
                aria-label="Background music track"
                value={selectedMusicPath}
                onChange={(e) => setSelectedMusicPath(e.target.value)}
              >
                <option value="">No background music</option>
                {audioAssets.map((a) => (
                  <option key={a.relativePath} value={a.relativePath}>
                    {a.fileName}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="veh-btn veh-btn--sm"
                disabled={isDisabled}
                onClick={() => musicInputRef.current?.click()}
              >
                <UploadIcon size={11} />
                <span>Upload track</span>
              </button>
              {selectedMusicPath && (
                <>
                  <label className="veh-music-vol">
                    <span className="veh-mono">{musicVolumeDb} dB</span>
                    <input
                      type="range"
                      min={-30}
                      max={-6}
                      step={1}
                      value={musicVolumeDb}
                      onChange={(e) => setMusicVolumeDb(Number(e.target.value))}
                    />
                  </label>
                  <label className="veh-check-label">
                    <input
                      type="checkbox"
                      checked={musicDucking}
                      onChange={(e) => setMusicDucking(e.target.checked)}
                    />
                    <span>Auto-duck</span>
                  </label>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
