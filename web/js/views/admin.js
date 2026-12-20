// Verwaltung: Nutzer, Loks, Baureihen, Standorte, Protokoll. Nur für Admins.
import { ApiError, get, patch, post } from '../api.js';
import { COUNTER_LABEL, ROLE_LABEL, STATUS_LABEL, actionLabel, add, formatDate, h, mount } from '../dom.js';
import { loadLocations, state } from '../store.js';
import { actionButton, badge, choice, errorBox, field, go, loading, page } from '../ui.js';
import { icon } from '../icons.js';

const TABS = [
  ['nutzer', 'Nutzer'],
  ['loks', 'Loks'],
  ['baureihen', 'Baureihen'],
  ['standorte', 'Standorte'],
  ['protokoll', 'Protokoll'],
];

function adminPage(tab, title) {
  return page({ title, back: '#/start', wide: true },
    h('nav.reiter', { 'aria-label': 'Verwaltung' },
      TABS.map(([k, label]) => h('a', { href: `#/verwaltung/${k}`, 'aria-current': k === tab ? 'page' : undefined }, label))),
  );
}

const STATUS_USER = { eingeladen: 'Eingeladen', aktiv: 'Aktiv', deaktiviert: 'Deaktiviert' };

/** Link mit Kopier-Knopf (Einladung / Passwort-Reset). */
function linkBox(title, link, hours) {
  const input = h('input', { readonly: true, value: link, 'aria-label': 'Link' });
  const copy = h('button.knopf.inline', { type: 'button' }, 'Kopieren');
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(link);
      copy.textContent = 'Kopiert';
    } catch {
      input.select();
      copy.textContent = 'Markiert, bitte kopieren';
    }
  });
  return h('div.meldung.ok',
    h('div', title),
    h('p', `Gib diesen Link persönlich weiter (z. B. per Diensthandy). Er ist ${hours} Stunden gültig und nur einmal verwendbar.`),
    h('div.link-kopieren', input, copy),
  );
}

// ---- Nutzer -----------------------------------------------------------------

export async function usersView() {
  const main = adminPage('nutzer', 'Nutzer');
  const q = h('input', { type: 'search', placeholder: 'Name, Personalnummer oder E-Mail', 'aria-label': 'Nutzer suchen' });
  const role = h('select', { 'aria-label': 'Rolle' }, h('option', { value: '' }, 'Alle Rollen'), Object.entries(ROLE_LABEL).map(([v, l]) => h('option', { value: v }, l)));
  const status = h('select', { 'aria-label': 'Status' }, h('option', { value: '' }, 'Alle (ohne Deaktivierte)'), Object.entries(STATUS_USER).map(([v, l]) => h('option', { value: v }, l)));
  const out = h('div', loading());
  let timer;
  const load = async () => {
    const params = new URLSearchParams({ limit: '200' });
    if (q.value.trim()) params.set('q', q.value.trim());
    if (role.value) params.set('role', role.value);
    if (status.value) params.set('status', status.value);
    try {
      const r = await get(`/api/users?${params}`);
      const list = status.value ? r.nutzer : r.nutzer.filter((u) => u.status !== 'deaktiviert');
      mount(out,
        h('p.leise', `${list.length} Nutzer`),
        h('table.tabelle',
          h('thead', h('tr', h('th', 'Name'), h('th', 'Personalnr.'), h('th', 'Rolle'), h('th', 'Status'), h('th', 'Letzte Anmeldung'))),
          h('tbody', list.map((u) => h('tr.klickbar', { onclick: () => go(`#/verwaltung/nutzer/${u.id}`) },
            h('td', h('a', { href: `#/verwaltung/nutzer/${u.id}` }, u.name)),
            h('td', u.personnel_no),
            h('td', ROLE_LABEL[u.role]),
            h('td', badge(u.status, STATUS_USER[u.status]), u.locked_until && new Date(u.locked_until) > new Date() ? [' ', badge('gesperrt', 'Gesperrt')] : null),
            h('td', u.last_login_at ? formatDate(u.last_login_at) : '–'),
          ))),
        ),
      );
    } catch (e) {
      mount(out, errorBox(e));
    }
  };
  q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 250); });
  role.addEventListener('change', load);
  status.addEventListener('change', load);
  add(main, 
    h('h1', 'Nutzer'),
    h('a.knopf.inline', { href: '#/verwaltung/nutzer/neu' }, icon('plus', { size: 20 }), 'Neuer Nutzer'),
    h('div.filter', q, role, status),
    out,
  );
  load();
}

