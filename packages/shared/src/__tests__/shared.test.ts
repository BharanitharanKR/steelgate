import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { prefixToolName, parsePrefixedToolName, redactPayload } from '../index.ts';

describe('namespace helpers', () => {
  it('prefixes and parses qualified tool names', () => {
    const qualified = prefixToolName('github', 'create_issue');
    assert.equal(qualified, 'github__create_issue');
    assert.deepEqual(parsePrefixedToolName(qualified), {
      upstreamSlug: 'github',
      toolName: 'create_issue',
    });
  });

  it('rejects invalid slugs and malformed names', () => {
    assert.throws(() => prefixToolName('GitHub!', 'list'));
    assert.throws(() => parsePrefixedToolName('missing_separator'));
  });
});

describe('redactPayload', () => {
  it('redacts sensitive keys and known token formats recursively', () => {
    const input = {
      query: 'SELECT * FROM users',
      apiKey: 'plain-secret',
      nested: {
        authorization: 'Bearer abc123',
        note: 'ghp_1234567890abcdef1234567890',
        safe: 'hello',
      },
    };
    const out = redactPayload(input);
    assert.equal(out.query, 'SELECT * FROM users');
    assert.equal(out.apiKey, '[REDACTED]');
    assert.equal(out.nested.authorization, '[REDACTED]');
    assert.equal(out.nested.note, '[REDACTED]');
    assert.equal(out.nested.safe, 'hello');
  });
});
