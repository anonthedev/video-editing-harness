import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, mkdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { readProjectManifest, workspacePaths } from "@shilp/core";
import {
  assertFfmpegAvailable,
  computeSafeFfmpegThreads,
  MISSING_FFMPEG_ERROR,
} from "./ffmpeg.js";
import {
  commitRenderedVersion,
  createStagingOutputPath,
  resolveBaseVersion,
  shouldCommitRender,
} from "./versions.js";

export const FFMPEG_OUTPUT_OUTSIDE_WORKSPACE_ERROR =
  "Refusing to write outside the workspace directory.";
export const FFMPEG_PROTECTED_PATH_ERROR =
  "Refusing to overwrite source footage, an input file, or protected workspace metadata.";
export const FFPROBE_WRITE_FLAG_ERROR =
  "ffprobe is read-only; file-writing flags are not allowed.";

const MAX_CAPTURED_CHARS = 256 * 1024;
const MAX_ERROR_CHARS = 4000;

/**
 * Known FFmpeg boolean (no-argument) flags so positional argument detection
 * does not misclassify an argument after a boolean flag as that flag's value.
 */
const FFMPEG_BOOLEAN_FLAGS = new Set<string>([
  "-y",
  "-n",
  "-nostdin",
  "-stdin",
  "-hide_banner",
  "-stats",
  "-nostats",
  "-vn",
  "-an",
  "-sn",
  "-dn",
  "-shortest",
  "-re",
  "-accurate_seek",
  "-noaccurate_seek",
  "-copyts",
  "-start_at_zero",
  "-ignore_unknown",
  "-copy_unknown",
  "-fix_sub_duration",
  "-nofix_sub_duration",
  "-benchmark",
  "-benchmark_all",
  "-deinterlace",
  "-psnr",
  "-bitexact",
  "-apad",
  "-autorotate",
  "-noautorotate",
  "-autoscale",
  "-noautoscale",
  "-copyinkf",
  "-neg_linesizes",
  "-recast_media",
  "-xerror",
  "-dump",
  "-hex",
  "-report",
  "-vstats",
]);

/**
 * Flags that write sidecar files to disk outside the validated output path.
 */
const BLOCKED_FFMPEG_FLAGS = new Set<string>([
  "-report",
  "-vstats",
  "-vstats_file",
  "-sdp_file",
  "-passlogfile",
  "-progress",
  "-dump_attachment",
]);

const BLOCKED_FFPROBE_FLAGS = new Set<string>([
  "-o",
  "-output",
  "-report",
]);

function hasBlockedOutputProtocol(rawOutput: string): boolean {
  // Reject any ffmpeg URL/protocol scheme (e.g. file:, tee:, pipe:, http://)
  // while permitting single-letter drive prefixes if ever used on Windows.
  return /^[a-zA-Z][a-zA-Z0-9+.-]+:/.test(rawOutput);
}

function baseFlagName(flag: string): string {
  const colonIdx = flag.indexOf(":");
  return colonIdx === -1 ? flag : flag.slice(0, colonIdx);
}

function isBooleanFfmpegFlag(flag: string): boolean {
  const base = baseFlagName(flag);
  if (FFMPEG_BOOLEAN_FLAGS.has(flag) || FFMPEG_BOOLEAN_FLAGS.has(base)) {
    return true;
  }
  return base.startsWith("-no") && base.length > 3;
}

function isVirtualInputOrProtocol(value: string): boolean {
  if (value === "-" || value.startsWith("pipe:")) {
    return true;
  }
  // Matches e.g. lavfi virtual sources or URLs like http://, concat:, color=...
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value);
}

