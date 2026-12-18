// TuningCAD – Körper-Operationen (alle über Manifold, exakt und wasserdicht)
import {
  M, S, THREE, addBody, removeBody, replaceGeometry, toManifold, fromManifold, applyMatrix, bodyBox, view,
} from './core.js';

const keep = (man, name, color) => {
  const g = fromManifold(man);
  man.delete();
  if (!g.idx.length) return null;
  return addBody(name, g.pos, g.idx, color !== undefined ? { color } : {});
};

// ------------------------------------------------------------------ Grundkörper
export function primitive(type, p) {
  let m;
  switch (type) {
    case 'box': m = M.Manifold.cube([p.x, p.y, p.z], false); break;
    case 'cyl': m = M.Manifold.cylinder(p.h, p.d / 2, p.d / 2, 96); break;
    case 'cone': m = M.Manifold.cylinder(p.h, p.d / 2, (p.d2 ?? 0) / 2, 96); break;
    case 'sphere': m = M.Manifold.sphere(p.d / 2, 96).translate([0, 0, p.d / 2]); break;
    case 'torus': {
      const cs = M.CrossSection.circle(p.t / 2, 48).translate([p.d / 2, 0]);
      m = cs.revolve(96).translate([0, 0, p.t / 2]);
      cs.delete();
      break;
    }
    case 'tube': {
      const outer = M.Manifold.cylinder(p.h, p.d / 2, p.d / 2, 96);
      const inner = M.Manifold.cylinder(p.h + 2, p.di / 2, p.di / 2, 96).translate([0, 0, -1]);
      m = outer.subtract(inner);
      outer.delete(); inner.delete();
      break;
    }
    default: throw new Error(type);
  }
  const names = { box: 'Quader', cyl: 'Zylinder', cone: 'Kegel', sphere: 'Kugel', torus: 'Torus', tube: 'Rohr' };
  return keep(m, names[type]);
}

// ------------------------------------------------------------------ Kombinieren
/** op: 'add' (verbinden) | 'subtract' (ausschneiden) | 'intersect' (Schnittmenge) */
export function combine(target, tools, op, keepTools) {
  let a = toManifold(target);
  for (const t of tools) {
    const b = toManifold(t);
    const r = op === 'add' ? a.add(b) : op === 'subtract' ? a.subtract(b) : a.intersect(b);
    a.delete(); b.delete();
    a = r;
  }
  const g = fromManifold(a);
  a.delete();
  replaceGeometry(target, g.pos, g.idx);
  if (!keepTools) for (const t of tools) removeBody(t);
  return target;
}

// ------------------------------------------------------------------ Teilen / Schneiden
/** Ebene: Normale n (Vector3, normiert) und Abstand d vom Ursprung (n·x = d) */
export function splitByPlane(b, n, d) {
  const m = toManifold(b);
  const [pos, neg] = m.splitByPlane([n.x, n.y, n.z], d);
  m.delete();
  const out = [];
  const name = b.name;
  const color = b.color;
  removeBody(b);
  const a1 = keep(pos, `${name} (1)`, color);
  const a2 = keep(neg, `${name} (2)`);
  if (a1) out.push(a1);
  if (a2) out.push(a2);
  return out;
}

export function trimByPlane(b, n, d) {
  const m = toManifold(b);
  const r = m.trimByPlane([n.x, n.y, n.z], d);
  m.delete();
  const g = fromManifold(r);
  r.delete();
  if (!g.idx.length) throw new Error('Auf dieser Seite der Ebene bleibt nichts übrig – Seite umdrehen.');
  replaceGeometry(b, g.pos, g.idx);
}

export function splitByBody(b, cutter, keepCutter = true) {
  const m = toManifold(b);
  const c = toManifold(cutter);
  const [inside, outside] = m.split(c);
  m.delete(); c.delete();
  const name = b.name;
  const color = b.color;
  removeBody(b);
  const r = [keep(outside, `${name} (außen)`, color), keep(inside, `${name} (innen)`)].filter(Boolean);
  if (!keepCutter) removeBody(cutter);
  return r;
}

