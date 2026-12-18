// TuningCAD – Oberfläche und Bedienung
import {
  S, THREE, view, initScene, initManifold, addBody, removeBody, selectedBodies, paintSelection, checkpoint,
  undo, redo, changed, fitView, setView, lookAlong, label, bodyBox, applyMatrix, isClosed,
} from './core.js';
import * as ops from './ops.js';
import * as sk from './sketch.js';
import { openFile, exportAs, EXPORTS } from './io.js';
import { bridge } from './bridge.js';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';

const $ = (id) => document.getElementById(id);
const fmt = (x, d = 2) => (Math.round(x * 10 ** d) / 10 ** d).toLocaleString('de-DE');
const ui = { tab: 'create', mode: 'select', pick: null, measure: [], editing: null };

// ------------------------------------------------------------------ Hilfen
export function toast(msg, err = false) {
  const t = $('toast');
  t.textContent = msg;
  t.className = err ? 'err' : '';
  t.style.display = 'block';
  clearTimeout(t._h);
  t._h = setTimeout(() => { t.style.display = 'none'; }, err ? 6000 : 2800);
}
// Hinweise erscheinen kurz und verschwinden dann, damit sie die Konstruktion nicht verdecken
let statusT = 0;
const status = (s, ms) => {
  const el = $('status');
  el.textContent = s || '';
  el.classList.remove('fade');
  clearTimeout(statusT);
  if (s) statusT = setTimeout(() => el.classList.add('fade'), ms || Math.min(6000, 2500 + s.length * 40));
};
const hint = (s) => status(s);
async function busy(text, fn) {
  $('busyText').textContent = text;
  $('busy').classList.add('show');
  await new Promise((r) => setTimeout(r, 30));
  try { return await fn(); } finally { $('busy').classList.remove('show'); }
}
async function act(text, fn) {
  try {
    checkpoint();
    const r = await busy(text, fn);
    changed();
    return r;
  } catch (e) {
    undo();
    toast(e.message || String(e), true);
    console.error(e);
    return null;
  }
}

// ------------------------------------------------------------------ Bedienfeld (rechts / unten)
function panel(title, html, onOk, okText = 'OK', extra) {
  const p = $('panel');
  p.classList.remove('mini');
  p.innerHTML = `<h3 id="pHead"><span>${title}</span><span><button class="x" id="pMin" title="Einklappen">▾</button><button class="x" id="pClose">✕</button></span></h3><div class="pbody">${html}</div>`
    + (onOk ? `<div class="pfoot"><button class="btn" id="pCancel">Abbrechen</button><button class="btn pri" id="pOk">${okText}</button></div>` : '');
  p.classList.add('show');
  const mini = () => { p.classList.toggle('mini'); $('pMin').textContent = p.classList.contains('mini') ? '▴' : '▾'; };
  $('pMin').onclick = (e) => { e.stopPropagation(); mini(); };
  // Eingabefeld angetippt (Handy-Tastatur): Feld sichtbar halten
  p.querySelectorAll('input, select').forEach((i) => i.addEventListener('focus', () => setTimeout(() => i.scrollIntoView({ block: 'nearest' }), 300)));
  const close = () => { p.classList.remove('show'); p.innerHTML = ''; extra?.onClose?.(); };
  $('pClose').onclick = close;
  if (onOk) {
    $('pCancel').onclick = close;
    $('pOk').onclick = async () => { if ((await onOk()) !== false) close(); };
  }
  p.querySelectorAll('.seg').forEach((seg) => {
    seg.querySelectorAll('button').forEach((b) => {
      b.onclick = () => { seg.querySelectorAll('button').forEach((x) => x.classList.remove('on')); b.classList.add('on'); seg.dataset.v = b.dataset.v; seg.onchange?.(); };
    });
  });
  p.querySelectorAll('input').forEach((i) => i.addEventListener('keydown', (e) => { if (e.key === 'Enter') $('pOk')?.click(); }));
  return { close, el: p };
}
const closePanel = () => { $('panel').classList.remove('show'); $('panel').innerHTML = ''; };
const num = (id) => parseFloat(String($(id).value).replace(',', '.')) || 0;
const seg = (id, opts, v) => `<div class="seg" id="${id}" data-v="${v}">${opts.map(([k, l]) => `<button data-v="${k}" class="${k === v ? 'on' : ''}">${l}</button>`).join('')}</div>`;
const segv = (id) => $(id).dataset.v;
const inp = (id, lab, v, step = 'any') => `<div class="f"><label>${lab}</label><input type="number" id="${id}" value="${v}" step="${step}" inputmode="decimal"></div>`;

function need(n = 1, what = 'Körper') {
  const s = selectedBodies();
  if (s.length < n) {
    if (n > 1 && !ui.multi) { ui.multi = true; renderToolbar(); }
    toast(n === 1 ? `Bitte zuerst einen ${what} antippen.` : `Mehrfachauswahl ist an: tippe ${n - s.length} weitere(n) Körper an und dann nochmal auf das Werkzeug.`, true);
    return null;
  }
  return s;
}

// ------------------------------------------------------------------ Werkzeugleisten
const SKETCH_TOOLS = [
  ['line', '╱', 'Linie'], ['rect', '▭', 'Rechteck'], ['rectc', '⊡', 'Rechteck (Mitte)'], ['circle', '◯', 'Kreis'],
  ['arc', '◠', 'Bogen'], ['poly', '⬡', 'Polygon'], ['slot', '⊂⊃', 'Langloch'], ['spline', '∿', 'Spline'],
  ['fillet', '⌒', 'Abrunden'], ['chamfer', '◸', 'Fase'],
  ['select', '👆', 'Bemaßen / Auswählen'],
];
// Zeichenwerkzeuge direkt unter „Erstellen“: Ebene/Fläche wählen und sofort loszeichnen
const QUICK_SKETCH = SKETCH_TOOLS.slice(0, 8).map(([k, i, t]) => [i, t, () => startSketchDialog(k)]);
const TABS = {
  file: ['Datei', [
    ['🗋', 'Neu', newDoc], ['📂', 'Öffnen', () => (bridge.host && bridge.host !== 'iframe' ? bridge.pick() : $('fileIn').click())], ['💾', 'Speichern', () => doExport('tcad')],
    ['⇪', 'Exportieren', exportDialog], ['📷', 'Bild', screenshot],
  ]],
  create: ['Erstellen', [
    ['✏️', 'Skizze', () => startSketchDialog()], ...QUICK_SKETCH, ['|'],
    ['⬆️', 'Extrudieren', extrudeDialog], ['🔄', 'Drehen (Rotation)', revolveDialog], ['|'],
    ['⬛', 'Quader', () => primDialog('box')], ['⚫', 'Zylinder', () => primDialog('cyl')], ['🔺', 'Kegel', () => primDialog('cone')],
    ['⚪', 'Kugel', () => primDialog('sphere')], ['⭕', 'Torus', () => primDialog('torus')], ['◎', 'Rohr', () => primDialog('tube')],
    ['▢', 'Quader rund/Fase', roundBoxDialog], ['⬢', 'Prisma', prismDialog], ['🔤', '3D-Text', textDialog], ['🔩', 'Gewinde', threadDialog],
  ]],
  modify: ['Ändern', [
    ['✥', 'Verschieben / Drehen', moveDialog], ['⤢', 'Skalieren', scaleDialog], ['🧩', 'Kombinieren', combineDialog],
    ['🕳️', 'Bohrung', holeDialog], ['✂️', 'Körper teilen', splitDialog], ['🔪', 'Schneiden', trimDialog], ['⬇️', 'Auf Fläche legen', layFaceTool], ['|'],
    ['⇋', 'Spiegeln', mirrorDialog], ['▦', 'Muster', patRectDialog], ['❂', 'Kreismuster', patCircDialog], ['⇤', 'Ausrichten', alignDialog], ['⧉', 'Duplizieren', dupTool], ['🧱', 'Zerlegen', decomposeTool], ['📏', 'Auf Boden / Mitte', floorDialog],
    ['🕳️', 'Wandstärke', shellDialog], ['◍', 'Aufdicken', offsetDialog], ['⬭', 'Hülle', hullTool], ['〰️', 'Glätten', smoothDialog], ['🔧', 'Netz reparieren', repairTool], ['▼', 'Vereinfachen', simplifyDialog],
    ['🗑️', 'Löschen', deleteTool],
  ]],
  inspect: ['Prüfen', [
    ['📐', 'Messen', measureTool], ['ℹ️', 'Körper-Info', infoTool], ['🔍', 'Schnittansicht', sectionDialog], ['🧹', 'Maße löschen', clearMeasures],
  ]],
};

function renderTabs() {
  const tabs = $('tabs');
  if (ui.editing) {
    tabs.innerHTML = '<button class="on">Skizze bearbeiten</button>';
  } else {
    tabs.innerHTML = Object.entries(TABS).map(([k, [n]]) => `<button data-t="${k}" class="${ui.tab === k ? 'on' : ''}">${n}</button>`).join('');
    tabs.querySelectorAll('button').forEach((b) => { b.onclick = () => { ui.tab = b.dataset.t; renderTabs(); }; });
  }
  renderToolbar();
}

function renderToolbar() {
  const tb = $('toolbar');
  tb.innerHTML = '';
  const add = (icon, text, fn, on) => {
    if (icon === '|') { const s = document.createElement('div'); s.className = 'tool sep'; tb.appendChild(s); return; }
    const b = document.createElement('button');
    b.className = `tool${on ? ' on' : ''}`;
    b.innerHTML = `<span class="i">${icon}</span>${text}`;
    b.onclick = fn;
    tb.appendChild(b);
  };
  if (ui.editing) {
    for (const [k, i, t] of SKETCH_TOOLS) add(i, t, () => setSketchTool(k), ui.ed.tool === k);
    add('|');
    add('⇲', 'Versatz', offsetTool); add('⇋', 'Spiegeln', sketchMirror); add('✥', 'Verschieben', entMoveDialog); add('⟳', 'Drehen', entRotateDialog);
    add('▦', 'Muster', entPatternDialog); add('⛓', 'Auflösen', entExplode); add('🔤', 'Text', sketchTextDialog); add('⧉', 'Kontur übernehmen', projectTool);
    add('#', `Raster ${ui.ed.grid} mm`, gridDialog); add('🏷️', 'Maße an/aus', () => { ui.ed.sk.showDims = ui.ed.sk.showDims === false; redrawSketch(); });
    add('🗑️', 'Element löschen', deleteEnt); add('|');
    add('✅', 'Skizze fertig', finishSketch, true);
    return;
  }
  add(ui.multi ? '☑' : '☐', 'Mehrfach', () => { ui.multi = !ui.multi; renderToolbar(); }, ui.multi);
  add('|');
  for (const [i, t, fn] of TABS[ui.tab][1]) add(i, t, fn);
}

// ------------------------------------------------------------------ Browser (Körper- und Skizzenliste)
function renderBrowser() {
  const el = $('browser');
  const hex = (c) => `#${c.toString(16).padStart(6, '0')}`;
  el.innerHTML = `<h4><span>Körper (${S.bodies.length})</span></h4>`
    + S.bodies.map((b) => `<div class="row ${S.selected.has(b.id) ? 'sel' : ''}" data-b="${b.id}">
        <span class="sw" style="background:${hex(b.color)}"></span><span class="n">${esc(b.name)}</span>
        <span class="eye" data-eye="${b.id}">${b.visible ? '👁' : '◌'}</span></div>`).join('')
    + `<h4><span>Skizzen (${S.sketches.length})</span></h4>`
    + S.sketches.map((s) => `<div class="row" data-s="${s.id}"><span class="n">✏️ ${esc(s.name)}</span>
        <span class="ed" data-edit="${s.id}">✎</span><span class="eye" data-seye="${s.id}">${s.visible ? '👁' : '◌'}</span></div>`).join('');
  el.querySelectorAll('[data-b]').forEach((r) => {
    r.onclick = (e) => {
      const id = r.dataset.b;
      if (e.target.dataset.eye) {
        const b = S.bodies.find((x) => x.id === id);
        b.visible = !b.visible;
        b.obj.visible = b.visible;
        renderBrowser();
        bridge.dirty();
        return;
      }
      toggleSelect(id, true);
    };
    r.ondblclick = () => renameBody(r.dataset.b);
    r.oncontextmenu = (e) => { e.preventDefault(); renameBody(r.dataset.b); };
  });
  el.querySelectorAll('[data-s]').forEach((r) => {
    r.onclick = (e) => {
      const s = S.sketches.find((x) => x.id === r.dataset.s);
      if (e.target.dataset.edit) return editSketch(s);
      if (e.target.dataset.seye) { s.visible = !s.visible; sk.renderSketches(ui.editing?.id); renderBrowser(); bridge.dirty(); return; }
      ui.lastSketch = s.id;
      toast(`${s.name} gewählt – jetzt „Extrudieren“ oder „Drehen“`);
    };
  });
}
const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));

