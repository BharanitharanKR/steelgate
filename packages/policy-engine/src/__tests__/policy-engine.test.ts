import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { PolicyRule } from '@steelgate/shared';
import { evaluatePolicy, SlidingWindowRateLimiter } from '../index.ts';

const baseRules: PolicyRule[] = [
  {
    id: 'r-allow-pg',
    name: 'Allow Postgres Read-Only',
    toolPattern: 'postgres__*',
    effect: 'allow',
    conditions: { sqlReadOnly: true },
    priority: 10,
    enabled: true,
  },
  {
    id: 'r-approve-gh-write',
    name: 'Require Approval on GitHub Mutations',
    toolPattern: 'github__create_*',
    effect: 'require_approval',
    priority: 20,
    enabled: true,
  },
  {
    id: 'r-deny-delete',
    name: 'Deny All Delete Tools',
    toolPattern: '*__delete_*',
    effect: 'deny',
    priority: 100,
    enabled: true,
  },
];

describe('evaluatePolicy', () => {
  it('blocks everything when kill switch is active', () => {
    const res = evaluatePolicy({
      endpointId: 'ep-1',
      upstreamSlug: 'postgres',
      qualifiedToolName: 'postgres__query',
      arguments: { sql: 'SELECT 1' },
      defaultEffect: 'allow',
      killSwitchActive: true,
      killSwitchReason: 'Incident response',
      rules: baseRules,
    });
    assert.equal(res.verdict, 'kill_switch');
  });

  it('allows safe SELECT queries and blocks SQL mutations', () => {
    const safe = evaluatePolicy({
      endpointId: 'ep-1',
      upstreamSlug: 'postgres',
      qualifiedToolName: 'postgres__query',
      arguments: { sql: 'SELECT id, name FROM users WHERE active = true' },
      defaultEffect: 'deny',
      killSwitchActive: false,
      rules: baseRules,
    });
    assert.equal(safe.verdict, 'allow');

    const unsafe = evaluatePolicy({
      endpointId: 'ep-1',
      upstreamSlug: 'postgres',
      qualifiedToolName: 'postgres__query',
      arguments: { sql: '/* sneak */ DELETE FROM users;' },
      defaultEffect: 'allow',
      killSwitchActive: false,
      rules: baseRules,
    });
    assert.equal(unsafe.verdict, 'deny');
  });

  it('gives deny precedence over require_approval and allow', () => {
    const res = evaluatePolicy({
      endpointId: 'ep-1',
      upstreamSlug: 'github',
      qualifiedToolName: 'github__delete_repo',
      arguments: {},
      defaultEffect: 'allow',
      killSwitchActive: false,
      rules: baseRules,
    });
    assert.equal(res.verdict, 'deny');
    assert.equal(res.matchedRuleId, 'r-deny-delete');
  });

  it('requires human approval for matching risky mutations', () => {
    const res = evaluatePolicy({
      endpointId: 'ep-1',
      upstreamSlug: 'github',
      qualifiedToolName: 'github__create_issue',
      arguments: { title: 'Bug' },
      defaultEffect: 'deny',
      killSwitchActive: false,
      rules: baseRules,
    });
    assert.equal(res.verdict, 'require_approval');
  });

  it('enforces per-minute rate limits', () => {
    const limiter = new SlidingWindowRateLimiter();
    const rules: PolicyRule[] = [
      {
        id: 'r-rate',
        name: 'Rate Limit Fetch',
        toolPattern: 'web__fetch',
        effect: 'allow',
        conditions: { maxCallsPerMinute: 2, allowedDomains: ['example.com'] },
        priority: 10,
        enabled: true,
      },
    ];
    const call = (nowMs: number) =>
      evaluatePolicy({
        endpointId: 'ep-1',
        upstreamSlug: 'web',
        qualifiedToolName: 'web__fetch',
        arguments: { url: 'https://docs.example.com/guide' },
        defaultEffect: 'deny',
        killSwitchActive: false,
        rules,
        rateLimiter: limiter,
        nowMs,
      });

    assert.equal(call(1000).verdict, 'allow');
    assert.equal(call(2000).verdict, 'allow');
    assert.equal(call(3000).verdict, 'deny');
  });
});
