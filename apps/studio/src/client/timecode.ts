import type { FaceTrackDocument } from "@shilp/core";
import type { StudioVersionTreeNodeInfo } from "../shared/types.js";

export type StudioFaceFrame = FaceTrackDocument["frames"][number];
export type StudioTrackedFace = StudioFaceFrame["faces"][number];

/**
 * Formats milliseconds into `MM:SS.d` (tenths) or `MM:SS.dd` (hundredths).
 * Rounds at the target precision before decomposing minutes so `59980ms`
 * formats as `01:00.0` rather than `00:60.0`.
 */
export function formatTimecode(
  ms: number,
  precision: "tenths" | "hundredths" = "tenths",
): string {
  const safeMs = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  if (precision === "hundredths") {
    const totalHundredths = Math.round(safeMs / 10);
    const mins = Math.floor(totalHundredths / 6000);
    const remHundredths = totalHundredths % 6000;
    const secs = Math.floor(remHundredths / 100);
    const hundredths = remHundredths % 100;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(hundredths).padStart(2, "0")}`;
  }
  const totalTenths = Math.round(safeMs / 100);
  const mins = Math.floor(totalTenths / 600);
  const remTenths = totalTenths % 600;
  const secs = Math.floor(remTenths / 10);
  const tenths = remTenths % 10;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${tenths}`;
}

export function formatShortDuration(ms: number | undefined): string {
  if (!ms || !Number.isFinite(ms) || ms <= 0) {
    return "0.0s";
  }
  const totalTenths = Math.round(ms / 100);
  if (totalTenths < 600) {
    return `${(totalTenths / 10).toFixed(1)}s`;
  }
  const mins = Math.floor(totalTenths / 600);
  const remSec = Math.round((totalTenths % 600) / 10);
  if (remSec === 60) {
    return `${mins + 1}m 0s`;
  }
  return `${mins}m ${remSec}s`;
}

export function formatVersionKind(kind: string): string {
  switch (kind) {
    case "rough_cut":
    case "rough-cut":
      return "rough cut";
    case "hyperframes":
      return "motion";
    case "broll":
      return "B-roll";
    default:
      return kind.replace(/[_-]+/g, " ");
  }
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Linearly interpolates tracked face boxes and 5-point landmarks between
 * neighboring sample frames by matching `trackId`, falling back cleanly to
 * the nearest sample when a track appears on only one side.
 */
export function interpolateFacesAtTime(
  frames: StudioFaceFrame[],
  timeMs: number,
): StudioTrackedFace[] {
  if (frames.length === 0) {
    return [];
  }
  if (frames.length === 1 || timeMs <= frames[0]!.timeMs) {
    return frames[0]!.faces;
  }
  const last = frames[frames.length - 1]!;
  if (timeMs >= last.timeMs) {
    return last.faces;
  }

  let lo = 0;
  let hi = frames.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid]!.timeMs <= timeMs) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const prev = frames[lo]!;
  const next = frames[hi]!;
  const span = next.timeMs - prev.timeMs;
  if (span <= 0) {
    return prev.faces;
  }
  const t = Math.max(0, Math.min(1, (timeMs - prev.timeMs) / span));

  const nextById = new Map<string, StudioTrackedFace>();
  for (const f of next.faces) {
    nextById.set(f.trackId, f);
  }

  const out: StudioTrackedFace[] = [];
  const seen = new Set<string>();

  for (const a of prev.faces) {
    const b = nextById.get(a.trackId);
    seen.add(a.trackId);
    if (!b) {
      if (t < 0.5) {
        out.push(a);
      }
      continue;
    }
    const landmarks =
      a.landmarks && b.landmarks
        ? {
            rightEye: {
              x: lerp(a.landmarks.rightEye.x, b.landmarks.rightEye.x, t),
              y: lerp(a.landmarks.rightEye.y, b.landmarks.rightEye.y, t),
            },
            leftEye: {
              x: lerp(a.landmarks.leftEye.x, b.landmarks.leftEye.x, t),
              y: lerp(a.landmarks.leftEye.y, b.landmarks.leftEye.y, t),
            },
            nose: {
              x: lerp(a.landmarks.nose.x, b.landmarks.nose.x, t),
              y: lerp(a.landmarks.nose.y, b.landmarks.nose.y, t),
            },
            rightMouth: {
              x: lerp(a.landmarks.rightMouth.x, b.landmarks.rightMouth.x, t),
              y: lerp(a.landmarks.rightMouth.y, b.landmarks.rightMouth.y, t),
            },
            leftMouth: {
              x: lerp(a.landmarks.leftMouth.x, b.landmarks.leftMouth.x, t),
              y: lerp(a.landmarks.leftMouth.y, b.landmarks.leftMouth.y, t),
            },
          }
        : (t < 0.5 ? a.landmarks : b.landmarks);

    out.push({
      trackId: a.trackId,
      score: lerp(a.score, b.score, t),
      box: {
        x: lerp(a.box.x, b.box.x, t),
        y: lerp(a.box.y, b.box.y, t),
        width: lerp(a.box.width, b.box.width, t),
        height: lerp(a.box.height, b.box.height, t),
      },
      ...(landmarks ? { landmarks } : {}),
    });
  }

  if (t >= 0.5) {
    for (const b of next.faces) {
      if (!seen.has(b.trackId)) {
        out.push(b);
      }
    }
  }

  return out;
}

