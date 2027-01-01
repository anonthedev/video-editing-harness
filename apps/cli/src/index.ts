#!/usr/bin/env node
import { existsSync, statSync } from "node:fs";
import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyEdlOps,
  AudioEnhancePresetSchema,
  AudioEnhanceProviderSchema,
  BrollLayoutSchema,
  buildVersionTreeHierarchy,
  ExportFitModeSchema,
  ExportPlatformPresetSchema,
  ExportQualitySchema,
  type AudioEnhancePreset,
  type AudioEnhanceProvider,
  type BrollLayout,
  type ExportFitMode,
  type ExportPlatformPreset,
  type ExportQuality,
  formatCompactTranscript,
  formatMsAsSeconds,
  formatVersionTree,
  FramingModeSchema,
  HyperframesRenderModeSchema,
  HyperframesTemplateSchema,
  readEdl,
  readProjectManifest,
  readTranscript,
  readVersionTree,
  VideoEncoderKindSchema,
  WebCaptureActionsSchema,
  workspacePaths,
  writeEdl,
  type FramingMode,
  type HyperframesRenderMode,
  type HyperframesTemplate,
  type VideoEncoderKind,
} from "@shilp/core";
import {
  addSourceClip,
  analyzeVideo,
  assembleClips,
  assertSafeWorkspaceOutputPath,
  backupWorkingState,
  captureWebBroll,
  checkHyperframesComposition,
  checkoutVersion,
  deleteVersion,
  downloadStockBroll,
  enhanceAudio,
  ensureProjectWorkspace,
  ensureVersionTree,
  exportSubtitles,
  exportVideo,
  extractThumbnail,
  formatDoctorReport,
  getBrollPlan,
  getVersionAlignedTranscript,
  getVersionDetails,
  initHyperframesComposition,
  initProjectFolder,
  labelVersion,
  previewHyperframesComposition,
  reframeVideo,
  renderBroll,
  renderContactSheet,
  renderHtmlAsset,
  renderHyperframesComposition,
  renderRoughCut,
  resolveBaseVersion,
  resolveVersionVideoPath,
  restoreDeclarativeStateForVersion,
  restoreWorkingStateBackup,
  runDoctor,
  scanWorkspaceSources,
  searchStockBroll,
  syncHyperframesContext,
  trackFaces,
  type StockOrientation,
  type StockProviderChoice,
} from "@shilp/media";
import { startStdioMcpServer } from "@shilp/mcp-server";
import {
  assertAgentAvailable,
  getAgentAdapter,
  listAgentInfo,
  resolveDefaultAgent,
} from "@shilp/agents";
import { startShilpStudioServer } from "@shilp/studio";

interface ParsedCli {
  command: string | undefined;
  positionals: string[];
  flags: {
    workspace?: string;
    out?: string;
    allowOutputs: string[];
    agent: string;
    agentExplicit: boolean;
    model?: string;
    fps?: number;
    aspect?: string;
    mode?: FramingMode;
    zoom?: number;
    eyeLine?: number;
    track?: string;
    width?: number;
    height?: number;
    cols?: number;
    rows?: number;
    safeZones: boolean;
    overlays: boolean;
    provider?: string;
    kind?: "video" | "image";
    layout?: BrollLayout;
    orientation?: StockOrientation;
    limit?: number;
    name?: string;
    duration?: number;
    scrollPx?: number;
    actions?: string;
    transparent: boolean;
    input?: string;
    captureMode?: "video" | "image";
    hfMode?: HyperframesRenderMode;
    quality?: string;
    template?: HyperframesTemplate;
    port?: number;
    noOpen: boolean;
    preserveAudio?: boolean;
    skipCheck: boolean;
    preset?: string;
    encoder?: VideoEncoderKind;
    fit?: ExportFitMode;
    srt: boolean;
    vtt: boolean;
    thumbMs?: number;
    music?: string;
    musicDb?: number;
    noDuck: boolean;
    from?: string;
    label?: string;
    prompt?: string;
    noCommit: boolean;
    noNormalize: boolean;
    force: boolean;
    json: boolean;
    help: boolean;
  };
}

export function parseCliArgs(argv: string[]): ParsedCli {
  const positionals: string[] = [];
  const flags: ParsedCli["flags"] = {
    allowOutputs: [],
    agent: "codex",
    agentExplicit: false,
    safeZones: false,
    overlays: false,
    transparent: false,
    skipCheck: false,
    srt: false,
    vtt: false,
    noDuck: false,
    noCommit: false,
    noOpen: false,
    noNormalize: false,
    force: false,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") {
      continue;
    } else if (arg === "-h" || arg === "--help") {
      flags.help = true;
    } else if (arg === "--json") {
      flags.json = true;
    } else if (arg === "--no-normalize") {
      flags.noNormalize = true;
    } else if (arg === "--no-commit") {
      flags.noCommit = true;
    } else if (arg === "--force") {
      flags.force = true;
    } else if (arg === "--workspace" || arg === "-w") {
      flags.workspace = argv[++i];
    } else if (arg === "--from") {
      flags.from = argv[++i];
      if (!flags.from) throw new Error("Missing version id after --from");
    } else if (arg === "--label") {
      flags.label = argv[++i];
      if (flags.label === undefined) throw new Error("Missing value after --label");
    } else if (arg === "--prompt") {
      flags.prompt = argv[++i];
    } else if (arg === "--out" || arg === "-o") {
      flags.out = argv[++i];
    } else if (arg === "--allow-output") {
      const next = argv[++i];
      if (!next) {
        throw new Error("Missing path after --allow-output");
      }
      flags.allowOutputs.push(next);
    } else if (arg === "--agent" || arg === "-a") {
      const next = argv[++i];
      if (!next) {
        throw new Error("Missing agent name after --agent");
      }
      flags.agent = next;
      flags.agentExplicit = true;
    } else if (arg === "--model" || arg === "-m") {
      flags.model = argv[++i];
    } else if (arg === "--fps") {
      flags.fps = Number(argv[++i]);
    } else if (arg === "--aspect") {
      flags.aspect = argv[++i];
    } else if (arg === "--quality") {
      const val = argv[++i];
      if (!val) {
        throw new Error("Missing value after --quality");
      }
      flags.quality = val;
    } else if (arg === "--mode") {
      const val = argv[++i];
      if (val === "video" || val === "image") {
        flags.captureMode = val;
      } else if (val === "overlay" || val === "composition") {
        flags.hfMode = HyperframesRenderModeSchema.parse(val);
      } else {
        flags.mode = FramingModeSchema.parse(val);
      }
    } else if (arg === "--template") {
      flags.template = HyperframesTemplateSchema.parse(argv[++i]);
    } else if (arg === "--port") {
      flags.port = Number(argv[++i]);
    } else if (arg === "--no-open") {
      flags.noOpen = true;
    } else if (arg === "--preserve-audio") {
      flags.preserveAudio = true;
    } else if (arg === "--composition-audio") {
      flags.preserveAudio = false;
    } else if (arg === "--skip-check") {
      flags.skipCheck = true;
    } else if (arg === "--preset") {
      flags.preset = argv[++i];
    } else if (arg === "--encoder") {
      flags.encoder = VideoEncoderKindSchema.parse(argv[++i]);
    } else if (arg === "--fit") {
      flags.fit = ExportFitModeSchema.parse(argv[++i]);
    } else if (arg === "--srt") {
      flags.srt = true;
    } else if (arg === "--vtt") {
      flags.vtt = true;
    } else if (arg === "--thumb-ms") {
      flags.thumbMs = Number(argv[++i]);
    } else if (arg === "--music") {
      flags.music = argv[++i];
    } else if (arg === "--music-db") {
      flags.musicDb = Number(argv[++i]);
    } else if (arg === "--no-duck") {
      flags.noDuck = true;
    } else if (arg === "--provider") {
      flags.provider = argv[++i];
    } else if (arg === "--kind") {
      flags.kind = argv[++i] as "video" | "image";
    } else if (arg === "--layout") {
      flags.layout = BrollLayoutSchema.parse(argv[++i]);
    } else if (arg === "--orientation") {
      flags.orientation = argv[++i] as StockOrientation;
    } else if (arg === "--limit") {
      flags.limit = Number(argv[++i]);
    } else if (arg === "--name") {
      flags.name = argv[++i];
    } else if (arg === "--duration") {
      flags.duration = Number(argv[++i]);
    } else if (arg === "--actions") {
      flags.actions = argv[++i];
      if (!flags.actions) throw new Error("Missing JSON array after --actions");
    } else if (arg === "--scroll-px") {
      flags.scrollPx = Number(argv[++i]);
    } else if (arg === "--transparent") {
      flags.transparent = true;
    } else if (arg === "--input") {
      flags.input = argv[++i];
    } else if (arg === "--zoom") {
      flags.zoom = Number(argv[++i]);
    } else if (arg === "--eye-line") {
      flags.eyeLine = Number(argv[++i]);
    } else if (arg === "--track") {
      flags.track = argv[++i];
    } else if (arg === "--width") {
      flags.width = Number(argv[++i]);
    } else if (arg === "--height") {
      flags.height = Number(argv[++i]);
    } else if (arg === "--cols") {
      flags.cols = Number(argv[++i]);
    } else if (arg === "--rows") {
      flags.rows = Number(argv[++i]);
    } else if (arg === "--safe-zones") {
      flags.safeZones = true;
    } else if (arg === "--overlays") {
      flags.overlays = true;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positionals.push(arg);
    }
  }

  const [command, ...rest] = positionals;
  return { command, positionals: rest, flags };
}