function userForm(user, locations) {
  const personnelNo = h('input', { value: user?.personnel_no ?? '', autocomplete: 'off' });
  const name = h('input', { value: user?.name ?? '', autocomplete: 'off' });
  const email = h('input', { type: 'email', value: user?.email ?? '', autocomplete: 'off' });
  const role = choice(Object.entries(ROLE_LABEL).map(([value, label]) => ({ value, label })), { value: user?.role ?? 'lokfuehrer', cols: 2, name: 'Rolle' });
  const loc = h('select', h('option', { value: '' }, 'kein fester Standort'), locations.map((l) => h('option', { value: l.id }, l.name)));
  loc.value = user?.location_id ?? '';
  const fields = h('div',
    field('Name', name),
    field('Personalnummer', personnelNo, 'Damit meldet sich die Person an.'),
    field('E-Mail', email, 'optional'),
    h('div.label', 'Rolle'), role,
    field('Standort', loc, 'Wird bei Einträgen vorgeschlagen.'),
  );
  const read = () => {
    const body = {
      personnelNo: personnelNo.value.trim(), name: name.value.trim(), email: email.value.trim() || null,
      role: role.getValue(), locationId: loc.value || null,
    };
    const problems = [];
    if (!body.name) problems.push('Bitte den Namen eintragen.');
    if (!body.personnelNo) problems.push('Bitte die Personalnummer eintragen.');
    if (problems.length) throw new ApiError(400, { meldung: problems[0], details: problems });
    return body;
  };
  return { fields, read };
}

export async function userNewView() {
  const main = adminPage('nutzer', 'Neuer Nutzer');
  const locations = await loadLocations().catch(() => []);
  const err = h('div');
  const form = userForm(null, locations);
  const save = actionButton('Nutzer anlegen', async () => {
    const r = await post('/api/users', form.read());
    mount(main,
      h('h1', `${r.nutzer.name} angelegt`),
      linkBox('Einladungslink:', r.einladung.link, r.einladung.gueltigStunden),
      h('p', 'Mit dem Link legt die Person ihr Passwort fest. Bei der ersten Anmeldung richtet sie die Authenticator-App ein.'),
      h('div.knoepfe.zwei',
        h('a.knopf.zweit', { href: '#/verwaltung/nutzer' }, 'Zur Nutzerliste'),
        h('a.knopf', { href: '#/verwaltung/nutzer/neu', onclick: () => setTimeout(userNewView, 0) }, 'Weiteren Nutzer anlegen'),
      ),
    );
  }, { errorSlot: err });
  add(main, h('h1', 'Neuer Nutzer'), form.fields, err, h('div.knoepfe', save));
}

