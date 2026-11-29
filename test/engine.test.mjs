// Runs the mold engine in Node on simple shapes: node test/engine.test.mjs
import Module from 'manifold-3d';
import { createEngine } from '../src/mold.js';

const wasm = await Module();
wasm.setup();
const eng = createEngine(wasm);

function meshOf(m) {
  const g = m.getMesh();
  return { positions: new Float32Array(g.vertProperties), indices: new Uint32Array(g.triVerts) };
}
const shapes = {
  sphere: wasm.Manifold.sphere(20, 64),
  torus: wasm.CrossSection.circle(6, 32).translate([18, 0]).revolve(64).rotate([90, 0, 0]),
  cubeCyl: wasm.Manifold.cube([30, 20, 15]).add(wasm.Manifold.cylinder(25, 6, 3).translate([10, 10, 15])),
};
const configs = [
  { type: 'two', wall: 10, pour: 8, vent: true, lip: true, closure: 'clamps', layout: 'open', partingMode: 'auto' },
  { type: 'two', wall: 5, pour: 8, vent: true, ventD: 2, lip: true, closure: 'bolts', boltMount: 'ears', earPos: 'bed', earH: 10, boltOffset: 1, boltMargin: 2, nutSide: 'top', cornerR: 6, layout: 'open', partingMode: 'auto' },
  { type: 'two', wall: 5, pour: 8, vent: true, ventD: 2, lip: true, closure: 'bolts', boltMount: 'ears', earPos: 'parting', earH: 10, boltOffset: 1, nutSide: 'top', cornerR: 12, layout: 'open', partingMode: 'auto' },
  { type: 'two', wall: 10, pour: 8, vent: true, lip: true, closure: 'bolts', nutSide: 'top', boltOffset: 3, earH: 10, earPos: 'bed', cornerR: 4, layout: 'open', partingMode: 'auto' },
  { type: 'two', wall: 10, pour: 8, vent: true, lip: true, closure: 'bolts', boltMount: 'box', nutSide: 'top', cornerR: 4, layout: 'open', partingMode: 'auto' },
  { type: 'two', wall: 10, pour: 8, vent: true, lip: true, closure: 'bolts', earPos: 'full', earH: 10, nutSide: 'top', layout: 'open', partingMode: 'auto' },
  { type: 'two', wall: 10, pour: 8, vent: true, lip: true, closure: 'bolts', nutSide: 'bottom', boltOffset: -4, earH: 0, cornerR: 0, layout: 'open', partingMode: 'auto' },
  { type: 'two', wall: 10, pour: 8, vent: true, lip: true, closure: 'bolts', nutSide: 'top', ventD: 3, boltOffset: 3, boltMargin: 2, earH: 10, earPos: 'parting', cornerR: 4, edgeR: 2, layout: 'assembled', partingMode: 'auto' },
  { type: 'two', wall: 10, pour: 8, vent: false, lip: false, closure: 'bands', layout: 'open', partingMode: 'manual', partingZ: 5 },
  { type: 'kit', wall: 8, pour: 8, kitShape: 'box', layout: 'open' },
  { type: 'kit', wall: 8, pour: 8, kitShape: 'round', layout: 'assembled' },
  { type: 'kit', wall: 8, pour: 8, kitShape: 'outline', layout: 'open' },
  { type: 'tray', rows: 2, cols: 3, gap: 4, floor: 3, rim: 6, cornerR: 5, edgeR: 2 },
];
let fail = 0;
for (const [name, m] of Object.entries(shapes)) {
  eng.load([meshOf(m)]);
  const prep = eng.prepare({ orientation: 'asis', scale: 100 });
  console.log(`\n== ${name}: size ${prep.size.map((v) => v.toFixed(1)).join('×')} auto parting ${prep.autoParting.toFixed(2)}`);
  for (const c of configs) {
    const t0 = Date.now();
    try {
      const r = eng.build(c);
      const desc = r.parts.map((p) => `${p.file}:${p.indices.length / 3}tri vol=${(p.volume / 1000).toFixed(1)}ml`).join(', ');
      const bad = r.parts.filter((p) => !(p.volume > 0));
      if (bad.length) { fail++; console.log('  EMPTY PART', bad.map((b) => b.file)); }
      // Each part must round-trip into a valid manifold.
      for (const p of r.parts) {
        const mm = new wasm.Manifold(new wasm.Mesh({ numProp: 3, vertProperties: p.positions, triVerts: p.indices }));
        if (mm.status() !== 'NoError') { fail++; console.log('  NOT MANIFOLD', p.file, mm.status()); }
        mm.delete();
      }
      console.log(`  ${c.type}/${c.closure || c.kitShape || ''}/${c.layout || ''} ${Date.now() - t0}ms: ${desc}`);
      if (r.warnings.length) console.log('   warn:', r.warnings.join(' | '));
      if (r.notes.length) console.log('   note:', r.notes.join(' | '));
      console.log('   stats:', JSON.stringify(r.stats));
    } catch (e) {
      fail++;
      console.log('  FAILED', c.type, e.stack);
    }
  }
}
console.log(fail ? `\n${fail} failures` : '\nall ok');
process.exit(fail ? 1 : 0);
