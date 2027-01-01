import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildAudioEnhanceFilterGraph,
  buildIsolatedAudioMixFilterGraph,
  computeRmsEnvelope,
  ensureWorkspaceLayout,
  readRmsEnvelope,
  resolveAudioEnhanceSettings,
  workspacePaths,
  writeAudioMixDocument,
  type AudioEnhancePreset,
  type AudioEnhanceProvider,
  type AudioEnhanceSettings,
  type AudioMixDocument,
  type AudioSfxCue,
} from "@shilp/core";
import {
  resolveElevenLabsApiKey,
  tryResolveEnvKey,
  SHILP_REPO_ROOT_DIR,
} from "./env.js";
import {
  assertFfmpegAvailable,
  extractMonoPcm16,
  probeVideoMetadata,
  runProcess,
} from "./ffmpeg.js";
import { assertSafeWorkspaceOutputPath } from "./ffmpeg-tools.js";
import {
  commitRenderedVersion,
  createStagingOutputPath,
  resolveBaseVersion,
  shouldCommitRender,
} from "./versions.js";

export const ELEVENLABS_AUDIO_ISOLATION_URL =
  "https://api.elevenlabs.io/v1/audio-isolation";

export function bundledRnnoiseModelPath(
  variant: "bd" | "sh" = "bd",
): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(
    here,
    `../models/${variant === "bd" ? "rnnoise_bd.rnnn" : "rnnoise_sh.rnnn"}`,
  );
}

export interface IsolateWithElevenLabsOptions {
  audioPath: string;
  outputPath: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
}

export async function isolateAudioWithElevenLabs(
  options: IsolateWithElevenLabsOptions,
): Promise<{ outputPath: string; bytes: number }> {
  const fetchFn = options.fetchImpl ?? fetch;
  const audioBytes = await readFile(options.audioPath);
  const fileName = path.basename(options.audioPath);
  const mime = fileName.endsWith(".wav")
    ? "audio/wav"
    : fileName.endsWith(".flac")
      ? "audio/flac"
      : "audio/mpeg";

  const form = new FormData();
  form.append(
    "audio",
    new Blob([new Uint8Array(audioBytes)], { type: mime }),
    fileName,
  );

  const response = await fetchFn(ELEVENLABS_AUDIO_ISOLATION_URL, {
    method: "POST",
    headers: {
      "xi-api-key": options.apiKey,
    },
    body: form,
  });

  if (!response.ok) {
    const rawErr = await response.text().catch(() => "");
    let detail = rawErr;
    try {
      const parsed = JSON.parse(rawErr) as {
        detail?: string | { message?: string; status?: string };
      };
      if (typeof parsed.detail === "string") {
        detail = parsed.detail;
      } else if (parsed.detail?.message) {
        detail = parsed.detail.message;
      }
    } catch {
      // Use raw text.
    }
    throw new Error(
      `ElevenLabs Audio Isolation failed (HTTP ${response.status}): ${detail || response.statusText}`,
    );
  }

  const outBuf = Buffer.from(await response.arrayBuffer());
  if (outBuf.length === 0) {
    throw new Error("ElevenLabs Audio Isolation returned an empty audio stream.");
  }
  await writeFile(options.outputPath, outBuf);
  return { outputPath: options.outputPath, bytes: outBuf.length };
}

export interface EnhanceAudioOptions {
  workspaceDir: string;
  inputVideoPath?: string;
  baseVersionId?: string;
  provider?: AudioEnhanceProvider;
  preset?: AudioEnhancePreset;
  settings?: Partial<AudioEnhanceSettings>;
  musicPath?: string;
  musicVolumeDb?: number;
  musicDucking?: boolean;
  musicDuckRatio?: number;
  musicFadeInMs?: number;
  musicFadeOutMs?: number;
  sfx?: AudioSfxCue[];
  outputPath?: string;
  allowedOutputPaths?: string[];
  commit?: boolean;
  label?: string;
  reason?: string;
  prompt?: string;
  searchDirs?: string[];
  fetchImpl?: typeof fetch;
}

export interface EnhanceAudioResult {
  workspaceDir: string;
  inputVideoPath: string;
  outputPath: string;
  providerUsed: "elevenlabs" | "local";
  preset: AudioEnhancePreset;
  usedRnnoiseModel: string | null;
  speechPeakDbfs: number;
  gateThresholdDb: number;
  durationMs: number;
  hasMusic: boolean;
  sfxCount: number;
  versionId?: string;
  parentId?: string;
  currentOutputPath?: string;
  exportedOutputPath?: string;
}

