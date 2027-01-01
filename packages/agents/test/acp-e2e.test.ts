import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getAgentAdapter, type AgentTraceEvent } from "../src/index.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function writeFakeExecutable(
  binDir: string,
  name: string,
  jsBody: string,
): Promise<string> {
  const scriptPath = path.join(binDir, name);
  const content = `#!${process.execPath}\n${jsBody}\n`;
  await writeFile(scriptPath, content, "utf8");
  await chmod(scriptPath, 0o755);
  return scriptPath;
}

const FAKE_ACP_SERVER_JS = `
const readline = require("node:readline");
const fs = require("node:fs");
const path = require("node:path");

const mode = process.env.FAKE_ACP_MODE || "ok";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
let pendingPromptId = null;
let selectedModel = "default-acp-model";
let receivedMcpServers = null;
let receivedArgs = process.argv.slice(2);

rl.on("line", (line) => {
  const t = line.trim();
  if (!t) return;
  const msg = JSON.parse(t);

  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "FakeACP", version: "1.2.3" },
        agentCapabilities: { loadSession: true },
      },
    });
    return;
  }

  if (msg.method === "session/new") {
    receivedMcpServers = msg.params?.mcpServers ?? [];
    if (mode === "auth_required") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32000, message: "Authentication required" },
      });
      return;
    }
    // If testing droid workspace MCP config, assert .factory/mcp.json exists during run.
    if (process.env.EXPECT_WORKSPACE_MCP) {
      const p = path.join(process.cwd(), process.env.EXPECT_WORKSPACE_MCP);
      if (!fs.existsSync(p)) {
        send({
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32001, message: "Missing scoped MCP file: " + p },
        });
        return;
      }
    }
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: "ses_fake_42",
        configOptions: [
          {
            id: "model",
            name: "Model",
            category: "model",
            type: "select",
            currentValue: selectedModel,
            options: [
              { value: "default-acp-model", name: "Default" },
              { value: "pro-acp-model", name: "Pro" },
            ],
          },
        ],
      },
    });
    return;
  }

  if (msg.method === "session/set_config_option") {
    selectedModel = msg.params?.value || selectedModel;
    send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: [] } });
    return;
  }

  if (msg.method === "session/cancel") {
    if (pendingPromptId !== null) {
      const id = pendingPromptId;
      pendingPromptId = null;
      send({ jsonrpc: "2.0", id, result: { stopReason: "cancelled" } });
    }
    process.exit(0);
    return;
  }

  if (msg.method === "session/prompt") {
    if (mode === "hang_until_cancel") {
      pendingPromptId = msg.id;
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "ses_fake_42",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc_slow",
            title: "shilp.analyze_video",
            status: "in_progress",
          },
        },
      });
      return;
    }

    // First send an unsupported client method to ensure client returns -32601 without hanging.
    send({
      jsonrpc: "2.0",
      id: 901,
      method: "fs/read_text_file",
      params: { path: "foo.txt" },
    });
    // Next send a permission request to verify auto-approval.
    send({
      jsonrpc: "2.0",
      id: 902,
      method: "session/request_permission",
      params: {
        sessionId: "ses_fake_42",
        toolCall: { toolCallId: "tc_1", title: "shilp.render_rough_cut" },
        options: [
          { optionId: "deny", name: "Deny", kind: "reject_once" },
          { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
        ],
      },
    });
    pendingPromptId = msg.id;
    return;
  }

  // Handle client responses to our outgoing requests (901, 902)
  if (msg.id === 902 && pendingPromptId !== null) {
    const chosen = msg.result?.outcome?.optionId;
    if (chosen !== "allow_once") {
      send({
        jsonrpc: "2.0",
        id: pendingPromptId,
        error: { code: -32002, message: "Permission was not approved: " + chosen },
      });
      return;
    }

    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "ses_fake_42",
        update: {
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text: "Planning rough cut edits carefully." },
        },
      },
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "ses_fake_42",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tc_1",
          title: "shilp.render_rough_cut",
          rawInput: { workspaceDir: process.cwd() },
          status: "in_progress",
        },
      },
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "ses_fake_42",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "tc_1",
          status: "completed",
        },
      },
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "ses_fake_42",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: {
            type: "text",
            text: "Committed v1 using model=" + selectedModel + " mcp=" + (receivedMcpServers?.[0]?.name || "none") + " args=" + receivedArgs.join(","),
          },
        },
      },
    });
    send({
      jsonrpc: "2.0",
      id: pendingPromptId,
      result: {
        stopReason: "end_turn",
        usage: {
          inputTokens: 1200,
          cachedInputTokens: 300,
          outputTokens: 85,
          reasoningOutputTokens: 20,
        },
      },
    });
    pendingPromptId = null;
  }
});
`;

