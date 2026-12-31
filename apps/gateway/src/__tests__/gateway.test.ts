import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateMasterKey } from '@steelgate/crypto';
import { SteelGateStore } from '@steelgate/db';
import { SteelGateServer } from '../server.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const mockServerPath = resolve(__dirname, 'mock-mcp-server.ts');

describe('SteelGateServer end-to-end', () => {
  it('aggregates stdio MCP tools, injects isolated secrets, blocks SQL mutations, and pauses for HITL approvals', async () => {
    process.env.PARENT_ONLY = 'should-not-leak';
    const store = new SteelGateStore(':memory:', generateMasterKey());
    const gateway = new SteelGateServer({ store, approvalTimeoutMs: 5000 });
    const { url } = await gateway.listen(0, '127.0.0.1');

    try {
      store.setSecret('MOCK_SECRET', 'vault-injected-999');

      const upstream = store.upsertUpstream({
        name: 'Workspace Tools',
        slug: 'ws',
        transport: 'stdio',
        command: process.execPath,
        args: [mockServerPath],
        secretKeys: ['MOCK_SECRET'],
        enabled: true,
      });

      const { endpoint, rawToken } = store.createEndpoint({
        name: 'Agent Endpoint',
        slug: 'agent',
        upstreamIds: [upstream.id],
        defaultEffect: 'deny',
      });

      store.createPolicy({
        name: 'Allow Read-Only SQL',
        toolPattern: 'ws__query',
        effect: 'allow',
        conditions: { sqlReadOnly: true },
        priority: 10,
        enabled: true,
      });
      store.createPolicy({
        name: 'Allow Env Check',
        toolPattern: 'ws__echo_env',
        effect: 'allow',
        priority: 10,
        enabled: true,
      });
      store.createPolicy({
        name: 'Approve Issue Creation',
        toolPattern: 'ws__create_issue',
        effect: 'require_approval',
        priority: 20,
        enabled: true,
      });

      const callRpc = async (method: string, params: Record<string, unknown> = {}) => {
        const res = await fetch(`${url}/mcp/${endpoint.slug}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${rawToken}`,
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        });
        return res.json() as Promise<{ result?: Record<string, unknown>; error?: { message: string } }>;
      };

      // 0. Control plane UI loads at GET /
      const uiRes = await fetch(`${url}/`);
      assert.equal(uiRes.status, 200);
      const uiHtml = await uiRes.text();
      assert.match(uiHtml, /STEELGATE/);

      // 1. tools/list returns namespaced tools
      const listRes = await callRpc('tools/list');
      const toolNames = (listRes.result?.tools as Array<{ name: string }>).map((t) => t.name);
      assert.deepEqual(toolNames, ['ws__query', 'ws__create_issue', 'ws__echo_env']);

      // 2. Secret vault injects bound secret and strips parent env
      const envRes = await callRpc('tools/call', { name: 'ws__echo_env', arguments: {} });
      const envText = (envRes.result?.content as Array<{ text: string }>)[0].text;
      assert.equal(envText, 'secret=vault-injected-999;parent=isolated');

      // 3. SQL guard blocks mutating queries
      const blockedSql = await callRpc('tools/call', {
        name: 'ws__query',
        arguments: { sql: 'DROP TABLE users' },
      });
      assert.match(blockedSql.error?.message ?? '', /Blocked by SteelGate policy/);

      // 4. HITL approval pauses tool call until approved via API
      const pendingCallPromise = callRpc('tools/call', {
        name: 'ws__create_issue',
        arguments: { title: 'Ship SteelGate' },
      });

      let approvalId = '';
      for (let i = 0; i < 30; i++) {
        const pendingRes = await fetch(`${url}/api/approvals?status=pending`);
        const pendingJson = (await pendingRes.json()) as { approvals: Array<{ id: string }> };
        if (pendingJson.approvals.length > 0) {
          approvalId = pendingJson.approvals[0].id;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.ok(approvalId, 'Expected a pending HITL approval request');

      await fetch(`${url}/api/approvals/${approvalId}/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'approved', reviewer: 'bharani' }),
      });

      const approvedCall = await pendingCallPromise;
      const approvedText = (approvedCall.result?.content as Array<{ text: string }>)[0].text;
      assert.match(approvedText, /executed:create_issue/);

      // 5. Global Kill Switch immediately blocks calls
      await fetch(`${url}/api/kill-switch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active: true, reason: 'Maintenance' }),
      });
      const killed = await callRpc('tools/call', { name: 'ws__echo_env', arguments: {} });
      assert.match(killed.error?.message ?? '', /Maintenance/);

      // 6. Audit logs recorded all attempts
      const logsRes = await fetch(`${url}/api/logs`);
      const logsJson = (await logsRes.json()) as { logs: Array<{ status: string }> };
      assert.equal(logsJson.logs.length, 4);

      // 7. Tools catalog, toggle, metrics, Prometheus, and log export work
      const toolsRes = await fetch(`${url}/api/tools`);
      const toolsJson = (await toolsRes.json()) as { tools: Array<{ qualifiedName: string }> };
      assert.equal(toolsJson.tools.length, 3);

      await fetch(`${url}/api/tools/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ qualifiedToolName: 'ws__echo_env', enabled: false }),
      });
      const filteredList = await callRpc('tools/list');
      const filteredNames = (filteredList.result?.tools as Array<{ name: string }>).map((t) => t.name);
      assert.equal(filteredNames.includes('ws__echo_env'), false);

      const promRes = await fetch(`${url}/metrics`);
      const promText = await promRes.text();
      assert.match(promText, /steelgate_tool_calls_total\{status="success"\} 2/);

      const csvRes = await fetch(`${url}/api/logs/export?format=csv`);
      const csvText = await csvRes.text();
      assert.match(csvText, /qualifiedToolName/);

      const probeRes = await fetch(`${url}/api/upstreams/ws/probe`, { method: 'POST' });
      const probeJson = (await probeRes.json()) as { status: string; toolCount: number };
      assert.equal(probeJson.status, 'healthy');
      assert.equal(probeJson.toolCount, 3);

      // 8. Policy simulator dry-run (after clearing kill switch) and endpoint token rotation
      await fetch(`${url}/api/kill-switch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active: false }),
      });
      const simRes = await fetch(`${url}/api/policies/simulate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          endpointSlug: endpoint.slug,
          qualifiedToolName: 'ws__query',
          arguments: { sql: 'DELETE FROM users' },
        }),
      });
      const simJson = (await simRes.json()) as { simulation: { verdict: string } };
      assert.equal(simJson.simulation.verdict, 'deny');

      const rotRes = await fetch(`${url}/api/endpoints/${endpoint.id}/rotate`, { method: 'POST' });
      const rotJson = (await rotRes.json()) as { rawToken: string };
      assert.ok(rotJson.rawToken.startsWith('sg_live_'));
      assert.notEqual(rotJson.rawToken, rawToken);
    } finally {
      delete process.env.PARENT_ONLY;
      await gateway.close();
      store.close();
    }
  });
});
