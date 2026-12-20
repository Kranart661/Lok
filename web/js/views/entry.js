// Formulare für Einträge: Übernahme, Übergabe, Abstellung, Mängelmeldung, Nachtrag, Werkstatt-Quittung.
import { ApiError, get, patch } from '../api.js';
import {
  CATEGORY_LABEL, COUNTER_LABEL, DEFECT_STATUS_LABEL, KIND_LABEL, STATUS_LABEL, URGENCY,
  formatDate, formatNumber, h, mount, parseNumber,
} from '../dom.js';
import { loadLocations, loadOverview, state, submitEntry } from '../store.js';
import { actionButton, badge, choice, errorBox, field, go, hinweisBox, loading, page } from '../ui.js';
import { entryItem } from './home.js';
import { icon } from '../icons.js';

const SAVE_LABEL = {
  uebernahme: 'Übernahme speichern',
  uebergabe: 'Übergabe speichern',
  abstellung: 'Abstellung speichern',
  maengelmeldung: 'Mangel melden',
};

/** Standort-Auswahl, vorbelegt mit dem wahrscheinlichsten Ort. */
function locationSelect(locations, preselect) {
  const sel = h('select', { required: true },
    h('option', { value: '' }, 'Bitte wählen …'),
    locations.filter((l) => l.active).map((l) => h('option', { value: l.id }, l.name)),
  );
  if (preselect && locations.some((l) => l.id === preselect)) sel.value = preselect;
  return sel;
}

/**
 * Formular für einen neuen Eintrag oder einen Nachtrag.
 * original: der zu korrigierende Eintrag (bei Nachtrag)
 */
