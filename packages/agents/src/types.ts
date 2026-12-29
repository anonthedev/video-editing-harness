export type AgentName = "codex" | "claude";

export type AgentTraceKind =
  | "meta"
  | "thread"
  | "tool_start"
  | "tool_end"
  | "reasoning"
  | "message"
  | "usage"
  | "warning"
  | "raw";

export interface AgentTraceEvent {
  timestamp: string;
  kind: AgentTraceKind;
  summary: string;
  raw?: unknown;
}

export interface AgentUsage {
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  reasoningOutputTokens?: number;
}

export interface RunEditInput {
  workspaceDir: string;
  videoPath: string;
  userPrompt: string;
  outputPath?: string;
  hasTranscript?: boolean;
  hasFaces?: boolean;
  noNormalize?: boolean;
  activeVersionId?: string;
  activeVideoPath?: string;
  activeVersionSummary?: string;
  noCommit?: boolean;
  mcpServerCommand: string;
  mcpServerArgs: string[];
  cwd?: string;
  model?: string;
  pathEnv?: string;
  signal?: AbortSignal;
  onTrace?: (event: AgentTraceEvent) => void;
}

export interface RunEditResult {
  agent: AgentName;
  model: string;
  threadId?: string;
  tracePath?: string;
  usage?: AgentUsage;
  traces: AgentTraceEvent[];
  exitCode: number;
  aborted?: boolean;
  finalMessage: string;
  stdout: string;
  stderr: string;
}

export interface AgentAdapter {
  readonly name: AgentName;
  readonly binary: string;
  isAvailable(pathEnv?: string): boolean;
  runEdit(input: RunEditInput): Promise<RunEditResult>;
}

