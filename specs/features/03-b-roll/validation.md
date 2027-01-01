# Validation

Tick a proof only after you have seen it. Then tick feature 03 on `specs/roadmap.md`.

Precondition: Features 01 and 02 work, Node.js `>=22`, `pnpm`, `ffmpeg`, `ffprobe`, and Playwright Chromium (`npx playwright install chromium`) are installed on Linux, and `PIXABAY_API_KEY` (or `PEXELS_API_KEY`) is set in `.env` for live stock search proofs.

## Automated

Run `pnpm test`.

- [x] Initializes `broll.json`, applies `add_clip`, `update_clip`, `remove_clip`, and `clear`, sorts multiple placements by `startMs`, and rejects overlapping time windows or invalid ranges.
- [x] Builds valid single-pass FFmpeg `filter_complex` graphs for multiple mixed B-roll placements covering `cutaway`, `card`, and `split` layouts, Ken Burns still-image zoom, fade-in/fade-out, muted default audio, and optional `brollVolume > 0` audio mixing.
- [x] Normalizes Pixabay and Pexels video/image search responses via mocked fetch, auto-selects provider by available env key, fails fast when API keys are missing, and blocks non-`http(s)` download URLs.
- [x] Filters stock videos and photos by project or explicit aspect and layout before limiting results. Rejects a 16:9 stock cutaway at render time on a 9:16 input and accepts the same asset as a card or on a matching landscape input.
- [x] Submits a local demo form, waits for its delayed result, clicks through to the next view and verifies the outcome remains in the recorded frames. Checks missing results, out-of-bounds clicks and the MCP final-frame preview.
- [x] Discovers controls on a local test page and verifies the encoded MP4 includes empty, partially typed and completed username states. Exercises click, hover, key press, dropdown selection, scroll, invalid actions and missing targets.
- [x] Enforces strict directory containment in `render_html_asset` (rejecting `..`, absolute paths, and symlink escapes outside `assets/generated/`) and blocks non-`http(s)` URLs in `capture_web_broll`.
- [x] Renders an offline SVG/HTML asset to PNG (and animated HTML to MP4) via real local Playwright Chromium inside `assets/generated/` while blocking external network requests.
- [x] Composites multiple B-roll placements (a video cutaway + an SVG/PNG card with Ken Burns + a split-screen clip) onto a synthetic MP4 in a single `renderBroll()` pass, producing a playable MP4 with exact duration, preserved main audio, and source-file overwrite protection.
- [x] Registers and invokes all seven B-roll MCP tools (`search_stock_broll`, `download_stock_broll`, `capture_web_broll`, `render_html_asset`, `get_broll_plan`, `apply_broll_ops`, `render_broll`) over MCP (including inline `image/png` preview from `render_html_asset`) and verifies `codex` and `claude` adapters approve them.

## On a local machine

Fill these in when you run it.

- Machine / OS: Linux 6.8.0-138-generic x86_64
- FFmpeg version: 6.1.1-3ubuntu5
- Playwright / Chromium version: playwright 1.66.1 / Chromium 161.0.8219.4
- Stock provider tested: pixabay (`PIXABAY_API_KEY`)
- Date: 2026-12-30

- [x] `shilp broll search "<query>"` returns real Pixabay stock candidates and `shilp broll download` saves a playable MP4 into `<workspace>/assets/stock/`.
- [x] `shilp broll capture-web <https-url> --workspace <dir>` records a smooth scrolling MP4 into `<workspace>/assets/web/`.
- [x] `shilp broll render-html` renders an agent-authored SVG/HTML graphic offline into `<workspace>/assets/generated/`.
- [x] `shilp broll render <workspace>` composites multiple B-roll clips onto `input.mp4`, producing `output/broll.mp4` with clean transitions, safe-zone card framing, and uninterrupted speaker audio confirmed by contact sheet and playback.

## Record

Verified in an isolated scratch copy of `input2.mp4` (`478×850`, `28.61s`). Confirmed Pixabay stock search (`"coding"`) and download (`assets/stock/stock-coding.mp4`, `3840×2160`, `10.0s`), headless Chromium scrolling capture of `https://playwright.dev/` (`assets/web/playwright-scroll.mp4`, `1080×1920`, `4.0s`), offline HTML/CSS render (`assets/generated/stat-card.png`, `2160×1200`), and single-pass 3-clip compositing (`stock` card + `web` cutaway + Ken Burns `generated` card) into `output/broll.mp4` with smooth fades, safe-zone framing, and uninterrupted speaker audio confirmed via contact sheet and A/V playback. All automated tests pass (`20/20` files, `62/62` tests).