function renameBody(id) {
  const b = S.bodies.find((x) => x.id === id);
  panel('Körper', `<label>Name</label><input type="text" id="nm" value="${esc(b.name)}">
    <label>Farbe</label><input type="color" id="col" value="#${b.color.toString(16).padStart(6, '0')}" style="width:100%;height:40px">`, () => {
    checkpoint();
    b.name = $('nm').value || b.name;
    b.color = parseInt($('col').value.slice(1), 16);
    b.obj.children[0].material.color.setHex(b.color);
    changed();
  });
}

function toggleSelect(id, fromList) {
  if (!ui.multi && !fromList) S.selected.clear();
  if (!ui.multi && fromList && !S.selected.has(id)) S.selected.clear();
  if (S.selected.has(id)) S.selected.delete(id); else S.selected.add(id);
  paintSelection();
  renderBrowser();
  if (ui.mode === 'gizmo') attachGizmo();
}

// ------------------------------------------------------------------ Zeiger / Antippen
const ray = new THREE.Raycaster();
function ndc(e) {
  const r = view.renderer.domElement.getBoundingClientRect();
  return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
}
function hitBody(e) {
  ray.setFromCamera(ndc(e), view.camera);
  const objs = S.bodies.filter((b) => b.visible).map((b) => b.obj.children[0]);
  const h = ray.intersectObjects(objs, false).filter((x) => !view.clip || view.clip.distanceToPoint(x.point) >= 0);
  return h[0] || null;
}
function toScreen(v) {
  const p = v.clone().project(view.camera);
  const r = view.renderer.domElement.getBoundingClientRect();
  return new THREE.Vector2((p.x + 1) / 2 * r.width + r.left, (1 - p.y) / 2 * r.height + r.top);
}

/**
 * Orbit wie in Fusion: Gedreht wird um den Punkt, den man berührt (auf dem Bauteil; daneben um
 * die Mitte aller Körper). Dieser Punkt bleibt unter dem Finger stehen – nichts springt weg.
 * Waagerecht wischen = um die senkrechte Achse drehen, senkrecht wischen = kippen.
 */
function orbitPivot(e) {
  const p = hitBody(e)?.point;
  if (p) return p.clone();
  const vis = S.bodies.filter((b) => b.visible);
  if (!vis.length) return view.controls.target.clone();
  const box = new THREE.Box3();
  vis.forEach((b) => box.expandByObject(b.obj));
  return box.getCenter(new THREE.Vector3());
}
const _Z = new THREE.Vector3(0, 0, 1);
function orbitBy(dx, dy, P) {
  const cam = view.camera;
  const t = view.controls.target;
  const h = view.renderer.domElement.clientHeight || 600;
  const k = (Math.PI * 0.8) / h; // eine Bildschirmhöhe ≈ 145°
  const qYaw = new THREE.Quaternion().setFromAxisAngle(_Z, -dx * k);
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
  let pitch = -dy * k;
  // nicht über Kopf kippen
  const back = cam.position.clone().sub(t).normalize();
  const polar = back.angleTo(_Z);
  const np = polar + pitch;
  if (np < 0.03 || np > Math.PI - 0.03) pitch = 0;
  const qPitch = new THREE.Quaternion().setFromAxisAngle(right, pitch);
  const q = qYaw.multiply(qPitch);
  cam.position.sub(P).applyQuaternion(q).add(P);
  t.sub(P).applyQuaternion(q).add(P);
  cam.quaternion.premultiply(q);
  cam.up.set(0, 0, 1);
  view.controls.update();
}

function setupPointer() {
  const c = view.renderer.domElement;
  // Ein Finger: drehen (eigene Fusion-Drehung), zwei Finger: verschieben/zoomen (OrbitControls)
  view.controls.enableRotate = false;
  let orb = null; // { x, y, P }
  let down = null;
  const fingers = new Set();
  // Skizze per Finger/Maus ZIEHEN: aufsetzen = erster Punkt, ziehen = Vorschau mit Live-Maßen,
  // loslassen = fertig. Antippen (Punkt für Punkt) funktioniert weiterhin.
  const DRAG_TOOLS = ['line', 'rect', 'rectc', 'circle', 'poly', 'slot', 'arc'];
  let drag = null; // { start, saved, active }
  const cancelDrag = () => {
    if (drag?.active) { ui.ed.pts = drag.saved.pts; ui.ed.chainStart = drag.saved.chain; clearPreview(); showNumpad(); }
    drag = null;
  };
  c.addEventListener('pointerdown', (e) => {
    fingers.add(e.pointerId);
    if (fingers.size > 1) { cancelDrag(); orb = null; down = null; return; } // zwei Finger = Ansicht verschieben/zoomen
    down = { x: e.clientX, y: e.clientY, t: Date.now() };
    const primary = e.pointerType !== 'mouse' || e.button === 0;
    if (ui.editing && DRAG_TOOLS.includes(ui.ed.tool) && primary) {
      const raw = localPoint(e);
      if (raw) drag = { start: snap(e, raw, null).p, saved: { pts: [...ui.ed.pts], chain: ui.ed.chainStart }, active: false };
    } else if (!ui.editing && primary && !view.tc.dragging) {
      orb = { x: e.clientX, y: e.clientY, P: orbitPivot(e) };
    }
  });
  c.addEventListener('pointermove', (e) => {
    if (orb) {
      if (fingers.size !== 1 || view.tc.dragging || ui.editing) { orb = null; return; }
      orbitBy(e.clientX - orb.x, e.clientY - orb.y, orb.P);
      orb.x = e.clientX;
      orb.y = e.clientY;
      return;
    }
    if (!ui.editing) return;
    if (drag && down && !drag.active && Math.hypot(e.clientX - down.x, e.clientY - down.y) >= 8) {
      // Ziehen beginnt: Form startet dort, wo der Finger aufgesetzt wurde
      const ed = ui.ed;
      drag.active = true;
      const last = ed.pts[ed.pts.length - 1];
      const near = last && Math.hypot(last[0] - drag.start[0], last[1] - drag.start[1]) < 1e-6;
      if ((ed.tool === 'line' && near) || (ed.tool !== 'line' && ed.pts.length)) { /* fortsetzen: Linienzug bzw. nächster Punkt der Form */ } else {
        ed.pts = [drag.start];
        if (ed.tool === 'line') ed.chainStart = drag.start;
      }
    }
    if (e.pointerType === 'mouse' || drag?.active) sketchMove(e);
  });
  const end = (e) => {
    fingers.delete(e.pointerId);
    orb = null;
    if (!down) { if (!fingers.size) drag = null; return; }
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    const quick = Date.now() - down.t < 700;
    down = null;
    const d = drag;
    drag = null;
    if (ui.editing && d?.active) {
      const raw = localPoint(e);
      if (!raw) return;
      const ed = ui.ed;
      const { p } = snap(e, raw, ed.pts[ed.pts.length - 1]);
      commitPoint(p);
      // gezogene Linie ist fertig → unten gleich Länge/Winkel ändern; weiter geht es mit neuem Ziehen (rastet am Endpunkt ein)
      if (ed.tool === 'line' && ed.pts.length) { ed.pts = []; ed.chainStart = null; clearPreview(); showNumpad(); }
      return;
    }
    if (moved < 8 && quick && !view.tc.dragging) tap(e);
  };
  c.addEventListener('pointerup', end);
  c.addEventListener('pointercancel', (e) => { fingers.delete(e.pointerId); cancelDrag(); orb = null; down = null; });
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    if (e.key === 'Escape') { if (ui.editing) { ui.ed.pts = []; ui.ed.chainStart = null; clearPreview(); } else { endMode(); closePanel(); } }
    if ((e.ctrlKey || e.metaKey) && e.key === 'z') { undo() && toast('Rückgängig'); }
    if ((e.ctrlKey || e.metaKey) && e.key === 'y') { redo() && toast('Wiederholt'); }
    if (e.key === 'Delete' && !ui.editing) deleteTool();
    if (e.key === 'Delete' && ui.editing) deleteEnt();
  });
}

function tap(e) {
  if (ui.editing) return sketchTap(e);
  if (ui.pick) {
    // eine Fläche / ein Körper wird für ein Werkzeug gewählt
    const sp = ui.pickSketchRegion;
    if (sp) return sp(e);
    const h = hitBody(e);
    if (!h) { toast('Bitte auf einen Körper tippen.'); return; }
    const f = ui.pick;
    ui.pick = null;
    status('');
    f(h, e);
    return;
  }
  if (ui.mode === 'measure') return measureTap(e);
  const h = hitBody(e);
  if (h) toggleSelect(h.object.userData.body.id);
  else if (!ui.multi) { S.selected.clear(); paintSelection(); renderBrowser(); if (ui.mode === 'gizmo') attachGizmo(); }
}

function pickFace(msg, fn) {
  ui.pick = fn;
  status(msg);
}
function endMode() {
  ui.mode = 'select';
  ui.pick = null;
  ui.pickSketchRegion = null;
  view.tc.detach();
  status('');
}
const faceNormal = (h) => h.face.normal.clone().transformDirection(h.object.matrixWorld).normalize();

// ------------------------------------------------------------------ Datei
function newDoc() {
  if (S.bodies.length && !confirm('Neues Projekt? Nicht gespeicherte Änderungen gehen verloren.')) return;
  checkpoint();
  [...S.bodies].forEach(removeBody);
  S.sketches = [];
  S.docName = 'Unbenannt';
  changed();
}
async function openFiles(files) {
  for (const f of files) {
    const buf = await f.arrayBuffer();
    await openBuffer(f.name, buf);
  }
}
export async function openBuffer(name, buf) {
  const r = await act(`Öffne ${name} …`, () => openFile(name, buf));
  if (!r) return;
  if (name.toLowerCase().endsWith('.tcad')) $('docname').textContent = S.docName;
  else if (S.docName === 'Unbenannt') { S.docName = name.replace(/\.[^.]+$/, ''); $('docname').textContent = S.docName; }
  const bodies = Array.isArray(r) ? r.filter((x) => x.pos) : [];
  const open = bodies.filter((b) => !isClosed(b)).length;
  toast(`${name} geöffnet${bodies.length ? ` – ${bodies.length} Körper` : ''}${open ? ` (${open} mit offenem Netz – ggf. „Netz reparieren“)` : ''}`);
  fitView();
}
function exportDialog() {
  const sel = selectedBodies();
  panel('Exportieren', `<label>Format</label><select id="ef">${EXPORTS.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select>
    <label>Was</label>${seg('ew', [['sel', `Auswahl (${sel.length})`], ['all', 'Alle sichtbaren']], sel.length ? 'sel' : 'all')}
    <label>Dateiname</label><input type="text" id="en" value="${esc(S.docName)}">
    <div class="hint">STEP wird als facettierter Volumenkörper gespeichert (aus Dreiecken) – Fusion, SolidWorks und FreeCAD öffnen ihn als Körper.</div>`,
  () => doExport($('ef').value, segv('ew') === 'sel', $('en').value), 'Exportieren');
}
async function doExport(fmtKey, onlySel = false, name = S.docName) {
  const bodies = (onlySel ? selectedBodies() : S.bodies.filter((b) => b.visible));
  const needsBodies = !['dxf', 'svg', 'tcad'].includes(fmtKey);
  if (needsBodies && !bodies.length) { toast('Keine Körper zum Exportieren.', true); return false; }
  try {
    const f = await busy('Exportiere …', () => exportAs(fmtKey, bodies, S.sketches.filter((s) => s.visible), name));
    bridge.saveFile(f.name, f.bytes, f.mime);
  } catch (e) { toast(e.message, true); return false; }
  return true;
}
function screenshot() {
  view.renderer.render(view.scene, view.camera);
  view.renderer.domElement.toBlob(async (b) => bridge.saveFile(`${S.docName}.png`, new Uint8Array(await b.arrayBuffer()), 'image/png'));
}

