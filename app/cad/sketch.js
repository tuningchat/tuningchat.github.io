// TuningCAD – Skizzen: Ebenen, Elemente, Profile, Bemaßung, Extrudieren, Drehen
import {
  M, S, THREE, view, addBody, replaceGeometry, toManifold, fromManifold, bodyBox, label, uid,
} from './core.js';

const EPS = 1e-3;
const V = (x, y, z) => new THREE.Vector3(x, y, z);

// ------------------------------------------------------------------ Ebenen
export function makePlane(o, n, uHint) {
  n = n.clone().normalize();
  let u;
  if (uHint) {
    u = uHint.clone().sub(n.clone().multiplyScalar(uHint.dot(n))).normalize();
  } else if (Math.abs(n.z) < 0.9) {
    u = V(0, 0, 1).cross(n).normalize();
  } else {
    u = V(1, 0, 0).sub(n.clone().multiplyScalar(n.x)).normalize();
  }
  const v = n.clone().cross(u).normalize();
  return { o: o.toArray(), n: n.toArray(), u: u.toArray(), v: v.toArray() };
}

export const PLANES = {
  XY: () => ({ o: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] }),
  XZ: () => ({ o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], n: [0, -1, 0] }),
  YZ: () => ({ o: [0, 0, 0], u: [0, 1, 0], v: [0, 0, 1], n: [1, 0, 0] }),
};

export function planeMatrix(pl) {
  const [u, v, n, o] = [pl.u, pl.v, pl.n, pl.o].map((a) => V(...a));
  return new THREE.Matrix4().makeBasis(u, v, n).setPosition(o);
}

export function toWorld(sk, x, y, z = 0) {
  return V(x, y, z).applyMatrix4(planeMatrix(sk.plane));
}

export function newSketch(plane, parentBody = null) {
  const sk = { id: uid(), name: `Skizze ${S.sketches.length + 1}`, plane, ents: [], visible: true, parent: parentBody };
  S.sketches.push(sk);
  return sk;
}

// ------------------------------------------------------------------ Geometrie der Elemente
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function arcCenter(p1, p2, p3) {
  const [ax, ay] = p1, [bx, by] = p2, [cx, cy] = p3;
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-9) return null;
  const ux = ((ax * ax + ay * ay) * (by - cy) + (bx * bx + by * by) * (cy - ay) + (cx * cx + cy * cy) * (ay - by)) / d;
  const uy = ((ax * ax + ay * ay) * (cx - bx) + (bx * bx + by * by) * (ax - cx) + (cx * cx + cy * cy) * (bx - ax)) / d;
  return [ux, uy];
}

