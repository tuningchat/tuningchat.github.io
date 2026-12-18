// TuningCAD – Dateien öffnen und speichern (alle gängigen CAD-/3D-Formate)
import { S, THREE, addBody, weld, uid } from './core.js';
import { newSketch, PLANES, tess } from './sketch.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { SVGLoader } from 'three/addons/loaders/SVGLoader.js';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';
import { OBJExporter } from 'three/addons/exporters/OBJExporter.js';
import { PLYExporter } from 'three/addons/exporters/PLYExporter.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';

export const IMPORT_EXT = ['stl', '3mf', 'obj', 'ply', 'glb', 'gltf', 'fbx', 'step', 'stp', 'iges', 'igs', 'brep', 'brp', 'dxf', 'svg', 'off', 'tcad'];

// ------------------------------------------------------------------ OpenCascade (STEP/IGES/BREP), lädt erst bei Bedarf
let occt = null;
// STEP-Modul (LGPL, daher nicht mitgeliefert): wird vom CDN geladen, aber nur ausgeführt,
// wenn es Byte für Byte der geprüften Version entspricht (fester SHA-256-Fingerabdruck).
const OCCT_BASE = 'https://cdn.jsdelivr.net/npm/occt-import-js@0.0.23/dist/';
const OCCT_SHA = {
  'occt-import-js.js': '3fb44ce11d00611f9b3f3c5775d520ebab48930c1f08279b7b1316f05f0d3379',
  'occt-import-js.wasm': '33391fc9d94ea5c869a6718488bf0a9a464222bac9bdc764dfe1690cef281952',
};
async function fetchChecked(name) {
  let r;
  try { r = await fetch(OCCT_BASE + name); } catch (_) { r = null; }
  if (!r || !r.ok) throw new Error('STEP-Modul konnte nicht geladen werden (Internet?)');
  const buf = await r.arrayBuffer();
  const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (h !== OCCT_SHA[name]) throw new Error('STEP-Modul ist verändert – aus Sicherheitsgründen nicht geladen');
  return buf;
}
async function getOcct() {
  if (occt) return occt;
  const [js, wasm] = await Promise.all([fetchChecked('occt-import-js.js'), fetchChecked('occt-import-js.wasm')]);
  if (!window.occtimportjs) {
    const url = URL.createObjectURL(new Blob([js], { type: 'text/javascript' }));
    try {
      await new Promise((res, rej) => {
        const s = document.createElement('script');
        s.src = url;
        s.onload = res;
        s.onerror = () => rej(new Error('STEP-Modul konnte nicht gestartet werden'));
        document.head.appendChild(s);
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  occt = await window.occtimportjs({ wasmBinary: wasm });
  return occt;
}

// ------------------------------------------------------------------ Öffnen
const baseName = (n) => n.replace(/\.[^.]+$/, '');

/** Fügt Körper aus einem three.js-Objekt hinzu (jedes Teil ein eigener Körper). */
function addObject(root, name) {
  root.updateMatrixWorld(true);
  const added = [];
  root.traverse((o) => {
    if (!o.isMesh || !o.geometry?.attributes?.position) return;
    let g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
    g.applyMatrix4(o.matrixWorld);
    const w = weld(g.attributes.position.array);
    g.dispose();
    if (!w.idx.length) return;
    const nm = o.name && o.name !== 'mesh' ? o.name : name;
    let color;
    const mc = Array.isArray(o.material) ? o.material[0]?.color : o.material?.color;
    if (mc && !(mc.r === 1 && mc.g === 1 && mc.b === 1)) color = mc.getHex();
    added.push(addBody(nm, w.pos, w.idx, color !== undefined ? { color } : {}));
  });
  return added;
}

function addGeometry(geo, name) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const w = weld(g.attributes.position.array);
  return [addBody(name, w.pos, w.idx)];
}

export async function openFile(name, buf) {
  const ext = name.split('.').pop().toLowerCase();
  const nm = baseName(name);
  const text = () => new TextDecoder().decode(buf);
  switch (ext) {
    case 'stl': return addGeometry(new STLLoader().parse(buf), nm);
    case 'ply': return addGeometry(new PLYLoader().parse(buf), nm);
    case 'obj': return addObject(new OBJLoader().parse(text()), nm);
    case '3mf': return addObject(new ThreeMFLoader().parse(buf), nm);
    case 'fbx': return addObject(new FBXLoader().parse(buf, ''), nm);
    case 'glb': case 'gltf': {
      const gltf = await new Promise((res, rej) => new GLTFLoader().parse(buf, '', res, rej));
      return addObject(gltf.scene, nm);
    }
    case 'off': return addOff(text(), nm);
    case 'step': case 'stp': case 'iges': case 'igs': case 'brep': case 'brp': {
      const o = await getOcct();
      const data = new Uint8Array(buf);
      const params = { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0005, angularDeflection: 0.3 };
      const r = ext.startsWith('st') ? o.ReadStepFile(data, params)
        : ext.startsWith('ig') ? o.ReadIgesFile(data, params) : o.ReadBrepFile(data, params);
      if (!r.success) throw new Error('Die Datei konnte nicht gelesen werden.');
      const out = [];
      r.meshes.forEach((m, i) => {
        const pos = new Float32Array(m.attributes.position.array);
        const idx = m.index.array;
        const raw = new Float32Array(idx.length * 3);
        for (let k = 0; k < idx.length; k++) {
          raw[k * 3] = pos[idx[k] * 3]; raw[k * 3 + 1] = pos[idx[k] * 3 + 1]; raw[k * 3 + 2] = pos[idx[k] * 3 + 2];
        }
        const w = weld(raw);
        const c = m.color ? new THREE.Color(m.color[0], m.color[1], m.color[2]).getHex() : undefined;
        out.push(addBody(m.name || `${nm} ${i + 1}`, w.pos, w.idx, c !== undefined ? { color: c } : {}));
      });
      return out;
    }
    case 'dxf': return [importDxf(text(), nm)];
    case 'svg': return [importSvg(text(), nm)];
    case 'tcad': return loadProject(buf);
    default: throw new Error(`Format .${ext} wird nicht unterstützt.`);
  }
}

function addOff(t, nm) {
  const lines = t.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  let i = lines[0].toUpperCase().startsWith('OFF') ? 1 : 0;
  if (lines[0].length > 3 && i === 1 && /\d/.test(lines[0])) lines[0] = lines[0].slice(3);
  const [nv, nf] = lines[i++].split(/\s+/).map(Number);
  const v = [];
  for (let k = 0; k < nv; k++) v.push(lines[i++].split(/\s+/).slice(0, 3).map(Number));
  const raw = [];
  for (let k = 0; k < nf; k++) {
    const f = lines[i++].split(/\s+/).map(Number);
    const n = f[0];
    for (let j = 1; j < n - 1; j++) raw.push(...v[f[1]], ...v[f[1 + j]], ...v[f[2 + j]]);
  }
  const w = weld(new Float32Array(raw));
  return [addBody(nm, w.pos, w.idx)];
}

// ---- DXF (2D) → Skizze
function importDxf(t, nm) {
  const L = t.split(/\r?\n/);
  const pairs = [];
  for (let i = 0; i + 1 < L.length; i += 2) pairs.push([parseInt(L[i].trim(), 10), L[i + 1].trim()]);
  const sk = newSketch(PLANES.XY());
  sk.name = nm;
  let inEnt = false;
  for (let i = 0; i < pairs.length; i++) {
    const [c, v] = pairs[i];
    if (c === 2 && v === 'ENTITIES') inEnt = true;
    if (c === 0 && v === 'ENDSEC') inEnt = false;
    if (!inEnt || c !== 0) continue;
    // Gruppencodes bis zum nächsten Element sammeln
    const g = [];
    let j = i + 1;
    for (; j < pairs.length && pairs[j][0] !== 0; j++) g.push(pairs[j]);
    const get = (code) => { const p = g.find((x) => x[0] === code); return p ? parseFloat(p[1]) : 0; };
    if (v === 'LINE') sk.ents.push({ t: 'line', a: [get(10), get(20)], b: [get(11), get(21)] });
    else if (v === 'CIRCLE') sk.ents.push({ t: 'circle', c: [get(10), get(20)], r: get(40) });
    else if (v === 'ARC') {
      const c0 = [get(10), get(20)], r = get(40);
      let a0 = (get(50) * Math.PI) / 180, a1 = (get(51) * Math.PI) / 180;
      if (a1 < a0) a1 += Math.PI * 2;
      const P = (a) => [c0[0] + r * Math.cos(a), c0[1] + r * Math.sin(a)];
      sk.ents.push({ t: 'arc', p1: P(a0), p2: P((a0 + a1) / 2), p3: P(a1) });
    } else if (v === 'LWPOLYLINE') {
      const xs = g.filter((x) => x[0] === 10).map((x) => parseFloat(x[1]));
      const ys = g.filter((x) => x[0] === 20).map((x) => parseFloat(x[1]));
      const closed = (get(70) & 1) === 1;
      sk.ents.push({ t: 'pline', pts: xs.map((x, k) => [x, ys[k]]), closed });
    }
    i = j - 1;
  }
  // Einzelne POLYLINE/VERTEX (altes Format)
  return sk;
}

// ---- SVG → Skizze (Pfade, mm = Einheit der SVG)
function importSvg(t, nm) {
  const data = new SVGLoader().parse(t);
  const sk = newSketch(PLANES.XY());
  sk.name = nm;
  for (const path of data.paths) {
    for (const sp of path.subPaths) {
      const pts = sp.getPoints(24).map((p) => [p.x, -p.y]);
      if (pts.length < 2) continue;
      const closed = Math.hypot(pts[0][0] - pts.at(-1)[0], pts[0][1] - pts.at(-1)[1]) < 0.01;
      if (closed) pts.pop();
      sk.ents.push({ t: 'pline', pts, closed });
    }
  }
  return sk;
}

// ------------------------------------------------------------------ Speichern
function bodiesToScene(bodies) {
  const scene = new THREE.Scene();
  for (const b of bodies) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(b.pos, 3));
    g.setIndex(new THREE.BufferAttribute(b.idx, 1));
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: b.color }));
    m.name = b.name;
    scene.add(m);
  }
  return scene;
}

