// Ähnliche Fragen: Embeddings der Fragen (Dateinamen) über den lokalen Ollama-Server (llm.js: localUrl) berechnen,
// in Picker/embeddings.json im Vault ablegen (synct mit „Andere Dateitypen synchronisieren“) und ähnliche Fragen finden.
// Berechnen (embed) braucht Ollama, Lesen und Vergleichen gehen überall, auch am Handy. Ob zwei ähnliche Fragen wirklich
// dasselbe fragen, entscheidet ein Sprachmodell (sameQuestion, Stufe „schnell“). Nur Logik; Oberfläche in Settings
// (sync.js) und im Editor (conflicts.js).
import { isConfig } from './srs.js';
import { localUrl, localOn, chat } from './llm.js';
import { isStreamsConfig } from './streamsdoc.js';
import { PROMPTS_PATH } from './prompts.js';

export const FILE = 'embeddings.json';
export const DEFAULT_MODEL = 'qwen3-embedding:0.6b';
const BATCH = 32;
const MODEL_KEY = 'embed-model';

const get = (k, d) => { try { return localStorage.getItem(k) || d; } catch { return d; } };
const set = (k, v, d) => { try { if (v && v !== d) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch { /* egal */ } };
export const embedModel = () => get(MODEL_KEY, DEFAULT_MODEL);
export const setEmbedModel = (v) => set(MODEL_KEY, v.trim(), DEFAULT_MODEL);

/**
 * Text, der eingebettet wird. Qwen3-Embeddings arbeiten mit einer Anweisung, e5-Modelle mit „query: “; alle Fragen
 * bekommen dieselbe, damit sie untereinander vergleichbar sind.
 */
export function promptFor(model) {
  if (/qwen3/i.test(model)) return 'Instruct: Given a question, find other questions that ask the same thing\nQuery: ';
  if (/e5/i.test(model)) return 'query: ';
  return '';
}

/**
 * Wie viele Werte pro Vektor gespeichert werden: Qwen3-Embeddings sind darauf trainiert, dass man sie kürzen kann
 * (1024 = alle beim 0.6B-Modell; die größeren werden darauf gekürzt), andere Modelle behalten alle (0). Gespeichert
 * wird als int8 (5.000 Fragen ≈ 7 MB).
 */
export const dimsFor = (model) => (/qwen3/i.test(model) ? 1024 : 0);

/** Notizen, deren Namen verglichen werden (ohne Review.md, Streams.md, Prompts.md). */
export function questionNotes(notes) {
  return notes.filter((n) => !isConfig(n.path) && !isStreamsConfig(n.path) && n.path.toLowerCase() !== PROMPTS_PATH.toLowerCase());
}

/** Ein Aufruf an Ollama (/api/embed) für mehrere Texte → [[Zahl]]. */
export async function embed(model, texts, url = localUrl()) {
  let res;
  try {
    res = await fetch(url + '/api/embed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, input: texts, keep_alive: '1m' }),
    });
  } catch (err) {
    throw new Error(`Ollama unter ${url} nicht erreichbar – läuft der Server, ist OLLAMA_ORIGINS gesetzt und der Zugriff aufs lokale Netzwerk erlaubt? (${err.message})`);
  }
  if (!res.ok) {
    const msg = await res.text().catch(() => '');
    throw new Error(res.status === 404 && /model/i.test(msg) ? `Modell „${model}“ fehlt – im Terminal: ollama pull ${model}` : `Ollama: ${res.status} ${msg.slice(0, 200)}`);
  }
  const data = await res.json();
  if (!Array.isArray(data.embeddings) || data.embeddings.length !== texts.length) throw new Error('Ollama: unerwartete Antwort');
  return data.embeddings;
}

/** Vektor ggf. auf `dims` kürzen, normieren und als int8 (base64) ablegen. */
export function pack(vec, dims = 0) {
  const v = dims ? vec.slice(0, dims) : vec;
  const norm = Math.hypot(...v) || 1;
  const q = new Int8Array(v.length);
  for (let i = 0; i < v.length; i++) q[i] = Math.max(-127, Math.min(127, Math.round((v[i] / norm) * 127)));
  let s = '';
  for (const b of new Uint8Array(q.buffer)) s += String.fromCharCode(b);
  return btoa(s);
}

