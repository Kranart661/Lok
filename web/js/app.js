// Einstieg der Web-App: Anmeldung prüfen und Seiten anhand der Adresse (#/...) anzeigen.
import { OfflineError, setUnauthorizedHandler } from './api.js';
import { applyPrefs, cachedMe, rememberMe, state, syncQueue } from './store.js';
import { errorBox, page } from './ui.js';
import { fetchMe, loginView, setPasswordView } from './views/login.js';
import { chooseLokView, homeView, lokDetailView, lokOverviewView, myEntriesView, ACTIONS } from './views/home.js';
import { acknowledgeView, correctionView, entryFormView, workshopView } from './views/entry.js';
import { changePasswordView, queueView, settingsView } from './views/settings.js';
import {
  auditView, classEditView, qrSheetView, classesView, locationsView, locosView, userDetailView, userNewView, usersView,
} from './views/admin.js';

applyPrefs();

const UUID = '([0-9a-f-]{36})';
const routes = [
  [/^#?\/?$|^#\/start$/, () => homeView()],
  [new RegExp(`^#/waehlen/(${Object.keys(ACTIONS).join('|')})$`), (k) => chooseLokView(k)],
  [new RegExp(`^#/eintrag/(${Object.keys(ACTIONS).join('|')})/${UUID}$`), (k, id) => entryFormView(k, id)],
  [new RegExp(`^#/lok/${UUID}$`), (id) => lokDetailView(id)],
  [/^#\/loks$/, () => lokOverviewView()],
  [/^#\/meine$/, () => myEntriesView()],
  [new RegExp(`^#/nachtrag/${UUID}$`), (id) => correctionView(id)],
  [/^#\/werkstatt$/, () => workshopView()],
  [new RegExp(`^#/quittung/${UUID}$`), (id) => acknowledgeView(id)],
  [/^#\/einstellungen$/, () => settingsView()],
  [/^#\/passwort$/, () => changePasswordView()],
  [/^#\/warteschlange$/, () => queueView()],
  [/^#\/verwaltung\/nutzer$/, () => usersView(), 'admin'],
  [/^#\/verwaltung\/nutzer\/neu$/, () => userNewView(), 'admin'],
  [new RegExp(`^#/verwaltung/nutzer/${UUID}$`), (id) => userDetailView(id), 'admin'],
  [/^#\/verwaltung\/loks$/, () => locosView(), 'admin'],
  [/^#\/verwaltung\/baureihen$/, () => classesView(), 'admin'],
  [/^#\/verwaltung\/baureihen\/(neu|[0-9a-f-]{36})$/, (id) => classEditView(id), 'admin'],
  [/^#\/verwaltung\/standorte$/, () => locationsView(), 'admin'],
  [/^#\/verwaltung\/protokoll$/, () => auditView(), 'admin'],
  [/^#\/verwaltung\/qr$/, () => qrSheetView(), 'admin'],
];

async function render() {
  if (!state.me) return;
  const hash = location.hash || '#/start';
  for (const [re, view, role] of routes) {
    const m = hash.match(re);
    if (!m) continue;
    if (role && state.me.role !== role) break;
    try {
      await view(...m.slice(1));
    } catch (err) {
      console.error(err);
      page({ title: 'Fehler' }, errorBox(err));
    }
    return;
  }
  location.replace('#/start');
}

async function start() {
  if (location.pathname === '/passwort-setzen') {
    setPasswordView();
    return;
  }
  try {
    state.me = await fetchMe();
    rememberMe(state.me);
  } catch (err) {
    // Funkloch beim Start: mit dem zuletzt angemeldeten Nutzer weiterarbeiten. Einträge werden
    // auf dem Gerät gespeichert und erst nach erfolgreicher Anmeldung gesendet.
    state.me = err instanceof OfflineError ? cachedMe() : null;
  }
  if (!state.me) {
    loginView(async () => {
      state.me = await fetchMe();
      rememberMe(state.me);
      if (!location.hash || location.hash === '#/') location.hash = '#/start';
      await render();
      syncQueue();
    });
    return;
  }
  await render();
  syncQueue();
}

// Sitzung abgelaufen (z. B. 30 Minuten ohne Benutzung): zurück zur Anmeldung,
// die aktuelle Adresse bleibt erhalten, damit es danach dort weitergeht.
setUnauthorizedHandler(() => {
  if (!state.me) return;
  state.me = null;
  start();
});

window.addEventListener('hashchange', render);
// Neustart von außen (z. B. Rollenwechsel in der Demo-Version)
window.addEventListener('lokbuch:neustart', () => { state.me = null; start(); });
start();

if ('serviceWorker' in navigator && !window.LOKBUCH_DEMO) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