export async function userDetailView(id) {
  const main = adminPage('nutzer', 'Nutzer');
  add(main, loading());
  let user, locations, audit;
  try {
    [user, locations, audit] = await Promise.all([
      get(`/api/users/${id}`), loadLocations(), get(`/api/audit?objectType=nutzer&objectId=${id}&limit=20`),
    ]);
  } catch (e) {
    main.lastChild.replaceWith(errorBox(e));
    return;
  }
  const err = h('div');
  const result = h('div');
  const form = userForm(user, locations);
  const isSelf = user.id === state.me.id;
  const locked = user.locked_until && new Date(user.locked_until) > new Date();

  const act = (label, fn, opts = {}) => actionButton(label, async () => {
    if (opts.confirm && !window.confirm(opts.confirm)) return;
    await fn();
  }, { cls: opts.cls ?? 'zweit', errorSlot: err });

  const save = actionButton('Änderungen speichern', async () => {
    await patch(`/api/users/${id}`, form.read());
    mount(result, h('div.meldung.ok', 'Gespeichert.'));
  }, { errorSlot: err });

  const actions = [];
  if (user.status !== 'deaktiviert') {
    actions.push(act(user.status === 'eingeladen' ? 'Neuen Einladungslink erstellen' : 'Passwort zurücksetzen', async () => {
      const r = await post(`/api/users/${id}/password-reset`);
      mount(result, linkBox(user.status === 'eingeladen' ? 'Neuer Einladungslink:' : 'Link zum Passwort-Setzen:', r.resetLink.link, r.resetLink.gueltigStunden));
    }, { confirm: user.status === 'eingeladen' ? null : `Passwort von ${user.name} zurücksetzen? Die Person wird sofort abgemeldet und braucht den neuen Link.` }));
    if (user.totp_enabled) {
      actions.push(act('Authenticator zurücksetzen (neues Handy)', async () => {
        await post(`/api/users/${id}/totp-reset`);
        mount(result, h('div.meldung.ok', 'Zurückgesetzt. Bei der nächsten Anmeldung wird die App neu eingerichtet.'));
      }, { confirm: `Authenticator von ${user.name} zurücksetzen?` }));
    }
    if (locked) {
      actions.push(act('Sperre aufheben', async () => {
        await post(`/api/users/${id}/unlock`);
        mount(result, h('div.meldung.ok', 'Sperre aufgehoben.'));
      }));
    }
    if (!isSelf) {
      actions.push(act('Nutzer deaktivieren', async () => {
        await post(`/api/users/${id}/deactivate`);
        userDetailView(id);
      }, { cls: 'gefahr', confirm: `${user.name} deaktivieren? Die Person kann sich nicht mehr anmelden. Ihre Einträge bleiben erhalten.` }));
    }
  } else {
    actions.push(act('Wieder aktivieren', async () => {
      await post(`/api/users/${id}/reactivate`);
      userDetailView(id);
    }, { cls: '' }));
  }

  main.lastChild.remove();
  add(main, 
    h('h1', user.name),
    h('p', badge(user.status, STATUS_USER[user.status]), ' ', locked ? badge('gesperrt', 'Gesperrt nach Fehlversuchen') : null, ' ',
      h('span.leise', user.totp_enabled ? 'Authenticator eingerichtet' : 'Authenticator noch nicht eingerichtet')),
    h('p.leise.klein', `Letzte Anmeldung: ${user.last_login_at ? formatDate(user.last_login_at) : 'noch nie'} · Angelegt: ${formatDate(user.created_at)}`),
    result,
    err,
    user.status !== 'deaktiviert' ? [form.fields, h('div.knoepfe', save)] : null,
    h('h2', 'Aktionen'),
    h('div.knoepfe', actions),
    h('h2', 'Verlauf'),
    h('table.tabelle', h('tbody', audit.eintraege.map((a) => h('tr', h('td', formatDate(a.recorded_at)), h('td', actionLabel(a.action)), h('td', a.actor_name ?? '–'))))),
  );
}

// ---- Stammdaten (Loks, Baureihen, Standorte) --------------------------------

function simpleTable(headers, rows) {
  return h('table.tabelle', h('thead', h('tr', headers.map((x) => h('th', x)))), h('tbody', rows));
}

