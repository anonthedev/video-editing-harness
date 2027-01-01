# 04 Workspace Versioning & Staged Edits

Tracks every rendered edit stage inside a workspace as an immutable node in a rooted version tree (`v0` source root with monotonic child ids `v1`, `v2`, ...) so creators can iterate in stages, branch from any earlier version, switch active versions, delete unwanted versions with child reparenting, and keep `output/current.mp4` pointing at the active render without overwriting prior edits. Leaves HyperFrames motion graphics, local web studio UI, low-resolution proxy generation, and automatic downstream replay of sibling or child branches alone. Depends on features 01, 02, and 03 for the workspace layout, rough-cut rendering, face reframing, B-roll compositing, FFmpeg guardrails, MCP server, and local coding agent adapters.

## CLI commands

| Command | Behavior |
| --- | --- |
| `shilp versions <workspace> [--json]` | Prints the workspace version tree rooted at `v0` with the active head marked `*`, node kind, label, duration, resolution, and reason or prompt. |
| `shilp versions show <workspace> <id> [--json]` | Prints full metadata for `<id>`, its lineage path from `v0`, its direct children, its video path, transcript alignment status, and snapshotted state files. |
| `shilp checkout <workspace> <id> [--json]` | Switches the active head to `<id>`, updates the `output/current.mp4` symlink, and restores `<id>`'s declarative workspace state (`edl.json`, `broll.json`, `reframe.json`). |
| `shilp versions checkout <workspace> <id> [--json]` | Alias for `shilp checkout <workspace> <id>`. |
| `shilp versions label <workspace> <id> "<label>" [--json]` | Sets or clears (`""`) a human-readable label on `<id>`. |
| `shilp versions delete <workspace> <id> [--json]` | Deletes `<id>` from the version tree and disk and reparents any direct children of `<id>` to `<id>`'s parent. |
| `shilp render <workspace> [--from <id>] [--label "<name>"] [--no-commit] [--out <file>] [--no-normalize] [--json]` | Renders the rough cut from `v0` source media using the base EDL and commits a new child version off `head` (or `--from <id>`) unless `--no-commit` is passed. |
| `shilp reframe <video-or-workspace> [--from <id>] [--label "<name>"] [--no-commit] [...]` | Reframes the active head video (or `--from <id>`) and commits a new child version with a persisted `reframe.json` snapshot unless `--no-commit` is passed. |
| `shilp broll render <workspace> [--from <id>] [--input <video>] [--label "<name>"] [--no-commit] [--out <file>] [--json]` | Composites `broll.json` onto the active head video (or `--from <id>` / `--input`) and commits a new child version unless `--no-commit` is passed. |
| `shilp edit <video-or-workspace> "<prompt>" [--from <id>] [--label "<name>"] [--no-commit] [--agent codex\|claude] [--out <file>] [--model <model>] [--no-normalize] [--json]` | Starts from the active head (or `--from <id>`) and creates a new version only when the agent executes a render tool without `--no-commit`; non-render turns leave the version tree and active head unchanged. |

## Defaults and workspace layout

| Setting | Value |
| --- | --- |
| Version tree manifest | `versions.json` inside `<workspace>/` |
| Committed version directory | `<workspace>/versions/<id>/` for every committed render (`v1`, `v2`, ...) |
| Committed video file | `<workspace>/versions/<id>/output.mp4` |
| Committed state snapshots | `<workspace>/versions/<id>/edl.json`, `broll.json`, `reframe.json`, and `segments.json` (only the files applicable to that version) |
| Root source node id | `v0` (`parentId: null`, `kind: "source"`, references `project.json` `sourcePath` in place without copying the source video) |
| Child node id sequence | Monotonic `v1`, `v2`, `v3`, ... tracked by `nextId` in `versions.json`; deleted ids are never reused |
| Active version pointer | `headId` in `versions.json` (defaults to `v0` on a new or migrated workspace) |
| Active output symlink | `<workspace>/output/current.mp4` symlinked to `versions/<headId>/output.mp4` (or `sourcePath` when `headId` is `v0`) |
| Default base version | Active `headId` when `--from` / `baseVersionId` is omitted |
| Default commit behavior on render commands | Commits a new version node unless `--no-commit` (CLI) or `commit: false` (MCP) is passed, or the render targets `.cache/` |
| Default commit behavior on `run_ffmpeg` | Does not commit (`commit: false`) unless explicitly called with `commit: true` |
| Default commit behavior on non-render commands | Never commits (`analyze`, `transcript`, `faces`, `contact-sheet`, `broll search/download/capture-web/render-html/plan`, `apply_edl_ops`, `apply_broll_ops`, `run_ffprobe`) |

