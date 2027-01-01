export type ToolMode = "script" | "media" | "audio" | "motion" | "history";

export interface StudioLayoutPrefs {
  leftMode: ToolMode;
  leftOpen: boolean;
  leftWidth: number;
  rightOpen: boolean;
  rightWidth: number;
  rightOpenPinned: boolean;
}

export const LAYOUT_STORAGE_KEY = "shilp.studio.layout.v1";

export const RAIL_WIDTH = 44;
export const LEFT_MIN_WIDTH = 280;
export const LEFT_MAX_WIDTH = 440;
export const LEFT_DEFAULT_WIDTH = 324;

export const RIGHT_MIN_WIDTH = 300;
export const RIGHT_MAX_WIDTH = 440;
export const RIGHT_DEFAULT_WIDTH = 344;

export const MONITOR_MIN_WIDTH = 420;
export const AUTO_COLLAPSE_RIGHT_BELOW = 1160;
export const AUTO_COLLAPSE_LEFT_BELOW = 860;

export const VALID_TOOL_MODES: readonly ToolMode[] = [
  "script",
  "media",
  "audio",
  "motion",
  "history",
];

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(val)));
}

export function isToolMode(value: unknown): value is ToolMode {
  return (
    typeof value === "string" &&
    (VALID_TOOL_MODES as readonly string[]).includes(value)
  );
}

export function computeDefaultRightOpen(
  viewportWidth: number,
  isPortrait: boolean,
  hasConversation: boolean,
): boolean {
  if (viewportWidth < AUTO_COLLAPSE_RIGHT_BELOW) {
    return false;
  }
  if (viewportWidth >= 1440) {
    return true;
  }
  return isPortrait || hasConversation;
}

export function clampStudioWidths(params: {
  viewportWidth: number;
  leftOpen: boolean;
  leftWidth: number;
  rightOpen: boolean;
  rightWidth: number;
  priority?: "left" | "right";
}): { leftWidth: number; rightWidth: number } {
  const {
    viewportWidth,
    leftOpen,
    leftWidth: rawLeft,
    rightOpen,
    rightWidth: rawRight,
    priority = "left",
  } = params;

  const available = Math.max(
    0,
    viewportWidth - RAIL_WIDTH - MONITOR_MIN_WIDTH,
  );

  let left = clamp(rawLeft, LEFT_MIN_WIDTH, LEFT_MAX_WIDTH);
  let right = clamp(rawRight, RIGHT_MIN_WIDTH, RIGHT_MAX_WIDTH);

  if (leftOpen && rightOpen) {
    if (left + right > available) {
      if (priority === "left") {
        const maxLeft = Math.max(LEFT_MIN_WIDTH, available - RIGHT_MIN_WIDTH);
        left = clamp(left, LEFT_MIN_WIDTH, Math.min(LEFT_MAX_WIDTH, maxLeft));
        const maxRight = Math.max(RIGHT_MIN_WIDTH, available - left);
        right = clamp(right, RIGHT_MIN_WIDTH, Math.min(RIGHT_MAX_WIDTH, maxRight));
      } else {
        const maxRight = Math.max(RIGHT_MIN_WIDTH, available - LEFT_MIN_WIDTH);
        right = clamp(right, RIGHT_MIN_WIDTH, Math.min(RIGHT_MAX_WIDTH, maxRight));
        const maxLeft = Math.max(LEFT_MIN_WIDTH, available - right);
        left = clamp(left, LEFT_MIN_WIDTH, Math.min(LEFT_MAX_WIDTH, maxLeft));
      }
    }
  } else if (leftOpen) {
    const maxLeft = Math.max(LEFT_MIN_WIDTH, available);
    left = clamp(left, LEFT_MIN_WIDTH, Math.min(LEFT_MAX_WIDTH, maxLeft));
  } else if (rightOpen) {
    const maxRight = Math.max(RIGHT_MIN_WIDTH, available);
    right = clamp(right, RIGHT_MIN_WIDTH, Math.min(RIGHT_MAX_WIDTH, maxRight));
  }

  return { leftWidth: left, rightWidth: right };
}

export function getDefaultLayoutPrefs(viewportWidth = 1440): StudioLayoutPrefs {
  return {
    leftMode: "script",
    leftOpen: viewportWidth >= AUTO_COLLAPSE_LEFT_BELOW,
    leftWidth: LEFT_DEFAULT_WIDTH,
    rightOpen: viewportWidth >= AUTO_COLLAPSE_RIGHT_BELOW,
    rightWidth: RIGHT_DEFAULT_WIDTH,
    rightOpenPinned: false,
  };
}

export function loadLayoutPrefs(viewportWidth = 1440): StudioLayoutPrefs {
  const fallback = getDefaultLayoutPrefs(viewportWidth);
  if (typeof window === "undefined") {
    return fallback;
  }
  try {
    const raw = window.localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (!raw) {
      return fallback;
    }
    const parsed = JSON.parse(raw) as Partial<StudioLayoutPrefs>;
    return {
      leftMode: isToolMode(parsed.leftMode) ? parsed.leftMode : fallback.leftMode,
      leftOpen:
        typeof parsed.leftOpen === "boolean" ? parsed.leftOpen : fallback.leftOpen,
      leftWidth:
        typeof parsed.leftWidth === "number" && Number.isFinite(parsed.leftWidth)
          ? clamp(parsed.leftWidth, LEFT_MIN_WIDTH, LEFT_MAX_WIDTH)
          : fallback.leftWidth,
      rightOpen:
        typeof parsed.rightOpen === "boolean"
          ? parsed.rightOpen
          : fallback.rightOpen,
      rightWidth:
        typeof parsed.rightWidth === "number" && Number.isFinite(parsed.rightWidth)
          ? clamp(parsed.rightWidth, RIGHT_MIN_WIDTH, RIGHT_MAX_WIDTH)
          : fallback.rightWidth,
      rightOpenPinned:
        typeof parsed.rightOpenPinned === "boolean"
          ? parsed.rightOpenPinned
          : false,
    };
  } catch {
    return fallback;
  }
}

export function saveLayoutPrefs(prefs: StudioLayoutPrefs): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota / private-browsing failures.
  }
}
