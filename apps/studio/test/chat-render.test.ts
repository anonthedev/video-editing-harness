import { describe, expect, it } from "vitest";
import type { StudioChatMessage } from "../src/shared/types.js";
import {
  buildAgentRunView,
  formatCompactTokens,
  formatDurationMs,
  normalizeToolName,
} from "../src/client/components/agentTraceView.js";
import { parseMarkdownBlocks } from "../src/client/components/MarkdownContent.js";

describe("Studio Markdown parser and Agent Loop trace view", () => {
  it("parses headings, lists, code blocks, blockquotes, tables, and rules", () => {
    const md = [
      "## Rough cut summary",
      "",
      "Trimmed **6 fillers** and saved `8.4s`.",
      "",
      "- Removed `um` and `uh`",
      "- Trimmed pauses over 250ms",
      "",
      "| Stage | Duration |",
      "| --- | --- |",
      "| v0 | 42.0s |",
      "| v1 | 33.6s |",
      "",
      "> Ready to reframe to 9:16 next.",
      "",
      "```bash",
      "shilp checkout video.shilp v1",
      "```",
      "",
      "---",
    ].join("\n");

    const blocks = parseMarkdownBlocks(md);
    expect(blocks.map((b) => b.type)).toEqual([
      "heading",
      "paragraph",
      "list",
      "table",
      "blockquote",
      "code",
      "hr",
    ]);
    expect(blocks[0]).toEqual({
      type: "heading",
      level: 2,
      text: "Rough cut summary",
    });
    expect(blocks[2]).toEqual({
      type: "list",
      ordered: false,
      items: ["Removed `um` and `uh`", "Trimmed pauses over 250ms"],
    });
    expect(blocks[3]).toEqual({
      type: "table",
      headers: ["Stage", "Duration"],
      rows: [
        ["v0", "42.0s"],
        ["v1", "33.6s"],
      ],
    });
    expect(blocks[5]).toEqual({
      type: "code",
      lang: "bash",
      code: "shilp checkout video.shilp v1",
    });
  });

  it("pairs tool_start/tool_end into structured loop steps, groups thoughts, and filters noise", () => {
    expect(normalizeToolName("mcp__shilp__render_rough_cut")).toEqual({
      shortName: "render_rough_cut",
      label: "Render rough cut",
    });
    expect(normalizeToolName("shilp.reframe_video")).toEqual({
      shortName: "reframe_video",
      label: "Reframe video",
    });

    const msg: StudioChatMessage = {
      id: "msg-1",
      role: "assistant",
      agent: "opencode",
      model: "claude-sonnet-4-5",
      text: "Committed **v1** after removing 4 fillers.",
      status: "completed",
      timestamp: "2026-12-30T10:00:00.000Z",
      traces: [
        {
          timestamp: "2026-12-30T10:00:00.000Z",
          kind: "meta",
          summary: "starting opencode via ACP (model=default, workspace=/tmp/a.shilp)",
        },
        {
          timestamp: "2026-12-30T10:00:00.200Z",
          kind: "thread",
          summary: "session started (ses_1)",
        },
        {
          timestamp: "2026-12-30T10:00:01.000Z",
          kind: "reasoning",
          summary: "reasoning: First I will inspect the transcript.",
        },
        {
          timestamp: "2026-12-30T10:00:01.200Z",
          kind: "reasoning",
          summary: "reasoning: Then I will drop genuine fillers only.",
        },
        {
          timestamp: "2026-12-30T10:00:01.500Z",
          kind: "tool_start",
          summary: 'tool -> shilp.get_transcript({"workspaceDir":"/tmp/a.shilp"})',
        },
        {
          timestamp: "2026-12-30T10:00:02.000Z",
          kind: "tool_end",
          summary: "tool <- shilp.get_transcript [completed]",
        },
        {
          timestamp: "2026-12-30T10:00:02.500Z",
          kind: "tool_start",
          summary:
            'tool -> mcp__shilp__apply_edl_ops({"workspaceDir":"/tmp/a.shilp","reason":"Drop fillers","ops":[1,2]})',
        },
        {
          timestamp: "2026-12-30T10:00:03.700Z",
          kind: "tool_end",
          summary: "tool <- mcp__shilp__apply_edl_ops [completed]",
        },
        {
          timestamp: "2026-12-30T10:00:04.000Z",
          kind: "message",
          summary: "message: Committed **v1** after removing 4 fillers.",
        },
        {
          timestamp: "2026-12-30T10:00:04.100Z",
          kind: "usage",
          summary: "usage: in=3400 (cached=1000) out=120 reasoning=50",
        },
      ],
    };

    const view = buildAgentRunView(msg);
    expect(view.toolCount).toBe(2);
    expect(view.thoughtCount).toBe(1);
    expect(view.elapsedMs).toBe(4100);
    expect(view.steps).toHaveLength(3);
    expect(view.steps[0]).toMatchObject({
      type: "thought",
      text: "First I will inspect the transcript.\nThen I will drop genuine fillers only.",
    });
    expect(view.steps[1]).toMatchObject({
      type: "tool",
      label: "Read transcript",
      status: "completed",
      durationMs: 500,
    });
    expect(view.steps[2]).toMatchObject({
      type: "tool",
      label: "Update rough-cut EDL",
      argsPreview: "reason: Drop fillers · ops: 2 items",
      status: "completed",
      durationMs: 1200,
    });

    // Running state exposes active tool label
    const runningMsg: StudioChatMessage = {
      ...msg,
      status: "running",
      text: "",
      traces: [
        {
          timestamp: "2026-12-30T10:00:00.000Z",
          kind: "tool_start",
          summary: 'tool -> shilp.render_rough_cut({"workspaceDir":"/tmp/a.shilp"})',
        },
      ],
    };
    const runningView = buildAgentRunView(runningMsg);
    expect(runningView.activeToolLabel).toBe("Render rough cut");
    expect(runningView.isThinking).toBe(false);

    expect(formatDurationMs(450)).toBe("450ms");
    expect(formatDurationMs(3450)).toBe("3.5s");
    expect(formatDurationMs(75_000)).toBe("1m 15s");
    expect(formatCompactTokens(850)).toBe("850");
    expect(formatCompactTokens(12_400)).toBe("12.4k");
  });
});
