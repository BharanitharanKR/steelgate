import type { PolicyEffect, PolicyRule } from '@steelgate/shared';
import { matchGlob } from './matcher.ts';
import { checkPolicyConditions } from './guards.ts';
import { SlidingWindowRateLimiter } from './rate-limiter.ts';

export interface PolicyEvaluationInput {
  endpointId: string;
  upstreamSlug: string;
  qualifiedToolName: string;
  arguments: Record<string, unknown>;
  defaultEffect: 'allow' | 'deny';
  killSwitchActive: boolean;
  killSwitchReason?: string;
  rules: PolicyRule[];
  rateLimiter?: SlidingWindowRateLimiter;
  nowMs?: number;
}

export interface PolicyEvaluationResult {
  verdict: PolicyEffect | 'kill_switch';
  reason: string;
  matchedRuleId?: string;
}

const EFFECT_PRECEDENCE: Record<PolicyEffect, number> = {
  deny: 0,
  require_approval: 1,
  allow: 2,
};

/**
 * Deterministically evaluate policies for a single tool invocation.
 * Precedence: Kill Switch > Argument/Rate Guard Failure > deny > require_approval > allow > defaultEffect.
 */
export function evaluatePolicy(input: PolicyEvaluationInput): PolicyEvaluationResult {
  if (input.killSwitchActive) {
    return {
      verdict: 'kill_switch',
      reason: input.killSwitchReason ?? 'Global kill switch is active',
    };
  }

  const applicable = input.rules
    .filter((rule) => rule.enabled)
    .filter((rule) => !rule.endpointId || rule.endpointId === input.endpointId)
    .filter((rule) => !rule.upstreamSlug || rule.upstreamSlug === input.upstreamSlug)
    .filter((rule) => matchGlob(rule.toolPattern, input.qualifiedToolName))
    .sort((a, b) => {
      const effectDiff = EFFECT_PRECEDENCE[a.effect] - EFFECT_PRECEDENCE[b.effect];
      return effectDiff !== 0 ? effectDiff : b.priority - a.priority;
    });

  for (const rule of applicable) {
    const guard = checkPolicyConditions(rule.conditions, input.arguments);
    if (!guard.passed) {
      return {
        verdict: 'deny',
        matchedRuleId: rule.id,
        reason: guard.reason ?? `Blocked by rule "${rule.name}"`,
      };
    }

    if (rule.conditions?.maxCallsPerMinute && input.rateLimiter) {
      const rateKey = `${input.endpointId}:${rule.id}:${input.qualifiedToolName}`;
      const limitCheck = input.rateLimiter.consume(
        rateKey,
        rule.conditions.maxCallsPerMinute,
        input.nowMs
      );
      if (!limitCheck.allowed) {
        return {
          verdict: 'deny',
          matchedRuleId: rule.id,
          reason: `Rate limit exceeded (${rule.conditions.maxCallsPerMinute}/min) for rule "${rule.name}"`,
        };
      }
    }

    return {
      verdict: rule.effect,
      matchedRuleId: rule.id,
      reason: `Matched rule "${rule.name}" (${rule.effect})`,
    };
  }

  return {
    verdict: input.defaultEffect,
    reason: `No specific rule matched; applied endpoint default (${input.defaultEffect})`,
  };
}
