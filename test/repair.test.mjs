// Breaks good meshes in typical ways and checks that repair() returns a solid
// of about the right volume. node test/repair.test.mjs
import Module from 'manifold-3d';
import { repair, analyze, joinMeshes } from '../src/repair.js';

const wasm = await Module();
wasm.setup();
const { Manifold, CrossSection } = wasm;

const arrays = (m) => {
  const g = m.getMesh();
  return { positions: new Float32Array(g.vertProperties), indices: new Uint32Array(g.triVerts) };
};
// Triangle soup like an STL: every triangle has its own three vertices.
const soup = ({ positions: P, indices: T }) => {
  const out = new Float32Array(T.length * 3);
  for (let i = 0; i < T.length; i++) out.set(P.subarray(T[i] * 3, T[i] * 3 + 3), i * 3);
  return { positions: out, indices: Uint32Array.from({ length: T.length }, (_, i) => i) };
};
const dropTris = (a, pred) => {
  const T = [];
  for (let t = 0; t < a.indices.length; t += 3) if (!pred(t / 3, a)) T.push(a.indices[t], a.indices[t + 1], a.indices[t + 2]);
  return { positions: a.positions, indices: Uint32Array.from(T) };
};
const flipTris = (a, pred) => {
  const T = Uint32Array.from(a.indices);
  for (let t = 0; t < T.length; t += 3) if (pred(t / 3)) [T[t + 1], T[t + 2]] = [T[t + 2], T[t + 1]];
  return { positions: a.positions, indices: T };
};
const centroidZ = (a, t) => (a.positions[a.indices[t * 3] * 3 + 2] + a.positions[a.indices[t * 3 + 1] * 3 + 2] + a.positions[a.indices[t * 3 + 2] * 3 + 2]) / 3;
const jitter = (a, eps) => ({ positions: a.positions.map((v) => v + (Math.random() - 0.5) * eps), indices: a.indices });

const sphere = arrays(Manifold.sphere(20, 96));
const duck = arrays(
  Manifold.sphere(20, 64).scale([1.3, 1, 0.8]).add(Manifold.sphere(11, 48).translate([16, 0, 18])).trimByPlane([0, 0, 1], -8),
);
const cubeA = arrays(Manifold.cube([20, 20, 20]));
const cubeB = arrays(Manifold.cube([20, 20, 20]).translate([20, 0, 0]));

const cases = [
  ['one missing triangle', soup(dropTris(sphere, (t) => t === 7)), Manifold.sphere(20, 96).volume()],
  ['top cap cut off (big hole)', soup(dropTris(sphere, (t, a) => centroidZ(a, t) > 17)), Manifold.sphere(20, 96).volume()],
  ['a third of faces flipped', soup(flipTris(duck, (t) => t % 3 === 0)), null],
  ['whole model inside out', soup(flipTris(duck, () => true)), null],
  ['two touching boxes (double wall)', soup(joinMeshes([cubeA, cubeB])), 16000],
  ['vertices off by 1e-4 (STL rounding)', jitter(soup(duck), 1e-4), null],
  ['many scattered holes', soup(dropTris(duck, (t) => t % 23 === 0)), null],
];
const refDuck = Manifold.sphere(20, 64).scale([1.3, 1, 0.8]).add(Manifold.sphere(11, 48).translate([16, 0, 18])).trimByPlane([0, 0, 1], -8).volume();

let fail = 0;
for (const [name, mesh, ref0] of cases) {
  const ref = ref0 ?? refDuck;
  const a = analyze(mesh);
  const t0 = Date.now();
  try {
    const r = repair(wasm, mesh);
    const v = r.manifold.volume();
    const err = Math.abs(v / ref - 1);
    const ok = err < (r.method === 'voxel' ? 0.08 : 0.03);
    if (!ok) fail++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: open=${a.open} nonManifold=${a.nonManifold} -> ${r.method} ${JSON.stringify(r.info)} volume ${(v / 1000).toFixed(2)} vs ${(ref / 1000).toFixed(2)} ml (${(err * 100).toFixed(1)}%), ${r.manifold.numTri()} tris, ${Date.now() - t0} ms`);
    r.manifold.delete();
  } catch (e) {
    fail++;
    console.log(`FAIL ${name}: ${e.message}`);
  }
}
console.log(fail ? `${fail} repair failures` : 'repair ok');
process.exit(fail ? 1 : 0);
