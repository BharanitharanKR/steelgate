import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SecretVault,
  generateMasterKey,
  generateEndpointToken,
  verifyToken,
} from '../index.ts';

describe('SecretVault', () => {
  it('encrypts and decrypts secrets using AES-256-GCM', () => {
    const vault = new SecretVault(generateMasterKey());
    const encrypted = vault.encrypt('ghp_super_secret_token_123');
    assert.notEqual(encrypted.ciphertext, 'ghp_super_secret_token_123');
    assert.equal(vault.decrypt(encrypted), 'ghp_super_secret_token_123');
  });

  it('rejects tampered ciphertext or auth tags', () => {
    const vault = new SecretVault(generateMasterKey());
    const encrypted = vault.encrypt('db-password');
    assert.throws(() =>
      vault.decrypt({
        ...encrypted,
        authTag: Buffer.alloc(16, 1).toString('base64'),
      })
    );
  });
});

describe('Endpoint tokens', () => {
  it('generates verifiable sg_live_ tokens with constant-time hash comparison', () => {
    const { rawToken, tokenHash, tokenPrefix } = generateEndpointToken();
    assert.ok(rawToken.startsWith('sg_live_'));
    assert.ok(tokenPrefix.startsWith('sg_live_'));
    assert.equal(verifyToken(rawToken, tokenHash), true);
    assert.equal(verifyToken(`${rawToken}x`, tokenHash), false);
  });
});