/** Körper in seine getrennten Einzelteile zerlegen (z. B. mehrere Teile in einer STL). */
export function decompose(b) {
  const m = toManifold(b);
  const parts = m.decompose();
  m.delete();
  if (parts.length < 2) {
    parts.forEach((p) => p.delete());
    return [b];
  }
  const name = b.name;
  removeBody(b);
  return parts.map((p, i) => keep(p, `${name} ${i + 1}`)).filter(Boolean);
}

// ------------------------------------------------------------------ Bewegen, Drehen, Skalieren
export function center(b) {
  return bodyBox(b).getCenter(new THREE.Vector3());
}

export function move(b, dx, dy, dz) {
  applyMatrix(b, new THREE.Matrix4().makeTranslation(dx, dy, dz));
}

/** Drehen um eine Achse durch den Mittelpunkt (Grad). */
export function rotate(b, rx, ry, rz, pivot = center(b)) {
  const m = new THREE.Matrix4()
    .makeTranslation(pivot.x, pivot.y, pivot.z)
    .multiply(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(
      THREE.MathUtils.degToRad(rx), THREE.MathUtils.degToRad(ry), THREE.MathUtils.degToRad(rz), 'XYZ')))
    .multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
  applyMatrix(b, m);
}

export function scale(b, sx, sy, sz, pivotMode = 'center') {
  const box = bodyBox(b);
  const p = pivotMode === 'origin' ? new THREE.Vector3()
    : pivotMode === 'bottom' ? new THREE.Vector3((box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, box.min.z)
      : box.getCenter(new THREE.Vector3());
  const m = new THREE.Matrix4()
    .makeTranslation(p.x, p.y, p.z)
    .multiply(new THREE.Matrix4().makeScale(sx, sy, sz))
    .multiply(new THREE.Matrix4().makeTranslation(-p.x, -p.y, -p.z));
  applyMatrix(b, m);
}

export function mirror(b, axis, keepOriginal) {
  const target = keepOriginal ? addBody(`${b.name} (gespiegelt)`, b.pos, b.idx) : b;
  const c = center(b);
  const s = { x: [-1, 1, 1], y: [1, -1, 1], z: [1, 1, -1] }[axis];
  const m = new THREE.Matrix4()
    .makeTranslation(c.x, c.y, c.z)
    .multiply(new THREE.Matrix4().makeScale(...s))
    .multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z));
  applyMatrix(target, m);
  return target;
}

/** Auf den Boden (Z=0) stellen. */
export function dropToFloor(b) {
  const box = bodyBox(b);
  move(b, 0, 0, -box.min.z);
}

export function centerOnOrigin(b) {
  const box = bodyBox(b);
  const c = box.getCenter(new THREE.Vector3());
  move(b, -c.x, -c.y, -box.min.z);
}

/** „Auf Fläche legen“: die angeklickte Fläche (Normale n) nach unten drehen, dann auf Z=0 stellen. */
export function layOnFace(b, n) {
  const q = new THREE.Quaternion().setFromUnitVectors(n.clone().normalize(), new THREE.Vector3(0, 0, -1));
  const c = center(b);
  const m = new THREE.Matrix4()
    .makeTranslation(c.x, c.y, c.z)
    .multiply(new THREE.Matrix4().makeRotationFromQuaternion(q))
    .multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z));
  applyMatrix(b, m);
  dropToFloor(b);
}

export function duplicate(b) {
  const d = addBody(`${b.name} (Kopie)`, b.pos, b.idx);
  return d;
}

