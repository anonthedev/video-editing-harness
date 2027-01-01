# Plan

Extend the existing TypeScript pnpm monorepo from features 01, 02, and 03 with a rooted workspace version tree (`versions.json` + immutable `versions/<id>/` snapshots + `output/current.mp4` symlink), pure transcript-to-segment time projection, declarative `reframe.json` persistence, version-aware render commits across CLI and MCP, and version management commands (`versions`, `checkout`, `label`, `delete`). Reuse existing workspace helpers (`packages/core/src/workspace.ts`), EDL compilation (`packages/core/src/edl.ts`), FFmpeg guardrails (`packages/media/src/ffmpeg-tools.ts`), renderers (`packages/media/src/{pipeline,faces,broll}.ts`), MCP server (`packages/mcp-server`), agent adapters (`packages/agents`), and `shilp` CLI (`apps/cli`). Do not alter `project.json`, `transcript.json`, `rms.json`, `vad.json`, or `faces.json` schemas, and do not auto-replay downstream branches.

## Core version tree model and transcript projection (`packages/core`)

- `packages/core/src/schema.ts`: Add Zod schemas and TypeScript types for `VersionKind` (`"source" | "rough_cut" | "reframe" | "broll" | "custom"`), `VersionStateFile` (`"edl.json" | "broll.json" | "reframe.json" | "segments.json"`), `VersionMetadata`, `VersionNode`, `VersionTreeDocument`, and `ReframeDocument` (wrapping `CropPlan` with revision metadata).
- `packages/core/src/versions.ts`: Pure, unit-tested version-tree functions:
  - `createInitialVersionTree(manifest)`: Initializes `version: 1`, `nextId: 1`, `headId: "v0"`, and root node `v0` (`parentId: null`, `kind: "source"`, `videoPath: manifest.sourcePath`, `transcriptAligned: true`).
  - `addVersionNode(tree, input)`: Validates `parentId` exists, allocates `v${tree.nextId}`, increments `nextId`, appends the immutable node, and advances `headId` to the new node.
  - `checkoutVersionNode(tree, versionId)`: Validates `versionId` exists and returns updated tree with `headId: versionId`.
  - `labelVersionNode(tree, versionId, label)`: Validates `versionId` exists and sets or clears `label`.
  - `deleteVersionNode(tree, versionId)`: Rejects `v0` (`Cannot delete root version \`v0\`.`) and active `headId` (`Cannot delete active head version \`<id>\`; checkout another version first.`), reparents every direct child whose `parentId === versionId` to `target.parentId`, removes `versionId`, and preserves `nextId`.
  - `getVersionLineage(tree, versionId)` and `getVersionChildren(tree, versionId)`: Pure tree traversal helpers.
  - `formatVersionTree(tree)`: Deterministic ASCII tree renderer (`├──`, `└──`, `│`) rooted at `v0` marking `headId` with `*`.
- `packages/core/src/transcript.ts`: Add pure `projectTranscriptToSegments(transcript, segments)` that maps kept `WordToken`s and remaining interior gaps onto the rendered post-cut `[0 .. outputDurationMs]` timeline (zero ASR calls).
- `packages/core/src/workspace.ts`: Add `versionsJson`, `versionsDir`, `versionDir(workspaceDir, id)`, `reframeJson`, and `currentOutputMp4` (`output/current.mp4`) to `workspacePaths()`, plus `readVersionTree()`, `writeVersionTree()`, `readReframeDocument()`, `writeReframeDocument()`, `readVersionSegments()`, and `writeVersionSegments()`.

## Version lifecycle, symlinks, guardrails, and version-aware renderers (`packages/media`)

