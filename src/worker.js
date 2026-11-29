// Web worker: owns the manifold-3d engine so the page stays responsive.
import Module from 'manifold-3d';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { BufferGeometry, BufferAttribute } from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { createEngine } from './mold.js';
import { repair, analyze, joinMeshes } from './repair.js';

const ready = (async () => {
  const wasm = await Module({ locateFile: () => wasmUrl });
  wasm.setup();
  return { wasm, eng: createEngine(wasm) };
})();

// The last file that failed to load, kept for the repair command.
let broken = null;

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
    const { wasm, eng } = await ready;
    let result;
    if (cmd === 'init') result = true;
    else if (cmd === 'load') {
      broken = null;
      try {
        result = eng.load(args.meshes.map(weld));
      } catch (err) {
        if (err.i18n?.key !== 'err.notClosed') throw err;
        // Tell the user what is wrong and keep the mesh for a repair attempt.
        broken = joinMeshes(args.meshes);
        const a = analyze(broken);
        err.i18n.params = { open: a.open, bad: a.nonManifold };
        err.preview = { positions: broken.positions.slice(), indices: broken.indices.slice() };
        throw err;
      }
    } else if (cmd === 'repair') {
      if (!broken) throw new Error('nothing to repair');
      const r = repair(wasm, broken);
      broken = null;
      const g = r.manifold.getMesh();
      const mesh = { positions: new Float32Array(g.vertProperties), indices: new Uint32Array(g.triVerts) };
      result = { ...eng.loadSolid(r.manifold), method: r.method, info: r.info, mesh };
    }
    else if (cmd === 'prepare') result = eng.prepare(args);
    else if (cmd === 'build') result = eng.build(args);
    else throw new Error('unknown command ' + cmd);
    self.postMessage({ id, ok: true, result }, transferables(result));
  } catch (err) {
    // An abort inside wasm (usually out of memory) leaves the module unusable;
    // the page then starts a fresh worker.
    const msg = String(err?.message || err);
    if (err instanceof WebAssembly.RuntimeError || /Abort|out of bounds|memory/i.test(msg)) {
      self.postMessage({ id, ok: false, error: msg, fatal: true, i18n: { key: 'err.engineCrashed' } });
      return;
    }
    const preview = err?.preview || null;
    self.postMessage(
      { id, ok: false, error: err?.message || String(err), i18n: err?.i18n || null, preview },
      preview ? [preview.positions.buffer, preview.indices.buffer] : [],
    );
  }
};
