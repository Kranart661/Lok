// Browser-Tests der Web-App mit echtem Chrome (Handygröße).
// Start: npm run test:e2e   (braucht Chrome unter CHROME_PATH oder /usr/bin/google-chrome)
import { existsSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { authenticator } from 'otplib';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PASSWORD, createUser, login, setup, teardown, type Ctx } from '../helpers.js';

const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';
const hasChrome = existsSync(CHROME);

let ctx: Ctx;
let browser: Browser;
let base: string;
const users: Record<string, { personnelNo: string; secret: string; id: string }> = {};
let lokId: string;
// Jeder Code darf nur einmal benutzt werden; für weitere Anmeldungen das nächste Zeitfenster nehmen.
const usedSteps: Record<string, number> = {};

beforeAll(async () => {
  if (!hasChrome) return;
  ctx = await setup();
  await ctx.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(ctx.app.server.address() as AddressInfo).port}`;
  ctx.cfg.APP_ORIGIN = base; // Herkunftsprüfung auf die Testadresse einstellen
  users.admin = await createUser(ctx, 'A001', 'admin', 'Anna Admin');
  users.lf = await createUser(ctx, 'L001', 'lokfuehrer', 'Lars Lokführer');
  users.ws = await createUser(ctx, 'W001', 'werkstatt', 'Walter Werkstatt');
  const admin = await login(ctx, users.admin);
  usedSteps[users.admin.secret] = Math.floor(Date.now() / 30000); // Code ist verbraucht
  const loc = (await admin.req('POST', '/api/locations', { name: 'Hamburg-Harburg', kind: 'bahnhof' }, { origin: base })).json().id;
  await admin.req('POST', '/api/locations', { name: 'Werkstatt Seelze', kind: 'werkstatt' }, { origin: base });
  const cls = (await admin.req('POST', '/api/loco-classes', {
    code: 'BR 185', name: 'Traxx AC', counters: ['km'],
    checklist: [{ key: 'pzb', label: 'PZB geprüft' }, { key: 'bremse', label: 'Bremsprobe durchgeführt' }],
  }, { origin: base })).json().id;
  lokId = (await admin.req('POST', '/api/locomotives', { number: '185 001-1', classId: cls, homeLocationId: loc }, { origin: base })).json().id;
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
}, 60_000);

afterAll(async () => {
  if (!hasChrome) return;
  await browser?.close();
  await teardown(ctx);
});

function freshCode(secret: string) {
  const now = Math.floor(Date.now() / 30000);
  const step = Math.max(now, (usedSteps[secret] ?? now - 1) + 1);
  usedSteps[secret] = step;
  return authenticator.clone({ epoch: step * 30000 }).generate(secret);
}

async function signIn(who: keyof typeof users, errors: string[]): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'de-DE' });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { // 401 beim Start (noch nicht angemeldet) und Netzfehler im Offline-Test sind erwartet
    if (m.type() === 'error' && !/401|ERR_INTERNET_DISCONNECTED/.test(m.text())) errors.push(m.text()); });
  await page.goto(base);
  await page.getByLabel('Personalnummer').fill(users[who]!.personnelNo);
  await page.getByLabel('Passwort', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Weiter' }).click();
  await page.getByLabel('6-stelliger Code').fill(freshCode(users[who]!.secret));
  await page.getByRole('heading', { name: /Hallo/ }).waitFor();
  return page;
}

describe.skipIf(!hasChrome)('Web-App im Browser', () => {
  it('Lokführer übernimmt eine Lok und meldet einen sperrenden Mangel; Werkstatt quittiert', async () => {
    const errors: string[] = [];
    const lf = await signIn('lf', errors);
    await lf.getByRole('link', { name: /Lok übernehmen/ }).click();
    await lf.getByRole('link', { name: /185 001-1/ }).click();
    await lf.getByRole('button', { name: 'Übernahme speichern' }).click();
    await expect.poll(() => lf.locator('.meldung.fehler').innerText()).toContain('Kilometerstand');

    await lf.getByLabel('Kilometerstand').fill('1.234.567');
    await lf.getByRole('group', { name: 'PZB geprüft' }).getByRole('button', { name: /^✓ In Ordnung/ }).click();
    await lf.getByRole('group', { name: 'Bremsprobe durchgeführt' }).getByRole('button', { name: /Nicht in Ordnung/ }).click();
    await lf.getByLabel('Hinweis zu Bremsprobe durchgeführt').fill('Bremse links schwach');
    await lf.getByRole('button', { name: 'Übernahme speichern' }).click();
    await lf.getByRole('heading', { name: 'Übernahme gespeichert' }).waitFor();

    await lf.getByRole('link', { name: /Jetzt Mangel melden/ }).click();
    await lf.getByRole('button', { name: 'Bremse' }).click();
    await lf.getByRole('button', { name: /Lok darf nicht fahren/ }).click();
    await lf.getByLabel(/Beschreibung/).fill('Bremse links zieht nicht');
    await lf.getByRole('button', { name: 'Mangel melden' }).click();
    await lf.getByRole('heading', { name: 'Mängelmeldung gespeichert' }).waitFor();
    expect(await lf.locator('.meldung.hinweis').innerText()).toContain('gesperrt');

    const { rows } = await ctx.db.query(`SELECT kind, counters, author_name FROM logbook_entries ORDER BY seq`);
    expect(rows.map((r) => r.kind)).toEqual(['uebernahme', 'maengelmeldung']);
    expect(rows[0].counters).toEqual({ km: 1234567 });
    expect(rows[0].author_name).toBe('Lars Lokführer');

    const ws = await signIn('ws', errors);
    await ws.getByRole('link', { name: /Offene Mängel: 1/ }).click();
    await ws.getByRole('link', { name: /Lok 185 001-1/ }).click();
    await ws.getByRole('button', { name: /Behoben/ }).click();
    await ws.getByLabel(/einsatzbereit/).check();
    await ws.getByRole('button', { name: 'Quittung speichern' }).click();
    await ws.getByText(/wieder einsatzbereit/).waitFor();
    const loco = await ctx.db.query('SELECT status FROM locomotives WHERE id = $1', [lokId]);
    expect(loco.rows[0].status).toBe('einsatzbereit');
    expect(errors).toEqual([]);
  });

  it('ohne Netz wird der Eintrag auf dem Gerät gespeichert und später gesendet', async () => {
    const errors: string[] = [];
    const lf = await signIn('lf', errors);
    await lf.getByRole('link', { name: /Lok abstellen/ }).first().click();
    if (await lf.getByRole('heading', { name: /Welche Lok/ }).isVisible()) {
      await lf.getByRole('link', { name: /185 001-1/ }).click();
    }
    await lf.getByRole('heading', { name: /Abstellung · Lok/ }).waitFor();
    await lf.getByLabel(/Bemerkung/).fill('Gleis 7, abgeschlossen');
    await lf.context().setOffline(true);
    await lf.getByRole('button', { name: 'Abstellung speichern' }).click();
    await lf.getByRole('heading', { name: 'Auf dem Gerät gespeichert' }).waitFor();
    const before = await ctx.db.query(`SELECT count(*)::int AS n FROM logbook_entries WHERE kind = 'abstellung'`);
    expect(before.rows[0].n).toBe(0);

    await lf.context().setOffline(false);
    await expect.poll(async () => (await ctx.db.query(`SELECT count(*)::int AS n FROM logbook_entries WHERE kind = 'abstellung'`)).rows[0].n, { timeout: 15_000 }).toBe(1);
    const { rows } = await ctx.db.query(`SELECT remarks, reported_at FROM logbook_entries WHERE kind = 'abstellung'`);
    expect(rows[0].remarks).toBe('Gleis 7, abgeschlossen');
    expect(rows[0].reported_at).not.toBeNull();
    expect(errors).toEqual([]);
  });

  it('Admin legt einen Nutzer an; dieser setzt sein Passwort und richtet den Authenticator ein', async () => {
    const errors: string[] = [];
    const admin = await signIn('admin', errors);
    await admin.getByRole('link', { name: 'Nutzer' }).click();
    await admin.getByRole('link', { name: '+ Neuer Nutzer' }).click();
    await admin.getByLabel('Name').fill('Karl Neu');
    await admin.getByLabel(/^Personalnummer/).fill('L099');
    await admin.getByRole('button', { name: 'Nutzer anlegen' }).click();
    const link = await admin.getByLabel('Link').inputValue();

    const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
    await page.goto(link);
    expect(page.url()).not.toContain('#'); // Token verschwindet aus der Adresszeile
    await page.getByLabel('Neues Passwort').fill('Lokschuppen am Morgen 7');
    await page.getByLabel('Passwort wiederholen').fill('Lokschuppen am Morgen 7');
    await page.getByRole('button', { name: 'Passwort speichern' }).click();
    await page.getByRole('link', { name: 'Zur Anmeldung' }).click();
    await page.getByLabel('Personalnummer').fill('L099');
    await page.getByLabel('Passwort', { exact: true }).fill('Lokschuppen am Morgen 7');
    await page.getByRole('button', { name: 'Weiter' }).click();
    await page.getByText('QR-Code lässt sich nicht scannen?').click();
    const secret = (await page.locator('.geheim').innerText()).replace(/\s/g, '');
    await page.getByLabel('6-stelliger Code').fill(freshCode(secret));
    await page.getByRole('button', { name: 'Einrichtung abschließen' }).click();
    await page.getByRole('heading', { name: 'Hallo Karl' }).waitFor();
    expect(errors).toEqual([]);
  });
});
