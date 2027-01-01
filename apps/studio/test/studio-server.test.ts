import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentAdapter, RunEditInput, RunEditResult } from "@shilp/agents";
import {
  createInitialEdl,
  HYPERFRAMES_BOUNDARY_ERROR,
  workspacePaths,
  writeEdl,
  writeRmsEnvelope,
  writeTranscript,
  type RmsEnvelope,
  type TranscriptDocument,
} from "@shilp/core";
import {
  ensureProjectWorkspace,
  ensureVersionTree,
  type HyperframesRunner,
} from "@shilp/media";
import { parseCliArgs } from "../../cli/src/index.js";
import {
  assertLoopbackHost,
  createShilpStudioApp,
  formatPortInUseError,
  startShilpStudioServer,
  STUDIO_CROSS_ORIGIN_ERROR,
  STUDIO_JOB_BUSY_ERROR,
  WorkspaceJobLock,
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

function generateSyntheticMp4(outPath: string, durationSec = 4): void {
  const res = spawnSync(
    "ffmpeg",
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      `color=c=0x1e293b:s=360x640:r=25:d=${durationSec}`,
      "-f",
      "lavfi",
      "-i",
      `sine=frequency=440:sample_rate=48000:duration=${durationSec}`,
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-preset",
      "ultrafast",
      "-c:a",
      "aac",
      "-shortest",
      outPath,
    ],
    { encoding: "utf8" },
  );
  if (res.status !== 0) {
    throw new Error(`ffmpeg synthetic video failed: ${res.stderr}`);
  }
}

async function seedTranscriptAndEdl(
  workspaceDir: string,
  durationMs = 4000,
): Promise<void> {
  const transcript: TranscriptDocument = {
    version: 1,
    provider: "deepgram",
    model: "nova-3",
    language: "en",
    durationMs,
    text: "Hello um world today.",
    words: [
      {
        id: "w0001",
        index: 0,
        text: "hello",
        punctuatedText: "Hello",
        startMs: 300,
        endMs: 900,
        confidence: 0.99,
        isFiller: false,
      },
      {
        id: "w0002",
        index: 1,
        text: "um",
        punctuatedText: "um",
        startMs: 1200,
        endMs: 1600,
        confidence: 0.95,
        isFiller: true,
      },
      {
        id: "w0003",
        index: 2,
        text: "world",
        punctuatedText: "world",
        startMs: 2100,
        endMs: 2700,
        confidence: 0.99,
        isFiller: false,
      },
      {
        id: "w0004",
        index: 3,
        text: "today",
        punctuatedText: "today.",
        startMs: 2800,
        endMs: 3500,
        confidence: 0.99,
        isFiller: false,
      },
    ],
    gaps: [
      {
        id: "g0001",
        afterWordId: "w0001",
        beforeWordId: "w0002",
        startMs: 900,
        endMs: 1200,
        durationMs: 300,
        kind: "silence",
        peakDbfs: -60,
        meanDbfs: -65,
      },
      {
        id: "g0002",
        afterWordId: "w0002",
        beforeWordId: "w0003",
        startMs: 1600,
        endMs: 2100,
        durationMs: 500,
        kind: "breath",
        peakDbfs: -34,
        meanDbfs: -42,
      },
    ],
  };

  const frameCount = Math.ceil(durationMs / 10);
  const framesDbfs = Array.from({ length: frameCount }, (_, i) => {
    const t = i * 10;
    const inWord = transcript.words.some((w) => t >= w.startMs && t <= w.endMs);
    return inWord ? -18 : -62;
  });
  const rms: RmsEnvelope = {
    version: 1,
    sampleRate: 16000,
    frameMs: 10,
    durationMs,
    speechPeakDbfs: -18,
    framesDbfs,
  };

  await writeTranscript(workspaceDir, transcript);
  await writeRmsEnvelope(workspaceDir, rms);
  await writeEdl(workspaceDir, createInitialEdl(), true);
}