/** Netz reparieren: Punkte zusammenführen, Dreiecke prüfen, Löcher über die Hülle nicht schließen. */
export function repair(b) {
  // 1) kräftigeres Verschweißen
  const raw = new Float32Array(b.idx.length * 3);
  for (let i = 0; i < b.idx.length; i++) {
    const v = b.idx[i] * 3;
    raw[i * 3] = b.pos[v]; raw[i * 3 + 1] = b.pos[v + 1]; raw[i * 3 + 2] = b.pos[v + 2];
  }
  const box = bodyBox(b);
  const tol = Math.max(box.getSize(new THREE.Vector3()).length() * 1e-6, 1e-5);
  const map = new Map();
  const out = [];
  const idx = [];
  for (let i = 0; i < raw.length; i += 3) {
    const k = `${Math.round(raw[i] / tol)},${Math.round(raw[i + 1] / tol)},${Math.round(raw[i + 2] / tol)}`;
    let j = map.get(k);
    if (j === undefined) { j = out.length / 3; out.push(raw[i], raw[i + 1], raw[i + 2]); map.set(k, j); }
    idx.push(j);
  }
  // 2) doppelte und entartete Dreiecke entfernen
  const seen = new Set();
  const tris = [];
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], c = idx[t + 1], d = idx[t + 2];
    if (a === c || c === d || a === d) continue;
    const k = [a, c, d].sort((x, y) => x - y).join(',');
    if (seen.has(k)) continue;
    seen.add(k);
    tris.push(a, c, d);
  }
  replaceGeometry(b, new Float32Array(out), new Uint32Array(tris));
  try {
    const m = toManifold(b);
    const g = fromManifold(m);
    m.delete();
    replaceGeometry(b, g.pos, g.idx);
    return true;
  } catch {
    return false;
  }
}

/** Dreiecke reduzieren (vereinfachen) mit Toleranz in mm. */
export function simplify(b, tol) {
  const m = toManifold(b);
  const r = m.simplify(tol);
  m.delete();
  const g = fromManifold(r);
  r.delete();
  replaceGeometry(b, g.pos, g.idx);
}

/** Rundung aller Kanten annähern: Netz verfeinern und glätten. */
export function smooth(b, n) {
  const m = toManifold(b);
  const r1 = m.smoothByNormals().refine(n);
  m.delete();
  const g = fromManifold(r1);
  r1.delete();
  replaceGeometry(b, g.pos, g.idx);
}

/** Hohlkörper (Wandstärke) – über Versatz-Annäherung mit Minkowski. */
export function shell(b, t) {
  const m = toManifold(b);
  const s = M.Manifold.sphere(t, 16);
  // Innenkörper: Komplement schrumpfen ≈ minkowskiDifference
  const inner = m.minkowskiDifference(s);
  const r = m.subtract(inner);
  m.delete(); s.delete(); inner.delete();
  const g = fromManifold(r);
  r.delete();
  replaceGeometry(b, g.pos, g.idx);
}

// ------------------------------------------------------------------ Messen
export function info(b) {
  const box = bodyBox(b);
  const size = box.getSize(new THREE.Vector3());
  let volume = null, area = null, closed = false;
  try {
    const m = toManifold(b);
    volume = m.volume();
    area = m.surfaceArea();
    closed = true;
    m.delete();
  } catch { /* offenes Netz */ }
  return { box, size, volume, area, closed, tris: b.idx.length / 3 };
}

// ------------------------------------------------------------------ Schnittansicht
export function setClip(axis, value, flip) {
  if (!axis) {
    view.clip = null;
  } else {
    const n = { x: new THREE.Vector3(-1, 0, 0), y: new THREE.Vector3(0, -1, 0), z: new THREE.Vector3(0, 0, -1) }[axis];
    if (flip) n.negate();
    view.clip = new THREE.Plane(n, flip ? -value : value);
  }
  for (const b of S.bodies) {
    b.obj?.traverse((o) => {
      if (o.material) { o.material.clippingPlanes = view.clip ? [view.clip] : []; o.material.needsUpdate = true; }
    });
  }
}

// ================================================================== Erweiterte Werkzeuge
const toMat = (m4) => Array.from(m4.elements);

/** Matrix, die die Z-Achse auf Richtung [dir] dreht und nach [p] verschiebt. */
function alignZ(p, dir) {
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir.clone().normalize());
  return new THREE.Matrix4().compose(p.clone(), q, new THREE.Vector3(1, 1, 1));
}

/**
 * Bohrung in eine Fläche: Punkt [p] auf der Fläche, Flächennormale [n] (zeigt nach außen).
 * o = { d, depth, through, kind: 'plain'|'csk'|'cbore', d2, depth2, angle }
 */
