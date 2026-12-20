// Startet die Demo-Version (Beispieldaten, ohne Datenbank) auf diesem Rechner.
// Braucht nur Node.js, kein "npm install". Aufruf: make demo  oder  node scripts/demo-server.mjs
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

await import('./build-demo.mjs');
const dir = fileURLToPath(new URL('../dist-demo/', import.meta.url));
const port = Number(process.env.PORT || 8080);
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json',
};

const server = createServer(async (req, res) => {
  try {
    let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (path.endsWith('/')) path += 'index.html';
    const file = normalize(join(dir, path));
    if (!file.startsWith(dir.endsWith(sep) ? dir : dir + sep) || !(await stat(file)).isFile()) throw new Error('nicht da');
    res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(await readFile(file));
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Nicht gefunden');
  }
});

server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE'
    ? `Port ${port} ist schon belegt. Läuft die Demo schon? Sonst anderen Port wählen, z. B. PORT=8081 make demo`
    : err.message);
  process.exit(1);
});

// Nur auf diesem Rechner erreichbar, nicht im Netzwerk.
server.listen(port, '127.0.0.1', () => {
  const url = `http://localhost:${port}/`;
  console.log(`\nDemo läuft: ${url}\nAnmelden mit L001, jedes Passwort, Code 123456. Beenden mit Strg+C.\n`);
  if (process.env.NO_BROWSER) return;
  const cmd = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch { /* Browser dann selbst öffnen */ }
});
