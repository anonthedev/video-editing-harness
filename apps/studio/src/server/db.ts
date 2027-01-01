import crypto from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AgentName, AgentTraceEvent, AgentUsage } from "@shilp/agents";
import type {
  StudioAssetCategory,
  StudioAssetItem,
  StudioChatAttachment,
  StudioChatMessage,
  StudioChatThreadSummary,
} from "../shared/types.js";

interface ThreadRow {
  id: string;
  title: string;
  agent: string;
  model: string | null;
  agent_session_id: string | null;
  created_at: string;
  updated_at: string;
  message_count: number;
}

interface MessageRow {
  id: string;
  thread_id: string;
  role: string;
  agent: string | null;
  model: string | null;
  base_version_id: string | null;
  text: string;
  status: string;
  error: string | null;
  usage_json: string | null;
  committed_version_ids_json: string | null;
  attachments_json: string | null;
  created_at: string;
}

interface TraceRow {
  message_id: string;
  seq: number;
  timestamp: string;
  kind: string;
  summary: string;
  raw_json: string | null;
}

interface MediaRow {
  relative_path: string;
  category: string;
  kind: string;
  file_name: string;
  absolute_path: string;
  size_bytes: number;
  duration_ms: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  tags: string;
  url: string;
}

function safeJsonParse<T>(raw: string | null | undefined): T | undefined {
  if (!raw) {
    return undefined;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

export class StudioDatabase {
  private readonly db: DatabaseSync;
  private closed = false;
  readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = path.resolve(dbPath);
    mkdirSync(path.dirname(this.dbPath), { recursive: true });
    this.db = new DatabaseSync(this.dbPath);

    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS threads (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        agent TEXT NOT NULL,
        model TEXT,
        agent_session_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        agent TEXT,
        model TEXT,
        base_version_id TEXT,
        text TEXT NOT NULL,
        status TEXT NOT NULL,
        error TEXT,
        usage_json TEXT,
        committed_version_ids_json TEXT,
        attachments_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_messages_thread_created
        ON messages(thread_id, created_at);

      CREATE TABLE IF NOT EXISTS traces (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        timestamp TEXT NOT NULL,
        kind TEXT NOT NULL,
        summary TEXT NOT NULL,
        raw_json TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_traces_message_seq
        ON traces(message_id, seq, id);

      CREATE TABLE IF NOT EXISTS media_index (
        relative_path TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        kind TEXT NOT NULL,
        file_name TEXT NOT NULL,
        absolute_path TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        duration_ms INTEGER,
        width INTEGER,
        height INTEGER,
        fps REAL,
        tags TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_media_category
        ON media_index(category, kind);
    `);

    // Recover any interrupted runs from a previous server crash/exit.
    this.db
      .prepare(
        `UPDATE messages
         SET status = 'stopped',
             text = CASE WHEN text = '' THEN 'Interrupted by server restart.' ELSE text END
         WHERE status = 'running'`,
      )
      .run();
  }

  private mapThreadRow(row: ThreadRow): StudioChatThreadSummary {
    return {
      id: row.id,
      title: row.title,
      agent: row.agent as AgentName,
      ...(row.model ? { model: row.model } : {}),
      ...(row.agent_session_id ? { agentSessionId: row.agent_session_id } : {}),
      messageCount: Number(row.message_count ?? 0),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listThreads(): StudioChatThreadSummary[] {
    const rows = this.db
      .prepare(
        `SELECT t.id, t.title, t.agent, t.model, t.agent_session_id,
                t.created_at, t.updated_at,
                COUNT(m.id) AS message_count
         FROM threads t
         LEFT JOIN messages m ON m.thread_id = t.id
         GROUP BY t.id
         ORDER BY t.updated_at DESC, t.created_at DESC`,
      )
      .all() as unknown as ThreadRow[];
    return rows.map((r) => this.mapThreadRow(r));
  }

  getThread(id: string): StudioChatThreadSummary | null {
    const row = this.db
      .prepare(
        `SELECT t.id, t.title, t.agent, t.model, t.agent_session_id,
                t.created_at, t.updated_at,
                COUNT(m.id) AS message_count
         FROM threads t
         LEFT JOIN messages m ON m.thread_id = t.id
         WHERE t.id = ?
         GROUP BY t.id`,
      )
      .get(id) as unknown as ThreadRow | undefined;
    return row ? this.mapThreadRow(row) : null;
  }

  createThread(opts: {
    id?: string;
    title?: string;
    agent: AgentName;
    model?: string;
  }): StudioChatThreadSummary {
    const id = opts.id ?? `thr-${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const title = opts.title?.trim() || "New chat";
    this.db
      .prepare(
        `INSERT INTO threads (id, title, agent, model, agent_session_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?)`,
      )
      .run(id, title, opts.agent, opts.model ?? null, now, now);
    return {
      id,
      title,
      agent: opts.agent,
      ...(opts.model ? { model: opts.model } : {}),
      messageCount: 0,
      createdAt: now,
      updatedAt: now,
    };
  }

  getOrCreateDefaultThread(
    defaultAgent: AgentName,
    defaultModel?: string,
  ): StudioChatThreadSummary {
    const existing = this.listThreads();
    if (existing.length > 0) {
      return existing[0]!;
    }
    return this.createThread({
      title: "Main chat",
      agent: defaultAgent,
      model: defaultModel,
    });
  }

  updateThread(
    id: string,
    patch: {
      title?: string;
      agent?: AgentName;
      model?: string | null;
      agentSessionId?: string | null;
    },
  ): void {
    const current = this.getThread(id);
    if (!current) {
      return;
    }
    const now = new Date().toISOString();
    const nextTitle = patch.title !== undefined ? patch.title : current.title;
    const nextAgent = patch.agent !== undefined ? patch.agent : current.agent;
    const nextModel =
      patch.model !== undefined ? patch.model : (current.model ?? null);
    const nextSessionId =
      patch.agentSessionId !== undefined
        ? patch.agentSessionId
        : (current.agentSessionId ?? null);

    this.db
      .prepare(
        `UPDATE threads
         SET title = ?, agent = ?, model = ?, agent_session_id = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(nextTitle, nextAgent, nextModel, nextSessionId, now, id);
  }

  deleteThread(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM threads WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  }

  listMessages(threadId: string): StudioChatMessage[] {
    const msgRows = this.db
      .prepare(
        `SELECT id, thread_id, role, agent, model, base_version_id, text, status,
                error, usage_json, committed_version_ids_json, attachments_json, created_at
         FROM messages
         WHERE thread_id = ?
         ORDER BY created_at ASC, rowid ASC`,
      )
      .all(threadId) as unknown as MessageRow[];

    if (msgRows.length === 0) {
      return [];
    }

    const traceRows = this.db
      .prepare(
        `SELECT t.message_id, t.seq, t.timestamp, t.kind, t.summary, t.raw_json
         FROM traces t
         INNER JOIN messages m ON m.id = t.message_id
         WHERE m.thread_id = ?
         ORDER BY t.seq ASC, t.id ASC`,
      )
      .all(threadId) as unknown as TraceRow[];

    const tracesByMsg = new Map<string, AgentTraceEvent[]>();
    for (const tr of traceRows) {
      const list = tracesByMsg.get(tr.message_id) ?? [];
      const raw = safeJsonParse<unknown>(tr.raw_json);
      list.push({
        timestamp: tr.timestamp,
        kind: tr.kind as AgentTraceEvent["kind"],
        summary: tr.summary,
        ...(raw !== undefined ? { raw } : {}),
      });
      tracesByMsg.set(tr.message_id, list);
    }

    return msgRows.map((row) => {
      const usage = safeJsonParse<AgentUsage>(row.usage_json);
      const committedVersionIds = safeJsonParse<string[]>(
        row.committed_version_ids_json,
      );
      const attachments = safeJsonParse<StudioChatAttachment[]>(
        row.attachments_json,
      );
      return {
        id: row.id,
        threadId: row.thread_id,
        role: row.role as StudioChatMessage["role"],
        ...(row.agent ? { agent: row.agent as AgentName } : {}),
        ...(row.model ? { model: row.model } : {}),
        ...(row.base_version_id ? { baseVersionId: row.base_version_id } : {}),
        text: row.text,
        status: row.status as StudioChatMessage["status"],
        timestamp: row.created_at,
        traces: tracesByMsg.get(row.id) ?? [],
        ...(committedVersionIds ? { committedVersionIds } : {}),
        ...(attachments ? { attachments } : {}),
        ...(usage ? { usage } : {}),
        ...(row.error ? { error: row.error } : {}),
      };
    });
  }

  upsertMessage(threadId: string, msg: StudioChatMessage): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO messages (
           id, thread_id, role, agent, model, base_version_id, text, status,
           error, usage_json, committed_version_ids_json, attachments_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           agent = excluded.agent,
           model = excluded.model,
           base_version_id = excluded.base_version_id,
           text = excluded.text,
           status = excluded.status,
           error = excluded.error,
           usage_json = excluded.usage_json,
           committed_version_ids_json = excluded.committed_version_ids_json,
           attachments_json = excluded.attachments_json`,
      )
      .run(
        msg.id,
        threadId,
        msg.role,
        msg.agent ?? null,
        msg.model ?? null,
        msg.baseVersionId ?? null,
        msg.text,
        msg.status,
        msg.error ?? null,
        msg.usage ? JSON.stringify(msg.usage) : null,
        msg.committedVersionIds
          ? JSON.stringify(msg.committedVersionIds)
          : null,
        msg.attachments ? JSON.stringify(msg.attachments) : null,
        msg.timestamp,
      );

    this.db
      .prepare(`UPDATE threads SET updated_at = ? WHERE id = ?`)
      .run(now, threadId);
  }

  appendTrace(messageId: string, event: AgentTraceEvent): void {
    const row = this.db
      .prepare(
        `SELECT COALESCE(MAX(seq), -1) + 1 AS next_seq FROM traces WHERE message_id = ?`,
      )
      .get(messageId) as { next_seq?: number } | undefined;
    const seq = Number(row?.next_seq ?? 0);
    let rawJson: string | null = null;
    if (event.raw !== undefined) {
      try {
        const serialized = JSON.stringify(event.raw);
        rawJson =
          serialized.length > 16_000 ? serialized.slice(0, 16_000) : serialized;
      } catch {
        rawJson = null;
      }
    }
    this.db
      .prepare(
        `INSERT INTO traces (message_id, seq, timestamp, kind, summary, raw_json)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(messageId, seq, event.timestamp, event.kind, event.summary, rawJson);
  }

  syncMediaIndex(assets: readonly StudioAssetItem[]): void {
    const now = new Date().toISOString();
    const keepPaths = new Set(assets.map((a) => a.relativePath));

    this.db.exec("BEGIN");
    try {
      const existingRows = this.db
        .prepare(`SELECT relative_path FROM media_index`)
        .all() as Array<{ relative_path: string }>;
      const deleteStmt = this.db.prepare(
        `DELETE FROM media_index WHERE relative_path = ?`,
      );
      for (const row of existingRows) {
        if (!keepPaths.has(row.relative_path)) {
          deleteStmt.run(row.relative_path);
        }
      }

      const upsertStmt = this.db.prepare(
        `INSERT INTO media_index (
           relative_path, category, kind, file_name, absolute_path, size_bytes,
           duration_ms, width, height, fps, tags, url, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(relative_path) DO UPDATE SET
           category = excluded.category,
           kind = excluded.kind,
           file_name = excluded.file_name,
           absolute_path = excluded.absolute_path,
           size_bytes = excluded.size_bytes,
           duration_ms = COALESCE(excluded.duration_ms, media_index.duration_ms),
           width = COALESCE(excluded.width, media_index.width),
           height = COALESCE(excluded.height, media_index.height),
           fps = COALESCE(excluded.fps, media_index.fps),
           tags = CASE WHEN excluded.tags <> '' THEN excluded.tags ELSE media_index.tags END,
           url = excluded.url,
           updated_at = excluded.updated_at`,
      );

      for (const item of assets) {
        upsertStmt.run(
          item.relativePath,
          item.category,
          item.kind,
          item.fileName,
          item.absolutePath,
          item.sizeBytes,
          item.durationMs ?? null,
          item.width ?? null,
          item.height ?? null,
          item.fps ?? null,
          item.tags ? item.tags.join(",") : "",
          item.url,
          now,
        );
      }

      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  searchMedia(query: string, category?: string): StudioAssetItem[] {
    const tokens = query
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);

    const conditions: string[] = [];
    const params: Array<string | number> = [];

    if (category && category !== "all") {
      conditions.push("category = ?");
      params.push(category);
    }

    for (const token of tokens) {
      const like = `%${token}%`;
      conditions.push(
        "(LOWER(file_name) LIKE ? OR LOWER(relative_path) LIKE ? OR LOWER(category) LIKE ? OR LOWER(kind) LIKE ? OR LOWER(tags) LIKE ?)",
      );
      params.push(like, like, like, like, like);
    }

    const where =
      conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT relative_path, category, kind, file_name, absolute_path,
                size_bytes, duration_ms, width, height, fps, tags, url
         FROM media_index
         ${where}
         ORDER BY category ASC, file_name ASC`,
      )
      .all(...params) as unknown as MediaRow[];

    return rows.map((row) => ({
      category: row.category as StudioAssetCategory,
      fileName: row.file_name,
      relativePath: row.relative_path,
      absolutePath: row.absolute_path,
      kind: row.kind as StudioAssetItem["kind"],
      sizeBytes: Number(row.size_bytes),
      ...(row.duration_ms !== null ? { durationMs: Number(row.duration_ms) } : {}),
      ...(row.width !== null ? { width: Number(row.width) } : {}),
      ...(row.height !== null ? { height: Number(row.height) } : {}),
      ...(row.fps !== null ? { fps: Number(row.fps) } : {}),
      ...(row.tags
        ? {
            tags: row.tags
              .split(",")
              .map((t) => t.trim())
              .filter(Boolean),
          }
        : {}),
      url: row.url,
    }));
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.db.close();
  }
}
