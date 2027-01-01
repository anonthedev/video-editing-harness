import { createReadStream, existsSync, statSync } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { getRequestListener } from "@hono/node-server";
import { getMimeType } from "@hyperframes/studio-server";
import { listAgentInfo, type AgentName } from "@shilp/agents";
import { readProjectManifest, workspacePaths } from "@shilp/core";
import {
  addSourceClip,
  assertHyperframesNodeVersion,
  classifyMediaExtension,
  ensureProjectWorkspace,
  ensureVersionTree,
  initProjectFolder,
  resolveHyperframesNodeBin,
  runDoctor,
  sanitizeFileName,
  scanWorkspaceSources,
} from "@shilp/media";
import { Hono } from "hono";
import open from "open";
import { createShilpStudioApp, type ShilpStudioDeps, type ShilpStudioInstance } from "./app.js";
import {
  listLauncherProjects,
  recordRecentProject,
  removeRecentProject,
  sanitizeProjectFolderName,
} from "./launcher.js";
import {
  assertLoopbackHost,
  assertSameOriginMutation,
  formatPortInUseError,
  STUDIO_DEFAULT_HOST,
  STUDIO_DEFAULT_PORT,
  StudioHttpError,
} from "./security.js";

export interface StartShilpStudioServerOptions {
  /** Optional video file or project folder path. Omit to launch the Project Launcher. */
  targetPath?: string;
  workspaceDir?: string;
  defaultParentDir?: string;
  host?: string;
  port?: number;
  openBrowser?: boolean;
  defaultAgent?: AgentName;
  defaultModel?: string;
  mcpServerCommand?: string;
  mcpServerArgs?: string[];
  clientDistDir?: string;
  nodeVersion?: string;
  deps?: Partial<ShilpStudioDeps>;
}

export interface RunningShilpStudioServer {
  url: string;
  host: "127.0.0.1";
  port: number;
  workspaceDir: string | null;
  server: Server;
  close: () => Promise<void>;
}

function defaultClientDistDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const fromCompiled = path.resolve(here, "../client");
  if (existsSync(path.join(fromCompiled, "index.html"))) {
    return fromCompiled;
  }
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
    if (classifyMediaExtension(abs) !== null) {
      throw new Error(`Input video or workspace not found: ${abs}`);
    }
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
        "Studio client bundle not built yet. Run `pnpm --filter @shilp/studio build`.",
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

interface UploadedFileLike {
  name: string;
  arrayBuffer: () => Promise<ArrayBuffer>;
}

function isUploadedFile(value: unknown): value is UploadedFileLike {
  return (
    typeof value === "object" &&
    value !== null &&
    "name" in value &&
    typeof (value as { name?: unknown }).name === "string" &&
    "arrayBuffer" in value &&
    typeof (value as { arrayBuffer?: unknown }).arrayBuffer === "function"
  );
}

