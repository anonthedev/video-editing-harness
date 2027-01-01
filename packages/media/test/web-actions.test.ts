import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebCaptureActionsSchema } from "@shilp/core";
import { captureWebBroll, readWebCapturePreview, runProcess } from "../src/index.js";

// Three colors let us verify the encoded video shows partial text as well as
// the empty field and completed username, without depending on fonts or OCR.
const server = createServer((req, res) => {
  res.setHeader("Content-Type", "text/html");
  if (req.url === "/lookup") {
    res.end(`<!doctype html><body style="margin:0;background:red">
      <form onsubmit="event.preventDefault(); this.hidden=true; setTimeout(() => {
        document.querySelector('button#open').hidden=false;
      }, 250)">
        <input id="username" required>
        <button type="submit">Search</button>
      </form>
      <button hidden id="open" style="width:120px;height:80px"
        onclick="this.hidden=true;document.body.style.background='lime';document.querySelector('button#next').hidden=false">
        Open profile
      </button>
      <button hidden id="next">Play again</button>
    </body>`);
    return;
  }
  res.end(`<!doctype html>
    <body style="background:red;height:1500px">
      <label>Username<input name="demo" value="old"
        oninput="document.body.style.background=this.value === 'rook' ? 'lime' : this.value ? 'blue' : 'red'"></label>
      <input type="password" id="private">
      <button onclick="this.innerText='Clicked'">Test</button>
      <select id="pieces" onchange="document.querySelector('button').innerText+=this.value">
        <option>Pawn</option><option>King</option>
      </select>
    </body>`);
});

let workspaceDir: string;
let url: string;

beforeAll(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "shilp-actions-"));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});

afterAll(async () => {
  server.close();
  await rm(workspaceDir, { recursive: true, force: true });
});

describe("interactive webpage capture", () => {
  it("discovers controls and records real keystrokes at clip-relative times", async () => {
    const options = { workspaceDir, url, width: 320, height: 240 };
    const preview = await captureWebBroll({ ...options, mode: "image" });
    expect(preview.controls?.map((c) => c.label)).toContain("Username");
    expect(JSON.stringify(preview.controls)).not.toMatch(/private|old/);
    const selector = preview.controls!.find((c) => c.label === "Username")!.selector;

    const recording = await captureWebBroll({
      ...options,
      durationSec: 3,
      actions: [
        { type: "click", selector, atMs: 100 },
        { type: "type", selector, text: "rook", atMs: 500, delayMs: 160 },
        { type: "hover", selector: "button", atMs: 2200 },
      ],
    });
    expect(recording.durationMs).toBeCloseTo(3000, -1);
    expect(recording.actionTimings?.[1]?.startMs).toBeGreaterThanOrEqual(490);
    const { stdout } = await runProcess("ffmpeg", [
      "-v", "error", "-i", recording.filePath,
      "-vf", "crop=32:32:230:170,scale=1:1",
      "-pix_fmt", "rgb24", "-f", "rawvideo", "-",
    ]);
    const colors = Array.from({ length: stdout.length / 3 }, (_, frame) => {
      const pixel = stdout.subarray(frame * 3, frame * 3 + 3);
      return pixel.indexOf(Math.max(...pixel));
    });
    expect(colors[0]).toBe(0);
    expect(colors.slice(0, 12)).not.toContain(2);
    expect(colors.filter((channel) => channel === 2).length).toBeGreaterThan(4);
    expect(colors.at(-1)).toBe(1);
  });

  it("captures the resulting app state and keeps automatic scroll available", async () => {
    const options = { workspaceDir, url, width: 320, height: 240 };
    const preview = await captureWebBroll({
      ...options,
      mode: "image",
      actions: [
        { type: "press", selector: "button", key: "Enter" },
        { type: "select", selector: "#pieces", label: "King" },
        { type: "scroll", scrollPx: 100, durationMs: 120 },
      ],
    });
    expect(preview.controls?.map((c) => c.label)).toContain("ClickedKing");
    const scroll = await captureWebBroll({ ...options, durationSec: 0.5 });
    expect(scroll.durationMs).toBe(500);
    expect(scroll.actionTimings).toBeUndefined();
  });

  it("waits for an async form result, interacts with it, and returns the outcome in the video", async () => {
    const recording = await captureWebBroll({
      workspaceDir, url: url + "lookup", width: 320, height: 240, durationSec: 3,
      actions: [
        { type: "type", selector: "#username", text: "rook", delayMs: 30 },
        { type: "click", selector: "form button" },
        { type: "waitFor", text: "Open profile", holdMs: 150 },
        { type: "clickAt", x: 50, y: 30 },
        { type: "waitFor", selector: "#next", text: "Play again", holdMs: 500 },
      ],
    });
    const timings = recording.actionTimings!;
    expect(timings[2]!.endMs - timings[2]!.startMs).toBeGreaterThanOrEqual(150);
    expect(timings[4]!.readyMs).toBeGreaterThanOrEqual(timings[4]!.startMs);
    expect(timings[4]!.endMs - timings[4]!.readyMs!).toBeGreaterThanOrEqual(490);
    expect(recording.controls?.map((c) => c.label)).toEqual(["Play again"]);
    const preview = await readWebCapturePreview(recording);
    expect(preview.toString("ascii", 1, 4)).toBe("PNG");
    const { stdout } = await runProcess("ffmpeg", [
      "-v", "error", "-sseof", "-0.45", "-i", recording.filePath,
      "-vf", "crop=32:32:230:170,scale=1:1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-",
    ]);
    expect(stdout.length).toBeGreaterThan(30);
    for (let i = 1; i < stdout.length; i += 3) expect(stdout[i]).toBeGreaterThan(240);
  });

  it("reports missing outcomes and refuses a result hold that cannot fit", async () => {
    const options = { workspaceDir, url, width: 320, height: 240, durationSec: 0.8 };
    expect(WebCaptureActionsSchema.safeParse([{ type: "waitFor" }]).success).toBe(false);
    await expect(captureWebBroll({
      ...options, actions: [{ type: "waitFor", text: "Missing", holdMs: 200 }],
    })).rejects.toThrow(/Web action 1 .*waitFor/);
    await expect(captureWebBroll({
      ...options, actions: [{ type: "waitFor", selector: "button", holdMs: 1000 }],
    })).rejects.toThrow(/cannot fit/);
    await expect(captureWebBroll({
      ...options, actions: [{ type: "clickAt", x: 321, y: 20 }],
    })).rejects.toThrow(/outside the CSS viewport/);
  });

  it("rejects unsupported commands, passwords, missing controls and impossible timelines", async () => {
    expect(WebCaptureActionsSchema.safeParse([{ type: "evaluate", script: "42" }]).success).toBe(false);
    const options = { workspaceDir, url, width: 320, height: 240, durationSec: 0.5 };
    await expect(captureWebBroll({
      ...options, actions: [{ type: "type", selector: "#private", text: "demo" }],
    })).rejects.toThrow(/Web action 1.*text field/);
    await expect(captureWebBroll({
      ...options, actions: [{ type: "click", selector: "#missing" }],
    })).rejects.toThrow(/Web action 1.*selector/);
    await expect(captureWebBroll({
      ...options, actions: [{ type: "type", selector: "input", text: "rook", atMs: 400 }],
    })).rejects.toThrow(/cannot fit/);
    await expect(captureWebBroll({
      ...options, scrollPx: 10, actions: [{ type: "click", selector: "button" }],
    })).rejects.toThrow(/scroll action/);
  });
});
