import { mkdirSync, symlinkSync, unlinkSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const scopeDir = resolve(root, 'node_modules/@steelgate');
mkdirSync(scopeDir, { recursive: true });

const packages = ['shared', 'crypto', 'policy-engine', 'db', 'openapi-adapter', 'sdk'];
for (const pkg of packages) {
  const linkPath = resolve(scopeDir, pkg);
  try {
    unlinkSync(linkPath);
  } catch {
    // Ignore when link does not yet exist.
  }
  symlinkSync(resolve(root, 'packages', pkg), linkPath, 'dir');
}

console.log(`Linked ${packages.length} @steelgate workspace packages.`);