export async function entryFormView(kind, lokId, original = null) {
  const title = original ? `Nachtrag: ${KIND_LABEL[kind]}` : KIND_LABEL[kind];
  const main = page({ title, back: original ? '#/meine' : `#/waehlen/${kind}` }, loading());
  let overview, locations, open = [];
  try {
    [overview, locations] = await Promise.all([loadOverview(), loadLocations()]);
    open = await get(`/api/locomotives/${lokId}/open-defects`).catch(() => []);
  } catch (e) {
    mount(main, errorBox(e));
    return;
  }
  const lok = overview.find((l) => l.id === lokId);
  if (!lok) {
    mount(main, errorBox(new Error('Lok nicht gefunden.')));
    return;
  }

  const err = h('div');
  const parts = [];
  const read = []; // Funktionen, die ihren Teil zum Eintrag beitragen oder Fehler melden

  parts.push(h('h1', `Lok ${lok.number}`), h('p.unterzeile', title));

  // Warnung bei gesperrter Lok und offene Mängel vor der Übernahme
  if (!original && kind === 'uebernahme' && lok.status !== 'einsatzbereit') {
    parts.push(h('div.meldung.fehler', { role: 'alert' },
      `Achtung: Diese Lok ist „${STATUS_LABEL[lok.status]}“. Bitte vor Fahrtantritt mit der Disposition klären.`));
  }
  if (!original && (kind === 'uebernahme' || kind === 'maengelmeldung') && open.length) {
    parts.push(h('details.karte', { open: kind === 'uebernahme' },
      h('summary', h('strong', `Offene Mängel an dieser Lok: ${open.length}`)),
      h('ul.verlauf', open.map((d) => entryItem(d))),
    ));
  }

  // Standort
  const preLoc = original?.location_id ?? lok.last_location_id ?? state.me.location_id ?? lok.home_location_id;
  const loc = locationSelect(locations, preLoc);
  parts.push(field(kind === 'abstellung' ? 'Wo steht die Lok?' : 'Standort', loc));
  read.push((body, problems) => {
    if (!loc.value) { problems.push('Bitte den Standort wählen.'); loc.setAttribute('aria-invalid', 'true'); }
    else { loc.removeAttribute('aria-invalid'); body.locationId = loc.value; }
  });

  // Zählerstände
  if (kind === 'uebernahme' || kind === 'uebergabe') {
    parts.push(h('h2', 'Zählerstände'));
    for (const c of lok.class_counters) {
      const meta = COUNTER_LABEL[c] ?? { label: c, unit: '' };
      const last = lok.last_counters?.[c];
      const input = h('input', { inputmode: 'decimal', autocomplete: 'off', enterkeyhint: 'next' });
      if (original?.counters?.[c] !== undefined) input.value = String(original.counters[c]).replace('.', ',');
      parts.push(h('div',
        h('label', { for: (input.id = `z-${c}`) }, meta.label, last !== undefined ? h('span.hilfe', `Zuletzt: ${formatNumber(last)} ${meta.unit}`) : null),
        h('div.einheit', input, h('span', meta.unit)),
      ));
      read.push((body, problems) => {
        const v = parseNumber(input.value);
        if (v === null) { problems.push(`Bitte ${meta.label} eintragen.`); input.setAttribute('aria-invalid', 'true'); }
        else if (Number.isNaN(v) || v < 0) { problems.push(`${meta.label}: bitte eine Zahl eingeben.`); input.setAttribute('aria-invalid', 'true'); }
        else { input.removeAttribute('aria-invalid'); (body.counters ??= {})[c] = v; }
      });
    }
  }

  // Checkliste bei Übernahme: jeder Punkt einzeln, bewusst ohne „alles in Ordnung“-Knopf
  let checklistNotOk = false;
  if (kind === 'uebernahme' && lok.class_checklist.length) {
    parts.push(h('h2', 'Prüfung vor Fahrtantritt'));
    const items = lok.class_checklist.map((item) => {
      const prev = original?.checklist?.find((c) => c.key === item.key);
      const note = h('input', { placeholder: 'Was ist nicht in Ordnung?', 'aria-label': `Hinweis zu ${item.label}` });
      if (prev?.note) note.value = prev.note;
      const noteWrap = h('div', { hidden: prev?.ok !== false }, note);
      const c = choice(
        [{ value: true, label: 'In Ordnung', icon: 'check', cls: 'ja' }, { value: false, label: 'Nicht in Ordnung', icon: 'x', cls: 'nein' }],
        { cols: 2, name: item.label, value: prev ? prev.ok : null, onChange: (v) => { noteWrap.hidden = v !== false; if (v === false) note.focus(); } },
      );
      const box = h('div.pruefpunkt', h('div.name', item.label), c, noteWrap);
      parts.push(box);
      return { item, c, note, box };
    });
    read.push((body, problems) => {
      body.checklist = [];
      checklistNotOk = false;
      for (const { item, c, note, box } of items) {
        const v = c.getValue();
        if (v === null) { problems.push(`Prüfung: „${item.label}“ fehlt.`); box.dataset.fehlt = '1'; continue; }
        delete box.dataset.fehlt;
        if (!v) checklistNotOk = true;
        body.checklist.push({ key: item.key, ok: v, ...(note.value.trim() && !v ? { note: note.value.trim() } : {}) });
      }
    });
  }

  // Mangel
  if (kind === 'maengelmeldung') {
    const prev = original?.defect;
    parts.push(h('h2', 'Was ist betroffen?'));
    const cat = choice(Object.entries(CATEGORY_LABEL).map(([value, label]) => ({ value, label })), { value: prev?.category ?? null, name: 'Bereich' });
    parts.push(cat);
    parts.push(h('h2', 'Wie dringend?'));
    const urg = choice(Object.entries(URGENCY).map(([value, u]) => ({ value, label: u.label, sub: u.hint, cls: value === 'sperrend' ? 'nein' : '' })), { value: prev?.urgency ?? null, name: 'Dringlichkeit' });
    parts.push(urg);
    const desc = h('textarea', { maxlength: '4000', placeholder: 'z. B. Bremse zieht beim Anfahren nach links' });
    if (prev?.description) desc.value = prev.description;
    parts.push(field('Beschreibung', desc, 'Was genau ist passiert oder aufgefallen?'));
    read.push((body, problems) => {
      if (!cat.getValue()) problems.push('Bitte wählen, was betroffen ist.');
      if (!urg.getValue()) problems.push('Bitte die Dringlichkeit wählen.');
      if (desc.value.trim().length < 3) { problems.push('Bitte den Mangel kurz beschreiben.'); desc.setAttribute('aria-invalid', 'true'); }
      else desc.removeAttribute('aria-invalid');
      body.defect = { category: cat.getValue(), urgency: urg.getValue(), description: desc.value.trim() };
    });
  }

  // Bemerkung
  const remarks = h('textarea', { maxlength: '4000', placeholder: 'optional' });
  if (original?.remarks) remarks.value = original.remarks;
  parts.push(field('Bemerkung', remarks, kind === 'uebergabe' ? 'Was muss der Nächste wissen?' : undefined));
  read.push((body) => { if (remarks.value.trim()) body.remarks = remarks.value.trim(); });

  // Grund bei Nachtrag
  if (original) {
    const reason = h('textarea', { maxlength: '1000', placeholder: 'z. B. Kilometerstand vertippt' });
    parts.unshift(h('div.meldung.hinweis', 'Der ursprüngliche Eintrag bleibt erhalten. Dein Nachtrag wird darunter angezeigt.'));
    parts.push(field('Grund für den Nachtrag', reason));
    read.push((body, problems) => {
      if (reason.value.trim().length < 3) { problems.push('Bitte den Grund für den Nachtrag angeben.'); reason.setAttribute('aria-invalid', 'true'); }
      else { reason.removeAttribute('aria-invalid'); body.correctionReason = reason.value.trim(); body.correctsEntryId = original.id; }
    });
  }

  const save = actionButton(original ? 'Nachtrag speichern' : SAVE_LABEL[kind], async () => {
    const body = { locomotiveId: lokId, kind };
    const problems = [];
    for (const fn of read) fn(body, problems);
    if (problems.length) throw new ApiError(400, { meldung: problems[0], details: problems });
    const res = await submitEntry(body, `${KIND_LABEL[kind]} Lok ${lok.number}`);
    successView(kind, lok, res, checklistNotOk);
  }, { cls: kind === 'maengelmeldung' ? 'gefahr' : '', errorSlot: err });

  mount(main, ...parts, err, h('div.knoepfe', save));
}