export const EXPORTS = [
  ['stl', 'STL (3D-Druck)'],
  ['3mf', '3MF (3D-Druck, mehrere Teile)'],
  ['step', 'STEP .step (CAD-Austausch)'],
  ['stp', 'STEP .stp (CAD-Austausch)'],
  ['obj', 'OBJ'],
  ['ply', 'PLY'],
  ['glb', 'GLB / glTF (3D-Ansicht)'],
  ['off', 'OFF'],
  ['dxf', 'DXF (Skizzen, 2D)'],
  ['svg', 'SVG (Skizzen, 2D)'],
  ['tcad', 'TuningCAD-Projekt (alles)'],
];

/** Liefert { name, bytes:Uint8Array, mime } */
export async function exportAs(fmt, bodies, sketches, baseNm) {
  const nm = baseNm || 'TuningCAD';
  switch (fmt) {
    case 'stl': {
      const dv = new STLExporter().parse(bodiesToScene(bodies), { binary: true });
      return { name: `${nm}.stl`, bytes: new Uint8Array(dv.buffer), mime: 'model/stl' };
    }
    case 'obj': return { name: `${nm}.obj`, bytes: strToU8(new OBJExporter().parse(bodiesToScene(bodies))), mime: 'text/plain' };
    case 'ply': {
      const buf = await new Promise((res) => new PLYExporter().parse(bodiesToScene(bodies), res, { binary: true }));
      return { name: `${nm}.ply`, bytes: new Uint8Array(buf), mime: 'application/octet-stream' };
    }
    case 'glb': {
      const buf = await new GLTFExporter().parseAsync(bodiesToScene(bodies), { binary: true });
      return { name: `${nm}.glb`, bytes: new Uint8Array(buf), mime: 'model/gltf-binary' };
    }
    case '3mf': return { name: `${nm}.3mf`, bytes: write3mf(bodies), mime: 'model/3mf' };
    case 'step': case 'stp': return { name: `${nm}.${fmt}`, bytes: strToU8(writeStep(bodies, nm)), mime: 'application/step' };
    case 'off': return { name: `${nm}.off`, bytes: strToU8(writeOff(bodies)), mime: 'text/plain' };
    case 'dxf': return { name: `${nm}.dxf`, bytes: strToU8(writeDxf(sketches)), mime: 'application/dxf' };
    case 'svg': return { name: `${nm}.svg`, bytes: strToU8(writeSvg(sketches)), mime: 'image/svg+xml' };
    case 'tcad': return { name: `${nm}.tcad`, bytes: saveProject(), mime: 'application/octet-stream' };
    default: throw new Error(fmt);
  }
}

