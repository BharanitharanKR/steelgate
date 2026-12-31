import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const cliEntry = resolve(__dirname, '../index.ts');

describe('steelgate cli', () => {
  it('initializes a .env file with a 64-char hex master key', () => {
    const tempDir = mkdtempSync(resolve(tmpdir(), 'steelgate-cli-'));
    try {
      execFileSync(process.execPath, ['--conditions=development', cliEntry, 'init', '--dir', tempDir], {
        stdio: 'pipe',
      });
      const envText = readFileSync(resolve(tempDir, '.env'), 'utf8');
      assert.match(envText, /STEELGATE_MASTER_KEY=[0-9a-f]{64}/);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
