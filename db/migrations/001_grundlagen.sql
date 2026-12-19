-- Lok-Übergabebuch, Phase 1: Grundschema
-- Alle Zeiten als timestamptz (UTC gespeichert, Anzeige in Ortszeit erfolgt im Client).

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------------------
-- Hilfsfunktionen: Unveränderlichkeit und verkettete Prüfsummen
-- ---------------------------------------------------------------------------

-- Verhindert UPDATE, DELETE und TRUNCATE auf Tabellen, die nur anfügbar sein dürfen.
CREATE FUNCTION forbid_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Tabelle % ist nur anfügbar (append-only): % ist nicht erlaubt', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END $$;

-- Vergibt die laufende Nummer (seq) und berechnet die Prüfsumme der Zeile,
-- verkettet mit der Prüfsumme der vorherigen Zeile. Ein Advisory-Lock pro Tabelle
-- sorgt dafür, dass gleichzeitige Einfügungen streng nacheinander verkettet werden.
CREATE FUNCTION chain_hash() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  prev text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('chain:' || TG_TABLE_NAME));
  EXECUTE format('SELECT seq, hash FROM %I ORDER BY seq DESC LIMIT 1', TG_TABLE_NAME)
    INTO NEW.seq, prev;
  NEW.seq := coalesce(NEW.seq, 0) + 1;
  NEW.recorded_at := clock_timestamp();
  NEW.prev_hash := coalesce(prev, repeat('0', 64));
  NEW.hash := NULL;
  NEW.hash := encode(sha256(convert_to(
      NEW.prev_hash || '|' || (to_jsonb(NEW) - 'hash' - 'prev_hash')::text, 'UTF8')), 'hex');
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- Stammdaten
-- ---------------------------------------------------------------------------

CREATE TABLE locations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  kind        text NOT NULL CHECK (kind IN ('bahnhof', 'abstellgruppe', 'werkstatt')),
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (name, kind)
);