export function unpack(b64) {
  const s = atob(b64);
  const q = new Int8Array(s.length);
  for (let i = 0; i < s.length; i++) q[i] = (s.charCodeAt(i) << 24) >> 24;
  return q;
}

/** Gespeicherter Stand: { model, prompt, dims, items: { Pfad: [Titel, Vektor (base64)] } } oder ein leerer. */
export function parseStore(text, model) {
  const empty = { version: 1, model, prompt: promptFor(model), dims: dimsFor(model), items: {} };
  try {
    const s = JSON.parse(text || '');
    // anderes Modell oder andere Anweisung: Vektoren sind nicht vergleichbar, neu berechnen
    return s && s.model === model && s.prompt === promptFor(model) && s.dims === dimsFor(model) && s.items ? s : empty;
  } catch {
    return empty;
  }
}

/**
 * Berechnet fehlende Vektoren (neue oder umbenannte Notizen) und entfernt die gelöschter. `save(store)` wird
 * zwischendurch aufgerufen, damit ein Abbruch nichts verliert. onProgress(fertig, gesamt).
 */
export async function updateStore(store, notes, { model, save, onProgress = () => {}, signal }) {
  const qs = questionNotes(notes);
  const keep = new Set(qs.map((n) => n.path));
  for (const p of Object.keys(store.items)) if (!keep.has(p)) delete store.items[p];
  const todo = qs.filter((n) => store.items[n.path]?.[0] !== n.title);
  const prompt = promptFor(model);
  let done = 0;
  onProgress(0, todo.length);
  for (let i = 0; i < todo.length; i += BATCH) {
    if (signal?.aborted) break;
    const batch = todo.slice(i, i + BATCH);
    const vecs = await embed(model, batch.map((n) => prompt + n.title + '?'));
    batch.forEach((n, k) => { store.items[n.path] = [n.title, pack(vecs[k], store.dims)]; });
    done += batch.length;
    onProgress(done, todo.length);
    if ((i / BATCH) % 10 === 9) await save(store);
  }
  await save(store);
  return { computed: done, total: qs.length };
}

/**
 * Ähnlichste Paare (Kosinus ≥ min), absteigend, höchstens `limit`. Rechnet in Häppchen, damit die Seite bedienbar
 * bleibt. Gibt [{ a, b (Pfade), score }] zurück.
 */
export async function similarPairs(store, { min = 0.8, limit = 200, onProgress = () => {} } = {}) {
  const paths = Object.keys(store.items);
  const vecs = paths.map((p) => unpack(store.items[p][1]));
  const scale = 127 * 127;
  const out = [];
  for (let i = 0; i < vecs.length; i++) {
    const a = vecs[i];
    for (let j = i + 1; j < vecs.length; j++) {
      const b = vecs[j];
      let dot = 0;
      for (let k = 0; k < a.length; k++) dot += a[k] * b[k];
      const score = Math.min(1, dot / scale);
      if (score >= min) out.push({ a: paths[i], b: paths[j], score });
    }
    if (i % 200 === 199) { onProgress(i + 1, vecs.length); await new Promise((r) => setTimeout(r)); }
  }
  onProgress(vecs.length, vecs.length);
  return out.sort((x, y) => y.score - x.score).slice(0, limit);
}

/* ---------- Einzelne Frage (Editor) ---------- */

const dot = (a, b) => { let d = 0; for (let k = 0; k < a.length; k++) d += a[k] * b[k]; return Math.min(1, d / (127 * 127)); }; // Rundung (int8) kann knapp über 1 liegen

/** Gespeicherte Vektoren lesen (ohne Server): Stand mit `vecs` (Map Pfad → Vektor) oder null, wenn es (für dieses Modell) keine gibt. */
export async function loadStore(core) {
  const store = parseStore(await core.readAppFile(FILE).catch(() => null), embedModel());
  if (!Object.keys(store.items).length) return null;
  store.vecs = new Map(Object.entries(store.items).map(([p, [, b64]]) => [p, unpack(b64)]));
  return store;
}

