import argon2 from 'argon2';

// Argon2id mit den Mindestwerten der OWASP-Empfehlung (19 MiB, 2 Durchläufe) und etwas Reserve.
const OPTIONS = { type: argon2.argon2id, memoryCost: 65536, timeCost: 3, parallelism: 1 } as const;

// Wird geprüft, wenn ein Nutzer nicht existiert, damit die Antwortzeit nichts verrät.
let dummyHash: string | null = null;

export async function hashPassword(pw: string): Promise<string> {
  return argon2.hash(pw, OPTIONS);
}

export async function verifyPassword(hash: string | null, pw: string): Promise<boolean> {
  if (!hash) {
    dummyHash ??= await argon2.hash('dummy-passwort-zum-zeitausgleich', OPTIONS);
    await argon2.verify(dummyHash, pw).catch(() => false);
    return false;
  }
  return argon2.verify(hash, pw).catch(() => false);
}

const COMMON = new Set([
  'passwort1234', 'password1234', '123456789012', 'qwertzuiopü', 'lokfuehrer123', 'lokführer123',
  'eisenbahn123', 'sommer2026!!', 'winter2026!!', 'willkommen123',
]);

/** Passwortregeln nach BSI/NIST: Länge vor Komplexität, keine naheliegenden Passwörter. */
export function passwordProblems(pw: string, ctx: { personnelNo: string; name: string }): string[] {
  const problems: string[] = [];
  if (pw.length < 12) problems.push('Das Passwort muss mindestens 12 Zeichen lang sein.');
  if (pw.length > 128) problems.push('Das Passwort darf höchstens 128 Zeichen lang sein.');
  const lower = pw.toLowerCase();
  if (COMMON.has(lower)) problems.push('Dieses Passwort ist zu verbreitet.');
  if (ctx.personnelNo && lower.includes(ctx.personnelNo.toLowerCase())) {
    problems.push('Das Passwort darf die Personalnummer nicht enthalten.');
  }
  for (const part of ctx.name.toLowerCase().split(/\s+/)) {
    if (part.length >= 4 && lower.includes(part)) {
      problems.push('Das Passwort darf den eigenen Namen nicht enthalten.');
      break;
    }
  }
  if (/^(.)\1+$/.test(pw)) problems.push('Das Passwort darf nicht aus einem einzigen Zeichen bestehen.');
  return problems;
}
