// Gemeinsame Bausteine der Oberfläche: Rahmen mit Kopfzeile, Meldungen, Knöpfe.
import { ApiError, OfflineError } from './api.js';
import { $, h, mount } from './dom.js';
import { icon } from './icons.js';
import { myQueue, state, subscribe, syncQueue } from './store.js';

export const go = (hash) => {
  if (location.hash === hash) window.dispatchEvent(new HashChangeEvent('hashchange'));
  else location.hash = hash;
};

/**
 * Baut die Seite: Kopfzeile mit Zurück-Knopf und Titel, Netzstatus, Inhalt.
 * back: Ziel des Zurück-Knopfs (Hash) oder null auf der Startseite.
 */
export function page({ title, back = '#/start', wide = false }, ...content) {
  const root = $('#app');
  const main = h(`main${wide ? '.breit' : ''}`, { id: 'inhalt', tabindex: '-1' }, ...content);
  mount(
    root,
    h('header.kopf', [
      back
        ? h('button', { type: 'button', onclick: () => go(back) }, icon('back', { size: 22 }), 'Zurück')
        : h('span.marke', h('span.punkt', icon('train', { size: 18 })), 'Übergabebuch'),
      back ? h('span.titel', title) : null,
      state.me ? h('button', { type: 'button', onclick: () => go('#/einstellungen'), 'aria-label': 'Menü: Konto und Einstellungen' }, icon('menu')) : null,
    ]),
    netzLeiste(),
    main,
  );
  document.title = `${title} · Lok-Übergabebuch`;
  window.scrollTo(0, 0);
  main.focus({ preventScroll: true });
  return main;
}

/** Zeigt an, ob Netz da ist und ob Einträge auf dem Gerät warten. */
function netzLeiste() {
  const box = h('div', { role: 'status', 'aria-live': 'polite' });
  const render = () => {
    const q = myQueue();
    const waiting = q.filter((x) => !x.error).length;
    const failed = q.filter((x) => x.error).length;
    if (failed) {
      mount(box, h('a.netz.fehler', { href: '#/warteschlange' }, icon('alert', { size: 18 }),
        `${failed} Eintrag${failed > 1 ? 'e' : ''} konnte${failed > 1 ? 'n' : ''} nicht gespeichert werden. Antippen zum Ansehen.`));
    } else if (!state.online) {
      mount(box, h('div.netz.offline', icon('offline', { size: 18 }), waiting
        ? `Kein Netz. ${waiting} Eintrag${waiting > 1 ? 'e' : ''} auf dem Gerät gespeichert, wird automatisch gesendet.`
        : 'Kein Netz. Neue Einträge werden auf dem Gerät gespeichert.'));
    } else if (waiting) {
      mount(box, h('div.netz.wartet', `${waiting} Eintrag${waiting > 1 ? 'e werden' : ' wird'} gesendet …`));
      syncQueue();
    } else {
      mount(box);
    }
  };
  render();
  const unsub = subscribe(() => (box.isConnected ? render() : unsub()));
  return box;
}

/** Fehlermeldung verständlich darstellen, mit Liste der einzelnen Punkte. */
export function errorBox(err) {
  if (err instanceof OfflineError) {
    return h('div.meldung.fehler', { role: 'alert' }, 'Keine Verbindung zum Server. Bitte später erneut versuchen.');
  }
  const details = err instanceof ApiError && Array.isArray(err.details) && err.details.length > 1
    ? h('ul', err.details.map((d) => h('li', typeof d === 'string' ? d : `${d.feld}: ${d.meldung}`)))
    : null;
  const msg = err instanceof ApiError && Array.isArray(err.details) && err.details.length > 1
    ? 'Bitte prüfen:'
    : err.message || 'Unbekannter Fehler.';
  return h('div.meldung.fehler', { role: 'alert', tabindex: '-1' }, msg, details);
}

export function hinweisBox(hinweise) {
  if (!hinweise?.length) return null;
  return h('div.meldung.hinweis', { role: 'status' }, hinweise.length === 1 ? hinweise[0] : h('ul', hinweise.map((x) => h('li', x))));
}

/**
 * Knopf, der während der Aktion gesperrt ist (kein doppeltes Absenden) und Fehler im
 * angegebenen Bereich anzeigt.
 */
export function actionButton(label, action, { cls = '', errorSlot, type = 'button' } = {}) {
  const btn = h(`button.knopf${cls ? `.${cls}` : ''}`, { type }, label);
  btn.addEventListener('click', async (ev) => {
    ev.preventDefault();
    if (btn.disabled) return;
    btn.disabled = true;
    const old = btn.textContent;
    btn.textContent = 'Bitte warten …';
    if (errorSlot) mount(errorSlot);
    try {
      await action();
    } catch (err) {
      if (errorSlot) {
        const box = errorBox(err);
        mount(errorSlot, box);
        box.scrollIntoView({ block: 'center' });
        box.focus?.();
      } else {
        console.error(err);
      }
    } finally {
      if (btn.isConnected) {
        btn.disabled = false;
        btn.textContent = old;
      }
    }
  });
  return btn;
}

/** Auswahl aus großen Knöpfen. options: [{ value, label, sub?, cls? }] */
export function choice(options, { value = null, onChange, cols = 1, name } = {}) {
  let current = value;
  const wrap = h(`div.wahl${cols === 2 ? '.zwei' : ''}`, { role: 'group', 'aria-label': name });
  const buttons = options.map((o) => {
    const b = h(`button${o.cls ? `.${o.cls}` : ''}`, { type: 'button', 'aria-pressed': String(o.value === current) },
      o.icon ? h('span.zeile-innen', icon(o.icon, { size: 20 }), o.label) : o.label, o.sub ? h('span.unter', o.sub) : null);
    b.addEventListener('click', () => {
      current = o.value;
      for (const [i, x] of buttons.entries()) x.setAttribute('aria-pressed', String(options[i].value === current));
      onChange?.(current);
    });
    return b;
  });
  wrap.append(...buttons);
  wrap.getValue = () => current;
  return wrap;
}

export function badge(kind, text) {
  return h(`span.plakette.${kind}`, text);
}

export function loading(text = 'Wird geladen …') {
  return h('p.lade', text);
}

/** Feld mit Beschriftung. Eine Fehlermarkierung verschwindet, sobald man das Feld ändert. */
export function field(labelText, input, help) {
  input.addEventListener('input', () => input.removeAttribute('aria-invalid'));
  const id = input.id || `f-${Math.random().toString(36).slice(2, 9)}`;
  input.id = id;
  return h('div', h('label', { for: id }, labelText, help ? h('span.hilfe', help) : null), input);
}