## Version tree, commits, and branching

| Condition | Result |
| --- | --- |
| Workspace has `project.json` but no `versions.json` | Lazily initializes `versions.json` with root `v0` referencing `sourcePath`, `headId: "v0"`, `nextId: 1`, and creates the `output/current.mp4` symlink without modifying existing files in `output/`. |
| User or agent runs a render command (`render_rough_cut`, `reframe_video`, `render_broll`, or `run_ffmpeg` with `commit: true`) without `--no-commit` | Writes the rendered video to `<workspace>/versions/v<nextId>/output.mp4`, snapshots active declarative state files, adds the node with `parentId` set to the base version, increments `nextId`, moves `headId` to the new node, and updates the `output/current.mp4` symlink. |
| User passes `--out <file>` alongside a committing render command | Commits `versions/vN/output.mp4`, updates `output/current.mp4`, and copies the rendered MP4 to `<file>`. |
| User passes `--no-commit` (or MCP `commit: false`) or targets `.cache/` | Renders to the requested output path without creating a `versions/` entry, updating `versions.json`, or moving `headId` or `output/current.mp4`. |
| User runs a render or `shilp edit` with `--from <id>` while `headId` is another node (for example, branching off `v1` while `v2`, `v3`, and `v5` exist) | Uses `<id>`'s video and declarative state snapshot as the starting point, creates a new child node under `<id>` (for example, `v4` with `parentId: "v1"`), advances `headId` to the new node, and leaves all existing sibling and downstream nodes untouched. |
| User edits an earlier node such as `v1` after descendants such as `v5` already exist | Creates a new branch node under `v1` without replaying, re-rendering, or mutating `v2`, `v3`, or `v5`. |
| `shilp edit` completes without calling a committing render tool (for example, inspection, transcript review, declarative EDL/B-roll planning, or `--no-commit`) | Creates no version node, leaves `headId` and `output/current.mp4` unchanged, and reports the agent summary and current active version. |
| A render command or `shilp edit` fails partway through | Leaves `versions.json`, `headId`, `output/current.mp4`, and all existing `versions/` nodes untouched and removes any partial staging directory for the failed commit. |

## Checkout, state restoration, and deletion

| Condition | Result |
| --- | --- |
| `shilp checkout <workspace> <id>` targets a valid committed version | Updates `headId` to `<id>`, updates `output/current.mp4` symlink to `<id>`'s video, restores every declarative state file snapshotted in `versions/<id>/` to the workspace root, and clears declarative files (`broll.json`, `reframe.json`) not present in `<id>` (resetting `edl.json` to keep-all if `<id>` had no EDL snapshot and `transcript.json` exists). |
| `shilp checkout <workspace> v0` runs | Sets `headId` to `v0`, points `output/current.mp4` symlink to `sourcePath`, removes working `broll.json` and `reframe.json`, and resets working `edl.json` to keep-all if `transcript.json` exists. |
| `shilp versions delete <workspace> <id>` targets a leaf node that is not `v0` and not `headId` | Removes `<id>` from `versions.json`, deletes `<workspace>/versions/<id>/`, and keeps `nextId` unchanged. |
| `shilp versions delete <workspace> <id>` targets an interior node with direct children (for example, deleting `v3` when `v5` is under `v3`) | Reparents every direct child (`v5`) to the deleted node's `parentId` (`v1`), removes `<id>` from `versions.json`, deletes `<workspace>/versions/<id>/`, and leaves every reparented child's files and video intact. |
| `shilp versions delete <workspace> v0` runs | Fails with **Cannot delete root version `v0`.** |
| `shilp versions delete <workspace> <id>` targets the active `headId` | Fails with **Cannot delete active head version `<id>`; checkout another version first.** |
| Any command references a version id not present in `versions.json` | Fails with **Unknown version id: `<id>`.** |