const COMMAND_HELP: Record<string, string> = {
  doctor: [
    "shilp doctor — verify Node.js >=22.19, FFmpeg, GPU H.264 encoders, Playwright Chromium, bundled models, API keys, and installed local coding agents",
    "",
    "Usage: shilp doctor [--json]",
  ].join("\n"),
  export: [
    "shilp export — export platform-ready MP4s (with GPU acceleration), .srt/.vtt subtitles, and thumbnails into <workspace>/exports/",
    "",
    "Usage: shilp export <workspace> [options]",
    "",
    "Options:",
    "      --preset <source|reels_tiktok|youtube_shorts|youtube_16_9|linkedin_4_5|square_1_1>  Platform preset (default: source)",
    "      --quality <high|balanced|compact>  Encoding quality tier (default: high)",
    "      --fit <cover|contain>              Aspect fit mode: face-centered cover or blurred-backdrop contain (default: cover)",
    "      --encoder <auto|libx264|h264_nvenc|h264_videotoolbox|h264_vaapi|h264_qsv>  H.264 encoder (default: auto)",
    "      --srt                              Also export aligned .srt subtitles",
    "      --vtt                              Also export aligned .vtt subtitles",
    "      --thumb-ms <ms>                    Also extract a PNG thumbnail at <ms>",
    "      --from <id>                        Version id to export (default: active head)",
    "  -o, --out <file>                       Copy exported MP4 to an extra path",
    "      --json                             Emit structured JSON output",
  ].join("\n"),
  init: [
    "shilp init — initialize a folder-first project workspace (empty or seeded with one or more video clips)",
    "",
    "Usage: shilp init <folder> [clip1.mp4 clip2.mp4 ...] [--json]",
    "",
    "Notes:",
    "  Creates <folder>/sources/, assets/, versions/, output/, and studio.db.",
    "  Drop clips into <folder>/sources/ at any time or attach them in `shilp studio <folder>`.",
  ].join("\n"),
  clips: [
    "shilp clips — list, add, or assemble multiple source clips into a unified timeline",
    "",
    "Subcommands:",
    "  shilp clips list <workspace> [--json]",
    "  shilp clips add <workspace> <file> [--label <name>] [--json]",
    "  shilp clips assemble <workspace> [clipId1 clipId2 ...] [--quality working|source] [--label <name>] [--json]",
  ].join("\n"),
  audio: [
    "shilp audio — studio voice isolation (ElevenLabs API or local FFmpeg/RNNoise), auto-ducked music & mastering",
    "",
    "Usage: shilp audio <workspace> [options]",
    "",
    "Options:",
    "      --provider <auto|elevenlabs|local>  Isolation engine (default: auto -> ElevenLabs when ELEVENLABS_API_KEY is set)",
    "      --preset <isolate_voice|clean_voice|podcast_studio|light_cleanup>  Local FFmpeg cleanup preset (default: clean_voice)",
    "      --music <file>          Background music track to mix underneath voice",
    "      --music-db <dB>         Music level in dB (default: -18)",
    "      --no-duck               Disable automatic voice-triggered music ducking",
    "      --from <id>             Base version id to enhance (default: active head)",
    "      --label <name>          Label the committed version",
    "      --no-commit             Render without committing to versions.json",
    "  -o, --out <file>            Export copy (or direct target with --no-commit)",
    "      --json                  Emit structured JSON output",
  ].join("\n"),
  agents: [
    "shilp agents — list all supported local coding agents and show which CLIs are installed on PATH",
    "",
    "Usage: shilp agents [--json]",
    "",
    "Notes:",
    "  Supports built-in CLI & ACP agents (codex, claude, opencode, antigravity/agy, cursor, gemini,",
    "  copilot, kiro, goose, amp, droid, qwen, cline, kilo, vibe, auggie, kimi, junie, devin, pi)",
    '  plus any custom ACP agent via `--agent "acp:<command> [args...]"`.',
  ].join("\n"),
  studio: [
    "shilp studio — launch the local browser studio UI (Project Launcher when called with no arguments, or directly on a video/folder)",
    "",
    "Usage: shilp studio [video-or-workspace] [options]",
    "",
    "Options:",
    "  -w, --workspace <dir>         Override .shilp workspace directory",
    "      --port <n>                Local port on 127.0.0.1 (default: 4173)",
    "      --no-open                 Do not automatically open the browser",
    "  -a, --agent <name|acp:cmd>    Default agent in Agent Chat (auto-detects installed CLI if omitted)",
    "  -m, --model <model>           Default model in Agent Chat",
    "",
    "Notes:",
    "  Binds strictly to 127.0.0.1 and lazily initializes workspace metadata without calling Deepgram upfront.",
    "  Run `shilp agents` to see installed coding agents.",
  ].join("\n"),
  edit: [
    "shilp edit — run a local coding agent (CLI or ACP) against a video or workspace",
    "",
    'Usage: shilp edit <video-or-workspace> "<prompt>" [options]',
    "",
    "Options:",
    "  -a, --agent <name|acp:cmd>    Coding agent to drive (e.g. codex, claude, opencode, antigravity, cursor, gemini, copilot, kiro, goose, amp, droid, qwen, cline, kilo, vibe, auggie, kimi, junie, devin, pi, or `acp:<cmd>`)",
    "  -m, --model <model>           Model override for the chosen agent",
    "  -w, --workspace <dir>         Override .shilp workspace directory",
    "      --from <id>               Branch from a specific version id (default: active head)",
    "      --label <name>            Label any newly committed version",
    "      --no-commit               Run without committing new version nodes",
    "  -o, --out <file>              Also copy committed render to <file>",
    "      --no-normalize            Disable -14 LUFS audio normalization",
    "      --json                    Emit structured JSON output",
    "",
    "Notes:",
    "  If --agent is omitted, uses codex when available or the first installed coding agent on PATH.",
    "  A new version node is created only when the agent executes a render tool without --no-commit.",
  ].join("\n"),
  analyze: [
    "shilp analyze — probe video, compute RMS/VAD, transcribe words with fillers, and initialize EDL",
    "",
    "Usage: shilp analyze <video> [options]",
    "",
    "Options:",
    "  -w, --workspace <dir>       Override .shilp workspace directory",
    "      --force                 Re-run transcription even if cached transcript.json exists",
    "      --json                  Emit structured JSON output",
  ].join("\n"),
  transcript: [
    "shilp transcript — print the word-indexed transcript with fillers, breaths, and pauses",
    "",
    "Usage: shilp transcript <workspace> [options]",
    "",
    "Options:",
    "      --from <id>             Project timestamps onto a specific version id (default: active head)",
    "      --json                  Emit structured JSON output",
  ].join("\n"),
  render: [
    "shilp render — compile the EDL into RMS-snapped segments and render the rough-cut MP4",
    "",
    "Usage: shilp render <workspace> [options]",
    "",
    "Options:",
    "      --from <id>             Base version id to branch from (default: active head)",
    "      --quality <working|source>  Cap >1080p sources to crisp 1080p ('working', default) or preserve native 4K ('source')",
    "      --label <name>          Label the committed version",
    "      --no-commit             Render without committing to versions.json or moving head",
    "  -o, --out <file>            Export copy (or direct target with --no-commit)",
    "      --no-normalize          Disable -14 LUFS loudness normalization",
    "      --json                  Emit structured JSON output",
  ].join("\n"),
  faces: [
    "shilp faces — run local offline YuNet ONNX face detection and multi-frame tracking",
    "",
    "Usage: shilp faces <video-or-workspace> [options]",
    "",
    "Options:",
    "  -w, --workspace <dir>       Override .shilp workspace directory",
    "      --from <id>             Track faces on a specific version id (default: active head)",
    "      --fps <n>               Sampling rate in fps (default: 4)",
    "      --force                 Re-run detection even if faces.json is cached",
    "      --json                  Emit structured JSON output",
  ].join("\n"),
  reframe: [
    "shilp reframe — face-tracked crop, aspect-ratio reframing, and punch-in zoom",
    "",
    "Usage: shilp reframe <video-or-workspace> [options]",
    "",
    "Options:",
    "  -w, --workspace <dir>       Override .shilp workspace directory",
    "      --from <id>             Base version id to reframe (default: active head)",
    "      --label <name>          Label the committed version",
    "      --no-commit             Render without committing to versions.json",
    "      --aspect <ratio>        source (default), 9:16, 1:1, 4:5, 16:9, or <w:h>",
    "      --mode <mode>           auto (default), static, or smooth_follow",
    "      --zoom <factor>         Punch-in zoom factor in [1.0, 3.0] (default: 1.0)",
    "      --eye-line <ratio>      Vertical eye-line anchor in [0.1, 0.9] (default: 0.35)",
    "      --track <id>            Explicit face track id (default: primaryTrackId)",
    "      --width <px>            Output width override",
    "      --height <px>           Output height override",
    "      --fps <n>               Face sampling fps if tracking runs",
    "      --force                 Re-run face detection before reframing",
    "  -o, --out <file>            Export copy (or direct target with --no-commit)",
    "      --json                  Emit structured JSON output",
  ].join("\n"),
  "contact-sheet": [
    "shilp contact-sheet — render a timestamped keyframe PNG grid for visual inspection",
    "",
    "Usage: shilp contact-sheet <video-or-workspace> [options]",
    "",
    "Options:",
    "  -w, --workspace <dir>       Override .shilp workspace directory",
    "      --from <id>             Inspect a specific version id (default: active head)",
    "      --cols <n>              Grid columns (default: 4)",
    "      --rows <n>              Grid rows (default: 3)",
    "      --aspect <ratio>        Preview crop ratio when --overlays is enabled",
    "      --overlays              Draw detected face boxes and planned crop window",
    "      --safe-zones            Draw 9:16 Reels/TikTok/Shorts safe-zone guides",
    "  -o, --out <file>            Output PNG path (default: .cache/contact-sheet.png)",
    "      --json                  Emit structured JSON output",
  ].join("\n"),
  broll: [
    "shilp broll — source stock clips, record interactive web demos, render SVG/HTML visuals, and composite B-roll",
    "",
    "Subcommands:",
    '  shilp broll search "<query>" [--workspace <dir>] [--aspect source|<w:h>] [--layout cutaway|card|split] [--provider auto|pixabay|pexels] [--kind video|image] [--orientation any|vertical|horizontal] [--limit <n>] [--json]',
    "  shilp broll download <url> --workspace <dir> [--name <filename>] [--json]",
    "  shilp broll capture-web <url> --workspace <dir> [--mode video|image] [--duration <sec>] [--scroll-px <px> | --actions <json>] [--width <px>] [--height <px>] [--name <filename>] [--json]",
    "  shilp broll render-html <file> --workspace <dir> [--mode image|video] [--duration <sec>] [--width <px>] [--height <px>] [--transparent] [--name <filename>] [--json]",
    "  shilp broll plan <workspace> [--json]",
    "  shilp broll render <workspace> [--from <id>] [--input <video>] [--label <name>] [--no-commit] [--out <file>] [--json]",
  ].join("\n"),
  hf: [
    "shilp hf — scaffold, validate, preview, and render HyperFrames HTML/CSS/GSAP compositions, kinetic captions, and PiP overlays",
    "",
    "Subcommands:",
    "  shilp hf init <workspace> [--name <name>] [--template overlay|pip|blank] [--from <id>] [--width <px>] [--height <px>] [--duration <sec>] [--fps <n>] [--force] [--json]",
    "  shilp hf sync <workspace> [--name <name>] [--from <id>] [--json]",
    "  shilp hf check <workspace> [--name <name>] [--mode overlay|composition] [--json]",
    "  shilp hf preview <workspace> [--name <name>] [--port <n>]",
    '  shilp hf render <workspace> [--name <name>] [--mode overlay|composition] [--from <id>] [--label "<name>"] [--no-commit] [--preserve-audio|--composition-audio] [--skip-check] [--out <file>] [--json]',
  ].join("\n"),
  versions: [
    "shilp versions — inspect, switch, label, and delete nodes in the workspace version tree",
    "",
    "Subcommands:",
    "  shilp versions <workspace> [--json]                  Show rooted version tree (* marks active head)",
    "  shilp versions show <workspace> <id> [--json]        Show metadata, lineage, children, and state files",
    "  shilp versions checkout <workspace> <id> [--json]    Switch head, update output/current.mp4, restore state",
    '  shilp versions label <workspace> <id> "<label>"      Set or clear ("") a human-readable label on <id>',
    "  shilp versions delete <workspace> <id> [--json]      Delete <id> and reparent its direct children to its parent",
  ].join("\n"),
  checkout: [
    "shilp checkout — switch active head to <id>, update output/current.mp4 symlink, and restore declarative state",
    "",
    "Usage: shilp checkout <workspace> <id> [--json]",
  ].join("\n"),
  mcp: [
    "shilp mcp — start the stdio MCP server exposing all deterministic editing & versioning tools",
    "",
    "Usage: shilp mcp [--workspace <dir>] [--from <id>] [--label <name>] [--no-commit] [--allow-output <path>]",
  ].join("\n"),
};

