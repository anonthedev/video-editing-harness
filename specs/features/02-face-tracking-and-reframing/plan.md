# Plan

Extend the existing TypeScript pnpm monorepo from feature 01 with local CPU face tracking, deterministic camera/crop path planning, FFmpeg dynamic reframing, and contact-sheet visual verification. Reuse the existing `onnxruntime-node` runtime, workspace layout helpers (`packages/core/src/workspace.ts`), FFmpeg guardrails (`packages/media/src/ffmpeg-tools.ts`), MCP server (`packages/mcp-server`), agent adapters (`packages/agents`), and `shilp` CLI (`apps/cli`). Do not alter `shilp analyze`, `edl.json`, rough-cut rendering, or `run_ffmpeg` guardrails.

## Core schemas, tracker, and crop planner (`packages/core`)

- `packages/core/src/constants.ts`: Add locked face-tracking and reframing defaults:
  - `DEFAULT_FACE_SAMPLE_FPS = 4`
  - `DEFAULT_FACE_CONF_THRESHOLD = 0.6`
  - `DEFAULT_FACE_NMS_IOU_THRESHOLD = 0.3`
  - `DEFAULT_REFRAME_ASPECT = "source"`
  - `DEFAULT_EYE_LINE_RATIO = 0.35`
  - `DEFAULT_CAMERA_DEADZONE_RATIO = 0.06`
  - `DEFAULT_CAMERA_SMOOTH_ALPHA = 0.25`
  - `DEFAULT_CROP_SIMPLIFY_TOLERANCE_PX = 2`
  - `DEFAULT_CONTACT_SHEET_COLS = 4`
  - `DEFAULT_CONTACT_SHEET_ROWS = 3`
  - `SAFE_ZONE_9_16 = { top: 0.14, bottom: 0.20, right: 0.15, left: 0.04 }`
- `packages/core/src/schema.ts`: Add Zod schemas and TypeScript types for `NormalizedPoint`, `NormalizedBox`, `FaceLandmarks`, `DetectedFace`, `FaceFrame`, `FaceTrackSummary`, `FaceTrackDocument`, `FramingMode`, `CropKeyframe`, and `CropPlan`.
- `packages/core/src/faces.ts`: Pure, unit-tested tracking and framing functions:
  - `assignFaceTracks()` / `buildFaceTrackDocument()`: Links per-frame detections into persistent tracks (`f1`, `f2`, ...) using IoU and centroid proximity, computes per-track summaries (`frameCount`, `firstSeenMs`, `lastSeenMs`, `coverageRatio`, `meanArea`, `medianCenterX`, `medianCenterY`, `travelX`, `travelY`), and chooses `primaryTrackId` by highest `meanArea × coverageRatio`.
  - `parseAspectRatio()` and `defaultOutputDimensionsForAspect()`: Resolves `"source"` (preserving even source dimensions) or `<w>:<h>` ratios into standard even output dimensions (`1080×1920`, `1080×1080`, `1080×1350`, `1920×1080`).
  - `planFaceCrop()`: Computes `CropPlan` from `FaceTrackDocument`, aspect ratio, framing mode (`auto` | `static` | `smooth_follow`), zoom (`[1.0, 3.0]`), optional `trackId`, and eye-line anchor (`0.35`). Interpolates across interior occlusion gaps, holds edge positions, applies `6%` deadzone + exponential smoothing (`alpha = 0.25`), simplifies keyframes via Douglas-Peucker (`2` px tolerance), clamps every crop rectangle strictly within source bounds, and falls back to a centered crop with a warning when `primaryTrackId` is `null`.
  - `buildFfmpegCropExpression()`: Pure serializer turning a `CropPlan` into either static `crop=W:H:X:Y` or a piecewise-linear per-frame time expression `crop=w=W:h=H:x='...':y='...'` plus `scale` and `setsar=1`.
- `packages/core/src/workspace.ts`: Add `facesJson`, `defaultReframedMp4` (`output/reframed.mp4`), and `defaultContactSheetPng` (`.cache/contact-sheet.png`) to `workspacePaths()`, plus `readFaceTrack()` and `writeFaceTrack()`.

## YuNet ONNX detector, reframer, and contact sheet (`packages/media`)