function isSubPath(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(parentDir, candidatePath);
  return rel !== "" && rel !== "." && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function isSameOrSubPath(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(parentDir, candidatePath);
  return rel === "" || rel === "." || (!rel.startsWith("..") && !path.isAbsolute(rel));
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

function appendCapped(
  chunks: string[],
  currentLen: number,
  incoming: string,
  limit: number,
): { len: number; truncated: boolean } {
  if (currentLen >= limit) {
    return { len: currentLen, truncated: true };
  }
  const remaining = limit - currentLen;
  if (incoming.length <= remaining) {
    chunks.push(incoming);
    return { len: currentLen + incoming.length, truncated: false };
  }
  chunks.push(incoming.slice(0, remaining));
  return { len: limit, truncated: true };
}

async function spawnCaptured(
  command: string,
  args: string[],
  cwd?: string,
): Promise<{ stdout: string; stderr: string; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const stdoutParts: string[] = [];
    const stderrParts: string[] = [];
    let stdoutLen = 0;
    let stderrLen = 0;
    let truncated = false;

    child.stdout.on("data", (chunk: Buffer) => {
      const res = appendCapped(
        stdoutParts,
        stdoutLen,
        chunk.toString("utf8"),
        MAX_CAPTURED_CHARS,
      );
      stdoutLen = res.len;
      if (res.truncated) {
        truncated = true;
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      const res = appendCapped(
        stderrParts,
        stderrLen,
        chunk.toString("utf8"),
        MAX_CAPTURED_CHARS,
      );
      stderrLen = res.len;
      if (res.truncated) {
        truncated = true;
      }
    });

    child.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") {
        reject(new Error(MISSING_FFMPEG_ERROR));
        return;
      }
      reject(err);
    });

    child.on("close", (code) => {
      const stdout = stdoutParts.join("");
      const stderr = stderrParts.join("");
      if (code !== 0) {
        const detail = (stderr || stdout).trim().slice(-MAX_ERROR_CHARS);
        reject(
          new Error(
            `${command} exited with code ${code}${detail ? `: ${detail}` : ""}`,
          ),
        );
        return;
      }
      resolve({ stdout, stderr, truncated });
    });
  });
}

export interface RunGuardedFfprobeOptions {
  args: string[];
  workspaceDir?: string;
}

export interface RunGuardedFfprobeResult {
  command: string[];
  stdout: string;
  stderr: string;
  truncated: boolean;
}

export function validateFfprobeArgs(args: string[]): void {
  if (args.length === 0) {
    throw new Error("ffprobe requires at least one argument.");
  }
  for (const arg of args) {
    const base = baseFlagName(arg);
    if (BLOCKED_FFPROBE_FLAGS.has(arg) || BLOCKED_FFPROBE_FLAGS.has(base)) {
      throw new Error(`${FFPROBE_WRITE_FLAG_ERROR} Blocked flag: ${arg}`);
    }
  }
}

export async function runGuardedFfprobe(
  options: RunGuardedFfprobeOptions,
): Promise<RunGuardedFfprobeResult> {
  await assertFfmpegAvailable();
  validateFfprobeArgs(options.args);

  const cwd = options.workspaceDir
    ? path.resolve(options.workspaceDir)
    : undefined;
  const result = await spawnCaptured("ffprobe", options.args, cwd);
  return {
    command: ["ffprobe", ...options.args],
    stdout: result.stdout,
    stderr: result.stderr,
    truncated: result.truncated,
  };
}

export interface RunGuardedFfmpegOptions {
  workspaceDir: string;
  args: string[];
  /**
   * Output file path inside workspaceDir (or an explicitly allowed output path).
   * Pass "-" only when running a null analysis pass with `-f null`.
   */
  outputPath: string;
  /**
   * Optional helper text files (e.g. concat lists or filtergraph scripts)
   * written into `<workspaceDir>/.cache/` before invoking ffmpeg.
   * Keys must be relative paths within `.cache/` without `..`.
   */
  tempFiles?: Record<string, string>;
  /**
   * Whether to pass `-y` (overwrite output inside workspace) or `-n`. Defaults to true.
   */
  overwrite?: boolean;
  /**
   * Additional absolute output paths explicitly permitted by the caller
   * (for example, CLI `--out <path>`). Source footage and `-i` inputs remain protected.
   */
  allowedOutputPaths?: string[];
  /**
   * When true (and outputPath is not "-" or inside .cache/), commits the rendered
   * output as a new `custom` version node in versions.json. Defaults to false.
   */
  commit?: boolean;
  baseVersionId?: string;
  label?: string;
  reason?: string;
  prompt?: string;
}

