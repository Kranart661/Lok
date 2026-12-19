import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createUser, login, setup, teardown, type Client, type Ctx } from './helpers.js';

let ctx: Ctx;
let admin: Client;
let lf: Client;
let lf2: Client;
let ws: Client;
let loco: string;
let loc: string;

const checklist = [
  { key: 'pzb', ok: true },
  { key: 'sifa', ok: true },
  { key: 'bremsprobe', ok: true },
];

beforeAll(async () => {
  ctx = await setup();
  admin = await login(ctx, await createUser(ctx, 'A001', 'admin'));
  lf = await login(ctx, await createUser(ctx, 'L001', 'lokfuehrer', 'Lars Lokführer'));
  lf2 = await login(ctx, await createUser(ctx, 'L002', 'lokfuehrer'));
  ws = await login(ctx, await createUser(ctx, 'W001', 'werkstatt'));

  loc = (await admin.post('/api/locations', { name: 'Hamburg-Harburg', kind: 'bahnhof' })).json().id;
  const cls = await admin.post('/api/loco-classes', {
    code: 'BR 185',
    name: 'Traxx AC',
    counters: ['km', 'energie_kwh'],
    checklist: [
      { key: 'pzb', label: 'PZB geprüft' },
      { key: 'sifa', label: 'Sifa geprüft' },
      { key: 'bremsprobe', label: 'Bremsprobe durchgeführt' },
    ],
  });
  expect(cls.statusCode).toBe(201);
  const l = await admin.post('/api/locomotives', { number: '91 80 6185 001-1 D-XYZ', classId: cls.json().id, homeLocationId: loc });
  expect(l.statusCode).toBe(201);
  loco = l.json().id;
});
afterAll(async () => { await teardown(ctx); });

