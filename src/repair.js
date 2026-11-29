// Automatic repair of meshes that are not closed solids.
//   1. "light": weld vertices, drop degenerate and duplicate faces, make the
//      orientation consistent, fill holes. Keeps all detail.
//   2. "voxel": rebuild the shape from its volume. Inside/outside is decided by
//      ray parity along X, Y and Z with a majority vote, so holes and flipped
//      faces do not matter. A closed surface is then extracted with manifold's
//      levelSet. Detail finer than the voxel step is smoothed away.
// Pure JS plus the manifold wasm module; runs in the worker and in Node.

// ---------- mesh helpers ----------

function bounds(P) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      if (P[i + a] < min[a]) min[a] = P[i + a];
      if (P[i + a] > max[a]) max[a] = P[i + a];
    }
  }
  return { min, max, diag: Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) };
}

// Joins several meshes into one triangle soup with an index (or sequential) buffer.
export function joinMeshes(meshes) {
  let nv = 0, nt = 0;
  for (const m of meshes) {
    nv += m.positions.length / 3;
    nt += m.indices ? m.indices.length : m.positions.length / 3;
  }
  const P = new Float32Array(nv * 3);
  const T = new Uint32Array(nt);
  let vo = 0, to = 0;
  for (const m of meshes) {
    P.set(m.positions, vo * 3);
    const n = m.positions.length / 3;
    if (m.indices) for (let i = 0; i < m.indices.length; i++) T[to++] = m.indices[i] + vo;
    else for (let i = 0; i < n; i++) T[to++] = vo + i;
    vo += n;
  }
  return { positions: P, indices: T };
}

// Merges vertices closer than tol. Neighbouring grid cells are searched too,
// so two close points on either side of a cell border still merge.
function weld(P, T, tol) {
  const cells = new Map();
  const remap = new Uint32Array(P.length / 3);
  const out = [];
  const q = (v) => Math.floor(v / tol);
  const tol2 = tol * tol;
  for (let i = 0; i < P.length / 3; i++) {
    const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
    const cx = q(x), cy = q(y), cz = q(z);
    let id = -1;
    for (let dx = -1; dx <= 1 && id < 0; dx++) {
      for (let dy = -1; dy <= 1 && id < 0; dy++) {
        for (let dz = -1; dz <= 1 && id < 0; dz++) {
          const list = cells.get(`${cx + dx},${cy + dy},${cz + dz}`);
          if (!list) continue;
          for (const c of list) {
            const ex = out[c * 3] - x, ey = out[c * 3 + 1] - y, ez = out[c * 3 + 2] - z;
            if (ex * ex + ey * ey + ez * ez <= tol2) {
              id = c;
              break;
            }
          }
        }
      }
    }
    if (id < 0) {
      id = out.length / 3;
      out.push(x, y, z);
      const key = `${cx},${cy},${cz}`;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(id);
    }
    remap[i] = id;
  }
  const T2 = new Uint32Array(T.length);
  for (let i = 0; i < T.length; i++) T2[i] = remap[T[i]];
  return { P: new Float32Array(out), T: T2 };
}

// Counts edges with one face (holes) and with more than two (non-manifold).
export function analyze({ positions, indices }) {
  const tol = Math.max(1e-5, bounds(positions).diag * 1e-6);
  const { T } = weld(positions, indices, tol);
  const count = new Map();
  for (let t = 0; t < T.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = T[t + e], b = T[t + ((e + 1) % 3)];
      if (a === b) continue;
      const k = a < b ? a * 4294967296 + b : b * 4294967296 + a;
      count.set(k, (count.get(k) || 0) + 1);
    }
  }
  let open = 0, nonManifold = 0;
  for (const c of count.values()) {
    if (c === 1) open++;
    else if (c > 2) nonManifold++;
  }
  return { open, nonManifold, tris: T.length / 3 };
}

// ---------- stage 1: light repair ----------

