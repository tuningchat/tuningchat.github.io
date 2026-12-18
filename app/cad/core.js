// TuningCAD – Kern: Szene, Körper, Skizzen-Container, Auswahl, Verlauf (Rückgängig/Wiederholen)
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import ManifoldModule from 'manifold';

THREE.Object3D.DEFAULT_UP.set(0, 0, 1); // Z zeigt nach oben – wie in Fusion (Z-oben-Einstellung)

export let M = null; // Manifold-Bibliothek
export async function initManifold() {
  M = await ManifoldModule();
  M.setup();
}

/** Weltweit eindeutige Kennung (für gemeinsames Arbeiten mehrerer Personen). */
export function uid() {
  const a = new Uint8Array(10);
  crypto.getRandomValues(a);
  return Array.from(a, (x) => x.toString(36).padStart(2, '0')).join('').slice(0, 16);
}

export const S = {
  bodies: [], // {id,name,pos:Float32Array,idx:Uint32Array,color,visible,obj}
  sketches: [], // siehe sketch.js
  selected: new Set(), // Körper-IDs
  docName: 'Unbenannt',
  seq: 1, // nur noch für Namen
  rev: 0, // lokale Änderungsnummer
  onChange: [], // Rückrufe, wenn sich Körper/Skizzen ändern
};

const COLORS = [0x9fb4c8, 0xd8a25e, 0x7fc48a, 0xc78bd1, 0xe07a6e, 0x6fc2d0, 0xcfc76a, 0xb0b0b0];

// ------------------------------------------------------------------ Szene
export const view = {};
export function initScene(el) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setClearColor(0x1b1f24);
  renderer.localClippingEnabled = true;
  el.appendChild(renderer.domElement);
  const labels = new CSS2DRenderer();
  labels.domElement.style.position = 'absolute';
  labels.domElement.style.inset = '0';
  labels.domElement.style.pointerEvents = 'none';
  el.appendChild(labels.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100000);
  camera.position.set(160, -220, 160);
  // Z zeigt nach oben – muss VOR dem Anlegen der Steuerung gesetzt sein, sonst dreht der Orbit
  // um die falsche Achse (Modell kippt seitlich weg statt sich um die Senkrechte zu drehen).
  camera.up.set(0, 0, 1);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.15;
  controls.screenSpacePanning = true;

  scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(1, -1.5, 2);
  scene.add(sun);
  const sun2 = new THREE.DirectionalLight(0xffffff, 0.6);
  sun2.position.set(-1, 1, -0.5);
  scene.add(sun2);

  const grid = new THREE.GridHelper(400, 40, 0x56606c, 0x343b44);
  grid.rotation.x = Math.PI / 2;
  scene.add(grid);
  const axes = new THREE.Group();
  const ax = (c, x, y, z) => {
    const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(x, y, z)]);
    axes.add(new THREE.Line(g, new THREE.LineBasicMaterial({ color: c })));
  };
  ax(0xe5534b, 60, 0, 0); ax(0x57ab5a, 0, 60, 0); ax(0x539bf5, 0, 0, 60);
  scene.add(axes);

  const bodiesGroup = new THREE.Group();
  const sketchGroup = new THREE.Group();
  const overlay = new THREE.Group();
  scene.add(bodiesGroup, sketchGroup, overlay);

  const tc = new TransformControls(camera, renderer.domElement);
  tc.setSize(0.9);
  scene.add(tc.getHelper());
  tc.addEventListener('dragging-changed', (e) => { controls.enabled = !e.value; });

  Object.assign(view, { renderer, labels, scene, camera, controls, grid, bodiesGroup, sketchGroup, overlay, tc, el, clip: null });

  const resize = () => {
    const w = el.clientWidth, h = el.clientHeight;
    renderer.setSize(w, h);
    labels.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  new ResizeObserver(resize).observe(el);
  resize();
  const loop = () => {
    controls.update();
    renderer.render(scene, camera);
    labels.render(scene, camera);
    requestAnimationFrame(loop);
  };
  loop();
}