export function hole(b, p, n, o) {
  const into = n.clone().normalize().negate();
  const box = bodyBox(b);
  const big = box.getSize(new THREE.Vector3()).length() * 2 + 10;
  const depth = o.through ? big : o.depth;
  const r = o.d / 2;
  // Werkzeug entlang +Z von 0 (Fläche) bis depth, etwas über die Fläche hinaus
  let tool = M.Manifold.cylinder(depth + 0.5, r, r, 64).translate([0, 0, -0.5]);
  if (o.kind === 'cbore' && o.d2 > o.d) {
    const c = M.Manifold.cylinder(o.depth2 + 0.5, o.d2 / 2, o.d2 / 2, 64).translate([0, 0, -0.5]);
    const t2 = tool.add(c); tool.delete(); c.delete(); tool = t2;
  }
  if (o.kind === 'csk' && o.d2 > o.d) {
    const h = (o.d2 - o.d) / 2 / Math.tan(((o.angle || 90) / 2) * Math.PI / 180);
    const c = M.Manifold.cylinder(h + 0.01, o.d2 / 2, r, 64);
    const top = M.Manifold.cylinder(0.5, o.d2 / 2, o.d2 / 2, 64).translate([0, 0, -0.5]);
    const t2 = tool.add(c).add(top); tool.delete(); c.delete(); top.delete(); tool = t2;
  }
  const placed = tool.transform(toMat(alignZ(p, into)));
  tool.delete();
  const m = toManifold(b);
  const res = m.subtract(placed);
  m.delete(); placed.delete();
  const g = fromManifold(res);
  res.delete();
  replaceGeometry(b, g.pos, g.idx);
}

/** Rechteckiges Muster: Kopien in X/Y/Z mit Abstand. merge = zu einem Körper verbinden. */
export function patternRect(b, nx, ny, nz, dx, dy, dz, merge) {
  const out = [];
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) for (let k = 0; k < nz; k++) {
    if (!i && !j && !k) continue;
    const c = duplicate(b);
    move(c, i * dx, j * dy, k * dz);
    out.push(c);
  }
  if (merge && out.length) combine(b, out, 'add', false);
  return out;
}

/** Kreismuster um eine Achse (x|y|z) durch [pivot]. total = Gesamtwinkel (360 = voller Kreis). */
export function patternCircular(b, count, total, axis, pivot, merge) {
  const out = [];
  const full = Math.abs(Math.abs(total) - 360) < 1e-6;
  const step = full ? total / count : total / Math.max(count - 1, 1);
  const ax = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) }[axis];
  for (let i = 1; i < count; i++) {
    const c = duplicate(b);
    const m = new THREE.Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z)
      .multiply(new THREE.Matrix4().makeRotationAxis(ax, (step * i * Math.PI) / 180))
      .multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
    applyMatrix(c, m);
    out.push(c);
  }
  if (merge && out.length) combine(b, out, 'add', false);
  return out;
}

/** Ausrichten an einem Bezugskörper: mode je Achse '', 'min', 'mid', 'max'. */
export function align(ref, bodies, modes) {
  const rb = bodyBox(ref);
  for (const b of bodies) {
    const bb = bodyBox(b);
    const d = [0, 0, 0];
    ['x', 'y', 'z'].forEach((a, i) => {
      const m = modes[a];
      if (m === 'min') d[i] = rb.min[a] - bb.min[a];
      if (m === 'max') d[i] = rb.max[a] - bb.max[a];
      if (m === 'mid') d[i] = (rb.min[a] + rb.max[a]) / 2 - (bb.min[a] + bb.max[a]) / 2;
      if (m === 'on') d[i] = rb.max[a] - bb.min[a]; // obendrauf
    });
    move(b, ...d);
  }
}

/** Konvexe Hülle aller gewählten Körper (neuer Körper). */
export function hull(bodies) {
  const ms = bodies.map(toManifold);
  const h = M.Manifold.hull(ms);
  ms.forEach((m) => m.delete());
  return keep(h, 'Hülle');
}

/** Körper aufdicken (t>0) oder dünner machen (t<0) – gleichmäßiger Versatz aller Flächen. */
export function offsetBody(b, t) {
  const m = toManifold(b);
  const s = M.Manifold.sphere(Math.abs(t), 24);
  const r = t > 0 ? m.minkowskiSum(s) : m.minkowskiDifference(s);
  m.delete(); s.delete();
  const g = fromManifold(r);
  r.delete();
  if (!g.idx.length) throw new Error('Der Körper ist dafür zu dünn.');
  replaceGeometry(b, g.pos, g.idx);
}

