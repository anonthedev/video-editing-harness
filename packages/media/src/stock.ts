import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  DEFAULT_STOCK_SEARCH_LIMIT,
  inferBrollAssetKind,
  workspacePaths,
  type BrollAssetKind,
  type BrollLayout,
} from "@shilp/core";
import {
  MISSING_STOCK_KEY_ERROR,
  resolvePexelsApiKey,
  resolvePixabayApiKey,
  tryResolveEnvKey,
} from "./env.js";
import {
  assertFfmpegAvailable,
  resolveDisplayDimensions,
  runProcess,
  type FfprobeVideoStreamLike,
} from "./ffmpeg.js";
import { matchesStockFrame, stockSearchRatio, visibleFraction } from "./stock-fit.js";

export const ONLY_HTTP_URL_ERROR = "Only http:// and https:// URLs are allowed.";

export type StockProviderName = "pixabay" | "pexels";
export type StockProviderChoice = "auto" | StockProviderName;
export type StockOrientation = "any" | "vertical" | "horizontal";

export interface StockCandidate {
  provider: StockProviderName;
  id: string;
  kind: BrollAssetKind;
  tags: string[];
  width: number;
  height: number;
  durationSec?: number;
  previewUrl?: string;
  downloadUrl: string;
  pageUrl?: string;
}

export interface SearchStockOptions {
  query: string;
  provider?: StockProviderChoice;
  kind?: BrollAssetKind;
  workspaceDir?: string;
  aspect?: string;
  layout?: BrollLayout;
  orientation?: StockOrientation;
  limit?: number;
  searchDirs?: string[];
  fetchImpl?: typeof fetch;
}

export interface SearchStockResult {
  provider: StockProviderName;
  query: string;
  kind: BrollAssetKind;
  targetRatio?: number;
  results: StockCandidate[];
}

export interface StockMediaClient {
  search(options: SearchStockOptions): Promise<SearchStockResult>;
  download(options: DownloadStockOptions): Promise<DownloadStockResult>;
}

export function assertHttpUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`${ONLY_HTTP_URL_ERROR} Invalid URL: ${rawUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${ONLY_HTTP_URL_ERROR} Received protocol: ${parsed.protocol}`);
  }
  return parsed;
}

function sanitizeFileName(raw: string, fallbackExt: string): string {
  const base = path.basename(raw).replace(/[^a-zA-Z0-9._-]/g, "_");
  const cleaned = base.replace(/^_+/, "").slice(0, 120);
  if (!cleaned || cleaned === "." || cleaned === "..") {
    return `asset-${Date.now()}${fallbackExt}`;
  }
  return path.extname(cleaned) ? cleaned : `${cleaned}${fallbackExt}`;
}

interface PixabayVideoVariant {
  url?: string;
  width?: number;
  height?: number;
  size?: number;
}

interface PixabayVideoHit {
  id?: number;
  pageURL?: string;
  tags?: string;
  duration?: number;
  videos?: {
    large?: PixabayVideoVariant;
    medium?: PixabayVideoVariant;
    small?: PixabayVideoVariant;
    tiny?: PixabayVideoVariant;
  };
}

interface PixabayImageHit {
  id?: number;
  pageURL?: string;
  tags?: string;
  previewURL?: string;
  webformatURL?: string;
  largeImageURL?: string;
  imageWidth?: number;
  imageHeight?: number;
}

interface ProviderSearch {
  query: string;
  kind: BrollAssetKind;
  orientation: StockOrientation;
  targetRatio?: number;
  pageSize: number;
  apiKey: string;
  fetchImpl: typeof fetch;
}