// ------------------------------------------------------------------ Grundkörper
function primDialog(type) {
  const f = {
    box: [inp('x', 'Breite X (mm)', 40) + inp('y', 'Tiefe Y (mm)', 30) + inp('z', 'Höhe Z (mm)', 20), () => ({ x: num('x'), y: num('y'), z: num('z') })],
    cyl: [inp('d', 'Durchmesser (mm)', 30) + inp('h', 'Höhe (mm)', 40), () => ({ d: num('d'), h: num('h') })],
    cone: [inp('d', 'Durchmesser unten', 30) + inp('d2', 'Durchmesser oben', 0) + inp('h', 'Höhe', 40), () => ({ d: num('d'), d2: num('d2'), h: num('h') })],
    sphere: [inp('d', 'Durchmesser (mm)', 30), () => ({ d: num('d') })],
    torus: [inp('d', 'Ring-Durchmesser (Mitte)', 40) + inp('t', 'Rohr-Dicke', 10), () => ({ d: num('d'), t: num('t') })],
    tube: [inp('d', 'Außendurchmesser', 30) + inp('di', 'Innendurchmesser', 24) + inp('h', 'Länge', 50), () => ({ d: num('d'), di: num('di'), h: num('h') })],
  }[type];
  panel({ box: 'Quader', cyl: 'Zylinder', cone: 'Kegel', sphere: 'Kugel', torus: 'Torus', tube: 'Rohr' }[type], f[0], async () => {
    const r = await act('Erstelle …', () => ops.primitive(type, f[1]()));
    if (r) { S.selected = new Set([r.id]); changed(); fitView(); }
  }, 'Erstellen');
}

// ------------------------------------------------------------------ Ändern
function attachGizmo() {
  const s = selectedBodies();
  if (s.length !== 1) { view.tc.detach(); return; }
  view.tc.attach(s[0].obj);
}
function moveDialog() {
  const s = need(1); if (!s) return;
  ui.mode = 'gizmo';
  attachGizmo();
  view.tc.setMode('translate');
  view.tc.onUp = () => {
    const b = selectedBodies()[0];
    if (!b) return;
    const o = b.obj;
    if (o.position.lengthSq() + o.quaternion.angleTo(new THREE.Quaternion()) + o.scale.clone().subScalar(1).lengthSq() < 1e-12) return;
    o.updateMatrix();
    const m = o.matrix.clone();
    o.position.set(0, 0, 0); o.quaternion.identity(); o.scale.set(1, 1, 1);
    checkpoint();
    applyMatrix(b, m);
    changed();
    attachGizmo();
  };
  panel('Verschieben / Drehen', `${seg('gm', [['translate', 'Verschieben'], ['rotate', 'Drehen']], 'translate')}
    <div class="hint">Am Pfeil/Ring ziehen – oder genaue Werte:</div>
    <div class="grid3">${inp('dx', 'ΔX mm', 0)}${inp('dy', 'ΔY mm', 0)}${inp('dz', 'ΔZ mm', 0)}</div>
    <div class="grid3">${inp('rx', 'um X °', 0)}${inp('ry', 'um Y °', 0)}${inp('rz', 'um Z °', 0)}</div>
    <div class="chk"><input type="checkbox" id="snapg" checked> Raster (1 mm / 15°)</div>`, async () => {
    const bs = selectedBodies();
    await act('Bewege …', () => bs.forEach((b) => {
      ops.move(b, num('dx'), num('dy'), num('dz'));
      if (num('rx') || num('ry') || num('rz')) ops.rotate(b, num('rx'), num('ry'), num('rz'));
    }));
    attachGizmo();
    return false;
  }, 'Anwenden', { onClose: endMode });
  $('gm').onchange = () => view.tc.setMode(segv('gm'));
  const snap = () => { const on = $('snapg').checked; view.tc.setTranslationSnap(on ? 1 : null); view.tc.setRotationSnap(on ? Math.PI / 12 : null); };
  $('snapg').onchange = snap;
  snap();
}

function scaleDialog() {
  const s = need(1); if (!s) return;
  const size = bodyBox(s[0]).getSize(new THREE.Vector3());
  panel('Skalieren', `${seg('sm', [['f', 'Faktor'], ['mm', 'Zielmaß (mm)']], 'f')}
    <div id="sf">${inp('k', 'Faktor (1 = gleich, 2 = doppelt)', 1)}</div>
    <div class="chk"><input type="checkbox" id="uni" checked> Proportional (alle Achsen gleich)</div>
    <div class="grid3">${inp('kx', 'X', fmt(size.x, 3).replace(/\./g, '').replace(',', '.'))}${inp('ky', 'Y', fmt(size.y, 3).replace(/\./g, '').replace(',', '.'))}${inp('kz', 'Z', fmt(size.z, 3).replace(/\./g, '').replace(',', '.'))}</div>
    <label>Bezugspunkt</label>${seg('sp', [['center', 'Mitte'], ['bottom', 'Boden'], ['origin', 'Ursprung']], 'bottom')}
    <div class="hint">Aktuelle Größe: ${fmt(size.x)} × ${fmt(size.y)} × ${fmt(size.z)} mm. Bei „Zielmaß“ gibst du die neue Größe je Achse ein.</div>`, async () => {
    const mode = segv('sm');
    const uni = $('uni').checked;
    await act('Skaliere …', () => selectedBodies().forEach((b) => {
      const sz = bodyBox(b).getSize(new THREE.Vector3());
      let f = [num('k'), num('k'), num('k')];
      if (mode === 'mm') {
        f = [num('kx') / sz.x, num('ky') / sz.y, num('kz') / sz.z];
        if (uni) {
          // die zuletzt geänderte Achse bestimmt den Faktor
          const k = ui.lastAxis === 'y' ? f[1] : ui.lastAxis === 'z' ? f[2] : f[0];
          f = [k, k, k];
        }
      }
      if (f.some((x) => !(x > 0))) throw new Error('Faktor muss größer als 0 sein.');
      ops.scale(b, ...f, segv('sp'));
    }));
  }, 'Skalieren');
  ['kx', 'ky', 'kz'].forEach((k) => $(k).addEventListener('input', () => {
    ui.lastAxis = k[1];
    if ($('uni').checked && segv('sm') === 'mm') {
      const f = num(k) / size[k[1]];
      for (const a of ['x', 'y', 'z']) if (`k${a}` !== k) $(`k${a}`).value = +(size[a] * f).toFixed(3);
    }
  }));
}

function combineDialog() {
  const s = need(2); if (!s) return;
  panel('Kombinieren', `<div class="hint">Ziel: <b>${esc(s[0].name)}</b> (zuerst gewählt). Werkzeug: ${s.slice(1).map((b) => esc(b.name)).join(', ')}</div>
    <label>Vorgang</label>${seg('op', [['add', 'Verbinden'], ['subtract', 'Ausschneiden'], ['intersect', 'Schnittmenge']], 'add')}
    <div class="chk"><input type="checkbox" id="kt"> Werkzeugkörper behalten</div>`, async () => {
    await act('Kombiniere …', () => ops.combine(s[0], s.slice(1), segv('op'), $('kt').checked));
  }, 'Kombinieren');
}

function planeFields(b, title) {
  const c = ops.center(b);
  return `<label>${title}</label>${seg('ax', [['x', 'X'], ['y', 'Y'], ['z', 'Z'], ['face', 'Fläche']], 'z')}
    ${inp('pos', 'Position (mm, Weltkoordinate)', +c.z.toFixed(3))}
    <div class="hint" id="axh">Ebene senkrecht zur gewählten Achse. „Fläche“: danach auf eine Körperfläche tippen.</div>`;
}
function readPlane(b, cb) {
  const a = segv('ax');
  if (a === 'face') {
    closePanel();
    pickFace('Fläche antippen, an der geteilt/geschnitten wird', (h) => cb(faceNormal(h), faceNormal(h).dot(h.point)));
    return;
  }
  const n = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) }[a];
  cb(n, num('pos'));
}
function wireAxis(b) {
  const c = ops.center(b);
  $('ax').onchange = () => { const a = segv('ax'); if (a !== 'face') $('pos').value = +c[a].toFixed(3); };
}

function splitDialog() {
  const s = need(1); if (!s) return;
  const second = s[1];
  panel('Körper teilen', `${seg('how', [['plane', 'Mit Ebene'], ['body', 'Mit 2. Körper']], second ? 'body' : 'plane')}
    <div id="pl">${planeFields(s[0], 'Ebene')}</div>
    <div class="hint">Mit 2. Körper: Der zweite gewählte Körper schneidet den ersten in Innen- und Außenteil.</div>`, () => {
    if (segv('how') === 'body') {
      if (!second) { toast('Dafür zwei Körper wählen.', true); return false; }
      act('Teile …', () => ops.splitByBody(s[0], second, true));
      return true;
    }
    readPlane(s[0], (n, d) => act('Teile …', () => ops.splitByPlane(s[0], n, d)));
    return true;
  }, 'Teilen');
  wireAxis(s[0]);
}

function trimDialog() {
  const s = need(1); if (!s) return;
  panel('Schneiden (Teil entfernen)', `${planeFields(s[0], 'Schnittebene in jeder Achse')}
    <label>Behalten</label>${seg('side', [['pos', 'Plus-Seite (+)'], ['neg', 'Minus-Seite (−)']], 'neg')}`, () => {
    const neg = segv('side') === 'neg';
    readPlane(s[0], (n, d) => act('Schneide …', () => {
      for (const b of selectedBodies()) {
        if (neg) ops.trimByPlane(b, n.clone().negate(), -d); else ops.trimByPlane(b, n, d);
      }
    }));
  }, 'Schneiden');
  wireAxis(s[0]);
}

function layFaceTool() {
  pickFace('Tippe auf die Fläche, die nach unten auf den Boden soll', (h) => {
    const b = h.object.userData.body;
    act('Lege auf Fläche …', () => ops.layOnFace(b, faceNormal(h)));
  });
}

function mirrorDialog() {
  const s = need(1); if (!s) return;
  panel('Spiegeln', `<label>Spiegeln an</label>${seg('ma', [['x', 'YZ-Ebene (X)'], ['y', 'XZ-Ebene (Y)'], ['z', 'XY-Ebene (Z)']], 'x')}
    <div class="chk"><input type="checkbox" id="mk" checked> Original behalten (Kopie spiegeln)</div>`,
  () => act('Spiegle …', () => selectedBodies().forEach((b) => ops.mirror(b, segv('ma'), $('mk').checked))), 'Spiegeln');
}
function dupTool() { const s = need(1); if (s) act('Kopiere …', () => s.forEach((b) => ops.move(ops.duplicate(b), 10, 10, 0))); }
function decomposeTool() { const s = need(1); if (s) act('Zerlege …', () => s.forEach((b) => ops.decompose(b))); }
function deleteTool() {
  const s = selectedBodies();
  if (!s.length) return toast('Nichts ausgewählt.');
  act('Lösche …', () => s.forEach(removeBody));
}
function floorDialog() {
  const s = need(1); if (!s) return;
  panel('Ausrichten', `${seg('fl', [['floor', 'Auf Boden (Z=0)'], ['center', 'Mitte + Boden']], 'center')}`,
    () => act('Richte aus …', () => selectedBodies().forEach((b) => (segv('fl') === 'floor' ? ops.dropToFloor(b) : ops.centerOnOrigin(b)))));
}
function shellDialog() {
  const s = need(1); if (!s) return;
  panel('Wandstärke (aushöhlen)', `${inp('t', 'Wandstärke (mm)', 2)}<div class="hint">Macht den Körper hohl. Bei großen Netzen dauert das etwas.</div>`,
    () => act('Höhle aus …', () => selectedBodies().forEach((b) => ops.shell(b, num('t')))));
}
function smoothDialog() {
  const s = need(1); if (!s) return;
  panel('Glätten / Kanten runden', `${inp('n', 'Stärke (Unterteilungen 2–4)', 2, 1)}<div class="hint">Rundet alle Kanten weich – gut für organische Formen.</div>`,
    () => act('Glätte …', () => selectedBodies().forEach((b) => ops.smooth(b, Math.max(1, Math.min(6, Math.round(num('n'))))))));
}
function simplifyDialog() {
  const s = need(1); if (!s) return;
  panel('Vereinfachen', `${inp('tol', 'Toleranz (mm)', 0.05)}<div class="hint">Weniger Dreiecke, kleinere Datei. Abweichung höchstens die Toleranz.</div>`,
    () => act('Vereinfache …', () => selectedBodies().forEach((b) => ops.simplify(b, num('tol')))));
}
function repairTool() {
  const s = need(1); if (!s) return;
  act('Repariere …', () => {
    const ok = s.map((b) => ops.repair(b));
    toast(ok.every(Boolean) ? 'Netz ist jetzt geschlossen – alle Funktionen verfügbar.' : 'Teilweise repariert – das Netz hat noch Löcher.', !ok.every(Boolean));
  });
}