export interface RunGuardedFfmpegResult {
  workspaceDir: string;
  outputPath: string | null;
  command: string[];
  writtenTempFiles: string[];
  sizeBytes?: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  versionId?: string;
  parentId?: string;
  currentOutputPath?: string;
  exportedOutputPath?: string;
}

interface ParsedFfmpegArgs {
  cleanedArgs: string[];
  inputPaths: string[];
  hasNullMuxer: boolean;
  hasOverwriteFlag: boolean;
  hasNostdinFlag: boolean;
}

function parseAndInspectFfmpegArgs(
  rawArgs: string[],
  workspaceRoot: string,
  expectedOutputPath: string | null,
): ParsedFfmpegArgs {
  if (rawArgs.length === 0) {
    throw new Error("ffmpeg requires at least one argument.");
  }

  const inputPaths: string[] = [];
  const positionalIndices: number[] = [];
  let hasNullMuxer = false;
  let hasOverwriteFlag = false;
  let hasNostdinFlag = false;
  let nextInputIsVirtual = false;

  for (let i = 0; i < rawArgs.length; i++) {
    const token = rawArgs[i]!;

    if (token.startsWith("-") && token !== "-") {
      const base = baseFlagName(token);

      if (BLOCKED_FFMPEG_FLAGS.has(token) || BLOCKED_FFMPEG_FLAGS.has(base)) {
        throw new Error(
          `Blocked ffmpeg flag \`${token}\` because it writes sidecar files outside the validated output path.`,
        );
      }

      if (token === "-y" || token === "-n") {
        hasOverwriteFlag = true;
      }
      if (token === "-nostdin") {
        hasNostdinFlag = true;
      }

      if (isBooleanFfmpegFlag(token)) {
        continue;
      }

      if (i + 1 >= rawArgs.length) {
        throw new Error(`Missing value for ffmpeg flag: ${token}`);
      }

      const value = rawArgs[i + 1]!;
      i += 1;

      if (token === "-f") {
        const lower = value.toLowerCase();
        if (lower === "tee") {
          throw new Error(
            "Blocked ffmpeg muxer `-f tee` because it can write arbitrary output paths.",
          );
        }
        if (lower === "null") {
          hasNullMuxer = true;
        }
        if (lower === "lavfi") {
          nextInputIsVirtual = true;
        }
      } else if (token === "-i") {
        if (!nextInputIsVirtual && !isVirtualInputOrProtocol(value)) {
          inputPaths.push(path.resolve(workspaceRoot, value));
        }
        nextInputIsVirtual = false;
      }
    } else {
      positionalIndices.push(i);
    }
  }

  let cleanedArgs = [...rawArgs];

  if (positionalIndices.length > 0) {
    // Allow a single trailing positional argument ONLY if it matches outputPath
    // (a common habit when agents include the output path in both args and outputPath).
    const lastIdx = positionalIndices[positionalIndices.length - 1]!;
    const isSingleTrailing =
      positionalIndices.length === 1 && lastIdx === rawArgs.length - 1;
    const trailingToken = rawArgs[lastIdx]!;

    const matchesNull = expectedOutputPath === null && trailingToken === "-";
    const matchesOutput =
      expectedOutputPath !== null &&
      path.resolve(workspaceRoot, trailingToken) === expectedOutputPath;

    if (isSingleTrailing && (matchesNull || matchesOutput)) {
      cleanedArgs = rawArgs.slice(0, -1);
    } else {
      const unexpected = rawArgs[positionalIndices[0]!]!;
      throw new Error(
        `Unexpected positional argument \`${unexpected}\` in ffmpeg args. Pass the target output via \`outputPath\` instead.`,
      );
    }
  }

  return {
    cleanedArgs,
    inputPaths,
    hasNullMuxer,
    hasOverwriteFlag,
    hasNostdinFlag,
  };
}

