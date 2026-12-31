export interface SteelGateClientOptions {
  baseUrl: string;
  endpointSlug: string;
  token: string;
  adminToken?: string;
  fetchImpl?: typeof fetch;
}

export interface McpToolItem {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

/**
 * Typed TypeScript client for invoking MCP tools and admin operations through SteelGate.
 */
export class SteelGateClient {
  private readonly baseUrl: string;
  private readonly endpointSlug: string;
  private readonly token: string;
  private readonly adminToken?: string;
  private readonly fetchImpl: typeof fetch;
  private rpcId = 1;

  constructor(options: SteelGateClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.endpointSlug = options.endpointSlug;
    this.token = options.token;
    this.adminToken = options.adminToken;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async rpc<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const res = await this.fetchImpl(`${this.baseUrl}/mcp/${this.endpointSlug}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: this.rpcId++,
        method,
        params,
      }),
    });
    const payload = (await res.json()) as { result?: T; error?: { message: string } };
    if (!res.ok || payload.error) {
      throw new Error(payload.error?.message ?? `SteelGate RPC failed with HTTP ${res.status}`);
    }
    return payload.result as T;
  }

  private adminHeaders(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      ...(this.adminToken ? { Authorization: `Bearer ${this.adminToken}` } : {}),
    };
  }

  async initialize(): Promise<Record<string, unknown>> {
    return this.rpc('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'steelgate-sdk', version: '0.1.0' },
    });
  }

  async listTools(): Promise<McpToolItem[]> {
    const res = await this.rpc<{ tools: McpToolItem[] }>('tools/list');
    return res.tools;
  }

  async callTool<T = unknown>(qualifiedName: string, args: Record<string, unknown> = {}): Promise<T> {
    return this.rpc<T>('tools/call', { name: qualifiedName, arguments: args });
  }

  async getHealth(): Promise<Record<string, unknown>> {
    const res = await this.fetchImpl(`${this.baseUrl}/health`);
    return (await res.json()) as Record<string, unknown>;
  }

  async resolveApproval(
    approvalId: string,
    status: 'approved' | 'rejected',
    reviewer = 'sdk'
  ): Promise<unknown> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/approvals/${approvalId}/resolve`, {
      method: 'POST',
      headers: this.adminHeaders(),
      body: JSON.stringify({ status, reviewer }),
    });
    return res.json();
  }
}