/** Abgerundeter Quader (alle Kanten mit Radius r). */
export function roundedBox(x, y, z, r) {
  r = Math.max(0.01, Math.min(r, x / 2 - 0.001, y / 2 - 0.001, z / 2 - 0.001));
  const parts = [];
  for (const px of [r, x - r]) for (const py of [r, y - r]) for (const pz of [r, z - r]) {
    parts.push(M.Manifold.sphere(r, 48).translate([px, py, pz]));
  }
  const h = M.Manifold.hull(parts);
  parts.forEach((p) => p.delete());
  return keep(h, 'Quader (gerundet)');
}

/** Gefaster Quader (alle Kanten mit Fase c). */
export function chamferBox(x, y, z, c) {
  c = Math.max(0.01, Math.min(c, x / 2 - 0.001, y / 2 - 0.001, z / 2 - 0.001));
  const a = M.Manifold.cube([x, y - 2 * c, z - 2 * c]).translate([0, c, c]);
  const b2 = M.Manifold.cube([x - 2 * c, y, z - 2 * c]).translate([c, 0, c]);
  const d = M.Manifold.cube([x - 2 * c, y - 2 * c, z]).translate([c, c, 0]);
  const h = M.Manifold.hull([a, b2, d]);
  a.delete(); b2.delete(); d.delete();
  return keep(h, 'Quader (gefast)');
}

/** Prisma / Sechskant u. ä.: n Ecken, Umkreis-Ø d, Höhe h. */
export function prism(n, d, h) {
  return keep(M.Manifold.cylinder(h, d / 2, d / 2, Math.max(3, n)), `${n}-Kant`);
}

/** Gewindestange (vereinfachtes metrisches Außengewinde, druckbar). */
export function threadRod(d, pitch, length) {
  const depth = 0.6134 * pitch;
  const rMin = d / 2 - depth;
  // Profil: Dreieck in der Schnittebene, schraubenförmig extrudiert über twist
  const turns = length / pitch;
  const segs = 48;
  const prof = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    // Radius schwankt einmal pro Umdrehung → beim Verdrehen entsteht die Schraubenlinie
    const t = i / segs;
    const tri = t < 0.5 ? t * 2 : (1 - t) * 2;
    const rr = rMin + depth * tri;
    prof.push([Math.cos(a) * rr, Math.sin(a) * rr]);
  }
  const cs = new M.CrossSection([prof]);
  const m = cs.extrude(length, Math.max(8, Math.round(turns * 24)), -turns * 360);
  cs.delete();
  return keep(m, `Gewinde M${+d.toFixed(2)}×${pitch}`);
}

// ------------------------------------------------------------------ Text
let fontPromise = null;
export async function getFont() {
  if (!fontPromise) {
    fontPromise = (async () => {
      const { FontLoader } = await import('three/addons/loaders/FontLoader.js');
      return new FontLoader().loadAsync('https://cdn.jsdelivr.net/gh/mrdoob/three.js@r170/examples/fonts/droid/droid_sans_bold.typeface.json');
    })();
  }
  return fontPromise;
}

/** Text als Liste von Polygonen (Außen + Löcher) in mm, Grundlinie bei y=0. */
export async function textPolys(text, size) {
  const font = await getFont();
  const shapes = font.generateShapes(text, size);
  const polys = [];
  for (const s of shapes) {
    polys.push(s.getPoints(8).map((v) => [v.x, v.y]));
    for (const h of s.holes) polys.push(h.getPoints(8).map((v) => [v.x, v.y]));
  }
  return polys.map((p) => {
    if (p.length > 1 && p[0][0] === p[p.length - 1][0] && p[0][1] === p[p.length - 1][1]) p.pop();
    return p;
  }).filter((p) => p.length >= 3);
}

/** 3D-Text: liegt auf der XY-Ebene, Höhe h. */
export async function text3d(text, size, h) {
  const polys = await textPolys(text, size);
  if (!polys.length) throw new Error('Kein darstellbarer Text.');
  const cs = M.CrossSection.evenOdd ? M.CrossSection.evenOdd(polys) : new M.CrossSection(polys, 'EvenOdd');
  const m = cs.extrude(h);
  cs.delete();
  return keep(m, `Text „${text}“`);
}
