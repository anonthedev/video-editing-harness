# 02 Face Tracking & Reframing

Detects and tracks speaker faces locally across a video, reframes footage to target short-form aspect ratios with static or smoothly tracked camera motion and optional punch-in zoom, and renders timestamped contact sheets with `9:16` safe-zone guides for visual verification. Leaves multi-speaker Active Speaker Detection (ASD), B-roll sourcing/compositing, kinetic captions, and multi-pass NLE timeline chaining alone. Depends on feature 01 for the workspace layout, FFmpeg media probing, MCP server, and local coding agent adapters.

## CLI commands

| Command | Behavior |
| --- | --- |
| `shilp faces <video-or-workspace> [--workspace <dir>] [--fps <n>] [--force] [--json]` | Samples frames from the video, runs local face detection and multi-frame tracking, writes `faces.json` into the workspace, and prints the track summary, primary track id, movement range, and recommended framing mode. |
| `shilp reframe <video-or-workspace> [--workspace <dir>] [--aspect source\|<w:h>] [--mode auto\|static\|smooth_follow] [--zoom <factor>] [--eye-line <ratio>] [--track <id>] [--width <px>] [--height <px>] [--out <file>] [--json]` | Loads `faces.json` (running face tracking first if absent), plans a face-centered crop path for the target aspect ratio and zoom, renders the reframed MP4 without altering source footage, and prints output path, framing mode, and dimensions. |
| `shilp contact-sheet <video-or-workspace> [--workspace <dir>] [--cols <n>] [--rows <n>] [--aspect <w:h>] [--safe-zones] [--overlays] [--out <file>] [--json]` | Renders a timestamped keyframe grid PNG for visual inspection, optionally drawing tracked face boxes, the planned crop window, and `9:16` platform safe-zone margins. |

## Defaults and workspace layout

| Setting | Value |
| --- | --- |
| Face track file | `faces.json` inside `<workspace>/` |
| Default reframed output | `output/reframed.mp4` inside `<workspace>/` (overridable via `--out` or `outputPath`) |
| Default contact sheet output | `.cache/contact-sheet.png` inside `<workspace>/` (overridable via `--out` or `outputPath`) |
| Execution trigger | On demand via `shilp faces` / `track_faces`, or automatically by `shilp reframe` / `reframe_video` when `faces.json` is absent; `shilp analyze` does not run face tracking; `shilp edit` initializes `project.json` lazily without running Deepgram transcription upfront so the agent invokes `analyze_video` or `track_faces` only when the prompt needs them |
| Face detection model | Bundled local YuNet ONNX (`face_detection_yunet_2023mar.onnx`), CPU inference via `onnxruntime-node` |
| Frame sampling rate | `4` fps (overridable via `--fps` or `sampleFps`) |
| Detection confidence threshold | `0.6` |
| Non-maximum suppression (NMS) IoU threshold | `0.3` |
| Target aspect ratio | `source` (preserves original aspect ratio and even dimensions; also supports `9:16`, `1:1`, `4:5`, `16:9`, or any positive `<w>:<h>`) |
| Default output resolution | Source width and height (rounded to even integers) for `source`; `1080×1920` for `9:16`, `1080×1080` for `1:1`, `1080×1350` for `4:5`, `1920×1080` for `16:9` (overridable via `--width` and `--height`) |
| Framing mode | `auto` (`static` when primary face travel stays within `6%` on both axes; `smooth_follow` otherwise) |
| Eye-line vertical anchor | `35%` (`0.35`, overridable via `--eye-line` or `eyeLineRatio` in `[0.1, 0.9]`) from the top of the crop frame (midpoint of left and right eye landmarks, or `38%` down the face bounding box when landmarks are absent) |
| Virtual camera deadzone | `6%` of source frame dimension |
| Virtual camera smoothing factor | Exponential smoothing `alpha = 0.25` with `2` px piecewise-linear keyframe simplification |
| Zoom factor | `1.0` (valid range `1.0` to `3.0`) |
| Contact sheet grid | `4` columns × `3` rows (`12` evenly spaced frames) |
| `9:16` safe-zone margins | Top `14%`, bottom `20%`, right `15%`, left `4%` |

## Face detection and multi-frame tracking

| Condition | Result |
| --- | --- |
| Video frames are sampled at the configured rate | Preserves original aspect ratio when scaling into the detector input canvas so portrait and landscape faces are not distorted, and stores normalized `[0..1]` bounding boxes and 5 facial landmarks (right eye, left eye, nose, right mouth corner, left mouth corner). |
| Faces appear across consecutive sampled frames | Links detections into persistent tracks (`f1`, `f2`, ...) by IoU and centroid proximity. |
| Multiple faces appear in the video | Ranks tracks by `meanArea × coverageRatio` and sets the highest-scoring track as `primaryTrackId`. |
| `faces.json` already exists for the workspace and `--force` is not set | Reuses the cached `faces.json` without re-running ONNX inference. |
| No face is detected in any sampled frame | Writes `faces.json` with `primaryTrackId: null` and an empty `tracks` array. |

