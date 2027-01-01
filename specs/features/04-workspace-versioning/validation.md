# Validation

Tick a proof only after you have seen it. Then tick feature 04 on `specs/roadmap.md`.

Precondition: Features 01, 02, and 03 work, and Node.js `>=22`, `pnpm`, `ffmpeg`, and `ffprobe` are installed on Linux.

## Automated

Run `pnpm test`.

- [x] Initializes `versions.json` with root `v0`, allocates monotonic ids (`v1`, `v2`, ...) across multi-level branching (`v0 -> v1 -> {v2, v3 -> v5, v4}`), formats the ASCII tree with active head marker `*`, and rejects unknown ids.
- [x] Deletes leaf and interior nodes while reparenting direct children of a deleted interior node (`v3` deleted -> `v5` reparented to `v1`) without reusing deleted ids, and rejects deleting `v0` or the active `headId`.
- [x] Projects `TranscriptDocument` word and gap timestamps deterministically onto post-cut `PlannedSegment[]` timelines without re-running ASR.
- [x] Lazily migrates a pre-existing workspace with `project.json` and no `versions.json` to `v0` + `output/current.mp4` symlink without modifying existing files in `output/`.
- [x] Commits versions on `renderRoughCut`, `reframeVideo`, `renderBroll`, and `run_ffmpeg` (`commit: true`), skips commits when `commit: false` (`--no-commit`) or writing to `.cache/`, keeps `output/current.mp4` symlink synced, and protects `versions.json`, `versions/**`, `reframe.json`, and `output/current.mp4` against overwrites.
- [x] Branches off an earlier node (`v1`) after `v2`, `v3`, and `v5` exist without mutating or replaying sibling or downstream versions, restores exact declarative state snapshots on `checkoutVersion` (including restoring `v1`'s EDL to recover previously dropped words), and preserves reparented children's outputs intact when an interior node is deleted.
- [x] Marks `transcriptAligned: false` when a `custom` `run_ffmpeg` commit alters duration by more than `100` ms, while preserving `transcriptAligned: true` and inherited `segments.json` across `reframe` and `broll` stages.
- [x] Registers and invokes `list_versions`, `get_version`, projected `get_transcript`, and version-aware render tools over MCP (confirming non-render turns create no versions and `--no-commit` suppresses commits) and verifies `codex` and `claude` adapters approve the new tools.

## On a local machine

Fill these in when you run it.

- Machine / OS: Linux 6.8.0-138-generic
- FFmpeg version: 6.1.1-3ubuntu5
- Sample video(s): `input2.mp4` (copied workspace in `/tmp/shilp-proof-04.*`, source & `input2.shilp/` untouched)
- Date: 2026-12-29

- [x] Staged renders (`shilp render`, `shilp reframe --from v1`, `shilp broll render`) build a branching tree in `shilp versions <workspace>` without overwriting earlier outputs, and `output/current.mp4` symlinks cleanly to each newly committed version.
- [x] `shilp checkout <workspace> v1` switches `output/current.mp4` back to `v1`, restores `v1`'s working declarative state, and iterating from `v1` creates a new sibling branch without modifying `v2`, `v3`, or `v5`.
- [x] Running a non-render `shilp edit` or passing `--no-commit` produces no new node in `versions.json` and leaves `headId` and `output/current.mp4` unchanged.
- [x] `shilp versions delete <workspace> v3` deletes `versions/v3/` and reparents `v5` directly under `v1`, while `versions/v5/output.mp4` remains intact and playable.

## Record

Write which proofs failed, and any environment details, if any box above stays open.
