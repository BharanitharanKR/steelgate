import type { ApprovalStatus } from '@steelgate/shared';

interface PendingWaiter {
  resolve: (status: Exclude<ApprovalStatus, 'pending'>) => void;
  timer: NodeJS.Timeout;
}

/**
 * Coordinates in-flight tool calls that are paused waiting for human approval.
 */
export class ApprovalBroker {
  private readonly pending = new Map<string, PendingWaiter>();

  waitForDecision(
    approvalId: string,
    timeoutMs = 120_000
  ): Promise<Exclude<ApprovalStatus, 'pending'>> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(approvalId);
        resolve('expired');
      }, timeoutMs);
      timer.unref?.();

      this.pending.set(approvalId, { resolve, timer });
    });
  }

  notifyDecision(approvalId: string, status: Exclude<ApprovalStatus, 'pending'>): boolean {
    const waiter = this.pending.get(approvalId);
    if (!waiter) {
      return false;
    }
    clearTimeout(waiter.timer);
    this.pending.delete(approvalId);
    waiter.resolve(status);
    return true;
  }

  rejectAll(): void {
    for (const [id, waiter] of this.pending.entries()) {
      clearTimeout(waiter.timer);
      waiter.resolve('rejected');
      this.pending.delete(id);
    }
  }
}
