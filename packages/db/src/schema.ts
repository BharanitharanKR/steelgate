import type { DatabaseSync } from 'node:sqlite';

export function applyMigrations(db: DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS runtime_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      kill_switch_active INTEGER NOT NULL DEFAULT 0,
      kill_switch_reason TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS upstreams (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      transport TEXT NOT NULL,
      command TEXT,
      args_json TEXT,
      url TEXT,
      headers_json TEXT,
      secret_keys_json TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      health_status TEXT NOT NULL DEFAULT 'unknown',
      last_checked_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS virtual_endpoints (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      token_hash TEXT NOT NULL UNIQUE,
      token_prefix TEXT NOT NULL,
      upstream_ids_json TEXT NOT NULL,
      default_effect TEXT NOT NULL DEFAULT 'deny',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS secrets (
      key_name TEXT PRIMARY KEY,
      ciphertext TEXT NOT NULL,
      iv TEXT NOT NULL,
      auth_tag TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS policies (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      endpoint_id TEXT,
      upstream_slug TEXT,
      tool_pattern TEXT NOT NULL,
      effect TEXT NOT NULL,
      conditions_json TEXT,
      priority INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS approval_requests (
      id TEXT PRIMARY KEY,
      tool_call_id TEXT NOT NULL,
      endpoint_id TEXT NOT NULL,
      endpoint_name TEXT NOT NULL,
      qualified_tool_name TEXT NOT NULL,
      arguments_json TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL,
      reviewer TEXT,
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS tool_call_logs (
      id TEXT PRIMARY KEY,
      endpoint_id TEXT NOT NULL,
      upstream_slug TEXT NOT NULL,
      tool_name TEXT NOT NULL,
      qualified_tool_name TEXT NOT NULL,
      arguments_json TEXT NOT NULL,
      result_summary TEXT,
      status TEXT NOT NULL,
      policy_verdict TEXT NOT NULL,
      matched_policy_id TEXT,
      latency_ms INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS disabled_tools (
      qualified_tool_name TEXT PRIMARY KEY,
      disabled_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_logs_created_at ON tool_call_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_approvals_status ON approval_requests(status, created_at DESC);
  `);

  db.prepare(
    `INSERT OR IGNORE INTO runtime_state (id, kill_switch_active, kill_switch_reason, updated_at)
     VALUES (1, 0, NULL, ?)`
  ).run(new Date().toISOString());
}
