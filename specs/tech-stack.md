# Tech Stack

- Runtime: Node.js `>=22.19.0` (ESM)
- Language: TypeScript (strict mode, `NodeNext` module resolution)
- Package manager: `pnpm` monorepo (`packages/*`, `apps/*`)
- Test runner: Vitest (`pnpm test`)
- Media engine: local `ffmpeg` and `ffprobe` on `PATH`
- Milestone 1 ASR provider: Deepgram REST API (`nova-3`, `filler_words=true`, word-level timestamps) authenticated via `DEEPGRAM_API_KEY` in `.env` or environment
- Milestone 1 VAD engine: local Silero VAD v5 ONNX (`avr-vad` + `onnxruntime-node`, `32` ms frames at `16` kHz)
- Face detection engine: bundled local YuNet ONNX (`face_detection_yunet_2023mar.onnx` via `onnxruntime-node`, `4` fps default sampling, bounding box + 5 facial landmarks)
- Web capture & code visuals engine: local headless Chromium via `playwright` (scrolling MP4 webpage recordings, PNG screenshots, and offline SVG/HTML asset rendering)
- Motion graphics & kinetic captions engine: local `hyperframes` (`^0.10.81`, HTML/CSS/GSAP compositions, `lint`/`check`/`preview`/`render` CLI with MP4 and transparent ProRes 4444 alpha output)
- Local web studio UI: React 19 + Vite + Hono loopback server (`127.0.0.1`) composing `@hyperframes/studio` (`0.10.81`, `dockview-react`, UI primitives), `@hyperframes/player` (`0.10.81`), and `@hyperframes/studio-server` (`0.10.81`)
- Stock B-roll providers: Pixabay REST API (`PIXABAY_API_KEY`) and Pexels REST API (`PEXELS_API_KEY`) loaded from `.env` or environment
- Agent tool protocol: Model Context Protocol (`@modelcontextprotocol/sdk`) over stdio
- Agent runtime adapters: local child processes over native CLIs (`codex`, `claude`, `cursor`, `amp`, `goose`) and Agent Client Protocol (ACP v1 over stdio JSON-RPC 2.0) for `opencode`, `antigravity` (`agy`), `gemini`, `copilot`, `kiro`, `droid`, `qwen`, `cline`, `kilo`, `vibe`, `auggie`, `kimi`, `junie`, `devin`, `pi`, and arbitrary `acp:<cmd>` agents
- Manual proof surface: Linux workstation with `ffmpeg`, `ffprobe`, a real solo talking-head `.mp4`, and `DEEPGRAM_API_KEY`

## Workspace Packages

- `packages/core`: pure TypeScript schemas, word-indexed transcript model, RMS breath/silence/valley analysis, EDL manipulation, and segment planning
- `packages/media`: `ffprobe`/`ffmpeg` wrappers, PCM extraction, Deepgram transcription client, and frame-accurate rough-cut renderer
- `packages/mcp-server`: MCP stdio server exposing deterministic workspace, analysis, EDL, and render tools
- `packages/agents`: pluggable coding agent adapter interface with native CLI (`codex`, `claude`, `cursor`, `amp`, `goose`) and ACP v1 (`opencode`, `antigravity`, `gemini`, `copilot`, `kiro`, `droid`, `qwen`, `cline`, `kilo`, `vibe`, `auggie`, `kimi`, `junie`, `devin`, `pi`, plus custom `acp:<cmd>`) adapters
- `apps/cli`: `veh` command-line binary exposing deterministic subcommands, MCP server startup, `veh edit`, and `veh studio`
- `apps/studio`: local web studio HTTP/SSE server and React 19 dockable browser UI built on `@hyperframes/studio` and `@hyperframes/player`
