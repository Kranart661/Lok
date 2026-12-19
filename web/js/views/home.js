// Startseite je Rolle, Lok-Auswahl und Lok-Ansicht mit Verlauf.
import { get } from '../api.js';
import { KIND_LABEL, STATUS_LABEL, COUNTER_LABEL, CATEGORY_LABEL, URGENCY, DEFECT_STATUS_LABEL, formatDate, formatNumber, h, mount } from '../dom.js';
import { cached, loadOverview, state } from '../store.js';
import { icon } from '../icons.js';
import { badge, errorBox, go, loading, page } from '../ui.js';

export const ACTIONS = {
  uebernahme: { label: 'Lok übernehmen', icon: 'train' },
  maengelmeldung: { label: 'Mangel melden', icon: 'alert' },
  uebergabe: { label: 'Lok übergeben', icon: 'handover' },
  abstellung: { label: 'Lok abstellen', icon: 'parking' },
};

const MAY = {
  lokfuehrer: ['uebernahme', 'uebergabe', 'abstellung', 'maengelmeldung'],
  werkstatt: ['abstellung', 'maengelmeldung'],
  disposition: [],
  admin: [],
};
export const mayCreate = (kind) => MAY[state.me?.role]?.includes(kind) ?? false;

function tile(hash, iconName, label, cls = '', extra = null) {
  return h(`a.kachel${cls ? `.${cls}` : ''}`, { href: hash },
    h('span.symbol', icon(iconName)),
    h('span', label, extra ? h('span.zusatz', extra) : null));
}

export async function homeView() {
  const me = state.me;
  const main = page({ title: 'Start', back: null });
  const firstName = me.name.split(' ')[0];
  mount(main, h('h1', `Hallo ${firstName}`), loading());

  let overview = [];
  let loadError = null;
  try {
    overview = await loadOverview();
  } catch (e) {
    loadError = e;
  }
  const mine = overview.find((l) => l.last_author_id === me.id && l.last_kind === 'uebernahme');
  const blocks = [h('h1', `Hallo ${firstName}`)];
  if (loadError) blocks.push(errorBox(loadError));

  if (me.role === 'lokfuehrer') {
    if (mine) {
      blocks.push(
        h('div.karte',
          h('p.leise.klein', 'Deine Lok'),
          h('div.lok-gross', `Lok ${mine.number}`),
          h('p.leise.klein', `Übernommen ${formatDate(mine.last_at)}${mine.last_location ? ` · ${mine.last_location}` : ''}`),
          h('div.knoepfe',
            h('a.knopf', { href: `#/eintrag/uebergabe/${mine.id}` }, icon('handover', { size: 20 }), 'Lok übergeben'),
            h('div.knoepfe.zwei.eng',
              h('a.knopf.zweit', { href: `#/eintrag/abstellung/${mine.id}` }, icon('parking', { size: 20 }), 'Abstellen'),
              h('a.knopf.zweit', { href: `#/eintrag/maengelmeldung/${mine.id}` }, icon('alert', { size: 20 }), 'Mangel'),
            ),
          ),
        ),
      );
    }
    blocks.push(
      h('nav.kacheln', { 'aria-label': 'Aufgaben' },
        tile('#/waehlen/uebernahme', 'train', 'Lok übernehmen', mine ? '' : 'haupt', mine ? null : 'Lok auswählen oder QR-Code scannen'),
        tile('#/waehlen/maengelmeldung', 'alert', 'Mangel melden', 'warn'),
        tile('#/waehlen/uebergabe', 'handover', 'Lok übergeben'),
        tile('#/waehlen/abstellung', 'parking', 'Lok abstellen'),
        tile('#/loks', 'list', 'Alle Loks'),
        tile('#/meine', 'clock', 'Meine Einträge'),
      ),
    );
  } else if (me.role === 'werkstatt') {
    let open = [];
    try { open = await get('/api/open-defects'); } catch { /* Anzeige ohne Zahl */ }
    const blocking = open.filter((d) => d.defect?.urgency === 'sperrend').length;
    blocks.push(
      h('nav.kacheln', { 'aria-label': 'Aufgaben' },
        tile('#/werkstatt', 'wrench', `Offene Mängel: ${open.length}`, 'haupt', blocking ? `davon ${blocking} sperrend` : 'Nach Dringlichkeit sortiert'),
        tile('#/waehlen/maengelmeldung', 'alert', 'Mangel melden', 'warn'),
        tile('#/waehlen/abstellung', 'parking', 'Lok abstellen'),
        tile('#/loks', 'list', 'Alle Loks'),
      ),
    );
  } else if (me.role === 'disposition') {
    blocks.push(h('p', 'Übersicht aller Loks mit Status und offenen Mängeln.'));
    blocks.push(lokList(overview, (l) => `#/lok/${l.id}`));
  } else if (me.role === 'admin') {
    blocks.push(
      h('nav.kacheln', { 'aria-label': 'Verwaltung' },
        tile('#/verwaltung/nutzer', 'users', 'Nutzer'),
        tile('#/verwaltung/loks', 'train', 'Loks'),
        tile('#/verwaltung/baureihen', 'layers', 'Baureihen'),
        tile('#/verwaltung/standorte', 'pin', 'Standorte'),
        tile('#/verwaltung/protokoll', 'shield', 'Protokoll'),
        tile('#/loks', 'list', 'Lok-Übersicht'),
      ),
    );
  }
  mount(main, ...blocks);
}

