// Legt den ersten Admin an und gibt einen Einladungslink aus.
// Aufruf: npm run create-admin -- <Personalnummer> "<Name>" [E-Mail]
import { loadConfig } from '../src/config.js';
import { createPool, withTx } from '../src/db.js';
import { randomToken, sha256 } from '../src/lib/crypto.js';

const [personnelNo, name, email] = process.argv.slice(2);
if (!personnelNo || !name) {
  console.error('Aufruf: npm run create-admin -- <Personalnummer> "<Name>" [E-Mail]');
  process.exit(1);
}
const cfg = loadConfig();
const db = createPool(cfg.DATABASE_URL);
const token = randomToken();
await withTx(db, async (tx) => {
  const { rows } = await tx.query(
    `INSERT INTO users (personnel_no, name, email, role) VALUES ($1, $2, $3, 'admin') RETURNING id`,
    [personnelNo, name, email ?? null],
  );
  await tx.query(
    `INSERT INTO user_tokens (token_hash, user_id, purpose, expires_at)
     VALUES ($1, $2, 'einladung', now() + interval '24 hours')`,
    [sha256(token), rows[0].id],
  );
  await tx.query(
    `INSERT INTO audit_log (action, object_type, object_id, after) VALUES ('nutzer.angelegt', 'nutzer', $1, $2)`,
    [rows[0].id, JSON.stringify({ personnel_no: personnelNo, name, role: 'admin', quelle: 'create-admin' })],
  );
});
console.log(`Admin angelegt. Einladungslink (24 Stunden gültig):\n${cfg.APP_ORIGIN}/passwort-setzen#${token}`);
await db.end();
