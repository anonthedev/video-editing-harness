import type { HyperframesPlayer } from "@hyperframes/player";
import {
  computeCompanionAudioSync,
  mapDraftTimeToSourceMs,
  mapSourceTimeToDraftMs,
} from "@shilp/core/studio";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { studioApi } from "../api.js";
import {
  CopyIcon,
  EyeIcon,
  FaceIcon,
  FolderIcon,
  FrameIcon,
  GuidesGridIcon,
  MaximizeIcon,
  MinimizeIcon,
  PauseIcon,
  PlayIcon,
  ScissorsIcon,
  SparklesIcon,
  StepBackIcon,
  StepForwardIcon,
  SwapIcon,
  UploadIcon,
  VolumeIcon,
  VolumeMuteIcon,
} from "../components/Icons.js";
import { useStudioStore } from "../store.js";
import {
  formatTimecode,
  formatVersionKind,
  interpolateFacesAtTime,
} from "../timecode.js";

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 2] as const;

export function PreviewPanel() {
  const state = useStudioStore((s) => s.state);
  const previewMode = useStudioStore((s) => s.previewMode);
  const setPreviewMode = useStudioStore((s) => s.setPreviewMode);
  const exitCompare = useStudioStore((s) => s.exitCompare);
  const compareVersionA = useStudioStore((s) => s.compareVersionA);
  const compareVersionB = useStudioStore((s) => s.compareVersionB);
  const setCompareVersions = useStudioStore((s) => s.setCompareVersions);
  const playheadMs = useStudioStore((s) => s.playheadMs);
  const setPlayheadMs = useStudioStore((s) => s.setPlayheadMs);
  const seekRequest = useStudioStore((s) => s.seekRequest);
  const isPlaying = useStudioStore((s) => s.isPlaying);
  const setIsPlaying = useStudioStore((s) => s.setIsPlaying);
  const isMuted = useStudioStore((s) => s.isMuted);
  const setIsMuted = useStudioStore((s) => s.setIsMuted);
  const playbackRate = useStudioStore((s) => s.playbackRate);
  const setPlaybackRate = useStudioStore((s) => s.setPlaybackRate);
  const showSafeZones = useStudioStore((s) => s.showSafeZones);
  const setShowSafeZones = useStudioStore((s) => s.setShowSafeZones);
  const showFaceBoxes = useStudioStore((s) => s.showFaceBoxes);
  const setShowFaceBoxes = useStudioStore((s) => s.setShowFaceBoxes);
  const showFaceLandmarks = useStudioStore((s) => s.showFaceLandmarks);
  const setShowFaceLandmarks = useStudioStore((s) => s.setShowFaceLandmarks);
  const focusMode = useStudioStore((s) => s.focusMode);
  const toggleFocusMode = useStudioStore((s) => s.toggleFocusMode);
  const selectedComposition = useStudioStore((s) => s.selectedComposition);
  const hfPreviewRevision = useStudioStore((s) => s.hfPreviewRevision);
  const branchBaseVersionId = useStudioStore((s) => s.branchBaseVersionId);
  const setBranchBaseVersionId = useStudioStore((s) => s.setBranchBaseVersionId);
  const applyServerState = useStudioStore((s) => s.applyServerState);
  const setToast = useStudioStore((s) => s.setToast);
  const requestChatPrompt = useStudioStore((s) => s.requestChatPrompt);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const compareVideoARef = useRef<HTMLVideoElement | null>(null);
  const compareVideoBRef = useRef<HTMLVideoElement | null>(null);
  const wipeContainerRef = useRef<HTMLDivElement | null>(null);
  const hfPlayerRef = useRef<HyperframesPlayer | null>(null);
  const hfAudioRef = useRef<HTMLAudioElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const guidesMenuRef = useRef<HTMLDivElement | null>(null);
  const scrubberRef = useRef<HTMLDivElement | null>(null);

  const lastHandledSeekSeqRef = useRef<number>(0);
  const hfSavedTimeRef = useRef<{ comp: string; timeSec: number } | null>(null);
  const scrubStateRef = useRef<{
    active: boolean;
    wasPlaying: boolean;
    rafId: number;
    pendingMs: number | null;
  }>({ active: false, wasPlaying: false, rafId: 0, pendingMs: null });
  const compareClockRef = useRef<{
    ms: number;
    lastTick: number;
  }>({ ms: 0, lastTick: 0 });

  const [panelError, setPanelError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [guidesOpen, setGuidesOpen] = useState(false);
  const [hfDurationMs, setHfDurationMs] = useState<number>(0);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [hoverScrub, setHoverScrub] = useState<{
    ms: number;
    pct: number;
    label?: string;
  } | null>(null);

  const [compareLayout, setCompareLayout] = useState<"side" | "wipe" | "flip">("wipe");
  const compareLayoutUserSetRef = useRef(false);
  const [compareAudio, setCompareAudio] = useState<"A" | "B">("B");
  const [wipePercent, setWipePercent] = useState(50);
  const [draggingWipe, setDraggingWipe] = useState(false);
  const [flipShowA, setFlipShowA] = useState(false);

  const draftPlan = state?.draftPlan ?? null;
  const activeVersion = state?.activeVersion ?? null;
  const isJobBusy = Boolean(state?.activeJob) || busy;

  const versionANode = useMemo(
    () =>
      state?.versionNodes.find((n) => n.id === compareVersionA) ??
      state?.versionNodes[0] ??
      null,
    [state?.versionNodes, compareVersionA],
  );
  const versionBNode = useMemo(
    () =>
      state?.versionNodes.find((n) => n.id === compareVersionB) ??
      activeVersion ??
      state?.versionNodes[state.versionNodes.length - 1] ??
      null,
    [state?.versionNodes, compareVersionB, activeVersion],
  );

  const stageWidth =
    previewMode === "draft"
      ? (state?.manifest?.metadata.width ?? activeVersion?.metadata.width ?? 1080)
      : (activeVersion?.metadata.width ?? state?.manifest?.metadata.width ?? 1080);
  const stageHeight =
    previewMode === "draft"
      ? (state?.manifest?.metadata.height ?? activeVersion?.metadata.height ?? 1920)
      : (activeVersion?.metadata.height ?? state?.manifest?.metadata.height ?? 1920);
  const isPortraitStage = stageHeight >= stageWidth;

  const activeFps =
    activeVersion?.metadata.fps ?? state?.manifest?.metadata.fps ?? 30;
  const frameStepMs = Math.max(16, Math.round(1000 / Math.max(1, activeFps)));

  // Default Compare layout to Wipe for portrait, Side for landscape unless user explicitly picked one.
  useEffect(() => {
    if (previewMode === "compare" && !compareLayoutUserSetRef.current) {
      setCompareLayout(isPortraitStage ? "wipe" : "side");
    }
  }, [previewMode, isPortraitStage]);

  const totalDurationMs = useMemo(() => {
    if (previewMode === "compare") {
      return Math.max(
        versionANode?.metadata.durationMs ?? 0,
        versionBNode?.metadata.durationMs ?? 0,
      );
    }
    if (previewMode === "hyperframes") {
      return (
        hfDurationMs ||
        activeVersion?.metadata.durationMs ||
        state?.manifest?.metadata.durationMs ||
        0
      );
    }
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
    versionANode,
    versionBNode,
    hfDurationMs,
    state?.manifest?.metadata.durationMs,
  ]);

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

  // Close Guides popover on outside click / Escape.
  useEffect(() => {
    if (!guidesOpen) return;
    const onDown = (e: MouseEvent) => {
      if (guidesMenuRef.current && !guidesMenuRef.current.contains(e.target as Node)) {
        setGuidesOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setGuidesOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [guidesOpen]);

  // Sync mute & playbackRate across all active players (guarding HyperFrames against redundant emits).
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackRate;
      videoRef.current.muted = isMuted;
    }
    if (compareVideoARef.current) {
      compareVideoARef.current.playbackRate = playbackRate;
      compareVideoARef.current.muted = isMuted || compareAudio !== "A";
    }
    if (compareVideoBRef.current) {
      compareVideoBRef.current.playbackRate = playbackRate;
      compareVideoBRef.current.muted = isMuted || compareAudio !== "B";
    }
    if (hfPlayerRef.current) {
      try {
        if (hfPlayerRef.current.playbackRate !== playbackRate) {
          hfPlayerRef.current.playbackRate = playbackRate;
        }
        if (Boolean(hfPlayerRef.current.muted) !== isMuted) {
          hfPlayerRef.current.muted = isMuted;
        }
      } catch {
        // Ignore before player init.
      }
    }
    if (hfAudioRef.current) {
      hfAudioRef.current.playbackRate = playbackRate;
      hfAudioRef.current.muted = isMuted;
    }
  }, [playbackRate, isMuted, compareAudio, previewMode, compareVersionA, compareVersionB, compareLayout]);

  // Unified seek function across all 4 preview modes.
  const applySeekMs = useCallback(
    (rawMs: number) => {
      const clamped = Math.max(
        0,
        totalDurationMs > 0 ? Math.min(rawMs, totalDurationMs) : rawMs,
      );
      setPlayheadMs(clamped);

      if (previewMode === "compare") {
        compareClockRef.current.ms = clamped;
        const tSec = clamped / 1000;
        const syncClip = (
          v: HTMLVideoElement | null,
          side: "A" | "B",
          durMs?: number,
        ) => {
          if (!v) return;
          const cap = Number.isFinite(v.duration)
            ? v.duration
            : durMs
              ? durMs / 1000
              : tSec;
          const ended = cap > 0 && tSec >= cap - 0.025;
          v.muted = isMuted || compareAudio !== side || ended;
          try {
            v.currentTime = Math.max(0, Math.min(tSec, Math.max(0, cap - 0.02)));
          } catch {
            // Ignore before metadata loads.
          }
        };
        syncClip(compareVideoARef.current, "A", versionANode?.metadata.durationMs);
        syncClip(compareVideoBRef.current, "B", versionBNode?.metadata.durationMs);
        return;
      }

      if (previewMode === "hyperframes") {
        const player = hfPlayerRef.current;
        if (player) {
          const sec = clamped / 1000;
          if (selectedComposition) {
            hfSavedTimeRef.current = { comp: selectedComposition, timeSec: sec };
          }
          try {
            player.seek(sec);
          } catch {
            // Ignore seek before ready.
          }
        }
        return;
      }

      const video = videoRef.current;
      if (!video) return;
      const targetSec =
        previewMode === "draft" && draftPlan
          ? mapDraftTimeToSourceMs(draftPlan, clamped) / 1000
          : clamped / 1000;
      try {
        video.currentTime = targetSec;
      } catch {
        // Ignore seek before metadata.
      }
    },
    [
      totalDurationMs,
      setPlayheadMs,
      previewMode,
      isMuted,
      compareAudio,
      versionANode?.metadata.durationMs,
      versionBNode?.metadata.durationMs,
      selectedComposition,
      draftPlan,
    ],
  );

  // Unified pause / resume helpers (used by drag-scrubbing and toggle-play).
  const pauseActivePlayer = useCallback(() => {
    if (previewMode === "compare") {
      compareVideoARef.current?.pause();
      compareVideoBRef.current?.pause();
      setIsPlaying(false);
      return;
    }
    if (previewMode === "hyperframes") {
      try {
        hfPlayerRef.current?.pause();
      } catch {
        // Ignore before init.
      }
      hfAudioRef.current?.pause();
      setIsPlaying(false);
      return;
    }
    videoRef.current?.pause();
    setIsPlaying(false);
  }, [previewMode, setIsPlaying]);

  const playActivePlayer = useCallback(() => {
    if (previewMode === "compare") {
      const va = compareVideoARef.current;
      const vb = compareVideoBRef.current;
      if (!va && !vb) return;
      if (totalDurationMs > 0 && compareClockRef.current.ms >= totalDurationMs - 30) {
        compareClockRef.current.ms = 0;
        applySeekMs(0);
      }
      const curSec = compareClockRef.current.ms / 1000;
      const durA =
        va && Number.isFinite(va.duration)
          ? va.duration
          : (versionANode?.metadata.durationMs ?? 0) / 1000;
      const durB =
        vb && Number.isFinite(vb.duration)
          ? vb.duration
          : (versionBNode?.metadata.durationMs ?? 0) / 1000;

      const plays: Array<Promise<void> | undefined> = [];
      if (va && curSec < Math.max(0, durA - 0.04)) {
        va.muted = isMuted || compareAudio !== "A";
        if (Math.abs(va.currentTime - curSec) > 0.08) va.currentTime = curSec;
        plays.push(va.play());
      } else if (va) {
        va.muted = true;
        va.pause();
      }
      if (vb && curSec < Math.max(0, durB - 0.04)) {
        vb.muted = isMuted || compareAudio !== "B";
        if (Math.abs(vb.currentTime - curSec) > 0.08) vb.currentTime = curSec;
        plays.push(vb.play());
      } else if (vb) {
        vb.muted = true;
        vb.pause();
      }
      compareClockRef.current.lastTick = performance.now();
      setIsPlaying(true);
      void Promise.allSettled(plays);
      return;
    }

    if (previewMode === "hyperframes") {
      const player = hfPlayerRef.current;
      if (!player) return;
      try {
        player.play();
        setIsPlaying(true);
      } catch {
        setIsPlaying(false);
      }
      return;
    }

    const video = videoRef.current;
    if (!video) return;
    if (previewMode === "draft" && draftPlan) {
      const pos = mapSourceTimeToDraftMs(draftPlan, video.currentTime * 1000);
      if (pos.reachedEnd) {
        video.currentTime = mapDraftTimeToSourceMs(draftPlan, 0) / 1000;
      } else if (pos.skipToSourceMs !== null) {
        video.currentTime = pos.skipToSourceMs / 1000;
      }
    }
    void video.play().catch(() => setIsPlaying(false));
  }, [
    previewMode,
    totalDurationMs,
    applySeekMs,
    isMuted,
    compareAudio,
    versionANode?.metadata.durationMs,
    versionBNode?.metadata.durationMs,
    draftPlan,
    setIsPlaying,
  ]);

  const togglePlay = useCallback(() => {
    // Reconcile against actual media paused state so UI never gets stuck unable to pause.
    let currentlyPlaying = isPlaying;
    if (previewMode === "hyperframes") {
      if (hfPlayerRef.current) {
        currentlyPlaying = !hfPlayerRef.current.paused;
      }
    } else if (previewMode === "compare") {
      const va = compareVideoARef.current;
      const vb = compareVideoBRef.current;
      if (va || vb) {
        currentlyPlaying =
          isPlaying || Boolean(va && !va.paused) || Boolean(vb && !vb.paused);
      }
    } else if (videoRef.current) {
      currentlyPlaying = !videoRef.current.paused;
    }

    if (currentlyPlaying) {
      pauseActivePlayer();
    } else {
      playActivePlayer();
    }
  }, [isPlaying, previewMode, pauseActivePlayer, playActivePlayer]);

  // Keep newly mounted video/compare players synced to current playheadMs (and resume if playing across Compare layout switches).
  useEffect(() => {
    if (previewMode === "hyperframes") {
      return;
    }
    const targetMs = Math.max(
      0,
      totalDurationMs > 0
        ? Math.min(useStudioStore.getState().playheadMs, totalDurationMs)
        : useStudioStore.getState().playheadMs,
    );
    const shouldPlay = useStudioStore.getState().isPlaying;

    if (previewMode === "compare") {
      compareClockRef.current.ms = targetMs;
      const tSec = targetMs / 1000;
      const cleanups: Array<() => void> = [];
      const attachSync = (
        v: HTMLVideoElement | null,
        side: "A" | "B",
        durMs?: number,
      ) => {
        if (!v) return;
        const syncNow = () => {
          const cap = Number.isFinite(v.duration)
            ? v.duration
            : durMs
              ? durMs / 1000
              : tSec;
          const ended = cap > 0 && tSec >= cap - 0.025;
          v.playbackRate = useStudioStore.getState().playbackRate;
          v.muted = useStudioStore.getState().isMuted || compareAudio !== side || ended;
          try {
            v.currentTime = Math.max(0, Math.min(tSec, Math.max(0, cap - 0.02)));
          } catch {
            // Ignore seek before ready.
          }
          if (shouldPlay && !ended) {
            void v.play().catch(() => {});
          } else if (!v.paused) {
            v.pause();
          }
        };
        if (v.readyState >= 1) {
          syncNow();
        } else {
          v.addEventListener("loadedmetadata", syncNow, { once: true });
          cleanups.push(() => v.removeEventListener("loadedmetadata", syncNow));
        }
      };
      attachSync(compareVideoARef.current, "A", versionANode?.metadata.durationMs);
      attachSync(compareVideoBRef.current, "B", versionBNode?.metadata.durationMs);
      return () => {
        for (const fn of cleanups) fn();
      };
    }

    const video = videoRef.current;
    if (!video) return;
    const syncVideo = () => {
      const targetSec =
        previewMode === "draft" && draftPlan
          ? mapDraftTimeToSourceMs(draftPlan, targetMs) / 1000
          : targetMs / 1000;
      try {
        if (Math.abs(video.currentTime - targetSec) > 0.05) {
          video.currentTime = targetSec;
        }
      } catch {
        // Ignore seek before ready.
      }
      setPlayheadMs(targetMs);
    };
    if (video.readyState >= 1) {
      syncVideo();
      return;
    }
    video.addEventListener("loadedmetadata", syncVideo, { once: true });
    return () => video.removeEventListener("loadedmetadata", syncVideo);
  }, [
    previewMode,
    compareLayout,
    videoSrc,
    versionANode?.videoUrl,
    versionBNode?.videoUrl,
    compareAudio,
    draftPlan,
    totalDurationMs,
    versionANode?.metadata.durationMs,
    versionBNode?.metadata.durationMs,
    setPlayheadMs,
  ]);

  // HyperFrames player lifecycle: companion audio sync + duration read + playhead restore on ready!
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
        if (!doc) return false;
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

    // Sync companion `<audio>` ONLY from player/store — never write back to `player` here
    // to avoid infinite `ratechange` / `volumechange` feedback recursion.
    const syncCompanionAudioSettings = () => {
      try {
        const storeMuted = useStudioStore.getState().isMuted;
        const storeRate = useStudioStore.getState().playbackRate;
        audio.muted = storeMuted || Boolean(player.muted);
        if (typeof player.volume === "number" && Number.isFinite(player.volume)) {
          audio.volume = Math.max(0, Math.min(1, player.volume));
        }
        const effectiveRate =
          typeof player.playbackRate === "number" &&
          Number.isFinite(player.playbackRate) &&
          player.playbackRate > 0
            ? player.playbackRate
            : storeRate;
        audio.playbackRate = effectiveRate;
      } catch {
        // Ignore before player init.
      }
    };

    const syncAudioState = (forcePlay = false) => {
      syncCompanionAudioSettings();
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
          // Ignore seek before metadata.
        }
      }
      if (decision.shouldPlay) {
        void audio.play().catch(() => {
          // Browser autoplay policy may block without gesture.
        });
      }
    };

    const readDuration = () => {
      const durSec = Number.isFinite(player.duration) ? player.duration : 0;
      if (durSec > 0) {
        setHfDurationMs(Math.round(durSec * 1000));
      }
      return durSec;
    };

    const onReady = () => {
      const durSec = readDuration();
      const saved = hfSavedTimeRef.current;
      if (saved && saved.comp === selectedComposition && saved.timeSec > 0) {
        const clampedSec =
          durSec > 0 ? Math.min(saved.timeSec, Math.max(0, durSec - 0.02)) : saved.timeSec;
        try {
          player.seek(clampedSec);
          setPlayheadMs(clampedSec * 1000);
        } catch {
          // Ignore seek error.
        }
      }
      syncAudioState(false);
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
      readDuration();
      if (scrubStateRef.current.active) return;
      const t = Number.isFinite(player.currentTime) ? player.currentTime : 0;
      hfSavedTimeRef.current = { comp: selectedComposition, timeSec: t };
      setPlayheadMs(t * 1000);
      syncAudioState(false);
    };
    const onVolumeOrRate = () => {
      syncCompanionAudioSettings();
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

  // Consume external seek requests exactly once per seq.
  useEffect(() => {
    if (!seekRequest || seekRequest.seq === lastHandledSeekSeqRef.current) {
      return;
    }
    lastHandledSeekSeqRef.current = seekRequest.seq;
    applySeekMs(seekRequest.timeMs);
  }, [seekRequest, applySeekMs]);

  // Listen to global play/pause & step keyboard events.
  useEffect(() => {
    const onToggle = () => togglePlay();
    const onStep = (ev: Event) => {
      const detail = (ev as CustomEvent<{ delta: number | string }>).detail;
      if (!detail) return;
      const cur = useStudioStore.getState().playheadMs;
      if (detail.delta === "start") {
        applySeekMs(0);
      } else if (detail.delta === "end") {
        applySeekMs(totalDurationMs);
      } else if (detail.delta === "frame-back") {
        applySeekMs(cur - frameStepMs);
      } else if (detail.delta === "frame-forward") {
        applySeekMs(cur + frameStepMs);
      } else if (typeof detail.delta === "number") {
        applySeekMs(cur + detail.delta);
      }
    };
    window.addEventListener("shilp:toggle-play", onToggle);
    window.addEventListener("shilp:step", onStep);
    return () => {
      window.removeEventListener("shilp:toggle-play", onToggle);
      window.removeEventListener("shilp:step", onStep);
    };
  }, [togglePlay, applySeekMs, totalDurationMs, frameStepMs]);

  // Playback rAF loop (Draft skip-playback + common Compare clock up to max(A, B)).
  useEffect(() => {
    if (previewMode === "hyperframes" || !isPlaying) {
      return;
    }
    let rafId = 0;
    compareClockRef.current.ms = useStudioStore.getState().playheadMs;
    compareClockRef.current.lastTick = performance.now();

    const tick = (now: number) => {
      if (scrubStateRef.current.active) {
        rafId = requestAnimationFrame(tick);
        return;
      }

      if (previewMode === "compare") {
        const dt = Math.max(0, Math.min(250, now - compareClockRef.current.lastTick));
        compareClockRef.current.lastTick = now;
        const nextMs = compareClockRef.current.ms + dt * playbackRate;
        const va = compareVideoARef.current;
        const vb = compareVideoBRef.current;

        const durAMs =
          va && Number.isFinite(va.duration)
            ? va.duration * 1000
            : (versionANode?.metadata.durationMs ?? 0);
        const durBMs =
          vb && Number.isFinite(vb.duration)
            ? vb.duration * 1000
            : (versionBNode?.metadata.durationMs ?? 0);
        const maxMs = Math.max(durAMs, durBMs, totalDurationMs);

        // Hold shorter clip at its final frame and silence its audio once ended; keep active audio unmuted before end.
        if (va && durAMs > 0) {
          if (nextMs >= durAMs - 25) {
            if (!va.paused) va.pause();
            va.muted = true;
          } else {
            va.muted = isMuted || compareAudio !== "A";
          }
        }
        if (vb && durBMs > 0) {
          if (nextMs >= durBMs - 25) {
            if (!vb.paused) vb.pause();
            vb.muted = true;
          } else {
            vb.muted = isMuted || compareAudio !== "B";
          }
        }

        if (maxMs > 0 && nextMs >= maxMs) {
          compareClockRef.current.ms = maxMs;
          setPlayheadMs(maxMs);
          va?.pause();
          vb?.pause();
          setIsPlaying(false);
          return;
        }

        compareClockRef.current.ms = nextMs;
        setPlayheadMs(nextMs);
        rafId = requestAnimationFrame(tick);
        return;
      }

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
            setIsPlaying(false);
            return;
          }
          if (pos.skipToSourceMs !== null) {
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

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [
    previewMode,
    isPlaying,
    isMuted,
    compareAudio,
    playbackRate,
    draftPlan,
    totalDurationMs,
    versionANode?.metadata.durationMs,
    versionBNode?.metadata.durationMs,
    setPlayheadMs,
    setIsPlaying,
  ]);

  // Interpolated face boxes at playhead time.
  const activeFaces = useMemo(() => {
    if (!showFaceBoxes || !state?.faces || state.faces.frames.length === 0) {
      return [];
    }
    const targetMs =
      previewMode === "draft" && draftPlan
        ? mapDraftTimeToSourceMs(draftPlan, playheadMs)
        : playheadMs;
    return interpolateFacesAtTime(state.faces.frames, targetMs);
  }, [showFaceBoxes, state?.faces, previewMode, draftPlan, playheadMs]);

  // Pointer-capture drag scrubbing with RAF coalescing.
  const clientXToMs = useCallback(
    (clientX: number): { ms: number; pct: number } => {
      const el = scrubberRef.current;
      if (!el || totalDurationMs <= 0) {
        return { ms: 0, pct: 0 };
      }
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) {
        return { ms: 0, pct: 0 };
      }
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      return { ms: Math.round(ratio * totalDurationMs), pct: ratio * 100 };
    },
    [totalDurationMs],
  );

  const findHoveredBrollLabel = useCallback(
    (ms: number): string | undefined => {
      if (previewMode !== "committed" || !state?.broll) return undefined;
      const hit = state.broll.placements.find(
        (p) => ms >= p.startMs && ms <= p.endMs,
      );
      if (!hit) return undefined;
      const name = hit.assetPath.split("/").pop() ?? hit.id;
      return `B-roll · ${name}`;
    },
    [previewMode, state?.broll],
  );

  const handleScrubPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (totalDurationMs <= 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const wasPlaying = isPlaying;
    scrubStateRef.current.active = true;
    scrubStateRef.current.wasPlaying = wasPlaying;
    setIsScrubbing(true);
    if (wasPlaying) {
      pauseActivePlayer();
    }
    const { ms, pct } = clientXToMs(e.clientX);
    setHoverScrub({ ms, pct, label: findHoveredBrollLabel(ms) });
    applySeekMs(ms);
  };

  const handleScrubPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (totalDurationMs <= 0) return;
    const { ms, pct } = clientXToMs(e.clientX);
    setHoverScrub({ ms, pct, label: findHoveredBrollLabel(ms) });

    if (!scrubStateRef.current.active) return;
    scrubStateRef.current.pendingMs = ms;
    if (!scrubStateRef.current.rafId) {
      scrubStateRef.current.rafId = requestAnimationFrame(() => {
        scrubStateRef.current.rafId = 0;
        const next = scrubStateRef.current.pendingMs;
        if (next !== null) {
          applySeekMs(next);
        }
      });
    }
  };

  const finishScrub = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!scrubStateRef.current.active) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (scrubStateRef.current.rafId) {
      cancelAnimationFrame(scrubStateRef.current.rafId);
      scrubStateRef.current.rafId = 0;
    }
    const finalMs = scrubStateRef.current.pendingMs;
    const shouldResume = scrubStateRef.current.wasPlaying;
    scrubStateRef.current.active = false;
    scrubStateRef.current.wasPlaying = false;
    scrubStateRef.current.pendingMs = null;
    setIsScrubbing(false);
    if (finalMs !== null) {
      applySeekMs(finalMs);
    }
    if (shouldResume) {
      playActivePlayer();
    }
  };

  const handleScrubKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (totalDurationMs <= 0) return;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      applySeekMs(playheadMs - (e.shiftKey ? 5000 : frameStepMs));
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      applySeekMs(playheadMs + (e.shiftKey ? 5000 : frameStepMs));
    } else if (e.key === "PageDown") {
      e.preventDefault();
      applySeekMs(playheadMs - 5000);
    } else if (e.key === "PageUp") {
      e.preventDefault();
      applySeekMs(playheadMs + 5000);
    } else if (e.key === "Home") {
      e.preventDefault();
      applySeekMs(0);
    } else if (e.key === "End") {
      e.preventDefault();
      applySeekMs(totalDurationMs);
    }
  };

  // Wipe handle pointer-capture drag (isolated from video click-to-play!).
  const updateWipeFromClientX = (clientX: number) => {
    const el = wipeContainerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
    setWipePercent(pct);
  };

  const handleUploadSources = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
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
        text: `Committed ${res.state.activeVersion?.id ?? "new version"} (rough cut).`,
      });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (!state) {
    return (
      <div className="shilp-stage-panel">
        <div className="shilp-empty">Loading monitor…</div>
      </div>
    );
  }

  // Empty project dropzone
  if (state.isEmpty) {
    const sourcesFolder = `${state.workspaceDir.replace(/\/+$/, "")}/sources`;
    const hasAudioOnly =
      state.sources.clips.length > 0 &&
      state.sources.clips.every((c) => c.kind === "audio");

    return (
      <div className="shilp-stage-panel">
        <div className="shilp-stage-well">
          <div
            className={`shilp-empty-dropzone ${dragOver ? "shilp-empty-dropzone--active" : ""}`}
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

            <div className="shilp-empty-dropzone-icon">
              <UploadIcon size={20} />
            </div>
            <h2 className="shilp-empty-dropzone-title">
              {hasAudioOnly
                ? "Add a video clip to begin editing"
                : "Drop source videos"}
            </h2>
            <p className="shilp-empty-dropzone-sub">
              {hasAudioOnly
                ? `${state.sources.clips.length} audio file(s) found. Add at least one video take to initialize the timeline.`
                : "Drag one or more takes here, attach them in Agent Chat, or place files in the watched folder below."}
            </p>

            {panelError && (
              <div className="shilp-error-banner" style={{ maxWidth: 420 }}>
                {panelError}
              </div>
            )}

            <div className="shilp-empty-dropzone-actions">
              <button
                type="button"
                className="shilp-btn shilp-btn--primary"
                disabled={isJobBusy}
                onClick={() => fileInputRef.current?.click()}
              >
                <UploadIcon size={13} />
                <span>{busy ? "Uploading…" : "Choose source videos"}</span>
              </button>
              <button
                type="button"
                className="shilp-btn"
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
              className="shilp-folder-copy-pill"
              title="Copy watched sources/ folder path"
              onClick={() => {
                void navigator.clipboard
                  ?.writeText(sourcesFolder)
                  .then(() =>
                    setToast({ kind: "info", text: "Copied sources/ path." }),
                  )
                  .catch(() =>
                    setToast({ kind: "error", text: "Clipboard copy failed." }),
                  );
              }}
            >
              <FolderIcon size={12} />
              <span className="shilp-mono">{sourcesFolder}</span>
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
  const anyGuideActive = showSafeZones || showFaceBoxes;

  return (
    <div className="shilp-stage-panel">
      {/* 36px Quiet Stage Header */}
      <div className="shilp-stage-header">
        <div className="shilp-stage-tabs" role="tablist" aria-label="Monitor source">
          <button
            type="button"
            role="tab"
            aria-selected={previewMode === "committed"}
            className={`shilp-stage-tab ${previewMode === "committed" ? "shilp-stage-tab--active" : ""}`}
            onClick={() => setPreviewMode("committed", true)}
          >
            Committed
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={previewMode === "draft"}
            className={`shilp-stage-tab ${previewMode === "draft" ? "shilp-stage-tab--active" : ""}`}
            disabled={!draftPlan}
            title={
              draftPlan
                ? "Instant client-side preview of working EDL"
                : "Generate a transcript in Script to unlock Draft preview"
            }
            onClick={() => setPreviewMode("draft", true)}
          >
            <span>Draft</span>
            {state.isEdlDirty && <span className="shilp-tab-dot" aria-label="Unrendered edits" />}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={previewMode === "hyperframes"}
            className={`shilp-stage-tab ${previewMode === "hyperframes" ? "shilp-stage-tab--active" : ""}`}
            disabled={!selectedComposition}
            title={
              selectedComposition
                ? `Live motion preview (${selectedComposition})`
                : "Create a Motion composition to preview live"
            }
            onClick={() => setPreviewMode("hyperframes", true)}
          >
            Motion
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={previewMode === "compare"}
            className={`shilp-stage-tab ${previewMode === "compare" ? "shilp-stage-tab--active" : ""}`}
            disabled={state.versionNodes.length < 2}
            title={
              state.versionNodes.length < 2
                ? "Commit at least 2 versions to compare"
                : "Compare any two versions"
            }
            onClick={() => setPreviewMode("compare", true)}
          >
            Compare
          </button>
        </div>

        <div className="shilp-spacer" />

        {/* Dirty EDL Render owner lives in Monitor header so closing Script never hides it */}
        {state.isEdlDirty && (
          <div className="shilp-dirty-pill">
            <span className="shilp-dirty-label" title="Unrendered EDL changes">
              Unrendered cuts
            </span>
            <button
              type="button"
              className="shilp-btn shilp-btn--xs shilp-dirty-btn"
              disabled={isJobBusy}
              onClick={() => void handleRenderRoughCut()}
              title={`Render working EDL from v0 (parent: ${branchBaseVersionId ?? activeVersion?.id ?? "v0"})`}
            >
              <ScissorsIcon size={11} />
              <span>Render rough cut</span>
            </button>
          </div>
        )}

        {/* Consolidated Guides Menu */}
        <div className="shilp-popover-anchor" ref={guidesMenuRef}>
          <button
            type="button"
            className={`shilp-icon-btn shilp-stage-icon-btn ${anyGuideActive ? "shilp-stage-icon-btn--active" : ""}`}
            aria-haspopup="menu"
            aria-expanded={guidesOpen}
            aria-label="Monitor guides"
            title="Guides (Safe zones, Face tracking)"
            onClick={() => setGuidesOpen((v) => !v)}
          >
            <GuidesGridIcon size={14} />
            {anyGuideActive && <span className="shilp-icon-active-dot" />}
          </button>

          {guidesOpen && (
            <div className="shilp-menu shilp-guides-menu" role="menu" aria-label="Monitor guides">
              <div className="shilp-menu-section">Overlays</div>
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={showSafeZones}
                className="shilp-menu-item"
                onClick={() => setShowSafeZones(!showSafeZones)}
              >
                <FrameIcon size={13} />
                <span>9:16 Safe zones</span>
                <span className="shilp-menu-check">
                  {showSafeZones ? "On" : "Off"}
                </span>
              </button>
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={showFaceBoxes}
                className="shilp-menu-item"
                onClick={() => setShowFaceBoxes(!showFaceBoxes)}
              >
                <FaceIcon size={13} />
                <span>Face tracking</span>
                <span className="shilp-menu-check">
                  {showFaceBoxes ? "On" : "Off"}
                </span>
              </button>

              {showFaceBoxes && state.faces && (
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={showFaceLandmarks}
                  className="shilp-menu-item"
                  onClick={() => setShowFaceLandmarks(!showFaceLandmarks)}
                >
                  <EyeIcon size={13} />
                  <span>Facial landmarks</span>
                  <span className="shilp-menu-check">
                    {showFaceLandmarks ? "On" : "Off"}
                  </span>
                </button>
              )}

              <div className="shilp-menu-divider" />
              {!state.faces ? (
                <div className="shilp-guides-footer">
                  <span className="shilp-muted" style={{ fontSize: 11.5 }}>
                    No face track yet
                  </span>
                  <button
                    type="button"
                    className="shilp-btn shilp-btn--xs"
                    disabled={isJobBusy}
                    onClick={() => {
                      setGuidesOpen(false);
                      setShowFaceBoxes(true);
                      void handleTrackFaces();
                    }}
                  >
                    Track faces
                  </button>
                </div>
              ) : (
                <div className="shilp-guides-footer">
                  <span className="shilp-muted shilp-mono" style={{ fontSize: 11 }}>
                    {state.faces.frames.length} samples cached
                  </span>
                  <button
                    type="button"
                    className="shilp-btn shilp-btn--ghost shilp-btn--xs"
                    disabled={isJobBusy}
                    onClick={() => {
                      setGuidesOpen(false);
                      void handleTrackFaces();
                    }}
                  >
                    Re-track
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Cinema Focus Mode */}
        <button
          type="button"
          className={`shilp-icon-btn shilp-stage-icon-btn ${focusMode ? "shilp-stage-icon-btn--active" : ""}`}
          aria-pressed={focusMode}
          aria-label="Toggle cinema focus mode (F)"
          title={focusMode ? "Exit focus mode (F)" : "Cinema focus mode (F)"}
          onClick={toggleFocusMode}
        >
          {focusMode ? <MinimizeIcon size={14} /> : <MaximizeIcon size={14} />}
        </button>
      </div>

      {panelError && (
        <div style={{ padding: "8px 12px 0" }}>
          <div className="shilp-error-banner" style={{ marginBottom: 0 }}>
            {panelError}
          </div>
        </div>
      )}

      {/* Compare bar ONLY in compare mode */}
      {previewMode === "compare" && state.versionNodes.length >= 2 && (
        <div className="shilp-compare-bar">
          <div className="shilp-compare-pickers">
            <span className="shilp-compare-tag">A</span>
            <select
              className="shilp-select shilp-select--compact shilp-compare-select"
              aria-label="Version A"
              value={versionANode?.id ?? ""}
              onChange={(e) =>
                setCompareVersions(e.target.value, versionBNode?.id ?? null)
              }
            >
              {state.versionNodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.id} · {formatVersionKind(n.kind)}
                </option>
              ))}
            </select>

            <button
              type="button"
              className="shilp-icon-btn"
              title="Swap A and B"
              aria-label="Swap A and B"
              onClick={() =>
                setCompareVersions(
                  versionBNode?.id ?? null,
                  versionANode?.id ?? null,
                )
              }
            >
              <SwapIcon size={12} />
            </button>

            <span className="shilp-compare-tag shilp-compare-tag--b">B</span>
            <select
              className="shilp-select shilp-select--compact shilp-compare-select"
              aria-label="Version B"
              value={versionBNode?.id ?? ""}
              onChange={(e) =>
                setCompareVersions(versionANode?.id ?? null, e.target.value)
              }
            >
              {state.versionNodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.id} · {formatVersionKind(n.kind)}
                </option>
              ))}
            </select>
          </div>

          <div className="shilp-spacer" />

          <div className="shilp-segmented" role="group" aria-label="Compare layout">
            {(
              [
                ["wipe", "Wipe"],
                ["side", "Side"],
                ["flip", "Flip"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`shilp-seg-btn ${compareLayout === id ? "shilp-seg-btn--active" : ""}`}
                onClick={() => {
                  compareLayoutUserSetRef.current = true;
                  setCompareLayout(id);
                }}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="shilp-segmented" role="group" aria-label="Compare audio">
            <button
              type="button"
              className={`shilp-seg-btn ${compareAudio === "A" ? "shilp-seg-btn--active" : ""}`}
              onClick={() => setCompareAudio("A")}
              title="Listen to Version A audio"
            >
              A
            </button>
            <button
              type="button"
              className={`shilp-seg-btn ${compareAudio === "B" ? "shilp-seg-btn--active" : ""}`}
              onClick={() => setCompareAudio("B")}
              title="Listen to Version B audio"
            >
              B
            </button>
          </div>

          <button
            type="button"
            className="shilp-btn shilp-btn--ghost shilp-btn--xs"
            onClick={exitCompare}
          >
            Done
          </button>
        </div>
      )}

      {/* Full-Height Neutral Cinema Matte Well */}
      <div className="shilp-stage-well">
        {previewMode === "compare" && versionANode && versionBNode ? (
          compareLayout === "side" ? (
            <div className="shilp-compare-side" onClick={togglePlay}>
              <div className="shilp-compare-pane">
                <span className="shilp-compare-badge">
                  A · {versionANode.id}
                </span>
                <video
                  ref={compareVideoARef}
                  className="shilp-compare-video"
                  src={versionANode.videoUrl}
                  muted={isMuted || compareAudio !== "A"}
                  playsInline
                />
              </div>
              <div className="shilp-compare-pane">
                <span className="shilp-compare-badge shilp-compare-badge--b">
                  B · {versionBNode.id}
                </span>
                <video
                  ref={compareVideoBRef}
                  className="shilp-compare-video"
                  src={versionBNode.videoUrl}
                  muted={isMuted || compareAudio !== "B"}
                  playsInline
                />
              </div>
            </div>
          ) : compareLayout === "wipe" ? (
            <div
              ref={wipeContainerRef}
              className="shilp-stage-frame shilp-compare-wipe"
              style={{
                aspectRatio: `${stageWidth} / ${stageHeight}`,
                height: isPortraitStage ? "100%" : "auto",
                width: isPortraitStage ? "auto" : "100%",
              }}
              onClick={(e) => {
                if ((e.target as HTMLElement).closest(".shilp-wipe-strip")) return;
                togglePlay();
              }}
            >
              <video
                ref={compareVideoARef}
                className="shilp-stage-video shilp-compare-stack-video"
                src={versionANode.videoUrl}
                muted={isMuted || compareAudio !== "A"}
                playsInline
              />
              <video
                ref={compareVideoBRef}
                className="shilp-stage-video shilp-compare-stack-video"
                style={{ clipPath: `inset(0 0 0 ${wipePercent}%)` }}
                src={versionBNode.videoUrl}
                muted={isMuted || compareAudio !== "B"}
                playsInline
              />
              <span className="shilp-compare-badge" style={{ left: 8 }}>
                A · {versionANode.id}
              </span>
              <span
                className="shilp-compare-badge shilp-compare-badge--b"
                style={{ right: 8, left: "auto" }}
              >
                B · {versionBNode.id}
              </span>
              <div
                className={`shilp-wipe-strip ${draggingWipe ? "shilp-wipe-strip--active" : ""}`}
                style={{ left: `${wipePercent}%` }}
                role="slider"
                aria-label="Compare split position"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(wipePercent)}
                tabIndex={0}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setDraggingWipe(true);
                  updateWipeFromClientX(e.clientX);
                }}
                onPointerMove={(e) => {
                  if (!draggingWipe) return;
                  updateWipeFromClientX(e.clientX);
                }}
                onPointerUp={(e) => {
                  if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  }
                  setDraggingWipe(false);
                }}
                onPointerCancel={() => setDraggingWipe(false)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowLeft") {
                    e.preventDefault();
                    setWipePercent((p) => Math.max(0, p - (e.shiftKey ? 10 : 2)));
                  } else if (e.key === "ArrowRight") {
                    e.preventDefault();
                    setWipePercent((p) => Math.min(100, p + (e.shiftKey ? 10 : 2)));
                  }
                }}
              >
                <div className="shilp-wipe-line" />
                <div className="shilp-wipe-knob">⇄</div>
              </div>
            </div>
          ) : (
            <div
              className="shilp-stage-frame shilp-compare-flip"
              style={{
                aspectRatio: `${stageWidth} / ${stageHeight}`,
                height: isPortraitStage ? "100%" : "auto",
                width: isPortraitStage ? "auto" : "100%",
              }}
              onClick={() => setFlipShowA((v) => !v)}
              title="Click frame to flip between A and B (Space to play/pause)"
            >
              <video
                ref={compareVideoARef}
                className="shilp-stage-video shilp-compare-stack-video"
                style={{ opacity: flipShowA ? 1 : 0 }}
                src={versionANode.videoUrl}
                muted={isMuted || compareAudio !== "A"}
                playsInline
              />
              <video
                ref={compareVideoBRef}
                className="shilp-stage-video shilp-compare-stack-video"
                style={{ opacity: flipShowA ? 0 : 1 }}
                src={versionBNode.videoUrl}
                muted={isMuted || compareAudio !== "B"}
                playsInline
              />
              <span className="shilp-compare-flip-pill">
                {flipShowA ? `A · ${versionANode.id}` : `B · ${versionBNode.id}`}{" "}
                · Click to flip
              </span>
            </div>
          )
        ) : previewMode === "hyperframes" && selectedComposition ? (
          <div className="shilp-hf-player-host">
            <div
              className="shilp-stage-frame"
              style={{
                aspectRatio: `${stageWidth} / ${stageHeight}`,
                height: isPortraitStage ? "100%" : "auto",
                width: isPortraitStage ? "auto" : "100%",
              }}
            >
              {/* Omit `controls` so our unified Studio Transport owns scrubbing & playback */}
              <hyperframes-player
                key={`${selectedComposition}:${hfPreviewRevision}`}
                ref={hfPlayerRef}
                src={hfSrc}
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
                  className="shilp-stage-overlay"
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                >
                  <rect x="0" y="0" width="100" height="14" fill="rgba(0,0,0,0.32)" />
                  <rect x="0" y="80" width="100" height="20" fill="rgba(0,0,0,0.32)" />
                  <rect x="0" y="14" width="4" height="66" fill="rgba(0,0,0,0.32)" />
                  <rect x="85" y="14" width="15" height="66" fill="rgba(0,0,0,0.32)" />
                  <rect
                    x="4"
                    y="14"
                    width="81"
                    height="66"
                    fill="none"
                    stroke="rgba(0,0,0,0.65)"
                    strokeWidth="2"
                    vectorEffect="non-scaling-stroke"
                  />
                  <rect
                    x="4"
                    y="14"
                    width="81"
                    height="66"
                    fill="none"
                    stroke="rgba(255,255,255,0.72)"
                    strokeWidth="1"
                    strokeDasharray="4 3"
                    vectorEffect="non-scaling-stroke"
                  />
                </svg>
              )}
            </div>
          </div>
        ) : (
          <div
            className="shilp-stage-frame"
            style={{
              aspectRatio: `${stageWidth} / ${stageHeight}`,
              height: isPortraitStage ? "100%" : "auto",
              width: isPortraitStage ? "auto" : "100%",
            }}
            onClick={togglePlay}
          >
            <video
              ref={videoRef}
              className="shilp-stage-video"
              src={videoSrc}
              muted={isMuted}
              playsInline
              onPlay={() => setIsPlaying(true)}
              onPause={() => setIsPlaying(false)}
              onEnded={() => setIsPlaying(false)}
              onTimeUpdate={(e) => {
                if (isPlaying || scrubStateRef.current.active) return;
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
                className="shilp-stage-overlay"
                viewBox={`0 0 ${stageWidth} ${stageHeight}`}
                preserveAspectRatio="none"
              >
                {showSafeZones && (
                  <>
                    <rect x={0} y={0} width={stageWidth} height={stageHeight * 0.14} fill="rgba(0,0,0,0.32)" />
                    <rect x={0} y={stageHeight * 0.8} width={stageWidth} height={stageHeight * 0.2} fill="rgba(0,0,0,0.32)" />
                    <rect x={0} y={stageHeight * 0.14} width={stageWidth * 0.04} height={stageHeight * 0.66} fill="rgba(0,0,0,0.32)" />
                    <rect x={stageWidth * 0.85} y={stageHeight * 0.14} width={stageWidth * 0.15} height={stageHeight * 0.66} fill="rgba(0,0,0,0.32)" />
                    <rect
                      x={stageWidth * 0.04}
                      y={stageHeight * 0.14}
                      width={stageWidth * 0.81}
                      height={stageHeight * 0.66}
                      fill="none"
                      stroke="rgba(0,0,0,0.65)"
                      strokeWidth="2"
                      vectorEffect="non-scaling-stroke"
                    />
                    <rect
                      x={stageWidth * 0.04}
                      y={stageHeight * 0.14}
                      width={stageWidth * 0.81}
                      height={stageHeight * 0.66}
                      fill="none"
                      stroke="rgba(255,255,255,0.72)"
                      strokeWidth="1"
                      strokeDasharray="4 3"
                      vectorEffect="non-scaling-stroke"
                    />
                  </>
                )}

                {showFaceBoxes &&
                  activeFaces.map((face) => {
                    const isPrimary = face.trackId === state.faces?.primaryTrackId;
                    const x = face.box.x * stageWidth;
                    const y = face.box.y * stageHeight;
                    const w = face.box.width * stageWidth;
                    const h = face.box.height * stageHeight;
                    const c = Math.min(w, h) * 0.2;
                    const dotR = Math.max(3, Math.min(stageWidth, stageHeight) * 0.0045);
                    const stroke = isPrimary
                      ? "rgba(255,255,255,0.92)"
                      : "rgba(255,255,255,0.48)";
                    const sw = isPrimary ? 1.8 : 1.1;
                    const corners = [
                      `M ${x} ${y + c} L ${x} ${y} L ${x + c} ${y}`,
                      `M ${x + w - c} ${y} L ${x + w} ${y} L ${x + w} ${y + c}`,
                      `M ${x} ${y + h - c} L ${x} ${y + h} L ${x + c} ${y + h}`,
                      `M ${x + w - c} ${y + h} L ${x + w} ${y + h} L ${x + w} ${y + h - c}`,
                    ];

                    return (
                      <g key={face.trackId}>
                        {corners.map((d, ci) => (
                          <g key={ci}>
                            <path
                              d={d}
                              fill="none"
                              stroke="rgba(0,0,0,0.65)"
                              strokeWidth={sw + 1.4}
                              vectorEffect="non-scaling-stroke"
                            />
                            <path
                              d={d}
                              fill="none"
                              stroke={stroke}
                              strokeWidth={sw}
                              vectorEffect="non-scaling-stroke"
                            />
                          </g>
                        ))}
                        {isPrimary && (
                          <rect
                            x={x}
                            y={y}
                            width={w}
                            height={h}
                            fill="none"
                            stroke="rgba(255,255,255,0.22)"
                            strokeWidth="0.8"
                            vectorEffect="non-scaling-stroke"
                          />
                        )}
                        {showFaceLandmarks && face.landmarks && (
                          <>
                            <circle cx={face.landmarks.rightEye.x * stageWidth} cy={face.landmarks.rightEye.y * stageHeight} r={dotR} fill={stroke} stroke="rgba(0,0,0,0.55)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
                            <circle cx={face.landmarks.leftEye.x * stageWidth} cy={face.landmarks.leftEye.y * stageHeight} r={dotR} fill={stroke} stroke="rgba(0,0,0,0.55)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
                            <circle cx={face.landmarks.nose.x * stageWidth} cy={face.landmarks.nose.y * stageHeight} r={dotR} fill={stroke} stroke="rgba(0,0,0,0.55)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
                            <circle cx={face.landmarks.rightMouth.x * stageWidth} cy={face.landmarks.rightMouth.y * stageHeight} r={dotR} fill={stroke} stroke="rgba(0,0,0,0.55)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
                            <circle cx={face.landmarks.leftMouth.x * stageWidth} cy={face.landmarks.leftMouth.y * stageHeight} r={dotR} fill={stroke} stroke="rgba(0,0,0,0.55)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
                          </>
                        )}
                      </g>
                    );
                  })}
              </svg>
            )}
          </div>
        )}

        {/* Non-intrusive floating pill if Face tracking is enabled with no track cached */}
        {showFaceBoxes && !state.faces && (
          <div className="shilp-stage-float-pill">
            <span>No face track yet</span>
            <button
              type="button"
              className="shilp-btn shilp-btn--xs"
              disabled={isJobBusy}
              onClick={() => void handleTrackFaces()}
            >
              Track faces
            </button>
          </div>
        )}
      </div>

      {/* 68px Unified Precision Transport & Scrubber (all 4 preview modes) */}
      <div className="shilp-transport">
        {/* Top 26px full-width drag ruler */}
        <div
          ref={scrubberRef}
          className={`shilp-scrubber ${isScrubbing ? "shilp-scrubber--dragging" : ""}`}
          role="slider"
          aria-label="Timeline scrubber"
          aria-valuemin={0}
          aria-valuemax={Math.round(totalDurationMs)}
          aria-valuenow={Math.round(playheadMs)}
          aria-valuetext={`${formatTimecode(playheadMs)} of ${formatTimecode(totalDurationMs)}`}
          tabIndex={0}
          onPointerDown={handleScrubPointerDown}
          onPointerMove={handleScrubPointerMove}
          onPointerUp={finishScrub}
          onPointerCancel={finishScrub}
          onPointerLeave={() => {
            if (!scrubStateRef.current.active) {
              setHoverScrub(null);
            }
          }}
          onKeyDown={handleScrubKeyDown}
        >
          {hoverScrub && totalDurationMs > 0 && (
            <>
              <div
                className="shilp-scrubber-ghost"
                style={{ left: `${hoverScrub.pct}%` }}
              />
              <div
                className="shilp-scrubber-tooltip shilp-mono"
                style={{
                  left: `clamp(36px, ${hoverScrub.pct}%, calc(100% - 36px))`,
                }}
              >
                {formatTimecode(
                  hoverScrub.ms,
                  isScrubbing ? "hundredths" : "tenths",
                )}
                {hoverScrub.label ? ` · ${hoverScrub.label}` : ""}
              </div>
            </>
          )}

          <div className="shilp-scrubber-rail">
            <div
              className="shilp-scrubber-progress"
              style={{ width: `${playheadPct}%` }}
            />

            {/* Contiguous Draft splice boundary ticks */}
            {previewMode === "draft" &&
              draftPlan &&
              totalDurationMs > 0 &&
              draftPlan.segments.slice(1).map((seg) => (
                <div
                  key={seg.index}
                  className="shilp-scrubber-splice"
                  style={{
                    left: `${(seg.draftStartMs / totalDurationMs) * 100}%`,
                  }}
                />
              ))}

            {/* B-roll range lane markers (committed HEAD timeline only) */}
            {previewMode === "committed" &&
              state.broll &&
              totalDurationMs > 0 &&
              state.broll.placements.map((clip) => (
                <div
                  key={clip.id}
                  className="shilp-scrubber-broll"
                  title={`${clip.assetPath.split("/").pop() ?? clip.id} (${formatTimecode(clip.startMs)}–${formatTimecode(clip.endMs)})`}
                  style={{
                    left: `${Math.min(100, (clip.startMs / totalDurationMs) * 100)}%`,
                    width: `${Math.max(0.5, ((clip.endMs - clip.startMs) / totalDurationMs) * 100)}%`,
                  }}
                />
              ))}
          </div>

          {/* 2px Coral-Vermilion Playhead with 1px dark keyline & cap */}
          <div
            className="shilp-playhead"
            style={{ left: `${playheadPct}%` }}
          >
            <div className="shilp-playhead-cap" />
            <div className="shilp-playhead-needle" />
          </div>
        </div>

        {/* Bottom 42px Transport Row */}
        <div className="shilp-transport-row">
          <div className="shilp-transport-left">
            <span className="shilp-timecode shilp-mono">
              <span className="shilp-timecode-cur">
                {formatTimecode(
                  playheadMs,
                  isScrubbing ? "hundredths" : "tenths",
                )}
              </span>
              <span className="shilp-timecode-sep">/</span>
              <span className="shilp-timecode-tot">
                {formatTimecode(totalDurationMs)}
              </span>
            </span>
            {previewMode === "draft" && draftPlan && draftPlan.savedMs > 0 && (
              <span
                className="shilp-chip shilp-chip--ok"
                title="Time saved relative to v0 source"
              >
                −{(draftPlan.savedMs / 1000).toFixed(1)}s ({draftPlan.savedPercent}%)
              </span>
            )}
          </div>

          <div className="shilp-transport-center">
            <button
              type="button"
              className="shilp-icon-btn"
              onClick={() => applySeekMs(playheadMs - frameStepMs)}
              aria-label="Step back one frame"
              title="Step back (←)"
            >
              <StepBackIcon size={13} />
            </button>

            <button
              type="button"
              className="shilp-play-btn"
              onClick={togglePlay}
              aria-label={isPlaying ? "Pause (Space)" : "Play (Space)"}
              title={isPlaying ? "Pause (Space)" : "Play (Space)"}
            >
              {isPlaying ? <PauseIcon size={13} /> : <PlayIcon size={13} />}
            </button>

            <button
              type="button"
              className="shilp-icon-btn"
              onClick={() => applySeekMs(playheadMs + frameStepMs)}
              aria-label="Step forward one frame"
              title="Step forward (→)"
            >
              <StepForwardIcon size={13} />
            </button>
          </div>

          <div className="shilp-transport-right">
            <button
              type="button"
              className="shilp-icon-btn"
              onClick={() => setIsMuted(!isMuted)}
              aria-label={isMuted ? "Unmute" : "Mute"}
              title={isMuted ? "Unmute" : "Mute"}
            >
              {isMuted ? <VolumeMuteIcon size={14} /> : <VolumeIcon size={14} />}
            </button>

            <select
              className="shilp-speed-select shilp-mono"
              aria-label="Playback speed"
              value={String(playbackRate)}
              onChange={(e) => setPlaybackRate(Number(e.target.value))}
            >
              {SPEED_OPTIONS.map((rate) => (
                <option key={rate} value={String(rate)}>
                  {rate}×
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
    </div>
  );
}
