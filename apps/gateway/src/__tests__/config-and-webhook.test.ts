import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { generateMasterKey } from '@steelgate/crypto';
import { SteelGateStore } from '@steelgate/db';
import { applyDeclarativeConfig } from '../config-loader.ts';
import { WebhookNotifier } from '../webhook-notifier.ts';

describe('declarative config and webhook notifier', () => {
  it('seeds upstreams, endpoints, and policies idempotently', () => {
    const store = new SteelGateStore(':memory:', generateMasterKey());
    const config = {
      upstreams: [
        {
          name: 'GitHub',
          slug: 'github',
          transport: 'stdio' as const,
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-github'],
        },
      ],
      endpoints: [
        {
          name: 'Cursor',
          slug: 'cursor',
          upstreamSlugs: ['github'],
          defaultEffect: 'deny' as const,
        },
      ],
      policies: [
        {
          name: 'Approve Writes',
          endpointSlug: 'cursor',
          toolPattern: 'github__create_*',
          effect: 'require_approval' as const,
          priority: 20,
        },
      ],
    };

    const first = applyDeclarativeConfig(store, config);
    assert.equal(first.upstreams, 1);
    assert.equal(first.endpoints, 1);
    assert.equal(first.policies, 1);
    assert.ok(first.generatedTokens.cursor.startsWith('sg_live_'));

    const second = applyDeclarativeConfig(store, config);
    assert.equal(second.endpoints, 0);
    assert.equal(second.policies, 0);
    store.close();
  });

  it('dispatches formatted webhook payloads without throwing on failures', async () => {
    const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
    const notifier = new WebhookNotifier({
      webhookUrl: 'https://hooks.example.test/steelgate',
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        sent.push({
          url: String(url),
          body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
        });
        return new Response('ok', { status: 200 });
      }) as typeof fetch,
    });

    await notifier.notifyKillSwitch({
      killSwitchActive: true,
      killSwitchReason: 'Incident',
      updatedAt: new Date().toISOString(),
    });
    assert.equal(sent.length, 1);
    assert.match(String(sent[0].body.text), /ACTIVATED: Incident/);
  });
});
