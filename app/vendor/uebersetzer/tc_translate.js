// TuningChat-Übersetzer für die Web-App: übersetzt im Browser, der Text verlässt das Gerät nie.
// Rechenkern: Bergamot (Mozilla, MPL-2.0, unverändert – siehe LICENSE.txt). Sprachpakete: Mozilla.
// Übersetzt wird bei Bedarf über Englisch (z. B. Deutsch → Englisch → Türkisch).
(() => {
  const REPO = 'https://huggingface.co/midudev/firefox-translations/resolve/';
  const CACHE = 'tc-uebersetzer';
  const base = new URL('.', document.currentScript.src);
  let listP = null, workerP = null;
  const loaded = new Map(); // 'de-en' → Promise
  let used = [];

  // Mitgelieferte Liste: feste Fassung und Fingerabdruck jeder Datei. Aufgenommen sind nur Dateien,
  // deren Fingerabdruck auch in Mozillas eigener Liste (Firefox) steht.
  function list() {
    return (listP ??= (async () => {
      const j = await (await fetch(new URL('sprachen.json', base))).json();
      return new Map(Object.entries(j.pairs).map(([k, p]) => [k, p.f.map(([name, size, hash]) => ({ name, size, hash, url: REPO + j.rev + '/' + p.d + '/' + name }))]));
    })().catch((e) => { listP = null; throw e; }));
  }

  // Jede Datei wird gegen ihren Fingerabdruck geprüft und dann im Browser behalten.
  async function file(a, onBytes) {
    const url = a.url;
    const cache = await caches.open(CACHE);
    const hit = await cache.match(url);
    if (hit) { onBytes(a.size); return hit.arrayBuffer(); }
    const res = await fetch(url, { credentials: 'omit' });
    if (!res.ok) throw new Error('Sprachpaket: ' + res.status);
    const buf = new Uint8Array(a.size);
    let n = 0;
    for (const rd = res.body.getReader(); ;) {
      const { done, value } = await rd.read();
      if (done) break;
      if (n + value.length > a.size) throw new Error('Sprachpaket: falsche Größe');
      buf.set(value, n);
      n += value.length;
      onBytes(value.length);
    }
    const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
    if (n !== a.size || h !== a.hash) throw new Error('Sprachpaket beschädigt');
    await cache.put(url, new Response(buf)).catch(() => {}); // Speicher voll: dann eben nur jetzt
    return buf.buffer;
  }

  function worker() {
    return (workerP ??= (async () => {
      const w = new Worker(new URL('translator-worker.js', base));
      let id = 0;
      const open = new Map();
      w.onmessage = ({ data }) => {
        const p = open.get(data.id);
        open.delete(data.id);
        if (p) data.error !== undefined ? p[1](new Error(data.error.message)) : p[0](data.result);
      };
      w.onerror = (e) => { // Rechenkern abgestürzt (z. B. zu wenig Speicher): nächstes Mal frisch starten
        for (const p of open.values()) p[1](new Error(e.message || 'Übersetzer abgebrochen'));
        open.clear(); w.terminate(); workerP = null; loaded.clear(); used = [];
      };
      const call = (name, ...args) => new Promise((ok, no) => { open.set(++id, [ok, no]); w.postMessage({ id, name, args }); });
      await call('initialize', { cacheSize: 0 });
      return call;
    })().catch((e) => { workerP = null; throw e; }));
  }

  const steps = (from, to) => from === to ? [] : from === 'en' || to === 'en' ? [[from, to]] : [[from, 'en'], ['en', to]];

  async function load(from, to, onBytes) {
    const k = from + '-' + to;
    used = [...used.filter((x) => x !== k), k];
    if (!loaded.has(k)) {
      const p = (async () => {
        const f = (await list()).get(k);
        if (!f) throw new Error('Sprache nicht verfügbar: ' + k);
        const [model, shortlist, ...vocabs] = await Promise.all(
          f.map((a) => file(a, onBytes)));
        const call = await worker();
        // Höchstens zwei Pakete im Arbeitsspeicher (iPhone)
        while (loaded.size > 2) {
          const old = used.find((x) => loaded.has(x) && x !== k && !need.has(x));
          if (!old) break;
          loaded.delete(old);
          const [a, b] = split(old);
          await call('freeTranslationModel', { from: a, to: b });
        }
        const config = f[0].name.endsWith('intgemm8.bin') ? { 'gemm-precision': 'int8shiftAll' } : {};
        await call('loadTranslationModel', { from, to }, { model, shortlist, vocabs, config });
      })();
      loaded.set(k, p);
      p.catch(() => loaded.delete(k));
    }
    return loaded.get(k);
  }
  let need = new Set();
  const split = (k) => { const i = k.startsWith('en-') ? 2 : k.lastIndexOf('-en'); return [k.slice(0, i), k.slice(i + 1)]; };

  let queue = Promise.resolve();
  const one = (job) => { const r = queue.then(job); queue = r.catch(() => {}); return r; };

  window.tcTranslate = {
    // Mögliche Ausgangs- und Zielsprachen
    languages: async () => {
      const k = [...(await list()).keys()].map(split);
      return JSON.stringify({ from: ['en', ...k.filter((p) => p[1] === 'en').map((p) => p[0])], to: ['en', ...k.filter((p) => p[0] === 'en').map((p) => p[1])] });
    },
    // Noch zu ladende Bytes (0 = schon auf dem Gerät)
    missing: async (from, to) => {
      const l = await list(), cache = await caches.open(CACHE);
      let n = 0;
      for (const [a, b] of steps(from, to)) for (const f of (l.get(a + '-' + b) || []))
        if (!(await cache.match(f.url))) n += f.size;
      return n;
    },
    translate: (from, to, text, progress) => one(async () => {
      const st = steps(from, to);
      if (!st.length) return text;
      need = new Set(st.map((s) => s.join('-')));
      const l = await list();
      const total = st.reduce((n, s) => n + (l.get(s.join('-')) || []).reduce((m, f) => m + f.size, 0), 0);
      let done = 0;
      const onBytes = (b) => { done += b; if (progress) progress(done / total); };
      for (const [a, b] of st) await load(a, b, onBytes);
      const call = await worker();
      const models = st.map(([a, b]) => ({ from: a, to: b }));
      const r = await call('translate', { models, texts: [{ text, html: false }] });
      return r[0].target.text;
    }),
  };
})();
