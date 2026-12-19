import type { FastifyInstance } from 'fastify';
import QRCode from 'qrcode';
import { z } from 'zod';
import type { Config } from '../config.js';
import { withTx, type Db } from '../db.js';
import { audit } from '../lib/audit.js';
import { decrypt, encrypt, sha256 } from '../lib/crypto.js';
import { HttpError, badRequest, unauthorized } from '../lib/errors.js';
import { hashPassword, passwordProblems, verifyPassword } from '../lib/password.js';
import { createSession, destroyAllSessions, destroySession, requireUser } from '../lib/session.js';
import { checkTotp, newTotpSecret, otpauthUrl } from '../lib/totp.js';
import { parse } from '../lib/validate.js';

const GENERIC_FAIL = 'Anmeldung fehlgeschlagen. Bitte Personalnummer und Passwort prüfen.';

export function authRoutes(app: FastifyInstance, db: Db, cfg: Config) {
  const authLimit = { config: { rateLimit: { max: cfg.AUTH_RATE_LIMIT_PER_MINUTE, timeWindow: '1 minute' } } };

  /** Zählt einen Fehlversuch und sperrt das Konto nach zu vielen Versuchen. */
  async function registerFailure(userId: string) {
    await db.query(
      `UPDATE users
          SET failed_logins = CASE WHEN failed_logins + 1 >= $2 THEN 0 ELSE failed_logins + 1 END,
              locked_until  = CASE WHEN failed_logins + 1 >= $2
                                   THEN now() + make_interval(mins => $3) ELSE locked_until END
        WHERE id = $1`,
      [userId, cfg.LOGIN_MAX_FAILURES, cfg.LOGIN_LOCK_MINUTES],
    );
  }

  const lockedError = () =>
    new HttpError(
      423,
      'gesperrt',
      `Zu viele Fehlversuche. Bitte in ${cfg.LOGIN_LOCK_MINUTES} Minuten erneut versuchen oder die Verwaltung fragen.`,
    );

  // Schritt 1: Personalnummer (oder E-Mail) und Passwort
  app.post('/api/auth/login', authLimit, async (req, reply) => {
    const body = parse(z.object({ login: z.string().trim().min(1).max(254), password: z.string().min(1).max(128) }), req.body);
    const { rows } = await db.query(
      `SELECT id, name, status, password_hash, totp_enabled, locked_until > now() AS locked
         FROM users WHERE lower(personnel_no) = lower($1) OR lower(email) = lower($1)`,
      [body.login],
    );
    const user = rows[0];
    if (user?.locked) {
      await audit(db, req, { action: 'login.gesperrt', objectType: 'nutzer', objectId: user.id, actor: { id: user.id, name: user.name } });
      throw lockedError();
    }
    const ok = await verifyPassword(user?.password_hash ?? null, body.password);
    if (!user || !ok || user.status !== 'aktiv') {
      if (user) await registerFailure(user.id);
      await audit(db, req, {
        action: 'login.fehlgeschlagen',
        objectType: 'nutzer',
        objectId: user?.id,
        actor: { id: user?.id ?? null, name: user?.name ?? null },
        after: user ? null : { login: body.login.slice(0, 80) },
      });
      throw unauthorized(GENERIC_FAIL);
    }
    await createSession(db, cfg, reply, req, user.id, false);
    return { schritt: user.totp_enabled ? 'code_eingeben' : 'authenticator_einrichten' };
  });

  // Schritt 2a (erste Anmeldung): Authenticator-App einrichten
  app.post('/api/auth/totp/setup', authLimit, async (req) => {
    const s = req.session;
    if (!s || s.mfaOk) throw unauthorized('Bitte zuerst mit Passwort anmelden.');
    const { rows } = await db.query('SELECT personnel_no, totp_enabled FROM users WHERE id = $1', [s.userId]);
    if (rows[0].totp_enabled) throw badRequest('Die Authenticator-App ist bereits eingerichtet.');
    const secret = newTotpSecret();
    await db.query('UPDATE users SET totp_secret_enc = $2 WHERE id = $1', [s.userId, encrypt(secret, cfg.APP_ENCRYPTION_KEY)]);
    const url = otpauthUrl(rows[0].personnel_no, cfg.TOTP_ISSUER, secret);
    // QR-Code als Bild, damit die Web-App keine externe Bibliothek laden muss
    const qr = await QRCode.toDataURL(url, { errorCorrectionLevel: 'M', margin: 2, width: 280 });
    // Geheimnis in 4er-Gruppen, falls jemand es von Hand eintippen muss
    return { otpauthUrl: url, secret, secretGrouped: secret.match(/.{1,4}/g)!.join(' '), qr };
  });

  // Schritt 2b: 6-stelligen Code aus der Authenticator-App prüfen
  app.post('/api/auth/totp/verify', authLimit, async (req, reply) => {
    const s = req.session;
    if (!s || s.mfaOk) throw unauthorized('Bitte zuerst mit Passwort anmelden.');
    const body = parse(z.object({ code: z.string().trim() }), req.body);
    const { rows } = await db.query(
      `SELECT id, name, totp_enabled, totp_secret_enc, totp_last_step, locked_until > now() AS locked
         FROM users WHERE id = $1`,
      [s.userId],
    );
    const user = rows[0];
    if (user.locked) throw lockedError();
    if (!user.totp_secret_enc) throw badRequest('Bitte zuerst die Authenticator-App einrichten.');
    const step = checkTotp(body.code, decrypt(user.totp_secret_enc, cfg.APP_ENCRYPTION_KEY), user.totp_last_step === null ? null : Number(user.totp_last_step));
    if (step === null) {
      await registerFailure(user.id);
      await audit(db, req, { action: 'login.code_falsch', objectType: 'nutzer', objectId: user.id, actor: { id: user.id, name: user.name } });
      throw unauthorized('Der Code stimmt nicht. Bitte den aktuellen Code aus der Authenticator-App eingeben.');
    }
    await withTx(db, async (tx) => {
      await tx.query(
        `UPDATE users SET totp_enabled = true, totp_last_step = $2, failed_logins = 0, locked_until = NULL,
                          last_login_at = now()
          WHERE id = $1`,
        [user.id, step],
      );
      if (!user.totp_enabled) {
        await audit(tx, req, { action: 'nutzer.authenticator_eingerichtet', objectType: 'nutzer', objectId: user.id, actor: { id: user.id, name: user.name } });
      }
      await audit(tx, req, { action: 'login.erfolg', objectType: 'nutzer', objectId: user.id, actor: { id: user.id, name: user.name } });
      // Neues Token nach erfolgreicher Anmeldung (Schutz gegen Session Fixation)
      await tx.query('DELETE FROM sessions WHERE id_hash = $1', [s.idHash]);
      await createSession(tx, cfg, reply, req, user.id, true);
    });
    return { angemeldet: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    if (req.user) await audit(db, req, { action: 'logout', objectType: 'nutzer', objectId: req.user.id });
    await destroySession(db, cfg, reply, req.session?.idHash);
    return { abgemeldet: true };
  });

  app.get('/api/auth/me', async (req) => {
    const u = requireUser(req);
    const { rows } = await db.query(
      `SELECT id, personnel_no, name, email, role, location_id, last_login_at FROM users WHERE id = $1`,
      [u.id],
    );
    return rows[0];
  });

  // Eigenes Passwort ändern; alle anderen Sitzungen werden beendet.
  app.post('/api/auth/password', authLimit, async (req) => {
    const u = requireUser(req);
    const body = parse(z.object({ current: z.string().min(1).max(128), next: z.string().max(200) }), req.body);
    const { rows } = await db.query('SELECT password_hash FROM users WHERE id = $1', [u.id]);
    if (!(await verifyPassword(rows[0].password_hash, body.current))) {
      await registerFailure(u.id);
      throw unauthorized('Das bisherige Passwort stimmt nicht.');
    }
    const problems = passwordProblems(body.next, { personnelNo: u.personnel_no, name: u.name });
    if (problems.length) throw badRequest(problems.join(' '), problems);
    const hash = await hashPassword(body.next);
    await withTx(db, async (tx) => {
      await tx.query('UPDATE users SET password_hash = $2, password_changed_at = now() WHERE id = $1', [u.id, hash]);
      await destroyAllSessions(tx, u.id, req.session!.idHash);
      await audit(tx, req, { action: 'nutzer.passwort_geaendert', objectType: 'nutzer', objectId: u.id });
    });
    return { geaendert: true };
  });

  // Einladungs- oder Reset-Link einlösen: Passwort festlegen.
  app.post('/api/auth/token', authLimit, async (req) => {
    const body = parse(z.object({ token: z.string().min(20).max(200), password: z.string().max(200) }), req.body);
    const { rows } = await db.query(
      `SELECT t.token_hash, t.purpose, u.id, u.name, u.personnel_no, u.status
         FROM user_tokens t JOIN users u ON u.id = t.user_id
        WHERE t.token_hash = $1 AND t.used_at IS NULL AND t.expires_at > now()`,
      [sha256(body.token)],
    );
    const t = rows[0];
    if (!t || t.status === 'deaktiviert') throw badRequest('Der Link ist ungültig oder abgelaufen. Bitte die Verwaltung um einen neuen Link bitten.');
    const problems = passwordProblems(body.password, { personnelNo: t.personnel_no, name: t.name });
    if (problems.length) throw badRequest(problems.join(' '), problems);
    const hash = await hashPassword(body.password);
    await withTx(db, async (tx) => {
      const used = await tx.query('UPDATE user_tokens SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL', [t.token_hash]);
      if (used.rowCount !== 1) throw badRequest('Der Link wurde bereits verwendet.');
      await tx.query(
        `UPDATE users SET password_hash = $2, password_changed_at = now(), failed_logins = 0, locked_until = NULL,
                          status = CASE WHEN status = 'eingeladen' THEN 'aktiv' ELSE status END, updated_at = now()
          WHERE id = $1`,
        [t.id, hash],
      );
      await destroyAllSessions(tx, t.id);
      await audit(tx, req, {
        action: t.purpose === 'einladung' ? 'nutzer.einladung_angenommen' : 'nutzer.passwort_zurueckgesetzt',
        objectType: 'nutzer',
        objectId: t.id,
        actor: { id: t.id, name: t.name },
      });
    });
    return { passwortGesetzt: true };
  });
}
