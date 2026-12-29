# AGENTS.md

## Project Overview

`video-editing-harness` is a local-first short-form video editing harness designed to drive users' existing coding agent subscriptions (Claude Code, Codex, Cursor, Antigravity) over ACP / local CLIs.

## Architectural Principles

- **Deterministic media tools over raw LLM ffmpeg scripts:** Keep transcription, forced alignment, audio normalization, face detection, and frame extraction in reliable, testable CLI/MCP tools.
- **Separation of rough cut and visual styling:** Maintain a word-indexed EDL/transcript layer separate from captions, B-roll, and motion graphics so conversational edits are surgical diffs.
- **BYO-sub cleanly:** Drive locally installed, user-authenticated agent CLIs/ACP servers as child processes. Do not scrape or proxy provider OAuth tokens.
- **Fast preview, deterministic export:** Favor instant in-browser preview for iterative chat tweaks, reserving full MP4 rendering for final export.
- **Visual verification:** Support keyframe / contact-sheet rendering so agents can visually inspect overlays, framing, and 9:16 safe zones.

## Tooling

- Package manager: `pnpm`
- Language: TypeScript (ESM, strict mode)
- Specs live in `specs/`