// ------------------------------------------------------------------ Prüfen
function measureTool() {
  ui.mode = 'measure';
  ui.measure = [];
  status('Messen: zwei Punkte antippen (rastet an Ecken ein)');
}
function snapToVertex(h, e) {
  const b = h.object.userData.body;
  const tri = [h.face.a, h.face.b, h.face.c].map((i) => new THREE.Vector3().fromBufferAttribute(h.object.geometry.attributes.position, i));
  let best = h.point.clone(), bd = 14;
  const sp = new THREE.Vector2(e.clientX, e.clientY);
  for (const v of tri) { const d = toScreen(v).distanceTo(sp); if (d < bd) { bd = d; best = v; } }
  // Kantenmitten
  for (let i = 0; i < 3; i++) { const m = tri[i].clone().add(tri[(i + 1) % 3]).multiplyScalar(0.5); const d = toScreen(m).distanceTo(sp); if (d < bd) { bd = d; best = m; } }
  return { p: best, b };
}
function measureTap(e) {
  const h = hitBody(e);
  if (!h) return;
  const { p } = snapToVertex(h, e);
  ui.measure.push(p);
  const dot = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffd54f, depthTest: false }));
  dot.position.copy(p);
  dot.scale.setScalar(view.camera.position.distanceTo(p) / 300);
  dot.renderOrder = 20;
  view.overlay.add(dot);
  if (ui.measure.length === 2) {
    const [a, b] = ui.measure;
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([a, b]), new THREE.LineBasicMaterial({ color: 0xffd54f, depthTest: false }));
    line.renderOrder = 20;
    view.overlay.add(line);
    const d = a.distanceTo(b);
    view.overlay.add(label(`${fmt(d)} mm  (ΔX ${fmt(Math.abs(b.x - a.x))} ΔY ${fmt(Math.abs(b.y - a.y))} ΔZ ${fmt(Math.abs(b.z - a.z))})`, a.clone().add(b).multiplyScalar(0.5), 'm'));
    ui.measure = [];
    status('Abstand gemessen. Nächste zwei Punkte antippen oder anderes Werkzeug wählen.');
  }
}
function clearMeasures() {
  for (const c of [...view.overlay.children]) { view.overlay.remove(c); c.element?.remove(); c.geometry?.dispose(); }
  endMode();
}
function infoTool() {
  const s = need(1); if (!s) return;
  const i = ops.info(s[0]);
  const box = i.box;
  // Maßpfeile am Hüllquader
  clearMeasures();
  const add = (a, b, t) => {
    view.overlay.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([a, b]), new THREE.LineBasicMaterial({ color: 0xffd54f })));
    view.overlay.add(label(t, a.clone().add(b).multiplyScalar(0.5), 'm'));
  };
  const { min, max } = box;
  add(new THREE.Vector3(min.x, min.y, min.z), new THREE.Vector3(max.x, min.y, min.z), `X ${fmt(i.size.x)}`);
  add(new THREE.Vector3(max.x, min.y, min.z), new THREE.Vector3(max.x, max.y, min.z), `Y ${fmt(i.size.y)}`);
  add(new THREE.Vector3(max.x, max.y, min.z), new THREE.Vector3(max.x, max.y, max.z), `Z ${fmt(i.size.z)}`);
  panel(`ℹ️ ${esc(s[0].name)}`, `<div style="line-height:1.8">
    Größe: <b>${fmt(i.size.x)} × ${fmt(i.size.y)} × ${fmt(i.size.z)} mm</b><br>
    ${i.closed ? `Volumen: <b>${fmt(i.volume / 1000, 3)} cm³</b><br>Oberfläche: <b>${fmt(i.area / 100)} cm²</b><br>
    Gewicht PLA: <b>${fmt(i.volume / 1000 * 1.24, 1)} g</b> · PETG: ${fmt(i.volume / 1000 * 1.27, 1)} g · Alu: ${fmt(i.volume / 1000 * 2.7, 1)} g · Stahl: ${fmt(i.volume / 1000 * 7.85, 1)} g<br>`
    : '<span style="color:var(--err)">Offenes Netz – Volumen nicht bestimmbar („Netz reparieren“)</span><br>'}
    Dreiecke: ${i.tris.toLocaleString('de-DE')}<br>
    Position: X ${fmt(min.x)} … ${fmt(max.x)}, Y ${fmt(min.y)} … ${fmt(max.y)}, Z ${fmt(min.z)} … ${fmt(max.z)}</div>`);
}
function sectionDialog() {
  const box = new THREE.Box3();
  for (const b of S.bodies) if (b.visible) box.union(bodyBox(b));
  if (box.isEmpty()) return toast('Keine Körper vorhanden.');
  const st = ui.section || { axis: 'z', flip: false };
  panel('Schnittansicht', `${seg('sa', [['', 'Aus'], ['x', 'X'], ['y', 'Y'], ['z', 'Z']], st.axis || '')}
    <label>Position</label><input type="range" id="sv" min="0" max="1000" value="500" style="width:100%">
    <div class="chk"><input type="checkbox" id="sf" ${st.flip ? 'checked' : ''}> Andere Seite zeigen</div>
    <div class="hint">Nur die Ansicht wird geschnitten – die Körper bleiben ganz. Zum echten Abschneiden: Ändern › Schneiden.</div>`);
  const upd = () => {
    const a = segv('sa');
    ui.section = { axis: a, flip: $('sf').checked };
    if (!a) return ops.setClip(null);
    const v = box.min[a] + ($('sv').value / 1000) * (box.max[a] - box.min[a]);
    ops.setClip(a, v, $('sf').checked);
    status(`Schnitt bei ${a.toUpperCase()} = ${fmt(v)} mm`);
  };
  $('sa').onchange = upd; $('sv').oninput = upd; $('sf').onchange = upd;
  upd();
}

// ------------------------------------------------------------------ Skizzen
function startSketchDialog(tool) {
  const name = tool ? SKETCH_TOOLS.find((x) => x[0] === tool)?.[2] : '';
  // Nach dem Wählen der Ebene gleich mit dem gewünschten Werkzeug loslegen
  const go = (s) => { editSketch(s); if (tool) setSketchTool(tool); };
  const last = S.sketches.find((x) => x.id === ui.lastSketch);
  panel(name ? `${name} zeichnen – wo?` : 'Neue Skizze', `<div class="hint">Wähle eine Ebene – oder tippe auf eine Körperfläche, um darauf zu skizzieren.</div>
    ${last ? `<div class="btns"><button class="btn" id="onLast">In letzter Skizze (${esc(last.name || 'Skizze')})</button></div>` : ''}
    <div class="btns"><button class="btn" data-p="XY">XY (Boden)</button><button class="btn" data-p="XZ">XZ (vorne)</button><button class="btn" data-p="YZ">YZ (Seite)</button></div>
    <div class="btns"><button class="btn pri" id="onFace">Auf Fläche …</button></div>
    ${inp('off', 'Abstand zur Ebene (mm, optional)', 0)}`);
  $('panel').querySelectorAll('[data-p]').forEach((b) => {
    b.onclick = () => {
      const pl = sk.PLANES[b.dataset.p]();
      const n = new THREE.Vector3(...pl.n);
      pl.o = n.multiplyScalar(num('off')).toArray();
      closePanel();
      checkpoint();
      go(sk.newSketch(pl));
    };
  });
  if (last) $('onLast').onclick = () => { closePanel(); go(last); };
  $('onFace').onclick = () => {
    const off = num('off');
    closePanel();
    pickFace('Tippe auf die Fläche, auf der du skizzieren willst', (h) => {
      const n = faceNormal(h);
      const p = h.point.clone().addScaledVector(n, off);
      checkpoint();
      const s = sk.newSketch(sk.makePlane(p, n), h.object.userData.body.id);
      go(s);
      // Kontur der Fläche gleich als Hilfslinien übernehmen
      try {
        const before = s.ents.length;
        sk.projectBodies(s, [h.object.userData.body]);
        for (let i = before; i < s.ents.length; i++) s.ents[i].constr = true;
        redrawSketch();
      } catch { /* optional */ }
    });
  };
}

function editSketch(s) {
  endMode();
  closePanel();
  ui.editing = s;
  ui.ed = { sk: s, tool: 'line', pts: [], grid: ui.ed?.grid || 1, polyN: 6, chainStart: null };
  s.visible = true;
  view.controls.enableRotate = false;
  const n = new THREE.Vector3(...s.plane.n);
  const o = new THREE.Vector3(...s.plane.o);
  lookAlong(n, o);
  view.camera.up.copy(new THREE.Vector3(...s.plane.v));
  view.grid.visible = false;
  buildSketchGrid();
  renderTabs();
  redrawSketch();
  status('Linie: mit dem Finger ziehen – oder Punkte nacheinander antippen.');
  showNumpad();
}
function finishSketch() {
  hideMark();
  const s = ui.editing;
  ui.editing = null;
  clearPreview();
  view.controls.enableRotate = false;
  view.grid.visible = true;
  ui.sgrid && view.overlay.remove(ui.sgrid);
  ui.sgrid = null;
  $('numpad').classList.remove('show');
  $('main').classList.remove('np-on');
  s._sel = undefined;
  ui.lastSketch = s.id;
  sk.renderSketches(null);
  ui.tab = 'create';
  renderTabs();
  changed();
  setView('iso');
  status('');
  if (sk.loops(s).length) toast('Skizze fertig – jetzt „Extrudieren“ oder „Drehen“.');
}
function buildSketchGrid() {
  ui.sgrid && view.overlay.remove(ui.sgrid);
  const g = new THREE.GridHelper(400, 400 / Math.max(ui.ed.grid, 1) > 400 ? 40 : Math.round(400 / Math.max(ui.ed.grid * 5, 1)), 0x5a6573, 0x2c333c);
  g.rotation.x = Math.PI / 2;
  const grp = new THREE.Group();
  grp.matrixAutoUpdate = false;
  grp.matrix.copy(sk.planeMatrix(ui.editing.plane));
  grp.add(g);
  const ax = (c, x, y) => new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-x, -y, 0), new THREE.Vector3(x, y, 0)]), new THREE.LineBasicMaterial({ color: c }));
  grp.add(ax(0xe5534b, 200, 0), ax(0x57ab5a, 0, 200));
  ui.sgrid = grp;
  view.overlay.add(grp);
}
function redrawSketch() {
  sk.renderSketches(ui.editing?.id);
  // Maß-Beschriftungen antippbar machen
  if (ui.editing) {
    view.sketchGroup.traverse((o) => {
      if (o.element?.dataset?.ent !== undefined) {
        o.element.onclick = () => { ui.ed.sk._sel = +o.element.dataset.ent; redrawSketch(); entPanel(); };
      }
    });
  }
  renderBrowser();
}

function localPoint(e) {
  const s = ui.editing;
  ray.setFromCamera(ndc(e), view.camera);
  const n = new THREE.Vector3(...s.plane.n);
  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, new THREE.Vector3(...s.plane.o));
  const hit = new THREE.Vector3();
  if (!ray.ray.intersectPlane(plane, hit)) return null;
  const l = hit.applyMatrix4(sk.planeMatrix(s.plane).invert());
  return [l.x, l.y];
}
/** Fang an/aus (wird gemerkt). */
ui.snapOn = localStorage.getItem('tcad.snap') !== '0';
const snapBox = () => `<label class="np-snap"><input type="checkbox" id="nSnap" ${ui.snapOn ? 'checked' : ''}>🧲 Fang</label>`;
function setSnap(on) {
  ui.snapOn = on;
  localStorage.setItem('tcad.snap', on ? '1' : '0');
  hint(on ? '🧲 Fang an: Ecken, Mitten, Linien und Raster werden getroffen.' : 'Fang aus: der Punkt liegt genau dort, wo du tippst.');
}
/** Kleiner roter Punkt am gewählten Punkt (größer mit Ring, wenn gefangen). */
function markPoint(q, snapped) {
  const s = ui.editing;
  if (!s) return;
  if (!ui.mark) {
    const div = document.createElement('div');
    div.className = 'snap-dot';
    ui.mark = new CSS2DObject(div);
    view.overlay.add(ui.mark);
  }
  ui.mark.element.classList.toggle('on', !!snapped);
  ui.mark.position.copy(sk.toWorld(s, q[0], q[1]));
  ui.mark.visible = true;
}
function hideMark() {
  if (!ui.mark) return;
  view.overlay.remove(ui.mark);
  ui.mark.element.remove();
  ui.mark = null;
}
/**
 * Fangen (wenn eingeschaltet): Endpunkte/Mitten/Mittelpunkte, dann Punkt auf einer Linie/Kante,
 * dann waagerecht/senkrecht, dann Raster. Ausgeschaltet: genau der getippte Punkt.
 */
