import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  StudioVersionTreeNodeInfo,
  StudioWorkspaceState,
} from "../src/shared/types.js";
import { studioApi } from "../src/client/api.js";
import { useStudioStore } from "../src/client/store.js";
import {
  clampStudioWidths,
  computeDefaultRightOpen,
  LEFT_MIN_WIDTH,
  MONITOR_MIN_WIDTH,
  RAIL_WIDTH,
  RIGHT_MIN_WIDTH,
} from "../src/client/layout.js";
import {
  buildVersionGraphRows,
  formatShortDuration,
  formatTimecode,
  formatVersionKind,
  interpolateFacesAtTime,
  type StudioFaceFrame,
} from "../src/client/timecode.js";

describe("Studio UI layout geometry, timecode, face interpolation, and version graph", () => {
  it("rounds timecode before splitting minutes so 59980ms becomes 01:00.0 instead of 00:60.0", () => {
    expect(formatTimecode(0)).toBe("00:00.0");
    expect(formatTimecode(59_950, "tenths")).toBe("01:00.0");
    expect(formatTimecode(59_995, "hundredths")).toBe("01:00.00");
    expect(formatTimecode(61_240, "tenths")).toBe("01:01.2");
    expect(formatTimecode(61_246, "hundredths")).toBe("01:01.25");
    expect(formatShortDuration(59_950)).toBe("1m 0s");
    expect(formatShortDuration(23_040)).toBe("23.0s");
    expect(formatVersionKind("rough_cut")).toBe("rough cut");
    expect(formatVersionKind("hyperframes")).toBe("motion");
  });

  it("clamps drawer widths jointly so the center monitor never drops below its floor", () => {
    const res = clampStudioWidths({
      viewportWidth: 1120,
      leftOpen: true,
      leftWidth: 440,
      rightOpen: true,
      rightWidth: 440,
      priority: "left",
    });
    expect(res.leftWidth).toBeGreaterThanOrEqual(LEFT_MIN_WIDTH);
    expect(res.rightWidth).toBeGreaterThanOrEqual(RIGHT_MIN_WIDTH);
    expect(1120 - RAIL_WIDTH - res.leftWidth - res.rightWidth).toBeGreaterThanOrEqual(
      MONITOR_MIN_WIDTH,
    );

    expect(computeDefaultRightOpen(1440, false, false)).toBe(true);
    expect(computeDefaultRightOpen(1280, true, false)).toBe(true);
    expect(computeDefaultRightOpen(1280, false, false)).toBe(false);
    expect(computeDefaultRightOpen(1280, false, true)).toBe(true);
    expect(computeDefaultRightOpen(1024, true, true)).toBe(false);
  });

  it("interpolates face boxes and landmarks linearly by trackId across neighboring frames", () => {
    const frames: StudioFaceFrame[] = [
      {
        timeMs: 0,
        faces: [
          {
            trackId: "f1",
            score: 0.9,
            box: { x: 0.2, y: 0.2, width: 0.2, height: 0.3 },
            landmarks: {
              rightEye: { x: 0.25, y: 0.25 },
              leftEye: { x: 0.35, y: 0.25 },
              nose: { x: 0.3, y: 0.32 },
              rightMouth: { x: 0.26, y: 0.4 },
              leftMouth: { x: 0.34, y: 0.4 },
            },
          },
        ],
      },
      {
        timeMs: 1000,
        faces: [
          {
            trackId: "f1",
            score: 1.0,
            box: { x: 0.4, y: 0.3, width: 0.2, height: 0.3 },
            landmarks: {
              rightEye: { x: 0.45, y: 0.35 },
              leftEye: { x: 0.55, y: 0.35 },
              nose: { x: 0.5, y: 0.42 },
              rightMouth: { x: 0.46, y: 0.5 },
              leftMouth: { x: 0.54, y: 0.5 },
            },
          },
        ],
      },
    ];

    const mid = interpolateFacesAtTime(frames, 500);
    expect(mid).toHaveLength(1);
    expect(mid[0]!.box.x).toBeCloseTo(0.3, 5);
    expect(mid[0]!.box.y).toBeCloseTo(0.25, 5);
    expect(mid[0]!.landmarks?.nose.x).toBeCloseTo(0.4, 5);
    expect(mid[0]!.landmarks?.nose.y).toBeCloseTo(0.37, 5);
  });

  it("keeps HEAD lineage on lane 0 and connects sibling branches directly to their true parent", () => {
    const mkNode = (
      id: string,
      parentId: string | null,
      children: string[] = [],
    ): StudioVersionTreeNodeInfo => ({
      id,
      parentId,
      kind: parentId ? "rough_cut" : "source",
      createdAt: "2026-12-30T00:00:00.000Z",
      outputPath: `versions/${id}/output.mp4`,
      transcriptAligned: true,
      metadata: { durationMs: 10_000, width: 1080, height: 1920, fps: 30, hasAudio: true },
      lineage: [],
      children,
      videoUrl: `/api/media/video/${id}`,
    });

    // Exact shape of input2_hd.shilp: v3 forks to v4->(v5,v6) and v7->v8->v11(HEAD)
    const rows = buildVersionGraphRows(
      [
        mkNode("v0", null, ["v1"]),
        mkNode("v1", "v0", ["v2"]),
        mkNode("v2", "v1", ["v3"]),
        mkNode("v3", "v2", ["v4", "v7"]),
        mkNode("v4", "v3", ["v5", "v6"]),
        mkNode("v5", "v4", []),
        mkNode("v6", "v4", []),
        mkNode("v7", "v3", ["v8"]),
        mkNode("v8", "v7", ["v11"]),
        mkNode("v11", "v8", []),
      ],
      "v11",
    );

    const byId = new Map(rows.map((r) => [r.node.id, r]));
    // HEAD spine stays on lane 0
    expect(byId.get("v3")?.lane).toBe(0);
    expect(byId.get("v7")?.lane).toBe(0);
    expect(byId.get("v11")?.lane).toBe(0);
    // Fork exits directly from v3 onto lane 1, passes continuously beside v7..v11, and lands straight on v4
    expect(byId.get("v3")?.forkOutLanes).toEqual([1]);
    expect(byId.get("v7")?.passThroughLanes).toEqual([1]);
    expect(byId.get("v11")?.passThroughLanes).toEqual([1]);
    expect(byId.get("v11")?.forkOutLanes).toEqual([]);
    expect(byId.get("v4")?.lane).toBe(1);
    expect(byId.get("v4")?.incomingTop).toBe(true);
    expect(byId.get("v4")?.forkOutLanes).toEqual([2]);
    expect(byId.get("v5")?.lane).toBe(1);
    expect(byId.get("v5")?.passThroughLanes).toEqual([2]);
    expect(byId.get("v6")?.lane).toBe(2);
    expect(byId.get("v6")?.incomingTop).toBe(true);
  });
});

