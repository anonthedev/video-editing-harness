import type { HyperframesPlayer } from "@hyperframes/player";
import { Button } from "@hyperframes/studio/ui";
import {
  computeCompanionAudioSync,
  mapDraftTimeToSourceMs,
  mapSourceTimeToDraftMs,
} from "@veh/core/studio";
import { useEffect, useMemo, useRef, useState } from "react";
import { studioApi } from "../api.js";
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

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hfPlayerRef = useRef<HyperframesPlayer | null>(null);
  const hfAudioRef = useRef<HTMLAudioElement | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const draftPlan = state?.draftPlan ?? null;
  const activeVersion = state?.activeVersion ?? null;
  const isJobBusy = Boolean(state?.activeJob) || busy;

  const totalDurationMs = useMemo(() => {
    if (previewMode === "draft" && draftPlan) {
      return draftPlan.totalDraftDurationMs;
    }
    return activeVersion?.metadata.durationMs ?? state?.manifest.metadata.durationMs ?? 0;
  }, [previewMode, draftPlan, activeVersion, state?.manifest.metadata.durationMs]);

  const stageWidth =
    previewMode === "draft"
      ? (state?.manifest.metadata.width ?? activeVersion?.metadata.width ?? 1080)
      : (activeVersion?.metadata.width ?? state?.manifest.metadata.width ?? 1080);
  const stageHeight =
    previewMode === "draft"
      ? (state?.manifest.metadata.height ?? activeVersion?.metadata.height ?? 1920)
      : (activeVersion?.metadata.height ?? state?.manifest.metadata.height ?? 1920);
  const isPortraitStage = stageHeight >= stageWidth;

  const videoSrc = useMemo(() => {
    if (!state) {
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

  // Sync companion base audio track to <hyperframes-player> when the loaded
  // composition has no unmuted audio of its own (e.g. muted pip #base-video or
  // transparent overlay compositions).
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
        // Ignore before player is fully initialized.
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

  // Apply playbackRate to active media element.
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackRate;
    }
    if (hfPlayerRef.current) {
      try {
        hfPlayerRef.current.playbackRate = playbackRate;
      } catch {
        // Ignore if player is not yet initialized.
      }
    }
  }, [playbackRate, previewMode]);

  // Handle seek requests from transcript, timeline, or B-roll clicks.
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

  // Global Spacebar toggle event dispatched from App.tsx.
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

  // Smooth rAF skip-playback driver for Draft EDL mode & playhead sync.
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

  // Current face frame lookup for Face boxes overlay.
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
        text: `Committed ${res.state.activeVersion.id} (rough-cut).`,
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

  const playheadPct =
    totalDurationMs > 0
      ? Math.max(0, Math.min(100, (playheadMs / totalDurationMs) * 100))
      : 0;

  return (
    <div className="veh-panel">
      <div className="veh-panel-toolbar">
        <Button
          size="sm"
          variant={previewMode === "committed" ? "primary" : "secondary"}
          onClick={() => setPreviewMode("committed", true)}
        >
          Committed version
        </Button>
        <Button
          size="sm"
          variant={previewMode === "draft" ? "primary" : "secondary"}
          disabled={!draftPlan}
          onClick={() => setPreviewMode("draft", true)}
        >
          Draft EDL
        </Button>
        <Button
          size="sm"
          variant={previewMode === "hyperframes" ? "primary" : "secondary"}
          disabled={!selectedComposition}
          onClick={() => setPreviewMode("hyperframes", true)}
        >
          HyperFrames live
        </Button>

        <div className="veh-spacer" />

        {state.isEdlDirty && (
          <>
            <span className="veh-pill veh-pill--amber">
              Unrendered EDL changes
            </span>
            <Button
              size="sm"
              variant="primary"
              disabled={isJobBusy}
              onClick={handleRenderRoughCut}
            >
              Render rough cut
            </Button>
          </>
        )}

        <button
          type="button"
          className={`veh-btn veh-btn--sm ${showSafeZones ? "veh-btn--active" : ""}`}
          onClick={() => setShowSafeZones(!showSafeZones)}
        >
          Safe zones
        </button>
        <button
          type="button"
          className={`veh-btn veh-btn--sm ${showFaceBoxes ? "veh-btn--active" : ""}`}
          onClick={() => setShowFaceBoxes(!showFaceBoxes)}
        >
          Face boxes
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
            <span>No face track yet</span>
            <Button
              size="sm"
              variant="primary"
              disabled={isJobBusy}
              onClick={handleTrackFaces}
            >
              Track faces
            </Button>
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
            <Button size="sm" variant="primary" onClick={handleTogglePlay}>
              {isPlaying ? "Pause" : "Play"}
            </Button>
            <span className="veh-mono" style={{ fontSize: 12, whiteSpace: "nowrap" }}>
              {formatClock(playheadMs)} / {formatClock(totalDurationMs)}
            </span>
            {previewMode === "draft" && draftPlan && draftPlan.savedMs > 0 && (
              <span className="veh-pill veh-pill--emerald">
                Draft saves {(draftPlan.savedMs / 1000).toFixed(1)}s ({draftPlan.savedPercent}%)
              </span>
            )}
            <div className="veh-spacer" />
            <label className="veh-muted" style={{ fontSize: 11 }}>
              Speed
            </label>
            <select
              className="veh-select"
              value={String(playbackRate)}
              onChange={(e) => setPlaybackRate(Number(e.target.value))}
            >
              <option value="0.75">0.75x</option>
              <option value="1">1x</option>
              <option value="1.25">1.25x</option>
              <option value="1.5">1.5x</option>
              <option value="2">2x</option>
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