function snap(e, p, from) {
  const r = snapRaw(e, p, from);
  markPoint(r.p, r.snapped);
  return r;
}
function snapRaw(e, p, from) {
  if (!ui.snapOn) return { p: [p[0], p[1]], snapped: false };
  const s = ui.editing;
  const sp = new THREE.Vector2(e.clientX, e.clientY);
  const R = e.pointerType === 'touch' ? 22 : 13; // Finger: größerer Fangradius
  const cands = [[0, 0], ...s.ents.flatMap(sk.keyPoints), ...(ui.ed.pts || [])];
  let best = null, bd = R;
  for (const c of cands) {
    const d = toScreen(sk.toWorld(s, c[0], c[1])).distanceTo(sp);
    if (d < bd) { bd = d; best = c; }
  }
  if (best) return { p: [...best], snapped: true };
  // auf einer Linie / Kante (nächster Punkt)
  let onE = null; bd = R * 0.75;
  for (const ent of s.ents) {
    const t = sk.tess(ent);
    const pts = t.closed ? [...t.pts, t.pts[0]] : t.pts;
    for (let k = 0; k + 1 < pts.length; k++) {
      const a = pts[k], b = pts[k + 1];
      const abx = b[0] - a[0], aby = b[1] - a[1];
      const tt = Math.max(0, Math.min(1, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / Math.max(abx * abx + aby * aby, 1e-12)));
      const q = [a[0] + abx * tt, a[1] + aby * tt];
      const d = toScreen(sk.toWorld(s, q[0], q[1])).distanceTo(sp);
      if (d < bd) { bd = d; onE = q; }
    }
  }
  if (onE) return { p: onE, snapped: true };
  const g = ui.ed.grid;
  let q = [Math.round(p[0] / g) * g, Math.round(p[1] / g) * g];
  if (from) {
    const dx = p[0] - from[0], dy = p[1] - from[1];
    const ang = Math.abs(Math.atan2(dy, dx) * 180 / Math.PI);
    if (Math.abs(ang) < 4 || Math.abs(ang - 180) < 4) q = [q[0], from[1]];
    else if (Math.abs(ang - 90) < 4) q = [from[0], q[1]];
  }
  return { p: q, snapped: false };
}

function setSketchTool(t) {
  ui.ed.tool = t;
  ui.ed.lastIdx = null;
  ui.ed.pts = [];
  ui.ed.chainStart = null;
  clearPreview();
  renderToolbar();
  const help = {
    line: 'Linie: mit dem Finger ziehen – oder Punkte nacheinander antippen. Am Startpunkt schließen.',
    rect: 'Rechteck: mit dem Finger von Ecke zu Ecke ziehen. Maße danach unten ändern.',
    rectc: 'Rechteck: von der Mitte nach außen ziehen. Maße danach unten ändern.',
    circle: 'Kreis: von der Mitte nach außen ziehen. Durchmesser danach unten ändern.',
    arc: 'Bogen: von Start zu Ende ziehen, dann die Wölbung antippen.',
    poly: 'Polygon: von der Mitte nach außen ziehen. Maße danach unten ändern.',
    slot: 'Langloch: von Mitte 1 zu Mitte 2 ziehen, dann die Breite antippen.',
    spline: 'Kurve: Punkte antippen, mit „Kurve fertig“ unten abschließen.',
    select: 'Element antippen, um es zu bemaßen, zu ändern oder zu löschen.',
    fillet: 'Abrunden: Radius unten eingeben, dann die Ecke antippen, an der zwei Linien zusammentreffen.',
    chamfer: 'Fase: Maß unten eingeben, dann die Ecke antippen.',
  }[t];
  status(help);
  showNumpad();
}

function sketchTap(e) {
  const raw = localPoint(e);
  if (!raw) return;
  const ed = ui.ed;
  const s = ed.sk;
  if (ed.tool === 'select') return selectEnt(e);
  if (ed.tool === 'fillet' || ed.tool === 'chamfer') return cornerTap(e);
  const last = ed.pts[ed.pts.length - 1];
  const { p } = snap(e, raw, last);
  commitPoint(p);
  void s;
}

function commitPoint(p) {
  const ed = ui.ed;
  const s = ed.sk;
  const add = (ent) => { checkpoint(); s.ents.push(ent); ed.lastIdx = s.ents.length - 1; changed(); status(''); };
  const same = (a, b) => a && Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;
  switch (ed.tool) {
    case 'line':
      if (!ed.pts.length) { ed.pts = [p]; ed.chainStart = p; break; }
      if (same(ed.pts[0], p)) break;
      add({ t: 'line', a: ed.pts[0], b: p });
      if (same(ed.chainStart, p)) { ed.pts = []; ed.chainStart = null; } else ed.pts = [p];
      break;
    case 'rect': case 'rectc':
      if (!ed.pts.length) { ed.pts = [p]; break; }
      if (ed.tool === 'rect') add({ t: 'rect', a: ed.pts[0], b: p, r: 0 });
      else { const c = ed.pts[0]; add({ t: 'rect', a: [2 * c[0] - p[0], 2 * c[1] - p[1]], b: p, r: 0 }); }
      ed.pts = [];
      break;
    case 'circle':
      if (!ed.pts.length) { ed.pts = [p]; break; }
      add({ t: 'circle', c: ed.pts[0], r: Math.hypot(p[0] - ed.pts[0][0], p[1] - ed.pts[0][1]) });
      ed.pts = [];
      break;
    case 'arc':
      if (ed.pts.length < 2) { ed.pts.push(p); break; }
      add({ t: 'arc', p1: ed.pts[0], p2: p, p3: ed.pts[1] });
      ed.pts = [];
      break;
    case 'poly':
      if (!ed.pts.length) { ed.pts = [p]; break; }
      {
        const c = ed.pts[0];
        add({ t: 'poly', c, r: Math.hypot(p[0] - c[0], p[1] - c[1]), n: ed.polyN, rot: Math.atan2(p[1] - c[1], p[0] - c[0]) * 180 / Math.PI });
      }
      ed.pts = [];
      break;
    case 'slot':
      if (ed.pts.length < 2) { ed.pts.push(p); break; }
      {
        const [a, b] = ed.pts;
        const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const r = Math.abs(((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / L);
        add({ t: 'slot', a, b, r: Math.max(r, 0.1) });
      }
      ed.pts = [];
      break;
    case 'spline':
      ed.pts.push(p);
      break;
    default:
  }
  redrawSketch();
  clearPreview();
  showNumpad();
}

function sketchMove(e) {
  const ed = ui.ed;
  if (!ed.pts.length || ed.tool === 'select') return;
  const raw = localPoint(e);
  if (!raw) return;
  const { p } = snap(e, raw, ed.pts[ed.pts.length - 1]);
  ed.hover = p;
  const a = ed.pts[0];
  let ent = null;
  switch (ed.tool) {
    case 'line': ent = { t: 'line', a: ed.pts[ed.pts.length - 1], b: p }; break;
    case 'rect': ent = { t: 'rect', a, b: p }; break;
    case 'rectc': ent = { t: 'rect', a: [2 * a[0] - p[0], 2 * a[1] - p[1]], b: p }; break;
    case 'circle': ent = { t: 'circle', c: a, r: Math.hypot(p[0] - a[0], p[1] - a[1]) }; break;
    case 'arc': ent = ed.pts.length === 2 ? { t: 'arc', p1: a, p2: p, p3: ed.pts[1] } : { t: 'line', a, b: p }; break;
    case 'poly': ent = { t: 'poly', c: a, r: Math.hypot(p[0] - a[0], p[1] - a[1]), n: ed.polyN, rot: Math.atan2(p[1] - a[1], p[0] - a[0]) * 180 / Math.PI }; break;
    case 'slot': ent = ed.pts.length === 2 ? (() => { const [q, b] = ed.pts; const L = Math.hypot(b[0] - q[0], b[1] - q[1]) || 1; return { t: 'slot', a: q, b, r: Math.max(0.1, Math.abs(((b[0] - q[0]) * (q[1] - p[1]) - (q[0] - p[0]) * (b[1] - q[1])) / L)) }; })() : { t: 'line', a, b: p }; break;
    case 'spline': ent = { t: 'spline', pts: [...ed.pts, p] }; break;
    default:
  }
  drawPreview(ent);
}
function drawPreview(ent) {
  clearPreview();
  if (!ent) return;
  const t = sk.tess(ent);
  const pts = t.pts.map((q) => new THREE.Vector3(q[0], q[1], 0.05));
  if (t.closed) pts.push(pts[0].clone());
  const grp = new THREE.Group();
  grp.matrixAutoUpdate = false;
  grp.matrix.copy(sk.planeMatrix(ui.editing.plane));
  grp.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0x4fc3f7, depthTest: false })));
  const d = sk.describe(ent);
  const lp = sk.labelPos(ent);
  if (d && lp) grp.add(label(d, new THREE.Vector3(lp[0], lp[1], 0), 'm'));
  ui.preview = grp;
  view.overlay.add(grp);
}
function clearPreview() {
  if (!ui.preview) return;
  view.overlay.remove(ui.preview);
  ui.preview.traverse((o) => { o.element?.remove(); o.geometry?.dispose(); });
  ui.preview = null;
}

