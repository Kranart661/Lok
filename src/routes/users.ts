import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Config } from '../config.js';
import { withTx, type Db, type Tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { ROLES } from '../lib/roles.js';
import { destroyAllSessions, requireRole } from '../lib/session.js';
import { parse } from '../lib/validate.js';

// Felder, die die Nutzerverwaltung zeigt. Geheimnisse (Hash, 2FA-Schlüssel) verlassen nie die DB.
const PUBLIC_COLS = `id, personnel_no, name, email, role, location_id, status, totp_enabled,
  locked_until, last_login_at, password_changed_at, created_at, updated_at, deactivated_at`;

const idParam = z.object({ id: z.uuid() });
const userFields = {
  personnelNo: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(120),
  email: z.email().max(254).nullable().optional(),
  role: z.enum(ROLES),
  locationId: z.uuid().nullable().optional(),
};

export function userRoutes(app: FastifyInstance, db: Db, cfg: Config) {
  async function loadUser(conn: Db | Tx, id: string, lock = false) {
    const { rows } = await conn.query(`SELECT ${PUBLIC_COLS} FROM users WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id]);
    if (!rows[0]) throw notFound('Nutzer nicht gefunden.');
    return rows[0];
  }

  async function issueToken(tx: Tx, userId: string, purpose: 'einladung' | 'passwort_reset') {
    const token = randomToken();
    await tx.query('UPDATE user_tokens SET used_at = now() WHERE user_id = $1 AND used_at IS NULL', [userId]);
    await tx.query(
      `INSERT INTO user_tokens (token_hash, user_id, purpose, expires_at)
       VALUES ($1, $2, $3, now() + make_interval(hours => $4))`,
      [sha256(token), userId, purpose, cfg.INVITE_VALID_HOURS],
    );
    // Versand per E-Mail folgt; bis dahin gibt die Verwaltung den Link persönlich weiter.
    return { link: `${cfg.APP_ORIGIN}/passwort-setzen#${token}`, gueltigStunden: cfg.INVITE_VALID_HOURS };
  }

  async function ensureNotLastAdmin(tx: Tx, userId: string) {
    const { rows } = await tx.query(
      `SELECT count(*)::int AS n FROM users WHERE role = 'admin' AND status = 'aktiv' AND id <> $1`,
      [userId],
    );
    if (rows[0].n === 0) throw conflict('Der letzte aktive Admin kann nicht deaktiviert oder herabgestuft werden.');
  }

  const uniqueViolation = (err: unknown) => {
    if ((err as { code?: string }).code === '23505') {
      throw conflict('Personalnummer oder E-Mail ist bereits vergeben.');
    }
    throw err;
  };

  // Lesen: Liste mit Suche und Filter
  app.get('/api/users', async (req) => {
    requireRole(req, 'admin');
    const q = parse(
      z.object({
        q: z.string().trim().max(100).optional(),
        role: z.enum(ROLES).optional(),
        status: z.enum(['eingeladen', 'aktiv', 'deaktiviert']).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
        offset: z.coerce.number().int().min(0).default(0),
      }),
      req.query,
    );
    const where: string[] = [];
    const args: unknown[] = [];
    if (q.q) {
      args.push(`%${q.q.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`);
      where.push(`(lower(name) LIKE $${args.length} OR lower(personnel_no) LIKE $${args.length} OR lower(email) LIKE $${args.length})`);
    }
    if (q.role) { args.push(q.role); where.push(`role = $${args.length}`); }
    if (q.status) { args.push(q.status); where.push(`status = $${args.length}`); }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = (await db.query(`SELECT count(*)::int AS n FROM users ${w}`, args)).rows[0].n;
    args.push(q.limit, q.offset);
    const { rows } = await db.query(
      `SELECT ${PUBLIC_COLS} FROM users ${w} ORDER BY lower(name), personnel_no LIMIT $${args.length - 1} OFFSET $${args.length}`,
      args,
    );
    return { gesamt: total, nutzer: rows };
  });

  app.get('/api/users/:id', async (req) => {
    requireRole(req, 'admin');
    const { id } = parse(idParam, req.params);
    return loadUser(db, id);
  });

  // Anlegen: Nutzer bekommt einen Einladungslink und setzt sein Passwort selbst.
  app.post('/api/users', async (req, reply) => {
    requireRole(req, 'admin');
    const b = parse(z.object(userFields), req.body);
    const result = await withTx(db, async (tx) => {
      const { rows } = await tx
        .query(
          `INSERT INTO users (personnel_no, name, email, role, location_id)
           VALUES ($1, $2, $3, $4, $5) RETURNING ${PUBLIC_COLS}`,
          [b.personnelNo, b.name, b.email ?? null, b.role, b.locationId ?? null],
        )
        .catch(uniqueViolation);
      const user = rows[0];
      const einladung = await issueToken(tx, user.id, 'einladung');
      await audit(tx, req, { action: 'nutzer.angelegt', objectType: 'nutzer', objectId: user.id, after: user });
      return { nutzer: user, einladung };
    });
    reply.code(201);
    return result;
  });

  // Ändern: Stammdaten und Rolle
  app.patch('/api/users/:id', async (req) => {
    const admin = requireRole(req, 'admin');
    const { id } = parse(idParam, req.params);
    const b = parse(z.object(userFields).partial().strict(), req.body);
    return withTx(db, async (tx) => {
      const before = await loadUser(tx, id, true);
      if (b.role && b.role !== 'admin' && before.role === 'admin') {
        if (id === admin.id) throw conflict('Die eigene Admin-Rolle kann nicht entzogen werden.');
        await ensureNotLastAdmin(tx, id);
      }
      const { rows } = await tx
        .query(
          `UPDATE users SET
             personnel_no = coalesce($2, personnel_no),
             name         = coalesce($3, name),
             email        = CASE WHEN $4::boolean THEN $5 ELSE email END,
             role         = coalesce($6, role),
             location_id  = CASE WHEN $7::boolean THEN $8::uuid ELSE location_id END,
             updated_at   = now()
           WHERE id = $1 RETURNING ${PUBLIC_COLS}`,
          [id, b.personnelNo ?? null, b.name ?? null, 'email' in b, b.email ?? null, b.role ?? null,
           'locationId' in b, b.locationId ?? null],
        )
        .catch(uniqueViolation);
      // Rollenwechsel wirkt sofort: bestehende Sitzungen werden beendet.
      if (b.role && b.role !== before.role) await destroyAllSessions(tx, id);
      await audit(tx, req, { action: 'nutzer.geaendert', objectType: 'nutzer', objectId: id, before, after: rows[0] });
      return rows[0];
    });
  });

  // Löschen = Deaktivieren. Einträge bleiben zuordenbar; Löschung erst nach Ablauf der Aufbewahrungsfrist.
  async function setStatus(req: FastifyRequest, active: boolean) {
    const admin = requireRole(req, 'admin');
    const { id } = parse(idParam, req.params);
    return withTx(db, async (tx) => {
      const before = await loadUser(tx, id, true);
      if (!active) {
        if (id === admin.id) throw conflict('Das eigene Konto kann nicht deaktiviert werden.');
        if (before.status === 'deaktiviert') return before;
        if (before.role === 'admin') await ensureNotLastAdmin(tx, id);
      } else if (before.status !== 'deaktiviert') {
        return before;
      }
      const { rows } = await tx.query(
        `UPDATE users SET
           status = CASE WHEN $2::boolean THEN (CASE WHEN password_hash IS NULL THEN 'eingeladen' ELSE 'aktiv' END)
                         ELSE 'deaktiviert' END,
           deactivated_at = CASE WHEN $2::boolean THEN NULL ELSE now() END,
           updated_at = now()
         WHERE id = $1 RETURNING ${PUBLIC_COLS}`,
        [id, active],
      );
      if (!active) {
        await destroyAllSessions(tx, id);
        await tx.query('UPDATE user_tokens SET used_at = now() WHERE user_id = $1 AND used_at IS NULL', [id]);
      }
      await audit(tx, req, {
        action: active ? 'nutzer.reaktiviert' : 'nutzer.deaktiviert',
        objectType: 'nutzer', objectId: id, before, after: rows[0],
      });
      return rows[0];
    });
  }
  app.post('/api/users/:id/deactivate', (req) => setStatus(req, false));
  app.post('/api/users/:id/reactivate', (req) => setStatus(req, true));
  app.delete('/api/users/:id', async (req) => {
    requireRole(req, 'admin');
    throw badRequest('Nutzer werden nicht gelöscht, sondern deaktiviert (POST /api/users/:id/deactivate).');
  });

  // Passwort zurücksetzen: altes Passwort und Sitzungen sofort ungültig, neuer Link für den Nutzer.
  app.post('/api/users/:id/password-reset', async (req) => {
    requireRole(req, 'admin');
    const { id } = parse(idParam, req.params);
    return withTx(db, async (tx) => {
      const user = await loadUser(tx, id, true);
      if (user.status === 'deaktiviert') throw conflict('Das Konto ist deaktiviert.');
      await tx.query('UPDATE users SET password_hash = NULL, failed_logins = 0, locked_until = NULL, updated_at = now() WHERE id = $1', [id]);
      await destroyAllSessions(tx, id);
      const link = await issueToken(tx, id, user.status === 'eingeladen' ? 'einladung' : 'passwort_reset');
      await audit(tx, req, { action: 'nutzer.passwort_reset_ausgeloest', objectType: 'nutzer', objectId: id });
      return { resetLink: link };
    });
  });

  // 2FA zurücksetzen (z. B. neues Handy): Nutzer richtet die Authenticator-App bei der nächsten Anmeldung neu ein.
  app.post('/api/users/:id/totp-reset', async (req) => {
    requireRole(req, 'admin');
    const { id } = parse(idParam, req.params);
    return withTx(db, async (tx) => {
      await loadUser(tx, id, true);
      await tx.query(
        'UPDATE users SET totp_enabled = false, totp_secret_enc = NULL, totp_last_step = NULL, updated_at = now() WHERE id = $1',
        [id],
      );
      await destroyAllSessions(tx, id);
      await audit(tx, req, { action: 'nutzer.authenticator_zurueckgesetzt', objectType: 'nutzer', objectId: id });
      return loadUser(tx, id);
    });
  });

  // Sperre nach Fehlversuchen aufheben
  app.post('/api/users/:id/unlock', async (req) => {
    requireRole(req, 'admin');
    const { id } = parse(idParam, req.params);
    await loadUser(db, id);
    await db.query('UPDATE users SET locked_until = NULL, failed_logins = 0 WHERE id = $1', [id]);
    await audit(db, req, { action: 'nutzer.entsperrt', objectType: 'nutzer', objectId: id });
    return loadUser(db, id);
  });
}
