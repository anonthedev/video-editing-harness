import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  readProjectManifest,
  readSourceClipsDocument,
  readVersionTree,
  workspacePaths,
} from "@shilp/core";
import type { StudioLauncherProjectItem } from "../shared/types.js";

interface RecentProjectEntry {
  workspaceDir: string;
  lastOpenedAt: string;
}

interface RecentProjectsFile {
  version: 1;
  projects: RecentProjectEntry[];
}

export function resolveShilpHomeDir(): string {
  return path.resolve(process.env.SHILP_HOME || path.join(os.homedir(), ".shilp"));
}

export function recentProjectsFilePath(): string {
  return path.join(resolveShilpHomeDir(), "projects.json");
}

async function readRecentEntries(): Promise<RecentProjectEntry[]> {
  const filePath = recentProjectsFilePath();
  if (!existsSync(filePath)) {
    return [];
  }
  try {
    const parsed = JSON.parse(
      await readFile(filePath, "utf8"),
    ) as Partial<RecentProjectsFile>;
    if (!Array.isArray(parsed.projects)) {
      return [];
    }
    return parsed.projects.filter(
      (p): p is RecentProjectEntry =>
        Boolean(p && typeof p.workspaceDir === "string" && typeof p.lastOpenedAt === "string"),
    );
  } catch {
    return [];
  }
}

async function writeRecentEntries(entries: RecentProjectEntry[]): Promise<void> {
  const filePath = recentProjectsFilePath();
  await mkdir(path.dirname(filePath), { recursive: true });
  const payload: RecentProjectsFile = {
    version: 1,
    projects: entries.slice(0, 40),
  };
  await writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

export async function recordRecentProject(workspaceDir: string): Promise<void> {
  const abs = path.resolve(workspaceDir);
  const existing = await readRecentEntries();
  const filtered = existing.filter((e) => path.resolve(e.workspaceDir) !== abs);
  filtered.unshift({
    workspaceDir: abs,
    lastOpenedAt: new Date().toISOString(),
  });
  await writeRecentEntries(filtered);
}

export async function removeRecentProject(workspaceDir: string): Promise<void> {
  const abs = path.resolve(workspaceDir);
  const existing = await readRecentEntries();
  const filtered = existing.filter((e) => path.resolve(e.workspaceDir) !== abs);
  await writeRecentEntries(filtered);
}

export function sanitizeProjectFolderName(rawName: string): string {
  const trimmed = rawName.trim();
  if (!trimmed) {
    throw new Error("Project folder name is required.");
  }
  if (trimmed.includes("/") || trimmed.includes("\\") || trimmed.includes("..")) {
    throw new Error(
      "Project folder name must be a single folder name without path separators.",
    );
  }
  const clean = trimmed
    .replace(/[^a-zA-Z0-9._ -]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  if (!clean || clean === "." || clean === "..") {
    throw new Error("Invalid project folder name.");
  }
  return clean;
}

function looksLikeWorkspaceDir(dirPath: string): boolean {
  const p = workspacePaths(dirPath);
  return (
    existsSync(p.projectJson) ||
    existsSync(p.studioDb) ||
    existsSync(p.sourcesJson) ||
    existsSync(p.versionsJson)
  );
}

async function inspectProjectSummary(
  workspaceDir: string,
  source: "recent" | "discovered",
  fallbackUpdatedAt?: string,
): Promise<StudioLauncherProjectItem | null> {
  const abs = path.resolve(workspaceDir);
  if (!existsSync(abs)) {
    return null;
  }
  const dirStat = await stat(abs).catch(() => null);
  if (!dirStat || !dirStat.isDirectory()) {
    return null;
  }

  const p = workspacePaths(abs);
  const hasProject = existsSync(p.projectJson);
  const manifest = hasProject
    ? await readProjectManifest(abs).catch(() => null)
    : null;
  const tree = hasProject
    ? await readVersionTree(abs).catch(() => undefined)
    : undefined;
  const sourcesDoc = await readSourceClipsDocument(abs).catch(() => undefined);

  const headNode = tree?.nodes.find((n) => n.id === tree.headId) ?? tree?.nodes[0];
  const durationMs =
    headNode?.metadata.durationMs ?? manifest?.metadata.durationMs ?? 0;
  const width = headNode?.metadata.width ?? manifest?.metadata.width;
  const height = headNode?.metadata.height ?? manifest?.metadata.height;
  const updatedAt =
    fallbackUpdatedAt ??
    headNode?.createdAt ??
    sourcesDoc?.updatedAt ??
    manifest?.updatedAt ??
    dirStat.mtime.toISOString();

  return {
    name: path.basename(abs),
    workspaceDir: abs,
    isEmpty: !manifest,
    versionCount: tree?.nodes.length ?? 0,
    headId: tree?.headId ?? null,
    clipCount: sourcesDoc?.clips.length ?? (manifest ? 1 : 0),
    durationMs,
    ...(width ? { width } : {}),
    ...(height ? { height } : {}),
    updatedAt,
    source,
  };
}

/**
 * Lists recent projects from `~/.shilp/projects.json` merged with any workspaces
 * auto-discovered in `scanDirs` (defaults to current working directory).
 */
export async function listLauncherProjects(
  scanDirs: string[] = [process.cwd()],
): Promise<StudioLauncherProjectItem[]> {
  const recent = await readRecentEntries();
  const seen = new Set<string>();
  const items: StudioLauncherProjectItem[] = [];

  for (const entry of recent) {
    const abs = path.resolve(entry.workspaceDir);
    if (seen.has(abs)) continue;
    const summary = await inspectProjectSummary(abs, "recent", entry.lastOpenedAt);
    if (summary) {
      seen.add(abs);
      items.push(summary);
    }
  }

  for (const dir of scanDirs) {
    const absDir = path.resolve(dir);
    if (!existsSync(absDir)) continue;
    const entries = await readdir(absDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules") {
        continue;
      }
      const candidate = path.join(absDir, entry.name);
      if (seen.has(candidate)) continue;
      if (
        !entry.name.endsWith(".shilp") &&
        !entry.name.endsWith(".veh") &&
        !looksLikeWorkspaceDir(candidate)
      ) {
        continue;
      }
      const summary = await inspectProjectSummary(candidate, "discovered");
      if (summary) {
        seen.add(candidate);
        items.push(summary);
      }
    }
  }

  items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return items;
}
