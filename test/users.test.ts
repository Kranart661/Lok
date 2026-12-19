import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createUser, login, setup, teardown, type Client, type Ctx } from './helpers.js';

let ctx: Ctx;
let admin: Client;
let adminId: string;
beforeAll(async () => {
  ctx = await setup();
  const a = await createUser(ctx, 'A001', 'admin', 'Anna Admin');
  adminId = a.id;
  admin = await login(ctx, a);
});
afterAll(async () => { await teardown(ctx); });

describe('Nutzerverwaltung (CRUD)', () => {
  it('legt an, liest, ändert und deaktiviert', async () => {
    const res = await admin.post('/api/users', { personnelNo: 'W10', name: 'Walter Werkstatt', email: 'walter@example.de', role: 'werkstatt' });
    expect(res.statusCode).toBe(201);
    const id = res.json().nutzer.id;
    expect(res.json().nutzer.status).toBe('eingeladen');

    expect((await admin.post('/api/users', { personnelNo: 'W10', name: 'Doppelt', role: 'werkstatt' })).statusCode).toBe(409);

    const one = await admin.get(`/api/users/${id}`);
    expect(one.json().email).toBe('walter@example.de');

    const upd = await admin.patch(`/api/users/${id}`, { role: 'disposition', email: null });
    expect(upd.json().role).toBe('disposition');
    expect(upd.json().email).toBeNull();

    const filtered = await admin.get('/api/users?role=disposition');
    expect(filtered.json().nutzer.map((u: { id: string }) => u.id)).toEqual([id]);

    const del = await admin.post(`/api/users/${id}/deactivate`);
    expect(del.json().status).toBe('deaktiviert');
    // Echtes Löschen ist nicht möglich, auch nicht direkt in der Datenbank
    expect((await admin.req('DELETE', `/api/users/${id}`)).statusCode).toBe(400);
    await expect(ctx.db.query('DELETE FROM users WHERE id = $1', [id])).rejects.toThrow(/append-only|nicht erlaubt/);

    const re = await admin.post(`/api/users/${id}/reactivate`);
    expect(re.json().status).toBe('eingeladen');

    const audit = await admin.get(`/api/audit?objectType=nutzer&objectId=${id}`);
    const actions = audit.json().eintraege.map((e: { action: string }) => e.action);
    expect(actions).toEqual(['nutzer.reaktiviert', 'nutzer.deaktiviert', 'nutzer.geaendert', 'nutzer.angelegt']);
    const changed = audit.json().eintraege.find((e: { action: string }) => e.action === 'nutzer.geaendert');
    expect(changed.before.role).toBe('werkstatt');
    expect(changed.after.role).toBe('disposition');
    expect(changed.actor_name).toBe('Anna Admin');
    expect(changed.user_agent).toBe('vitest');
  });

  it('deaktivieren beendet laufende Sitzungen sofort', async () => {
    const u = await createUser(ctx, 'L50', 'lokfuehrer');
    const c = await login(ctx, u);
    expect((await c.get('/api/auth/me')).statusCode).toBe(200);
    await admin.post(`/api/users/${u.id}/deactivate`);
    expect((await c.get('/api/auth/me')).statusCode).toBe(401);
  });

  it('schützt den letzten Admin und das eigene Konto', async () => {
    expect((await admin.post(`/api/users/${adminId}/deactivate`)).statusCode).toBe(409);
    expect((await admin.patch(`/api/users/${adminId}`, { role: 'lokfuehrer' })).statusCode).toBe(409);
  });

  it('Passwort- und 2FA-Reset', async () => {
    const u = await createUser(ctx, 'L60', 'lokfuehrer');
    const c = await login(ctx, u);
    const r = await admin.post(`/api/users/${u.id}/password-reset`);
    expect(r.json().resetLink.link).toContain('/passwort-setzen#');
    expect((await c.get('/api/auth/me')).statusCode).toBe(401);
    const t = await admin.post(`/api/users/${u.id}/totp-reset`);
    expect(t.json().totp_enabled).toBe(false);
  });

  it('nur Admins dürfen Nutzer verwalten', async () => {
    const u = await createUser(ctx, 'L70', 'lokfuehrer');
    const c = await login(ctx, u);
    expect((await c.get('/api/users')).statusCode).toBe(403);
    expect((await c.post('/api/users', { personnelNo: 'X', name: 'X', role: 'admin' })).statusCode).toBe(403);
    expect((await c.get('/api/audit')).statusCode).toBe(403);
  });
});
