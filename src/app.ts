import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { HttpError } from './lib/errors.js';
import { registerSession } from './lib/session.js';
import { auditRoutes } from './routes/audit.js';
import { authRoutes } from './routes/auth.js';
import { entryRoutes } from './routes/entries.js';
import { masterdataRoutes } from './routes/masterdata.js';
import { userRoutes } from './routes/users.js';

export async function buildApp(db: Db, cfg: Config): Promise<FastifyInstance> {
  const app = Fastify({
    logger:
      cfg.NODE_ENV === 'test'
        ? false
        : {
            level: 'info',
            // Cookies und Zugangsdaten niemals ins Log schreiben
            redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
          },
    // Nur die konfigurierte Anzahl Proxys vor der App für die Client-IP berücksichtigen
    trustProxy: (_addr: string, hop: number) => hop < cfg.TRUST_PROXY_HOPS,
    bodyLimit: 256 * 1024,
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
      },
    },
    hsts: { maxAge: 63072000, includeSubDomains: true, preload: true },
    referrerPolicy: { policy: 'no-referrer' },
  });
  await app.register(cookie);
  await app.register(rateLimit, { max: 300, timeWindow: '1 minute' });

  // Nur JSON annehmen (verhindert CSRF über einfache Formulare mit text/plain)
  app.removeContentTypeParser('text/plain');

  // API-Antworten nie zwischenspeichern; Dateien der Web-App bei jedem Laden auf Aktualität prüfen
  app.addHook('onSend', async (req, reply) => {
    reply.header('Cache-Control', req.url.startsWith('/api/') ? 'no-store' : 'no-cache');
  });

  registerSession(app, db, cfg);

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      return reply.code(err.statusCode).send({ fehler: err.code, meldung: err.message, details: err.details });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 429) {
      return reply.code(429).send({ fehler: 'zu_viele_anfragen', meldung: 'Zu viele Anfragen. Bitte kurz warten.' });
    }
    if (status && status >= 400 && status < 500) {
      return reply.code(status).send({ fehler: 'ungueltig', meldung: 'Ungültige Anfrage.' });
    }
    req.log.error(err);
    return reply.code(500).send({ fehler: 'intern', meldung: 'Interner Fehler. Bitte erneut versuchen.', anfrage: req.id });
  });

  app.get('/health', async () => {
    await db.query('SELECT 1');
    return { ok: true };
  });

  authRoutes(app, db, cfg);
  userRoutes(app, db, cfg);
  masterdataRoutes(app, db, cfg);
  entryRoutes(app, db);
  auditRoutes(app, db);

  // Web-App (statische Dateien, ohne Build-Schritt)
  const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../web');
  await app.register(fastifyStatic, { root: webRoot, index: 'index.html', cacheControl: false });
  app.setNotFoundHandler((req, reply) => {
    if (req.method === 'GET' && !req.url.startsWith('/api/')) return reply.sendFile('index.html');
    return reply.code(404).send({ fehler: 'nicht_gefunden', meldung: 'Nicht gefunden.' });
  });
  return app;
}
