import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validateSafeUpstreamUrl } from '../ssrf.ts';

describe('validateSafeUpstreamUrl', () => {
  it('blocks loopback, metadata, and RFC1918 addresses by default', () => {
    assert.equal(validateSafeUpstreamUrl('http://127.0.0.1:8080/mcp').safe, false);
    assert.equal(validateSafeUpstreamUrl('http://localhost:3000').safe, false);
    assert.equal(validateSafeUpstreamUrl('http://169.254.169.254/latest/meta-data/').safe, false);
    assert.equal(validateSafeUpstreamUrl('http://10.0.0.5/api').safe, false);
    assert.equal(validateSafeUpstreamUrl('http://192.168.1.10/api').safe, false);
    assert.equal(validateSafeUpstreamUrl('ftp://example.com/file').safe, false);
  });

  it('allows public HTTPS endpoints and optional private network override', () => {
    assert.equal(validateSafeUpstreamUrl('https://mcp.example.com/sse').safe, true);
    assert.equal(
      validateSafeUpstreamUrl('http://127.0.0.1:8080/mcp', { allowPrivateNetwork: true }).safe,
      true
    );
  });
});
