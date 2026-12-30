import { describe, expect, it } from "vitest";
import {
  buildClipAssemblyFilterGraph,
  resolveAssemblyTargetDimensions,
} from "../src/index.js";

describe("multi-clip timeline normalization & filtergraph builder", () => {
  it("caps 4K working targets to 1080p short edge while preserving source when maxShortEdge=0", () => {
    const working = resolveAssemblyTargetDimensions(
      [
        {
          index: 0,
          width: 2160,
          height: 3840,
          fps: 29.97,
          durationMs: 4000,
          hasAudio: true,
        },
      ],
      { maxShortEdge: 1080 },
    );
    expect(working).toEqual({ width: 1080, height: 1920, fps: 30 });

    const native = resolveAssemblyTargetDimensions(
      [
        {
          index: 0,
          width: 2160,
          height: 3840,
          fps: 60,
          durationMs: 4000,
          hasAudio: true,
        },
      ],
      { maxShortEdge: 0 },
    );
    expect(native).toEqual({ width: 2160, height: 3840, fps: 60 });
  });

  it("normalizes mismatched clips, synthesizes silence for mute clips, and applies trim bounds", () => {
    const built = buildClipAssemblyFilterGraph(
      [
        {
          index: 0,
          width: 1080,
          height: 1920,
          fps: 30,
          durationMs: 5000,
          hasAudio: true,
          inMs: 500,
          outMs: 3500,
        },
        {
          index: 1,
          width: 1920,
          height: 1080,
          fps: 24,
          durationMs: 2500,
          hasAudio: false,
        },
      ],
      { maxShortEdge: 1080 },
    );

    expect(built.targetWidth).toBe(1080);
    expect(built.targetHeight).toBe(1920);
    expect(built.targetFps).toBe(30);
    expect(built.estimatedDurationMs).toBe(5500);
    expect(built.videoOutLabel).toBe("[vout]");
    expect(built.audioOutLabel).toBe("[aout]");

    // Clip 0 trimmed 0.5s..3.5s
    expect(built.filterComplex).toContain("trim=start=0.500:end=3.500");
    expect(built.filterComplex).toContain("atrim=start=0.500:end=3.500");
    // Clip 1 normalized & padded to 1080x1920 + synthetic stereo silence
    expect(built.filterComplex).toContain(
      "scale=1080:1920:force_original_aspect_ratio=decrease",
    );
    expect(built.filterComplex).toContain("pad=1080:1920:(ow-iw)/2:(oh-ih)/2");
    expect(built.filterComplex).toContain("anullsrc=r=48000:cl=stereo");
    expect(built.filterComplex).toContain("[v0][a0][v1][a1]concat=n=2:v=1:a=1[vout][aout]");
  });
});
