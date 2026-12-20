// Demo-Version: simuliert den Server im Browser, damit die App ohne Backend ausprobiert werden kann.
// Alle Daten sind Beispieldaten und bleiben nur in diesem Browser. Für echte Nutzung gilt das Backend in src/.

const KEY = 'lokbuch.demo.db';
const uuid = () => crypto.randomUUID();
const now = () => new Date().toISOString();
const ago = (h) => new Date(Date.now() - h * 3600_000).toISOString();

function seed() {
  const loc = (name, kind) => ({ id: uuid(), name, kind, active: true });
  const locations = [loc('Hamburg-Harburg', 'bahnhof'), loc('Maschen Rbf, Gruppe B', 'abstellgruppe'), loc('Bremen Hbf', 'bahnhof'), loc('Werkstatt Seelze', 'werkstatt')];
  const [harburg, maschen, bremen, seelze] = locations;
  const base = [
    { key: 'zugbeeinflussung', label: 'PZB/LZB/ETCS geprüft' },
    { key: 'sifa', label: 'Sifa geprüft' },
    { key: 'bremsprobe', label: 'Bremsprobe durchgeführt' },
    { key: 'sichtpruefung', label: 'Sichtprüfung außen' },
  ];
  const classes = [
    { id: uuid(), code: 'BR 185', name: 'Traxx AC', counters: ['km', 'energie_kwh'], checklist: base },
    { id: uuid(), code: 'BR 261', name: 'Gravita (Diesel)', counters: ['km', 'betriebsstunden', 'kraftstoff_l'], checklist: [...base, { key: 'oelstand', label: 'Ölstand geprüft' }] },
  ];
  const lok = (number, cls, home) => ({ id: uuid(), number, class_id: cls.id, home_location_id: home.id, status: 'einsatzbereit', active: true });
  const locomotives = [
    lok('185 001-1', classes[0], harburg), lok('185 002-9', classes[0], harburg), lok('185 003-7', classes[0], harburg),
    lok('185 004-5', classes[0], harburg), lok('261 101-6', classes[1], seelze), lok('261 102-4', classes[1], seelze),
  ];
  const user = (no, name, role, location) => ({
    id: uuid(), personnel_no: no, name, email: null, role, location_id: location.id, status: 'aktiv', totp_enabled: true,
    locked_until: null, last_login_at: ago(30), password_changed_at: ago(24 * 20), created_at: ago(24 * 30), updated_at: ago(24 * 30), deactivated_at: null,
  });
  const users = [
    user('L001', 'Lars Lokführer', 'lokfuehrer', harburg), user('L002', 'Lena Lokführerin', 'lokfuehrer', harburg),
    user('W001', 'Walter Werkstatt', 'werkstatt', seelze), user('D001', 'Dora Disposition', 'disposition', harburg),
    user('A001', 'Anna Admin', 'admin', harburg),
  ];
  const db = { locations, classes, locomotives, users, entries: [], audit: [], seq: 0, aseq: 0 };
  // Etwas Verlauf der letzten Tage
  const [lars, lena, walter] = users;
  const add = (e, h) => db.entries.push({ ...entryDefaults(db), ...e, recorded_at: ago(h), reported_at: ago(h) });
  add({ locomotive_id: locomotives[0].id, kind: 'uebernahme', location_id: harburg.id, counters: { km: 1234100, energie_kwh: 45600 }, checklist: base.map((c) => ({ ...c, ok: true, note: null })), ...author(lena) }, 52);
  add({ locomotive_id: locomotives[0].id, kind: 'uebergabe', location_id: bremen.id, counters: { km: 1234480, energie_kwh: 46210 }, remarks: 'Läuft einwandfrei.', ...author(lena) }, 44);
  add({ locomotive_id: locomotives[1].id, kind: 'uebernahme', location_id: harburg.id, counters: { km: 987650, energie_kwh: 33100 }, checklist: base.map((c) => ({ ...c, ok: c.key !== 'sichtpruefung', note: c.key === 'sichtpruefung' ? 'Scheibenwischer rechts verbogen' : null })), ...author(lars) }, 28);
  add({ locomotive_id: locomotives[1].id, kind: 'maengelmeldung', location_id: harburg.id, defect: { category: 'fuehrerstand', urgency: 'normal', description: 'Scheibenwischer rechts verbogen, wischt nicht sauber.' }, ...author(lars) }, 27.9);
  add({ locomotive_id: locomotives[1].id, kind: 'abstellung', location_id: maschen.id, remarks: 'Gleis 7, abgeschlossen.', ...author(lars) }, 20);
  add({ locomotive_id: locomotives[4].id, kind: 'maengelmeldung', location_id: seelze.id, defect: { category: 'antrieb', urgency: 'dringend', description: 'Ölverlust am Motor, kleine Lache unter der Lok.' }, ...author(walter) }, 6);
  add({ locomotive_id: locomotives[4].id, kind: 'werkstatt_quittung', location_id: seelze.id, defect_ref: db.entries.at(-1).id, defect_status: 'in_arbeit', remarks: 'Dichtung bestellt.', ...author(walter) }, 5);
  for (const e of db.entries) e.seq = ++db.seq;
  return db;
}

