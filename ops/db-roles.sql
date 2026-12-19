-- Datenbankrollen für den Betrieb (einmalig als Superuser ausführen).
-- Trennung: lokbuch_owner besitzt das Schema und führt Migrationen aus,
-- lokbuch_app ist die Rolle der laufenden Anwendung, lokbuch_backup liest nur.
-- Auch wenn die Anwendung kompromittiert wird, kann sie Übergabebuch und Protokoll
-- weder ändern noch löschen: dafür fehlen ihr die Rechte, zusätzlich zu den Triggern.

CREATE ROLE lokbuch_owner LOGIN PASSWORD 'CHANGE_ME';
CREATE ROLE lokbuch_app LOGIN PASSWORD 'CHANGE_ME';
CREATE ROLE lokbuch_backup LOGIN PASSWORD 'CHANGE_ME';

CREATE DATABASE lokbuch OWNER lokbuch_owner;
\connect lokbuch
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO lokbuch_app, lokbuch_backup;
ALTER SCHEMA public OWNER TO lokbuch_owner;

-- Nach der ersten Migration (als lokbuch_owner: npm run migrate) ausführen:
-- GRANT SELECT, INSERT, UPDATE ON locations, loco_classes, locomotives, users TO lokbuch_app;
-- GRANT SELECT, INSERT, UPDATE, DELETE ON sessions, user_tokens TO lokbuch_app;
-- GRANT SELECT, INSERT ON logbook_entries, audit_log TO lokbuch_app;   -- kein UPDATE/DELETE/TRUNCATE
-- GRANT SELECT ON schema_migrations TO lokbuch_app;
-- GRANT EXECUTE ON FUNCTION verify_chain(regclass) TO lokbuch_app;
-- GRANT SELECT ON ALL TABLES IN SCHEMA public TO lokbuch_backup;
