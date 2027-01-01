import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import {
  buildHyperframesContext,
  buildHyperframesProjectConfig,
  compositionAlreadyExistsError,
  compositionPaths,
  computeWorkingDimensions,
  DEFAULT_COMPOSITION_NAME,
  DEFAULT_HYPERFRAMES_TEMPLATE,
  DEFAULT_WORKING_MAX_SHORT_EDGE,
  ensureWorkspaceLayout,
  HYPERFRAMES_BOUNDARY_ERROR,
  HYPERFRAMES_CLI_MISSING_ERROR,
  hyperframesNodeVersionError,
  inferBrollAssetKind,
  isSupportedHyperframesNodeVersion,
  readFaceTrack,
  renderHyperframesContextScript,
  renderHyperframesTemplateHtml,
  sanitizeCompositionName,
  workspacePaths,
  type HyperframesAssetEntry,
  type HyperframesContextDocument,
  type HyperframesRenderMode,
  type HyperframesTemplate,
} from "@shilp/core";
import {
  assertFfmpegAvailable,
  computeSafeFfmpegThreads,
  probeVideoMetadata,
  runProcess,
} from "./ffmpeg.js";
import { assertSafeWorkspaceOutputPath } from "./ffmpeg-tools.js";
import { probeAssetFile } from "./stock.js";
import {
  commitRenderedVersion,
  createStagingOutputPath,
  getVersionAlignedTranscript,
  resolveBaseVersion,
  shouldCommitRender,
  syncCompositionMediaLinks,
} from "./versions.js";

export { syncCompositionMediaLinks };

function isSubPath(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(parentDir, candidatePath);
  return (
    rel !== "" &&
    rel !== "." &&
    !rel.startsWith("..") &&
    !path.isAbsolute(rel)
  );
}

async function resolveEffectiveRealPath(targetPath: string): Promise<string> {
  const abs = path.resolve(targetPath);
  if (existsSync(abs)) {
    const info = await lstat(abs);
    if (info.isSymbolicLink()) {
      return realpath(abs).catch(() => abs);
    }
    return realpath(abs);
  }
  let cursor = path.dirname(abs);
  while (!existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return abs;
    }
    cursor = parent;
  }
  const realAncestor = await realpath(cursor);
  const relSuffix = path.relative(cursor, abs);
  return path.resolve(realAncestor, relSuffix);
}

export function assertHyperframesNodeVersion(
  currentVersion = process.versions.node,
): void {
  if (!isSupportedHyperframesNodeVersion(currentVersion)) {
    throw new Error(hyperframesNodeVersionError(currentVersion));
  }
}

function parseSemverTuple(raw: string): [number, number, number] {
  const clean = raw.trim().replace(/^v/, "").split("-")[0] ?? "";
  const parts = clean.split(".").map((n) => Number(n));
  return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
}

function compareSemverDesc(a: string, b: string): number {
  const ta = parseSemverTuple(a);
  const tb = parseSemverTuple(b);
  if (ta[0] !== tb[0]) return tb[0] - ta[0];
  if (ta[1] !== tb[1]) return tb[1] - ta[1];
  return tb[2] - ta[2];
}

/**
 * Resolves a Node.js >=22.19.0 executable for running HyperFrames. Uses
 * `process.execPath` when the active runtime already qualifies, otherwise
 * checks `HYPERFRAMES_NODE_BIN` and standard local version-manager installs
 * (nvm, fnm, mise, volta) before throwing the minimum-version error.
 */
export function resolveHyperframesNodeBin(
  currentVersion = process.versions.node,
  currentExecPath = process.execPath,
): string {
  if (isSupportedHyperframesNodeVersion(currentVersion)) {
    return currentExecPath;
  }

  const override = process.env.HYPERFRAMES_NODE_BIN?.trim();
  if (override && existsSync(override)) {
    return override;
  }

  const home = os.homedir();
  const nvmDir = process.env.NVM_DIR || path.join(home, ".nvm");
  const candidateRoots: Array<{ dir: string; binRel: string }> = [
    { dir: path.join(nvmDir, "versions", "node"), binRel: path.join("bin", "node") },
    { dir: path.join(home, ".nvm", "versions", "node"), binRel: path.join("bin", "node") },
    { dir: path.join(home, ".fnm", "node-versions"), binRel: path.join("installation", "bin", "node") },
    { dir: path.join(home, ".local", "share", "mise", "installs", "node"), binRel: path.join("bin", "node") },
    { dir: path.join(home, ".volta", "tools", "image", "node"), binRel: path.join("bin", "node") },
  ];

  const found: Array<{ version: string; bin: string }> = [];
  for (const root of candidateRoots) {
    if (!existsSync(root.dir)) continue;
    let entries: string[];
    try {
      entries = readdirSync(root.dir);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!isSupportedHyperframesNodeVersion(entry)) continue;
      const bin = path.join(root.dir, entry, root.binRel);
      if (existsSync(bin)) {
        found.push({ version: entry, bin });
      }
    }
  }

  if (found.length > 0) {
    found.sort((a, b) => compareSemverDesc(a.version, b.version));
    return found[0]!.bin;
  }

  throw new Error(hyperframesNodeVersionError(currentVersion));
}

