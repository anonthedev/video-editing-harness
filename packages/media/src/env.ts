import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SHILP_REPO_ROOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

/**
 * Loads KEY=VALUE pairs from a .env file into process.env without overriding
 * variables that are already set in the environment.
 * When `searchDirs` is omitted, falls back to `[process.cwd(), SHILP_REPO_ROOT_DIR]`.
 * When `searchDirs` is explicitly provided, only those directories are searched.
 */
export function loadDotEnv(searchDirs?: string[]): void {
  const seen = new Set<string>();
  const dirsToSearch = searchDirs ?? [process.cwd(), SHILP_REPO_ROOT_DIR];

  for (const dir of dirsToSearch) {
    let current = path.resolve(dir);
    for (let depth = 0; depth < 6; depth++) {
      const envPath = path.join(current, ".env");
      if (!seen.has(envPath) && existsSync(envPath)) {
        seen.add(envPath);
        const content = readFileSync(envPath, "utf8");
        parseAndApplyEnv(content);
        return;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        break;
      }
      current = parent;
    }
  }
}

export function parseAndApplyEnv(content: string): void {
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

export const MISSING_DEEPGRAM_KEY_ERROR =
  "DEEPGRAM_API_KEY is missing. Set it in .env or your environment.";
export const MISSING_PIXABAY_KEY_ERROR =
  "PIXABAY_API_KEY is missing. Set it in .env or your environment.";
export const MISSING_PEXELS_KEY_ERROR =
  "PEXELS_API_KEY is missing. Set it in .env or your environment.";
export const MISSING_STOCK_KEY_ERROR =
  "No stock B-roll API key found. Set PIXABAY_API_KEY or PEXELS_API_KEY in .env or your environment.";
export const MISSING_ELEVENLABS_KEY_ERROR =
  "ELEVENLABS_API_KEY is missing. Set it in .env or your environment.";

export function tryResolveEnvKey(
  keyName: string,
  searchDirs?: string[],
): string | undefined {
  if (!process.env[keyName]?.trim()) {
    loadDotEnv(searchDirs);
  }
  const value = process.env[keyName]?.trim();
  return value ? value : undefined;
}

export function resolveDeepgramApiKey(searchDirs?: string[]): string {
  const key = tryResolveEnvKey("DEEPGRAM_API_KEY", searchDirs);
  if (!key) {
    throw new Error(MISSING_DEEPGRAM_KEY_ERROR);
  }
  return key;
}

export function resolvePixabayApiKey(searchDirs?: string[]): string {
  const key = tryResolveEnvKey("PIXABAY_API_KEY", searchDirs);
  if (!key) {
    throw new Error(MISSING_PIXABAY_KEY_ERROR);
  }
  return key;
}

export function resolvePexelsApiKey(searchDirs?: string[]): string {
  const key = tryResolveEnvKey("PEXELS_API_KEY", searchDirs);
  if (!key) {
    throw new Error(MISSING_PEXELS_KEY_ERROR);
  }
  return key;
}

export function hasElevenLabsApiKey(searchDirs?: string[]): boolean {
  return Boolean(tryResolveEnvKey("ELEVENLABS_API_KEY", searchDirs));
}

export function resolveElevenLabsApiKey(searchDirs?: string[]): string {
  const key = tryResolveEnvKey("ELEVENLABS_API_KEY", searchDirs);
  if (!key) {
    throw new Error(MISSING_ELEVENLABS_KEY_ERROR);
  }
  return key;
}
