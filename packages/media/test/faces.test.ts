import { existsSync } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  decodeYuNetOutputs,
  FFMPEG_PROTECTED_PATH_ERROR,
  probeVideoMetadata,
  reframeVideo,
  renderContactSheet,
  runProcess,
  trackFaces,
  YuNetFaceDetector,
  type FaceDetector,
} from "../src/index.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

async function createLandscapeTestMp4(
  outPath: string,
  durationSec = 3,
): Promise<void> {
  await runProcess("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    `testsrc2=duration=${durationSec}:size=640x360:rate=25`,
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=440:duration=${durationSec}:sample_rate=48000`,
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

describe("YuNet face detection, reframing, and contact sheets", () => {
  it("decodes synthetic YuNet multi-scale outputs, applies sqrt(cls*obj) and NMS, and maps unpadded coordinates", () => {
    // 640x640 input with unpadded landscape content 640x360
    const stride = 32;
    const gridW = 640 / stride; // 20
    const gridH = 640 / stride; // 20
    const n = gridW * gridH;

    const cls32 = new Float32Array(n);
    const obj32 = new Float32Array(n);
    const bbox32 = new Float32Array(n * 4);
    const kps32 = new Float32Array(n * 10);

    // Cell (r=5, c=10) -> pixel center (320, 160), size 64x64 -> score sqrt(0.9 * 0.9) = 0.9
    const idxA = 5 * gridW + 10;
    cls32[idxA] = 0.9;
    obj32[idxA] = 0.9;
    bbox32[idxA * 4 + 0] = 0;
    bbox32[idxA * 4 + 1] = 0;
    bbox32[idxA * 4 + 2] = Math.log(2); // exp(ln 2)*32 = 64
    bbox32[idxA * 4 + 3] = Math.log(2);
    kps32[idxA * 10 + 0] = -0.3; // rightEye
    kps32[idxA * 10 + 1] = -0.2;
    kps32[idxA * 10 + 2] = 0.3; // leftEye
    kps32[idxA * 10 + 3] = -0.2;
    kps32[idxA * 10 + 4] = 0; // nose
    kps32[idxA * 10 + 5] = 0;
    kps32[idxA * 10 + 6] = -0.2;
    kps32[idxA * 10 + 7] = 0.3;
    kps32[idxA * 10 + 8] = 0.2;
    kps32[idxA * 10 + 9] = 0.3;

    // Heavily overlapping weaker box at cell (5, 10) neighbor -> should be suppressed by NMS
    const idxDup = 5 * gridW + 11;
    cls32[idxDup] = 0.7;
    obj32[idxDup] = 0.7;
    bbox32[idxDup * 4 + 0] = -0.8; // nearly same center as idxA
    bbox32[idxDup * 4 + 1] = 0;
    bbox32[idxDup * 4 + 2] = Math.log(2);
    bbox32[idxDup * 4 + 3] = Math.log(2);

    // Below threshold cell (sqrt(0.4 * 0.5) = 0.447 < 0.6) -> filtered out
    const idxLow = 2 * gridW + 2;
    cls32[idxLow] = 0.4;
    obj32[idxLow] = 0.5;

    const dets = decodeYuNetOutputs(
      {
        cls_32: { data: cls32 },
        obj_32: { data: obj32 },
        bbox_32: { data: bbox32 },
        kps_32: { data: kps32 },
      },
      {
        inputWidth: 640,
        inputHeight: 640,
        scaledWidth: 640,
        scaledHeight: 360,
      },
    );

    expect(dets).toHaveLength(1);
    const face = dets[0]!;
    expect(face.score).toBeCloseTo(0.9, 3);
    // x1 = (320 - 32)/640 = 0.45, y1 = (160 - 32)/360 = 0.3556
    expect(face.box.x).toBeCloseTo(0.45, 2);
    expect(face.box.y).toBeCloseTo(128 / 360, 2);
    expect(face.box.width).toBeCloseTo(64 / 640, 2);
    expect(face.box.height).toBeCloseTo(64 / 360, 2);
    expect(face.landmarks?.nose.x).toBeCloseTo(0.5, 2);
    expect(face.landmarks?.nose.y).toBeCloseTo(160 / 360, 2);
  });

  it("runs local YuNetFaceDetector offline via onnxruntime-node and caches faces.json", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "shilp-yunet-"));
    tempDirs.push(dir);
    const clip = path.join(dir, "sample.mp4");
    await createLandscapeTestMp4(clip, 1);

    const first = await trackFaces({
      videoPath: clip,
      sampleFps: 2,
      detector: new YuNetFaceDetector(),
    });
    expect(first.reusedExisting).toBe(false);
    expect(existsSync(first.facesJsonPath)).toBe(true);
    expect(first.faceTrack.model).toBe("yunet-2023mar");
    expect(first.faceTrack.frames.length).toBeGreaterThanOrEqual(2);

    const second = await trackFaces({
      videoPath: clip,
      sampleFps: 2,
      detector: new YuNetFaceDetector(),
    });
    expect(second.reusedExisting).toBe(true);

    const forced = await trackFaces({
      videoPath: clip,
      sampleFps: 2,
      force: true,
      detector: new YuNetFaceDetector(),
    });
    expect(forced.reusedExisting).toBe(false);
  });

  it("reframes a landscape MP4 to 9:16 with static and moving tracks, blocks overwriting source, and renders contact sheets", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "shilp-reframe-"));
    tempDirs.push(dir);
    const clip = path.join(dir, "talk.mp4");
    await createLandscapeTestMp4(clip, 3);

    // Moving face stub detector (pans from left to right across the 3s clip)
    const movingDetector: FaceDetector = {
      modelName: "stub-moving",
      async detectVideo(_videoPath, metadata, opts) {
        const fps = opts?.sampleFps ?? 4;
        const total = Math.max(4, Math.round((metadata.durationMs / 1000) * fps));
        return Array.from({ length: total }, (_, index) => {
          const u = index / Math.max(1, total - 1);
          return {
            index,
            timeMs: Math.round((index / fps) * 1000),
            detections: [
              {
                score: 0.96,
                box: { x: 0.1 + u * 0.65, y: 0.2, width: 0.15, height: 0.3 },
                landmarks: {
                  rightEye: { x: 0.15 + u * 0.65, y: 0.3 },
                  leftEye: { x: 0.2 + u * 0.65, y: 0.3 },
                  nose: { x: 0.175 + u * 0.65, y: 0.36 },
                  rightMouth: { x: 0.155 + u * 0.65, y: 0.42 },
                  leftMouth: { x: 0.195 + u * 0.65, y: 0.42 },
                },
              },
            ],
          };
        });
      },
    };

    // Dynamic smooth_follow 9:16 reframe
    const dynamicRes = await reframeVideo({
      videoPath: clip,
      aspect: "9:16",
      mode: "auto",
      detector: movingDetector,
    });
    expect(dynamicRes.width).toBe(1080);
    expect(dynamicRes.height).toBe(1920);
    expect(dynamicRes.plan.resolvedMode).toBe("smooth_follow");
    expect(dynamicRes.plan.keyframes.length).toBeGreaterThan(2);

    const dynamicMeta = await probeVideoMetadata(dynamicRes.outputPath, {
      requireAudio: true,
    });
    expect(dynamicMeta.width).toBe(1080);
    expect(dynamicMeta.height).toBe(1920);
    expect(dynamicMeta.hasAudio).toBe(true);

    // Static reframe keeping original aspect ratio with 1.25x zoom (branched off v0)
    const staticZoomRes = await reframeVideo({
      workspaceDir: dynamicRes.workspaceDir,
      baseVersionId: "v0",
      aspect: "source",
      mode: "static",
      zoom: 1.25,
      outputPath: "output/zoomed.mp4",
    });
    expect(staticZoomRes.width).toBe(640);
    expect(staticZoomRes.height).toBe(360);
    expect(staticZoomRes.plan.resolvedMode).toBe("static");

    // Refuse overwriting source video even if passed in allowedOutputPaths
    await expect(
      reframeVideo({
        workspaceDir: dynamicRes.workspaceDir,
        outputPath: clip,
        allowedOutputPaths: [clip],
      }),
    ).rejects.toThrow(FFMPEG_PROTECTED_PATH_ERROR);

    // Render contact sheet PNG with face boxes, crop rectangle, and 9:16 safe-zone overlays
    const sheet = await renderContactSheet({
      workspaceDir: dynamicRes.workspaceDir,
      cols: 3,
      rows: 2,
      aspect: "9:16",
      drawFaceBoxes: true,
      drawSafeZones: true,
    });
    expect(sheet.frameCount).toBe(6);
    expect(sheet.drewFaceBoxes).toBe(true);
    expect(sheet.drewCropBoxes).toBe(true);
    expect(sheet.drewSafeZones).toBe(true);
    const pngInfo = await stat(sheet.outputPath);
    expect(pngInfo.size).toBeGreaterThan(1000);

    // Explicit relative videoPath inside workspace must NOT be overridden by baseVersionId
    const explicitSheet = await renderContactSheet({
      workspaceDir: dynamicRes.workspaceDir,
      videoPath: "output/zoomed.mp4",
      baseVersionId: "v0",
      cols: 2,
      rows: 1,
    });
    expect(explicitSheet.videoPath).toBe(
      path.resolve(dynamicRes.workspaceDir, "output/zoomed.mp4"),
    );
  });
});
