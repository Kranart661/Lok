import type { z } from 'zod';
import { badRequest } from './errors.js';

export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) {
    throw badRequest(
      'Eingaben unvollständig oder ungültig.',
      r.error.issues.map((i) => ({ feld: i.path.join('.'), meldung: i.message })),
    );
  }
  return r.data;
}