function makeStubHyperframesRunner(sourceVideoPath: string): HyperframesRunner {
  return {
    lint: async () => ({
      ok: true,
      errorCount: 0,
      warningCount: 0,
      findings: [],
      rawOutput: "{}",
    }),
    check: async () => ({
      ok: true,
      errorCount: 0,
      warningCount: 0,
      findings: [],
      rawOutput: "{}",
    }),
    preview: async () => {},
    render: async (opts) => {
      await mkdir(path.dirname(opts.outputPath), { recursive: true });
      if (opts.format === "mov") {
        // Produce a valid transparent ProRes 4444 MOV for overlay compositing.
        const res = spawnSync(
          "ffmpeg",
          [
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=0x00000000:s=360x640:r=25:d=4,format=yuva444p10le",
            "-c:v",
            "prores_ks",
            "-profile:v",
            "4",
            "-pix_fmt",
            "yuva444p10le",
            opts.outputPath,
          ],
          { encoding: "utf8" },
        );
        if (res.status !== 0) {
          throw new Error(`stub mov render failed: ${res.stderr}`);
        }
      } else {
        await copyFile(sourceVideoPath, opts.outputPath);
      }
      return { rawOutput: "ok" };
    },
  };
}

describe("feature 06 local web studio server, security, API routes, SSE, and CLI", () => {
  it("enforces loopback host, cross-origin 403, single-flight 409 lock, EADDRINUSE, and Node >=22.19.0", async () => {
    expect(assertLoopbackHost("127.0.0.1")).toBe("127.0.0.1");
    expect(() => assertLoopbackHost("0.0.0.0")).toThrow(/127\.0\.0\.1/);

    const lock = new WorkspaceJobLock();
    const first = lock.acquire("analyze", "Analyzing", false);
    expect(lock.getActive()?.kind).toBe("analyze");
    expect(() => lock.acquire("faces", "Tracking")).toThrow(
      STUDIO_JOB_BUSY_ERROR,
    );
    first.release();
    expect(lock.getActive()).toBeNull();

    const tmp = await makeTempDir("shilp-studio-sec-");
    const videoPath = path.join(tmp, "clip.mp4");
    generateSyntheticMp4(videoPath, 2);

    // Rejects Node < 22.19.0
    await expect(
      startShilpStudioServer({
        targetPath: videoPath,
        port: 0,
        openBrowser: false,
        nodeVersion: "22.16.0",
      }),
    ).rejects.toThrow("HyperFrames requires Node.js >=22.19.0 (current: `22.16.0`).");

    // Starts on 127.0.0.1 ephemeral port and maps EADDRINUSE on second bind
    const running = await startShilpStudioServer({
      targetPath: videoPath,
      port: 0,
      openBrowser: false,
    });
    try {
      expect(running.host).toBe("127.0.0.1");
      await expect(
        startShilpStudioServer({
          targetPath: videoPath,
          port: running.port,
          openBrowser: false,
        }),
      ).rejects.toThrow(formatPortInUseError(running.port));

      // Cross-origin mutating request returns 403
      const forbiddenRes = await fetch(`${running.url}/api/edl/reset`, {
        method: "POST",
        headers: {
          Origin: "https://evil.example",
          "Content-Type": "application/json",
        },
        body: "{}",
      });
      expect(forbiddenRes.status).toBe(403);
      const forbiddenJson = (await forbiddenRes.json()) as { error: string };
      expect(forbiddenJson.error).toBe(STUDIO_CROSS_ORIGIN_ERROR);
    } finally {
      await running.close();
    }
  });

  it("serves GET /api/state offline on an unanalyzed video, streams HTTP 206 Range video, and blocks traversal", async () => {
    const tmp = await makeTempDir("shilp-studio-offline-");
    const videoPath = path.join(tmp, "clip.mp4");
    generateSyntheticMp4(videoPath, 2);

    const prevKey = process.env.DEEPGRAM_API_KEY;
    process.env.DEEPGRAM_API_KEY = "";
    try {
      const ws = await ensureProjectWorkspace({ videoPath });
      await ensureVersionTree(ws.workspaceDir);
      const studio = createShilpStudioApp({
        workspaceDir: ws.workspaceDir,
        port: 4173,
        watchFiles: false,
      });

      try {
        const stateRes = await studio.app.request("/api/state");
        expect(stateRes.status).toBe(200);
        const state = (await stateRes.json()) as {
          transcript: unknown;
          versions: { headId: string };
          activeVersion: { id: string; videoUrl: string };
          agents: Array<{
            name: string;
            displayName: string;
            binary: string;
            transport: string;
            available: boolean;
          }>;
        };
        expect(state.transcript).toBeNull();
        expect(state.versions.headId).toBe("v0");
        expect(state.activeVersion.id).toBe("v0");
        const agentNames = state.agents.map((a) => a.name);
        expect(agentNames).toContain("codex");
        expect(agentNames).toContain("claude");
        expect(agentNames).toContain("opencode");
        expect(agentNames).toContain("antigravity");
        expect(agentNames).toContain("cursor");
        expect(agentNames).toContain("gemini");
        expect(agentNames).toContain("copilot");
        expect(agentNames).toContain("kiro");
        expect(state.agents.every((a) => Boolean(a.displayName && a.transport))).toBe(
          true,
        );

        // Unknown agent returns 400 rather than 500
        const badAgentRes = await studio.app.request("/api/agent/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prompt: "hi", agent: "nonexistent-agent" }),
        });
        expect(badAgentRes.status).toBe(400);

        // HTTP 206 Partial Content range request
        const rangeRes = await studio.app.request("/api/media/video/v0", {
          headers: { Range: "bytes=0-1023" },
        });
        expect(rangeRes.status).toBe(206);
        expect(rangeRes.headers.get("content-range")).toMatch(/^bytes 0-1023\/\d+$/);
        const buf = new Uint8Array(await rangeRes.arrayBuffer());
        expect(buf.byteLength).toBe(1024);

        // Path traversal blocked on assets & HyperFrames files
        const badAsset = await studio.app.request(
          "/api/media/assets/..%2Fproject.json",
        );
        expect([400, 403, 404]).toContain(badAsset.status);

        const badHf = await studio.app.request(
          "/api/hf/main/file?path=..%2Fproject.json",
        );
        expect(badHf.status).toBe(400);
        const badHfBody = (await badHf.json()) as { error: string };
        expect(badHfBody.error).toContain(HYPERFRAMES_BOUNDARY_ERROR);
      } finally {
        studio.close();
      }
    } finally {
      if (prevKey === undefined) {
        delete process.env.DEEPGRAM_API_KEY;
      } else {
        process.env.DEEPGRAM_API_KEY = prevKey;
      }
    }
  });

  it("executes EDL ops/undo/reset, rough-cut render commits, and version checkout/label/delete with reparenting", async () => {
    const tmp = await makeTempDir("shilp-studio-edl-");
    const videoPath = path.join(tmp, "clip.mp4");
    generateSyntheticMp4(videoPath, 4);

    const ws = await ensureProjectWorkspace({ videoPath });
    await ensureVersionTree(ws.workspaceDir);
    await seedTranscriptAndEdl(ws.workspaceDir, 4000);

    const studio = createShilpStudioApp({
      workspaceDir: ws.workspaceDir,
      port: 4173,
      watchFiles: false,
    });

    try {
      // Apply drop_fillers -> revision 1, dirty=true, draftPlan populated
      const dropRes = await studio.app.request("/api/edl/ops", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ops: [{ type: "drop_fillers" }],
          reason: "Drop um",
        }),
      });
      expect(dropRes.status).toBe(200);
      const dropData = (await dropRes.json()) as {
        state: {
          edl: { droppedWordIds: string[]; revision: number };
          isEdlDirty: boolean;
          canUndoEdl: boolean;
          draftPlan: { segments: unknown[] } | null;
        };
      };
      expect(dropData.state.edl.droppedWordIds).toEqual(["w0002"]);
      expect(dropData.state.isEdlDirty).toBe(true);
      expect(dropData.state.canUndoEdl).toBe(true);
      expect(dropData.state.draftPlan?.segments.length).toBeGreaterThan(0);

      // Undo restores revision 0 (empty droppedWordIds)
      const undoRes = await studio.app.request("/api/edl/undo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      expect(undoRes.status).toBe(200);
      const undoData = (await undoRes.json()) as {
        state: { edl: { droppedWordIds: string[] }; isEdlDirty: boolean };
      };
      expect(undoData.state.edl.droppedWordIds).toEqual([]);
      expect(undoData.state.isEdlDirty).toBe(false);

      // Re-drop filler & render rough cut v1 -> v2 (child of v1)
      await studio.app.request("/api/edl/ops", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ops: [{ type: "drop_fillers" }] }),
      });

      const r1 = await studio.app.request("/api/render/rough-cut", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "clean-1" }),
      });
      expect(r1.status).toBe(200);
      const r1Json = (await r1.json()) as {
        state: { versions: { headId: string } };
      };
      expect(r1Json.state.versions.headId).toBe("v1");

      // Label v1
      const labelRes = await studio.app.request("/api/versions/v1/label", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "renamed-v1" }),
      });
      expect(labelRes.status).toBe(200);

      // Render v2 off v1
      const r2 = await studio.app.request("/api/render/rough-cut", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseVersionId: "v1", label: "child-v2" }),
      });
      expect(r2.status).toBe(200);
      const r2Json = (await r2.json()) as {
        state: { versions: { headId: string } };
      };
      expect(r2Json.state.versions.headId).toBe("v2");

      // Reject deleting v0 and active head v2
      expect(
        (await studio.app.request("/api/versions/v0", { method: "DELETE" }))
          .status,
      ).toBe(400);
      expect(
        (await studio.app.request("/api/versions/v2", { method: "DELETE" }))
          .status,
      ).toBe(400);

      // Delete interior node v1 -> v2 reparents to v0
      const delV1 = await studio.app.request("/api/versions/v1", {
        method: "DELETE",
      });
      expect(delV1.status).toBe(200);
      const delJson = (await delV1.json()) as {
        state: {
          versions: { nodes: Array<{ id: string; parentId: string | null }> };
        };
      };
      expect(delJson.state.versions.nodes.find((n) => n.id === "v1")).toBeUndefined();
      expect(delJson.state.versions.nodes.find((n) => n.id === "v2")?.parentId).toBe(
        "v0",
      );

      // Checkout v0 and verify reset endpoint
      const co = await studio.app.request("/api/versions/v0/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      expect(co.status).toBe(200);
      const resetRes = await studio.app.request("/api/edl/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      expect(resetRes.status).toBe(200);
    } finally {
      studio.close();
    }
  });

  it("executes B-roll placement mutations and HyperFrames init/sync/file/check/render over HTTP", async () => {
    const tmp = await makeTempDir("shilp-studio-broll-hf-");
    const videoPath = path.join(tmp, "clip.mp4");
    generateSyntheticMp4(videoPath, 4);

    const ws = await ensureProjectWorkspace({ videoPath });
    await ensureVersionTree(ws.workspaceDir);
    await seedTranscriptAndEdl(ws.workspaceDir, 4000);

    // Put a generated PNG asset inside assets/generated/
    const paths = workspacePaths(ws.workspaceDir);
    await mkdir(paths.generatedAssetsDir, { recursive: true });
    const assetPng = path.join(paths.generatedAssetsDir, "card.png");
    const pngRes = spawnSync(
      "ffmpeg",
      ["-y", "-f", "lavfi", "-i", "color=c=0x38bdf8:s=320x180:d=1", "-frames:v", "1", assetPng],
      { encoding: "utf8" },
    );
    expect(pngRes.status).toBe(0);

    const studio = createShilpStudioApp({
      workspaceDir: ws.workspaceDir,
      port: 4173,
      watchFiles: false,
      deps: {
        hyperframesRunner: makeStubHyperframesRunner(videoPath),
      },
    });

    try {
      // Add B-roll placement
      const addRes = await studio.app.request("/api/broll/ops", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ops: [
            {
              type: "add_clip",
              assetPath: assetPng,
              startMs: 500,
              endMs: 2000,
              layout: "card",
            },
          ],
        }),
      });
      expect(addRes.status).toBe(200);

      // Overlapping placement is rejected with 400
      const overlapRes = await studio.app.request("/api/broll/ops", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ops: [
            {
              type: "add_clip",
              assetPath: assetPng,
              startMs: 1000,
              endMs: 2500,
              layout: "card",
            },
          ],
        }),
      });
      expect(overlapRes.status).toBe(400);

      // Update & remove B-roll clip
      const updRes = await studio.app.request("/api/broll/ops", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ops: [{ type: "update_clip", id: "b0001", endMs: 2200 }],
        }),
      });
      expect(updRes.status).toBe(200);

      const remRes = await studio.app.request("/api/broll/ops", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ops: [{ type: "remove_clip", id: "b0001" }],
        }),
      });
      expect(remRes.status).toBe(200);

      // HyperFrames init, sync, read/write, media/ write block, check, render
      const initRes = await studio.app.request("/api/hf/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "main", template: "overlay" }),
      });
      expect(initRes.status).toBe(200);

      const syncRes = await studio.app.request("/api/hf/main/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      expect(syncRes.status).toBe(200);

      const readRes = await studio.app.request("/api/hf/main/file?path=index.html");
      expect(readRes.status).toBe(200);
      const readData = (await readRes.json()) as { content: string };
      expect(readData.content).toContain('data-composition-id="root"');

      const writeRes = await studio.app.request("/api/hf/main/file", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: "notes.txt",
          content: "studio edit",
        }),
      });
      expect(writeRes.status).toBe(200);

      // Writing inside media/ is strictly blocked
      const badMediaWrite = await studio.app.request("/api/hf/main/file", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: "media/evil.txt",
          content: "nope",
        }),
      });
      expect(badMediaWrite.status).toBe(400);

      const checkRes = await studio.app.request("/api/hf/main/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "overlay" }),
      });
      expect(checkRes.status).toBe(200);
      const checkJson = (await checkRes.json()) as { result: { ok: boolean } };
      expect(checkJson.result.ok).toBe(true);

      const hfRenderRes = await studio.app.request("/api/hf/main/render", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "overlay", label: "hf-v1" }),
      });
      expect(hfRenderRes.status).toBe(200);
      const hfRenderJson = (await hfRenderRes.json()) as {
        state: { activeVersion: { id: string; kind: string } };
      };
      expect(hfRenderJson.state.activeVersion.id).toBe("v1");
      expect(hfRenderJson.state.activeVersion.kind).toBe("hyperframes");
    } finally {
      studio.close();
    }
  });

  it("streams AgentTraceEvents over SSE, aborts an in-flight run via /api/agent/stop, and leaves versions untouched when no render runs", async () => {
    const tmp = await makeTempDir("shilp-studio-agent-");
    const videoPath = path.join(tmp, "clip.mp4");
    generateSyntheticMp4(videoPath, 2);

    const ws = await ensureProjectWorkspace({ videoPath });
    await ensureVersionTree(ws.workspaceDir);

    let activeResolve: (() => void) | null = null;
    let notifyLongRunEntered: (() => void) | null = null;
    const longRunEntered = new Promise<void>((resolve) => {
      notifyLongRunEntered = resolve;
    });
    const fakeAdapter: AgentAdapter = {
      name: "codex",
      binary: "codex",
      isAvailable: () => true,
      runEdit: async (input: RunEditInput): Promise<RunEditResult> => {
        input.onTrace?.({
          timestamp: new Date().toISOString(),
          kind: "tool_start",
          summary: "inspecting workspace",
        });

        if (input.userPrompt.includes("LONG_RUN")) {
          return new Promise<RunEditResult>((resolve) => {
            activeResolve = () =>
              resolve({
                agent: "codex",
                model: "test-model",
                traces: [],
                exitCode: 0,
                finalMessage: "done",
                stdout: "",
                stderr: "",
              });
            notifyLongRunEntered?.();
            const resolveAborted = () =>
              resolve({
                agent: "codex",
                model: "test-model",
                traces: [],
                exitCode: 130,
                aborted: true,
                finalMessage: "Agent run stopped.",
                stdout: "",
                stderr: "",
              });
            if (input.signal?.aborted) {
              resolveAborted();
              return;
            }
            input.signal?.addEventListener("abort", resolveAborted, {
              once: true,
            });
          });
        }

        input.onTrace?.({
          timestamp: new Date().toISOString(),
          kind: "message",
          summary: "Inspected without rendering.",
        });
        return {
          agent: "codex",
          model: "test-model",
          traces: [],
          exitCode: 0,
          finalMessage: "Inspected without rendering.",
          stdout: "",
          stderr: "",
        };
      },
    };

    const studio = createShilpStudioApp({
      workspaceDir: ws.workspaceDir,
      port: 4173,
      watchFiles: false,
      deps: {
        getAgentAdapter: () => fakeAdapter,
      },
    });

    try {
      // Connect to SSE stream and collect events
      const sseAbort = new AbortController();
      const sseRes = await studio.app.request("/api/events", {
        signal: sseAbort.signal,
      });
      expect(sseRes.status).toBe(200);
      const reader = sseRes.body!.getReader();
      const decoder = new TextDecoder();
      const receivedChunks: string[] = [];
      const pumpPromise = (async () => {
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            receivedChunks.push(decoder.decode(value, { stream: true }));
          }
        } catch {
          // Aborted at end of test.
        }
      })();

      // Non-render chat turn streams trace and leaves versions at v0
      const chatRes = await studio.app.request("/api/agent/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: "Just inspect", agent: "codex" }),
      });
      expect(chatRes.status).toBe(200);
      const chatJson = (await chatRes.json()) as {
        message: { status: string; committedVersionIds: string[] };
        state: { versions: { headId: string; nodes: unknown[] } };
      };
      expect(chatJson.message.status).toBe("completed");
      expect(chatJson.message.committedVersionIds).toEqual([]);
      expect(chatJson.state.versions.headId).toBe("v0");
      expect(chatJson.state.versions.nodes).toHaveLength(1);

      // Start long-running chat, verify concurrent job gets 409, then stop via /api/agent/stop
      const longChatPromise = studio.app.request("/api/agent/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: "LONG_RUN", agent: "codex" }),
      });

      // Wait deterministically until the adapter enters LONG_RUN
      await longRunEntered;
      expect(studio.jobLock.getActive()?.kind).toBe("agent_chat");

      const busyRes = await studio.app.request("/api/faces", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      expect(busyRes.status).toBe(409);
      const busyJson = (await busyRes.json()) as { error: string };
      expect(busyJson.error).toBe(STUDIO_JOB_BUSY_ERROR);

      const stopRes = await studio.app.request("/api/agent/stop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      expect(stopRes.status).toBe(200);
      expect(((await stopRes.json()) as { stopped: boolean }).stopped).toBe(true);

      const longChatRes = await longChatPromise;
      expect(longChatRes.status).toBe(200);
      const longChatJson = (await longChatRes.json()) as {
        message: { status: string };
      };
      expect(longChatJson.message.status).toBe("stopped");
      expect(studio.jobLock.getActive()).toBeNull();
      expect(activeResolve).not.toBeNull();

      studio.close();
      sseAbort.abort();
      await pumpPromise;

      const sseText = receivedChunks.join("");
      expect(sseText).toContain("event: hello");
      expect(sseText).toContain("event: agent_trace");
      expect(sseText).toContain("inspecting workspace");
    } finally {
      studio.close();
    }
  });

  it("parses shilp studio CLI flags and verifies built client bundle exists", () => {
    const parsed = parseCliArgs([
      "studio",
      "video.mp4",
      "--workspace",
      "/tmp/custom.shilp",
      "--port",
      "4555",
      "--no-open",
      "--agent",
      "claude",
      "--model",
      "sonnet",
    ]);
    expect(parsed.command).toBe("studio");
    expect(parsed.positionals).toEqual(["video.mp4"]);
    expect(parsed.flags.workspace).toBe("/tmp/custom.shilp");
    expect(parsed.flags.port).toBe(4555);
    expect(parsed.flags.noOpen).toBe(true);
    expect(parsed.flags.agent).toBe("claude");
    expect(parsed.flags.model).toBe("sonnet");

    const here = path.dirname(fileURLToPath(import.meta.url));
    const clientIndex = path.resolve(here, "../dist/client/index.html");
    expect(existsSync(clientIndex)).toBe(true);
  });
});
