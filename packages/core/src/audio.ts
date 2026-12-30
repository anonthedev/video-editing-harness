import {
  AudioEnhanceSettingsSchema,
  type AudioEnhancePreset,
  type AudioEnhanceSettings,
  type AudioSfxCue,
} from "./schema.js";

export interface AudioPresetDefinition {
  id: Exclude<AudioEnhancePreset, "custom">;
  label: string;
  description: string;
  defaults: Partial<AudioEnhanceSettings>;
}

export const AUDIO_ENHANCE_PRESETS: Record<
  Exclude<AudioEnhancePreset, "custom">,
  AudioPresetDefinition
> = {
  isolate_voice: {
    id: "isolate_voice",
    label: "Isolate Voice",
    description:
      "Strong background voice, chatter & room-bleed removal with adaptive foreground gating.",
    defaults: {
      preset: "isolate_voice",
      highpassHz: 85,
      declick: true,
      removeBackgroundVoices: true,
      rnnoiseMix: 0.95,
      fftDenoiseNr: 12,
      voiceGate: true,
      gateThresholdOffsetDb: 18,
      gateRangeDb: -30,
      deess: true,
      vocalEq: true,
      compress: true,
      normalizeLoudness: true,
      targetLufs: -14,
    },
  },
  clean_voice: {
    id: "clean_voice",
    label: "Clean Voice",
    description:
      "Balanced neural denoise, light background-voice reduction, vocal clarity EQ & -14 LUFS.",
    defaults: {
      preset: "clean_voice",
      highpassHz: 80,
      declick: true,
      removeBackgroundVoices: true,
      rnnoiseMix: 0.8,
      fftDenoiseNr: 8,
      voiceGate: true,
      gateThresholdOffsetDb: 22,
      gateRangeDb: -22,
      deess: true,
      vocalEq: true,
      compress: true,
      normalizeLoudness: true,
      targetLufs: -14,
    },
  },
  podcast_studio: {
    id: "podcast_studio",
    label: "Podcast Studio",
    description:
      "Warm broadcast vocal polish: de-click, gentle denoise, presence EQ, de-ess & compression.",
    defaults: {
      preset: "podcast_studio",
      highpassHz: 75,
      declick: true,
      removeBackgroundVoices: false,
      rnnoiseMix: 0.65,
      fftDenoiseNr: 6,
      voiceGate: true,
      gateThresholdOffsetDb: 24,
      gateRangeDb: -18,
      deess: true,
      vocalEq: true,
      compress: true,
      normalizeLoudness: true,
      targetLufs: -14,
    },
  },
  light_cleanup: {
    id: "light_cleanup",
    label: "Light Cleanup",
    description:
      "Subtle rumble cut, light hiss reduction & loudness leveling while preserving natural room tone.",
    defaults: {
      preset: "light_cleanup",
      highpassHz: 70,
      declick: false,
      removeBackgroundVoices: false,
      rnnoiseMix: 0.45,
      fftDenoiseNr: 5,
      voiceGate: false,
      gateThresholdOffsetDb: 26,
      gateRangeDb: -16,
      deess: false,
      vocalEq: false,
      compress: false,
      normalizeLoudness: true,
      targetLufs: -14,
    },
  },
};

export function resolveAudioEnhanceSettings(
  input: Partial<AudioEnhanceSettings> = {},
): AudioEnhanceSettings {
  const requestedPreset = input.preset ?? "clean_voice";
  const presetDefaults =
    requestedPreset !== "custom"
      ? AUDIO_ENHANCE_PRESETS[requestedPreset].defaults
      : {};
  return AudioEnhanceSettingsSchema.parse({
    ...presetDefaults,
    ...input,
    preset: requestedPreset,
  });
}

