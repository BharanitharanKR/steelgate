/**
 * Sliding-window per-minute rate limiter keyed by endpoint + tool name.
 */
export class SlidingWindowRateLimiter {
  private readonly windows = new Map<string, number[]>();

  consume(key: string, maxPerMinute: number, nowMs = Date.now()): {
    allowed: boolean;
    remaining: number;
  } {
    const cutoff = nowMs - 60_000;
    const timestamps = (this.windows.get(key) ?? []).filter((ts) => ts > cutoff);

    if (timestamps.length >= maxPerMinute) {
      this.windows.set(key, timestamps);
      return { allowed: false, remaining: 0 };
    }

    timestamps.push(nowMs);
    this.windows.set(key, timestamps);
    return { allowed: true, remaining: Math.max(0, maxPerMinute - timestamps.length) };
  }
}
