import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { verifyToken } from '@steelgate/crypto';
import type { SteelGateStore } from '@steelgate/db';
import { evaluatePolicy, SlidingWindowRateLimiter } from '@steelgate/policy-engine';
import {
  parsePrefixedToolName,
  type ApprovalStatus,
  type PolicyRule,
  type UpstreamServerConfig,
  type VirtualEndpoint,
} from '@steelgate/shared';
import { isAdminAuthorized } from './admin-auth.ts';
import { ApprovalBroker } from './approval-broker.ts';
import { renderDashboardHtml } from './dashboard.ts';
import { GatewayEventBus } from './events.ts';
import { UpstreamManager } from './upstream-manager.ts';
import { WebhookNotifier } from './webhook-notifier.ts';

interface JsonRpcRequest {
  jsonrpc: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > 2 * 1024 * 1024) {
      throw new Error('Request payload exceeds 2MB limit');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return (raw ? JSON.parse(raw) : {}) as T;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  });
  res.end(JSON.stringify(body));
}

function sendRpcError(
  res: ServerResponse,
  id: string | number | null | undefined,
  code: number,
  message: string,
  httpStatus = 200
): void {
  sendJson(res, httpStatus, {
    jsonrpc: '2.0',
    id: id ?? null,
    error: { code, message },
  });
}

export interface SteelGateServerOptions {
  store: SteelGateStore;
  approvalTimeoutMs?: number;
  webhookUrl?: string;
  allowPrivateNetwork?: boolean;
  adminToken?: string;
}

export class SteelGateServer {
  private readonly store: SteelGateStore;
  private readonly upstreams: UpstreamManager;
  private readonly approvals = new ApprovalBroker();
  private readonly events = new GatewayEventBus();
  private readonly rateLimiter = new SlidingWindowRateLimiter();
  private readonly webhook: WebhookNotifier;
  private readonly approvalTimeoutMs: number;
  private readonly adminToken?: string;
  private server?: Server;

  constructor(options: SteelGateServerOptions) {
    this.store = options.store;
    this.upstreams = new UpstreamManager(options.store, {
      allowPrivateNetwork: options.allowPrivateNetwork,
    });
    this.webhook = new WebhookNotifier({ webhookUrl: options.webhookUrl });
    this.approvalTimeoutMs = options.approvalTimeoutMs ?? 120_000;
    this.adminToken = options.adminToken;
  }