/** Punkte eines Elements; closed = geschlossene Form. */
export function tess(e) {
  const seg = 96;
  switch (e.t) {
    case 'line': return { pts: [e.a, e.b], closed: false };
    case 'rect': {
      const x0 = Math.min(e.a[0], e.b[0]), x1 = Math.max(e.a[0], e.b[0]);
      const y0 = Math.min(e.a[1], e.b[1]), y1 = Math.max(e.a[1], e.b[1]);
      const r = Math.min(e.r || 0, (x1 - x0) / 2 - EPS, (y1 - y0) / 2 - EPS);
      if (r <= EPS) return { pts: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], closed: true };
      const pts = [];
      const corner = (cx, cy, a0) => {
        for (let i = 0; i <= 12; i++) {
          const a = a0 + (i / 12) * Math.PI / 2;
          pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
        }
      };
      corner(x1 - r, y0 + r, -Math.PI / 2); corner(x1 - r, y1 - r, 0);
      corner(x0 + r, y1 - r, Math.PI / 2); corner(x0 + r, y0 + r, Math.PI);
      return { pts, closed: true };
    }
    case 'circle': {
      const pts = [];
      for (let i = 0; i < seg; i++) {
        const a = (i / seg) * Math.PI * 2;
        pts.push([e.c[0] + e.r * Math.cos(a), e.c[1] + e.r * Math.sin(a)]);
      }
      return { pts, closed: true };
    }
    case 'arc': {
      const c = arcCenter(e.p1, e.p2, e.p3);
      if (!c) return { pts: [e.p1, e.p3], closed: false };
      const r = dist(c, e.p1);
      const ang = (p) => Math.atan2(p[1] - c[1], p[0] - c[0]);
      let a1 = ang(e.p1), a2 = ang(e.p2), a3 = ang(e.p3);
      // Richtung so wählen, dass p2 auf dem Bogen liegt
      const norm = (a) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      let sweep = norm(a3 - a1);
      if (norm(a2 - a1) > sweep) sweep -= 2 * Math.PI;
      const n = Math.max(8, Math.ceil(Math.abs(sweep) / (2 * Math.PI) * seg));
      const pts = [];
      for (let i = 0; i <= n; i++) {
        const a = a1 + (i / n) * sweep;
        pts.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]);
      }
      pts[0] = e.p1; pts[pts.length - 1] = e.p3;
      return { pts, closed: false };
    }
    case 'poly': {
      const pts = [];
      for (let i = 0; i < e.n; i++) {
        const a = ((e.rot || 0) * Math.PI) / 180 + (i / e.n) * Math.PI * 2;
        pts.push([e.c[0] + e.r * Math.cos(a), e.c[1] + e.r * Math.sin(a)]);
      }
      return { pts, closed: true };
    }
    case 'slot': {
      const ang = Math.atan2(e.b[1] - e.a[1], e.b[0] - e.a[0]);
      const pts = [];
      for (let i = 0; i <= 24; i++) {
        const a = ang - Math.PI / 2 + (i / 24) * Math.PI;
        pts.push([e.b[0] + e.r * Math.cos(a), e.b[1] + e.r * Math.sin(a)]);
      }
      for (let i = 0; i <= 24; i++) {
        const a = ang + Math.PI / 2 + (i / 24) * Math.PI;
        pts.push([e.a[0] + e.r * Math.cos(a), e.a[1] + e.r * Math.sin(a)]);
      }
      return { pts, closed: true };
    }
    case 'spline': {
      if (e.pts.length < 2) return { pts: e.pts, closed: false };
      const c = new THREE.CatmullRomCurve3(e.pts.map((p) => V(p[0], p[1], 0)), !!e.closed, 'centripetal');
      const pts = c.getPoints(e.pts.length * 16).map((p) => [p.x, p.y]);
      if (e.closed) pts.pop();
      return { pts, closed: !!e.closed };
    }
    case 'pline': return { pts: e.pts, closed: !!e.closed };
    default: return { pts: [], closed: false };
  }
}

/** Fangpunkte eines Elements (Endpunkte, Mittelpunkte, Ecken). */
export function keyPoints(e) {
  switch (e.t) {
    case 'line': return [e.a, e.b, [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2]];
    case 'rect': return [e.a, e.b, [e.a[0], e.b[1]], [e.b[0], e.a[1]], [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2]];
    case 'circle': return [e.c, [e.c[0] + e.r, e.c[1]], [e.c[0] - e.r, e.c[1]], [e.c[0], e.c[1] + e.r], [e.c[0], e.c[1] - e.r]];
    case 'arc': { const c = arcCenter(e.p1, e.p2, e.p3); return [e.p1, e.p3, ...(c ? [c] : [])]; }
    case 'poly': return [e.c, ...tess(e).pts];
    case 'slot': return [e.a, e.b];
    case 'spline': case 'pline': return e.pts;
    default: return [];
  }
}

// ------------------------------------------------------------------ Profile (geschlossene Bereiche)
export function loops(sk) {
  const out = [];
  const open = [];
  for (const e of sk.ents) {
    if (e.constr) continue;
    const t = tess(e);
    if (t.pts.length < 2) continue;
    if (t.closed) out.push(t.pts.slice());
    else open.push(t.pts.slice());
  }
  // offene Linien/Bögen zu geschlossenen Zügen verbinden
  const used = new Array(open.length).fill(false);
  const same = (p, q) => dist(p, q) < 0.01;
  for (let i = 0; i < open.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    let chain = open[i].slice();
    let grew = true;
    while (grew && !same(chain[0], chain[chain.length - 1])) {
      grew = false;
      for (let j = 0; j < open.length; j++) {
        if (used[j]) continue;
        const s = open[j];
        const end = chain[chain.length - 1];
        if (same(end, s[0])) { chain = chain.concat(s.slice(1)); }
        else if (same(end, s[s.length - 1])) { chain = chain.concat(s.slice(0, -1).reverse()); }
        else continue;
        used[j] = true;
        grew = true;
        break;
      }
    }
    if (chain.length > 3 && same(chain[0], chain[chain.length - 1])) {
      chain.pop();
      out.push(chain);
    }
  }
  return out;
}

