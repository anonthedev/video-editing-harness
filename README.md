# video-editing-harness (`veh`)

A local-first short-form video editing harness for solo creators (Reels, TikTok, Shorts, LinkedIn). Bring your existing coding agent subscription (**Codex**, **Claude Code**, **OpenCode**, **Antigravity**, **Cursor (Grok Build)**, **Gemini CLI**, **GitHub Copilot**, **Kiro**, **Goose**, **Amp**, **Factory Droid**, **Qwen Code**, **Cline**, **Kilo Code**, **Mistral Vibe**, **Auggie**, **Kimi Code**, **Junie**, **Devin**, **Pi**, or any custom **ACP** / **MCP** coding agent) to edit talking-head videos instead of paying a metered AI video SaaS.

## What's Inside

- **Rough-Cut Pipeline** — Deepgram `nova-3` word-level transcription (with fillers preserved) + local Silero VAD v5 + 10 ms RMS valley cut-snapping, equal-power audio crossfades, and `-14` LUFS loudness normalization.
- **Offline Face Tracking & Reframing** — Bundled local YuNet ONNX face & 5-landmark tracking (`faces.json`), `auto` / `static` / `smooth_follow` camera motion, `35%` eye-line anchoring, zoom punch-in, and timestamped contact sheets with `9:16` safe-zone guides.
- **Folder-First Multi-Clip Projects** — Start a project with just a folder name (`veh init my-reel` or `veh studio my-reel`), drop raw takes into `sources/` (live auto-detected) or drag-and-drop/attach them in Studio or Agent Chat, reorder clips, and assemble mismatched clips (resolution/fps/silent tracks) into a normalized master timeline.
- **Offline Neural Voice Cleanup & Audio Mastering** — Bundled BSD RNNoise models (`arnndn` background-voice/chatter removal + room denoise), adaptive foreground voice gating (`agate`), de-essing, vocal EQ, `-14` LUFS mastering, sidechain voice-ducked background music beds, and timed SFX cues — all with bit-exact `-c:v copy` video passthrough.
- **Interactive Media & B-Roll Bin** — Drag-and-drop uploads, SQLite-indexed local asset search, live Pixabay/Pexels stock search & 1-click download, interactive Playwright webpage recordings, offline HTML/SVG visuals, playhead placement controls, and single-pass `cutaway` / `card` / `split` compositing.
- **Persistent Multi-Turn Agent Sessions (SQLite)** — Every workspace stores chat threads, messages, structured thinking/tool-loop traces, attachments, and media metadata in `<workspace>/studio.db` (`node:sqlite` WAL mode), with native ACP / Claude `--resume` session continuation and automatic conversation-history fallback.
- **Local Web Studio UI** — Loopback-only (`127.0.0.1:4173`) browser studio with dockable **Preview** (empty-project dropzone, committed MP4, client-side **Draft EDL** skip-playback, `<hyperframes-player>` live preview, safe-zone & face-box overlays), **Transcript & EDL**, **Version Tree**, **Media & Audio** (Sources, B-Roll & Search, Voice & Audio), **Captions & Motion** (HyperFrames), and persistent **Agent Chat** with Markdown + thinking/tool-loop cards.

---

## Prerequisites

- **Node.js** `>=22.19.0` (if your default system Node is older, `veh hf` and `veh studio` also auto-detect local `nvm` / `fnm` / `mise` / `volta` installs or `HYPERFRAMES_NODE_BIN`)
- **pnpm** `11+`
- **`ffmpeg` and `ffprobe`** on `PATH`
- **Playwright Chromium** (for web capture and offline HTML rendering): `npx playwright install chromium`
- **Local coding agent CLI** on `PATH` for `veh edit` and Studio **Agent Chat** (authenticated locally via your own subscription): `codex`, `claude`, `opencode`, `antigravity` (`agy`), `cursor` (Grok Build: `cursor-agent` / `agent`), `gemini`, `copilot`, `kiro` (`kiro-cli`), `goose`, `amp`, `droid`, `qwen`, `cline`, `kilo`, `vibe` (`vibe-acp`), `auggie`, `kimi`, `junie`, `devin`, `pi` (`pi-acp`), or any custom ACP agent via `--agent "acp:<command> [args...]"`. Run `pnpm veh agents` to see which agents are detected on your machine.

## Quick Start

### 1. Install & Build

```bash
pnpm install
pnpm build
```

### 2. Configure API Keys (Optional / As Needed)

```bash
cp .env.example .env
```

| Env Var | Required For | Notes |
| --- | --- | --- |
| `DEEPGRAM_API_KEY` | `veh analyze` (ASR transcription) | Everything else (studio launch, face tracking, reframing, local B-roll, versioning, HyperFrames) runs completely offline without it. |
| `ELEVENLABS_API_KEY` | Studio-grade voice isolation (`veh audio` / Studio Voice & Audio) | Recommended for removing overlapping background voices, room chatter, reverb & wind via ElevenLabs Audio Isolation API (auto-selected when set; falls back to local FFmpeg otherwise). |
| `PIXABAY_API_KEY` | `veh broll search` (default stock provider) | Optional. |
| `PEXELS_API_KEY` | `veh broll search --provider pexels` | Optional fallback when Pixabay is unset. |

