import { describe, expect, it } from "vitest";
import {
  activeHeadDeleteError,
  addVersionNode,
  checkoutVersionNode,
  createInitialVersionTree,
  deleteVersionNode,
  formatVersionTree,
  getVersionChildren,
  getVersionLineage,
  labelVersionNode,
  projectTranscriptToSegments,
  ROOT_VERSION_DELETE_ERROR,
  ROOT_VERSION_ID,
  unknownVersionError,
  type PlannedSegment,
  type ProjectManifest,
  type TranscriptDocument,
} from "../src/index.js";

function sampleManifest(): ProjectManifest {
  return {
    version: 1,
    createdAt: "2026-12-29T00:00:00.000Z",
    updatedAt: "2026-12-29T00:00:00.000Z",
    sourcePath: "/tmp/input.mp4",
    workspaceDir: "/tmp/input.shilp",
    metadata: {
      sourcePath: "/tmp/input.mp4",
      durationMs: 30000,
      width: 1920,
      height: 1080,
      fps: 30,
      videoCodec: "h264",
      audioCodec: "aac",
      audioSampleRate: 48000,
      audioChannels: 2,
      hasAudio: true,
    },
  };
}

describe("workspace version tree & transcript projection", () => {
  it("initializes v0, branches monotonically (v0 -> v1 -> {v2, v3 -> v5, v4}), formats ASCII tree, and rejects unknown ids", () => {
    let tree = createInitialVersionTree(sampleManifest());
    expect(tree.headId).toBe(ROOT_VERSION_ID);
    expect(tree.nextId).toBe(1);
    expect(tree.nodes).toHaveLength(1);
    expect(tree.nodes[0]!.parentId).toBeNull();

    // v1 off v0
    const r1 = addVersionNode(tree, {
      parentId: "v0",
      kind: "rough_cut",
      videoPath: "versions/v1/output.mp4",
      metadata: { durationMs: 22000, width: 1920, height: 1080, fps: 30, hasAudio: true },
      stateFiles: ["edl.json", "segments.json"],
      transcriptAligned: true,
      reason: "Cut fillers",
    });
    tree = r1.tree;
    expect(r1.node.id).toBe("v1");
    expect(tree.headId).toBe("v1");

    // v2 off v1
    const r2 = addVersionNode(tree, {
      parentId: "v1",
      kind: "broll",
      videoPath: "versions/v2/output.mp4",
      metadata: { durationMs: 22000, width: 1920, height: 1080, fps: 30, hasAudio: true },
      stateFiles: ["edl.json", "broll.json", "segments.json"],
      transcriptAligned: true,
      reason: "B-roll attempt 1",
    });
    tree = r2.tree;
    expect(r2.node.id).toBe("v2");

    // v3 off v1 (branch)
    const r3 = addVersionNode(tree, {
      parentId: "v1",
      kind: "reframe",
      videoPath: "versions/v3/output.mp4",
      metadata: { durationMs: 22000, width: 1080, height: 1920, fps: 30, hasAudio: true },
      stateFiles: ["edl.json", "reframe.json", "segments.json"],
      transcriptAligned: true,
      label: "reel-9x16",
    });
    tree = r3.tree;
    expect(r3.node.id).toBe("v3");

    // v4 off v1 (another sibling branch)
    const r4 = addVersionNode(tree, {
      parentId: "v1",
      kind: "broll",
      videoPath: "versions/v4/output.mp4",
      metadata: { durationMs: 22000, width: 1920, height: 1080, fps: 30, hasAudio: true },
      stateFiles: ["edl.json", "broll.json", "segments.json"],
      transcriptAligned: true,
      reason: "B-roll attempt 2",
    });
    tree = r4.tree;
    expect(r4.node.id).toBe("v4");

    // v5 expanded on v3
    const r5 = addVersionNode(tree, {
      parentId: "v3",
      kind: "broll",
      videoPath: "versions/v5/output.mp4",
      metadata: { durationMs: 22000, width: 1080, height: 1920, fps: 30, hasAudio: true },
      stateFiles: ["edl.json", "reframe.json", "broll.json", "segments.json"],
      transcriptAligned: true,
      reason: "B-roll on 9:16",
    });
    tree = r5.tree;
    expect(r5.node.id).toBe("v5");
    expect(tree.headId).toBe("v5");
    expect(tree.nextId).toBe(6);

    expect(getVersionLineage(tree, "v5").map((n) => n.id)).toEqual([
      "v0",
      "v1",
      "v3",
      "v5",
    ]);
    expect(getVersionChildren(tree, "v1").map((n) => n.id)).toEqual([
      "v2",
      "v3",
      "v4",
    ]);

    const labeled = labelVersionNode(tree, "v5", "final-reel");
    tree = labeled.tree;
    expect(labeled.node.label).toBe("final-reel");

    const ascii = formatVersionTree(tree);
    expect(ascii).toContain("v0 [source]");
    expect(ascii).toContain("└── v1 [rough_cut]");
    expect(ascii).toContain("├── v2 [broll]");
    expect(ascii).toContain('├── v3 [reframe] "reel-9x16"');
    expect(ascii).toContain('│   └── * v5 [broll] "final-reel"');
    expect(ascii).toContain("└── v4 [broll]");

    expect(() => checkoutVersionNode(tree, "v99")).toThrow(
      unknownVersionError("v99"),
    );
    expect(() =>
      addVersionNode(tree, {
        parentId: "v99",
        kind: "custom",
        videoPath: "versions/v6/output.mp4",
        metadata: { durationMs: 1000, width: 100, height: 100, fps: 30, hasAudio: true },
        stateFiles: [],
        transcriptAligned: false,
      }),
    ).toThrow(unknownVersionError("v99"));
  });

  it("deletes leaf and interior nodes, reparents direct children, never reuses ids, and blocks v0 or head deletion", () => {
    let tree = createInitialVersionTree(sampleManifest());
    const meta = { durationMs: 10000, width: 1080, height: 1920, fps: 30, hasAudio: true };

    tree = addVersionNode(tree, {
      parentId: "v0",
      kind: "rough_cut",
      videoPath: "versions/v1/output.mp4",
      metadata: meta,
      stateFiles: ["edl.json", "segments.json"],
      transcriptAligned: true,
    }).tree;
    tree = addVersionNode(tree, {
      parentId: "v1",
      kind: "broll",
      videoPath: "versions/v2/output.mp4",
      metadata: meta,
      stateFiles: ["broll.json"],
      transcriptAligned: true,
    }).tree;
    tree = addVersionNode(tree, {
      parentId: "v1",
      kind: "reframe",
      videoPath: "versions/v3/output.mp4",
      metadata: meta,
      stateFiles: ["reframe.json"],
      transcriptAligned: true,
    }).tree;
    tree = addVersionNode(tree, {
      parentId: "v3",
      kind: "broll",
      videoPath: "versions/v4/output.mp4",
      metadata: meta,
      stateFiles: ["broll.json"],
      transcriptAligned: true,
    }).tree;

    expect(tree.headId).toBe("v4");

    // Block deleting root v0 and active head v4
    expect(() => deleteVersionNode(tree, "v0")).toThrow(
      ROOT_VERSION_DELETE_ERROR,
    );
    expect(() => deleteVersionNode(tree, "v4")).toThrow(
      activeHeadDeleteError("v4"),
    );

    // Delete leaf v2
    const delLeaf = deleteVersionNode(tree, "v2");
    tree = delLeaf.tree;
    expect(delLeaf.deleted.id).toBe("v2");
    expect(delLeaf.reparentedChildIds).toEqual([]);
    expect(tree.nextId).toBe(5);

    // Delete interior v3 -> reparents v4 under v1
    const delInterior = deleteVersionNode(tree, "v3");
    tree = delInterior.tree;
    expect(delInterior.deleted.id).toBe("v3");
    expect(delInterior.reparentedChildIds).toEqual(["v4"]);
    expect(delInterior.newParentId).toBe("v1");
    expect(getVersionLineage(tree, "v4").map((n) => n.id)).toEqual([
      "v0",
      "v1",
      "v4",
    ]);

    // Next allocated id is v5 (deleted v2 and v3 are never reused)
    const after = addVersionNode(tree, {
      parentId: "v1",
      kind: "custom",
      videoPath: "versions/v5/output.mp4",
      metadata: meta,
      stateFiles: [],
      transcriptAligned: true,
    });
    expect(after.node.id).toBe("v5");
    expect(after.tree.nextId).toBe(6);
  });

  it("projects transcript word and gap timestamps deterministically onto post-cut segments", () => {
    const transcript: TranscriptDocument = {
      version: 1,
      provider: "stub",
      model: "test",
      durationMs: 6000,
      words: [
        {
          id: "w0001",
          index: 0,
          text: "hello",
          punctuatedText: "Hello",
          startMs: 500,
          endMs: 900,
          confidence: 0.99,
          isFiller: false,
        },
        {
          id: "w0002",
          index: 1,
          text: "um",
          punctuatedText: "um",
          startMs: 1400,
          endMs: 1800,
          confidence: 0.95,
          isFiller: true,
        },
        {
          id: "w0003",
          index: 2,
          text: "world",
          punctuatedText: "world",
          startMs: 3000,
          endMs: 3500,
          confidence: 0.99,
          isFiller: false,
        },
        {
          id: "w0004",
          index: 3,
          text: "now",
          punctuatedText: "now!",
          startMs: 4000,
          endMs: 4500,
          confidence: 0.99,
          isFiller: false,
        },
      ],
      gaps: [
        {
          id: "g0001",
          afterWordId: "w0003",
          beforeWordId: "w0004",
          startMs: 3500,
          endMs: 4000,
          durationMs: 500,
          kind: "breath",
          peakDbfs: -35,
          meanDbfs: -42,
        },
      ],
    };

    const segments: PlannedSegment[] = [
      {
        index: 0,
        startMs: 450,
        endMs: 950,
        durationMs: 500,
        wordIds: ["w0001"],
      },
      {
        index: 1,
        startMs: 2950,
        endMs: 4550,
        durationMs: 1600,
        wordIds: ["w0003", "w0004"],
      },
    ];

    const projected = projectTranscriptToSegments(transcript, segments);
    expect(projected.durationMs).toBe(2100);
    expect(projected.words.map((w) => w.id)).toEqual(["w0001", "w0003", "w0004"]);
    expect(projected.words[0]).toMatchObject({
      id: "w0001",
      index: 0,
      startMs: 50,
      endMs: 450,
    });
    expect(projected.words[1]).toMatchObject({
      id: "w0003",
      index: 1,
      startMs: 550,
      endMs: 1050,
    });
    expect(projected.words[2]).toMatchObject({
      id: "w0004",
      index: 2,
      startMs: 1550,
      endMs: 2050,
    });

    // Preserves interior breath gap between w0003 and w0004 with shifted timestamps
    expect(projected.gaps).toHaveLength(1);
    expect(projected.gaps[0]).toMatchObject({
      afterWordId: "w0003",
      beforeWordId: "w0004",
      startMs: 1050,
      endMs: 1550,
      durationMs: 500,
      kind: "breath",
    });
  });
});