function makeMinimalWorkspaceState(
  activeThreadId: string,
  messageCount: number,
): StudioWorkspaceState {
  const threads = [
    {
      id: "thr-old",
      title: "Old populated thread",
      agent: "codex" as const,
      messageCount: 1,
      createdAt: "2026-12-30T10:00:00.000Z",
      updatedAt: "2026-12-30T10:00:00.000Z",
    },
    {
      id: "thr-new",
      title: "New chat",
      agent: "codex" as const,
      messageCount: 0,
      createdAt: "2026-12-30T10:01:00.000Z",
      updatedAt: "2026-12-30T10:01:00.000Z",
    },
  ];
  return {
    workspaceDir: "/tmp/shilp-test",
    isEmpty: true,
    manifest: null,
    versions: null,
    versionNodes: [],
    activeVersion: null,
    sources: {
      version: 1,
      updatedAt: "2026-12-30T10:00:00.000Z",
      primaryClipId: null,
      clips: [],
    },
    audioMix: null,
    audioProviders: { elevenlabsAvailable: false },
    transcript: null,
    projectedTranscript: null,
    edl: null,
    committedEdl: null,
    draftPlan: null,
    isEdlDirty: false,
    canUndoEdl: false,
    broll: null,
    faces: null,
    assets: [],
    compositions: [],
    activeJob: null,
    agents: [
      {
        name: "codex",
        displayName: "Codex",
        binary: "codex",
        transport: "cli",
        available: true,
      },
    ],
    defaultAgent: "codex",
    threads,
    activeThreadId,
    chatMessages:
      messageCount > 0
        ? [
            {
              id: "msg-1",
              threadId: activeThreadId,
              role: "user",
              agent: "codex",
              text: "Old chat prompt",
              status: "completed",
              timestamp: "2026-12-30T10:00:00.000Z",
              traces: [],
            },
          ]
        : [],
    updatedAt: "2026-12-30T10:01:00.000Z",
  };
}

