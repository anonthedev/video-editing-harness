# 05 HyperFrames Compositions, Kinetic Captions & Dynamic Overlays

Integrates HyperFrames into the workspace as an additive HTML/CSS/GSAP motion-graphics, kinetic-captions, and dynamic-layout stage (`overlay` mode for transparent alpha graphics composited over the active video with bit-exact audio, and `composition` mode for full-screen app demos with animated circular face-bubble PiP, intro hooks, outro CTAs, and standalone animated scenes), pre-populated with the active version's projected transcript timings and face anchor, validated before encoding via `hyperframes check`, and committed into the feature 04 version tree with composition source snapshots. Leaves rough-cut audio/EDL compilation (feature 01), face detection and reframing (feature 02), stock B-roll and Playwright web/HTML assets (feature 03), and the local web studio UI (feature 06) intact and separate. Depends on features 01, 02, 03, and 04 for the workspace layout, projected transcript timings, cached face anchors, B-roll/web assets, FFmpeg guardrails, version tree, MCP server, and local coding agent adapters.

## CLI commands

| Command | Behavior |
| --- | --- |
| `shilp hf init <workspace> [--name <name>] [--template overlay\|pip\|blank] [--from <id>] [--width <px>] [--height <px>] [--duration <sec>] [--fps <n>] [--force] [--json]` | Scaffolds a HyperFrames composition inside `<workspace>/compositions/<name>/` with `index.html`, `context.json` (projected word timings, active video metadata, face anchor, and workspace asset list), and local `./media/` hard-linked mirrors without creating a version node. |
| `shilp hf sync <workspace> [--name <name>] [--from <id>] [--json]` | Regenerates `<workspace>/compositions/<name>/context.json` and `./media/` hard-linked mirrors from the active version (or `--from <id>`) without overwriting `index.html`. |
| `shilp hf check <workspace> [--name <name>] [--json]` | Runs HyperFrames structural `lint` and headless-browser `check` against `<workspace>/compositions/<name>/` and prints any errors or warnings without rendering or committing a version. |
| `shilp hf preview <workspace> [--name <name>] [--port <n>]` | Launches the local HyperFrames live browser preview server for `<workspace>/compositions/<name>/` without rendering or committing a version. |
| `shilp hf render <workspace> [--name <name>] [--mode overlay\|composition] [--from <id>] [--label "<name>"] [--no-commit] [--preserve-audio\|--composition-audio] [--skip-check] [--out <file>] [--json]` | Validates the composition via `hyperframes check` (unless `--skip-check`), renders a transparent overlay composited onto the base video (`overlay`) or full HyperFrames MP4 (`composition`), and commits a new `hyperframes` version node with a composition snapshot unless `--no-commit` is passed. |

## Defaults and workspace layout

