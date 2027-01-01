# Validation

Tick a proof only after you have seen it. Then tick feature 05 on `specs/roadmap.md`.

Precondition: Features 01, 02, 03, and 04 work, Node.js `>=22.19.0`, `pnpm`, `ffmpeg`, `ffprobe`, and local `hyperframes` (installed via `pnpm install`) are available on Linux.

## Automated

Run `pnpm test`.

- [x] Validates composition slug sanitization, builds `context.json` from projected rough-cut timings, `faces.json` primary anchor, and workspace assets (and handles missing transcript/faces cleanly), and generates valid `overlay`, `pip`, and `blank` HTML templates with `data-composition-id="root"` and `window.__timelines`.
- [x] Enforces minimum Node.js `>=22.19.0` check and strict `<workspace>/compositions/<name>/` path boundary (rejecting `..`, absolute paths, symlink escapes, and writes inside `media/`).
- [x] Scaffolds and syncs a composition against a versioned workspace (`v0 -> v1` rough cut), verifies `context.json` carries `v1`'s projected timings without re-running ASR, verifies `./media/base.mp4` and `./media/assets/...` hard-linked mirrors resolve inside the composition directory, and confirms `init`, `sync`, `write`, and `check` create zero version nodes.
- [x] Blocks `renderHyperframesComposition()` when `check` reports errors (unless `skipCheck: true`), and verifies `overlay` mode composites a transparent alpha MOV over a synthetic MP4 with bit-exact base audio (`-c:a copy`), deletes the temporary MOV, and commits a `hyperframes` version node with `versions/vN/composition/` snapshot and synced `output/current.mp4` symlink.
- [x] Verifies `composition` mode renders full MP4, preserves base audio when durations match within `100` ms, marks `transcriptAligned: false` when duration changes by `>100` ms (e.g. intro added), skips commit when `commit: false` (`--no-commit`) or targeting `.cache/`, and restores the snapshotted composition + `./media/` links on `checkoutVersion()`.
- [x] Registers and invokes all six HyperFrames MCP tools (`init_hyperframes_composition`, `sync_hyperframes_context`, `read_hyperframes_file`, `write_hyperframes_file`, `check_hyperframes`, `render_hyperframes`) over MCP and verifies `codex` and `claude` adapters approve them.

## On a local machine

Fill these in when you run it.

- Machine / OS: Linux 6.8.0-138-generic x86_64 GNU/Linux
- Node.js version: v24.4.1 (`~/.nvm/versions/node/v24.4.1/bin/node`; system `/usr/local/bin/node` is `v22.16.0`)
- HyperFrames version: 0.10.81
- FFmpeg version: 6.1.1-3ubuntu5
- Sample video(s): 5s vertical talking-head slice (`478x850`, 29fps, AAC) from `input2.mp4` + 5s EloTwin web capture (`390x740`, 30fps) in a temporary scratch copy
- Date: 2026-12-29

- [x] `shilp hf init <workspace> --template overlay` exports `context.json` with projected word timings and `shilp hf check <workspace>` passes cleanly via local `hyperframes`.
- [x] `shilp hf render <workspace> --mode overlay` composites transparent word-highlighted kinetic captions over the active video with bit-exact speaker audio and commits a `hyperframes` node in `shilp versions <workspace>`.
- [x] `shilp hf init <workspace> --name demo --template pip` + `shilp hf render <workspace> --name demo --mode composition` renders a full-screen app demo with a face-centered circular PiP bubble gliding corners without covering active UI, confirmed by contact sheet and playback.
- [x] `shilp hf preview <workspace>` serves a live scrubbable browser preview without committing a version, and `shilp checkout <workspace> <id>` restores the snapshotted composition source directory cleanly.

## Record

All automated (20/20 files, 59/59 tests) and live local proofs passed on Node.js `v24.4.1` with `hyperframes@0.10.81`. Composition `./media/` uses atomic hard links (with copy fallback on cross-device mounts) so referenced videos resolve strictly inside the composition root for HyperFrames's `isSafePath` guard during `check`, `preview`, and `render`.
