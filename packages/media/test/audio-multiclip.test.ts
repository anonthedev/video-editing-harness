import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readAudioMixDocument, readVersionTree } from "@shilp/core";
import {
  addSourceClip,
  assembleClips,
  bundledRnnoiseModelPath,
  enhanceAudio,
  initProjectFolder,
  probeVideoMetadata,
  reorderSourceClips,
  scanWorkspaceSources,
} from "../src/index.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function generateClip(
  outPath: string,
  opts: {
    width?: number;
    height?: number;
    fps?: number;
    durationSec?: number;
    color?: string;
    freq?: number;
    mute?: boolean;
  } = {},
): void {
  const w = opts.width ?? 360;
  const h = opts.height ?? 640;
  const fps = opts.fps ?? 25;
  const dur = opts.durationSec ?? 2;
  const color = opts.color ?? "0x1e293b";

  const args = [
    "-y",
    "-f",
    "lavfi",
    "-i",
    `color=c=${color}:s=${w}x${h}:r=${fps}:d=${dur}`,
  ];
  if (!opts.mute) {
    args.push(
      "-f",
      "lavfi",
      "-i",
      `sine=frequency=${opts.freq ?? 440}:sample_rate=48000:duration=${dur}`,
    );
  }
  args.push(
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-preset",
    "ultrafast",
  );
  if (!opts.mute) {
    args.push("-c:a", "aac", "-shortest");
  } else {
    args.push("-an");
  }
  args.push(outPath);

  const res = spawnSync("ffmpeg", args, { encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error(`ffmpeg generateClip failed: ${res.stderr}`);
  }
}

function generateMusicWav(outPath: string, durationSec = 2): void {
  const res = spawnSync(
    "ffmpeg",
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      `sine=frequency=220:sample_rate=48000:duration=${durationSec}`,
      "-c:a",
      "pcm_s16le",
      outPath,
    ],
    { encoding: "utf8" },
  );
  if (res.status !== 0) {
    throw new Error(`ffmpeg generateMusicWav failed: ${res.stderr}`);
  }
}

