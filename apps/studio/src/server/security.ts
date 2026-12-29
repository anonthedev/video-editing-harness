import crypto from "node:crypto";
import type { ActiveStudioJob, StudioJobKind } from "../shared/types.js";

export const STUDIO_DEFAULT_HOST = "127.0.0.1";
export const STUDIO_DEFAULT_PORT = 4173;
export const STUDIO_CROSS_ORIGIN_ERROR =
  "Cross-origin studio mutations are not allowed.";
export const STUDIO_JOB_BUSY_ERROR =
  "Another workspace job is currently running.";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export class StudioHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "StudioHttpError";
    this.status = status;
  }
}

export function formatPortInUseError(port: number): string {
  return `Port \`${port}\` is already in use; pass \`--port <n>\` to choose another port.`;
}

export function assertLoopbackHost(host: string): "127.0.0.1" {
  const normalized = host.trim();
  if (normalized !== "127.0.0.1") {
    throw new StudioHttpError(
      400,
      `Studio server must bind strictly to \`127.0.0.1\` (received \`${host}\`).`,
    );
  }
  return "127.0.0.1";
}

export function isAllowedStudioOrigin(
  origin: string | null | undefined,
  port: number,
): boolean {
  if (!origin) {
    return true;
  }
  const trimmed = origin.trim();
  if (!trimmed) {
    return true;
  }
  return (
    trimmed === `http://127.0.0.1:${port}` ||
    trimmed === `http://localhost:${port}`
  );
}

export function assertSameOriginMutation(
  method: string,
  origin: string | null | undefined,
  port: number,
): void {
  if (!MUTATING_METHODS.has(method.toUpperCase())) {
    return;
  }
  if (!isAllowedStudioOrigin(origin, port)) {
    throw new StudioHttpError(403, STUDIO_CROSS_ORIGIN_ERROR);
  }
}

export interface AcquiredStudioJob {
  job: ActiveStudioJob;
  signal: AbortSignal;
  release: () => void;
}

export class WorkspaceJobLock {
  private current: {
    job: ActiveStudioJob;
    controller: AbortController;
  } | null = null;

  getActive(): ActiveStudioJob | null {
    return this.current ? { ...this.current.job } : null;
  }

  acquire(
    kind: StudioJobKind,
    label: string,
    cancellable = false,
  ): AcquiredStudioJob {
    if (this.current) {
      throw new StudioHttpError(409, STUDIO_JOB_BUSY_ERROR);
    }

    const controller = new AbortController();
    const job: ActiveStudioJob = {
      id: `job-${crypto.randomUUID().slice(0, 8)}`,
      kind,
      label,
      startedAt: new Date().toISOString(),
      cancellable,
    };

    this.current = { job, controller };

    let released = false;
    const release = (): void => {
      if (released) {
        return;
      }
      released = true;
      if (this.current?.job.id === job.id) {
        this.current = null;
      }
    };

    return {
      job: { ...job },
      signal: controller.signal,
      release,
    };
  }

  abortActive(): ActiveStudioJob | null {
    if (!this.current) {
      return null;
    }
    const snapshot = { ...this.current.job };
    this.current.controller.abort();
    return snapshot;
  }
}