async function resolveSpeechPeakDbfs(
  workspaceDir: string,
  videoPath: string,
): Promise<number> {
  const paths = workspacePaths(workspaceDir);
  if (existsSync(paths.rmsJson)) {
    try {
      const rms = await readRmsEnvelope(workspaceDir);
      if (Number.isFinite(rms.speechPeakDbfs)) {
        return rms.speechPeakDbfs;
      }
    } catch {
      // Fall through to live measurement.
    }
  }
  try {
    const pcm = await extractMonoPcm16(videoPath, 16000);
    const rms = computeRmsEnvelope(pcm, 16000, 10);
    return rms.speechPeakDbfs;
  } catch {
    return -16;
  }
}

export async function enhanceAudio(
  options: EnhanceAudioOptions,
): Promise<EnhanceAudioResult> {
  await assertFfmpegAvailable();
  const ws = path.resolve(options.workspaceDir);
  const paths = await ensureWorkspaceLayout(ws);

  const base = await resolveBaseVersion(ws, options.baseVersionId);
  const inputVideo = options.inputVideoPath
    ? path.resolve(ws, options.inputVideoPath)
    : base.videoPath;

  if (!existsSync(inputVideo)) {
    throw new Error(`Input video not found: ${inputVideo}`);
  }

  const meta = await probeVideoMetadata(inputVideo, { requireAudio: false });
  if (!meta.hasAudio) {
    throw new Error(
      `Cannot enhance audio: input video \`${inputVideo}\` has no audio stream.`,
    );
  }

  const resolvedSettings = resolveAudioEnhanceSettings({
    ...(options.settings ?? {}),
    ...(options.provider ? { provider: options.provider } : {}),
    ...(options.preset ? { preset: options.preset } : {}),
    ...(options.musicPath !== undefined ? { musicPath: options.musicPath } : {}),
    ...(options.musicVolumeDb !== undefined
      ? { musicVolumeDb: options.musicVolumeDb }
      : {}),
    ...(options.musicDucking !== undefined
      ? { musicDucking: options.musicDucking }
      : {}),
    ...(options.musicDuckRatio !== undefined
      ? { musicDuckRatio: options.musicDuckRatio }
      : {}),
    ...(options.musicFadeInMs !== undefined
      ? { musicFadeInMs: options.musicFadeInMs }
      : {}),
    ...(options.musicFadeOutMs !== undefined
      ? { musicFadeOutMs: options.musicFadeOutMs }
      : {}),
    ...(options.sfx !== undefined ? { sfx: options.sfx } : {}),
  });

  const envSearchDirs = options.searchDirs ?? [ws, process.cwd(), SHILP_REPO_ROOT_DIR];
  let providerUsed: "elevenlabs" | "local";
  let elevenLabsApiKey: string | undefined;

  if (resolvedSettings.provider === "elevenlabs") {
    elevenLabsApiKey = resolveElevenLabsApiKey(envSearchDirs);
    providerUsed = "elevenlabs";
  } else if (resolvedSettings.provider === "local") {
    providerUsed = "local";
  } else {
    // auto: prefer ElevenLabs Voice Isolation when ELEVENLABS_API_KEY is available.
    const detected = tryResolveEnvKey("ELEVENLABS_API_KEY", envSearchDirs);
    if (detected) {
      elevenLabsApiKey = detected;
      providerUsed = "elevenlabs";
    } else {
      providerUsed = "local";
    }
  }

  const resolvedMusicPath = resolvedSettings.musicPath
    ? path.resolve(ws, resolvedSettings.musicPath)
    : undefined;
  if (resolvedMusicPath && !existsSync(resolvedMusicPath)) {
    throw new Error(`Background music file not found: ${resolvedMusicPath}`);
  }

  const resolvedSfx: AudioSfxCue[] = [];
  for (const cue of resolvedSettings.sfx) {
    const absCuePath = path.resolve(ws, cue.path);
    if (!existsSync(absCuePath)) {
      throw new Error(`SFX audio file not found: ${absCuePath}`);
    }
    resolvedSfx.push({ ...cue, path: absCuePath });
  }

  const allInputs = [
    inputVideo,
    ...(resolvedMusicPath ? [resolvedMusicPath] : []),
    ...resolvedSfx.map((c) => c.path),
  ];

  const willCommit = shouldCommitRender(ws, {
    commit: options.commit,
    outputPath: options.outputPath,
    defaultCommit: true,
  });

  const validatedExplicitOut = options.outputPath
    ? await assertSafeWorkspaceOutputPath({
        workspaceDir: ws,
        outputPath: options.outputPath,
        inputPaths: allInputs,
        allowedOutputPaths: options.allowedOutputPaths,
      })
    : undefined;

  const targetOutput = willCommit
    ? createStagingOutputPath(ws, "audio")
    : (validatedExplicitOut ??
      (await assertSafeWorkspaceOutputPath({
        workspaceDir: ws,
        outputPath: paths.defaultAudioMp4,
        inputPaths: allInputs,
        allowedOutputPaths: options.allowedOutputPaths,
      })));

  const filterScriptPath = path.join(paths.cacheDir, "audio.filtergraph.txt");
  const speechPeakDbfs = await resolveSpeechPeakDbfs(ws, inputVideo);
  let usedRnnoiseModel: string | null = null;
  let gateThresholdDb = 0;

  const tempCacheFiles: string[] = [];

  try {
    if (providerUsed === "elevenlabs" && elevenLabsApiKey) {
      // Extract clean audio for fast upload instead of sending a giant 4K MP4.
      const useCompressedUpload = meta.durationMs > 180_000;
      const extractedPath = path.join(
        paths.cacheDir,
        useCompressedUpload
          ? `elevenlabs-in-${Date.now()}.mp3`
          : `elevenlabs-in-${Date.now()}.wav`,
      );
      const isolatedPath = path.join(
        paths.cacheDir,
        `elevenlabs-out-${Date.now()}.mp3`,
      );
      tempCacheFiles.push(extractedPath, isolatedPath);

      await runProcess(
        "ffmpeg",
        useCompressedUpload
          ? [
              "-nostdin",
              "-y",
              "-v",
              "error",
              "-i",
              inputVideo,
              "-vn",
              "-ac",
              "1",
              "-ar",
              "48000",
              "-c:a",
              "libmp3lame",
              "-b:a",
              "192k",
              extractedPath,
            ]
          : [
              "-nostdin",
              "-y",
              "-v",
              "error",
              "-i",
              inputVideo,
              "-vn",
              "-ac",
              "1",
              "-ar",
              "48000",
              "-c:a",
              "pcm_s16le",
              extractedPath,
            ],
      );

      await isolateAudioWithElevenLabs({
        audioPath: extractedPath,
        outputPath: isolatedPath,
        apiKey: elevenLabsApiKey,
        fetchImpl: options.fetchImpl,
      });

      const builtMix = buildIsolatedAudioMixFilterGraph({
        settings: resolvedSettings,
        durationMs: meta.durationMs,
        hasMusicInput: Boolean(resolvedMusicPath),
        sfxCues: resolvedSfx,
      });
      await writeFile(filterScriptPath, `${builtMix.filterComplex}\n`, "utf8");

      const ffmpegArgs: string[] = [
        "-nostdin",
        "-y",
        "-v",
        "error",
        "-i",
        inputVideo,
        "-i",
        isolatedPath,
      ];
      if (resolvedMusicPath) {
        ffmpegArgs.push("-stream_loop", "-1", "-i", resolvedMusicPath);
      }
      for (const cue of resolvedSfx) {
        ffmpegArgs.push("-i", cue.path);
      }
      ffmpegArgs.push(
        "-filter_complex_script",
        path.resolve(filterScriptPath),
        "-map",
        "0:v:0",
        "-map",
        builtMix.audioOutLabel,
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-shortest",
        "-movflags",
        "+faststart",
        targetOutput,
      );
      await runProcess("ffmpeg", ffmpegArgs);
    } else {
      const preferredVariant = resolvedSettings.removeBackgroundVoices
        ? "bd"
        : "sh";
      const candidateModel = bundledRnnoiseModelPath(preferredVariant);
      const rnnoiseModelPath = existsSync(candidateModel)
        ? candidateModel
        : undefined;
      usedRnnoiseModel = rnnoiseModelPath
        ? path.basename(rnnoiseModelPath)
        : null;

      const built = buildAudioEnhanceFilterGraph({
        settings: resolvedSettings,
        durationMs: meta.durationMs,
        speechPeakDbfs,
        rnnoiseModelPath,
        hasMusicInput: Boolean(resolvedMusicPath),
        sfxCues: resolvedSfx,
      });
      gateThresholdDb = built.gateThresholdDb;
      await writeFile(filterScriptPath, `${built.filterComplex}\n`, "utf8");

      const ffmpegArgs: string[] = [
        "-nostdin",
        "-y",
        "-v",
        "error",
        "-i",
        inputVideo,
      ];
      if (resolvedMusicPath) {
        ffmpegArgs.push("-stream_loop", "-1", "-i", resolvedMusicPath);
      }
      for (const cue of resolvedSfx) {
        ffmpegArgs.push("-i", cue.path);
      }
      ffmpegArgs.push(
        "-filter_complex_script",
        path.resolve(filterScriptPath),
        "-map",
        "0:v:0",
        "-map",
        built.audioOutLabel,
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        targetOutput,
      );
      await runProcess("ffmpeg", ffmpegArgs);
    }
  } catch (err) {
    if (willCommit) {
      await rm(targetOutput, { force: true }).catch(() => {});
    }
    throw err;
  } finally {
    for (const f of tempCacheFiles) {
      await rm(f, { force: true }).catch(() => {});
    }
  }

  const audioDoc: AudioMixDocument = {
    version: 1,
    updatedAt: new Date().toISOString(),
    inputVideoPath: inputVideo,
    speechPeakDbfs,
    settings: {
      ...resolvedSettings,
      provider: providerUsed,
      ...(resolvedMusicPath ? { musicPath: resolvedMusicPath } : {}),
      sfx: resolvedSfx,
    },
  };
  await writeAudioMixDocument(ws, audioDoc);

  if (willCommit) {
    try {
      const reasonParts =
        providerUsed === "elevenlabs"
          ? ["ElevenLabs Voice Isolation"]
          : [
              `Local audio preset: ${resolvedSettings.preset}`,
              ...(resolvedSettings.removeBackgroundVoices
                ? ["RNNoise cleanup"]
                : []),
            ];
      if (resolvedMusicPath) {
        reasonParts.push(
          resolvedSettings.musicDucking ? "ducked music bed" : "music bed",
        );
      }
      if (resolvedSfx.length > 0) {
        reasonParts.push(`${resolvedSfx.length} SFX`);
      }

      const committed = await commitRenderedVersion({
        workspaceDir: ws,
        parentId: base.node.id,
        kind: "audio",
        stagedVideoPath: targetOutput,
        exportOutputPath: validatedExplicitOut,
        label: options.label,
        reason: options.reason ?? reasonParts.join(", "),
        prompt: options.prompt,
        audioSnapshot: audioDoc,
      });

      const outMeta = await probeVideoMetadata(committed.videoPath, {
        requireAudio: false,
      });

      return {
        workspaceDir: ws,
        inputVideoPath: inputVideo,
        outputPath: committed.videoPath,
        providerUsed,
        preset: resolvedSettings.preset,
        usedRnnoiseModel,
        speechPeakDbfs,
        gateThresholdDb,
        durationMs: outMeta.durationMs,
        hasMusic: Boolean(resolvedMusicPath),
        sfxCount: resolvedSfx.length,
        versionId: committed.node.id,
        parentId: base.node.id,
        currentOutputPath: committed.currentOutputPath,
        ...(committed.exportedOutputPath
          ? { exportedOutputPath: committed.exportedOutputPath }
          : {}),
      };
    } catch (err) {
      await rm(targetOutput, { force: true }).catch(() => {});
      throw err;
    }
  }

  const outMeta = await probeVideoMetadata(targetOutput, {
    requireAudio: false,
  });

  return {
    workspaceDir: ws,
    inputVideoPath: inputVideo,
    outputPath: targetOutput,
    providerUsed,
    preset: resolvedSettings.preset,
    usedRnnoiseModel,
    speechPeakDbfs,
    gateThresholdDb,
    durationMs: outMeta.durationMs,
    hasMusic: Boolean(resolvedMusicPath),
    sfxCount: resolvedSfx.length,
  };
}