### 3. Start a Folder-First Project or Open a Video in Local Web Studio

```bash
# Start fresh with just a folder name (drop clips into my-video/sources/ or drag & drop in the UI)
pnpm veh studio my-video

# Or open an existing video file or workspace directly
pnpm veh studio path/to/talking-head.mp4
```

This starts the loopback studio server on `http://127.0.0.1:4173` without calling Deepgram upfront and opens your browser:

1. **Preview** — Drop source videos right onto an empty project stage, switch between **Committed**, **Draft EDL**, and **Motion live**, and toggle **Safe zones** (`9:16`) or **Face boxes**.
2. **Media & Audio** — Manage multi-clip **Sources** (upload, reorder, set roles, **Assemble**), search & place **B-Roll** (drag-and-drop uploads, local SQLite search, Pixabay/Pexels stock, Playwright web capture), and run offline **Voice & Audio** cleanup (RNNoise background-voice removal, foreground gating, auto-ducked music).
3. **Transcript & EDL** — Click **Analyze video** to transcribe, click words (or Shift+click ranges) / **Drop fillers** / **Trim pauses**, press **Space** for instant **Draft EDL** preview, then click **Render** to commit `v1`.
4. **Versions** — Browse `v0 -> v1 -> ...`, **Checkout**, **Label**, **Branch**, or **Delete** non-head versions.
5. **Captions & Motion** — Scaffold HyperFrames `overlay` or `pip` compositions, sync context, check layout, inspect files, and export.
6. **Agent Chat** — Multi-turn persistent threads backed by `studio.db` with file attachments, Markdown rendering, structured thinking/tool-loop cards, and support for all 20 built-in local coding agents plus custom ACP commands.

---

## Common CLI Workflows

Run any command with `pnpm veh <command> ...` (or `node apps/cli/dist/index.js <command> ...`). Run `pnpm veh help <command>` for detailed flags.

### Conversational Editing via Local Coding Agent

```bash
# Check which local coding agents are installed on PATH
pnpm veh agents

# Clean rough cut (auto-detects your installed agent, or pass --agent)
pnpm veh edit video.mp4 "Remove breaths, filler words like um/uh, dead air, and retakes" --agent opencode

# Use Antigravity, Cursor (Grok Build), Claude Code, Codex, Gemini CLI, Copilot, Kiro, Goose, Amp, etc.
pnpm veh edit video.veh "Reframe to 9:16 with smooth follow and add kinetic word-highlighted captions" --agent antigravity
pnpm veh edit video.veh "Add B-roll for the product demo" --agent cursor

# Drive any other ACP-compliant coding agent
pnpm veh edit video.veh "Tighten the hook" --agent "acp:my-agent --acp"

# Branch from an earlier version without mutating newer versions
pnpm veh edit video.veh "Try a punchier hook with a different opening" --from v1 --label alt-hook
```

### Folder-First Project Init, Multi-Clip Assembly & Voice Cleanup

```bash
# Initialize an empty project folder (or seed with clips immediately)
pnpm veh init my-reel
pnpm veh init my-reel take1.mp4 take2.mp4

# Manage & stitch multiple source clips
pnpm veh clips list my-reel
pnpm veh clips add my-reel take3.mp4
pnpm veh clips assemble my-reel --label stitched

# Offline neural voice cleanup, background-voice removal & auto-ducked music (-c:v copy)
pnpm veh audio my-reel --preset isolate_voice --label clean-voice
pnpm veh audio my-reel --preset clean_voice --music bg-track.mp3 --music-db -18
```

### Deterministic Rough-Cut Pipeline

```bash
pnpm veh analyze video.mp4                   # Probe, RMS/VAD, Deepgram ASR, init EDL
pnpm veh transcript video.veh                # View word-indexed transcript (projected after cuts)
pnpm veh render video.veh --label rough-cut  # Compile RMS-snapped EDL & commit version
```

### Offline Face Tracking, Reframing & Contact Sheets

```bash
pnpm veh faces video.mp4                                              # Offline YuNet ONNX -> faces.json
pnpm veh contact-sheet video.veh --aspect 9:16 --overlays --safe-zones # Visual inspection PNG
pnpm veh reframe video.veh --aspect 9:16 --mode auto --zoom 1.1       # Reframe & commit version
```

### B-Roll Sourcing, Web Capture & Compositing

```bash
pnpm veh broll search "coding" --workspace video.veh --layout card
pnpm veh broll download "<url>" --workspace video.veh --name clip.mp4
pnpm veh broll capture-web https://example.com --workspace video.veh --duration 4 --scroll-px 600
pnpm veh broll render-html graphic.html --workspace video.veh --mode image
pnpm veh broll plan video.veh
pnpm veh broll render video.veh --label with-broll
```

