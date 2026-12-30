import type Database from "better-sqlite3";

export const DB_SCHEMA_VERSION = 12;

const CANONICAL_TABLES = [
  "queue_entries", "message_queues",
  "settings",
  "projects",
  "sessions",
  "nodes",
  "messages",
  "agent_metrics",
  "approval_policies",
  "node_plans",
  "external_agent_sessions",
  "external_agent_projects",
] as const;

function tableExists(db: Database.Database, table: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
}

function nodeColumns(db: Database.Database): string[] {
  if (!tableExists(db, "nodes")) return [];
  return (db.prepare("PRAGMA table_info(nodes)").all() as Array<{ name: string }>).map((column) => column.name);
}

function isCanonical(db: Database.Database): boolean {
  const version = Number(db.pragma("user_version", { simple: true }) ?? 0);
  const columns = nodeColumns(db);
  return (
    version >= 5 &&
    tableExists(db, "projects") &&
    tableExists(db, "sessions") &&
    tableExists(db, "nodes") &&
    columns.includes("project_id") &&
    !columns.includes("workspace_id")
  );
}

function resetLoomTables(db: Database.Database): void {
  db.pragma("foreign_keys = OFF");
  for (const table of CANONICAL_TABLES) {
    db.exec(`DROP TABLE IF EXISTS ${table}`);
  }
  db.exec("DROP TABLE IF EXISTS workspaces");
  db.pragma("foreign_keys = ON");
}

function createCanonicalSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings(
      key TEXT PRIMARY KEY,
      value TEXT
    );

    CREATE TABLE IF NOT EXISTS projects(
      id TEXT PRIMARY KEY,
      name TEXT,
      created_at INTEGER,
      updated_at INTEGER,
      pinned INTEGER,
      "order" INTEGER,
      meta TEXT
    );

    CREATE TABLE IF NOT EXISTS sessions(
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      title TEXT,
      created_at INTEGER,
      updated_at INTEGER,
      "order" INTEGER,
      meta TEXT
    );

    CREATE TABLE IF NOT EXISTS nodes(
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      parent_id TEXT REFERENCES nodes(id) ON DELETE CASCADE,
      title TEXT,
      seed TEXT,
      created_at INTEGER,
      updated_at INTEGER,
      meta TEXT,
      layout_x REAL,
      layout_y REAL,
      layout_width REAL,
      layout_height REAL
    );

    CREATE TABLE IF NOT EXISTS messages(
      id TEXT PRIMARY KEY,
      node_id TEXT REFERENCES nodes(id) ON DELETE CASCADE,
      seq INTEGER,
      role TEXT,
      content TEXT,
      meta TEXT,
      created_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS approval_policies(
      tool_name TEXT NOT NULL,
      target TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY(tool_name, target)
    );

    CREATE TABLE IF NOT EXISTS agent_metrics(
      id TEXT PRIMARY KEY,
      node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      turn_id TEXT,
      request_id TEXT,
      tool_call_id TEXT,
      kind TEXT NOT NULL,
      provider_id TEXT,
      model_id TEXT,
      name TEXT,
      started_at INTEGER,
      ended_at INTEGER,
      duration_ms INTEGER,
      ttft_ms INTEGER,
      status TEXT NOT NULL,
      usage TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS node_plans(
      node_id TEXT PRIMARY KEY REFERENCES nodes(id) ON DELETE CASCADE,
      plan_id TEXT NOT NULL,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      turn_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      status TEXT NOT NULL,
      todos TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS external_agent_sessions(
      id TEXT PRIMARY KEY,
      tool TEXT NOT NULL,
      native_session_id TEXT NOT NULL,
      cwd TEXT NOT NULL,
      model TEXT,
      title TEXT,
      source TEXT NOT NULL DEFAULT 'loom',
      project_cwd TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS external_agent_projects(
      cwd TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS message_queues(
      target TEXT PRIMARY KEY,
      state TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS queue_entries(
      target TEXT NOT NULL REFERENCES message_queues(target) ON DELETE CASCADE,
      id TEXT NOT NULL,
      payload TEXT,
      PRIMARY KEY(target,id)
    );
    CREATE TRIGGER IF NOT EXISTS delete_node_queue AFTER DELETE ON nodes
      BEGIN DELETE FROM message_queues WHERE target = 'node:' || OLD.id; END;
    CREATE TRIGGER IF NOT EXISTS delete_external_queue AFTER DELETE ON external_agent_sessions
      BEGIN DELETE FROM message_queues WHERE target = 'external:' || OLD.id; END;

    CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_id, "order");
    CREATE INDEX IF NOT EXISTS idx_nodes_project_session ON nodes(project_id, session_id);
    CREATE INDEX IF NOT EXISTS idx_nodes_session ON nodes(session_id);
    CREATE INDEX IF NOT EXISTS idx_msg_node ON messages(node_id, seq);
    CREATE INDEX IF NOT EXISTS idx_agent_metrics_node ON agent_metrics(node_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_agent_metrics_session ON agent_metrics(session_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_node_plans_session ON node_plans(session_id);
    CREATE INDEX IF NOT EXISTS idx_external_agent_sessions_tool ON external_agent_sessions(tool, updated_at);
    CREATE INDEX IF NOT EXISTS idx_external_agent_sessions_project ON external_agent_sessions(project_cwd, updated_at);
    PRAGMA user_version = ${DB_SCHEMA_VERSION};
  `);
}

function ensureExternalAgentColumns(db: Database.Database): void {
  if (!tableExists(db, "external_agent_sessions")) return;
  const columns = new Set(
    (db.prepare("PRAGMA table_info(external_agent_sessions)").all() as Array<{ name: string }>).map(
      (column) => column.name,
    ),
  );
  if (!columns.has("title")) db.exec("ALTER TABLE external_agent_sessions ADD COLUMN title TEXT");
  if (!columns.has("source")) {
    db.exec("ALTER TABLE external_agent_sessions ADD COLUMN source TEXT NOT NULL DEFAULT 'loom'");
  }
  if (!columns.has("project_cwd")) {
    db.exec("ALTER TABLE external_agent_sessions ADD COLUMN project_cwd TEXT NOT NULL DEFAULT ''");
  }
  db.exec("UPDATE external_agent_sessions SET source = 'loom' WHERE source IS NULL OR source = ''");
  db.exec("UPDATE external_agent_sessions SET project_cwd = cwd WHERE project_cwd IS NULL OR project_cwd = ''");
}

export function migrate(db: Database.Database): void {
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

  const version = Number(db.pragma("user_version", { simple: true }) ?? 0);
  if (version !== 0 && !isCanonical(db)) {
    const reset = db.transaction(() => {
      resetLoomTables(db);
      createCanonicalSchema(db);
    });
    reset();
    db.pragma("foreign_keys = ON");
    return;
  }

  // 先补列，再建索引；旧库的 external_agent_sessions 可能还没有这些列。
  ensureExternalAgentColumns(db);
  createCanonicalSchema(db);
  // Canonical databases can be upgraded in place because settings are
  // key/value rows; preserve existing projects, sessions, nodes and approvals.
  if (isCanonical(db)) db.pragma(`user_version = ${DB_SCHEMA_VERSION}`);
  db.pragma("foreign_keys = ON");
}
