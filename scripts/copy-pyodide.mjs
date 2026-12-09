// Kopiert die Pyodide-Laufzeit nach public/pyodide/, damit GitHub Pages sie selbst ausliefert
// (keine Abhängigkeit von einem externen CDN). Läuft automatisch vor `dev` und `build`.
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'node_modules', 'pyodide');
const dest = join(root, 'public', 'pyodide');
const files = ['pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'];

mkdirSync(dest, { recursive: true });
for (const f of files) {
  const from = join(src, f);
  const to = join(dest, f);
  if (!existsSync(from)) throw new Error(`Pyodide-Datei fehlt: ${from} (npm install ausführen)`);
  if (existsSync(to) && statSync(to).size === statSync(from).size) continue;
  copyFileSync(from, to);
}
console.log('Pyodide nach public/pyodide/ kopiert');
