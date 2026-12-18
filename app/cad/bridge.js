// TuningCAD – Verbindung zur TuningChat-App (Android/Windows-WebView, Web-iframe) und
// Änderungserkennung für gemeinsames Arbeiten (jeder Körper / jede Skizze einzeln).
import { S, addBody, replaceGeometry, removeBody, clearHistory, changed, buildBodyObject } from './core.js';
import { zlibSync, unzlibSync } from 'fflate';

const b64 = {
  enc(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  },
  dec(str) {
    const s = atob(str);
    const u8 = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
    return u8;
  },
};

/** Netz → komprimierte Bytes (Kopf: Anzahl Punkte-Werte, Anzahl Indizes). */
export function packMesh(pos, idx) {
  const head = new Uint32Array([pos.length, idx.length]);
  const out = new Uint8Array(8 + pos.byteLength + idx.byteLength);
  out.set(new Uint8Array(head.buffer), 0);
  out.set(new Uint8Array(pos.buffer, pos.byteOffset, pos.byteLength), 8);
  out.set(new Uint8Array(idx.buffer, idx.byteOffset, idx.byteLength), 8 + pos.byteLength);
  return zlibSync(out, { level: 6 });
}
export function unpackMesh(u8) {
  const raw = unzlibSync(u8);
  const head = new Uint32Array(raw.slice(0, 8).buffer);
  const pos = new Float32Array(raw.slice(8, 8 + head[0] * 4).buffer);
  const idx = new Uint32Array(raw.slice(8 + head[0] * 4, 8 + head[0] * 4 + head[1] * 4).buffer);
  return { pos, idx };
}

const host = (() => {
  if (window.TuningChat?.postMessage) return 'android'; // webview_flutter JavaScriptChannel
  if (window.chrome?.webview?.postMessage) return 'windows'; // WebView2
  if (window.parent !== window) return 'iframe'; // Web-App
  return null; // eigenständig im Browser
})();

function post(msg) {
  const s = JSON.stringify(msg);
  if (host === 'android') window.TuningChat.postMessage(s);
  else if (host === 'windows') window.chrome.webview.postMessage(s);
  else if (host === 'iframe') window.parent.postMessage({ tcad: msg }, location.origin);
}

let api = null;
let sync = false;
let timer = null;
const last = new Map(); // id → zuletzt gesendeter/empfangener Stand
const incoming = new Map(); // gestückelte Dateien vom Host

function stateOf(o) {
  if (o.pos) return { pos: o.pos, idx: o.idx, name: o.name, color: o.color, visible: o.visible };
  return { json: JSON.stringify({ ...o, _sel: undefined, _picks: undefined }) };
}
function differs(a, b) {
  if (!a || !b) return true;
  if (a.json !== undefined || b.json !== undefined) return a.json !== b.json;
  return a.pos !== b.pos || a.idx !== b.idx || a.name !== b.name || a.color !== b.color || a.visible !== b.visible;
}

function remember() {
  last.clear();
  for (const b of S.bodies) last.set(b.id, stateOf(b));
  for (const s of S.sketches) last.set(s.id, stateOf(s));
}

function flush() {
  timer = null;
  if (!sync) return;
  const upserts = [];
  const now = new Set();
  for (const b of S.bodies) {
    now.add(b.id);
    const st = stateOf(b);
    const old = last.get(b.id);
    if (!differs(st, old)) continue;
    const meshChanged = !old || old.pos !== b.pos || old.idx !== b.idx;
    upserts.push({
      id: b.id, kind: 'body', name: b.name, color: b.color, visible: b.visible,
      ...(meshChanged ? { mesh: b64.enc(packMesh(b.pos, b.idx)) } : {}),
    });
    last.set(b.id, st);
  }
  for (const s of S.sketches) {
    now.add(s.id);
    const st = stateOf(s);
    if (!differs(st, last.get(s.id))) continue;
    upserts.push({ id: s.id, kind: 'sketch', name: s.name, data: st.json });
    last.set(s.id, st);
  }
  const deletes = [...last.keys()].filter((id) => !now.has(id));
  deletes.forEach((id) => last.delete(id));
  if (upserts.length || deletes.length) post({ type: 'changes', upserts, deletes, name: S.docName });
}