function entryDefaults(db) {
  return {
    id: uuid(), seq: 0, gps: null, counters: {}, checklist: [], defect: null, defect_ref: null, defect_status: null,
    remarks: null, corrects_entry_id: null, correction_reason: null, client_entry_id: null, hash: '',
  };
}
const author = (u) => ({ author_id: u.id, author_name: u.name, author_personnel_no: u.personnel_no });

let db;
function load() {
  try { db = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { db = null; }
  if (!db) { db = seed(); save(); }
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(db)); } catch { /* ohne Speicher läuft die Demo nur bis zum Neuladen */ }
}
load();

let session = null; // { userId, mfaOk }
try { session = JSON.parse(sessionStorage.getItem('lokbuch.demo.sitzung') || 'null'); } catch { /* */ }
function setSession(s) {
  session = s;
  try { s ? sessionStorage.setItem('lokbuch.demo.sitzung', JSON.stringify(s)) : sessionStorage.removeItem('lokbuch.demo.sitzung'); } catch { /* */ }
}

// ---- Hilfen ------------------------------------------------------------------

class Http extends Error {
  constructor(status, meldung, details, fehler = 'ungueltig') { super(meldung); this.status = status; this.body = { fehler, meldung, details }; }
}
const me = () => {
  if (!session?.mfaOk) throw new Http(401, 'Bitte anmelden.', undefined, 'nicht_angemeldet');
  const u = db.users.find((x) => x.id === session.userId);
  if (!u || u.status !== 'aktiv') throw new Http(401, 'Bitte anmelden.', undefined, 'nicht_angemeldet');
  return u;
};
const role = (...roles) => { const u = me(); if (!roles.includes(u.role)) throw new Http(403, 'Keine Berechtigung.', undefined, 'keine_berechtigung'); return u; };
function audit(action, objectType, objectId, before = null, after = null, actor = null) {
  const u = actor ?? (session?.mfaOk ? db.users.find((x) => x.id === session.userId) : null);
  db.audit.push({ seq: ++db.aseq, id: uuid(), recorded_at: now(), actor_id: u?.id ?? null, actor_name: u?.name ?? null, action, object_type: objectType, object_id: objectId, ip: '192.0.2.10', user_agent: navigator.userAgent, before, after });
}
const placeholderQr = (text) => `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect width="120" height="120" fill="#fff"/><rect x="10" y="10" width="30" height="30" fill="#111"/><rect x="80" y="10" width="30" height="30" fill="#111"/><rect x="10" y="80" width="30" height="30" fill="#111"/><text x="60" y="66" font-size="11" text-anchor="middle" font-family="sans-serif">${text}</text></svg>`)}`;

const MAY = { lokfuehrer: ['uebernahme', 'uebergabe', 'abstellung', 'maengelmeldung'], werkstatt: ['abstellung', 'maengelmeldung', 'werkstatt_quittung'], disposition: [], admin: [] };

function withNames(e) {
  const l = db.locomotives.find((x) => x.id === e.locomotive_id);
  const loc = db.locations.find((x) => x.id === e.location_id);
  return { ...e, locomotive_number: l?.number, location_name: loc?.name };
}
const defectStatus = (id) => [...db.entries].reverse().find((q) => q.defect_ref === id)?.defect_status ?? 'offen';
const openDefects = (lokId) => db.entries
  .filter((e) => e.kind === 'maengelmeldung' && (!lokId || e.locomotive_id === lokId) && defectStatus(e.id) !== 'behoben')
  .map((e) => ({ ...withNames(e), aktueller_status: defectStatus(e.id) }));

const publicUser = (u) => u;

// ---- Endpunkte ---------------------------------------------------------------

const routes = [];
const on = (method, pattern, fn) => routes.push([method, new RegExp(`^${pattern.replace(/:id/g, '([0-9a-f-]{36})')}$`), fn]);

on('GET', '/api/auth/me', () => { const u = me(); return { id: u.id, personnel_no: u.personnel_no, name: u.name, email: u.email, role: u.role, location_id: u.location_id, last_login_at: u.last_login_at }; });
on('POST', '/api/auth/login', (b) => {
  const u = db.users.find((x) => [x.personnel_no, x.email].filter(Boolean).some((v) => v.toLowerCase() === String(b.login).trim().toLowerCase()));
  if (!u || u.status !== 'aktiv' || !b.password) throw new Http(401, 'Anmeldung fehlgeschlagen. Bitte Personalnummer und Passwort prüfen.');
  setSession({ userId: u.id, mfaOk: false });
  return { schritt: u.totp_enabled ? 'code_eingeben' : 'authenticator_einrichten' };
});
on('POST', '/api/auth/totp/setup', () => {
  if (!session || session.mfaOk) throw new Http(401, 'Bitte zuerst mit Passwort anmelden.');
  return { otpauthUrl: 'otpauth://totp/demo', secret: 'DEMODEMODEMODEMO', secretGrouped: 'DEMO DEMO DEMO DEMO', qr: placeholderQr('Demo') };
});
on('POST', '/api/auth/totp/verify', (b) => {
  if (!session || session.mfaOk) throw new Http(401, 'Bitte zuerst mit Passwort anmelden.');
  if (!/^\d{6}$/.test(String(b.code))) throw new Http(401, 'Der Code stimmt nicht. In der Demo funktionieren beliebige 6 Ziffern.');
  const u = db.users.find((x) => x.id === session.userId);
  u.totp_enabled = true; u.last_login_at = now();
  setSession({ userId: u.id, mfaOk: true });
  audit('login.erfolg', 'nutzer', u.id, null, null, u);
  save();
  return { angemeldet: true };
});
on('POST', '/api/auth/logout', () => { if (session?.mfaOk) audit('logout', 'nutzer', session.userId); setSession(null); save(); return { abgemeldet: true }; });
on('POST', '/api/auth/password', (b) => { me(); if (String(b.next).length < 12) throw new Http(400, 'Das Passwort muss mindestens 12 Zeichen lang sein.'); return { geaendert: true }; });

on('GET', '/api/overview', () => {
  me();
  return db.locomotives.filter((l) => l.active).sort((a, b) => a.number.localeCompare(b.number)).map((l) => {
    const c = db.classes.find((x) => x.id === l.class_id);
    const mine = db.entries.filter((e) => e.locomotive_id === l.id);
    const last = [...mine].reverse().find((e) => ['uebernahme', 'uebergabe', 'abstellung'].includes(e.kind));
    const lc = [...mine].reverse().find((e) => Object.keys(e.counters || {}).length);
    return {
      id: l.id, number: l.number, status: l.status, active: l.active, home_location_id: l.home_location_id,
      class_id: c.id, class_code: c.code, class_name: c.name, class_counters: c.counters, class_checklist: c.checklist,
      open_defects: openDefects(l.id).length, last_kind: last?.kind ?? null, last_at: last?.recorded_at ?? null,
      last_author: last?.author_name ?? null, last_author_id: last?.author_id ?? null, last_location_id: last?.location_id ?? null,
      last_location: db.locations.find((x) => x.id === last?.location_id)?.name ?? null, last_counters: lc?.counters ?? null,
    };
  });
});
on('GET', '/api/open-defects', () => { me(); const r = { sperrend: 0, dringend: 1, normal: 2 }; return openDefects().sort((a, b) => r[a.defect.urgency] - r[b.defect.urgency] || a.seq - b.seq); });
on('GET', '/api/locomotives/:id/open-defects', (_b, _q, id) => { me(); return openDefects(id).reverse(); });

on('GET', '/api/entries', (_b, q) => {
  me();
  let list = [...db.entries].reverse();
  if (q.get('locomotiveId')) list = list.filter((e) => e.locomotive_id === q.get('locomotiveId'));
  if (q.get('authorId')) list = list.filter((e) => e.author_id === q.get('authorId'));
  if (q.get('kind')) list = list.filter((e) => e.kind === q.get('kind'));
  if (q.get('before')) list = list.filter((e) => e.seq < Number(q.get('before')));
  const limit = Number(q.get('limit') || 50);
  const page = list.slice(0, limit).map(withNames);
  return { eintraege: page, weiterVor: page.length === limit ? page.at(-1).seq : null };
});
on('GET', '/api/entries/:id', (_b, _q, id) => {
  me();
  const e = db.entries.find((x) => x.id === id);
  if (!e) throw new Http(404, 'Eintrag nicht gefunden.');
  return { eintrag: withNames(e), nachtraege: db.entries.filter((x) => x.corrects_entry_id === id).map(withNames), quittungen: db.entries.filter((x) => x.defect_ref === id).map(withNames) };
});
on('POST', '/api/entries', (b) => {
  const u = me();
  if (!MAY[u.role].includes(b.kind)) throw new Http(403, 'Diese Eintragsart ist für deine Rolle nicht freigegeben.');
  if (b.clientEntryId) {
    const ex = db.entries.find((e) => e.client_entry_id === b.clientEntryId);
    if (ex) return { eintrag: withNames(ex), hinweise: [], bereitsGespeichert: true };
  }
  const lok = db.locomotives.find((l) => l.id === b.locomotiveId);
  const cls = db.classes.find((c) => c.id === lok?.class_id);
  const problems = [];
  if (!lok) problems.push('Lok nicht gefunden.');
  if (!db.locations.some((l) => l.id === b.locationId)) problems.push('Standort nicht gefunden.');
  if (lok && ['uebernahme', 'uebergabe'].includes(b.kind)) for (const k of cls.counters) if (!(k in (b.counters || {}))) problems.push(`Zählerstand „${k}“ fehlt.`);
  if (lok && b.kind === 'uebernahme') for (const t of cls.checklist) if (!(b.checklist || []).some((c) => c.key === t.key)) problems.push(`Prüfung: „${t.label}“ fehlt.`);
  if (b.kind === 'maengelmeldung' && !b.defect) problems.push('Bei einer Mängelmeldung fehlt die Beschreibung des Mangels.');
  if (b.correctsEntryId) {
    const o = db.entries.find((e) => e.id === b.correctsEntryId);
    if (!o || o.author_id !== u.id) problems.push('Nur der Verfasser kann einen Nachtrag zu seinem Eintrag schreiben.');
  }
  if (problems.length) throw new Http(400, problems.join(' '), problems);
  const hinweise = [];
  const checklist = (cls?.checklist || []).filter((t) => (b.checklist || []).some((c) => c.key === t.key))
    .map((t) => { const c = b.checklist.find((x) => x.key === t.key); return { key: t.key, label: t.label, ok: c.ok, note: c.note ?? null }; });
  if (checklist.some((c) => !c.ok)) hinweise.push('Mindestens ein Prüfpunkt ist nicht in Ordnung. Bitte als Mangel melden, falls noch nicht geschehen.');
  const lastC = [...db.entries].reverse().find((e) => e.locomotive_id === lok.id && Object.keys(e.counters || {}).length)?.counters;
  for (const [k, v] of Object.entries(b.counters || {})) if (lastC && typeof lastC[k] === 'number' && v < lastC[k]) hinweise.push(`Zählerstand „${k}“ (${v}) ist niedriger als zuletzt erfasst (${lastC[k]}).`);
  const e = {
    ...entryDefaults(db), seq: ++db.seq, locomotive_id: lok.id, kind: b.kind, location_id: b.locationId, recorded_at: now(),
    reported_at: b.reportedAt ?? null, counters: b.counters || {}, checklist, defect: b.defect ?? null, defect_ref: b.defectRef ?? null,
    defect_status: b.defectStatus ?? null, remarks: b.remarks ?? null, corrects_entry_id: b.correctsEntryId ?? null,
    correction_reason: b.correctionReason ?? null, client_entry_id: b.clientEntryId ?? null, ...author(u),
  };
  db.entries.push(e);
  if (b.kind === 'maengelmeldung' && b.defect?.urgency === 'sperrend' && lok.status !== 'gesperrt') {
    lok.status = 'gesperrt';
    hinweise.push(`Lok ${lok.number} wurde wegen eines sperrenden Mangels gesperrt.`);
    audit('lok.gesperrt_durch_mangel', 'lok', lok.id);
  }
  if (b.kind === 'uebernahme' && lok.status !== 'einsatzbereit') hinweise.push(`Achtung: Lok ${lok.number} hat den Status „${lok.status}“.`);
  audit('eintrag.erstellt', 'eintrag', e.id, null, { kind: e.kind, lok: lok.number });
  save();
  return { eintrag: withNames(e), hinweise, bereitsGespeichert: false };
});

// Stammdaten
const tables = { locations: 'locations', 'loco-classes': 'classes', locomotives: 'locomotives' };
const fieldMap = { classId: 'class_id', homeLocationId: 'home_location_id' };
const objType = { locations: 'standort', 'loco-classes': 'baureihe', locomotives: 'lok' };
on('GET', '/api/locomotives/qr-codes', () => { role('admin'); return db.locomotives.filter((l) => l.active).map((l) => ({ id: l.id, number: l.number, class_code: db.classes.find((c) => c.id === l.class_id).code, qr: placeholderQr(l.number) })); });
for (const [path, key] of Object.entries(tables)) {
  on('GET', `/api/${path}`, () => { me(); return db[key]; });
  on('GET', `/api/${path}/:id`, (_b, _q, id) => { me(); const r = db[key].find((x) => x.id === id); if (!r) throw new Http(404, 'Nicht gefunden.'); return r; });
  on('POST', `/api/${path}`, (b) => {
    role('admin');
    const r = { id: uuid(), active: true, ...(key === 'locomotives' ? { status: 'einsatzbereit' } : {}) };
    for (const [k, v] of Object.entries(b)) r[fieldMap[k] ?? k] = v;
    db[key].push(r); audit(`${objType[path]}.angelegt`, objType[path], r.id, null, r); save();
    return r;
  });
  on('PATCH', `/api/${path}/:id`, (b, _q, id) => {
    const u = me();
    const onlyStatus = key === 'locomotives' && Object.keys(b).every((k) => k === 'status');
    if (u.role !== 'admin' && !(onlyStatus && u.role === 'werkstatt')) throw new Http(403, 'Keine Berechtigung.');
    const r = db[key].find((x) => x.id === id);
    const before = { ...r };
    for (const [k, v] of Object.entries(b)) r[fieldMap[k] ?? k] = v;
    audit(`${objType[path]}.geaendert`, objType[path], id, before, r); save();
    return r;
  });
}

// Nutzer
const findUser = (id) => { const u = db.users.find((x) => x.id === id); if (!u) throw new Http(404, 'Nutzer nicht gefunden.'); return u; };
const link = () => ({ link: `https://lokbuch.example.de/passwort-setzen#demo-${uuid().slice(0, 8)}`, gueltigStunden: 72 });
on('GET', '/api/users', (_b, q) => {
  role('admin');
  let list = [...db.users];
  const t = (q.get('q') || '').toLowerCase();
  if (t) list = list.filter((u) => [u.name, u.personnel_no, u.email].some((v) => v && v.toLowerCase().includes(t)));
  if (q.get('role')) list = list.filter((u) => u.role === q.get('role'));
  if (q.get('status')) list = list.filter((u) => u.status === q.get('status'));
  list.sort((a, b) => a.name.localeCompare(b.name));
  return { gesamt: list.length, nutzer: list.map(publicUser) };
});
on('GET', '/api/users/:id', (_b, _q, id) => { role('admin'); return findUser(id); });
on('POST', '/api/users', (b) => {
  role('admin');
  if (db.users.some((u) => u.personnel_no.toLowerCase() === String(b.personnelNo).toLowerCase())) throw new Http(409, 'Personalnummer oder E-Mail ist bereits vergeben.');
  const u = { id: uuid(), personnel_no: b.personnelNo, name: b.name, email: b.email ?? null, role: b.role, location_id: b.locationId ?? null, status: 'eingeladen', totp_enabled: false, locked_until: null, last_login_at: null, password_changed_at: null, created_at: now(), updated_at: now(), deactivated_at: null };
  db.users.push(u); audit('nutzer.angelegt', 'nutzer', u.id, null, u); save();
  return { nutzer: u, einladung: link() };
});
on('PATCH', '/api/users/:id', (b, _q, id) => {
  const a = role('admin'); const u = findUser(id); const before = { ...u };
  if (b.role && b.role !== 'admin' && u.role === 'admin' && id === a.id) throw new Http(409, 'Die eigene Admin-Rolle kann nicht entzogen werden.');
  Object.assign(u, { personnel_no: b.personnelNo ?? u.personnel_no, name: b.name ?? u.name, email: 'email' in b ? b.email : u.email, role: b.role ?? u.role, location_id: 'locationId' in b ? b.locationId : u.location_id, updated_at: now() });
  audit('nutzer.geaendert', 'nutzer', id, before, u); save(); return u;
});
on('POST', '/api/users/:id/deactivate', (_b, _q, id) => { const a = role('admin'); if (id === a.id) throw new Http(409, 'Das eigene Konto kann nicht deaktiviert werden.'); const u = findUser(id); u.status = 'deaktiviert'; u.deactivated_at = now(); audit('nutzer.deaktiviert', 'nutzer', id); save(); return u; });
on('POST', '/api/users/:id/reactivate', (_b, _q, id) => { role('admin'); const u = findUser(id); u.status = u.totp_enabled ? 'aktiv' : 'eingeladen'; u.deactivated_at = null; audit('nutzer.reaktiviert', 'nutzer', id); save(); return u; });
on('POST', '/api/users/:id/password-reset', (_b, _q, id) => { role('admin'); findUser(id); audit('nutzer.passwort_reset_ausgeloest', 'nutzer', id); save(); return { resetLink: link() }; });
on('POST', '/api/users/:id/totp-reset', (_b, _q, id) => { role('admin'); const u = findUser(id); u.totp_enabled = false; audit('nutzer.authenticator_zurueckgesetzt', 'nutzer', id); save(); return u; });
on('POST', '/api/users/:id/unlock', (_b, _q, id) => { role('admin'); const u = findUser(id); u.locked_until = null; audit('nutzer.entsperrt', 'nutzer', id); save(); return u; });

