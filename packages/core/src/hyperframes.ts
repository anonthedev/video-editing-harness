import { DEFAULT_EYE_LINE_RATIO, SAFE_ZONE_9_16 } from "./constants.js";
import {
  HyperframesContextDocumentSchema,
  type FaceTrackDocument,
  type HyperframesAssetEntry,
  type HyperframesContextDocument,
  type HyperframesFaceAnchor,
  type HyperframesTemplate,
  type TranscriptDocument,
  type VersionNode,
  type WordToken,
} from "./schema.js";

export const DEFAULT_COMPOSITION_NAME = "main";
export const DEFAULT_HYPERFRAMES_TEMPLATE: HyperframesTemplate = "overlay";
export const DEFAULT_WORKING_MAX_SHORT_EDGE = 1080;
export const HYPERFRAMES_MIN_NODE_VERSION = "22.19.0";

/**
 * Caps overly large source dimensions (e.g. 4K 2160x3840 phone footage) down to
 * a crisp working HD resolution (1080p short edge by default, even integer
 * dimensions, exact aspect ratio preserved). Leaves <= 1080p videos untouched.
 * Pass `maxShortEdge <= 0` to keep full native source resolution.
 */
export function computeWorkingDimensions(
  width: number,
  height: number,
  maxShortEdge = DEFAULT_WORKING_MAX_SHORT_EDGE,
): { width: number; height: number; scaled: boolean } {
  const w = Math.max(2, Math.round(width / 2) * 2);
  const h = Math.max(2, Math.round(height / 2) * 2);
  if (!Number.isFinite(maxShortEdge) || maxShortEdge <= 0) {
    return { width: w, height: h, scaled: false };
  }
  const shortEdge = Math.min(w, h);
  if (shortEdge <= maxShortEdge) {
    return { width: w, height: h, scaled: false };
  }
  const scale = maxShortEdge / shortEdge;
  return {
    width: Math.max(2, Math.round((w * scale) / 2) * 2),
    height: Math.max(2, Math.round((h * scale) / 2) * 2),
    scaled: true,
  };
}
export const HYPERFRAMES_BOUNDARY_ERROR =
  "HyperFrames composition files must stay inside workspace compositions/.";
export const HYPERFRAMES_CLI_MISSING_ERROR =
  "HyperFrames CLI is not available; run `pnpm install` to install `hyperframes`.";

export function hyperframesNodeVersionError(currentVersion: string): string {
  return `HyperFrames requires Node.js >=${HYPERFRAMES_MIN_NODE_VERSION} (current: \`${currentVersion}\`).`;
}

export function compositionAlreadyExistsError(name: string): string {
  return `Composition \`${name}\` already exists. Pass --force to overwrite.`;
}

export function isSupportedHyperframesNodeVersion(
  versionStr: string,
  minVersion = HYPERFRAMES_MIN_NODE_VERSION,
): boolean {
  const parse = (raw: string): [number, number, number] | null => {
    const clean = raw.trim().replace(/^v/, "").split("-")[0] ?? "";
    const parts = clean.split(".").map((n) => Number(n));
    if (parts.length < 2 || parts.some((n) => !Number.isInteger(n) || n < 0)) {
      return null;
    }
    return [parts[0]!, parts[1]!, parts[2] ?? 0];
  };

  const cur = parse(versionStr);
  const min = parse(minVersion);
  if (!cur || !min) {
    return false;
  }
  if (cur[0] !== min[0]) return cur[0] > min[0];
  if (cur[1] !== min[1]) return cur[1] > min[1];
  return cur[2] >= min[2];
}

const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/;

export function sanitizeCompositionName(raw?: string): string {
  if (raw === undefined) {
    return DEFAULT_COMPOSITION_NAME;
  }
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.includes("..") ||
    trimmed.includes("/") ||
    trimmed.includes("\\")
  ) {
    throw new Error(HYPERFRAMES_BOUNDARY_ERROR);
  }
  const slug = trimmed.toLowerCase();
  if (!SLUG_RE.test(slug) || slug.length > 64) {
    throw new Error(
      `Invalid composition name \`${raw}\`: use lowercase letters, digits, hyphens, or underscores.`,
    );
  }
  return slug;
}