describe("Studio store thread-switch race protection", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("ignores stale SSE refresh responses that resolve after creating a new chat thread", async () => {
    const oldState = makeMinimalWorkspaceState("thr-old", 1);
    const newState = makeMinimalWorkspaceState("thr-new", 0);

    let resolveStaleRefresh!: (state: StudioWorkspaceState) => void;
    const staleRefreshPromise = new Promise<StudioWorkspaceState>((resolve) => {
      resolveStaleRefresh = resolve;
    });

    vi.spyOn(studioApi, "getState").mockReturnValueOnce(staleRefreshPromise);

    useStudioStore.getState().enterWorkspaceState(oldState);
    expect(useStudioStore.getState().activeThreadId).toBe("thr-old");

    // SSE state_changed triggers refresh() while POST /api/chat/threads is still in flight.
    const inflightRefresh = useStudioStore.getState().refresh();

    // Direct mutation response arrives first and switches to thr-new.
    useStudioStore.getState().applyServerState(newState);
    expect(useStudioStore.getState().activeThreadId).toBe("thr-new");
    expect(useStudioStore.getState().state?.chatMessages).toEqual([]);

    // Stale GET /api/state?threadId=thr-old resolves afterwards and must NOT revert thr-new.
    resolveStaleRefresh(oldState);
    await inflightRefresh;

    expect(useStudioStore.getState().activeThreadId).toBe("thr-new");
    expect(useStudioStore.getState().state?.activeThreadId).toBe("thr-new");
    expect(useStudioStore.getState().state?.chatMessages).toEqual([]);
  });

  it("ignores an older selectThread response that resolves after a newer thread selection", async () => {
    const oldState = makeMinimalWorkspaceState("thr-old", 1);
    const newState = makeMinimalWorkspaceState("thr-new", 0);

    let resolveFirst!: (state: StudioWorkspaceState) => void;
    let resolveSecond!: (state: StudioWorkspaceState) => void;
    vi.spyOn(studioApi, "getState")
      .mockReturnValueOnce(
        new Promise<StudioWorkspaceState>((resolve) => {
          resolveFirst = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise<StudioWorkspaceState>((resolve) => {
          resolveSecond = resolve;
        }),
      );

    useStudioStore.getState().enterWorkspaceState(oldState);
    const p1 = useStudioStore.getState().selectThread("thr-old");
    const p2 = useStudioStore.getState().selectThread("thr-new");

    resolveSecond(newState);
    await p2;
    expect(useStudioStore.getState().activeThreadId).toBe("thr-new");

    resolveFirst(oldState);
    await p1;
    expect(useStudioStore.getState().activeThreadId).toBe("thr-new");
    expect(useStudioStore.getState().state?.activeThreadId).toBe("thr-new");
  });
});
