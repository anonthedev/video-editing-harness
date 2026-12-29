import { accessSync, constants } from "node:fs";
import path from "node:path";

export function findExecutableOnPath(
  binaryName: string,
  pathEnv = process.env.PATH ?? "",
): string | null {
  if (!binaryName) {
    return null;
  }
  if (binaryName.includes(path.sep)) {
    try {
      accessSync(binaryName, constants.X_OK);
      return binaryName;
    } catch {
      return null;
    }
  }

  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, binaryName);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // keep searching
    }
  }
  return null;
}
