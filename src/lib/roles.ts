// Vorläufige Rollen bis zum Rollenkonzept. Rechte werden immer serverseitig geprüft.
export const ROLES = ['lokfuehrer', 'werkstatt', 'disposition', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export const ENTRY_KINDS = ['uebernahme', 'uebergabe', 'abstellung', 'maengelmeldung', 'werkstatt_quittung'] as const;
export type EntryKind = (typeof ENTRY_KINDS)[number];

/** Welche Rolle welche Eintragsarten anlegen darf. */
export const MAY_CREATE: Record<Role, readonly EntryKind[]> = {
  lokfuehrer: ['uebernahme', 'uebergabe', 'abstellung', 'maengelmeldung'],
  werkstatt: ['abstellung', 'maengelmeldung', 'werkstatt_quittung'],
  disposition: [],
  admin: [],
};

/** Lokstatus ändern (einsatzbereit / gesperrt / Werkstatt). */
export const MAY_SET_LOCO_STATUS: readonly Role[] = ['werkstatt', 'admin'];