export interface BuildHyperframesContextInput {
  compositionName: string;
  baseVersion: VersionNode;
  transcript?: TranscriptDocument;
  transcriptAligned?: boolean;
  sourceDurationMs?: number;
  faceTrack?: FaceTrackDocument;
  assets?: HyperframesAssetEntry[];
  widthOverride?: number;
  heightOverride?: number;
  maxShortEdge?: number;
  fpsOverride?: number;
  durationMsOverride?: number;
  generatedAt?: string;
}

export function extractHyperframesFaceAnchor(
  faceTrack?: FaceTrackDocument,
): HyperframesFaceAnchor | null {
  if (!faceTrack || !faceTrack.primaryTrackId) {
    return null;
  }
  const primary = faceTrack.tracks.find(
    (t) => t.trackId === faceTrack.primaryTrackId,
  );
  if (!primary) {
    return null;
  }
  return {
    trackId: primary.trackId,
    medianCenterX: primary.medianCenterX,
    medianCenterY: primary.medianCenterY,
    eyeLineRatio: DEFAULT_EYE_LINE_RATIO,
  };
}

export function buildHyperframesContext(
  input: BuildHyperframesContextInput,
): HyperframesContextDocument {
  const name = sanitizeCompositionName(input.compositionName);
  const hasExplicitDims =
    input.widthOverride !== undefined || input.heightOverride !== undefined;
  const working = hasExplicitDims
    ? {
        width: Math.max(
          2,
          Math.round((input.widthOverride ?? input.baseVersion.metadata.width) / 2) * 2,
        ),
        height: Math.max(
          2,
          Math.round((input.heightOverride ?? input.baseVersion.metadata.height) / 2) * 2,
        ),
      }
    : computeWorkingDimensions(
        input.baseVersion.metadata.width,
        input.baseVersion.metadata.height,
        input.maxShortEdge ?? DEFAULT_WORKING_MAX_SHORT_EDGE,
      );
  const width = working.width;
  const height = working.height;
  const fps = Math.max(
    1,
    Math.round(input.fpsOverride ?? input.baseVersion.metadata.fps ?? 30),
  );
  const durationMs = Math.max(
    100,
    Math.round(input.durationMsOverride ?? input.baseVersion.metadata.durationMs),
  );

  const face = extractHyperframesFaceAnchor(input.faceTrack);

  return HyperframesContextDocumentSchema.parse({
    version: 1,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    compositionName: name,
    versionId: input.baseVersion.id,
    baseMediaPath: "./media/base.mp4",
    width,
    height,
    fps,
    durationMs,
    hasAudio: input.baseVersion.metadata.hasAudio,
    transcriptAligned:
      input.transcriptAligned ?? input.baseVersion.transcriptAligned,
    sourceDurationMs: Math.round(
      input.sourceDurationMs ??
        input.transcript?.durationMs ??
        input.baseVersion.metadata.durationMs,
    ),
    words: input.transcript?.words ?? [],
    gaps: input.transcript?.gaps ?? [],
    face,
    assets: input.assets ?? [],
  });
}

export interface CaptionChunk {
  startSec: number;
  endSec: number;
  words: Array<{
    id: string;
    text: string;
    startSec: number;
    endSec: number;
  }>;
}

export function buildCaptionChunks(
  words: WordToken[],
  maxWordsPerChunk = 4,
  maxGapMs = 600,
): CaptionChunk[] {
  if (words.length === 0) {
    return [];
  }

  const chunks: CaptionChunk[] = [];
  let current: WordToken[] = [];

  const flush = () => {
    if (current.length === 0) return;
    const first = current[0]!;
    const last = current[current.length - 1]!;
    chunks.push({
      startSec: Number((first.startMs / 1000).toFixed(3)),
      endSec: Number((Math.max(last.endMs, first.startMs + 80) / 1000).toFixed(3)),
      words: current.map((w) => ({
        id: w.id,
        text: w.punctuatedText,
        startSec: Number((w.startMs / 1000).toFixed(3)),
        endSec: Number((Math.max(w.endMs, w.startMs + 40) / 1000).toFixed(3)),
      })),
    });
    current = [];
  };

  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    const prev = current[current.length - 1];
    const gapMs = prev ? word.startMs - prev.endMs : 0;
    const prevEndedSentence = prev
      ? /[.!?]["'”’)]*$/.test(prev.punctuatedText.trim())
      : false;

    if (
      current.length >= maxWordsPerChunk ||
      (prev && gapMs > maxGapMs) ||
      prevEndedSentence
    ) {
      flush();
    }
    current.push(word);
  }
  flush();

  return chunks;
}

