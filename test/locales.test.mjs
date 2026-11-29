// Every locale must have the same keys as en.json, and every key the code uses must exist.
// node test/locales.test.mjs
import { readFileSync, readdirSync } from 'fs';

const dir = new URL('../src/locales/', import.meta.url);
const load = (f) => JSON.parse(readFileSync(new URL(f, dir), 'utf8'));
const base = load('en.json');
const baseKeys = Object.keys(base).filter((k) => k !== '_meta');
let fail = 0;

for (const f of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
  const d = load(f);
  const missing = baseKeys.filter((k) => !(k in d));
  const extra = Object.keys(d).filter((k) => k !== '_meta' && !(k in base));
  if (!d._meta?.name) { fail++; console.log(`${f}: no _meta.name`); }
  if (missing.length) { fail++; console.log(`${f}: missing`, missing); }
  if (extra.length) { fail++; console.log(`${f}: not in en.json`, extra); }
  // Placeholders must match the English text.
  for (const k of baseKeys) {
    if (!(k in d)) continue;
    const ph = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((x) => x[1]).sort().join(',');
    if (ph(base[k]) !== ph(d[k])) { fail++; console.log(`${f}: ${k} placeholders differ`); }
  }
}

// Keys referenced in the source.
const src = new URL('../src/', import.meta.url);
const code = ['main.js', 'mold.js', 'export.js', 'loaders.js'].map((f) => readFileSync(new URL(f, src), 'utf8')).join('\n')
  + readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const used = new Set([
  ...[...code.matchAll(/data-i18n(?:-title)?="([\w.]+)"/g)].map((x) => x[1]),
  ...[...code.matchAll(/\b(?:t|m|engineError|setStatus)\(\s*'([\w.]+)'/g)].map((x) => x[1]),
  ...[...code.matchAll(/\['(stat\.[\w.]+)'/g)].map((x) => x[1]),
]);
for (const prefix of ['hint', 'readme.typeName', 'readme.guide']) for (const t of ['two', 'kit', 'tray']) used.add(`${prefix}.${t}`);
const unknown = [...used].filter((k) => !(k in base));
if (unknown.length) { fail++; console.log('keys used in code but missing in en.json:', unknown); }

console.log(fail ? `${fail} locale problems` : `locales ok (${readdirSync(dir).length} files, ${baseKeys.length} keys, ${used.size} used)`);
process.exit(fail ? 1 : 0);
