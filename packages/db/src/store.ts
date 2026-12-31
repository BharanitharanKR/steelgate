import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { SecretVault, generateEndpointToken } from '@steelgate/crypto';
import {
  redactPayload,
  type ApprovalRequest,
  type ApprovalStatus,
  type GatewayRuntimeState,
  type PolicyRule,
  type ToolCallLog,
  type UpstreamHealthStatus,
  type UpstreamServerConfig,
  type VirtualEndpoint,
} from '@steelgate/shared';
import { applyMigrations } from './schema.ts';

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) {
    return fallback;
  }
  return JSON.parse(raw) as T;
}

export class SteelGateStore {
  private readonly db: DatabaseSync;
  private readonly vault: SecretVault;
  private closed = false;

  constructor(dbPath: string, masterKey: string) {
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.vault = new SecretVault(masterKey);
    applyMigrations(this.db);
  }

  isOpen(): boolean {
    return !this.closed;
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      this.db.close();
    }
  }

  getRuntimeState(): GatewayRuntimeState {
    const row = this.db
      .prepare('SELECT kill_switch_active, kill_switch_reason, updated_at FROM runtime_state WHERE id = 1')
      .get() as { kill_switch_active: number; kill_switch_reason: string | null; updated_at: string };
    return {
      killSwitchActive: Boolean(row.kill_switch_active),
      killSwitchReason: row.kill_switch_reason ?? undefined,
      updatedAt: row.updated_at,
    };
  }

  setKillSwitch(active: boolean, reason?: string): GatewayRuntimeState {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE runtime_state SET kill_switch_active = ?, kill_switch_reason = ?, updated_at = ? WHERE id = 1`
      )
      .run(active ? 1 : 0, reason ?? null, now);
    return this.getRuntimeState();
  }

  upsertUpstream(input: Omit<UpstreamServerConfig, 'id' | 'healthStatus'> & { id?: string }): UpstreamServerConfig {
    const id = input.id ?? randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO upstreams (id, name, slug, transport, command, args_json, url, headers_json, secret_keys_json, enabled, health_status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unknown', ?)
         ON CONFLICT(slug) DO UPDATE SET
           name = excluded.name,
           transport = excluded.transport,
           command = excluded.command,
           args_json = excluded.args_json,
           url = excluded.url,
           headers_json = excluded.headers_json,
           secret_keys_json = excluded.secret_keys_json,
           enabled = excluded.enabled`
      )
      .run(
        id,
        input.name,
        input.slug,
        input.transport,
        input.command ?? null,
        input.args ? JSON.stringify(input.args) : null,
        input.url ?? null,
        input.headers ? JSON.stringify(input.headers) : null,
        input.secretKeys ? JSON.stringify(input.secretKeys) : null,
        input.enabled ? 1 : 0,
        now
      );
    return this.getUpstreamBySlug(input.slug)!;
  }

  getUpstreamBySlug(slug: string): UpstreamServerConfig | undefined {
    const row = this.db.prepare('SELECT * FROM upstreams WHERE slug = ?').get(slug) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapUpstream(row) : undefined;
  }

  listUpstreams(): UpstreamServerConfig[] {
    const rows = this.db.prepare('SELECT * FROM upstreams ORDER BY created_at ASC').all() as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => this.mapUpstream(r));
  }

  updateUpstreamHealth(slug: string, status: UpstreamHealthStatus): void {
    this.db
      .prepare('UPDATE upstreams SET health_status = ?, last_checked_at = ? WHERE slug = ?')
      .run(status, new Date().toISOString(), slug);
  }

  private mapUpstream(row: Record<string, unknown>): UpstreamServerConfig {
    return {
      id: String(row.id),
      name: String(row.name),
      slug: String(row.slug),
      transport: String(row.transport) as UpstreamServerConfig['transport'],
      command: row.command ? String(row.command) : undefined,
      args: parseJson<string[] | undefined>(row.args_json, undefined),
      url: row.url ? String(row.url) : undefined,
      headers: parseJson<Record<string, string> | undefined>(row.headers_json, undefined),
      secretKeys: parseJson<string[] | undefined>(row.secret_keys_json, undefined),
      enabled: Boolean(row.enabled),
      healthStatus: String(row.health_status) as UpstreamHealthStatus,
      lastCheckedAt: row.last_checked_at ? String(row.last_checked_at) : undefined,
    };
  }

  createEndpoint(input: {
    name: string;
    slug: string;
    upstreamIds: string[];
    defaultEffect?: 'allow' | 'deny';
  }): { endpoint: VirtualEndpoint; rawToken: string } {
    const id = randomUUID();
    const now = new Date().toISOString();
    const { rawToken, tokenHash, tokenPrefix } = generateEndpointToken();
    this.db
      .prepare(
        `INSERT INTO virtual_endpoints (id, name, slug, token_hash, token_prefix, upstream_ids_json, default_effect, enabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`
      )
      .run(
        id,
        input.name,
        input.slug,
        tokenHash,
        tokenPrefix,
        JSON.stringify(input.upstreamIds),
        input.defaultEffect ?? 'deny',
        now
      );
    return {
      endpoint: this.getEndpointBySlug(input.slug)!,
      rawToken,
    };
  }

  getEndpointBySlug(slug: string): VirtualEndpoint | undefined {
    const row = this.db.prepare('SELECT * FROM virtual_endpoints WHERE slug = ?').get(slug) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapEndpoint(row) : undefined;
  }

  listEndpoints(): VirtualEndpoint[] {
    const rows = this.db.prepare('SELECT * FROM virtual_endpoints ORDER BY created_at ASC').all() as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => this.mapEndpoint(r));
  }

  private mapEndpoint(row: Record<string, unknown>): VirtualEndpoint {
    return {
      id: String(row.id),
      name: String(row.name),
      slug: String(row.slug),
      tokenHash: String(row.token_hash),
      tokenPrefix: String(row.token_prefix),
      upstreamIds: parseJson<string[]>(row.upstream_ids_json, []),
      defaultEffect: String(row.default_effect) as 'allow' | 'deny',
      enabled: Boolean(row.enabled),
      createdAt: String(row.created_at),
    };
  }

  setSecret(keyName: string, plaintextValue: string): void {
    const encrypted = this.vault.encrypt(plaintextValue);
    this.db
      .prepare(
        `INSERT INTO secrets (key_name, ciphertext, iv, auth_tag, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(key_name) DO UPDATE SET
           ciphertext = excluded.ciphertext,
           iv = excluded.iv,
           auth_tag = excluded.auth_tag,
           updated_at = excluded.updated_at`
      )
      .run(keyName, encrypted.ciphertext, encrypted.iv, encrypted.authTag, new Date().toISOString());
  }

  getSecret(keyName: string): string | undefined {
    const row = this.db
      .prepare('SELECT ciphertext, iv, auth_tag FROM secrets WHERE key_name = ?')
      .get(keyName) as { ciphertext: string; iv: string; auth_tag: string } | undefined;
    if (!row) return undefined;
    return this.vault.decrypt({
      ciphertext: row.ciphertext,
      iv: row.iv,
      authTag: row.auth_tag,
    });
  }

  listSecretKeys(): Array<{ keyName: string; updatedAt: string }> {
    const rows = this.db
      .prepare('SELECT key_name, updated_at FROM secrets ORDER BY key_name ASC')
      .all() as Array<{ key_name: string; updated_at: string }>;
    return rows.map((r) => ({ keyName: r.key_name, updatedAt: r.updated_at }));
  }

  createPolicy(input: Omit<PolicyRule, 'id'> & { id?: string }): PolicyRule {
    const id = input.id ?? randomUUID();
    this.db
      .prepare(
        `INSERT INTO policies (id, name, endpoint_id, upstream_slug, tool_pattern, effect, conditions_json, priority, enabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.name,
        input.endpointId ?? null,
        input.upstreamSlug ?? null,
        input.toolPattern,
        input.effect,
        input.conditions ? JSON.stringify(input.conditions) : null,
        input.priority,
        input.enabled ? 1 : 0,
        new Date().toISOString()
      );
    return { ...input, id };
  }

  listPolicies(): PolicyRule[] {
    const rows = this.db
      .prepare('SELECT * FROM policies ORDER BY priority DESC, created_at ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      name: String(row.name),
      endpointId: row.endpoint_id ? String(row.endpoint_id) : undefined,
      upstreamSlug: row.upstream_slug ? String(row.upstream_slug) : undefined,
      toolPattern: String(row.tool_pattern),
      effect: String(row.effect) as PolicyRule['effect'],
      conditions: parseJson(row.conditions_json, undefined),
      priority: Number(row.priority),
      enabled: Boolean(row.enabled),
    }));
  }

  createApprovalRequest(input: {
    toolCallId: string;
    endpointId: string;
    endpointName: string;
    qualifiedToolName: string;
    arguments: Record<string, unknown>;
    reason: string;
  }): ApprovalRequest {
    const id = randomUUID();
    const now = new Date().toISOString();
    const redacted = redactPayload(input.arguments);
    this.db
      .prepare(
        `INSERT INTO approval_requests (id, tool_call_id, endpoint_id, endpoint_name, qualified_tool_name, arguments_json, reason, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
      )
      .run(
        id,
        input.toolCallId,
        input.endpointId,
        input.endpointName,
        input.qualifiedToolName,
        JSON.stringify(redacted),
        input.reason,
        now
      );
    return {
      id,
      toolCallId: input.toolCallId,
      endpointId: input.endpointId,
      endpointName: input.endpointName,
      qualifiedToolName: input.qualifiedToolName,
      argumentsRedacted: redacted,
      reason: input.reason,
      status: 'pending',
      createdAt: now,
    };
  }

  resolveApprovalRequest(
    id: string,
    status: Exclude<ApprovalStatus, 'pending'>,
    reviewer = 'admin'
  ): ApprovalRequest | undefined {
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE approval_requests SET status = ?, reviewer = ?, resolved_at = ? WHERE id = ?')
      .run(status, reviewer, now, id);
    const row = this.db.prepare('SELECT * FROM approval_requests WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapApproval(row) : undefined;
  }

  listApprovalRequests(status?: ApprovalStatus): ApprovalRequest[] {
    const rows = status
      ? (this.db
          .prepare('SELECT * FROM approval_requests WHERE status = ? ORDER BY created_at DESC')
          .all(status) as Array<Record<string, unknown>>)
      : (this.db
          .prepare('SELECT * FROM approval_requests ORDER BY created_at DESC LIMIT 100')
          .all() as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapApproval(r));
  }

  private mapApproval(row: Record<string, unknown>): ApprovalRequest {
    return {
      id: String(row.id),
      toolCallId: String(row.tool_call_id),
      endpointId: String(row.endpoint_id),
      endpointName: String(row.endpoint_name),
      qualifiedToolName: String(row.qualified_tool_name),
      argumentsRedacted: parseJson<Record<string, unknown>>(row.arguments_json, {}),
      reason: String(row.reason),
      status: String(row.status) as ApprovalStatus,
      reviewer: row.reviewer ? String(row.reviewer) : undefined,
      createdAt: String(row.created_at),
      resolvedAt: row.resolved_at ? String(row.resolved_at) : undefined,
    };
  }

  appendToolCallLog(input: Omit<ToolCallLog, 'id' | 'createdAt' | 'argumentsRedacted'> & {
    arguments: Record<string, unknown>;
  }): ToolCallLog {
    const id = randomUUID();
    const now = new Date().toISOString();
    const redacted = redactPayload(input.arguments);
    this.db
      .prepare(
        `INSERT INTO tool_call_logs (id, endpoint_id, upstream_slug, tool_name, qualified_tool_name, arguments_json, result_summary, status, policy_verdict, matched_policy_id, latency_ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.endpointId,
        input.upstreamSlug,
        input.toolName,
        input.qualifiedToolName,
        JSON.stringify(redacted),
        input.resultSummary ?? null,
        input.status,
        input.policyVerdict,
        input.matchedPolicyId ?? null,
        input.latencyMs,
        now
      );
    return {
      id,
      endpointId: input.endpointId,
      upstreamSlug: input.upstreamSlug,
      toolName: input.toolName,
      qualifiedToolName: input.qualifiedToolName,
      argumentsRedacted: redacted,
      resultSummary: input.resultSummary,
      status: input.status,
      policyVerdict: input.policyVerdict,
      matchedPolicyId: input.matchedPolicyId,
      latencyMs: input.latencyMs,
      createdAt: now,
    };
  }

  listToolCallLogs(limit = 50): ToolCallLog[] {
    const rows = this.db
      .prepare('SELECT * FROM tool_call_logs ORDER BY created_at DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      endpointId: String(row.endpoint_id),
      upstreamSlug: String(row.upstream_slug),
      toolName: String(row.tool_name),
      qualifiedToolName: String(row.qualified_tool_name),
      argumentsRedacted: parseJson<Record<string, unknown>>(row.arguments_json, {}),
      resultSummary: row.result_summary ? String(row.result_summary) : undefined,
      status: String(row.status) as ToolCallLog['status'],
      policyVerdict: String(row.policy_verdict) as ToolCallLog['policyVerdict'],
      matchedPolicyId: row.matched_policy_id ? String(row.matched_policy_id) : undefined,
      latencyMs: Number(row.latency_ms),
      createdAt: String(row.created_at),
    }));
  }

  deletePolicy(id: string): boolean {
    const res = this.db.prepare('DELETE FROM policies WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  deleteEndpoint(id: string): boolean {
    const res = this.db.prepare('DELETE FROM virtual_endpoints WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  rotateEndpointToken(id: string): { endpoint: VirtualEndpoint; rawToken: string } | undefined {
    const existing = this.db.prepare('SELECT slug FROM virtual_endpoints WHERE id = ?').get(id) as
      | { slug: string }
      | undefined;
    if (!existing) return undefined;
    const { rawToken, tokenHash, tokenPrefix } = generateEndpointToken();
    this.db
      .prepare('UPDATE virtual_endpoints SET token_hash = ?, token_prefix = ? WHERE id = ?')
      .run(tokenHash, tokenPrefix, id);
    return { endpoint: this.getEndpointBySlug(existing.slug)!, rawToken };
  }

  deleteSecret(keyName: string): boolean {
    const res = this.db.prepare('DELETE FROM secrets WHERE key_name = ?').run(keyName);
    return Number(res.changes) > 0;
  }

  setToolEnabled(qualifiedToolName: string, enabled: boolean): void {
    if (enabled) {
      this.db.prepare('DELETE FROM disabled_tools WHERE qualified_tool_name = ?').run(qualifiedToolName);
    } else {
      this.db
        .prepare(
          `INSERT OR IGNORE INTO disabled_tools (qualified_tool_name, disabled_at) VALUES (?, ?)`
        )
        .run(qualifiedToolName, new Date().toISOString());
    }
  }

  listDisabledTools(): string[] {
    const rows = this.db
      .prepare('SELECT qualified_tool_name FROM disabled_tools ORDER BY qualified_tool_name ASC')
      .all() as Array<{ qualified_tool_name: string }>;
    return rows.map((r) => r.qualified_tool_name);
  }

  getMetricsSummary(): {
    totalCalls: number;
    successCount: number;
    blockedCount: number;
    errorCount: number;
    rejectedCount: number;
    p50LatencyMs: number;
    p95LatencyMs: number;
    topTools: Array<{ qualifiedToolName: string; calls: number }>;
  } {
    const counts = this.db
      .prepare(
        `SELECT
           COUNT(*) as total,
           SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) as success_count,
           SUM(CASE WHEN status = 'blocked' THEN 1 ELSE 0 END) as blocked_count,
           SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) as error_count,
           SUM(CASE WHEN status IN ('rejected', 'timeout') THEN 1 ELSE 0 END) as rejected_count
         FROM tool_call_logs`
      )
      .get() as Record<string, number | null>;

    const latencies = (
      this.db.prepare('SELECT latency_ms FROM tool_call_logs ORDER BY latency_ms ASC').all() as Array<{
        latency_ms: number;
      }>
    ).map((r) => Number(r.latency_ms));

    const percentile = (p: number) => {
      if (latencies.length === 0) return 0;
      const idx = Math.min(latencies.length - 1, Math.floor((p / 100) * latencies.length));
      return latencies[idx];
    };

    const topTools = (
      this.db
        .prepare(
          `SELECT qualified_tool_name, COUNT(*) as calls
           FROM tool_call_logs
           GROUP BY qualified_tool_name
           ORDER BY calls DESC
           LIMIT 10`
        )
        .all() as Array<{ qualified_tool_name: string; calls: number }>
    ).map((r) => ({ qualifiedToolName: r.qualified_tool_name, calls: Number(r.calls) }));

    return {
      totalCalls: Number(counts.total ?? 0),
      successCount: Number(counts.success_count ?? 0),
      blockedCount: Number(counts.blocked_count ?? 0),
      errorCount: Number(counts.error_count ?? 0),
      rejectedCount: Number(counts.rejected_count ?? 0),
      p50LatencyMs: percentile(50),
      p95LatencyMs: percentile(95),
      topTools,
    };
  }
}
