# Plan

Extend the existing TypeScript pnpm monorepo from features 01–04 by installing `hyperframes` as a workspace dependency (bumping Node.js runtime requirement to `>=22.19.0`), adding pure HyperFrames context/template/path-boundary helpers in `packages/core`, implementing the HyperFrames CLI runner (`lint`, `check`, `preview`, `render`), transparent alpha overlay compositing, and version-tree composition snapshots in `packages/media`, and exposing `shilp hf` CLI commands and six MCP tools approved for `codex` and `claude`. Reuse existing workspace helpers (`packages/core/src/workspace.ts`), version tree lifecycle (`packages/core/src/versions.ts`, `packages/media/src/versions.ts`), FFmpeg guardrails (`packages/media/src/ffmpeg-tools.ts`), MCP server (`packages/mcp-server`), agent adapters (`packages/agents`), and `shilp` CLI (`apps/cli`). Do not alter `edl.json`, rough-cut rendering, `faces.json`, `reframe_video`, `render_broll`, or `render_html_asset`.

## Core schemas, templates, and composition context (`packages/core`)

- `packages/core/src/schema.ts`:
  - Extend `VersionKindSchema` with `"hyperframes"` and `VersionStateFileSchema` with `"composition"`.
  - Add optional `compositionName?: string` and `compositionMode?: "overlay" | "composition"` to `VersionNodeSchema`.
  - Add Zod schemas and TypeScript types for `HyperframesTemplate` (`"overlay" | "pip" | "blank"`), `HyperframesRenderMode` (`"overlay" | "composition"`), `HyperframesFaceAnchor`, `HyperframesAssetEntry`, and `HyperframesContextDocument` (`context.json`).
- `packages/core/src/hyperframes.ts`: Pure, unit-tested composition builders and validators:
  - `HYPERFRAMES_BOUNDARY_ERROR = "HyperFrames composition files must stay inside workspace compositions/."`
  - `sanitizeCompositionName(raw)`: Validates lowercase slug `[a-z0-9-_]`, rejecting empty strings, slashes, or traversal tokens.
  - `buildHyperframesContext(input)`: Pure builder assembling `context.json` from active `VersionNode` metadata, projected `TranscriptDocument` words/gaps (`transcriptAligned`, `sourceDurationMs`), optional `FaceTrackDocument` primary track anchor (`medianCenterX`, `medianCenterY`, `eyeLineRatio`), and workspace asset inventory.
  - `renderHyperframesTemplateHtml(template, context)`: Pure HTML/CSS/GSAP generator for:
    - `overlay`: transparent `<div id="root" data-composition-id="root">` pre-wired to `./context.json`, `9:16` safe-zone CSS custom properties (`14%` top, `20%` bottom, `15%` right, `4%` left), word-highlighted kinetic captions, and `window.__timelines.root`.
    - `pip`: full-screen app/B-roll container + circular face-bubble PiP (`border-radius: 50%`, `object-position` anchored from `context.face`, crisp border + drop shadow, GSAP corner-position keyframes helper) + safe-zone kinetic captions.
    - `blank`: minimal valid HyperFrames root composition with `window.__timelines.root`.
- `packages/core/src/workspace.ts`: Add `compositionsDir` (`compositions`), `compositionDir(workspaceDir, name)`, `compositionPaths(workspaceDir, name)` (`dir`, `indexHtml`, `contextJson`, `mediaDir`), and `compositionSnapshotDir` (`versions/<id>/composition`) to `versionPaths()`.
- `packages/core/src/index.ts`: Export `./hyperframes.js`.

## HyperFrames runner, overlay compositor, and version snapshots (`packages/media`)

- `packages/media/package.json` and root `package.json`: Add `hyperframes` dependency (`^0.10.81`) and set `"engines": { "node": ">=22.19.0" }`.
- `packages/media/src/hyperframes.ts`:
  - `assertHyperframesNodeVersion(currentVersion?)`: Parses `process.versions.node` and fails fast with `HyperFrames requires Node.js >=22.19.0 (current: \`<version>\`).` when below `22.19.0`.
  - `resolveHyperframesBin()`: Resolves the locally installed `hyperframes` binary from `node_modules` (no network `npx` invocation), failing clearly with `HyperFrames CLI is not available; run \`pnpm install\` to install \`hyperframes\`.` if missing.
  - `assertSafeCompositionFilePath(workspaceDir, compositionName, relFilePath)`: Enforces strict realpath containment inside `<workspace>/compositions/<name>/` and blocks writes inside `media/`.
  - `HyperframesRunner` injectable interface (defaulting to spawning local `hyperframes` CLI for `lint`, `check`, `preview`, `render`) so unit tests can exercise all orchestration and guardrails deterministically without launching Chromium on every test, plus an integration test exercising real local `hyperframes`.
  - `initHyperframesComposition()`, `syncHyperframesContext()`, `readHyperframesFile()`, `writeHyperframesFile()`, `checkHyperframesComposition()`, `previewHyperframesComposition()`:
    - Builds `context.json` from `resolveBaseVersion()`, `getVersionAlignedTranscript()`, optional `readFaceTrack()`, and probed `assets/{web,stock,generated}` files.
    - Mirrors `./media/base.mp4` and `./media/assets/...` inside `<workspace>/compositions/<name>/media/` via atomic hard links (falling back to copy on cross-device mounts) so every referenced media file resolves inside the composition root for HyperFrames's `isSafePath` guard.
  - `renderHyperframesComposition(options)`:
    - Runs `checkHyperframesComposition()` first unless `skipCheck: true`.
    - In `overlay` mode: renders transparent ProRes 4444 MOV (`hyperframes render --format mov --fps <fps> --output <cache-mov>`) and composites it onto the base version video in one FFmpeg pass (`[0:v][1:v]overlay=0:0:format=auto[v]` + `-map 0:a? -c:a copy`), deleting the temporary MOV on completion or error.
    - In `composition` mode: renders MP4 (`hyperframes render --format mp4 --fps <fps> --output <staged-mp4>`); when `preserveBaseAudio !== false`, base version has audio, and rendered duration matches base duration within `100` ms, remuxes base version audio bit-exact (`-c:v copy -c:a copy`).
    - When committing (default `true`, forced `false` for `commit: false` or `.cache/` output): commits via `commitRenderedVersion()` with `kind: "hyperframes"`, copies composition source files (excluding `media/` and render caches) into `<workspace>/versions/vN/composition/`, records `compositionName` and `compositionMode`, inherits `edl.json` / `broll.json` / `reframe.json` / `segments.json`, updates `output/current.mp4`, and copies to `--out` if requested.