async function searchPixabay(options: ProviderSearch): Promise<StockCandidate[]> {
  const endpoint =
    options.kind === "video"
      ? "https://pixabay.com/api/videos/"
      : "https://pixabay.com/api/";

  const params = new URLSearchParams({
    key: options.apiKey,
    q: options.query,
    per_page: String(Math.max(3, options.pageSize)),
    safesearch: "true",
  });
  if (options.kind === "image" && options.orientation !== "any") {
    params.set("orientation", options.orientation);
  }

  const res = await options.fetchImpl(`${endpoint}?${params.toString()}`);
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(
      `Pixabay API request failed with HTTP ${res.status}${body ? `: ${body.slice(0, 200)}` : ""}`,
    );
  }

  const json = (await res.json()) as { hits?: unknown[] };
  const hits = Array.isArray(json.hits) ? json.hits : [];
  const results: StockCandidate[] = [];

  if (options.kind === "video") {
    for (const raw of hits as PixabayVideoHit[]) {
      const v = raw.videos;
      const best = [v?.large, v?.medium, v?.small, v?.tiny].find(
        (file) => file?.url && matchesStockFrame(
          file.width ?? 0, file.height ?? 0, options.targetRatio, options.orientation,
        ),
      );
      if (!best?.url) {
        continue;
      }
      results.push({
        provider: "pixabay",
        id: String(raw.id ?? results.length + 1),
        kind: "video",
        tags: (raw.tags ?? "")
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
        width: Number(best.width ?? 0),
        height: Number(best.height ?? 0),
        ...(typeof raw.duration === "number" ? { durationSec: raw.duration } : {}),
        downloadUrl: best.url,
        ...(raw.pageURL ? { pageUrl: raw.pageURL } : {}),
      });
    }
  } else {
    for (const raw of hits as PixabayImageHit[]) {
      const downloadUrl = raw.largeImageURL ?? raw.webformatURL;
      if (!downloadUrl) {
        continue;
      }
      results.push({
        provider: "pixabay",
        id: String(raw.id ?? results.length + 1),
        kind: "image",
        tags: (raw.tags ?? "")
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
        width: Number(raw.imageWidth ?? 0),
        height: Number(raw.imageHeight ?? 0),
        ...(raw.previewURL ? { previewUrl: raw.previewURL } : {}),
        downloadUrl,
        ...(raw.pageURL ? { pageUrl: raw.pageURL } : {}),
      });
    }
  }

  return results;
}

interface PexelsVideoFile {
  link?: string;
  file_type?: string;
  width?: number;
  height?: number;
  quality?: string;
}

interface PexelsVideoHit {
  id?: number;
  url?: string;
  image?: string;
  width?: number;
  height?: number;
  duration?: number;
  video_files?: PexelsVideoFile[];
}

interface PexelsPhotoHit {
  id?: number;
  url?: string;
  alt?: string;
  width?: number;
  height?: number;
  src?: {
    original?: string;
    large2x?: string;
    large?: string;
    medium?: string;
  };
}