function lightRepair(P0, T0, tol) {
  let { P, T } = weld(P0, T0, tol);
  const nv = P.length / 3;
  const area2 = (a, b, c) => {
    const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2];
    const vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
    return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  };

  // Degenerate and duplicate faces. A face present twice with opposite
  // orientation is an internal double wall: both copies go.
  const seen = new Map();
  let faces = [];
  for (let t = 0; t < T.length; t += 3) {
    const a = T[t], b = T[t + 1], c = T[t + 2];
    if (a === b || b === c || a === c || area2(a, b, c) < tol * tol) continue;
    const key = [a, b, c].sort((x, y) => x - y).join(',');
    if (seen.has(key)) {
      seen.get(key).count++;
      continue;
    }
    const f = [a, b, c];
    seen.set(key, { f, count: 1 });
    faces.push(f);
  }
  const removed = new Set();
  for (const { f, count } of seen.values()) if (count % 2 === 0) removed.add(f);
  faces = faces.filter((f) => !removed.has(f));

  // Edge -> faces.
  const ekey = (a, b) => (a < b ? a * 4294967296 + b : b * 4294967296 + a);
  const edges = new Map();
  faces.forEach((f, i) => {
    for (let e = 0; e < 3; e++) {
      const k = ekey(f[e], f[(e + 1) % 3]);
      if (!edges.has(k)) edges.set(k, []);
      edges.get(k).push(i);
    }
  });

  // Consistent orientation: walk across two-face edges, flipping neighbours
  // that run the shared edge in the same direction.
  const dirOf = (f, a, b) => {
    for (let e = 0; e < 3; e++) if (f[e] === a && f[(e + 1) % 3] === b) return 1;
    return -1;
  };
  const comp = new Int32Array(faces.length).fill(-1);
  let nComp = 0;
  for (let s = 0; s < faces.length; s++) {
    if (comp[s] >= 0) continue;
    const stack = [s];
    comp[s] = nComp;
    while (stack.length) {
      const i = stack.pop();
      const f = faces[i];
      for (let e = 0; e < 3; e++) {
        const a = f[e], b = f[(e + 1) % 3];
        const adj = edges.get(ekey(a, b));
        if (adj.length !== 2) continue;
        const j = adj[0] === i ? adj[1] : adj[0];
        if (comp[j] >= 0) continue;
        if (dirOf(faces[j], a, b) === 1) faces[j].reverse();
        comp[j] = nComp;
        stack.push(j);
      }
    }
    nComp++;
  }
  // Each shell must enclose positive volume.
  const vol = new Float64Array(nComp);
  faces.forEach((f, i) => {
    const [a, b, c] = f;
    vol[comp[i]] +=
      (P[a * 3] * (P[b * 3 + 1] * P[c * 3 + 2] - P[b * 3 + 2] * P[c * 3 + 1]) -
        P[a * 3 + 1] * (P[b * 3] * P[c * 3 + 2] - P[b * 3 + 2] * P[c * 3]) +
        P[a * 3 + 2] * (P[b * 3] * P[c * 3 + 1] - P[b * 3 + 1] * P[c * 3])) / 6;
  });
  let flipped = 0;
  faces.forEach((f, i) => {
    if (vol[comp[i]] < 0) {
      f.reverse();
      flipped++;
    }
  });

  // Fill holes: follow boundary edges into loops and close each with a fan
  // around its centroid. A vertex shared by two holes has two outgoing
  // boundary edges; each is used once, so pinched holes split into loops.
  const out = new Map(); // vertex -> outgoing boundary edges (hole direction b -> a)
  for (const f of faces) {
    for (let e = 0; e < 3; e++) {
      const a = f[e], b = f[(e + 1) % 3];
      if (edges.get(ekey(a, b)).length !== 1) continue;
      if (!out.has(b)) out.set(b, []);
      out.get(b).push(a);
    }
  }
  const extra = [];
  let holes = 0;
  for (const start of out.keys()) {
    while (out.get(start).length) {
      const loop = [start];
      let v = out.get(start).pop();
      while (v !== start && v !== undefined && loop.length <= faces.length) {
        loop.push(v);
        const nxt = out.get(v);
        v = nxt && nxt.length ? nxt.pop() : undefined;
      }
      if (v !== start || loop.length < 3) continue;
      holes++;
      if (loop.length === 3) {
        faces.push([loop[0], loop[1], loop[2]]);
        continue;
      }
      let cx = 0, cy = 0, cz = 0;
      for (const u of loop) {
        cx += P[u * 3];
        cy += P[u * 3 + 1];
        cz += P[u * 3 + 2];
      }
      const c = nv + extra.length / 3;
      extra.push(cx / loop.length, cy / loop.length, cz / loop.length);
      for (let i = 0; i < loop.length; i++) faces.push([loop[i], loop[(i + 1) % loop.length], c]);
    }
  }

  const P2 = new Float32Array(P.length + extra.length);
  P2.set(P);
  P2.set(extra, P.length);
  const T2 = new Uint32Array(faces.length * 3);
  faces.forEach((f, i) => T2.set(f, i * 3));
  return { positions: P2, indices: T2, info: { holes, flipped } };
}