export function buildHyperframesProjectConfig(): Record<string, unknown> {
  return {
    $schema: "https://hyperframes.heygen.com/schema/hyperframes.json",
    paths: {
      blocks: "compositions",
      components: "compositions/components",
      assets: "media/assets",
    },
    media: {
      autoProxy: false,
    },
  };
}

export function renderHyperframesContextScript(
  context: HyperframesContextDocument,
): string {
  return `window.__VEH_CONTEXT = ${JSON.stringify(context, null, 2)};\n`;
}

function fmtDurationSec(durationMs: number): string {
  return (Math.max(100, durationMs) / 1000).toFixed(3);
}

export function renderHyperframesTemplateHtml(
  template: HyperframesTemplate,
  context: HyperframesContextDocument,
): string {
  const durationSec = fmtDurationSec(context.durationMs);
  const w = context.width;
  const h = context.height;
  const fps = Math.round(context.fps);
  const safeTopPct = Math.round(SAFE_ZONE_9_16.top * 100);
  const safeBottomPct = Math.round(SAFE_ZONE_9_16.bottom * 100);
  const safeRightPct = Math.round(SAFE_ZONE_9_16.right * 100);
  const safeLeftPct = Math.round(SAFE_ZONE_9_16.left * 100);
  const isPortrait = h > w;
  const baseFontPx = Math.max(24, Math.round(Math.min(w, h) * 0.064));
  const faceSitsLow = (context.face?.medianCenterY ?? 0.38) > 0.45;
  const overlayCaptionBottomCss = isPortrait
    ? faceSitsLow
      ? "11%"
      : "var(--safe-bottom)"
    : "9%";
  const pipCaptionBottomCss = isPortrait ? "6%" : "8%";

  if (template === "blank") {
    return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=${w}, height=${h}" />
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Montserrat:wght@800;900&display=swap" />
    <script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
    <script src="./context.js"></script>
    <style>
      :root {
        --safe-top: ${safeTopPct}%;
        --safe-bottom: ${safeBottomPct}%;
        --safe-right: ${safeRightPct}%;
        --safe-left: ${safeLeftPct}%;
      }
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body {
        width: ${w}px;
        height: ${h}px;
        overflow: hidden;
        background: #0f172a;
        font-family: "Montserrat", system-ui, -apple-system, "Segoe UI", sans-serif;
      }
      #root {
        position: relative;
        width: 100%;
        height: 100%;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 0 12% ${isPortrait ? "24%" : "0"};
      }
      #headline {
        color: #f8fafc;
        font-size: ${Math.round(baseFontPx * 1.25)}px;
        font-weight: 900;
        letter-spacing: -0.025em;
        text-align: center;
        max-width: 100%;
      }
    </style>
  </head>
  <body>
    <div
      id="root"
      data-composition-id="root"
      data-start="0"
      data-duration="${durationSec}"
      data-width="${w}"
      data-height="${h}"
      data-fps="${fps}"
    >
      <h1 id="headline" class="clip" data-start="0" data-duration="${durationSec}" data-track-index="0">
        ${context.compositionName}
      </h1>
    </div>
    <script>
      const tl = gsap.timeline({ paused: true });
      tl.fromTo("#headline", { opacity: 0.92, y: 14, scale: 0.96 }, { opacity: 1, y: 0, scale: 1, duration: 0.38, ease: "power3.out" }, 0);
      window.__timelines = window.__timelines || {};
      window.__timelines["root"] = tl;
      tl.seek(0);
    </script>
  </body>
