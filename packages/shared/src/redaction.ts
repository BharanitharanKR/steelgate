const SENSITIVE_KEY_PATTERN =
  /(secret|token|password|passwd|api[-_]?key|auth|authorization|credential|private[-_]?key|cookie)/i;

const SENSITIVE_VALUE_PATTERNS = [
  /^Bearer\s+.+/i,
  /^sg_live_[a-zA-Z0-9]+/,
  /^sk-[a-zA-Z0-9_-]{12,}/,
  /^gh[pousr]_[a-zA-Z0-9]{16,}/,
  /^xox[baprs]-[a-zA-Z0-9-]+/,
];

const REDACTED_MARKER = '[REDACTED]';

function isSensitiveValue(value: string): boolean {
  return SENSITIVE_VALUE_PATTERNS.some((pattern) => pattern.test(value.trim()));
}

/**
 * Recursively redact sensitive keys and credential-shaped strings before persisting audit logs.
 */
export function redactPayload<T>(input: T, seen = new WeakSet<object>()): T {
  if (input === null || input === undefined) {
    return input;
  }

  if (typeof input === 'string') {
    return (isSensitiveValue(input) ? REDACTED_MARKER : input) as T;
  }

  if (typeof input !== 'object') {
    return input;
  }

  if (seen.has(input)) {
    return '[Circular]' as T;
  }
  seen.add(input);

  if (Array.isArray(input)) {
    return input.map((item) => redactPayload(item, seen)) as T;
  }

  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      result[key] = REDACTED_MARKER;
    } else {
      result[key] = redactPayload(value, seen);
    }
  }
  return result as T;
}