// ---------- stage 2: voxel rebuild ----------

function voxelRebuild(wasm, P, T, maxCells) {
  const bb = bounds(P);
  const size = [0, 1, 2].map((a) => bb.max[a] - bb.min[a]);
  const h = Math.max(...size) / maxCells;
  const pad = 2;
  const n = size.map((s) => Math.ceil(s / h) + 2 * pad);
  const o = bb.min.map((v) => v - pad * h);
  const [nx, ny, nz] = n;
  const votes = new Uint8Array(nx * ny * nz);
  const idx = (i, j, k) => (k * ny + j) * nx + i;

  // Ray parity along one axis. Rays go through voxel centres of the other two
  // axes; each crossing toggles inside/outside.
  function castAxis(ax) {
    const u = (ax + 1) % 3, v = (ax + 2) % 3;
    const nu = n[u], nv = n[v], na = n[ax];
    const hits = new Array(nu * nv);
    for (let t = 0; t < T.length; t += 3) {
      const A = T[t] * 3, B = T[t + 1] * 3, C = T[t + 2] * 3;
      const au = P[A + u], av = P[A + v], bu = P[B + u], bv = P[B + v], cu = P[C + u], cv = P[C + v];
      const i0 = Math.max(0, Math.ceil((Math.min(au, bu, cu) - o[u]) / h - 0.5));
      const i1 = Math.min(nu - 1, Math.floor((Math.max(au, bu, cu) - o[u]) / h - 0.5));
      const j0 = Math.max(0, Math.ceil((Math.min(av, bv, cv) - o[v]) / h - 0.5));
      const j1 = Math.min(nv - 1, Math.floor((Math.max(av, bv, cv) - o[v]) / h - 0.5));
      if (i0 > i1 || j0 > j1) continue;
      const det = (bu - au) * (cv - av) - (cu - au) * (bv - av);
      if (Math.abs(det) < 1e-12) continue;
      for (let i = i0; i <= i1; i++) {
        // A tiny offset keeps rays off exact edges and vertices.
        const pu = o[u] + (i + 0.5) * h + 1.3e-7 * h;
        for (let j = j0; j <= j1; j++) {
          const pv = o[v] + (j + 0.5) * h + 2.9e-7 * h;
          const w1 = ((pu - au) * (cv - av) - (cu - au) * (pv - av)) / det;
          const w2 = ((bu - au) * (pv - av) - (pu - au) * (bv - av)) / det;
          if (w1 < 0 || w2 < 0 || w1 + w2 > 1) continue;
          const pa = P[A + ax] + w1 * (P[B + ax] - P[A + ax]) + w2 * (P[C + ax] - P[A + ax]);
          (hits[j * nu + i] ||= []).push(pa);
        }
      }
    }
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        const list = hits[j * nu + i];
        if (!list) continue;
        list.sort((x, y) => x - y);
        let inside = false, p = 0;
        for (let a = 0; a < na; a++) {
          const pa = o[ax] + (a + 0.5) * h;
          while (p < list.length && list[p] < pa) {
            inside = !inside;
            p++;
          }
          if (!inside) continue;
          const c = [0, 0, 0];
          c[ax] = a;
          c[u] = i;
          c[v] = j;
          votes[idx(c[0], c[1], c[2])]++;
        }
      }
    }
  }
  castAxis(0);
  castAxis(1);
  castAxis(2);

  // Occupancy (majority of three rays), lightly blurred so the surface is smooth.
  const occ = new Float32Array(votes.length);
  for (let i = 0; i < votes.length; i++) occ[i] = votes[i] >= 2 ? 1 : 0;
  const blur = new Float32Array(occ.length);
  for (let k = 1; k < nz - 1; k++) {
    for (let j = 1; j < ny - 1; j++) {
      for (let i = 1; i < nx - 1; i++) {
        let s = 0;
        for (let dk = -1; dk <= 1; dk++) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          const wgt = (di ? 1 : 2) * (dj ? 1 : 2) * (dk ? 1 : 2);
          s += wgt * occ[idx(i + di, j + dj, k + dk)];
        }
        blur[idx(i, j, k)] = s / 64;
      }
    }
  }

  // Trilinear sample, scaled to roughly millimetres; positive inside.
  const sdf = ([x, y, z]) => {
    const fx = (x - o[0]) / h - 0.5, fy = (y - o[1]) / h - 0.5, fz = (z - o[2]) / h - 0.5;
    const i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz);
    if (i < 0 || j < 0 || k < 0 || i >= nx - 1 || j >= ny - 1 || k >= nz - 1) return -h;
    const tx = fx - i, ty = fy - j, tz = fz - k;
    const g = (a, b, c) => blur[idx(a, b, c)];
    const c00 = g(i, j, k) * (1 - tx) + g(i + 1, j, k) * tx;
    const c10 = g(i, j + 1, k) * (1 - tx) + g(i + 1, j + 1, k) * tx;
    const c01 = g(i, j, k + 1) * (1 - tx) + g(i + 1, j, k + 1) * tx;
    const c11 = g(i, j + 1, k + 1) * (1 - tx) + g(i + 1, j + 1, k + 1) * tx;
    const c0 = c00 * (1 - ty) + c10 * ty, c1 = c01 * (1 - ty) + c11 * ty;
    return (c0 * (1 - tz) + c1 * tz - 0.5) * 2 * h;
  };
  const box = { min: o, max: o.map((v, a) => v + n[a] * h) };
  const raw = wasm.Manifold.levelSet(sdf, box, h);
  const m = raw.simplify(h * 0.15);
  raw.delete();
  return { m, step: h };
}

