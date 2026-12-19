import type { FastifyRequest } from 'fastify';
import type { Db, Tx } from '../db.js';

const SECRET_FIELDS = new Set(['password_hash', 'totp_secret_enc', 'totp_last_step', 'token_hash', 'id_hash']);

/** Entfernt Geheimnisse, bevor ein Datensatz ins Protokoll geschrieben wird. */
export function redact(obj: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  if (!obj) return null;
  return Object.fromEntries(Object.entries(obj).filter(([k]) => !SECRET_FIELDS.has(k)));
}

export interface AuditInput {
  action: string;
  objectType?: string;
  objectId?: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  /** Falls die Aktion vor der Anmeldung passiert (z. B. fehlgeschlagener Login). */
  actor?: { id: string | null; name: string | null };
}

export async function audit(conn: Db | Tx, req: FastifyRequest | null, input: AuditInput): Promise<void> {
  const actor = input.actor ?? (req?.user ? { id: req.user.id, name: req.user.name } : { id: null, name: null });
  await conn.query(
    `INSERT INTO audit_log (actor_id, actor_name, action, object_type, object_id, ip, user_agent, before, after)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      actor.id,
      actor.name,
      input.action,
      input.objectType ?? null,
      input.objectId ?? null,
      req?.ip ?? null,
      req?.headers['user-agent']?.slice(0, 500) ?? null,
      input.before ? JSON.stringify(redact(input.before)) : null,
      input.after ? JSON.stringify(redact(input.after)) : null,
    ],
  );
}
