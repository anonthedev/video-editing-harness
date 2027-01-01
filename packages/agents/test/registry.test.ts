import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  AcpAgentAdapter,
  AmpAdapter,
  assertAgentAvailable,
  buildAgentEditPrompt,
  buildGooseExtensionCommand,
  ClaudeAdapter,
  CodexAdapter,
  CursorAdapter,
  extractAcpUsage,
  getAgentAdapter,
  GooseAdapter,
  listAgentInfo,
  listSupportedAgents,
  parseAmpJsonLine,
  parseClaudeJsonLine,
  parseCodexJsonLine,
  parseCursorJsonLine,
  parseCustomAcpAgentSpec,
  parseGooseJsonLine,
  resolveDefaultAgent,
  selectAcpPermissionOption,
} from "../src/index.js";

describe("agent adapter registry, tracing, and availability", () => {
  it("resolves codex and claude adapters and builds CLI args", () => {
    const codex = getAgentAdapter("codex");
    const claude = getAgentAdapter("claude");
    expect(codex).toBeInstanceOf(CodexAdapter);
    expect(claude).toBeInstanceOf(ClaudeAdapter);

    const codexArgs = (codex as CodexAdapter).buildArgs(
      {
        workspaceDir: "/tmp/demo.shilp",
        videoPath: "/tmp/demo.mp4",
        userPrompt: "Cut umms",
        mcpServerCommand: "/usr/bin/node",
        mcpServerArgs: ["/app/cli.js", "mcp"],
      },
      "/tmp/demo.shilp/.cache/last.txt",
    );
    expect(codexArgs).toContain("exec");
    expect(codexArgs).toContain("--json");
    expect(codexArgs).toContain("--ignore-user-config");
    expect(codexArgs).toContain("--skip-git-repo-check");
    expect(codexArgs).toContain('mcp_servers.shilp.command="/usr/bin/node"');
    expect(codexArgs).toContain(
      'mcp_servers.shilp.tools.render_rough_cut.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.shilp.tools.run_ffmpeg.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.shilp.tools.run_ffprobe.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.shilp.tools.track_faces.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.shilp.tools.reframe_video.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.shilp.tools.render_contact_sheet.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.shilp.tools.search_stock_broll.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.shilp.tools.render_html_asset.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.shilp.tools.render_broll.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.shilp.tools.list_versions.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.shilp.tools.get_version.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.shilp.tools.init_hyperframes_composition.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.shilp.tools.sync_hyperframes_context.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.shilp.tools.read_hyperframes_file.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.shilp.tools.write_hyperframes_file.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.shilp.tools.check_hyperframes.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.shilp.tools.render_hyperframes.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.shilp.tools.enhance_audio.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.shilp.tools.list_source_clips.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.shilp.tools.add_source_clip.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.shilp.tools.assemble_clips.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.shilp.tools.export_video.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.shilp.tools.export_subtitles.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.shilp.tools.extract_thumbnail.approval_mode="approve"',
    );

    const claudeArgs = (claude as ClaudeAdapter).buildArgs(
      {
        workspaceDir: "/tmp/demo.shilp",
        videoPath: "/tmp/demo.mp4",
        userPrompt: "Cut umms",
        mcpServerCommand: "/usr/bin/node",
        mcpServerArgs: ["/app/cli.js", "mcp"],
      },
      "/tmp/demo.shilp/.cache/claude-mcp.json",
      "Edit video",
    );
    expect(claudeArgs).toContain("--mcp-config");
    expect(claudeArgs).toContain("--allowedTools");
    expect(claudeArgs).toContain("--output-format");
    expect(claudeArgs).toContain("stream-json");
    expect(claudeArgs).toContain("--verbose");
    const allowedIdx = claudeArgs.indexOf("--allowedTools");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__shilp__run_ffmpeg");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__shilp__run_ffprobe");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__shilp__track_faces");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__shilp__reframe_video");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__shilp__render_contact_sheet");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__shilp__search_stock_broll");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__shilp__capture_web_broll");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__shilp__render_html_asset");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__shilp__render_broll");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__shilp__list_versions");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__shilp__get_version");
    expect(claudeArgs[allowedIdx + 1]).toContain(
      "mcp__shilp__init_hyperframes_composition",
    );
    expect(claudeArgs[allowedIdx + 1]).toContain(
      "mcp__shilp__sync_hyperframes_context",
    );
    expect(claudeArgs[allowedIdx + 1]).toContain(
      "mcp__shilp__read_hyperframes_file",
    );
    expect(claudeArgs[allowedIdx + 1]).toContain(
      "mcp__shilp__write_hyperframes_file",
    );
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__shilp__check_hyperframes");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__shilp__render_hyperframes");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__shilp__enhance_audio");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__shilp__list_source_clips");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__shilp__add_source_clip");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__shilp__assemble_clips");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__shilp__export_video");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__shilp__export_subtitles");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__shilp__extract_thumbnail");

    const claudeResumeArgs = (claude as ClaudeAdapter).buildArgs(
      {
        workspaceDir: "/tmp/demo.shilp",
        videoPath: "/tmp/demo.mp4",
        userPrompt: "Make it punchier",
        resumeSessionId: "sess-42",
        mcpServerCommand: "/usr/bin/node",
        mcpServerArgs: ["/app/cli.js", "mcp"],
      },
      "/tmp/demo.shilp/.cache/claude-mcp.json",
      "Make it punchier",
    );
    expect(claudeResumeArgs).toContain("--resume");
    expect(claudeResumeArgs).toContain("sess-42");

    const emptyPrompt = buildAgentEditPrompt({
      workspaceDir: "/tmp/new-proj",
      videoPath: "",
      userPrompt: "Stitch these takes",
      isEmptyProject: true,
      sourceClipCount: 2,
      attachedFiles: [
        { path: "/tmp/new-proj/sources/take1.mp4", kind: "video", durationMs: 5000 },
      ],
      conversationHistory: [
        { role: "user", text: "Hi" },
        { role: "assistant", text: "Ready to edit." },
      ],
    });
    expect(emptyPrompt).toContain("empty folder");
    expect(emptyPrompt).toContain("take1.mp4");
    expect(emptyPrompt).toContain("Recent conversation history");
    expect(emptyPrompt).toContain("enhance_audio");
    expect(emptyPrompt).toContain("assemble_clips");

    const resumePrompt = buildAgentEditPrompt({
      workspaceDir: "/tmp/demo.shilp",
      videoPath: "/tmp/demo.mp4",
      userPrompt: "Brighter captions",
      activeVersionId: "v2",
      isNativeResume: true,
    });
    expect(resumePrompt).toContain("User follow-up: Brighter captions");
    expect(resumePrompt).not.toContain("Workflow:");

    const prompt = buildAgentEditPrompt({
      workspaceDir: "/tmp/demo.shilp",
      videoPath: "/tmp/demo.mp4",
      userPrompt: "Speed up 1.5x",
      hasTranscript: false,
      hasFaces: false,
      activeVersionId: "v1",
      activeVersionSummary: "kind=rough_cut, lineage=v0->v1",
    });
    expect(prompt).toContain("list_versions");
    expect(prompt).toContain("get_version");
    expect(prompt).toContain("init_hyperframes_composition");
    expect(prompt).toContain("check_hyperframes");
    expect(prompt).toContain("render_hyperframes");
    expect(prompt).toContain("Active base version: `v1`");
    expect(prompt).toContain("run_ffmpeg");
    expect(prompt).toContain("run_ffprobe");
    expect(prompt).toContain("track_faces");
    expect(prompt).toContain("reframe_video");
    expect(prompt).toContain("render_contact_sheet");
    expect(prompt).toContain("capture_web_broll");
    expect(prompt).toContain('"type":"type"');
    expect(prompt).toContain('"type":"click"');
    expect(prompt).toContain('"type":"waitFor"');
    expect(prompt).toContain("final frame");
    expect(prompt).toContain("atMs");
    expect(prompt).toContain("search_stock_broll");
    expect(prompt).toContain("render_html_asset");
    expect(prompt).toContain("render_broll");
    expect(prompt).toContain("NEVER modify or overwrite any source video files");
  });

  it("resolves all built-in coding agents, aliases, and custom ACP commands", () => {
    const supported = listSupportedAgents();
    expect(supported).toEqual([
      "codex",
      "claude",
      "opencode",
      "antigravity",
      "cursor",
      "gemini",
      "copilot",
      "kiro",
      "goose",
      "amp",
      "droid",
      "qwen",
      "cline",
      "kilo",
      "vibe",
      "auggie",
      "kimi",
      "junie",
      "devin",
      "pi",
    ]);

    for (const name of supported) {
      const adapter = getAgentAdapter(name);
      expect(adapter.name).toBe(name);
      expect(adapter.displayName).toBeTruthy();
      expect(adapter.binary).toBeTruthy();
    }

    // Native CLI adapters
    const cursor = getAgentAdapter("cursor");
    expect(cursor).toBeInstanceOf(CursorAdapter);
    expect(cursor.displayName).toBe("Cursor (Grok Build)");
    expect(getAgentAdapter("cursor-agent")).toBeInstanceOf(CursorAdapter);
    expect(getAgentAdapter("grok-build")).toBeInstanceOf(CursorAdapter);
    expect(getAgentAdapter("amp")).toBeInstanceOf(AmpAdapter);
    expect(getAgentAdapter("goose")).toBeInstanceOf(GooseAdapter);
    expect(getAgentAdapter("claude-code")).toBeInstanceOf(ClaudeAdapter);

    // ACP adapters & aliases
    expect(getAgentAdapter("opencode")).toBeInstanceOf(AcpAgentAdapter);
    expect(getAgentAdapter("antigravity")).toBeInstanceOf(AcpAgentAdapter);
    expect(getAgentAdapter("agy").name).toBe("antigravity");
    expect(getAgentAdapter("gemini-cli").name).toBe("gemini");
    expect(getAgentAdapter("github-copilot").name).toBe("copilot");
    expect(getAgentAdapter("kiro-cli").name).toBe("kiro");
    expect(getAgentAdapter("factory").name).toBe("droid");
    expect(getAgentAdapter("factory-droid").name).toBe("droid");
    expect(getAgentAdapter("qwen-code").name).toBe("qwen");
    expect(getAgentAdapter("kilocode").name).toBe("kilo");
    expect(getAgentAdapter("mistral-vibe").name).toBe("vibe");
    expect(getAgentAdapter("augment").name).toBe("auggie");
    expect(getAgentAdapter("kimi-code").name).toBe("kimi");
    expect(getAgentAdapter("pi-acp").name).toBe("pi");

    // Check CLI arg builders for cursor, amp, goose, and ACP profiles
    const baseInput = {
      workspaceDir: "/tmp/demo.shilp",
      videoPath: "/tmp/demo.mp4",
      userPrompt: "Tighten pauses",
      model: "fast-model",
      mcpServerCommand: "/usr/bin/node",
      mcpServerArgs: ["/app/cli.js", "mcp", "--workspace", "/tmp/my video.shilp"],
    };

    const cursorArgs = (getAgentAdapter("cursor") as CursorAdapter).buildArgs(
      baseInput,
      "Edit video",
    );
    expect(cursorArgs).toContain("--print");
    expect(cursorArgs).toContain("stream-json");
    expect(cursorArgs).toContain("--approve-mcps");
    expect(cursorArgs).toContain("--trust");
    expect(cursorArgs).toContain("--force");
    expect(cursorArgs).toContain("--model");
    expect(cursorArgs).toContain("fast-model");

    const ampArgs = (getAgentAdapter("amp") as AmpAdapter).buildArgs(
      baseInput,
      "Edit video",
    );
    expect(ampArgs).toContain("--dangerously-allow-all");
    expect(ampArgs).toContain("--stream-json");
    expect(ampArgs).toContain("--mcp-config");
    expect(ampArgs).toContain("--model");
    expect(ampArgs).toContain("-x");

    const gooseArgs = (getAgentAdapter("goose") as GooseAdapter).buildArgs(
      baseInput,
      "/tmp/demo.shilp/.cache/goose-prompt.md",
    );
    expect(gooseArgs).toContain("run");
    expect(gooseArgs).toContain("--no-session");
    expect(gooseArgs).toContain("--with-extension");
    expect(gooseArgs).toContain("stream-json");
    expect(
      buildGooseExtensionCommand("/usr/bin/node", [
        "/app/cli.js",
        "mcp",
        "--workspace",
        "/tmp/my video.shilp",
      ]),
    ).toBe('/usr/bin/node /app/cli.js mcp --workspace "/tmp/my video.shilp"');

    const agyArgs = (getAgentAdapter("antigravity") as AcpAgentAdapter).buildArgs(
      baseInput,
    );
    expect(agyArgs).toEqual(["acp", "--dangerously-skip-permissions"]);

    const copilotArgs = (getAgentAdapter("copilot") as AcpAgentAdapter).buildArgs(
      baseInput,
    );
    expect(copilotArgs).toEqual([
      "--acp",
      "--stdio",
      "--allow-all",
      "--model",
      "fast-model",
    ]);

    const auggieArgs = (getAgentAdapter("auggie") as AcpAgentAdapter).buildArgs(
      baseInput,
      "/tmp/demo.shilp/.cache/auggie-mcp-config.json",
    );
    expect(auggieArgs).toEqual([
      "--acp",
      "--mcp-config",
      "/tmp/demo.shilp/.cache/auggie-mcp-config.json",
    ]);

    // Custom ACP agent spec parsing
    const customSpec = parseCustomAcpAgentSpec(
      'acp:my-custom-cli --acp --profile "video edit"',
    );
    expect(customSpec).toEqual({
      name: 'acp:my-custom-cli --acp --profile "video edit"',
      command: "my-custom-cli",
      args: ["--acp", "--profile", "video edit"],
    });
    const customAdapter = getAgentAdapter("acp:my-custom-cli --acp");
    expect(customAdapter).toBeInstanceOf(AcpAgentAdapter);
    expect(customAdapter.binary).toBe("my-custom-cli");
    expect(customAdapter.transport).toBe("acp");
    expect(() => getAgentAdapter("acp:")).toThrow(/requires a command/);
    expect(() => getAgentAdapter('acp:foo "unterminated')).toThrow(
      /Unterminated quote/,
    );
  });

  it("auto-detects installed default agent and lists availability from PATH", () => {
    const tmpBin = mkdtempSync(path.join(os.tmpdir(), "shilp-agent-path-"));
    try {
      const opencodeBin = path.join(tmpBin, "opencode");
      const agyBin = path.join(tmpBin, "agy");
      writeFileSync(opencodeBin, "#!/bin/sh\nexit 0\n");
      writeFileSync(agyBin, "#!/bin/sh\nexit 0\n");
      chmodSync(opencodeBin, 0o755);
      chmodSync(agyBin, 0o755);

      expect(resolveDefaultAgent(tmpBin)).toBe("opencode");
      expect(resolveDefaultAgent("")).toBe("codex");

      const infos = listAgentInfo(tmpBin);
      expect(infos.find((i) => i.name === "opencode")?.available).toBe(true);
      expect(infos.find((i) => i.name === "antigravity")?.available).toBe(true);
      expect(infos.find((i) => i.name === "antigravity")?.resolvedPath).toBe(
        agyBin,
      );
      expect(infos.find((i) => i.name === "codex")?.available).toBe(false);
    } finally {
      rmSync(tmpBin, { recursive: true, force: true });
    }
  });

  it("parses Codex, Claude, Cursor, Amp, Goose, and ACP traces & usage", () => {
    const started = parseCodexJsonLine(
      JSON.stringify({ type: "thread.started", thread_id: "thr-123" }),
    );
    expect(started.threadId).toBe("thr-123");
    expect(started.events[0]!.summary).toContain("thr-123");

    const toolCall = parseCodexJsonLine(
      JSON.stringify({
        type: "item.started",
        item: {
          type: "mcp_tool_call",
          server: "shilp",
          tool: "apply_edl_ops",
          arguments: { workspaceDir: "/tmp/demo.shilp" },
        },
      }),
    );
    expect(toolCall.events[0]!.kind).toBe("tool_start");
    expect(toolCall.events[0]!.summary).toContain("shilp.apply_edl_ops");

    const completed = parseCodexJsonLine(
      JSON.stringify({
        type: "turn.completed",
        usage: {
          input_tokens: 4000,
          cached_input_tokens: 1200,
          output_tokens: 150,
          reasoning_output_tokens: 40,
        },
      }),
    );
    expect(completed.usage).toEqual({
      inputTokens: 4000,
      cachedInputTokens: 1200,
      outputTokens: 150,
      reasoningOutputTokens: 40,
    });

    // Claude / Amp stream-json parsing
    const toolMap = new Map<string, string>();
    const claudeAssistant = parseClaudeJsonLine(
      JSON.stringify({
        type: "assistant",
        session_id: "cl-1",
        message: {
          model: "claude-sonnet-4-5",
          content: [
            { type: "thinking", thinking: "Inspecting transcript first." },
            {
              type: "tool_use",
              id: "tu_1",
              name: "mcp__shilp__get_transcript",
              input: { workspaceDir: "/tmp/demo.shilp" },
            },
          ],
        },
      }),
      toolMap,
    );
    expect(claudeAssistant.threadId).toBe("cl-1");
    expect(claudeAssistant.model).toBe("claude-sonnet-4-5");
    expect(claudeAssistant.events.map((e) => e.kind)).toEqual([
      "reasoning",
      "tool_start",
    ]);

    const claudeToolEnd = parseClaudeJsonLine(
      JSON.stringify({
        type: "user",
        message: {
          content: [{ type: "tool_result", tool_use_id: "tu_1", is_error: false }],
        },
      }),
      toolMap,
    );
    expect(claudeToolEnd.events[0]!.kind).toBe("tool_end");
    expect(claudeToolEnd.events[0]!.summary).toContain("mcp__shilp__get_transcript");

    const ampResult = parseAmpJsonLine(
      JSON.stringify({
        type: "result",
        result: "Cut 4 fillers.",
        usage: { input_tokens: 2000, output_tokens: 90 },
      }),
    );
    expect(ampResult.finalResult).toBe("Cut 4 fillers.");
    expect(ampResult.usage).toEqual({ inputTokens: 2000, outputTokens: 90 });

    // Cursor stream-json parsing
    const cursorTool = parseCursorJsonLine(
      JSON.stringify({
        type: "tool_call",
        subtype: "started",
        tool_call: {
          mcpToolCall: {
            args: { toolName: "render_rough_cut", args: { workspaceDir: "/tmp/demo.shilp" } },
          },
        },
      }),
    );
    expect(cursorTool.events[0]!.kind).toBe("tool_start");
    expect(cursorTool.events[0]!.summary).toContain("render_rough_cut");

    const cursorRes = parseCursorJsonLine(
      JSON.stringify({
        type: "result",
        session_id: "cur-9",
        result: "Rendered v1.",
        token_usage: { input_tokens: 1500, output_tokens: 120 },
      }),
    );
    expect(cursorRes.threadId).toBe("cur-9");
    expect(cursorRes.finalResult).toBe("Rendered v1.");
    expect(cursorRes.usage).toEqual({ inputTokens: 1500, outputTokens: 120 });

    // Goose stream-json parsing
    const gooseTool = parseGooseJsonLine(
      JSON.stringify({
        kind: "block",
        block: {
          type: "toolRequest",
          toolCall: { value: { name: "shilp__analyze_video", arguments: {} } },
        },
      }),
    );
    expect(gooseTool.events[0]!.kind).toBe("tool_start");
    expect(gooseTool.events[0]!.summary).toContain("shilp__analyze_video");

    // ACP permission selection & usage extraction
    expect(
      selectAcpPermissionOption([
        { optionId: "deny", kind: "reject_once", name: "Reject" },
        { optionId: "once", kind: "allow_once", name: "Allow once" },
        { optionId: "always", kind: "allow_always", name: "Allow always" },
      ]),
    ).toBe("always");
    expect(
      selectAcpPermissionOption([
        { optionId: "deny", kind: "reject_once", name: "Reject" },
      ]),
    ).toBeNull();
    expect(
      extractAcpUsage({
        _meta: {
          antigravity: {
            turnUsage: {
              input_tokens: 3200,
              cache_read_tokens: 1000,
              output_tokens: 210,
              thinking_tokens: 80,
            },
          },
        },
      }),
    ).toEqual({
      inputTokens: 3200,
      cachedInputTokens: 1000,
      outputTokens: 210,
      reasoningOutputTokens: 80,
    });
  });

  it("reports a clear error when requested agent CLI is missing from PATH", () => {
    expect(() => assertAgentAvailable("codex", "")).toThrow(
      "Agent CLI `codex` is not available on PATH.",
    );
    expect(() => assertAgentAvailable("claude", "")).toThrow(
      "Agent CLI `claude` is not available on PATH.",
    );
    expect(() => assertAgentAvailable("opencode", "")).toThrow(
      "Agent CLI `opencode` is not available on PATH.",
    );
    expect(() => assertAgentAvailable("antigravity", "")).toThrow(
      /expected binary: agy/,
    );
    expect(() => assertAgentAvailable("cursor", "")).toThrow(
      /cursor-agent or agent/,
    );
    expect(() => getAgentAdapter("unknown-agent")).toThrow(/Unsupported agent/);
  });
});