export async function locationsView() {
  const main = adminPage('standorte', 'Standorte');
  const err = h('div');
  const name = h('input', { placeholder: 'z. B. Hamburg-Harburg' });
  const KIND = { bahnhof: 'Bahnhof', abstellgruppe: 'Abstellgruppe', werkstatt: 'Werkstatt' };
  const kind = h('select', Object.entries(KIND).map(([v, l]) => h('option', { value: v }, l)));
  const list = h('div', loading());
  const render = async () => {
    const rows = await loadLocations();
    mount(list, simpleTable(['Name', 'Art', 'Aktiv', ''], rows.map((l) => h('tr',
      h('td', l.name), h('td', KIND[l.kind]), h('td', l.active ? 'ja' : 'nein'),
      h('td', actionButton(l.active ? 'Ausblenden' : 'Einblenden', async () => { await patch(`/api/locations/${l.id}`, { active: !l.active }); await render(); }, { cls: 'zweit', errorSlot: err })),
    ))));
  };
  const addBtn = actionButton('Standort hinzufügen', async () => {
    if (!name.value.trim()) throw new Error('Bitte einen Namen eingeben.');
    await post('/api/locations', { name: name.value.trim(), kind: kind.value });
    name.value = '';
    await render();
  }, { errorSlot: err });
  add(main, h('h1', 'Standorte'), h('div.karte', field('Name', name), field('Art', kind), h('div.knoepfe', addBtn)), err, list);
  render().catch((e) => mount(list, errorBox(e)));
}

export async function classesView() {
  const main = adminPage('baureihen', 'Baureihen');
  const err = h('div');
  const list = h('div', loading());
  const render = async () => {
    const rows = await get('/api/loco-classes');
    mount(list, simpleTable(['Baureihe', 'Zähler', 'Prüfpunkte', ''], rows.map((c) => h('tr',
      h('td', h('strong', c.code), h('br'), c.name),
      h('td', c.counters.map((k) => COUNTER_LABEL[k]?.label ?? k).join(', ')),
      h('td', c.checklist.length ? h('ol', c.checklist.map((i) => h('li', i.label))) : '–'),
      h('td', h('a.knopf.zweit.inline', { href: `#/verwaltung/baureihen/${c.id}` }, 'Bearbeiten')),
    ))));
  };
  add(main, h('h1', 'Baureihen'), h('a.knopf.inline', { href: '#/verwaltung/baureihen/neu' }, icon('plus', { size: 20 }), 'Neue Baureihe'), err, list);
  render().catch((e) => mount(list, errorBox(e)));
}

/** Prüfpunkte als Liste von Textfeldern; Schlüssel werden aus dem Text erzeugt. */
function slug(text) {
  return text.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'punkt';
}

