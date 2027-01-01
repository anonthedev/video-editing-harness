# 06 Local Web Studio UI

Provides a local-first browser studio launched from the CLI for a single workspace, combining a calm three-zone NLE workbench (44px tool rail with single-focus resizable left drawer, full-height center cinema monitor with unified transport, and collapsible right Agent Chat drawer) and the embeddable HyperFrames player with workspace-native tools for preview playback (including instant client-side skip-playback for unrendered EDL edits), visual version-tree management, interactive word-level transcript editing, HyperFrames composition authoring, and conversational agent chat (`codex`, `claude`, or ACP agents). Leaves rough-cut FFmpeg compilation (feature 01), YuNet face tracking and reframing algorithms (feature 02), stock search and Playwright web/HTML asset capture pipelines (feature 03), version-tree storage semantics (feature 04), and HyperFrames CLI rendering and checkout rules (feature 05) unchanged as the underlying engine. Depends on features 01, 02, 03, 04, and 05 for workspace state, media pipelines, version tree, HyperFrames compositions, MCP tools, and local coding agent adapters.

## CLI command

| Command | Behavior |
| --- | --- |
| `shilp studio <video-or-workspace> [--workspace <dir>] [--port <n>] [--no-open] [--agent codex\|claude] [--model <model>]` | Lazily initializes workspace metadata if `<video-or-workspace>` is a raw video file without running transcription upfront, starts the local studio HTTP server bound strictly to `127.0.0.1` on port `4173` (or `--port`), opens `http://127.0.0.1:<port>` in the default browser unless `--no-open` is passed, prints the local URL, and stays running until interrupted. |

## Defaults and workspace behavior

| Setting | Value |
| --- | --- |
| Bind host | `127.0.0.1` (loopback only; never binds to `0.0.0.0` or external interfaces) |
| Default port | `4173` (overridable via `--port <n>`) |
| Auto-open browser | Enabled by default (`--no-open` suppresses opening a browser tab) |
| Workspace scope | Single workspace per `shilp studio` process |
| Default agent in chat panel | `codex` (overridable via `--agent codex\|claude` or the in-panel agent selector) |
| Studio workbench zones | Three-zone resizable studio layout: left tool rail and single-focus drawer (**Script**, **Media**, **Audio**, **Motion**, **History**), full-height center **Monitor** with unified transport, and collapsible right **Agent Chat** drawer |
| Default preview mode | **HyperFrames live** when a composition is actively selected in the **HyperFrames** panel; **Draft EDL** when working `edl.json` differs from the active version's committed EDL; **Committed version** (`output/current.mp4`) otherwise |
| Safe-zone overlay margins | Top `14%`, bottom `20%`, right `15%`, left `4%` (`9:16` framing guides matching feature 02) |
| Concurrent workspace mutations | Serialized to one active render, analysis, face-tracking, or agent job at a time |
| Live workspace sync | Watches workspace metadata and composition files and pushes live updates to connected browser tabs when changes occur from the UI or an external CLI run |

## Preview player, overlays, and draft EDL playback

| Condition | Result |
| --- | --- |
| Active preview mode is **Committed version** | Streams the active `headId` video with HTTP byte-range support for instant scrubbing, displays play/pause, current time, total duration, playback speed, and a timeline scrubber, and keeps the highlighted word in **Transcript & EDL** synchronized to the playhead. |
| Active preview mode is **Draft EDL** and `transcript.json` exists | Compiles the current working `edl.json` into kept source segments, plays `v0` source footage through the browser player, skips dropped word ranges and trimmed pauses automatically on the client without invoking FFmpeg, displays draft timeline duration alongside time saved, and shows an **Unrendered EDL changes** badge with a **Render rough cut** button. |
| User scrubs the timeline bar in **Draft EDL** mode | Maps the scrubbed draft timeline position onto the exact corresponding `v0` source timestamp inside the matching kept segment and seeks immediately. |
| Active preview mode is **HyperFrames live** | Mounts the embedded HyperFrames player against the selected composition served from the local studio server so HTML/CSS/GSAP captions, PiP motion, and overlays scrub frame-accurately in the browser without encoding an MP4. |
| User enables the **Safe zones** toggle | Draws the `9:16` top/bottom/left/right safe-zone guide rectangle over the preview canvas without modifying any video file. |
| User enables the **Face boxes** toggle when `faces.json` exists | Draws the tracked face bounding box (highlighting `primaryTrackId`) interpolated to the current preview timestamp over the preview canvas. |
| User enables the **Face boxes** toggle when `faces.json` is absent | Displays **No face track yet** with a **Track faces** button that runs offline YuNet tracking (feature 02) and refreshes the overlay once complete. |
| User presses `Space` outside a text input | Toggles play and pause on the active preview player. |

