// Zustand der App: angemeldeter Nutzer, zwischengespeicherte Stammdaten und die
// Warteschlange für Einträge, die bei Funkloch noch nicht gesendet werden konnten.
import { ApiError, OfflineError, get, post } from './api.js';

const KEY_QUEUE = 'lokbuch.warteschlange';
const KEY_CACHE = 'lokbuch.cache';
const KEY_PREFS = 'lokbuch.einstellungen';
const KEY_ME = 'lokbuch.ich';

export const state = {
  me: null, // { id, name, role, location_id, ... }
  online: navigator.onLine,
};

const listeners = new Set();
export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function notify() {
  for (const fn of listeners) fn();
}

// ---- Einstellungen (Nachtmodus, Schriftgröße) ---------------------------------

export function prefs() {
  try {
    return { theme: 'auto', fontScale: 1, ...JSON.parse(localStorage.getItem(KEY_PREFS) || '{}') };
  } catch {
    return { theme: 'auto', fontScale: 1 };
  }
}
export function setPrefs(p) {
  localStorage.setItem(KEY_PREFS, JSON.stringify({ ...prefs(), ...p }));
  applyPrefs();
}
export function applyPrefs() {
  const p = prefs();
  document.documentElement.dataset.theme = p.theme;
  document.documentElement.style.setProperty('--scale', String(p.fontScale));
}

// ---- Zwischenspeicher für Stammdaten (Loks, Standorte) ------------------------
// Damit Formulare auch im Funkloch funktionieren. Enthält keine Einträge anderer Personen.

function readCache() {
  try {
    return JSON.parse(localStorage.getItem(KEY_CACHE) || '{}');
  } catch {
    return {};
  }
}

export function cached(key) {
  return readCache()[key] ?? null;
}

/** Lädt Daten vom Server und speichert sie; ohne Netz gibt es den letzten Stand. */
export async function load(key, path) {
  try {
    const data = await get(path);
    const c = readCache();
    c[key] = data;
    localStorage.setItem(KEY_CACHE, JSON.stringify(c));
    return data;
  } catch (err) {
    if (err instanceof OfflineError && cached(key)) return cached(key);
    throw err;
  }
}

export const loadOverview = () => load('overview', '/api/overview');
export const loadLocations = () => load('locations', '/api/locations');

// ---- Warteschlange für Einträge ---------------------------------------------

export function queue() {
  try {
    return JSON.parse(localStorage.getItem(KEY_QUEUE) || '[]');
  } catch {
    return [];
  }
}
function saveQueue(q) {
  localStorage.setItem(KEY_QUEUE, JSON.stringify(q));
  notify();
}

export function removeFromQueue(clientEntryId) {
  saveQueue(queue().filter((q) => q.body.clientEntryId !== clientEntryId));
}

/**
 * Sendet einen Eintrag. Ohne Netz wird er auf dem Gerät gespeichert und später gesendet.
 * label: kurze Beschreibung für die Anzeige der Warteschlange.
 * Ergebnis: { gespeichert: 'server' | 'geraet', antwort? }
 */
export async function submitEntry(body, label) {
  const full = { ...body, clientEntryId: body.clientEntryId ?? crypto.randomUUID(), reportedAt: new Date().toISOString() };
  try {
    const antwort = await post('/api/entries', full, { quiet401: true });
    return { gespeichert: 'server', antwort };
  } catch (err) {
    if (err instanceof OfflineError) {
      saveQueue([...queue(), { body: full, label, userId: state.me?.id, userName: state.me?.name, savedAt: new Date().toISOString(), error: null }]);
      return { gespeichert: 'geraet' };
    }
    // Sitzung abgelaufen, während das Formular offen war: nichts verlieren, nach der Anmeldung senden
    if (err instanceof ApiError && err.status === 401) {
      saveQueue([...queue(), { body: full, label, userId: state.me?.id, userName: state.me?.name, savedAt: new Date().toISOString(), error: null }]);
      return { gespeichert: 'geraet', abgemeldet: true };
    }
    throw err;
  }
}

let syncing = false;
/** Versucht, alle wartenden Einträge zu senden. */
export async function syncQueue() {
  if (syncing || !state.me) return;
  syncing = true;
  try {
    for (const item of queue()) {
      // Nur eigene Einträge senden: auf geteilten Geräten darf nie ein Eintrag unter fremdem Namen landen
      if (item.error || item.userId !== state.me.id) continue;
      try {
        await post('/api/entries', item.body, { quiet401: true });
        removeFromQueue(item.body.clientEntryId);
      } catch (err) {
        if (err instanceof OfflineError) break;
        if (err instanceof ApiError && err.status === 401) break; // erst wieder anmelden
        // Server hat den Eintrag abgelehnt: sichtbar machen, nicht still verwerfen
        const q = queue().map((x) =>
          x.body.clientEntryId === item.body.clientEntryId ? { ...x, error: err.message } : x,
        );
        saveQueue(q);
      }
    }
  } finally {
    syncing = false;
    notify();
  }
}

window.addEventListener('online', () => {
  state.online = true;
  notify();
  syncQueue();
});
window.addEventListener('offline', () => {
  state.online = false;
  notify();
});
/** Einträge des angemeldeten Nutzers, die noch warten. */
export const myQueue = () => queue().filter((q) => q.userId === state.me?.id);

setInterval(() => {
  if (myQueue().some((q) => !q.error)) syncQueue();
}, 30_000);

// ---- Abmelden ---------------------------------------------------------------

/** Beim Abmelden bleiben nur nicht gesendete Einträge auf dem Gerät. */
export function clearLocalData() {
  localStorage.removeItem(KEY_CACHE);
  localStorage.removeItem(KEY_ME);
  state.me = null;
  notify();
}

// ---- Angemeldeter Nutzer für den Start ohne Netz ---------------------------

export function rememberMe(me) {
  if (me) localStorage.setItem(KEY_ME, JSON.stringify({ id: me.id, name: me.name, role: me.role, personnel_no: me.personnel_no, location_id: me.location_id }));
}
export function cachedMe() {
  try {
    return JSON.parse(localStorage.getItem(KEY_ME) || 'null');
  } catch {
    return null;
  }
}
