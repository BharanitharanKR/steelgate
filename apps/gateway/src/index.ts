import { generateMasterKey } from '@steelgate/crypto';
import { SteelGateStore } from '@steelgate/db';
import { loadDeclarativeConfigFile } from './config-loader.ts';
import { SteelGateServer } from './server.ts';

const port = Number(process.env.PORT ?? 4310);
const host = process.env.HOST ?? '127.0.0.1';
const dbPath = process.env.STEELGATE_DB_PATH ?? './data/steelgate.db';
const masterKey = process.env.STEELGATE_MASTER_KEY ?? generateMasterKey();

if (!process.env.STEELGATE_MASTER_KEY) {
  console.warn(
    '[steelgate] STEELGATE_MASTER_KEY not set — using an ephemeral key for this process.'
  );
}

const store = new SteelGateStore(dbPath, masterKey);
if (process.env.STEELGATE_CONFIG_PATH) {
  const seeded = loadDeclarativeConfigFile(store, process.env.STEELGATE_CONFIG_PATH);
  console.log(
    `[steelgate] Seeded config: ${seeded.upstreams} upstreams, ${seeded.endpoints} endpoints, ${seeded.policies} policies`
  );
  for (const [slug, tok] of Object.entries(seeded.generatedTokens)) {
    console.log(`[steelgate] New token for endpoint "${slug}": ${tok}`);
  }
}

const server = new SteelGateServer({
  store,
  webhookUrl: process.env.STEELGATE_WEBHOOK_URL,
  adminToken: process.env.STEELGATE_ADMIN_TOKEN,
});

const { url } = await server.listen(port, host);
console.log(`[steelgate] Gateway listening on ${url}`);

const shutdown = async () => {
  await server.close();
  store.close();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
