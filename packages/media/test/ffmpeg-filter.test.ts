import { describe, expect, it } from "vitest";
import { defaultRenderOptions } from "@shilp/core";
import {
  buildLoudnormMeasureFilterGraph,
  buildRoughCutFilterGraph,
  computeSafeFfmpegThreads,
  parseLoudnormJson,
  resolveDisplayDimensions,
} from "../src/index.js";

describe("FFmpeg filter_complex builder", () => {
  it("builds single-segment graph with loudness normalization on, two-pass linear, and off", () => {
    const seg = [
      { index: 0, startMs: 100, endMs: 1500, durationMs: 1400, wordIds: ["w0001"] },
    ];

    const normalized = buildRoughCutFilterGraph(
      seg,
      3000,
      defaultRenderOptions({ normalizeAudio: true }),
      { targetFps: 30 },
    );
    expect(normalized.filterComplex).toContain(
      "trim=start=0.1000:end=1.5000,setpts=PTS-STARTPTS,fps=30[vout]",
    );
    expect(normalized.filterComplex).toContain(
      "loudnorm=I=-14:TP=-1.5:LRA=11,atrim=duration=1.4000,asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.0150,afade=t=out:st=1.3600:d=0.0400[aout]",
    );
    expect(normalized.filterComplex).not.toContain("acrossfade");

    const twoPass = buildRoughCutFilterGraph(
      seg,
      3000,
      defaultRenderOptions({ normalizeAudio: true }),
      {
        loudnorm: {
          inputI: "-24.5",
          inputTp: "-5.1",
          inputLra: "6.2",
          inputThresh: "-35.0",
          targetOffset: "0.4",
        },
      },
    );
    expect(twoPass.filterComplex).toContain(
      "measured_I=-24.5:measured_TP=-5.1:measured_LRA=6.2:measured_thresh=-35.0:offset=0.4:linear=true,atrim=duration=1.4000,asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.0150,afade=t=out:st=1.3600:d=0.0400[aout]",
    );

    const raw = buildRoughCutFilterGraph(
      seg,
      3000,
      defaultRenderOptions({ normalizeAudio: false }),
    );
    expect(raw.filterComplex).not.toContain("loudnorm");
    expect(raw.filterComplex).toContain("[aout]");
  });

  it("builds multi-segment graph with 20ms equal-power qsin acrossfade and drift-compensated audio bounds", () => {
    const segs = [
      { index: 0, startMs: 200, endMs: 1000, durationMs: 800, wordIds: ["w0001"] },
      { index: 1, startMs: 1500, endMs: 2500, durationMs: 1000, wordIds: ["w0003"] },
      { index: 2, startMs: 3000, endMs: 3800, durationMs: 800, wordIds: ["w0005"] },
    ];

    const built = buildRoughCutFilterGraph(
      segs,
      4000,
      defaultRenderOptions({ crossfadeMs: 20, normalizeAudio: true }),
      { targetFps: 30, audioInputIndex: 1 },
    );

    // Single-pass O(1)-RAM select + setpts references [0:v] exactly once (no split/concat video buffer)
    expect(built.filterComplex.match(/\[0:v\]/g)).toHaveLength(1);
    expect(built.filterComplex).not.toContain("concat=n=3:v=1:a=0");
    expect(built.filterComplex).toContain(
      "[0:v]select='gte(t,0.2000)*lt(t,1.0000)+gte(t,1.5000)*lt(t,2.5000)+gte(t,3.0000)*lte(t,3.8000)',setpts='(T-(0.2000*gte(T,0.2000)*lt(T,1.0000)+0.7000*gte(T,1.5000)*lt(T,2.5000)+1.2000*gte(T,3.0000)*lte(T,3.8000)))/TB',fps=30[vout]",
    );
    // Audio reads from decoupled [1:a] input with drift-compensated crossfade bounds
    expect(built.filterComplex).toContain("[1:a]atrim=start=0.2000:end=1.0100");
    expect(built.filterComplex).toContain("[1:a]atrim=start=1.4900:end=2.5100");
    expect(built.filterComplex).toContain("[1:a]atrim=start=2.9900:end=3.8000");
    expect(built.filterComplex).toContain(
      "[a0][a1]acrossfade=d=0.0200:c1=qsin:c2=qsin[ax1]",
    );
    expect(built.filterComplex).toContain(
      "[ax1][a2]acrossfade=d=0.0200:c1=qsin:c2=qsin[amixed]",
    );
    expect(built.filterComplex).toContain(
      "loudnorm=I=-14:TP=-1.5:LRA=11,atrim=duration=2.6000,asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.0150,afade=t=out:st=2.5600:d=0.0400[aout]",
    );

    const pass1 = buildLoudnormMeasureFilterGraph(
      segs,
      4000,
      defaultRenderOptions({ crossfadeMs: 20, normalizeAudio: true }),
    );
    expect(pass1).toContain("print_format=json[ameasured]");

    const parsed = parseLoudnormJson(`
[Parsed_loudnorm_2 @ 0x1] {
  "input_i" : "-23.10",
  "input_tp" : "-4.50",
  "input_lra" : "5.40",
  "input_thresh" : "-33.20",
  "target_offset" : "0.12"
}
`);
    expect(parsed).toEqual({
      inputI: "-23.10",
      inputTp: "-4.50",
      inputLra: "5.40",
      inputThresh: "-33.20",
      targetOffset: "0.12",
    });
  });

  it("caps FFmpeg thread counts safely for desktop headroom and honors SHILP_FFMPEG_THREADS", () => {
    expect(computeSafeFfmpegThreads(2, "")).toBe(1);
    expect(computeSafeFfmpegThreads(4, "")).toBe(2);
    expect(computeSafeFfmpegThreads(8, "")).toBe(4);
    expect(computeSafeFfmpegThreads(16, "")).toBe(8);
    expect(computeSafeFfmpegThreads(64, "")).toBe(8);
    expect(computeSafeFfmpegThreads(16, "3")).toBe(3);
  });

  it("swaps width/height for rotated smartphone streams (±90/±270) and supports Lanczos scaleTo in rough-cut graph", () => {
    expect(
      resolveDisplayDimensions({
        width: 3840,
        height: 2160,
        side_data_list: [{ side_data_type: "Display Matrix", rotation: 90 }],
      }),
    ).toEqual({ width: 2160, height: 3840, rotation: 90 });

    expect(
      resolveDisplayDimensions({
        width: 3840,
        height: 2160,
        tags: { rotate: "-90" },
      }),
    ).toEqual({ width: 2160, height: 3840, rotation: -90 });

    expect(
      resolveDisplayDimensions({
        width: 3840,
        height: 2160,
        side_data_list: [{ rotation: 180 }],
      }),
    ).toEqual({ width: 3840, height: 2160, rotation: 180 });

    const scaled = buildRoughCutFilterGraph(
      [
        { index: 0, startMs: 0, endMs: 1000, durationMs: 1000, wordIds: ["w1"] },
        { index: 1, startMs: 2000, endMs: 3000, durationMs: 1000, wordIds: ["w2"] },
      ],
      4000,
      defaultRenderOptions(),
      { targetFps: 30, scaleTo: { width: 1080, height: 1920 } },
    );
    expect(scaled.filterComplex).toContain(
      "scale=1080:1920:flags=lanczos,setsar=1,fps=30[vout]",
    );
  });
});