// ---- Zahleneingabe während des Zeichnens (genaue Maße)
function showNumpad() {
  const np = $('numpad');
  const ed = ui.ed;
  if (!ui.editing) { np.classList.remove('show'); $('main').classList.remove('np-on'); return; }
  const f = (id, l, v = '') => `<div class="np-f"><span>${l}</span><input id="${id}" type="number" inputmode="decimal" step="any" value="${v}"></div>`;
  let html = '';
  const st = ed.pts.length;
  // Nach dem Zeichnen: Maße der gezeichneten Form direkt ändern
  const le = st === 0 && ed.lastIdx != null ? ed.sk.ents[ed.lastIdx] : null;
  if (le && ['line', 'rect', 'circle', 'poly', 'slot'].includes(le.t)) return lastShapeBar(le);
  // Startpunkt wird gezogen/angetippt – keine Koordinaten vorab
  switch (ed.tool) {
    case 'line': html = st ? f('nL', 'Länge') + f('nA', 'Winkel °', 0) : ''; break;
    case 'rect': html = st ? f('nW', 'Breite') + f('nH', 'Höhe') : ''; break;
    case 'rectc': html = st ? f('nW', 'Breite') + f('nH', 'Höhe') : ''; break;
    case 'circle': html = st ? f('nD', 'Ø') : ''; break;
    case 'poly': html = f('nN', 'Seiten', ed.polyN) + (st ? f('nD', 'Ø (Ecken)') : ''); break;
    case 'slot': html = st === 0 ? '' : st === 1 ? f('nL', 'Abstand') + f('nA', 'Winkel °', 0) : f('nB', 'Breite'); break;
    case 'arc': html = st < 2 ? '' : f('nR', 'Radius'); break;
    case 'fillet': html = f('nFR', 'Radius', ed.fr || 2); break;
    case 'chamfer': html = f('nFR', 'Fase', ed.fr || 2); break;
    case 'spline': html = '<button class="btn pri" id="nDone">Kurve fertig</button><button class="btn" id="nClose">Kurve schließen</button>'; break;
    default: html = '';
  }
  // Leiste unten: Maßeingabe (falls passend) + „Fertig“ immer sichtbar
  const hasF = html.includes('<input');
  if (!html) html = `<div class="np-t">👆 ${ed.tool === 'select' ? 'Element antippen' : 'Mit dem Finger auf dem Raster ziehen'}</div>`;
  np.innerHTML = `${html}${hasF ? '<button class="btn pri" id="nOk">↵ OK</button>' : ''}${snapBox()}<button class="btn" id="nFin">✅ Skizze fertig</button>`;
  np.classList.add('show');
  $('main').classList.add('np-on');
  $('nFin').onclick = finishSketch;
  $('nSnap').onchange = (ev) => setSnap(ev.target.checked);
  if (!hasF && !$('nDone')) return;
  const val = (id) => { const el = $(id); return el && el.value !== '' ? parseFloat(el.value.replace(',', '.')) : null; };
  const go = () => {
    const a = ed.pts[0];
    const last = ed.pts[ed.pts.length - 1];
    const dir = () => {
      // Richtung aus Mauszeiger, sonst nach rechts/oben
      if (ed.hover && last) return [Math.sign(ed.hover[0] - last[0]) || 1, Math.sign(ed.hover[1] - last[1]) || 1];
      return [1, 1];
    };
    if (val('nN')) ed.polyN = Math.max(3, Math.round(val('nN')));
    if (val('nX') !== null || val('nY') !== null) return commitPoint([val('nX') ?? 0, val('nY') ?? 0]);
    switch (ed.tool) {
      case 'line': case 'slot': {
        if (ed.tool === 'slot' && st === 2) {
          const [p, q] = ed.pts; const L = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
          const r = (val('nB') ?? 0) / 2;
          return commitPoint([p[0] - ((q[1] - p[1]) / L) * r, p[1] + ((q[0] - p[0]) / L) * r]);
        }
        const L = val('nL'); if (L === null) return;
        const A = ((val('nA') ?? 0) * Math.PI) / 180;
        return commitPoint([last[0] + L * Math.cos(A), last[1] + L * Math.sin(A)]);
      }
      case 'rect': { const [sx, sy] = dir(); return commitPoint([a[0] + sx * (val('nW') ?? 10), a[1] + sy * (val('nH') ?? val('nW') ?? 10)]); }
      case 'rectc': return commitPoint([a[0] + (val('nW') ?? 10) / 2, a[1] + (val('nH') ?? val('nW') ?? 10) / 2]);
      case 'circle': return commitPoint([a[0] + (val('nD') ?? 10) / 2, a[1]]);
      case 'poly': return commitPoint([a[0] + (val('nD') ?? 10) / 2, a[1]]);
      case 'arc': {
        const R = val('nR'); if (R === null) return;
        const [p, q] = ed.pts; const mx = (p[0] + q[0]) / 2, my = (p[1] + q[1]) / 2;
        const h = Math.hypot(q[0] - p[0], q[1] - p[1]) / 2;
        const sag = R - Math.sqrt(Math.max(R * R - h * h, 0));
        const nx = -(q[1] - p[1]) / (2 * h), ny = (q[0] - p[0]) / (2 * h);
        return commitPoint([mx + nx * sag, my + ny * sag]);
      }
      default:
    }
  };
  if ($('nOk')) $('nOk').onclick = go;
  if ($('nFR')) $('nFR').oninput = () => { ed.fr = parseFloat($('nFR').value.replace(',', '.')) || ed.fr; };
  np.querySelectorAll('input').forEach((i) => i.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') go(); }));
  if ($('nN')) $('nN').onchange = () => { ed.polyN = Math.max(3, Math.round(val('nN') || 6)); };
  const finishSpline = (closed) => {
    if (ed.pts.length >= 2) { checkpoint(); ed.sk.ents.push({ t: 'spline', pts: ed.pts, closed }); changed(); }
    ed.pts = []; clearPreview(); redrawSketch(); showNumpad();
  };
  if ($('nDone')) $('nDone').onclick = () => finishSpline(false);
  if ($('nClose')) $('nClose').onclick = () => finishSpline(true);
}

/** Leiste nach dem Zeichnen: Maße der gerade gezeichneten Form direkt ändern (live). */
function lastShapeBar(e) {
  const np = $('numpad');
  const s = ui.ed.sk;
  const d = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const r3 = (x) => +x.toFixed(3);
  const f = (id, l, v) => `<div class="np-f"><span>${l}</span><input id="${id}" type="number" inputmode="decimal" step="any" value="${v}"></div>`;
  const name = { line: 'Linie', rect: 'Rechteck', circle: 'Kreis', poly: 'Polygon', slot: 'Langloch' }[e.t];
  let html = '';
  switch (e.t) {
    case 'line': html = f('mL', 'Länge', r3(d(e.a, e.b))) + f('mA', 'Winkel °', r3(Math.atan2(e.b[1] - e.a[1], e.b[0] - e.a[0]) * 180 / Math.PI)); break;
    case 'rect': html = f('mW', 'Breite', r3(Math.abs(e.b[0] - e.a[0]))) + f('mH', 'Höhe', r3(Math.abs(e.b[1] - e.a[1]))); break;
    case 'circle': html = f('mD', 'Ø', r3(e.r * 2)); break;
    case 'poly': html = f('mN', 'Seiten', e.n) + f('mD', 'Ø (Ecken)', r3(e.r * 2)); break;
    case 'slot': html = f('mL', 'Länge', r3(d(e.a, e.b) + 2 * e.r)) + f('mB', 'Breite', r3(2 * e.r)); break;
    default:
  }
  np.innerHTML = `<div class="np-t">✏️ ${name}</div>${html}${snapBox()}<button class="btn" id="nFin">✅ Skizze fertig</button>`;
  np.classList.add('show');
  $('main').classList.add('np-on');
  $('nFin').onclick = finishSketch;
  $('nSnap').onchange = (ev) => setSnap(ev.target.checked);
  const v = (id) => { const x = parseFloat($(id).value.replace(',', '.')); return Number.isFinite(x) && x > 0 ? x : null; };
  let saved = false;
  const apply = () => {
    if (!saved) { checkpoint(); saved = true; }
    switch (e.t) {
      case 'line': {
        const L = v('mL'); const A = parseFloat($('mA').value.replace(',', '.'));
        if (!L || !Number.isFinite(A)) return;
        const old = [...e.b];
        const nb = [e.a[0] + L * Math.cos(A * Math.PI / 180), e.a[1] + L * Math.sin(A * Math.PI / 180)];
        sk.moveVertex(s, old, nb);
        e.b = nb;
        break;
      }
      case 'rect': {
        const W = v('mW'), H = v('mH'); if (!W || !H) return;
        const sx = Math.sign(e.b[0] - e.a[0]) || 1, sy = Math.sign(e.b[1] - e.a[1]) || 1;
        e.b = [e.a[0] + sx * W, e.a[1] + sy * H];
        break;
      }
      case 'circle': { const D = v('mD'); if (!D) return; e.r = D / 2; break; }
      case 'poly': { const D = v('mD'), N = v('mN'); if (!D || !N) return; e.r = D / 2; e.n = Math.max(3, Math.round(N)); break; }
      case 'slot': {
        const L = v('mL'), B = v('mB'); if (!L || !B) return;
        const r = B / 2; const l = Math.max(L - 2 * r, 0.01); const ang = Math.atan2(e.b[1] - e.a[1], e.b[0] - e.a[0]);
        e.r = r; e.b = [e.a[0] + l * Math.cos(ang), e.a[1] + l * Math.sin(ang)];
        break;
      }
      default:
    }
    changed();
    redrawSketch();
  };
  np.querySelectorAll('input').forEach((i) => {
    i.addEventListener('input', apply);
    i.addEventListener('focus', () => i.select());
    i.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') i.blur(); });
  });
}

// ---- Auswählen und bemaßen
function selectEnt(e) {
  const s = ui.ed.sk;
  const sp = new THREE.Vector2(e.clientX, e.clientY);
  let best = -1, bd = 14;
  s.ents.forEach((ent, i) => {
    const t = sk.tess(ent);
    const pts = t.closed ? [...t.pts, t.pts[0]] : t.pts;
    for (let k = 0; k + 1 < pts.length; k++) {
      const a = toScreen(sk.toWorld(s, ...pts[k])), b = toScreen(sk.toWorld(s, ...pts[k + 1]));
      const ab = b.clone().sub(a), ap = sp.clone().sub(a);
      const tt = Math.max(0, Math.min(1, ap.dot(ab) / Math.max(ab.lengthSq(), 1e-9)));
      const d = a.clone().addScaledVector(ab, tt).distanceTo(sp);
      if (d < bd) { bd = d; best = i; }
    }
  });
  s._sel = best >= 0 ? best : undefined;
  redrawSketch();
  if (best >= 0) entPanel(); else closePanel();
}

function entPanel() {
  const s = ui.ed.sk;
  const i = s._sel;
  const e = s.ents[i];
  if (!e) return;
  const d = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  let html = '';
  switch (e.t) {
    case 'line': html = `<div class="grid2">${inp('eL', 'Länge', +d(e.a, e.b).toFixed(4))}${inp('eA', 'Winkel °', +(Math.atan2(e.b[1] - e.a[1], e.b[0] - e.a[0]) * 180 / Math.PI).toFixed(3))}</div>
      <div class="grid2">${inp('eX', 'Start X', e.a[0])}${inp('eY', 'Start Y', e.a[1])}</div>`; break;
    case 'rect': html = `<div class="grid2">${inp('eW', 'Breite', +Math.abs(e.b[0] - e.a[0]).toFixed(4))}${inp('eH', 'Höhe', +Math.abs(e.b[1] - e.a[1]).toFixed(4))}</div>
      ${inp('eR', 'Ecken abrunden (Radius)', e.r || 0)}<div class="grid2">${inp('eX', 'Ecke X', Math.min(e.a[0], e.b[0]))}${inp('eY', 'Ecke Y', Math.min(e.a[1], e.b[1]))}</div>`; break;
    case 'circle': html = `${inp('eD', 'Durchmesser', +(e.r * 2).toFixed(4))}<div class="grid2">${inp('eX', 'Mitte X', e.c[0])}${inp('eY', 'Mitte Y', e.c[1])}</div>`; break;
    case 'poly': html = `<div class="grid2">${inp('eN', 'Seiten', e.n, 1)}${inp('eD', 'Ø Ecken', +(e.r * 2).toFixed(4))}</div>
      <div class="hint">Schlüsselweite (Ø innen): ${fmt(2 * e.r * Math.cos(Math.PI / e.n), 3)} mm</div>${inp('eRot', 'Drehung °', e.rot || 0)}
      <div class="grid2">${inp('eX', 'Mitte X', e.c[0])}${inp('eY', 'Mitte Y', e.c[1])}</div>`; break;
    case 'slot': html = `<div class="grid2">${inp('eL', 'Gesamtlänge', +(d(e.a, e.b) + 2 * e.r).toFixed(4))}${inp('eB', 'Breite', +(2 * e.r).toFixed(4))}</div>`; break;
    case 'arc': { const c = sk.arcCenter(e.p1, e.p2, e.p3); html = c ? `<div class="hint">Radius ${fmt(d(c, e.p1), 3)} mm</div>` : ''; break; }
    default: html = '<div class="hint">Freie Kurve</div>';
  }
  html += `<div class="chk"><input type="checkbox" id="eC" ${e.constr ? 'checked' : ''}> Hilfslinie (Konstruktion, wird nicht extrudiert)</div>`;
  panel({ line: 'Linie', rect: 'Rechteck', circle: 'Kreis', poly: 'Polygon', slot: 'Langloch', arc: 'Bogen', spline: 'Spline', pline: 'Kontur' }[e.t] || 'Element', html, () => {
    checkpoint();
    const v = (id) => ($(id) ? parseFloat($(id).value.replace(',', '.')) : null);
    switch (e.t) {
      case 'line': {
        const old = [...e.b];
        const a = [v('eX'), v('eY')];
        if (a[0] !== e.a[0] || a[1] !== e.a[1]) { sk.moveVertex(s, e.a, a); }
        const A = (v('eA') * Math.PI) / 180;
        const nb = [a[0] + v('eL') * Math.cos(A), a[1] + v('eL') * Math.sin(A)];
        sk.moveVertex(s, old, nb);
        e.a = a; e.b = nb;
        break;
      }
      case 'rect': { const x = v('eX'), y = v('eY'); e.a = [x, y]; e.b = [x + v('eW'), y + v('eH')]; e.r = Math.max(0, v('eR')); break; }
      case 'circle': e.r = v('eD') / 2; e.c = [v('eX'), v('eY')]; break;
      case 'poly': e.n = Math.max(3, Math.round(v('eN'))); e.r = v('eD') / 2; e.rot = v('eRot'); e.c = [v('eX'), v('eY')]; break;
      case 'slot': {
        const r = v('eB') / 2; const L = Math.max(v('eL') - 2 * r, 0.01);
        const ang = Math.atan2(e.b[1] - e.a[1], e.b[0] - e.a[0]);
        e.r = r; e.b = [e.a[0] + L * Math.cos(ang), e.a[1] + L * Math.sin(ang)];
        break;
      }
      default:
    }
    e.constr = $('eC').checked;
    changed();
    redrawSketch();
  }, 'Übernehmen');
}
function deleteEnt() {
  const s = ui.ed?.sk;
  if (!s || s._sel === undefined) return toast('Zuerst mit 👆 ein Element antippen.');
  checkpoint();
  s.ents.splice(s._sel, 1);
  s._sel = undefined;
  closePanel();
  changed();
  redrawSketch();
}
function offsetTool() {
  const s = ui.ed.sk;
  if (s._sel === undefined) { setSketchTool('select'); return toast('Erst eine geschlossene Form mit 👆 antippen, dann „Versatz“.'); }
  panel('Versatz', `${inp('od', 'Abstand (mm, negativ = nach innen)', 2)}`, () => {
    try { checkpoint(); sk.offsetEntity(s, s.ents[s._sel], num('od')); changed(); redrawSketch(); } catch (e) { undo(); toast(e.message, true); return false; }
  });
}
function sketchMirror() {
  const s = ui.ed.sk;
  if (s._sel === undefined) { setSketchTool('select'); return toast('Erst ein Element mit 👆 antippen.'); }
  panel('Spiegeln', `${seg('mx', [['y', 'an Y-Achse (links/rechts)'], ['x', 'an X-Achse (oben/unten)']], 'y')}`, () => {
    checkpoint();
    const e = JSON.parse(JSON.stringify(s.ents[s._sel]));
    const f = segv('mx') === 'y' ? (p) => [-p[0], p[1]] : (p) => [p[0], -p[1]];
    for (const k of ['a', 'b', 'c', 'p1', 'p2', 'p3']) if (e[k]) e[k] = f(e[k]);
    if (e.pts) e.pts = e.pts.map(f);
    if (e.t === 'poly') e.rot = segv('mx') === 'y' ? 180 - e.rot : -e.rot;
    s.ents.push(e);
    changed(); redrawSketch();
  });
}
function projectTool() {
  const s = ui.ed.sk;
  const bodies = S.bodies.filter((b) => b.visible);
  checkpoint();
  try {
    const n = sk.projectBodies(s, bodies);
    changed(); redrawSketch();
    toast(n ? `${n} Kontur(en) aus den Körpern an dieser Ebene übernommen.` : 'Kein Körper schneidet diese Ebene.');
  } catch (e) { undo(); toast(e.message, true); }
}
function gridDialog() {
  panel('Raster', `${seg('gr', [['0.1', '0,1'], ['0.5', '0,5'], ['1', '1'], ['5', '5'], ['10', '10']], String(ui.ed.grid))}`, () => {
    ui.ed.grid = parseFloat(segv('gr'));
    buildSketchGrid();
    renderToolbar();
  });
}

// ------------------------------------------------------------------ Extrudieren / Drehen
function chooseSketch() {
  const s = S.sketches.find((x) => x.id === ui.lastSketch) || S.sketches[S.sketches.length - 1];
  if (!s) { toast('Erst eine Skizze erstellen (Erstellen › Skizze).', true); return null; }
  return s;
}
function opTargets(s, op) {
  if (op === 'new') return [];
  const sel = selectedBodies();
  if (sel.length) return sel;
  const parent = S.bodies.find((b) => b.id === s.parent);
  if (parent && op !== 'subtract') return [parent];
  return sk.touchingBodies(s);
}
function regionPicker(s) {
  s._picks = [];
  ui.pick = () => {};
  ui.pickSketchRegion = (e) => {
    ray.setFromCamera(ndc(e), view.camera);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(...s.plane.n), new THREE.Vector3(...s.plane.o));
    const hit = new THREE.Vector3();
    if (!ray.ray.intersectPlane(plane, hit)) return;
    const l = hit.applyMatrix4(sk.planeMatrix(s.plane).invert());
    const p = [l.x, l.y];
    const r = sk.regionAt(s, p);
    if (!r) return toast('Dort ist kein geschlossener Bereich.');
    const i = s._picks.findIndex((q) => sk.regionAt(s, q)?.[0] === r[0] || JSON.stringify(sk.regionAt(s, q)?.[0]) === JSON.stringify(r[0]));
    if (i >= 0) s._picks.splice(i, 1); else s._picks.push(p);
    highlightPicks(s);
    $('pk') && ($('pk').textContent = s._picks.length ? `${s._picks.length} Bereich(e) gewählt` : 'Alle Bereiche');
  };
  highlightPicks(s);
}
function highlightPicks(s) {
  // gewählte Bereiche wie im Skizzen-Modus einfärben
  const keep = ui.editing;
  ui.editing = null;
  sk.renderSketches(s._picks?.length ? s.id : null);
  ui.editing = keep;
}
function extrudeDialog() {
  const s = chooseSketch(); if (!s) return;
  regionPicker(s);
  panel(`Extrudieren – ${esc(s.name)}`, `${inp('ed', 'Abstand (mm, negativ = andere Richtung)', 10)}
    <div class="chk"><input type="checkbox" id="es"> Symmetrisch (beidseitig)</div>
    <label>Vorgang</label>${seg('eo', [['new', 'Neuer Körper'], ['add', 'Verbinden'], ['subtract', 'Ausschneiden'], ['intersect', 'Schnitt']], s.parent ? 'add' : 'new')}
    ${inp('et', 'Verjüngung ° (optional)', 0)}
    <div class="hint">Profil: <b id="pk">Alle Bereiche</b> – tippe in die Skizze, um nur bestimmte Bereiche zu extrudieren.
    Ausschneiden/Verbinden wirkt auf gewählte Körper, sonst auf den Körper unter der Skizze.</div>`, async () => {
    const op = segv('eo');
    let dist = num('ed');
    if (op === 'subtract' && s.parent && dist > 0) dist = -dist; // auf einer Fläche: in den Körper hinein
    const picks = s._picks;
    const r = await act('Extrudiere …', () => sk.extrude(s, { distance: dist, symmetric: $('es').checked, op, picks, taper: num('et'), targets: opTargets(s, op) }));
    if (r) { s.visible = false; S.selected = new Set(r.map((b) => b.id)); s._picks = []; endMode(); sk.renderSketches(null); changed(); }
    return !!r;
  }, 'Extrudieren', { onClose: () => { s._picks = []; endMode(); sk.renderSketches(null); } });
}
function revolveDialog() {
  const s = chooseSketch(); if (!s) return;
  regionPicker(s);
  const lines = s.ents.map((e, i) => [e, i]).filter(([e]) => e.t === 'line');
  panel(`Drehen – ${esc(s.name)}`, `<label>Drehachse</label><select id="ra"><option value="y">Skizzen-Y-Achse (grün)</option><option value="x">Skizzen-X-Achse (rot)</option>
    ${lines.map(([e, i]) => `<option value="${i}">Linie ${i + 1} (${sk.describe(e)})${e.constr ? ' – Hilfslinie' : ''}</option>`).join('')}</select>
    ${inp('rg', 'Winkel °', 360)}
    <label>Vorgang</label>${seg('ro', [['new', 'Neuer Körper'], ['add', 'Verbinden'], ['subtract', 'Ausschneiden']], 'new')}
    <div class="hint">Tipp: Achse als Hilfslinie zeichnen (Linie antippen › „Hilfslinie“). Das Profil darf die Achse nicht kreuzen.</div>`, async () => {
    const v = $('ra').value;
    const axis = v === 'x' || v === 'y' ? v : { a: s.ents[+v].a, b: s.ents[+v].b };
    const op = segv('ro');
    const r = await act('Drehe …', () => sk.revolve(s, { axis, angle: num('rg'), op, picks: s._picks, targets: opTargets(s, op) }));
    if (r) { s.visible = false; S.selected = new Set(r.map((b) => b.id)); endMode(); sk.renderSketches(null); changed(); }
    return !!r;
  }, 'Drehen', { onClose: () => { s._picks = []; endMode(); sk.renderSketches(null); } });
}

