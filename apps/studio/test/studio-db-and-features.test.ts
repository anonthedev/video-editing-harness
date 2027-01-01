import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentAdapter, RunEditInput, RunEditResult } from "@shilp/agents";
import { workspacePaths } from "@shilp/core";
import {
  createShilpStudioApp,
  startShilpStudioServer,
  StudioDatabase,
  type StudioWorkspaceState,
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

function generateSyntheticMp4(outPath: string, durationSec = 2): void {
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

describe("Studio SQLite persistence, folder-first init, uploads, multi-turn resume, audio & B-roll", () => {
  it("persists threads, messages, traces, and media search index in SQLite and recovers crashed runs", async () => {
    const tmp = await makeTempDir("shilp-db-");
    const dbPath = path.join(tmp, "studio.db");

    const db1 = new StudioDatabase(dbPath);
    const t1 = db1.createThread({ title: "Cut pass", agent: "codex" });
    db1.upsertMessage(t1.id, {
      id: "m1",
      threadId: t1.id,
      role: "user",
      agent: "codex",
      text: "Remove filler words",
      status: "completed",
      timestamp: "2026-12-30T10:00:00.000Z",
      traces: [],
    });
    db1.upsertMessage(t1.id, {
      id: "m2",
      threadId: t1.id,
      role: "assistant",
      agent: "codex",
      text: "",
      status: "running", // Simulate crash mid-run
      timestamp: "2026-12-30T10:00:01.000Z",
      traces: [],
    });
    db1.appendTrace("m2", {
      timestamp: "2026-12-30T10:00:02.000Z",
      kind: "tool_start",
      summary: "tool -> shilp.get_transcript({})",
    });
    db1.syncMediaIndex([
      {
        category: "uploads",
        fileName: "chess-demo.mp4",
        relativePath: "assets/uploads/chess-demo.mp4",
        absolutePath: path.join(tmp, "assets/uploads/chess-demo.mp4"),
        kind: "video",
        sizeBytes: 2048,
        tags: ["chess", "gameplay"],
        url: "/api/media/assets/uploads/chess-demo.mp4",
      },
    ]);
    db1.close();

    // Reopen SQLite DB from disk
    const db2 = new StudioDatabase(dbPath);
    const threads = db2.listThreads();
    expect(threads).toHaveLength(1);
    expect(threads[0]!.title).toBe("Cut pass");
    expect(threads[0]!.messageCount).toBe(2);

    const msgs = db2.listMessages(t1.id);
    expect(msgs).toHaveLength(2);
    // Crashed running message recovered cleanly to stopped!
    expect(msgs[1]!.status).toBe("stopped");
    expect(msgs[1]!.traces).toHaveLength(1);
    expect(msgs[1]!.traces[0]!.summary).toContain("get_transcript");

    // Search SQLite media index
    expect(db2.searchMedia("chess")).toHaveLength(1);
    expect(db2.searchMedia("chess", "stock")).toHaveLength(0);
    expect(db2.searchMedia("gameplay", "uploads")).toHaveLength(1);
    db2.close();
  });

  it("launches Studio on a brand-new folder, uploads videos, runs multi-turn session resume, audio enhance, and assembly", async () => {
    const tmp = await makeTempDir("shilp-studio-pillars-");
    const newFolder = path.join(tmp, "fresh-launch-video");
    const clip1Path = path.join(tmp, "intro.mp4");
    const clip2Path = path.join(tmp, "body.mp4");
    generateSyntheticMp4(clip1Path, 1.5);
    generateSyntheticMp4(clip2Path, 1.5);

    const seenInputs: RunEditInput[] = [];
    let callCount = 0;
    const stubAdapter: AgentAdapter = {
      name: "codex",
      binary: "codex",
      displayName: "Codex",
      transport: "cli",
      isAvailable: () => true,
      runEdit: async (input: RunEditInput): Promise<RunEditResult> => {
        seenInputs.push(input);
        callCount++;
        input.onTrace?.({
          timestamp: new Date().toISOString(),
          kind: "reasoning",
          summary: `reasoning: planning turn ${callCount}`,
        });
        return {
          agent: "codex",
          model: input.model ?? "gpt-5",
          threadId: "native-sess-99",
          traces: [],
          exitCode: 0,
          finalMessage: `Turn ${callCount} complete.`,
          stdout: "",
          stderr: "",
        };
      },
    };

    // 1. Start Studio directly on a non-existent folder name (folder-first init!)
    const running = await startShilpStudioServer({
      targetPath: newFolder,
      port: 0,
      openBrowser: false,
      defaultAgent: "codex",
      deps: {
        getAgentAdapter: () => stubAdapter,
        listSupportedAgents: () => ["codex"],
        searchStockBroll: async ({ query, kind }) => ({
          provider: "pixabay",
          query,
          kind: kind ?? "video",
          results: [
            {
              provider: "pixabay",
              id: "px-1",
              kind: kind ?? "video",
              tags: ["coding", "laptop"],
              width: 1080,
              height: 1920,
              durationSec: 6,
              previewUrl: "https://example.test/p.jpg",
              downloadUrl: "https://example.test/d.mp4",
            },
          ],
        }),
      },
    });

    try {
      expect(existsSync(newFolder)).toBe(true);
      expect(existsSync(workspacePaths(newFolder).studioDb)).toBe(true);

      // Initial state is empty project
      const initialState = (await (
        await fetch(`${running.url}/api/state`)
      ).json()) as StudioWorkspaceState;
      expect(initialState.isEmpty).toBe(true);
      expect(initialState.manifest).toBeNull();
      expect(initialState.activeVersion).toBeNull();
      expect(initialState.threads.length).toBeGreaterThanOrEqual(1);

      // 2. Upload first video via multipart FormData -> auto-bootstraps v0!
      const form1 = new FormData();
      form1.append("target", "source");
      form1.append(
        "files",
        new Blob([await readFile(clip1Path)], { type: "video/mp4" }),
        "intro.mp4",
      );
      const up1Res = await fetch(`${running.url}/api/media/upload`, {
        method: "POST",
        body: form1,
      });
      expect(up1Res.status).toBe(200);
      const up1Json = (await up1Res.json()) as {
        uploaded: Array<{ fileName: string; relativePath: string }>;
        state: StudioWorkspaceState;
      };
      expect(up1Json.uploaded).toHaveLength(1);
      expect(up1Json.state.isEmpty).toBe(false);
      expect(up1Json.state.activeVersion?.id).toBe("v0");
      expect(up1Json.state.sources.clips).toHaveLength(1);

      // Upload second video clip
      const form2 = new FormData();
      form2.append("target", "source");
      form2.append(
        "files",
        new Blob([await readFile(clip2Path)], { type: "video/mp4" }),
        "body.mp4",
      );
      const up2Res = await fetch(`${running.url}/api/media/upload`, {
        method: "POST",
        body: form2,
      });
      expect(up2Res.status).toBe(200);

      // 3. Assemble both clips into unified timeline
      const asmRes = await fetch(`${running.url}/api/sources/assemble`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(asmRes.status).toBe(200);
      const asmJson = (await asmRes.json()) as {
        result: { clipIds: string[]; durationMs: number };
        state: StudioWorkspaceState;
      };
      expect(asmJson.result.clipIds).toEqual(["c001", "c002"]);
      expect(asmJson.result.durationMs).toBeGreaterThanOrEqual(2700);

      // 4. Enhance voice audio (explicit local provider so unit tests stay offline)
      const audioRes = await fetch(`${running.url}/api/audio/enhance`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: "local", preset: "isolate_voice" }),
      });
      expect(audioRes.status).toBe(200);
      const audioJson = (await audioRes.json()) as {
        result: { versionId: string };
        state: StudioWorkspaceState;
      };
      expect(audioJson.result.versionId).toBe("v1");
      expect(audioJson.state.activeVersion?.kind).toBe("audio");

      // 5. Search local SQLite media assets & stock B-roll route
      const searchLocal = (await (
        await fetch(`${running.url}/api/media/assets?q=intro`)
      ).json()) as { assets: Array<{ fileName: string }> };
      expect(searchLocal.assets.some((a) => a.fileName === "intro.mp4")).toBe(true);

      const searchStock = (await (
        await fetch(`${running.url}/api/broll/search`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: "coding laptop" }),
        })
      ).json()) as { result: { results: Array<{ id: string }> } };
      expect(searchStock.result.results[0]?.id).toBe("px-1");

      // 6. Multi-turn Agent Chat persisted in SQLite with session resume + attachments
      const activeThreadId = initialState.activeThreadId;
      const turn1Res = await fetch(`${running.url}/api/agent/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: "Clean up this video",
          agent: "codex",
          threadId: activeThreadId,
          attachments: [up1Json.uploaded[0]!.relativePath],
        }),
      });
      expect(turn1Res.status).toBe(200);
      expect(seenInputs[0]?.resumeSessionId).toBeUndefined();
      expect(seenInputs[0]?.attachedFiles).toHaveLength(1);

      const turn2Res = await fetch(`${running.url}/api/agent/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: "Now make the captions bolder",
          agent: "codex",
          threadId: activeThreadId,
        }),
      });
      expect(turn2Res.status).toBe(200);
      // Turn 2 automatically resumes native session AND includes Turn 1 conversationHistory!
      expect(seenInputs[1]?.resumeSessionId).toBe("native-sess-99");
      expect(seenInputs[1]?.conversationHistory?.length).toBe(2);
      expect(seenInputs[1]?.conversationHistory?.[0]?.text).toBe(
        "Clean up this video",
      );

      // 7. Create & delete additional chat thread while preserving active thread via X-Shilp-Thread-Id
      const newThrRes = await fetch(`${running.url}/api/chat/threads`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Shilp-Thread-Id": activeThreadId,
        },
        body: JSON.stringify({ title: "Alt cut", agent: "codex" }),
      });
      expect(newThrRes.status).toBe(200);
      const newThrJson = (await newThrRes.json()) as {
        thread: { id: string };
        state: StudioWorkspaceState;
      };
      expect(newThrJson.state.activeThreadId).toBe(newThrJson.thread.id);
      expect(newThrJson.state.chatMessages).toEqual([]);

      // Workspace mutations keep the caller's selected older thread instead of jumping to threads[0]
      const scanRes = await fetch(`${running.url}/api/sources/scan`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Shilp-Thread-Id": activeThreadId,
        },
        body: JSON.stringify({}),
      });
      expect(scanRes.status).toBe(200);
      const scanJson = (await scanRes.json()) as { state: StudioWorkspaceState };
      expect(scanJson.state.activeThreadId).toBe(activeThreadId);
      expect(scanJson.state.chatMessages.length).toBeGreaterThan(0);

      // Deleting a non-active thread keeps the caller on their active thread
      const thirdThrRes = await fetch(`${running.url}/api/chat/threads`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Scratch thread", agent: "codex" }),
      });
      expect(thirdThrRes.status).toBe(200);
      const thirdThrJson = (await thirdThrRes.json()) as {
        thread: { id: string };
      };
      const delNonActiveRes = await fetch(
        `${running.url}/api/chat/threads/${encodeURIComponent(thirdThrJson.thread.id)}`,
        {
          method: "DELETE",
          headers: { "X-Shilp-Thread-Id": activeThreadId },
        },
      );
      expect(delNonActiveRes.status).toBe(200);
      const delNonActiveJson = (await delNonActiveRes.json()) as {
        state: StudioWorkspaceState;
      };
      expect(delNonActiveJson.state.activeThreadId).toBe(activeThreadId);

      const delRes = await fetch(
        `${running.url}/api/chat/threads/${encodeURIComponent(newThrJson.thread.id)}`,
        { method: "DELETE" },
      );
      expect(delRes.status).toBe(200);
    } finally {
      await running.close();
    }

    // 8. Restart a brand-new Studio instance on the same folder -> SQLite history survives!
    const reopened = createShilpStudioApp({
      workspaceDir: newFolder,
      port: 4173,
      watchFiles: false,
      defaultAgent: "codex",
      deps: {
        getAgentAdapter: () => stubAdapter,
        listSupportedAgents: () => ["codex"],
      },
    });
    try {
      const stateAfterRestart = (await (
        await reopened.app.request("/api/state")
      ).json()) as StudioWorkspaceState;
      expect(stateAfterRestart.chatMessages).toHaveLength(4);
      expect(stateAfterRestart.chatMessages[0]?.text).toBe("Clean up this video");
      expect(stateAfterRestart.chatMessages[1]?.traces.length).toBeGreaterThan(0);
      expect(stateAfterRestart.threads[0]?.agentSessionId).toBe("native-sess-99");
    } finally {
      reopened.close();
    }
  }, 30_000);
});
