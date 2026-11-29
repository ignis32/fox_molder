// Web worker: owns the manifold-3d engine so the page stays responsive.
import Module from 'manifold-3d';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { BufferGeometry, BufferAttribute } from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { createEngine } from './mold.js';

const ready = (async () => {
  const wasm = await Module({ locateFile: () => wasmUrl });
  wasm.setup();
  return createEngine(wasm);
})();

// Welds coincident vertices so triangle soup from STL becomes a closed mesh.
function weld({ positions, indices }) {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(positions, 3));
  if (indices) g.setIndex(new BufferAttribute(indices, 1));
  const m = mergeVertices(g.index ? g.toNonIndexed() : g, 1e-4);
  return {
    positions: new Float32Array(m.attributes.position.array),
    indices: new Uint32Array(m.index.array),
  };
}

function transferables(obj, out = []) {
  if (!obj || typeof obj !== 'object') return out;
  if (ArrayBuffer.isView(obj)) out.push(obj.buffer);
  else for (const v of Object.values(obj)) transferables(v, out);
  return out;
}

self.onmessage = async (e) => {
  const { id, cmd, args } = e.data;
  try {
    const eng = await ready;
    let result;
    if (cmd === 'init') result = true;
    else if (cmd === 'load') result = eng.load(args.meshes.map(weld));
    else if (cmd === 'prepare') result = eng.prepare(args);
    else if (cmd === 'build') result = eng.build(args);
    else throw new Error('unknown command ' + cmd);
    self.postMessage({ id, ok: true, result }, transferables(result));
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || String(err), i18n: err?.i18n || null });
  }
};
