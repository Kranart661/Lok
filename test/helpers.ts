import { randomBytes } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { authenticator } from 'otplib';
import { buildApp } from '../src/app.js';
import { loadConfig, type Config } from '../src/config.js';
import { createPool, type Db } from '../src/db.js';
import { encrypt } from '../src/lib/crypto.js';
import { hashPassword } from '../src/lib/password.js';
import { migrate } from '../src/migrate.js';

export const PASSWORD = 'Rangierbahnhof-Nord-42';

export interface Ctx {
  app: FastifyInstance;
  db: Db;
  cfg: Config;
}

export async function setup(): Promise<Ctx> {
  const cfg = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://postgres@localhost:5433/lokbuch_test?host=/tmp',
    APP_ORIGIN: 'https://lokbuch.test',
    APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    TRUST_PROXY_HOPS: '0',
    AUTH_RATE_LIMIT_PER_MINUTE: '1000',
  });
  const db = createPool(cfg.DATABASE_URL);
  await db.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
  await migrate(db);
  const app = await buildApp(db, cfg);
  return { app, db, cfg };
}

export async function teardown(ctx: Ctx) {
  await ctx.app.close();
  await ctx.db.end();
}

/** Kleiner HTTP-Client mit Cookie, wie ein Browser. */
export class Client {
  cookie: string | null = null;
  constructor(private ctx: Ctx) {}

  async req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<LightMyRequestResponse> {
    const res = await this.ctx.app.inject({
      method: method as 'GET',
      url,
      headers: {
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        origin: this.ctx.cfg.APP_ORIGIN,
        'user-agent': 'vitest',
        ...headers,
      },
      payload: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const set = res.cookies.find((c) => c.name === 'lokbuch_sid');
    if (set) this.cookie = set.value ? `lokbuch_sid=${set.value}` : null;
    return res;
  }
  get = (url: string) => this.req('GET', url);
  post = (url: string, body: unknown = {}) => this.req('POST', url, body);
  patch = (url: string, body: unknown) => this.req('PATCH', url, body);
}

/** Legt einen aktiven Nutzer mit Passwort und eingerichteter Authenticator-App an. */
export async function createUser(ctx: Ctx, personnelNo: string, role: string, name = `Test ${personnelNo}`) {
  const secret = authenticator.generateSecret(20);
  const { rows } = await ctx.db.query(
    `INSERT INTO users (personnel_no, name, role, status, password_hash, totp_secret_enc, totp_enabled)
     VALUES ($1, $2, $3, 'aktiv', $4, $5, true) RETURNING id`,
    [personnelNo, name, role, await hashPassword(PASSWORD), encrypt(secret, ctx.cfg.APP_ENCRYPTION_KEY)],
  );
  return { id: rows[0].id as string, personnelNo, secret, name };
}

/** Meldet einen Nutzer vollständig an (Passwort + Code) und gibt den Client zurück. */
export async function login(ctx: Ctx, user: { personnelNo: string; secret: string }): Promise<Client> {
  const c = new Client(ctx);
  const r1 = await c.post('/api/auth/login', { login: user.personnelNo, password: PASSWORD });
  if (r1.statusCode !== 200) throw new Error(`login: ${r1.statusCode} ${r1.body}`);
  const r2 = await c.post('/api/auth/totp/verify', { code: authenticator.generate(user.secret) });
  if (r2.statusCode !== 200) throw new Error(`totp: ${r2.statusCode} ${r2.body}`);
  return c;
}
