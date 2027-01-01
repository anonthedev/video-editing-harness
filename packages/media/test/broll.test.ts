import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, stat, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  captureWebBroll,
  downloadStockBroll,
  ensureProjectWorkspace,
  FFMPEG_PROTECTED_PATH_ERROR,
  GENERATED_DIR_BOUNDARY_ERROR,
  MISSING_PIXABAY_KEY_ERROR,
  MISSING_STOCK_KEY_ERROR,
  mutateBrollPlan,
  ONLY_HTTP_URL_ERROR,
  probeVideoMetadata,
  renderBroll,
  renderHtmlAsset,
  runProcess,
  searchStockBroll,
} from "../src/index.js";

const tempDirs: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

async function createSampleMp4(
  outPath: string,
  durationSec: number,
  size: string,
  freqHz = 440,
): Promise<void> {
  await runProcess("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    `testsrc2=duration=${durationSec}:size=${size}:rate=25`,
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=${freqHz}:duration=${durationSec}:sample_rate=48000`,
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    outPath,
  ]);
}

describe("B-roll stock search, Playwright HTML rendering, guardrails, and compositing", () => {
  it("normalizes Pixabay & Pexels search results, auto-selects provider, fails on missing keys, and blocks non-http URLs", async () => {
    const origPixabay = process.env.PIXABAY_API_KEY;
    const origPexels = process.env.PEXELS_API_KEY;
    const emptyDir = await mkdtemp(path.join(os.tmpdir(), "shilp-env-"));
    tempDirs.push(emptyDir);

    try {
      delete process.env.PIXABAY_API_KEY;
      delete process.env.PEXELS_API_KEY;

      await expect(
        searchStockBroll({
          query: "coding",
          provider: "pixabay",
          searchDirs: [emptyDir],
        }),
      ).rejects.toThrow(MISSING_PIXABAY_KEY_ERROR);

      await expect(
        searchStockBroll({
          query: "coding",
          provider: "auto",
          searchDirs: [emptyDir],
        }),
      ).rejects.toThrow(MISSING_STOCK_KEY_ERROR);

      // Pixabay mocked video search
      process.env.PIXABAY_API_KEY = "test-pix-key";
      const pixabayRes = await searchStockBroll({
        query: "coffee",
        provider: "auto",
        kind: "video",
        searchDirs: [emptyDir],
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              hits: [
                {
                  id: 101,
                  tags: "coffee, cafe",
                  duration: 12,
                  pageURL: "https://pixabay.com/videos/101/",
                  videos: {
                    large: {
                      url: "https://cdn.pixabay.com/video/101.mp4",
                      width: 1920,
                      height: 1080,
                    },
                  },
                },
              ],
            }),
            { status: 200 },
          )) as typeof fetch,
      });
      expect(pixabayRes.provider).toBe("pixabay");
      expect(pixabayRes.results).toHaveLength(1);
      expect(pixabayRes.results[0]!.downloadUrl).toBe(
        "https://cdn.pixabay.com/video/101.mp4",
      );

      // Pexels mocked image search
      process.env.PEXELS_API_KEY = "test-pex-key";
      const pexelsRes = await searchStockBroll({
        query: "desk",
        provider: "pexels",
        kind: "image",
        searchDirs: [emptyDir],
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              photos: [
                {
                  id: 202,
                  alt: "Clean desk",
                  width: 1600,
                  height: 2400,
                  src: {
                    large2x: "https://images.pexels.com/photos/202.jpeg",
                    medium: "https://images.pexels.com/photos/202-m.jpeg",
                  },
                },
              ],
            }),
            { status: 200 },
          )) as typeof fetch,
      });
      expect(pexelsRes.provider).toBe("pexels");
      expect(pexelsRes.results[0]!.id).toBe("202");
      expect(pexelsRes.results[0]!.downloadUrl).toBe(
        "https://images.pexels.com/photos/202.jpeg",
      );

      // Non-http(s) URLs rejected
      await expect(
        downloadStockBroll({
          workspaceDir: emptyDir,
          url: "file:///etc/passwd",
        }),
      ).rejects.toThrow(ONLY_HTTP_URL_ERROR);

      await expect(
        captureWebBroll({
          workspaceDir: emptyDir,
          url: "file:///etc/passwd",
        }),
      ).rejects.toThrow(ONLY_HTTP_URL_ERROR);
    } finally {
      if (origPixabay === undefined) delete process.env.PIXABAY_API_KEY;
      else process.env.PIXABAY_API_KEY = origPixabay;
      if (origPexels === undefined) delete process.env.PEXELS_API_KEY;
      else process.env.PEXELS_API_KEY = origPexels;
    }
  });

  it("filters and ranks Pixabay variants for the workspace before applying the result limit", async () => {
    vi.stubEnv("PIXABAY_API_KEY", "test");
    const dir = await mkdtemp(path.join(os.tmpdir(), "shilp-stock-"));
    tempDirs.push(dir);
    const videoPath = path.join(dir, "main.mp4");
    await createSampleMp4(videoPath, 0.4, "478x850");
    const { workspaceDir } = await ensureProjectWorkspace({ videoPath });
    const wide = { width: 1920, height: 1080, url: "wide" };
    const hits = [
      { videos: { large: wide } },
      { videos: { large: { url: "unknown" } } },
      { videos: { large: { width: 1080, height: 1350, url: "4:5" } } },
      { videos: { large: { width: 1080, height: 1080, url: "square" } } },
      { videos: { large: { width: 720, height: 1301, url: "near" } } },
      { videos: { large: wide, medium: { width: 720, height: 1280, url: "portrait" } } },
    ];
    const result = await searchStockBroll({
      query: "chess",
      workspaceDir,
      limit: 2,
      fetchImpl: async (url) => {
        expect(Number(new URL(String(url)).searchParams.get("per_page"))).toBeGreaterThan(2);
        return Response.json({ hits });
      },
    });
    expect(result.results.map((r) => r.downloadUrl)).toEqual(["portrait", "near"]);

    const reframed = await searchStockBroll({
      query: "chess",
      workspaceDir,
      aspect: "16:9",
      limit: 1,
      fetchImpl: async () => Response.json({ hits }),
    });
    expect(reframed.results.map((r) => r.downloadUrl)).toEqual(["wide"]);
  });

  it("checks Pexels download dimensions even when provider orientation metadata differs", async () => {
    vi.stubEnv("PEXELS_API_KEY", "test");
    const wide = { width: 1920, height: 1080, link: "wide" };
    const portrait = { width: 720, height: 1280, link: "portrait" };
    const result = await searchStockBroll({
      query: "chess",
      provider: "pexels",
      aspect: "9:16",
      fetchImpl: async (url) => {
        expect(new URL(String(url)).searchParams.get("orientation")).toBe("portrait");
        return Response.json({ videos: [
          { ...portrait, video_files: [wide] },
          { video_files: [wide, portrait] },
        ] });
      },
    });
    expect(result.results.map((r) => r.downloadUrl)).toEqual(["portrait"]);
  });

  it.each(["pexels", "pixabay"] as const)("matches %s photos to the layout and never fills gaps with poor matches", async (provider) => {
    vi.stubEnv("PEXELS_API_KEY", "test");
    vi.stubEnv("PIXABAY_API_KEY", "test");
    const options = {
      provider, query: "chess", kind: "image" as const, aspect: "9:16",
      fetchImpl: async () => Response.json({
        photos: [{ width: 900, height: 800, src: { original: "photo" } }],
        hits: [{ imageWidth: 900, imageHeight: 800, largeImageURL: "photo" }],
      }),
    };
    expect((await searchStockBroll(options)).results).toHaveLength(0);
    expect((await searchStockBroll({ ...options, layout: "split" })).results).toHaveLength(1);
    expect((await searchStockBroll({ ...options, layout: "card" })).results).toHaveLength(1);
    expect((await searchStockBroll({
      ...options, aspect: undefined, orientation: "vertical",
    })).results).toHaveLength(0);
  });

  it("accepts up to 5% aspect crop on either axis and rejects invalid targets", async () => {
    vi.stubEnv("PEXELS_API_KEY", "test");
    const options = {
      query: "chess",
      provider: "pexels" as const,
      kind: "image" as const,
      fetchImpl: async () => Response.json({
        photos: [[1000, 950], [950, 1000], [949, 1000], [1000, 949], [0, 0]].map(
          ([width, height], id) => ({ id, width, height, src: { original: "photo" } }),
        ),
      }),
    };
    const result = await searchStockBroll({ ...options, aspect: "1:1" });
    expect(result.results.map((r) => r.id)).toEqual(["0", "1"]);
    await expect(searchStockBroll({ ...options, aspect: "0:16" })).rejects.toThrow(/positive/);
    await expect(searchStockBroll({ ...options, aspect: "source" })).rejects.toThrow(/workspace/);
  });

  it("rejects a stale wide stock cutaway on portrait input but allows a card or a reframed input", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "shilp-stock-render-"));
    tempDirs.push(dir);
    const videoPath = path.join(dir, "main.mp4");
    await createSampleMp4(videoPath, 1, "180x320");
    const { workspaceDir } = await ensureProjectWorkspace({ videoPath });
    const assetPath = path.join(workspaceDir, "assets", "stock", "wide.mp4");
    await mkdir(path.dirname(assetPath), { recursive: true });
    await createSampleMp4(assetPath, 1, "320x180");
    await mutateBrollPlan({
      workspaceDir,
      ops: [{ type: "add_clip", assetPath, startMs: 0, endMs: 800 }],
    });
    await expect(renderBroll({ workspaceDir })).rejects.toThrow(/b0001 .*68%.*card/);
    expect(existsSync(path.join(workspaceDir, "output", "broll.mp4"))).toBe(false);
    const wide = await renderBroll({
      workspaceDir,
      inputVideoPath: assetPath,
      commit: false,
    });
    expect(wide.width).toBe(320);
    await mutateBrollPlan({
      workspaceDir,
      ops: [{ type: "update_clip", id: "b0001", layout: "card" }],
    });
    expect((await renderBroll({ workspaceDir })).width).toBe(180);
  });

  it("enforces assets/generated/ boundary and renders offline SVG/HTML to PNG and MP4 via Playwright", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "shilp-html-"));
    tempDirs.push(dir);
    const workspaceDir = path.join(dir, "clip.shilp");

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="540" height="360" viewBox="0 0 540 360">
      <rect width="540" height="360" rx="24" fill="#111827"/>
      <text x="270" y="190" fill="#38bdf8" font-size="42" font-family="sans-serif" text-anchor="middle">99.9% Local</text>
    </svg>`;

    // Reject traversal, absolute path, and symlink escape
    await expect(
      renderHtmlAsset({
        workspaceDir,
        html: svg,
        fileName: "../escape.png",
      }),
    ).rejects.toThrow(GENERATED_DIR_BOUNDARY_ERROR);

    await expect(
      renderHtmlAsset({
        workspaceDir,
        html: svg,
        fileName: path.join(dir, "abs.png"),
      }),
    ).rejects.toThrow(GENERATED_DIR_BOUNDARY_ERROR);

    const genDir = path.join(workspaceDir, "assets", "generated");
    await mkdir(genDir, { recursive: true });
    await symlink(dir, path.join(genDir, "link-out"));
    await expect(
      renderHtmlAsset({
        workspaceDir,
        html: svg,
        fileName: "link-out/pwn.png",
      }),
    ).rejects.toThrow(GENERATED_DIR_BOUNDARY_ERROR);

    // Render SVG to PNG offline (external image request inside HTML should be aborted cleanly)
    const htmlWithExternal = `<div style="padding:32px;background:#0f172a;color:#f8fafc;width:100%;height:100%">
      <h1>Offline Card</h1>
      <img src="https://example.invalid/blocked.png" />
      ${svg}
    </div>`;
    const pngRes = await renderHtmlAsset({
      workspaceDir,
      html: htmlWithExternal,
      fileName: "card.png",
      mode: "image",
      width: 540,
      height: 360,
    });
    expect(pngRes.filePath).toBe(path.join(genDir, "card.png"));
    expect(existsSync(pngRes.filePath)).toBe(true);
    expect(pngRes.width).toBe(1080); // 2x retina DPR
    expect(pngRes.height).toBe(720);
    expect((await stat(pngRes.filePath)).size).toBeGreaterThan(1000);

    // Render animated HTML to MP4 via Playwright
    const mp4Res = await renderHtmlAsset({
      workspaceDir,
      html: `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;background:#1e293b;color:#22c55e;font-size:48px;">Animated</div>`,
      fileName: "anim.mp4",
      mode: "video",
      durationSec: 1.2,
      width: 320,
      height: 240,
    });
    expect(mp4Res.filePath).toBe(path.join(genDir, "anim.mp4"));
    expect(mp4Res.width).toBe(320);
    expect(mp4Res.height).toBe(240);
    expect(mp4Res.durationMs).toBeGreaterThan(500);
  }, 30000);

  it("composites multiple B-roll clips (cutaway video + Ken Burns card + split video) in one pass and protects source footage", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "shilp-broll-e2e-"));
    tempDirs.push(dir);

    const mainVideo = path.join(dir, "main.mp4");
    const brollVideoA = path.join(dir, "stock-a.mp4");
    const brollVideoB = path.join(dir, "stock-b.mp4");

    await createSampleMp4(mainVideo, 6, "360x640", 440);
    await createSampleMp4(brollVideoA, 1, "640x360", 660); // shorter -> loops
    await createSampleMp4(brollVideoB, 3, "640x360", 880);

    const ws = await ensureProjectWorkspace({ videoPath: mainVideo });

    const cardPng = await renderHtmlAsset({
      workspaceDir: ws.workspaceDir,
      html: `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="240" viewBox="0 0 400 240"><rect width="400" height="240" rx="20" fill="#1d4ed8"/><text x="200" y="135" fill="#ffffff" font-size="36" text-anchor="middle">B-ROLL CARD</text></svg>`,
      fileName: "stat-card.png",
      width: 400,
      height: 240,
    });

    const plan = await mutateBrollPlan({
      workspaceDir: ws.workspaceDir,
      reason: "Add cutaway, card, and split-screen B-roll",
      ops: [
        {
          type: "add_clip",
          assetPath: brollVideoA,
          startMs: 500,
          endMs: 2000,
          layout: "cutaway",
        },
        {
          type: "add_clip",
          assetPath: cardPng.filePath,
          startMs: 2200,
          endMs: 3800,
          layout: "card",
          cardPosition: "top",
          kenBurns: true,
        },
        {
          type: "add_clip",
          assetPath: brollVideoB,
          startMs: 4000,
          endMs: 5600,
          layout: "split",
          brollVolume: 0.15,
        },
      ],
    });
    expect(plan.placements).toHaveLength(3);

    const rendered = await renderBroll({ workspaceDir: ws.workspaceDir });
    expect(rendered.clipCount).toBe(3);
    expect(rendered.width).toBe(360);
    expect(rendered.height).toBe(640);
    expect(rendered.mixedBrollAudio).toBe(true);
    expect(rendered.durationMs).toBeGreaterThan(5500);
    expect(rendered.durationMs).toBeLessThan(6500);

    const outMeta = await probeVideoMetadata(rendered.outputPath, {
      requireAudio: true,
    });
    expect(outMeta.hasAudio).toBe(true);

    // Block overwriting source footage
    await expect(
      renderBroll({
        workspaceDir: ws.workspaceDir,
        outputPath: mainVideo,
        allowedOutputPaths: [mainVideo],
      }),
    ).rejects.toThrow(FFMPEG_PROTECTED_PATH_ERROR);
  }, 30000);
});