describe('Übergabebuch', () => {
  it('Übernahme prüft Pflichtfelder der Baureihe', async () => {
    const bad = await lf.post('/api/entries', { locomotiveId: loco, kind: 'uebernahme', locationId: loc, counters: { km: 100 }, checklist: [] });
    expect(bad.statusCode).toBe(400);
    const msgs: string[] = bad.json().details;
    expect(msgs).toContain('Zählerstand „energie_kwh“ fehlt.');
    expect(msgs).toContain('Checkliste: „PZB geprüft“ fehlt.');

    const ok = await lf.post('/api/entries', {
      locomotiveId: loco, kind: 'uebernahme', locationId: loc,
      counters: { km: 1000, energie_kwh: 50 }, checklist, remarks: 'Alles in Ordnung',
    });
    expect(ok.statusCode).toBe(201);
    const e = ok.json().eintrag;
    expect(e.author_name).toBe('Lars Lokführer');
    expect(e.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(e.checklist[0]).toMatchObject({ key: 'pzb', label: 'PZB geprüft', ok: true });
  });

  it('weist auf zurückgehende Zählerstände hin, ohne zu blockieren', async () => {
    const r = await lf.post('/api/entries', {
      locomotiveId: loco, kind: 'uebergabe', locationId: loc, counters: { km: 900, energie_kwh: 60 },
    });
    expect(r.statusCode).toBe(201);
    expect(r.json().hinweise.join(' ')).toContain('niedriger als zuletzt erfasst');
  });

  it('Offline-Synchronisierung: doppeltes Senden legt nichts doppelt an', async () => {
    const clientEntryId = randomUUID();
    const body = {
      clientEntryId, locomotiveId: loco, kind: 'abstellung', locationId: loc,
      reportedAt: new Date(Date.now() - 3600_000).toISOString(),
    };
    const a = await lf.post('/api/entries', body);
    const b = await lf.post('/api/entries', body);
    expect(a.statusCode).toBe(201);
    expect(b.statusCode).toBe(200);
    expect(b.json().bereitsGespeichert).toBe(true);
    expect(b.json().eintrag.id).toBe(a.json().eintrag.id);
    expect((await lf2.post('/api/entries', body)).statusCode).toBe(409);
    // Gemeldete Zeit in der Zukunft wird abgelehnt
    const future = await lf.post('/api/entries', { ...body, clientEntryId: randomUUID(), reportedAt: new Date(Date.now() + 3600_000).toISOString() });
    expect(future.statusCode).toBe(400);
  });

  it('sperrender Mangel sperrt die Lok, Werkstatt quittiert', async () => {
    const m = await lf.post('/api/entries', {
      locomotiveId: loco, kind: 'maengelmeldung', locationId: loc,
      defect: { category: 'bremse', urgency: 'sperrend', description: 'Bremse zieht ungleichmäßig' },
    });
    expect(m.statusCode).toBe(201);
    expect(m.json().hinweise.join(' ')).toContain('gesperrt');
    expect((await lf.get(`/api/locomotives/${loco}`)).json().status).toBe('gesperrt');
    const defectId = m.json().eintrag.id;

    let open = await lf.get(`/api/locomotives/${loco}/open-defects`);
    expect(open.json().map((d: { id: string }) => d.id)).toEqual([defectId]);

    // Lokführer darf nicht quittieren und den Status nicht ändern
    expect((await lf.post('/api/entries', { locomotiveId: loco, kind: 'werkstatt_quittung', locationId: loc, defectRef: defectId, defectStatus: 'behoben' })).statusCode).toBe(403);
    expect((await lf.patch(`/api/locomotives/${loco}`, { status: 'einsatzbereit' })).statusCode).toBe(403);

    const q1 = await ws.post('/api/entries', { locomotiveId: loco, kind: 'werkstatt_quittung', locationId: loc, defectRef: defectId, defectStatus: 'in_arbeit' });
    expect(q1.statusCode).toBe(201);
    open = await lf.get(`/api/locomotives/${loco}/open-defects`);
    expect(open.json()[0].aktueller_status).toBe('in_arbeit');

    await ws.post('/api/entries', { locomotiveId: loco, kind: 'werkstatt_quittung', locationId: loc, defectRef: defectId, defectStatus: 'behoben', remarks: 'Bremsklotz getauscht' });
    open = await lf.get(`/api/locomotives/${loco}/open-defects`);
    expect(open.json()).toEqual([]);

    // Werkstatt darf nur den Status ändern, nicht die Nummer
    expect((await ws.patch(`/api/locomotives/${loco}`, { number: 'X' })).statusCode).toBe(403);
    expect((await ws.patch(`/api/locomotives/${loco}`, { status: 'einsatzbereit' })).json().status).toBe('einsatzbereit');

    const detail = await lf.get(`/api/entries/${defectId}`);
    expect(detail.json().quittungen).toHaveLength(2);
  });

  it('Korrektur nur als Nachtrag des Verfassers', async () => {
    const orig = (await lf.post('/api/entries', { locomotiveId: loco, kind: 'abstellung', locationId: loc, remarks: 'Gleis 3' })).json().eintrag;
    const other = await lf2.post('/api/entries', { locomotiveId: loco, kind: 'abstellung', locationId: loc, correctsEntryId: orig.id, correctionReason: 'falsches Gleis' });
    expect(other.statusCode).toBe(400);
    const noReason = await lf.post('/api/entries', { locomotiveId: loco, kind: 'abstellung', locationId: loc, correctsEntryId: orig.id });
    expect(noReason.statusCode).toBe(400);
    const fix = await lf.post('/api/entries', { locomotiveId: loco, kind: 'abstellung', locationId: loc, remarks: 'Gleis 4', correctsEntryId: orig.id, correctionReason: 'Gleis verwechselt' });
    expect(fix.statusCode).toBe(201);
    const d = await lf.get(`/api/entries/${orig.id}`);
    expect(d.json().eintrag.remarks).toBe('Gleis 3'); // Original bleibt unverändert
    expect(d.json().nachtraege[0].remarks).toBe('Gleis 4');
  });

  it('Disposition liest, darf aber nichts eintragen', async () => {
    const disp = await login(ctx, await createUser(ctx, 'D001', 'disposition'));
    expect((await disp.post('/api/entries', { locomotiveId: loco, kind: 'abstellung', locationId: loc })).statusCode).toBe(403);
    const list = await disp.get(`/api/entries?locomotiveId=${loco}&kind=werkstatt_quittung`);
    expect(list.json().eintraege).toHaveLength(2);
    const page = await disp.get(`/api/entries?limit=2`);
    expect(page.json().eintraege).toHaveLength(2);
    const next = await disp.get(`/api/entries?limit=2&before=${page.json().weiterVor}`);
    expect(next.json().eintraege[0].seq).toBeLessThan(page.json().eintraege[1].seq);
  });
});

describe('Unveränderlichkeit und Prüfsummen', () => {
  it('Einträge und Protokoll lassen sich nicht ändern oder löschen', async () => {
    await expect(ctx.db.query(`UPDATE logbook_entries SET remarks = 'manipuliert'`)).rejects.toThrow(/append-only/);
    await expect(ctx.db.query('DELETE FROM logbook_entries')).rejects.toThrow(/append-only/);
    await expect(ctx.db.query('TRUNCATE logbook_entries CASCADE')).rejects.toThrow(/append-only/);
    await expect(ctx.db.query(`UPDATE audit_log SET action = 'x'`)).rejects.toThrow(/append-only/);
    await expect(ctx.db.query('DELETE FROM audit_log')).rejects.toThrow(/append-only/);
  });

  it('Integritätsprüfung erkennt Manipulation durch einen Datenbank-Admin', async () => {
    const ok = await admin.get('/api/integrity');
    expect(ok.json().logbook_entries.ok).toBe(true);
    expect(ok.json().audit_log.ok).toBe(true);
    expect(ok.json().logbook_entries.letzterStand.seq).toBeGreaterThan(5);

    // Jemand mit vollen DB-Rechten schaltet den Schutz ab und ändert einen Eintrag
    await ctx.db.query('ALTER TABLE logbook_entries DISABLE TRIGGER logbook_append_only');
    await ctx.db.query(`UPDATE logbook_entries SET remarks = 'manipuliert' WHERE seq = 1`);
    await ctx.db.query('ALTER TABLE logbook_entries ENABLE TRIGGER logbook_append_only');

    const bad = await admin.get('/api/integrity');
    expect(bad.json().logbook_entries.ok).toBe(false);
    expect(bad.json().logbook_entries.probleme).toEqual([{ seq: 1, problem: 'Prüfsumme stimmt nicht' }]);
  });
});