| Setting | Value |
| --- | --- |
| Compositions directory | `<workspace>/compositions/<name>/` (strict write boundary for composition authoring) |
| Default composition name | `main` (sanitized lowercase slug `[a-z0-9-_]`) |
| Composition entry file | `<workspace>/compositions/<name>/index.html` (`data-composition-id="root"`) |
| Auto-exported workspace context | `<workspace>/compositions/<name>/context.json` (active `versionId`, video dimensions/fps/duration, `transcriptAligned`, projected `words` and `gaps` from feature 04, primary `face` median anchor from `faces.json` when present, and workspace `assets/` inventory) |
| Local media mirror directory | `<workspace>/compositions/<name>/media/` (`base.mp4` hard-linked to base version video, `assets/` hard-linked to `<workspace>/assets/` files, with copy fallback across filesystems so every media path satisfies HyperFrames's project-root containment check) |
| Default scaffold template | `overlay` (`overlay`: transparent kinetic captions + `9:16` safe-zone CSS variables; `pip`: full-screen app/B-roll canvas + circular face-bubble PiP auto-centered from `faces.json` with GSAP corner-glide helpers + captions; `blank`: minimal valid HyperFrames root) |
| Default render mode | `overlay` (`overlay` composites a transparent alpha intermediate onto the base video; `composition` renders a full HyperFrames MP4) |
| Transparent overlay intermediate format | ProRes 4444 MOV with alpha (`--format mov`) written in `<workspace>/.cache/` and removed after H.264 MP4 compositing |
| Audio handling in `overlay` mode | Preserves base version audio bit-exact (`-c:a copy`) |
| Audio handling in `composition` mode | Preserves base version audio (`-c:a copy`) by default when targeting a base version with audio whose duration matches within `100` ms (`--composition-audio` / `preserveBaseAudio: false` keeps HyperFrames-rendered audio instead) |
| Pre-render validation gate | Runs `hyperframes lint` and `hyperframes check` before encoding unless `--skip-check` / `skipCheck: true` is passed |
| Committed version kind | `hyperframes` in `versions.json` |
| Committed composition snapshot | `<workspace>/versions/<id>/composition/` (copies composition source files including `index.html`, CSS/JS, and `context.json`, excluding `media/` and render caches) |
| Default commit behavior | `shilp hf render` / `render_hyperframes` commits a new version unless `--no-commit` / `commit: false` is passed or `outputPath` targets `.cache/`; `init`, `sync`, `write`, `check`, and `preview` never commit versions |
| Minimum Node.js runtime | `>=22.19.0` (required by `hyperframes`) |

## Composition authoring, timings, and dynamic layouts

| Condition | Result |
| --- | --- |
| `shilp hf init` or `init_hyperframes_composition` runs on a workspace with `transcript.json` | Populates `context.json` with the active base version's projected word and gap timestamps from feature 04 without re-running ASR. |
| Workspace has cached `faces.json` with a detected `primaryTrackId` | Populates `context.json` `face` with `trackId`, `medianCenterX`, `medianCenterY`, and `eyeLineRatio` so circular face-bubble PiP centers cleanly on the speaker's face. |
| Workspace has no `transcript.json` or no `faces.json` | Still initializes `context.json` cleanly with `words: []`, `gaps: []`, and `face: null` so standalone animated intros, outros, and motion scenes work offline without ASR or face tracking. |
| Agent reads or writes composition files via `read_hyperframes_file` / `write_hyperframes_file` | Allows UTF-8 text reads and writes strictly inside `<workspace>/compositions/<name>/` (blocking `..`, absolute paths, symlink escapes, and writes inside `media/`). |
| `shilp hf init` targets an existing composition directory without `--force` | Fails immediately with **Composition `<name>` already exists. Pass --force to overwrite.** |
| Composition uses `pip` template or custom circular face-bubble HTML/CSS/GSAP | Embeds `./media/base.mp4` inside a circular masked `<video>` container positioned via CSS and animated smoothly across corners with GSAP on top of full-screen `./media/assets/...` web/app clips so active UI controls stay uncovered. |

## Validation, rendering, and versioning (`04` integration)

| Condition | Result |
| --- | --- |
| `shilp hf check` or `check_hyperframes` finds lint or runtime/layout/contrast errors | Reports structured diagnostics and returns failure before any full render runs. |
| `shilp hf render` runs in `overlay` mode (default) | Runs `hyperframes check`, renders a transparent ProRes 4444 MOV intermediate at the base video's resolution and fps inside `.cache/`, composites it over the base version's MP4 in a single FFmpeg pass with `-c:a copy`, removes the intermediate MOV, and commits `versions/vN/output.mp4` + `versions/vN/composition/`. |
| `shilp hf render` runs in `composition` mode | Runs `hyperframes check`, renders the full HyperFrames composition to MP4, muxes the base version's audio with `-c:a copy` when `preserveBaseAudio` is enabled and duration matches within `100` ms, and commits `versions/vN/output.mp4` + `versions/vN/composition/`. |
| Rendered `hyperframes` version duration stays within `100` ms of a `transcriptAligned: true` base version | Inherits `segments.json` from the base version and preserves `transcriptAligned: true`. |
| Rendered `hyperframes` version duration differs by more than `100` ms (for example, adding a 2-second intro hook or rendering a standalone clip) | Marks `transcriptAligned: false` on the committed node. |
| `shilp checkout <workspace> <id>` checks out a `hyperframes` version | Moves `headId`, updates `output/current.mp4` symlink, restores `versions/<id>/composition/` into `<workspace>/compositions/<compositionName>/`, and re-syncs `./media/` hard-linked mirrors to the parent base video and workspace `assets/`. |
| `shilp hf render` fails during `check` or encoding | Leaves `versions.json`, `headId`, `output/current.mp4`, and all committed versions untouched and removes any partial staging files. |

## MCP tools

| Tool | Behavior |
| --- | --- |
| `init_hyperframes_composition` | Scaffolds `<workspace>/compositions/<name>/` (`overlay`, `pip`, or `blank` template), writes `context.json` from existing projected timings and `faces.json`, links `./media/`, and returns the composition directory and file paths. |
| `sync_hyperframes_context` | Refreshes `context.json` and `./media/` hard-linked mirrors for an existing composition from the active head or `baseVersionId` without modifying authored HTML/CSS/JS. |
| `read_hyperframes_file` | Reads a UTF-8 file strictly inside `<workspace>/compositions/<name>/`. |
| `write_hyperframes_file` | Writes or updates a UTF-8 HTML, CSS, JS, or JSON file strictly inside `<workspace>/compositions/<name>/` without committing a version. |
| `check_hyperframes` | Runs `hyperframes lint` and `hyperframes check` on `<workspace>/compositions/<name>/` and returns pass/fail status with structured diagnostics. |
| `render_hyperframes` | Validates via `hyperframes check` (unless `skipCheck: true`), renders `overlay` (transparent alpha composited onto base video with `-c:a copy`) or `composition` (full MP4), and commits a `hyperframes` version node with composition snapshot unless `commit: false` or targeting `.cache/`. |

## Offline, accounts, and access

| State | Result |
| --- | --- |
| Machine is offline with no API keys set | All HyperFrames scaffolding, file authoring, `check`, `preview`, and `render` operations run locally when compositions use bundled/local fonts and assets (no cloud API keys required). |
| Node.js runtime version is below `22.19.0` | Fails immediately before running HyperFrames with **HyperFrames requires Node.js >=22.19.0 (current: `<version>`).** |
| Local `hyperframes` binary or Chromium browser is missing | Fails immediately with **HyperFrames CLI is not available; run `pnpm install` to install `hyperframes`.** or surfaces the browser availability error clearly without writing partial outputs. |
| `ffmpeg` or `ffprobe` is missing from `PATH` | Fails immediately with **ffmpeg and ffprobe are required on PATH.** |
| Composition name or file path attempts traversal (`..`, absolute path, symlink escape, or writes into `media/`) | Fails immediately with **HyperFrames composition files must stay inside workspace compositions/.** |
| `render_hyperframes` output path targets source footage, `versions.json`, `versions/**`, or `output/current.mp4` | Fails immediately with **Refusing to overwrite source footage, an input file, or protected workspace metadata.** |

## Out of this feature

- Local web studio UI embedding `@hyperframes/player` with visual timeline scrubbing and version-tree controls (feature 06).
- Removing or replacing feature 03's `render_broll` or `render_html_asset` tools.
- Cloud/serverless HyperFrames rendering (`@hyperframes/aws-lambda`, `@hyperframes/gcp-cloud-run`).
- AI TTS voiceover generation (Kokoro/ElevenLabs) or background music synthesis.
- Automatic UI-element occlusion detection via computer vision (the agent inspects screenshots/contact sheets and keyframes PiP corner positions in GSAP).
