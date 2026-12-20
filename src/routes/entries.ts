import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTx, type Db } from '../db.js';
import { audit } from '../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { ENTRY_KINDS, MAY_CREATE } from '../lib/roles.js';
import { requireUser } from '../lib/session.js';
import { parse } from '../lib/validate.js';
import { COUNTERS } from './masterdata.js';

export const DEFECT_CATEGORIES = [
  'bremse', 'sicherheitseinrichtung', 'antrieb', 'elektrik', 'fuehrerstand', 'wagenkasten', 'sonstiges',
] as const;
export const DEFECT_URGENCY = ['sperrend', 'dringend', 'normal'] as const;

/** Wie weit eine offline erfasste Zeit zurückliegen darf. */
const MAX_OFFLINE_DAYS = 7;

const entrySchema = z
  .object({
    clientEntryId: z.uuid().optional(), // vom Gerät vergeben, damit doppeltes Senden nach Funkloch nichts doppelt anlegt
    locomotiveId: z.uuid(),
    kind: z.enum(ENTRY_KINDS),
    locationId: z.uuid(),
    reportedAt: z.iso.datetime({ offset: true }).optional(),
    gps: z.object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180), accuracy_m: z.number().min(0).max(100000).optional() }).optional(),
    counters: z.partialRecord(z.enum(COUNTERS), z.number().min(0).max(1e9)).default({}),
    checklist: z
      .array(z.object({ key: z.string().max(40), ok: z.boolean(), note: z.string().trim().max(500).optional() }))
      .max(50)
      .default([]),
    defect: z
      .object({
        category: z.enum(DEFECT_CATEGORIES),
        urgency: z.enum(DEFECT_URGENCY),
        description: z.string().trim().min(3).max(4000),
      })
      .optional(),
    defectRef: z.uuid().optional(),
    defectStatus: z.enum(['in_arbeit', 'behoben']).optional(),
    remarks: z.string().trim().max(4000).optional(),
    correctsEntryId: z.uuid().optional(),
    correctionReason: z.string().trim().min(3).max(1000).optional(),
  })
  .strict();

type EntryInput = z.infer<typeof entrySchema>;

const ENTRY_COLS = `e.seq, e.id, e.locomotive_id, l.number AS locomotive_number, e.kind, e.location_id,
  loc.name AS location_name, e.recorded_at, e.reported_at, e.gps, e.counters, e.checklist, e.defect, e.defect_ref,
  e.defect_status, e.remarks, e.corrects_entry_id, e.correction_reason, e.client_entry_id, e.author_id,
  e.author_name, e.author_personnel_no, e.hash`;
const ENTRY_FROM = `logbook_entries e JOIN locomotives l ON l.id = e.locomotive_id JOIN locations loc ON loc.id = e.location_id`;