on('GET', '/api/audit', (_b, q) => {
  role('admin');
  let list = [...db.audit].reverse();
  if (q.get('objectType')) list = list.filter((a) => a.object_type === q.get('objectType'));
  if (q.get('objectId')) list = list.filter((a) => a.object_id === q.get('objectId'));
  return { eintraege: list.slice(0, Number(q.get('limit') || 100)), weiterVor: null };
});
on('GET', '/api/integrity', () => {
  role('admin');
  return { logbook_entries: { ok: true, probleme: [], letzterStand: { seq: db.seq } }, audit_log: { ok: true, probleme: [], letzterStand: { seq: db.aseq } } };
});

// ---- fetch abfangen -------------------------------------------------------------

const realFetch = window.fetch.bind(window);
window.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url, location.href);
  if (!url.pathname.startsWith('/api/')) return realFetch(input, init);
  await new Promise((r) => setTimeout(r, 120)); // wie ein echter Server: kurze Antwortzeit
  const method = (init.method || 'GET').toUpperCase();
  const body = init.body ? JSON.parse(init.body) : {};
  for (const [m, re, fn] of routes) {
    const match = m === method && url.pathname.match(re);
    if (!match) continue;
    try {
      const result = fn(body, url.searchParams, match[1]);
      return new Response(JSON.stringify(result), { status: method === 'POST' && /\/api\/(users|entries|locations|loco-classes|locomotives)$/.test(url.pathname) ? 201 : 200, headers: { 'content-type': 'application/json' } });
    } catch (err) {
      if (err instanceof Http) return new Response(JSON.stringify(err.body), { status: err.status, headers: { 'content-type': 'application/json' } });
      console.error(err);
      return new Response(JSON.stringify({ fehler: 'intern', meldung: 'Interner Fehler.' }), { status: 500 });
    }
  }
  return new Response(JSON.stringify({ fehler: 'nicht_gefunden', meldung: 'Nicht gefunden.' }), { status: 404 });
};

// In der Demo-Umgebung sind Rückfragen-Dialoge des Browsers gesperrt: immer bestätigen.
window.confirm = () => true;

// ---- Demo-Leiste: Rolle wählen, Demo zurücksetzen ---------------------------------

export function demoLogin(personnelNo) {
  const u = db.users.find((x) => x.personnel_no === personnelNo);
  setSession({ userId: u.id, mfaOk: true });
  u.last_login_at = now();
  audit('login.erfolg', 'nutzer', u.id, null, null, u);
  save();
}

export function demoReset() {
  db = seed();
  save();
  setSession(null);
}