## Version tree

| Condition | Result |
| --- | --- |
| Workspace opens in the studio | Renders the rooted version tree from `versions.json` (`v0` source root and all committed descendants), marks the active `headId` node, and shows each node's id, kind (`source`, `rough-cut`, `reframe`, `broll`, `hyperframes`, `custom`), label, duration, resolution, and transcript-alignment status. |
| User clicks **Checkout** on a version node | Runs feature 04 checkout to move `headId`, update `output/current.mp4`, restore that version's declarative workspace state (`edl.json`, `broll.json`, `reframe.json`, and `composition` when applicable), and refreshes all panels and the preview player. |
| User edits a version's **Label** | Updates the node's human-readable label in `versions.json` immediately without creating a new version node. |
| User clicks **Delete** on a non-root, non-head version node and confirms | Deletes the node from `versions.json` and disk, reparents its direct children to the deleted node's parent (matching feature 04), and updates the visual tree. |
| User views `v0` or the active `headId` node | Disables **Delete** with the explanation **Cannot delete root version `v0`.** or **Checkout another version before deleting the active head.** |
| User selects **Branch from** on any version node | Sets that node as the pending base version for the next **Agent Chat** turn or render action, displays a **Branching from `<id>`** indicator with a **Clear** button, and resets the indicator after the branched render commits. |

## Transcript and rough-cut EDL

| Condition | Result |
| --- | --- |
| Workspace has no `transcript.json` yet | Displays **Transcript not generated yet** with an **Analyze video** button that runs feature 01 analysis and populates the transcript and initial keep-all EDL. |
| Workspace has `transcript.json` and `edl.json` | Displays the word-indexed transcript as continuous prose with subtle inline marks for `[filler]` tokens, `[breath]` gaps, and long pauses, highlights the word at the active playhead, defaults to **Seek** mode (click seeks and selects, `Delete` cuts or restores selection, double-click toggles word), and provides an explicit **Seek / Cut** switch (`C` shortcut) for one-click toggle rough cutting. |
| User clicks a word, selects a word range, or clicks **Drop fillers** or **Trim pauses** | Applies the corresponding structured EDL operation to `edl.json`, saves a revision snapshot (matching feature 01), updates the draft duration and cut count, and switches or refreshes **Draft EDL** skip-playback immediately without rendering. |
| User clicks **Undo** in **Transcript & EDL** | Restores the previous EDL revision snapshot from workspace `revisions/` and refreshes **Draft EDL** playback immediately. |
| User clicks **Reset** in **Transcript & EDL** | Resets `edl.json` to keep all words with default render settings and refreshes **Draft EDL** playback. |
| User clicks **Render rough cut** | Runs feature 01 rough-cut rendering with feature 04 versioning from `v0` (parented to active `headId` or selected branch base), shows render progress, commits the new `rough-cut` version node, switches the preview to the newly committed version, and updates **Version Tree**. |

## Agent chat

