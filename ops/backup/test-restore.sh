#!/usr/bin/env bash
# Monatlicher Test-Restore (Regel "0 Fehler" aus 3-2-1-1-0).
# Lädt den neuesten Tagesstand, stellt ihn in eine Wegwerf-Datenbank wieder her, prüft ihn
# und schreibt das Ergebnis in eine Protokolldatei. Läuft auf einem separaten Rechner, auf dem
# der private age-Schlüssel liegt, NICHT auf dem App-Server.
#
#   BACKUP_TARGET, S3_ENDPOINT_URL, AWS_*  Lesezugang zum Backup-Bucket
#   BACKUP_AGE_IDENTITY                    privater Schlüssel
#   PGHOST PGPORT PGUSER PGPASSWORD        Datenbankserver für den Test
#   RESTORE_LOG                            Protokolldatei (Standard: ./restore-tests.log)
set -euo pipefail
umask 077
HERE="$(cd "$(dirname "$0")" && pwd)"
LOGFILE="${RESTORE_LOG:-./restore-tests.log}"
DB="lokbuch_restoretest_$(date -u +%Y%m%d%H%M%S)"
WORK="$(mktemp -d)"
cleanup() { dropdb --if-exists "$DB" 2>/dev/null || true; rm -rf -- "$WORK"; }
trap cleanup EXIT

case "$BACKUP_TARGET" in
  s3://*)
    rest="${BACKUP_TARGET#s3://}"; bucket="${rest%%/*}"; prefix="${rest#"$bucket"}"; prefix="${prefix#/}"
    latest="$(aws s3api list-objects-v2 ${S3_ENDPOINT_URL:+--endpoint-url "$S3_ENDPOINT_URL"} \
      --bucket "$bucket" --prefix "${prefix:+$prefix/}taeglich/" \
      --query 'reverse(sort_by(Contents[?ends_with(Key, `.dump.age`)], &Key))[0].Key' --output text)"
    aws s3 cp ${S3_ENDPOINT_URL:+--endpoint-url "$S3_ENDPOINT_URL"} "s3://$bucket/$latest" "$WORK/b.dump.age" >/dev/null
    aws s3 cp ${S3_ENDPOINT_URL:+--endpoint-url "$S3_ENDPOINT_URL"} "s3://$bucket/${latest%.dump.age}.manifest.json" "$WORK/m.json" >/dev/null
    ;;
  file://*)
    dir="${BACKUP_TARGET#file://}"
    latest="$(ls -1 "$dir/taeglich/"*.dump.age | sort | tail -n1)"
    cp -- "$latest" "$WORK/b.dump.age"
    cp -- "${latest%.dump.age}.manifest.json" "$WORK/m.json"
    ;;
esac

createdb "$DB"
start=$(date +%s)
if "$HERE/restore.sh" "$WORK/b.dump.age" "$WORK/m.json" "$DB"; then
  echo "$(date -u +%FT%TZ) OK $(basename "$latest") Dauer $(( $(date +%s) - start ))s" >> "$LOGFILE"
else
  code=$?
  echo "$(date -u +%FT%TZ) FEHLER($code) $(basename "$latest")" >> "$LOGFILE"
  exit "$code"
fi