## Smart reframing and camera motion

| Condition | Result |
| --- | --- |
| Framing mode is `auto` and primary face travel is within `6%` horizontally and vertically | Selects `static` mode centered on the primary track median anchor so the crop stays rock-steady without micro-pan jitter. |
| Framing mode is `auto` and primary face moves beyond `6%`, or mode is `smooth_follow` | Generates a deadzone-filtered, exponentially smoothed crop path clamped inside source bounds and compiles it into a per-frame FFmpeg crop expression. |
| Primary track is briefly occluded across interior sampled frames | Linearly interpolates the crop anchor across the gap and holds the nearest valid anchor for leading or trailing gaps. |
| Zoom factor is greater than `1.0` | Shrinks the crop window by `1 / zoom` around the face anchor before scaling to the target output dimensions, enabling punch-in framing even when source and target aspect ratios match. |
| No face is detected (`primaryTrackId: null`) | Falls back to a centered crop at the target aspect ratio and zoom, and includes the warning **No face detected; falling back to centered crop.** |
| Caller specifies `--track <id>` or `trackId` | Follows that track instead of `primaryTrackId`; fails with **Unknown face track id: `<id>`.** if the id does not exist in `faces.json`. |
| Caller specifies zoom outside `[1.0, 3.0]` or an invalid aspect ratio | Fails immediately with a clear validation error before invoking FFmpeg. |
| Reframed output is rendered | Preserves audio without re-encoding (`-c:a copy` when present), outputs an H.264 MP4 with even dimensions and `+faststart`, and never modifies source footage or workspace metadata. |

## Contact-sheet visual verification

| Condition | Result |
| --- | --- |
| `shilp contact-sheet` or `render_contact_sheet` runs with defaults | Samples `cols × rows` evenly spaced frames across the video, burns each frame's timestamp (`MM:SS.s`), tiles them into a single PNG, and returns the PNG path and sampled timestamps. |
| `--overlays` / `drawFaceBoxes: true` is enabled and `faces.json` exists | Draws detected face bounding boxes (highlighting `primaryTrackId`) and the planned crop rectangle on each sampled frame. |
| `--safe-zones` / `drawSafeZones: true` is enabled | Draws `9:16` Reels/TikTok/Shorts safe-zone guide margins (top `14%`, bottom `20%`, right `15%`, left `4%`) on each tile so agents and creators can inspect framing clearances. |

## MCP tools

| Tool | Behavior |
| --- | --- |
| `track_faces` | Runs local YuNet face detection and multi-frame tracking for a workspace (or explicit video path), writes `faces.json`, and returns track summaries, `primaryTrackId`, movement range, and recommended framing mode. |
| `reframe_video` | Plans and renders a face-tracked reframed MP4 (`output/reframed.mp4` by default) for a target aspect ratio, framing mode, zoom factor, and optional `trackId`, returning output path, dimensions, chosen mode, keyframe count, and any fallback warning. |
| `render_contact_sheet` | Renders a timestamped contact-sheet PNG (with optional face-box, crop-window, and `9:16` safe-zone overlays) inside the workspace and returns the PNG path and frame metadata. |

## Offline, accounts, and access

| State | Result |
| --- | --- |
| Machine has no internet connection and no API keys set | Face tracking, reframing, contact-sheet rendering, and `shilp edit` visual/FFmpeg requests run locally using the bundled YuNet ONNX model and local FFmpeg without requiring `DEEPGRAM_API_KEY`. |
| `ffmpeg` or `ffprobe` is missing from `PATH` | Fails immediately with **ffmpeg and ffprobe are required on PATH.** |
| Input video has no video stream | Fails immediately with **No video stream found in `<path>`.** |
| Output path targets source footage, an input file, outside the workspace (unless explicitly permitted via `--out`), or protected workspace metadata | Fails immediately without writing any file. |

## Out of this feature

- Multi-speaker Active Speaker Detection (ASD) and automatic podcast camera switching.
- B-roll sourcing, stock search, web screenshot capture, and B-roll compositing.
- Kinetic captions, motion graphics, and HyperFrames rendering.
- Multi-pass NLE timeline chaining (Melt, OTIO, or versioned edit history stacks).
- GPU/CUDA execution providers for ONNX inference.