export async function classEditView(id) {
  const main = adminPage('baureihen', 'Baureihe');
  const cls = id === 'neu' ? null : await get(`/api/loco-classes/${id}`).catch(() => null);
  const err = h('div');
  const code = h('input', { value: cls?.code ?? '', placeholder: 'z. B. BR 185' });
  const name = h('input', { value: cls?.name ?? '', placeholder: 'z. B. Traxx AC' });
  const counters = Object.entries(COUNTER_LABEL).map(([k, m]) => {
    const cb = h('input', { type: 'checkbox', checked: cls ? cls.counters.includes(k) : k === 'km', id: `c-${k}` });
    return { k, cb, el: h('label.ankreuzen', { for: `c-${k}` }, cb, `${m.label} (${m.unit})`) };
  });
  const itemsBox = h('div');
  const items = [];
  const addItem = (item) => {
    const input = h('input', { value: item?.label ?? '', placeholder: 'z. B. PZB geprüft' });
    const row = h('div.einheit', input, h('button.knopf.zweit.inline', { type: 'button', 'aria-label': 'Prüfpunkt entfernen', onclick: () => { row.remove(); items.splice(items.indexOf(entry), 1); } }, icon('x', { size: 20 })));
    const entry = { input, key: item?.key };
    items.push(entry);
    itemsBox.append(row);
  };
  (cls?.checklist ?? [{ label: 'PZB/LZB/ETCS geprüft' }, { label: 'Sifa geprüft' }, { label: 'Bremsprobe durchgeführt' }, { label: 'Sichtprüfung außen' }]).forEach(addItem);

  const save = actionButton('Speichern', async () => {
    const used = new Set();
    const checklist = items.filter((i) => i.input.value.trim()).map((i) => {
      let key = i.key ?? slug(i.input.value);
      while (used.has(key)) key = `${key}_2`.slice(0, 40);
      used.add(key);
      return { key, label: i.input.value.trim() };
    });
    const body = { code: code.value.trim(), name: name.value.trim(), counters: counters.filter((c) => c.cb.checked).map((c) => c.k), checklist };
    if (!body.code || !body.name) throw new Error('Bitte Baureihe und Bezeichnung eintragen.');
    if (!body.counters.length) throw new Error('Bitte mindestens einen Zähler wählen.');
    if (cls) await patch(`/api/loco-classes/${cls.id}`, body);
    else await post('/api/loco-classes', body);
    go('#/verwaltung/baureihen');
  }, { errorSlot: err });

  add(main, 
    h('h1', cls ? `Baureihe ${cls.code}` : 'Neue Baureihe'),
    field('Baureihe', code), field('Bezeichnung', name),
    h('div.label', 'Zählerstände bei Übernahme und Übergabe'), counters.map((c) => c.el),
    h('div.label', 'Prüfpunkte vor Fahrtantritt', h('span.hilfe', 'Jeder Punkt muss bei der Übernahme einzeln bestätigt werden.')),
    itemsBox,
    h('button.knopf.zweit.inline', { type: 'button', onclick: () => addItem() }, icon('plus', { size: 20 }), 'Prüfpunkt'),
    err, h('div.knoepfe', save),
  );
}

export async function locosView() {
  const main = adminPage('loks', 'Loks');
  const err = h('div');
  const list = h('div', loading());
  let classes = [];
  let locations = [];
  const number = h('input', { placeholder: 'z. B. 185 001-1' });
  const cls = h('select');
  const home = h('select');
  const render = async () => {
    const [locos, c, l] = await Promise.all([get('/api/locomotives'), get('/api/loco-classes'), loadLocations()]);
    classes = c; locations = l;
    mount(cls, classes.map((x) => h('option', { value: x.id }, `${x.code} (${x.name})`)));
    mount(home, h('option', { value: '' }, '–'), locations.map((x) => h('option', { value: x.id }, x.name)));
    const byId = Object.fromEntries(classes.map((x) => [x.id, x.code]));
    const locById = Object.fromEntries(locations.map((x) => [x.id, x.name]));
    mount(list, simpleTable(['Nummer', 'Baureihe', 'Heimat', 'Status', ''], locos.map((l) => {
      const st = h('select', { 'aria-label': `Status Lok ${l.number}` }, Object.entries(STATUS_LABEL).map(([v, t]) => h('option', { value: v }, t)));
      st.value = l.status;
      st.addEventListener('change', async () => {
        try { await patch(`/api/locomotives/${l.id}`, { status: st.value }); } catch (e) { mount(err, errorBox(e)); }
      });
      return h('tr',
        h('td', h('strong', l.number), l.active ? null : h('span.leise', ' (außer Betrieb)')),
        h('td', byId[l.class_id] ?? ''),
        h('td', locById[l.home_location_id] ?? '–'),
        h('td', st),
        h('td', actionButton(l.active ? 'Außer Betrieb' : 'Wieder in Betrieb', async () => {
          if (l.active && !window.confirm(`Lok ${l.number} außer Betrieb nehmen? Sie erscheint dann nicht mehr in der Auswahl.`)) return;
          await patch(`/api/locomotives/${l.id}`, { active: !l.active });
          await render();
        }, { cls: 'zweit', errorSlot: err })),
      );
    })));
  };
  const addBtn = actionButton('Lok hinzufügen', async () => {
    if (!number.value.trim()) throw new Error('Bitte die Loknummer eintragen.');
    if (!cls.value) throw new Error('Bitte zuerst eine Baureihe anlegen.');
    await post('/api/locomotives', { number: number.value.trim(), classId: cls.value, homeLocationId: home.value || null });
    number.value = '';
    await render();
  }, { errorSlot: err });
  add(main, h('h1', 'Loks'),
    h('p', h('a.knopf.zweit.inline', { href: '#/verwaltung/qr' }, icon('printer', { size: 20 }), 'QR-Codes für den Führerstand drucken')),
    h('div.karte', field('Loknummer', number), field('Baureihe', cls), field('Heimatstandort', home), h('div.knoepfe', addBtn)),
    err, list);
  render().catch((e) => mount(list, errorBox(e)));
}