- `packages/media/src/versions.ts`:
  - Extend `commitRenderedVersion()` to accept `compositionSnapshotDir`, `compositionName`, and `compositionMode`, copying composition source files (skipping `media/` and render caches) into `versions/vN/composition/` and adding `"composition"` to `stateFiles`.
  - Extend `checkoutVersion()` / `restoreDeclarativeStateForVersion()` so checking out a `hyperframes` node restores `versions/<id>/composition/` back to `<workspace>/compositions/<compositionName>/` and re-links `./media/` to the version's parent base video and workspace `assets/`.
- `packages/media/src/index.ts`: Export `./hyperframes.js`.

## MCP server, agent adapters, and CLI (`packages/mcp-server`, `packages/agents`, `apps/cli`)

- `packages/mcp-server/src/server.ts`:
  - Add optional `hyperframesRunner?: HyperframesRunner` to `ShilpMcpDependencies`.
  - Register `init_hyperframes_composition`, `sync_hyperframes_context`, `read_hyperframes_file`, `write_hyperframes_file`, `check_hyperframes`, and `render_hyperframes` (propagating `defaultCommit`, `pendingBaseVersionId`, `defaultLabel`, and `defaultPrompt`).
- `packages/agents/src/codex.ts` and `packages/agents/src/claude.ts`: Approve all six new HyperFrames MCP tools.
- `packages/agents/src/types.ts`: Update `buildAgentEditPrompt()` with concise guidance on using HyperFrames for kinetic word-highlighted captions (`overlay` mode), full-screen app demos with circular face-bubble PiP that glides out of the way of active UI (`composition` mode + `pip` template), and animated intros/outros/diagrams — reusing `context.json` timings/face anchor and always running `check_hyperframes` before `render_hyperframes`.
- `apps/cli/src/index.ts`: Add `shilp hf` subcommand routing (`init`, `sync`, `check`, `preview`, `render`) plus detailed `shilp help hf` documentation.

## Tests

- Validates composition slug sanitization, builds `context.json` from projected rough-cut timings, `faces.json` primary anchor, and workspace assets (and handles missing transcript/faces cleanly), and generates valid `overlay`, `pip`, and `blank` HTML templates with `data-composition-id="root"` and `window.__timelines`.
- Enforces minimum Node.js `>=22.19.0` check and strict `<workspace>/compositions/<name>/` path boundary (rejecting `..`, absolute paths, symlink escapes, and writes inside `media/`).
- Scaffolds and syncs a composition against a versioned workspace (`v0 -> v1` rough cut), verifies `context.json` carries `v1`'s projected timings without re-running ASR, verifies `./media/base.mp4` and `./media/assets/...` hard-linked mirrors resolve inside the composition directory, and confirms `init`, `sync`, `write`, and `check` create zero version nodes.
- Blocks `renderHyperframesComposition()` when `check` reports errors (unless `skipCheck: true`), and verifies `overlay` mode composites a transparent alpha MOV over a synthetic MP4 with bit-exact base audio (`-c:a copy`), deletes the temporary MOV, and commits a `hyperframes` version node with `versions/vN/composition/` snapshot and synced `output/current.mp4` symlink.
- Verifies `composition` mode renders full MP4, preserves base audio when durations match within `100` ms, marks `transcriptAligned: false` when duration changes by `>100` ms (e.g. intro added), skips commit when `commit: false` (`--no-commit`) or targeting `.cache/`, and restores the snapshotted composition + `./media/` links on `checkoutVersion()`.
- Registers and invokes all six HyperFrames MCP tools (`init_hyperframes_composition`, `sync_hyperframes_context`, `read_hyperframes_file`, `write_hyperframes_file`, `check_hyperframes`, `render_hyperframes`) over MCP and verifies `codex` and `claude` adapters approve them.

Local machine proofs (not unit tests): upgrading local Node.js to `>=22.19.0`, running `shilp hf init` (`overlay` and `pip` templates) on a real versioned workspace copy, verifying `shilp hf check` passes via real local `hyperframes` CLI, launching `shilp hf preview` in a local browser to scrub kinetic captions and circular face-bubble PiP motion, running `shilp hf render` in both `overlay` and `composition` modes (inspecting output contact sheets and audio sync), and running `shilp checkout` between versions to verify composition source restoration.
