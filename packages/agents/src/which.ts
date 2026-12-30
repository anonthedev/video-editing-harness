import { accessSync, constants } from "node:fs";
import path from "node:path";

function isExecutable(candidate: string): boolean {
  try {
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findExecutableOnPath(
  binaryName: string,
  pathEnv = process.env.PATH ?? "",
): string | null {
  if (!binaryName) {
    return null;
  }
  if (binaryName.includes(path.sep) || binaryName.includes("/")) {
    return isExecutable(binaryName) ? binaryName : null;
  }

  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const exts =
    process.platform === "win32"
      ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM")
          .split(";")
          .filter(Boolean)
      : [""];

  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${binaryName}${ext}`);
      if (isExecutable(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

export function findFirstExecutableOnPath(
  binaryNames: readonly string[],
  pathEnv = process.env.PATH ?? "",
): { binary: string; resolvedPath: string } | null {
  for (const binary of binaryNames) {
    const resolvedPath = findExecutableOnPath(binary, pathEnv);
    if (resolvedPath) {
      return { binary, resolvedPath };
    }
  }
  return null;
}