function escapeFfmpegFilterPath(filePath: string): string {
  return filePath
    .replace(/\\/g, "\\\\")
    .replace(/:/g, "\\:")
    .replace(/'/g, "\\'");
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export interface BuildAudioFilterGraphInput {
  settings: AudioEnhanceSettings;
  durationMs: number;
  speechPeakDbfs?: number;
  rnnoiseModelPath?: string;
  hasMusicInput?: boolean;
  sfxCues?: AudioSfxCue[];
}

export interface BuiltAudioFilterGraph {
  filterComplex: string;
  audioOutLabel: string;
  gateThresholdDb: number;
  usedRnnoise: boolean;
}

export function buildAudioEnhanceFilterGraph(
  input: BuildAudioFilterGraphInput,
): BuiltAudioFilterGraph {
  const s = input.settings;
  const speechPeak = input.speechPeakDbfs ?? -16;
  const gateThresholdDb = Math.round(
    clamp(speechPeak - s.gateThresholdOffsetDb, -56, -18),
  );

  const voiceChain: string[] = [
    "aformat=sample_rates=48000:channel_layouts=stereo",
    `highpass=f=${Math.round(s.highpassHz)}`,
  ];

  if (s.declick) {
    voiceChain.push("adeclick=t=2:w=55");
  }

  const usedRnnoise = Boolean(input.rnnoiseModelPath && s.rnnoiseMix > 0);
  if (usedRnnoise && input.rnnoiseModelPath) {
    const escaped = escapeFfmpegFilterPath(input.rnnoiseModelPath);
    voiceChain.push(
      `arnndn=m='${escaped}':mix=${s.rnnoiseMix.toFixed(2)}`,
    );
  }

  if (s.fftDenoiseNr > 0) {
    voiceChain.push(`afftdn=nr=${s.fftDenoiseNr.toFixed(1)}:nf=-45:tn=1`);
  }

  if (s.voiceGate) {
    voiceChain.push(
      `agate=threshold=${gateThresholdDb}dB:ratio=3.5:attack=5:release=220:range=${Math.round(s.gateRangeDb)}dB:knee=2.5`,
    );
  }

  if (s.deess) {
    voiceChain.push("deesser=i=0.35:m=0.5:f=0.5:s=o");
  }

  if (s.vocalEq) {
    // Clean low-mid mud, lift vocal clarity, add gentle air
    voiceChain.push(
      "equalizer=f=280:t=q:w=1.2:g=-2.2",
      "equalizer=f=3200:t=q:w=1.1:g=2.4",
      "equalizer=f=9500:t=q:w=0.9:g=1.4",
    );
  }

  if (s.compress) {
    voiceChain.push(
      "acompressor=threshold=-20dB:ratio=3:attack=8:release=120:makeup=2dB:knee=3",
    );
  }

  if (s.normalizeLoudness) {
    // loudnorm upsamples internally to 192 kHz; explicitly resample back to 48 kHz stereo
    // so downstream sidechaincompress/amix never hit sample-rate mismatches or empty frames.
    voiceChain.push(
      `loudnorm=I=${s.targetLufs.toFixed(1)}:TP=-1.5:LRA=9`,
      "aresample=48000",
      "aformat=sample_rates=48000:channel_layouts=stereo",
    );
  }

  voiceChain.push("alimiter=limit=0.95:attack=3:release=40");

  const sfxCues = input.sfxCues ?? [];
  const hasMusic = Boolean(input.hasMusicInput);
  const lines: string[] = [];

  if (!hasMusic && sfxCues.length === 0) {
    lines.push(`[0:a]${voiceChain.join(",")}[aout]`);
    return {
      filterComplex: lines.join(";\n"),
      audioOutLabel: "[aout]",
      gateThresholdDb,
      usedRnnoise,
    };
  }

  lines.push(`[0:a]${voiceChain.join(",")}[voice_clean]`);

  const mixInputs: string[] = [];
  if (hasMusic) {
    const durSec = Math.max(0.2, input.durationMs / 1000);
    const fadeInSec = Math.min(durSec / 2, s.musicFadeInMs / 1000);
    const fadeOutSec = Math.min(durSec / 2, s.musicFadeOutMs / 1000);
    const fadeOutStartSec = Math.max(0, durSec - fadeOutSec);

    lines.push("[voice_clean]asplit=2[voice_mix][voice_sc]");

    const musFilters: string[] = [
      "aresample=48000",
      "aformat=sample_rates=48000:channel_layouts=stereo",
      `atrim=0:${durSec.toFixed(3)}`,
      "asetpts=PTS-STARTPTS",
      `volume=${s.musicVolumeDb.toFixed(1)}dB`,
    ];
    if (fadeInSec > 0.01) {
      musFilters.push(`afade=t=in:st=0:d=${fadeInSec.toFixed(3)}`);
    }
    if (fadeOutSec > 0.01) {
      musFilters.push(
        `afade=t=out:st=${fadeOutStartSec.toFixed(3)}:d=${fadeOutSec.toFixed(3)}`,
      );
    }
    lines.push(`[1:a]${musFilters.join(",")}[music_pre]`);

    if (s.musicDucking) {
      lines.push(
        `[music_pre][voice_sc]sidechaincompress=threshold=0.02:ratio=${s.musicDuckRatio.toFixed(1)}:attack=25:release=350:makeup=1[music_bed]`,
      );
    } else {
      lines.push("[music_pre]anull[music_bed]");
    }

    mixInputs.push("[voice_mix]", "[music_bed]");
  } else {
    mixInputs.push("[voice_clean]");
  }

  const sfxStartInputIndex = hasMusic ? 2 : 1;
  for (let i = 0; i < sfxCues.length; i++) {
    const cue = sfxCues[i]!;
    const idx = sfxStartInputIndex + i;
    const delayMs = Math.max(0, Math.round(cue.atMs));
    const label = `[sfx_${i}]`;
    lines.push(
      `[${idx}:a]aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo,volume=${cue.volumeDb.toFixed(1)}dB,adelay=${delayMs}|${delayMs}${label}`,
    );
    mixInputs.push(label);
  }

  lines.push(
    `${mixInputs.join("")}amix=inputs=${mixInputs.length}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95:attack=3:release=40[aout]`,
  );

  return {
    filterComplex: lines.join(";\n"),
    audioOutLabel: "[aout]",
    gateThresholdDb,
    usedRnnoise,
  };
}

export interface BuildIsolatedAudioMixInput {
  settings: AudioEnhanceSettings;
  durationMs: number;
  hasMusicInput?: boolean;
  sfxCues?: AudioSfxCue[];
}

/**
 * Builds the FFmpeg audio graph when speech isolation has already been performed
 * externally (e.g., ElevenLabs Audio Isolation API).
 *
 * Input layout expected:
 * - 0: original video (`0:v:0` copied losslessly)
 * - 1: isolated clean voice audio from provider
 * - 2: optional looping background music (when `hasMusicInput` is true)
 * - 2+ / 3+: optional SFX cue inputs
 */
export function buildIsolatedAudioMixFilterGraph(
  input: BuildIsolatedAudioMixInput,
): { filterComplex: string; audioOutLabel: string } {
  const s = input.settings;
  const sfxCues = input.sfxCues ?? [];
  const hasMusic = Boolean(input.hasMusicInput);

  const voiceChain: string[] = [
    "aresample=48000",
    "aformat=sample_rates=48000:channel_layouts=stereo",
  ];
  if (s.normalizeLoudness) {
    voiceChain.push(
      `loudnorm=I=${s.targetLufs.toFixed(1)}:TP=-1.5:LRA=9`,
      "aresample=48000",
      "aformat=sample_rates=48000:channel_layouts=stereo",
    );
  }
  voiceChain.push("alimiter=limit=0.95:attack=3:release=40");

  const lines: string[] = [];
  if (!hasMusic && sfxCues.length === 0) {
    lines.push(`[1:a]${voiceChain.join(",")}[aout]`);
    return {
      filterComplex: lines.join(";\n"),
      audioOutLabel: "[aout]",
    };
  }

  lines.push(`[1:a]${voiceChain.join(",")}[voice_clean]`);

  const mixInputs: string[] = [];
  if (hasMusic) {
    const durSec = Math.max(0.2, input.durationMs / 1000);
    const fadeInSec = Math.min(durSec / 2, s.musicFadeInMs / 1000);
    const fadeOutSec = Math.min(durSec / 2, s.musicFadeOutMs / 1000);
    const fadeOutStartSec = Math.max(0, durSec - fadeOutSec);

    lines.push("[voice_clean]asplit=2[voice_mix][voice_sc]");

    const musFilters: string[] = [
      "aresample=48000",
      "aformat=sample_rates=48000:channel_layouts=stereo",
      `atrim=0:${durSec.toFixed(3)}`,
      "asetpts=PTS-STARTPTS",
      `volume=${s.musicVolumeDb.toFixed(1)}dB`,
    ];
    if (fadeInSec > 0.01) {
      musFilters.push(`afade=t=in:st=0:d=${fadeInSec.toFixed(3)}`);
    }
    if (fadeOutSec > 0.01) {
      musFilters.push(
        `afade=t=out:st=${fadeOutStartSec.toFixed(3)}:d=${fadeOutSec.toFixed(3)}`,
      );
    }
    lines.push(`[2:a]${musFilters.join(",")}[music_pre]`);

    if (s.musicDucking) {
      lines.push(
        `[music_pre][voice_sc]sidechaincompress=threshold=0.02:ratio=${s.musicDuckRatio.toFixed(1)}:attack=25:release=350:makeup=1[music_bed]`,
      );
    } else {
      lines.push("[music_pre]anull[music_bed]");
    }

    mixInputs.push("[voice_mix]", "[music_bed]");
  } else {
    mixInputs.push("[voice_clean]");
  }

  const sfxStartInputIndex = hasMusic ? 3 : 2;
  for (let i = 0; i < sfxCues.length; i++) {
    const cue = sfxCues[i]!;
    const idx = sfxStartInputIndex + i;
    const delayMs = Math.max(0, Math.round(cue.atMs));
    const label = `[sfx_${i}]`;
    lines.push(
      `[${idx}:a]aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo,volume=${cue.volumeDb.toFixed(1)}dB,adelay=${delayMs}|${delayMs}${label}`,
    );
    mixInputs.push(label);
  }

  lines.push(
    `${mixInputs.join("")}amix=inputs=${mixInputs.length}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95:attack=3:release=40[aout]`,
  );

  return {
    filterComplex: lines.join(";\n"),
    audioOutLabel: "[aout]",
  };
}