- `packages/media/src/versions.ts`: Filesystem and media lifecycle built on `@shilp/core` pure functions:
  - `ensureVersionTree(workspaceDir)`: Lazily bootstraps `versions.json` (`v0`) and `output/current.mp4` symlink for newly created or pre-existing `.shilp` workspaces without touching existing `output/*.mp4` files.
  - `resolveVersionVideoPath(workspaceDir, node)` and `syncCurrentOutputSymlink(workspaceDir, targetPath)`: Atomically swaps `<workspace>/output/current.mp4` symlink via temp symlink + rename so `output/current.mp4` always points cleanly at the active version's MP4 (`sourcePath` for `v0`, `versions/<id>/output.mp4` for `v1+`).
  - `resolveBaseVersion(workspaceDir, baseVersionId?)`: Resolves `headId` or explicit `baseVersionId`, verifies its video file exists on disk (`Version \`<id>\` video file is missing: \`<path>\`.`), and returns its video path and state directory.
  - `commitRenderedVersion(options)`: Moves/writes a staged full-quality MP4 into `<workspace>/versions/vN/output.mp4`, probes metadata via `ffprobe`, snapshots applicable declarative state (`edl.json`, `broll.json`, `reframe.json`, `segments.json`, inheriting parent `segments.json` for timing-preserving visual stages and setting `transcriptAligned: false` if a `custom` FFmpeg render shifts duration by `> 100` ms), updates `versions.json`, updates `output/current.mp4`, optionally copies to an explicit `--out` path, and cleans up partial directories on failure.
  - `checkoutVersion(workspaceDir, versionId)`: Updates `headId`, syncs `output/current.mp4`, restores snapshotted declarative files from `versions/<id>/` to the workspace root, and clears working `broll.json`/`reframe.json` absent in `<id>` (resetting `edl.json` to keep-all if `<id>` had no EDL snapshot and `transcript.json` exists).
  - `deleteVersion(workspaceDir, versionId)`: Validates and reparents children via `deleteVersionNode()`, writes updated `versions.json`, and removes `<workspace>/versions/<id>/` from disk.
  - `labelVersion(workspaceDir, versionId, label)`, `listVersions(workspaceDir)`, and `getVersionDetails(workspaceDir, versionId?)`.
- `packages/media/src/ffmpeg-tools.ts`: Add `versions.json`, `reframe.json`, `output/current.mp4`, and `versions/` directory to `collectProtectedPaths()` so `run_ffmpeg` and render tools cannot overwrite committed versions or the active symlink.
- `packages/media/src/pipeline.ts`: Update `renderRoughCut()` to support `baseVersionId`, `commit` (default `true`, forced `false` when targeting `.cache/`), `label`, and `reason`; compile from `manifest.sourcePath` (`v0`) using the base version's or working `edl.json`, commit `versions/vN/output.mp4` + `edl.json` + `segments.json`, and copy to `outputPath` if explicitly requested alongside commit.
- `packages/media/src/faces.ts`: Update `reframeVideo()` to resolve its default input video from the base version (`headId` or `baseVersionId`), persist `reframe.json`, and commit `versions/vN/output.mp4` + `reframe.json` + inherited `segments.json` unless `commit: false` or targeting `.cache/`. Update `renderContactSheet()` to default to the active head video when no explicit `videoPath` is passed.
- `packages/media/src/broll.ts`: Update `renderBroll()` to resolve its default input video from the base version (`headId` or `baseVersionId`) and commit `versions/vN/output.mp4` + `broll.json` + inherited `segments.json` unless `commit: false` or targeting `.cache/`.
- `packages/media/src/index.ts`: Export `./versions.js`.

## MCP server, agent adapters, and CLI (`packages/mcp-server`, `packages/agents`, `apps/cli`)

- `packages/mcp-server/src/server.ts`:
  - Add `defaultCommit?: boolean`, `baseVersionId?: string`, `defaultLabel?: string`, and `defaultPrompt?: string` to `ShilpMcpDependencies` (so CLI `--no-commit`, `--from`, `--label`, and prompt propagate into agent tool calls).
  - Register `list_versions` and `get_version`.
  - Update `get_transcript` to project word/gap timestamps through the active version's `segments.json` when `transcriptAligned` is `true` and include `versionId` and `transcriptAligned` in the summary.
  - Extend `render_rough_cut`, `reframe_video`, `render_broll`, and `run_ffmpeg` schemas with optional `baseVersionId`, `commit`, `label`, and `reason`.