export function resolveHyperframesBin(): string {
  const req = createRequire(import.meta.url);
  try {
    const pkgPath = req.resolve("hyperframes/package.json");
    const pkgDir = path.dirname(pkgPath);
    const binPath = path.join(pkgDir, "bin", "hyperframes.mjs");
    if (!existsSync(binPath)) {
      throw new Error(HYPERFRAMES_CLI_MISSING_ERROR);
    }
    return binPath;
  } catch {
    throw new Error(HYPERFRAMES_CLI_MISSING_ERROR);
  }
}

export async function assertSafeCompositionFilePath(
  workspaceDir: string,
  compositionName: string,
  relFilePath: string,
): Promise<string> {
  const ws = path.resolve(workspaceDir);
  const name = sanitizeCompositionName(compositionName);
  const raw = relFilePath.trim();

  if (!raw || path.isAbsolute(raw)) {
    throw new Error(HYPERFRAMES_BOUNDARY_ERROR);
  }

  const normalizedRel = path.posix.normalize(raw.replace(/\\/g, "/"));
  if (
    normalizedRel === "." ||
    normalizedRel === ".." ||
    normalizedRel.startsWith("../") ||
    normalizedRel === "media" ||
    normalizedRel.startsWith("media/")
  ) {
    throw new Error(HYPERFRAMES_BOUNDARY_ERROR);
  }

  const paths = workspacePaths(ws);
  const compPaths = compositionPaths(ws, name);
  await mkdir(compPaths.dir, { recursive: true });

  const absCompositionsRoot = path.resolve(paths.compositionsDir);
  const absCompDir = path.resolve(compPaths.dir);
  const absTarget = path.resolve(absCompDir, raw);

  if (
    !isSubPath(absCompositionsRoot, absCompDir) ||
    !isSubPath(absCompDir, absTarget)
  ) {
    throw new Error(HYPERFRAMES_BOUNDARY_ERROR);
  }

  const realCompositionsRoot = await realpath(absCompositionsRoot);
  const realCompDir = await realpath(absCompDir);
  const realTarget = await resolveEffectiveRealPath(absTarget);

  if (
    !isSubPath(realCompositionsRoot, realCompDir) ||
    !isSubPath(realCompDir, realTarget)
  ) {
    throw new Error(HYPERFRAMES_BOUNDARY_ERROR);
  }

  return absTarget;
}

async function scanWorkspaceAssets(
  workspaceDir: string,
): Promise<HyperframesAssetEntry[]> {
  const paths = workspacePaths(workspaceDir);
  const categories = [
    ["web", paths.webAssetsDir],
    ["stock", paths.stockAssetsDir],
    ["generated", paths.generatedAssetsDir],
  ] as const;

  const entries: HyperframesAssetEntry[] = [];
  for (const [category, dirPath] of categories) {
    if (!existsSync(dirPath)) {
      continue;
    }
    const items = (await readdir(dirPath)).sort();
    for (const fileName of items) {
      if (fileName.startsWith(".")) {
        continue;
      }
      const fullPath = path.join(dirPath, fileName);
      const info = await lstat(fullPath).catch(() => null);
      if (!info || !info.isFile()) {
        continue;
      }
      const assetKind = inferBrollAssetKind(fileName);
      const entry: HyperframesAssetEntry = {
        category,
        fileName,
        mediaPath: `./media/assets/${category}/${fileName}`,
        assetKind,
      };
      try {
        const meta = await probeAssetFile(fullPath);
        if (meta.width > 0 && meta.height > 0) {
          entry.width = meta.width;
          entry.height = meta.height;
        }
        if (meta.durationMs !== undefined && meta.durationMs >= 0) {
          entry.durationMs = meta.durationMs;
        }
      } catch {
        // Keep unprobed entry metadata minimal if ffprobe cannot inspect it.
      }
      entries.push(entry);
    }
  }

  return entries;
}

export interface HyperframesCheckSummary {
  ok: boolean;
  errorCount: number;
  warningCount: number;
  findings: unknown[];
  raw: string;
}

export interface HyperframesRenderBudgetInput {
  width: number;
  height: number;
  format: "mp4" | "mov";
  cpuCount?: number;
  totalMemoryBytes?: number;
  availableMemoryBytes?: number;
  envWorkersOverride?: string;
}

export interface HyperframesRenderBudget {
  workers: number;
  lowMemoryMode: boolean;
  reason: string;
}

function readAvailableMemoryBytes(): number {
  if (process.platform === "linux") {
    try {
      const meminfo = readFileSync("/proc/meminfo", "utf8");
      const match = meminfo.match(/^MemAvailable:\s+(\d+)\s+kB/m);
      if (match?.[1]) {
        return Number(match[1]) * 1024;
      }
    } catch {
      // Fall back to os.freemem() below.
    }
  }
  return os.freemem();
}

/**
 * Computes a RAM- and resolution-aware `--workers` cap and `--low-memory-mode`
 * flag for `hyperframes render` so 1080p/4K Chrome workers do not exhaust RAM
 * and freeze the host machine. Honors `SHILP_HYPERFRAMES_WORKERS`.
 */