/** Änderungen von anderen Personen übernehmen. */
function applyRemote({ upserts = [], deletes = [], by }) {
  for (const id of deletes) {
    const b = S.bodies.find((x) => x.id === id);
    if (b) removeBody(b);
    S.sketches = S.sketches.filter((x) => x.id !== id);
    last.delete(id);
  }
  for (const u of upserts) {
    if (u.kind === 'sketch') {
      const data = JSON.parse(u.data);
      const i = S.sketches.findIndex((x) => x.id === u.id);
      if (i >= 0) S.sketches[i] = data; else S.sketches.push(data);
      last.set(u.id, stateOf(data));
      continue;
    }
    let b = S.bodies.find((x) => x.id === u.id);
    if (u.mesh) {
      const g = unpackMesh(b64.dec(u.mesh));
      if (b) replaceGeometry(b, g.pos, g.idx);
      else b = addBody(u.name, g.pos, g.idx, { id: u.id, color: u.color });
    }
    if (!b) continue;
    b.name = u.name ?? b.name;
    if (u.color !== undefined && u.color !== b.color) { b.color = u.color; buildBodyObject(b); }
    b.visible = u.visible !== false;
    if (b.obj) b.obj.visible = b.visible;
    last.set(b.id, stateOf(b));
  }
  clearHistory(); // „Rückgängig“ würde sonst die Arbeit der anderen zurücknehmen
  changed();
  api?.refresh();
  if (by && (upserts.length || deletes.length)) api?.toast(`✏️ ${by} hat etwas geändert`);
}

export const bridge = {
  host,
  init(a) {
    api = a;
    window.tcad = {
      // Datei öffnen (Base64) – auch gestückelt: begin/chunk/end
      open: (name, data) => api.openBuffer(name, b64.dec(data).buffer),
      begin: (id, name) => incoming.set(id, { name, parts: [] }),
      chunk: (id, data) => incoming.get(id)?.parts.push(data),
      end: (id) => {
        const f = incoming.get(id);
        incoming.delete(id);
        if (f) api.openBuffer(f.name, b64.dec(f.parts.join('')).buffer);
      },
      // gemeinsames Arbeiten
      setSync: (on) => { sync = !!on; if (sync) remember(); },
      applyRemote,
      loadObjects: (objs, name) => {
        applyRemote({ upserts: objs });
        if (name) S.docName = name;
        remember();
        changed();
      },
      setName: (n) => { S.docName = n; changed(); },
    };
    if (host === 'iframe') {
      window.addEventListener('message', (e) => {
        if (e.origin !== location.origin || !e.data?.tcadCall) return;
        const { fn, args } = e.data.tcadCall;
        window.tcad[fn]?.(...(args || []));
      });
    }
    if (host === 'windows') {
      window.chrome.webview.addEventListener('message', (e) => {
        const d = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
        if (d?.tcadCall) window.tcad[d.tcadCall.fn]?.(...(d.tcadCall.args || []));
      });
    }
    post({ type: 'ready' });
  },
  /** Datei über die App wählen lassen (WebView hat keinen eigenen Dateidialog). */
  pick() { post({ type: 'pick' }); },
  /** Nach jeder Änderung: gebündelt (0,4 s) an die App melden. */
  dirty() {
    if (!sync) return;
    clearTimeout(timer);
    timer = setTimeout(flush, 400);
  },
  /** Speichern: in der App über den Host (Teilen / Speichern / in Chat senden), im Browser als Download. */
  saveFile(name, bytes, mime) {
    if (host) {
      post({ type: 'save', name, mime, data: b64.enc(bytes) });
      return;
    }
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  },
};