- `packages/agents/src/codex.ts` and `packages/agents/src/claude.ts`: Approve `list_versions` and `get_version`.
- `packages/agents/src/types.ts`: Update `RunEditInput` and `buildAgentEditPrompt()` with active `baseVersionId`, active video path/metadata, lineage summary, and explicit guidance: only call committing renders when producing a stage output; use `commit: false` for intermediate `.cache/` scratch files; never force-render when the user only asked to inspect or plan.
- `apps/cli/src/index.ts`:
  - Add `shilp versions <workspace>` (`list`, `show`, `checkout`, `label`, `delete`) and top-level `shilp checkout <workspace> <id>`.
  - Add `--from <id>`, `--label <name>`, and `--no-commit` flags to `shilp render`, `shilp reframe`, `shilp broll render`, and `shilp edit`, and pass `--from`, `--label`, `--no-commit`, and `--prompt` through `shilp mcp` when invoked by `shilp edit`.
  - Update `shilp transcript <workspace>` to project timestamps to the active head version when `segments.json` is active.
  - Update `shilp edit` so it no longer force-renders on exit when the agent did not run a render tool; report either the newly committed version(s) or the unchanged active head.

## Tests

- Initializes `versions.json` with root `v0`, allocates monotonic ids (`v1`, `v2`, ...) across multi-level branching (`v0 -> v1 -> {v2, v3 -> v5, v4}`), formats the ASCII tree with active head marker `*`, and rejects unknown ids.
- Deletes leaf and interior nodes while reparenting direct children of a deleted interior node (`v3` deleted -> `v5` reparented to `v1`) without reusing deleted ids, and rejects deleting `v0` or the active `headId`.
- Projects `TranscriptDocument` word and gap timestamps deterministically onto post-cut `PlannedSegment[]` timelines without re-running ASR.
- Lazily migrates a pre-existing workspace with `project.json` and no `versions.json` to `v0` + `output/current.mp4` symlink without modifying existing files in `output/`.
- Commits versions on `renderRoughCut`, `reframeVideo`, `renderBroll`, and `run_ffmpeg` (`commit: true`), skips commits when `commit: false` (`--no-commit`) or writing to `.cache/`, keeps `output/current.mp4` symlink synced, and protects `versions.json`, `versions/**`, `reframe.json`, and `output/current.mp4` against overwrites.
- Branches off an earlier node (`v1`) after `v2`, `v3`, and `v5` exist without mutating or replaying sibling or downstream versions, restores exact declarative state snapshots on `checkoutVersion` (including restoring `v1`'s EDL to recover previously dropped words), and preserves reparented children's outputs intact when an interior node is deleted.
- Marks `transcriptAligned: false` when a `custom` `run_ffmpeg` commit alters duration by more than `100` ms, while preserving `transcriptAligned: true` and inherited `segments.json` across `reframe` and `broll` stages.
- Registers and invokes `list_versions`, `get_version`, projected `get_transcript`, and version-aware render tools over MCP (confirming non-render turns create no versions and `--no-commit` suppresses commits) and verifies `codex` and `claude` adapters approve the new tools.

Local machine proofs (not unit tests): running staged CLI commands on a real talking-head video (`shilp render` -> `v1`, `shilp broll render` -> `v2`, `shilp reframe --from v1 --aspect 9:16` -> `v3`, `shilp broll render --from v3` -> `v5`, `shilp edit --from v1` -> `v4`), inspecting `shilp versions` ASCII tree, verifying `output/current.mp4` symlink tracks `shilp checkout` and playback in a local video player, running a non-render `shilp edit` (confirming no new version is spawned), and deleting interior node `v3` while confirming `v5` reparents to `v1` and remains playable.