async function searchPexels(options: ProviderSearch): Promise<StockCandidate[]> {
  const endpoint =
    options.kind === "video"
      ? "https://api.pexels.com/videos/search"
      : "https://api.pexels.com/v1/search";

  const params = new URLSearchParams({
    query: options.query,
    per_page: String(options.pageSize),
  });
  if (options.orientation === "vertical") {
    params.set("orientation", "portrait");
  } else if (options.orientation === "horizontal") {
    params.set("orientation", "landscape");
  }

  const res = await options.fetchImpl(`${endpoint}?${params.toString()}`, {
    headers: { Authorization: options.apiKey },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(
      `Pexels API request failed with HTTP ${res.status}${body ? `: ${body.slice(0, 200)}` : ""}`,
    );
  }

  const results: StockCandidate[] = [];
  if (options.kind === "video") {
    const json = (await res.json()) as { videos?: PexelsVideoHit[] };
    for (const raw of json.videos ?? []) {
      const mp4Files = (raw.video_files ?? [])
        .filter((f) => f.link && (!f.file_type || f.file_type.includes("mp4")))
        .filter((f) => matchesStockFrame(
          f.width ?? raw.width ?? 0, f.height ?? raw.height ?? 0,
          options.targetRatio, options.orientation,
        ))
        .sort((a, b) => (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0));
      const best = mp4Files.find((f) => (f.width ?? 0) <= 1920 && (f.height ?? 0) <= 1920) ?? mp4Files[0];
      if (!best?.link) {
        continue;
      }
      results.push({
        provider: "pexels",
        id: String(raw.id ?? results.length + 1),
        kind: "video",
        tags: [],
        width: Number(best.width ?? raw.width ?? 0),
        height: Number(best.height ?? raw.height ?? 0),
        ...(typeof raw.duration === "number" ? { durationSec: raw.duration } : {}),
        ...(raw.image ? { previewUrl: raw.image } : {}),
        downloadUrl: best.link,
        ...(raw.url ? { pageUrl: raw.url } : {}),
      });
    }
  } else {
    const json = (await res.json()) as { photos?: PexelsPhotoHit[] };
    for (const raw of json.photos ?? []) {
      const downloadUrl = raw.src?.large2x ?? raw.src?.original ?? raw.src?.large;
      if (!downloadUrl) {
        continue;
      }
      results.push({
        provider: "pexels",
        id: String(raw.id ?? results.length + 1),
        kind: "image",
        tags: raw.alt ? [raw.alt] : [],
        width: Number(raw.width ?? 0),
        height: Number(raw.height ?? 0),
        ...(raw.src?.medium ? { previewUrl: raw.src.medium } : {}),
        downloadUrl,
        ...(raw.url ? { pageUrl: raw.url } : {}),
      });
    }
  }

  return results;
}

export async function searchStockBroll(
  options: SearchStockOptions,
): Promise<SearchStockResult> {
  const query = options.query.trim();
  if (!query) {
    throw new Error("Search query must be non-empty.");
  }
  const kind: BrollAssetKind = options.kind ?? "video";
  const targetRatio = await stockSearchRatio(options);
  let orientation = options.orientation ?? "any";
  if (orientation === "any" && targetRatio !== undefined && targetRatio !== 1) {
    orientation = targetRatio < 1 ? "vertical" : "horizontal";
  }
  const limit = Math.max(
    1,
    Math.min(20, Math.round(options.limit ?? DEFAULT_STOCK_SEARCH_LIMIT)),
  );
  const requestedProvider: StockProviderChoice = options.provider ?? "auto";
  const fetchImpl = options.fetchImpl ?? fetch;

  let provider: StockProviderName;
  let apiKey: string;

  if (requestedProvider === "pixabay") {
    provider = "pixabay";
    apiKey = resolvePixabayApiKey(options.searchDirs);
  } else if (requestedProvider === "pexels") {
    provider = "pexels";
    apiKey = resolvePexelsApiKey(options.searchDirs);
  } else {
    const pixabayKey = tryResolveEnvKey("PIXABAY_API_KEY", options.searchDirs);
    if (pixabayKey) {
      provider = "pixabay";
      apiKey = pixabayKey;
    } else {
      const pexelsKey = tryResolveEnvKey("PEXELS_API_KEY", options.searchDirs);
      if (!pexelsKey) {
        throw new Error(MISSING_STOCK_KEY_ERROR);
      }
      provider = "pexels";
      apiKey = pexelsKey;
    }
  }

  // Pixabay video search has no orientation parameter. Filter a larger page
  // locally so early landscape hits don't exhaust a portrait search's limit.
  let pageSize = limit;
  if (targetRatio !== undefined || orientation !== "any") {
    pageSize = provider === "pixabay" && kind === "video" ? 100 : Math.max(20, limit * 3);
  }
  const search = provider === "pixabay" ? searchPixabay : searchPexels;
  const candidates = await search({
    query, kind, orientation, targetRatio, pageSize, apiKey, fetchImpl,
  });
  // Videos are filtered earlier so a matching rendition can be selected.
  const results = kind === "video"
    ? candidates
    : candidates.filter(({ width, height }) =>
        matchesStockFrame(width, height, targetRatio, orientation),
      );
  if (targetRatio !== undefined) {
    results.sort((a, b) =>
      visibleFraction(b.width, b.height, targetRatio) - visibleFraction(a.width, a.height, targetRatio),
    );
  }

  return { provider, query, kind, targetRatio, results: results.slice(0, limit) };
}

export interface ProbedAssetInfo {
  assetKind: BrollAssetKind;
  width: number;
  height: number;
  durationMs?: number;
  hasAudio: boolean;
}

export async function probeAssetFile(filePath: string): Promise<ProbedAssetInfo> {
  await assertFfmpegAvailable();
  const absPath = path.resolve(filePath);
  const { stdout } = await runProcess("ffprobe", [
    "-v",
    "error",
    "-print_format",
    "json",
    "-show_format",
    "-show_streams",
    absPath,
  ]);
  const parsed = JSON.parse(stdout.toString("utf8")) as {
    streams?: FfprobeVideoStreamLike[];
    format?: { duration?: string };
  };
  const streams = parsed.streams ?? [];
  const videoStream = streams.find((s) => s.codec_type === "video");
  const audioStream = streams.find((s) => s.codec_type === "audio");
  if (!videoStream || !videoStream.width || !videoStream.height) {
    throw new Error(`No visual stream found in B-roll asset: ${absPath}`);
  }

  const displayDims = resolveDisplayDimensions(videoStream);
  const inferredKind = inferBrollAssetKind(absPath);
  const durationSec = Number(
    parsed.format?.duration ?? videoStream.duration ?? 0,
  );
  const hasDuration =
    inferredKind === "video" && Number.isFinite(durationSec) && durationSec > 0;

  return {
    assetKind: inferredKind,
    width: displayDims.width,
    height: displayDims.height,
    ...(hasDuration ? { durationMs: Math.round(durationSec * 1000) } : {}),
    hasAudio: Boolean(audioStream),
  };
}

export interface DownloadStockOptions {
  workspaceDir: string;
  url: string;
  fileName?: string;
  fetchImpl?: typeof fetch;
}

export interface DownloadStockResult {
  workspaceDir: string;
  filePath: string;
  assetKind: BrollAssetKind;
  width: number;
  height: number;
  durationMs?: number;
  hasAudio: boolean;
  sizeBytes: number;
}

function extensionFromContentType(contentType: string | null): string {
  const lower = (contentType ?? "").toLowerCase();
  if (lower.includes("image/png")) return ".png";
  if (lower.includes("image/jpeg") || lower.includes("image/jpg")) return ".jpg";
  if (lower.includes("image/webp")) return ".webp";
  if (lower.includes("video/webm")) return ".webm";
  return ".mp4";
}

export async function downloadStockBroll(
  options: DownloadStockOptions,
): Promise<DownloadStockResult> {
  const parsedUrl = assertHttpUrl(options.url);
  const workspaceRoot = path.resolve(options.workspaceDir);
  const paths = workspacePaths(workspaceRoot);
  await mkdir(paths.stockAssetsDir, { recursive: true });

  const fetchImpl = options.fetchImpl ?? fetch;
  const res = await fetchImpl(parsedUrl.toString());
  if (!res.ok) {
    throw new Error(
      `Failed to download stock asset (${parsedUrl.toString()}): HTTP ${res.status}`,
    );
  }

  const fallbackExt =
    path.extname(parsedUrl.pathname) ||
    extensionFromContentType(res.headers.get("content-type"));
  const rawName =
    options.fileName ??
    (path.basename(parsedUrl.pathname) || `stock-${Date.now()}${fallbackExt}`);
  const safeName = sanitizeFileName(rawName, fallbackExt);
  const finalPath = path.resolve(paths.stockAssetsDir, safeName);
  const rel = path.relative(paths.stockAssetsDir, finalPath);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(
      `Invalid download filename \`${rawName}\`: must stay inside assets/stock/.`,
    );
  }

  const arrayBuf = await res.arrayBuffer();
  const tmpPath = `${finalPath}.tmp-${Date.now()}`;
  try {
    await writeFile(tmpPath, Buffer.from(arrayBuf));
    await rename(tmpPath, finalPath);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }

  const probed = await probeAssetFile(finalPath);
  const fileStat = await stat(finalPath);

  return {
    workspaceDir: workspaceRoot,
    filePath: finalPath,
    assetKind: probed.assetKind,
    width: probed.width,
    height: probed.height,
    ...(probed.durationMs !== undefined ? { durationMs: probed.durationMs } : {}),
    hasAudio: probed.hasAudio,
    sizeBytes: fileStat.size,
  };
}

export const defaultStockMediaClient: StockMediaClient = {
  search: searchStockBroll,
  download: downloadStockBroll,
};