## Timeline-aligned transcript across stages

| Condition | Result |
| --- | --- |
| `render_rough_cut` commits a version | Saves the compiled cut `segments.json` in `versions/<id>/` and marks `transcriptAligned: true`. |
| `reframe_video` or `render_broll` commits a child version off a parent that has `segments.json` | Copies `segments.json` into the child version directory and preserves `transcriptAligned: true`. |
| `get_transcript` or `shilp transcript` runs while `headId` has `segments.json` and `transcriptAligned: true` | Projects kept word and gap timestamps deterministically onto the active version's post-cut timeline without re-running ASR, so B-roll and future overlays align with the active version's MP4. |
| `run_ffmpeg` commits a `custom` version whose rendered duration differs from its parent's duration by more than `100` ms | Marks `transcriptAligned: false` on the new node so downstream tools know source word timestamps no longer align to that branch's audio. |
| `render_rough_cut` runs while checked out on a rough-cut node `v1` after editing `edl.json` | Compiles cleanly from `v0` source media (so previously dropped words can be restored without generational quality loss) and commits the new node with `parentId: "v1"`. |

## MCP tools

| Tool | Behavior |
| --- | --- |
| `list_versions` | Returns `headId`, `nextId`, and all nodes in the workspace version tree with lineage relationships, kinds, labels, durations, dimensions, and reasons. |
| `get_version` | Returns detailed metadata, `v0`-to-node lineage path, direct child ids, absolute video path, and snapshotted state files for a specified `versionId` (or active `headId`). |
| `get_transcript` | Returns word-indexed transcript timestamps projected onto the active version's timeline when `segments.json` is active and `transcriptAligned: true`, alongside active `versionId` and alignment status. |
| `render_rough_cut`, `reframe_video`, `render_broll` | Accept optional `baseVersionId`, `commit` (default `true`; forced `false` for `.cache/` outputs), `label`, and `reason`; return `versionId`, `parentId`, and `currentOutputPath` when committed. |
| `run_ffmpeg` | Accepts optional `commit` (default `false`), `baseVersionId`, `label`, and `reason` to commit a custom FFmpeg render as a `custom` version node. |

## Offline, accounts, and access

| State | Result |
| --- | --- |
| Machine is offline with no API keys set | All version tree reads, commits, checkouts, labels, deletes, symlinks, and transcript time projections run completely offline. |
| `run_ffmpeg` or any render tool attempts to overwrite `versions.json`, any file under `versions/`, `reframe.json`, or `output/current.mp4` | Fails immediately with **Refusing to overwrite source footage, an input file, or protected workspace metadata.** |
| `versions/<id>/output.mp4` is missing from disk when checking out or branching from `<id>` | Fails immediately with **Version `<id>` video file is missing: `<path>`.** |
| Workspace has no `project.json` when running `shilp versions`, `shilp checkout`, or `shilp versions delete` | Fails immediately with a clear workspace-not-initialized error. |

## Out of this feature

- HyperFrames compositions, kinetic captions, and HTML-native motion-graphics timelines (feature 05).
- Local web studio UI and visual version-tree browser (feature 06).
- Low-resolution proxy transcoding for fast preview editing.
- Automatic replay or re-rendering of sibling or downstream branches when an earlier version is edited.
- Multi-parent merge commits across sibling video branches.
