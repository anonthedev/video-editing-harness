import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  runProcess,
  type FaceDetector,
  type HyperframesRunner,
  type PlaywrightAssetRenderer,
  type StockMediaClient,
  type Transcriber,
} from "@shilp/media";
import { createShilpMcpServer } from "../src/index.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("MCP server tool surface", () => {
  it("registers and invokes all twenty-five editing, versioning, face-tracking, B-roll, HyperFrames, and media tools against a workspace", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "shilp-mcp-"));
    tempDirs.push(dir);
    const inputMp4 = path.join(dir, "clip.mp4");

    await runProcess("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=3:size=320x240:rate=25",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=3:sample_rate=48000",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      inputMp4,
    ]);

    const stubTranscriber: Transcriber = {
      async transcribe() {
        return {
          provider: "stub",
          model: "test",
          words: [
            { word: "hey", punctuatedWord: "Hey", startSec: 0.2, endSec: 0.6 },
            { word: "uhh", punctuatedWord: "uhh", startSec: 0.9, endSec: 1.3 },
            { word: "there", punctuatedWord: "there!", startSec: 1.8, endSec: 2.5 },
          ],
        };
      },
    };

    const stubFaceDetector: FaceDetector = {
      modelName: "stub-yunet",
      async detectVideo(_videoPath, metadata, opts) {
        const fps = opts?.sampleFps ?? 4;
        const total = Math.max(2, Math.round((metadata.durationMs / 1000) * fps));
        return Array.from({ length: total }, (_, index) => ({
          index,
          timeMs: Math.round((index / fps) * 1000),
          detections: [
            {
              score: 0.95,
              box: { x: 0.35, y: 0.2, width: 0.25, height: 0.35 },
            },
          ],
        }));
      },
    };

    const stubStockClient: StockMediaClient = {
      async search({ query, kind, workspaceDir, aspect, layout }) {
        expect(workspaceDir).toBe(path.join(dir, "clip.shilp"));
        expect(aspect).toBe("4:3");
        expect(layout).toBe("cutaway");
        return {
          provider: "pixabay",
          query,
          kind: kind ?? "video",
          results: [
            {
              provider: "pixabay",
              id: "px-1",
              kind: kind ?? "video",
              tags: ["test"],
              width: 320,
              height: 240,
              durationSec: 2,
              downloadUrl: "https://cdn.pixabay.com/video/px-1.mp4",
            },
          ],
        };
      },
      async download({ workspaceDir }) {
        return {
          workspaceDir,
          filePath: inputMp4,
          assetKind: "video",
          width: 320,
          height: 240,
          durationMs: 3000,
          hasAudio: true,
          sizeBytes: 1234,
        };
      },
    };

    const demoActions = [
      { type: "type", selector: "#username", text: "rook", atMs: 420 },
      { type: "click", selector: "#lookup" },
      { type: "waitFor", text: "Profile ready", holdMs: 1000 },
    ];
    const stubPlaywright: PlaywrightAssetRenderer = {
      async captureWeb({ workspaceDir, url, mode, actions }) {
        expect(actions).toEqual(demoActions);
        return {
          workspaceDir,
          url,
          mode: mode ?? "video",
          filePath: inputMp4,
          width: 320,
          height: 240,
          durationMs: 3000,
          sizeBytes: 2048,
        };
      },
      async renderHtml({ workspaceDir, fileName }) {
        const outPng = path.join(workspaceDir, "assets", "generated", fileName);
        await runProcess("mkdir", ["-p", path.dirname(outPng)]);
        await runProcess("ffmpeg", [
          "-y",
          "-v",
          "error",
          "-f",
          "lavfi",
          "-i",
          "color=c=0x1d4ed8:s=64x64:d=0.1",
          "-frames:v",
          "1",
          outPng,
        ]);
        return {
          workspaceDir,
          mode: "image",
          filePath: outPng,
          width: 64,
          height: 64,
          sizeBytes: 256,
        };
      },
    };

    const stubHyperframes: HyperframesRunner = {
      async lint() {
        return { ok: true, errorCount: 0, warningCount: 0, findings: [], raw: "" };
      },
      async check() {
        return { ok: true, errorCount: 0, warningCount: 0, findings: [], raw: "" };
      },
      async render({ outputPath, format, fps }) {
        if (format === "mov") {
          await runProcess("ffmpeg", [
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            `color=c=0x000000@0.0:s=320x240:r=${fps}:d=1.5,format=rgba`,
            "-c:v",
            "prores_ks",
            "-profile:v",
            "4444",
            "-pix_fmt",
            "yuva444p10le",
            outputPath,
          ]);
        } else {
          await runProcess("ffmpeg", [
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            `color=c=0x1e293b:s=320x240:r=${fps}:d=1.5`,
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            outputPath,
          ]);
        }
      },
      async preview() {},
    };

    const server = createShilpMcpServer({
      transcriber: stubTranscriber,
      faceDetector: stubFaceDetector,
      stockClient: stubStockClient,
      defaultWorkspaceDir: path.join(dir, "clip.shilp"),
      playwrightRenderer: stubPlaywright,
      hyperframesRunner: stubHyperframes,
    });
    const client = new Client({ name: "shilp-test-client", version: "0.0.1" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "add_source_clip",
      "analyze_video",
      "apply_broll_ops",
      "apply_edl_ops",
      "assemble_clips",
      "capture_web_broll",
      "check_hyperframes",
      "download_stock_broll",
      "enhance_audio",
      "export_subtitles",
      "export_video",
      "extract_thumbnail",
      "get_broll_plan",
      "get_edl",
      "get_transcript",
      "get_version",
      "init_hyperframes_composition",
      "list_source_clips",
      "list_versions",
      "read_hyperframes_file",
      "reframe_video",
      "render_broll",
      "render_contact_sheet",
      "render_html_asset",
      "render_hyperframes",
      "render_rough_cut",
      "run_ffmpeg",
      "run_ffprobe",
      "search_stock_broll",
      "sync_hyperframes_context",
      "track_faces",
      "write_hyperframes_file",
    ]);

    const analyzeRes = await client.callTool({
      name: "analyze_video",
      arguments: { videoPath: inputMp4 },
    });
    const analyzeJson = JSON.parse(
      (analyzeRes.content as Array<{ type: string; text: string }>)[0]!.text,
    );
    expect(analyzeJson.wordCount).toBe(3);
    expect(analyzeJson.fillerCount).toBe(1);

    const workspaceDir = analyzeJson.workspaceDir as string;

    const transcriptRes = await client.callTool({
      name: "get_transcript",
      arguments: { workspaceDir },
    });
    const transcriptText = (
      transcriptRes.content as Array<{ type: string; text: string }>
    )[0]!.text;
    expect(transcriptText).toContain("[w0002 0.90s-1.30s] uhh [filler]");

    const initialEdlRes = await client.callTool({
      name: "get_edl",
      arguments: { workspaceDir },
    });
    const initialEdlJson = JSON.parse(
      (initialEdlRes.content as Array<{ type: string; text: string }>)[0]!.text,
    );
    expect(initialEdlJson.edl.revision).toBe(0);

    const applyRes = await client.callTool({
      name: "apply_edl_ops",
      arguments: {
        workspaceDir,
        reason: "Drop filler",
        ops: [{ type: "drop_fillers" }],
      },
    });
    const applyJson = JSON.parse(
      (applyRes.content as Array<{ type: string; text: string }>)[0]!.text,
    );
    expect(applyJson.edl.revision).toBe(1);
    expect(applyJson.edl.droppedWordIds).toEqual(["w0002"]);

    // Before any render, version tree contains only v0
    const initialVersionsRes = await client.callTool({
      name: "list_versions",
      arguments: { workspaceDir },
    });
    const initialVersionsJson = JSON.parse(
      (initialVersionsRes.content as Array<{ type: string; text: string }>)[0]!.text,
    );
    expect(initialVersionsJson.headId).toBe("v0");
    expect(initialVersionsJson.nodes).toHaveLength(1);

    const renderRes = await client.callTool({
      name: "render_rough_cut",
      arguments: { workspaceDir },
    });
    const renderJson = JSON.parse(
      (renderRes.content as Array<{ type: string; text: string }>)[0]!.text,
    );
    expect(renderJson.versionId).toBe("v1");
    expect(renderJson.parentId).toBe("v0");
    expect(renderJson.outputPath).toMatch(/versions\/v1\/output\.mp4$/);
    expect(renderJson.currentOutputPath).toMatch(/output\/current\.mp4$/);
    expect(renderJson.segmentCount).toBe(2);
    expect(renderJson.outputDurationMs).toBeLessThan(2500);

    // Projected transcript reflects active v1 post-cut timeline
    const projectedTranscriptRes = await client.callTool({
      name: "get_transcript",
      arguments: { workspaceDir },
    });
    const projectedText = (
      projectedTranscriptRes.content as Array<{ type: string; text: string }>
    )[0]!.text;
    expect(projectedText).toContain("[Aligned to version v1 post-cut timeline]");
    expect(projectedText).not.toContain("uhh");

    // Invoke run_ffprobe and run_ffmpeg over MCP
    const probeRes = await client.callTool({
      name: "run_ffprobe",
      arguments: {
        workspaceDir,
        args: [
          "-v",
          "error",
          "-print_format",
          "json",
          "-show_format",
          renderJson.outputPath,
        ],
      },
    });
    const probePayload = JSON.parse(
      (probeRes.content as Array<{ type: string; text: string }>)[0]!.text,
    );
    expect(probePayload.stdout).toContain("duration");

    const ffmpegRes = await client.callTool({
      name: "run_ffmpeg",
      arguments: {
        workspaceDir,
        args: [
          "-v",
          "error",
          "-i",
          renderJson.outputPath,
          "-vf",
          "setpts=0.5*PTS",
          "-af",
          "atempo=2.0",
          "-c:v",
          "libx264",
          "-preset",
          "ultrafast",
          "-c:a",
          "aac",
        ],
        outputPath: "output/fast.mp4",
      },
    });
    const ffmpegJson = JSON.parse(
      (ffmpegRes.content as Array<{ type: string; text: string }>)[0]!.text,
    );
    expect(ffmpegJson.outputPath).toMatch(/output\/fast\.mp4$/);
    expect(ffmpegJson.sizeBytes).toBeGreaterThan(0);

    // Invoke track_faces, reframe_video, and render_contact_sheet over MCP
    const trackRes = await client.callTool({
      name: "track_faces",
      arguments: { workspaceDir },
    });
    const trackJson = JSON.parse(
      (trackRes.content as Array<{ type: string; text: string }>)[0]!.text,
    );
    expect(trackJson.primaryTrackId).toBe("f1");
    expect(trackJson.recommendedMode).toBe("static");

    const reframeRes = await client.callTool({
      name: "reframe_video",
      arguments: { workspaceDir, aspect: "source", zoom: 1.2 },
    });
    const reframeJson = JSON.parse(
      (reframeRes.content as Array<{ type: string; text: string }>)[0]!.text,
    );
    expect(reframeJson.versionId).toBe("v2");
    expect(reframeJson.parentId).toBe("v1");
    expect(reframeJson.outputPath).toMatch(/versions\/v2\/output\.mp4$/);
    expect(reframeJson.width).toBe(320);
    expect(reframeJson.height).toBe(240);

    const sheetRes = await client.callTool({
      name: "render_contact_sheet",
      arguments: {
        workspaceDir,
        cols: 2,
        rows: 2,
        drawFaceBoxes: true,
        drawSafeZones: true,
      },
    });
    const sheetBlocks = sheetRes.content as Array<
      | { type: "text"; text: string }
      | { type: "image"; data: string; mimeType: string }
    >;
    const sheetJson = JSON.parse(
      (sheetBlocks[0] as { type: "text"; text: string }).text,
    );
    expect(sheetJson.outputPath).toMatch(/contact-sheet\.png$/);
    expect(sheetJson.drewFaceBoxes).toBe(true);
    expect(sheetJson.drewSafeZones).toBe(true);
    expect(sheetBlocks[1]).toMatchObject({
      type: "image",
      mimeType: "image/png",
    });
    expect(
      (sheetBlocks[1] as { type: "image"; data: string }).data.length,
    ).toBeGreaterThan(100);

    // Invoke all seven B-roll MCP tools
    const searchRes = await client.callTool({
      name: "search_stock_broll",
      arguments: { query: "coding", aspect: "4:3", layout: "cutaway" },
    });
    expect(
      JSON.parse((searchRes.content as Array<{ type: string; text: string }>)[0]!.text)
        .results[0].id,
    ).toBe("px-1");

    const dlRes = await client.callTool({
      name: "download_stock_broll",
      arguments: { workspaceDir, url: "https://cdn.pixabay.com/video/px-1.mp4" },
    });
    expect(
      JSON.parse((dlRes.content as Array<{ type: string; text: string }>)[0]!.text)
        .assetKind,
    ).toBe("video");

    const webRes = await client.callTool({
      name: "capture_web_broll",
      arguments: {
        workspaceDir, url: "https://example.com", mode: "video",
        actions: demoActions,
      },
    });
    expect(
      JSON.parse((webRes.content as Array<{ type: string; text: string }>)[0]!.text)
        .mode,
    ).toBe("video");

    expect((webRes.content as unknown[])[1]).toMatchObject({
      type: "image", mimeType: "image/png", data: expect.any(String),
    });

    const htmlRes = await client.callTool({
      name: "render_html_asset",
      arguments: {
        workspaceDir,
        html: "<svg></svg>",
        fileName: "badge.png",
      },
    });
    const htmlBlocks = htmlRes.content as Array<
      | { type: "text"; text: string }
      | { type: "image"; data: string; mimeType: string }
    >;
    const htmlJson = JSON.parse(
      (htmlBlocks[0] as { type: "text"; text: string }).text,
    );
    expect(htmlJson.filePath).toMatch(/assets\/generated\/badge\.png$/);
    expect(htmlBlocks[1]).toMatchObject({ type: "image", mimeType: "image/png" });

    const brollApplyRes = await client.callTool({
      name: "apply_broll_ops",
      arguments: {
        workspaceDir,
        reason: "Add generated badge card",
        ops: [
          {
            type: "add_clip",
            assetPath: htmlJson.filePath,
            startMs: 100,
            endMs: 900,
            layout: "card",
            kenBurns: false,
          },
        ],
      },
    });
    expect(
      JSON.parse(
        (brollApplyRes.content as Array<{ type: string; text: string }>)[0]!.text,
      ).placements,
    ).toHaveLength(1);

    const brollPlanRes = await client.callTool({
      name: "get_broll_plan",
      arguments: { workspaceDir },
    });
    expect(
      JSON.parse(
        (brollPlanRes.content as Array<{ type: string; text: string }>)[0]!.text,
      ).revision,
    ).toBe(1);

    const brollRenderRes = await client.callTool({
      name: "render_broll",
      arguments: { workspaceDir },
    });
    const brollRenderJson = JSON.parse(
      (brollRenderRes.content as Array<{ type: string; text: string }>)[0]!.text,
    );
    expect(brollRenderJson.versionId).toBe("v3");
    expect(brollRenderJson.parentId).toBe("v2");
    expect(brollRenderJson.outputPath).toMatch(/versions\/v3\/output\.mp4$/);
    expect(brollRenderJson.clipCount).toBe(1);

    // Inspect version details and full tree via get_version and list_versions
    const getVersionRes = await client.callTool({
      name: "get_version",
      arguments: { workspaceDir, versionId: "v3" },
    });
    const getVersionJson = JSON.parse(
      (getVersionRes.content as Array<{ type: string; text: string }>)[0]!.text,
    );
    expect(getVersionJson.lineage).toEqual(["v0", "v1", "v2", "v3"]);
    expect(getVersionJson.isHead).toBe(true);

    const finalVersionsRes = await client.callTool({
      name: "list_versions",
      arguments: { workspaceDir },
    });
    const finalVersionsJson = JSON.parse(
      (finalVersionsRes.content as Array<{ type: string; text: string }>)[0]!.text,
    );
    expect(finalVersionsJson.headId).toBe("v3");
    expect(finalVersionsJson.nodes.map((n: { id: string }) => n.id)).toEqual([
      "v0",
      "v1",
      "v2",
      "v3",
    ]);

    // Invoke all six HyperFrames MCP tools
    const hfInit = JSON.parse(
      (
        (
          await client.callTool({
            name: "init_hyperframes_composition",
            arguments: { workspaceDir, name: "captions", template: "overlay" },
          })
        ).content as Array<{ type: string; text: string }>
      )[0]!.text,
    );
    expect(hfInit.compositionName).toBe("captions");
    expect(hfInit.context.versionId).toBe("v3");

    const hfSync = JSON.parse(
      (
        (
          await client.callTool({
            name: "sync_hyperframes_context",
            arguments: { workspaceDir, name: "captions" },
          })
        ).content as Array<{ type: string; text: string }>
      )[0]!.text,
    );
    expect(hfSync.baseVersionId).toBe("v3");

    const hfWrite = JSON.parse(
      (
        (
          await client.callTool({
            name: "write_hyperframes_file",
            arguments: {
              workspaceDir,
              name: "captions",
              filePath: "custom.css",
              content: "body { opacity: 1; }\n",
            },
          })
        ).content as Array<{ type: string; text: string }>
      )[0]!.text,
    );
    expect(hfWrite.bytes).toBeGreaterThan(0);

    const hfRead = JSON.parse(
      (
        (
          await client.callTool({
            name: "read_hyperframes_file",
            arguments: { workspaceDir, name: "captions", filePath: "custom.css" },
          })
        ).content as Array<{ type: string; text: string }>
      )[0]!.text,
    );
    expect(hfRead.content).toContain("opacity: 1");

    const hfCheck = JSON.parse(
      (
        (
          await client.callTool({
            name: "check_hyperframes",
            arguments: { workspaceDir, name: "captions", mode: "overlay" },
          })
        ).content as Array<{ type: string; text: string }>
      )[0]!.text,
    );
    expect(hfCheck.ok).toBe(true);

    const hfRender = JSON.parse(
      (
        (
          await client.callTool({
            name: "render_hyperframes",
            arguments: { workspaceDir, name: "captions", mode: "overlay" },
          })
        ).content as Array<{ type: string; text: string }>
      )[0]!.text,
    );
    expect(hfRender.versionId).toBe("v4");
    expect(hfRender.parentId).toBe("v3");
    expect(hfRender.outputPath).toMatch(/versions\/v4\/output\.mp4$/);

    // Guardrail rejects overwriting source footage or committed versions via MCP
    const blockedRes = await client.callTool({
      name: "run_ffmpeg",
      arguments: {
        workspaceDir,
        args: ["-i", renderJson.outputPath, "-c", "copy"],
        outputPath: inputMp4,
      },
    });
    expect(blockedRes.isError).toBe(true);

    const blockedVersionRes = await client.callTool({
      name: "run_ffmpeg",
      arguments: {
        workspaceDir,
        args: ["-i", brollRenderJson.outputPath, "-c", "copy"],
        outputPath: renderJson.outputPath,
      },
    });
    expect(blockedVersionRes.isError).toBe(true);

    await client.close();

    // Verify defaultCommit: false (--no-commit) suppresses version creation over MCP
    const noCommitServer = createShilpMcpServer({
      transcriber: stubTranscriber,
      faceDetector: stubFaceDetector,
      stockClient: stubStockClient,
      playwrightRenderer: stubPlaywright,
      defaultCommit: false,
    });
    const noCommitClient = new Client({
      name: "shilp-no-commit-client",
      version: "0.0.1",
    });
    const [ncClientTransport, ncServerTransport] =
      InMemoryTransport.createLinkedPair();
    await Promise.all([
      noCommitServer.connect(ncServerTransport),
      noCommitClient.connect(ncClientTransport),
    ]);

    const ncRender = await noCommitClient.callTool({
      name: "render_rough_cut",
      arguments: { workspaceDir },
    });
    const ncRenderJson = JSON.parse(
      (ncRender.content as Array<{ type: string; text: string }>)[0]!.text,
    );
    expect(ncRenderJson.versionId).toBeUndefined();
    expect(ncRenderJson.outputPath).toMatch(/output\/rough-cut\.mp4$/);

    const afterNcVersions = JSON.parse(
      (
        (
          await noCommitClient.callTool({
            name: "list_versions",
            arguments: { workspaceDir },
          })
        ).content as Array<{ type: string; text: string }>
      )[0]!.text,
    );
    expect(afterNcVersions.headId).toBe("v4");
    expect(afterNcVersions.nodes).toHaveLength(5);

    await noCommitClient.close();
  });
});
