import type { AudioEnhancePreset, AudioEnhanceProvider } from "@shilp/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { studioApi } from "../api.js";
import {
  AudioWaveIcon,
  MusicIcon,
  UploadIcon,
} from "../components/Icons.js";
import { useStudioStore } from "../store.js";

const AUDIO_PRESETS: Array<{
  id: AudioEnhancePreset;
  title: string;
  tag: string;
  summary: string;
  removeBgVoices: boolean;
  voiceGate: boolean;
  vocalEq: boolean;
}> = [
  {
    id: "isolate_voice",
    title: "Isolate Voice",
    tag: "BG removal",
    summary: "Suppress background voices & chatter (RNNoise + adaptive gate).",
    removeBgVoices: true,
    voiceGate: true,
    vocalEq: true,
  },
  {
    id: "clean_voice",
    title: "Clean Voice",
    tag: "Balanced",
    summary: "Denoise room/fan hum, crisp vocal EQ, de-ess & -14 LUFS.",
    removeBgVoices: false,
    voiceGate: true,
    vocalEq: true,
  },
  {
    id: "podcast_studio",
    title: "Podcast Studio",
    tag: "Broadcast",
    summary: "Warm vocal body, tighter compression & broadcast leveling.",
    removeBgVoices: false,
    voiceGate: true,
    vocalEq: true,
  },
  {
    id: "light_cleanup",
    title: "Light Cleanup",
    tag: "Natural",
    summary: "Subtle high-pass rumble cut preserving natural room tone.",
    removeBgVoices: false,
    voiceGate: false,
    vocalEq: false,
  },
];

