// Prüft die verketteten Prüfsummen. Exit-Code 2 bei Manipulation (für Monitoring und Cron).
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db.js';
import { checkIntegrity } from '../src/routes/audit.js';

const cfg = loadConfig();
const db = createPool(cfg.DATABASE_URL);
const result = await checkIntegrity(db);
console.log(JSON.stringify(result, null, 2));
await db.end();
if (Object.values(result).some((r) => !r.ok)) process.exitCode = 2;