/** Liste von Loks als große Zeilen. */
function lokList(locos, hrefFor) {
  if (!locos.length) return h('p.leise', 'Keine Loks gefunden.');
  return h('ul.liste', locos.map((l) =>
    h('li', h('a.zeile', { href: hrefFor(l) },
      h('div.haupt',
        h('strong', `Lok ${l.number}`),
        h('span.leise.klein', [l.class_code, l.last_kind ? ` · ${KIND_LABEL[l.last_kind]} ${formatDate(l.last_at)}` : ''].join('')),
      ),
      h('div.rechts',
        badge(l.status, STATUS_LABEL[l.status]),
        l.open_defects ? badge('offen', l.open_defects === 1 ? '1 Mangel' : `${l.open_defects} Mängel`) : null,
      ),
      h('span.pfeil', icon('chevron', { size: 20 })),
    )),
  ));
}

/** Suchfeld und Liste; tippen filtert sofort. */
function searchableList(overview, hrefFor, autofocus) {
  const input = h('input', {
    type: 'search', placeholder: 'Loknummer eingeben', 'aria-label': 'Lok suchen', autocomplete: 'off', inputmode: 'search',
  });
  const out = h('div');
  const render = () => {
    const q = input.value.replace(/\s|-/g, '').toLowerCase();
    const filtered = q ? overview.filter((l) => l.number.replace(/\s|-/g, '').toLowerCase().includes(q)) : overview;
    mount(out, lokList(filtered, hrefFor));
  };
  input.addEventListener('input', render);
  render();
  if (autofocus) setTimeout(() => input.focus(), 0);
  return [h('div.suche', icon('search', { size: 20 }), input), h('div', out)];
}

/** Lok für eine Aktion auswählen. */
export async function chooseLokView(kind) {
  const a = ACTIONS[kind];
  const main = page({ title: a.label }, loading());
  let overview;
  try {
    overview = await loadOverview();
  } catch (e) {
    mount(main, errorBox(e));
    return;
  }
  // Eigene, zuletzt übernommene Lok zuerst anzeigen
  const sorted = [...overview].sort((x, y) => {
    const mx = x.last_author_id === state.me.id ? 0 : 1;
    const my = y.last_author_id === state.me.id ? 0 : 1;
    return mx - my || x.number.localeCompare(y.number, 'de', { numeric: true });
  });
  mount(main,
    h('h1', 'Welche Lok?'),
    h('p.unterzeile', a.label),
    ...searchableList(sorted, (l) => `#/eintrag/${kind}/${l.id}`, true),
  );
}

export async function lokOverviewView() {
  const main = page({ title: 'Alle Loks' }, loading());
  try {
    const overview = await loadOverview();
    mount(main, h('h1', 'Alle Loks'), ...searchableList(overview, (l) => `#/lok/${l.id}`, false));
  } catch (e) {
    mount(main, errorBox(e));
  }
}