- `packages/media/models/face_detection_yunet_2023mar.onnx`: Bundled `228` KB MIT-licensed OpenCV Zoo YuNet model.
- `packages/media/src/faces.ts`:
  - `extractSampledBgrFrames()`: Uses `ffmpeg` (`-vf fps=<sampleFps>,scale=640:640:force_original_aspect_ratio=decrease,pad=640:640:0:0:black -f rawvideo -pix_fmt bgr24 pipe:1`) to stream aspect-preserving frames without distortion.
  - `decodeYuNetOutputs()` (pure, unit-tested): Decodes `cls_{8,16,32}`, `obj_{8,16,32}`, `bbox_{8,16,32}`, and `kps_{8,16,32}` with `sqrt(cls * obj)` confidence scoring, applies IoU NMS (`0.3`), and maps coordinates back from the unpadded `(scaledW, scaledH)` region into normalized `[0..1]` source coordinates.
  - `YuNetFaceDetector` implementing a pluggable `FaceDetector` interface (mirroring `VadAnalyzer` in `packages/media/src/vad.ts`) so tests can inject deterministic stub detectors alongside real ONNX tests.
  - `trackFaces()`: High-level orchestrator that probes video metadata, reuses cached `faces.json` unless `force: true`, runs `YuNetFaceDetector`, builds `FaceTrackDocument`, and writes `faces.json`.
  - `reframeVideo()`: Ensures `faces.json` exists, computes `CropPlan`, enforces output path safety (never overwriting source footage or workspace metadata), writes the filtergraph script to `.cache/reframe.filtergraph.txt`, runs FFmpeg (`-filter_complex_script`, `-c:v libx264 -preset fast -crf 18 -pix_fmt yuv420p`, `-c:a copy` if audio exists, `-movflags +faststart`), and probes output metadata.
  - `renderContactSheet()`: Samples `cols × rows` frames across the video, optionally draws face boxes (`primaryTrackId` highlighted), planned crop rectangles, `9:16` safe-zone margin guides, and timestamps via FFmpeg `drawbox`/`drawtext` + `tile`, writing a PNG inside the workspace.
- `packages/media/src/index.ts`: Export the new face tracking, reframing, and contact-sheet modules.

## MCP server, agent adapters, and CLI (`packages/mcp-server`, `packages/agents`, `apps/cli`)

- `packages/mcp-server/src/server.ts`: Register `track_faces`, `reframe_video`, and `render_contact_sheet` with Zod schemas and structured JSON responses (respecting `allowedOutputPaths` when invoked via `shilp edit --out`).
- `packages/agents/src/codex.ts` and `packages/agents/src/claude.ts`: Add `track_faces`, `reframe_video`, and `render_contact_sheet` to auto-approved / `--allowedTools` lists.
- `packages/agents/src/types.ts`: Update `buildAgentEditPrompt()` with concise guidance on using `track_faces`, `reframe_video`, and `render_contact_sheet` for cropping, reframing, and visual framing checks.
- `apps/cli/src/index.ts`: Add `shilp faces`, `shilp reframe`, and `shilp contact-sheet` subcommands with `--workspace`, `--fps`, `--force`, `--aspect`, `--mode`, `--zoom`, `--eye-line`, `--track`, `--width`, `--height`, `--cols`, `--rows`, `--safe-zones`, `--overlays`, `--out`, and `--json`, and update `shilp edit` to initialize `project.json` lazily via `ensureProjectWorkspace()` so agents invoke `analyze_video` or `track_faces` only when needed.

## Tests

- Decodes synthetic YuNet multi-scale output tensors, applies `sqrt(cls * obj)` thresholding and IoU NMS, and maps unpadded coordinates into normalized `[0..1]` space.
- Links per-frame face detections into persistent track ids (`f1`, `f2`), ranks multiple faces by `meanArea × coverageRatio` to pick `primaryTrackId`, and handles empty detection frames cleanly.
- Plans `static` framing in `auto` mode when face travel stays within `6%`, switches to deadzone-filtered smoothed `smooth_follow` when the speaker moves further, interpolates across interior occlusion gaps, anchors the eye-line at `35%`, supports zoom punch-in up to `3.0x`, and clamps all crop boxes inside frame bounds.
- Falls back to a centered crop with the warning `No face detected; falling back to centered crop.` when `primaryTrackId` is `null`, and rejects unknown `trackId`, invalid aspect ratios, or out-of-range zoom values.
- Builds valid static and piecewise-linear time-based FFmpeg crop filter expressions from a `CropPlan`.
- Runs `YuNetFaceDetector` locally via `onnxruntime-node` on a real/synthetic frame without network access and verifies `trackFaces()` caches and reuses `faces.json` unless `force: true`.
- Executes end-to-end `reframeVideo()` on a synthetic landscape MP4 (both static and moving face tracks via stub detector), producing a playable `1080×1920` `9:16` MP4 with preserved audio and blocking attempts to overwrite source footage.
- Renders a contact-sheet PNG via `renderContactSheet()` with face-box, crop-window, and `9:16` safe-zone overlays.
- Registers and invokes `track_faces`, `reframe_video`, and `render_contact_sheet` over the MCP server and verifies `codex` and `claude` adapters approve all three tools.

Local machine proofs (not unit tests): running `shilp faces`, `shilp reframe`, and `shilp contact-sheet --overlays --safe-zones` on a real talking-head `.mp4` (and a landscape `16:9` talking-head clip) and visually inspecting both the contact sheet PNG and rendered `output/reframed.mp4` for accurate eye-line placement, smooth tracking without jitter, and clean `9:16` safe-zone clearances.
