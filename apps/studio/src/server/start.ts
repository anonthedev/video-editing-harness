import { createReadStream, existsSync, statSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { getRequestListener } from "@hono/node-server";
import { getMimeType } from "@hyperframes/studio-server";
import type { AgentName } from "@veh/agents";
import { readProjectManifest, workspacePaths } from "@veh/core";
import {
  assertHyperframesNodeVersion,
  classifyMediaExtension,
  ensureProjectWorkspace,
  ensureVersionTree,
  initProjectFolder,
  resolveHyperframesNodeBin,
  scanWorkspaceSources,
} from "@veh/media";
import { Hono } from "hono";
import open from "open";
import { createVehStudioApp, type VehStudioDeps } from "./app.js";
import {
  assertLoopbackHost,
  formatPortInUseError,
  STUDIO_DEFAULT_HOST,
  STUDIO_DEFAULT_PORT,
} from "./security.js";

export interface StartVehStudioServerOptions {
  targetPath: string;
  workspaceDir?: string;
  host?: string;
  port?: number;
  openBrowser?: boolean;
  defaultAgent?: AgentName;
  defaultModel?: string;
  mcpServerCommand?: string;
  mcpServerArgs?: string[];
  clientDistDir?: string;
  nodeVersion?: string;
  deps?: Partial<VehStudioDeps>;
}

export interface RunningVehStudioServer {
  url: string;
  host: "127.0.0.1";
  port: number;
  workspaceDir: string;
  server: Server;
  close: () => Promise<void>;
}

function defaultClientDistDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // Compiled server lives in dist/server/start.js -> dist/client
  const fromCompiled = path.resolve(here, "../client");
  if (existsSync(path.join(fromCompiled, "index.html"))) {
    return fromCompiled;
  }
  // Source execution (tsx / vitest) -> apps/studio/dist/client
  return path.resolve(here, "../../dist/client");
}

function defaultMcpServerSpec(): { command: string; args: string[] } {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "../../../../packages/mcp-server/dist/bin.js"),
    path.resolve(here, "../../../packages/mcp-server/dist/bin.js"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return { command: process.execPath, args: [candidate] };
    }
  }
  return { command: process.execPath, args: [] };
}

async function resolveTargetWorkspace(
  targetPath: string,
  workspaceOverride?: string,
): Promise<string> {
  const abs = path.resolve(targetPath);

  if (!existsSync(abs)) {
    // Missing explicit media file -> fail fast with clear error.
    if (classifyMediaExtension(abs) !== null) {
      throw new Error(`Input video or workspace not found: ${abs}`);
    }
    // Folder-first initialization: create a new empty project workspace folder.
    const init = await initProjectFolder({ folderPath: abs });
    return init.workspaceDir;
  }

  const st = statSync(abs);
  if (st.isDirectory()) {
    const paths = workspacePaths(abs);
    if (existsSync(paths.projectJson)) {
      const manifest = await readProjectManifest(abs);
      await ensureProjectWorkspace({
        videoPath: manifest.sourcePath,
        workspaceDir: abs,
      });
      await ensureVersionTree(abs);
      await scanWorkspaceSources(abs);
      return abs;
    }
    // Existing directory with no project.json yet (empty or containing raw videos).
    const init = await initProjectFolder({ folderPath: abs });
    return init.workspaceDir;
  }

  const ws = await ensureProjectWorkspace({
    videoPath: abs,
    workspaceDir: workspaceOverride,
  });
  await ensureVersionTree(ws.workspaceDir);
  await scanWorkspaceSources(ws.workspaceDir);
  return ws.workspaceDir;
}

async function serveStaticAsset(
  clientDistDir: string,
  reqPath: string,
): Promise<Response> {
  const cleanRel = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
  const normalized = path.posix.normalize(cleanRel);
  if (normalized.startsWith("..")) {
    return new Response("Forbidden", { status: 403 });
  }
  const candidate = path.resolve(clientDistDir, normalized);
  const resolvedRoot = path.resolve(clientDistDir);
  const fallbackIndex = path.join(resolvedRoot, "index.html");

  let target = candidate;
  if (
    !candidate.startsWith(resolvedRoot) ||
    !existsSync(candidate) ||
    !(await stat(candidate).then((s) => s.isFile()).catch(() => false))
  ) {
    if (existsSync(fallbackIndex)) {
      target = fallbackIndex;
    } else {
      return new Response(
        "Studio client bundle not built yet. Run `pnpm --filter @veh/studio build`.",
        { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } },
      );
    }
  }

  const fileStat = await stat(target);
  const mime = getMimeType(target) || "application/octet-stream";
  const webStream = Readable.toWeb(
    createReadStream(target),
  ) as ReadableStream<Uint8Array>;

  return new Response(webStream, {
    status: 200,
    headers: {
      "Content-Type": mime,
      "Content-Length": String(fileStat.size),
      "Cache-Control": target.endsWith(".html") ? "no-store" : "public, max-age=3600",
    },
  });
}

export async function startVehStudioServer(
  options: StartVehStudioServerOptions,
): Promise<RunningVehStudioServer> {
  const resolvedNodeBin =
    options.nodeVersion !== undefined
      ? (assertHyperframesNodeVersion(options.nodeVersion), process.execPath)
      : resolveHyperframesNodeBin();
  const host = assertLoopbackHost(options.host ?? STUDIO_DEFAULT_HOST);
  const requestedPort = options.port ?? STUDIO_DEFAULT_PORT;
  if (
    !Number.isInteger(requestedPort) ||
    requestedPort < 0 ||
    requestedPort > 65535
  ) {
    throw new Error(`Invalid port: ${requestedPort}`);
  }

  const workspaceDir = await resolveTargetWorkspace(
    options.targetPath,
    options.workspaceDir,
  );

  const clientDistDir = options.clientDistDir ?? defaultClientDistDir();
  const defaultMcp = defaultMcpServerSpec();

  let actualPort = requestedPort;
  let studioRef: ReturnType<typeof createVehStudioApp> | null = null;

  const rootApp = new Hono();
  rootApp.all("/api/*", async (c) => {
    if (!studioRef) {
      return c.json({ error: "Studio server not ready." }, 503);
    }
    return studioRef.app.fetch(c.req.raw);
  });
  rootApp.get("/*", async (c) => {
    const pathname = new URL(c.req.url).pathname;
    return serveStaticAsset(clientDistDir, pathname);
  });

  const server = createServer(getRequestListener(rootApp.fetch));

  await new Promise<void>((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.off("listening", onListening);
      if (err.code === "EADDRINUSE") {
        reject(new Error(formatPortInUseError(requestedPort)));
      } else {
        reject(err);
      }
    };
    const onListening = () => {
      server.off("error", onError);
      const addr = server.address();
      if (addr && typeof addr === "object") {
        actualPort = addr.port;
      }
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(requestedPort, host);
  });

  studioRef = createVehStudioApp({
    workspaceDir,
    port: actualPort,
    defaultAgent: options.defaultAgent,
    defaultModel: options.defaultModel,
    mcpServerCommand: options.mcpServerCommand ?? resolvedNodeBin,
    mcpServerArgs: options.mcpServerArgs ?? defaultMcp.args,
    deps: options.deps,
  });

  const url = `http://${host}:${actualPort}`;
  if (options.openBrowser !== false) {
    void open(url).catch(() => {
      // Headless / SSH workstation: keep running silently after printing URL.
    });
  }

  const close = async (): Promise<void> => {
    studioRef?.close();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  };

  return {
    url,
    host,
    port: actualPort,
    workspaceDir,
    server,
    close,
  };
}
