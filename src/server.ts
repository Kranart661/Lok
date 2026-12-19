import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { migrate } from './migrate.js';

const cfg = loadConfig();
const db = createPool(cfg.DATABASE_URL);
// In Produktion laufen Migrationen getrennt mit der Owner-Rolle (npm run migrate),
// die laufende App hat keine Rechte, das Schema zu ändern.
if (cfg.NODE_ENV !== 'production') await migrate(db);
const app = await buildApp(db, cfg);
await app.listen({ port: cfg.PORT, host: cfg.HOST });

async function shutdown() {
  await app.close();
  await db.end();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
