#!/usr/bin/env bash
# Stellt ein Backup in eine (leere) Datenbank wieder her und prüft es.
#
#   restore.sh <backup.dump.age> <manifest.json> <ziel-datenbank>
#
# Benötigt den privaten age-Schlüssel in BACKUP_AGE_IDENTITY (Pfad zur Schlüsseldatei).
# Prüft: Dateiprüfsumme laut Manifest, Prüfsummen-Ketten in der wiederhergestellten DB und
# ob der letzte Kettenstand dem Manifest entspricht (nichts fehlt, nichts wurde geändert).
# Exit-Code 0 nur, wenn alles stimmt.
set -euo pipefail
umask 077

FILE="${1:?Backup-Datei fehlt}"
MANIFEST="${2:?Manifest fehlt}"
TARGET_DB="${3:?Ziel-Datenbank fehlt}"
: "${BACKUP_AGE_IDENTITY:?BACKUP_AGE_IDENTITY (privater Schlüssel) fehlt}"

log() { echo "[$(date -u +%FT%TZ)] $*"; }
WORK="$(mktemp -d)"
trap 'rm -rf -- "$WORK"' EXIT

# Liest einen Wert aus dem Manifest: jget schlüssel [unterschlüssel ...]
jget() {
  python3 -I -c 'import json, sys
d = json.load(open(sys.argv[1]))
for k in sys.argv[2:]:
    d = d.get(k) if isinstance(d, dict) else None
print("" if d is None else d)' "$MANIFEST" "$@"
}

log "Prüfe Dateiprüfsumme"
EXPECTED="$(jget sha256)"
ACTUAL="$(sha256sum "$FILE" | cut -d' ' -f1)"
[ "$EXPECTED" = "$ACTUAL" ] || { echo "FEHLER: Prüfsumme stimmt nicht ($ACTUAL statt $EXPECTED)" >&2; exit 3; }

log "Entschlüssele"
age --decrypt --identity "$BACKUP_AGE_IDENTITY" --output "$WORK/db.dump" "$FILE"

log "Stelle in Datenbank ${TARGET_DB} wieder her"
pg_restore --no-owner --exit-on-error --dbname="$TARGET_DB" "$WORK/db.dump"

log "Prüfe Prüfsummen-Ketten"
PROBLEMS="$(psql -X -At -d "$TARGET_DB" -v ON_ERROR_STOP=1 -c "
  SELECT (SELECT count(*) FROM verify_chain('logbook_entries')) + (SELECT count(*) FROM verify_chain('audit_log'))")"
[ "$PROBLEMS" = "0" ] || { echo "FEHLER: ${PROBLEMS} Kettenfehler in der Wiederherstellung" >&2; exit 4; }

for tbl in logbook_entries audit_log; do
  want_seq="$(jget ketten "$tbl" seq)"; want_hash="$(jget ketten "$tbl" hash)"
  got="$(psql -X -At -d "$TARGET_DB" -c "SELECT seq || ' ' || hash FROM $tbl ORDER BY seq DESC LIMIT 1")"
  if [ -n "$want_seq" ]; then
    [ "$got" = "$want_seq $want_hash" ] || { echo "FEHLER: Kettenende von $tbl weicht vom Manifest ab" >&2; exit 5; }
  fi
done

log "Wiederherstellung erfolgreich und geprüft."