### HyperFrames Kinetic Captions & Dynamic Overlays

```bash
pnpm veh hf init video.veh --name main --template overlay   # or --template pip
pnpm veh hf sync video.veh --name main                      # Refresh context.json & media links
pnpm veh hf check video.veh --name main                     # Run hyperframes lint + browser check
pnpm veh hf preview video.veh --name main                   # Standalone HyperFrames preview server
pnpm veh hf render video.veh --name main --mode overlay     # Transparent alpha overlay + bit-exact audio
```

### Workspace Versioning & Branching

```bash
pnpm veh versions video.veh                 # Print rooted version tree (* marks active head)
pnpm veh versions show video.veh v1         # Lineage, children, video path, state snapshots
pnpm veh checkout video.veh v1              # Restore v1 declarative state & output/current.mp4
pnpm veh versions label video.veh v1 "cut1" # Attach or clear ("") a label
pnpm veh versions delete video.veh v2       # Delete non-root/non-head node (reparents children)
```

### Using `veh` as an MCP Server

Expose all deterministic editing tools over stdio to Claude Code, Codex, Cursor, Antigravity, or any MCP client:

```bash
pnpm veh mcp --workspace /abs/path/to/video.veh
```

Example MCP client config:

```json
{
  "mcpServers": {
    "veh": {
      "command": "node",
      "args": ["/abs/path/to/video-editing-harness/apps/cli/dist/index.js", "mcp", "--workspace", "/abs/path/to/video.veh"]
    }
  }
}
```

---

## Workspace Layout (`<video>.veh/`)

Every project lives as plain inspectable files beside your source video (source footage is never modified or overwritten):

```text
<video>.veh/
├── project.json            # Probed source media metadata & sourcePath
├── studio.db               # SQLite WAL database (persistent threads, messages, traces & media index)
├── sources.json            # Registered multi-clip source list & roles
├── sources/                # Dropped or uploaded raw video takes (auto-detected live)
├── audio.json              # Last voice enhancement & music mix settings
├── transcript.json         # Word-indexed ASR transcript with fillers, breaths & pauses
├── rms.json / vad.json     # 10 ms RMS energy envelope & Silero VAD speech probabilities
├── edl.json                # Active declarative rough-cut edit decision list
├── revisions/              # Numbered EDL revision snapshots (rev-0000.json, ...)
├── faces.json              # Cached offline YuNet face tracks & 5 landmarks
├── reframe.json            # Active reframe crop plan
├── broll.json              # Declarative B-roll placements
├── assets/
│   ├── stock/              # Downloaded Pixabay/Pexels clips
│   ├── web/                # Playwright webpage MP4/PNG captures
│   ├── generated/          # Offline HTML/SVG rendered visuals
│   ├── uploads/            # Drag-and-dropped user B-roll videos & images
│   └── audio/              # Background music & SFX tracks
├── compositions/<name>/    # HyperFrames HTML/CSS/GSAP projects + context.json + media/
├── versions.json           # Rooted immutable version tree (v0 -> v1 -> ...)
├── versions/vN/            # Committed output.mp4 + declarative state snapshots
└── output/current.mp4      # Symlink pointing to the active version's video
```

---

## Monorepo Structure

| Path | Role |
| --- | --- |
| `packages/core` | Pure schemas, word-indexed transcript/EDL/RMS/VAD logic, face crop planning, version tree, HyperFrames context/templates, and studio draft-playback math |
| `packages/media` | FFmpeg/ffprobe runners & guardrails, Deepgram ASR, Silero VAD, YuNet ONNX face tracking, Pixabay/Pexels clients, Playwright capture, version commits, and HyperFrames runner |
| `packages/mcp-server` | Stdio MCP server exposing workspace, analysis, EDL, face, B-roll, version, HyperFrames, and guarded FFmpeg tools |
| `packages/agents` | Local BYO-subscription CLI & ACP v1 adapters (`codex`, `claude`, `opencode`, `antigravity`, `cursor`, `gemini`, `copilot`, `kiro`, `goose`, `amp`, `droid`, `qwen`, `cline`, `kilo`, `vibe`, `auggie`, `kimi`, `junie`, `devin`, `pi`, plus custom `acp:<cmd>`) with live trace streaming and cancellation |
| `apps/cli` | `veh` command-line entrypoint |
| `apps/studio` | Local web studio Hono HTTP/SSE server + React 19 dockable UI (`@hyperframes/studio`, `@hyperframes/player`) |
| `specs/` | Vision, tech stack, roadmap, and feature specs (`01`–`06`) |

## Development & Testing

```bash
pnpm build       # Build all packages and apps (including Studio Vite client)
pnpm typecheck   # Strict TypeScript checks across server and client
pnpm test        # Run full Vitest suite
```
