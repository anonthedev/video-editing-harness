import { describe, expect, it } from "vitest";
import {
  buildCaptionChunks,
  buildHyperframesContext,
  computeWorkingDimensions,
  HYPERFRAMES_BOUNDARY_ERROR,
  isSupportedHyperframesNodeVersion,
  renderHyperframesTemplateHtml,
  sanitizeCompositionName,
  type FaceTrackDocument,
  type TranscriptDocument,
  type VersionNode,
} from "../src/index.js";

const sampleBaseVersion: VersionNode = {
  id: "v1",
  parentId: "v0",
  createdAt: "2026-12-29T00:00:00.000Z",
  kind: "rough_cut",
  videoPath: "versions/v1/output.mp4",
  metadata: {
    durationMs: 4200,
    width: 1080,
    height: 1920,
    fps: 30,
    hasAudio: true,
  },
  stateFiles: ["edl.json", "segments.json"],
  transcriptAligned: true,
};

const sampleTranscript: TranscriptDocument = {
  version: 1,
  provider: "stub",
  model: "test",
  durationMs: 4200,
  words: [
    {
      id: "w0001",
      index: 0,
      text: "hello",
      punctuatedText: "Hello",
      startMs: 100,
      endMs: 450,
      confidence: 0.99,
      isFiller: false,
    },
    {
      id: "w0002",
      index: 1,
      text: "world",
      punctuatedText: "world.",
      startMs: 460,
      endMs: 900,
      confidence: 0.99,
      isFiller: false,
    },
    {
      id: "w0003",
      index: 2,
      text: "demo",
      punctuatedText: "Demo",
      startMs: 1800,
      endMs: 2200,
      confidence: 0.99,
      isFiller: false,
    },
  ],
  gaps: [],
};

const sampleFaces: FaceTrackDocument = {
  version: 1,
  model: "yunet-2023mar",
  sourceWidth: 1080,
  sourceHeight: 1920,
  durationMs: 4200,
  sampleFps: 4,
  frames: [],
  tracks: [
    {
      trackId: "f1",
      frameCount: 16,
      firstSeenMs: 0,
      lastSeenMs: 4000,
      coverageRatio: 1,
      meanArea: 0.14,
      medianCenterX: 0.48,
      medianCenterY: 0.34,
      travelX: 0.02,
      travelY: 0.01,
    },
  ],
  primaryTrackId: "f1",
};

describe("HyperFrames core context, slug validation, and templates", () => {
  it("validates composition slugs and minimum Node.js version checks", () => {
    expect(sanitizeCompositionName(undefined)).toBe("main");
    expect(sanitizeCompositionName("  Demo_1-PiP ")).toBe("demo_1-pip");
    expect(() => sanitizeCompositionName("../escape")).toThrow(
      HYPERFRAMES_BOUNDARY_ERROR,
    );
    expect(() => sanitizeCompositionName("a/b")).toThrow(
      HYPERFRAMES_BOUNDARY_ERROR,
    );
    expect(() => sanitizeCompositionName("bad name!")).toThrow(
      /Invalid composition name/,
    );

    expect(isSupportedHyperframesNodeVersion("22.16.0")).toBe(false);
    expect(isSupportedHyperframesNodeVersion("v22.18.9")).toBe(false);
    expect(isSupportedHyperframesNodeVersion("22.19.0")).toBe(true);
    expect(isSupportedHyperframesNodeVersion("v24.4.1")).toBe(true);
  });

  it("builds context.json with projected timings, face anchor, assets, and handles missing transcript/faces cleanly", () => {
    const ctx = buildHyperframesContext({
      compositionName: "demo",
      baseVersion: sampleBaseVersion,
      transcript: sampleTranscript,
      transcriptAligned: true,
      sourceDurationMs: 6500,
      faceTrack: sampleFaces,
      assets: [
        {
          category: "web",
          fileName: "app.mp4",
          mediaPath: "./media/assets/web/app.mp4",
          assetKind: "video",
          width: 478,
          height: 850,
          durationMs: 12000,
        },
      ],
    });

    expect(ctx.versionId).toBe("v1");
    expect(ctx.width).toBe(1080);
    expect(ctx.height).toBe(1920);
    expect(ctx.words).toHaveLength(3);
    expect(ctx.face).toMatchObject({
      trackId: "f1",
      medianCenterX: 0.48,
      medianCenterY: 0.34,
    });
    expect(ctx.assets).toHaveLength(1);

    const chunks = buildCaptionChunks(ctx.words);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]!.words.map((w) => w.text)).toEqual(["Hello", "world."]);
    expect(chunks[1]!.words.map((w) => w.text)).toEqual(["Demo"]);

    // Missing transcript & faces still produce a valid context
    const bare = buildHyperframesContext({
      compositionName: "intro",
      baseVersion: sampleBaseVersion,
      durationMsOverride: 2500,
    });
    expect(bare.words).toEqual([]);
    expect(bare.gaps).toEqual([]);
    expect(bare.face).toBeNull();
    expect(bare.durationMs).toBe(2500);

    // Templates emit valid HyperFrames HTML with data-composition-id="root" and window.__timelines
    for (const template of ["overlay", "pip", "blank"] as const) {
      const html = renderHyperframesTemplateHtml(template, ctx);
      expect(html).toContain('data-composition-id="root"');
      expect(html).toContain('window.__timelines["root"] = tl');
      expect(html).toContain('src="./context.js"');
    }

    const overlayHtml = renderHyperframesTemplateHtml("overlay", ctx);
    expect(overlayHtml).toContain("background: transparent;");
    expect(overlayHtml).toContain("--safe-bottom: 20%;");

    const pipHtml = renderHyperframesTemplateHtml("pip", ctx);
    expect(pipHtml).toContain("border-radius: 50%;");
    expect(pipHtml).toContain("object-position: 48% 34%;");
    expect(pipHtml).toContain("./media/assets/web/app.mp4");
    expect(pipHtml).toContain("function movePip(");

    // Working-resolution helper caps >1080p (4K) to crisp 1080p and leaves <=1080p untouched
    expect(computeWorkingDimensions(2160, 3840)).toEqual({
      width: 1080,
      height: 1920,
      scaled: true,
    });
    expect(computeWorkingDimensions(3840, 2160)).toEqual({
      width: 1920,
      height: 1080,
      scaled: true,
    });
    expect(computeWorkingDimensions(1080, 1920)).toEqual({
      width: 1080,
      height: 1920,
      scaled: false,
    });
    expect(computeWorkingDimensions(478, 850)).toEqual({
      width: 478,
      height: 850,
      scaled: false,
    });
    expect(computeWorkingDimensions(2160, 3840, 0)).toEqual({
      width: 2160,
      height: 3840,
      scaled: false,
    });

    const fourKBase: VersionNode = {
      ...sampleBaseVersion,
      metadata: { ...sampleBaseVersion.metadata, width: 2160, height: 3840 },
    };
    const fourKCtx = buildHyperframesContext({
      compositionName: "fourk",
      baseVersion: fourKBase,
    });
    expect(fourKCtx.width).toBe(1080);
    expect(fourKCtx.height).toBe(1920);
  });
});