async function collectProtectedPaths(
  workspaceRoot: string,
  inputPaths: string[],
): Promise<{ exact: Set<string>; protectedDirs: Set<string> }> {
  const exact = new Set<string>();
  const protectedDirs = new Set<string>();
  const paths = workspacePaths(workspaceRoot);

  const staticProtectedFiles = [
    paths.projectJson,
    paths.transcriptJson,
    paths.rmsJson,
    paths.vadJson,
    paths.facesJson,
    paths.reframeJson,
    paths.brollJson,
    paths.edlJson,
    paths.versionsJson,
    paths.currentOutputMp4,
  ];

  for (const file of staticProtectedFiles) {
    exact.add(path.resolve(file));
    exact.add(await resolveEffectiveRealPath(file));
  }

  protectedDirs.add(path.resolve(paths.revisionsDir));
  protectedDirs.add(await resolveEffectiveRealPath(paths.revisionsDir));
  protectedDirs.add(path.resolve(paths.versionsDir));
  protectedDirs.add(await resolveEffectiveRealPath(paths.versionsDir));

  for (const inputPath of inputPaths) {
    exact.add(path.resolve(inputPath));
    exact.add(await resolveEffectiveRealPath(inputPath));
  }

  if (existsSync(paths.projectJson)) {
    try {
      const manifest = await readProjectManifest(workspaceRoot);
      exact.add(path.resolve(manifest.sourcePath));
      exact.add(await resolveEffectiveRealPath(manifest.sourcePath));
    } catch {
      // Ignore malformed project.json when invoked on a bare scratch workspace.
    }
  }

  return { exact, protectedDirs };
}

async function resolveTempFilePath(
  cacheDir: string,
  relName: string,
): Promise<string> {
  if (!relName || path.isAbsolute(relName)) {
    throw new Error(
      `Invalid tempFiles key \`${relName}\`: must be a relative path inside .cache/.`,
    );
  }
  const absCache = path.resolve(cacheDir);
  const absFile = path.resolve(absCache, relName);
  if (!isSubPath(absCache, absFile)) {
    throw new Error(
      `Invalid tempFiles key \`${relName}\`: path escapes workspace .cache/.`,
    );
  }
  const realCache = await resolveEffectiveRealPath(absCache);
  const realFile = await resolveEffectiveRealPath(absFile);
  if (!isSubPath(realCache, realFile)) {
    throw new Error(
      `Invalid tempFiles key \`${relName}\`: symlink escapes workspace .cache/.`,
    );
  }
  return absFile;
}