// ---------- entry point ----------

// Returns { manifold, method: 'light' | 'voxel', info }. Throws if both fail.
export function repair(wasm, soup, { maxCells = 160 } = {}) {
  const { Manifold, Mesh } = wasm;
  const tryBuild = (positions, indices) => {
    try {
      const mesh = new Mesh({ numProp: 3, vertProperties: positions, triVerts: indices });
      mesh.merge();
      const m = new Manifold(mesh);
      if (m.status() === 'NoError' && !m.isEmpty() && m.volume() > 0) return m;
      m.delete();
    } catch {
      /* not manifold yet */
    }
    return null;
  };

  const diag = bounds(soup.positions).diag;
  for (const rel of [1e-6, 1e-5, 1e-4]) {
    const fixed = lightRepair(soup.positions, soup.indices, Math.max(1e-6, diag * rel));
    const m = tryBuild(fixed.positions, fixed.indices);
    if (m) return { manifold: m, method: 'light', info: fixed.info };
  }
  const { m, step } = voxelRebuild(wasm, soup.positions, soup.indices, maxCells);
  if (m.status() !== 'NoError' || m.isEmpty()) {
    m.delete();
    throw new Error('voxel rebuild produced no solid');
  }
  return { manifold: m, method: 'voxel', info: { step: Math.round(step * 100) / 100 } };
}
