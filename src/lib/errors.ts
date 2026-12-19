export class HttpError extends Error {
  constructor(
    public statusCode: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const badRequest = (msg: string, details?: unknown) => new HttpError(400, 'ungueltig', msg, details);
export const unauthorized = (msg = 'Bitte anmelden.') => new HttpError(401, 'nicht_angemeldet', msg);
export const forbidden = (msg = 'Keine Berechtigung.') => new HttpError(403, 'keine_berechtigung', msg);
export const notFound = (msg = 'Nicht gefunden.') => new HttpError(404, 'nicht_gefunden', msg);
export const conflict = (msg: string) => new HttpError(409, 'konflikt', msg);