export interface VersionGraphRow {
  node: StudioVersionTreeNodeInfo;
  lane: number;
  maxLane: number;
  /** True when a line enters this node straight from above on its own lane. */
  incomingTop: boolean;
  /** True when a line exits this node straight downward on its own lane. */
  outgoingBottom: boolean;
  /** Lanes that fork outward directly below THIS node (true parent -> child branch). */
  forkOutLanes: number[];
  /** Active lanes passing continuously from top to bottom of this row (and through any expanded drawer). */
  passThroughLanes: number[];
  /** Active lanes exiting the bottom of this row (used to draw unbroken rails through an expanded drawer). */
  bottomLanes: number[];
}

/**
 * Computes truthful git-log-style branch graph lanes.
 * - HEAD's lineage stays on lane 0 when `headId` is provided.
 * - When a parent forks (e.g. `v3` -> `v7` on lane 0 and `v4` on lane 1),
 *   the fork curve exits directly below `v3`, and lane 1 passes continuously
 *   downward beside `v7..v11` until it lands straight into `v4` on lane 1.
 *   Sibling branches never appear to parent off an unrelated leaf like `v11`.
 */
export function buildVersionGraphRows(
  nodes: StudioVersionTreeNodeInfo[],
  headId?: string | null,
): VersionGraphRow[] {
  if (nodes.length === 0) {
    return [];
  }

  const headLineage = new Set<string>();
  if (headId) {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    let cur: StudioVersionTreeNodeInfo | undefined = byId.get(headId);
    while (cur && !headLineage.has(cur.id)) {
      headLineage.add(cur.id);
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
  }

  const byParent = new Map<string | null, StudioVersionTreeNodeInfo[]>();
  const nodeIds = new Set(nodes.map((n) => n.id));
  for (const node of nodes) {
    const key = node.parentId && nodeIds.has(node.parentId) ? node.parentId : null;
    const list = byParent.get(key) ?? [];
    list.push(node);
    byParent.set(key, list);
  }

  if (headLineage.size > 0) {
    for (const list of byParent.values()) {
      list.sort((a, b) => {
        const aHead = headLineage.has(a.id) ? 0 : 1;
        const bHead = headLineage.has(b.id) ? 0 : 1;
        return aHead - bHead;
      });
    }
  }

  // Produce display order via HEAD-first pre-order DFS.
  const ordered: StudioVersionTreeNodeInfo[] = [];
  const walkOrder = (node: StudioVersionTreeNodeInfo) => {
    ordered.push(node);
    for (const child of byParent.get(node.id) ?? []) {
      walkOrder(child);
    }
  };
  for (const root of byParent.get(null) ?? []) {
    walkOrder(root);
  }

  // Active edge slot table: index = lane, value = target child node id (or null if free).
  const activeSlots: Array<string | null> = [];
  const rows: VersionGraphRow[] = [];
  let maxLane = 0;

  const allocFreeLane = (minLane: number): number => {
    for (let i = minLane; i < activeSlots.length; i++) {
      if (activeSlots[i] === null) {
        return i;
      }
    }
    activeSlots.push(null);
    return activeSlots.length - 1;
  };

  for (const node of ordered) {
    // 1. Find lane already carrying an edge from node's parent to node.
    let lane = activeSlots.indexOf(node.id);
    const incomingTop = lane !== -1;
    if (lane === -1) {
      lane = allocFreeLane(0);
    } else {
      // Consume incoming edge; slot may be reused by first child below.
      activeSlots[lane] = null;
    }

    // Snapshot lanes that are genuinely passing through from above to below.
    const passThroughLanes: number[] = [];
    for (let i = 0; i < activeSlots.length; i++) {
      if (activeSlots[i] !== null && i !== lane) {
        passThroughLanes.push(i);
      }
    }

    // 2. Allocate outgoing edges to this node's children.
    const children = byParent.get(node.id) ?? [];
    let outgoingBottom = false;
    const forkOutLanes: number[] = [];

    for (let i = 0; i < children.length; i++) {
      const child = children[i]!;
      if (i === 0) {
        activeSlots[lane] = child.id;
        outgoingBottom = true;
      } else {
        const targetLane = allocFreeLane(lane + 1);
        activeSlots[targetLane] = child.id;
        forkOutLanes.push(targetLane);
      }
    }

    // Trim trailing empty slots so lane counts stay tight.
    while (activeSlots.length > 0 && activeSlots[activeSlots.length - 1] === null) {
      activeSlots.pop();
    }

    const bottomLanes: number[] = [];
    for (let i = 0; i < activeSlots.length; i++) {
      if (activeSlots[i] !== null) {
        bottomLanes.push(i);
      }
    }

    const localMax = Math.max(lane, ...passThroughLanes, ...forkOutLanes, ...bottomLanes);
    if (localMax > maxLane) {
      maxLane = localMax;
    }

    rows.push({
      node,
      lane,
      maxLane: 0,
      incomingTop,
      outgoingBottom,
      forkOutLanes,
      passThroughLanes,
      bottomLanes,
    });
  }

  for (const row of rows) {
    row.maxLane = maxLane;
  }

  return rows;
}
