import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH_BYTES = 12;
const KEY_LENGTH_BYTES = 32;

export interface EncryptedSecret {
  ciphertext: string;
  iv: string;
  authTag: string;
}

/**
 * Parse a 32-byte master key encoded as 64-char hex or base64.
 */
export function parseMasterKey(rawKey: string): Buffer {
  const trimmed = rawKey.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  const decoded = Buffer.from(trimmed, 'base64');
  if (decoded.length === KEY_LENGTH_BYTES) {
    return decoded;
  }
  throw new Error(
    `STEELGATE_MASTER_KEY must be a 32-byte key (64 hex chars or 32-byte base64).`
  );
}

/**
 * Generate a fresh 256-bit hex master key for `.env` initialization.
 */
export function generateMasterKey(): string {
  return randomBytes(KEY_LENGTH_BYTES).toString('hex');
}

/**
 * AES-256-GCM envelope vault for storing upstream credentials at rest.
 */
export class SecretVault {
  private readonly key: Buffer;

  constructor(masterKey: string | Buffer) {
    this.key = typeof masterKey === 'string' ? parseMasterKey(masterKey) : masterKey;
    if (this.key.length !== KEY_LENGTH_BYTES) {
      throw new Error(`Invalid master key length: expected ${KEY_LENGTH_BYTES} bytes`);
    }
  }

  encrypt(plaintext: string): EncryptedSecret {
    const iv = randomBytes(IV_LENGTH_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return {
      ciphertext: ciphertext.toString('base64'),
      iv: iv.toString('base64'),
      authTag: authTag.toString('base64'),
    };
  }

  decrypt(payload: EncryptedSecret): string {
    const decipher = createDecipheriv(
      ALGORITHM,
      this.key,
      Buffer.from(payload.iv, 'base64')
    );
    decipher.setAuthTag(Buffer.from(payload.authTag, 'base64'));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(payload.ciphertext, 'base64')),
      decipher.final(),
    ]);
    return plaintext.toString('utf8');
  }
}
