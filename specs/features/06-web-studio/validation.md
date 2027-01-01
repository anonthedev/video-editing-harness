# Validation

Tick a proof only after you have seen it. Then tick feature 06 on `specs/roadmap.md`.

Precondition: Features 01, 02, 03, 04, and 05 work, Node.js `>=22.19.0`, `pnpm`, `ffmpeg`, `ffprobe`, local `hyperframes`, and a modern desktop browser are available on Linux.

## Automated

Run `pnpm test`.

- [x] Builds a `DraftPlaybackPlan` from compiled kept segments, maps scrubbed draft timestamps to exact `v0` source timestamps, advances source playhead across dropped gaps via `mapSourceTimeToDraftMs`, detects end-of-draft, and detects whether working `edl.json` is dirty relative to the active version.
- [x] Enforces `127.0.0.1` loopback host validation, rejects cross-origin mutating requests with HTTP `403`, enforces single-flight `WorkspaceJobLock` with HTTP `409` on concurrent mutations, and maps `EADDRINUSE` and Node.js `<22.19.0` to exact error messages.
- [x] Serves `GET /api/state` on an unanalyzed workspace lazily initialized offline without requiring `DEEPGRAM_API_KEY`, streams video via HTTP `Range` (`206 Partial Content`), and blocks path traversal on media and HyperFrames file endpoints.
- [x] Executes EDL mutations (`apply_edl_ops`, **Undo** via `revisions/`, **Reset**) and rough-cut rendering over HTTP, verifies `versions.json` commits and checkout/label/delete (reparenting direct children and rejecting `v0` / active `headId` deletion).
- [x] Executes B-roll placement mutations (`add_clip`, `update_clip`, `remove_clip`, overlap rejection) and HyperFrames endpoints (`init`, `sync`, file read/write with `media/` write block, `check`, `render`) over HTTP with injectable runners.
- [x] Streams `AgentTraceEvent` messages over SSE during `POST /api/agent/chat`, aborts an in-flight agent process cleanly via `POST /api/agent/stop` (releasing `WorkspaceJobLock`), and leaves `versions.json` unchanged when an agent turn does not render.
- [x] Parses `shilp studio` CLI flags (`--port`, `--no-open`, `--agent`, `--model`, `--workspace`) cleanly and validates client bundle compilation (`apps/studio` Vite build + TypeScript typecheck).

## On a local machine

Fill these in when you run it.

- Machine / OS: Linux 6.8.0-138-generic x86_64
- Node.js version: v24.4.1
- Browser: Chromium 161.0.8219.4 (via Playwright 1.66.1)
- Agent CLI: codex-cli 0.180.0
- Sample video(s): `input_1.mp4` (`478×850`, `11.13s`) in isolated `/tmp/shilp-proof-06` scratch workspace
- Date: 2026-12-30

- [x] `shilp studio <video.mp4>` opens `http://127.0.0.1:4173` offline without calling Deepgram upfront, shows the three-zone studio workbench (tool rail + drawer, full-height cinema monitor, collapsible Agent Chat), plays the source video with responsive drag scrubbing, and toggles **Safe zones** and **Face tracking** overlays (including one-click offline **Track faces** when `faces.json` is absent).
- [x] Clicking **Analyze video**, dropping filler words or word ranges in **Transcript & EDL**, and pressing play previews the rough cut immediately via client-side **Draft EDL** skip-playback (including **Undo**), and clicking **Render rough cut** commits a new version and updates **Version Tree**.
- [x] Checking out an earlier version, editing a label, setting **Branch from**, and deleting a non-head version in **Version Tree** restores workspace state and updates the preview without mutating sibling branches.
- [x] Creating and editing a composition in **HyperFrames** live-updates `<hyperframes-player>` with synced audio, runs **Run check**, and commits a `hyperframes` version on **Render**.
- [x] Submitting an edit prompt in **Agent Chat** streams live tool progress from `codex` (or `claude`), refreshes affected panels automatically on completion, and clicking **Stop** cleanly cancels an in-flight agent run.

## Record

All automated (`22/22` files, `70/70` tests) and all five live browser proofs passed against `shilp studio --no-open --port 4173` on Node.js `v24.4.1` with zero uncaught page errors, confirmed visually via screenshots of offline face tracking + safe zones, Draft EDL skip-playback (`2.54s` jump past dropped leading words), `<hyperframes-player>` live preview + CodeMirror 6 editing + `hyperframes check` (`PASS`) + `v4` overlay commit, Version Tree (`v0 -> v1 -> v3 -> v4` with branch/checkout/delete), B-roll `v3` commit, and live `codex` Agent Chat streaming + `Stop` cancellation.
