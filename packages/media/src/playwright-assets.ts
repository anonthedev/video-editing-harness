import { existsSync } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_HTML_ASSET_HEIGHT,
  DEFAULT_HTML_ASSET_WIDTH,
  DEFAULT_WEB_CAPTURE_DURATION_SEC,
  DEFAULT_WEB_CAPTURE_SCROLL_PX,
  WebCaptureActionsSchema,
  type WebCaptureAction,
  workspacePaths,
} from "@shilp/core";
import {
  inspectWebControls,
  runWebActions,
  scrollWebPage,
  validateActionTiming,
} from "./web-actions.js";
import {
  assertFfmpegAvailable,
  computeSafeFfmpegThreads,
  runProcess,
} from "./ffmpeg.js";
import { assertHttpUrl, probeAssetFile } from "./stock.js";

export const GENERATED_DIR_BOUNDARY_ERROR =
  "Generated assets must stay inside workspace assets/generated/.";
export const MISSING_CHROMIUM_ERROR =
  "Playwright Chromium is required for web capture and HTML rendering. Run `npx playwright install chromium`.";

function toEven(n: number, min = 64): number {
  const rounded = Math.round(n);
  const even = rounded % 2 === 0 ? rounded : rounded - 1;
  return Math.max(min, even);
}

function isSubPath(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(parentDir, candidatePath);
  return (
    rel !== "" && rel !== "." && !rel.startsWith("..") && !path.isAbsolute(rel)
  );
}

async function resolveEffectiveRealPath(targetPath: string): Promise<string> {
  const abs = path.resolve(targetPath);
  if (existsSync(abs)) {
    const info = await lstat(abs);
    if (info.isSymbolicLink()) {
      return realpath(abs).catch(() => abs);
    }
    return realpath(abs);
  }
  let cursor = path.dirname(abs);
  while (!existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return abs;
    }
    cursor = parent;
  }
  const realAncestor = await realpath(cursor);
  return path.resolve(realAncestor, path.relative(cursor, abs));
}

/**
 * Enforces that a target filename/relative path stays strictly inside `boundaryDir`
 * (blocking absolute paths, `..` traversal, and symlink escapes).
 */
export async function resolveStrictDirOutput(
  boundaryDir: string,
  requestedName: string,
  defaultExt: string,
  errorMessage: string,
): Promise<string> {
  const trimmed = requestedName.trim();
  if (!trimmed || path.isAbsolute(trimmed) || trimmed.includes("\0")) {
    throw new Error(`${errorMessage} Invalid path: ${requestedName}`);
  }
  const withExt = path.extname(trimmed) ? trimmed : `${trimmed}${defaultExt}`;
  const absBoundary = path.resolve(boundaryDir);
  await mkdir(absBoundary, { recursive: true });

  const absTarget = path.resolve(absBoundary, withExt);
  if (!isSubPath(absBoundary, absTarget)) {
    throw new Error(`${errorMessage} Path escapes directory: ${requestedName}`);
  }

  const realBoundary = await realpath(absBoundary);
  const realTarget = await resolveEffectiveRealPath(absTarget);
  if (!isSubPath(realBoundary, realTarget)) {
    throw new Error(
      `${errorMessage} Symlink escapes directory: ${requestedName}`,
    );
  }

  await mkdir(path.dirname(absTarget), { recursive: true });
  return absTarget;
}