function inside(pt, poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
const area = (p) => Math.abs(p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0) / 2);

/** Bereich unter einem Punkt: kleinste umschließende Kontur minus darin liegende Konturen. */
export function regionAt(sk, pt) {
  const ls = loops(sk);
  const containing = ls.filter((l) => inside(pt, l)).sort((a, b) => area(a) - area(b));
  if (!containing.length) return null;
  const outer = containing[0];
  const holes = ls.filter((l) => l !== outer && area(l) < area(outer) && inside(l[0], outer)
    && !ls.some((m) => m !== outer && m !== l && area(m) < area(outer) && area(m) > area(l) && inside(l[0], m) && inside(m[0], outer)));
  return [outer, ...holes];
}

/** CrossSection aus allen Profilen oder aus gewählten Bereichen (Klickpunkten). */
export function crossSection(sk, picks) {
  let polys;
  if (picks && picks.length) {
    const regions = picks.map((p) => regionAt(sk, p)).filter(Boolean);
    if (!regions.length) throw new Error('An den gewählten Stellen ist kein geschlossener Bereich.');
    const parts = regions.map((r) => M.CrossSection.evenOdd(r));
    const cs = M.CrossSection.union(parts);
    parts.forEach((p) => p.delete());
    return cs;
  }
  polys = loops(sk);
  if (!polys.length) throw new Error('Die Skizze hat keine geschlossene Kontur. Linien müssen sich an den Enden treffen.');
  return M.CrossSection.evenOdd(polys);
}

// ------------------------------------------------------------------ Extrudieren / Drehen
/** op: new | add | subtract | intersect.  dist: mm (negativ = Gegenrichtung) */
export function extrude(sk, { distance, symmetric = false, op = 'new', picks, taper = 0, targets = [] }) {
  const cs = crossSection(sk, picks);
  const h = Math.abs(distance);
  if (h < 1e-6) { cs.delete(); throw new Error('Abstand darf nicht 0 sein.'); }
  let scaleTop = 1;
  if (taper) {
    // Verjüngung in Grad → Skalierung oben (Annäherung über die Profilgröße)
    const bb = cs.bounds();
    const w = Math.max(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1]) / 2;
    scaleTop = Math.max(0, (w - h * Math.tan((taper * Math.PI) / 180)) / w);
  }
  let m = cs.extrude(h, 0, 0, [scaleTop, scaleTop], false);
  cs.delete();
  const zOff = symmetric ? -h / 2 : distance < 0 ? -h : 0;
  if (distance < 0 && !symmetric && scaleTop !== 1) {
    const f = m.mirror([0, 0, 1]); m.delete(); m = f;
    const t = m.translate([0, 0, 0]); m.delete(); m = t;
  } else if (zOff) {
    const t = m.translate([0, 0, zOff]); m.delete(); m = t;
  }
  return applyResult(sk, m, op, targets, 'Extrusion');
}

/** axis: 'x' | 'y' | {a,b} (Linie in der Skizze) */
export function revolve(sk, { axis = 'y', angle = 360, op = 'new', picks, targets = [] }) {
  let cs = crossSection(sk, picks);
  // In ein Achsen-System bringen, in dem die Drehachse die Y-Achse ist
  let A = [0, 0], D = [0, 1];
  if (axis === 'x') D = [1, 0];
  else if (typeof axis === 'object') { A = axis.a; const l = dist(axis.a, axis.b); D = [(axis.b[0] - axis.a[0]) / l, (axis.b[1] - axis.a[1]) / l]; }
  const P = [D[1], -D[0]]; // senkrecht zur Achse (rechte Seite)
  // 2D: (x,y) -> (p,q) mit p = (pt-A)·P, q = (pt-A)·D
  const m3 = [P[0], D[0], 0, P[1], D[1], 0, -(A[0] * P[0] + A[1] * P[1]), -(A[0] * D[0] + A[1] * D[1]), 1];
  let local = cs.transform(m3);
  cs.delete();
  // nur die Seite mit positivem p verwenden; liegt alles links, spiegeln
  const bb = local.bounds();
  if (bb.max[0] <= 1e-6) { const f = local.mirror([1, 0]); local.delete(); local = f; }
  let man = local.revolve(128, angle);
  local.delete();
  // zurück: Achse (Z nach revolve) = D, X = P, Y = Normale der Skizze
  const D3 = V(D[0], D[1], 0), P3 = V(P[0], P[1], 0), N3 = V(0, 0, 1);
  const basis = new THREE.Matrix4().makeBasis(P3, N3, D3).setPosition(V(A[0], A[1], 0));
  if (basis.determinant() < 0) basis.makeBasis(P3, N3.clone().negate(), D3).setPosition(V(A[0], A[1], 0));
  const t = man.transform(Array.from(basis.elements));
  man.delete();
  man = t;
  return applyResult(sk, man, op, targets, 'Drehung');
}

