import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  startShilpStudioServer,
  type StudioDoctorReport,
  type StudioExportsOverview,
  type StudioLauncherState,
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

function generateClip(outPath: string, durationSec = 1.5): void {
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
    throw new Error(`ffmpeg synthetic clip failed: ${res.stderr}`);
  }
}

describe("Features 8–10: Project Launcher (zero-arg Studio), Export Kit HTTP API, and Doctor endpoint", () => {
  it("boots Studio in zero-arg Project Launcher mode, creates & switches projects live, exports MP4+thumbnail, and serves /api/doctor", async () => {
    const tmp = await makeTempDir("shilp-launcher-");
    const projectsRoot = path.join(tmp, "projects");
    const shilpHome = path.join(tmp, "shilp-home");
    const sampleClip = path.join(tmp, "launch-demo.mp4");
    generateClip(sampleClip, 1.5);

    const prevShilpHome = process.env.SHILP_HOME;
    process.env.SHILP_HOME = shilpHome;

    const srv = await startShilpStudioServer({
      defaultParentDir: projectsRoot,
      port: 0,
      openBrowser: false,
    });

    try {
      // 1. Starts in Launcher mode with no active workspace
      expect(srv.workspaceDir).toBeNull();
      const launcherInitial = (await (
        await fetch(`${srv.url}/api/launcher/projects`)
      ).json()) as StudioLauncherState;
      expect(launcherInitial.activeWorkspaceDir).toBeNull();

      const stateBeforeOpen = await fetch(`${srv.url}/api/state`);
      expect(stateBeforeOpen.status).toBe(404);

      // 2. Doctor endpoint works directly from Launcher mode
      const doctorRes = await fetch(`${srv.url}/api/doctor`);
      expect(doctorRes.status).toBe(200);
      const doctor = (await doctorRes.json()) as StudioDoctorReport;
      expect(doctor.checks.some((c) => c.id === "ffmpeg" && c.status === "ok")).toBe(
        true,
      );

      // 3. Create an empty folder-first project from Launcher -> live switches into it
      const createRes = await fetch(`${srv.url}/api/launcher/create`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "my-empty-reel" }),
      });
      expect(createRes.status).toBe(200);
      const created = (await createRes.json()) as {
        workspaceDir: string;
        state: StudioWorkspaceState;
      };
      expect(created.state.isEmpty).toBe(true);
      expect(srv.workspaceDir).toBe(created.workspaceDir);

      // 4. Upload video(s) directly via /api/launcher/upload-new -> creates & switches into populated project
      const form = new FormData();
      form.append("name", "uploaded-reel");
      form.append(
        "files",
        new Blob([await readFile(sampleClip)], { type: "video/mp4" }),
        "launch-demo.mp4",
      );
      const uploadNewRes = await fetch(`${srv.url}/api/launcher/upload-new`, {
        method: "POST",
        body: form,
      });
      expect(uploadNewRes.status).toBe(200);
      const uploadedProj = (await uploadNewRes.json()) as {
        workspaceDir: string;
        state: StudioWorkspaceState;
      };
      expect(uploadedProj.state.isEmpty).toBe(false);
      expect(uploadedProj.state.activeVersion?.id).toBe("v0");

      // 5. Export Kit API: overview, thumbnail extraction, video export, and download
      const overviewRes = await fetch(`${srv.url}/api/exports`);
      expect(overviewRes.status).toBe(200);
      const overview = (await overviewRes.json()) as StudioExportsOverview;
      expect(overview.preferredEncoder.available).toBe(true);

      const thumbRes = await fetch(`${srv.url}/api/export/thumbnail`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "v0", timeMs: 400 }),
      });
      expect(thumbRes.status).toBe(200);
      const thumbJson = (await thumbRes.json()) as { thumbnailUrl: string };
      const thumbDl = await fetch(`${srv.url}${thumbJson.thumbnailUrl}`);
      expect(thumbDl.status).toBe(200);
      expect(thumbDl.headers.get("content-type")).toContain("image/png");

      const expRes = await fetch(`${srv.url}/api/export/video`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          versionId: "v0",
          preset: "source",
          quality: "high",
        }),
      });
      expect(expRes.status).toBe(200);
      const expJson = (await expRes.json()) as {
        exports: Array<{ fileName: string; downloadUrl: string; kind: string }>;
      };
      const mp4Item = expJson.exports.find((e) => e.kind === "video");
      expect(mp4Item).toBeDefined();
      const dlRes = await fetch(`${srv.url}${mp4Item!.downloadUrl}`);
      expect(dlRes.status).toBe(200);
      expect(dlRes.headers.get("content-disposition")).toContain("attachment");

      // 6. Close project -> returns cleanly to Project Launcher with both recent projects listed
      const closeRes = await fetch(`${srv.url}/api/launcher/close`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      expect(closeRes.status).toBe(200);
      expect(srv.workspaceDir).toBeNull();

      const launcherAfter = (await (
        await fetch(`${srv.url}/api/launcher/projects`)
      ).json()) as StudioLauncherState;
      expect(launcherAfter.projects.length).toBeGreaterThanOrEqual(2);
    } finally {
      await srv.close();
      if (prevShilpHome === undefined) {
        delete process.env.SHILP_HOME;
      } else {
        process.env.SHILP_HOME = prevShilpHome;
      }
    }
  }, 30_000);
});