// ------------------------------------------------------------------ Start
async function main() {
  initScene($('view'));
  setupPointer();
  S.onChange.push(() => { renderBrowser(); if (!ui.editing) sk.renderSketches(null); $('docname').textContent = S.docName; bridge.dirty(); });
  renderTabs();
  renderBrowser();
  $('btnUndo').onclick = () => { if (undo()) { toast('Rückgängig'); if (ui.editing) redrawSketch(); } };
  $('btnRedo').onclick = () => { if (redo()) { toast('Wiederholt'); if (ui.editing) redrawSketch(); } };
  $('btnBrowser').onclick = () => $('browser').classList.toggle('hidden');
  if (innerWidth < 700) $('browser').classList.add('hidden');
  $('cube').querySelectorAll('button').forEach((b) => { b.onclick = () => setView(b.dataset.v); });
  $('fileIn').onchange = (e) => { openFiles([...e.target.files]); e.target.value = ''; };
  // Dateien hineinziehen (PC)
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => { e.preventDefault(); openFiles([...e.dataTransfer.files]); });
  view.tc.addEventListener('mouseUp', () => view.tc.onUp?.());
  await busy('Lade CAD-Kern …', initManifold);
  fitView();
  bridge.init({ openBuffer, toast, refresh: () => { renderBrowser(); sk.renderSketches(ui.editing?.id); } });
}
main().catch((e) => { toast(`Start fehlgeschlagen: ${e.message}`, true); console.error(e); });

// ================================================================== Erweiterte Werkzeuge (Körper)
function textDialog() {
  panel('3D-Text', `<label>Text</label><input type="text" id="tt" value="TuningChat">
    <div class="grid2">${inp('ts', 'Schriftgröße (mm)', 10)}${inp('th', 'Höhe/Dicke (mm)', 3)}</div>
    <div class="hint">Liegt flach auf dem Boden. Zum Gravieren: Text auf den Körper schieben und „Kombinieren › Ausschneiden“.</div>`, async () => {
    const t = $('tt').value.trim();
    if (!t) return false;
    const r = await act('Erzeuge Text …', () => ops.text3d(t, num('ts'), num('th')));
    if (r) { S.selected = new Set([r.id]); changed(); fitView(); }
  }, 'Erstellen');
}
function roundBoxDialog() {
  panel('Quader mit Rundung / Fase', `<div class="grid3">${inp('x', 'X', 40)}${inp('y', 'Y', 30)}${inp('z', 'Z', 20)}</div>
    <label>Kanten</label>${seg('rk', [['round', 'Abgerundet'], ['chamfer', 'Gefast']], 'round')}
    ${inp('rr', 'Radius / Fase (mm)', 3)}`, async () => {
    const r = await act('Erstelle …', () => (segv('rk') === 'round' ? ops.roundedBox(num('x'), num('y'), num('z'), num('rr')) : ops.chamferBox(num('x'), num('y'), num('z'), num('rr'))));
    if (r) { S.selected = new Set([r.id]); changed(); fitView(); }
  }, 'Erstellen');
}
function prismDialog() {
  panel('Prisma / Mehrkant', `<div class="grid3">${inp('pn', 'Ecken', 6, 1)}${inp('pd', 'Ø Ecken', 20)}${inp('ph', 'Höhe', 10)}</div>
    <div class="hint" id="pk2"></div>`, async () => {
    const r = await act('Erstelle …', () => ops.prism(Math.round(num('pn')), num('pd'), num('ph')));
    if (r) { S.selected = new Set([r.id]); changed(); fitView(); }
  }, 'Erstellen');
  const upd = () => { $('pk2').textContent = `Schlüsselweite: ${fmt(num('pd') * Math.cos(Math.PI / Math.max(3, num('pn'))), 2)} mm`; };
  $('pn').oninput = upd; $('pd').oninput = upd; upd();
}
function threadDialog() {
  const std = { 3: 0.5, 4: 0.7, 5: 0.8, 6: 1, 8: 1.25, 10: 1.5, 12: 1.75, 16: 2, 20: 2.5 };
  panel('Gewindestange', `<label>Größe</label>${seg('gm', Object.keys(std).map((k) => [k, `M${k}`]), '8')}
    <div class="grid3">${inp('gd', 'Ø (mm)', 8)}${inp('gp', 'Steigung', 1.25)}${inp('gl', 'Länge', 30)}</div>
    <div class="hint">Vereinfachtes Außengewinde (zum 3D-Drucken gut geeignet). Für ein Innengewinde: Stange etwas größer skalieren und ausschneiden.</div>`, async () => {
    const r = await act('Erzeuge Gewinde …', () => ops.threadRod(num('gd'), num('gp'), num('gl')));
    if (r) { S.selected = new Set([r.id]); changed(); fitView(); }
  }, 'Erstellen');
  $('gm').onchange = () => { const k = segv('gm'); $('gd').value = k; $('gp').value = std[k]; };
}