export function computeSafeHyperframesRenderBudget(
  input: HyperframesRenderBudgetInput,
): HyperframesRenderBudget {
  const envOverride =
    input.envWorkersOverride ?? process.env.SHILP_HYPERFRAMES_WORKERS;
  if (envOverride !== undefined && envOverride.trim() !== "") {
    const parsed = Number(envOverride.trim());
    if (Number.isInteger(parsed) && parsed >= 1) {
      const workers = Math.max(1, Math.min(16, parsed));
      return {
        workers,
        lowMemoryMode: workers === 1,
        reason: `explicit SHILP_HYPERFRAMES_WORKERS=${workers}`,
      };
    }
  }

  const cpuCount = Math.max(1, input.cpuCount ?? os.cpus().length);
  const totalMb = (input.totalMemoryBytes ?? os.totalmem()) / (1024 * 1024);
  const availMb =
    (input.availableMemoryBytes ?? readAvailableMemoryBytes()) / (1024 * 1024);
  const pixels = Math.max(1, input.width * input.height);
  const isAlphaMov = input.format === "mov";

  // Estimated per-worker Chrome + canvas RGBA + FFmpeg buffer footprint (MB)
  let perWorkerMb: number;
  let resolutionMaxWorkers: number;
  if (pixels > 3_500_000) {
    // 1440p / 4K (>3.5M px/frame)
    perWorkerMb = isAlphaMov ? 6000 : 4800;
    resolutionMaxWorkers = totalMb >= 32_768 && availMb >= 20_480 ? 2 : 1;
  } else if (pixels > 1_800_000) {
    // 1080p (~2.1M px/frame)
    perWorkerMb = isAlphaMov ? 2800 : 2200;
    resolutionMaxWorkers = 2;
  } else {
    // <= 720p / mobile preview canvas
    perWorkerMb = isAlphaMov ? 1400 : 1024;
    resolutionMaxWorkers = 4;
  }

  // Reserve >=2 GiB headroom for OS/desktop and never budget >50% of total RAM.
  const usableMb = Math.min(totalMb * 0.5, Math.max(0, availMb - 2048));
  const ramMaxWorkers = Math.max(1, Math.floor(usableMb / perWorkerMb));
  const cpuMaxWorkers = Math.max(1, Math.floor(cpuCount / 4));

  const workers = Math.max(
    1,
    Math.min(resolutionMaxWorkers, ramMaxWorkers, cpuMaxWorkers),
  );
  const lowMemoryMode =
    workers === 1 &&
    (pixels > 3_500_000 || availMb < 6144 || totalMb <= 10_240);

  return {
    workers,
    lowMemoryMode,
    reason: `${input.width}x${input.height} ${input.format} (avail=${Math.round(availMb)}MB, cap=${workers}${lowMemoryMode ? ", low-memory-mode" : ""})`,
  };
}

function parseCompositionDimensionsFromHtml(
  htmlPath: string,
): { width?: number; height?: number } {
  try {
    const html = readFileSync(htmlPath, "utf8");
    const wMatch = html.match(/data-width\s*=\s*["'](\d+)["']/i);
    const hMatch = html.match(/data-height\s*=\s*["'](\d+)["']/i);
    const width = wMatch?.[1] ? Number(wMatch[1]) : undefined;
    const height = hMatch?.[1] ? Number(hMatch[1]) : undefined;
    return {
      ...(width && width > 0 ? { width } : {}),
      ...(height && height > 0 ? { height } : {}),
    };
  } catch {
    return {};
  }
}

export interface HyperframesRunner {
  lint(compositionDir: string): Promise<HyperframesCheckSummary>;
  check(
    compositionDir: string,
    options?: { mode?: HyperframesRenderMode },
  ): Promise<HyperframesCheckSummary>;
  render(options: {
    compositionDir: string;
    outputPath: string;
    format: "mp4" | "mov";
    fps: number;
    width?: number;
    height?: number;
  }): Promise<void>;
  preview(options: {
    compositionDir: string;
    port?: number;
  }): Promise<void>;
}

export function parseHyperframesJsonEnvelope(raw: string): Record<string, unknown> | null {
  const firstBrace = raw.indexOf("{");
  const lastBrace = raw.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace <= firstBrace) {
    return null;
  }
  try {
    return JSON.parse(raw.slice(firstBrace, lastBrace + 1)) as Record<
      string,
      unknown
    >;
  } catch {
    return null;
  }
}

async function runHyperframesCli(
  args: string[],
  cwd: string,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const nodeBin = resolveHyperframesNodeBin();
  const binPath = resolveHyperframesBin();
  const nodeBinDir = path.dirname(nodeBin);
  const pathEnv = process.env.PATH
    ? `${nodeBinDir}${path.delimiter}${process.env.PATH}`
    : nodeBinDir;

  return new Promise((resolve, reject) => {
    const child = spawn(nodeBin, [binPath, ...args], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        PATH: pathEnv,
        HYPERFRAMES_SKIP_SKILLS: "1",
      },
    });

    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    child.stdout.on("data", (d: Buffer) => outChunks.push(d));
    child.stderr.on("data", (d: Buffer) => errChunks.push(d));
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({
        exitCode: code ?? 1,
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: Buffer.concat(errChunks).toString("utf8"),
      });
    });
  });
}