function applyResult(sk, localMan, op, targets, name) {
  const w = localMan.transform(Array.from(planeMatrix(sk.plane).elements));
  localMan.delete();
  if (op === 'new' || !targets.length) {
    const g = fromManifold(w);
    w.delete();
    if (op === 'subtract') throw new Error('Zum Ausschneiden muss ein Körper ausgewählt oder die Skizze auf einem Körper sein.');
    return [addBody(name, g.pos, g.idx)];
  }
  const res = [];
  for (const b of targets) {
    const m = toManifold(b);
    const r = op === 'add' ? m.add(w) : op === 'subtract' ? m.subtract(w) : m.intersect(w);
    m.delete();
    const g = fromManifold(r);
    r.delete();
    replaceGeometry(b, g.pos, g.idx);
    res.push(b);
  }
  w.delete();
  return res;
}

/** Körper, deren Hüllquader die Extrusion berühren könnten. */
export function touchingBodies(sk) {
  const ls = loops(sk);
  if (!ls.length) return [];
  const pts = ls.flat().map(([x, y]) => toWorld(sk, x, y));
  const box = new THREE.Box3().setFromPoints(pts);
  box.expandByScalar(1e6 * 0 + 1);
  const n = V(...sk.plane.n);
  // entlang der Normale großzügig erweitern
  box.expandByPoint(box.min.clone().addScaledVector(n, 10000));
  box.expandByPoint(box.max.clone().addScaledVector(n, -10000));
  return S.bodies.filter((b) => b.visible && bodyBox(b).intersectsBox(box));
}

// ------------------------------------------------------------------ Kontur eines Körpers in die Skizze übernehmen
export function projectBodies(sk, bodies) {
  const inv = planeMatrix(sk.plane).invert();
  let n = 0;
  for (const b of bodies) {
    let m;
    try { m = toManifold(b); } catch { continue; }
    const local = m.transform(Array.from(inv.elements));
    m.delete();
    // knapp unterhalb der Skizzenebene schneiden (in den Körper hinein)
    let cs = local.slice(-0.01);
    if (cs.isEmpty()) { cs.delete(); cs = local.slice(0.01); }
    local.delete();
    for (const poly of cs.toPolygons()) {
      sk.ents.push({ t: 'pline', pts: poly.map((p) => [round(p[0]), round(p[1])]), closed: true });
      n++;
    }
    cs.delete();
  }
  return n;
}

export function offsetEntity(sk, e, d) {
  const t = tess(e);
  if (!t.closed) throw new Error('Versatz geht nur bei geschlossenen Formen (Rechteck, Kreis, Polygon, …).');
  const cs = M.CrossSection.evenOdd([t.pts]);
  const o = cs.offset(d, 'Round', 2, 64);
  cs.delete();
  for (const poly of o.toPolygons()) sk.ents.push({ t: 'pline', pts: poly.map((p) => [round(p[0]), round(p[1])]), closed: true });
  o.delete();
}

const round = (x) => Math.round(x * 10000) / 10000;

