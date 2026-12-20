# Kurzbefehle. Für die Demo reicht Node.js (Version 20 oder neuer).

.PHONY: demo demo-start update

## Neuesten Stand holen und Demo starten (http://localhost:8080)
demo: update demo-start

## Demo starten, ohne vorher zu aktualisieren
demo-start:
	node scripts/demo-server.mjs

## Neuesten Stand von GitHub holen
update:
	git pull --ff-only
