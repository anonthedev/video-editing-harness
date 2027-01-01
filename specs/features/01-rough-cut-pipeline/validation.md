# Validation

Tick a proof only after you have seen it. Then tick feature 01 on `specs/roadmap.md`.

Precondition: Node.js `>=22`, `pnpm`, `ffmpeg`, and `ffprobe` are installed on Linux, and `DEEPGRAM_API_KEY` is set in `.env` for manual live proofs.

## Automated

Run `pnpm test`.

- [x] Computes `10` ms RMS dBFS frames from synthetic PCM buffers and distinguishes silent gaps from breath energy bumps.
- [x] Marks filler tokens and classifies pauses at or above `250` ms while formatting a compact word-indexed transcript.
- [x] Initializes a keep-all EDL, applies `drop_fillers`, `drop_words`, `keep_words`, `trim_pauses`, `set_pause_after`, and `reset`, and rejects dropping every word.
- [x] Snaps cut boundaries to the lowest RMS valley within `±40` ms after `50` ms padding without intruding into dropped words, and merges gaps smaller than `40` ms.
- [x] Builds valid FFmpeg `filter_complex` graphs for single-segment renders, multi-segment renders with `20` ms `acrossfade`, and `-14` LUFS `loudnorm` toggled on or off.
- [x] Fails fast with clear errors when `DEEPGRAM_API_KEY` is missing, when Deepgram returns an HTTP error, or when input media has no audio stream.
- [x] Executes an end-to-end deterministic rough-cut render on a generated synthetic MP4 with `ffmpeg`, producing a playable shortened MP4 with synchronized audio.
- [x] Registers and invokes all five MCP tools (`analyze_video`, `get_transcript`, `get_edl`, `apply_edl_ops`, `render_rough_cut`) against a workspace.
- [x] Resolves `codex` and `claude` adapters and reports a clear error when a requested agent binary is missing from `PATH`.

## On a local machine

Fill these in when you run it.

- Machine / OS: Linux 6.8.0-138-generic x86_64
- FFmpeg version: 6.1.1-3ubuntu5
- Agent CLI: codex-cli 0.180.0 (Node.js v24.4.1)
- Date: 2026-12-30

- [x] `shilp analyze <video.mp4>` creates `<video>.shilp/` with `transcript.json`, `rms.json`, and `edl.json` using live Deepgram transcription.
- [x] `shilp edit <video.mp4> "Remove breaths, filler words like um/uh, dead air, and retakes" --agent codex` produces `output/rough-cut.mp4` shorter than the source.
- [x] Playing back `output/rough-cut.mp4` confirms audible breaths and fillers are removed without clipped words, audio pops, or A/V desync.

## Record

Verified in an isolated scratch copy of `input2.mp4` (`28.61s`, `478×850`, `72` words, `2` fillers, `3` breaths, `3` long pauses). `shilp edit --agent codex` committed `v1` and exported `output/rough-cut.mp4` (`20.86s`, `-7.75s` / `-27.1%`, `0` fillers/breaths/long pauses remaining), confirmed via A/V playback and `ffprobe`. All automated tests pass (`20/20` files, `62/62` tests).