describe("end-to-end ACP and multi-CLI agent adapters", () => {
  it("runs a full ACP v1 lifecycle (opencode, custom acp:, droid scoped MCP restore, abort, and auth hint)", async () => {
    const tmp = await makeTempDir("shilp-acp-e2e-");
    const binDir = path.join(tmp, "bin");
    const wsDir = path.join(tmp, "clip.shilp");
    await mkdir(binDir, { recursive: true });
    await mkdir(wsDir, { recursive: true });

    await writeFakeExecutable(binDir, "opencode", FAKE_ACP_SERVER_JS);
    await writeFakeExecutable(binDir, "agy", FAKE_ACP_SERVER_JS);
    await writeFakeExecutable(binDir, "droid", FAKE_ACP_SERVER_JS);
    await writeFakeExecutable(binDir, "my-acp-tool", FAKE_ACP_SERVER_JS);

    const traces: AgentTraceEvent[] = [];
    const opencode = getAgentAdapter("opencode");
    const res = await opencode.runEdit({
      workspaceDir: wsDir,
      videoPath: path.join(tmp, "clip.mp4"),
      userPrompt: "Cut fillers",
      model: "pro-acp-model",
      mcpServerCommand: process.execPath,
      mcpServerArgs: ["/app/shilp.js", "mcp"],
      pathEnv: binDir,
      onTrace: (ev) => traces.push(ev),
    });

    expect(res.agent).toBe("opencode");
    expect(res.model).toBe("pro-acp-model");
    expect(res.threadId).toBe("ses_fake_42");
    expect(res.exitCode).toBe(0);
    expect(res.finalMessage).toContain("Committed v1");
    expect(res.finalMessage).toContain("model=pro-acp-model");
    expect(res.finalMessage).toContain("mcp=shilp");
    expect(res.finalMessage).toContain("args=acp");
    expect(res.usage).toEqual({
      inputTokens: 1200,
      cachedInputTokens: 300,
      outputTokens: 85,
      reasoningOutputTokens: 20,
    });
    expect(traces.some((t) => t.kind === "tool_start" && t.summary.includes("shilp.render_rough_cut"))).toBe(true);
    expect(traces.some((t) => t.kind === "tool_end" && t.summary.includes("completed"))).toBe(true);
    expect(traces.some((t) => t.kind === "reasoning")).toBe(true);
    expect(traces.some((t) => t.kind === "usage")).toBe(true);
    expect(res.tracePath && existsSync(res.tracePath)).toBe(true);

    // Custom ACP command via `acp:<cmd> [args...]`
    const custom = getAgentAdapter("acp:my-acp-tool --serve-acp");
    const customRes = await custom.runEdit({
      workspaceDir: wsDir,
      videoPath: path.join(tmp, "clip.mp4"),
      userPrompt: "Inspect",
      mcpServerCommand: process.execPath,
      mcpServerArgs: ["/app/shilp.js", "mcp"],
      pathEnv: binDir,
    });
    expect(customRes.agent).toBe("acp:my-acp-tool --serve-acp");
    expect(customRes.finalMessage).toContain("args=--serve-acp");
    expect(customRes.finalMessage).toContain("mcp=shilp");

    // Factory Droid writes temporary `.factory/mcp.json` and restores pre-existing file
    const factoryDir = path.join(wsDir, ".factory");
    const factoryMcp = path.join(factoryDir, "mcp.json");
    await mkdir(factoryDir, { recursive: true });
    await writeFile(factoryMcp, '{"mcpServers":{"user":{"command":"keep"}}}\n', "utf8");

    const prevExpect = process.env.EXPECT_WORKSPACE_MCP;
    process.env.EXPECT_WORKSPACE_MCP = ".factory/mcp.json";
    try {
      const droidRes = await getAgentAdapter("droid").runEdit({
        workspaceDir: wsDir,
        videoPath: path.join(tmp, "clip.mp4"),
        userPrompt: "Check",
        mcpServerCommand: process.execPath,
        mcpServerArgs: ["/app/shilp.js", "mcp"],
        pathEnv: binDir,
      });
      expect(droidRes.exitCode).toBe(0);
    } finally {
      if (prevExpect === undefined) {
        delete process.env.EXPECT_WORKSPACE_MCP;
      } else {
        process.env.EXPECT_WORKSPACE_MCP = prevExpect;
      }
    }
    expect(await readFile(factoryMcp, "utf8")).toBe(
      '{"mcpServers":{"user":{"command":"keep"}}}\n',
    );

    // Auth-required error surfaces actionable authHint (antigravity -> agy login)
    const prevMode = process.env.FAKE_ACP_MODE;
    process.env.FAKE_ACP_MODE = "auth_required";
    try {
      await expect(
        getAgentAdapter("antigravity").runEdit({
          workspaceDir: wsDir,
          videoPath: path.join(tmp, "clip.mp4"),
          userPrompt: "Cut",
          mcpServerCommand: process.execPath,
          mcpServerArgs: ["/app/shilp.js", "mcp"],
          pathEnv: binDir,
        }),
      ).rejects.toThrow(/agy login/);

      // Mid-run cancellation sends session/cancel and returns aborted=true
      process.env.FAKE_ACP_MODE = "hang_until_cancel";
      const ac = new AbortController();
      const abortRun = getAgentAdapter("opencode").runEdit({
        workspaceDir: wsDir,
        videoPath: path.join(tmp, "clip.mp4"),
        userPrompt: "Long task",
        mcpServerCommand: process.execPath,
        mcpServerArgs: ["/app/shilp.js", "mcp"],
        pathEnv: binDir,
        signal: ac.signal,
        onTrace: (ev) => {
          if (ev.kind === "tool_start") {
            ac.abort();
          }
        },
      });
      const abortedRes = await abortRun;
      expect(abortedRes.aborted).toBe(true);
      expect(abortedRes.exitCode).toBe(130);
    } finally {
      if (prevMode === undefined) {
        delete process.env.FAKE_ACP_MODE;
      } else {
        process.env.FAKE_ACP_MODE = prevMode;
      }
    }
  });

  it("runs Cursor (with scoped .cursor/mcp.json cleanup + `agent` fallback), Claude, Amp, and Goose CLIs end-to-end", async () => {
    const tmp = await makeTempDir("shilp-cli-e2e-");
    const binDir = path.join(tmp, "bin");
    const wsDir = path.join(tmp, "clip.shilp");
    await mkdir(binDir, { recursive: true });
    await mkdir(wsDir, { recursive: true });

    // Fake `agent` (Cursor fallback binary when `cursor-agent` is absent)
    await writeFakeExecutable(
      binDir,
      "agent",
      `
      const fs = require("node:fs");
      const path = require("node:path");
      const mcpPath = path.join(process.cwd(), ".cursor", "mcp.json");
      const mcpCfg = JSON.parse(fs.readFileSync(mcpPath, "utf8"));
      if (!mcpCfg.mcpServers?.shilp?.command) {
        console.error("Missing shilp MCP config");
        process.exit(2);
      }
      console.log(JSON.stringify({ type: "system", session_id: "cur_1", model: "sonnet-4" }));
      console.log(JSON.stringify({ type: "tool_call", subtype: "started", tool: { name: "shilp_analyze_video", arguments: {} } }));
      console.log(JSON.stringify({ type: "tool_call", subtype: "completed", tool: { name: "shilp_analyze_video" } }));
      console.log(JSON.stringify({ type: "result", session_id: "cur_1", result: "Cursor done.", token_usage: { input_tokens: 500, output_tokens: 40 } }));
      `,
    );

    const cursorTraces: AgentTraceEvent[] = [];
    const cursorRes = await getAgentAdapter("cursor").runEdit({
      workspaceDir: wsDir,
      videoPath: path.join(tmp, "clip.mp4"),
      userPrompt: "Cut fillers",
      mcpServerCommand: process.execPath,
      mcpServerArgs: ["/app/shilp.js", "mcp"],
      pathEnv: binDir,
      onTrace: (e) => cursorTraces.push(e),
    });
    expect(cursorRes.agent).toBe("cursor");
    expect(cursorRes.threadId).toBe("cur_1");
    expect(cursorRes.model).toBe("sonnet-4");
    expect(cursorRes.finalMessage).toBe("Cursor done.");
    expect(cursorRes.usage).toEqual({ inputTokens: 500, outputTokens: 40 });
    expect(cursorTraces.some((t) => t.kind === "tool_start")).toBe(true);
    expect(cursorTraces.some((t) => t.kind === "tool_end")).toBe(true);
    // Scoped .cursor/mcp.json and empty .cursor/ directory were cleaned up!
    expect(existsSync(path.join(wsDir, ".cursor"))).toBe(false);

    // Fake `claude` emitting stream-json
    await writeFakeExecutable(
      binDir,
      "claude",
      `
      console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "cl_99" }));
      console.log(JSON.stringify({ type: "assistant", message: { model: "claude-opus-4-5", content: [{ type: "tool_use", id: "t1", name: "mcp__shilp__get_edl", input: {} }] } }));
      console.log(JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", is_error: false }] } }));
      console.log(JSON.stringify({ type: "result", result: "Claude done.", usage: { input_tokens: 800, cache_read_input_tokens: 200, output_tokens: 60 } }));
      `,
    );
    const claudeRes = await getAgentAdapter("claude").runEdit({
      workspaceDir: wsDir,
      videoPath: path.join(tmp, "clip.mp4"),
      userPrompt: "Inspect",
      mcpServerCommand: process.execPath,
      mcpServerArgs: ["/app/shilp.js", "mcp"],
      pathEnv: binDir,
    });
    expect(claudeRes.threadId).toBe("cl_99");
    expect(claudeRes.model).toBe("claude-opus-4-5");
    expect(claudeRes.finalMessage).toBe("Claude done.");
    expect(claudeRes.usage).toEqual({
      inputTokens: 800,
      cachedInputTokens: 200,
      outputTokens: 60,
    });

    // Fake `amp`
    await writeFakeExecutable(
      binDir,
      "amp",
      `
      const idx = process.argv.indexOf("--mcp-config");
      const cfg = JSON.parse(process.argv[idx + 1]);
      if (!cfg.shilp?.command) process.exit(3);
      console.log(JSON.stringify({ type: "result", session_id: "amp_7", result: "Amp done.", usage: { input_tokens: 300, output_tokens: 25 } }));
      `,
    );
    const ampRes = await getAgentAdapter("amp").runEdit({
      workspaceDir: wsDir,
      videoPath: path.join(tmp, "clip.mp4"),
      userPrompt: "Inspect",
      mcpServerCommand: process.execPath,
      mcpServerArgs: ["/app/shilp.js", "mcp"],
      pathEnv: binDir,
    });
    expect(ampRes.agent).toBe("amp");
    expect(ampRes.threadId).toBe("amp_7");
    expect(ampRes.finalMessage).toBe("Amp done.");

    // Fake `goose`
    await writeFakeExecutable(
      binDir,
      "goose",
      `
      if (process.env.GOOSE_MODE !== "auto") process.exit(4);
      const extIdx = process.argv.indexOf("--with-extension");
      if (extIdx < 0 || !process.argv[extIdx + 1].includes("mcp")) process.exit(5);
      console.log(JSON.stringify({ kind: "message-start" }));
      console.log(JSON.stringify({ kind: "block", block: { type: "text", text: "Goose done." } }));
      console.log(JSON.stringify({ kind: "usage", input_tokens: 420, output_tokens: 33 }));
      `,
    );
    const gooseRes = await getAgentAdapter("goose").runEdit({
      workspaceDir: wsDir,
      videoPath: path.join(tmp, "clip.mp4"),
      userPrompt: "Inspect",
      mcpServerCommand: process.execPath,
      mcpServerArgs: ["/app/shilp.js", "mcp"],
      pathEnv: binDir,
    });
    expect(gooseRes.agent).toBe("goose");
    expect(gooseRes.finalMessage).toBe("Goose done.");
    expect(gooseRes.usage).toEqual({ inputTokens: 420, outputTokens: 33 });
  });
});
