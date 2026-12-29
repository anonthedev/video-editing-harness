import { describe, expect, it } from "vitest";
import {
  assertAgentAvailable,
  buildAgentEditPrompt,
  ClaudeAdapter,
  CodexAdapter,
  getAgentAdapter,
  parseCodexJsonLine,
} from "../src/index.js";

describe("agent adapter registry, tracing, and availability", () => {
  it("resolves codex and claude adapters and builds CLI args", () => {
    const codex = getAgentAdapter("codex");
    const claude = getAgentAdapter("claude");
    expect(codex).toBeInstanceOf(CodexAdapter);
    expect(claude).toBeInstanceOf(ClaudeAdapter);

    const codexArgs = (codex as CodexAdapter).buildArgs(
      {
        workspaceDir: "/tmp/demo.veh",
        videoPath: "/tmp/demo.mp4",
        userPrompt: "Cut umms",
        mcpServerCommand: "/usr/bin/node",
        mcpServerArgs: ["/app/cli.js", "mcp"],
      },
      "/tmp/demo.veh/.cache/last.txt",
    );
    expect(codexArgs).toContain("exec");
    expect(codexArgs).toContain("--json");
    expect(codexArgs).toContain("--ignore-user-config");
    expect(codexArgs).toContain("--skip-git-repo-check");
    expect(codexArgs).toContain('mcp_servers.veh.command="/usr/bin/node"');
    expect(codexArgs).toContain(
      'mcp_servers.veh.tools.render_rough_cut.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.veh.tools.run_ffmpeg.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.veh.tools.run_ffprobe.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.veh.tools.track_faces.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.veh.tools.reframe_video.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.veh.tools.render_contact_sheet.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.veh.tools.search_stock_broll.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.veh.tools.render_html_asset.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.veh.tools.render_broll.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.veh.tools.list_versions.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.veh.tools.get_version.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.veh.tools.init_hyperframes_composition.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.veh.tools.sync_hyperframes_context.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.veh.tools.read_hyperframes_file.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.veh.tools.write_hyperframes_file.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.veh.tools.check_hyperframes.approval_mode="approve"',
    );
    expect(codexArgs).toContain(
      'mcp_servers.veh.tools.render_hyperframes.approval_mode="approve"',
    );

    const claudeArgs = (claude as ClaudeAdapter).buildArgs(
      {
        workspaceDir: "/tmp/demo.veh",
        videoPath: "/tmp/demo.mp4",
        userPrompt: "Cut umms",
        mcpServerCommand: "/usr/bin/node",
        mcpServerArgs: ["/app/cli.js", "mcp"],
      },
      "/tmp/demo.veh/.cache/claude-mcp.json",
      "Edit video",
    );
    expect(claudeArgs).toContain("--mcp-config");
    expect(claudeArgs).toContain("--allowedTools");
    const allowedIdx = claudeArgs.indexOf("--allowedTools");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__veh__run_ffmpeg");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__veh__run_ffprobe");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__veh__track_faces");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__veh__reframe_video");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__veh__render_contact_sheet");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__veh__search_stock_broll");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__veh__capture_web_broll");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__veh__render_html_asset");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__veh__render_broll");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__veh__list_versions");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__veh__get_version");
    expect(claudeArgs[allowedIdx + 1]).toContain(
      "mcp__veh__init_hyperframes_composition",
    );
    expect(claudeArgs[allowedIdx + 1]).toContain(
      "mcp__veh__sync_hyperframes_context",
    );
    expect(claudeArgs[allowedIdx + 1]).toContain(
      "mcp__veh__read_hyperframes_file",
    );
    expect(claudeArgs[allowedIdx + 1]).toContain(
      "mcp__veh__write_hyperframes_file",
    );
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__veh__check_hyperframes");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__veh__render_hyperframes");

    const prompt = buildAgentEditPrompt({
      workspaceDir: "/tmp/demo.veh",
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

  it("parses Codex JSONL trace events including MCP tool calls and token usage", () => {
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
          server: "veh",
          tool: "apply_edl_ops",
          arguments: { workspaceDir: "/tmp/demo.veh" },
        },
      }),
    );
    expect(toolCall.events[0]!.kind).toBe("tool_start");
    expect(toolCall.events[0]!.summary).toContain("veh.apply_edl_ops");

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
  });

  it("reports a clear error when requested agent CLI is missing from PATH", () => {
    expect(() => assertAgentAvailable("codex", "")).toThrow(
      "Agent CLI `codex` is not available on PATH.",
    );
    expect(() => assertAgentAvailable("claude", "")).toThrow(
      "Agent CLI `claude` is not available on PATH.",
    );
    expect(() => getAgentAdapter("unknown-agent")).toThrow(/Unsupported agent/);
  });
});
