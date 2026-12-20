import type { FastifyInstance } from 'fastify';
import QRCode from 'qrcode';
import { z } from 'zod';
import type { Config } from '../config.js';
import { withTx, type Db } from '../db.js';
import { audit } from '../lib/audit.js';
import { conflict, forbidden, notFound } from '../lib/errors.js';
import { MAY_SET_LOCO_STATUS } from '../lib/roles.js';
import { requireRole, requireUser } from '../lib/session.js';
import { parse } from '../lib/validate.js';

export const COUNTERS = ['km', 'betriebsstunden', 'energie_kwh', 'kraftstoff_l'] as const;
const LOCO_STATUS = ['einsatzbereit', 'gesperrt', 'werkstatt'] as const;
const idParam = z.object({ id: z.uuid() });

const checklistItem = z.object({
  key: z.string().trim().regex(/^[a-z0-9_]{1,40}$/, 'nur a-z, 0-9 und _'),
  label: z.string().trim().min(1).max(120),
});

function uniqueViolation(what: string) {
  return (err: unknown) => {
    if ((err as { code?: string }).code === '23505') throw conflict(`${what} existiert bereits.`);
    if ((err as { code?: string }).code === '23503') throw conflict('Verweis auf einen unbekannten Datensatz.');
    throw err;
  };
}

/**
 * Generischer Baustein für Stammdaten: Lesen für alle Angemeldeten, Anlegen und Ändern nur für Admins.
 * Jede Änderung landet mit vorher/nachher im Protokoll.
 */
