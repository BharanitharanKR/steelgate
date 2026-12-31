import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SteelGateClient } from '../index.ts';

describe('SteelGateClient SDK', () => {
  it('sends MCP JSON-RPC requests with Bearer auth and parses tool results', async () => {
    const requests: Array<{ url: string; auth: string | null; method: string }> = [];
    const client = new SteelGateClient({
      baseUrl: 'http://127.0.0.1:4310/',
      endpointSlug: 'agent-1',
      token: 'sg_live_test_token',
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { method: string };
        const headers = new Headers(init?.headers);
        requests.push({
          url: String(url),
          auth: headers.get('authorization'),
          method: body.method,
        });
        if (body.method === 'tools/list') {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              result: { tools: [{ name: 'ws__ping', inputSchema: { type: 'object' } }] },
            })
          );
        }
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            result: { content: [{ type: 'text', text: 'pong' }] },
          })
        );
      }) as typeof fetch,
    });

    const tools = await client.listTools();
    assert.equal(tools.length, 1);
    assert.equal(tools[0].name, 'ws__ping');

    const res = await client.callTool<{ content: Array<{ text: string }> }>('ws__ping', {});
    assert.equal(res.content[0].text, 'pong');
    assert.equal(requests[0].url, 'http://127.0.0.1:4310/mcp/agent-1');
    assert.equal(requests[0].auth, 'Bearer sg_live_test_token');
  });
});
