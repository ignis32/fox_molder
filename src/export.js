// Output files: binary STL per part, one 3MF with all parts, README, ZIP.
import JSZip from 'jszip';
import { t, getLang } from './i18n.js';

export function stlBinary({ positions, indices }, name = 'part') {
  const n = indices.length / 3;
  const buf = new ArrayBuffer(84 + n * 50);
  const dv = new DataView(buf);
  const header = `silicon-mold ${name}`.slice(0, 79);
  for (let i = 0; i < header.length; i++) dv.setUint8(i, header.charCodeAt(i) & 0x7f);
  dv.setUint32(80, n, true);
  let o = 84;
  for (let t = 0; t < n; t++) {
    const a = indices[t * 3] * 3, b = indices[t * 3 + 1] * 3, c = indices[t * 3 + 2] * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    dv.setFloat32(o, nx, true); dv.setFloat32(o + 4, ny, true); dv.setFloat32(o + 8, nz, true);
    o += 12;
    for (const v of [a, b, c]) {
      dv.setFloat32(o, positions[v], true);
      dv.setFloat32(o + 4, positions[v + 1], true);
      dv.setFloat32(o + 8, positions[v + 2], true);
      o += 12;
    }
    o += 2;
  }
  return new Uint8Array(buf);
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

export async function make3mf(parts) {
  let objects = '';
  let items = '';
  parts.forEach((p, i) => {
    const id = i + 1;
    const { positions: P, indices: T } = p;
    const verts = [];
    for (let v = 0; v < P.length; v += 3) {
      verts.push(`<vertex x="${+P[v].toFixed(4)}" y="${+P[v + 1].toFixed(4)}" z="${+P[v + 2].toFixed(4)}"/>`);
    }
    const tris = [];
    for (let t = 0; t < T.length; t += 3) tris.push(`<triangle v1="${T[t]}" v2="${T[t + 1]}" v3="${T[t + 2]}"/>`);
    objects += `<object id="${id}" name="${esc(t(p.name))}" type="model"><mesh><vertices>${verts.join('')}</vertices><triangles>${tris.join('')}</triangles></mesh></object>\n`;
    items += `<item objectid="${id}"/>`;
  });
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="ru-RU" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
<metadata name="Application">silicon-mold</metadata>
<resources>
${objects}</resources>
<build>${items}</build>
</model>`;
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`,
  );
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`,
  );
  zip.file('3D/3dmodel.model', model);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

export function readme({ modelName, params, prep, result }) {
  const L = [];
  L.push(t('readme.title', { name: modelName }), '');
  L.push(t('readme.type', { type: t(`readme.typeName.${params.type}`) }), '');
  L.push(t('readme.created', { date: new Date().toLocaleString(getLang()) }), '');
  L.push(t('readme.model'));
  const [x, y, z] = prep.size.map((v) => Math.round(v * 10) / 10);
  L.push(t('readme.size', { x, y, z }));
  L.push(t('readme.volume', { ml: Math.round(prep.volume / 100) / 10 }));
  L.push(t('readme.orient', { o: params.orientationLabel, s: params.scale }), '');
  L.push(t('readme.params'));
  for (const [label, value] of result.stats) L.push(`- ${t(label)}: ${t(value)}`);
  for (const n of result.notes) L.push(`- ${t(n)}`);
  L.push('');
  if (result.warnings.length) {
    L.push(t('readme.warnings'));
    for (const w of result.warnings) L.push(`- ${t(w)}`);
    L.push('');
  }
  L.push(t('readme.files'));
  for (const p of result.parts) L.push(`- \`${p.file}\` — ${t(p.name)}`);
  L.push(t('readme.file3mf'), '');
  L.push(t(`readme.guide.${params.type}`), '');
  return L.join('\n');
}

export async function makeZip(ctx) {
  const zip = new JSZip();
  for (const p of ctx.result.parts) zip.file(p.file, stlBinary(p, p.file));
  zip.file('mold.3mf', await make3mf(ctx.result.parts));
  zip.file('README.md', readme(ctx));
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
}

export function download(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