/** Eine Zeile im Verlauf. */
export function entryItem(e, { showLok = false } = {}) {
  const parts = [];
  if (e.counters && Object.keys(e.counters).length) {
    parts.push(Object.entries(e.counters).map(([k, v]) => `${COUNTER_LABEL[k]?.label ?? k}: ${formatNumber(v)} ${COUNTER_LABEL[k]?.unit ?? ''}`).join(' · '));
  }
  const notOk = (e.checklist || []).filter((c) => !c.ok);
  if (e.checklist?.length) parts.push(notOk.length ? `Nicht in Ordnung: ${notOk.map((c) => c.label).join(', ')}` : 'Checkliste in Ordnung');
  if (e.defect) parts.push(`${CATEGORY_LABEL[e.defect.category]}: ${e.defect.description}`);
  if (e.defect_status) parts.push(`Status: ${DEFECT_STATUS_LABEL[e.defect_status]}`);
  if (e.remarks) parts.push(`Bemerkung: ${e.remarks}`);
  if (e.corrects_entry_id) parts.push(`Nachtrag: ${e.correction_reason}`);
  const late = e.reported_at && Math.abs(new Date(e.recorded_at) - new Date(e.reported_at)) > 10 * 60_000;
  return h(`li.${e.kind}`,
    h('div.kopfzeile',
      `${KIND_LABEL[e.kind]}${showLok ? ` · Lok ${e.locomotive_number}` : ''}`,
      e.defect ? [' ', badge(e.defect.urgency, URGENCY[e.defect.urgency].label)] : null),
    h('div.details', `${formatDate(late ? e.reported_at : e.recorded_at)} · ${e.author_name} · ${e.location_name}`),
    late ? h('div.details', `erfasst ohne Netz, gesendet ${formatDate(e.recorded_at)}`) : null,
    parts.map((p) => h('div.details', p)),
  );
}

export async function lokDetailView(id) {
  const main = page({ title: 'Lok' }, loading());
  try {
    const [overview, open, hist] = await Promise.all([
      loadOverview(),
      get(`/api/locomotives/${id}/open-defects`),
      get(`/api/entries?locomotiveId=${id}&limit=30`),
    ]);
    const l = overview.find((x) => x.id === id);
    if (!l) throw new Error('Lok nicht gefunden.');
    const actions = Object.entries(ACTIONS).filter(([k]) => mayCreate(k));
    mount(main,
      h('h1', `Lok ${l.number}`),
      h('p.unterzeile', `${l.class_code} · ${l.class_name}`),
      h('p', badge(l.status, STATUS_LABEL[l.status])),
      actions.length ? h('div.knoepfe.zwei', actions.map(([k, a]) => h('a.knopf.zweit', { href: `#/eintrag/${k}/${l.id}` }, icon(a.icon, { size: 20 }), a.label.replace('Lok ', '').replace(/^./, (c) => c.toUpperCase())))) : null,
      h('h2', `Offene Mängel (${open.length})`),
      open.length
        ? h('ul.verlauf', open.map((d) => {
          const li = entryItem(d);
          li.append(h('div.details', 'Stand: ', badge(d.aktueller_status, DEFECT_STATUS_LABEL[d.aktueller_status])));
          if (state.me.role === 'werkstatt') li.append(h('a.knopf.zweit.inline', { href: `#/quittung/${d.id}` }, 'Quittieren'));
          return li;
        }))
        : h('p.leise', 'Keine offenen Mängel.'),
      h('h2', 'Verlauf'),
      hist.eintraege.length ? h('ul.verlauf', hist.eintraege.map((e) => entryItem(e))) : h('p.leise', 'Noch keine Einträge.'),
    );
  } catch (e) {
    mount(main, errorBox(e));
  }
}

export async function myEntriesView() {
  const main = page({ title: 'Meine Einträge' }, loading());
  try {
    const r = await get(`/api/entries?authorId=${state.me.id}&limit=50`);
    mount(main, h('h1', 'Meine Einträge'),
      r.eintraege.length ? h('ul.verlauf', r.eintraege.map((e) => {
        const li = entryItem(e, { showLok: true });
        if (!e.corrects_entry_id && e.kind !== 'werkstatt_quittung') {
          li.append(h('a.knopf.zweit.inline', { href: `#/nachtrag/${e.id}` }, 'Nachtrag schreiben'));
        }
        return li;
      })) : h('p.leise', 'Du hast noch keine Einträge.'));
  } catch (e) {
    mount(main, errorBox(e));
  }
}

export { cached, go };
