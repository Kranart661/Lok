#!/usr/bin/env bash
# Tägliches Vollbackup des Lok-Übergabebuchs.
#
#  1. pg_dump der Datenbank (komprimiert, Custom-Format)
#  2. Verschlüsselung mit age an einen ÖFFENTLICHEN Schlüssel. Der private Schlüssel liegt offline
#     (Tresor/Passwortmanager). Ein Angreifer auf dem Server kann Backups daher weder lesen noch
#     sinnvoll fälschen, ohne dass der Test-Restore es bemerkt.
#  3. Upload in einen Objektspeicher in einem zweiten deutschen Rechenzentrum mit Object Lock
#     (COMPLIANCE-Modus): Bis zum Ablauf der Sperre kann niemand das Backup löschen oder
#     überschreiben, auch nicht mit den Zugangsdaten dieses Servers oder als Konto-Admin.
#  4. Aufbewahrung je Stufe über eigene Präfixe:
#       taeglich/     jeden Tag,            gesperrt 3 Tage    (= die letzten 3 Tagesstände)
#       woechentlich/ jeden Sonntag,        gesperrt 28 Tage   (= 4 Wochenstände)
#       monatlich/    am Monatsletzten,     gesperrt 365 Tage  (= 12 Monatsstände)
#     Nach Ablauf der Sperre löscht eine Lifecycle-Regel des Buckets den Stand automatisch
#     (siehe lifecycle.json). Dieser Server hat kein Löschrecht.
#  5. Ein Manifest mit Prüfsumme der Datei und dem letzten Stand der Prüfsummen-Ketten wird
#     mitgesichert. Damit lässt sich später auch erkennen, ob am Ende der Kette Einträge fehlen.
#
# Konfiguration über Umgebungsvariablen (z. B. aus /etc/lokbuch/backup.env):
#   PGHOST PGPORT PGUSER PGDATABASE PGPASSWORD  Zugang zur Datenbank (nur Leserechte nötig)
#   BACKUP_AGE_RECIPIENT   öffentlicher age-Schlüssel (age1...)
#   BACKUP_TARGET          s3://bucket/pfad   oder   file:///verzeichnis (nur für Tests)
#   S3_ENDPOINT_URL        Endpunkt des Objektspeichers (z. B. https://fsn1.your-objectstorage.com)
#   AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY   Zugang NUR mit PutObject-Recht (siehe iam-policy.json)
#   BACKUP_DATE            optional, YYYY-MM-DD (für Tests); Standard: heute (UTC)
set -euo pipefail
umask 077

: "${BACKUP_AGE_RECIPIENT:?BACKUP_AGE_RECIPIENT fehlt}"
: "${BACKUP_TARGET:?BACKUP_TARGET fehlt}"
: "${PGDATABASE:?PGDATABASE fehlt}"

DAY="${BACKUP_DATE:-$(date -u +%F)}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
NAME="lokbuch-${DAY}-${STAMP}"
WORK="$(mktemp -d)"
trap 'rm -rf -- "$WORK"' EXIT

log() { echo "[$(date -u +%FT%TZ)] $*"; }

# --- Stufen bestimmen -------------------------------------------------------
TIERS=("taeglich:3")
if [ "$(date -u -d "$DAY" +%u)" = "7" ]; then TIERS+=("woechentlich:28"); fi
if [ "$(date -u -d "$DAY +1 day" +%d)" = "01" ]; then TIERS+=("monatlich:365"); fi

# --- 1. Dump ----------------------------------------------------------------
log "Erstelle Dump von ${PGDATABASE}"
pg_dump --format=custom --compress=6 --no-owner --file="$WORK/$NAME.dump"

# Kettenstand für das Manifest (Anker außerhalb der Datenbank)
HEADS="$(psql -X -At -v ON_ERROR_STOP=1 -c "
  SELECT json_build_object(
    'logbook_entries', (SELECT json_build_object('seq', seq, 'hash', hash) FROM logbook_entries ORDER BY seq DESC LIMIT 1),
    'audit_log',       (SELECT json_build_object('seq', seq, 'hash', hash) FROM audit_log ORDER BY seq DESC LIMIT 1))")"

# --- 2. Verschlüsseln -------------------------------------------------------
age --encrypt --recipient "$BACKUP_AGE_RECIPIENT" --output "$WORK/$NAME.dump.age" "$WORK/$NAME.dump"
rm -f -- "$WORK/$NAME.dump"
SHA="$(sha256sum "$WORK/$NAME.dump.age" | cut -d' ' -f1)"
SIZE="$(stat -c %s "$WORK/$NAME.dump.age")"
cat > "$WORK/$NAME.manifest.json" <<JSON
{"datei":"$NAME.dump.age","sha256":"$SHA","bytes":$SIZE,"tag":"$DAY","erstellt":"$STAMP","ketten":$HEADS}
JSON

# --- 3./4. Hochladen je Stufe ----------------------------------------------
upload() { # upload <datei> <ziel-schlüssel> <sperrtage>
  local file="$1" key="$2" days="$3"
  case "$BACKUP_TARGET" in
    s3://*)
      local rest="${BACKUP_TARGET#s3://}" bucket prefix until
      bucket="${rest%%/*}"; prefix="${rest#"$bucket"}"; prefix="${prefix#/}"
      until="$(date -u -d "+${days} days" +%Y-%m-%dT%H:%M:%SZ)"
      aws s3api put-object \
        ${S3_ENDPOINT_URL:+--endpoint-url "$S3_ENDPOINT_URL"} \
        --bucket "$bucket" --key "${prefix:+$prefix/}$key" --body "$file" \
        --checksum-algorithm SHA256 \
        --object-lock-mode COMPLIANCE --object-lock-retain-until-date "$until" >/dev/null
      ;;
    file://*)
      local dir="${BACKUP_TARGET#file://}"
      mkdir -p "$dir/$(dirname "$key")"
      cp -- "$file" "$dir/$key"
      ;;
    *) echo "Unbekanntes BACKUP_TARGET: $BACKUP_TARGET" >&2; exit 1 ;;
  esac
}

for t in "${TIERS[@]}"; do
  tier="${t%%:*}"; days="${t##*:}"
  log "Lade Stufe ${tier} hoch (gesperrt ${days} Tage)"
  upload "$WORK/$NAME.dump.age" "$tier/$NAME.dump.age" "$days"
  upload "$WORK/$NAME.manifest.json" "$tier/$NAME.manifest.json" "$days"
done

log "Backup fertig: $NAME (${SIZE} Bytes, sha256 ${SHA})"
