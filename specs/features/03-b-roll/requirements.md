# 03 B-Roll Sourcing, Code Visuals & Compositing

Sources B-roll assets from stock libraries (Pixabay and Pexels), live webpage video/screenshot recordings via Playwright, agent-authored SVG/HTML visuals rendered in an isolated workspace directory, or local files; stores multiple timed B-roll placements declaratively in `broll.json`; and composites them onto a video with `cutaway`, `card`, or `split` layouts while preserving talking-head audio. Leaves multi-speaker Active Speaker Detection (ASD), kinetic captions, and multi-pass NLE timeline chaining (Melt, OTIO, HyperFrames) alone. Depends on features 01 and 02 for workspace layout, FFmpeg media tools, MCP server, contact-sheet verification, and local coding agent adapters.

## CLI commands

| Command | Behavior |
| --- | --- |
| `shilp broll search "<query>" [--workspace <dir>] [--aspect source\|<w:h>] [--layout cutaway\|card\|split] [--provider auto\|pixabay\|pexels] [--kind video\|image] [--orientation any\|vertical\|horizontal] [--limit <n>] [--json]` | Searches the selected stock provider for B-roll videos or photos and prints candidate ids, dimensions, durations, tags, and download URLs. |
| `shilp broll download <url> --workspace <dir> [--name <filename>] [--json]` | Downloads a stock video or image URL into `<workspace>/assets/stock/`, probes its media metadata, and prints the saved local path and dimensions. |
| `shilp broll capture-web <url> --workspace <dir> [--mode video\|image] [--duration <sec>] [--scroll-px <px> \| --actions <json>] [--width <px>] [--height <px>] [--name <filename>] [--json]` | Opens an `http://` or `https://` URL in headless Chromium, records a timed interactive demo or smooth scrolling MP4 video (default), or saves a PNG screenshot into `<workspace>/assets/web/`, and prints the saved path, dimensions, and duration. |
| `shilp broll render-html <file> --workspace <dir> [--mode image\|video] [--duration <sec>] [--width <px>] [--height <px>] [--transparent] [--name <filename>] [--json]` | Renders a self-contained SVG or HTML/CSS/JS file offline in headless Chromium to a PNG image (default) or MP4 video strictly inside `<workspace>/assets/generated/`. |
| `shilp broll plan <workspace> [--json]` | Prints the current `broll.json` placements, time windows, layouts, and asset paths. |
| `shilp broll render <workspace> [--input <video>] [--out <file>] [--json]` | Composites all placements in `broll.json` onto the input video in a single FFmpeg pass without modifying source footage and prints output path, clip count, and duration. |

## Defaults and workspace layout

| Setting | Value |
| --- | --- |
| B-roll plan file | `broll.json` inside `<workspace>/` |
| Stock assets directory | `<workspace>/assets/stock/` |
| Webpage captures directory | `<workspace>/assets/web/` |
| Code-generated assets directory | `<workspace>/assets/generated/` (strict write boundary for `render_html_asset`) |
| Default rendered output | `output/broll.mp4` inside `<workspace>/` (overridable via `--out` or `outputPath`) |
| Stock API key env vars | `PIXABAY_API_KEY` (Pixabay) and `PEXELS_API_KEY` (Pexels), loaded from process environment or `.env` |
| Default stock provider (`auto`) | Uses `pixabay` when `PIXABAY_API_KEY` is set, otherwise `pexels` when `PEXELS_API_KEY` is set |
| Default stock search kind and limit | `video`, `5` results (max `20`) |
| Default web capture mode and duration | `video` (MP4, `30` fps), `4` seconds, `1080×1920` viewport (or custom `--width`/`--height`), smooth scroll `600` px down the page |
| Default code-visual render mode | `image` (PNG at `2×` device scale factor, `1080×1080` default viewport; `video` mode records `30` fps MP4 for `durationSec`) |
| Default B-roll layout | `cutaway` (`cutaway`, `card`, or `split`) |
| Default `card` position and width | Top safe area (`14%` from top), scaled to `82%` of frame width with subtle dark frame border |
| Default `split` orientation | Top/bottom 50/50 split when main video height is greater than or equal to width (B-roll top, speaker bottom); left/right 50/50 split when width is greater than height |
| Default transition fade | `200` ms fade-in and fade-out per placement (`0` to `1000` ms) |
| Default still-image motion | Ken Burns subtle zoom `1.0x` to `1.08x` (`kenBurns: true` by default on image assets; disabled when `kenBurns: false`) |
| Default B-roll audio volume | `0.0` (muted so talking-head audio remains uninterrupted; configurable per clip in `[0.0, 1.0]`) |

