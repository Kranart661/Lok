import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(3000),
  HOST: z.string().default('127.0.0.1'),
  DATABASE_URL: z.string().min(1),
  // Öffentliche Adresse der App, z. B. https://lokbuch.example.de (für Origin-Prüfung und Links)
  APP_ORIGIN: z.url(),
  // 32 Byte, Base64. Verschlüsselt die Authenticator-Geheimnisse. Getrennt von der DB aufbewahren.
  APP_ENCRYPTION_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, {
    message: 'APP_ENCRYPTION_KEY muss 32 Byte (Base64) lang sein',
  }),
  // Anzahl vertrauenswürdiger Proxys vor der App (für die echte Client-IP)
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(1),
  SESSION_IDLE_MINUTES: z.coerce.number().int().positive().default(30),
  SESSION_MAX_HOURS: z.coerce.number().int().positive().default(12),
  LOGIN_MAX_FAILURES: z.coerce.number().int().positive().default(5),
  LOGIN_LOCK_MINUTES: z.coerce.number().int().positive().default(15),
  // Anmeldeversuche pro IP und Minute (zusätzlich zur Kontosperre)
  AUTH_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(10),
  INVITE_VALID_HOURS: z.coerce.number().int().positive().default(72),
  TOTP_ISSUER: z.string().default('Lok-Übergabebuch'),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Ungültige Konfiguration:\n${msg}`);
  }
  return parsed.data;
}
