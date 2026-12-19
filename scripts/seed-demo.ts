// Legt Beispieldaten zum Ausprobieren an (NUR Entwicklung/Test, nie in Produktion).
// Aufruf: npm run seed-demo
// Gibt für jede Demo-Person Personalnummer, Passwort und den Authenticator-Schlüssel aus.
import { authenticator } from 'otplib';
import { loadConfig } from '../src/config.js';
import { createPool, withTx } from '../src/db.js';
import { encrypt } from '../src/lib/crypto.js';
import { hashPassword } from '../src/lib/password.js';
import { migrate } from '../src/migrate.js';

const cfg = loadConfig();
if (cfg.NODE_ENV === 'production') {
  console.error('seed-demo ist in Produktion nicht erlaubt.');
  process.exit(1);
}
const PASSWORD = 'Demo-Passwort-2026';
const db = createPool(cfg.DATABASE_URL);
await migrate(db);

const people = [
  { no: 'A001', name: 'Anna Admin', role: 'admin' },
  { no: 'L001', name: 'Lars Lokführer', role: 'lokfuehrer' },
  { no: 'L002', name: 'Lena Lokführerin', role: 'lokfuehrer' },
  { no: 'W001', name: 'Walter Werkstatt', role: 'werkstatt' },
  { no: 'D001', name: 'Dora Disposition', role: 'disposition' },
];

const out: Record<string, string> = {};
await withTx(db, async (tx) => {
  const loc = async (name: string, kind: string) =>
    (await tx.query(`INSERT INTO locations (name, kind) VALUES ($1, $2) RETURNING id`, [name, kind])).rows[0].id as string;
  const harburg = await loc('Hamburg-Harburg', 'bahnhof');
  await loc('Maschen Rbf, Gruppe B', 'abstellgruppe');
  await loc('Bremen Hbf', 'bahnhof');
  const werk = await loc('Werkstatt Seelze', 'werkstatt');

  const cls = async (code: string, name: string, counters: string[], checklist: { key: string; label: string }[]) =>
    (await tx.query(`INSERT INTO loco_classes (code, name, counters, checklist) VALUES ($1, $2, $3, $4) RETURNING id`,
      [code, name, counters, JSON.stringify(checklist)])).rows[0].id as string;
  const base = [
    { key: 'zugbeeinflussung', label: 'PZB/LZB/ETCS geprüft' },
    { key: 'sifa', label: 'Sifa geprüft' },
    { key: 'bremsprobe', label: 'Bremsprobe durchgeführt' },
    { key: 'sichtpruefung', label: 'Sichtprüfung außen' },
  ];
  const br185 = await cls('BR 185', 'Traxx AC', ['km', 'energie_kwh'], base);
  const br261 = await cls('BR 261', 'Gravita (Diesel)', ['km', 'betriebsstunden', 'kraftstoff_l'], [...base, { key: 'oelstand', label: 'Ölstand geprüft' }]);
  for (const n of ['185 001-1', '185 002-9', '185 003-7', '185 004-5']) {
    await tx.query(`INSERT INTO locomotives (number, class_id, home_location_id) VALUES ($1, $2, $3)`, [n, br185, harburg]);
  }
  for (const n of ['261 101-6', '261 102-4']) {
    await tx.query(`INSERT INTO locomotives (number, class_id, home_location_id) VALUES ($1, $2, $3)`, [n, br261, werk]);
  }

  const hash = await hashPassword(PASSWORD);
  for (const p of people) {
    const secret = authenticator.generateSecret(20);
    out[p.no] = secret;
    await tx.query(
      `INSERT INTO users (personnel_no, name, role, status, password_hash, totp_secret_enc, totp_enabled, location_id)
       VALUES ($1, $2, $3, 'aktiv', $4, $5, true, $6)`,
      [p.no, p.name, p.role, hash, encrypt(secret, cfg.APP_ENCRYPTION_KEY), p.role === 'werkstatt' ? werk : harburg],
    );
  }
  await tx.query(`INSERT INTO audit_log (action, after) VALUES ('demo.daten_angelegt', '{"quelle":"seed-demo"}')`);
});

console.log(`Demo-Daten angelegt. Passwort für alle: ${PASSWORD}\n`);
for (const p of people) console.log(`${p.no.padEnd(5)} ${p.role.padEnd(12)} ${p.name.padEnd(20)} Authenticator-Schlüssel: ${out[p.no]}`);
console.log('\nSchlüssel in einer Authenticator-App unter „Schlüssel eingeben“ hinzufügen.');
await db.end();
