import { describe, expect, it } from "vitest";
import {
  buildFaceTrackDocument,
  buildFfmpegCropExpression,
  evaluateCropAtTimeMs,
  NO_FACE_FALLBACK_WARNING,
  planFaceCrop,
} from "../src/index.js";

describe("core face tracking and crop planning", () => {
  it("links persistent tracks across frames, ranks dominant speaker, and handles empty frames", () => {
    const doc = buildFaceTrackDocument({
      model: "yunet-2023mar",
      sourceWidth: 1920,
      sourceHeight: 1080,
      durationMs: 2000,
      sampleFps: 4,
      rawFrames: [
        {
          index: 0,
          timeMs: 0,
          detections: [
            // Dominant larger speaker on the left
            { score: 0.95, box: { x: 0.2, y: 0.2, width: 0.2, height: 0.3 } },
            // Smaller background face on the right
            { score: 0.85, box: { x: 0.75, y: 0.3, width: 0.08, height: 0.12 } },
          ],
        },
        {
          index: 1,
          timeMs: 250,
          detections: [
            { score: 0.94, box: { x: 0.21, y: 0.2, width: 0.2, height: 0.3 } },
            { score: 0.84, box: { x: 0.76, y: 0.31, width: 0.08, height: 0.12 } },
          ],
        },
        {
          index: 2,
          timeMs: 500,
          detections: [],
        },
        {
          index: 3,
          timeMs: 750,
          detections: [
            { score: 0.93, box: { x: 0.22, y: 0.2, width: 0.2, height: 0.3 } },
          ],
        },
      ],
    });

    expect(doc.tracks).toHaveLength(2);
    expect(doc.primaryTrackId).toBe("f1");
    expect(doc.tracks[0]!.trackId).toBe("f1");
    expect(doc.tracks[0]!.frameCount).toBe(3);
    expect(doc.tracks[1]!.trackId).toBe("f2");
    expect(doc.tracks[1]!.frameCount).toBe(2);

    const emptyDoc = buildFaceTrackDocument({
      model: "yunet-2023mar",
      sourceWidth: 1920,
      sourceHeight: 1080,
      durationMs: 1000,
      sampleFps: 4,
      rawFrames: [
        { index: 0, timeMs: 0, detections: [] },
        { index: 1, timeMs: 250, detections: [] },
      ],
    });
    expect(emptyDoc.primaryTrackId).toBeNull();
    expect(emptyDoc.tracks).toEqual([]);
  });

  it("chooses static vs smooth_follow in auto mode, interpolates occlusions, anchors eye-line, zooms, and clamps bounds", () => {
    // 1. Nearly stationary speaker (< 6% travel) -> static in auto mode, preserves source aspect by default
    const stillDoc = buildFaceTrackDocument({
      model: "yunet-2023mar",
      sourceWidth: 1920,
      sourceHeight: 1080,
      durationMs: 1000,
      sampleFps: 4,
      rawFrames: [0, 250, 500, 750].map((timeMs, index) => ({
        index,
        timeMs,
        detections: [
          {
            score: 0.95,
            box: { x: 0.4 + index * 0.005, y: 0.2, width: 0.16, height: 0.28 },
            landmarks: {
              rightEye: { x: 0.45 + index * 0.005, y: 0.3 },
              leftEye: { x: 0.51 + index * 0.005, y: 0.3 },
              nose: { x: 0.48 + index * 0.005, y: 0.35 },
              rightMouth: { x: 0.46 + index * 0.005, y: 0.41 },
              leftMouth: { x: 0.5 + index * 0.005, y: 0.41 },
            },
          },
        ],
      })),
    });

    const sourceZoomPlan = planFaceCrop(stillDoc, { zoom: 1.5 });
    expect(sourceZoomPlan.aspect).toBe("source");
    expect(sourceZoomPlan.resolvedMode).toBe("static");
    expect(sourceZoomPlan.outputWidth).toBe(1920);
    expect(sourceZoomPlan.outputHeight).toBe(1080);
    expect(sourceZoomPlan.cropWidth).toBe(1280);
    expect(sourceZoomPlan.cropHeight).toBe(720);
    expect(sourceZoomPlan.keyframes).toHaveLength(1);
    // Eye line at y=0.30*1080=324, anchored at 35% of 720px = 252 -> crop y ~= 72
    expect(sourceZoomPlan.keyframes[0]!.y).toBeGreaterThanOrEqual(60);
    expect(sourceZoomPlan.keyframes[0]!.y).toBeLessThanOrEqual(85);

    // 2. Moving speaker across landscape frame with an interior occlusion -> smooth_follow in 9:16
    const movingFrames = Array.from({ length: 16 }, (_, index) => {
      const timeMs = index * 250;
      // Occlude frames 6 and 7
      if (index === 6 || index === 7) {
        return { index, timeMs, detections: [] };
      }
      const x = 0.1 + (index / 15) * 0.65;
      return {
        index,
        timeMs,
        detections: [
          {
            score: 0.92,
            box: { x, y: 0.2, width: 0.14, height: 0.25 },
          },
        ],
      };
    });
    const movingDoc = buildFaceTrackDocument({
      model: "yunet-2023mar",
      sourceWidth: 1920,
      sourceHeight: 1080,
      durationMs: 4000,
      sampleFps: 4,
      rawFrames: movingFrames,
    });

    const verticalPlan = planFaceCrop(movingDoc, {
      aspect: "9:16",
      mode: "auto",
      zoom: 1.0,
    });
    expect(verticalPlan.resolvedMode).toBe("smooth_follow");
    expect(verticalPlan.outputWidth).toBe(1080);
    expect(verticalPlan.outputHeight).toBe(1920);
    expect(verticalPlan.cropWidth).toBe(608); // Math.round(1080 * 9 / 16 = 607.5) = 608 (even)
    expect(verticalPlan.cropHeight).toBe(1080);
    expect(verticalPlan.keyframes.length).toBeGreaterThan(2);

    // Verify all keyframes stay strictly within source bounds and pan left -> right
    const maxX = 1920 - verticalPlan.cropWidth;
    for (const kf of verticalPlan.keyframes) {
      expect(kf.x).toBeGreaterThanOrEqual(0);
      expect(kf.x).toBeLessThanOrEqual(maxX);
      expect(kf.y).toBe(0);
    }
    expect(verticalPlan.keyframes[verticalPlan.keyframes.length - 1]!.x).toBeGreaterThan(
      verticalPlan.keyframes[0]!.x + 300,
    );

    // Verify smooth interpolation during the occluded window (1500ms-1750ms)
    const midCrop = evaluateCropAtTimeMs(verticalPlan, 1625);
    expect(midCrop.x).toBeGreaterThan(verticalPlan.keyframes[0]!.x);
    expect(midCrop.x).toBeLessThan(
      verticalPlan.keyframes[verticalPlan.keyframes.length - 1]!.x,
    );
  });

  it("falls back to centered crop on no-face videos and rejects invalid trackId, aspect, or zoom", () => {
    const noFaceDoc = buildFaceTrackDocument({
      model: "yunet-2023mar",
      sourceWidth: 1920,
      sourceHeight: 1080,
      durationMs: 1000,
      sampleFps: 4,
      rawFrames: [{ index: 0, timeMs: 0, detections: [] }],
    });

    const fallback = planFaceCrop(noFaceDoc, { aspect: "9:16" });
    expect(fallback.trackId).toBeNull();
    expect(fallback.resolvedMode).toBe("static");
    expect(fallback.warning).toBe(NO_FACE_FALLBACK_WARNING);
    expect(fallback.keyframes[0]!.x).toBe(Math.round((1920 - fallback.cropWidth) / 2));

    expect(() => planFaceCrop(noFaceDoc, { trackId: "f99" })).toThrow(
      "Unknown face track id: f99.",
    );
    expect(() => planFaceCrop(noFaceDoc, { aspect: "bad-aspect" })).toThrow(
      /Invalid aspect ratio/,
    );
    expect(() => planFaceCrop(noFaceDoc, { zoom: 0.5 })).toThrow(
      /Zoom factor must be between 1.0 and 3.0/,
    );
    expect(() => planFaceCrop(noFaceDoc, { zoom: 4.0 })).toThrow(
      /Zoom factor must be between 1.0 and 3.0/,
    );
  });

  it("builds static and piecewise-linear FFmpeg crop filter expressions", () => {
    const staticExpr = buildFfmpegCropExpression({
      aspect: "9:16",
      requestedMode: "static",
      resolvedMode: "static",
      zoom: 1,
      eyeLineRatio: 0.35,
      trackId: "f1",
      sourceWidth: 1920,
      sourceHeight: 1080,
      cropWidth: 606,
      cropHeight: 1080,
      outputWidth: 1080,
      outputHeight: 1920,
      keyframes: [{ timeMs: 0, x: 400, y: 0 }],
    });
    expect(staticExpr).toBe(
      "crop=606:1080:400:0,scale=1080:1920:flags=lanczos,setsar=1",
    );

    const dynamicExpr = buildFfmpegCropExpression({
      aspect: "9:16",
      requestedMode: "smooth_follow",
      resolvedMode: "smooth_follow",
      zoom: 1,
      eyeLineRatio: 0.35,
      trackId: "f1",
      sourceWidth: 1920,
      sourceHeight: 1080,
      cropWidth: 606,
      cropHeight: 1080,
      outputWidth: 1080,
      outputHeight: 1920,
      keyframes: [
        { timeMs: 0, x: 100, y: 0 },
        { timeMs: 1000, x: 500, y: 0 },
        { timeMs: 2000, x: 900, y: 0 },
      ],
    });
    expect(dynamicExpr).toContain("crop=w=606:h=1080:x='if(lt(t,1),");
    expect(dynamicExpr).toContain("y='0'");
    expect(dynamicExpr).toContain("scale=1080:1920:flags=lanczos,setsar=1");
  });
});