// ------------------------------------------------------------------ Körper
export function weld(positions, tol = 1e-5) {
  // Gleiche Punkte zusammenführen (STL & Co. speichern jedes Dreieck mit eigenen Punkten)
  const map = new Map();
  const out = [];
  const idx = new Uint32Array(positions.length / 3);
  const inv = 1 / tol;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    const k = `${Math.round(x * inv)},${Math.round(y * inv)},${Math.round(z * inv)}`;
    let j = map.get(k);
    if (j === undefined) {
      j = out.length / 3;
      out.push(x, y, z);
      map.set(k, j);
    }
    idx[i / 3] = j;
  }
  // entartete Dreiecke entfernen
  const tris = [];
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    if (a !== b && b !== c && a !== c) tris.push(a, b, c);
  }
  return { pos: new Float32Array(out), idx: new Uint32Array(tris) };
}

export function addBody(name, pos, idx, opts = {}) {
  const b = {
    id: opts.id || uid(),
    name: name || `Körper ${S.bodies.length + 1}`,
    pos, idx,
    color: opts.color ?? COLORS[S.bodies.length % COLORS.length],
    visible: true,
  };
  S.bodies.push(b);
  buildBodyObject(b);
  return b;
}

export function replaceGeometry(b, pos, idx) {
  b.pos = pos;
  b.idx = idx;
  b._man = undefined;
  buildBodyObject(b);
}

export function removeBody(b) {
  disposeObj(b.obj);
  S.bodies = S.bodies.filter((x) => x !== b);
  S.selected.delete(b.id);
}

function disposeObj(o) {
  if (!o) return;
  view.bodiesGroup.remove(o);
  o.traverse((c) => { c.geometry?.dispose(); });
}

export function buildBodyObject(b) {
  disposeObj(b.obj);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(b.pos, 3));
  g.setIndex(new THREE.BufferAttribute(b.idx, 1));
  const flat = g.toNonIndexed();
  flat.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({
    color: b.color, metalness: 0.15, roughness: 0.55, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    clippingPlanes: view.clip ? [view.clip] : [],
  });
  const mesh = new THREE.Mesh(flat, mat);
  mesh.userData.body = b;
  const grp = new THREE.Group();
  grp.add(mesh);
  if (b.idx.length / 3 < 400000) {
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(flat, 25),
      new THREE.LineBasicMaterial({ color: 0x15181c, clippingPlanes: view.clip ? [view.clip] : [] }),
    );
    grp.add(edges);
  }
  grp.userData.body = b;
  grp.visible = b.visible;
  b.obj = grp;
  view.bodiesGroup.add(grp);
  paintSelection();
}

export function paintSelection() {
  for (const b of S.bodies) {
    if (!b.obj) continue;
    const m = b.obj.children[0].material;
    const sel = S.selected.has(b.id);
    m.emissive?.setHex(sel ? 0x6a2a00 : 0x000000);
  }
}

export function selectedBodies() {
  return S.bodies.filter((b) => S.selected.has(b.id));
}

export function bodyBox(b) {
  const box = new THREE.Box3();
  const p = b.pos;
  for (let i = 0; i < p.length; i += 3) box.expandByPoint(new THREE.Vector3(p[i], p[i + 1], p[i + 2]));
  return box;
}

// ---- Manifold-Umwandlung
export function toManifold(b) {
  const mesh = new M.Mesh({ numProp: 3, vertProperties: b.pos, triVerts: b.idx });
  const merged = mesh.merge();
  const m = merged && merged.vertProperties ? merged : mesh;
  try {
    return new M.Manifold(m);
  } catch (e) {
    throw new Error(`„${b.name}“ ist kein geschlossener Körper (Netz hat Löcher oder Überschneidungen). `
      + 'Mit „Netz reparieren“ lässt sich das oft beheben.');
  }
}

export function fromManifold(man) {
  const mesh = man.getMesh();
  const np = mesh.numProp;
  let pos;
  if (np === 3) {
    pos = new Float32Array(mesh.vertProperties);
  } else {
    const n = mesh.vertProperties.length / np;
    pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      pos[i * 3] = mesh.vertProperties[i * np];
      pos[i * 3 + 1] = mesh.vertProperties[i * np + 1];
      pos[i * 3 + 2] = mesh.vertProperties[i * np + 2];
    }
  }
  return { pos, idx: new Uint32Array(mesh.triVerts) };
}

export function isClosed(b) {
  if (b._man !== undefined) return b._man;
  try {
    const m = toManifold(b);
    m.delete();
    b._man = true;
  } catch {
    b._man = false;
  }
  return b._man;
}