## Asset sourcing and code-generated visuals

| Condition | Result |
| --- | --- |
| Stock search runs with `provider: "auto"` and `PIXABAY_API_KEY` is set | Queries the Pixabay API (videos or images), normalizes results with id, tags, dimensions, duration, preview URL, and best MP4/image download URL. |
| Stock search runs with `provider: "pexels"` (or `auto` with only `PEXELS_API_KEY`) | Queries the Pexels API and returns the same normalized candidate schema. |
| Stock search runs during `shilp edit` or with a workspace | Matches the source frame by default. Set `aspect` to the final width:height ratio when reframing. Standalone search without a workspace or aspect keeps the existing orientation filter only. |
| Stock search has a target frame | For cutaways use the full frame and for splits use the B-roll half. Exclude unknown dimensions and matches requiring more than 5% crop to fill that area, then rank by visible fraction before applying the limit. Return fewer or zero results if necessary. Cards fit the asset and accept any ratio. |
| Stock download runs for a URL | Validates `http://` or `https://` protocol, streams the file into `<workspace>/assets/stock/<sanitized-name>`, and probes its dimensions and duration. |
| Webpage capture runs in `video` mode | Loads the URL in a fresh Chromium context and starts the recording after page readiness. Plays timed actions when supplied or smoothly scrolls by default. Encodes `durationSec` rounded up to a whole frame at `30` fps as H.264 MP4 in `<workspace>/assets/web/` and removes the temporary WebM. |
| Webpage capture runs in `image` mode | Loads the URL in headless Chromium, performs any supplied actions, then captures a PNG in `<workspace>/assets/web/`. Returns an inline MCP `image/png` block and up to 60 visible controls with labels and CSS selectors. |
| `render_html_asset` runs with raw `<svg>` or full HTML/CSS/JS | Blocks all external network requests in Playwright, renders offline at `2×` scale, writes ONLY inside `<workspace>/assets/generated/` (rejecting absolute paths, `..`, or symlink escapes), and returns an inline MCP `image/png` block when `mode: "image"`. |
| Local file on disk or in `<workspace>/assets/` is added to `broll.json` | Accepts any existing readable video or image file without copying or modifying the original file. |

## Recording a narrated app interaction

Preview the page with `capture_web_broll` in `image` mode or `shilp broll capture-web <url> --workspace <dir> --mode image --json`. Use the returned `controls` to choose a unique CSS selector. Record with the same viewport and pass an `actions` array via MCP or `--actions` as JSON on the CLI.

```json
[
  { "type": "click", "selector": "#username", "atMs": 200 },
  { "type": "type", "selector": "#username", "text": "demo_player", "delayMs": 85, "atMs": 500 },
  { "type": "click", "selector": "button[type=submit]", "atMs": 1800 },
  { "type": "waitFor", "selector": "#results", "holdMs": 1500 }
]
```

- Actions run in order. Each optional `atMs` is the earliest start relative to clip time zero. For a placement starting at 11.28 s with `assetStartMs: 0`, an action at 880 ms aligns with 12.16 s in the edit. Leave time to read the result. Inspect `actionTimings` and a contact sheet before export.
- `type` replaces the field contents and enters one character at a time. The delay defaults to 85 ms. `press` accepts a navigation key, Space or Enter. `select` chooses a native option by `label`. To scroll within a sequence, add a `scroll` action with `scrollPx` and `durationMs`. Omit top-level `scrollPx` when using actions.
- Follow safe public demo actions through to the result. Use `waitFor` with a unique CSS `selector`, exact visible `text`, or both to match text within a selected element. The recorder brings the result into view and holds it for `holdMs` (default 1000 ms). Budget enough time for loading and the hold. Missing results fail the capture.
- Continue with the next interaction using the resulting controls. For custom widgets without a selector, `clickAt` takes viewport-relative `x` and `y` in CSS pixels. Divide 2× image preview coordinates by two. Use the same viewport and scroll position when recording.
- Scripted captures return the final controls and action timings. The MCP response includes the final frame decoded from the recorded MP4. Verify it shows the outcome. Use `readyMs` on each `waitFor` timing to skip long delays when placing the clip. Check that the final edit still shows the result.
- Use up to 32 actions and public demo text only. Safe searches, previews and demo form submissions are part of demonstrating an app. Do not sign in or use private data. Require explicit authorization for messages, purchases, publication, deletions and account changes. The recorder rejects password and file inputs for typing. Missing or ambiguous targets and timing failures report the action index.

## Declarative B-roll plan (`broll.json`) and compositing