  private authenticateEndpoint(req: IncomingMessage, slug: string): VirtualEndpoint | undefined {
    const endpoint = this.store.getEndpointBySlug(slug);
    if (!endpoint || !endpoint.enabled) return undefined;
    const authHeader = req.headers.authorization ?? '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token || !verifyToken(token, endpoint.tokenHash)) {
      return undefined;
    }
    return endpoint;
  }

  private getEndpointUpstreams(endpoint: VirtualEndpoint): UpstreamServerConfig[] {
    const allowedIds = new Set(endpoint.upstreamIds);
    return this.store.listUpstreams().filter((u) => allowedIds.has(u.id) && u.enabled);
  }

  private async handleMcpRequest(
    req: IncomingMessage,
    res: ServerResponse,
    endpointSlug: string
  ): Promise<void> {
    const endpoint = this.authenticateEndpoint(req, endpointSlug);
    if (!endpoint) {
      sendJson(res, 401, { error: 'Unauthorized virtual endpoint token' });
      return;
    }

    const rpc = await readJsonBody<JsonRpcRequest>(req);

    if (rpc.method === 'initialize') {
      sendJson(res, 200, {
        jsonrpc: '2.0',
        id: rpc.id ?? null,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: `steelgate:${endpoint.slug}`, version: '0.1.0' },
        },
      });
      return;
    }

    if (rpc.method === 'notifications/initialized') {
      sendJson(res, 202, { ok: true });
      return;
    }

    if (rpc.method === 'tools/list') {
      const boundUpstreams = this.getEndpointUpstreams(endpoint);
      const disabled = new Set(this.store.listDisabledTools());
      const lists = await Promise.all(boundUpstreams.map((u) => this.upstreams.listTools(u)));
      const tools = lists
        .flat()
        .filter((t) => !disabled.has(t.qualifiedName))
        .map((t) => ({
          name: t.qualifiedName,
          description: t.description,
          inputSchema: t.inputSchema,
        }));
      sendJson(res, 200, { jsonrpc: '2.0', id: rpc.id ?? null, result: { tools } });
      return;
    }

    if (rpc.method === 'tools/call') {
      const startedAt = Date.now();
      const toolCallId = randomUUID();
      const qualifiedName = String(rpc.params?.name ?? '');
      const args = (rpc.params?.arguments ?? {}) as Record<string, unknown>;

      if (this.store.listDisabledTools().includes(qualifiedName)) {
        sendRpcError(res, rpc.id, -32003, `Tool "${qualifiedName}" is disabled in SteelGate catalog`);
        return;
      }

      let parsed: { upstreamSlug: string; toolName: string };
      try {
        parsed = parsePrefixedToolName(qualifiedName);
      } catch (err) {
        sendRpcError(res, rpc.id, -32602, (err as Error).message);
        return;
      }

      const targetUpstream = this.getEndpointUpstreams(endpoint).find(
        (u) => u.slug === parsed.upstreamSlug
      );
      if (!targetUpstream) {
        sendRpcError(
          res,
          rpc.id,
          -32004,
          `Upstream "${parsed.upstreamSlug}" is not attached to endpoint "${endpoint.slug}"`
        );
        return;
      }

      const runtime = this.store.getRuntimeState();
      const verdict = evaluatePolicy({
        endpointId: endpoint.id,
        upstreamSlug: targetUpstream.slug,
        qualifiedToolName: qualifiedName,
        arguments: args,
        defaultEffect: endpoint.defaultEffect,
        killSwitchActive: runtime.killSwitchActive,
        killSwitchReason: runtime.killSwitchReason,
        rules: this.store.listPolicies(),
        rateLimiter: this.rateLimiter,
      });

      if (verdict.verdict === 'deny' || verdict.verdict === 'kill_switch') {
        const log = this.store.appendToolCallLog({
          endpointId: endpoint.id,
          upstreamSlug: targetUpstream.slug,
          toolName: parsed.toolName,
          qualifiedToolName: qualifiedName,
          arguments: args,
          resultSummary: verdict.reason,
          status: 'blocked',
          policyVerdict: verdict.verdict,
          matchedPolicyId: verdict.matchedRuleId,
          latencyMs: Date.now() - startedAt,
        });
        this.events.emit('tool_call', log);
        sendRpcError(res, rpc.id, -32003, `Blocked by SteelGate policy: ${verdict.reason}`);
        return;
      }

      if (verdict.verdict === 'require_approval') {
        const approval = this.store.createApprovalRequest({
          toolCallId,
          endpointId: endpoint.id,
          endpointName: endpoint.name,
          qualifiedToolName: qualifiedName,
          arguments: args,
          reason: verdict.reason,
        });
        this.events.emit('approval_required', approval);
        void this.webhook.notifyApprovalRequired(approval);

        const decision = await this.approvals.waitForDecision(approval.id, this.approvalTimeoutMs);
        if (decision !== 'approved') {
          const status = decision === 'expired' ? 'timeout' : 'rejected';
          const log = this.store.appendToolCallLog({
            endpointId: endpoint.id,
            upstreamSlug: targetUpstream.slug,
            toolName: parsed.toolName,
            qualifiedToolName: qualifiedName,
            arguments: args,
            resultSummary: `Human approval ${decision}`,
            status,
            policyVerdict: 'require_approval',
            matchedPolicyId: verdict.matchedRuleId,
            latencyMs: Date.now() - startedAt,
          });
          this.events.emit('tool_call', log);
          sendRpcError(res, rpc.id, -32003, `Tool call ${decision} during human approval`);
          return;
        }
      }

      try {
        const result = await this.upstreams.callTool(targetUpstream, parsed.toolName, args);
        const log = this.store.appendToolCallLog({
          endpointId: endpoint.id,
          upstreamSlug: targetUpstream.slug,
          toolName: parsed.toolName,
          qualifiedToolName: qualifiedName,
          arguments: args,
          resultSummary: 'Executed successfully',
          status: 'success',
          policyVerdict: verdict.verdict,
          matchedPolicyId: verdict.matchedRuleId,
          latencyMs: Date.now() - startedAt,
        });
        this.events.emit('tool_call', log);
        sendJson(res, 200, { jsonrpc: '2.0', id: rpc.id ?? null, result });
      } catch (err) {
        const message = (err as Error).message;
        const log = this.store.appendToolCallLog({
          endpointId: endpoint.id,
          upstreamSlug: targetUpstream.slug,
          toolName: parsed.toolName,
          qualifiedToolName: qualifiedName,
          arguments: args,
          resultSummary: message,
          status: 'error',
          policyVerdict: verdict.verdict,
          matchedPolicyId: verdict.matchedRuleId,
          latencyMs: Date.now() - startedAt,
        });
        this.events.emit('tool_call', log);
        sendRpcError(res, rpc.id, -32000, message);
      }
      return;
    }

    sendRpcError(res, rpc.id, -32601, `Unsupported MCP method "${rpc.method}"`);
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method === 'OPTIONS') {
      sendJson(res, 204, {});
      return;
    }

    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;

    try {
      if (req.method === 'GET' && path === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(renderDashboardHtml());
        return;
      }

      if (req.method === 'GET' && path === '/health') {
        sendJson(res, 200, {
          status: 'ok',
          service: 'steelgate-gateway',
          runtime: this.store.getRuntimeState(),
        });
        return;
      }

      if (req.method === 'POST' && path.startsWith('/mcp/')) {
        const slug = path.slice('/mcp/'.length).replace(/\/+$/, '');
        await this.handleMcpRequest(req, res, slug);
        return;
      }

      if (path.startsWith('/api/') && !isAdminAuthorized(req, this.adminToken)) {
        sendJson(res, 401, { error: 'Unauthorized admin API token' });
        return;
      }

      if (req.method === 'GET' && path === '/api/events') {
        const unsubscribe = this.events.subscribe(res);
        req.on('close', unsubscribe);
        return;
      }

      if (path === '/api/upstreams') {
        if (req.method === 'GET') {
          sendJson(res, 200, { upstreams: this.store.listUpstreams() });
          return;
        }
        if (req.method === 'POST') {
          const body = await readJsonBody<Omit<UpstreamServerConfig, 'id' | 'healthStatus'>>(req);
          const upstream = this.store.upsertUpstream(body);
          sendJson(res, 201, { upstream });
          return;
        }
      }

      if (path === '/api/endpoints') {
        if (req.method === 'GET') {
          sendJson(res, 200, { endpoints: this.store.listEndpoints() });
          return;
        }
        if (req.method === 'POST') {
          const body = await readJsonBody<{
            name: string;
            slug: string;
            upstreamIds: string[];
            defaultEffect?: 'allow' | 'deny';
          }>(req);
          const created = this.store.createEndpoint(body);
          sendJson(res, 201, created);
          return;
        }
      }

      if (path === '/api/secrets') {
        if (req.method === 'GET') {
          sendJson(res, 200, { secrets: this.store.listSecretKeys() });
          return;
        }
        if (req.method === 'POST') {
          const body = await readJsonBody<{ keyName: string; value: string }>(req);
          this.store.setSecret(body.keyName, body.value);
          sendJson(res, 201, { keyName: body.keyName, saved: true });
          return;
        }
      }

      if (path === '/api/policies') {
        if (req.method === 'GET') {
          sendJson(res, 200, { policies: this.store.listPolicies() });
          return;
        }
        if (req.method === 'POST') {
          const body = await readJsonBody<Omit<PolicyRule, 'id'>>(req);
          const policy = this.store.createPolicy(body);
          sendJson(res, 201, { policy });
          return;
        }
      }

      if (req.method === 'GET' && path === '/api/approvals') {
        const status = (url.searchParams.get('status') ?? undefined) as ApprovalStatus | undefined;
        sendJson(res, 200, { approvals: this.store.listApprovalRequests(status) });
        return;
      }

      if (req.method === 'POST' && /^\/api\/approvals\/[^/]+\/resolve$/.test(path)) {
        const id = path.split('/')[3];
        const body = await readJsonBody<{ status: 'approved' | 'rejected'; reviewer?: string }>(req);
        const resolved = this.store.resolveApprovalRequest(id, body.status, body.reviewer);
        if (!resolved) {
          sendJson(res, 404, { error: 'Approval request not found' });
          return;
        }
        this.approvals.notifyDecision(id, body.status);
        this.events.emit('approval_resolved', resolved);
        sendJson(res, 200, { approval: resolved });
        return;
      }

      if (req.method === 'GET' && path === '/api/logs') {
        const limit = Number(url.searchParams.get('limit') ?? 50);
        sendJson(res, 200, { logs: this.store.listToolCallLogs(limit) });
        return;
      }

      if (req.method === 'GET' && path === '/api/logs/export') {
        const format = url.searchParams.get('format') ?? 'jsonl';
        const limit = Number(url.searchParams.get('limit') ?? 500);
        const logs = this.store.listToolCallLogs(limit);
        if (format === 'csv') {
          const header = 'id,createdAt,endpointId,qualifiedToolName,policyVerdict,status,latencyMs,resultSummary';
          const escapeCsv = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
          const rows = logs.map((l) =>
            [
              l.id,
              l.createdAt,
              l.endpointId,
              l.qualifiedToolName,
              l.policyVerdict,
              l.status,
              l.latencyMs,
              l.resultSummary ?? '',
            ]
              .map(escapeCsv)
              .join(',')
          );
          res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8' });
          res.end([header, ...rows].join('\n'));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' });
        res.end(logs.map((l) => JSON.stringify(l)).join('\n'));
        return;
      }

      if (req.method === 'GET' && path === '/api/metrics') {
        sendJson(res, 200, {
          metrics: this.store.getMetricsSummary(),
          pendingApprovals: this.store.listApprovalRequests('pending').length,
          runtime: this.store.getRuntimeState(),
        });
        return;
      }

      if (req.method === 'GET' && path === '/metrics') {
        const m = this.store.getMetricsSummary();
        const pending = this.store.listApprovalRequests('pending').length;
        const ks = this.store.getRuntimeState().killSwitchActive ? 1 : 0;
        const body = [
          '# HELP steelgate_tool_calls_total Total tool calls processed by SteelGate',
          '# TYPE steelgate_tool_calls_total counter',
          `steelgate_tool_calls_total{status="success"} ${m.successCount}`,
          `steelgate_tool_calls_total{status="blocked"} ${m.blockedCount}`,
          `steelgate_tool_calls_total{status="error"} ${m.errorCount}`,
          `steelgate_tool_calls_total{status="rejected"} ${m.rejectedCount}`,
          '# HELP steelgate_latency_p95_ms 95th percentile tool execution latency in ms',
          '# TYPE steelgate_latency_p95_ms gauge',
          `steelgate_latency_p95_ms ${m.p95LatencyMs}`,
          '# HELP steelgate_pending_approvals Current pending HITL approvals',
          '# TYPE steelgate_pending_approvals gauge',
          `steelgate_pending_approvals ${pending}`,
          '# HELP steelgate_kill_switch_active Whether the global kill switch is active (1 or 0)',
          '# TYPE steelgate_kill_switch_active gauge',
          `steelgate_kill_switch_active ${ks}`,
          '',
        ].join('\n');
        res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' });
        res.end(body);
        return;
      }

      if (req.method === 'GET' && path === '/api/tools') {
        const disabled = new Set(this.store.listDisabledTools());
        const enabledUpstreams = this.store.listUpstreams().filter((u) => u.enabled);
        const results = await Promise.all(
          enabledUpstreams.map(async (u) => {
            try {
              const tools = await this.upstreams.listTools(u);
              return tools.map((t) => ({ ...t, enabled: !disabled.has(t.qualifiedName) }));
            } catch {
              return [];
            }
          })
        );
        sendJson(res, 200, { tools: results.flat() });
        return;
      }

      if (req.method === 'POST' && path === '/api/tools/toggle') {
        const body = await readJsonBody<{ qualifiedToolName: string; enabled: boolean }>(req);
        this.store.setToolEnabled(body.qualifiedToolName, body.enabled);
        sendJson(res, 200, { qualifiedToolName: body.qualifiedToolName, enabled: body.enabled });
        return;
      }

      if (req.method === 'POST' && path === '/api/tools/invoke') {
        const body = await readJsonBody<{ qualifiedToolName: string; arguments?: Record<string, unknown> }>(req);
        const parsed = parsePrefixedToolName(body.qualifiedToolName);
        const upstream = this.store.getUpstreamBySlug(parsed.upstreamSlug);
        if (!upstream || !upstream.enabled) {
          sendJson(res, 404, { error: `Upstream "${parsed.upstreamSlug}" not found or disabled` });
          return;
        }
        const startedAt = Date.now();
        const result = await this.upstreams.callTool(upstream, parsed.toolName, body.arguments ?? {});
        const log = this.store.appendToolCallLog({
          endpointId: 'playground',
          upstreamSlug: upstream.slug,
          toolName: parsed.toolName,
          qualifiedToolName: body.qualifiedToolName,
          arguments: body.arguments ?? {},
          resultSummary: 'Invoked via Control Plane Playground',
          status: 'success',
          policyVerdict: 'allow',
          latencyMs: Date.now() - startedAt,
        });
        this.events.emit('tool_call', log);
        sendJson(res, 200, { result });
        return;
      }

      if (req.method === 'POST' && /^\/api\/upstreams\/[^/]+\/probe$/.test(path)) {
        const slug = path.split('/')[3];
        const upstream = this.store.getUpstreamBySlug(slug);
        if (!upstream) {
          sendJson(res, 404, { error: `Upstream "${slug}" not found` });
          return;
        }
        try {
          const tools = await this.upstreams.listTools(upstream);
          sendJson(res, 200, { slug, status: 'healthy', toolCount: tools.length });
        } catch (err) {
          this.store.updateUpstreamHealth(slug, 'offline');
          sendJson(res, 502, { slug, status: 'offline', error: (err as Error).message });
        }
        return;
      }

      if (req.method === 'DELETE' && /^\/api\/policies\/[^/]+$/.test(path)) {
        const id = path.split('/')[3];
        sendJson(res, 200, { deleted: this.store.deletePolicy(id) });
        return;
      }

      if (req.method === 'DELETE' && /^\/api\/endpoints\/[^/]+$/.test(path)) {
        const id = path.split('/')[3];
        sendJson(res, 200, { deleted: this.store.deleteEndpoint(id) });
        return;
      }

      if (req.method === 'POST' && /^\/api\/endpoints\/[^/]+\/rotate$/.test(path)) {
        const id = path.split('/')[3];
        const rotated = this.store.rotateEndpointToken(id);
        if (!rotated) {
          sendJson(res, 404, { error: 'Endpoint not found' });
          return;
        }
        sendJson(res, 200, rotated);
        return;
      }

      if (req.method === 'POST' && path === '/api/policies/simulate') {
        const body = await readJsonBody<{
          endpointSlug: string;
          qualifiedToolName: string;
          arguments?: Record<string, unknown>;
        }>(req);
        const endpoint = this.store.getEndpointBySlug(body.endpointSlug);
        if (!endpoint) {
          sendJson(res, 404, { error: `Endpoint "${body.endpointSlug}" not found` });
          return;
        }
        const parsed = parsePrefixedToolName(body.qualifiedToolName);
        const runtime = this.store.getRuntimeState();
        const verdict = evaluatePolicy({
          endpointId: endpoint.id,
          upstreamSlug: parsed.upstreamSlug,
          qualifiedToolName: body.qualifiedToolName,
          arguments: body.arguments ?? {},
          defaultEffect: endpoint.defaultEffect,
          killSwitchActive: runtime.killSwitchActive,
          killSwitchReason: runtime.killSwitchReason,
          rules: this.store.listPolicies(),
        });
        sendJson(res, 200, { simulation: verdict });
        return;
      }

      if (req.method === 'DELETE' && /^\/api\/secrets\/[^/]+$/.test(path)) {
        const keyName = decodeURIComponent(path.split('/')[3]);
        sendJson(res, 200, { deleted: this.store.deleteSecret(keyName) });
        return;
      }

      if (path === '/api/kill-switch') {
        if (req.method === 'GET') {
          sendJson(res, 200, this.store.getRuntimeState());
          return;
        }
        if (req.method === 'POST') {
          const body = await readJsonBody<{ active: boolean; reason?: string }>(req);
          const runtime = this.store.setKillSwitch(body.active, body.reason);
          if (body.active) {
            this.approvals.rejectAll();
          }
          this.events.emit('kill_switch', runtime);
          void this.webhook.notifyKillSwitch(runtime);
          sendJson(res, 200, runtime);
          return;
        }
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      sendJson(res, 500, { error: (err as Error).message });
    }
  }

  async listen(port = 4310, host = '127.0.0.1'): Promise<{ port: number; host: string; url: string }> {
    this.server = createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    await new Promise<void>((resolve) => {
      this.server!.listen(port, host, () => resolve());
    });
    const addr = this.server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : port;
    return { port: actualPort, host, url: `http://${host}:${actualPort}` };
  }

  async close(): Promise<void> {
    this.approvals.rejectAll();
    await this.upstreams.closeAll();
    this.events.closeAll();
    if (this.server) {
      await new Promise<void>((resolve, reject) => {
        this.server!.close((err) => (err ? reject(err) : resolve()));
      });
    }
  }
}
