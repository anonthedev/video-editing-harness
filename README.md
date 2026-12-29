# video-editing-harness

A local-first harness for AI-assisted short-form video editing (Reels, TikTok, Shorts, LinkedIn) that lets users bring their existing coding agent subscriptions (**Claude Code**, **Codex**, **Cursor**, **Antigravity**, etc.) instead of paying a metered AI video SaaS.

## Core Idea

Short-form talking-head editing maps cleanly onto a code-and-tools workspace:

1. **Deterministic Media Pipeline** — Local CLI / MCP tools for word-level transcription & forced alignment, silence/retake analysis, audio cleanup, face tracking, and B-roll/screenshot capture.
2. **Agent-Native Video IR** — A git-backed project folder separating the word-indexed rough-cut EDL from declarative motion graphics & kinetic captions, with real-time browser preview.
3. **BYO-Agent Runtime** — Connects to the user's locally installed and authenticated agent CLIs via **ACP (Agent Client Protocol)** and thin provider adapters.
4. **Visual Self-Check Loop** — Contact-sheet / keyframe frame grabs so multimodal agents inspect captions, framing, B-roll, and platform safe zones before final export.

## Planned Layout

- `specs/` — Architecture, schemas, and feature specifications
- `packages/` — Core project IR, media pipeline tools, MCP server, ACP/provider adapters, and style kits
- `apps/` — CLI and local studio UI (live preview + chat)
