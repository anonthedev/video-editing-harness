# Plan

Add a local-first web studio workspace package (`apps/studio`) that combines a loopback-only Hono HTTP/SSE server wired directly to `@shilp/core`, `@shilp/media`, `@shilp/mcp-server`, and `@shilp/agents` with a React 19 + Vite browser application built around a three-zone NLE workbench (44px tool rail + single-focus resizable left drawer, full-height center cinema monitor with unified drag transport, and collapsible right Agent Chat drawer) and `@hyperframes/player` (`<hyperframes-player>` web component). Reuse every deterministic pipeline, guardrail, version-tree lifecycle, and MCP tool from features 01–05 without modifying rough-cut rendering semantics, YuNet detection math, B-roll FFmpeg compositing, `versions.json` schema, or HyperFrames CLI rendering. Keep pure draft-EDL playback time-mapping, studio HTTP/Origin security checks, and single-job lock state in unit-tested modules.

## Pure studio timeline & state helpers (`packages/core`)

- `packages/core/src/studio.ts`: Pure, unit-tested helpers shared by server and UI:
  - `DraftPlaybackSegment` and `DraftPlaybackPlan` types derived from `PlannedSegment[]` (`compileEdlSegments` output), including cumulative `draftStartMs`, `draftEndMs`, `sourceStartMs`, `sourceEndMs`, `totalDraftDurationMs`, `sourceDurationMs`, and `savedMs`.
  - `buildDraftPlaybackPlan(segments, sourceDurationMs)`: Maps kept `PlannedSegment[]` into contiguous draft timeline ranges without mutating the segments.
  - `mapDraftTimeToSourceMs(plan, draftMs)`: Maps a scrubbed draft timeline timestamp onto the exact `v0` source timestamp inside the matching kept segment (clamping cleanly to `[0, totalDraftDurationMs]`).
  - `mapSourceTimeToDraftMs(plan, sourceMs)`: Maps a playing `<video>` `currentTime` in `v0` source space back to the draft timeline and reports whether the source playhead has entered a dropped gap (`skipToSourceMs` pointing to the next kept segment's `sourceStartMs`, or `reachedEnd: true` past the last kept segment).
  - `isEdlDirtyAgainstVersion(workingEdl, committedEdl)`: Deterministic comparison determining whether working `edl.json` has unrendered edits relative to the active version's snapshotted `edl.json`.
- `packages/core/src/edl.ts`: Add `readPreviousEdlRevision(workspaceDir, currentRevision)` helper (in `packages/core/src/workspace.ts`) to load `revisions/rev-XXXX.json` for deterministic **Undo** in **Transcript & EDL**.
- `packages/core/src/index.ts`: Export `./studio.js` and the revision-undo helper.

## Cancellable agent runs (`packages/agents`)

- `packages/agents/src/types.ts`: Add optional `signal?: AbortSignal` to `RunEditInput` and `aborted?: boolean` to `RunEditResult`.
- `packages/agents/src/codex.ts` and `packages/agents/src/claude.ts`: Wire `input.signal` to send `SIGTERM` (with fallback `SIGKILL` after timeout) to the spawned child process and resolve cleanly with `aborted: true`, preserving live `onTrace` streaming and existing CLI behavior when `signal` is omitted.

## Studio backend server & API (`apps/studio/src/server/`)

- `apps/studio/package.json`: Workspace package `@shilp/studio` depending on `@shilp/core`, `@shilp/media`, `@shilp/agents`, `@shilp/mcp-server`, `hono`, `@hono/node-server`, `react` (`^19`), `react-dom` (`^19`), `zustand`, `@hyperframes/player` (`0.10.81`), `@hyperframes/studio-server` (`0.10.81`), and Vite dev/build tooling.
- `apps/studio/src/server/security.ts`: Pure, unit-tested request guardrails:
  - `assertLoopbackHost(host)`: Enforces `127.0.0.1` binding.
  - `assertSameOriginMutation(request, port)`: Rejects mutating requests (`POST`, `PUT`, `PATCH`, `DELETE`) whose `Origin` header is present and not `http://127.0.0.1:<port>` or `http://localhost:<port>` with HTTP `403` (`Cross-origin studio mutations are not allowed.`).
  - `WorkspaceJobLock`: In-memory single-flight workspace mutation lock with active job metadata (`id`, `kind`, `startedAt`, `abortController`) rejecting overlapping jobs with HTTP `409` (`Another workspace job is currently running.`).
- `apps/studio/src/server/app.ts`: Injectable Hono application factory `createShilpStudioApp(options)` (accepting injectable media/agent dependencies so every route is unit-testable via `app.request(...)` without spawning browsers or FFmpeg):
  - **Workspace & media endpoints**:
    - `GET /api/state`: Aggregated snapshot of `project.json`, `versions.json` (plus active node details), `transcript.json` (projected onto active version when aligned + raw source words for **Draft EDL**), `edl.json`, `draftPlan`, `isEdlDirty`, `canUndoEdl`, `broll.json`, `faces.json` summary + frames, workspace asset inventory (`assets/{stock,web,generated}`), composition list, active job status, and available agent CLIs (`codex`, `claude`).
    - `GET /api/media/video/:versionId`: HTTP `Range` (`206 Partial Content`) MP4 streaming for `v0` or any committed version using `@hyperframes/studio-server`'s `openRangeEnd` / `getMimeType` helpers and path containment checks.
    - `GET /api/media/assets/*`: Read-only workspace asset streaming strictly inside `<workspace>/assets/`.
    - `GET /api/compositions/:name/preview/*`: Serves composition files and `./media/` links strictly inside `<workspace>/compositions/<name>/` for `<hyperframes-player>` live scrubbing.
    - `GET /api/events`: Server-Sent Events stream broadcasting workspace file-watcher updates (`fs.watch` debounced over workspace JSON/composition files), job status changes, and live `AgentTraceEvent` messages.
  - **Version tree endpoints**:
    - `POST /api/versions/:id/checkout`, `PATCH /api/versions/:id/label`, `DELETE /api/versions/:id`.
  - **Transcript, EDL & face endpoints**:
    - `POST /api/analyze` (runs `analyzeVideo`), `POST /api/faces` (runs `trackFaces`), `POST /api/edl/ops` (runs `applyEdlOps` + persists revision), `POST /api/edl/undo` (restores prior revision snapshot), `POST /api/edl/reset`, `POST /api/render/rough-cut` (runs `renderRoughCut` with optional `baseVersionId` and `label`).
  - **B-roll endpoints**:
    - `POST /api/broll/ops` (runs `mutateBrollPlan`), `POST /api/render/broll` (runs `renderBroll`).
  - **HyperFrames endpoints**:
    - `POST /api/hf/init`, `POST /api/hf/:name/sync`, `GET /api/hf/:name/files`, `GET /api/hf/:name/file`, `PUT /api/hf/:name/file`, `POST /api/hf/:name/check`, `POST /api/hf/:name/render` (strictly enforcing `assertSafeCompositionFilePath` and `assertHyperframesNodeVersion`).
  - **Agent chat endpoints**:
    - `POST /api/agent/chat` (starts `adapter.runEdit` under `WorkspaceJobLock` with `AbortController`, passing `--from` base version and MCP server command, streaming every `AgentTraceEvent` over SSE and recording chat history in memory for the session), `POST /api/agent/stop` (aborts active agent job cleanly).
- `apps/studio/src/server/start.ts`: `startShilpStudioServer(options)` checking Node.js `>=22.19.0`, lazily initializing workspace (`ensureProjectWorkspace` + `ensureVersionTree`) without running Deepgram upfront, serving the built `apps/studio/dist/client` static bundle alongside the Hono API on `127.0.0.1:<port>`, mapping `EADDRINUSE` to `Port \`<port>\` is already in use; pass \`--port <n>\` to choose another port.`, and opening the default browser when `openBrowser !== false`.

## Studio frontend application (`apps/studio/src/client/`)

- Built as a calibrated true-neutral dark studio workspace with a three-zone resizable layout (`layout.ts` persisted to `localStorage`), left tool rail (`Script`, `Media`, `Audio`, `Motion`, `History`), full-height center cinema monitor with unified drag scrubber across all preview modes, and collapsible right Agent Chat drawer, backed by a single Zustand store synced via `GET /api/state` and `EventSource('/api/events')`:
  - `PreviewPanel`: Switches between `<video>` (**Committed version** and **Draft EDL** skip-playback driven by `mapSourceTimeToDraftMs` / `mapDraftTimeToSourceMs` on `timeupdate` + `requestAnimationFrame`) and `<hyperframes-player>` (`@hyperframes/player`, **HyperFrames live**), with transport controls, speed selector, timeline scrubber displaying kept segments and B-roll markers, **Safe zones** SVG overlay (`14%` top, `20%` bottom, `15%` right, `4%` left), **Face boxes** SVG overlay (with **Track faces** prompt when `faces.json` is missing), and global `Space` play/pause shortcut (ignored inside inputs/CodeMirror).
  - `VersionTreePanel`: Visual rooted tree (`buildVersionTreeHierarchy`), active head badge, **Checkout**, inline **Label** edit, confirmed **Delete** (disabled on `v0` and `headId`), and **Branch from** base selector synchronized with the header indicator and **Agent Chat** / render actions.
  - `TranscriptEdlPanel`: Word-indexed interactive transcript highlighting the active playhead word, `[filler]`/`[breath]`/pause badges, click-to-seek and toggle drop/keep, shift-click range drop/keep, **Drop fillers**, **Trim pauses**, **Undo**, **Reset**, **Analyze video** (when unanalyzed), and **Render rough cut**.
  - `AgentChatPanel`: Agent picker (`codex` / `claude` with availability badges), optional model input, active **Branch from** banner, live streaming tool-call/reasoning trace cards, **Send** / **Stop** controls, and assistant markdown summary.
  - `HyperframesPanel`: Composition selector and scaffold form (`overlay`/`pip`/`blank`), **Sync context**, **Live preview**, **Run check** diagnostic list, and **Render** (`overlay`/`composition` + audio toggle).

## CLI integration (`apps/cli`)

- `apps/cli/package.json`: Add `@shilp/studio` workspace dependency.
- `apps/cli/src/index.ts`:
  - Add `shilp studio <video-or-workspace> [--workspace <dir>] [--port <n>] [--no-open] [--agent codex|claude] [--model <model>]` command calling `startShilpStudioServer()`.
  - Add `shilp help studio` documentation and list `shilp studio` in top-level `shilp --help`.

## Tests

- Builds a `DraftPlaybackPlan` from compiled kept segments, maps scrubbed draft timestamps to exact `v0` source timestamps, advances source playhead across dropped gaps via `mapSourceTimeToDraftMs`, detects end-of-draft, and detects whether working `edl.json` is dirty relative to the active version.
- Enforces `127.0.0.1` loopback host validation, rejects cross-origin mutating requests with HTTP `403`, enforces single-flight `WorkspaceJobLock` with HTTP `409` on concurrent mutations, and maps `EADDRINUSE` and Node.js `<22.19.0` to exact error messages.
- Serves `GET /api/state` on an unanalyzed workspace lazily initialized offline without requiring `DEEPGRAM_API_KEY`, streams video via HTTP `Range` (`206 Partial Content`), and blocks path traversal on media and HyperFrames file endpoints.
- Executes EDL mutations (`apply_edl_ops`, **Undo** via `revisions/`, **Reset**) and rough-cut rendering over HTTP, verifies `versions.json` commits and checkout/label/delete (reparenting direct children and rejecting `v0` / active `headId` deletion).
- Executes B-roll placement mutations (`add_clip`, `update_clip`, `remove_clip`, overlap rejection) and HyperFrames endpoints (`init`, `sync`, file read/write with `media/` write block, `check`, `render`) over HTTP with injectable runners.
- Streams `AgentTraceEvent` messages over SSE during `POST /api/agent/chat`, aborts an in-flight agent process cleanly via `POST /api/agent/stop` (releasing `WorkspaceJobLock`), and leaves `versions.json` unchanged when an agent turn does not render.
- Parses `shilp studio` CLI flags (`--port`, `--no-open`, `--agent`, `--model`, `--workspace`) cleanly and validates client bundle compilation (`apps/studio` Vite build + TypeScript typecheck).

Local machine proofs (not unit tests): launching `shilp studio <video.mp4>` on Linux with Node.js `>=22.19.0` in a real browser, verifying offline launch on an unanalyzed video, clicking **Analyze video** and toggling words/fillers to hear instant client-side **Draft EDL** skip-playback before rendering, rendering a rough cut and verifying **Version Tree** checkout/label/branch/delete, adding and rendering a B-roll placement, editing a HyperFrames composition live in `<hyperframes-player>` with `check` and `render`, toggling **Safe zones** and **Face boxes** overlays, and running a live **Agent Chat** turn with streaming progress and **Stop** cancellation.
