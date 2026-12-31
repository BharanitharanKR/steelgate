import { generateMasterKey } from '@steelgate/crypto';
import { SteelGateStore } from '@steelgate/db';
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
const server = new SteelGateServer({ store });

const { url } = await server.listen(port, host);
console.log(`[steelgate] Gateway listening on ${url}`);

const shutdown = async () => {
  await server.close();
  store.close();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
