# Plan

Extend the existing TypeScript pnpm monorepo from features 01 and 02 with stock B-roll search/download (Pixabay and Pexels), Playwright headless Chromium webpage video/image capture and offline SVG/HTML asset rendering, a declarative `broll.json` timeline model, and a single-pass multi-clip FFmpeg B-roll compositor. Reuse existing workspace layout helpers (`packages/core/src/workspace.ts`), `.env` loader (`packages/media/src/env.ts`), FFmpeg guardrails (`packages/media/src/ffmpeg-tools.ts`), MCP server (`packages/mcp-server`), agent adapters (`packages/agents`), and `shilp` CLI (`apps/cli`). Do not alter `edl.json`, rough-cut rendering, `faces.json`, or `reframe_video`.

## Core B-roll schema, ops, and FFmpeg graph builder (`packages/core`)

- `packages/core/src/constants.ts`: Add locked B-roll defaults:
  - `DEFAULT_BROLL_LAYOUT = "cutaway"`
  - `DEFAULT_BROLL_CARD_POSITION = "top"`
  - `DEFAULT_BROLL_FADE_MS = 200`
  - `DEFAULT_BROLL_VOLUME = 0`
  - `DEFAULT_BROLL_KEN_BURNS = true`
  - `DEFAULT_BROLL_KEN_BURNS_ZOOM = 1.08`
  - `DEFAULT_WEB_CAPTURE_DURATION_SEC = 4`
  - `DEFAULT_WEB_CAPTURE_SCROLL_PX = 600`
  - `DEFAULT_HTML_ASSET_WIDTH = 1080`
  - `DEFAULT_HTML_ASSET_HEIGHT = 1080`
  - `DEFAULT_STOCK_SEARCH_LIMIT = 5`
- `packages/core/src/schema.ts`: Add Zod schemas and TypeScript types for `BrollLayout` (`cutaway` | `card` | `split`), `BrollCardPosition` (`top` | `center` | `bottom`), `BrollAssetKind` (`video` | `image`), `BrollPlacement`, `BrollHistoryEntry`, `BrollDocument`, and `BrollOp` (`add_clip`, `update_clip`, `remove_clip`, `clear`).
- `packages/core/src/broll.ts`: Pure, unit-tested B-roll planning and filtergraph functions:
  - `createInitialBrollDocument()`: Initializes version `1`, revision `0`, empty `placements`.
  - `applyBrollOps()`: Applies `add_clip`, `update_clip`, `remove_clip`, and `clear`, assigns sequential ids (`b0001`, `b0002`, ...), validates `startMs < endMs` within optional `videoDurationMs`, validates `fadeMs` (`[0, 1000]`) and `brollVolume` (`[0, 1]`), sorts placements by `startMs`, and rejects overlapping `[startMs, endMs]` intervals with `Overlapping B-roll placements are not allowed.`.
  - `inferBrollAssetKind(filePath)`: Classifies image extensions (`.png`, `.jpg`, `.jpeg`, `.webp`, `.bmp`, `.gif`) vs video extensions.
  - `buildBrollFilterGraph()`: Pure FFmpeg `filter_complex` generator supporting multiple placements in one pass:
    - Input `0` is the main video; inputs `1..N` are the B-roll assets.
    - Handles video looping (`-stream_loop -1` / `trim` + `setpts`) and still-image Ken Burns zoom (`zoompan` or scaled smooth zoom `1.0x -> 1.08x` at main fps) or static hold when `kenBurns: false`.
    - Handles all three layouts: `cutaway` (cover-scale + center-crop to `mainW×mainH`), `card` (fit within `82%` width × `46%` height with dark framed pad, positioned at `top` 14%, `center`, or `bottom`), and `split` (50/50 top/bottom for portrait or left/right for landscape, compositing B-roll + speaker simultaneously during `[startMs, endMs]`).
    - Applies per-placement alpha fade-in/fade-out (`fadeMs`) and time-shifted `setpts=PTS+startSec/TB` + `overlay=enable='between(t,start,end)'` (and `eof_action=pass`).
    - Preserves main audio uninterrupted (`-c:a copy` when all placements have `brollVolume === 0`, or `adelay` + `volume` + `amix` when any video B-roll placement has `brollVolume > 0` and has an audio stream).
- `packages/core/src/workspace.ts`: Add `brollJson`, `assetsDir`, `stockAssetsDir` (`assets/stock`), `webAssetsDir` (`assets/web`), `generatedAssetsDir` (`assets/generated`), and `defaultBrollMp4` (`output/broll.mp4`) to `workspacePaths()`, plus `readBrollDocument()` and `writeBrollDocument()`.

## Stock APIs, Playwright capture/HTML renderer, and compositor (`packages/media`)