export function entryRoutes(app: FastifyInstance, db: Db) {
  app.post('/api/entries', async (req, reply) => {
    const user = requireUser(req);
    const b: EntryInput = parse(entrySchema, req.body);
    if (!MAY_CREATE[user.role].includes(b.kind)) throw forbidden('Diese Eintragsart ist für deine Rolle nicht freigegeben.');

    // Erneutes Senden desselben Eintrags (z. B. nach Funkloch): bestehenden Eintrag zurückgeben.
    if (b.clientEntryId) {
      const { rows } = await db.query(`SELECT ${ENTRY_COLS} FROM ${ENTRY_FROM} WHERE e.client_entry_id = $1`, [b.clientEntryId]);
      if (rows[0]) {
        if (rows[0].author_id !== user.id) throw conflict('Diese Eintrags-ID wurde bereits verwendet.');
        return { eintrag: rows[0], hinweise: [], bereitsGespeichert: true };
      }
    }

    const result = await withTx(db, async (tx) => {
      const loco = (
        await tx.query(
          `SELECT l.id, l.number, l.status, l.active, c.counters, c.checklist
             FROM locomotives l JOIN loco_classes c ON c.id = l.class_id WHERE l.id = $1 FOR UPDATE OF l`,
          [b.locomotiveId],
        )
      ).rows[0];
      if (!loco || !loco.active) throw badRequest('Lok nicht gefunden oder außer Betrieb genommen.');
      const loc = (await tx.query('SELECT active FROM locations WHERE id = $1', [b.locationId])).rows[0];
      if (!loc || !loc.active) throw badRequest('Standort nicht gefunden.');

      const problems: string[] = [];
      const hinweise: string[] = [];

      // Zeit: Server-Zeit ist maßgeblich, gemeldete Zeit nur plausibel zulassen.
      if (b.reportedAt) {
        const t = Date.parse(b.reportedAt);
        if (t > Date.now() + 5 * 60_000) problems.push('Die angegebene Zeit liegt in der Zukunft.');
        if (t < Date.now() - MAX_OFFLINE_DAYS * 86_400_000) problems.push(`Die angegebene Zeit liegt mehr als ${MAX_OFFLINE_DAYS} Tage zurück.`);
      }

      // Zählerstände je Baureihe; bei Übernahme und Übergabe Pflicht.
      const classCounters: string[] = loco.counters;
      for (const k of Object.keys(b.counters)) {
        if (!classCounters.includes(k)) problems.push(`Zähler „${k}“ gibt es bei dieser Baureihe nicht.`);
      }
      if (b.kind === 'uebernahme' || b.kind === 'uebergabe') {
        for (const k of classCounters) {
          if (!(k in b.counters)) problems.push(`Zählerstand „${k}“ fehlt.`);
        }
      }

      // Checkliste der Baureihe: bei Übernahme jeder Punkt Pflicht.
      const template: { key: string; label: string }[] = loco.checklist;
      const byKey = new Map(b.checklist.map((i) => [i.key, i]));
      for (const i of b.checklist) {
        if (!template.some((t) => t.key === i.key)) problems.push(`Prüfpunkt „${i.key}“ gibt es bei dieser Baureihe nicht.`);
      }
      if (b.kind === 'uebernahme') {
        for (const t of template) if (!byKey.has(t.key)) problems.push(`Prüfung: „${t.label}“ fehlt.`);
      }
      const checklist = template
        .filter((t) => byKey.has(t.key))
        .map((t) => ({ key: t.key, label: t.label, ok: byKey.get(t.key)!.ok, note: byKey.get(t.key)!.note ?? null }));
      if (checklist.some((c) => !c.ok)) hinweise.push('Mindestens ein Prüfpunkt ist nicht in Ordnung. Bitte als Mangel melden, falls noch nicht geschehen.');

      // Mängel und Quittungen
      if (b.kind === 'maengelmeldung' && !b.defect) problems.push('Bei einer Mängelmeldung fehlt die Beschreibung des Mangels.');
      if (b.kind !== 'maengelmeldung' && b.defect) problems.push('Mangeldaten sind nur bei einer Mängelmeldung erlaubt.');
      if (b.kind === 'werkstatt_quittung') {
        if (!b.defectRef || !b.defectStatus) problems.push('Bei einer Quittung fehlen Mangel und Status.');
        else {
          const ref = (await tx.query('SELECT kind, locomotive_id FROM logbook_entries WHERE id = $1', [b.defectRef])).rows[0];
          if (!ref || ref.kind !== 'maengelmeldung' || ref.locomotive_id !== b.locomotiveId) {
            problems.push('Der quittierte Mangel gehört nicht zu dieser Lok.');
          }
        }
      } else if (b.defectRef || b.defectStatus) {
        problems.push('Mangel und Status sind nur bei einer Werkstatt-Quittung erlaubt.');
      }

      // Nachtrag: verweist auf den eigenen früheren Eintrag derselben Art und Lok.
      if (b.correctsEntryId) {
        const orig = (await tx.query('SELECT kind, locomotive_id, author_id FROM logbook_entries WHERE id = $1', [b.correctsEntryId])).rows[0];
        if (!orig) problems.push('Der korrigierte Eintrag existiert nicht.');
        else {
          if (orig.author_id !== user.id) problems.push('Nur der Verfasser kann einen Nachtrag zu seinem Eintrag schreiben.');
          if (orig.kind !== b.kind || orig.locomotive_id !== b.locomotiveId) problems.push('Ein Nachtrag muss dieselbe Lok und Eintragsart haben.');
        }
        if (!b.correctionReason) problems.push('Bitte den Grund für den Nachtrag angeben.');
      } else if (b.correctionReason) {
        problems.push('Ein Grund ist nur bei einem Nachtrag nötig.');
      }

      if (problems.length) throw badRequest(problems.join(' '), problems);

      // Plausibilität: Zählerstand niedriger als zuletzt erfasst ist ein Hinweis, kein Fehler.
      if (Object.keys(b.counters).length) {
        const last = (
          await tx.query(
            `SELECT counters FROM logbook_entries WHERE locomotive_id = $1 AND counters <> '{}'::jsonb ORDER BY seq DESC LIMIT 1`,
            [b.locomotiveId],
          )
        ).rows[0];
        for (const [k, v] of Object.entries(b.counters)) {
          const prev = last?.counters?.[k];
          if (typeof prev === 'number' && typeof v === 'number' && v < prev) {
            hinweise.push(`Zählerstand „${k}“ (${v}) ist niedriger als zuletzt erfasst (${prev}).`);
          }
        }
      }

      const { rows } = await tx.query(
        `INSERT INTO logbook_entries
           (locomotive_id, kind, location_id, reported_at, gps, counters, checklist, defect, defect_ref, defect_status,
            remarks, corrects_entry_id, correction_reason, client_entry_id, author_id, author_name, author_personnel_no,
            client_ip, user_agent)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
         RETURNING id`,
        [
          b.locomotiveId, b.kind, b.locationId, b.reportedAt ?? null, b.gps ? JSON.stringify(b.gps) : null,
          JSON.stringify(b.counters), JSON.stringify(checklist), b.defect ? JSON.stringify(b.defect) : null,
          b.defectRef ?? null, b.defectStatus ?? null, b.remarks || null, b.correctsEntryId ?? null,
          b.correctionReason ?? null, b.clientEntryId ?? null, user.id, user.name, user.personnel_no,
          req.ip, req.headers['user-agent']?.slice(0, 500) ?? null,
        ],
      );
      const entryId: string = rows[0].id;

      // Sperrender Mangel: Lok wird sofort gesperrt, damit sie niemand übernimmt.
      if (b.kind === 'maengelmeldung' && b.defect?.urgency === 'sperrend' && loco.status !== 'gesperrt') {
        await tx.query(`UPDATE locomotives SET status = 'gesperrt', updated_at = now() WHERE id = $1`, [loco.id]);
        await audit(tx, req, {
          action: 'lok.gesperrt_durch_mangel', objectType: 'lok', objectId: loco.id,
          before: { status: loco.status }, after: { status: 'gesperrt', eintrag: entryId },
        });
        hinweise.push(`Lok ${loco.number} wurde wegen eines sperrenden Mangels gesperrt.`);
      }
      if (b.kind === 'uebernahme' && loco.status !== 'einsatzbereit') {
        hinweise.push(`Achtung: Lok ${loco.number} hat den Status „${loco.status}“.`);
      }

      await audit(tx, req, {
        action: 'eintrag.erstellt', objectType: 'eintrag', objectId: entryId,
        after: { kind: b.kind, lok: loco.number, nachtragZu: b.correctsEntryId ?? null },
      });
      const entry = (await tx.query(`SELECT ${ENTRY_COLS} FROM ${ENTRY_FROM} WHERE e.id = $1`, [entryId])).rows[0];
      return { eintrag: entry, hinweise, bereitsGespeichert: false };
    }).catch((err) => {
      // Gleichzeitiges Doppel-Senden mit derselben clientEntryId
      if ((err as { code?: string }).code === '23505') throw conflict('Dieser Eintrag wurde bereits gespeichert.');
      throw err;
    });
    reply.code(201);
    return result;
  });

  // Suche und Filter nach Lok, Zeitraum, Person, Art. Blättern über "vor" (seq des letzten Eintrags).
  app.get('/api/entries', async (req) => {
    requireUser(req);
    const q = parse(
      z.object({
        locomotiveId: z.uuid().optional(),
        authorId: z.uuid().optional(),
        kind: z.enum(ENTRY_KINDS).optional(),
        from: z.iso.datetime({ offset: true }).optional(),
        to: z.iso.datetime({ offset: true }).optional(),
        before: z.coerce.number().int().positive().optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
      }),
      req.query,
    );
    const where: string[] = [];
    const args: unknown[] = [];
    const add = (sql: string, v: unknown) => { args.push(v); where.push(sql.replace('?', `$${args.length}`)); };
    if (q.locomotiveId) add('e.locomotive_id = ?', q.locomotiveId);
    if (q.authorId) add('e.author_id = ?', q.authorId);
    if (q.kind) add('e.kind = ?', q.kind);
    if (q.from) add('e.recorded_at >= ?', q.from);
    if (q.to) add('e.recorded_at < ?', q.to);
    if (q.before) add('e.seq < ?', q.before);
    args.push(q.limit);
    const { rows } = await db.query(
      `SELECT ${ENTRY_COLS} FROM ${ENTRY_FROM} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY e.seq DESC LIMIT $${args.length}`,
      args,
    );
    return { eintraege: rows, weiterVor: rows.length === q.limit ? rows[rows.length - 1].seq : null };
  });

  app.get('/api/entries/:id', async (req) => {
    requireUser(req);
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const entry = (await db.query(`SELECT ${ENTRY_COLS} FROM ${ENTRY_FROM} WHERE e.id = $1`, [id])).rows[0];
    if (!entry) throw notFound('Eintrag nicht gefunden.');
    const nachtraege = (await db.query(`SELECT ${ENTRY_COLS} FROM ${ENTRY_FROM} WHERE e.corrects_entry_id = $1 ORDER BY e.seq`, [id])).rows;
    const quittungen = entry.kind === 'maengelmeldung'
      ? (await db.query(`SELECT ${ENTRY_COLS} FROM ${ENTRY_FROM} WHERE e.defect_ref = $1 ORDER BY e.seq`, [id])).rows
      : [];
    return { eintrag: entry, nachtraege, quittungen };
  });

  // Übersicht aller Loks: Status, offene Mängel, letzter Eintrag und letzte Zählerstände.
  app.get('/api/overview', async (req) => {
    requireUser(req);
    const { rows } = await db.query(
      `SELECT l.id, l.number, l.status, l.active, l.home_location_id, c.id AS class_id, c.code AS class_code,
              c.name AS class_name, c.counters AS class_counters, c.checklist AS class_checklist,
              coalesce(d.open_defects, 0)::int AS open_defects,
              last.kind AS last_kind, last.recorded_at AS last_at, last.author_name AS last_author,
              last.author_id AS last_author_id, last.location_id AS last_location_id, loc.name AS last_location,
              lc.counters AS last_counters
         FROM locomotives l
         JOIN loco_classes c ON c.id = l.class_id
         LEFT JOIN LATERAL (
           SELECT count(*) AS open_defects FROM logbook_entries m
            WHERE m.locomotive_id = l.id AND m.kind = 'maengelmeldung'
              AND coalesce((SELECT q.defect_status FROM logbook_entries q WHERE q.defect_ref = m.id ORDER BY q.seq DESC LIMIT 1), 'offen') <> 'behoben'
         ) d ON true
         LEFT JOIN LATERAL (
           SELECT kind, recorded_at, author_name, author_id, location_id FROM logbook_entries
            WHERE locomotive_id = l.id AND kind IN ('uebernahme', 'uebergabe', 'abstellung') ORDER BY seq DESC LIMIT 1
         ) last ON true
         LEFT JOIN locations loc ON loc.id = last.location_id
         LEFT JOIN LATERAL (
           SELECT counters FROM logbook_entries WHERE locomotive_id = l.id AND counters <> '{}'::jsonb ORDER BY seq DESC LIMIT 1
         ) lc ON true
        WHERE l.active
        ORDER BY l.number`,
    );
    return rows;
  });

  // Alle offenen Mängel (für die Werkstatt), dringendste zuerst.
  app.get('/api/open-defects', async (req) => {
    requireUser(req);
    const { rows } = await db.query(
      `SELECT ${ENTRY_COLS}, coalesce(q.defect_status, 'offen') AS aktueller_status, l.status AS locomotive_status
         FROM ${ENTRY_FROM}
         LEFT JOIN LATERAL (
           SELECT defect_status FROM logbook_entries WHERE defect_ref = e.id ORDER BY seq DESC LIMIT 1
         ) q ON true
        WHERE e.kind = 'maengelmeldung' AND coalesce(q.defect_status, 'offen') <> 'behoben'
        ORDER BY CASE e.defect->>'urgency' WHEN 'sperrend' THEN 0 WHEN 'dringend' THEN 1 ELSE 2 END, e.seq`,
    );
    return rows;
  });

  // Offene Mängel einer Lok: Mängelmeldungen, deren letzte Quittung nicht "behoben" ist.
  app.get('/api/locomotives/:id/open-defects', async (req) => {
    requireUser(req);
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const { rows } = await db.query(
      `SELECT ${ENTRY_COLS}, coalesce(q.defect_status, 'offen') AS aktueller_status
         FROM ${ENTRY_FROM}
         LEFT JOIN LATERAL (
           SELECT defect_status FROM logbook_entries WHERE defect_ref = e.id ORDER BY seq DESC LIMIT 1
         ) q ON true
        WHERE e.locomotive_id = $1 AND e.kind = 'maengelmeldung'
          AND coalesce(q.defect_status, 'offen') <> 'behoben'
        ORDER BY e.seq DESC`,
      [id],
    );
    return rows;
  });
}