export async function startShilpStudioServer(
  options: StartShilpStudioServerOptions = {},
): Promise<RunningShilpStudioServer> {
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

  const defaultParentDir = path.resolve(
    options.defaultParentDir ?? process.cwd(),
  );
  const initialWorkspaceDir = options.targetPath
    ? await resolveTargetWorkspace(options.targetPath, options.workspaceDir)
    : null;

  if (initialWorkspaceDir) {
    await recordRecentProject(initialWorkspaceDir).catch(() => {});
  }

  const clientDistDir = options.clientDistDir ?? defaultClientDistDir();
  const defaultMcp = defaultMcpServerSpec();

  let actualPort = requestedPort;
  let activeWorkspaceDir: string | null = initialWorkspaceDir;
  let studioRef: ShilpStudioInstance | null = null;

  const mountWorkspace = (workspaceDir: string): ShilpStudioInstance => {
    if (studioRef) {
      studioRef.close();
      studioRef = null;
    }
    activeWorkspaceDir = path.resolve(workspaceDir);
    studioRef = createShilpStudioApp({
      workspaceDir: activeWorkspaceDir,
      port: actualPort,
      defaultAgent: options.defaultAgent,
      defaultModel: options.defaultModel,
      mcpServerCommand: options.mcpServerCommand ?? resolvedNodeBin,
      mcpServerArgs: options.mcpServerArgs ?? defaultMcp.args,
      deps: options.deps,
    });
    return studioRef;
  };

  const unmountWorkspace = (): void => {
    if (studioRef) {
      studioRef.close();
      studioRef = null;
    }
    activeWorkspaceDir = null;
  };

  const rootApp = new Hono();

  // Origin check for top-level launcher mutations.
  rootApp.use("/api/launcher/*", async (c, next) => {
    try {
      assertSameOriginMutation(c.req.method, c.req.header("origin"), actualPort);
      await next();
    } catch (err) {
      const status = err instanceof StudioHttpError ? err.status : 403;
      const message = err instanceof Error ? err.message : String(err);
      return c.json({ error: message }, status as 400 | 403 | 404 | 409 | 500);
    }
  });

  // --- Launcher & Global Doctor Routes ---

  rootApp.get("/api/launcher/projects", async (c) => {
    const scanDirs = [
      defaultParentDir,
      ...(activeWorkspaceDir ? [path.dirname(activeWorkspaceDir)] : []),
    ];
    const projects = await listLauncherProjects(scanDirs);
    return c.json({
      activeWorkspaceDir,
      defaultParentDir,
      projects,
    });
  });

  rootApp.post("/api/launcher/open", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as {
        targetPath?: string;
      };
      const rawTarget = body.targetPath?.trim();
      if (!rawTarget) {
        return c.json({ error: "targetPath is required." }, 400);
      }
      const resolvedTarget = path.isAbsolute(rawTarget)
        ? rawTarget
        : path.resolve(defaultParentDir, rawTarget);
      const wsDir = await resolveTargetWorkspace(resolvedTarget);
      await recordRecentProject(wsDir).catch(() => {});
      const instance = mountWorkspace(wsDir);
      const stateRes = await instance.app.request("/api/state");
      const state = await stateRes.json();
      return c.json({ workspaceDir: wsDir, state });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return c.json({ error: message }, 400);
    }
  });

  rootApp.post("/api/launcher/create", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as {
        name?: string;
        parentDir?: string;
      };
      const safeName = sanitizeProjectFolderName(body.name ?? "");
      const parentDir = body.parentDir?.trim()
        ? path.resolve(body.parentDir.trim())
        : defaultParentDir;
      const folderPath = path.join(parentDir, safeName);
      const init = await initProjectFolder({ folderPath });
      await recordRecentProject(init.workspaceDir).catch(() => {});
      const instance = mountWorkspace(init.workspaceDir);
      const stateRes = await instance.app.request("/api/state");
      const state = await stateRes.json();
      return c.json({ workspaceDir: init.workspaceDir, state });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return c.json({ error: message }, 400);
    }
  });

  rootApp.post("/api/launcher/upload-new", async (c) => {
    try {
      const body = await c.req.parseBody({ all: true });
      const rawName = typeof body.name === "string" ? body.name.trim() : "";
      const rawParent =
        typeof body.parentDir === "string" && body.parentDir.trim()
          ? path.resolve(body.parentDir.trim())
          : defaultParentDir;

      const rawFiles: unknown[] = [];
      for (const key of ["files", "file"]) {
        const val = body[key];
        if (Array.isArray(val)) rawFiles.push(...val);
        else if (val !== undefined) rawFiles.push(val);
      }
      const files = rawFiles.filter(isUploadedFile);
      if (files.length === 0) {
        return c.json({ error: "Drop at least one video file to create a project." }, 400);
      }

      const firstFile = files[0]!;
      const fallbackStem = path.parse(firstFile.name).name || "new-project";
      const safeBase = sanitizeProjectFolderName(rawName || `${fallbackStem}.shilp`);
      let folderPath = path.join(rawParent, safeBase);
      if (existsSync(folderPath)) {
        folderPath = path.join(rawParent, `${safeBase}-${Date.now().toString(36)}`);
      }

      const init = await initProjectFolder({ folderPath });
      const wsPaths = workspacePaths(init.workspaceDir);
      await mkdir(wsPaths.sourcesDir, { recursive: true });

      for (const file of files) {
        const kind = classifyMediaExtension(file.name);
        if (!kind) {
          return c.json({ error: `Unsupported media file: ${file.name}` }, 400);
        }
        const cleanName = sanitizeFileName(file.name, ".mp4");
        const destPath = path.join(wsPaths.sourcesDir, cleanName);
        await writeFile(destPath, Buffer.from(await file.arrayBuffer()));
        await addSourceClip({
          workspaceDir: init.workspaceDir,
          filePath: destPath,
          copyIntoSources: false,
        });
      }

      await recordRecentProject(init.workspaceDir).catch(() => {});
      const instance = mountWorkspace(init.workspaceDir);
      const stateRes = await instance.app.request("/api/state");
      const state = await stateRes.json();
      return c.json({ workspaceDir: init.workspaceDir, state });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return c.json({ error: message }, 400);
    }
  });

  rootApp.post("/api/launcher/close", (c) => {
    unmountWorkspace();
    return c.json({ activeWorkspaceDir: null });
  });

  rootApp.delete("/api/launcher/recent", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      workspaceDir?: string;
    };
    if (body.workspaceDir) {
      await removeRecentProject(body.workspaceDir).catch(() => {});
    }
    const projects = await listLauncherProjects([defaultParentDir]);
    return c.json({ projects });
  });

  rootApp.get("/api/doctor", async (c) => {
    const report = await runDoctor({
      searchDirs: [
        ...(activeWorkspaceDir ? [activeWorkspaceDir] : []),
        defaultParentDir,
        process.cwd(),
      ],
      agents: listAgentInfo(),
    });
    return c.json(report);
  });

  // Forward active workspace API routes.
  rootApp.all("/api/*", async (c) => {
    if (!studioRef) {
      return c.json(
        { error: "No active project open.", launcherMode: true },
        404,
      );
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

  if (initialWorkspaceDir) {
    mountWorkspace(initialWorkspaceDir);
  }

  const url = `http://${host}:${actualPort}`;
  if (options.openBrowser !== false) {
    void open(url).catch(() => {
      // Headless / SSH workstation: keep running silently after printing URL.
    });
  }

  const close = async (): Promise<void> => {
    unmountWorkspace();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  };

  return {
    url,
    host,
    port: actualPort,
    get workspaceDir() {
      return activeWorkspaceDir;
    },
    server,
    close,
  };
}
