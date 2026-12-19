import { authenticator } from 'otplib';

// Standard-TOTP (RFC 6238): 6 Ziffern, 30 Sekunden, ±1 Zeitfenster Toleranz für Uhrabweichung.
authenticator.options = { digits: 6, step: 30, window: 1 };

export function newTotpSecret(): string {
  return authenticator.generateSecret(20);
}

export function otpauthUrl(account: string, issuer: string, secret: string): string {
  return authenticator.keyuri(account, issuer, secret);
}

/**
 * Prüft einen Code und gibt das verwendete Zeitfenster zurück (oder null).
 * Ein Code, dessen Zeitfenster nicht neuer als lastStep ist, wird abgelehnt (keine Wiederverwendung).
 */
export function checkTotp(code: string, secret: string, lastStep: number | null): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const delta = authenticator.checkDelta(code, secret);
  if (delta === null) return null;
  const step = Math.floor(Date.now() / 1000 / 30) + delta;
  if (lastStep !== null && step <= lastStep) return null;
  return step;
}