function write3mf(bodies) {
  const f = (x) => +x.toFixed(5);
  let objs = '', items = '';
  bodies.forEach((b, i) => {
    const id = i + 1;
    let v = '', t = '';
    for (let k = 0; k < b.pos.length; k += 3) v += `<vertex x="${f(b.pos[k])}" y="${f(b.pos[k + 1])}" z="${f(b.pos[k + 2])}"/>`;
    for (let k = 0; k < b.idx.length; k += 3) t += `<triangle v1="${b.idx[k]}" v2="${b.idx[k + 1]}" v3="${b.idx[k + 2]}"/>`;
    const name = b.name.replace(/[<>&"]/g, '');
    objs += `<object id="${id}" name="${name}" type="model"><mesh><vertices>${v}</vertices><triangles>${t}</triangles></mesh></object>`;
    items += `<item objectid="${id}"/>`;
  });
  const model = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xml:lang="de-DE" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><metadata name="Application">TuningCAD</metadata><resources>${objs}</resources><build>${items}</build></model>`;
  const ct = '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>';
  const rels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>';
  return zipSync({ '[Content_Types].xml': strToU8(ct), '_rels/.rels': strToU8(rels), '3D/3dmodel.model': strToU8(model) });
}

function writeOff(bodies) {
  let nv = 0, nf = 0, vs = '', fs = '';
  for (const b of bodies) {
    for (let k = 0; k < b.pos.length; k += 3) vs += `${b.pos[k]} ${b.pos[k + 1]} ${b.pos[k + 2]}\n`;
    for (let k = 0; k < b.idx.length; k += 3) fs += `3 ${b.idx[k] + nv} ${b.idx[k + 1] + nv} ${b.idx[k + 2] + nv}\n`;
    nv += b.pos.length / 3;
    nf += b.idx.length / 3;
  }
  return `OFF\n${nv} ${nf} 0\n${vs}${fs}`;
}

/** Ebene Dreiecke zu Flächen zusammenfassen und deren Randlinien bestimmen. */
function planarFaces(pos, idx) {
  const nt = idx.length / 3;
  const P = (i) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
  const normals = [];
  const ds = [];
  for (let t = 0; t < nt; t++) {
    const a = P(idx[t * 3]), b = P(idx[t * 3 + 1]), c = P(idx[t * 3 + 2]);
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(...n) || 1;
    n = n.map((x) => x / l);
    normals.push(n);
    ds.push(n[0] * a[0] + n[1] * a[1] + n[2] * a[2]);
  }
  // Nachbarn über gemeinsame Kanten
  const edgeTri = new Map();
  for (let t = 0; t < nt; t++) {
    for (let k = 0; k < 3; k++) {
      const a = idx[t * 3 + k], b = idx[t * 3 + ((k + 1) % 3)];
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      (edgeTri.get(key) || edgeTri.set(key, []).get(key)).push(t);
    }
  }
  const group = new Int32Array(nt).fill(-1);
  const groups = [];
  for (let t = 0; t < nt; t++) {
    if (group[t] >= 0) continue;
    const g = groups.length;
    const list = [t];
    group[t] = g;
    for (let q = 0; q < list.length; q++) {
      const s = list[q];
      for (let k = 0; k < 3; k++) {
        const a = idx[s * 3 + k], b = idx[s * 3 + ((k + 1) % 3)];
        for (const o of edgeTri.get(a < b ? `${a},${b}` : `${b},${a}`)) {
          if (group[o] >= 0) continue;
          const dot = normals[o][0] * normals[t][0] + normals[o][1] * normals[t][1] + normals[o][2] * normals[t][2];
          if (dot > 0.999999 && Math.abs(ds[o] - ds[t]) < 1e-4) { group[o] = g; list.push(o); }
        }
      }
    }
    groups.push(list);
  }
  // Randlinien je Fläche (Halbkanten ohne Gegenstück in derselben Fläche)
  return groups.map((tris) => {
    const half = new Set();
    for (const t of tris) for (let k = 0; k < 3; k++) half.add(`${idx[t * 3 + k]},${idx[t * 3 + ((k + 1) % 3)]}`);
    const next = new Map();
    for (const h of half) {
      const [a, b] = h.split(',').map(Number);
      if (!half.has(`${b},${a}`)) (next.get(a) || next.set(a, []).get(a)).push(b);
    }
    const loops = [];
    for (const [start] of next) {
      while (next.get(start)?.length) {
        const loop = [start];
        let cur = next.get(start).pop();
        let guard = 0;
        while (cur !== start && guard++ < 1e6) {
          loop.push(cur);
          const nx = next.get(cur);
          if (!nx?.length) break;
          cur = nx.pop();
        }
        if (loop.length >= 3) loops.push(loop);
      }
    }
    return { n: normals[tris[0]], p: P(idx[tris[0] * 3]), loops };
  });
}

/** STEP AP214, Volumenkörper aus ebenen Flächen (MANIFOLD_SOLID_BREP) – öffnet sich in Fusion,
 *  SolidWorks, FreeCAD, Onshape, Inventor … als echter Körper. */
function writeStep(bodies, nm) {
  const L = [];
  let n = 0;
  const e = (s) => { n++; L.push(`#${n}=${s};`); return `#${n}`; };
  const num = (x) => { const v = Math.abs(x) < 1e-12 ? 0 : +x; const s = v.toPrecision(10); return /[.eE]/.test(s) ? s.replace('e', 'E') : `${s}.`; };
  const pt = (p) => e(`CARTESIAN_POINT('',(${num(p[0])},${num(p[1])},${num(p[2])}))`);
  const dir = (d) => e(`DIRECTION('',(${num(d[0])},${num(d[1])},${num(d[2])}))`);
  const app = e("APPLICATION_CONTEXT('automotive design')");
  e(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,${app})`);
  const pc = e(`PRODUCT_CONTEXT('',${app},'mechanical')`);
  const safe = nm.replace(/'/g, '');
  const prod = e(`PRODUCT('${safe}','${safe}','',(${pc}))`);
  const pdf = e(`PRODUCT_DEFINITION_FORMATION('','',${prod})`);
  const pdc = e(`PRODUCT_DEFINITION_CONTEXT('part definition',${app},'design')`);
  const pd = e(`PRODUCT_DEFINITION('design','',${pdf},${pdc})`);
  const pds = e(`PRODUCT_DEFINITION_SHAPE('','',${pd})`);
  const len = e('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))');
  const ang = e('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))');
  const sol = e('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())');
  const unc = e(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-05),${len},'distance_accuracy_value','')`);
  const ctx = e(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${unc}))GLOBAL_UNIT_ASSIGNED_CONTEXT((${len},${ang},${sol}))REPRESENTATION_CONTEXT('',''))`);
  const ax = e(`AXIS2_PLACEMENT_3D('',${pt([0, 0, 0])},${dir([0, 0, 1])},${dir([1, 0, 0])})`);
  const solids = [];
  for (const b of bodies) {
    const faces = planarFaces(b.pos, b.idx);
    const P = (i) => [b.pos[i * 3], b.pos[i * 3 + 1], b.pos[i * 3 + 2]];
    const vtx = new Map();
    const V = (i) => { if (!vtx.has(i)) vtx.set(i, e(`VERTEX_POINT('',${pt(P(i))})`)); return vtx.get(i); };
    const edges = new Map();
    const edge = (a, c) => {
      const key = a < c ? `${a},${c}` : `${c},${a}`;
      if (!edges.has(key)) {
        const [s0, s1] = a < c ? [a, c] : [c, a];
        const p0 = P(s0), p1 = P(s1);
        const d = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
        const l = Math.hypot(...d) || 1;
        const line = e(`LINE('',${pt(p0)},${e(`VECTOR('',${dir(d.map((x) => x / l))},${num(l)})`)})`);
        edges.set(key, { id: e(`EDGE_CURVE('',${V(s0)},${V(s1)},${line},.T.)`), s0 });
      }
      const ed = edges.get(key);
      return e(`ORIENTED_EDGE('',*,*,${ed.id},${ed.s0 === a ? '.T.' : '.F.'})`);
    };
    const fids = [];
    for (const f of faces) {
      if (!f.loops.length) continue;
      // größte Randlinie = Außenrand
      const area = (loop) => {
        let s = [0, 0, 0];
        for (let k = 0; k < loop.length; k++) {
          const p = P(loop[k]), q = P(loop[(k + 1) % loop.length]);
          s = [s[0] + p[1] * q[2] - p[2] * q[1], s[1] + p[2] * q[0] - p[0] * q[2], s[2] + p[0] * q[1] - p[1] * q[0]];
        }
        return Math.abs(s[0] * f.n[0] + s[1] * f.n[1] + s[2] * f.n[2]);
      };
      const sorted = [...f.loops].sort((a, c) => area(c) - area(a));
      const bounds = sorted.map((loop, k) => {
        const el = e(`EDGE_LOOP('',(${loop.map((v, j) => edge(v, loop[(j + 1) % loop.length])).join(',')}))`);
        return e(`${k === 0 ? 'FACE_OUTER_BOUND' : 'FACE_BOUND'}('',${el},.T.)`);
      });
      const ref = Math.abs(f.n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      const r = [ref[0] - f.n[0] * (ref[0] * f.n[0] + ref[1] * f.n[1] + ref[2] * f.n[2]), ref[1] - f.n[1] * (ref[0] * f.n[0] + ref[1] * f.n[1] + ref[2] * f.n[2]), ref[2] - f.n[2] * (ref[0] * f.n[0] + ref[1] * f.n[1] + ref[2] * f.n[2])];
      const rl = Math.hypot(...r) || 1;
      const plane = e(`PLANE('',${e(`AXIS2_PLACEMENT_3D('',${pt(f.p)},${dir(f.n)},${dir(r.map((x) => x / rl))})`)})`);
      fids.push(e(`ADVANCED_FACE('',(${bounds.join(',')}),${plane},.T.)`));
    }
    const shell = e(`CLOSED_SHELL('',(${fids.join(',')}))`);
    solids.push(e(`MANIFOLD_SOLID_BREP('${b.name.replace(/'/g, '')}',${shell})`));
  }
  const rep = e(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(${ax},${solids.join(',')}),${ctx})`);
  e(`SHAPE_DEFINITION_REPRESENTATION(${pds},${rep})`);
  const date = new Date().toISOString().slice(0, 19);
  return `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('TuningCAD'),'2;1');\nFILE_NAME('${safe}.step','${date}',(''),(''),'TuningCAD','TuningCAD','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));\nENDSEC;\nDATA;\n${L.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
}

