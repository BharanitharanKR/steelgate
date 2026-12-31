import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { prefixToolName, type ToolDefinition, type UpstreamServerConfig } from '@steelgate/shared';
import type { SteelGateStore } from '@steelgate/db';
import { validateSafeUpstreamUrl } from '@steelgate/policy-engine';
import {
  compileOpenApiTools,
  executeOpenApiTool,
  type CompiledOpenApiTool,
  type OpenApiSpec,
} from '@steelgate/openapi-adapter';

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

class StdioMcpConnection {
  private process?: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private readonly inflight = new Map<number, PendingRpc>();
  private initialized = false;
  private closing = false;
  private readonly config: UpstreamServerConfig;
  private readonly store: SteelGateStore;

  constructor(config: UpstreamServerConfig, store: SteelGateStore) {
    this.config = config;
    this.store = store;
  }

  private buildIsolatedEnv(): NodeJS.ProcessEnv {
    // Strip parent environment to prevent secret leakage; only expose PATH + bound secrets.
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    };
    for (const key of this.config.secretKeys ?? []) {
      const val = this.store.getSecret(key);
      if (val !== undefined) {
        env[key] = val;
      }
    }
    return env;
  }

  async ensureReady(): Promise<void> {
    if (this.process && !this.process.killed && this.initialized) {
      return;
    }
    if (!this.config.command) {
      throw new Error(`Upstream "${this.config.slug}" is missing command for stdio transport`);
    }

    this.process = spawn(this.config.command, this.config.args ?? [], {
      env: this.buildIsolatedEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const rl = createInterface({ input: this.process.stdout });
    rl.on('line', (line) => {
      if (!line.trim()) return;
      try {
        const msg = JSON.parse(line) as JsonRpcResponse;
        const id = Number(msg.id);
        const pending = this.inflight.get(id);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.inflight.delete(id);
        if (msg.error) {
          pending.reject(new Error(msg.error.message));
        } else {
          pending.resolve(msg.result);
        }
      } catch {
        // Ignore non-JSON diagnostic lines from child stdout.
      }
    });

    this.process.on('exit', () => {
      this.initialized = false;
      if (!this.closing && this.store.isOpen()) {
        this.store.updateUpstreamHealth(this.config.slug, 'offline');
      }
      for (const [id, pending] of this.inflight.entries()) {
        clearTimeout(pending.timer);
        pending.reject(new Error(`Upstream "${this.config.slug}" exited unexpectedly`));
        this.inflight.delete(id);
      }
    });

    await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'steelgate', version: '0.1.0' },
    });
    this.notify('notifications/initialized', {});
    this.initialized = true;
    this.store.updateUpstreamHealth(this.config.slug, 'healthy');
  }

  private notify(method: string, params: Record<string, unknown>): void {
    this.process?.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  async request(method: string, params: Record<string, unknown>, timeoutMs = 30_000): Promise<unknown> {
    if (!this.process) {
      throw new Error(`Upstream "${this.config.slug}" process not started`);
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.inflight.delete(id);
        reject(new Error(`Upstream "${this.config.slug}" timed out on ${method}`));
      }, timeoutMs);
      timer.unref?.();

      this.inflight.set(id, { resolve, reject, timer });
      this.process!.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  async close(): Promise<void> {
    this.closing = true;
    this.initialized = false;
    const proc = this.process;
    if (proc && proc.exitCode === null && !proc.killed) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 1000);
        timer.unref?.();
        proc.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        proc.kill('SIGTERM');
      });
    }
  }
}

/**
 * Manages upstream MCP servers (stdio, HTTP, and OpenAPI adapters).
 */
export class UpstreamManager {
  private readonly stdioConnections = new Map<string, StdioMcpConnection>();
  private readonly openApiCache = new Map<string, CompiledOpenApiTool[]>();
  private readonly store: SteelGateStore;
  private readonly allowPrivateNetwork: boolean;

  constructor(store: SteelGateStore, options: { allowPrivateNetwork?: boolean } = {}) {
    this.store = store;
    this.allowPrivateNetwork = options.allowPrivateNetwork ?? process.env.STEELGATE_ALLOW_PRIVATE_URLS === 'true';
  }

  private assertSafeUrl(url: string, slug: string): void {
    const check = validateSafeUpstreamUrl(url, { allowPrivateNetwork: this.allowPrivateNetwork });
    if (!check.safe) {
      throw new Error(`Upstream "${slug}" URL rejected: ${check.reason}`);
    }
  }

  private resolveHeaders(config: UpstreamServerConfig): Record<string, string> {
    const resolved: Record<string, string> = {};
    for (const [header, template] of Object.entries(config.headers ?? {})) {
      resolved[header] = template.replace(/\{\{([A-Z0-9_]+)\}\}/g, (_, key: string) => {
        return this.store.getSecret(key) ?? '';
      });
    }
    return resolved;
  }

