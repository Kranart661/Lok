import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db.js';
import { requireRole } from '../lib/session.js';
import { parse } from '../lib/validate.js';

export function auditRoutes(app: FastifyInstance, db: Db) {
  // Protokoll aller Aktionen durchsuchen (nur Admin)
  app.get('/api/audit', async (req) => {
    requireRole(req, 'admin');
    const q = parse(
      z.object({
        actorId: z.uuid().optional(),
        action: z.string().max(60).optional(),
        objectType: z.string().max(40).optional(),
        objectId: z.string().max(80).optional(),
        from: z.iso.datetime({ offset: true }).optional(),
        to: z.iso.datetime({ offset: true }).optional(),
        before: z.coerce.number().int().positive().optional(),
        limit: z.coerce.number().int().min(1).max(500).default(100),
      }),
      req.query,
    );
    const where: string[] = [];
    const args: unknown[] = [];
    const add = (sql: string, v: unknown) => {
      args.push(v);
      where.push(sql.replace('?', `$${args.length}`));
    };
    if (q.actorId) add('actor_id = ?', q.actorId);
    if (q.action) add('action LIKE ?', `${q.action.replace(/[\\%_]/g, '\\$&')}%`);
    if (q.objectType) add('object_type = ?', q.objectType);
    if (q.objectId) add('object_id = ?', q.objectId);
    if (q.from) add('recorded_at >= ?', q.from);
    if (q.to) add('recorded_at < ?', q.to);
    if (q.before) add('seq < ?', q.before);
    args.push(q.limit);
    const { rows } = await db.query(
      `SELECT seq, id, recorded_at, actor_id, actor_name, action, object_type, object_id, ip, user_agent, before, after, hash
         FROM audit_log ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY seq DESC LIMIT $${args.length}`,
      args,
    );
    return { eintraege: rows, weiterVor: rows.length === q.limit ? rows[rows.length - 1].seq : null };
  });

  // Integrität prüfen: verkettete Prüfsummen von Übergabebuch und Protokoll
  app.get('/api/integrity', async (req) => {
    requireRole(req, 'admin');
    return checkIntegrity(db);
  });
}

export async function checkIntegrity(db: Db) {
  const out: Record<string, { ok: boolean; probleme: unknown[]; letzterStand: unknown }> = {};
  for (const table of ['logbook_entries', 'audit_log']) {
    const problems = (await db.query('SELECT seq, problem FROM verify_chain($1::regclass)', [table])).rows;
    const head = (await db.query(`SELECT seq, hash FROM ${table} ORDER BY seq DESC LIMIT 1`)).rows[0] ?? null;
    out[table] = { ok: problems.length === 0, probleme: problems, letzterStand: head };
  }
  return out;
}
