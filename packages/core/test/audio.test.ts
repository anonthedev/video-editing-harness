import { describe, expect, it } from "vitest";
import {
  AUDIO_ENHANCE_PRESETS,
  buildAudioEnhanceFilterGraph,
  buildIsolatedAudioMixFilterGraph,
  resolveAudioEnhanceSettings,
} from "../src/index.js";

describe("audio enhancement presets & filtergraph builder", () => {
  it("resolves preset defaults and honors explicit overrides", () => {
    const isolated = resolveAudioEnhanceSettings({ preset: "isolate_voice" });
    expect(isolated.preset).toBe("isolate_voice");
    expect(isolated.removeBackgroundVoices).toBe(true);
    expect(isolated.voiceGate).toBe(true);
    expect(isolated.rnnoiseMix).toBe(
      AUDIO_ENHANCE_PRESETS.isolate_voice.defaults.rnnoiseMix,
    );

    const light = resolveAudioEnhanceSettings({
      preset: "light_cleanup",
      voiceGate: true,
      targetLufs: -16,
    });
    expect(light.preset).toBe("light_cleanup");
    expect(light.removeBackgroundVoices).toBe(false);
    expect(light.voiceGate).toBe(true);
    expect(light.targetLufs).toBe(-16);
  });

  it("builds RNNoise + adaptive foreground gate + vocal polish chain", () => {
    const settings = resolveAudioEnhanceSettings({ preset: "isolate_voice" });
    const built = buildAudioEnhanceFilterGraph({
      settings,
      durationMs: 12_000,
      speechPeakDbfs: -15,
      rnnoiseModelPath: "/opt/models/rnnoise_bd.rnnn",
    });

    expect(built.usedRnnoise).toBe(true);
    // -15 - 18 (isolate_voice offset) = -33 dB, clamped inside [-56, -18]
    expect(built.gateThresholdDb).toBe(-33);
    expect(built.audioOutLabel).toBe("[aout]");
    expect(built.filterComplex).toContain("arnndn=m='/opt/models/rnnoise_bd.rnnn'");
    expect(built.filterComplex).toContain("highpass=f=85");
    expect(built.filterComplex).toContain("adeclick");
    expect(built.filterComplex).toContain("agate=threshold=-33dB");
    expect(built.filterComplex).toContain("deesser");
    expect(built.filterComplex).toContain("acompressor");
    expect(built.filterComplex).toContain("loudnorm=I=-14.0");
    expect(built.filterComplex).toContain("aresample=48000");
    expect(built.filterComplex).toContain("alimiter");
  });

  it("falls back to afftdn when no RNNoise model is provided and clamps gate threshold", () => {
    const settings = resolveAudioEnhanceSettings({ preset: "clean_voice" });
    const builtQuiet = buildAudioEnhanceFilterGraph({
      settings,
      durationMs: 5_000,
      speechPeakDbfs: -45,
    });
    expect(builtQuiet.usedRnnoise).toBe(false);
    expect(builtQuiet.gateThresholdDb).toBe(-56);
    expect(builtQuiet.filterComplex).toContain("afftdn=");
    expect(builtQuiet.filterComplex).not.toContain("arnndn");
  });

  it("wires auto-ducked sidechaincompress music bed and delayed SFX cues", () => {
    const settings = resolveAudioEnhanceSettings({
      preset: "clean_voice",
      musicPath: "assets/audio/bed.mp3",
      musicVolumeDb: -20,
      musicDucking: true,
      musicDuckRatio: 8,
      musicFadeInMs: 500,
      musicFadeOutMs: 1000,
    });
    const built = buildAudioEnhanceFilterGraph({
      settings,
      durationMs: 10_000,
      speechPeakDbfs: -16,
      rnnoiseModelPath: "/models/rnnoise_sh.rnnn",
      hasMusicInput: true,
      sfxCues: [
        { path: "assets/audio/pop.wav", atMs: 1500, volumeDb: -4 },
        { path: "assets/audio/whoosh.wav", atMs: 4200, volumeDb: -8 },
      ],
    });

    expect(built.filterComplex).toContain("asplit=2[voice_mix][voice_sc]");
    expect(built.filterComplex).toContain("sidechaincompress=");
    expect(built.filterComplex).toContain("ratio=8.0");
    expect(built.filterComplex).toContain("volume=-20.0dB");
    expect(built.filterComplex).toContain("[2:a]aresample=48000,aformat=");
    expect(built.filterComplex).toContain("adelay=1500|1500");
    expect(built.filterComplex).toContain("[3:a]aresample=48000,aformat=");
    expect(built.filterComplex).toContain("adelay=4200|4200");
    expect(built.filterComplex).toContain("amix=inputs=4:duration=first");
  });

  it("builds clean post-isolation mix graph for external voice isolators (ElevenLabs)", () => {
    const settings = resolveAudioEnhanceSettings({
      provider: "elevenlabs",
      normalizeLoudness: true,
      musicPath: "assets/audio/bed.mp3",
      musicVolumeDb: -18,
      musicDucking: true,
    });
    const built = buildIsolatedAudioMixFilterGraph({
      settings,
      durationMs: 12_000,
      hasMusicInput: true,
    });
    expect(built.audioOutLabel).toBe("[aout]");
    expect(built.filterComplex).toContain("[1:a]aresample=48000");
    expect(built.filterComplex).toContain("loudnorm=I=-14.0");
    expect(built.filterComplex).toContain("[2:a]aresample=48000");
    expect(built.filterComplex).toContain("sidechaincompress=");
    expect(built.filterComplex).not.toContain("arnndn");
    expect(built.filterComplex).not.toContain("agate");
  });
});