// ------------------------------------------------------------------ Bemaßung
export function describe(e) {
  const f = (x) => (Math.round(x * 100) / 100).toString().replace('.', ',');
  switch (e.t) {
    case 'line': return `${f(dist(e.a, e.b))} mm`;
    case 'rect': return `${f(Math.abs(e.b[0] - e.a[0]))} × ${f(Math.abs(e.b[1] - e.a[1]))}`;
    case 'circle': return `Ø ${f(e.r * 2)}`;
    case 'arc': { const c = arcCenter(e.p1, e.p2, e.p3); return c ? `R ${f(dist(c, e.p1))}` : ''; }
    case 'poly': return `${e.n}-Eck Ø ${f(e.r * 2)}`;
    case 'slot': return `${f(dist(e.a, e.b) + 2 * e.r)} × ${f(2 * e.r)}`;
    default: return '';
  }
}

export function labelPos(e) {
  switch (e.t) {
    case 'line': return [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2];
    case 'rect': return [(e.a[0] + e.b[0]) / 2, Math.max(e.a[1], e.b[1])];
    case 'circle': return [e.c[0] + e.r * 0.7071, e.c[1] + e.r * 0.7071];
    case 'arc': return e.p2;
    case 'poly': return [e.c[0], e.c[1] + e.r];
    case 'slot': return [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2 + e.r];
    default: return null;
  }
}

/** Endpunkt verschieben und alle daran hängenden Linien-Enden mitnehmen. */
export function moveVertex(sk, from, to) {
  for (const e of sk.ents) {
    for (const k of ['a', 'b', 'p1', 'p3']) {
      if (e[k] && dist(e[k], from) < 0.01) e[k] = [...to];
    }
  }
}

// ------------------------------------------------------------------ Darstellung
export function renderSketches(activeId) {
  const g = view.sketchGroup;
  for (const c of [...g.children]) {
    g.remove(c);
    c.traverse((o) => { o.geometry?.dispose(); if (o.element) o.element.remove(); });
  }
  for (const sk of S.sketches) {
    if (!sk.visible && sk.id !== activeId) continue;
    const active = sk.id === activeId;
    const grp = new THREE.Group();
    grp.matrixAutoUpdate = false;
    grp.matrix.copy(planeMatrix(sk.plane));
    sk.ents.forEach((e, i) => {
      const t = tess(e);
      if (t.pts.length < 2) return;
      const pts = t.pts.map((p) => V(p[0], p[1], 0.02));
      if (t.closed) pts.push(pts[0].clone());
      const sel = active && sk._sel === i;
      const mat = e.constr
        ? new THREE.LineDashedMaterial({ color: 0xffa657, dashSize: 2, gapSize: 1.5, depthTest: !active })
        : new THREE.LineBasicMaterial({ color: sel ? 0xffd54f : active ? 0xffffff : 0x8fb3ff, depthTest: !active });
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), mat);
      if (e.constr) line.computeLineDistances();
      line.renderOrder = 10;
      line.userData = { sketch: sk.id, ent: i };
      grp.add(line);
      if (active) {
        const lp = labelPos(e);
        const txt = describe(e);
        if (lp && txt && sk.showDims !== false) {
          const l = label(txt, V(lp[0], lp[1], 0.1), sel ? 'm' : '');
          l.element.dataset.ent = i;
          grp.add(l);
        }
      }
    });
    // Profile leicht einfärben
    if (active || sk.visible) {
      try {
        const ls = loops(sk);
        if (ls.length) {
          const shapes = [];
          for (const l of ls) shapes.push(new THREE.Shape(l.map((p) => new THREE.Vector2(p[0], p[1]))));
          const geo = new THREE.ShapeGeometry(shapes);
          const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
            color: 0x4f8cff, transparent: true, opacity: active ? 0.18 : 0.1, side: THREE.DoubleSide, depthWrite: false,
          }));
          mesh.position.z = 0.01;
          grp.add(mesh);
        }
      } catch { /* Darstellung optional */ }
    }
    // gewählte Bereiche
    if (active && sk._picks?.length) {
      for (const p of sk._picks) {
        const r = regionAt(sk, p);
        if (!r) continue;
        const shape = new THREE.Shape(r[0].map((q) => new THREE.Vector2(q[0], q[1])));
        shape.holes = r.slice(1).map((h) => new THREE.Path(h.map((q) => new THREE.Vector2(q[0], q[1]))));
        const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({
          color: 0xff6a00, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false,
        }));
        mesh.position.z = 0.015;
        grp.add(mesh);
      }
    }
    g.add(grp);
  }
}