async function launchChromium() {
  const { chromium } = await import("playwright");
  try {
    return await chromium.launch({ headless: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (
      msg.includes("Executable doesn't exist") ||
      msg.includes("Failed to launch") ||
      msg.includes("browserType.launch")
    ) {
      throw new Error(`${MISSING_CHROMIUM_ERROR} (${msg.split("\n")[0]})`);
    }
    throw err;
  }
}

async function transcodeWebmToCfrMp4(
  webmPath: string,
  outputMp4Path: string,
  width: number,
  height: number,
  fps = 30,
  durationSec?: number,
): Promise<void> {
  await assertFfmpegAvailable();
  const safeThreads = computeSafeFfmpegThreads();
  await runProcess("ffmpeg", [
    "-nostdin",
    "-y",
    "-v",
    "error",
    "-i",
    path.resolve(webmPath),
    "-vf",
    `fps=${fps},scale=${width}:${height}:flags=lanczos,setsar=1` +
      (durationSec ? ",tpad=stop_mode=clone:stop=-1" : ""),
    ...(durationSec ? ["-frames:v", String(Math.max(1, Math.ceil(durationSec * fps)))] : []),
    "-an",
    "-c:v",
    "libx264",
    "-threads",
    String(safeThreads),
    "-preset",
    "fast",
    "-crf",
    "18",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    path.resolve(outputMp4Path),
  ]);
}

export interface CaptureWebBrollOptions {
  workspaceDir: string;
  url: string;
  mode?: "video" | "image";
  durationSec?: number;
  scrollPx?: number;
  actions?: WebCaptureAction[];
  width?: number;
  height?: number;
  fileName?: string;
}

export interface CaptureWebBrollResult {
  workspaceDir: string;
  url: string;
  mode: "video" | "image";
  controls?: Awaited<ReturnType<typeof inspectWebControls>>;
  actionTimings?: Awaited<ReturnType<typeof runWebActions>>;
  filePath: string;
  width: number;
  height: number;
  durationMs?: number;
  sizeBytes: number;
}

// Decode the final recorded frame so the agent can check what actually made
// it into the clip, even when the app was still rendering at the cutoff.
export async function readWebCapturePreview(result: CaptureWebBrollResult): Promise<Buffer> {
  if (result.mode === "image") return readFile(result.filePath);
  const { stdout } = await runProcess("ffmpeg", [
    "-nostdin", "-v", "error", "-sseof", "-0.2", "-i", result.filePath,
    "-vf", "reverse", "-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "-",
  ]);
  if (!stdout.length) throw new Error("Web capture has no final frame to preview.");
  return stdout;
}

export async function captureWebBroll(
  options: CaptureWebBrollOptions,
): Promise<CaptureWebBrollResult> {
  const parsedUrl = assertHttpUrl(options.url);
  const mode = options.mode ?? "video";
  const durationSec = options.durationSec ?? DEFAULT_WEB_CAPTURE_DURATION_SEC;
  const scrollPx = options.scrollPx ?? DEFAULT_WEB_CAPTURE_SCROLL_PX;
  const width = toEven(options.width ?? 1080);
  const height = toEven(options.height ?? 1920);

  if (!Number.isFinite(durationSec) || durationSec <= 0 || durationSec > 60) {
    throw new Error(
      `Web capture durationSec must be between 0 and 60 (received ${String(durationSec)}).`,
    );
  }

  const actions = options.actions && WebCaptureActionsSchema.parse(options.actions);
  const budgetMs = mode === "video" ? Math.round(durationSec * 1000) : 60000;
  if (actions) {
    if (options.scrollPx) {
      throw new Error("Use a scroll action instead of scrollPx with scripted web captures.");
    }
    validateActionTiming(actions, budgetMs);
  }

  const workspaceRoot = path.resolve(options.workspaceDir);
  const paths = workspacePaths(workspaceRoot);
  const defaultExt = mode === "video" ? ".mp4" : ".png";
  const hostSlug = parsedUrl.hostname.replace(/[^a-zA-Z0-9.-]/g, "_");
  const defaultName = `web-${hostSlug}-${Date.now()}${defaultExt}`;
  const targetPath = await resolveStrictDirOutput(
    paths.webAssetsDir,
    options.fileName ?? defaultName,
    defaultExt,
    "Web captures must stay inside workspace assets/web/.",
  );

  const browser = await launchChromium();
  const tmpVideoDir =
    mode === "video"
      ? await mkdtemp(path.join(os.tmpdir(), "shilp-webcap-"))
      : undefined;

  try {
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: mode === "image" ? 2 : 1,
      acceptDownloads: false,
    });

    const page = await context.newPage();
    await page.goto(parsedUrl.toString(), {
      waitUntil: "domcontentloaded",
      timeout: 30000,
    });
    await page.waitForLoadState("networkidle", { timeout: 6000 }).catch(() => {});

    // Start the clip only once the page has settled. Cue times are relative
    // to the recorded clip, independent of network and navigation latency.
    const webmPath = tmpVideoDir && path.join(tmpVideoDir, "capture.webm");
    if (webmPath) {
      await page.screencast.start({ path: webmPath, size: { width, height }, fps: 30 });
      if (actions) {
        await page.screencast.showActions({
          duration: 140,
          style: {
            title: "display:none",
            point: "width:16px;height:16px;border-radius:50%;background:#38bdf899;border:2px solid white",
          },
        });
      }
    }

    const actionTimings = actions ? await runWebActions(page, actions, budgetMs) : undefined;
    let controls: CaptureWebBrollResult["controls"];
    if (webmPath) {
      if (actionTimings) {
        const remaining = budgetMs - actionTimings.at(-1)!.endMs;
        if (remaining > 0) await page.waitForTimeout(remaining);
      } else {
        await scrollWebPage(page, budgetMs, scrollPx);
      }
      await page.screencast.stop();
      if (actions) controls = await inspectWebControls(page);
      await context.close();
      await transcodeWebmToCfrMp4(webmPath, targetPath, width, height, 30, durationSec);
    } else {
      // A client-side route may still show the original form when click resolves.
      if (actions && actions.at(-1)?.type !== "waitFor") {
        await page.waitForTimeout(350);
      }
      controls = await inspectWebControls(page);
      await page.screenshot({ path: targetPath, type: "png" });
      await context.close();
    }
    const probed = await probeAssetFile(targetPath);
    const info = await stat(targetPath);

    return {
      workspaceDir: workspaceRoot,
      url: parsedUrl.toString(),
      mode,
      controls,
      actionTimings,
      filePath: targetPath,
      width: probed.width,
      height: probed.height,
      ...(probed.durationMs !== undefined
        ? { durationMs: probed.durationMs }
        : {}),
      sizeBytes: info.size,
    };
  } finally {
    await browser.close().catch(() => {});
    if (tmpVideoDir) {
      await rm(tmpVideoDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

export interface RenderHtmlAssetOptions {
  workspaceDir: string;
  html?: string;
  inputFile?: string;
  fileName: string;
  mode?: "image" | "video";
  durationSec?: number;
  width?: number;
  height?: number;
  transparent?: boolean;
}

export interface RenderHtmlAssetResult {
  workspaceDir: string;
  mode: "image" | "video";
  filePath: string;
  width: number;
  height: number;
  durationMs?: number;
  sizeBytes: number;
}

function wrapHtmlOrSvg(raw: string, transparent: boolean): string {
  const trimmed = raw.trim();
  const bg = transparent ? "transparent" : "#0b0d12";

  if (/^<!doctype\s+html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed)) {
    return trimmed;
  }

  if (/^<svg[\s>]/i.test(trimmed)) {
    return [
      "<!doctype html>",
      "<html>",
      "<head><meta charset='utf-8'><style>",
      `html, body { margin: 0; padding: 0; width: 100vw; height: 100vh; overflow: hidden; background: ${bg}; display: flex; align-items: center; justify-content: center; }`,
      "svg { max-width: 100%; max-height: 100%; display: block; }",
      "</style></head>",
      `<body>${trimmed}</body>`,
      "</html>",
    ].join("\n");
  }

  return [
    "<!doctype html>",
    "<html>",
    "<head><meta charset='utf-8'><style>",
    `html, body { margin: 0; padding: 0; width: 100vw; height: 100vh; overflow: hidden; background: ${bg}; font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; box-sizing: border-box; }`,
    "</style></head>",
    `<body>${trimmed}</body>`,
    "</html>",
  ].join("\n");
}

/**
 * Renders self-contained SVG or HTML/CSS/JS offline in headless Chromium
 * strictly inside `<workspace>/assets/generated/` (PNG image or MP4 video).
 */
export async function renderHtmlAsset(
  options: RenderHtmlAssetOptions,
): Promise<RenderHtmlAssetResult> {
  const mode = options.mode ?? "image";
  const width = toEven(options.width ?? DEFAULT_HTML_ASSET_WIDTH);
  const height = toEven(options.height ?? DEFAULT_HTML_ASSET_HEIGHT);
  const transparent = options.transparent ?? false;
  const durationSec = options.durationSec ?? 3;

  if (mode === "video" && (!Number.isFinite(durationSec) || durationSec <= 0 || durationSec > 60)) {
    throw new Error(
      `HTML video durationSec must be between 0 and 60 (received ${String(durationSec)}).`,
    );
  }

  let sourceMarkup = options.html;
  if (!sourceMarkup && options.inputFile) {
    const absInput = path.resolve(options.inputFile);
    sourceMarkup = await readFile(absInput, "utf8");
  }
  if (!sourceMarkup || !sourceMarkup.trim()) {
    throw new Error("Either html content or inputFile is required.");
  }

  const workspaceRoot = path.resolve(options.workspaceDir);
  const paths = workspacePaths(workspaceRoot);
  const defaultExt = mode === "video" ? ".mp4" : ".png";
  const targetPath = await resolveStrictDirOutput(
    paths.generatedAssetsDir,
    options.fileName,
    defaultExt,
    GENERATED_DIR_BOUNDARY_ERROR,
  );

  const documentHtml = wrapHtmlOrSvg(sourceMarkup, transparent);
  const browser = await launchChromium();
  const tmpVideoDir =
    mode === "video"
      ? await mkdtemp(path.join(os.tmpdir(), "shilp-htmlvid-"))
      : undefined;

  try {
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: mode === "image" ? 2 : 1,
      ...(tmpVideoDir
        ? { recordVideo: { dir: tmpVideoDir, size: { width, height } } }
        : {}),
    });

    const page = await context.newPage();

    // Enforce offline-only rendering: abort every external network request.
    await page.route("**/*", (route) => {
      const reqUrl = route.request().url();
      if (
        reqUrl.startsWith("data:") ||
        reqUrl.startsWith("about:") ||
        reqUrl.startsWith("blob:")
      ) {
        return route.continue();
      }
      return route.abort();
    });

    await page.setContent(documentHtml, { waitUntil: "load" });

    if (mode === "image") {
      await page.screenshot({
        path: targetPath,
        type: "png",
        omitBackground: transparent,
      });
      await context.close();
      const probed = await probeAssetFile(targetPath);
      const info = await stat(targetPath);
      return {
        workspaceDir: workspaceRoot,
        mode,
        filePath: targetPath,
        width: probed.width,
        height: probed.height,
        sizeBytes: info.size,
      };
    }

    await page.waitForTimeout(Math.round(durationSec * 1000));
    const video = page.video();
    await page.close();
    const webmPath = video ? await video.path() : undefined;
    await context.close();

    if (!webmPath || !existsSync(webmPath)) {
      throw new Error("Playwright did not produce a recorded video file.");
    }

    await transcodeWebmToCfrMp4(webmPath, targetPath, width, height, 30);
    const probed = await probeAssetFile(targetPath);
    const info = await stat(targetPath);

    return {
      workspaceDir: workspaceRoot,
      mode,
      filePath: targetPath,
      width: probed.width,
      height: probed.height,
      ...(probed.durationMs !== undefined
        ? { durationMs: probed.durationMs }
        : {}),
      sizeBytes: info.size,
    };
  } finally {
    await browser.close().catch(() => {});
    if (tmpVideoDir) {
      await rm(tmpVideoDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

export interface PlaywrightAssetRenderer {
  captureWeb(options: CaptureWebBrollOptions): Promise<CaptureWebBrollResult>;
  renderHtml(options: RenderHtmlAssetOptions): Promise<RenderHtmlAssetResult>;
}

export const defaultPlaywrightAssetRenderer: PlaywrightAssetRenderer = {
  captureWeb: captureWebBroll,
  renderHtml: renderHtmlAsset,
};