function summarizeCliJsonResult(
  res: { exitCode: number; stdout: string; stderr: string },
): HyperframesCheckSummary {
  const combined = `${res.stdout}\n${res.stderr}`.trim();
  const parsed =
    parseHyperframesJsonEnvelope(res.stdout) ??
    parseHyperframesJsonEnvelope(res.stderr);

  if (parsed) {
    const sections = [
      "lint",
      "runtime",
      "layout",
      "motion",
      "contrast",
      "craft",
      "audio",
    ] as const;
    const nestedSections = sections
      .map((name) => {
        const val = parsed[name];
        return val && typeof val === "object"
          ? { name, data: val as Record<string, unknown> }
          : null;
      })
      .filter((s): s is { name: (typeof sections)[number]; data: Record<string, unknown> } => s !== null);

    let errorCount = 0;
    let warningCount = 0;
    let findings: unknown[] = [];

    if (nestedSections.length > 0 && typeof parsed.errorCount !== "number") {
      for (const { name, data } of nestedSections) {
        if (typeof data.errorCount === "number") {
          errorCount += data.errorCount;
        }
        if (typeof data.warningCount === "number") {
          warningCount += data.warningCount;
        }
        if (Array.isArray(data.findings)) {
          for (const f of data.findings) {
            if (f && typeof f === "object") {
              const sev = (f as Record<string, unknown>).severity;
              if (sev === "error" || sev === "warning") {
                findings.push({ section: name, ...(f as Record<string, unknown>) });
              }
            } else {
              findings.push({ section: name, message: String(f) });
            }
          }
        }
      }
      if (parsed.ok === false && errorCount === 0) {
        errorCount = 1;
      }
      findings.sort((a, b) => {
        const sevA =
          a && typeof a === "object" && (a as Record<string, unknown>).severity === "error"
            ? 0
            : 1;
        const sevB =
          b && typeof b === "object" && (b as Record<string, unknown>).severity === "error"
            ? 0
            : 1;
        return sevA - sevB;
      });
    } else {
      errorCount =
        typeof parsed.errorCount === "number"
          ? parsed.errorCount
          : parsed.ok === false
            ? 1
            : 0;
      warningCount =
        typeof parsed.warningCount === "number" ? parsed.warningCount : 0;
      findings = Array.isArray(parsed.findings)
        ? parsed.findings
        : Array.isArray(parsed.issues)
          ? parsed.issues
          : parsed.error
            ? [parsed.error]
            : [];
    }

    const ok =
      typeof parsed.ok === "boolean"
        ? parsed.ok && res.exitCode === 0 && errorCount === 0
        : res.exitCode === 0 && errorCount === 0;
    return { ok, errorCount, warningCount, findings, raw: combined };
  }

  const ok = res.exitCode === 0;
  return {
    ok,
    errorCount: ok ? 0 : 1,
    warningCount: 0,
    findings: ok ? [] : [{ message: combined.slice(-1500) }],
    raw: combined,
  };
}

export const defaultHyperframesRunner: HyperframesRunner = {
  async lint(compositionDir: string): Promise<HyperframesCheckSummary> {
    const res = await runHyperframesCli(
      ["lint", "--json", path.resolve(compositionDir)],
      path.resolve(compositionDir),
    );
    return summarizeCliJsonResult(res);
  },

  async check(
    compositionDir: string,
    options?: { mode?: HyperframesRenderMode },
  ): Promise<HyperframesCheckSummary> {
    const args = ["check", "--json", "--no-cache"];
    if (options?.mode === "overlay") {
      // Transparent overlays carry no base video layer inside check; skip craft/contrast/face-over-video passes.
      args.push("--no-craft", "--no-contrast", "--no-faces");
    }
    args.push(path.resolve(compositionDir));
    const res = await runHyperframesCli(args, path.resolve(compositionDir));
    return summarizeCliJsonResult(res);
  },

  async render(options): Promise<void> {
    const absCompDir = path.resolve(options.compositionDir);
    const htmlDims = parseCompositionDimensionsFromHtml(
      path.join(absCompDir, "index.html"),
    );
    const effWidth = options.width ?? htmlDims.width ?? 1920;
    const effHeight = options.height ?? htmlDims.height ?? 1080;
    const budget = computeSafeHyperframesRenderBudget({
      width: effWidth,
      height: effHeight,
      format: options.format,
    });
    const disableFrameCache =
      budget.lowMemoryMode || effWidth * effHeight > 1_800_000;
    const args = [
      "render",
      absCompDir,
      "--format",
      options.format,
      "--fps",
      String(Math.max(1, Math.round(options.fps))),
      "--workers",
      String(budget.workers),
      ...(budget.lowMemoryMode ? ["--low-memory-mode"] : []),
      ...(disableFrameCache ? ["--frames-cache-dir", "off"] : []),
      "--output",
      path.resolve(options.outputPath),
    ];
    const res = await runHyperframesCli(args, absCompDir);
    if (res.exitCode !== 0) {
      const detail = `${res.stderr}\n${res.stdout}`.trim().slice(-1500);
      throw new Error(
        `hyperframes render exited with code ${res.exitCode}${detail ? `: ${detail}` : ""}`,
      );
    }
    if (!existsSync(options.outputPath)) {
      throw new Error(
        `hyperframes render completed without writing output at ${options.outputPath}.`,
      );
    }
  },

  async preview(options): Promise<void> {
    const nodeBin = resolveHyperframesNodeBin();
    const binPath = resolveHyperframesBin();
    const nodeBinDir = path.dirname(nodeBin);
    const pathEnv = process.env.PATH
      ? `${nodeBinDir}${path.delimiter}${process.env.PATH}`
      : nodeBinDir;
    const args = ["preview", path.resolve(options.compositionDir), "--foreground"];
    if (options.port !== undefined) {
      args.push("--port", String(options.port));
    }
    await new Promise<void>((resolve, reject) => {
      const child = spawn(nodeBin, [binPath, ...args], {
        cwd: path.resolve(options.compositionDir),
        stdio: "inherit",
        env: {
          ...process.env,
          PATH: pathEnv,
          HYPERFRAMES_SKIP_SKILLS: "1",
        },
      });
      child.on("error", reject);
      child.on("close", (code) => {
        if (code && code !== 0) {
          reject(new Error(`hyperframes preview exited with code ${code}.`));
          return;
        }
        resolve();
      });
    });
  },
};

