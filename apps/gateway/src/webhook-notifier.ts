import type { ApprovalRequest, GatewayRuntimeState } from '@steelgate/shared';

export interface WebhookNotifierOptions {
  webhookUrl?: string;
  fetchImpl?: typeof fetch;
}

/**
 * Sends Slack/Discord-compatible JSON webhook notifications for HITL approvals and kill switch events.
 */
export class WebhookNotifier {
  private readonly webhookUrl?: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: WebhookNotifierOptions = {}) {
    this.webhookUrl = options.webhookUrl?.trim() || undefined;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async notifyApprovalRequired(approval: ApprovalRequest): Promise<void> {
    if (!this.webhookUrl) return;
    const text = `[SteelGate] Approval required for \`${approval.qualifiedToolName}\` on endpoint \`${approval.endpointName}\` (ID: \`${approval.id}\`) — ${approval.reason}`;
    await this.dispatch({
      event: 'approval_required',
      text,
      content: text,
      approval,
    });
  }

  async notifyKillSwitch(state: GatewayRuntimeState): Promise<void> {
    if (!this.webhookUrl) return;
    const statusLabel = state.killSwitchActive ? 'ACTIVATED' : 'DEACTIVATED';
    const text = `[SteelGate] Global Kill Switch ${statusLabel}${state.killSwitchReason ? `: ${state.killSwitchReason}` : ''}`;
    await this.dispatch({
      event: 'kill_switch',
      text,
      content: text,
      state,
    });
  }

  private async dispatch(payload: Record<string, unknown>): Promise<void> {
    try {
      await this.fetchImpl(this.webhookUrl!, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
    } catch {
      // Never block gateway request flow on outbound webhook failures.
    }
  }
}
