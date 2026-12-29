import type { AgentName } from "@veh/agents";
import type {
  EdlOp,
  HyperframesRenderMode,
  HyperframesTemplate,
} from "@veh/core";
import type {
  StudioChatMessage,
  StudioCheckResult,
  StudioWorkspaceState,
} from "../shared/types.js";

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  let parsed: Record<string, unknown> | null = null;
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
  }
  if (!res.ok) {
    const message =
      (parsed && typeof parsed.error === "string" && parsed.error) ||
      text ||
      `Request failed with HTTP ${res.status}`;
    throw new Error(message);
  }
  return (parsed ?? {}) as T;
}

export const studioApi = {
  getState: () => requestJson<StudioWorkspaceState>("/api/state"),

  analyzeVideo: (force = false) =>
    requestJson<{ state: StudioWorkspaceState }>("/api/analyze", {
      method: "POST",
      body: JSON.stringify({ force }),
    }),

  trackFaces: (options: { fps?: number; force?: boolean; baseVersionId?: string } = {}) =>
    requestJson<{ state: StudioWorkspaceState }>("/api/faces", {
      method: "POST",
      body: JSON.stringify(options),
    }),

  applyEdlOps: (ops: EdlOp[], reason?: string) =>
    requestJson<{ state: StudioWorkspaceState }>("/api/edl/ops", {
      method: "POST",
      body: JSON.stringify({ ops, reason }),
    }),

  undoEdl: () =>
    requestJson<{ state: StudioWorkspaceState }>("/api/edl/undo", {
      method: "POST",
      body: JSON.stringify({}),
    }),

  resetEdl: () =>
    requestJson<{ state: StudioWorkspaceState }>("/api/edl/reset", {
      method: "POST",
      body: JSON.stringify({}),
    }),

  renderRoughCut: (options: {
    baseVersionId?: string;
    label?: string;
    normalizeAudio?: boolean;
  } = {}) =>
    requestJson<{ state: StudioWorkspaceState }>("/api/render/rough-cut", {
      method: "POST",
      body: JSON.stringify(options),
    }),

  checkoutVersion: (versionId: string) =>
    requestJson<{ state: StudioWorkspaceState }>(
      `/api/versions/${encodeURIComponent(versionId)}/checkout`,
      { method: "POST", body: JSON.stringify({}) },
    ),

  labelVersion: (versionId: string, label: string) =>
    requestJson<{ state: StudioWorkspaceState }>(
      `/api/versions/${encodeURIComponent(versionId)}/label`,
      { method: "PATCH", body: JSON.stringify({ label }) },
    ),

  deleteVersion: (versionId: string) =>
    requestJson<{ state: StudioWorkspaceState }>(
      `/api/versions/${encodeURIComponent(versionId)}`,
      { method: "DELETE" },
    ),

  initHyperframes: (options: {
    name?: string;
    template?: HyperframesTemplate;
    baseVersionId?: string;
    force?: boolean;
  }) =>
    requestJson<{
      result: { compositionName: string };
      state: StudioWorkspaceState;
    }>("/api/hf/init", {
      method: "POST",
      body: JSON.stringify(options),
    }),

  syncHyperframes: (name: string, baseVersionId?: string) =>
    requestJson<{ state: StudioWorkspaceState }>(
      `/api/hf/${encodeURIComponent(name)}/sync`,
      {
        method: "POST",
        body: JSON.stringify({ baseVersionId }),
      },
    ),

  checkHyperframes: (name: string, mode?: HyperframesRenderMode) =>
    requestJson<{ result: StudioCheckResult }>(
      `/api/hf/${encodeURIComponent(name)}/check`,
      {
        method: "POST",
        body: JSON.stringify({ mode }),
      },
    ),

  renderHyperframes: (
    name: string,
    options: {
      mode?: HyperframesRenderMode;
      baseVersionId?: string;
      label?: string;
      preserveBaseAudio?: boolean;
      skipCheck?: boolean;
    },
  ) =>
    requestJson<{ state: StudioWorkspaceState }>(
      `/api/hf/${encodeURIComponent(name)}/render`,
      {
        method: "POST",
        body: JSON.stringify(options),
      },
    ),

  sendAgentChat: (options: {
    prompt: string;
    agent: AgentName;
    model?: string;
    baseVersionId?: string;
    label?: string;
  }) =>
    requestJson<{ message: StudioChatMessage; state: StudioWorkspaceState }>(
      "/api/agent/chat",
      {
        method: "POST",
        body: JSON.stringify(options),
      },
    ),

  stopAgentChat: () =>
    requestJson<{ stopped: boolean }>("/api/agent/stop", {
      method: "POST",
      body: JSON.stringify({}),
    }),
};
