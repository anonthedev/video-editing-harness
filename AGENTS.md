# AGENTS.md

## Project Overview

`video-editing-harness` is a local-first short-form video editing harness designed to drive users' existing coding agent subscriptions (Claude Code, Codex, Cursor, Antigravity) over ACP / local CLIs.

## Architectural Principles

- **Deterministic media tools for stateful/fragile passes + guarded `ffmpeg` MCP access:** Keep transcription, forced alignment/VAD, RMS cut snapping, word-indexed EDL rendering, and audio mastering in reliable, testable CLI/MCP tools; expose guarded `run_ffmpeg` / `run_ffprobe` MCP tools for general media operations (merging clips, speed changes, B-roll overlays, frame extraction) while enforcing in code that source footage and workspace metadata are never overwritten.
- **Separation of rough cut and visual styling:** Maintain a word-indexed EDL/transcript layer separate from captions, B-roll, and motion graphics so conversational edits are surgical diffs.
- **BYO-sub cleanly:** Drive locally installed, user-authenticated agent CLIs/ACP servers as child processes. Do not scrape or proxy provider OAuth tokens.
- **Fast preview, deterministic export:** Favor instant in-browser preview for iterative chat tweaks, reserving full MP4 rendering for final export.
- **Visual verification:** Support keyframe / contact-sheet rendering so agents can visually inspect overlays, framing, and 9:16 safe zones.

## Tooling

- Package manager: `pnpm`
- Language: TypeScript (ESM, strict mode)
- Specs live in `specs/`
