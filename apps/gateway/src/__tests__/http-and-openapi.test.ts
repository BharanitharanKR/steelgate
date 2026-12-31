import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { generateMasterKey } from '@steelgate/crypto';
import { SteelGateStore } from '@steelgate/db';
import { SteelGateServer } from '../server.ts';

describe('HTTP MCP, OpenAPI upstream, and Admin Auth', () => {
  it('proxies HTTP MCP and OpenAPI upstreams with injected secret headers and enforces adminToken', async () => {
    // 1. Mock OpenAPI + REST backend
    const openApiServer = createServer(async (req, res) => {
      if (req.url === '/openapi.json') {
        const port = (openApiServer.address() as { port: number }).port;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            openapi: '3.1.0',
            servers: [{ url: `http://127.0.0.1:${port}` }],
            paths: {
              '/items/{id}': {
                get: {
                  operationId: 'getItem',
                  parameters: [{ name: 'id', in: 'path', required: true }],
                },
              },
            },
          })
        );
        return;
      }
      if (req.url === '/items/42') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 42, authHeader: req.headers.authorization ?? null }));
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => openApiServer.listen(0, '127.0.0.1', r));
    const openApiPort = (openApiServer.address() as { port: number }).port;

    // 2. Mock Remote HTTP MCP server
    const httpMcpServer = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const rpc = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        id: number;
        method: string;
        params?: { name?: string };
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (rpc.method === 'tools/list') {
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: { tools: [{ name: 'ping', inputSchema: { type: 'object', properties: {} } }] },
          })
        );
        return;
      }
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { content: [{ type: 'text', text: `pong:${req.headers['x-api-key'] ?? 'none'}` }] },
        })
      );
    });
    await new Promise<void>((r) => httpMcpServer.listen(0, '127.0.0.1', r));
    const httpMcpPort = (httpMcpServer.address() as { port: number }).port;

    const store = new SteelGateStore(':memory:', generateMasterKey());
    const gateway = new SteelGateServer({
      store,
      allowPrivateNetwork: true,
      adminToken: 'admin-secret-xyz',
    });
    const { url } = await gateway.listen(0, '127.0.0.1');

    try {
      store.setSecret('REMOTE_KEY', 'key-123');
      store.setSecret('OPENAPI_TOKEN', 'oa-456');

      const remoteUp = store.upsertUpstream({
        name: 'Remote HTTP MCP',
        slug: 'remote',
        transport: 'http',
        url: `http://127.0.0.1:${httpMcpPort}/mcp`,
        headers: { 'x-api-key': '{{REMOTE_KEY}}' },
        enabled: true,
      });

      const oaUp = store.upsertUpstream({
        name: 'Inventory OpenAPI',
        slug: 'inv',
        transport: 'openapi',
        url: `http://127.0.0.1:${openApiPort}/openapi.json`,
        headers: { Authorization: 'Bearer {{OPENAPI_TOKEN}}' },
        enabled: true,
      });

      const { endpoint, rawToken } = store.createEndpoint({
        name: 'Hybrid Endpoint',
        slug: 'hybrid',
        upstreamIds: [remoteUp.id, oaUp.id],
        defaultEffect: 'allow',
      });

      // Admin API enforces adminToken
      const unauthAdmin = await fetch(`${url}/api/logs`);
      assert.equal(unauthAdmin.status, 401);

      const authAdmin = await fetch(`${url}/api/logs`, {
        headers: { Authorization: 'Bearer admin-secret-xyz' },
      });
      assert.equal(authAdmin.status, 200);

      // Call Remote HTTP MCP tool
      const remoteCall = await fetch(`${url}/mcp/${endpoint.slug}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rawToken}` },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'remote__ping', arguments: {} },
        }),
      });
      const remoteJson = (await remoteCall.json()) as {
        result: { content: Array<{ text: string }> };
      };
      assert.equal(remoteJson.result.content[0].text, 'pong:key-123');

      // Call compiled OpenAPI tool
      const oaCall = await fetch(`${url}/mcp/${endpoint.slug}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rawToken}` },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'inv__getItem', arguments: { id: '42' } },
        }),
      });
      const oaJson = (await oaCall.json()) as {
        result: { content: Array<{ text: string }> };
      };
      const parsedBody = JSON.parse(oaJson.result.content[0].text) as {
        id: number;
        authHeader: string;
      };
      assert.equal(parsedBody.id, 42);
      assert.equal(parsedBody.authHeader, 'Bearer oa-456');
    } finally {
      await gateway.close();
      store.close();
      await new Promise<void>((r) => openApiServer.close(() => r()));
      await new Promise<void>((r) => httpMcpServer.close(() => r()));
    }
  });
});
