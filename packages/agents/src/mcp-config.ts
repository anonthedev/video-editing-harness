import { existsSync } from "node:fs";
import { mkdir, readFile, rmdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Temporarily writes a workspace-scoped config file (for example `.cursor/mcp.json`
 * or `.factory/mcp.json`) for the duration of a single agent run and restores any
 * pre-existing file (or removes the temporary file and empty newly created parent
 * directories) once the run finishes or aborts.
 */
export async function withScopedWorkspaceFile<T>(
  filePath: string,
  content: string,
  fn: () => Promise<T>,
): Promise<T> {
  const absPath = path.resolve(filePath);
  const hadFile = existsSync(absPath);
  const previousContent = hadFile ? await readFile(absPath) : null;

  // Record which parent directories did not exist before mkdir.
  const createdDirs: string[] = [];
  let cursor = path.dirname(absPath);
  while (cursor && cursor !== path.dirname(cursor) && !existsSync(cursor)) {
    createdDirs.push(cursor);
    cursor = path.dirname(cursor);
  }

  await mkdir(path.dirname(absPath), { recursive: true });
  await writeFile(absPath, content, "utf8");

  try {
    return await fn();
  } finally {
    try {
      if (hadFile && previousContent !== null) {
        await writeFile(absPath, previousContent);
      } else {
        await rm(absPath, { force: true });
        for (const dir of createdDirs) {
          try {
            await rmdir(dir);
          } catch {
            // Directory is non-empty or already removed; stop climbing.
            break;
          }
        }
      }
    } catch {
      // Best-effort cleanup; never mask the primary run result/error.
    }
  }
}

export function buildStandardMcpConfigJson(
  command: string,
  args: string[],
  includeTypeStdio = false,
): string {
  const serverEntry = includeTypeStdio
    ? { type: "stdio", command, args }
    : { command, args };
  return `${JSON.stringify({ mcpServers: { shilp: serverEntry } }, null, 2)}\n`;
}
