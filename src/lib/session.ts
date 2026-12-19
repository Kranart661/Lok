import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from '../config.js';
import type { Db, Tx } from '../db.js';
import { randomToken, sha256 } from './crypto.js';
import { forbidden, unauthorized } from './errors.js';
import type { Role } from './roles.js';

export interface SessionUser {
  id: string;
  name: string;
  personnel_no: string;
  role: Role;
  status: string;
}

export interface SessionInfo {
  idHash: string;
  userId: string;
  mfaOk: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    session: SessionInfo | null;
    /** Nur gesetzt, wenn Passwort und zweiter Faktor geprüft sind. */
    user: SessionUser | null;
  }
}

/** Zeit für den zweiten Schritt (Authenticator-Code) nach korrektem Passwort. */
const PRE_MFA_MINUTES = 5;

export function cookieName(cfg: Config): string {
  // __Host- erzwingt Secure, Path=/ und keine Domain: Cookie kann nicht von Subdomains gesetzt werden.
  return cfg.NODE_ENV === 'production' ? '__Host-lokbuch_sid' : 'lokbuch_sid';
}

export async function createSession(
  conn: Db | Tx,
  cfg: Config,
  reply: FastifyReply,
  req: FastifyRequest,
  userId: string,
  mfaOk: boolean,
): Promise<void> {
  const token = randomToken();
  const minutes = mfaOk ? cfg.SESSION_MAX_HOURS * 60 : PRE_MFA_MINUTES;
  await conn.query(
    `INSERT INTO sessions (id_hash, user_id, mfa_ok, expires_at, ip, user_agent)
     VALUES ($1, $2, $3, now() + make_interval(mins => $4), $5, $6)`,
    [sha256(token), userId, mfaOk, minutes, req.ip, req.headers['user-agent']?.slice(0, 500) ?? null],
  );
  reply.setCookie(cookieName(cfg), token, {
    httpOnly: true,
    secure: cfg.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    maxAge: minutes * 60,
  });
}

export async function destroySession(conn: Db | Tx, cfg: Config, reply: FastifyReply, idHash: string | undefined) {
  if (idHash) await conn.query('DELETE FROM sessions WHERE id_hash = $1', [idHash]);
  reply.clearCookie(cookieName(cfg), { path: '/' });
}

export async function destroyAllSessions(conn: Db | Tx, userId: string, exceptIdHash?: string) {
  await conn.query('DELETE FROM sessions WHERE user_id = $1 AND id_hash IS DISTINCT FROM $2', [
    userId,
    exceptIdHash ?? null,
  ]);
}

/** Lädt Sitzung und Nutzer zu jeder Anfrage und prüft die Herkunft schreibender Anfragen (CSRF). */
export function registerSession(app: FastifyInstance, db: Db, cfg: Config) {
  app.decorateRequest('session', null);
  app.decorateRequest('user', null);

  app.addHook('onRequest', async (req) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const origin = req.headers.origin;
      const site = req.headers['sec-fetch-site'];
      if (origin && origin !== cfg.APP_ORIGIN) throw forbidden('Anfrage von fremder Herkunft abgelehnt.');
      if (!origin && site && site !== 'same-origin' && site !== 'none') {
        throw forbidden('Anfrage von fremder Herkunft abgelehnt.');
      }
    }

    const token = req.cookies[cookieName(cfg)];
    if (!token) return;
    const idHash = sha256(token);
    const { rows } = await db.query(
      `SELECT s.id_hash, s.mfa_ok, s.last_seen_at < now() - interval '1 minute' AS stale,
              u.id, u.name, u.personnel_no, u.role, u.status
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.id_hash = $1
          AND s.expires_at > now()
          AND (NOT s.mfa_ok OR s.last_seen_at > now() - make_interval(mins => $2))`,
      [idHash, cfg.SESSION_IDLE_MINUTES],
    );
    const row = rows[0];
    if (!row || row.status !== 'aktiv') return;
    req.session = { idHash, userId: row.id, mfaOk: row.mfa_ok };
    if (row.mfa_ok) {
      req.user = { id: row.id, name: row.name, personnel_no: row.personnel_no, role: row.role, status: row.status };
      if (row.stale) await db.query('UPDATE sessions SET last_seen_at = now() WHERE id_hash = $1', [idHash]);
    }
  });
}

export function requireUser(req: FastifyRequest): SessionUser {
  if (!req.user) throw unauthorized();
  return req.user;
}

export function requireRole(req: FastifyRequest, ...roles: Role[]): SessionUser {
  const user = requireUser(req);
  if (!roles.includes(user.role)) throw forbidden();
  return user;
}
