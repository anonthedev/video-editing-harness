# Validation

Tick a proof only after you have seen it. Then tick feature 02 on `specs/roadmap.md`.

Precondition: Feature 01 works, Node.js `>=22`, `pnpm`, `ffmpeg`, and `ffprobe` are installed on Linux, and the bundled `packages/media/models/face_detection_yunet_2023mar.onnx` model is present.

## Automated

Run `pnpm test`.

- [x] Decodes synthetic YuNet multi-scale output tensors, applies `sqrt(cls * obj)` thresholding and IoU NMS, and maps unpadded coordinates into normalized `[0..1]` space.
- [x] Links per-frame face detections into persistent track ids (`f1`, `f2`), ranks multiple faces by `meanArea × coverageRatio` to pick `primaryTrackId`, and handles empty detection frames cleanly.
- [x] Plans `static` framing in `auto` mode when face travel stays within `6%`, switches to deadzone-filtered smoothed `smooth_follow` when the speaker moves further, interpolates across interior occlusion gaps, anchors the eye-line at `35%`, supports zoom punch-in up to `3.0x`, and clamps all crop boxes inside frame bounds.
- [x] Falls back to a centered crop with the warning `No face detected; falling back to centered crop.` when `primaryTrackId` is `null`, and rejects unknown `trackId`, invalid aspect ratios, or out-of-range zoom values.
- [x] Builds valid static and piecewise-linear time-based FFmpeg crop filter expressions from a `CropPlan`.
- [x] Runs `YuNetFaceDetector` locally via `onnxruntime-node` on a real/synthetic frame without network access and verifies `trackFaces()` caches and reuses `faces.json` unless `force: true`.
- [x] Executes end-to-end `reframeVideo()` on a synthetic landscape MP4 (both static and moving face tracks via stub detector), producing a playable `1080×1920` `9:16` MP4 with preserved audio and blocking attempts to overwrite source footage.
- [x] Renders a contact-sheet PNG via `renderContactSheet()` with face-box, crop-window, and `9:16` safe-zone overlays.
- [x] Registers and invokes `track_faces`, `reframe_video`, and `render_contact_sheet` over the MCP server and verifies `codex` and `claude` adapters approve all three tools.

## On a local machine

Fill these in when you run it.

- Machine / OS: Linux 6.8.0-138-generic x86_64
- FFmpeg version: 6.1.1-3ubuntu5
- Sample video(s): `input2_hd.mp4` (`2160×3840`, `28.61s`) and a `1920×1080` `10s` moving-speaker landscape clip derived from `input2_hd.mp4` (in isolated `/tmp` scratch copies)
- Date: 2026-12-30

- [x] `shilp faces <video.mp4>` creates `<video>.shilp/faces.json` completely offline and detects the speaker's face and 5 landmarks across the clip.
- [x] `shilp contact-sheet <video.shilp> --overlays --safe-zones` produces `.cache/contact-sheet.png` showing accurate face boxes, planned crop window, timestamps, and `9:16` safe-zone guides.
- [x] `shilp reframe <video.shilp> --aspect 9:16` produces a playable `1080×1920` `output/reframed.mp4` with the speaker's eye-line near the upper third (`35%`), smooth camera motion without jitter, and synchronized audio.

## Record

Verified completely offline (`DEEPGRAM_API_KEY=""`, `PIXABAY_API_KEY=""`, `PEXELS_API_KEY=""`) using bundled `face_detection_yunet_2023mar.onnx` at `4` fps (`100%` coverage on track `f1` with all 5 landmarks). Confirmed face boxes, planned `9:16` crop windows, timestamps, and safe-zone overlays on `.cache/contact-sheet.png`, plus `1080×1920` `smooth_follow` (`16` keyframes) and `--zoom 1.5` eye-line anchoring near `35%` via contact sheets and A/V playback. All automated tests pass (`20/20` files, `62/62` tests).
