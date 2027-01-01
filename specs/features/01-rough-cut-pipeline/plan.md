# Plan

Build Milestone 1 as a modular TypeScript pnpm monorepo separating pure timeline/EDL logic (`packages/core`), deterministic media and ASR I/O (`packages/media`), agent tool transport (`packages/mcp-server`), local CLI agent adapters (`packages/agents`), and the `shilp` binary (`apps/cli`). Reuse `tsconfig.base.json` and root workspace scripts (`pnpm build`, `pnpm typecheck`, `pnpm test`). Leave browser studio UI and HyperFrames overlay packages uncreated in this milestone.

## Core IR, RMS analysis, and EDL (`packages/core`)

- `packages/core/src/schema.ts`: Zod schemas and TypeScript types for `ProjectManifest`, `MediaMetadata`, `WordToken`, `GapEvent`, `TranscriptDocument`, `RmsEnvelope`, `EdlDocument`, `EdlOp`, `RenderOptions`, and `PlannedSegment`.
- `packages/core/src/constants.ts`: Locked defaults:
  - `DEFAULT_WORD_PADDING_MS = 50`
  - `DEFAULT_MAX_PAUSE_MS = 250`
  - `DEFAULT_CROSSFADE_MS = 20`
  - `DEFAULT_TARGET_LUFS = -14`
  - `DEFAULT_NORMALIZE_AUDIO = true`
  - `DEFAULT_MIN_MERGE_GAP_MS = 40`
  - `DEFAULT_SNAP_WINDOW_MS = 40`
  - `DEFAULT_BREATH_FLOOR_DBFS = -45`
  - `FILLER_WORDS` set (`um`, `umm`, `uh`, `uhh`, `er`, `ah`, `hm`, `hmm`, `mm`)
- `packages/core/src/rms.ts`: Pure functions to compute a `10` ms RMS energy envelope (dBFS) from mono `16`-bit PCM samples, classify non-word gaps as `silence` or `breath`, and find the quietest valley timestamp within a bounded window.
- `packages/core/src/transcript.ts`: Pure functions to normalize ASR words into sequential ids (`w0001`, `w0002`, ...), mark fillers, derive `GapEvent` entries between words, and format the compact agent-readable transcript string.
- `packages/core/src/edl.ts`: Pure functions to initialize a keep-all `EdlDocument`, apply `EdlOp` mutations (`drop_words`, `keep_words`, `drop_fillers`, `trim_pauses`, `set_pause_after`, `set_render_options`, `reset`), reject empty edits, and compile an EDL + `TranscriptDocument` + `RmsEnvelope` into merged, RMS-snapped `PlannedSegment[]`.
- `packages/core/src/workspace.ts`: Deterministic workspace directory helper resolving `<video-dir>/<video-stem>.shilp/` and reading/writing `project.json`, `transcript.json`, `rms.json`, `edl.json`, and `revisions/rev-NNNN.json`.

## Media and ASR pipeline (`packages/media`)

- `packages/media/src/env.ts`: Minimal `.env` loader reading `DEEPGRAM_API_KEY` from `process.env` or `.env` without overriding existing environment variables.
- `packages/media/src/ffmpeg.ts`: Process wrappers checking `ffmpeg`/`ffprobe` availability, probing media metadata (including audio stream presence), extracting `16` kHz mono PCM for RMS analysis, extracting compressed audio (`ogg`/`mp3` or `wav`) for Deepgram upload, and rendering `PlannedSegment[]` into a synchronized H.264/AAC MP4 using `filter_complex` (`trim`, `setpts`, `atrim`, `asetpts`, `acrossfade` at `20` ms, optional `loudnorm=I=-14:TP=-1.5:LRA=11`, `concat`).
- `packages/media/src/transcribe.ts`: Pluggable `Transcriber` interface and `DeepgramTranscriber` calling `https://api.deepgram.com/v1/listen?model=nova-2&smart_format=true&punctuate=true&filler_words=true&utterances=true`, failing fast on missing key or non-2xx responses.
- `packages/media/src/pipeline.ts`: High-level `analyzeVideo()` and `renderRoughCut()` orchestrators wiring `packages/core` and `packages/media`.

## MCP server (`packages/mcp-server`)

- `packages/mcp-server/src/server.ts`: `@modelcontextprotocol/sdk` stdio server registering `analyze_video`, `get_transcript`, `get_edl`, `apply_edl_ops`, and `render_rough_cut` with Zod-validated inputs and structured JSON + text responses.
- `packages/mcp-server/src/bin.ts`: Entrypoint invoked by `shilp mcp` or external MCP clients.

## Agent adapters (`packages/agents`)

- `packages/agents/src/types.ts`: `AgentAdapter` interface (`name`, `isAvailable()`, `runEdit()`), system prompt builder guiding the agent through transcript review -> EDL ops -> `render_rough_cut`.
- `packages/agents/src/codex.ts`: `codex` CLI adapter spawning `codex exec` with temporary MCP server config pointing at the local `shilp mcp` entrypoint.
- `packages/agents/src/claude.ts`: `claude` CLI adapter spawning `claude -p` with `--mcp-config` pointing at the local `shilp mcp` entrypoint.
- `packages/agents/src/registry.ts`: Adapter lookup (`codex`, `claude`) and clear availability error reporting.

## CLI (`apps/cli`)

- `apps/cli/src/index.ts`: `shilp` CLI parsing `analyze`, `transcript`, `render`, `mcp`, and `edit` commands with `--workspace`, `--out`, `--agent`, `--no-normalize`, and `--json` flags.

## Tests

- Computes `10` ms RMS dBFS frames from synthetic PCM buffers and distinguishes silent gaps from breath energy bumps.
- Marks filler tokens and classifies pauses at or above `250` ms while formatting a compact word-indexed transcript.
- Initializes a keep-all EDL, applies `drop_fillers`, `drop_words`, `keep_words`, `trim_pauses`, `set_pause_after`, and `reset`, and rejects dropping every word.
- Snaps cut boundaries to the lowest RMS valley within `±40` ms after `50` ms padding without intruding into dropped words, and merges gaps smaller than `40` ms.
- Builds valid FFmpeg `filter_complex` graphs for single-segment renders, multi-segment renders with `20` ms `acrossfade`, and `-14` LUFS `loudnorm` toggled on or off.
- Fails fast with clear errors when `DEEPGRAM_API_KEY` is missing, when Deepgram returns an HTTP error, or when input media has no audio stream.
- Executes an end-to-end deterministic rough-cut render on a generated synthetic MP4 with `ffmpeg`, producing a playable shortened MP4 with synchronized audio.
- Registers and invokes all five MCP tools (`analyze_video`, `get_transcript`, `get_edl`, `apply_edl_ops`, `render_rough_cut`) against a workspace.
- Resolves `codex` and `claude` adapters and reports a clear error when a requested agent binary is missing from `PATH`.

Manual proofs on a Linux machine (not unit tests): running `shilp analyze` and `shilp edit` with `DEEPGRAM_API_KEY` and `codex` on a real solo talking-head `.mp4` and listening to `output/rough-cut.mp4` to verify natural cuts, removed fillers/breaths, and clean audio crossfades.
