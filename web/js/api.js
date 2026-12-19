// Verbindung zum Server. Alle Anfragen laufen über diese Funktion.

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.meldung || 'Unbekannter Fehler.');
    this.status = status;
    this.code = body?.fehler;
    this.details = body?.details;
  }
}

/** Kein Netz (Funkloch): Anfrage kam gar nicht beim Server an. */
export class OfflineError extends Error {
  constructor() {
    super('Keine Verbindung zum Server.');
  }
}

let onUnauthorized = () => {};
export function setUnauthorizedHandler(fn) {
  onUnauthorized = fn;
}

export async function api(method, path, body, { quiet401 = false } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined ? { 'content-type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new OfflineError();
  }
  let data = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    if (res.status === 401 && !quiet401) onUnauthorized();
    // 502/503/504 kommen vom Proxy, wenn der Server nicht erreichbar ist
    if ([502, 503, 504].includes(res.status)) throw new OfflineError();
    throw new ApiError(res.status, data);
  }
  return data;
}

export const get = (path, opts) => api('GET', path, undefined, opts);
export const post = (path, body = {}, opts) => api('POST', path, body, opts);
export const patch = (path, body, opts) => api('PATCH', path, body, opts);
