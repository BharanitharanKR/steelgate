import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildOAuthAuthorizeUrl, createPkceChallenge } from '../oauth.ts';

describe('OAuth 2.1 PKCE helpers', () => {
  it('generates S256 PKCE challenges and valid authorize URLs', () => {
    const pkce = createPkceChallenge();
    const expected = createHash('sha256').update(pkce.codeVerifier, 'ascii').digest('base64url');
    assert.equal(pkce.method, 'S256');
    assert.equal(pkce.codeChallenge, expected);

    const authUrl = buildOAuthAuthorizeUrl({
      authorizeEndpoint: 'https://github.com/login/oauth/authorize',
      clientId: 'cli-123',
      redirectUri: 'http://127.0.0.1:4310/oauth/callback',
      scopes: ['repo', 'read:user'],
      state: 'st-999',
      codeChallenge: pkce.codeChallenge,
    });
    const parsed = new URL(authUrl);
    assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(parsed.searchParams.get('scope'), 'repo read:user');
  });
});
