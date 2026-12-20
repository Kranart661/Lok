// Mein Konto: Anzeige, Passwort ändern, Abmelden; Warteschlange nicht gesendeter Einträge.
import { post } from '../api.js';
import { ROLE_LABEL, formatDate, h, mount } from '../dom.js';
import { clearLocalData, myQueue, prefs, queue, removeFromQueue, setPrefs, state, syncQueue } from '../store.js';
import { actionButton, choice, field, go, page } from '../ui.js';
import { logout } from './login.js';
import { icon } from '../icons.js';

export function settingsView() {
  const me = state.me;
  const p = prefs();
  const theme = choice([
    { value: 'auto', label: 'Automatisch', sub: 'wie das Handy' },
    { value: 'light', label: 'Tag', icon: 'sun' },
    { value: 'dark', label: 'Nacht', icon: 'moon' },
  ], { value: p.theme, name: 'Darstellung', onChange: (v) => setPrefs({ theme: v }) });
  const size = choice([
    { value: 1, label: 'Normal' },
    { value: 1.15, label: 'Groß' },
    { value: 1.3, label: 'Sehr groß' },
  ], { value: p.fontScale, cols: 1, name: 'Schriftgröße', onChange: (v) => setPrefs({ fontScale: v }) });

  const waiting = myQueue().length;
  const logoutBtn = actionButton('Abmelden', async () => {
    if (waiting && !window.confirm(`${waiting} Eintrag/Einträge sind noch nicht gesendet. Sie bleiben auf diesem Gerät und werden nach der nächsten Anmeldung gesendet. Trotzdem abmelden?`)) return;
    clearLocalData();
    await logout();
  }, { cls: 'gefahr' });

  page({ title: 'Menü' },
    h('h1', me.name),
    h('p.leise', `${ROLE_LABEL[me.role]} · Personalnummer ${me.personnel_no}`),
    h('div.knoepfe', logoutBtn),
    waiting ? h('a.knopf.zweit', { href: '#/warteschlange' }, `Nicht gesendete Einträge (${waiting})`) : null,
    h('h2', 'Darstellung'), theme,
    h('h2', 'Schriftgröße'), size,
    h('h2', 'Sicherheit'),
    h('a.knopf.zweit', { href: '#/passwort' }, 'Passwort ändern'),
    h('p.leise.klein', 'Auf fremden oder geteilten Geräten bitte immer abmelden. Nach 30 Minuten ohne Benutzung wirst du automatisch abgemeldet.'),
  );
}

export function changePasswordView() {
  const err = h('div');
  const cur = h('input', { type: 'password', autocomplete: 'current-password' });
  const n1 = h('input', { type: 'password', autocomplete: 'new-password' });
  const n2 = h('input', { type: 'password', autocomplete: 'new-password' });
  const save = actionButton('Passwort ändern', async () => {
    if (n1.value.length < 12) throw new Error('Das neue Passwort muss mindestens 12 Zeichen lang sein.');
    if (n1.value !== n2.value) throw new Error('Die beiden neuen Passwörter stimmen nicht überein.');
    await post('/api/auth/password', { current: cur.value, next: n1.value });
    page({ title: 'Passwort geändert', back: '#/einstellungen' },
      h('div.erfolg', h('div.haken', icon('check', { size: 40 })), h('h1', 'Passwort geändert')),
      h('p', 'Auf allen anderen Geräten wurdest du abgemeldet.'),
      h('a.knopf', { href: '#/start' }, 'Zur Startseite'));
  }, { errorSlot: err, type: 'submit' });
  page({ title: 'Passwort ändern', back: '#/einstellungen' },
    h('h1', 'Passwort ändern'),
    h('form', { onsubmit: (e) => { e.preventDefault(); save.click(); } },
      field('Bisheriges Passwort', cur),
      field('Neues Passwort', n1, 'Mindestens 12 Zeichen. Ein Satz aus mehreren Wörtern ist sicher und leicht zu merken.'),
      field('Neues Passwort wiederholen', n2),
      err, h('div.knoepfe', save)),
  );
}

export function queueView() {
  const main = page({ title: 'Nicht gesendet' });
  const render = () => {
    const q = myQueue();
    const others = queue().length - q.length;
    mount(main,
      h('h1', 'Nicht gesendete Einträge'),
      q.length ? null : h('div.meldung.ok', 'Alle Einträge sind gesendet.'),
      h('ul.liste', q.map((item) => h('li.karte',
        h('strong', item.label ?? 'Eintrag'),
        h('p.leise.klein', `Erfasst ${formatDate(item.savedAt)}`),
        item.error
          ? [h('div.meldung.fehler', `Vom Server abgelehnt: ${item.error}`),
            h('p.klein', 'Bitte den Eintrag neu erfassen und diesen danach verwerfen.'),
            h('button.knopf.zweit', { type: 'button', onclick: () => {
              if (window.confirm('Diesen Eintrag endgültig verwerfen?')) { removeFromQueue(item.body.clientEntryId); render(); }
            } }, 'Verwerfen')]
          : h('p', 'Wartet auf Verbindung.'),
      ))),
      others ? h('p.leise.klein', `Auf diesem Gerät warten außerdem ${others} Einträge anderer Personen. Sie werden gesendet, sobald sich diese Person hier anmeldet.`) : null,
      q.some((x) => !x.error) ? actionButton('Jetzt senden', async () => { await syncQueue(); render(); }) : null,
      h('a.knopf.zweit', { href: '#/start' }, 'Zur Startseite'),
    );
  };
  render();
}

export { go };