function usage(): string {
  return [
    "shilp — local-first short-form video editing harness",
    "",
    "Usage:",
    "  shilp <command> [arguments] [options]",
    "  shilp help [command]",
    "",
    "Project Init, Diagnostics, Multi-Clip, Audio & Export:",
    "  shilp doctor [--json]",
    "      Check Node >=22.19, FFmpeg, GPU H.264 encoders, Playwright, bundled models, API keys & coding agents.",
    "  shilp studio [video-or-workspace] [--port <n>] [--no-open] [--agent <name|acp:cmd>] [--model <model>]",
    "      Open the Project Launcher (no args) or launch Studio directly on a folder/video.",
    "  shilp init <folder> [clip1.mp4 clip2.mp4 ...] [--json]",
    "      Create a folder-first project workspace (empty or seeded with source videos).",
    "  shilp clips list|add|assemble <workspace> [...]",
    "      Inspect dropped/attached source clips and stitch multiple takes into one timeline.",
    "  shilp audio <workspace> [--provider auto|elevenlabs|local] [--preset ...] [--music <file>] [--from <id>] [--label <name>] [--json]",
    "      Voice isolation (ElevenLabs API or local FFmpeg/RNNoise) + auto-ducked music (-c:v copy).",
    "  shilp export <workspace> [--preset source|reels_tiktok|youtube_shorts|youtube_16_9|linkedin_4_5|square_1_1] [--srt] [--vtt] [--thumb-ms <ms>] [--json]",
    "      Export platform-ready MP4s with GPU acceleration, aligned .srt/.vtt subtitles, and thumbnails.",
    "",
    "Agent Editing & MCP:",
    '  shilp edit <video-or-workspace> "<prompt>" [--from <id>] [--label <name>] [--no-commit] [--agent <name|acp:cmd>] [--workspace <dir>] [--out <file>] [--model <model>] [--no-normalize] [--json]',
    "      Drive any local coding agent (CLI or ACP) over MCP; creates a version only when a render runs.",
    "  shilp agents [--json]",
    "      List all supported coding agents and detect which CLIs are installed on PATH.",
    "  shilp studio <video-or-workspace> [--workspace <dir>] [--port <n>] [--no-open] [--agent <name|acp:cmd>] [--model <model>]",
    "      Launch the local browser studio UI on 127.0.0.1:4173 for a single workspace.",
    "  shilp mcp [--workspace <dir>] [--from <id>] [--label <name>] [--no-commit] [--allow-output <path>]",
    "      Start the stdio MCP server for external coding agents.",
    "",
    "Rough Cut & Transcript:",
    "  shilp analyze <video> [--workspace <dir>] [--force] [--json]",
    "      Probe media, compute RMS/VAD, transcribe words with fillers, and initialize EDL.",
    "  shilp transcript <workspace> [--from <id>] [--json]",
    "      Print word-indexed transcript (projected onto active version timeline after rough cuts).",
    "  shilp render <workspace> [--from <id>] [--label <name>] [--no-commit] [--out <file>] [--no-normalize] [--json]",
    "      Render RMS-snapped rough cut with crossfades and -14 LUFS audio; commits a version.",
    "",
    "Face Tracking, Reframing & Visual Inspection:",
    "  shilp faces <video-or-workspace> [--workspace <dir>] [--from <id>] [--fps <n>] [--force] [--json]",
    "      Detect and track speaker faces offline via local YuNet ONNX into faces.json.",
    "  shilp reframe <video-or-workspace> [--workspace <dir>] [--from <id>] [--label <name>] [--no-commit] [--aspect source|<w:h>] [--mode auto|static|smooth_follow] [--zoom <factor>] [--eye-line <ratio>] [--track <id>] [--width <px>] [--height <px>] [--out <file>] [--json]",
    "      Reframe or punch-in around the tracked speaker; commits a version with reframe.json.",
    "  shilp contact-sheet <video-or-workspace> [--workspace <dir>] [--from <id>] [--cols <n>] [--rows <n>] [--aspect source|<w:h>] [--safe-zones] [--overlays] [--out <file>] [--json]",
    "      Render a timestamped keyframe PNG grid with optional face, crop, and 9:16 safe-zone overlays.",
    "",
    "B-Roll & Generated Visuals:",
    '  shilp broll search "<query>" [--workspace <dir>] [--aspect source|<w:h>] [--layout cutaway|card|split] [--provider auto|pixabay|pexels] [--kind video|image] [--orientation any|vertical|horizontal] [--limit <n>] [--json]',
    "      Search Pixabay or Pexels stock videos/photos filtered to fit the target aspect ratio.",
    "  shilp broll download <url> --workspace <dir> [--name <filename>] [--json]",
    "      Download a stock video or image into <workspace>/assets/stock/ and probe metadata.",
    "  shilp broll capture-web <url> --workspace <dir> [--mode video|image] [--duration <sec>] [--scroll-px <px> | --actions <json>] [--width <px>] [--height <px>] [--name <filename>] [--json]",
    "      Inspect controls (image mode) or record timed interactive/scrolling web demos (video mode).",
    "  shilp broll render-html <file> --workspace <dir> [--mode image|video] [--duration <sec>] [--width <px>] [--height <px>] [--transparent] [--name <filename>] [--json]",
    "      Render offline SVG/HTML visuals strictly inside <workspace>/assets/generated/.",
    "  shilp broll plan <workspace> [--json]",
    "      Show declarative B-roll placements from broll.json.",
    "  shilp broll render <workspace> [--from <id>] [--input <video>] [--label <name>] [--no-commit] [--out <file>] [--json]",
    "      Composite all broll.json placements in one FFmpeg pass; commits a version.",
    "",
    "HyperFrames Motion Graphics & Kinetic Captions:",
    "  shilp hf init <workspace> [--name <name>] [--template overlay|pip|blank] [--from <id>] [--width <px>] [--height <px>] [--duration <sec>] [--fps <n>] [--force] [--json]",
    "      Scaffold a HyperFrames composition with projected timings, face anchor, and media links.",
    "  shilp hf sync <workspace> [--name <name>] [--from <id>] [--json]",
    "      Refresh context.json/context.js and media symlinks from the active version.",
    "  shilp hf check <workspace> [--name <name>] [--mode overlay|composition] [--json]",
    "      Run hyperframes lint and headless-browser check before rendering.",
    "  shilp hf preview <workspace> [--name <name>] [--port <n>]",
    "      Launch the live HyperFrames browser studio preview (never commits a version).",
    '  shilp hf render <workspace> [--name <name>] [--mode overlay|composition] [--from <id>] [--label "<name>"] [--no-commit] [--preserve-audio|--composition-audio] [--skip-check] [--out <file>] [--json]',
    "      Render transparent overlay or full composition MP4 and commit a hyperframes version.",
    "",
    "Versioning & Staged Edits:",
    "  shilp versions <workspace> [--json]",
    "      Display the rooted version tree (v0 -> v1 -> ...) with active head marked *.",
    "  shilp versions show <workspace> <id> [--json]",
    "      Show full metadata, lineage, children, video path, and state snapshots for <id>.",
    "  shilp versions checkout <workspace> <id> [--json]",
    "      Switch active head to <id>, update output/current.mp4 symlink, and restore state.",
    '  shilp versions label <workspace> <id> "<label>" [--json]',
    '      Attach or clear ("") a human-readable label on <id>.',
    "  shilp versions delete <workspace> <id> [--json]",
    "      Delete <id> and reparent its direct children to its parent (blocks v0 and active head).",
    "  shilp checkout <workspace> <id> [--json]",
    "      Shorthand alias for `shilp versions checkout <workspace> <id>`.",
    "",
    "Run `shilp help <command>` or `shilp <command> --help` for detailed flags on a single command.",
  ].join("\n");
}

function commandHelp(command?: string): string {
  if (!command) {
    return usage();
  }
  return COMMAND_HELP[command] ?? usage();
}

function splitVideoOrWorkspace(
  target: string,
  workspaceOverride?: string,
): { videoPath?: string; workspaceDir?: string } {
  const abs = path.resolve(target);
  const isDir = existsSync(abs) && statSync(abs).isDirectory();
  if (isDir || target.endsWith(".shilp")) {
    return { workspaceDir: abs };
  }
  return { videoPath: abs, workspaceDir: workspaceOverride };
}

function selfCliEntrypoint(): string {
  return fileURLToPath(import.meta.url);
}