- `packages/media/package.json`: Add `playwright` dependency for headless Chromium web video/screenshot capture and offline SVG/HTML rendering.
- `packages/media/src/env.ts`: Generalize `.env` key lookup (`resolveEnvVar(key, searchDirs)`) and add `resolvePixabayApiKey()` and `resolvePexelsApiKey()`.
- `packages/media/src/stock.ts`: Pluggable `StockMediaClient` interface with `PixabayStockClient` (`https://pixabay.com/api/videos/` and `https://pixabay.com/api/`) and `PexelsStockClient` (`https://api.pexels.com/videos/search` and `https://api.pexels.com/v1/search`), `searchStockBroll()` (with `auto` provider selection), and `downloadStockBroll()` validating `http(s)` URLs and writing strictly inside `<workspace>/assets/stock/` before probing metadata.
- `packages/media/src/playwright-assets.ts`:
  - `captureWebBroll()`: Validates `http(s)` URL, launches headless Chromium via Playwright, supports `mode: "video"` (records smooth scrolling page over `durationSec` via `recordVideo`, transcodes WebM to CFR `30` fps H.264 MP4 in `<workspace>/assets/web/`, deletes temp WebM) and `mode: "image"` (captures crisp PNG in `<workspace>/assets/web/`), with clear error if Chromium is not installed.
  - `renderHtmlAsset()`: Enforces strict containment inside `<workspace>/assets/generated/` (blocking `..`, absolute paths, and symlink escapes), wraps raw `<svg>` snippets into a clean centered HTML document if needed, intercepts and aborts all non-`data:`/`about:` network requests via `page.route()`, renders at `deviceScaleFactor: 2` to PNG (`mode: "image"`) or records `durationSec` to CFR `30` fps H.264 MP4 (`mode: "video"`).
- `packages/media/src/broll.ts`:
  - `mutateBrollPlan()`: Reads `broll.json` (initializing if missing), verifies referenced asset files exist on disk, calls `applyBrollOps()`, and saves `broll.json`.
  - `renderBroll()`: Loads `broll.json`, rejects empty plans, probes the input video and each B-roll asset, validates output path safety via `assertSafeWorkspaceOutputPath()`, builds the filtergraph via `buildBrollFilterGraph()`, writes `.cache/broll.filtergraph.txt`, executes FFmpeg, and returns output path, duration, and composited clip count.
- `packages/media/src/ffmpeg-tools.ts`: Add `broll.json` to `staticProtectedFiles`.
- `packages/media/src/index.ts`: Export `./stock.js`, `./playwright-assets.js`, and `./broll.js`.

## MCP server, agent adapters, and CLI (`packages/mcp-server`, `packages/agents`, `apps/cli`)

- `packages/mcp-server/src/server.ts`: Register `search_stock_broll`, `download_stock_broll`, `capture_web_broll` (returning inline `image/png` in `image` mode), `render_html_asset` (returning inline `image/png` in `image` mode), `get_broll_plan`, `apply_broll_ops`, and `render_broll` (with optional injectable `stockClient` / `playwrightRenderer` dependencies for deterministic unit tests).
- `packages/agents/src/codex.ts` and `packages/agents/src/claude.ts`: Approve all seven new B-roll MCP tools.
- `packages/agents/src/types.ts`: Update `buildAgentEditPrompt()` with concise guidance on sourcing B-roll (stock, web recordings, SVG/HTML visuals), editing `broll.json` via `apply_broll_ops`, rendering via `render_broll`, and inspecting results via `render_contact_sheet`.
- `apps/cli/src/index.ts`: Add `shilp broll` subcommand routing (`search`, `download`, `capture-web`, `render-html`, `plan`, `render`).

## Tests

- Initializes `broll.json`, applies `add_clip`, `update_clip`, `remove_clip`, and `clear`, sorts multiple placements by `startMs`, and rejects overlapping time windows or invalid ranges.
- Builds valid single-pass FFmpeg `filter_complex` graphs for multiple mixed B-roll placements covering `cutaway`, `card`, and `split` layouts, Ken Burns still-image zoom, fade-in/fade-out, muted default audio, and optional `brollVolume > 0` audio mixing.
- Normalizes Pixabay and Pexels video/image search responses via mocked fetch, auto-selects provider by available env key, fails fast when API keys are missing, and blocks non-`http(s)` download URLs.
- Enforces strict directory containment in `render_html_asset` (rejecting `..`, absolute paths, and symlink escapes outside `assets/generated/`) and blocks non-`http(s)` URLs in `capture_web_broll`.
- Renders an offline SVG/HTML asset to PNG (and animated HTML to MP4) via real local Playwright Chromium inside `assets/generated/` while blocking external network requests.
- Composites multiple B-roll placements (a video cutaway + an SVG/PNG card with Ken Burns + a split-screen clip) onto a synthetic MP4 in a single `renderBroll()` pass, producing a playable MP4 with exact duration, preserved main audio, and source-file overwrite protection.
- Registers and invokes all seven B-roll MCP tools (`search_stock_broll`, `download_stock_broll`, `capture_web_broll`, `render_html_asset`, `get_broll_plan`, `apply_broll_ops`, `render_broll`) over MCP (including inline `image/png` preview from `render_html_asset`) and verifies `codex` and `claude` adapters approve them.

Local machine proofs (not unit tests): running live `shilp broll search` + `download` with `PIXABAY_API_KEY`, `shilp broll capture-web` on a real HTTPS webpage to record a scrolling MP4, `shilp broll render-html` on a custom SVG card, and `shilp broll render` + `shilp contact-sheet` on `input.mp4`, then visually inspecting the contact sheet and playing `output/broll.mp4` for clean transitions, readable card framing, and uninterrupted speaker audio.