/* ---------- Verwandte Fragen (gespeicherte untereinander, ohne Server) ---------- */

// Für gespeicherte Fragen liegen die Vektoren schon im Vault: der Vergleich ist reines Rechnen im Browser – ohne
// Ollama, auch am Handy. Ergebnis gecacht, bis neu berechnet wird (resetVectors).
const RELATED_KEY = 'related-min';
export const RELATED_MINS = [0.9, 0.85, 0.8, 0.75, 0.7];
export const relatedMin = () => { const v = parseFloat(get(RELATED_KEY, '0.8')); return RELATED_MINS.includes(v) ? v : 0.8; };
export const setRelatedMin = (v) => { set(RELATED_KEY, String(v), '0.8'); relatedCache.clear(); };

let shared = null;        // Promise des gespeicherten Stands (oder null)
let sharedAt = 0;
const relatedCache = new Map(); // Pfad → [{ path, score }]

/** Gespeicherte Vektoren (gecacht; fehlen sie, wird nach 30 s wieder gesucht). */
export function vectors(core) {
  if (!shared || (sharedAt && Date.now() - sharedAt > 30000)) {
    sharedAt = 0;
    shared = loadStore(core).catch(() => null).then((st) => { if (!st) sharedAt = Date.now(); return st; });
  }
  return shared;
}

/** Wird gerade berechnet oder geprüft (Settings oder autoUpdate)? Beide schreiben dieselbe Datei. */
export const work = { busy: false };

const AUTO_KEY = 'embed-auto-at';           // localStorage: wann zuletzt still nachberechnet wurde
const AUTO_EVERY = 60 * 60 * 1000;          // höchstens stündlich: jedes Mal überträgt Obsidian Sync die ganze Datei

/**
 * Vektoren neuer und umbenannter Fragen still nachberechnen (am Computer, beim Start und beim Zurückkehren). Nur mit
 * eingeschaltetem lokalem Server und wenn schon einmal in den Settings berechnet wurde. Ergebnis: null (nichts zu tun)
 * oder { missing: so viele fehlten, error: Text oder null (z. B. Ollama läuft nicht) }.
 */
export async function autoUpdate(core) {
  if (work.busy || !localOn() || !core.vault || core.needsPermission || core.syncing || !core.notes.size) return null;
  if (Date.now() - Number(get(AUTO_KEY, '0')) < AUTO_EVERY) return null;
  work.busy = true;
  let missing = 0;
  try {
    const model = embedModel();
    const store = parseStore(await core.readAppFile(FILE), model);
    if (!Object.keys(store.items).length) return null;
    missing = questionNotes(core.list()).filter((n) => store.items[n.path]?.[0] !== n.title).length;
    if (!missing) return null; // alles da: nichts schreiben
    await updateStore(store, core.list(), { model, save: (st) => core.writeAppFile(FILE, JSON.stringify(st)) });
    set(AUTO_KEY, String(Date.now()));
    resetVectors();
    return { missing, error: null };
  } catch (err) {
    return missing ? { missing, error: err.message } : null;
  } finally {
    work.busy = false;
  }
}

/** Nach dem Berechnen: neu laden. */
export function resetVectors() { shared = null; sharedAt = 0; relatedCache.clear(); }

/** Verwandte Fragen zu einer gespeicherten Notiz: bis zu `k` ähnlichste ab relatedMin(), ohne sie selbst. */
export async function relatedTo(core, path, { k = 5 } = {}) {
  if (relatedCache.has(path)) return relatedCache.get(path);
  const st = await vectors(core);
  if (!st) return []; // nicht merken: die Datei kann noch per Sync ankommen
  const vec = st.vecs.get(path);
  const out = vec ? nearest(st, vec, { min: relatedMin(), k, skip: (p) => p === path || !core.get(p) }) : [];
  relatedCache.set(path, out);
  return out;
}

const vecCache = new Map(); // Modell \0 Titel → Vektor

/** Vektor einer (neuen) Frage über den lokalen Server, gecacht. */
export async function embedTitle(store, title) {
  const key = store.model + '\0' + title;
  if (!vecCache.has(key)) {
    const [v] = await embed(store.model, [promptFor(store.model) + title + '?']);
    vecCache.set(key, unpack(pack(v, store.dims)));
  }
  return vecCache.get(key);
}

