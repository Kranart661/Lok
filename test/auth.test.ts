import { authenticator } from 'otplib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, PASSWORD, createUser, login, setup, teardown, type Ctx } from './helpers.js';

let ctx: Ctx;
beforeAll(async () => { ctx = await setup(); });
afterAll(async () => { await teardown(ctx); });

describe('Anmeldung', () => {
  it('Einladung annehmen, Authenticator einrichten, anmelden', async () => {
    const admin = await createUser(ctx, 'A001', 'admin');
    const a = await login(ctx, admin);
    const created = await a.post('/api/users', { personnelNo: 'L100', name: 'Erika Muster', role: 'lokfuehrer' });
    expect(created.statusCode).toBe(201);
    const token = created.json().einladung.link.split('#')[1];

    const anon = new Client(ctx);
    // Vor dem Annehmen der Einladung ist keine Anmeldung möglich
    expect((await anon.post('/api/auth/login', { login: 'L100', password: PASSWORD })).statusCode).toBe(401);
    // Zu kurzes Passwort wird abgelehnt
    expect((await anon.post('/api/auth/token', { token, password: 'kurz' })).statusCode).toBe(400);
    expect((await anon.post('/api/auth/token', { token, password: PASSWORD })).statusCode).toBe(200);
    // Link ist nur einmal gültig
    expect((await anon.post('/api/auth/token', { token, password: PASSWORD })).statusCode).toBe(400);

    const c = new Client(ctx);
    const r1 = await c.post('/api/auth/login', { login: 'l100', password: PASSWORD });
    expect(r1.json()).toEqual({ schritt: 'authenticator_einrichten' });
    // Ohne zweiten Faktor kein Zugriff
    expect((await c.get('/api/auth/me')).statusCode).toBe(401);
    const setupRes = await c.post('/api/auth/totp/setup');
    expect(setupRes.json().otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
    const secret = setupRes.json().secret;
    expect((await c.post('/api/auth/totp/verify', { code: '000000' })).statusCode).toBe(401);
    expect((await c.post('/api/auth/totp/verify', { code: authenticator.generate(secret) })).statusCode).toBe(200);
    const me = await c.get('/api/auth/me');
    expect(me.statusCode).toBe(200);
    expect(me.json().name).toBe('Erika Muster');

    // Geheimnisse landen nie in der Antwort der Nutzerverwaltung
    const list = await a.get('/api/users?q=erika');
    expect(list.json().gesamt).toBe(1);
    expect(JSON.stringify(list.json())).not.toMatch(/password_hash|totp_secret/);

    expect((await c.post('/api/auth/logout')).statusCode).toBe(200);
    expect((await c.get('/api/auth/me')).statusCode).toBe(401);
  });

  it('derselbe Code kann nicht zweimal verwendet werden', async () => {
    const u = await createUser(ctx, 'L200', 'lokfuehrer');
    const code = authenticator.generate(u.secret);
    const c1 = new Client(ctx);
    await c1.post('/api/auth/login', { login: 'L200', password: PASSWORD });
    expect((await c1.post('/api/auth/totp/verify', { code })).statusCode).toBe(200);
    const c2 = new Client(ctx);
    await c2.post('/api/auth/login', { login: 'L200', password: PASSWORD });
    expect((await c2.post('/api/auth/totp/verify', { code })).statusCode).toBe(401);
  });

  it('sperrt das Konto nach 5 Fehlversuchen', async () => {
    await createUser(ctx, 'L300', 'lokfuehrer');
    const c = new Client(ctx);
    for (let i = 0; i < 5; i++) {
      expect((await c.post('/api/auth/login', { login: 'L300', password: 'falsches-passwort' })).statusCode).toBe(401);
    }
    // Auch das richtige Passwort hilft während der Sperre nicht
    expect((await c.post('/api/auth/login', { login: 'L300', password: PASSWORD })).statusCode).toBe(423);
    const { rows } = await ctx.db.query(`SELECT action FROM audit_log WHERE action LIKE 'login.%' ORDER BY seq`);
    expect(rows.map((r) => r.action)).toContain('login.gesperrt');
  });

  it('gibt bei unbekanntem Nutzer dieselbe Meldung wie bei falschem Passwort', async () => {
    const c = new Client(ctx);
    const unknown = await c.post('/api/auth/login', { login: 'gibtsnicht', password: 'egal-egal-egal' });
    const wrong = await c.post('/api/auth/login', { login: 'L200', password: 'egal-egal-egal' });
    expect(unknown.statusCode).toBe(401);
    expect(unknown.json().meldung).toBe(wrong.json().meldung);
  });

  it('lehnt schreibende Anfragen von fremder Herkunft ab (CSRF)', async () => {
    const c = new Client(ctx);
    const res = await c.req('POST', '/api/auth/login', { login: 'x', password: 'y' }, { origin: 'https://boese.example' });
    expect(res.statusCode).toBe(403);
    const form = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'content-type': 'text/plain' }, payload: 'x' });
    expect(form.statusCode).toBe(415);
  });

  it('setzt Sicherheits-Header', async () => {
    const res = await new Client(ctx).get('/health');
    expect(res.headers['strict-transport-security']).toContain('max-age=');
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
});

describe('Begrenzung der Anmeldeversuche', () => {
  it('drosselt viele Versuche von derselben IP', async () => {
    const strict = await setup();
    const { buildApp } = await import('../src/app.js');
    const app = await buildApp(strict.db, { ...strict.cfg, AUTH_RATE_LIMIT_PER_MINUTE: 3 });
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'content-type': 'application/json' }, payload: '{"login":"x","password":"y"}' });
      codes.push(r.statusCode);
    }
    expect(codes).toEqual([401, 401, 401, 429]);
    await app.close();
    await teardown(strict);
  });
});
