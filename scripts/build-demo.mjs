// Baut die Demo-Version (ohne Server, mit Beispieldaten im Browser) nach dist-demo/.
import { cpSync, rmSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = `${root}dist-demo/`;
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
for (const d of ['css', 'js', 'icons']) cpSync(`${root}web/${d}`, `${out}${d}`, { recursive: true });
for (const f of ['index.html', 'demo.js', 'mock-api.js', 'speicher.js']) cpSync(`${root}demo/${f}`, `${out}${f}`);
console.log(`Demo gebaut: ${out}`);