function crud(
  app: FastifyInstance,
  db: Db,
  opts: {
    path: string;
    table: string;
    label: string;
    objectType: string;
    create: z.ZodObject;
    columns: Record<string, string>; // Feldname im JSON -> Spalte
    jsonColumns?: string[];
    order: string;
    listFilter?: (q: Record<string, unknown>, where: string[], args: unknown[]) => void;
    listQuery?: z.ZodObject;
  },
) {
  const toRow = (b: Record<string, unknown>) =>
    Object.entries(b).map(([k, v]) => {
      const col = opts.columns[k]!;
      return [col, opts.jsonColumns?.includes(col) ? JSON.stringify(v) : v] as const;
    });

  app.get(opts.path, async (req) => {
    requireUser(req);
    const q = opts.listQuery ? parse(opts.listQuery, req.query) : {};
    const where: string[] = [];
    const args: unknown[] = [];
    opts.listFilter?.(q, where, args);
    const { rows } = await db.query(
      `SELECT * FROM ${opts.table} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ${opts.order}`,
      args,
    );
    return rows;
  });

  app.get(`${opts.path}/:id`, async (req) => {
    requireUser(req);
    const { id } = parse(idParam, req.params);
    const { rows } = await db.query(`SELECT * FROM ${opts.table} WHERE id = $1`, [id]);
    if (!rows[0]) throw notFound(`${opts.label} nicht gefunden.`);
    return rows[0];
  });

  app.post(opts.path, async (req, reply) => {
    requireRole(req, 'admin');
    const b = parse(opts.create, req.body) as Record<string, unknown>;
    const cols = toRow(b);
    const row = await withTx(db, async (tx) => {
      const { rows } = await tx
        .query(
          `INSERT INTO ${opts.table} (${cols.map(([c]) => c).join(', ')})
           VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`,
          cols.map(([, v]) => v),
        )
        .catch(uniqueViolation(opts.label));
      await audit(tx, req, { action: `${opts.objectType}.angelegt`, objectType: opts.objectType, objectId: rows[0].id, after: rows[0] });
      return rows[0];
    });
    reply.code(201);
    return row;
  });

  app.patch(`${opts.path}/:id`, async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const b = parse(opts.create.partial().extend({ active: z.boolean().optional() }).strict(), req.body) as Record<string, unknown>;
    // Ausnahme: Werkstatt darf bei Loks nur den Status ändern.
    const onlyStatus = opts.table === 'locomotives' && Object.keys(b).every((k) => k === 'status');
    if (user.role !== 'admin' && !(onlyStatus && MAY_SET_LOCO_STATUS.includes(user.role))) throw forbidden();
    const cols = toRow(b);
    return withTx(db, async (tx) => {
      const before = (await tx.query(`SELECT * FROM ${opts.table} WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!before) throw notFound(`${opts.label} nicht gefunden.`);
      if (!cols.length) return before;
      const { rows } = await tx
        .query(
          `UPDATE ${opts.table} SET ${cols.map(([c], i) => `${c} = $${i + 2}`).join(', ')}, updated_at = now()
           WHERE id = $1 RETURNING *`,
          [id, ...cols.map(([, v]) => v)],
        )
        .catch(uniqueViolation(opts.label));
      await audit(tx, req, { action: `${opts.objectType}.geaendert`, objectType: opts.objectType, objectId: id, before, after: rows[0] });
      return rows[0];
    });
  });
}

export function masterdataRoutes(app: FastifyInstance, db: Db, cfg: Config) {
  // QR-Codes zum Aufkleben im Führerstand: Scannen öffnet direkt die Seite der Lok.
  app.get('/api/locomotives/qr-codes', async (req) => {
    requireRole(req, 'admin');
    const { rows } = await db.query(
      `SELECT l.id, l.number, c.code AS class_code FROM locomotives l JOIN loco_classes c ON c.id = l.class_id
        WHERE l.active ORDER BY l.number`,
    );
    return Promise.all(rows.map(async (l) => {
      const url = `${cfg.APP_ORIGIN}/#/lok/${l.id}`;
      return { ...l, url, qr: await QRCode.toDataURL(url, { errorCorrectionLevel: 'Q', margin: 2, width: 320 }) };
    }));
  });

  crud(app, db, {
    path: '/api/locations',
    table: 'locations',
    label: 'Standort',
    objectType: 'standort',
    create: z.object({ name: z.string().trim().min(1).max(120), kind: z.enum(['bahnhof', 'abstellgruppe', 'werkstatt']) }),
    columns: { name: 'name', kind: 'kind', active: 'active' },
    order: 'name',
  });

  crud(app, db, {
    path: '/api/loco-classes',
    table: 'loco_classes',
    label: 'Baureihe',
    objectType: 'baureihe',
    create: z.object({
      code: z.string().trim().min(1).max(40),
      name: z.string().trim().min(1).max(120),
      counters: z.array(z.enum(COUNTERS)).min(1).refine((a) => new Set(a).size === a.length, 'doppelte Zähler'),
      checklist: z.array(checklistItem).max(50).refine((a) => new Set(a.map((i) => i.key)).size === a.length, 'doppelte Schlüssel'),
    }),
    columns: { code: 'code', name: 'name', counters: 'counters', checklist: 'checklist' },
    jsonColumns: ['checklist'],
    order: 'code',
  });

  crud(app, db, {
    path: '/api/locomotives',
    table: 'locomotives',
    label: 'Lok',
    objectType: 'lok',
    create: z.object({
      number: z.string().trim().min(1).max(40),
      classId: z.uuid(),
      homeLocationId: z.uuid().nullable().optional(),
      status: z.enum(LOCO_STATUS).optional(),
    }),
    columns: { number: 'number', classId: 'class_id', homeLocationId: 'home_location_id', status: 'status', active: 'active' },
    order: 'number',
    listQuery: z.object({ status: z.enum(LOCO_STATUS).optional(), q: z.string().trim().max(40).optional() }),
    listFilter: (q, where, args) => {
      if (q.status) { args.push(q.status); where.push(`status = $${args.length}`); }
      if (q.q) { args.push(`%${String(q.q).replace(/[\\%_]/g, '\\$&')}%`); where.push(`number ILIKE $${args.length}`); }
    },
  });
}