function successView(kind, lok, res, checklistNotOk) {
  const onDevice = res.gespeichert === 'geraet';
  const entry = res.antwort?.eintrag;
  page({ title: 'Gespeichert', back: '#/start' },
    h('div.erfolg',
      h(`div.haken${onDevice ? '.geraet' : ''}`, icon(onDevice ? 'hourglass' : 'check', { size: 40 })),
      h('h1', onDevice ? 'Auf dem Gerät gespeichert' : `${KIND_LABEL[kind]} gespeichert`),
      res.abgemeldet ? h('p', 'Du wurdest wegen längerer Pause automatisch abgemeldet. Der Eintrag ist auf dem Gerät gespeichert und wird nach der Anmeldung gesendet.') : null,
      res.abgemeldet ? null : h('p', onDevice
        ? 'Gerade kein Netz. Der Eintrag wird automatisch gesendet, sobald wieder Verbindung besteht. Die App kann dafür offen bleiben oder später wieder geöffnet werden.'
        : `Lok ${lok.number} · ${formatDate(entry?.recorded_at)}`),
    ),
    hinweisBox(res.antwort?.hinweise),
    res.abgemeldet ? h('div.knoepfe', h('a.knopf', { href: '/' }, 'Jetzt anmelden')) : h('div.knoepfe',
      checklistNotOk ? h('a.knopf.gefahr', { href: `#/eintrag/maengelmeldung/${lok.id}` }, icon('alert', { size: 20 }), 'Jetzt Mangel melden') : null,
      kind === 'uebernahme' ? h('a.knopf.zweit', { href: `#/eintrag/maengelmeldung/${lok.id}` }, 'Weiteren Mangel melden') : null,
      h('a.knopf', { href: '#/start' }, 'Zur Startseite'),
    ),
  );
}

export async function correctionView(entryId) {
  const main = page({ title: 'Nachtrag', back: '#/meine' }, loading());
  try {
    const { eintrag } = await get(`/api/entries/${entryId}`);
    if (eintrag.author_id !== state.me.id) throw new Error('Nachträge kann nur schreiben, wer den Eintrag verfasst hat.');
    await entryFormView(eintrag.kind, eintrag.locomotive_id, eintrag);
  } catch (e) {
    mount(main, errorBox(e));
  }
}

// ---- Werkstatt ---------------------------------------------------------------