function holeDialog() {
  panel('Bohrung', `<label>Art</label>${seg('hk', [['plain', 'Einfach'], ['cbore', 'Senkung zylindr.'], ['csk', 'Kegelsenkung']], 'plain')}
    <div class="grid2">${inp('hd', 'Ø Bohrung', 5)}${inp('ht', 'Tiefe', 10)}</div>
    <div class="chk"><input type="checkbox" id="hth" checked> Durchgehend</div>
    <div class="grid2">${inp('hd2', 'Ø Senkung', 9)}${inp('ht2', 'Tiefe Senkung / Winkel °', 4)}</div>
    <div class="hint">Nach „Setzen“ auf eine Fläche tippen – an dieser Stelle wird gebohrt (rastet an Ecken/Kantenmitten ein). Mehrere Bohrungen nacheinander möglich.</div>`, () => {
    const o = { kind: segv('hk'), d: num('hd'), depth: num('ht'), through: $('hth').checked, d2: num('hd2'), depth2: num('ht2'), angle: segv('hk') === 'csk' ? num('ht2') || 90 : 0 };
    if (o.kind === 'csk' && $('ht2').value === '4') o.angle = 90;
    const again = () => pickFace('Bohrung: Stelle auf einer Fläche antippen (Esc = fertig)', (h, e) => {
      const n = faceNormal(h);
      const p = e ? snapToVertex(h, e).p : h.point;
      act('Bohre …', () => ops.hole(h.object.userData.body, p, n, o)).then(again);
    });
    again();
  }, 'Setzen');
}
function patRectDialog() {
  const s = need(1); if (!s) return;
  const sz = bodyBox(s[0]).getSize(new THREE.Vector3());
  panel('Rechteckiges Muster', `<div class="grid3">${inp('nx', 'Anzahl X', 3, 1)}${inp('ny', 'Anzahl Y', 1, 1)}${inp('nz', 'Anzahl Z', 1, 1)}</div>
    <div class="grid3">${inp('dx', 'Abstand X', +(sz.x + 5).toFixed(2))}${inp('dy', 'Abstand Y', +(sz.y + 5).toFixed(2))}${inp('dz', 'Abstand Z', +(sz.z + 5).toFixed(2))}</div>
    <div class="chk"><input type="checkbox" id="pm"> Zu einem Körper verbinden</div>`, () => act('Erzeuge Muster …', () => {
    for (const b of selectedBodies()) ops.patternRect(b, Math.max(1, Math.round(num('nx'))), Math.max(1, Math.round(num('ny'))), Math.max(1, Math.round(num('nz'))), num('dx'), num('dy'), num('dz'), $('pm').checked);
  }), 'Erzeugen');
}
function patCircDialog() {
  const s = need(1); if (!s) return;
  panel('Kreismuster', `<div class="grid2">${inp('cn', 'Anzahl', 6, 1)}${inp('ca', 'Gesamtwinkel °', 360)}</div>
    <label>Drehachse</label>${seg('cax', [['z', 'Z'], ['x', 'X'], ['y', 'Y']], 'z')}
    <div class="grid3">${inp('px', 'Achse durch X', 0)}${inp('py', 'Y', 0)}${inp('pz', 'Z', 0)}</div>
    <div class="chk"><input type="checkbox" id="cm"> Zu einem Körper verbinden</div>
    <div class="hint">Tipp: Körper erst neben die Achse schieben (z. B. Bohrungen auf Lochkreis).</div>`, () => act('Erzeuge Muster …', () => {
    for (const b of selectedBodies()) ops.patternCircular(b, Math.max(2, Math.round(num('cn'))), num('ca'), segv('cax'), new THREE.Vector3(num('px'), num('py'), num('pz')), $('cm').checked);
  }), 'Erzeugen');
}
function alignDialog() {
  const s = need(2); if (!s) return;
  const opts = [['', '–'], ['min', 'Anfang'], ['mid', 'Mitte'], ['max', 'Ende'], ['on', 'Daran']];
  panel('Ausrichten', `<div class="hint">Bezug: <b>${esc(s[0].name)}</b> (zuerst gewählt). Die anderen werden daran ausgerichtet.</div>
    <label>X</label>${seg('alx', opts, 'mid')}<label>Y</label>${seg('aly', opts, 'mid')}<label>Z</label>${seg('alz', opts, '')}
    <div class="hint">„Daran“ = direkt anschließend (Z: obendrauf).</div>`,
  () => act('Richte aus …', () => ops.align(s[0], s.slice(1), { x: segv('alx'), y: segv('aly'), z: segv('alz') })), 'Ausrichten');
}
function offsetDialog() {
  const s = need(1); if (!s) return;
  panel('Aufdicken / Versatz', `${inp('ot', 'Versatz (mm, + dicker, − dünner)', 1)}<div class="hint">Alle Flächen wandern gleichmäßig nach außen/innen; Kanten werden dabei rund.</div>`,
    () => act('Versetze …', () => selectedBodies().forEach((b) => ops.offsetBody(b, num('ot')))), 'Anwenden');
}
function hullTool() {
  const s = need(1); if (!s) return;
  act('Erzeuge Hülle …', () => { const h = ops.hull(s); if (h) S.selected = new Set([h.id]); });
}

// ================================================================== Erweiterte Werkzeuge (Skizze)
const same2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;
function cornerTap(e) {
  const s = ui.ed.sk;
  const sp = new THREE.Vector2(e.clientX, e.clientY);
  let best = null, bd = 22;
  s.ents.forEach((en) => {
    if (en.t !== 'line') return;
    for (const p of [en.a, en.b]) { const d = toScreen(sk.toWorld(s, ...p)).distanceTo(sp); if (d < bd) { bd = d; best = p; } }
  });
  if (!best) return toast('Bitte eine Ecke antippen, an der zwei Linien zusammentreffen.');
  const P = [...best];
  const ls = s.ents.filter((en) => en.t === 'line' && (same2(en.a, P) || same2(en.b, P)));
  if (ls.length < 2) {
    const r = s.ents.find((en) => en.t === 'rect');
    return toast(r ? 'Rechteck: erst mit 👆 antippen und „Ecken abrunden“ nutzen – oder mit „Auflösen“ in Linien zerlegen.' : 'An dieser Ecke treffen keine zwei Linien zusammen.', true);
  }
  const [l1, l2] = ls;
  const other = (l) => (same2(l.a, P) ? l.b : l.a);
  const A = other(l1), B = other(l2);
  const u1 = [A[0] - P[0], A[1] - P[1]], u2 = [B[0] - P[0], B[1] - P[1]];
  const L1 = Math.hypot(...u1), L2 = Math.hypot(...u2);
  u1[0] /= L1; u1[1] /= L1; u2[0] /= L2; u2[1] /= L2;
  const th = Math.acos(Math.max(-1, Math.min(1, u1[0] * u2[0] + u1[1] * u2[1])));
  if (th < 1e-3 || Math.PI - th < 1e-3) return toast('Die Linien liegen auf einer Geraden.', true);
  const r = ui.ed.fr || 2;
  const t = ui.ed.tool === 'fillet' ? r / Math.tan(th / 2) : r;
  if (t >= Math.min(L1, L2) - 1e-6) return toast('Radius/Fase ist zu groß für diese Linien.', true);
  const T1 = [P[0] + u1[0] * t, P[1] + u1[1] * t], T2 = [P[0] + u2[0] * t, P[1] + u2[1] * t];
  checkpoint();
  const setEnd = (l, v) => { if (same2(l.a, P)) l.a = v; else l.b = v; };
  setEnd(l1, T1); setEnd(l2, T2);
  if (ui.ed.tool === 'fillet') {
    const w = [u1[0] + u2[0], u1[1] + u2[1]]; const wl = Math.hypot(...w); w[0] /= wl; w[1] /= wl;
    const cd = r / Math.sin(th / 2);
    const C = [P[0] + w[0] * cd, P[1] + w[1] * cd];
    s.ents.push({ t: 'arc', p1: T1, p2: [C[0] - w[0] * r, C[1] - w[1] * r], p3: T2 });
  } else {
    s.ents.push({ t: 'line', a: T1, b: T2 });
  }
  changed();
  redrawSketch();
}

const mapEnt = (e, f) => {
  const n = JSON.parse(JSON.stringify(e));
  for (const k of ['a', 'b', 'c', 'p1', 'p2', 'p3']) if (n[k]) n[k] = f(n[k]);
  if (n.pts) n.pts = n.pts.map(f);
  return n;
};
const asPline = (e) => { const t = sk.tess(e); return { t: 'pline', pts: t.pts.map((p) => [...p]), closed: t.closed, constr: e.constr }; };
function needEnt() {
  const s = ui.ed.sk;
  if (s._sel === undefined) { setSketchTool('select'); toast('Erst ein Element mit 👆 antippen.'); return null; }
  return s.ents[s._sel];
}
function entMoveDialog() {
  const e = needEnt(); if (!e) return;
  const s = ui.ed.sk;
  panel('Verschieben / Kopieren', `<div class="grid2">${inp('mx', 'ΔX mm', 10)}${inp('my', 'ΔY mm', 0)}</div>
    <div class="chk"><input type="checkbox" id="mk"> Kopie erzeugen (Original bleibt)</div>`, () => {
    checkpoint();
    const n = mapEnt(e, (p) => [p[0] + num('mx'), p[1] + num('my')]);
    if ($('mk').checked) s.ents.push(n); else s.ents[s._sel] = n;
    changed(); redrawSketch();
  }, 'Anwenden');
}
function entRotateDialog() {
  const e = needEnt(); if (!e) return;
  const s = ui.ed.sk;
  const kp = sk.keyPoints(e);
  const c = kp.reduce((a, p) => [a[0] + p[0] / kp.length, a[1] + p[1] / kp.length], [0, 0]);
  panel('Drehen', `${inp('ra', 'Winkel ° (gegen den Uhrzeigersinn)', 90)}
    <div class="grid2">${inp('rx', 'Drehpunkt X', +c[0].toFixed(3))}${inp('ry', 'Drehpunkt Y', +c[1].toFixed(3))}</div>
    <div class="chk"><input type="checkbox" id="rk"> Kopie erzeugen</div>`, () => {
    checkpoint();
    const a = (num('ra') * Math.PI) / 180, cx = num('rx'), cy = num('ry');
    const f = (p) => [cx + (p[0] - cx) * Math.cos(a) - (p[1] - cy) * Math.sin(a), cy + (p[0] - cx) * Math.sin(a) + (p[1] - cy) * Math.cos(a)];
    let n = e.t === 'rect' || e.t === 'slot' ? asPline(e) : e;
    n = mapEnt(n, f);
    if (n.t === 'poly') n.rot = (n.rot || 0) + num('ra');
    if ($('rk').checked) s.ents.push(n); else s.ents[s._sel] = n;
    changed(); redrawSketch();
  }, 'Drehen');
}
function entPatternDialog() {
  const e = needEnt(); if (!e) return;
  const s = ui.ed.sk;
  panel('Muster in der Skizze', `${seg('pt', [['rect', 'Rechteckig'], ['circ', 'Kreis']], 'rect')}
    <div class="grid2">${inp('pa', 'Anzahl X / Anzahl', 3, 1)}${inp('pb', 'Anzahl Y', 1, 1)}</div>
    <div class="grid2">${inp('pdx', 'Abstand X / Gesamtwinkel °', 10)}${inp('pdy', 'Abstand Y', 10)}</div>
    <div class="grid2">${inp('pcx', 'Kreismitte X', 0)}${inp('pcy', 'Kreismitte Y', 0)}</div>
    <div class="hint">Z. B. Lochkreis: Kreis zeichnen, antippen, „Kreis“, Anzahl 6, Winkel 360.</div>`, () => {
    checkpoint();
    if (segv('pt') === 'rect') {
      for (let i = 0; i < Math.max(1, Math.round(num('pa'))); i++) for (let j = 0; j < Math.max(1, Math.round(num('pb'))); j++) {
        if (i || j) s.ents.push(mapEnt(e, (p) => [p[0] + i * num('pdx'), p[1] + j * num('pdy')]));
      }
    } else {
      const n = Math.max(2, Math.round(num('pa'))), tot = num('pdx') || 360;
      const step = Math.abs(Math.abs(tot) - 360) < 1e-6 ? tot / n : tot / (n - 1);
      const cx = num('pcx'), cy = num('pcy');
      for (let i = 1; i < n; i++) {
        const a = (step * i * Math.PI) / 180;
        const f = (p) => [cx + (p[0] - cx) * Math.cos(a) - (p[1] - cy) * Math.sin(a), cy + (p[0] - cx) * Math.sin(a) + (p[1] - cy) * Math.cos(a)];
        const base = e.t === 'rect' || e.t === 'slot' ? asPline(e) : e;
        const c = mapEnt(base, f);
        if (c.t === 'poly') c.rot = (c.rot || 0) + step * i;
        s.ents.push(c);
      }
    }
    changed(); redrawSketch();
  }, 'Erzeugen');
}
function entExplode() {
  const e = needEnt(); if (!e) return;
  const s = ui.ed.sk;
  if (e.t === 'line' || e.t === 'circle' || e.t === 'arc') return toast('Dieses Element ist schon einzeln.');
  if (e.t === 'rect' && e.r) return toast('Erst die Eckenrundung auf 0 setzen.', true);
  checkpoint();
  const t = sk.tess(e);
  const pts = t.closed ? [...t.pts, t.pts[0]] : t.pts;
  const lines = [];
  for (let i = 0; i + 1 < pts.length; i++) lines.push({ t: 'line', a: [...pts[i]], b: [...pts[i + 1]], constr: e.constr });
  s.ents.splice(s._sel, 1, ...lines);
  s._sel = undefined;
  closePanel(); changed(); redrawSketch();
  toast(`${lines.length} Linien – jetzt z. B. einzelne Ecken abrunden.`);
}
async function sketchTextDialog() {
  const s = ui.ed.sk;
  panel('Text in der Skizze', `<label>Text</label><input type="text" id="tt" value="Text">
    <div class="grid3">${inp('ts', 'Größe', 10)}${inp('tx', 'X', 0)}${inp('ty', 'Y', 0)}</div>
    <div class="hint">Danach „Skizze fertig“ › „Extrudieren“ (z. B. als Gravur mit „Ausschneiden“).</div>`, async () => {
    const t = $('tt').value; if (!t.trim()) return false;
    try {
      const polys = await busy('Lade Schrift …', () => ops.textPolys(t, num('ts')));
      checkpoint();
      for (const p of polys) s.ents.push({ t: 'pline', pts: p.map((q) => [q[0] + num('tx'), q[1] + num('ty')]), closed: true });
      changed(); redrawSketch();
    } catch (e) { toast(e.message, true); return false; }
  }, 'Einfügen');
}
