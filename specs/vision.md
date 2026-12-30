# Vision

`video-editing-harness` is a local-first short-form video editing harness for solo creators. It lets a person bring an existing coding agent subscription (`codex`, `claude`, `opencode`, `antigravity`, `cursor`, `gemini`, `copilot`, `kiro`, `goose`, `amp`, `droid`, `qwen`, `cline`, `kilo`, `vibe`, `auggie`, `kimi`, `junie`, `devin`, `pi`, or any ACP-compliant agent) to edit talking-head videos instead of paying a metered AI video SaaS.

## Principles

- Deterministic media tools own transcription, audio analysis, cut snapping, audio mastering, and video rendering.
- The coding agent owns editorial judgment: removing false starts and retakes, shaping pacing, and applying conversational revisions.
- Rough-cut structure stays separate from visual styling (captions, reframing, B-roll, motion graphics) so every revision is a small diff.
- Projects live as plain local files in a workspace folder so edits are inspectable, repeatable, and git-friendly.
- External coding agents run as locally authenticated child processes or connect over MCP without scraping or proxying OAuth tokens.
