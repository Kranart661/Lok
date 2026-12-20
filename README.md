# Lok-Übergabebuch

Digitales Übergabebuch für Triebfahrzeuge: Web-App für Handy, Tablet und PC mit Anmeldung,
Nutzerverwaltung, Stammdaten, Übergabebuch-Einträgen, unveränderlichem Protokoll und Backups.

## Demo auf dem eigenen PC starten

Die Demo läuft mit Beispieldaten im Browser, ohne Datenbank und ohne `npm install`.
Nötig sind nur [Git](https://git-scm.com/) und [Node.js](https://nodejs.org/) (Version 20 oder neuer).

Einmalig herunterladen:

```
git clone https://github.com/Kranart661/Lok.git
cd Lok
```

Danach jedes Mal, um den neuesten Stand zu holen und die Demo zu starten:

- **Windows:** Doppelklick auf `demo.cmd`
- **Mac und Linux:** `make demo`
- **Überall:** `git pull` und dann `npm run demo`

Der Browser öffnet sich mit `http://localhost:8080`. Anmelden mit **L001**, jedes Passwort und
jeder 6-stellige Code (z. B. 123456) geht. Über die gelbe Leiste oben wechselt man die Rolle.
Beenden mit Strg+C im Fenster. Die Demo ist nur auf diesem Rechner erreichbar.
Ist Port 8080 belegt: `PORT=8081 make demo` (Windows: vorher `set PORT=8081`).

## Web-App (Ordner `web/`)

Läuft im Browser und lässt sich wie eine App auf den Startbildschirm legen. Kein Build-Schritt,
keine fremden Skripte: alles kommt vom eigenen Server (strenge Content-Security-Policy).

| Wer | Was die App bietet |
|---|---|
| Lokführer | Startseite mit großen Kacheln: Lok übernehmen, Mangel melden, Lok übergeben, Lok abstellen. Lok per Suche oder QR-Code im Führerstand. Übernahme mit Zählerständen und Prüfpunkten, jeder Punkt einzeln „In Ordnung / Nicht in Ordnung“. Offene Mängel der Lok werden vor der Übernahme angezeigt. Eigene Einträge mit Nachtrag. |
| Werkstatt | Liste offener Mängel, dringendste zuerst. Quittieren mit „In Arbeit“ oder „Behoben“ und Freigabe der Lok. |
| Disposition | Übersicht aller Loks mit Status, offenen Mängeln und letztem Eintrag. |
| Verwaltung | Nutzer anlegen (Einladungslink zum Weitergeben), Rollen, Passwort- und Authenticator-Reset, Sperren aufheben. Loks, Baureihen mit Prüfpunkten, Standorte. QR-Codes zum Ausdrucken. Protokoll und Prüfung des Manipulationsschutzes. |

Bedienung für den Führerstand: Schrift 18 px, Knöpfe mindestens 48 px hoch, hoher Kontrast, Tag- und
Nachtmodus, Schriftgröße einstellbar, klare Fehlermeldungen direkt am Feld, Bestätigungsseite nach jedem Speichern.

Ohne Netz: Die App startet aus dem Zwischenspeicher, Einträge werden auf dem Gerät gespeichert und
automatisch gesendet, sobald wieder Verbindung besteht (doppeltes Senden ist ausgeschlossen). Auf geteilten
Geräten werden Einträge nur unter dem Namen der Person gesendet, die sie erfasst hat. Läuft die Sitzung ab,
während ein Formular offen ist, geht nichts verloren: Der Eintrag wird nach der Anmeldung gesendet.

Ausprobieren mit Beispieldaten:

```bash
npm run seed-demo   # legt Loks, Standorte und 5 Demo-Personen an und zeigt deren Authenticator-Schlüssel
npm run dev         # dann http://localhost:3000 öffnen
```

## Technik

| Baustein | Wahl | Warum |
|---|---|---|
| Sprache | TypeScript auf Node.js 22 | eine Sprache für Server und spätere Web-App |
| Web-Server | Fastify 5 | schnell, ausgereift, gute Sicherheits-Plugins |
| Datenbank | PostgreSQL 16 | Transaktionen, Trigger für Unveränderlichkeit, bewährt für 10 Jahre Daten |
| Passwörter | Argon2id | aktuelle Empfehlung von OWASP und BSI |
| Zweiter Faktor | TOTP (Authenticator-App, RFC 6238) | Pflicht für alle Nutzer |
| Backups | pg_dump + age + Objektspeicher mit Object Lock | Ransomware kann Backups weder löschen noch lesen |

## Schnellstart (Entwicklung)

```bash
npm install
cp .env.example .env          # DATABASE_URL, APP_ORIGIN, APP_ENCRYPTION_KEY setzen
npm run migrate
npm run create-admin -- A001 "Vorname Nachname"   # gibt einen Einladungslink aus
npm run dev
```

Tests brauchen eine leere PostgreSQL-Datenbank (`TEST_DATABASE_URL`, Standard: Port 5433):

```bash
npm test          # 20 Tests: Anmeldung, Nutzerverwaltung, Einträge, Manipulationsschutz
npm run test:e2e  # 3 Browser-Tests mit Chrome: Übernahme bis Quittung, Funkloch, neuer Nutzer
npm run typecheck
```

## Was umgesetzt ist

### Anmeldung (eigenes Login-System)
- Personalnummer oder E-Mail plus Passwort, danach 6-stelliger Code aus der Authenticator-App. Ohne Code kein Zugriff.
- Neue Nutzer bekommen einen Einladungslink (72 Stunden gültig, einmalig) und setzen ihr Passwort selbst.
  Bei der ersten Anmeldung richten sie die Authenticator-App per QR-Code ein (`otpauthUrl`).
- Passwortregeln: mindestens 12 Zeichen, nicht Name oder Personalnummer, keine verbreiteten Passwörter.
- Sperre nach 5 Fehlversuchen für 15 Minuten, zusätzlich höchstens 10 Anmeldeversuche pro IP und Minute.
- Ein Code kann nicht zweimal benutzt werden. Unbekannte Nutzer und falsche Passwörter bekommen dieselbe Meldung.
- Sitzung: HttpOnly-Cookie (`__Host-`, Secure, SameSite=Strict), Abmeldung nach 30 Minuten Inaktivität, spätestens nach 12 Stunden.
  Im Cookie steht nur ein Zufallswert, in der Datenbank nur dessen SHA-256.
- Schutz gegen CSRF (Herkunftsprüfung, nur JSON), Sicherheits-Header (HSTS, CSP, nosniff, kein Framing).

### Nutzerverwaltung (CRUD, nur Admin)
| Aktion | Endpunkt |
|---|---|
| Anlegen (mit Einladungslink) | `POST /api/users` |
| Lesen, Suche und Filter | `GET /api/users?q=&role=&status=`, `GET /api/users/:id` |
| Ändern (Stammdaten, Rolle) | `PATCH /api/users/:id` |
| Löschen = Deaktivieren | `POST /api/users/:id/deactivate`, `.../reactivate` |
| Passwort zurücksetzen | `POST /api/users/:id/password-reset` |
| Authenticator zurücksetzen | `POST /api/users/:id/totp-reset` |
| Sperre aufheben | `POST /api/users/:id/unlock` |

Nutzer werden nie gelöscht (die Datenbank verbietet es), damit Einträge über 10 Jahre zuordenbar bleiben.
Deaktivieren, Rollenwechsel und Resets beenden laufende Sitzungen sofort. Der letzte Admin ist geschützt.

### Stammdaten
Standorte (`/api/locations`), Baureihen mit Zählern und Checkliste (`/api/loco-classes`), Loks (`/api/locomotives`).
Lesen dürfen alle Angemeldeten, ändern nur Admins. Die Werkstatt darf den Lokstatus setzen.

### Übergabebuch
`POST /api/entries` mit den Arten Übernahme, Übergabe, Abstellung, Mängelmeldung, Werkstatt-Quittung.

- Pflichtfelder je Baureihe: Zählerstände bei Übernahme und Übergabe, vollständige Checkliste bei Übernahme.
- Jeder Eintrag speichert Server-Zeit, gemeldete Zeit (offline erfasst, höchstens 7 Tage alt), Ort, optional GPS,
  Verfasser mit Name und Personalnummer zum Zeitpunkt, IP-Adresse und Gerät.
- Offline-Synchronisierung: Das Gerät vergibt `clientEntryId`; doppeltes Senden legt nichts doppelt an.
- Ein sperrender Mangel sperrt die Lok sofort. Die Werkstatt quittiert mit „in Arbeit“ oder „behoben“.
  Offene Mängel einer Lok: `GET /api/locomotives/:id/open-defects`.
- Korrekturen sind Nachträge des Verfassers mit Grund; der Originaleintrag bleibt unverändert.
- Hinweise statt Fehler, wo der Betrieb nicht blockiert werden darf (z. B. Zählerstand niedriger als zuletzt).
- Suche: `GET /api/entries?locomotiveId=&authorId=&kind=&from=&to=&before=`.

Vorläufige Rechte bis zum Rollenkonzept (`src/lib/roles.ts`):

| Rolle | darf eintragen | darf lesen |
|---|---|---|
| Lokführer | Übernahme, Übergabe, Abstellung, Mängelmeldung | alle Einträge (für die Übernahme nötig) |
| Werkstatt | Abstellung, Mängelmeldung, Quittung; Lokstatus | alle Einträge |
| Disposition | nichts | alle Einträge |
| Admin | keine Einträge; Nutzer, Stammdaten, Protokoll | alles |

### Unveränderliches Protokoll
- Übergabebuch (`logbook_entries`) und Protokoll (`audit_log`) sind nur anfügbar. Datenbank-Trigger verbieten
  UPDATE, DELETE und TRUNCATE, und die App-Rolle hat zusätzlich keine Rechte dazu (`ops/db-roles.sql`).
- Jede Zeile trägt eine SHA-256-Prüfsumme, verkettet mit der vorherigen Zeile. Wer mit Superuser-Rechten
  die Trigger abschaltet und etwas ändert, fällt bei der Prüfung auf: `GET /api/integrity` oder `npm run verify-chain`
  (Exit-Code 2 bei Manipulation, für das Monitoring).
- Das Protokoll erfasst Anmeldungen, Fehlversuche, Sperren, jede Nutzer- und Stammdatenänderung mit vorher/nachher
  sowie jeden Eintrag. Passwort-Hashes und Schlüssel werden nie protokolliert.

## Backups (3-2-1-1-0)

| Datei | Zweck |
|---|---|
| `ops/backup/backup.sh` | tägliches Backup: Dump, Verschlüsselung, Upload mit Object Lock |
| `ops/backup/restore.sh` | Wiederherstellung mit Prüfung von Dateiprüfsumme, Ketten und Kettenende |
| `ops/backup/test-restore.sh` | monatlicher Test-Restore mit Protokoll |
| `ops/backup/lifecycle.json` | automatisches Löschen nach Ablauf (Bucket-Regel) |
| `ops/backup/iam-policy.json` | Zugang des Servers: nur hochladen, nie löschen |
| `ops/backup/lokbuch-backup.{service,timer}` | Zeitplan, täglich 02:30 UTC |
| `ops/backup/pgbackrest.conf` | laufende WAL-Sicherung für Wiederherstellung auf die Minute |

Aufbewahrung wie entschieden: **3 Tagesstände, 4 Wochenstände (Sonntag), 12 Monatsstände (Monatsletzter)**.
Jeder Stand ist im COMPLIANCE-Modus gesperrt, bis er abgelöst wird; danach löscht die Lifecycle-Regel ihn.

Warum das gegen Ransomware hilft:
1. Der Server hat für den Backup-Speicher nur ein Schreibrecht, kein Löschrecht. Object Lock verhindert Löschen auch für Konto-Admins.
2. Verschlüsselt wird an einen öffentlichen Schlüssel. Der private Schlüssel liegt offline; der Server kann alte Backups nicht lesen.
3. Jedes Backup enthält ein Manifest mit dem letzten Stand der Prüfsummen-Ketten. Beim Restore fällt auf, wenn Einträge fehlen oder geändert wurden.

Einrichtung des Objektspeichers (einmalig, mit einem Admin-Zugang, nicht vom App-Server):
1. Bucket `lokbuch-backup` in einem zweiten deutschen Rechenzentrum mit **Object Lock** anlegen (geht nur beim Anlegen; schaltet Versionierung ein).
2. `lifecycle.json` als Lifecycle-Regel setzen (`BACKUP_TARGET=s3://lokbuch-backup/lokbuch`).
3. Zugang für den Server mit `iam-policy.json` anlegen.
4. `age-keygen -o lokbuch-backup.key` auf einem sicheren Rechner; den öffentlichen Schlüssel (`age1…`) als `BACKUP_AGE_RECIPIENT` eintragen,
   die Schlüsseldatei offline an zwei Orten aufbewahren.

Lokal getestet: Stufenwahl (Sonntag + Monatsletzter ergibt alle drei Stufen), Verschlüsselung, Restore mit Kettenprüfung,
und dass ein abweichendes Kettenende im Manifest den Restore als fehlerhaft meldet.

## Betrieb

`docker-compose.yml` zeigt den Aufbau: PostgreSQL, App (nur lesendes Dateisystem, ohne Root-Rechte) und Caddy für HTTPS.
In Produktion laufen Migrationen getrennt mit der Owner-Rolle (`npm run migrate`), die App selbst darf das Schema nicht ändern.
`APP_ENCRYPTION_KEY` verschlüsselt die Authenticator-Geheimnisse und muss getrennt von DB und Backups aufbewahrt werden.

## Offen für die nächsten Schritte
- Test mit 2 bis 3 Lokführern im echten Betrieb, danach Feinschliff.
- Rollen- und Rechtekonzept (die Tabelle oben ist vorläufig).
- E-Mail-Versand der Einladungslinks (bis dahin gibt die Verwaltung den Link weiter).
- Fotos zu Mängeln (Ablage im Objektspeicher).
- Löschkonzept nach 10 Jahren: Löschen alter Einträge muss die Prüfsummen-Kette erhalten (z. B. Anker-Eintrag).
- Konkreten Hosting-Anbieter in Deutschland wählen, Penetrationstest vor dem Start.
