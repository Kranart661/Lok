// Kleine Helfer zum Aufbau der Oberfläche.
// Text wird immer als textContent gesetzt, nie als HTML: so kann kein eingegebener Text
// Schadcode in die Seite bringen (Schutz gegen XSS).

/**
 * h('button.gross', { onclick }, 'Text', kindElement)
 * Der erste Parameter ist Tag mit optionalen .klassen und #id.
 */
export function h(spec, attrs, ...children) {
  if (attrs === null || typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs)) {
    children.unshift(attrs);
    attrs = {};
  }
  const [tagAndId, ...classes] = spec.split('.');
  const [tag, id] = tagAndId.split('#');
  const el = document.createElement(tag || 'div');
  if (id) el.id = id;
  if (classes.length) el.className = classes.join(' ');
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className += (el.className ? ' ' : '') + v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = Boolean(v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

/** Hängt Kinder an (Listen werden aufgelöst, leere Werte übersprungen). */
export function add(el, ...children) {
  append(el, children);
}

/** Ersetzt den Inhalt eines Elements. */
export function mount(el, ...children) {
  el.replaceChildren();
  append(el, children);
}

export const $ = (sel, root = document) => root.querySelector(sel);

// ---- Formatierung -----------------------------------------------------------

const dateFmt = new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
const timeFmt = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' });
const numFmt = new Intl.NumberFormat('de-DE');

export function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return `heute, ${timeFmt.format(d)} Uhr`;
  if (d.toDateString() === yesterday.toDateString()) return `gestern, ${timeFmt.format(d)} Uhr`;
  return `${dateFmt.format(d)} Uhr`;
}

export const formatNumber = (n) => (typeof n === 'number' ? numFmt.format(n) : '');

/** Zahleneingabe deutsch lesen: "123.456,5" oder "123456.5" */
export function parseNumber(text) {
  const t = String(text).trim().replace(/\s/g, '');
  if (!t) return null;
  let normalized = t;
  if (t.includes(',')) normalized = t.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(t)) normalized = t.replace(/\./g, ''); // Tausenderpunkte: 1.234.567
  const n = Number(normalized);
  return Number.isFinite(n) ? n : NaN;
}

// ---- Begriffe -----------------------------------------------------------

export const KIND_LABEL = {
  uebernahme: 'Übernahme',
  uebergabe: 'Übergabe',
  abstellung: 'Abstellung',
  maengelmeldung: 'Mängelmeldung',
  werkstatt_quittung: 'Werkstatt-Quittung',
};

export const STATUS_LABEL = { einsatzbereit: 'Einsatzbereit', gesperrt: 'Gesperrt', werkstatt: 'In der Werkstatt' };

export const COUNTER_LABEL = {
  km: { label: 'Kilometerstand', unit: 'km' },
  betriebsstunden: { label: 'Betriebsstunden', unit: 'h' },
  energie_kwh: { label: 'Energiezähler', unit: 'kWh' },
  kraftstoff_l: { label: 'Kraftstoff', unit: 'Liter' },
};

export const ROLE_LABEL = { lokfuehrer: 'Lokführer', werkstatt: 'Werkstatt', disposition: 'Disposition', admin: 'Verwaltung (Admin)' };

export const CATEGORY_LABEL = {
  bremse: 'Bremse',
  sicherheitseinrichtung: 'Sicherheitseinrichtung (PZB, LZB, ETCS, Sifa)',
  antrieb: 'Antrieb / Motor',
  elektrik: 'Elektrik / Licht',
  fuehrerstand: 'Führerstand',
  wagenkasten: 'Wagenkasten / Türen',
  sonstiges: 'Sonstiges',
};

export const URGENCY = {
  sperrend: { label: 'Lok darf nicht fahren', hint: 'Die Lok wird sofort gesperrt.' },
  dringend: { label: 'Dringend', hint: 'Fahren möglich, aber bald beheben.' },
  normal: { label: 'Normal', hint: 'Bei nächster Gelegenheit beheben.' },
};

export const DEFECT_STATUS_LABEL = { offen: 'Offen', in_arbeit: 'In Arbeit', behoben: 'Behoben' };

/** Protokoll-Aktionen in Alltagssprache. */
export const ACTION_LABEL = {
  'login.erfolg': 'Angemeldet',
  'login.fehlgeschlagen': 'Anmeldung fehlgeschlagen',
  'login.code_falsch': 'Falscher Code eingegeben',
  'login.gesperrt': 'Anmeldeversuch während Sperre',
  logout: 'Abgemeldet',
  'nutzer.angelegt': 'Nutzer angelegt',
  'nutzer.geaendert': 'Nutzer geändert',
  'nutzer.deaktiviert': 'Nutzer deaktiviert',
  'nutzer.reaktiviert': 'Nutzer wieder aktiviert',
  'nutzer.einladung_angenommen': 'Einladung angenommen',
  'nutzer.passwort_geaendert': 'Passwort geändert',
  'nutzer.passwort_zurueckgesetzt': 'Neues Passwort gesetzt',
  'nutzer.passwort_reset_ausgeloest': 'Passwort zurückgesetzt (Link erstellt)',
  'nutzer.authenticator_eingerichtet': 'Authenticator eingerichtet',
  'nutzer.authenticator_zurueckgesetzt': 'Authenticator zurückgesetzt',
  'nutzer.entsperrt': 'Sperre aufgehoben',
  'eintrag.erstellt': 'Eintrag gespeichert',
  'lok.angelegt': 'Lok angelegt',
  'lok.geaendert': 'Lok geändert',
  'lok.gesperrt_durch_mangel': 'Lok wegen Mangel gesperrt',
  'baureihe.angelegt': 'Baureihe angelegt',
  'baureihe.geaendert': 'Baureihe geändert',
  'standort.angelegt': 'Standort angelegt',
  'standort.geaendert': 'Standort geändert',
};
export const actionLabel = (a) => ACTION_LABEL[a] ?? a;