</html>
`;
  }

  if (template === "pip") {
    const faceX = Math.round((context.face?.medianCenterX ?? 0.5) * 100);
    const faceY = Math.round((context.face?.medianCenterY ?? 0.35) * 100);
    const stageAsset =
      context.assets.find(
        (a) => a.category === "web" && a.assetKind === "video",
      ) ??
      context.assets.find((a) => a.assetKind === "video");
    const stageSrc = stageAsset ? stageAsset.mediaPath : context.baseMediaPath;
    const pipSize = Math.round(Math.min(w, h) * 0.33);
    const marginX = Math.max(18, Math.round(w * 0.045));
    const marginTop = Math.max(22, Math.round(h * 0.055));
    const marginBottom = Math.max(
      Math.round(h * 0.16),
      Math.round(baseFontPx * 3.4),
    );
    const strokePx = Math.max(2, Math.round(baseFontPx * 0.075));

    return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=${w}, height=${h}" />
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Montserrat:wght@800;900&display=swap" />
    <script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
    <script src="./context.js"></script>
    <style>
      :root {
        --safe-top: ${safeTopPct}%;
        --safe-bottom: ${safeBottomPct}%;
        --safe-right: ${safeRightPct}%;
        --safe-left: ${safeLeftPct}%;
        --pip-size: ${pipSize}px;
        --accent: #facc15;
        --ink: #ffffff;
        --outline: #0b1120;
      }
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body {
        width: ${w}px;
        height: ${h}px;
        overflow: hidden;
        background: #0b1120;
        font-family: "Montserrat", system-ui, -apple-system, "Segoe UI", sans-serif;
      }
      #root {
        position: relative;
        width: 100%;
        height: 100%;
      }
      #base-video {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        object-fit: cover;
        z-index: 0;
      }
      /* Tip: when the recording does not need edge-to-edge full screen, frame .broll-clip
         as a centered rounded card over a brand-matched gradient (+ top-left title/URL) or
         Gaussian-blurred backdrop so #face-pip (top) and #captions-layer (bottom) never overlap UI. */
      #broll-stage {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        z-index: 1;
        pointer-events: none;
      }
      .broll-clip {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        object-fit: cover;
      }
      #face-pip {
        position: absolute;
        left: 0;
        top: 0;
        width: var(--pip-size);
        height: var(--pip-size);
        border-radius: 50%;
        overflow: hidden;
        border: 3.5px solid rgba(255, 255, 255, 0.96);
        box-shadow: 0 14px 36px rgba(0, 0, 0, 0.48), 0 0 0 1px rgba(15, 23, 42, 0.25);
        z-index: 2;
        will-change: transform, opacity;
      }
      #face-video {
        width: 100%;
        height: 100%;
        object-fit: cover;
        object-position: ${faceX}% ${faceY}%;
      }
      #captions-layer {
        position: absolute;
        left: 6%;
        right: 6%;
        bottom: ${pipCaptionBottomCss};
        display: flex;
        justify-content: center;
        align-items: flex-end;
        pointer-events: none;
        overflow: visible;
        z-index: 3;
      }
      .caption-line {
        position: absolute;
        bottom: 0;
        max-width: 100%;
        display: inline-flex;
        flex-wrap: wrap;
        justify-content: center;
        align-items: center;
        gap: 0.4em;
        padding: 0.14em 0.28em;
        overflow: visible;
        color: var(--ink);
        font-size: ${baseFontPx}px;
        font-weight: 900;
        letter-spacing: -0.02em;
        line-height: 1.15;
        text-align: center;
        opacity: 0;
        visibility: hidden;
      }
      .caption-word {
        display: inline-block;
        padding: 0.04em 0.14em;
        border-radius: 8px;
        color: var(--ink);
        -webkit-text-stroke: ${strokePx}px var(--outline);
        paint-order: stroke fill;
        text-shadow: 0 3px 10px rgba(0, 0, 0, 0.72), 0 1px 2px rgba(0, 0, 0, 0.9);
        transform-origin: center bottom;
      }
    </style>
  </head>
  <body>
    <div
      id="root"
      data-composition-id="root"
      data-start="0"
      data-duration="${durationSec}"
      data-width="${w}"
      data-height="${h}"
      data-fps="${fps}"
    >
      <!-- Full-screen talking-head layer visible whenever no B-roll/app clip is active -->
      <video
        id="base-video"
        class="clip"
        src="${context.baseMediaPath}"
        data-start="0"
        data-duration="${durationSec}"
        data-track-index="0"
        preload="auto"
        muted
        playsinline
      ></video>

      <!-- Full-screen app / B-roll stage: place one or more timed <video class="clip broll-clip"> clips here -->
      <div id="broll-stage">
        <video
          id="stage-video"
          class="clip broll-clip"
          src="${stageSrc}"
          data-start="0"
          data-duration="${durationSec}"
          data-track-index="1"
          preload="auto"
          muted
          playsinline
        ></video>
      </div>

      <!-- Circular face-bubble PiP (untimed wrapper; inner <video> owns timing) -->
      <div id="face-pip">
        <video
          id="face-video"
          class="clip"
          src="./media/face.mp4"
          data-start="0"
          data-duration="${durationSec}"
          data-track-index="2"
          preload="auto"
          muted
          playsinline
        ></video>
      </div>

      <div
        id="captions-layer"
        class="clip"
        data-start="0"
        data-duration="${durationSec}"
        data-track-index="3"
        data-track-kind="captions"
      ></div>
    </div>

    <script>
      const ctx = window.__VEH_CONTEXT || { width: ${w}, height: ${h}, durationMs: ${context.durationMs}, words: [] };
      const tl = gsap.timeline({ paused: true });

      const PIP_CORNERS = {
        "bottom-right": { x: ${w - pipSize - marginX}, y: ${h - pipSize - marginBottom} },
        "bottom-left": { x: ${marginX}, y: ${h - pipSize - marginBottom} },
        "top-right": { x: ${w - pipSize - marginX}, y: ${marginTop} },
        "top-left": { x: ${marginX}, y: ${marginTop} },
      };

      // Default: circular face PiP visible in bottom-right.
      // For multi-beat edits (full-screen face -> B-roll + circular PiP -> full-screen face):
      // call gsap.set("#face-pip", { opacity: 0, scale: 0.6 }) initially, then showPip()/movePip()/hidePip().
      gsap.set("#face-pip", { x: PIP_CORNERS["bottom-right"].x, y: PIP_CORNERS["bottom-right"].y, scale: 1, opacity: 1 });

      function showPip(corner, atSec, durationSec = 0.28) {
        const pos = PIP_CORNERS[corner] || PIP_CORNERS["bottom-right"];
        tl.set("#face-pip", { x: pos.x, y: pos.y }, Math.max(0, atSec - 0.001));
        tl.to("#face-pip", { opacity: 1, scale: 1, duration: durationSec, ease: "back.out(1.4)" }, atSec);
      }

      function movePip(corner, atSec, durationSec = 0.42) {
        const pos = PIP_CORNERS[corner];
        if (!pos) return;
        tl.to("#face-pip", { x: pos.x, y: pos.y, duration: durationSec, ease: "power3.inOut" }, atSec);
      }

      function hidePip(atSec, durationSec = 0.2) {
        tl.to("#face-pip", { opacity: 0, scale: 0.65, duration: durationSec, ease: "power2.in" }, atSec);
      }

      // Build punchy word-highlighted kinetic captions directly from context.json projected timings.
      const layer = document.getElementById("captions-layer");
      const words = Array.isArray(ctx.words) ? ctx.words : [];
      const chunks = [];
      let buf = [];
      for (const word of words) {
        const prev = buf[buf.length - 1];
        const gap = prev ? word.startMs - prev.endMs : 0;
        const endedSentence = prev ? /[.!?]["'”’)]*$/.test(String(prev.punctuatedText).trim()) : false;
        if (buf.length >= 3 || (prev && gap > 550) || endedSentence) {
          chunks.push(buf);
          buf = [];
        }
        buf.push(word);
      }
      if (buf.length) chunks.push(buf);

      chunks.forEach((group, ci) => {
        const line = document.createElement("div");
        line.className = "caption-line";
        line.id = "cap-" + ci;
        const spans = group.map((w, wi) => {
          const span = document.createElement("span");
          span.className = "caption-word";
          span.id = "cap-" + ci + "-w-" + wi;
          span.textContent = w.punctuatedText;
          line.appendChild(span);
          return { el: span, start: w.startMs / 1000, end: Math.max(w.endMs, w.startMs + 60) / 1000 };
        });
        layer.appendChild(line);

        const lineStart = spans[0].start;
        const lineEnd = spans[spans.length - 1].end;
        const nextStart = ci + 1 < chunks.length ? chunks[ci + 1][0].startMs / 1000 : Number.POSITIVE_INFINITY;
        const safeNext = Number.isFinite(nextStart) ? nextStart : lineEnd + 0.1;
        const hardKillAt = Math.max(lineStart + 0.06, Math.min(lineEnd + 0.08, safeNext - 0.004));
        const fadeOutDur = Math.max(0.02, Math.min(0.07, (hardKillAt - lineStart) * 0.3));
        const fadeOutAt = Math.max(lineStart + 0.04, hardKillAt - fadeOutDur);

        tl.set(line, { visibility: "visible" }, lineStart);
        tl.fromTo(line, { opacity: 0, y: 10, scale: 0.92 }, { opacity: 1, y: 0, scale: 1, duration: 0.11, ease: "back.out(1.6)" }, lineStart);
        tl.to(line, { opacity: 0, duration: fadeOutDur, ease: "power2.in" }, fadeOutAt);
        tl.set(line, { opacity: 0, visibility: "hidden" }, hardKillAt);

        spans.forEach((s) => {
          const wordEnd = Math.max(s.start + 0.03, Math.min(s.end, hardKillAt - 0.01));
          tl.to(s.el, { color: "#facc15", scale: 1.12, y: -2, duration: 0.07, ease: "power2.out" }, s.start);
          tl.to(s.el, { color: "#ffffff", scale: 1, y: 0, duration: 0.07, ease: "power2.in" }, wordEnd);
        });
      });

      window.__timelines = window.__timelines || {};
      window.__timelines["root"] = tl;
      tl.seek(0);
    </script>
  </body>
</html>
`;
  }

  // Default "overlay" template: transparent punchy kinetic word-highlighted captions + safe-zone layout.
  const strokePx = Math.max(2, Math.round(baseFontPx * 0.075));
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=${w}, height=${h}" />
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Montserrat:wght@800;900&display=swap" />
    <script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
    <script src="./context.js"></script>
    <style>
      :root {
        --safe-top: ${safeTopPct}%;
        --safe-bottom: ${safeBottomPct}%;
        --safe-right: ${safeRightPct}%;
        --safe-left: ${safeLeftPct}%;
        --accent: #facc15;
        --ink: #ffffff;
        --outline: #0b1120;
      }
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body {
        width: ${w}px;
        height: ${h}px;
        overflow: hidden;
        background: transparent;
        font-family: "Montserrat", system-ui, -apple-system, "Segoe UI", sans-serif;
      }
      #root {
        position: relative;
        width: 100%;
        height: 100%;
        background: transparent;
      }
      #captions-layer {
        position: absolute;
        left: 6%;
        right: 6%;
        bottom: ${overlayCaptionBottomCss};
        display: flex;
        justify-content: center;
        align-items: flex-end;
        pointer-events: none;
        overflow: visible;
      }
      .caption-line {
        position: absolute;
        bottom: 0;
        max-width: 100%;
        display: inline-flex;
        flex-wrap: wrap;
        justify-content: center;
        align-items: center;
        gap: 0.4em;
        padding: 0.14em 0.28em;
        overflow: visible;
        color: var(--ink);
        font-size: ${baseFontPx}px;
        font-weight: 900;
        letter-spacing: -0.02em;
        line-height: 1.15;
        text-align: center;
        opacity: 0;
        visibility: hidden;
      }
      .caption-word {
        display: inline-block;
        padding: 0.04em 0.14em;
        border-radius: 8px;
        color: var(--ink);
        -webkit-text-stroke: ${strokePx}px var(--outline);
        paint-order: stroke fill;
        text-shadow: 0 3px 10px rgba(0, 0, 0, 0.72), 0 1px 2px rgba(0, 0, 0, 0.9);
        transform-origin: center bottom;
      }
    </style>
  </head>
  <body>
    <div
      id="root"
      data-composition-id="root"
      data-start="0"
      data-duration="${durationSec}"
      data-width="${w}"
      data-height="${h}"
      data-fps="${fps}"
    >
      <div
        id="captions-layer"
        class="clip"
        data-start="0"
        data-duration="${durationSec}"
        data-track-index="0"
        data-track-kind="captions"
      ></div>
    </div>

    <script>
      const ctx = window.__VEH_CONTEXT || { durationMs: ${context.durationMs}, words: [] };
      const tl = gsap.timeline({ paused: true });
      const layer = document.getElementById("captions-layer");
      const words = Array.isArray(ctx.words) ? ctx.words : [];

      const chunks = [];
      let buf = [];
      for (const word of words) {
        const prev = buf[buf.length - 1];
        const gap = prev ? word.startMs - prev.endMs : 0;
        const endedSentence = prev ? /[.!?]["'”’)]*$/.test(String(prev.punctuatedText).trim()) : false;
        if (buf.length >= 3 || (prev && gap > 550) || endedSentence) {
          chunks.push(buf);
          buf = [];
        }
        buf.push(word);
      }
      if (buf.length) chunks.push(buf);

      if (chunks.length === 0) {
        const empty = document.createElement("div");
        empty.className = "caption-line";
        empty.textContent = ctx.compositionName || "Overlay";
        layer.appendChild(empty);
        tl.set(empty, { visibility: "visible" }, 0);
        tl.fromTo(empty, { opacity: 0, y: 12 }, { opacity: 1, y: 0, duration: 0.3 }, 0);
      } else {
        chunks.forEach((group, ci) => {
          const line = document.createElement("div");
          line.className = "caption-line";
          line.id = "cap-" + ci;
          const spans = group.map((w, wi) => {
            const span = document.createElement("span");
            span.className = "caption-word";
            span.id = "cap-" + ci + "-w-" + wi;
            span.textContent = w.punctuatedText;
            line.appendChild(span);
            return { el: span, start: w.startMs / 1000, end: Math.max(w.endMs, w.startMs + 60) / 1000 };
          });
          layer.appendChild(line);

          const lineStart = spans[0].start;
          const lineEnd = spans[spans.length - 1].end;
          const nextStart = ci + 1 < chunks.length ? chunks[ci + 1][0].startMs / 1000 : Number.POSITIVE_INFINITY;
          const safeNext = Number.isFinite(nextStart) ? nextStart : lineEnd + 0.1;
          const hardKillAt = Math.max(lineStart + 0.06, Math.min(lineEnd + 0.08, safeNext - 0.004));
          const fadeOutDur = Math.max(0.02, Math.min(0.07, (hardKillAt - lineStart) * 0.3));
          const fadeOutAt = Math.max(lineStart + 0.04, hardKillAt - fadeOutDur);

          tl.set(line, { visibility: "visible" }, lineStart);
          tl.fromTo(line, { opacity: 0, y: 10, scale: 0.92 }, { opacity: 1, y: 0, scale: 1, duration: 0.11, ease: "back.out(1.6)" }, lineStart);
          tl.to(line, { opacity: 0, duration: fadeOutDur, ease: "power2.in" }, fadeOutAt);
          tl.set(line, { opacity: 0, visibility: "hidden" }, hardKillAt);

          spans.forEach((s) => {
            const wordEnd = Math.max(s.start + 0.03, Math.min(s.end, hardKillAt - 0.01));
            tl.to(s.el, { color: "#facc15", scale: 1.12, y: -2, duration: 0.07, ease: "power2.out" }, s.start);
            tl.to(s.el, { color: "#ffffff", scale: 1, y: 0, duration: 0.07, ease: "power2.in" }, wordEnd);
          });
        });
      }

      window.__timelines = window.__timelines || {};
      window.__timelines["root"] = tl;
      tl.seek(0);
    </script>
  </body>
</html>
`;
}
