// Geometry engine: builds the mold parts with manifold-3d.
// It runs both in the browser worker and in Node (tests), so no DOM here.
// All units are millimetres; Z is up.

const ORIENT = {
  asis: [0, 0, 0],
  upside: [180, 0, 0],
  front: [90, 0, 0],
  side: [0, 90, 0],
};

// Messages are { key, params } for the UI to translate (see src/locales).
const m = (key, params) => (params ? { key, params } : { key });
const r1 = (v) => Math.round(v * 10) / 10;

function engineError(key, params) {
  const e = new Error(key);
  e.i18n = m(key, params);
  return e;
}

// Very dense meshes (millions of triangles) exhaust the 4 GB wasm memory in
// the boolean chain. Above this count the model is simplified with a
// tolerance far below print resolution.
export const MAX_TRIS = 200000;
const SIMPLIFY_STEPS = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05];

export function createEngine(wasm) {
  const { Manifold, CrossSection, Mesh } = wasm;

  // Objects created during one build are collected here and freed at the end.
  let gc = [];
  const k = (o) => {
    gc.push(o);
    return o;
  };
  const freeAll = () => {
    for (const o of gc) {
      try {
        o.delete();
      } catch {
        /* already freed */
      }
    }
    gc = [];
  };

  let source = null; // the model as loaded
  let model = null; // oriented + scaled, centred in XY, resting on z = 0
  let info = null;

  function fromArrays(positions, indices) {
    const mesh = new Mesh({ numProp: 3, vertProperties: positions, triVerts: indices });
    mesh.merge();
    let m;
    try {
      m = new Manifold(mesh); // throws "Not manifold" for open meshes
    } catch {
      throw engineError('err.notClosed');
    }
    if (m.status() !== 'NoError') {
      m.delete();
      throw engineError('err.notClosed');
    }
    if (m.isEmpty() || m.volume() <= 0) {
      m.delete();
      throw engineError('err.empty');
    }
    return m;
  }

  function load(meshes) {
    if (source) source.delete();
    if (model) model.delete();
    source = model = null;
    const parts = meshes.map((m) => fromArrays(m.positions, m.indices));
    source = parts.length === 1 ? parts[0] : Manifold.union(parts);
    if (parts.length > 1) parts.forEach((p) => p.delete());
    const simplified = limitDetail();
    return { tris: source.numTri(), volume: source.volume(), simplified };
  }

  // Simplifies `source` in steps until it has at most MAX_TRIS triangles.
  function limitDetail() {
    const from = source.numTri();
    if (from <= MAX_TRIS) return null;
    const v0 = source.volume();
    let tol = 0;
    for (const t of SIMPLIFY_STEPS) {
      const s = source.simplify(t);
      source.delete();
      source = s;
      tol = t;
      if (source.numTri() <= MAX_TRIS) break;
    }
    return { from, to: source.numTri(), tol, dv: Math.round(Math.abs(source.volume() / v0 - 1) * 10000) / 100 };
  }

  // Takes an already valid solid (from the repair step).
  function loadSolid(m) {
    if (source) source.delete();
    if (model) model.delete();
    model = null;
    source = m;
    const simplified = limitDetail();
    return { tris: source.numTri(), volume: source.volume(), simplified };
  }

  function prepare({ orientation = 'asis', scale = 100, spin = 0 }) {
    if (!source) throw engineError('err.notLoaded');
    if (model) model.delete();
    const r = source.rotate(ORIENT[orientation] || [0, 0, 0]);
    const r2 = r.rotate([0, 0, spin]);
    const s = r2.scale(scale / 100);
    const bb = s.boundingBox();
    model = s.translate([
      -(bb.min[0] + bb.max[0]) / 2,
      -(bb.min[1] + bb.max[1]) / 2,
      -bb.min[2],
    ]);
    r.delete();
    r2.delete();
    s.delete();

    const b = model.boundingBox();
    const h = b.max[2];
    const profile = sectionProfile(model, h, 80);
    info = {
      bbox: b,
      size: [b.max[0] - b.min[0], b.max[1] - b.min[1], h],
      volume: model.volume(),
      autoParting: autoParting(profile),
      profile,
    };
    freeAll();
    return { ...info, mesh: toArrays(model) };
  }

  // ---------- analysis helpers ----------

  function sectionProfile(m, h, n) {
    const out = [];
    for (let i = 0; i < n; i++) {
      const z = (h * (i + 0.5)) / n;
      const cs = m.slice(z);
      out.push({ z, area: cs.area() });
      cs.delete();
    }
    return out;
  }

  // Widest cross-section. For flat plateaus (box, cylinder) take the lowest
  // level, which keeps the bottom half shallow and free of undercuts.
  function autoParting(profile) {
    const max = Math.max(...profile.map((p) => p.area));
    const hit = profile.find((p) => p.area >= max * 0.9995);
    return hit ? hit.z : profile[Math.floor(profile.length / 2)].z;
  }

  // For a rigid half to come off, every section further from the opening must
  // fit inside all sections closer to it. Returns the worst violation found.
  // `from` is the opening level, `to` the far end.
  function undercut(m, from, to, n = 32) {
    if (Math.abs(to - from) < 0.5) return null;
    let shadow = null;
    let worst = null;
    for (let i = 0; i <= n; i++) {
      const z = from + ((to - from) * (i + 0.02)) / (n + 0.04);
      const cs = k(m.slice(z));
      if (cs.isEmpty()) continue;
      if (shadow) {
        const extra = k(cs.subtract(shadow));
        const a = extra.area();
        const tol = Math.max(1, cs.area() * 0.01);
        if (a > tol && (!worst || a > worst.area)) worst = { z, area: a };
        shadow = k(shadow.intersect(cs));
      } else {
        shadow = cs;
      }
    }
    return worst;
  }

  // Vertices that no neighbour rises above: places where air gets trapped.
  function localMaxima(m) {
    const mesh = m.getMesh();
    const P = mesh.vertProperties;
    const np = mesh.numProp;
    const T = mesh.triVerts;
    const nv = P.length / np;
    const z = (i) => P[i * np + 2];
    const higher = new Uint8Array(nv);
    for (let t = 0; t < T.length; t += 3) {
      const a = T[t], b = T[t + 1], c = T[t + 2];
      if (z(b) > z(a) + 1e-4 || z(c) > z(a) + 1e-4) higher[a] = 1;
      if (z(a) > z(b) + 1e-4 || z(c) > z(b) + 1e-4) higher[b] = 1;
      if (z(a) > z(c) + 1e-4 || z(b) > z(c) + 1e-4) higher[c] = 1;
    }
    const pts = [];
    for (let i = 0; i < nv; i++) {
      if (!higher[i]) pts.push([P[i * np], P[i * np + 1], P[i * np + 2]]);
    }
    pts.sort((p, q) => q[2] - p[2]);
    return pts;
  }

  function pointInside(cs, x, y) {
    const probe = k(CrossSection.square([0.2, 0.2], true).translate([x, y]));
    const hit = k(cs.intersect(probe));
    return hit.area() > 0.02;
  }

  // Keep only outer contours: a wall that follows the outline needs no holes.
  function outerOnly(cs) {
    const polys = cs.toPolygons().filter((poly) => signedArea(poly) > 0);
    return k(CrossSection.ofPolygons(polys, 'Positive'));
  }

  function signedArea(poly) {
    let s = 0;
    for (let i = 0; i < poly.length; i++) {
      const [x1, y1] = poly[i];
      const [x2, y2] = poly[(i + 1) % poly.length];
      s += x1 * y2 - x2 * y1;
    }
    return s / 2;
  }

  function box(x0, y0, z0, x1, y1, z1) {
    return k(Manifold.cube([x1 - x0, y1 - y0, z1 - z0]).translate([x0, y0, z0]));
  }

  function cyl(x, y, z0, z1, r0, r1 = r0, seg = 48) {
    return k(Manifold.cylinder(z1 - z0, r0, r1, seg).translate([x, y, z0]));
  }

  // Box with rounded vertical corners (rc) and rounded top/bottom edges (re).
  function roundedBox(x0, y0, z0, x1, y1, z1, rc = 0, re = 0) {
    const W = x1 - x0, D = y1 - y0, H = z1 - z0;
    re = Math.max(0, Math.min(re, H / 2 - 0.01, W / 2 - 0.01, D / 2 - 0.01));
    rc = Math.max(re, Math.min(rc, W / 2 - 0.01, D / 2 - 0.01));
    if (rc < 0.05) return box(x0, y0, z0, x1, y1, z1);
    const seg = 64;
    if (re < 0.05) {
      const rr = k(k(CrossSection.square([W - 2 * rc, D - 2 * rc]).translate([x0 + rc, y0 + rc])).offset(rc, 'Round', 2, seg));
      return k(rr.extrude(H).translate([0, 0, z0]));
    }
    // A puck whose rim is rounded by re, hulled at the four corners.
    const prof = k(CrossSection.union([
      k(CrossSection.square([rc - re, H])),
      k(CrossSection.square([rc, H - 2 * re]).translate([0, re])),
      k(CrossSection.circle(re, 32).translate([rc - re, re])),
      k(CrossSection.circle(re, 32).translate([rc - re, H - re])),
    ]));
    const puck = k(prof.revolve(seg));
    const pucks = [[x0 + rc, y0 + rc], [x1 - rc, y0 + rc], [x0 + rc, y1 - rc], [x1 - rc, y1 - rc]].map(
      ([x, y]) => k(puck.translate([x, y, z0])),
    );
    return k(Manifold.hull(pucks));
  }

  // ---------- mold types ----------

  function twoPart(P, warnings, notes) {
    const M = model;
    const bb = M.boundingBox();
    const [x0, y0] = bb.min;
    const [x1, y1, h] = bb.max;
    const w = Math.max(4, P.wall);
    if (P.wall < 4) warnings.push(m('warn.wallMin'));
    // "box" bolt mount: the old way, walls widened so the bolts run inside them.
    const boxBolts = P.closure === 'bolts' && P.boltMount === 'box';
    const wb = boxBolts ? Math.max(w, 2 * (4.5 + Math.max(1.2, P.boltMargin ?? 2))) : w;
    if (wb > w) notes.push(m('note.wallWidened', { w: r1(wb) }));
    const X0 = x0 - wb, X1 = x1 + wb, Y0 = y0 - wb, Y1 = y1 + wb;
    const Z0 = -w, Z1 = h + w;

    let p = P.partingMode === 'manual' ? P.partingZ : info.autoParting;
    p = Math.min(Math.max(p, 0.3), h - 0.3);

    const rc = Math.max(0, P.cornerR || 0);
    const re = Math.max(0, Math.min(P.edgeR || 0, w - 1));
    let body = k(roundedBox(X0, Y0, Z0, X1, Y1, Z1, rc, re).subtract(M));

    // Pour channel with a funnel, at the highest point of the model.
    const r = P.pour / 2;
    const maxima = localMaxima(M);
    const zTop = h;
    const near = maxima.filter((q) => q[2] > zTop - 0.3);
    let tx = near.reduce((s, q) => s + q[0], 0) / near.length;
    let ty = near.reduce((s, q) => s + q[1], 0) / near.length;
    const topSec = k(M.slice(zTop - Math.min(0.3, h / 4)));
    if (!pointInside(topSec, tx, ty)) [tx, ty] = maxima[0];
    const cutters = [];
    const sprueStart = zTop - Math.min(r, 2, h / 3);
    cutters.push(cyl(tx, ty, sprueStart, Z1 + 1, r));
    const fh = Math.min(6, w * 0.6);
    const edge = Math.min(tx - X0, X1 - tx, ty - Y0, Y1 - ty) - 1.5;
    const rTop = Math.max(r, Math.min(r * 2, edge));
    cutters.push(cyl(tx, ty, Z1 - fh, Z1 + 0.5, r, rTop + ((rTop - r) * 0.5) / fh));

    // Air vents at the other local high points of the upper half.
    const vents = [];
    const rv = Math.min(Math.max((P.ventD || 2) / 2, 0.5), 5);
    const ventGap = Math.max(6, rv * 6);
    if (P.vent) {
      for (const q of maxima) {
        if (vents.length >= 4) break;
        if (q[2] < p + 1) break;
        if (Math.hypot(q[0] - tx, q[1] - ty) < r + rv + 4) continue;
        if (vents.some((v) => Math.hypot(q[0] - v[0], q[1] - v[1]) < ventGap)) continue;
        vents.push(q);
      }
      for (const v of vents) cutters.push(cyl(v[0], v[1], v[2] - 0.5, Z1 + 1, rv, rv, rv > 1.5 ? 32 : 16));
      if (vents.length) notes.push(m('note.vents', { n: vents.length, d: r1(rv * 2) }));
    }
    // Channels are cut again at the very end, so nothing added later can plug them.
    const channels = k(Manifold.union(cutters));
    body = k(body.subtract(channels));

    let [upper, lower] = body.splitByPlane([0, 0, 1], p);
    k(upper);
    k(lower);

    // Sealing lip: ridge on the lower half, matching groove in the upper one.
    const sec = k(M.slice(p));
    if (P.lip && !sec.isEmpty()) {
      const ring = k(k(sec.offset(2.0, 'Round')).subtract(k(sec.offset(0.9, 'Round'))));
      const ridge = k(ring.extrude(1.01).translate([0, 0, p - 0.01]));
      lower = k(k(lower.add(ridge)).subtract(M));
      const gRing = k(k(sec.offset(2.25, 'Round')).subtract(k(sec.offset(0.65, 'Round'))));
      upper = k(upper.subtract(k(gRing.extrude(1.31).translate([0, 0, p - 0.01]))));
    }

    // Bolt positions (needed by the pin layout below).
    const bolts = P.closure === 'bolts';
    // Bolts go through lugs at the four corners, so the walls stay as thin as set.
    const RN = 4.25; // M4 nut pocket, across corners
    const RH = 4.5; // clearance for the screw head
    const margin = Math.max(1.2, P.boltMargin ?? 2);
    const R = Math.max(RN, RH) + margin;
    const off = P.boltOffset ?? 3; // bolt axis distance outside the wall faces
    const cr = Math.max(0.5, Math.min(rc, (X1 - X0) / 2, (Y1 - Y0) / 2)); // corner arc radius
    const ax = boxBolts ? -wb / 2 : off; // bolt axis offset outward from the wall faces
    const corners = [
      { a: [X0 - ax, Y0 - ax], c: [X0 + cr, Y0 + cr] },
      { a: [X1 + ax, Y0 - ax], c: [X1 - cr, Y0 + cr] },
      { a: [X0 - ax, Y1 + ax], c: [X0 + cr, Y1 - cr] },
      { a: [X1 + ax, Y1 + ax], c: [X1 - cr, Y1 - cr] },
    ];

    // Three registration pins on the parting face. Their spots are searched in the free
    // area: inside the outer wall, clear of the cavity, the lip, channels and bolts.
    // Three points never have 180° symmetry, so the halves close only one way.
    const hp = Math.max(1.5, Math.min(4, Z1 - p - 2.5, p - Z0 - 1));
    const keep = [sec, k(M.slice(Math.min(p + hp + 0.6, h - 0.01)))].filter((c) => !c.isEmpty());
    for (const v of vents) keep.push(k(CrossSection.circle(rv + 0.6, 16).translate([v[0], v[1]])));
    keep.push(k(CrossSection.circle(r + 0.6, 24).translate([tx, ty])));
    const forbidden = k(CrossSection.union(keep));
    const rcc = Math.max(0.01, Math.min(rc, (X1 - X0) / 2 - 0.1, (Y1 - Y0) / 2 - 0.1));
    const foot = k(k(CrossSection.square([X1 - X0 - 2 * rcc, Y1 - Y0 - 2 * rcc]).translate([X0 + rcc, Y0 + rcc])).offset(rcc, 'Round', 2, 64));
    const lipOut = P.lip ? 2.25 : 0;
    let pinXY = [];
    let rp = 0;
    for (const rTry of [3, 2.5, 2, 1.5, 1.2]) {
      let free = k(foot.offset(-(rTry + 1.2), 'Round'));
      free = k(free.subtract(k(forbidden.offset(lipOut + rTry + 1.0, 'Round'))));
      if (bolts) {
        for (const { a } of corners) free = k(free.subtract(k(CrossSection.circle(Math.max(RN, RH) + rTry + 0.8, 32).translate(a))));
      }
      if (free.area() < 0.01) continue;
      const pts = free.toPolygons().flat();
      const cx = (X0 + X1) / 2, cy = (Y0 + Y1) / 2;
      const chosen = [pts.reduce((b, q) => (Math.hypot(q[0] - cx, q[1] - cy) > Math.hypot(b[0] - cx, b[1] - cy) ? q : b))];
      while (chosen.length < 3) {
        let best = null, bestD = -1;
        for (const q of pts) {
          const d = Math.min(...chosen.map((c) => Math.hypot(q[0] - c[0], q[1] - c[1])));
          if (d > bestD) { bestD = d; best = q; }
        }
        if (bestD < 2 * rTry + 3) break;
        chosen.push(best);
      }
      if (chosen.length === 3) { pinXY = chosen; rp = rTry; break; }
    }
    if (pinXY.length) {
      const pinsM = pinXY.map(([x, y]) => cyl(x, y, p - 0.01, p + hp, rp, rp * 0.75, 32));
      const holes = pinXY.map(([x, y]) => cyl(x, y, p - 0.01, p + hp + 0.6, rp + 0.2, rp * 0.75 + 0.2, 32));
      lower = k(lower.add(k(Manifold.union(pinsM))));
      upper = k(upper.subtract(k(Manifold.union(holes))));
      if (rp < 2) notes.push(m('note.pinsSmall', { d: r1(rp * 2) }));
    } else {
      warnings.push(m('warn.noPins'));
    }

    if (bolts) {
      // Lug spans: lower lug [lb, lt], upper lug [ub, ut].
      //   bed:     lugs start at the outer faces, which lie on the print bed -> no supports
      //   parting: lugs hug the parting plane, a 45° gusset carries them -> shorter bolts
      const full = boxBolts || P.earPos === 'full' || !(P.earH > 0);
      const bed = P.earPos !== 'parting';
      const fh = full ? 0 : Math.max(bed ? 7 : 6, P.earH);
      let lb = Z0, lt = p, ub = p, ut = Z1;
      if (!full && bed) {
        lt = Math.min(p, Z0 + fh);
        ub = Math.max(p, Z1 - fh);
      } else if (!full) {
        lb = Math.max(Z0, p - fh);
        ut = Math.min(Z1, p + fh);
      }
      if (!boxBolts) {
        const lugs = { lower: [], upper: [] };
        for (const { a, c } of corners) {
          const ear = k(CrossSection.hull([
            k(CrossSection.circle(R, 48).translate(a)),
            k(CrossSection.circle(cr, 24).translate(c)),
          ]));
          const reach = Math.hypot(a[0] - c[0], a[1] - c[1]) + R - cr;
          const root = k(CrossSection.circle(cr, 24).translate(c));
          let lo = k(ear.extrude(lt - lb).translate([0, 0, lb]));
          if (lb > Z0 + 0.5) {
            const gz = Math.max(Z0, lb - reach);
            lo = k(Manifold.hull([lo, k(root.extrude(0.01).translate([0, 0, gz]))]));
          }
          let up = k(ear.extrude(ut - ub).translate([0, 0, ub]));
          if (ut < Z1 - 0.5) {
            const gz = Math.min(Z1, ut + reach);
            up = k(Manifold.hull([up, k(root.extrude(0.01).translate([0, 0, gz - 0.01]))]));
          }
          lugs.lower.push(lo);
          lugs.upper.push(up);
        }
        // Lugs only add material outside the wall (0.5 mm overlap to fuse), and never
        // past the halves' own faces at the parting plane.
        const inner = roundedBox(X0 + 0.5, Y0 + 0.5, Z0 - 1, X1 - 0.5, Y1 - 0.5, Z1 + 1, Math.max(0, rc - 0.5), 0);
        const lugLo = k(k(k(Manifold.union(lugs.lower)).subtract(inner)).trimByPlane([0, 0, -1], -p));
        const lugUp = k(k(k(Manifold.union(lugs.upper)).subtract(inner)).trimByPlane([0, 0, 1], p));
        lower = k(lower.add(lugLo));
        upper = k(upper.add(lugUp));
      }

      // Nut pocket 4 mm into one lug. The head is sunk 3.5 mm where the lug sits on an
      // outer face (so the mold still stands flat); under a gusset it bears on the lug.
      const nutTop = P.nutSide === 'top';
      const ND = 4;
      const headLow = lb <= Z0 + 0.5 ? 3.5 : 0;
      const headHigh = ut >= Z1 - 0.5 ? 3.5 : 0;
      const seatLow = nutTop ? lb + headLow : lb + ND;
      const seatHigh = nutTop ? ut - ND : ut - headHigh;
      const hex = (x, y, z0, z1) => k(k(CrossSection.circle(RN, 6).translate([x, y])).extrude(z1 - z0).translate([0, 0, z0]));
      const cuts = [];
      for (const { a: [x, y] } of corners) {
        cuts.push(cyl(x, y, Z0 - 1, Z1 + 1, 2.25, 2.25, 24));
        if (nutTop) {
          cuts.push(hex(x, y, seatHigh, Z1 + 1));
          cuts.push(cyl(x, y, Z0 - 1, seatLow, RH, RH, 32));
        } else {
          cuts.push(hex(x, y, Z0 - 1, seatLow));
          cuts.push(cyl(x, y, seatHigh, Z1 + 1, RH, RH, 32));
        }
      }
      const cut = k(Manifold.union(cuts));
      if (k(cut.intersect(M)).volume() > 0.01) {
        warnings.push(m('warn.boltHitsCavity'));
      }
      lower = k(lower.subtract(cut));
      upper = k(upper.subtract(cut));
      const need = seatHigh - seatLow + 3.2 + 1; // between seats, through the nut and a thread past it
      const std = [10, 12, 16, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 80, 90, 100];
      const len = std.find((v) => v >= need) || Math.ceil(need);
      const where = boxBolts
        ? m('note.boltsInWall')
        : full
          ? m('note.lugsFull')
          : m(bed ? 'note.lugsBed' : 'note.lugsParting', { h: r1(fh) });
      notes.push([m('note.bolts', { len }), m(nutTop ? 'note.nutTop' : 'note.nutBottom'), where]);
    } else if (P.closure === 'bands') {
      const gw = 5, gd = 1.6;
      const grooves = [0.25, 0.75].map((f) => {
        const gx = X0 + (X1 - X0) * f;
        const slab = box(gx - gw / 2, Y0 - 1, Z0 - 1, gx + gw / 2, Y1 + 1, Z1 + 1);
        const inner = box(gx - gw, Y0 + gd, Z0 + gd, gx + gw, Y1 - gd, Z1 - gd);
        return k(slab.subtract(inner));
      });
      const cut = k(Manifold.union(grooves));
      lower = k(lower.subtract(cut));
      upper = k(upper.subtract(cut));
      notes.push(m('note.bands'));
    }

    // Last step: cavity, pour and vents are cut once more through everything added above.
    const voids = k(M.add(channels));
    lower = k(lower.subtract(voids));
    upper = k(upper.subtract(voids));

    // Demolding check for each half.
    const uLow = undercut(M, p, 0);
    const uUp = undercut(M, p, h);
    if (uLow) warnings.push(m('warn.undercutLow', { z: r1(uLow.z) }));
    if (uUp) warnings.push(m('warn.undercutUp', { z: r1(uUp.z) }));

    const bl = lower.boundingBox(), bu = upper.boundingBox();
    const ext = [0, 1, 2].map((i) => Math.max(bl.max[i], bu.max[i]) - Math.min(bl.min[i], bu.min[i]));
    const plastic = (lower.volume() + upper.volume()) / 1000;

    // Layout.
    const lowerOut = k(lower.translate([0, 0, -Z0]));
    let upperOut;
    if (P.layout === 'assembled') {
      upperOut = k(upper.translate([0, 0, -Z0]));
    } else {
      const flipped = k(upper.rotate([180, 0, 0]));
      const fb = flipped.boundingBox();
      upperOut = k(flipped.translate([bl.max[0] - fb.min[0] + 10, 0, -fb.min[2]]));
    }

    const sprueVol = Math.PI * r * r * (Z1 - zTop);
    return {
      parts: [
        { name: m('part.bottom'), file: 'mold_bottom.stl', color: 0x4f8fd6, m: lowerOut },
        { name: m('part.top'), file: 'mold_top.stl', color: 0xe08a3c, m: upperOut },
      ],
      stats: [
        ['stat.moldSize', m('stat.sizeValue', { x: r1(ext[0]), y: r1(ext[1]), z: r1(ext[2]) })],
        ['stat.plastic', m('stat.plasticValue', { cm3: r1(plastic), g: r1(plastic * 1.24) })],
        ['stat.parting', m('stat.partingValue', { z: r1(p) })],
        ['stat.castVolume', m('stat.castVolumeSprue', { ml: r1(M.volume() / 1000), sprue: r1(sprueVol / 1000) })],
      ],
      partingZ: p,
      modelOffset: [0, 0, -Z0],
    };
  }

  function siliconeKit(P, warnings, notes) {
    const bb = model.boundingBox();
    const [x0, y0] = bb.min;
    const [x1, y1, h] = bb.max;
    const w = Math.max(3, P.wall);
    const t = 2.4; // wall thickness
    const baseT = 4;
    const gDepth = 1.5;
    const clr = 0.3;
    const seg = 96;

    // Pour stem when the model barely touches the base (a sphere, a tip...).
    const r = P.pour / 2;
    const contact = k(model.slice(0.3)).area();
    const stemH = contact < Math.PI * r * r ? 5 : 0;
    const M = k(model.translate([0, 0, baseT - 0.2 + stemH]));
    const lift = baseT - 0.2 + stemH;

    let inner;
    if (P.kitShape === 'round') {
      const hull = k(k(model.project()).hull());
      let R = 0;
      for (const poly of hull.toPolygons()) for (const [x, y] of poly) R = Math.max(R, Math.hypot(x, y));
      inner = k(CrossSection.circle(R + w, seg));
    } else if (P.kitShape === 'outline') {
      inner = outerOnly(k(k(model.project()).offset(w, 'Round', 2, seg)));
    } else {
      inner = k(CrossSection.square([x1 - x0 + 2 * w, y1 - y0 + 2 * w]).translate([x0 - w, y0 - w]));
    }

    const innerH = stemH + h + w; // silicone height above the base
    const wallRing = k(k(inner.offset(t, 'Round', 2, seg)).subtract(inner));
    const wall = k(wallRing.extrude(gDepth + innerH));

    let base = k(k(inner.offset(t + 4, 'Round', 2, seg)).extrude(baseT));
    const groove = k(k(k(inner.offset(t + clr, 'Round', 2, seg)).subtract(k(inner.offset(-clr, 'Round', 2, seg))))
      .extrude(gDepth + 0.01)
      .translate([0, 0, baseT - gDepth]));
    base = k(base.subtract(groove));
    const pieces = [base, M];
    if (stemH > 0) {
      const lowest = localMaxima(k(model.mirror([0, 0, 1])))[0]; // lowest point of the model
      pieces.push(cyl(lowest[0], lowest[1], baseT - 0.2, lift + Math.min(1, h / 3), r));
      notes.push(m('note.stem', { d: r1(P.pour), h: stemH }));
    }
    const baseWithModel = k(Manifold.union(pieces));

    const outer = k(inner.offset(t, 'Round', 2, seg)).bounds();
    let wallOut;
    if (P.layout === 'assembled') {
      wallOut = k(wall.translate([0, 0, baseT - gDepth]));
    } else {
      wallOut = k(wall.translate([outer.max[0] - outer.min[0] + 16, 0, 0]));
    }

    const silicone = inner.area() * innerH - (model.volume() + (stemH ? Math.PI * r * r * stemH : 0));
    const ml = silicone / 1000;
    if (contact > 0 && stemH === 0) notes.push(m('note.fused'));

    // A one-piece silicone mold is pulled off upwards; deep undercuts are fine
    // for silicone, so no warning here.
    return {
      parts: [
        { name: m('part.kitBase'), file: 'kit_base.stl', color: 0x4f8fd6, m: baseWithModel },
        { name: m('part.kitWall'), file: 'kit_wall.stl', color: 0x8fbf5a, m: wallOut },
      ],
      stats: [
        ['stat.innerVolume', m('stat.mlValue', { ml: r1(ml) })],
        ['stat.silicone', m('stat.siliconeValue', { g: r1(ml * 1.1), g2: r1(ml * 1.1 * 1.1) })],
        ['stat.pourHeight', m('stat.pourHeightValue', { h: r1(innerH) })],
        ['stat.castVolume', m('stat.mlValue', { ml: r1(model.volume() / 1000) })],
      ],
      modelOffset: [0, 0, lift],
    };
  }

  function tray(P, warnings, notes) {
    // The model's underside becomes the open face of each cell.
    const F0 = k(model.rotate([180, 0, 0]));
    const fb = F0.boundingBox();
    const h = fb.max[2] - fb.min[2];
    const F = k(F0.translate([0, 0, -fb.max[2] + 0.1])); // 0.1 mm proud of the top
    const bx = fb.max[0] - fb.min[0];
    const by = fb.max[1] - fb.min[1];
    const cx = (fb.max[0] + fb.min[0]) / 2;
    const cy = (fb.max[1] + fb.min[1]) / 2;
    const nx = clampInt(P.cols, 1, 6);
    const ny = clampInt(P.rows, 1, 6);
    const g = Math.max(1, P.gap);
    const floor = Math.max(0.8, P.floor);
    const rim = Math.max(1, P.rim);

    const W = nx * bx + (nx - 1) * g + 2 * rim;
    const D = ny * by + (ny - 1) * g + 2 * rim;
    const copies = [];
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < ny; j++) {
        const x = -W / 2 + rim + bx / 2 + i * (bx + g) - cx;
        const y = -D / 2 + rim + by / 2 + j * (by + g) - cy;
        copies.push(k(F.translate([x, y, 0])));
      }
    }
    const cavities = k(Manifold.compose(copies));
    const block = roundedBox(-W / 2, -D / 2, -(h + floor), W / 2, D / 2, 0, P.cornerR || 0, Math.min(P.edgeR || 0, rim - 0.5, floor - 0.2));
    const trayM = k(k(block.subtract(cavities)).translate([0, 0, h + floor]));

    const u = undercut(F, -0.01, -h + 0.05);
    if (u) {
      warnings.push(m('warn.trayUndercut', { z: r1(-u.z) }));
    }
    if (g < 2) warnings.push(m('warn.thinGap'));

    return {
      parts: [{ name: m('part.tray', { nx, ny }), file: 'tray.stl', color: 0x4f8fd6, m: trayM }],
      stats: [
        ['stat.traySize', m('stat.sizeValue', { x: r1(W), y: r1(D), z: r1(h + floor) })],
        ['stat.cells', m('unit.count', { n: nx * ny })],
        ['stat.cellVolume', m('stat.mlValue', { ml: r1(model.volume() / 1000) })],
        ['stat.totalVolume', m('stat.mlValue', { ml: r1((model.volume() * nx * ny) / 1000) })],
      ],
    };
  }

  function build(P) {
    if (!model) throw engineError('err.notPrepared');
    const warnings = [];
    const notes = [];
    try {
      let res;
      if (P.type === 'kit') res = siliconeKit(P, warnings, notes);
      else if (P.type === 'tray') res = tray(P, warnings, notes);
      else res = twoPart(P, warnings, notes);
      const parts = res.parts.map((p) => ({
        name: p.name,
        file: p.file,
        color: p.color,
        volume: p.m.volume(),
        ...toArrays(p.m),
      }));
      return { parts, stats: res.stats, warnings, notes, partingZ: res.partingZ, modelOffset: res.modelOffset || null };
    } finally {
      freeAll();
    }
  }

  function toArrays(m) {
    const mesh = m.getMesh();
    const np = mesh.numProp;
    const src = mesh.vertProperties;
    let positions;
    if (np === 3) positions = new Float32Array(src);
    else {
      const n = src.length / np;
      positions = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        positions[i * 3] = src[i * np];
        positions[i * 3 + 1] = src[i * np + 1];
        positions[i * 3 + 2] = src[i * np + 2];
      }
    }
    return { positions, indices: new Uint32Array(mesh.triVerts) };
  }

  return { load, loadSolid, prepare, build };
}


function clampInt(v, lo, hi) {
  return Math.min(hi, Math.max(lo, Math.round(Number(v) || lo)));
}
