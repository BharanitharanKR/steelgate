import type { PolicyConditions } from '@steelgate/shared';

const SQL_MUTATING_KEYWORDS =
  /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|REPLACE|GRANT|REVOKE|MERGE|CALL|EXEC|EXECUTE|ATTACH|DETACH|PRAGMA)\b/i;

function stripSqlCommentsAndStrings(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\r\n]*/g, ' ')
    .replace(/'(?:''|[^'])*'/g, "''");
}

function extractSqlStrings(args: Record<string, unknown>): string[] {
  const candidates = ['sql', 'query', 'statement', 'command'];
  const found: string[] = [];
  for (const key of candidates) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) {
      found.push(val);
    }
  }
  return found;
}

function extractUrls(args: Record<string, unknown>): string[] {
  const urls: string[] = [];
  for (const val of Object.values(args)) {
    if (typeof val === 'string' && /^https?:\/\//i.test(val.trim())) {
      urls.push(val.trim());
    }
  }
  return urls;
}

export interface GuardResult {
  passed: boolean;
  reason?: string;
}

/**
 * Evaluate argument-level safety constraints (SQL read-only, regex blocklists, domain allowlists).
 */
export function checkPolicyConditions(
  conditions: PolicyConditions | undefined,
  args: Record<string, unknown>
): GuardResult {
  if (!conditions) {
    return { passed: true };
  }

  if (conditions.sqlReadOnly) {
    const sqlStatements = extractSqlStrings(args);
    for (const sql of sqlStatements) {
      const normalized = stripSqlCommentsAndStrings(sql);
      const match = SQL_MUTATING_KEYWORDS.exec(normalized);
      if (match) {
        return {
          passed: false,
          reason: `SQL read-only guard blocked mutating keyword "${match[1].toUpperCase()}"`,
        };
      }
      if (normalized.includes(';')) {
        const nonEmptyStatements = normalized
          .split(';')
          .map((s) => s.trim())
          .filter(Boolean);
        if (nonEmptyStatements.length > 1) {
          return {
            passed: false,
            reason: 'SQL read-only guard blocked multi-statement query',
          };
        }
      }
    }
  }

  if (conditions.blockedArgPatterns) {
    for (const [argKey, pattern] of Object.entries(conditions.blockedArgPatterns)) {
      const rawValue = args[argKey];
      if (rawValue !== undefined) {
        const serialized = typeof rawValue === 'string' ? rawValue : JSON.stringify(rawValue);
        if (new RegExp(pattern, 'i').test(serialized)) {
          return {
            passed: false,
            reason: `Argument "${argKey}" matched blocked pattern /${pattern}/i`,
          };
        }
      }
    }
  }

  if (conditions.allowedDomains && conditions.allowedDomains.length > 0) {
    const urls = extractUrls(args);
    for (const rawUrl of urls) {
      try {
        const hostname = new URL(rawUrl).hostname.toLowerCase();
        const allowed = conditions.allowedDomains.some((domain) => {
          const d = domain.toLowerCase();
          return hostname === d || hostname.endsWith(`.${d}`);
        });
        if (!allowed) {
          return {
            passed: false,
            reason: `Domain "${hostname}" is not in allowedDomains`,
          };
        }
      } catch {
        return { passed: false, reason: `Invalid URL "${rawUrl}"` };
      }
    }
  }

  return { passed: true };
}