| Condition | Result |
| --- | --- |
| Agent adds, updates, removes, or clears placements via `apply_broll_ops` | Persists sorted placements (`b0001`, `b0002`, ...) in `<workspace>/broll.json` with revision counter and history. |
| Multiple non-overlapping B-roll placements exist across the timeline | Composites every placement onto the input video in a single FFmpeg `filter_complex` pass, supporting mixed stock videos, webpage recordings, SVG/HTML images, and local clips. |
| Placement overlaps another placement's `[startMs, endMs]` window | Rejects the mutation with **Overlapping B-roll placements are not allowed.** |
| Placement references a missing file or invalid time range (`endMs <= startMs`, negative time, or beyond video duration) | Rejects the mutation with a clear validation error before rendering. |
| A cutaway or split under `assets/stock/` would lose more than 5% of the frame to aspect fitting | Stop before encoding and identify the placement, crop loss and how to fix it. Check the probed file against the actual render input, including reframed video. This check excludes intentional Ken Burns motion, web captures and generated assets. |
| Video B-roll clip is shorter than its placement window | Loops the B-roll video cleanly to fill `[startMs, endMs]`. |
| Video B-roll clip is longer than its placement window | Trims the clip starting at `assetStartMs` (default `0`) for `endMs - startMs`. |
| Still-image B-roll placement has `kenBurns: true` | Generates a smooth `1.0x` to `1.08x` center zoom at the main video's frame rate for the placement duration. |
| Placement has `brollVolume > 0` and the B-roll clip contains audio | Mixes the B-roll audio at `brollVolume` under the main talking-head audio during `[startMs, endMs]`; keeps main audio untouched everywhere else. |
| `broll.json` has zero placements when rendering | Rejects render with **Cannot render B-roll with zero placements; add at least one clip to broll.json first.** |

## MCP tools

| Tool | Behavior |
| --- | --- |
| `search_stock_broll` | Searches Pixabay or Pexels for stock videos or images and returns normalized candidate listings. |
| `download_stock_broll` | Downloads a stock asset URL into `<workspace>/assets/stock/` and returns its local path and probed media metadata. |
| `capture_web_broll` | Previews a page with control selectors or records timed interactions and scrolling in Chromium. Returns `actionTimings` for scripted captures. |
| `render_html_asset` | Renders agent-authored SVG or HTML/CSS/JS offline in headless Chromium to PNG (with inline image preview) or MP4 strictly inside `<workspace>/assets/generated/`. |
| `get_broll_plan` | Returns the current `broll.json` placements and summary stats. |
| `apply_broll_ops` | Applies structured operations (`add_clip`, `update_clip`, `remove_clip`, `clear`) to `<workspace>/broll.json` and validates non-overlapping windows and asset existence. |
| `render_broll` | Composites all placements in `broll.json` onto the input video in a single FFmpeg pass, writing `output/broll.mp4` (or `outputPath`) without modifying source footage. |

## Offline, accounts, and access

| State | Result |
| --- | --- |
| Requested stock provider API key (`PIXABAY_API_KEY` or `PEXELS_API_KEY`) is missing or empty | Fails immediately before network work with **PIXABAY_API_KEY is missing. Set it in .env or your environment.** or **PEXELS_API_KEY is missing. Set it in .env or your environment.** (or **No stock B-roll API key found. Set PIXABAY_API_KEY or PEXELS_API_KEY in .env or your environment.** when `provider: "auto"`). |
| Stock provider API or download URL is unreachable or returns a non-2xx status | Fails immediately with the HTTP status or network error message without writing partial files. |
| `capture_web_broll` or `download_stock_broll` receives a non-`http(s)` URL (such as `file://`) | Fails immediately with **Only http:// and https:// URLs are allowed.** |
| `render_html_asset` target filename attempts path traversal (`..`, absolute path, or symlink escape) | Fails immediately with **Generated assets must stay inside workspace assets/generated/.** |
| Machine is offline with no stock keys | Local B-roll files, `render_html_asset` (offline Chromium), `apply_broll_ops`, and `render_broll` all work completely offline. |
| Playwright Chromium browser binary is not installed | Fails immediately with **Playwright Chromium is required for web capture and HTML rendering. Run `npx playwright install chromium`.** |
| `ffmpeg` or `ffprobe` is missing from `PATH` | Fails immediately with **ffmpeg and ffprobe are required on PATH.** |

## Out of this feature

- Multi-speaker Active Speaker Detection (ASD).
- AI image/video generation APIs (Gemini Imagen, OpenAI gpt-image, Veo, Runway).
- Kinetic captions and full motion-graphics timelines (HyperFrames / Remotion).
- Multi-pass NLE timeline chaining (Melt, OTIO, or global versioned edit history stacks).
- Automatic beat-synced background music and sound-effect libraries.