async function buildAndWriteContext(params: {
  workspaceDir: string;
  compositionName: string;
  baseVersionId?: string;
  widthOverride?: number;
  heightOverride?: number;
  quality?: "working" | "source";
  fpsOverride?: number;
  durationMsOverride?: number;
}): Promise<{
  context: HyperframesContextDocument;
  baseVersionId: string;
  baseVideoPath: string;
}> {
  const ws = path.resolve(params.workspaceDir);
  const paths = workspacePaths(ws);
  const comp = compositionPaths(ws, params.compositionName);
  const base = await resolveBaseVersion(ws, params.baseVersionId);

  // Re-probe base display dimensions so rotated sources always report true
  // portrait/landscape dimensions (even for workspaces created before rotation fix).
  const probedBase = existsSync(base.videoPath)
    ? await probeVideoMetadata(base.videoPath, { requireAudio: false }).catch(
        () => null,
      )
    : null;
  const effectiveBaseNode = probedBase
    ? {
        ...base.node,
        metadata: {
          ...base.node.metadata,
          width: probedBase.width,
          height: probedBase.height,
          fps: probedBase.fps,
          durationMs: probedBase.durationMs,
          hasAudio: probedBase.hasAudio,
        },
      }
    : base.node;

  let transcript = undefined;
  let transcriptAligned = effectiveBaseNode.transcriptAligned;
  let sourceDurationMs = effectiveBaseNode.metadata.durationMs;

  if (existsSync(paths.transcriptJson)) {
    const aligned = await getVersionAlignedTranscript(ws, effectiveBaseNode.id);
    transcript = aligned.transcript;
    transcriptAligned = aligned.transcriptAligned;
    sourceDurationMs = aligned.sourceTranscript.durationMs;
  }

  const faceTrack = await readFaceTrack(ws);
  const assets = await scanWorkspaceAssets(ws);
  const maxShortEdge =
    params.quality === "source" ? 0 : DEFAULT_WORKING_MAX_SHORT_EDGE;

  const context = buildHyperframesContext({
    compositionName: params.compositionName,
    baseVersion: effectiveBaseNode,
    transcript,
    transcriptAligned,
    sourceDurationMs,
    faceTrack,
    assets,
    widthOverride: params.widthOverride,
    heightOverride: params.heightOverride,
    maxShortEdge,
    fpsOverride: params.fpsOverride,
    durationMsOverride: params.durationMsOverride,
  });

  await mkdir(comp.dir, { recursive: true });
  await Promise.all([
    writeFile(comp.contextJson, `${JSON.stringify(context, null, 2)}\n`, "utf8"),
    writeFile(comp.contextJs, renderHyperframesContextScript(context), "utf8"),
    syncCompositionMediaLinks(ws, params.compositionName, base.videoPath, {
      maxShortEdge,
    }),
  ]);

  if (!existsSync(comp.hyperframesJson)) {
    await writeFile(
      comp.hyperframesJson,
      `${JSON.stringify(buildHyperframesProjectConfig(), null, 2)}\n`,
      "utf8",
    );
  }

  return {
    context,
    baseVersionId: base.node.id,
    baseVideoPath: base.videoPath,
  };
}

export interface InitHyperframesCompositionOptions {
  workspaceDir: string;
  name?: string;
  template?: HyperframesTemplate;
  baseVersionId?: string;
  width?: number;
  height?: number;
  quality?: "working" | "source";
  durationSec?: number;
  fps?: number;
  force?: boolean;
}

export interface InitHyperframesCompositionResult {
  workspaceDir: string;
  compositionName: string;
  compositionDir: string;
  indexHtmlPath: string;
  contextJsonPath: string;
  template: HyperframesTemplate;
  baseVersionId: string;
  context: HyperframesContextDocument;
}

