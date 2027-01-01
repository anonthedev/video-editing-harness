# 01 Rough-Cut Pipeline

Analyzes a solo talking-head video, removes filler words, audible breaths, long pauses, and retakes under agent direction, and renders a clean rough-cut MP4. Leaves visual overlays, kinetic captions, face reframing, B-roll sourcing, and browser preview alone. Depends on no earlier feature.

## CLI commands

| Command | Behavior |
| --- | --- |
| `shilp analyze <video>` | Creates or updates the workspace for `<video>`, probes media metadata, computes the RMS energy envelope, transcribes speech with filler words enabled, flags breaths and pauses, initializes a keep-all EDL, and prints the workspace path and summary. |
| `shilp transcript <workspace>` | Prints the compact word-indexed transcript with word ids, filler markers, and flagged pause or breath gaps. |
| `shilp render <workspace>` | Compiles the current EDL into snapped segments and renders `output/rough-cut.mp4` with audio crossfades and loudness normalization. |
| `shilp mcp` | Starts the stdio MCP server exposing the deterministic editing tools to external coding agents. |
| `shilp edit <video> "<prompt>" --agent <name>` | Runs analysis if the workspace has no transcript, starts the chosen local agent (`codex` or `claude`) wired to the workspace editing tools with `<prompt>`, and reports the rendered output path and duration delta. |

## Defaults and workspace layout

| Setting | Value |
| --- | --- |
| Workspace location | `<video-dir>/<video-stem>.shilp/` (overridable via `--workspace`) |
| Rendered output | `output/rough-cut.mp4` inside the workspace (overridable via `--out`) |
| Speech padding | `50` ms before and after kept speech |
| Max kept pause | `250` ms between kept words unless overridden per gap |
| Audio crossfade | `30` ms equal-power (`qsin`) across every cut boundary |
| Loudness normalization | Enabled by default at `-14` LUFS via two-pass linear `loudnorm` (`--no-normalize` disables it) |
| Default agent for `shilp edit` | `codex` (selectable via `--agent codex` or `--agent claude`) |
| ASR provider | Deepgram (`nova-3`) with `filler_words=true` and `punctuate=true` |
| VAD provider | Local Silero VAD v5 (`32` ms neural speech probabilities) combined with `10` ms RMS |
| API key env var | `DEEPGRAM_API_KEY` loaded from process environment or `.env` |

## Speech, filler, and breath analysis

| Condition | Result |
| --- | --- |
| Transcribed word matches a filler token (`um`, `umm`, `uh`, `uhh`, `er`, `ah`, `hm`, `hmm`, `mm`) | Marks the word with `isFiller: true` and labels it `[filler]` in the compact transcript. |
| Non-word gap duration is at least `250` ms | Records a pause gap between adjacent words with exact start, end, and duration in milliseconds. |
| Non-word gap contains an RMS energy bump above the silence floor (`-45` dBFS) and below normal speech peak without a transcribed word | Marks the gap as `kind: "breath"` so the agent and auto-clean rules can distinguish audible breaths from silent pauses. |
| Video has no audio stream | Fails with **No audio stream found in input video.** |

## Word-indexed EDL and revisions

| Condition | Result |
| --- | --- |
| Workspace is newly analyzed | Initializes an EDL that keeps every word and applies the default timing and audio settings. |
| Agent drops word ids, word ranges, fillers, breaths, or pauses | Updates the EDL deterministically, saves a revision snapshot, and returns the updated keep segments and estimated new duration. |
| Agent restores previously dropped word ids or sets an explicit pause duration after a word | Updates the EDL without touching source media and preserves the prior revision snapshot. |
| Agent drops every word in the video | Rejects the edit with **Cannot render an empty edit; at least one word must remain.** |
| Adjacent kept ranges overlap or are separated by less than `40` ms after padding | Merges the ranges into a single continuous segment instead of emitting a redundant cut. |

## Cut snapping and rough-cut rendering

| Condition | Result |
| --- | --- |
| Cut boundary falls inside a non-zero energy region near speech | Searches within a local window (`±40` ms) for the lowest RMS energy sample after applying the `50` ms speech padding, without intruding into an adjacent dropped word. |
| Multiple kept segments are rendered | Re-encodes video frame-accurately, joins audio segments with `20` ms crossfades, and produces a synchronized H.264/AAC MP4. |
| Only one kept segment exists | Renders that trimmed segment without applying crossfades. |
| Loudness normalization is enabled | Applies `-14` LUFS loudness normalization to the final audio track. |

## MCP tools

| Tool | Behavior |
| --- | --- |
| `analyze_video` | Runs ingest, RMS analysis, Deepgram transcription, and EDL initialization for a video path. |
| `get_transcript` | Returns the compact word-indexed transcript, detected fillers, breaths, pauses, and current kept/dropped status. |
| `get_edl` | Returns the current EDL, summary stats (source duration, estimated output duration, cut count), and active render settings. |
| `apply_edl_ops` | Applies structured operations (`drop_words`, `keep_words`, `drop_fillers`, `trim_pauses`, `set_pause_after`, `set_render_options`, `reset`) to the workspace EDL and saves a revision snapshot. |
| `render_rough_cut` | Renders `output/rough-cut.mp4` from the current EDL and returns output path, durations, cut list, and time saved. |

## Offline, accounts, and access

| State | Result |
| --- | --- |
| `DEEPGRAM_API_KEY` is missing or empty | Fails immediately before network or render work with **DEEPGRAM_API_KEY is missing. Set it in .env or your environment.** |
| Deepgram API is unreachable or returns a non-2xx error | Fails immediately with the HTTP status or network error message and leaves any existing transcript intact. |
| `ffmpeg` or `ffprobe` is missing from `PATH` | Fails immediately with **ffmpeg and ffprobe are required on PATH.** |
| Requested agent CLI (`codex` or `claude`) is not installed or not authenticated | Fails immediately with **Agent CLI `<name>` is not available on PATH.** or surfaces the CLI authentication error without retrying silently. |

## Out of this feature

- Visual overlays, kinetic captions, and HyperFrames rendering.
- Face tracking, 9:16 reframing, and punch-in zooms.
- B-roll search, web screenshot capture, and SFX/music mixing.
- Multi-speaker Active Speaker Detection (ASD) and podcast camera switching.
- Local web studio UI and live browser timeline preview.
- Local Whisper or Modal transcription backends.
