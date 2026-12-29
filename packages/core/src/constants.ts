export const DEFAULT_WORD_PADDING_MS = 50;
export const DEFAULT_MAX_PAUSE_MS = 250;
export const DEFAULT_CROSSFADE_MS = 30;
export const DEFAULT_TARGET_LUFS = -14;
export const DEFAULT_NORMALIZE_AUDIO = true;
export const DEFAULT_MIN_MERGE_GAP_MS = 40;
export const DEFAULT_SNAP_WINDOW_MS = 40;
export const DEFAULT_BREATH_FLOOR_DBFS = -45;
export const DEFAULT_RMS_FRAME_MS = 10;
export const DEFAULT_VAD_FRAME_MS = 32;
export const DEFAULT_VAD_THRESHOLD = 0.35;
export const MIN_DBFS = -120;

export const DEFAULT_FACE_SAMPLE_FPS = 4;
export const DEFAULT_FACE_CONF_THRESHOLD = 0.6;
export const DEFAULT_FACE_NMS_IOU_THRESHOLD = 0.3;
export const DEFAULT_REFRAME_ASPECT = "source";
export const DEFAULT_EYE_LINE_RATIO = 0.35;
export const DEFAULT_CAMERA_DEADZONE_RATIO = 0.06;
export const DEFAULT_CAMERA_SMOOTH_ALPHA = 0.25;
export const DEFAULT_CROP_SIMPLIFY_TOLERANCE_PX = 2;
export const DEFAULT_CONTACT_SHEET_COLS = 4;
export const DEFAULT_CONTACT_SHEET_ROWS = 3;
export const SAFE_ZONE_9_16 = {
  top: 0.14,
  bottom: 0.2,
  right: 0.15,
  left: 0.04,
} as const;
export const NO_FACE_FALLBACK_WARNING =
  "No face detected; falling back to centered crop.";

export const DEFAULT_BROLL_LAYOUT = "cutaway" as const;
export const DEFAULT_BROLL_CARD_POSITION = "top" as const;
export const DEFAULT_BROLL_FADE_MS = 200;
export const DEFAULT_BROLL_VOLUME = 0;
export const DEFAULT_BROLL_KEN_BURNS = true;
export const DEFAULT_BROLL_KEN_BURNS_ZOOM = 1.08;
export const DEFAULT_WEB_CAPTURE_DURATION_SEC = 4;
export const DEFAULT_WEB_CAPTURE_SCROLL_PX = 600;
export const DEFAULT_HTML_ASSET_WIDTH = 1080;
export const DEFAULT_HTML_ASSET_HEIGHT = 1080;
export const DEFAULT_STOCK_SEARCH_LIMIT = 5;
export const OVERLAPPING_BROLL_ERROR =
  "Overlapping B-roll placements are not allowed.";
export const EMPTY_BROLL_RENDER_ERROR =
  "Cannot render B-roll with zero placements; add at least one clip to broll.json first.";

export const FILLER_WORDS = new Set<string>([
  "um",
  "umm",
  "uh",
  "uhh",
  "er",
  "ah",
  "hm",
  "hmm",
  "mm",
]);