-- Baureihe mit den Zählerständen und der Checkliste, die bei Übernahme abgefragt werden.
CREATE TABLE loco_classes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE CHECK (length(code) BETWEEN 1 AND 40),
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  -- Erlaubte Werte: km, betriebsstunden, energie_kwh, kraftstoff_l
  counters    text[] NOT NULL DEFAULT ARRAY['km']::text[],
  -- [{ "key": "pzb", "label": "PZB geprüft" }, ...]
  checklist   jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(checklist) = 'array'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE locomotives (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number           text NOT NULL UNIQUE CHECK (length(number) BETWEEN 1 AND 40), -- z. B. EVN
  class_id         uuid NOT NULL REFERENCES loco_classes(id),
  home_location_id uuid REFERENCES locations(id),
  status           text NOT NULL DEFAULT 'einsatzbereit'
                   CHECK (status IN ('einsatzbereit', 'gesperrt', 'werkstatt')),
  active           boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Nutzer und Anmeldung
-- ---------------------------------------------------------------------------

CREATE TABLE users (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  personnel_no     text NOT NULL UNIQUE CHECK (length(personnel_no) BETWEEN 1 AND 40),
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  email            text UNIQUE CHECK (email IS NULL OR length(email) <= 254),
  role             text NOT NULL CHECK (role IN ('lokfuehrer', 'werkstatt', 'disposition', 'admin')),
  location_id      uuid REFERENCES locations(id),
  status           text NOT NULL DEFAULT 'eingeladen'
                   CHECK (status IN ('eingeladen', 'aktiv', 'deaktiviert')),
  password_hash    text,                 -- Argon2id
  totp_secret_enc  text,                 -- AES-256-GCM, Schlüssel liegt außerhalb der DB
  totp_enabled     boolean NOT NULL DEFAULT false,
  totp_last_step   bigint,               -- verhindert Wiederverwendung eines Codes
  failed_logins    integer NOT NULL DEFAULT 0,
  locked_until     timestamptz,
  last_login_at    timestamptz,
  password_changed_at timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  deactivated_at   timestamptz
);
CREATE INDEX users_name_idx ON users (lower(name));

-- Nutzer werden nie gelöscht, nur deaktiviert (Einträge bleiben zuordenbar).
CREATE TRIGGER users_no_delete BEFORE DELETE OR TRUNCATE ON users
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

CREATE TABLE sessions (
  id_hash       text PRIMARY KEY,        -- SHA-256 des Cookie-Tokens, Token selbst wird nie gespeichert
  user_id       uuid NOT NULL REFERENCES users(id),
  mfa_ok        boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  ip            inet,
  user_agent    text
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

-- Einladungs- und Passwort-Reset-Links (einmalig, zeitlich begrenzt).
CREATE TABLE user_tokens (
  token_hash  text PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id),
  purpose     text NOT NULL CHECK (purpose IN ('einladung', 'passwort_reset')),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Übergabebuch (nur anfügbar, verkettete Prüfsummen)
-- ---------------------------------------------------------------------------

CREATE TABLE logbook_entries (
  seq                 bigint NOT NULL UNIQUE,
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  locomotive_id       uuid NOT NULL REFERENCES locomotives(id),
  kind                text NOT NULL CHECK (kind IN
                        ('uebernahme', 'uebergabe', 'abstellung', 'maengelmeldung', 'werkstatt_quittung')),
  location_id         uuid NOT NULL REFERENCES locations(id),
  recorded_at         timestamptz NOT NULL,          -- Server-Zeit (maßgeblich)
  reported_at         timestamptz,                   -- vom Nutzer gemeldete Zeit, z. B. offline erfasst
  gps                 jsonb,                         -- optional { lat, lon, accuracy_m }
  counters            jsonb NOT NULL DEFAULT '{}'::jsonb,   -- { "km": 123456, ... }
  checklist           jsonb NOT NULL DEFAULT '[]'::jsonb,   -- [{ key, label, ok, note }]
  defect              jsonb,                         -- { category, urgency, description }
  defect_ref          uuid REFERENCES logbook_entries(id),  -- Quittung: welche Mängelmeldung
  defect_status       text CHECK (defect_status IN ('in_arbeit', 'behoben')),
  remarks             text CHECK (remarks IS NULL OR length(remarks) <= 4000),
  corrects_entry_id   uuid REFERENCES logbook_entries(id),  -- Nachtrag zu einem früheren Eintrag
  correction_reason   text,
  client_entry_id     uuid UNIQUE,                   -- idempotente Offline-Synchronisierung
  author_id           uuid NOT NULL REFERENCES users(id),
  author_name         text NOT NULL,                 -- Name zum Zeitpunkt des Eintrags
  author_personnel_no text NOT NULL,
  client_ip           inet,
  user_agent          text,
  prev_hash           text NOT NULL,
  hash                text NOT NULL,
  CHECK (kind <> 'maengelmeldung' OR defect IS NOT NULL),
  CHECK (kind <> 'werkstatt_quittung' OR (defect_ref IS NOT NULL AND defect_status IS NOT NULL)),
  CHECK (corrects_entry_id IS NULL OR correction_reason IS NOT NULL)
);
CREATE INDEX logbook_loco_idx ON logbook_entries (locomotive_id, seq DESC);
CREATE INDEX logbook_author_idx ON logbook_entries (author_id, seq DESC);
CREATE INDEX logbook_time_idx ON logbook_entries (recorded_at);
CREATE INDEX logbook_defect_ref_idx ON logbook_entries (defect_ref);

CREATE TRIGGER logbook_chain BEFORE INSERT ON logbook_entries
  FOR EACH ROW EXECUTE FUNCTION chain_hash();
CREATE TRIGGER logbook_append_only BEFORE UPDATE OR DELETE ON logbook_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER logbook_no_truncate BEFORE TRUNCATE ON logbook_entries
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- ---------------------------------------------------------------------------
-- Protokoll aller Aktionen (nur anfügbar, verkettete Prüfsummen)
-- ---------------------------------------------------------------------------

CREATE TABLE audit_log (
  seq          bigint NOT NULL UNIQUE,
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recorded_at  timestamptz NOT NULL,
  actor_id     uuid REFERENCES users(id),
  actor_name   text,
  action       text NOT NULL,            -- z. B. login.erfolg, nutzer.angelegt, eintrag.erstellt
  object_type  text,
  object_id    text,
  ip           inet,
  user_agent   text,
  before       jsonb,
  after        jsonb,
  prev_hash    text NOT NULL,
  hash         text NOT NULL
);
CREATE INDEX audit_actor_idx ON audit_log (actor_id, seq DESC);
CREATE INDEX audit_object_idx ON audit_log (object_type, object_id);
CREATE INDEX audit_time_idx ON audit_log (recorded_at);

CREATE TRIGGER audit_chain BEFORE INSERT ON audit_log
  FOR EACH ROW EXECUTE FUNCTION chain_hash();
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- ---------------------------------------------------------------------------
-- Prüfung der Kette: liefert jede Zeile, deren Prüfsumme oder Verkettung nicht stimmt.
-- ---------------------------------------------------------------------------

CREATE FUNCTION verify_chain(tbl regclass)
RETURNS TABLE (seq bigint, problem text)
LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN QUERY EXECUTE format($q$
    SELECT x.seq, x.problem FROM (
      SELECT t.seq,
             CASE
               WHEN t.prev_hash IS DISTINCT FROM coalesce(lag(t.hash) OVER w, repeat('0', 64))
                 THEN 'Verkettung unterbrochen'
               WHEN t.hash <> encode(sha256(convert_to(
                      t.prev_hash || '|' || (to_jsonb(t) - 'hash' - 'prev_hash')::text, 'UTF8')), 'hex')
                 THEN 'Prüfsumme stimmt nicht'
               WHEN t.seq <> row_number() OVER w
                 THEN 'Lücke in der Nummerierung'
             END AS problem
      FROM %s t
      WINDOW w AS (ORDER BY t.seq)
    ) x
    WHERE x.problem IS NOT NULL
    ORDER BY x.seq
  $q$, tbl);
END $$;