export async function workshopView() {
  const main = page({ title: 'Offene Mängel' }, loading());
  try {
    const open = await get('/api/open-defects');
    mount(main,
      h('h1', `Offene Mängel (${open.length})`),
      open.length ? h('ul.liste', open.map((d) => h('li', h('a.zeile', { href: `#/quittung/${d.id}` },
        h('div.haupt',
          h('strong', `Lok ${d.locomotive_number}: ${CATEGORY_LABEL[d.defect.category]}`),
          h('span', d.defect.description),
          h('span.leise.klein', ` · ${formatDate(d.recorded_at)} · ${d.author_name}`),
        ),
        h('div', badge(d.defect.urgency, URGENCY[d.defect.urgency].label), h('br'), badge(d.aktueller_status, DEFECT_STATUS_LABEL[d.aktueller_status])),
        h('span.pfeil', icon('chevron', { size: 20 })),
      )))) : h('div.meldung.ok', 'Keine offenen Mängel.'),
    );
  } catch (e) {
    mount(main, errorBox(e));
  }
}

export async function acknowledgeView(defectId) {
  const main = page({ title: 'Mangel quittieren', back: '#/werkstatt' }, loading());
  let data, locations, overview;
  try {
    [data, locations, overview] = await Promise.all([get(`/api/entries/${defectId}`), loadLocations(), loadOverview()]);
  } catch (e) {
    mount(main, errorBox(e));
    return;
  }
  const d = data.eintrag;
  const lok = overview.find((l) => l.id === d.locomotive_id);
  const current = data.quittungen.at(-1)?.defect_status ?? 'offen';
  const err = h('div');
  const status = choice([
    { value: 'in_arbeit', label: 'In Arbeit', icon: 'wrench', sub: 'Wird gerade bearbeitet' },
    { value: 'behoben', label: 'Behoben', icon: 'check', sub: 'Mangel ist beseitigt', cls: 'ja' },
  ], { cols: 2, name: 'Status', value: null });
  const werkstattLoc = locations.find((l) => l.kind === 'werkstatt' && l.active);
  const loc = locationSelect(locations, state.me.location_id ?? werkstattLoc?.id ?? d.location_id);
  const remarks = h('textarea', { maxlength: '4000', placeholder: 'z. B. Bremsklotz getauscht' });
  const release = h('input', { type: 'checkbox', id: 'freigeben' });
  const releaseWrap = h('div', { hidden: true },
    h('label.ankreuzen', { for: 'freigeben' }, release, 'Lok danach wieder als „einsatzbereit“ freigeben'));
  status.addEventListener('click', () => { releaseWrap.hidden = !(status.getValue() === 'behoben' && lok?.status !== 'einsatzbereit'); });

  const save = actionButton('Quittung speichern', async () => {
    const problems = [];
    if (!status.getValue()) problems.push('Bitte den Status wählen.');
    if (!loc.value) problems.push('Bitte den Standort wählen.');
    if (problems.length) throw new ApiError(400, { meldung: problems[0], details: problems });
    const res = await submitEntry({
      locomotiveId: d.locomotive_id, kind: 'werkstatt_quittung', locationId: loc.value,
      defectRef: d.id, defectStatus: status.getValue(), ...(remarks.value.trim() ? { remarks: remarks.value.trim() } : {}),
    }, `Quittung Lok ${d.locomotive_number}`);
    let released = false;
    if (release.checked && !releaseWrap.hidden && res.gespeichert === 'server') {
      await patch(`/api/locomotives/${d.locomotive_id}`, { status: 'einsatzbereit' });
      released = true;
    }
    page({ title: 'Gespeichert', back: '#/werkstatt' },
      h('div.erfolg', h(`div.haken${res.gespeichert === 'geraet' ? '.geraet' : ''}`, icon(res.gespeichert === 'geraet' ? 'hourglass' : 'check', { size: 40 })), h('h1', res.gespeichert === 'geraet' ? 'Auf dem Gerät gespeichert' : 'Quittung gespeichert'),
        released ? h('p', `Lok ${d.locomotive_number} ist wieder einsatzbereit.`) : null),
      h('div.knoepfe', h('a.knopf', { href: '#/werkstatt' }, 'Zurück zu den offenen Mängeln')),
    );
  }, { cls: 'ok', errorSlot: err });

  mount(main,
    h('h1', `Lok ${d.locomotive_number}`),
    h('p', lok ? badge(lok.status, STATUS_LABEL[lok.status]) : null, ' Mangel: ', badge(current, DEFECT_STATUS_LABEL[current])),
    h('ul.verlauf', entryItem(d), data.quittungen.map((q) => entryItem(q))),
    h('h2', 'Neuer Stand'),
    status,
    field('Standort', loc),
    field('Bemerkung', remarks, 'Was wurde gemacht?'),
    releaseWrap,
    err,
    h('div.knoepfe', save),
  );
}

export { go };