/** Ähnlichste gespeicherte Fragen zu `vec`: [{ path, score }] (≥ min, höchstens k, ohne skip(path)). */
export function nearest(store, vec, { min = 0.75, k = 3, skip = () => false } = {}) {
  const out = [];
  for (const [path, v] of store.vecs) {
    if (skip(path)) continue;
    const score = dot(vec, v);
    if (score >= min) out.push({ path, score });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, k);
}

/* ---------- Fragen vergleichen (Sprachmodell) ---------- */

const SAME_SYSTEM = 'Du erkennst doppelte Fragen in persönlichen Notizen (Lernnotizen oder Tagebuch). Antworte nur mit JA oder NEIN.';
// Version der Entscheidungsregel: gespeicherte Entscheidungen einer älteren (strengeren) Regel zählen nicht mehr
const JUDGE_VERSION = 'v2';
const judged = new Map(); // „v2\0a\0b“ (sortiert, klein) → true/false

const pairKey = (a, b) => [JUDGE_VERSION, ...[a.toLowerCase(), b.toLowerCase()].sort()].join('\0');

/** Gespeicherte Entscheidungen übernehmen ({ Schlüssel: true/false }, z. B. aus embeddings.json); nur aktuelle Regel. */
export function seedJudged(obj) {
  for (const [k, v] of Object.entries(obj || {})) if (k.startsWith(JUDGE_VERSION + '\0') && !judged.has(k)) judged.set(k, !!v);
}

/** Alle Entscheidungen zum Speichern. */
export const judgedJSON = () => Object.fromEntries(judged);

/** Schon entschieden? true/false oder undefined. */
export const judgedSame = (a, b) => judged.get(pairKey(a, b));

/** Zum Vergleichen: klein, ohne Satzzeichen und doppelte Leerzeichen. */
const norm = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Ähnlichkeit zweier Texte über die Zeichen (1 = gleich), nach Levenshtein. */
export function textSimilarity(a, b) {
  a = norm(a); b = norm(b);
  if (a === b) return 1;
  const m = a.length, n = b.length;
  if (!m || !n) return 0;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[n] / Math.max(m, n);
}

/** Antwort des Modells → true (JA) / false (NEIN); ein evtl. <think>-Block und Text davor werden übersprungen. */
export function parseVerdict(text) {
  const t = String(text || '').replace(/<think>[\s\S]*?(<\/think>|$)/gi, ' ');
  const yes = t.search(/\b(ja|yes)\b/i);
  const no = t.search(/\b(nein|no)\b/i);
  return yes >= 0 && (no < 0 || yes < no);
}

/**
 * Fragen beide nach demselben? Fast gleich geschrieben (Tippfehler, Satzzeichen; ≥ 85 % gleiche Zeichen) gilt ohne
 * Rückfrage als gleich; sonst entscheidet das Sprachmodell (Stufe „schnell“). Gecacht. Andere Wortwahl,
 * Umformulierung und Tippfehler zählen als gleich, ein anderer Aspekt, eine andere Person o. Ä. nicht.
 * Wirft, wenn keine KI eingerichtet ist.
 */
export async function sameQuestion(a, b, { signal } = {}) {
  const key = pairKey(a, b);
  if (judged.has(key)) return judged.get(key);
  if (textSimilarity(a, b) >= 0.85) { judged.set(key, true); return true; }
  const text = await chat({
    system: SAME_SYSTEM, purpose: 'judge', maxTokens: 16, temperature: 0, context: 512, timeout: 60000, signal,
    user: `Frage 1: ${a}?\nFrage 2: ${b}?\n\n` +
      'Ist das im Kern dieselbe Frage? JA auch bei Tippfehlern, anderer Wortwahl, Umstellung oder leichter Umformulierung. ' +
      'NEIN nur, wenn nach etwas anderem gefragt wird (z. B. anderer Aspekt, andere Person, anderes Detail). ' +
      'Antworte mit JA oder NEIN.',
  });
  const same = parseVerdict(text);
  judged.set(key, same);
  return same;
}