export async function assertSafeWorkspaceOutputPath(params: {
  workspaceDir: string;
  outputPath: string;
  inputPaths?: string[];
  allowedOutputPaths?: string[];
}): Promise<string> {
  const workspaceRoot = path.resolve(params.workspaceDir);
  await mkdir(workspaceRoot, { recursive: true });

  const rawOutput = params.outputPath.trim();
  if (!rawOutput) {
    throw new Error("outputPath must be a non-empty file path.");
  }
  if (hasBlockedOutputProtocol(rawOutput)) {
    throw new Error(`Blocked ffmpeg output protocol in outputPath: ${rawOutput}`);
  }

  const absOutput = path.resolve(workspaceRoot, rawOutput);
  const realWorkspace = await realpath(workspaceRoot);
  const realOutput = await resolveEffectiveRealPath(absOutput);

  const allowedExternalReal = new Set<string>();
  for (const allowed of params.allowedOutputPaths ?? []) {
    const resolvedAllowed = path.resolve(allowed);
    allowedExternalReal.add(resolvedAllowed);
    allowedExternalReal.add(await resolveEffectiveRealPath(resolvedAllowed));
  }

  const insideWorkspace =
    isSubPath(workspaceRoot, absOutput) && isSubPath(realWorkspace, realOutput);
  const explicitlyAllowed =
    allowedExternalReal.has(absOutput) || allowedExternalReal.has(realOutput);

  if (!insideWorkspace && !explicitlyAllowed) {
    throw new Error(
      `${FFMPEG_OUTPUT_OUTSIDE_WORKSPACE_ERROR} Output \`${absOutput}\` must stay inside \`${workspaceRoot}\`.`,
    );
  }

  const { exact: protectedExact, protectedDirs } = await collectProtectedPaths(
    workspaceRoot,
    (params.inputPaths ?? []).map((p) => path.resolve(workspaceRoot, p)),
  );

  const hitsProtectedFile =
    protectedExact.has(absOutput) || protectedExact.has(realOutput);
  const hitsProtectedDir = [...protectedDirs].some(
    (dir) => isSameOrSubPath(dir, absOutput) || isSameOrSubPath(dir, realOutput),
  );

  if (hitsProtectedFile || hitsProtectedDir) {
    throw new Error(`${FFMPEG_PROTECTED_PATH_ERROR} Target: ${absOutput}`);
  }

  await mkdir(path.dirname(absOutput), { recursive: true });
  return absOutput;
}