export async function runCli(argv: string[]): Promise<number> {
  const parsed = parseCliArgs(argv);

  if (parsed.command === "help") {
    const topic = parsed.positionals[0];
    if (topic && !COMMAND_HELP[topic]) {
      throw new Error(`Unknown command: ${topic}\n\n${usage()}`);
    }
    process.stdout.write(`${commandHelp(topic)}\n`);
    return 0;
  }

  if (parsed.flags.help || !parsed.command) {
    process.stdout.write(`${commandHelp(parsed.command)}\n`);
    return 0;
  }

  switch (parsed.command) {
    case "doctor": {
      const report = await runDoctor({
        searchDirs: [process.cwd()],
        agents: listAgentInfo(),
      });
      if (parsed.flags.json) {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      } else {
        process.stdout.write(`${formatDoctorReport(report)}\n`);
      }
      return report.ok ? 0 : 1;
    }

    case "export": {
      const ws = parsed.positionals[0];
      if (!ws) {
        throw new Error(
          "Usage: shilp export <workspace> [--preset source|reels_tiktok|youtube_shorts|youtube_16_9|linkedin_4_5|square_1_1] [--srt] [--vtt] [--thumb-ms <ms>]",
        );
      }
      const preset = parsed.flags.preset
        ? ExportPlatformPresetSchema.parse(parsed.flags.preset)
        : undefined;
      const quality = parsed.flags.quality
        ? ExportQualitySchema.parse(parsed.flags.quality)
        : undefined;
      const resolvedOut = parsed.flags.out
        ? path.resolve(parsed.flags.out)
        : undefined;
      const res = await exportVideo({
        workspaceDir: ws,
        versionId: parsed.flags.from,
        preset,
        quality,
        fitMode: parsed.flags.fit,
        encoder: parsed.flags.encoder,
        includeSrt: parsed.flags.srt,
        includeVtt: parsed.flags.vtt,
        thumbnailTimeMs: parsed.flags.thumbMs,
        outputPath: resolvedOut,
        allowedOutputPaths: resolvedOut ? [resolvedOut] : undefined,
      });
      if (parsed.flags.json) {
        process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
      } else {
        process.stdout.write(
          [
            `Exported:  ${res.outputPath}`,
            ...(res.exportedCopyPath ? [`Copy:      ${res.exportedCopyPath}`] : []),
            `Preset:    ${res.preset} (${res.width}x${res.height} @ ${res.fps}fps, ${formatMsAsSeconds(res.durationMs)})`,
            `Encoder:   ${res.encoderUsed}${res.hardwareAccelerated ? " (GPU)" : ""}`,
            ...(res.srtPath ? [`SRT:       ${res.srtPath}`] : []),
            ...(res.vttPath ? [`VTT:       ${res.vttPath}`] : []),
            ...(res.thumbnailPath ? [`Thumbnail: ${res.thumbnailPath}`] : []),
          ].join("\n") + "\n",
        );
      }
      return 0;
    }

    case "init": {
      const folder = parsed.positionals[0];
      if (!folder) {
        throw new Error(
          "Usage: shilp init <folder> [clip1.mp4 clip2.mp4 ...] [--json]",
        );
      }
      const extraClips = parsed.positionals.slice(1);
      const res = await initProjectFolder({
        folderPath: folder,
        sourceFiles: extraClips,
        copySources: true,
      });
      if (parsed.flags.json) {
        process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
      } else {
        process.stdout.write(
          [
            `Project:   ${res.workspaceDir}`,
            `Sources:   ${res.sources.clips.length} clip(s) (${path.join(res.workspaceDir, "sources")})`,
            `Status:    ${res.isEmpty ? "empty — drop videos into sources/ or open `shilp studio " + folder + "`" : "ready (v0 initialized)"}`,
          ].join("\n") + "\n",
        );
      }
      return 0;
    }

    case "clips": {
      const sub = parsed.positionals[0];
      const ws = parsed.positionals[1];
      if (!sub || !ws) {
        throw new Error(
          "Usage: shilp clips list|add|assemble <workspace> [...]",
        );
      }
      if (sub === "list") {
        const doc = await scanWorkspaceSources(ws);
        if (parsed.flags.json) {
          process.stdout.write(`${JSON.stringify(doc, null, 2)}\n`);
        } else {
          const lines = [
            `Source clips (${doc.clips.length}):`,
            ...doc.clips.map(
              (c) =>
                `  ${c.id} [${c.role}/${c.kind}] ${c.fileName} — ${formatMsAsSeconds(c.durationMs)}${c.width && c.height ? ` (${c.width}x${c.height})` : ""}`,
            ),
          ];
          process.stdout.write(`${lines.join("\n")}\n`);
        }
        return 0;
      }
      if (sub === "add") {
        const file = parsed.positionals[2];
        if (!file) {
          throw new Error("Usage: shilp clips add <workspace> <file> [--label <name>]");
        }
        const res = await addSourceClip({
          workspaceDir: ws,
          filePath: file,
          copyIntoSources: true,
          label: parsed.flags.label,
        });
        if (parsed.flags.json) {
          process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
        } else {
          process.stdout.write(
            `Added ${res.clip.id}: ${res.clip.fileName} (${formatMsAsSeconds(res.clip.durationMs)})\n`,
          );
        }
        return 0;
      }
      if (sub === "assemble") {
        const clipIds = parsed.positionals.slice(2);
        const res = await assembleClips({
          workspaceDir: ws,
          clipIds: clipIds.length > 0 ? clipIds : undefined,
          quality:
            parsed.flags.quality === "working" || parsed.flags.quality === "source"
              ? parsed.flags.quality
              : undefined,
          width: parsed.flags.width,
          height: parsed.flags.height,
          fps: parsed.flags.fps,
          label: parsed.flags.label,
        });
        if (parsed.flags.json) {
          process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
        } else {
          process.stdout.write(
            [
              `Assembled: ${res.clipIds.join(" + ")} -> ${res.versionId}`,
              `Output:    ${res.outputPath}`,
              `Video:     ${res.width}x${res.height} @ ${res.fps}fps (${formatMsAsSeconds(res.durationMs)})`,
            ].join("\n") + "\n",
          );
        }
        return 0;
      }
      throw new Error(
        `Unknown clips subcommand \`${sub}\`. Expected list, add, or assemble.`,
      );
    }

    case "audio": {
      const ws = parsed.positionals[0];
      if (!ws) {
        throw new Error(
          "Usage: shilp audio <workspace> [--preset isolate_voice|clean_voice|podcast_studio|light_cleanup] [--music <file>]",
        );
      }
      const resolvedOut = parsed.flags.out
        ? path.resolve(parsed.flags.out)
        : undefined;
      const audioProvider: AudioEnhanceProvider | undefined = parsed.flags.provider
        ? AudioEnhanceProviderSchema.parse(parsed.flags.provider)
        : undefined;
      const audioPreset: AudioEnhancePreset | undefined = parsed.flags.preset
        ? AudioEnhancePresetSchema.parse(parsed.flags.preset)
        : undefined;
      const res = await enhanceAudio({
        workspaceDir: ws,
        provider: audioProvider,
        preset: audioPreset,
        musicPath: parsed.flags.music,
        musicVolumeDb: parsed.flags.musicDb,
        musicDucking: !parsed.flags.noDuck,
        baseVersionId: parsed.flags.from,
        commit: parsed.flags.noCommit ? false : true,
        label: parsed.flags.label,
        outputPath: resolvedOut,
        allowedOutputPaths: resolvedOut ? [resolvedOut] : undefined,
      });
      if (parsed.flags.json) {
        process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
      } else {
        process.stdout.write(
          [
            ...(res.versionId
              ? [`Version:   ${res.versionId} (parent: ${res.parentId})`]
              : []),
            `Provider:  ${res.providerUsed === "elevenlabs" ? "ElevenLabs Audio Isolation API" : `Local FFmpeg (${res.preset}, RNNoise: ${res.usedRnnoiseModel ?? "off"}, gate: ${res.gateThresholdDb}dB)`}`,
            `Output:    ${res.outputPath}`,
            `Duration:  ${formatMsAsSeconds(res.durationMs)}${res.hasMusic ? " + music bed" : ""}`,
          ].join("\n") + "\n",
        );
      }
      return 0;
    }

    case "agents": {
      const agents = listAgentInfo();
      const defaultAgent = resolveDefaultAgent();
      if (parsed.flags.json) {
        process.stdout.write(
          `${JSON.stringify({ defaultAgent, agents }, null, 2)}\n`,
        );
      } else {
        const installed = agents.filter((a) => a.available);
        const missing = agents.filter((a) => !a.available);
        const fmt = (a: (typeof agents)[number]): string => {
          const aliasText =
            a.aliases.length > 0 ? ` (aliases: ${a.aliases.join(", ")})` : "";
          const status = a.available
            ? `ready -> ${a.resolvedPath ?? a.binary}`
            : `not on PATH (${a.binaries.join(" | ")})`;
          return `  ${a.name.padEnd(13)} [${a.transport.padEnd(3)}] ${a.displayName.padEnd(20)} ${status}${aliasText}`;
        };
        const lines = [
          `Installed coding agents (${installed.length}/${agents.length}):`,
          ...(installed.length > 0
            ? installed.map(fmt)
            : ["  (none detected on PATH)"]),
          "",
          `Other supported agents (${missing.length}):`,
          ...missing.map(fmt),
          "",
          'Custom ACP agents: pass --agent "acp:<command> [args...]" to drive any other ACP-compliant CLI.',
        ];
        process.stdout.write(`${lines.join("\n")}\n`);
      }
      return 0;
    }

    case "studio": {
      const target = parsed.positionals[0];
      const chosenAgent = parsed.flags.agentExplicit
        ? parsed.flags.agent
        : resolveDefaultAgent();
      const adapter = getAgentAdapter(chosenAgent);
      const running = await startShilpStudioServer({
        ...(target ? { targetPath: target } : {}),
        workspaceDir: parsed.flags.workspace,
        port: parsed.flags.port,
        openBrowser: !parsed.flags.noOpen,
        defaultAgent: adapter.name,
        defaultModel: parsed.flags.model,
        mcpServerCommand: process.execPath,
        mcpServerArgs: [selfCliEntrypoint(), "mcp"],
      });

      process.stdout.write(
        [
          `Studio:    ${running.url}`,
          `Workspace: ${running.workspaceDir ?? "Project Launcher"}`,
          "Press Ctrl+C to stop.",
        ].join("\n") + "\n",
      );

      await new Promise<void>((resolve) => {
        const shutdown = () => {
          process.off("SIGINT", shutdown);
          process.off("SIGTERM", shutdown);
          void running.close().finally(resolve);
        };
        process.on("SIGINT", shutdown);
        process.on("SIGTERM", shutdown);
      });
      return 0;
    }

    case "mcp": {
      await startStdioMcpServer({
        defaultWorkspaceDir: parsed.flags.workspace,
        allowedOutputPaths: parsed.flags.allowOutputs,
        baseVersionId: parsed.flags.from,
        defaultLabel: parsed.flags.label,
        defaultCommit: parsed.flags.noCommit ? false : undefined,
        defaultPrompt: parsed.flags.prompt,
      });
      return 0;
    }

    case "analyze": {
      const videoPath = parsed.positionals[0];
      if (!videoPath) {
        throw new Error("Usage: shilp analyze <video> [--workspace <dir>]");
      }
      const result = await analyzeVideo({
        videoPath,
        workspaceDir: parsed.flags.workspace,
        force: parsed.flags.force,
      });

      const summary = {
        workspaceDir: result.workspaceDir,
        reusedExistingTranscript: result.reusedExistingTranscript,
        durationMs: result.manifest.metadata.durationMs,
        wordCount: result.transcript.words.length,
        fillerCount: result.transcript.words.filter((w) => w.isFiller).length,
        breathCount: result.transcript.gaps.filter((g) => g.kind === "breath")
          .length,
        longPauseCount: result.transcript.gaps.filter(
          (g) => g.kind === "silence",
        ).length,
      };

      if (parsed.flags.json) {
        process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
      } else {
        process.stdout.write(
          [
            `Workspace: ${summary.workspaceDir}`,
            `Duration:  ${formatMsAsSeconds(summary.durationMs)}`,
            `Words:     ${summary.wordCount} (${summary.fillerCount} fillers)`,
            `Gaps:      ${summary.breathCount} breaths, ${summary.longPauseCount} long pauses`,
          ].join("\n") + "\n",
        );
      }
      return 0;
    }

    case "transcript": {
      const workspaceDir = parsed.positionals[0];
      if (!workspaceDir) {
        throw new Error("Usage: shilp transcript <workspace> [--json]");
      }
      const [aligned, edl] = await Promise.all([
        getVersionAlignedTranscript(workspaceDir, parsed.flags.from),
        readEdl(workspaceDir).catch(() => undefined),
      ]);

      if (parsed.flags.json) {
        process.stdout.write(
          `${JSON.stringify(
            {
              versionId: aligned.versionId,
              transcriptAligned: aligned.transcriptAligned,
              isProjected: aligned.isProjected,
              transcript: aligned.transcript,
              ...(edl ? { edl } : {}),
            },
            null,
            2,
          )}\n`,
        );
      } else {
        const prefix = aligned.isProjected
          ? `[Version ${aligned.versionId} projected timeline]\n`
          : !aligned.transcriptAligned
            ? `[WARNING: Version ${aligned.versionId} transcript unaligned]\n`
            : "";
        process.stdout.write(
          `${prefix}${formatCompactTranscript(aligned.transcript, aligned.isProjected ? undefined : edl)}\n`,
        );
      }
      return 0;
    }

    case "render": {
      const workspaceDir = parsed.positionals[0];
      if (!workspaceDir) {
        throw new Error(
          "Usage: shilp render <workspace> [--from <id>] [--label <name>] [--no-commit] [--out <file>] [--no-normalize]",
        );
      }
      const resolvedOut = parsed.flags.out
        ? path.resolve(parsed.flags.out)
        : undefined;
      const renderQuality =
        parsed.flags.quality === undefined
          ? undefined
          : parsed.flags.quality === "working" || parsed.flags.quality === "source"
            ? parsed.flags.quality
            : (() => {
                throw new Error(
                  `Invalid --quality value \`${parsed.flags.quality}\`. Expected working or source.`,
                );
              })();
      const result = await renderRoughCut({
        workspaceDir,
        outputPath: resolvedOut,
        allowedOutputPaths: resolvedOut ? [resolvedOut] : undefined,
        quality: renderQuality,
        baseVersionId: parsed.flags.from,
        commit: parsed.flags.noCommit ? false : true,
        label: parsed.flags.label,
        useBaseEdlSnapshot: Boolean(parsed.flags.from),
        renderOptionsOverride: parsed.flags.noNormalize
          ? { normalizeAudio: false }
          : undefined,
      });

      if (parsed.flags.json) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        process.stdout.write(
          [
            ...(result.versionId
              ? [`Version:   ${result.versionId} (parent: ${result.parentId})`]
              : []),
            `Rendered:  ${result.outputPath}`,
            ...(result.currentOutputPath
              ? [`Current:   ${result.currentOutputPath}`]
              : []),
            ...(result.exportedOutputPath
              ? [`Exported:  ${result.exportedOutputPath}`]
              : []),
            `Duration:  ${formatMsAsSeconds(result.sourceDurationMs)} -> ${formatMsAsSeconds(result.outputDurationMs)} (saved ${formatMsAsSeconds(result.savedMs)}, ${result.savedPercent}%)`,
            `Segments:  ${result.segmentCount} (${result.cutCount} cuts)`,
          ].join("\n") + "\n",
        );
      }
      return 0;
    }

    case "faces": {
      const target = parsed.positionals[0];
      if (!target) {
        throw new Error(
          "Usage: shilp faces <video-or-workspace> [--workspace <dir>] [--from <id>] [--fps <n>] [--force] [--json]",
        );
      }
      const { videoPath, workspaceDir } = splitVideoOrWorkspace(
        target,
        parsed.flags.workspace,
      );
      const result = await trackFaces({
        videoPath,
        workspaceDir,
        baseVersionId: parsed.flags.from,
        sampleFps: parsed.flags.fps,
        force: parsed.flags.force,
      });

      const payload = {
        workspaceDir: result.workspaceDir,
        videoPath: result.videoPath,
        facesJsonPath: result.facesJsonPath,
        reusedExisting: result.reusedExisting,
        model: result.faceTrack.model,
        sourceWidth: result.faceTrack.sourceWidth,
        sourceHeight: result.faceTrack.sourceHeight,
        durationMs: result.faceTrack.durationMs,
        sampleFps: result.faceTrack.sampleFps,
        frameCount: result.faceTrack.frames.length,
        primaryTrackId: result.faceTrack.primaryTrackId,
        recommendedMode: result.recommendedMode,
        tracks: result.faceTrack.tracks,
      };

      if (parsed.flags.json) {
        process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
      } else {
        const primary = payload.tracks.find(
          (t) => t.trackId === payload.primaryTrackId,
        );
        process.stdout.write(
          [
            `Workspace:   ${payload.workspaceDir}`,
            `Faces JSON:  ${payload.facesJsonPath}${payload.reusedExisting ? " (cached)" : ""}`,
            `Sampled:     ${payload.frameCount} frames @ ${payload.sampleFps} fps (${payload.sourceWidth}x${payload.sourceHeight})`,
            `Tracks:      ${payload.tracks.length} (primary: ${payload.primaryTrackId ?? "none"})`,
            ...(primary
              ? [
                  `Travel:      x=${(primary.travelX * 100).toFixed(1)}%, y=${(primary.travelY * 100).toFixed(1)}% -> recommended mode: ${payload.recommendedMode}`,
                ]
              : []),
          ].join("\n") + "\n",
        );
      }
      return 0;
    }

    case "reframe": {
      const target = parsed.positionals[0];
      if (!target) {
        throw new Error(
          "Usage: shilp reframe <video-or-workspace> [--aspect source|<w:h>] [--mode auto|static|smooth_follow] [--zoom <factor>] [--out <file>]",
        );
      }
      const { videoPath, workspaceDir } = splitVideoOrWorkspace(
        target,
        parsed.flags.workspace,
      );
      const resolvedOut = parsed.flags.out
        ? path.resolve(parsed.flags.out)
        : undefined;
      const allowedOutputPaths = resolvedOut ? [resolvedOut] : undefined;
      const result = await reframeVideo({
        videoPath,
        workspaceDir,
        baseVersionId: parsed.flags.from,
        commit: parsed.flags.noCommit ? false : true,
        label: parsed.flags.label,
        aspect: parsed.flags.aspect,
        mode: parsed.flags.mode,
        zoom: parsed.flags.zoom,
        eyeLineRatio: parsed.flags.eyeLine,
        trackId: parsed.flags.track,
        outputWidth: parsed.flags.width,
        outputHeight: parsed.flags.height,
        sampleFps: parsed.flags.fps,
        forceTrack: parsed.flags.force,
        outputPath: resolvedOut,
        allowedOutputPaths,
      });

      const payload = {
        workspaceDir: result.workspaceDir,
        inputVideoPath: result.inputVideoPath,
        outputPath: result.outputPath,
        durationMs: result.durationMs,
        width: result.width,
        height: result.height,
        aspect: result.plan.aspect,
        resolvedMode: result.plan.resolvedMode,
        zoom: result.plan.zoom,
        eyeLineRatio: result.plan.eyeLineRatio,
        trackId: result.plan.trackId,
        cropWidth: result.plan.cropWidth,
        cropHeight: result.plan.cropHeight,
        keyframeCount: result.plan.keyframes.length,
        ...(result.warning ? { warning: result.warning } : {}),
        ...(result.versionId ? { versionId: result.versionId } : {}),
        ...(result.parentId ? { parentId: result.parentId } : {}),
        ...(result.currentOutputPath
          ? { currentOutputPath: result.currentOutputPath }
          : {}),
        ...(result.exportedOutputPath
          ? { exportedOutputPath: result.exportedOutputPath }
          : {}),
      };

      if (parsed.flags.json) {
        process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
      } else {
        process.stdout.write(
          [
            ...(payload.versionId
              ? [`Version:     ${payload.versionId} (parent: ${payload.parentId})`]
              : []),
            `Reframed:    ${payload.outputPath}`,
            ...(payload.currentOutputPath
              ? [`Current:     ${payload.currentOutputPath}`]
              : []),
            ...(payload.exportedOutputPath
              ? [`Exported:    ${payload.exportedOutputPath}`]
              : []),
            `Dimensions:  ${payload.width}x${payload.height} (aspect: ${payload.aspect}, crop: ${payload.cropWidth}x${payload.cropHeight})`,
            `Framing:     mode=${payload.resolvedMode}, zoom=${payload.zoom}x, track=${payload.trackId ?? "none"}, keyframes=${payload.keyframeCount}`,
            ...(payload.warning ? [`Warning:     ${payload.warning}`] : []),
          ].join("\n") + "\n",
        );
      }
      return 0;
    }

    case "contact-sheet": {
      const target = parsed.positionals[0];
      if (!target) {
        throw new Error(
          "Usage: shilp contact-sheet <video-or-workspace> [--from <id>] [--cols <n>] [--rows <n>] [--safe-zones] [--overlays] [--out <file>]",
        );
      }
      const { videoPath, workspaceDir } = splitVideoOrWorkspace(
        target,
        parsed.flags.workspace,
      );
      const resolvedOut = parsed.flags.out
        ? path.resolve(parsed.flags.out)
        : undefined;
      const allowedOutputPaths = resolvedOut ? [resolvedOut] : undefined;
      const result = await renderContactSheet({
        videoPath,
        workspaceDir,
        baseVersionId: parsed.flags.from,
        cols: parsed.flags.cols,
        rows: parsed.flags.rows,
        aspect: parsed.flags.aspect,
        mode: parsed.flags.mode,
        zoom: parsed.flags.zoom,
        eyeLineRatio: parsed.flags.eyeLine,
        trackId: parsed.flags.track,
        drawFaceBoxes: parsed.flags.overlays,
        drawSafeZones: parsed.flags.safeZones,
        outputPath: resolvedOut,
        allowedOutputPaths,
      });

      if (parsed.flags.json) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        process.stdout.write(
          [
            `Contact sheet: ${result.outputPath}`,
            `Grid:          ${result.cols}x${result.rows} (${result.frameCount} frames)`,
            `Overlays:      faces=${result.drewFaceBoxes}, crop=${result.drewCropBoxes}, safeZones=${result.drewSafeZones}`,
          ].join("\n") + "\n",
        );
      }
      return 0;
    }

    case "broll": {
      const sub = parsed.positionals[0];
      const rest = parsed.positionals.slice(1);
      switch (sub) {
        case "search": {
          const query = rest.join(" ").trim();
          if (!query) {
            throw new Error(
              'Usage: shilp broll search "<query>" [--workspace <dir>] [--aspect source|<w:h>] [--layout cutaway|card|split] [--provider auto|pixabay|pexels] [--kind video|image] [--limit <n>]',
            );
          }
          const result = await searchStockBroll({
            query,
            provider: parsed.flags.provider as StockProviderChoice | undefined,
            kind: parsed.flags.kind,
            workspaceDir: parsed.flags.workspace,
            aspect: parsed.flags.aspect,
            layout: parsed.flags.layout,
            orientation: parsed.flags.orientation,
            limit: parsed.flags.limit,
          });
          if (parsed.flags.json) {
            process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
          } else {
            process.stdout.write(
              `Provider: ${result.provider} (${result.kind}, ${result.results.length} results)\n` +
                result.results
                  .map(
                    (r, idx) =>
                      `  ${idx + 1}. [${r.id}] ${r.width}x${r.height}${r.durationSec ? ` ${r.durationSec}s` : ""} — ${r.downloadUrl}`,
                  )
                  .join("\n") +
                "\n",
            );
          }
          return 0;
        }
        case "download": {
          const url = rest[0];
          const ws = parsed.flags.workspace;
          if (!url || !ws) {
            throw new Error(
              "Usage: shilp broll download <url> --workspace <dir> [--name <filename>]",
            );
          }
          const result = await downloadStockBroll({
            workspaceDir: ws,
            url,
            fileName: parsed.flags.name,
          });
          if (parsed.flags.json) {
            process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
          } else {
            process.stdout.write(
              `Downloaded: ${result.filePath} (${result.assetKind}, ${result.width}x${result.height}${result.durationMs ? `, ${formatMsAsSeconds(result.durationMs)}` : ""})\n`,
            );
          }
          return 0;
        }
        case "capture-web": {
          const url = rest[0];
          const ws = parsed.flags.workspace;
          if (!url || !ws) {
            throw new Error(
              "Usage: shilp broll capture-web <url> --workspace <dir> [--mode video|image] [--duration <sec>] [--scroll-px <px> | --actions <json>]",
            );
          }
          const result = await captureWebBroll({
            workspaceDir: ws,
            url,
            mode: parsed.flags.captureMode ?? "video",
            durationSec: parsed.flags.duration,
            scrollPx: parsed.flags.scrollPx,
            actions: parsed.flags.actions
              ? WebCaptureActionsSchema.parse(JSON.parse(parsed.flags.actions))
              : undefined,
            width: parsed.flags.width,
            height: parsed.flags.height,
            fileName: parsed.flags.name,
          });
          if (parsed.flags.json) {
            process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
          } else {
            process.stdout.write(
              `Captured (${result.mode}): ${result.filePath} (${result.width}x${result.height}${result.durationMs ? `, ${formatMsAsSeconds(result.durationMs)}` : ""})\n`,
            );
          }
          return 0;
        }
        case "render-html": {
          const inputFile = rest[0];
          const ws = parsed.flags.workspace;
          if (!inputFile || !ws) {
            throw new Error(
              "Usage: shilp broll render-html <file> --workspace <dir> [--mode image|video] [--name <filename>]",
            );
          }
          const mode = parsed.flags.captureMode ?? "image";
          const defaultName =
            parsed.flags.name ??
            `${path.basename(inputFile, path.extname(inputFile))}.${mode === "video" ? "mp4" : "png"}`;
          const result = await renderHtmlAsset({
            workspaceDir: ws,
            inputFile,
            fileName: defaultName,
            mode,
            durationSec: parsed.flags.duration,
            width: parsed.flags.width,
            height: parsed.flags.height,
            transparent: parsed.flags.transparent,
          });
          if (parsed.flags.json) {
            process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
          } else {
            process.stdout.write(
              `Rendered (${result.mode}): ${result.filePath} (${result.width}x${result.height}${result.durationMs ? `, ${formatMsAsSeconds(result.durationMs)}` : ""})\n`,
            );
          }
          return 0;
        }
        case "plan": {
          const ws = rest[0] ?? parsed.flags.workspace;
          if (!ws) {
            throw new Error("Usage: shilp broll plan <workspace> [--json]");
          }
          const plan = await getBrollPlan(ws);
          if (parsed.flags.json) {
            process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
          } else {
            process.stdout.write(
              `B-roll plan (rev ${plan.revision}, ${plan.placements.length} placements):\n` +
                plan.placements
                  .map(
                    (p) =>
                      `  ${p.id}: ${formatMsAsSeconds(p.startMs)}-${formatMsAsSeconds(p.endMs)} [${p.layout}/${p.assetKind}] ${p.assetPath}`,
                  )
                  .join("\n") +
                "\n",
            );
          }
          return 0;
        }
        case "render": {
          const ws = rest[0] ?? parsed.flags.workspace;
          if (!ws) {
            throw new Error(
              "Usage: shilp broll render <workspace> [--from <id>] [--input <video>] [--label <name>] [--no-commit] [--out <file>]",
            );
          }
          const resolvedOut = parsed.flags.out
            ? path.resolve(parsed.flags.out)
            : undefined;
          const result = await renderBroll({
            workspaceDir: ws,
            inputVideoPath: parsed.flags.input
              ? path.resolve(parsed.flags.input)
              : undefined,
            baseVersionId: parsed.flags.from,
            commit: parsed.flags.noCommit ? false : true,
            label: parsed.flags.label,
            outputPath: resolvedOut,
            allowedOutputPaths: resolvedOut ? [resolvedOut] : undefined,
          });
          if (parsed.flags.json) {
            process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
          } else {
            process.stdout.write(
              [
                ...(result.versionId
                  ? [`Version:    ${result.versionId} (parent: ${result.parentId})`]
                  : []),
                `Rendered:   ${result.outputPath}`,
                ...(result.currentOutputPath
                  ? [`Current:    ${result.currentOutputPath}`]
                  : []),
                ...(result.exportedOutputPath
                  ? [`Exported:   ${result.exportedOutputPath}`]
                  : []),
                `Dimensions: ${result.width}x${result.height}`,
                `Duration:   ${formatMsAsSeconds(result.durationMs)} (${result.clipCount} B-roll clips)`,
              ].join("\n") + "\n",
            );
          }
          return 0;
        }
        default:
          throw new Error(
            "Unknown broll subcommand. Expected: search, download, capture-web, render-html, plan, or render.",
          );
      }
    }

    case "hf": {
      const sub = parsed.positionals[0];
      const rest = parsed.positionals.slice(1);
      const ws = rest[0] ?? parsed.flags.workspace;

      switch (sub) {
        case "init": {
          if (!ws) {
            throw new Error(
              "Usage: shilp hf init <workspace> [--name <name>] [--template overlay|pip|blank] [--from <id>] [--force] [--json]",
            );
          }
          const result = await initHyperframesComposition({
            workspaceDir: ws,
            name: parsed.flags.name,
            template: parsed.flags.template,
            baseVersionId: parsed.flags.from,
            width: parsed.flags.width,
            height: parsed.flags.height,
            durationSec: parsed.flags.duration,
            fps: parsed.flags.fps,
            force: parsed.flags.force,
          });
          if (parsed.flags.json) {
            process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
          } else {
            process.stdout.write(
              [
                `Composition: ${result.compositionName} (${result.template})`,
                `Directory:   ${result.compositionDir}`,
                `Base:        ${result.baseVersionId} (${result.context.width}x${result.context.height} @ ${result.context.fps}fps, ${formatMsAsSeconds(result.context.durationMs)})`,
                `Timings:     ${result.context.words.length} words (aligned=${result.context.transcriptAligned}), face=${result.context.face ? result.context.face.trackId : "none"}, assets=${result.context.assets.length}`,
              ].join("\n") + "\n",
            );
          }
          return 0;
        }
        case "sync": {
          if (!ws) {
            throw new Error(
              "Usage: shilp hf sync <workspace> [--name <name>] [--from <id>] [--json]",
            );
          }
          const result = await syncHyperframesContext({
            workspaceDir: ws,
            name: parsed.flags.name,
            baseVersionId: parsed.flags.from,
          });
          if (parsed.flags.json) {
            process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
          } else {
            process.stdout.write(
              `Synced ${result.compositionName} context from ${result.baseVersionId} (${result.context.words.length} words, ${result.context.assets.length} assets)\n`,
            );
          }
          return 0;
        }
        case "check": {
          if (!ws) {
            throw new Error(
              "Usage: shilp hf check <workspace> [--name <name>] [--mode overlay|composition] [--json]",
            );
          }
          const result = await checkHyperframesComposition({
            workspaceDir: ws,
            name: parsed.flags.name,
            mode: parsed.flags.hfMode,
          });
          if (parsed.flags.json) {
            process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
          } else {
            const lines = [
              `Composition: ${result.compositionName} (${result.ok ? "PASS" : "FAIL"})`,
              `Lint:        ${result.lint.errorCount} errors, ${result.lint.warningCount} warnings`,
              `Check:       ${result.check.errorCount} errors, ${result.check.warningCount} warnings`,
            ];
            const detailFindings = [
              ...result.lint.findings,
              ...result.check.findings,
            ].slice(0, 8);
            for (const f of detailFindings) {
              if (f && typeof f === "object") {
                const rec = f as Record<string, unknown>;
                const sev = String(rec.severity ?? "issue").toUpperCase();
                const code = rec.code ? `${String(rec.code)}: ` : "";
                const msg = String(rec.message ?? JSON.stringify(rec));
                lines.push(`  [${sev}] ${code}${msg}`);
              } else {
                lines.push(`  - ${String(f)}`);
              }
            }
            process.stdout.write(lines.join("\n") + "\n");
          }
          return result.ok ? 0 : 1;
        }
        case "preview": {
          if (!ws) {
            throw new Error(
              "Usage: shilp hf preview <workspace> [--name <name>] [--port <n>]",
            );
          }
          await previewHyperframesComposition({
            workspaceDir: ws,
            name: parsed.flags.name,
            port: parsed.flags.port,
          });
          return 0;
        }
        case "render": {
          if (!ws) {
            throw new Error(
              'Usage: shilp hf render <workspace> [--name <name>] [--mode overlay|composition] [--from <id>] [--label "<name>"] [--no-commit] [--out <file>] [--json]',
            );
          }
          const resolvedOut = parsed.flags.out
            ? path.resolve(parsed.flags.out)
            : undefined;
          let hfQuality: "source" | "working" | undefined;
          if (parsed.flags.quality !== undefined) {
            if (
              parsed.flags.quality !== "source" &&
              parsed.flags.quality !== "working"
            ) {
              throw new Error(
                `Invalid --quality "${parsed.flags.quality}" for hf render. Expected "source" or "working".`,
              );
            }
            hfQuality = parsed.flags.quality;
          }
          const result = await renderHyperframesComposition({
            workspaceDir: ws,
            name: parsed.flags.name,
            mode: parsed.flags.hfMode,
            quality: hfQuality,
            baseVersionId: parsed.flags.from,
            outputPath: resolvedOut,
            allowedOutputPaths: resolvedOut ? [resolvedOut] : undefined,
            preserveBaseAudio: parsed.flags.preserveAudio,
            skipCheck: parsed.flags.skipCheck,
            commit: parsed.flags.noCommit ? false : true,
            label: parsed.flags.label,
          });
          if (parsed.flags.json) {
            process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
          } else {
            process.stdout.write(
              [
                ...(result.versionId
                  ? [`Version:     ${result.versionId} (parent: ${result.parentId})`]
                  : []),
                `Mode:        ${result.mode} (composition: ${result.compositionName})`,
                `Rendered:    ${result.outputPath}`,
                ...(result.currentOutputPath
                  ? [`Current:     ${result.currentOutputPath}`]
                  : []),
                ...(result.exportedOutputPath
                  ? [`Exported:    ${result.exportedOutputPath}`]
                  : []),
                `Dimensions:  ${result.width}x${result.height}`,
                `Duration:    ${formatMsAsSeconds(result.durationMs)} (baseAudioPreserved=${result.preservedBaseAudio})`,
              ].join("\n") + "\n",
            );
          }
          return 0;
        }
        default:
          throw new Error(
            "Unknown hf subcommand. Expected: init, sync, check, preview, or render.",
          );
      }
    }

    case "checkout": {
      const workspaceDir = parsed.positionals[0];
      const versionId = parsed.positionals[1];
      if (!workspaceDir || !versionId) {
        throw new Error("Usage: shilp checkout <workspace> <id> [--json]");
      }
      const res = await checkoutVersion(workspaceDir, versionId);
      if (parsed.flags.json) {
        process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
      } else {
        process.stdout.write(
          [
            `Checked out: ${res.node.id} [${res.node.kind}]${res.node.label ? ` "${res.node.label}"` : ""}`,
            `Video:       ${res.videoPath}`,
            `Current:     ${res.currentOutputPath}`,
            `Restored:    ${res.restoredStateFiles.length > 0 ? res.restoredStateFiles.join(", ") : "none"}`,
          ].join("\n") + "\n",
        );
      }
      return 0;
    }

    case "versions": {
      const first = parsed.positionals[0];
      if (!first) {
        throw new Error(
          'Usage: shilp versions <workspace> | shilp versions show|checkout|label|delete <workspace> <id> [...] [--json]',
        );
      }

      if (first === "show") {
        const ws = parsed.positionals[1];
        const id = parsed.positionals[2];
        if (!ws || !id) {
          throw new Error("Usage: shilp versions show <workspace> <id> [--json]");
        }
        const details = await getVersionDetails(ws, id);
        if (parsed.flags.json) {
          process.stdout.write(`${JSON.stringify(details, null, 2)}\n`);
        } else {
          process.stdout.write(
            [
              `Version:    ${details.node.id}${details.isHead ? " (active head)" : ""}`,
              `Kind:       ${details.node.kind}`,
              `Parent:     ${details.node.parentId ?? "none"}`,
              `Lineage:    ${details.lineage.join(" -> ")}`,
              `Children:   ${details.childIds.length > 0 ? details.childIds.join(", ") : "none"}`,
              ...(details.node.label ? [`Label:      ${details.node.label}`] : []),
              ...(details.node.reason ? [`Reason:     ${details.node.reason}`] : []),
              ...(details.node.prompt ? [`Prompt:     ${details.node.prompt}`] : []),
              `Video:      ${details.videoPath}`,
              `Metadata:   ${formatMsAsSeconds(details.node.metadata.durationMs)}, ${details.node.metadata.width}x${details.node.metadata.height} @ ${details.node.metadata.fps}fps`,
              `Transcript: ${details.node.transcriptAligned ? "aligned" : "unaligned"}`,
              `State:      ${details.node.stateFiles.length > 0 ? details.node.stateFiles.join(", ") : "none"}`,
            ].join("\n") + "\n",
          );
        }
        return 0;
      }

      if (first === "checkout") {
        const ws = parsed.positionals[1];
        const id = parsed.positionals[2];
        if (!ws || !id) {
          throw new Error(
            "Usage: shilp versions checkout <workspace> <id> [--json]",
          );
        }
        const res = await checkoutVersion(ws, id);
        if (parsed.flags.json) {
          process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
        } else {
          process.stdout.write(
            [
              `Checked out: ${res.node.id} [${res.node.kind}]${res.node.label ? ` "${res.node.label}"` : ""}`,
              `Video:       ${res.videoPath}`,
              `Current:     ${res.currentOutputPath}`,
              `Restored:    ${res.restoredStateFiles.length > 0 ? res.restoredStateFiles.join(", ") : "none"}`,
            ].join("\n") + "\n",
          );
        }
        return 0;
      }

      if (first === "label") {
        const ws = parsed.positionals[1];
        const id = parsed.positionals[2];
        const labelText = parsed.positionals.slice(3).join(" ");
        if (!ws || !id || parsed.positionals.length < 4) {
          throw new Error(
            'Usage: shilp versions label <workspace> <id> "<label>" [--json]',
          );
        }
        const res = await labelVersion(ws, id, labelText);
        if (parsed.flags.json) {
          process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
        } else {
          process.stdout.write(
            res.node.label
              ? `Labeled ${res.node.id}: "${res.node.label}"\n`
              : `Cleared label on ${res.node.id}\n`,
          );
        }
        return 0;
      }

      if (first === "delete") {
        const ws = parsed.positionals[1];
        const id = parsed.positionals[2];
        if (!ws || !id) {
          throw new Error("Usage: shilp versions delete <workspace> <id> [--json]");
        }
        const res = await deleteVersion(ws, id);
        if (parsed.flags.json) {
          process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
        } else {
          process.stdout.write(
            [
              `Deleted:    ${res.deleted.id}`,
              ...(res.reparentedChildIds.length > 0
                ? [
                    `Reparented: ${res.reparentedChildIds.join(", ")} -> ${res.newParentId}`,
                  ]
                : []),
            ].join("\n") + "\n",
          );
        }
        return 0;
      }

      const ws = first === "list" ? parsed.positionals[1] : first;
      if (!ws) {
        throw new Error("Usage: shilp versions <workspace> [--json]");
      }
      const { workspaceDir, tree } = await ensureVersionTree(ws);
      const payload = {
        workspaceDir,
        headId: tree.headId,
        nextId: tree.nextId,
        nodes: tree.nodes,
        tree: buildVersionTreeHierarchy(tree),
      };
      if (parsed.flags.json) {
        process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
      } else {
        process.stdout.write(`${formatVersionTree(tree)}\n`);
      }
      return 0;
    }

    case "edit": {
      const target = parsed.positionals[0];
      const prompt = parsed.positionals.slice(1).join(" ").trim();
      if (!target || !prompt) {
        throw new Error(
          'Usage: shilp edit <video-or-workspace> "<prompt>" [--from <id>] [--label <name>] [--no-commit] [--agent <name|acp:cmd>]',
        );
      }

      // Fail fast if requested agent binary is missing before any media work.
      const chosenAgent = parsed.flags.agentExplicit
        ? parsed.flags.agent
        : resolveDefaultAgent();
      const adapter = assertAgentAvailable(chosenAgent);

      const split = splitVideoOrWorkspace(target, parsed.flags.workspace);
      let wsDir: string;
      let hasProjectBefore = false;
      let videoPathForPrompt = "";
      let hasTranscript = false;
      let hasFaces = false;

      if (split.videoPath) {
        const ws = await ensureProjectWorkspace({
          videoPath: split.videoPath,
          workspaceDir: split.workspaceDir,
        });
        wsDir = ws.workspaceDir;
        hasProjectBefore = true;
        videoPathForPrompt = ws.manifest.sourcePath;
        hasTranscript = ws.hasTranscript;
        hasFaces = ws.hasFaces;
      } else {
        const init = await initProjectFolder({
          folderPath: split.workspaceDir!,
        });
        wsDir = init.workspaceDir;
        if (init.manifest) {
          const ws = await ensureProjectWorkspace({
            videoPath: init.manifest.sourcePath,
            workspaceDir: wsDir,
          });
          hasProjectBefore = true;
          videoPathForPrompt = ws.manifest.sourcePath;
          hasTranscript = ws.hasTranscript;
          hasFaces = ws.hasFaces;
        }
      }

      const paths = workspacePaths(wsDir);
      const sources = await scanWorkspaceSources(wsDir);
      const base = hasProjectBefore
        ? await resolveBaseVersion(wsDir, parsed.flags.from)
        : null;
      const beforeHeadId = base?.tree.headId;
      const beforeNextId = base?.tree.nextId ?? 0;
      const workingBackup = hasProjectBefore
        ? await backupWorkingState(wsDir)
        : null;
      const branchedFromOtherNode =
        Boolean(base) &&
        Boolean(parsed.flags.from) &&
        parsed.flags.from !== beforeHeadId;

      if (base && branchedFromOtherNode) {
        await restoreDeclarativeStateForVersion(wsDir, base.node.id);
      }

      const resolvedOut = parsed.flags.out
        ? await assertSafeWorkspaceOutputPath({
            workspaceDir: wsDir,
            outputPath: path.resolve(parsed.flags.out),
            inputPaths: [
              ...(videoPathForPrompt ? [videoPathForPrompt] : []),
              ...(base ? [base.videoPath] : []),
            ],
            allowedOutputPaths: [path.resolve(parsed.flags.out)],
          })
        : undefined;

      if (parsed.flags.noNormalize && hasTranscript && existsSync(paths.edlJson)) {
        const [edl, transcript] = await Promise.all([
          readEdl(wsDir),
          readTranscript(wsDir),
        ]);
        const updated = applyEdlOps(
          edl,
          transcript,
          [
            {
              type: "set_render_options",
              options: { normalizeAudio: false },
              reason: "CLI --no-normalize flag",
            },
          ],
          "CLI --no-normalize flag",
        );
        await writeEdl(wsDir, updated, true);
      }

      const mcpServerArgs = [
        selfCliEntrypoint(),
        "mcp",
        "--workspace",
        wsDir,
        "--prompt",
        prompt,
      ];
      if (base && parsed.flags.from) {
        mcpServerArgs.push("--from", base.node.id);
      }
      if (parsed.flags.label) {
        mcpServerArgs.push("--label", parsed.flags.label);
      }
      if (parsed.flags.noCommit) {
        mcpServerArgs.push("--no-commit");
      }
      if (resolvedOut) {
        mcpServerArgs.push("--allow-output", resolvedOut);
      }

      let activeVersionSummary: string | undefined;
      if (base) {
        const baseDetails = await getVersionDetails(wsDir, base.node.id);
        activeVersionSummary = [
          `kind=${base.node.kind}`,
          `lineage=${baseDetails.lineage.join("->")}`,
          `${formatMsAsSeconds(base.node.metadata.durationMs)}`,
          `${base.node.metadata.width}x${base.node.metadata.height}`,
          ...(base.node.label ? [`label="${base.node.label}"`] : []),
        ].join(", ");
      }

      let agentResult;
      try {
        agentResult = await adapter.runEdit({
          workspaceDir: wsDir,
          videoPath: videoPathForPrompt,
          userPrompt: prompt,
          outputPath: resolvedOut,
          hasTranscript,
          hasFaces,
          noNormalize: parsed.flags.noNormalize,
          ...(base ? { activeVersionId: base.node.id } : {}),
          ...(base ? { activeVideoPath: base.videoPath } : {}),
          ...(activeVersionSummary ? { activeVersionSummary } : {}),
          isEmptyProject: !hasProjectBefore,
          sourceClipCount: sources.clips.length,
          noCommit: parsed.flags.noCommit,
          mcpServerCommand: process.execPath,
          mcpServerArgs,
          cwd: wsDir,
          model: parsed.flags.model,
          onTrace: parsed.flags.json
            ? undefined
            : (event) => {
                const time = event.timestamp.slice(11, 19);
                process.stderr.write(
                  `[${time}][${adapter.name}] ${event.summary}\n`,
                );
              },
        });
      } catch (err) {
        if (workingBackup) {
          const afterErrTree = await readVersionTree(wsDir);
          if (!afterErrTree || afterErrTree.nextId === beforeNextId) {
            await restoreWorkingStateBackup(wsDir, workingBackup);
          }
        }
        throw err;
      }

      if (!existsSync(paths.projectJson)) {
        const emptyPayload = {
          agent: adapter.name,
          model: agentResult.model,
          ...(agentResult.threadId ? { threadId: agentResult.threadId } : {}),
          ...(agentResult.usage ? { usage: agentResult.usage } : {}),
          workspaceDir: wsDir,
          committedVersions: [] as string[],
          agentSummary: agentResult.finalMessage,
        };
        if (parsed.flags.json) {
          process.stdout.write(`${JSON.stringify(emptyPayload, null, 2)}\n`);
        } else {
          process.stdout.write(
            [
              `Agent:     ${emptyPayload.agent} (model: ${emptyPayload.model})`,
              `Workspace: ${wsDir} (empty project — no video assembled yet)`,
              "",
              emptyPayload.agentSummary,
            ]
              .join("\n")
              .trim() + "\n",
          );
        }
        return 0;
      }

      const { tree: afterTree } = await ensureVersionTree(wsDir);
      const committedNodes = afterTree.nodes.filter((n) => {
        const num = Number(n.id.replace(/^v/, ""));
        return Number.isFinite(num) && num >= beforeNextId;
      });

      if (committedNodes.length === 0 && branchedFromOtherNode && workingBackup) {
        await restoreWorkingStateBackup(wsDir, workingBackup);
      }

      const latestCommitted =
        committedNodes.length > 0
          ? committedNodes[committedNodes.length - 1]!
          : undefined;
      const latestVideoPath = latestCommitted
        ? resolveVersionVideoPath(wsDir, latestCommitted)
        : undefined;

      if (resolvedOut && latestVideoPath && !existsSync(resolvedOut)) {
        await mkdir(path.dirname(resolvedOut), { recursive: true });
        await copyFile(latestVideoPath, resolvedOut);
      }

      const manifest = await readProjectManifest(wsDir);
      const outputDurationMs = latestCommitted
        ? latestCommitted.metadata.durationMs
        : undefined;
      const savedMs =
        outputDurationMs !== undefined
          ? Math.max(0, manifest.metadata.durationMs - outputDurationMs)
          : undefined;
      const savedPercent =
        savedMs !== undefined && manifest.metadata.durationMs > 0
          ? Math.round((savedMs / manifest.metadata.durationMs) * 1000) / 10
          : undefined;

      const payload = {
        agent: adapter.name,
        model: agentResult.model,
        ...(agentResult.threadId ? { threadId: agentResult.threadId } : {}),
        ...(agentResult.tracePath ? { tracePath: agentResult.tracePath } : {}),
        ...(agentResult.usage ? { usage: agentResult.usage } : {}),
        workspaceDir: wsDir,
        ...(base ? { baseVersionId: base.node.id } : {}),
        headId: afterTree.headId,
        committedVersions: committedNodes.map((n) => n.id),
        ...(latestCommitted ? { versionId: latestCommitted.id } : {}),
        ...(latestVideoPath ? { outputPath: latestVideoPath } : {}),
        ...(resolvedOut && existsSync(resolvedOut)
          ? { exportedOutputPath: resolvedOut }
          : {}),
        currentOutputPath: paths.currentOutputMp4,
        sourceDurationMs: manifest.metadata.durationMs,
        ...(outputDurationMs !== undefined ? { outputDurationMs } : {}),
        ...(savedMs !== undefined ? { savedMs } : {}),
        ...(savedPercent !== undefined ? { savedPercent } : {}),
        agentSummary: agentResult.finalMessage,
      };

      if (parsed.flags.json) {
        process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
      } else {
        const usageLine = payload.usage
          ? `Usage:     in=${payload.usage.inputTokens ?? 0} (cached=${payload.usage.cachedInputTokens ?? 0}), out=${payload.usage.outputTokens ?? 0}, reasoning=${payload.usage.reasoningOutputTokens ?? 0}`
          : undefined;
        process.stdout.write(
          [
            `Agent:     ${payload.agent} (model: ${payload.model})`,
            ...(payload.tracePath ? [`Trace:     ${payload.tracePath}`] : []),
            ...(usageLine ? [usageLine] : []),
            `Workspace: ${payload.workspaceDir}`,
            ...(latestCommitted
              ? [
                  `Version:   ${latestCommitted.id} (parent: ${latestCommitted.parentId})`,
                  `Rendered:  ${latestVideoPath}`,
                  `Current:   ${paths.currentOutputMp4}`,
                  ...(payload.exportedOutputPath
                    ? [`Exported:  ${payload.exportedOutputPath}`]
                    : []),
                  `Duration:  ${formatMsAsSeconds(payload.sourceDurationMs)} -> ${formatMsAsSeconds(outputDurationMs!)} (saved ${formatMsAsSeconds(savedMs!)}, ${savedPercent}%)`,
                ]
              : [
                  `Version:   no new version committed (active head: ${afterTree.headId})`,
                  `Current:   ${paths.currentOutputMp4}`,
                ]),
            "",
            payload.agentSummary,
          ]
            .join("\n")
            .trim() + "\n",
        );
      }
      return 0;
    }

    default:
      throw new Error(`Unknown command: ${parsed.command}\n\n${usage()}`);
  }
}

const isDirectEntry =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(selfCliEntrypoint());

if (isDirectEntry) {
  runCli(process.argv.slice(2))
    .then((code) => {
      if (code !== 0) {
        process.exit(code);
      }
    })
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      process.stderr.write(`Error: ${message}\n`);
      process.exit(1);
    });
}