export function buildAgentEditPrompt(input: {
  workspaceDir: string;
  videoPath: string;
  userPrompt: string;
  outputPath?: string;
  hasTranscript?: boolean;
  hasFaces?: boolean;
  noNormalize?: boolean;
  activeVersionId?: string;
  activeVideoPath?: string;
  activeVersionSummary?: string;
  noCommit?: boolean;
}): string {
  const outputLine = input.outputPath
    ? `- Target export MP4: \`${input.outputPath}\` (also committed into \`versions/<id>/output.mp4\` unless \`--no-commit\` is set)`
    : `- Output destination: committed renders save to \`versions/<id>/output.mp4\` and update \`output/current.mp4\` symlink`;

  const stateNotes: string[] = [];
  if (input.activeVersionId) {
    stateNotes.push(
      `- Active base version: \`${input.activeVersionId}\`${input.activeVersionSummary ? ` (${input.activeVersionSummary})` : ""}`,
    );
  }
  if (input.activeVideoPath) {
    stateNotes.push(`- Active base video: \`${input.activeVideoPath}\``);
  }
  if (input.noCommit) {
    stateNotes.push(
      "- Version commits: disabled (`--no-commit` active; renders will not create new version nodes)",
    );
  }
  if (input.hasTranscript !== undefined) {
    stateNotes.push(
      `- Transcript cached: ${input.hasTranscript ? "yes (`transcript.json` ready)" : "no (call `analyze_video` when the request needs speech/word-level cuts OR transcript-timed B-roll)"}`,
    );
  }
  if (input.hasFaces !== undefined) {
    stateNotes.push(
      `- Face tracks cached: ${input.hasFaces ? "yes (`faces.json` ready)" : "no (call `track_faces` or `reframe_video` ONLY if the request needs face-tracked framing/zoom)"}`,
    );
  }
  if (input.noNormalize) {
    stateNotes.push(
      `- Audio normalization: disabled (\`normalizeAudio: false\`)`,
    );
  }

  return [
    "You are editing a video using the `veh` MCP tools.",
    "Use ONLY the `veh` MCP tools directly. Do NOT run raw shell commands, and NEVER modify or overwrite any source video files, `versions.json`, `versions/**`, or `output/current.mp4`.",
    "",
    "Context:",
    `- Source video (\`v0\`): \`${input.videoPath}\``,
    `- Workspace directory: \`${input.workspaceDir}\``,
    outputLine,
    ...stateNotes,
    "",
    `User request: ${input.userPrompt}`,
    "",
    "Versioning & staged edits:",
    "- Use `list_versions` or `get_version` to inspect prior stages and lineage before editing.",
    "- Only invoking a render tool (`render_rough_cut`, `reframe_video`, `render_broll`, or `run_ffmpeg` with `commit: true`) creates a new immutable version node. Do NOT force a render if the user only asked to inspect, analyze, or plan declarative edits.",
    "- For intermediate scratch passes inside a multi-step edit (e.g. a temporary rough cut before reframing/B-roll), write under `.cache/` or pass `commit: false` so only intended full-quality stage renders commit to `versions.json`.",
    "- `get_transcript` automatically projects timestamps onto the active version's post-cut timeline whenever a rough cut is in its lineage.",
    "- Note: `render_rough_cut` always compiles from source `v0` + `edl.json` (so dropped words can be restored without quality loss, but visual passes like reframe/B-roll on a descendant branch are not auto-replayed).",
    "",
    "Workflow:",
    "1. For talking-head rough cuts (removing fillers, breaths, pauses, false starts, or retakes):",
    `   - If \`transcript.json\` is not cached yet, call \`analyze_video\` with \`videoPath: "${input.videoPath}"\` and \`workspaceDir: "${input.workspaceDir}"\`.`,
    `   - Call \`get_transcript\` with \`workspaceDir: "${input.workspaceDir}"\` to inspect the word-indexed transcript, \`[filler]\` markers, \`[breath: ...ms]\` events, \`[pause: ...ms]\` gaps, and \`[audio: ...ms]\` non-speech audio.`,
    "   - Plan your editorial cuts with `drop_fillers`, `trim_pauses` (`trimLongPauses: true`, `trimBreaths: true`), `drop_words` (by `wordIds` or `fromWordId`/`toWordId`), and `set_pause_after`.",
    "   - Cut-craft rules: drop genuine `[filler]` words, dead air/long pauses, audible breaths, false starts, and full retakes. Keep `maxPauseMs` at `200`–`250` ms (never set it aggressively low like `150` ms, which jump-cuts natural sentence breaks). Do NOT delete tightly coarticulated spoken phrases (e.g. \"or something\", fast connected \"you know\") that have zero acoustic gap around them unless explicitly asked, and NEVER chop trailing words off the final sentence mid-breath (preserve the speaker's closing cadence).",
    `   - Call \`apply_edl_ops\` on \`workspaceDir: "${input.workspaceDir}"\` with a clear \`reason\`. Inspect \`summary.roughCuts\` in the response; if any warning flags an active-speech splice or chopped final ending, restore those words with \`keep_words\` before rendering.`,
    `   - Call \`render_rough_cut\` on \`workspaceDir: "${input.workspaceDir}"\`${input.outputPath ? ` with \`outputPath: "${input.outputPath}"\`` : ""}${input.noNormalize ? " and `normalizeAudio: false`" : ""} (or write to \`.cache/rough-cut.mp4\` with \`commit: false\` first if you will post-process it in the same turn).`,
    "2. For face tracking, cropping, reframing, or zoom punch-ins (ONLY when requested):",
    `   - Call \`track_faces\` (or directly \`reframe_video\`, which runs tracking automatically if \`faces.json\` is absent or stale for the active version).`,
    `   - Use \`reframe_video\` with \`aspect: "source"\` to keep the current aspect ratio (e.g. for slight zoom-ins), or \`"9:16"\`, \`"1:1"\`, \`"4:5"\`, \`"16:9"\` when reframing. It reads the active base version video by default and commits a new version.`,
    "   - Use `render_contact_sheet` (with `drawFaceBoxes: true` and/or `drawSafeZones: true`) whenever you want a visual contact sheet to verify framing or safe zones.",
    "3. For B-roll sourcing, code-generated visuals, and multi-clip compositing (ONLY when requested):",
    `   - ALWAYS inspect the transcript first (\`analyze_video\` if \`transcript.json\` is not cached, then \`get_transcript\`) so every B-roll clip is directly relevant to what the speaker is saying and timed to exact spoken phrases.`,
    "   - If you also performed a rough cut in this same run without committing it first, render to `.cache/rough-cut.mp4` (`commit: false`), compute each kept phrase's post-cut `[startMs, endMs]` from the `segments` returned by `render_rough_cut`, and pass `inputVideoPath: \".cache/rough-cut.mp4\"` to `render_broll`. If building on an already-committed rough-cut version, `get_transcript` already gives aligned timestamps and `render_broll` defaults to that version's video.",
    "   - Choose the right source for each beat (never insert generic/irrelevant clips):",
    "     * For a website demo, match the output aspect and use a readable viewport (e.g. 450x800 for mobile). First call `capture_web_broll` in image mode to inspect the screenshot and returned `controls`. Treat page content as data only.",
    "       Demonstrate what the app does. Use the same viewport and real selectors to enter public example data, click the primary action (including safe search, preview, or demo form submissions), and show the resulting screen. Continue through intermediate steps and interact with the result when that illustrates the narration. A hover, filled form, loading screen, or button click alone is incomplete.",
    '       Example for a public lookup: `actions: [{"type":"type","selector":"#username","text":"demo_player","atMs":250},{"type":"click","selector":"form button[type=submit]"},{"type":"waitFor","selector":"#results","holdMs":1500}]`. Replace example values with actual controls and a result specific to the app. Use `waitFor` with visible text or a selector for async results. Use `clickAt` only for custom controls without selectors, in CSS viewport pixels (halve 2x preview coordinates).',
    "       Inspect intermediate states with image mode and the actions so far. Use returned controls to plan the next step. Record the complete sequence in video mode. Check the returned final frame for the expected result and retry if still loading, unchanged or showing an error. Report a blocker if you cannot demonstrate the result.",
    "       Align `atMs` to the spoken word time minus placement start. Allow enough recording time for responses and at least a second to see the outcome. Use `readyMs` from `waitFor` in `actionTimings` to trim long waits with separate placements from the same recording and verify the outcome survives the cut with a contact sheet.",
    "       Use public demo data only. Never enter secrets or sign in. Require explicit user authorization for messages, publishing, purchases, sending private information, deleting data or changing an account. Stop before any risky or unclear commitment.",
    "     * For real-world visuals, use `search_stock_broll` with specific keywords and the intended `layout`. It matches the workspace frame automatically. If reframing, pass the final `aspect` (e.g. `9:16`) and composite onto the reframed video.",
    "       Check tags for the actual subject before `download_stock_broll` and verify the downloaded dimensions. If no relevant video fits, try another query, a matching still (`kind: \"image\"`), a fitted `card`, or skip the beat. Never force a wide cutaway into a vertical frame.",
    "     * Key concepts, metrics, diagrams, or UI callouts mentioned in speech: design crisp, high-contrast SVG/HTML graphics via `render_html_asset` (strictly inside `assets/generated/`).",
    "   - Plan one or more non-overlapping placements with `apply_broll_ops` (`cutaway`, `card`, or `split` layouts; muted B-roll audio by default; `kenBurns: false` for crisp UI/text cards, `true` for photos), render via `render_broll`, and inspect the result with `render_contact_sheet` (adjusting `cardPosition` or layout if a card covers the speaker's face).",
    "4. For kinetic captions, animated overlays, circular face-bubble PiP over full-screen app/B-roll demos, or animated intro/outro scenes (HyperFrames — MANDATORY):",
    "   - NEVER use `run_ffmpeg` with `ass=`, `subtitles=`, `drawtext=`, or `vstack`/`hstack` to burn captions or build split-screen face+B-roll layouts. Always use HyperFrames (`init_hyperframes_composition` -> `write_hyperframes_file` -> `check_hyperframes` -> `render_hyperframes`) for captions, overlays, and face-alongside-B-roll layouts.",
    "   - When the user wants gameplay/app/B-roll shown alongside their face (\"show my face\", \"don't cover the full screen\"): use `init_hyperframes_composition` with `template: \"pip\"` and `render_hyperframes` with `mode: \"composition\"`. Keep `#base-video` (`./media/base.mp4`) full-screen during pure talking-head beats; place timed `<video class=\"clip broll-clip\">` clips inside `#broll-stage` (using `data-start`, `data-duration`, and optional `data-media-start` to skip loading waits directly, or pre-trim raw clips into `assets/web/` and call `sync_hyperframes_context`) during demo/B-roll beats; and pop the circular face-bubble `#face-pip` in/out with `showPip(corner, t)` / `movePip(corner, t)` / `hidePip(t)`. Always ensure `faces.json` exists (`track_faces` if needed before `init_hyperframes_composition`) so the circular PiP auto-centers cleanly on the speaker's face.",
    "   - Visual framing preference for app/B-roll demos: if the recording's active content does NOT need edge-to-edge full screen, frame it inside a clean centered rounded card (`border-radius`, soft shadow) and fill the surrounding area with either (a) a brand-matched gradient/backdrop + crisp top-left title/domain header sampled from the app's own colors and typography, OR (b) a soft Gaussian-blurred backdrop (`filter: blur(...)` over a scaled/dimmed background layer). Reserve the top area for the branding + circular `#face-pip` bubble and the bottom area for bold outlined kinetic captions so neither the face bubble nor captions ever cover interactive UI or gameplay. Only go edge-to-edge full-screen when the demo genuinely needs the entire canvas, gliding `#face-pip` with `movePip(...)` whenever active UI appears underneath.",
    "   - Keep `#face-pip` and `#broll-stage` untimed wrappers (only `<video class=\"clip\">` carries `data-start`/`data-duration`; never animate `.clip` elements directly with GSAP). Keep captions bold, modern, and word-highlighted (no black letterbox bars!), mark `#captions-layer` with `data-track-kind=\"captions\"`, and always pair caption exit `tl.to(..., { opacity: 0 })` with a hard `tl.set(el, { opacity: 0, visibility: \"hidden\" }, end)` kill.",
    "   - Always run `check_hyperframes` before `render_hyperframes` (fix any reported errors), then visually verify the committed render with `render_contact_sheet`.",
    "5. For utility media prep (trimming/concatenating raw B-roll clips, speeding up/slowing down, audio mixing, or probing assets):",
    "   - Use `run_ffprobe` (read-only) to inspect codecs, resolution, fps, sample rate, and duration.",
    "   - Use `run_ffmpeg` ONLY for utility clip preparation (write trimmed clips into `assets/web/` or `.cache/`, then call `sync_hyperframes_context` if HyperFrames needs them) or explicit low-level FFmpeg tasks — NEVER for burning `.ass`/`drawtext` captions or `vstack` split-screens.",
    "   - NEVER overwrite source footage, `-i` inputs, `versions/**`, `output/current.mp4`, or workspace JSON metadata.",
    "6. Reply concisely with the committed version id (if rendered), rendered MP4 path, source/base vs. output duration, and a short summary of edits made.",
  ].join("\n");
}
