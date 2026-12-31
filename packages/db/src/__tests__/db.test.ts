import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { generateMasterKey, verifyToken } from '@steelgate/crypto';
import { SteelGateStore } from '../index.ts';

describe('SteelGateStore', () => {
  it('stores encrypted secrets, virtual endpoints, policies, approvals, and redacted logs', () => {
    const store = new SteelGateStore(':memory:', generateMasterKey());

    store.setSecret('GITHUB_TOKEN', 'ghp_top_secret_1234567890');
    assert.equal(store.getSecret('GITHUB_TOKEN'), 'ghp_top_secret_1234567890');
    assert.deepEqual(
      store.listSecretKeys().map((k) => k.keyName),
      ['GITHUB_TOKEN']
    );

    const upstream = store.upsertUpstream({
      name: 'GitHub',
      slug: 'github',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-github'],
      secretKeys: ['GITHUB_TOKEN'],
      enabled: true,
    });

    const { endpoint, rawToken } = store.createEndpoint({
      name: 'Cursor Dev',
      slug: 'cursor-dev',
      upstreamIds: [upstream.id],
      defaultEffect: 'deny',
    });
    assert.equal(verifyToken(rawToken, endpoint.tokenHash), true);

    const policy = store.createPolicy({
      name: 'Require Approval on Issues',
      toolPattern: 'github__create_issue',
      effect: 'require_approval',
      priority: 50,
      enabled: true,
    });
    assert.equal(store.listPolicies()[0].id, policy.id);

    const approval = store.createApprovalRequest({
      toolCallId: 'call-1',
      endpointId: endpoint.id,
      endpointName: endpoint.name,
      qualifiedToolName: 'github__create_issue',
      arguments: { title: 'Test', apiKey: 'raw-secret' },
      reason: 'Matched policy',
    });
    assert.equal(approval.argumentsRedacted.apiKey, '[REDACTED]');

    const resolved = store.resolveApprovalRequest(approval.id, 'approved', 'bharani');
    assert.equal(resolved?.status, 'approved');

    const log = store.appendToolCallLog({
      endpointId: endpoint.id,
      upstreamSlug: 'github',
      toolName: 'create_issue',
      qualifiedToolName: 'github__create_issue',
      arguments: { token: 'ghp_1234567890abcdef1234567890' },
      status: 'success',
      policyVerdict: 'require_approval',
      matchedPolicyId: policy.id,
      latencyMs: 42,
    });
    assert.equal(log.argumentsRedacted.token, '[REDACTED]');
    assert.equal(store.listToolCallLogs().length, 1);

    const ks = store.setKillSwitch(true, 'Emergency stop');
    assert.equal(ks.killSwitchActive, true);

    store.setToolEnabled('github__create_issue', false);
    assert.deepEqual(store.listDisabledTools(), ['github__create_issue']);
    store.setToolEnabled('github__create_issue', true);
    assert.deepEqual(store.listDisabledTools(), []);

    const metrics = store.getMetricsSummary();
    assert.equal(metrics.totalCalls, 1);
    assert.equal(metrics.successCount, 1);

    assert.equal(store.deletePolicy(policy.id), true);
    const rotated = store.rotateEndpointToken(endpoint.id);
    assert.ok(rotated?.rawToken.startsWith('sg_live_'));
    assert.notEqual(rotated?.rawToken, rawToken);
    assert.equal(verifyToken(rotated!.rawToken, rotated!.endpoint.tokenHash), true);
    assert.equal(verifyToken(rawToken, rotated!.endpoint.tokenHash), false);

    assert.equal(store.deleteEndpoint(endpoint.id), true);
    assert.equal(store.deleteSecret('GITHUB_TOKEN'), true);
    store.close();
  });
});
