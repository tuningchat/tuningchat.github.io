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
