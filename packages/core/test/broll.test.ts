import { describe, expect, it } from "vitest";
import {
  applyBrollOps,
  buildBrollFilterGraph,
  createInitialBrollDocument,
  EMPTY_BROLL_RENDER_ERROR,
  OVERLAPPING_BROLL_ERROR,
} from "../src/index.js";

describe("core B-roll plan and FFmpeg compositor graph", () => {
  it("applies add/update/remove/clear ops, sorts by startMs, and rejects overlaps or invalid windows", () => {
    const initial = createInitialBrollDocument();
    expect(initial.placements).toEqual([]);
    expect(initial.revision).toBe(0);

    // Add out of order; should sort by startMs
    const rev1 = applyBrollOps(
      initial,
      [
        {
          type: "add_clip",
          assetPath: "/tmp/card.png",
          startMs: 5000,
          endMs: 8000,
          layout: "card",
        },
        {
          type: "add_clip",
          assetPath: "/tmp/cut.mp4",
          startMs: 1000,
          endMs: 3500,
          layout: "cutaway",
        },
      ],
      { videoDurationMs: 10000, reason: "Add two B-roll clips" },
    );

    expect(rev1.revision).toBe(1);
    expect(rev1.placements.map((p) => p.startMs)).toEqual([1000, 5000]);
    expect(rev1.placements[0]!.assetKind).toBe("video");
    expect(rev1.placements[0]!.kenBurns).toBe(false);
    expect(rev1.placements[1]!.assetKind).toBe("image");
    expect(rev1.placements[1]!.kenBurns).toBe(true);

    // Update layout and volume
    const rev2 = applyBrollOps(rev1, [
      {
        type: "update_clip",
        id: rev1.placements[0]!.id,
        layout: "split",
        brollVolume: 0.25,
      },
    ]);
    expect(rev2.placements[0]!.layout).toBe("split");
    expect(rev2.placements[0]!.brollVolume).toBe(0.25);

    // Reject overlapping placement
    expect(() =>
      applyBrollOps(rev2, [
        {
          type: "add_clip",
          assetPath: "/tmp/overlap.mp4",
          startMs: 3000,
          endMs: 4500,
        },
      ]),
    ).toThrow(OVERLAPPING_BROLL_ERROR);

    // Reject invalid range (endMs <= startMs) and exceeding video duration
    expect(() =>
      applyBrollOps(rev2, [
        { type: "add_clip", assetPath: "/tmp/bad.mp4", startMs: 9000, endMs: 9000 },
      ]),
    ).toThrow(/endMs .* must be greater than startMs/);

    expect(() =>
      applyBrollOps(
        rev2,
        [{ type: "add_clip", assetPath: "/tmp/late.mp4", startMs: 9000, endMs: 15000 }],
        { videoDurationMs: 10000 },
      ),
    ).toThrow(/exceeds video duration/);

    // Remove and clear
    const rev3 = applyBrollOps(rev2, [
      { type: "remove_clip", id: rev2.placements[0]!.id },
    ]);
    expect(rev3.placements).toHaveLength(1);

    const rev4 = applyBrollOps(rev3, [{ type: "clear" }]);
    expect(rev4.placements).toHaveLength(0);
  });

  it("builds a single-pass FFmpeg filtergraph for cutaway, card (Ken Burns), split, fades, and optional audio mix", () => {
    expect(() =>
      buildBrollFilterGraph({
        mainWidth: 1080,
        mainHeight: 1920,
        mainFps: 30,
        mainHasAudio: true,
        items: [],
      }),
    ).toThrow(EMPTY_BROLL_RENDER_ERROR);

    const doc = applyBrollOps(createInitialBrollDocument(), [
      {
        type: "add_clip",
        assetPath: "/tmp/a.mp4",
        startMs: 500,
        endMs: 2500,
        layout: "cutaway",
        fadeMs: 200,
        brollVolume: 0,
      },
      {
        type: "add_clip",
        assetPath: "/tmp/chart.png",
        startMs: 3000,
        endMs: 5500,
        layout: "card",
        cardPosition: "top",
        kenBurns: true,
      },
      {
        type: "add_clip",
        assetPath: "/tmp/b.mp4",
        startMs: 6000,
        endMs: 9000,
        layout: "split",
        brollVolume: 0.2,
      },
    ]);

    const graph = buildBrollFilterGraph({
      mainWidth: 1080,
      mainHeight: 1920,
      mainFps: 30,
      mainHasAudio: true,
      items: [
        {
          placement: doc.placements[0]!,
          assetWidth: 1920,
          assetHeight: 1080,
          assetDurationMs: 1500, // shorter than 2000ms -> needs loop
          assetHasAudio: true,
        },
        {
          placement: doc.placements[1]!,
          assetWidth: 1080,
          assetHeight: 1080,
          assetHasAudio: false,
        },
        {
          placement: doc.placements[2]!,
          assetWidth: 1280,
          assetHeight: 720,
          assetDurationMs: 5000,
          assetHasAudio: true,
        },
      ],
    });

    expect(graph.inputNeedsLoop).toEqual([true, false, false]);
    expect(graph.videoOutLabel).toBe("[vout]");
    expect(graph.audioOutLabel).toBe("[aout]");
    expect(graph.filterComplex).toContain("zoompan=z='1+0.0800*(on/");
    expect(graph.filterComplex).toContain("vstack=inputs=2");
    expect(graph.filterComplex).toContain("fade=t=in:st=0:d=0.2000:alpha=1");
    expect(graph.filterComplex).toContain("overlay=x=0:y=0:enable='between(t,0.5000,2.5000)'");
    expect(graph.filterComplex).toContain("amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]");
    // Muted first video should NOT appear in audio mix
    expect(graph.filterComplex).not.toContain("[1:a]");
    expect(graph.filterComplex).toContain("[3:a]atrim=");

    // When all clips are muted, audioOutLabel is null (enables -c:a copy)
    const mutedGraph = buildBrollFilterGraph({
      mainWidth: 1080,
      mainHeight: 1920,
      mainFps: 30,
      mainHasAudio: true,
      items: [
        {
          placement: doc.placements[0]!,
          assetWidth: 1920,
          assetHeight: 1080,
          assetDurationMs: 5000,
          assetHasAudio: true,
        },
      ],
    });
    expect(mutedGraph.audioOutLabel).toBeNull();
  });
});