  private async fetchOpenApiTools(config: UpstreamServerConfig): Promise<CompiledOpenApiTool[]> {
    const cached = this.openApiCache.get(config.slug);
    if (cached) return cached;
    if (!config.url) {
      throw new Error(`OpenAPI upstream "${config.slug}" requires spec url`);
    }
    this.assertSafeUrl(config.url, config.slug);
    const res = await fetch(config.url, { headers: this.resolveHeaders(config) });
    if (!res.ok) {
      throw new Error(`Failed to fetch OpenAPI spec for "${config.slug}": HTTP ${res.status}`);
    }
    const spec = (await res.json()) as OpenApiSpec;
    const compiled = compileOpenApiTools(config.slug, spec, new URL(config.url).origin);
    this.openApiCache.set(config.slug, compiled);
    this.store.updateUpstreamHealth(config.slug, 'healthy');
    return compiled;
  }

  async listTools(config: UpstreamServerConfig): Promise<ToolDefinition[]> {
    if (!config.enabled) return [];

    if (config.transport === 'stdio') {
      let conn = this.stdioConnections.get(config.slug);
      if (!conn) {
        conn = new StdioMcpConnection(config, this.store);
        this.stdioConnections.set(config.slug, conn);
      }
      await conn.ensureReady();
      const result = (await conn.request('tools/list', {})) as {
        tools?: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>;
      };
      return (result.tools ?? []).map((t) => ({
        qualifiedName: prefixToolName(config.slug, t.name),
        upstreamSlug: config.slug,
        originalName: t.name,
        description: t.description,
        inputSchema: t.inputSchema ?? { type: 'object', properties: {} },
        enabled: true,
        riskLevel: /delete|drop|remove|destroy/i.test(t.name) ? 'high' : 'low',
      }));
    }

    if (config.transport === 'http' || config.transport === 'sse') {
      if (!config.url) throw new Error(`Upstream "${config.slug}" requires url`);
      this.assertSafeUrl(config.url, config.slug);
      const res = await fetch(config.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.resolveHeaders(config),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      });
      const rpc = (await res.json()) as JsonRpcResponse;
      if (rpc.error) throw new Error(rpc.error.message);
      this.store.updateUpstreamHealth(config.slug, 'healthy');
      const tools = ((rpc.result as { tools?: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }> })?.tools) ?? [];
      return tools.map((t) => ({
        qualifiedName: prefixToolName(config.slug, t.name),
        upstreamSlug: config.slug,
        originalName: t.name,
        description: t.description,
        inputSchema: t.inputSchema ?? { type: 'object', properties: {} },
        enabled: true,
        riskLevel: /delete|drop|remove|destroy/i.test(t.name) ? 'high' : 'low',
      }));
    }

    if (config.transport === 'openapi') {
      const compiled = await this.fetchOpenApiTools(config);
      return compiled.map((c) => c.definition);
    }

    return [];
  }

  async callTool(
    config: UpstreamServerConfig,
    originalToolName: string,
    args: Record<string, unknown>
  ): Promise<unknown> {
    if (config.transport === 'stdio') {
      let conn = this.stdioConnections.get(config.slug);
      if (!conn) {
        conn = new StdioMcpConnection(config, this.store);
        this.stdioConnections.set(config.slug, conn);
      }
      await conn.ensureReady();
      return conn.request('tools/call', { name: originalToolName, arguments: args });
    }

    if (config.transport === 'http' || config.transport === 'sse') {
      if (!config.url) throw new Error(`Upstream "${config.slug}" requires url`);
      this.assertSafeUrl(config.url, config.slug);
      const res = await fetch(config.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.resolveHeaders(config),
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: Date.now(),
          method: 'tools/call',
          params: { name: originalToolName, arguments: args },
        }),
      });
      const rpc = (await res.json()) as JsonRpcResponse;
      if (rpc.error) throw new Error(rpc.error.message);
      return rpc.result;
    }

    if (config.transport === 'openapi') {
      const compiled = await this.fetchOpenApiTools(config);
      const target = compiled.find((c) => c.definition.originalName === originalToolName);
      if (!target) {
        throw new Error(`OpenAPI tool "${originalToolName}" not found on "${config.slug}"`);
      }
      const response = await executeOpenApiTool(target, args, this.resolveHeaders(config));
      return {
        content: [{ type: 'text', text: JSON.stringify(response.body) }],
        isError: response.status >= 400,
      };
    }

    throw new Error(`Unsupported transport "${config.transport}"`);
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.stdioConnections.values()].map((conn) => conn.close()));
    this.stdioConnections.clear();
  }
}