export async function initHyperframesComposition(
  options: InitHyperframesCompositionOptions,
): Promise<InitHyperframesCompositionResult> {
  const ws = path.resolve(options.workspaceDir);
  await ensureWorkspaceLayout(ws);
  const name = sanitizeCompositionName(
    options.name ?? DEFAULT_COMPOSITION_NAME,
  );
  const template = options.template ?? DEFAULT_HYPERFRAMES_TEMPLATE;
  const comp = compositionPaths(ws, name);

  if (existsSync(comp.indexHtml) && !options.force) {
    throw new Error(compositionAlreadyExistsError(name));
  }

  const { context, baseVersionId } = await buildAndWriteContext({
    workspaceDir: ws,
    compositionName: name,
    baseVersionId: options.baseVersionId,
    widthOverride: options.width,
    heightOverride: options.height,
    quality: options.quality,
    fpsOverride: options.fps,
    durationMsOverride:
      options.durationSec !== undefined
        ? Math.round(options.durationSec * 1000)
        : undefined,
  });

  const html = renderHyperframesTemplateHtml(template, context);
  await writeFile(comp.indexHtml, html, "utf8");
  await writeFile(
    comp.hyperframesJson,
    `${JSON.stringify(buildHyperframesProjectConfig(), null, 2)}\n`,
    "utf8",
  );

  return {
    workspaceDir: ws,
    compositionName: name,
    compositionDir: comp.dir,
    indexHtmlPath: comp.indexHtml,
    contextJsonPath: comp.contextJson,
    template,
    baseVersionId,
    context,
  };
}

export interface SyncHyperframesContextOptions {
  workspaceDir: string;
  name?: string;
  baseVersionId?: string;
}

export interface SyncHyperframesContextResult {
  workspaceDir: string;
  compositionName: string;
  compositionDir: string;
  contextJsonPath: string;
  baseVersionId: string;
  context: HyperframesContextDocument;
}

export async function syncHyperframesContext(
  options: SyncHyperframesContextOptions,
): Promise<SyncHyperframesContextResult> {
  const ws = path.resolve(options.workspaceDir);
  const name = sanitizeCompositionName(
    options.name ?? DEFAULT_COMPOSITION_NAME,
  );
  const comp = compositionPaths(ws, name);
  if (!existsSync(comp.dir)) {
    throw new Error(
      `Composition \`${name}\` does not exist. Run \`shilp hf init\` first.`,
    );
  }

  const { context, baseVersionId } = await buildAndWriteContext({
    workspaceDir: ws,
    compositionName: name,
    baseVersionId: options.baseVersionId,
  });

  return {
    workspaceDir: ws,
    compositionName: name,
    compositionDir: comp.dir,
    contextJsonPath: comp.contextJson,
    baseVersionId,
    context,
  };
}

export async function readHyperframesFile(options: {
  workspaceDir: string;
  name?: string;
  filePath: string;
}): Promise<{ filePath: string; content: string }> {
  const name = sanitizeCompositionName(
    options.name ?? DEFAULT_COMPOSITION_NAME,
  );
  const safePath = await assertSafeCompositionFilePath(
    options.workspaceDir,
    name,
    options.filePath,
  );
  const content = await readFile(safePath, "utf8");
  return { filePath: safePath, content };
}

export async function writeHyperframesFile(options: {
  workspaceDir: string;
  name?: string;
  filePath: string;
  content: string;
}): Promise<{ filePath: string; bytes: number }> {
  const name = sanitizeCompositionName(
    options.name ?? DEFAULT_COMPOSITION_NAME,
  );
  const safePath = await assertSafeCompositionFilePath(
    options.workspaceDir,
    name,
    options.filePath,
  );
  await mkdir(path.dirname(safePath), { recursive: true });
  await writeFile(safePath, options.content, "utf8");
  return {
    filePath: safePath,
    bytes: Buffer.byteLength(options.content, "utf8"),
  };
}

export interface CheckHyperframesOptions {
  workspaceDir: string;
  name?: string;
  mode?: HyperframesRenderMode;
  runner?: HyperframesRunner;
}

export interface CheckHyperframesResult {
  workspaceDir: string;
  compositionName: string;
  compositionDir: string;
  ok: boolean;
  lint: HyperframesCheckSummary;
  check: HyperframesCheckSummary;
}

export async function checkHyperframesComposition(
  options: CheckHyperframesOptions,
): Promise<CheckHyperframesResult> {
  const ws = path.resolve(options.workspaceDir);
  const name = sanitizeCompositionName(
    options.name ?? DEFAULT_COMPOSITION_NAME,
  );
  const comp = compositionPaths(ws, name);
  if (!existsSync(comp.indexHtml)) {
    throw new Error(
      `Composition \`${name}\` has no index.html at ${comp.indexHtml}. Run \`shilp hf init\` first.`,
    );
  }

  const runner = options.runner ?? defaultHyperframesRunner;
  const lint = await runner.lint(comp.dir);
  const check = await runner.check(comp.dir, { mode: options.mode });

  return {
    workspaceDir: ws,
    compositionName: name,
    compositionDir: comp.dir,
    ok: lint.ok && check.ok,
    lint,
    check,
  };
}

