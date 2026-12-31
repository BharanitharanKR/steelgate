export type TransportType = 'stdio' | 'http' | 'sse' | 'openapi';

export type UpstreamHealthStatus = 'healthy' | 'degraded' | 'offline' | 'unknown';

export interface UpstreamServerConfig {
  id: string;
  name: string;
  slug: string;
  transport: TransportType;
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
  secretKeys?: string[];
  enabled: boolean;
  healthStatus: UpstreamHealthStatus;
  lastCheckedAt?: string;
}

export interface ToolDefinition {
  qualifiedName: string;
  upstreamSlug: string;
  originalName: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  enabled: boolean;
  riskLevel: 'low' | 'medium' | 'high';
}

export interface VirtualEndpoint {
  id: string;
  name: string;
  slug: string;
  tokenHash: string;
  tokenPrefix: string;
  upstreamIds: string[];
  defaultEffect: 'allow' | 'deny';
  enabled: boolean;
  createdAt: string;
}

export type PolicyEffect = 'allow' | 'deny' | 'require_approval';

export interface PolicyConditions {
  sqlReadOnly?: boolean;
  blockedArgPatterns?: Record<string, string>;
  allowedDomains?: string[];
  maxCallsPerMinute?: number;
}

export interface PolicyRule {
  id: string;
  name: string;
  endpointId?: string;
  upstreamSlug?: string;
  toolPattern: string;
  effect: PolicyEffect;
  conditions?: PolicyConditions;
  priority: number;
  enabled: boolean;
}

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired';

export interface ApprovalRequest {
  id: string;
  toolCallId: string;
  endpointId: string;
  endpointName: string;
  qualifiedToolName: string;
  argumentsRedacted: Record<string, unknown>;
  reason: string;
  status: ApprovalStatus;
  reviewer?: string;
  createdAt: string;
  resolvedAt?: string;
}

export type ToolCallStatus = 'success' | 'error' | 'blocked' | 'rejected' | 'timeout';

export interface ToolCallLog {
  id: string;
  endpointId: string;
  upstreamSlug: string;
  toolName: string;
  qualifiedToolName: string;
  argumentsRedacted: Record<string, unknown>;
  resultSummary?: string;
  status: ToolCallStatus;
  policyVerdict: PolicyEffect | 'kill_switch';
  matchedPolicyId?: string;
  latencyMs: number;
  createdAt: string;
}

export interface GatewayRuntimeState {
  killSwitchActive: boolean;
  killSwitchReason?: string;
  updatedAt: string;
}