export async function runGuardedFfmpeg(
  options: RunGuardedFfmpegOptions,
): Promise<RunGuardedFfmpegResult> {
  await assertFfmpegAvailable();

  const workspaceRoot = path.resolve(options.workspaceDir);
  const paths = workspacePaths(workspaceRoot);
  await mkdir(paths.root, { recursive: true });
  await mkdir(paths.cacheDir, { recursive: true });
  await mkdir(paths.outputDir, { recursive: true });

  const rawOutput = options.outputPath.trim();
  if (!rawOutput) {
    throw new Error("outputPath must be a non-empty file path or \"-\" for `-f null`.");
  }

  if (hasBlockedOutputProtocol(rawOutput)) {
    throw new Error(`Blocked ffmpeg output protocol in outputPath: ${rawOutput}`);
  }

  const isNullOutput = rawOutput === "-";
  const absOutput = isNullOutput
    ? null
    : path.resolve(workspaceRoot, rawOutput);

  const parsed = parseAndInspectFfmpegArgs(
    options.args,
    workspaceRoot,
    absOutput,
  );

  if (isNullOutput && !parsed.hasNullMuxer) {
    throw new Error(
      "outputPath \"-\" is only allowed when `-f null` is specified in args.",
    );
  }

  if (absOutput !== null) {
    const realWorkspace = await realpath(workspaceRoot);
    const realOutput = await resolveEffectiveRealPath(absOutput);

    const allowedExternalReal = new Set<string>();
    for (const allowed of options.allowedOutputPaths ?? []) {
      const resolvedAllowed = path.resolve(allowed);
      allowedExternalReal.add(resolvedAllowed);
      allowedExternalReal.add(await resolveEffectiveRealPath(resolvedAllowed));
    }

    const insideWorkspace =
      isSubPath(workspaceRoot, absOutput) && isSubPath(realWorkspace, realOutput);
    const explicitlyAllowed =
      allowedExternalReal.has(absOutput) || allowedExternalReal.has(realOutput);

    if (!insideWorkspace && !explicitlyAllowed) {
      throw new Error(
        `${FFMPEG_OUTPUT_OUTSIDE_WORKSPACE_ERROR} Output \`${absOutput}\` must stay inside \`${workspaceRoot}\`.`,
      );
    }

    const { exact: protectedExact, protectedDirs } = await collectProtectedPaths(
      workspaceRoot,
      parsed.inputPaths,
    );

    const hitsProtectedFile =
      protectedExact.has(absOutput) || protectedExact.has(realOutput);
    const hitsProtectedDir = [...protectedDirs].some(
      (dir) => isSameOrSubPath(dir, absOutput) || isSameOrSubPath(dir, realOutput),
    );

    if (hitsProtectedFile || hitsProtectedDir) {
      throw new Error(
        `${FFMPEG_PROTECTED_PATH_ERROR} Target: ${absOutput}`,
      );
    }

    await mkdir(path.dirname(absOutput), { recursive: true });
  }

  const writtenTempFiles: string[] = [];
  if (options.tempFiles) {
    for (const [relName, content] of Object.entries(options.tempFiles)) {
      const target = await resolveTempFilePath(paths.cacheDir, relName);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content, "utf8");
      writtenTempFiles.push(target);
    }
  }

  const willCommit =
    !isNullOutput &&
    shouldCommitRender(workspaceRoot, {
      commit: options.commit,
      outputPath: rawOutput,
      defaultCommit: false,
    });

  let baseParentId: string | undefined;
  let stagedPath: string | undefined;
  if (willCommit) {
    const base = await resolveBaseVersion(workspaceRoot, options.baseVersionId);
    baseParentId = base.node.id;
    const ext = path.extname(absOutput!) || ".mp4";
    stagedPath = createStagingOutputPath(workspaceRoot, "ffmpeg", ext);
  }

  const renderTarget = stagedPath ?? absOutput;

  const finalArgs: string[] = [];
  if (!parsed.hasNostdinFlag) {
    finalArgs.push("-nostdin");
  }
  if (!parsed.hasOverwriteFlag && !isNullOutput) {
    finalArgs.push(options.overwrite === false ? "-n" : "-y");
  }
  finalArgs.push(...parsed.cleanedArgs);
  const hasThreadsFlag = parsed.cleanedArgs.some(
    (arg) => arg === "-threads" || arg.startsWith("-threads:"),
  );
  if (!hasThreadsFlag && !isNullOutput) {
    finalArgs.push("-threads", String(computeSafeFfmpegThreads()));
  }
  finalArgs.push(renderTarget ?? "-");

  let result: { stdout: string; stderr: string; truncated: boolean };
  try {
    result = await spawnCaptured("ffmpeg", finalArgs, workspaceRoot);
  } catch (err) {
    if (stagedPath) {
      await rm(stagedPath, { force: true }).catch(() => {});
    }
    throw err;
  }

  if (willCommit && stagedPath && baseParentId) {
    try {
      const committed = await commitRenderedVersion({
        workspaceDir: workspaceRoot,
        parentId: baseParentId,
        kind: "custom",
        stagedVideoPath: stagedPath,
        exportOutputPath: absOutput ?? undefined,
        label: options.label,
        reason: options.reason ?? "Custom FFmpeg render",
        prompt: options.prompt,
      });
      const info = await stat(committed.videoPath);
      return {
        workspaceDir: workspaceRoot,
        outputPath: committed.videoPath,
        command: ["ffmpeg", ...finalArgs],
        writtenTempFiles,
        sizeBytes: info.size,
        stdout: result.stdout,
        stderr: result.stderr,
        truncated: result.truncated,
        versionId: committed.node.id,
        parentId: baseParentId,
        currentOutputPath: committed.currentOutputPath,
        ...(committed.exportedOutputPath
          ? { exportedOutputPath: committed.exportedOutputPath }
          : {}),
      };
    } catch (err) {
      await rm(stagedPath, { force: true }).catch(() => {});
      throw err;
    }
  }

  let sizeBytes: number | undefined;
  if (absOutput !== null && existsSync(absOutput)) {
    const info = await stat(absOutput);
    if (info.isFile()) {
      sizeBytes = info.size;
    }
  }

  return {
    workspaceDir: workspaceRoot,
    outputPath: absOutput,
    command: ["ffmpeg", ...finalArgs],
    writtenTempFiles,
    ...(sizeBytes !== undefined ? { sizeBytes } : {}),
    stdout: result.stdout,
    stderr: result.stderr,
    truncated: result.truncated,
  };
}