export async function previewHyperframesComposition(options: {
  workspaceDir: string;
  name?: string;
  port?: number;
  runner?: HyperframesRunner;
}): Promise<void> {
  const ws = path.resolve(options.workspaceDir);
  const name = sanitizeCompositionName(
    options.name ?? DEFAULT_COMPOSITION_NAME,
  );
  const comp = compositionPaths(ws, name);
  if (!existsSync(comp.indexHtml)) {
    throw new Error(
      `Composition \`${name}\` has no index.html at ${comp.indexHtml}. Run \`shilp hf init\` first.`,
    );
  }
  const runner = options.runner ?? defaultHyperframesRunner;
  await runner.preview({ compositionDir: comp.dir, port: options.port });
}

export interface RenderHyperframesOptions {
  workspaceDir: string;
  name?: string;
  mode?: HyperframesRenderMode;
  quality?: "working" | "source";
  baseVersionId?: string;
  outputPath?: string;
  preserveBaseAudio?: boolean;
  skipCheck?: boolean;
  commit?: boolean;
  label?: string;
  reason?: string;
  prompt?: string;
  allowedOutputPaths?: string[];
  runner?: HyperframesRunner;
}

export interface RenderHyperframesResult {
  workspaceDir: string;
  compositionName: string;
  compositionDir: string;
  mode: HyperframesRenderMode;
  baseVersionId: string;
  outputPath: string;
  durationMs: number;
  width: number;
  height: number;
  preservedBaseAudio: boolean;
  skippedCheck: boolean;
  versionId?: string;
  parentId?: string;
  currentOutputPath?: string;
  exportedOutputPath?: string;
}