export function AudioPanel() {
  const state = useStudioStore((s) => s.state);
  const branchBaseVersionId = useStudioStore((s) => s.branchBaseVersionId);
  const setBranchBaseVersionId = useStudioStore((s) => s.setBranchBaseVersionId);
  const applyServerState = useStudioStore((s) => s.applyServerState);
  const setToast = useStudioStore((s) => s.setToast);

  const [audioProvider, setAudioProvider] = useState<"elevenlabs" | "local">(
    "elevenlabs",
  );
  const providerInitRef = useRef(false);
  const [audioPreset, setAudioPreset] =
    useState<AudioEnhancePreset>("isolate_voice");
  const [removeBgVoices, setRemoveBgVoices] = useState(true);
  const [voiceGate, setVoiceGate] = useState(true);
  const [vocalEq, setVocalEq] = useState(true);
  const [normalizeLoudness, setNormalizeLoudness] = useState(true);
  const [selectedMusicPath, setSelectedMusicPath] = useState("");
  const [musicVolumeDb, setMusicVolumeDb] = useState(-18);
  const [musicDucking, setMusicDucking] = useState(true);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const musicInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (state && !providerInitRef.current) {
      providerInitRef.current = true;
      setAudioProvider(
        state.audioProviders?.elevenlabsAvailable ? "elevenlabs" : "local",
      );
    }
  }, [state]);

  const audioAssets = useMemo(
    () =>
      (state?.assets ?? []).filter(
        (a) => a.category === "audio" || a.kind === "audio",
      ),
    [state?.assets],
  );

  if (!state) {
    return (
      <div className="shilp-panel">
        <div className="shilp-empty">Loading audio…</div>
      </div>
    );
  }

  const isDisabled = busy || Boolean(state.activeJob);
  const elevenlabsReady = Boolean(state.audioProviders?.elevenlabsAvailable);
  const targetVersion =
    branchBaseVersionId ?? state.activeVersion?.id ?? "v0";

  const handleSelectPreset = (presetId: AudioEnhancePreset) => {
    setAudioPreset(presetId);
    const meta = AUDIO_PRESETS.find((p) => p.id === presetId);
    if (meta) {
      setRemoveBgVoices(meta.removeBgVoices);
      setVoiceGate(meta.voiceGate);
      setVocalEq(meta.vocalEq);
    }
  };

  const handleUploadMusic = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setPanelError(null);
    setBusy(true);
    try {
      const res = await studioApi.uploadMediaFiles(files, {
        target: "audio",
        threadId: state.activeThreadId,
      });
      applyServerState(res.state);
      if (res.uploaded[0]) {
        setSelectedMusicPath(res.uploaded[0].relativePath);
      }
      setToast({ kind: "success", text: "Uploaded audio track." });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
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
            ? `ElevenLabs Voice Isolation → ${res.result.versionId ?? "ready"}.`
            : `Enhanced audio (${res.result.preset}) → ${res.result.versionId ?? "ready"}.`,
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
        ref={musicInputRef}
        type="file"
        accept="audio/*"
        style={{ display: "none" }}
        onChange={(e) => {
          if (e.target.files?.length) {
            void handleUploadMusic(e.target.files);
            e.target.value = "";
          }
        }}
      />

      <div className="shilp-drawer-header">
        <span className="shilp-drawer-title">Audio</span>
        <div className="shilp-spacer" />
        <div className="shilp-segmented" role="group" aria-label="Voice processing engine">
          <button
            type="button"
            className={`shilp-seg-btn ${audioProvider === "elevenlabs" ? "shilp-seg-btn--active" : ""}`}
            onClick={() => setAudioProvider("elevenlabs")}
            title="Cloud voice isolation via ElevenLabs API"
          >
            ElevenLabs
          </button>
          <button
            type="button"
            className={`shilp-seg-btn ${audioProvider === "local" ? "shilp-seg-btn--active" : ""}`}
            onClick={() => setAudioProvider("local")}
            title="Offline local FFmpeg + RNNoise cleanup"
          >
            Local
          </button>
        </div>
      </div>

      <div className="shilp-panel-body shilp-drawer-scroll">
        {panelError && <div className="shilp-error-banner">{panelError}</div>}

        {audioProvider === "elevenlabs" ? (
          <div className="shilp-subcard">
            <div className="shilp-section-row">
              <strong style={{ fontSize: 12.5 }}>
                ElevenLabs Voice Isolation
              </strong>
              <span
                className={`shilp-chip ${elevenlabsReady ? "shilp-chip--ok" : "shilp-chip--mark"}`}
              >
                {elevenlabsReady ? "API ready" : "Key missing"}
              </span>
            </div>
            <p className="shilp-card-copy">
              Sends audio track to ElevenLabs Audio Isolation to strip
              background voices and room chatter, then remuxes with lossless{" "}
              <code>-c:v copy</code>.
            </p>
            {!elevenlabsReady && (
              <div className="shilp-muted" style={{ fontSize: 11.5 }}>
                Set <code>ELEVENLABS_API_KEY</code> in <code>.env</code> or
                switch to <strong>Local</strong> for offline cleanup.
              </div>
            )}
            <label className="shilp-check-label">
              <input
                type="checkbox"
                checked={normalizeLoudness}
                onChange={(e) => setNormalizeLoudness(e.target.checked)}
              />
              <span>Normalize loudness (−14 LUFS)</span>
            </label>
          </div>
        ) : (
          <>
            <div className="shilp-drawer-section">
              <span className="shilp-section-label">Offline presets (FFmpeg / RNNoise)</span>
              <div className="shilp-radio-list">
                {AUDIO_PRESETS.map((p) => {
                  const selected = audioPreset === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className={`shilp-radio-row ${selected ? "shilp-radio-row--selected" : ""}`}
                      onClick={() => handleSelectPreset(p.id)}
                    >
                      <div className="shilp-radio-row-top">
                        <span className="shilp-radio-title">{p.title}</span>
                        <span className="shilp-chip">{p.tag}</span>
                      </div>
                      <span className="shilp-radio-desc">{p.summary}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="shilp-drawer-section">
              <span className="shilp-section-label">Processing chain</span>
              <div className="shilp-check-stack">
                <label className="shilp-check-label">
                  <input
                    type="checkbox"
                    checked={removeBgVoices}
                    onChange={(e) => setRemoveBgVoices(e.target.checked)}
                  />
                  <span>Background voice removal (RNNoise)</span>
                </label>
                <label className="shilp-check-label">
                  <input
                    type="checkbox"
                    checked={voiceGate}
                    onChange={(e) => setVoiceGate(e.target.checked)}
                  />
                  <span>Foreground voice gate</span>
                </label>
                <label className="shilp-check-label">
                  <input
                    type="checkbox"
                    checked={vocalEq}
                    onChange={(e) => setVocalEq(e.target.checked)}
                  />
                  <span>De-ess &amp; vocal EQ</span>
                </label>
                <label className="shilp-check-label">
                  <input
                    type="checkbox"
                    checked={normalizeLoudness}
                    onChange={(e) => setNormalizeLoudness(e.target.checked)}
                  />
                  <span>Normalize loudness (−14 LUFS)</span>
                </label>
              </div>
            </div>
          </>
        )}

        {/* Background Music Bed */}
        <div className="shilp-drawer-section">
          <div className="shilp-section-row">
            <span className="shilp-section-label">Background music</span>
            <button
              type="button"
              className="shilp-btn shilp-btn--ghost shilp-btn--xs"
              disabled={isDisabled}
              onClick={() => musicInputRef.current?.click()}
            >
              <UploadIcon size={11} />
              <span>Upload</span>
            </button>
          </div>

          <div className="shilp-inline-row">
            <MusicIcon size={13} className="shilp-muted" style={{ flexShrink: 0 }} />
            <select
              className="shilp-select"
              style={{ flex: 1 }}
              aria-label="Background music track"
              value={selectedMusicPath}
              onChange={(e) => setSelectedMusicPath(e.target.value)}
            >
              <option value="">None</option>
              {audioAssets.map((a) => (
                <option key={a.relativePath} value={a.relativePath}>
                  {a.fileName}
                </option>
              ))}
            </select>
          </div>

          {selectedMusicPath && (
            <div className="shilp-music-controls">
              <div className="shilp-section-row">
                <span className="shilp-muted" style={{ fontSize: 11.5 }}>
                  Music level
                </span>
                <span className="shilp-mono" style={{ fontSize: 11.5 }}>
                  {musicVolumeDb} dB
                </span>
              </div>
              <input
                className="shilp-range"
                type="range"
                min={-30}
                max={-6}
                step={1}
                aria-label="Music volume in dB"
                value={musicVolumeDb}
                onChange={(e) => setMusicVolumeDb(Number(e.target.value))}
              />
              <label className="shilp-check-label">
                <input
                  type="checkbox"
                  checked={musicDucking}
                  onChange={(e) => setMusicDucking(e.target.checked)}
                />
                <span>Auto-duck under speech</span>
              </label>
            </div>
          )}
        </div>
      </div>

      <div className="shilp-drawer-footer">
        <span className="shilp-muted shilp-mono" style={{ fontSize: 11.5 }}>
          Base: {targetVersion}
        </span>
        <button
          type="button"
          className="shilp-btn shilp-btn--sm"
          disabled={
            isDisabled ||
            state.isEmpty ||
            (audioProvider === "elevenlabs" && !elevenlabsReady)
          }
          onClick={() => void handleEnhanceAudio()}
        >
          <AudioWaveIcon size={12} />
          <span>
            {audioProvider === "elevenlabs" ? "Isolate Voice" : "Enhance Audio"}
          </span>
        </button>
      </div>
    </div>
  );
}
