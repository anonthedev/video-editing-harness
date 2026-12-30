import type { HyperframesPlayer } from "@hyperframes/player";
import {
  computeCompanionAudioSync,
  mapDraftTimeToSourceMs,
  mapSourceTimeToDraftMs,
} from "@veh/core/studio";
import { useEffect, useMemo, useRef, useState } from "react";
import { studioApi } from "../api.js";
import {
  CopyIcon,
  FaceIcon,
  FolderIcon,
  FrameIcon,
  PauseIcon,
  PlayIcon,
  ScissorsIcon,
  SparklesIcon,
  UploadIcon,
} from "../components/Icons.js";
import { useStudioStore } from "../store.js";

function formatClock(ms: number): string {
  const safe = Math.max(0, ms);
  const totalSeconds = safe / 1000;
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, "0")}:${secs.toFixed(1).padStart(4, "0")}`;
}

export function PreviewPanel() {
  const state = useStudioStore((s) => s.state);
  const previewMode = useStudioStore((s) => s.previewMode);
  const setPreviewMode = useStudioStore((s) => s.setPreviewMode);
  const playheadMs = useStudioStore((s) => s.playheadMs);
  const setPlayheadMs = useStudioStore((s) => s.setPlayheadMs);
  const seekRequest = useStudioStore((s) => s.seekRequest);
  const isPlaying = useStudioStore((s) => s.isPlaying);
  const setIsPlaying = useStudioStore((s) => s.setIsPlaying);
  const playbackRate = useStudioStore((s) => s.playbackRate);
  const setPlaybackRate = useStudioStore((s) => s.setPlaybackRate);
  const showSafeZones = useStudioStore((s) => s.showSafeZones);
  const setShowSafeZones = useStudioStore((s) => s.setShowSafeZones);
  const showFaceBoxes = useStudioStore((s) => s.showFaceBoxes);
  const setShowFaceBoxes = useStudioStore((s) => s.setShowFaceBoxes);
  const selectedComposition = useStudioStore((s) => s.selectedComposition);
  const hfPreviewRevision = useStudioStore((s) => s.hfPreviewRevision);
  const branchBaseVersionId = useStudioStore((s) => s.branchBaseVersionId);
  const setBranchBaseVersionId = useStudioStore((s) => s.setBranchBaseVersionId);
  const applyServerState = useStudioStore((s) => s.applyServerState);
  const setToast = useStudioStore((s) => s.setToast);
  const requestChatPrompt = useStudioStore((s) => s.requestChatPrompt);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hfPlayerRef = useRef<HyperframesPlayer | null>(null);
  const hfAudioRef = useRef<HTMLAudioElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const draftPlan = state?.draftPlan ?? null;
  const activeVersion = state?.activeVersion ?? null;
  const isJobBusy = Boolean(state?.activeJob) || busy;

  const totalDurationMs = useMemo(() => {
    if (previewMode === "draft" && draftPlan) {
      return draftPlan.totalDraftDurationMs;
    }
    return (
      activeVersion?.metadata.durationMs ??
      state?.manifest?.metadata.durationMs ??
      0
    );
  }, [
    previewMode,
    draftPlan,
    activeVersion,
    state?.manifest?.metadata.durationMs,
  ]);

  const stageWidth =
    previewMode === "draft"
      ? (state?.manifest?.metadata.width ?? activeVersion?.metadata.width ?? 1080)
      : (activeVersion?.metadata.width ?? state?.manifest?.metadata.width ?? 1080);
  const stageHeight =
    previewMode === "draft"
      ? (state?.manifest?.metadata.height ?? activeVersion?.metadata.height ?? 1920)
      : (activeVersion?.metadata.height ?? state?.manifest?.metadata.height ?? 1920);
  const isPortraitStage = stageHeight >= stageWidth;

  const videoSrc = useMemo(() => {
    if (!state || state.isEmpty) {
      return "";
    }
    if (previewMode === "draft") {
      const v0 = state.versionNodes.find((n) => n.id === "v0");
      return v0?.videoUrl ?? "/api/media/video/v0";
    }
    return activeVersion?.videoUrl ?? "/api/media/video/v0";
  }, [state, previewMode, activeVersion]);

  const hfSrc = useMemo(() => {
    if (!selectedComposition) {
      return "";
    }
    return `/api/compositions/${encodeURIComponent(selectedComposition)}/preview/index.html?rev=${hfPreviewRevision}`;
  }, [selectedComposition, hfPreviewRevision]);

  const hfBaseAudioSrc = useMemo(() => {
    if (!selectedComposition) {
      return "";
    }
    return `/api/compositions/${encodeURIComponent(selectedComposition)}/preview/media/base.mp4?rev=${hfPreviewRevision}`;
  }, [selectedComposition, hfPreviewRevision]);

  useEffect(() => {
    if (previewMode !== "hyperframes" || !selectedComposition) {
      const audio = hfAudioRef.current;
      if (audio && !audio.paused) {
        audio.pause();
      }
      return;
    }

    const player = hfPlayerRef.current;
    const audio = hfAudioRef.current;
    if (!player || !audio) {
      return;
    }

    const compositionHasOwnAudio = (): boolean => {
      try {
        const doc = player.iframeElement?.contentDocument;
        if (!doc) {
          return false;
        }
        const mediaEls = doc.querySelectorAll("video, audio");
        for (const el of mediaEls) {
          const media = el as HTMLMediaElement;
          if (!media.muted && !media.hasAttribute("muted") && media.volume > 0) {
            return true;
          }
        }
        return false;
      } catch {
        return false;
      }
    };

    const syncAudioSettings = () => {
      try {
        audio.muted = Boolean(player.muted);
        if (typeof player.volume === "number" && Number.isFinite(player.volume)) {
          audio.volume = Math.max(0, Math.min(1, player.volume));
        }
        if (
          typeof player.playbackRate === "number" &&
          Number.isFinite(player.playbackRate) &&
          player.playbackRate > 0
        ) {
          audio.playbackRate = player.playbackRate;
        }
      } catch {
        // Ignore before player is initialized.
      }
    };

    const syncAudioState = (forcePlay = false) => {
      syncAudioSettings();
      const ownAudio = compositionHasOwnAudio();
      const playerTime = Number.isFinite(player.currentTime)
        ? player.currentTime
        : 0;
      const decision = computeCompanionAudioSync({
        compositionHasOwnAudio: ownAudio,
        playerPaused: forcePlay ? false : Boolean(player.paused),
        playerTimeSec: playerTime,
        audioTimeSec: audio.currentTime,
        audioDurationSec: Number.isFinite(audio.duration) ? audio.duration : null,
        audioPaused: audio.paused,
      });

      if (decision.shouldPause) {
        audio.pause();
      }
      if (decision.seekToSec !== null && audio.readyState >= 1) {
        try {
          audio.currentTime = decision.seekToSec;
        } catch {
          // Ignore seek before metadata is loaded.
        }
      }
      if (decision.shouldPlay) {
        void audio.play().catch(() => {
          // Browser may block if not triggered by user gesture.
        });
      }
    };

    const onPlay = () => {
      setIsPlaying(true);
      syncAudioState(true);
    };
    const onPause = () => {
      setIsPlaying(false);
      audio.pause();
    };
    const onEnded = () => {
      setIsPlaying(false);
      audio.pause();
    };
    const onTimeUpdate = () => {
      const t = Number.isFinite(player.currentTime) ? player.currentTime : 0;
      setPlayheadMs(t * 1000);
      syncAudioState(false);
    };
    const onVolumeOrRate = () => {
      syncAudioSettings();
    };
    const onReady = () => {
      syncAudioState(false);
    };

    player.addEventListener("ready", onReady);
    player.addEventListener("play", onPlay);
    player.addEventListener("pause", onPause);
    player.addEventListener("ended", onEnded);
    player.addEventListener("timeupdate", onTimeUpdate);
    player.addEventListener("volumechange", onVolumeOrRate);
    player.addEventListener("ratechange", onVolumeOrRate);

    return () => {
      player.removeEventListener("ready", onReady);
      player.removeEventListener("play", onPlay);
      player.removeEventListener("pause", onPause);
      player.removeEventListener("ended", onEnded);
      player.removeEventListener("timeupdate", onTimeUpdate);
      player.removeEventListener("volumechange", onVolumeOrRate);
      player.removeEventListener("ratechange", onVolumeOrRate);
      audio.pause();
    };
  }, [previewMode, selectedComposition, hfPreviewRevision, setIsPlaying, setPlayheadMs]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackRate;
    }
    if (hfPlayerRef.current) {
      try {
        hfPlayerRef.current.playbackRate = playbackRate;
      } catch {
        // Ignore before player init.
      }
    }
  }, [playbackRate, previewMode]);

  useEffect(() => {
    if (!seekRequest) {
      return;
    }
    if (previewMode === "hyperframes") {
      const player = hfPlayerRef.current;
      if (player) {
        try {
          player.seek(seekRequest.timeMs / 1000);
        } catch {
          // Ignore seek errors before ready.
        }
      }
      return;
    }
    const video = videoRef.current;
    if (!video) {
      return;
    }
    if (previewMode === "draft" && draftPlan) {
      const sourceMs = mapDraftTimeToSourceMs(draftPlan, seekRequest.timeMs);
      video.currentTime = sourceMs / 1000;
    } else {
      video.currentTime = seekRequest.timeMs / 1000;
    }
  }, [seekRequest, previewMode, draftPlan]);

  useEffect(() => {
    const onTogglePlay = () => {
      if (previewMode === "hyperframes") {
        const player = hfPlayerRef.current;
        if (!player) {
          return;
        }
        if (player.paused) {
          player.play();
          setIsPlaying(true);
        } else {
          player.pause();
          setIsPlaying(false);
        }
        return;
      }
      const video = videoRef.current;
      if (!video) {
        return;
      }
      if (video.paused) {
        if (previewMode === "draft" && draftPlan) {
          const pos = mapSourceTimeToDraftMs(
            draftPlan,
            video.currentTime * 1000,
          );
          if (pos.reachedEnd) {
            video.currentTime = mapDraftTimeToSourceMs(draftPlan, 0) / 1000;
          } else if (pos.skipToSourceMs !== null) {
            video.currentTime = pos.skipToSourceMs / 1000;
          }
        }
        void video.play().catch(() => {
          setIsPlaying(false);
        });
      } else {
        video.pause();
      }
    };
    window.addEventListener("veh:toggle-play", onTogglePlay);
    return () => window.removeEventListener("veh:toggle-play", onTogglePlay);
  }, [previewMode, draftPlan, setIsPlaying]);

  useEffect(() => {
    if (previewMode === "hyperframes") {
      return;
    }
    let rafId = 0;
    const tick = () => {
      const video = videoRef.current;
      if (video) {
        const sourceMs = video.currentTime * 1000;
        if (previewMode === "draft" && draftPlan) {
          const pos = mapSourceTimeToDraftMs(draftPlan, sourceMs, {
            leadMs: 25,
          });
          if (pos.reachedEnd) {
            if (!video.paused) {
              video.pause();
            }
            setPlayheadMs(draftPlan.totalDraftDurationMs);
          } else if (pos.skipToSourceMs !== null) {
            video.currentTime = pos.skipToSourceMs / 1000;
            setPlayheadMs(pos.draftMs);
          } else {
            setPlayheadMs(pos.draftMs);
          }
        } else {
          setPlayheadMs(sourceMs);
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    if (isPlaying) {
      rafId = requestAnimationFrame(tick);
    }
    return () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
      }
    };
  }, [previewMode, draftPlan, isPlaying, setPlayheadMs]);

  const activeFaces = useMemo(() => {
    if (!showFaceBoxes || !state?.faces || state.faces.frames.length === 0) {
      return [];
    }
    const targetMs =
      previewMode === "draft" && draftPlan
        ? mapDraftTimeToSourceMs(draftPlan, playheadMs)
        : playheadMs;
    const frames = state.faces.frames;
    let best = frames[0]!;
    let bestDiff = Math.abs(best.timeMs - targetMs);
    for (let i = 1; i < frames.length; i++) {
      const diff = Math.abs(frames[i]!.timeMs - targetMs);
      if (diff < bestDiff) {
        best = frames[i]!;
        bestDiff = diff;
      }
    }
    return best.faces;
  }, [showFaceBoxes, state?.faces, previewMode, draftPlan, playheadMs]);

  const handleTogglePlay = () => {
    window.dispatchEvent(new CustomEvent("veh:toggle-play"));
  };

  const handleTimelineClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (totalDurationMs <= 0) {
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const targetMs = Math.round(ratio * totalDurationMs);
    setPlayheadMs(targetMs);
    const video = videoRef.current;
    if (video) {
      if (previewMode === "draft" && draftPlan) {
        video.currentTime = mapDraftTimeToSourceMs(draftPlan, targetMs) / 1000;
      } else {
        video.currentTime = targetMs / 1000;
      }
    }
  };

  const handleUploadSources = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) {
      return;
    }
    setPanelError(null);
    setBusy(true);
    try {
      const res = await studioApi.uploadMediaFiles(files, {
        target: "source",
        threadId: state?.activeThreadId,
      });
      applyServerState(res.state, { preferCommitted: true });
      setToast({
        kind: "success",
        text: `Added ${res.uploaded.length} source file${res.uploaded.length === 1 ? "" : "s"}.`,
      });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleTrackFaces = async () => {
    setPanelError(null);
    setBusy(true);
    try {
      const res = await studioApi.trackFaces({
        baseVersionId: branchBaseVersionId ?? undefined,
      });
      applyServerState(res.state);
      setToast({ kind: "success", text: "Face tracking completed offline." });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRenderRoughCut = async () => {
    setPanelError(null);
    setBusy(true);
    try {
      const res = await studioApi.renderRoughCut({
        baseVersionId: branchBaseVersionId ?? undefined,
      });
      applyServerState(res.state, { preferCommitted: true });
      setBranchBaseVersionId(null);
      setToast({
        kind: "success",
        text: `Committed ${res.state.activeVersion?.id ?? "new version"} (rough-cut).`,
      });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (!state) {
    return (
      <div className="veh-panel">
        <div className="veh-empty">Loading preview…</div>
      </div>
    );
  }

  // Folder-first empty project dropzone
  if (state.isEmpty) {
    const sourcesFolder = `${state.workspaceDir.replace(/\/+$/, "")}/sources`;
    return (
      <div className="veh-panel">
        <div className="veh-stage-wrap">
          <div
            className={`veh-empty-dropzone ${dragOver ? "veh-empty-dropzone--active" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              if (e.dataTransfer.files?.length) {
                void handleUploadSources(e.dataTransfer.files);
              }
            }}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="video/*,audio/*"
              style={{ display: "none" }}
              onChange={(e) => {
                if (e.target.files?.length) {
                  void handleUploadSources(e.target.files);
                  e.target.value = "";
                }
              }}
            />

            <div className="veh-empty-dropzone-icon">
              <UploadIcon size={22} />
            </div>
            <h2 className="veh-empty-dropzone-title">
              Drop source videos to begin
            </h2>
            <p className="veh-empty-dropzone-sub">
              Drag one or more video takes here, attach them directly in Agent
              Chat, or copy files into the folder below — Studio detects them
              live.
            </p>

            {panelError && (
              <div className="veh-error-banner" style={{ maxWidth: 420 }}>
                {panelError}
              </div>
            )}

            <div className="veh-empty-dropzone-actions">
              <button
                type="button"
                className="veh-btn veh-btn--primary"
                disabled={isJobBusy}
                onClick={() => fileInputRef.current?.click()}
              >
                <UploadIcon size={13} />
                <span>{busy ? "Uploading…" : "Choose source videos"}</span>
              </button>
              <button
                type="button"
                className="veh-btn"
                disabled={isJobBusy}
                onClick={() =>
                  requestChatPrompt(
                    "List the source clips in this project, assemble them into one clean timeline, remove filler words and pauses, and clean up background voices.",
                  )
                }
              >
                <SparklesIcon size={13} />
                <span>Ask Agent</span>
              </button>
            </div>

            <button
              type="button"
              className="veh-folder-copy-pill"
              title="Click to copy sources folder path"
              onClick={() => {
                void navigator.clipboard?.writeText(sourcesFolder);
                setToast({ kind: "info", text: "Copied sources/ path." });
              }}
            >
              <FolderIcon size={12} />
              <span className="veh-mono">{sourcesFolder}</span>
              <CopyIcon size={11} />
            </button>
          </div>
        </div>
      </div>
    );
  }

  const playheadPct =
    totalDurationMs > 0
      ? Math.max(0, Math.min(100, (playheadMs / totalDurationMs) * 100))
      : 0;

  return (
    <div className="veh-panel">
      <div className="veh-panel-toolbar">
        <div className="veh-segmented" role="group" aria-label="Preview mode">
          <button
            type="button"
            className={`veh-seg-btn ${previewMode === "committed" ? "veh-seg-btn--active" : ""}`}
            onClick={() => setPreviewMode("committed", true)}
          >
            Committed
          </button>
          <button
            type="button"
            className={`veh-seg-btn ${previewMode === "draft" ? "veh-seg-btn--active" : ""}`}
            disabled={!draftPlan}
            onClick={() => setPreviewMode("draft", true)}
          >
            Draft EDL
          </button>
          <button
            type="button"
            className={`veh-seg-btn ${previewMode === "hyperframes" ? "veh-seg-btn--active" : ""}`}
            disabled={!selectedComposition}
            onClick={() => setPreviewMode("hyperframes", true)}
          >
            Motion live
          </button>
        </div>

        <div className="veh-spacer" />

        {state.isEdlDirty && (
          <button
            type="button"
            className="veh-btn veh-btn--primary veh-btn--sm"
            disabled={isJobBusy}
            onClick={handleRenderRoughCut}
          >
            <ScissorsIcon size={12} />
            <span>Render cuts</span>
          </button>
        )}

        <button
          type="button"
          className={`veh-btn veh-btn--sm ${showSafeZones ? "veh-btn--active" : ""}`}
          onClick={() => setShowSafeZones(!showSafeZones)}
          title="Toggle 9:16 Reels/TikTok/Shorts safe-zone guides"
        >
          <FrameIcon size={12} />
          <span>Safe zones</span>
        </button>
        <button
          type="button"
          className={`veh-btn veh-btn--sm ${showFaceBoxes ? "veh-btn--active" : ""}`}
          onClick={() => setShowFaceBoxes(!showFaceBoxes)}
          title="Toggle detected speaker face bounding boxes"
        >
          <FaceIcon size={12} />
          <span>Faces</span>
        </button>
      </div>

      {panelError && (
        <div style={{ padding: "8px 10px 0" }}>
          <div className="veh-error-banner">{panelError}</div>
        </div>
      )}

      {showFaceBoxes && !state.faces && (
        <div style={{ padding: "8px 10px 0" }}>
          <div className="veh-info-banner">
            <span>No face track cached yet</span>
            <button
              type="button"
              className="veh-btn veh-btn--primary veh-btn--xs"
              disabled={isJobBusy}
              onClick={handleTrackFaces}
            >
              Track faces offline
            </button>
          </div>
        </div>
      )}

      <div className="veh-stage-wrap">
        {previewMode === "hyperframes" && selectedComposition ? (
          <div className="veh-hf-player-host">
            <div className="veh-stage-frame" style={{ width: "100%", height: "100%" }}>
              <hyperframes-player
                key={`${selectedComposition}:${hfPreviewRevision}`}
                ref={hfPlayerRef}
                src={hfSrc}
                controls="true"
                style={{ width: "100%", height: "100%" }}
              />
              <audio
                key={`audio:${selectedComposition}:${hfPreviewRevision}`}
                ref={hfAudioRef}
                src={hfBaseAudioSrc}
                preload="auto"
                style={{ display: "none" }}
              />
              {showSafeZones && (
                <svg
                  className="veh-stage-overlay"
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                >
                  <rect
                    x="4"
                    y="14"
                    width="81"
                    height="66"
                    fill="none"
                    stroke="#22c55e"
                    strokeWidth="0.6"
                    strokeDasharray="2 1.5"
                  />
                </svg>
              )}
            </div>
          </div>
        ) : (
          <div
            className="veh-stage-frame"
            style={{
              aspectRatio: `${stageWidth} / ${stageHeight}`,
              height: isPortraitStage ? "100%" : "auto",
              width: isPortraitStage ? "auto" : "100%",
            }}
          >
            <video
              ref={videoRef}
              className="veh-stage-video"
              src={videoSrc}
              playsInline
              onPlay={() => setIsPlaying(true)}
              onPause={() => setIsPlaying(false)}
              onEnded={() => setIsPlaying(false)}
              onTimeUpdate={(e) => {
                if (isPlaying) {
                  return;
                }
                const ms = e.currentTarget.currentTime * 1000;
                if (previewMode === "draft" && draftPlan) {
                  const pos = mapSourceTimeToDraftMs(draftPlan, ms);
                  setPlayheadMs(pos.draftMs);
                } else {
                  setPlayheadMs(ms);
                }
              }}
            />

            {(showSafeZones || showFaceBoxes) && (
              <svg
                className="veh-stage-overlay"
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
              >
                {showSafeZones && (
                  <>
                    <rect x="0" y="0" width="100" height="14" fill="rgba(239,68,68,0.16)" />
                    <rect x="0" y="80" width="100" height="20" fill="rgba(239,68,68,0.16)" />
                    <rect x="0" y="14" width="4" height="66" fill="rgba(239,68,68,0.16)" />
                    <rect x="85" y="14" width="15" height="66" fill="rgba(239,68,68,0.16)" />
                    <rect
                      x="4"
                      y="14"
                      width="81"
                      height="66"
                      fill="none"
                      stroke="#22c55e"
                      strokeWidth="0.6"
                      strokeDasharray="2 1.2"
                    />
                  </>
                )}

                {showFaceBoxes &&
                  activeFaces.map((face) => {
                    const isPrimary = face.trackId === state.faces?.primaryTrackId;
                    const stroke = isPrimary ? "#22c55e" : "#f59e0b";
                    return (
                      <g key={face.trackId}>
                        <rect
                          x={face.box.x * 100}
                          y={face.box.y * 100}
                          width={face.box.width * 100}
                          height={face.box.height * 100}
                          fill="none"
                          stroke={stroke}
                          strokeWidth="0.7"
                        />
                        {face.landmarks && (
                          <>
                            <circle cx={face.landmarks.rightEye.x * 100} cy={face.landmarks.rightEye.y * 100} r="0.8" fill={stroke} />
                            <circle cx={face.landmarks.leftEye.x * 100} cy={face.landmarks.leftEye.y * 100} r="0.8" fill={stroke} />
                            <circle cx={face.landmarks.nose.x * 100} cy={face.landmarks.nose.y * 100} r="0.8" fill={stroke} />
                            <circle cx={face.landmarks.rightMouth.x * 100} cy={face.landmarks.rightMouth.y * 100} r="0.8" fill={stroke} />
                            <circle cx={face.landmarks.leftMouth.x * 100} cy={face.landmarks.leftMouth.y * 100} r="0.8" fill={stroke} />
                          </>
                        )}
                      </g>
                    );
                  })}
              </svg>
            )}
          </div>
        )}
      </div>

      {previewMode !== "hyperframes" && (
        <div className="veh-transport">
          <div className="veh-transport-row">
            <button
              type="button"
              className="veh-play-btn"
              onClick={handleTogglePlay}
              title={isPlaying ? "Pause (Space)" : "Play (Space)"}
            >
              {isPlaying ? <PauseIcon size={13} /> : <PlayIcon size={13} />}
            </button>
            <span className="veh-timecode">
              {formatClock(playheadMs)}
              <span className="veh-muted"> / {formatClock(totalDurationMs)}</span>
            </span>
            {previewMode === "draft" && draftPlan && draftPlan.savedMs > 0 && (
              <span className="veh-pill veh-pill--emerald">
                -{(draftPlan.savedMs / 1000).toFixed(1)}s ({draftPlan.savedPercent}%)
              </span>
            )}
            <div className="veh-spacer" />
            <select
              className="veh-select veh-select--compact"
              aria-label="Playback speed"
              value={String(playbackRate)}
              onChange={(e) => setPlaybackRate(Number(e.target.value))}
            >
              <option value="0.75">0.75×</option>
              <option value="1">1×</option>
              <option value="1.25">1.25×</option>
              <option value="1.5">1.5×</option>
              <option value="2">2×</option>
            </select>
          </div>

          <div
            className="veh-timeline-track"
            onClick={handleTimelineClick}
            role="slider"
            aria-label="Timeline scrubber"
            aria-valuemin={0}
            aria-valuemax={totalDurationMs}
            aria-valuenow={Math.round(playheadMs)}
            tabIndex={0}
          >
            <div
              className="veh-timeline-progress"
              style={{ width: `${playheadPct}%` }}
            />

            {previewMode === "draft" &&
              draftPlan &&
              totalDurationMs > 0 &&
              draftPlan.segments.map((seg) => (
                <div
                  key={seg.index}
                  className="veh-timeline-seg"
                  style={{
                    left: `${(seg.draftStartMs / totalDurationMs) * 100}%`,
                    width: `${Math.max(0.4, (seg.durationMs / totalDurationMs) * 100)}%`,
                  }}
                />
              ))}

            {state.broll &&
              totalDurationMs > 0 &&
              state.broll.placements.map((clip) => (
                <div
                  key={clip.id}
                  className="veh-timeline-broll"
                  title={`${clip.id} (${clip.layout})`}
                  style={{
                    left: `${Math.min(100, (clip.startMs / totalDurationMs) * 100)}%`,
                    width: `${Math.max(0.6, ((clip.endMs - clip.startMs) / totalDurationMs) * 100)}%`,
                  }}
                />
              ))}

            <div
              className="veh-timeline-playhead"
              style={{ left: `${playheadPct}%` }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