describe("voice cleanup (RNNoise + ducked music) & folder-first multi-clip assembly", () => {
  it("bundles both BSD RNNoise models on disk", () => {
    expect(existsSync(bundledRnnoiseModelPath("bd"))).toBe(true);
    expect(existsSync(bundledRnnoiseModelPath("sh"))).toBe(true);
  });

  it("initializes an empty folder, ingests mismatched clips, reorders, and stitches them into a unified timeline", async () => {
    const tmp = await makeTempDir("shilp-multiclip-");
    const projectDir = path.join(tmp, "my-video-project");

    // 1. Folder-first empty initialization
    const init = await initProjectFolder({ folderPath: projectDir });
    expect(init.isEmpty).toBe(true);
    expect(init.manifest).toBeNull();
    expect(init.sources.clips).toHaveLength(0);
    expect(existsSync(path.join(projectDir, "sources"))).toBe(true);

    // 2. Drop/add two mismatched clips (portrait with audio + landscape silent clip)
    const clipA = path.join(tmp, "take1.mp4");
    const clipB = path.join(tmp, "take2.mp4");
    generateClip(clipA, { width: 360, height: 640, fps: 30, durationSec: 2, freq: 440 });
    generateClip(clipB, { width: 640, height: 360, fps: 24, durationSec: 1.5, mute: true });

    const added1 = await addSourceClip({
      workspaceDir: projectDir,
      filePath: clipA,
      copyIntoSources: true,
    });
    expect(added1.bootstrapped).toBe(true);
    expect(added1.clip.id).toBe("c001");

    const added2 = await addSourceClip({
      workspaceDir: projectDir,
      filePath: clipB,
      copyIntoSources: true,
    });
    expect(added2.bootstrapped).toBe(false);
    expect(added2.clip.id).toBe("c002");

    // Reorder clips [c002, c001] then back to [c001, c002]
    const reordered = await reorderSourceClips(projectDir, ["c002", "c001"]);
    expect(reordered.clips.map((c) => c.id)).toEqual(["c002", "c001"]);
    await reorderSourceClips(projectDir, ["c001", "c002"]);

    // Assemble into unified v0 master (project is fresh so v0 becomes assembled master)
    const assembled = await assembleClips({ workspaceDir: projectDir });
    expect(assembled.replacedRoot).toBe(true);
    expect(assembled.versionId).toBe("v0");
    expect(assembled.clipIds).toEqual(["c001", "c002"]);
    expect(assembled.width).toBe(360);
    expect(assembled.height).toBe(640);
    expect(assembled.durationMs).toBeGreaterThanOrEqual(3200);
    expect(assembled.durationMs).toBeLessThanOrEqual(3900);

    const probed = await probeVideoMetadata(assembled.outputPath);
    expect(probed.hasAudio).toBe(true);
    expect(probed.width).toBe(360);
    expect(probed.height).toBe(640);

    // Rescanning must not duplicate clips or include assembled-master.mp4
    const rescanned = await scanWorkspaceSources(projectDir);
    expect(rescanned.clips).toHaveLength(2);
  }, 30_000);

  it("enhances voice with RNNoise isolate_voice preset + auto-ducked music bed and commits an audio version", async () => {
    const tmp = await makeTempDir("shilp-audio-");
    const projectDir = path.join(tmp, "voice-project");
    const clip = path.join(tmp, "talking.mp4");
    const music = path.join(tmp, "bg-music.wav");
    generateClip(clip, { width: 360, height: 640, durationSec: 2.5, freq: 380 });
    generateMusicWav(music, 1.5);

    await initProjectFolder({
      folderPath: projectDir,
      sourceFiles: [clip],
    });

    const result = await enhanceAudio({
      workspaceDir: projectDir,
      provider: "local",
      preset: "isolate_voice",
      musicPath: music,
      musicVolumeDb: -20,
      musicDucking: true,
      label: "clean-voice",
    });

    expect(result.versionId).toBe("v1");
    expect(result.parentId).toBe("v0");
    expect(result.providerUsed).toBe("local");
    expect(result.preset).toBe("isolate_voice");
    expect(result.usedRnnoiseModel).toBe("rnnoise_bd.rnnn");
    expect(result.hasMusic).toBe(true);
    expect(existsSync(result.outputPath)).toBe(true);

    const meta = await probeVideoMetadata(result.outputPath);
    expect(meta.hasAudio).toBe(true);
    expect(meta.width).toBe(360);
    expect(meta.height).toBe(640);

    const tree = await readVersionTree(projectDir);
    expect(tree?.headId).toBe("v1");
    const v1 = tree?.nodes.find((n) => n.id === "v1");
    expect(v1?.kind).toBe("audio");
    expect(v1?.transcriptAligned).toBe(true);
    expect(v1?.stateFiles).toContain("audio.json");

    const savedMix = await readAudioMixDocument(projectDir);
    expect(savedMix?.settings.preset).toBe("isolate_voice");
    expect(savedMix?.settings.musicDucking).toBe(true);
  }, 30_000);

  it("isolates voice via ElevenLabs Audio Isolation API (multipart xi-api-key) and muxes losslessly with ducked music", async () => {
    const tmp = await makeTempDir("shilp-audio-el-");
    const projectDir = path.join(tmp, "el-project");
    const clip = path.join(tmp, "talking.mp4");
    const cleanVoiceWav = path.join(tmp, "clean-voice.wav");
    const music = path.join(tmp, "bg.wav");
    generateClip(clip, { width: 360, height: 640, durationSec: 2, freq: 380 });
    generateMusicWav(cleanVoiceWav, 2);
    generateMusicWav(music, 1.5);

    await initProjectFolder({
      folderPath: projectDir,
      sourceFiles: [clip],
    });

    const { readFile } = await import("node:fs/promises");
    const cleanBytes = await readFile(cleanVoiceWav);
    let capturedUrl = "";
    let capturedKey = "";
    let sawAudioField = false;

    const stubFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      const headers = new Headers(init?.headers);
      capturedKey = headers.get("xi-api-key") ?? "";
      if (init?.body instanceof FormData) {
        sawAudioField = init.body.has("audio");
      }
      return new Response(new Uint8Array(cleanBytes), {
        status: 200,
        headers: { "Content-Type": "audio/wav" },
      });
    };

    const prevKey = process.env.ELEVENLABS_API_KEY;
    process.env.ELEVENLABS_API_KEY = "test-el-key";
    try {
      const result = await enhanceAudio({
        workspaceDir: projectDir,
        provider: "auto",
        musicPath: music,
        musicVolumeDb: -18,
        musicDucking: true,
        fetchImpl: stubFetch,
      });

      expect(capturedUrl).toBe("https://api.elevenlabs.io/v1/audio-isolation");
      expect(capturedKey).toBe("test-el-key");
      expect(sawAudioField).toBe(true);
      expect(result.providerUsed).toBe("elevenlabs");
      expect(result.versionId).toBe("v1");
      expect(result.hasMusic).toBe(true);

      const meta = await probeVideoMetadata(result.outputPath);
      expect(meta.hasAudio).toBe(true);
      expect(meta.width).toBe(360);
      expect(meta.height).toBe(640);

      const savedMix = await readAudioMixDocument(projectDir);
      expect(savedMix?.settings.provider).toBe("elevenlabs");
    } finally {
      if (prevKey === undefined) {
        delete process.env.ELEVENLABS_API_KEY;
      } else {
        process.env.ELEVENLABS_API_KEY = prevKey;
      }
    }
  }, 30_000);
});