/** Matrix (THREE.Matrix4) auf die Punkte anwenden. */
export function applyMatrix(b, mat) {
  const p = b.pos.slice();
  const v = new THREE.Vector3();
  for (let i = 0; i < p.length; i += 3) {
    v.set(p[i], p[i + 1], p[i + 2]).applyMatrix4(mat);
    p[i] = v.x; p[i + 1] = v.y; p[i + 2] = v.z;
  }
  let idx = b.idx;
  if (mat.determinant() < 0) {
    // Spiegelung: Dreiecke umdrehen, damit die Außenseite außen bleibt
    idx = b.idx.slice();
    for (let t = 0; t < idx.length; t += 3) { const s = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = s; }
  }
  replaceGeometry(b, p, idx);
}

// ------------------------------------------------------------------ Verlauf
const undoStack = [];
const redoStack = [];
function snapshot() {
  return {
    bodies: S.bodies.map((b) => ({ id: b.id, name: b.name, pos: b.pos, idx: b.idx, color: b.color, visible: b.visible })),
    sketches: JSON.parse(JSON.stringify(S.sketches)),
    seq: S.seq,
  };
}
function restore(s) {
  for (const b of S.bodies) disposeObj(b.obj);
  S.bodies = s.bodies.map((b) => ({ ...b }));
  for (const b of S.bodies) buildBodyObject(b);
  S.sketches = JSON.parse(JSON.stringify(s.sketches));
  S.seq = s.seq;
  S.selected = new Set([...S.selected].filter((id) => S.bodies.some((b) => b.id === id)));
  changed();
}
/** Vor jeder Änderung aufrufen. */
export function checkpoint() {
  undoStack.push(snapshot());
  if (undoStack.length > 60) undoStack.shift();
  redoStack.length = 0;
}
export function undo() {
  if (!undoStack.length) return false;
  redoStack.push(snapshot());
  restore(undoStack.pop());
  return true;
}
export function redo() {
  if (!redoStack.length) return false;
  undoStack.push(snapshot());
  restore(redoStack.pop());
  return true;
}

export function changed() {
  paintSelection();
  for (const f of S.onChange) f();
}

// ------------------------------------------------------------------ Ansicht
export function fitView(boxIn) {
  const box = boxIn || new THREE.Box3();
  if (!boxIn) {
    for (const b of S.bodies) if (b.visible) box.union(bodyBox(b));
  }
  if (box.isEmpty()) box.set(new THREE.Vector3(-50, -50, 0), new THREE.Vector3(50, 50, 50));
  const c = box.getCenter(new THREE.Vector3());
  const r = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 10);
  const dir = view.camera.position.clone().sub(view.controls.target).normalize();
  const dist = r / Math.sin((view.camera.fov * Math.PI) / 360) * 1.1;
  view.controls.target.copy(c);
  view.camera.position.copy(c).addScaledVector(dir, dist);
  view.camera.near = dist / 1000;
  view.camera.far = dist * 100;
  view.camera.updateProjectionMatrix();
}

export function setView(name) {
  const t = view.controls.target;
  const d = view.camera.position.distanceTo(t);
  const dirs = {
    top: [0, -0.0001, 1], bottom: [0, 0.0001, -1], front: [0, -1, 0], back: [0, 1, 0],
    right: [1, 0, 0], left: [-1, 0, 0], iso: [1, -1, 0.8],
  };
  if (name === 'fit') return fitView();
  const v = new THREE.Vector3(...dirs[name]).normalize();
  view.camera.position.copy(t).addScaledVector(v, d);
  view.camera.up.set(0, 0, 1);
}

export function lookAlong(normal, target) {
  const d = view.camera.position.distanceTo(view.controls.target);
  if (target) view.controls.target.copy(target);
  const n = normal.clone().normalize();
  view.camera.position.copy(view.controls.target).addScaledVector(n, d);
  view.camera.up.set(0, 0, 1);
  if (Math.abs(n.z) > 0.99) view.camera.up.set(0, 1, 0);
}

export function label(text, pos, cls = '') {
  const div = document.createElement('div');
  div.className = `dim-label ${cls}`;
  div.textContent = text;
  const o = new CSS2DObject(div);
  o.position.copy(pos);
  return o;
}

export { THREE };

/** Verlauf leeren (z. B. wenn eine andere Person etwas geändert hat). */
export function clearHistory() {
  undoStack.length = 0;
  redoStack.length = 0;
}
