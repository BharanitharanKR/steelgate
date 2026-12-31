import { readFileSync } from 'node:fs';
import type { SteelGateStore } from '@steelgate/db';
import type { PolicyConditions, PolicyEffect, TransportType } from '@steelgate/shared';

export interface DeclarativeConfig {
  upstreams?: Array<{
    name: string;
    slug: string;
    transport: TransportType;
    command?: string;
    args?: string[];
    url?: string;
    headers?: Record<string, string>;
    secretKeys?: string[];
    enabled?: boolean;
  }>;
  endpoints?: Array<{
    name: string;
    slug: string;
    upstreamSlugs: string[];
    defaultEffect?: 'allow' | 'deny';
  }>;
  policies?: Array<{
    name: string;
    endpointSlug?: string;
    upstreamSlug?: string;
    toolPattern: string;
    effect: PolicyEffect;
    conditions?: PolicyConditions;
    priority?: number;
    enabled?: boolean;
  }>;
}

/**
 * Seed upstreams, virtual endpoints, and policy rules from a declarative JSON config file.
 */
export function applyDeclarativeConfig(
  store: SteelGateStore,
  config: DeclarativeConfig
): { upstreams: number; endpoints: number; policies: number; generatedTokens: Record<string, string> } {
  const slugToUpstreamId = new Map<string, string>();
  const slugToEndpointId = new Map<string, string>();
  const generatedTokens: Record<string, string> = {};

  for (const u of store.listUpstreams()) {
    slugToUpstreamId.set(u.slug, u.id);
  }
  for (const ep of store.listEndpoints()) {
    slugToEndpointId.set(ep.slug, ep.id);
  }

  let upstreamCount = 0;
  for (const u of config.upstreams ?? []) {
    const saved = store.upsertUpstream({
      name: u.name,
      slug: u.slug,
      transport: u.transport,
      command: u.command,
      args: u.args,
      url: u.url,
      headers: u.headers,
      secretKeys: u.secretKeys,
      enabled: u.enabled ?? true,
    });
    slugToUpstreamId.set(saved.slug, saved.id);
    upstreamCount++;
  }

  let endpointCount = 0;
  for (const ep of config.endpoints ?? []) {
    if (slugToEndpointId.has(ep.slug)) continue;
    const upstreamIds = ep.upstreamSlugs
      .map((s) => slugToUpstreamId.get(s))
      .filter((id): id is string => Boolean(id));
    const created = store.createEndpoint({
      name: ep.name,
      slug: ep.slug,
      upstreamIds,
      defaultEffect: ep.defaultEffect ?? 'deny',
    });
    slugToEndpointId.set(created.endpoint.slug, created.endpoint.id);
    generatedTokens[created.endpoint.slug] = created.rawToken;
    endpointCount++;
  }

  const existingPolicyNames = new Set(store.listPolicies().map((p) => p.name));
  let policyCount = 0;
  for (const p of config.policies ?? []) {
    if (existingPolicyNames.has(p.name)) continue;
    store.createPolicy({
      name: p.name,
      endpointId: p.endpointSlug ? slugToEndpointId.get(p.endpointSlug) : undefined,
      upstreamSlug: p.upstreamSlug,
      toolPattern: p.toolPattern,
      effect: p.effect,
      conditions: p.conditions,
      priority: p.priority ?? 0,
      enabled: p.enabled ?? true,
    });
    policyCount++;
  }

  return { upstreams: upstreamCount, endpoints: endpointCount, policies: policyCount, generatedTokens };
}

export function loadDeclarativeConfigFile(store: SteelGateStore, filePath: string): ReturnType<typeof applyDeclarativeConfig> {
  const raw = readFileSync(filePath, 'utf8');
  const parsed = JSON.parse(raw) as DeclarativeConfig;
  return applyDeclarativeConfig(store, parsed);
}