export async function renderHyperframesComposition(
  options: RenderHyperframesOptions,
): Promise<RenderHyperframesResult> {
  await assertFfmpegAvailable();
  const ws = path.resolve(options.workspaceDir);
  const paths = await ensureWorkspaceLayout(ws);
  const name = sanitizeCompositionName(
    options.name ?? DEFAULT_COMPOSITION_NAME,
  );
  const mode: HyperframesRenderMode = options.mode ?? "overlay";
  const comp = compositionPaths(ws, name);

  if (!existsSync(comp.indexHtml)) {
    throw new Error(
      `Composition \`${name}\` has no index.html at ${comp.indexHtml}. Run \`shilp hf init\` first.`,
    );
  }

  const base = await resolveBaseVersion(ws, options.baseVersionId);
  const maxShortEdge =
    options.quality === "source" ? 0 : DEFAULT_WORKING_MAX_SHORT_EDGE;
  await syncCompositionMediaLinks(ws, name, base.videoPath, { maxShortEdge });

  const runner = options.runner ?? defaultHyperframesRunner;

  if (!options.skipCheck) {
    const checkRes = await checkHyperframesComposition({
      workspaceDir: ws,
      name,
      mode,
      runner,
    });
    if (!checkRes.ok) {
      const summary = JSON.stringify(
        {
          lintErrors: checkRes.lint.errorCount,
          checkErrors: checkRes.check.errorCount,
          lintFindings: checkRes.lint.findings.slice(0, 10),
          checkFindings: checkRes.check.findings.slice(0, 10),
        },
        null,
        2,
      );
      throw new Error(
        `HyperFrames check failed for composition \`${name}\`:\n${summary}`,
      );
    }
  }

  const willCommit = shouldCommitRender(ws, {
    commit: options.commit,
    outputPath: options.outputPath,
    defaultCommit: true,
  });

  const validatedExplicitOut = options.outputPath
    ? await assertSafeWorkspaceOutputPath({
        workspaceDir: ws,
        outputPath: options.outputPath,
        inputPaths: [base.videoPath],
        allowedOutputPaths: options.allowedOutputPaths,
      })
    : undefined;

  const defaultNonCommitOut = path.join(paths.outputDir, `hyperframes-${name}.mp4`);
  const renderTarget = willCommit
    ? createStagingOutputPath(ws, `hf-${name}`)
    : (validatedExplicitOut ??
      (await assertSafeWorkspaceOutputPath({
        workspaceDir: ws,
        outputPath: defaultNonCommitOut,
        inputPaths: [base.videoPath],
        allowedOutputPaths: options.allowedOutputPaths,
      })));

  const baseMeta = await probeVideoMetadata(base.videoPath, {
    requireAudio: false,
  });
  const targetFps = Math.max(1, Math.round(baseMeta.fps || 30));
  const htmlDims = parseCompositionDimensionsFromHtml(comp.indexHtml);
  const canvasWidth = htmlDims.width ?? baseMeta.width;
  const canvasHeight = htmlDims.height ?? baseMeta.height;
  const safeThreads = computeSafeFfmpegThreads();

  let preservedBaseAudio = false;

  if (mode === "overlay") {
    const tempOverlayMov = createStagingOutputPath(
      ws,
      `hf-overlay-${name}`,
      ".mov",
    );
    try {
      await runner.render({
        compositionDir: comp.dir,
        outputPath: tempOverlayMov,
        format: "mov",
        fps: targetFps,
        width: canvasWidth,
        height: canvasHeight,
      });

      const targetDims = computeWorkingDimensions(
        baseMeta.width,
        baseMeta.height,
        maxShortEdge,
      );
      const baseChain = targetDims.scaled
        ? `[0:v]scale=${targetDims.width}:${targetDims.height}:flags=lanczos,setsar=1[base]`
        : null;
      const baseLabel = baseChain ? "[base]" : "[0:v]";
      const ovNeedsScale =
        canvasWidth !== targetDims.width || canvasHeight !== targetDims.height;
      const ovChain = ovNeedsScale
        ? `[1:v]scale=${targetDims.width}:${targetDims.height}:flags=lanczos[ov]`
        : null;
      const ovLabel = ovChain ? "[ov]" : "[1:v]";
      const filterComplex = [
        ...(baseChain ? [baseChain] : []),
        ...(ovChain ? [ovChain] : []),
        `${baseLabel}${ovLabel}overlay=0:0:shortest=0:eof_action=pass:format=auto[vout]`,
      ].join(";");

      const ffmpegArgs = [
        "-nostdin",
        "-y",
        "-v",
        "error",
        "-threads",
        String(safeThreads),
        "-i",
        path.resolve(base.videoPath),
        "-i",
        path.resolve(tempOverlayMov),
        "-filter_complex",
        filterComplex,
        "-map",
        "[vout]",
      ];

      if (baseMeta.hasAudio) {
        ffmpegArgs.push("-map", "0:a:0", "-c:a", "copy");
        preservedBaseAudio = true;
      } else {
        ffmpegArgs.push("-an");
      }

      ffmpegArgs.push(
        "-c:v",
        "libx264",
        "-threads",
        String(safeThreads),
        "-preset",
        "fast",
        "-crf",
        "18",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        renderTarget,
      );

      await runProcess("ffmpeg", ffmpegArgs);
    } catch (err) {
      if (willCommit) {
        await rm(renderTarget, { force: true }).catch(() => {});
      }
      throw err;
    } finally {
      await rm(tempOverlayMov, { force: true }).catch(() => {});
    }
  } else {
    const rawCompMp4 = createStagingOutputPath(ws, `hf-comp-${name}`, ".mp4");
    try {
      await runner.render({
        compositionDir: comp.dir,
        outputPath: rawCompMp4,
        format: "mp4",
        fps: targetFps,
        width: canvasWidth,
        height: canvasHeight,
      });

      const rawMeta = await probeVideoMetadata(rawCompMp4, {
        requireAudio: false,
      });
      const durationClose =
        Math.abs(rawMeta.durationMs - baseMeta.durationMs) <= 100;
      const shouldPreserve =
        options.preserveBaseAudio !== false && baseMeta.hasAudio && durationClose;

      if (shouldPreserve) {
        await runProcess("ffmpeg", [
          "-nostdin",
          "-y",
          "-v",
          "error",
          "-i",
          path.resolve(rawCompMp4),
          "-i",
          path.resolve(base.videoPath),
          "-map",
          "0:v:0",
          "-map",
          "1:a:0",
          "-c:v",
          "copy",
          "-c:a",
          "copy",
          "-movflags",
          "+faststart",
          renderTarget,
        ]);
        preservedBaseAudio = true;
      } else {
        await copyFile(rawCompMp4, renderTarget);
      }
    } catch (err) {
      if (willCommit) {
        await rm(renderTarget, { force: true }).catch(() => {});
      }
      throw err;
    } finally {
      await rm(rawCompMp4, { force: true }).catch(() => {});
    }
  }

  if (willCommit) {
    try {
      const committed = await commitRenderedVersion({
        workspaceDir: ws,
        parentId: base.node.id,
        kind: "hyperframes",
        stagedVideoPath: renderTarget,
        exportOutputPath: validatedExplicitOut,
        label: options.label,
        reason:
          options.reason ?? `HyperFrames ${mode} render (${name})`,
        prompt: options.prompt,
        compositionSnapshotDir: comp.dir,
        compositionName: name,
        compositionMode: mode,
      });

      const outMeta = await probeVideoMetadata(committed.videoPath, {
        requireAudio: false,
      });

      return {
        workspaceDir: ws,
        compositionName: name,
        compositionDir: comp.dir,
        mode,
        baseVersionId: base.node.id,
        outputPath: committed.videoPath,
        durationMs: outMeta.durationMs,
        width: outMeta.width,
        height: outMeta.height,
        preservedBaseAudio,
        skippedCheck: Boolean(options.skipCheck),
        versionId: committed.node.id,
        parentId: base.node.id,
        currentOutputPath: committed.currentOutputPath,
        ...(committed.exportedOutputPath
          ? { exportedOutputPath: committed.exportedOutputPath }
          : {}),
      };
    } catch (err) {
      await rm(renderTarget, { force: true }).catch(() => {});
      throw err;
    }
  }

  const outMeta = await probeVideoMetadata(renderTarget, {
    requireAudio: false,
  });

  return {
    workspaceDir: ws,
    compositionName: name,
    compositionDir: comp.dir,
    mode,
    baseVersionId: base.node.id,
    outputPath: renderTarget,
    durationMs: outMeta.durationMs,
    width: outMeta.width,
    height: outMeta.height,
    preservedBaseAudio,
    skippedCheck: Boolean(options.skipCheck),
  };
}