// ---- Protokoll und Integrität -------------------------------------------------

export async function auditView() {
  const main = adminPage('protokoll', 'Protokoll');
  const integ = h('div');
  const list = h('div', loading());
  const check = actionButton('Manipulationsschutz prüfen', async () => {
    const r = await get('/api/integrity');
    const ok = r.logbook_entries.ok && r.audit_log.ok;
    mount(integ, h(`div.meldung.${ok ? 'ok' : 'fehler'}`,
      ok ? `Alles in Ordnung: ${r.logbook_entries.letzterStand?.seq ?? 0} Einträge und ${r.audit_log.letzterStand?.seq ?? 0} Protokollzeilen sind unverändert.`
        : 'WARNUNG: Die Prüfsummen stimmen nicht. Daten wurden möglicherweise manipuliert. Bitte sofort die IT informieren.',
      ok ? null : h('ul', [...r.logbook_entries.probleme.map((p) => h('li', `Übergabebuch Nr. ${p.seq}: ${p.problem}`)), ...r.audit_log.probleme.map((p) => h('li', `Protokoll Nr. ${p.seq}: ${p.problem}`))]),
    ));
  }, { cls: 'zweit', errorSlot: integ });
  add(main, h('h1', 'Protokoll'), h('p', 'Alle Anmeldungen und Änderungen. Das Protokoll kann nicht geändert oder gelöscht werden.'), check, integ, list);
  try {
    const r = await get('/api/audit?limit=200');
    mount(list, simpleTable(['Zeit', 'Wer', 'Aktion', 'Objekt', 'IP'], r.eintraege.map((a) => h('tr',
      h('td', formatDate(a.recorded_at)), h('td', a.actor_name ?? '–'), h('td', actionLabel(a.action)),
      h('td', a.object_type ? `${a.object_type}` : ''), h('td.klein', a.ip ?? ''),
    ))));
  } catch (e) {
    mount(list, errorBox(e));
  }
}

/** Druckbogen mit einem QR-Code je Lok. Scannen mit der Handykamera öffnet die Lok direkt. */
export async function qrSheetView() {
  const main = page({ title: 'QR-Codes', back: '#/verwaltung/loks', wide: true }, loading());
  try {
    const codes = await get('/api/locomotives/qr-codes');
    mount(main,
      h('div.nicht-drucken',
        h('h1', 'QR-Codes für den Führerstand'),
        h('p', 'Ausdrucken, ausschneiden und gut sichtbar im Führerstand anbringen. Wer den Code mit der Handykamera scannt, landet direkt bei dieser Lok.'),
        h('button.knopf.inline', { type: 'button', onclick: () => window.print() }, icon('printer', { size: 20 }), 'Drucken'),
      ),
      h('div.qr-bogen', codes.map((c) => h('figure.qr-karte',
        h('img', { src: c.qr, alt: `QR-Code Lok ${c.number}` }),
        h('figcaption', h('strong', `Lok ${c.number}`), h('br'), c.class_code, h('br'), h('span.klein', 'Übergabebuch: scannen zum Öffnen')),
      ))),
    );
  } catch (e) {
    mount(main, errorBox(e));
  }
}
