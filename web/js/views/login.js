// Anmeldung in zwei Schritten: Passwort, dann Code aus der Authenticator-App.
// Erstanmeldung: Authenticator-App per QR-Code einrichten. Außerdem: Passwort über Einladungslink setzen.
import { get, post } from '../api.js';
import { h, mount } from '../dom.js';
import { state } from '../store.js';
import { actionButton, field, go, page } from '../ui.js';
import { icon } from '../icons.js';

export function loginView(onDone) {
  const err = h('div');
  const login = h('input', { autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', required: true, name: 'login' });
  const pw = h('input', { type: 'password', autocomplete: 'current-password', required: true, name: 'password' });
  const show = h('button.knopf.zweit.inline.klein', { type: 'button', 'aria-pressed': 'false' }, 'Passwort zeigen');
  show.addEventListener('click', () => {
    const visible = pw.type === 'text';
    pw.type = visible ? 'password' : 'text';
    show.textContent = visible ? 'Passwort zeigen' : 'Passwort verbergen';
    show.setAttribute('aria-pressed', String(!visible));
  });

  const submit = actionButton('Weiter', async () => {
    if (!login.value.trim() || !pw.value) throw new Error('Bitte Personalnummer und Passwort eingeben.');
    const r = await post('/api/auth/login', { login: login.value.trim(), password: pw.value }, { quiet401: true });
    pw.value = '';
    if (r.schritt === 'authenticator_einrichten') setupView(onDone);
    else codeView(onDone);
  }, { errorSlot: err, type: 'submit' });

  page({ title: 'Anmelden', back: null }, h('div.anmeldung',
    h('h1', 'Anmelden'),
    h('p.unterzeile', 'Mit Personalnummer und Passwort'),
    h('form', { onsubmit: (e) => { e.preventDefault(); submit.click(); } },
      field('Personalnummer', login, 'oder E-Mail-Adresse'),
      field('Passwort', pw),
      h('div.werkzeuge', show),
      err,
      h('div.knoepfe', submit),
    ),
    h('p.leise.klein', 'Passwort vergessen? Bitte bei der Verwaltung melden. Sie schickt dir einen neuen Link.'),
  ));
  login.focus();
}

function codeInput() {
  return h('input.code', {
    inputmode: 'numeric', autocomplete: 'one-time-code', pattern: '[0-9]*', maxlength: '6',
    'aria-label': '6-stelliger Code', placeholder: '000000',
  });
}

function codeView(onDone) {
  const err = h('div');
  const code = codeInput();
  const submit = actionButton('Anmelden', async () => {
    const value = code.value.replace(/\D/g, '');
    if (value.length !== 6) throw new Error('Der Code hat 6 Ziffern.');
    await post('/api/auth/totp/verify', { code: value }, { quiet401: true }).catch((e) => {
      code.value = '';
      code.focus();
      if (e.status === 401 && /zuerst/.test(e.message)) {
        loginView(onDone);
      }
      throw e;
    });
    await onDone();
  }, { errorSlot: err, type: 'submit' });
  // Automatisch absenden, sobald 6 Ziffern eingegeben sind
  code.addEventListener('input', () => {
    if (code.value.replace(/\D/g, '').length === 6) submit.click();
  });

  page({ title: 'Code eingeben', back: null }, h('div.anmeldung',
    h('h1', 'Code eingeben'),
    h('p', 'Öffne die Authenticator-App auf deinem Handy und gib den 6-stelligen Code für „Lok-Übergabebuch“ ein.'),
    h('form', { onsubmit: (e) => { e.preventDefault(); submit.click(); } }, code, err, h('div.knoepfe', submit)),
    h('p.leise.klein', 'Neues Handy oder App gelöscht? Die Verwaltung kann den Code zurücksetzen.'),
    h('button.knopf.zweit', { type: 'button', onclick: () => loginView(onDone) }, 'Abbrechen'),
  ));
  code.focus();
}

async function setupView(onDone) {
  const main = page({ title: 'Authenticator einrichten', back: null }, h('p.lade', 'Wird vorbereitet …'));
  let data;
  try {
    data = await post('/api/auth/totp/setup', {}, { quiet401: true });
  } catch (e) {
    loginView(onDone);
    return;
  }
  const err = h('div');
  const code = codeInput();
  const submit = actionButton('Einrichtung abschließen', async () => {
    const value = code.value.replace(/\D/g, '');
    if (value.length !== 6) throw new Error('Der Code hat 6 Ziffern.');
    await post('/api/auth/totp/verify', { code: value }, { quiet401: true }).catch((e) => {
      code.value = '';
      throw e;
    });
    await onDone();
  }, { errorSlot: err, type: 'submit' });

  mount(main,
    h('h1', 'Authenticator-App einrichten'),
    h('div.schritte', h('span.an'), h('span.an'), h('span')),
    h('p', 'Das ist nur beim ersten Mal nötig. Danach brauchst du bei jeder Anmeldung den Code aus der App.'),
    h('ol',
      h('li', 'Installiere eine Authenticator-App, falls noch nicht vorhanden, z. B. „Google Authenticator“ oder „Microsoft Authenticator“.'),
      h('li', 'Tippe in der App auf „+“ und scanne diesen QR-Code:'),
    ),
    h('img.qr', { src: data.qr, alt: 'QR-Code für die Authenticator-App' }),
    h('details',
      h('summary', 'QR-Code lässt sich nicht scannen?'),
      h('p', 'Wähle in der App „Schlüssel eingeben“ und tippe diesen Schlüssel ab:'),
      h('p.geheim', data.secretGrouped),
    ),
    h('ol', { start: '3' }, h('li', 'Gib den 6-stelligen Code ein, den die App jetzt anzeigt:')),
    h('form', { onsubmit: (e) => { e.preventDefault(); submit.click(); } }, code, err, h('div.knoepfe', submit)),
  );
}

/** Seite für Einladungs- und Reset-Links: /passwort-setzen#<token> */
export function setPasswordView() {
  const token = location.hash.slice(1);
  history.replaceState(null, '', '/passwort-setzen'); // Token nicht in der Adresszeile stehen lassen
  const err = h('div');
  const pw1 = h('input', { type: 'password', autocomplete: 'new-password', minlength: '12' });
  const pw2 = h('input', { type: 'password', autocomplete: 'new-password' });
  const hint = h('p.hilfe');
  pw1.addEventListener('input', () => {
    const n = pw1.value.length;
    hint.textContent = n === 0 ? '' : n < 12 ? `Noch ${12 - n} Zeichen` : 'Länge passt';
  });

  const submit = actionButton('Passwort speichern', async () => {
    if (pw1.value.length < 12) throw new Error('Das Passwort muss mindestens 12 Zeichen lang sein.');
    if (pw1.value !== pw2.value) throw new Error('Die beiden Passwörter stimmen nicht überein.');
    await post('/api/auth/token', { token, password: pw1.value }, { quiet401: true });
    page({ title: 'Passwort gespeichert', back: null },
      h('div.erfolg', h('div.haken', icon('check', { size: 40 })), h('h1', 'Passwort gespeichert')),
      h('p', 'Melde dich jetzt mit deiner Personalnummer und dem neuen Passwort an.'),
      h('a.knopf', { href: '/' }, 'Zur Anmeldung'),
    );
  }, { errorSlot: err, type: 'submit' });

  if (!token) {
    page({ title: 'Link ungültig', back: null },
      h('h1', 'Link unvollständig'),
      h('p', 'Bitte öffne den Link genau so, wie du ihn bekommen hast, oder bitte die Verwaltung um einen neuen.'),
      h('a.knopf', { href: '/' }, 'Zur Anmeldung'));
    return;
  }

  page({ title: 'Passwort festlegen', back: null },
    h('h1', 'Passwort festlegen'),
    h('p', 'Wähle ein Passwort mit mindestens 12 Zeichen. Tipp: Ein Satz aus mehreren Wörtern ist sicher und leicht zu merken, z. B. „Morgens fährt die Lok nach Bremen“.'),
    h('form', { onsubmit: (e) => { e.preventDefault(); submit.click(); } },
      field('Neues Passwort', pw1), hint,
      field('Passwort wiederholen', pw2),
      err,
      h('div.knoepfe', submit),
    ),
  );
  pw1.focus();
}

export async function logout() {
  await post('/api/auth/logout', {}, { quiet401: true }).catch(() => {});
  state.me = null;
  go('#/');
}

export async function fetchMe() {
  return get('/api/auth/me', { quiet401: true });
}