/** 2D-Zeichnung aller Skizzen (in Skizzen-Koordinaten, jede Skizze eigene Ebene/Layer). */
function writeDxf(sketches) {
  if (!sketches.length) throw new Error('Keine Skizze vorhanden – DXF/SVG enthalten nur Skizzen.');
  const o = ['0', 'SECTION', '2', 'ENTITIES'];
  for (const sk of sketches) {
    const layer = sk.name.replace(/[^A-Za-z0-9_-]/g, '_');
    for (const e of sk.ents) {
      if (e.t === 'circle') {
        o.push('0', 'CIRCLE', '8', layer, '10', e.c[0], '20', e.c[1], '30', 0, '40', e.r);
        continue;
      }
      const t = tess(e);
      const pts = t.closed ? [...t.pts, t.pts[0]] : t.pts;
      for (let i = 0; i + 1 < pts.length; i++) {
        o.push('0', 'LINE', '8', layer, '10', pts[i][0], '20', pts[i][1], '30', 0, '11', pts[i + 1][0], '21', pts[i + 1][1], '31', 0);
      }
    }
  }
  o.push('0', 'ENDSEC', '0', 'EOF');
  return o.join('\r\n');
}

function writeSvg(sketches) {
  if (!sketches.length) throw new Error('Keine Skizze vorhanden – DXF/SVG enthalten nur Skizzen.');
  const paths = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const sk of sketches) {
    for (const e of sk.ents) {
      const t = tess(e);
      if (t.pts.length < 2) continue;
      for (const [x, y] of t.pts) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, -y); maxY = Math.max(maxY, -y); }
      paths.push(`<path d="M${t.pts.map((p) => `${p[0].toFixed(4)} ${(-p[1]).toFixed(4)}`).join(' L')}${t.closed ? ' Z' : ''}" fill="none" stroke="black" stroke-width="0.25"/>`);
    }
  }
  const w = maxX - minX, h = maxY - minY;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="${minX} ${minY} ${w} ${h}">\n${paths.join('\n')}\n</svg>\n`;
}

// ------------------------------------------------------------------ Projekt (.tcad = ZIP mit JSON + Netzen)
export function saveProject() {
  const files = {};
  const meta = { app: 'TuningCAD', version: 1, name: S.docName, bodies: [], sketches: S.sketches };
  for (const b of S.bodies) {
    meta.bodies.push({ id: b.id, name: b.name, color: b.color, visible: b.visible });
    files[`b/${b.id}.pos`] = new Uint8Array(b.pos.buffer.slice(b.pos.byteOffset, b.pos.byteOffset + b.pos.byteLength));
    files[`b/${b.id}.idx`] = new Uint8Array(b.idx.buffer.slice(b.idx.byteOffset, b.idx.byteOffset + b.idx.byteLength));
  }
  files['project.json'] = strToU8(JSON.stringify(meta));
  return zipSync(files, { level: 6 });
}

export function loadProject(buf) {
  const z = unzipSync(new Uint8Array(buf));
  const meta = JSON.parse(strFromU8(z['project.json']));
  const added = [];
  for (const m of meta.bodies) {
    const pos = new Float32Array(z[`b/${m.id}.pos`].slice().buffer);
    const idx = new Uint32Array(z[`b/${m.id}.idx`].slice().buffer);
    const b = addBody(m.name, pos, idx, { color: m.color, id: m.id });
    b.visible = m.visible !== false;
    if (b.obj) b.obj.visible = b.visible;
    added.push(b);
  }
  for (const sk of meta.sketches || []) S.sketches.push({ ...sk, id: sk.id || uid() });
  if (meta.name) S.docName = meta.name;
  return added;
}