| Condition | Result |
| --- | --- |
| User enters an edit prompt, chooses `codex` or `claude` (and optional model), and clicks **Send** | Starts the selected local coding agent child process wired to the workspace MCP server against the active `headId` (or selected **Branch from** node) and streams structured trace events (tool starts, tool completions, reasoning summaries, warnings, and final assistant message) live into the chat transcript. |
| Agent invokes mutating tools (`apply_edl_ops`, `apply_broll_ops`, `write_hyperframes_file`, `render_*`, etc.) during a turn | Pushes live workspace refresh events to the UI so **Transcript & EDL**, **HyperFrames**, **Version Tree**, and **Preview** reflect changes as they occur and settle on the new state when the turn completes. |
| User clicks **Stop** while an agent turn is running | Terminates the running agent child process cleanly, marks the turn as **Stopped** in chat, preserves any already-committed versions untouched, and releases the workspace job lock. |
| Agent turn completes without calling a committing render tool | Creates no new version node, leaves `headId` and `output/current.mp4` unchanged (matching feature 04), and displays the assistant summary in chat. |

## HyperFrames compositions

| Condition | Result |
| --- | --- |
| Workspace has no compositions under `compositions/` | Displays **No HyperFrames compositions yet** with a template selector (`overlay`, `pip`, `blank`), composition name input (default `main`), and **Create composition** button that runs feature 05 `init`. |
| Workspace has one or more compositions | Lets the user switch compositions, trigger **Live preview** in `<hyperframes-player>` (with synchronized base audio), and click **Sync context** to refresh `context.json` and `./media/` mirrors from the active version. |
| User clicks **Run check** | Runs `hyperframes lint` and `hyperframes check` (feature 05) and renders pass/fail status with structured error and warning diagnostics in the panel without committing a version. |
| User clicks **Render** (`overlay` or `composition` mode, with optional audio-preservation toggle) | Runs feature 05 validation and rendering, commits a new `hyperframes` version node with its composition snapshot, and refreshes **Version Tree** and **Preview**. |

## Offline, accounts, and access

| State | Result |
| --- | --- |
| Machine has no internet connection and no cloud API keys set | Studio launches and runs completely offline for playback, **Draft EDL** skip-playback, offline face tracking (`YuNet`), version-tree checkout/label/delete, B-roll placement editing/rendering of local assets, and HyperFrames authoring/preview/check/render. |
| User clicks **Analyze video** when `DEEPGRAM_API_KEY` is missing | Fails immediately and displays **DEEPGRAM_API_KEY is missing. Set it in .env or your environment.** inline in **Transcript & EDL**. |
| User submits an **Agent Chat** prompt for an agent CLI (`codex` or `claude`) that is not on `PATH` | Fails immediately and displays **Agent CLI `<name>` is not available on PATH.** inline in **Agent Chat** without altering workspace state. |
| Node.js runtime version is below `22.19.0` | Fails immediately when starting `shilp studio` with **HyperFrames requires Node.js >=22.19.0 (current: `<version>`).** |
| Requested `--port` is already in use | Fails immediately with **Port `<port>` is already in use; pass `--port <n>` to choose another port.** |
| A second render, analysis, face-tracking, or agent request arrives while another workspace job is active | Rejects the request with HTTP `409` and **Another workspace job is currently running.** |
| A mutating HTTP request originates from a cross-origin site (not `http://127.0.0.1:<port>` or `http://localhost:<port>`) | Rejects the request with HTTP `403` and **Cross-origin studio mutations are not allowed.** |
| A HyperFrames file read/write or media request attempts path traversal outside the workspace or writes inside `media/` | Rejects the request with HTTP `400`/`403` using the feature 05 boundary guardrails without touching disk. |

## Out of this feature

- Multi-workspace switching or remote/cloud hosting (authentication, multi-user sessions, or non-loopback network binding).
- In-browser HTML/CSS/JS code editor (use **Agent Chat** or your local editor to modify `compositions/<name>/`; the studio watches files and refreshes `<hyperframes-player>` live).
- Dedicated B-roll placement form, stock B-roll search forms, or Playwright interactive web-capture recorders built directly into the browser UI (continue using **Agent Chat**, **HyperFrames**, or the `shilp broll` CLI from feature 03).
- Visual drag-and-drop canvas positioning of arbitrary HTML/GSAP elements or node-based visual shader editing inside HyperFrames compositions.
- Low-resolution proxy transcoding for 4K source playback.
- Multi-speaker Active Speaker Detection (ASD) and audio music/SFX timeline tracks.
- External ACP agent adapters beyond `codex` and `claude`.
