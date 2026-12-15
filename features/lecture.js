// Live-Transkript der Vorlesung im VL-Editor (Study), nur am Computer mit WebGPU. In der Kopfzeile ein kleiner Knopf
// (○ starten · 🌞 läuft, Klick pausiert · ⏸ pausiert, Klick setzt fort; Rechtsklick: beenden) und ▤, das das
// Transkript als Teil des Editors rechts aufklappt. Dort steht der Text, wie er kommt (Fließtext, ab und zu eine
// Uhrzeit); markieren und kopieren wie überall. Rechtsklick auf markierten Text: „✦ Stichpunkte (KI)“ – nah am
// Wortlaut, nur lesbar gemacht. Das Transkript landet als Datei in Transkripte/; das Panel zeigt alle Aufnahmen der VL.
// Spracherkennung: Cohere Transcribe 2.0 (großes Modell, ONNX q4) mit Earshots Engine (vendor/earshot, Apache-2.0)
// im Browser; das Modell wird einmal geladen und im Browser gespeichert, danach offline.
import { h, popMenu, closeMenu } from './dom.js';
import { chat } from './llm.js';
import { renderMarkdown } from './markdown.js';
import { dayToGerman, dayToIso, today } from './srs.js';
import { setTaskbarItem } from './finder.js';
import { audioSupported, createAudio, chunksFor, chunkBlob, decideAudio, dropAudioFor, cleanupAudio, listAudio, KEEP_DAYS, mb } from './lectureaudio.js';

const MODEL_DIR = 'https://huggingface.co/rjwittams/cohere-transcribe-2-onnx-q4/resolve/main/';
const MODEL_NAME = 'Cohere Transcribe 2.0';
const ENGINE = new URL('../vendor/earshot/', import.meta.url).href;
const DIR = 'Transkripte';
const PAR_EVERY = 15 * 1000; // neue Zeile mit Uhrzeit (auf die Sekunde) spätestens nach 15 s – Sprung zu einer Frage trifft genauer
const SAVE_DELAY = 5000;

/** Gibt es die Funktion hier? (Computer mit Maus und WebGPU) */
export const lectureSupported = () => matchMedia('(hover: hover) and (pointer: fine)').matches && 'gpu' in navigator;

let ui = null;
let speech = null; // geladenes Modell (Earshot Speech)
let loading = null; // Promise, solange es lädt
let loadPct = null; // 0..1 beim Laden

/**
 * Laufende Aufnahme (auch pausiert), unabhängig davon, ob der Editor offen ist:
 * { vl: { deck, day, label }, path, marker, live, paused, liveStart, liveDone, elapsed, runFrom, items, tentative,
 *   level, saveTimer, saving }
 * items: { kind: 'seg', text, at, par } | { kind: 'ai', after (Index eines seg), text, busy, error }
 */
let rec = null;
let lastRec = null; // zuletzt beendete Aufnahme: bleibt im Panel sichtbar (markieren, kopieren, KI)
let archive = null; // aus der Datei geladenes Transkript (Sprung zu einer früheren Stelle), nur zum Lesen
let saved = null; // Transkript-Datei der VL im Editor (frühere Aufnahmen), solange hier nichts läuft
const sameVl = (r) => r && view && r.vl.label === view.vl.label;
const shown = () => archive || rec || (sameVl(lastRec) ? lastRec : null) || (sameVl(saved) ? saved : null);
let view = null; // angehängter Editor: { vl, btn, toggle, panel, body, status, level, live, open }
let panelOpen = false;
let tick = 0;

/* ---------- Zeit ---------- */

const two = (n) => String(n).padStart(2, '0');
const clock = (ms) => { const d = new Date(ms); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
const clockSec = (ms) => `${clock(ms)}:${two(new Date(ms).getSeconds())}`;

/* ---------- Modell ---------- */

async function ensureSpeech() {
  if (speech) return speech;
  loading ??= (async () => {
    const { modelDownload } = await import(ENGINE + 'modelstore.js');
    const missing = await modelDownload(MODEL_DIR).catch(() => -1);
    if (missing > 0 && !confirm(`Sprachmodell „${MODEL_NAME}“ laden? Etwa ${(missing / 1e9).toFixed(1).replace('.', ',')} GB, ` +
      'nur einmal – danach bleibt es im Browser gespeichert und läuft offline auf diesem Computer (WebGPU).')) {
      throw Object.assign(new Error('abgebrochen'), { cancelled: true });
    }
    loadPct = 0;
    paint();
    const { openModels, Speech } = await import(ENGINE + 'engine.js');
    const models = await openModels();
    speech = await Speech.load(models, {
      base: ENGINE, dir: MODEL_DIR,
      onProgress: (got, total) => { loadPct = total ? got / total : null; paint(); },
    });
    if (speech.info.device !== 'webgpu') ui.toast('Kein WebGPU – das Modell läuft auf der CPU und ist für live wohl zu langsam.', 6000);
    return speech;
  })().finally(() => { loading = null; loadPct = null; paint(); });
  return loading;
}

/* ---------- Aufnahme ---------- */

const pathFor = (vl) => `${DIR}/${safeName(`${vl.deck} ${dayToGerman(vl.day)}`)}.md`;
const safeName = (s) => s.replace(/[\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim();

function fileHeader(vl) {
  return `---\nvl: ${JSON.stringify(vl.deck)}\ndatum: ${dayToIso(vl.day)}\n---\n\n# Transkript ${vl.label}\n`;
}

async function start(vl) {
  if (rec || loading) return;
  try {
    await ensureSpeech();
  } catch (err) {
    if (!err.cancelled) ui.toast('Modell konnte nicht geladen werden: ' + err.message, 6000);
    return;
  }
  const now = Date.now();
  rec = {
    vl, path: pathFor(vl), marker: `## Aufnahme ${clock(now)}`,
    live: null, paused: false, liveStart: 0, liveDone: 0, elapsed: 0, runFrom: 0, items: [], tentative: '', level: 0,
    saveTimer: 0, saving: null, started: now,
  };
  // gibt es schon ein Transkript dieser VL (z. B. erste Hälfte), kommt diese Aufnahme als neuer Abschnitt dazu
  // frühere Aufnahmen stehen (nur zum Lesen) davor im Panel
  if (ui.core.notes.has(rec.path)) {
    const text = await ui.core.read(rec.path).catch(() => '');
    if (text.includes(rec.marker + '\n')) rec.marker += `:${two(new Date(now).getSeconds())}`;
    rec.items = parseTranscript(text, vl)?.items || [];
  }
  // Audio (Opus) im Browser mitschneiden; nach dem Beenden wird gefragt, ob es bleibt
  rec.audio = audioSupported() ? await createAudio({ label: vl.label, path: rec.path, started: now }).catch(() => null) : null;
  if (!(await run())) {
    if (rec.audio) decideAudio(rec.audio.id, 'drop');
    rec = null;
    paint();
    return;
  }
  lastRec = null;
  saved = null;
  stopPlayer();
  rec.chipName = h('button', { type: 'button', class: 'taskbar-name', onclick: () => (rec?.paused ? resume() : pause()) });
  rec.chip = h('div', { class: 'taskbar-chip tx-chip' }, rec.chipName,
    h('button', { type: 'button', class: 'taskbar-x', title: 'Aufnahme beenden', 'aria-label': 'Aufnahme beenden',
      onclick: (e) => stop({ anchor: e.currentTarget.getBoundingClientRect() }) }, '■'));
  setTaskbarItem('lecture', rec.chip);
  tick = setInterval(paint, 1000);
  addEventListener('beforeunload', warnUnload);
  ui.toast('Transkription läuft – ▤ zeigt den Text', 3000);
  if (view) view.body.classList.toggle('has-audio', !!rec.audio);
  paint();
}

/** Startet das Mikrofon (neu); false, wenn das nicht geht. */
async function run() {
  const { LiveSession } = await import(ENGINE + 'live.js');
  const live = new LiveSession(speech, {
    language: 'de',
    onUpdate: (u) => { if (rec?.live === live) take(u); },
    onLevel: (l) => { if (rec?.live === live) { rec.level = Math.min(1, l * 8); paintLevel(); } },
  });
  try {
    await live.start({ onEnded: () => { if (rec?.live === live) pause(); } });
  } catch (err) {
    ui.toast(err.name === 'NotAllowedError' ? 'Kein Zugriff aufs Mikrofon (im Browser erlauben)' : 'Mikrofon: ' + err.message, 6000);
    return false;
  }
  // Earshot hebt sonst das ganze Rohaudio im Speicher auf (~350 MB je 90 Min.); gebraucht wird es hier nicht
  live.recording = Object.assign([], { push: () => 0 });
  rec.audio?.record(live.stream);
  rec.live = live;
  rec.liveStart = Date.now();
  rec.liveDone = 0;
  rec.paused = false;
  rec.runFrom = Date.now();
  return true;
}

/** Neue fertige Sätze übernehmen, vorläufigen Text merken. */
function take(u) {
  const fresh = u.finals.slice(rec.liveDone);
  rec.liveDone = u.finals.length;
  for (const s of fresh) {
    const text = s.text.trim();
    if (!text) continue;
    const at = rec.liveStart + s.start * 1000;
    const prev = [...rec.items].reverse().find((x) => x.kind === 'seg');
    const par = !prev ? 0 : prev.old || at - rec.items.find((x) => x.kind === 'seg' && x.par === prev.par).at >= PAR_EVERY ? prev.par + 1 : prev.par;
    const seg = { kind: 'seg', text, at, par };
    if (prev?.old) seg.sec = rec.marker.replace(/^#+\s*/, '');
    rec.items.push(seg);
    if (shown() === rec) appendSeg(rec.items.length - 1);
  }
  rec.tentative = u.tentative?.trim() || '';
  paintTentative();
  if (fresh.length) scheduleSave();
}

/**
 * Mikrofon aus und den offenen Satz noch fertig erkennen (kann einige Sekunden dauern).
 * rec.stopping hält das Versprechen, damit „Fortsetzen“ in der Zeit wartet – sonst würde das Ende der alten
 * Sitzung die neue gleich wieder abhängen (Sonne dreht sich, aber es kommt kein Text mehr).
 */
function stopLive() {
  const r = rec;
  const live = r?.live;
  if (!live) return r?.stopping || Promise.resolve();
  r.live = null; // ab jetzt nimmt nur noch der Abschluss unten Sätze dieser Sitzung an
  r.elapsed += Date.now() - r.runFrom;
  r.runFrom = 0;
  r.level = 0;
  const done = (async () => {
    await r.audio?.pause().catch(() => {}); // laufendes Audio-Stück schreiben, bevor das Mikrofon aus ist
    const res = await live.stop().catch(() => null);
    if (res && rec === r) take({ finals: res.finals, tentative: '' });
    if (rec === r) r.tentative = '';
  })();
  r.stopping = done.finally(() => { if (r.stopping === stopping) r.stopping = null; });
  const stopping = r.stopping;
  return stopping;
}

async function pause() {
  if (!rec || rec.paused) return;
  rec.paused = true;
  paint();
  await stopLive();
  paintTentative();
  paintLevel();
  await save();
  paint();
}

async function resume() {
  if (!rec || !rec.paused || rec.resuming) return;
  rec.resuming = true;
  try {
    if (rec.stopping) {
      setLabel(rec.chipName, `◌ ${rec.vl.deck}`);
      await rec.stopping; // letzter Satz vor der Pause wird noch erkannt
    }
    if (rec && rec.paused) await run();
  } finally {
    if (rec) rec.resuming = false;
  }
  paint();
}

async function stop({ quiet = false, anchor = null } = {}) {
  if (!rec) return;
  await stopLive();
  await save();
  const audio = rec.audio;
  const bytes = audio ? await audio.finish().catch(() => 0) : 0;
  if (audio && !bytes) decideAudio(audio.id, 'drop');
  const path = rec.path;
  const had = rec.items.some((x) => x.kind === 'seg');
  lastRec = had ? rec : null;
  rec = null;
  clearInterval(tick);
  removeEventListener('beforeunload', warnUnload);
  setTaskbarItem('lecture', null);
  paint();
  if (view?.tent) view.tent.textContent = '';
  if (!quiet) ui.toast(had ? `Transkript gespeichert: ${path}` : 'Aufnahme beendet (nichts erkannt)', 4000);
  if (!quiet && bytes) askKeep(anchor, audio.id, bytes);
}

/** Nach dem Beenden, dort wo beendet wurde: Audio behalten? Ohne Antwort wird es nach KEEP_DAYS Tagen gelöscht. */
function askKeep(anchor, id, bytes) {
  const rect = anchor || view?.btn.getBoundingClientRect() || { left: window.innerWidth / 2 - 150, top: 80, bottom: 80 };
  const until = new Date(Date.now() + KEEP_DAYS * 864e5).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
  const btn = (label, decision, cls = '') => h('button', { type: 'button', class: 'qmenu-item' + cls, onclick: async () => {
    closeMenu();
    await decideAudio(id, decision).catch(() => {});
    ui.toast(decision === 'keep' ? 'Audio behalten' : 'Audio gelöscht');
    if (decision === 'drop') { stopPlayer(); refreshAudio(); }
  } }, label);
  popMenu(rect, (box) => box.replaceChildren(
    h('div', { class: 'qmenu-note tx-keep-q' }, `Audio dieser Aufnahme behalten? (${mb(bytes)})`),
    h('div', { class: 'qmenu-note' }, `Ohne Antwort bleibt es zum Anhören bis ${until} und wird dann gelöscht.`),
    h('div', { class: 'qmenu-row' }, btn('🔇 Löschen', 'drop'), btn('🔊 Behalten', 'keep', ' accent'))), 'editor-menu');
}

function warnUnload(e) { if (rec) e.preventDefault(); }

/* ---------- Datei ---------- */

/** Markdown dieses Abschnitts: Zeilen mit Uhrzeit, KI-Stichpunkte als Callout dahinter. */
function sectionText(rec) {
  const out = [rec.marker, ''];
  let par = -1;
  let line = '';
  const flush = () => { if (line) out.push(line, ''); line = ''; };
  rec.items.forEach((x) => {
    if (x.kind !== 'seg' || x.old) return;
    if (x.par !== par) { flush(); par = x.par; line = `**${clockSec(x.at)}** ${x.text}`; } else line += ' ' + x.text;
    // KI-Blöcke nach dem letzten Satz ihres Absatzes
    const next = rec.items.slice(rec.items.indexOf(x) + 1).find((y) => y.kind === 'seg');
    if (next && next.par === x.par) return;
    const parIdx = new Set(rec.items.map((y, i) => (y.kind === 'seg' && y.par === x.par ? i : -1)));
    for (const ai of rec.items) {
      if (ai.kind !== 'ai' || !ai.text || ai.busy || !parIdx.has(ai.after)) continue;
      flush();
      out.push(aiBlock(ai.text));
    }
  });
  flush();
  return out.join('\n').trimEnd() + '\n';
}

const aiBlock = (text) => ['> [!note] Stichpunkte (KI)', ...text.trim().split('\n').map((l) => '> ' + l), ''].join('\n');

/** KI-Stichpunkte zu einer früheren Aufnahme: in der Datei hinter deren Absatz einfügen. */
async function saveOldAI(r, item) {
  const head = r.items.find((x) => x.kind === 'seg' && x.par === r.items[item.after].par)?.head;
  const path = pathFor(r.vl);
  if (!head || !(await ui.core.exists(path))) { ui.toast('Stichpunkte nicht gespeichert (Absatz nicht in der Datei)', 4000); return; }
  const block = aiBlock(item.text);
  try {
    await ui.core.update(path, (cur) => {
      const lines = cur.split('\n');
      let i = lines.findIndex((l) => l.startsWith(head + ' '));
      if (i < 0) throw new Error('Absatz nicht gefunden');
      let end = i + 1; // hinter schon vorhandene Stichpunkte dieses Absatzes
      for (let k = i + 1; k < lines.length && (lines[k] === '' || lines[k].startsWith('>')); k++) if (lines[k]) end = k + 1;
      lines.splice(end, 0, '', ...block.trimEnd().split('\n'));
      return lines.join('\n');
    });
    item.old = true;
    item.block = block.trimEnd();
  } catch (err) {
    ui.toast('Stichpunkte nicht gespeichert: ' + err.message, 4000);
  }
}

/** Gespeicherte KI-Stichpunkte einer früheren Aufnahme aus der Datei nehmen. */
async function dropOldAI(r, item) {
  const path = pathFor(r.vl);
  if (!item.block || !(await ui.core.exists(path))) return;
  await ui.core.update(path, (cur) => {
    const i = cur.indexOf(item.block);
    return i < 0 ? cur : (cur.slice(0, i).trimEnd() + '\n\n' + cur.slice(i + item.block.length).replace(/^\n+/, '')).replace(/\n{3,}/g, '\n\n');
  }).catch((err) => ui.toast('Nicht entfernt: ' + err.message, 4000));
}

function scheduleSave() {
  if (!rec || rec.saveTimer) return;
  rec.saveTimer = setTimeout(() => { if (rec) { rec.saveTimer = 0; save(); } }, SAVE_DELAY);
}

async function save(r = shown()) {
  if (!r || r.readonly) return;
  clearTimeout(r.saveTimer);
  r.saveTimer = 0;
  if (!r.items.some((x) => x.kind === 'seg' && !x.old)) return;
  await r.saving; // nacheinander
  r.saving = (async () => {
    const section = sectionText(r);
    try {
      if (!(await ui.core.exists(r.path))) {
        await ui.core.create(r.path, fileHeader(r.vl) + '\n' + section);
        return;
      }
      // eigener Abschnitt steht am Ende; alles davor (frühere Aufnahmen, eigene Änderungen) bleibt
      await ui.core.update(r.path, (cur) => {
        const i = cur.indexOf(r.marker + '\n');
        return (i >= 0 ? cur.slice(0, i) : cur.trimEnd() + '\n\n') + section;
      });
    } catch (err) {
      ui.toast('Transkript nicht gespeichert: ' + err.message, 5000);
    }
  })();
  await r.saving;
}

/* ---------- KI-Stichpunkte ---------- */

const SYSTEM = `Du bekommst einen Ausschnitt aus dem automatischen Live-Transkript einer Vorlesung (gesprochene Sprache des Dozenten).
Mach daraus gut lesbare Stichpunkte – so nah wie möglich am Original:
- Übernimm die Formulierungen, Begriffe und Beispiele des Dozenten wörtlich, wo es nur geht.
- Entferne nur, was gesprochene Sprache unlesbar macht: Füllwörter (äh, ähm, also, ne, sozusagen, quasi …), Versprecher, abgebrochene Satzanfänge, Wiederholungen, Ansprache ans Publikum ohne Inhalt.
- Nichts zusammenfassen, nichts abstrahieren oder verallgemeinern, nichts Inhaltliches weglassen, nichts ergänzen oder erklären.
- Offensichtliche Erkennungsfehler nur korrigieren, wenn sie aus dem Zusammenhang eindeutig sind.
- Reihenfolge beibehalten. Zusammengehöriges darf eingerückt werden.
Antworte nur mit Markdown-Stichpunkten („- “), ohne Einleitung oder Schluss.`;

async function bulletize(text, after) {
  const r = shown();
  const item = { kind: 'ai', after, text: '', busy: true, error: '' };
  r.items.push(item);
  renderAll();
  try {
    await chat({
      system: SYSTEM, user: `Vorlesung: ${r.vl.label}\n\nTranskript-Ausschnitt:\n${text}`,
      tier: 'fast', maxTokens: Math.min(4000, 300 + Math.ceil(text.length / 2)), temperature: 0.1,
      onDelta: (_d, all) => { item.text = all; paintAI(item); },
    }).then((out) => { item.text = out; });
  } catch (err) {
    item.error = err.message || String(err);
  }
  item.busy = false;
  paintAI(item);
  if (!item.text) return;
  if (r.items[after]?.old) await saveOldAI(r, item);
  else save(r);
}

/* ---------- Anzeige ---------- */

/** Für den VL-Editor: Knöpfe für die Kopfzeile und das Panel (beides null, wo es die Funktion nicht gibt). */
export function attachLecture(_ui, vl) {
  ui = _ui;
  if (!lectureSupported()) return { controls: [], panel: null };
  const day = vl.day ?? today();
  vl = { deck: vl.deck, day, label: `${vl.deck} ${dayToGerman(day)}` };
  const btn = h('button', { type: 'button', class: 'tx-btn', onclick: () => press(vl),
    oncontextmenu: (e) => { e.preventDefault(); recMenu(e.currentTarget.getBoundingClientRect()); } });
  const toggle = h('button', { type: 'button', class: 'tx-toggle', 'aria-label': 'Transkript ein-/ausklappen', title: 'Transkript ein-/ausklappen',
    onclick: () => { panelOpen = !panelOpen; paint(); if (panelOpen) follow(true); } }, '▤');
  const body = h('div', { class: 'tx-body', 'aria-live': 'off' });
  const status = h('span', { class: 'tx-status' });
  const level = h('span', { class: 'tx-level', 'aria-hidden': 'true' }, h('span'));
  const live = h('button', { type: 'button', class: 'tx-live', hidden: true, onclick: () => follow(true) }, '↓ Live');
  const playBtn = h('button', { type: 'button', class: 'tx-pbtn', 'aria-label': 'Abspielen/Pause', onclick: () => {
    if (!player) return;
    if (player.audio.paused) player.audio.play().catch(() => {}); else player.audio.pause();
  } });
  const playTime = h('span', { class: 'tx-ptime' });
  const rateBtn = h('button', { type: 'button', class: 'tx-pbtn tx-rate', title: 'Geschwindigkeit', onclick: () => {
    rate = RATES[(RATES.indexOf(rate) + 1) % RATES.length];
    if (player) player.audio.playbackRate = rate;
    paintPlayer();
  } });
  const playerEl = h('div', { class: 'tx-player', hidden: true }, playBtn, playTime, rateBtn,
    h('button', { type: 'button', class: 'tx-pbtn', title: 'Wiedergabe beenden', 'aria-label': 'Wiedergabe beenden', onclick: () => stopPlayer() }, '×'));
  const panel = h('aside', { class: 'tx-panel', 'aria-label': 'Transkript' },
    h('div', { class: 'tx-head' }, h('span', { class: 'tx-label' }, 'Transkript'), level, status,
      h('button', { type: 'button', class: 'link tx-back', hidden: true, title: 'Gespeichertes Transkript schließen',
        onclick: () => { archive = null; paint(); } }, rec ? '↓ Zurück zu live' : '× Schließen'),
      h('button', { type: 'button', class: 'link tx-stop', title: 'Aufnahme beenden (Transkript wird gespeichert)', onclick: (e) => stop({ anchor: e.currentTarget.getBoundingClientRect() }) }, '■ Beenden')),
    body, live, playerEl);
  view = { vl, btn, toggle, panel, body, status, level, live, following: true, selecting: false, playerEl, playBtn, playTime, rateBtn };
  body.addEventListener('scroll', () => {
    if (!view || view.body !== body) return;
    view.following = body.scrollTop + body.clientHeight >= body.scrollHeight - 24;
    live.hidden = view.following || !rec;
  }, { passive: true });
  body.addEventListener('pointerdown', () => { view.selecting = true; });
  document.addEventListener('pointerup', onPointerUp);
  body.addEventListener('contextmenu', onPanelMenu);
  body.addEventListener('click', onBodyClick);
  body.addEventListener('dblclick', () => clearTimeout(view?.clickTimer));
  renderAll();
  paint();
  loadSaved(vl);
  // übereinander, ganz rechts in der Kopfzeile (über dem Panel): oben Aufnahme, unten Transkript ein/aus
  return { controls: [h('div', { class: 'tx-stack' }, btn, toggle)], panel };
}

/** Transkript-Datei der VL im Editor laden (frühere Aufnahmen), wenn hier gerade nichts läuft oder beendet wurde. */
async function loadSaved(vl) {
  const path = pathFor(vl);
  if (!ui.core.notes.has(path) || (rec && rec.vl.label === vl.label) || (lastRec && lastRec.vl.label === vl.label)) return;
  const parsed = parseTranscript(await ui.core.read(path).catch(() => ''), vl);
  if (!view || view.vl.label !== vl.label || (rec && rec.vl.label === vl.label)) return;
  saved = parsed;
  paint();
}

/** Editor geht zu: Anzeige lösen (die Aufnahme läuft weiter, 🌞 in der Taskleiste). */
export function detachLecture() {
  stopPlayer();
  document.removeEventListener('pointerup', onPointerUp);
  document.body.classList.remove('tx-open');
  view = null;
  paint();
}

function onPointerUp() {
  if (!view) return;
  view.selecting = false;
  if (view.following) follow(false);
}

function press(vl) {
  if (loading) return;
  if (!rec) start(vl);
  else if (rec.paused) resume();
  else pause();
}

function recMenu(rect) {
  const item = (label, run, title) => h('button', { type: 'button', class: 'qmenu-item', role: 'menuitem', title,
    onclick: () => { closeMenu(); run(); } }, label);
  const menu = popMenu(rect, (box) => box.replaceChildren(...[
    rec ? item(rec.paused ? '● Fortsetzen' : '⏸ Pausieren', () => (rec.paused ? resume() : pause())) : null,
    rec ? item('■ Aufnahme beenden', () => stop({ anchor: rect }), 'Transkript wird gespeichert; danach die Frage, ob das Audio bleibt') : null,
    rec ? h('div', { class: 'qmenu-note' }, `Datei: ${rec.path}`) : null,
    !rec ? item('● Aufnahme starten', () => press(view.vl)) : null,
    h('div', { class: 'qmenu-sep' }),
    hasTranscript() ? item('🗑 Transkript dieser VL löschen', deleteTranscript, 'Datei in den Papierkorb (.trash); danach startet ○ neu') : null,
    item('Sprachmodell vom Computer löschen', forgetModel, 'Wird beim nächsten Start neu geladen'),
  ].filter(Boolean)), 'editor-menu');
  // Audio dieser VL (nachträglich behalten oder löschen)
  const vl = view?.vl;
  if (!vl) return;
  listAudio().then((all) => {
    const mine = all.filter((m) => m.label === vl.label && m.id !== rec?.audio?.id && m.bytes);
    if (!mine.length || !menu.isConnected) return;
    const bytes = mine.reduce((n, m) => n + m.bytes, 0);
    const open = mine.filter((m) => m.decision !== 'keep');
    const until = open.length ? new Date(Math.min(...open.map((m) => m.started)) + KEEP_DAYS * 864e5).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' }) : '';
    menu.insertBefore(h('div', { class: 'qmenu-note' }, `Audio dieser VL: ${mb(bytes)}` + (open.length ? ` · ohne „Behalten“ gelöscht am ${until}` : ' · behalten')), menu.querySelector('.qmenu-sep'));
    if (open.length) menu.insertBefore(item('🔊 Audio behalten', async () => { for (const m of open) await decideAudio(m.id, 'keep'); ui.toast('Audio behalten'); }), menu.querySelector('.qmenu-sep'));
    menu.insertBefore(item('🔇 Audio dieser VL löschen', async () => {
      if (!confirm(`Audio der VL „${vl.label}“ löschen (${mb(bytes)})? Das Transkript bleibt.`)) return;
      for (const m of mine) await decideAudio(m.id, 'drop');
      stopPlayer();
      refreshAudio();
      ui.toast('Audio gelöscht');
    }), menu.querySelector('.qmenu-sep'));
  });
}

/** Transkript der VL im Editor in den Papierkorb (eine laufende Aufnahme dieser VL wird vorher beendet). */
async function deleteTranscript() {
  if (!view) return;
  const vl = view.vl;
  const path = pathFor(vl);
  const running = rec && rec.vl.label === vl.label;
  if (!confirm(`Transkript „${vl.label}“ löschen?${running ? ' Die laufende Aufnahme wird beendet.' : ''}\n\n` +
    `Die Datei ${path} (alle Aufnahmen dieser VL) kommt in den Papierkorb (.trash); das Audio dazu wird gelöscht.`)) return;
  if (running) await stop({ quiet: true });
  try {
    if (await ui.core.exists(path)) await ui.core.trash(path);
  } catch (err) {
    ui.toast('Löschen fehlgeschlagen: ' + err.message, 5000);
    return;
  }
  await dropAudioFor(vl.label).catch(() => {});
  stopPlayer();
  if (lastRec?.vl.label === vl.label) lastRec = null;
  if (archive?.vl.label === vl.label) archive = null;
  if (saved?.vl.label === vl.label) saved = null;
  paint();
  ui.toast('Transkript in den Papierkorb verschoben – ○ startet eine neue Aufnahme', 4000);
}

async function forgetModel() {
  if (rec) { ui.toast('Erst die Aufnahme beenden'); return; }
  if (!confirm(`Gespeichertes Sprachmodell „${MODEL_NAME}“ vom Computer löschen? Beim nächsten Start wird es neu geladen.`)) return;
  const { deleteStoredModel } = await import(ENGINE + 'modelstore.js');
  await deleteStoredModel(MODEL_DIR).catch(() => {});
  ui.toast('Sprachmodell gelöscht (wirksam nach dem Neuladen der Seite)', 4000);
}

/** Rechtsklick im Panel: mit markiertem Text Kopieren und KI-Stichpunkte, sonst das Menü des Browsers. */
function onPanelMenu(e) {
  const sel = getSelection();
  const text = sel && !sel.isCollapsed && view.body.contains(sel.anchorNode) ? sel.toString().trim() : '';
  if (!text || !shown()) return;
  const range = sel.getRangeAt(0);
  const segs = [...view.body.querySelectorAll('.tx-seg')].filter((el) => range.intersectsNode(el)).map((el) => +el.dataset.i);
  if (!segs.length) return;
  e.preventDefault();
  const item = (label, run, title) => h('button', { type: 'button', class: 'qmenu-item', role: 'menuitem', title,
    onmousedown: (ev) => ev.preventDefault(), onclick: () => { closeMenu(); run(); } }, label);
  popMenu({ left: e.clientX, top: e.clientY, bottom: e.clientY }, (box) => box.replaceChildren(
    item('Kopieren', () => navigator.clipboard?.writeText(text).catch(() => {})),
    item('✦ Stichpunkte (KI)', () => bulletize(text, Math.max(...segs)), 'Lesbare Stichpunkte, nah an den Formulierungen des Profs'),
    h('div', { class: 'qmenu-note' }, 'Shift+Rechtsklick: Browser-Menü')), 'editor-menu');
}

/** Ans Ende scrollen (wenn `force` oder der Nutzer gerade nicht markiert/hochgescrollt hat). */
function follow(force) {
  if (!view) return;
  if (force) view.following = true;
  const sel = getSelection();
  const marking = view.selecting || (sel && !sel.isCollapsed && view.body.contains(sel.anchorNode));
  if (!view.following || (marking && !force)) return;
  view.body.scrollTop = view.body.scrollHeight;
  view.live.hidden = true;
}

function segEl(i) {
  const x = shown().items[i];
  return h('span', { class: 'tx-seg', 'data-i': i, title: clockSec(x.at) }, x.text + ' ');
}

function aiEl(item) {
  const body = item.error ? h('p', { class: 'tx-ai-err' }, 'Fehler: ' + item.error)
    : item.text ? renderMarkdown(item.text) : h('p', { class: 'tx-ai-wait' }, 'Stichpunkte werden erstellt …');
  const el = h('div', { class: 'tx-ai' + (item.busy ? ' busy' : '') },
    h('div', { class: 'tx-ai-head' }, h('span', {}, '✦ Stichpunkte'),
      h('button', { type: 'button', class: 'tx-ai-x', title: 'Entfernen', 'aria-label': 'Entfernen', onclick: () => {
        const r = shown();
        r.items.splice(r.items.indexOf(item), 1);
        item.el?.remove();
        if (item.old) dropOldAI(r, item); else save(r);
      } }, '×')),
    body);
  item.el = el;
  return el;
}

/** Ganzes Panel neu aufbauen (Öffnen, andere Aufnahme). */
function renderAll() {
  if (!view) return;
  const { body } = view;
  const r = shown();
  body.replaceChildren();
  view.parEl = null;
  view.par = -1;
  view.tent = h('span', { class: 'tx-tent' });
  if (!r || !r.items.some((x) => x.kind === 'seg')) {
    body.append(h('p', { class: 'tx-empty' }, rec ? 'Höre zu … der Text erscheint nach den ersten Sätzen.'
      : 'Noch keine Aufnahme. ○ oben startet sie – das Mikrofon hört mit, der Text erscheint hier. Markieren und kopieren wie überall; Rechtsklick auf Markiertes: KI-Stichpunkte.'));
  } else {
    r.items.forEach((x, i) => { if (x.kind === 'seg') appendSeg(i, false); });
    for (const ai of r.items) if (ai.kind === 'ai') paintAI(ai);
  }
  paintTentative();
  follow(true);
  refreshAudio();
}

/** Einen fertigen Satz anhängen, ohne den Rest anzufassen (eine laufende Markierung bleibt). */
function appendSeg(i, scroll = true) {
  if (!view) return;
  const x = shown().items[i];
  const { body } = view;
  if (x.par !== view.par) {
    body.querySelector('.tx-empty')?.remove();
    view.par = x.par;
    if (x.sec) body.append(h('div', { class: 'tx-sec' }, x.sec));
    view.parEl = h('p', { class: 'tx-par' }, h('span', { class: 'tx-time', 'aria-hidden': 'true' }, clockSec(x.at) + ' '));
    body.append(view.parEl);
    view.parEl.append(view.tent); // vorläufiger Text immer am Ende des letzten Absatzes
  }
  view.parEl.insertBefore(segEl(i), view.tent.parentNode === view.parEl ? view.tent : null);
  if (scroll) follow(false);
}

/** KI-Block zeigen: direkt hinter dem Absatz des letzten markierten Satzes (hinter dort schon stehende Blöcke). */
function paintAI(item) {
  if (!view) return;
  if (item.el?.isConnected && view.body.contains(item.el)) { item.el.replaceWith(aiEl(item)); return; }
  const par = shown().items[item.after]?.par;
  const pars = [...view.body.querySelectorAll('.tx-par')];
  let at = pars[par] || pars.at(-1);
  if (!at) return;
  while (at.nextSibling?.classList?.contains('tx-ai')) at = at.nextSibling;
  view.body.insertBefore(aiEl(item), at.nextSibling);
  if (view.following) follow(false);
}

function paintTentative() {
  if (!view?.tent || shown() !== rec) return;
  view.tent.textContent = rec?.tentative ? rec.tentative + ' …' : rec && !rec.paused ? '…' : '';
  if (rec?.tentative) follow(false);
}

function paintLevel() {
  if (!view) return;
  view.level.firstChild.style.width = `${Math.round((rec?.level || 0) * 100)}%`;
}

/** Text setzen (nur bei Änderung). */
function setLabel(el, text) {
  if (el.dataset.label !== text) { el.dataset.label = text; el.textContent = text; }
}

/** Während der Aufnahme: eine sich langsam drehende Sonne (nur bei Änderung neu bauen, sonst springt die Drehung). */
function sunLabel(el, rest) {
  const key = '🌞' + rest;
  if (el.dataset.label === key) return;
  el.dataset.label = key;
  el.replaceChildren(h('span', { class: 'tx-sun', 'aria-label': 'Aufnahme läuft' }, '🌞'), rest);
}

/** Knopf, Panel-Zustand und Taskleiste auf den aktuellen Stand bringen. */
function paint() {
  const state = loading ? 'loading' : !rec ? 'idle' : rec.paused ? 'paused' : 'rec';
  if (view) {
    const { btn, toggle, panel, status } = view;
    btn.className = 'tx-btn ' + state;
    if (state === 'rec') sunLabel(btn, '');
    else setLabel(btn, state === 'loading' ? (loadPct == null ? '◌ Lädt …' : `◌ ${Math.round(loadPct * 100)} %`) : state === 'idle' ? '○' : '⏸');
    btn.title = state === 'loading' ? `Sprachmodell „${MODEL_NAME}“ wird geladen (einmalig)`
      : state === 'idle' ? 'Vorlesung transkribieren (Mikrofon) – Rechtsklick: Optionen'
      : state === 'rec' ? `Transkription läuft${rec.vl.label !== view.vl.label ? ` (${rec.vl.label})` : ''} – Klick pausiert, Rechtsklick: beenden`
      : 'Pausiert – Klick setzt fort, Rechtsklick: beenden';
    toggle.classList.toggle('on', panelOpen);
    panel.hidden = !panelOpen;
    document.body.classList.toggle('tx-open', panelOpen);
    status.textContent = state === 'rec' ? (rec.vl.label !== view.vl.label ? rec.vl.label : '')
      : state === 'paused' ? 'pausiert' : state === 'loading' ? 'Modell lädt …' : '';
    panel.querySelector('.tx-stop').hidden = !rec || !!archive;
    const back = panel.querySelector('.tx-back');
    back.hidden = !archive;
    back.textContent = rec ? '↓ Zurück zu live' : '× Schließen';
    if (archive) status.textContent = 'gespeichert (Datei)';
    if (!rec && !archive && sameVl(lastRec)) status.textContent = 'beendet · gespeichert';
    view.level.hidden = state !== 'rec';
    if (!rec) view.live.hidden = true;
    if (view.shown !== shown()) { view.shown = shown(); renderAll(); } // andere/neue Aufnahme
  }
  if (rec?.chip) {
    rec.chip.className = 'taskbar-chip tx-chip ' + state;
    if (rec.paused) setLabel(rec.chipName, `⏸ ${rec.vl.deck}`);
    else sunLabel(rec.chipName, ' ' + rec.vl.deck);
    rec.chipName.title = `Transkript ${rec.vl.label} – Klick: ${rec.paused ? 'fortsetzen' : 'pausieren'}`;
  }
}

/* ---------- Sprung zu einer Stelle (Frage → Zeitpunkt, an dem sie getippt wurde) ---------- */

/** Gibt es zur VL im Editor ein Transkript (laufend, gerade beendet oder als Datei)? */
export function hasTranscript() {
  if (!view) return false;
  const same = (r) => r && r.vl.label === view.vl.label;
  return same(rec) || same(lastRec) || ui.core.notes.has(pathFor(view.vl));
}

/** Gespeichertes Transkript lesen: **HH:MM**-Zeilen (Datum der VL) und KI-Callouts. */
function parseTranscript(text, vl) {
  const iso = dayToIso(vl.day);
  const r = { vl, readonly: true, items: [] };
  let par = -1;
  let ai = null;
  let sec = null;
  for (const line of text.split(/\r?\n/)) {
    const m = /^(\*\*(\d{1,2}):(\d{2})(?::(\d{2}))?\*\*)\s+(.*)$/.exec(line); // HH:MM:SS (ältere Dateien: HH:MM)
    if (ai && line.startsWith('>')) { ai.text += line.replace(/^>\s?/, '') + '\n'; ai.block += '\n' + line; continue; }
    ai = null;
    const s = /^##\s+(Aufnahme.*)$/.exec(line);
    if (s) { sec = s[1].trim(); continue; }
    if (m) {
      par++;
      const seg = { kind: 'seg', old: true, head: m[1], text: m[5], par, at: new Date(`${iso}T${two(+m[2])}:${m[3]}:${m[4] || '00'}`).getTime() };
      if (sec && par > 0) seg.sec = sec; // ab der zweiten Aufnahme: Abschnittskopf im Panel
      sec = null;
      r.items.push(seg);
    } else if (/^>\s*\[!note\]\s*Stichpunkte/i.test(line) && r.items.length) {
      const last = r.items.findLastIndex((x) => x.kind === 'seg');
      ai = { kind: 'ai', old: true, after: last, text: '', block: line };
      r.items.push(ai);
    }
  }
  return r.items.length ? r : null;
}

/** Klappt das Transkript auf und springt an die Stelle zur Zeit `ms` (die letzte Stelle davor). */
export async function jumpToTranscript(ms) {
  if (!view) return;
  const vl = view.vl;
  const covers = (r) => {
    if (!r || r.vl.label !== vl.label) return false;
    const segs = r.items.filter((x) => x.kind === 'seg');
    return segs.length && ms >= segs[0].at - 5 * 60e3 && ms <= segs.at(-1).at + 5 * 60e3;
  };
  if (covers(rec) || covers(lastRec) || covers(saved)) archive = null;
  else {
    const path = pathFor(vl);
    const parsed = ui.core.notes.has(path) ? parseTranscript(await ui.core.read(path).catch(() => ''), vl) : null;
    if (!parsed) { ui.toast('Zu dieser Zeit gibt es kein Transkript', 3000); return; }
    archive = parsed;
  }
  panelOpen = true;
  paint();
  if (!view) return;
  const segs = shown().items.map((x, i) => [x, i]).filter(([x]) => x.kind === 'seg');
  const hit = [...segs].reverse().find(([x]) => x.at <= ms) || segs[0];
  const el = hit && view.body.querySelector(`.tx-seg[data-i="${hit[1]}"]`);
  if (!el) return;
  view.following = false;
  el.scrollIntoView({ block: 'center' });
  view.live.hidden = !rec || !!archive;
  const par = el.closest('.tx-par') || el;
  par.classList.add('tx-hit');
  setTimeout(() => par.classList.remove('tx-hit'), 2500);
}

/* ---------- Audio abspielen: Klick auf einen Satz spielt ab kurz davor ---------- */

const RATES = [1, 1.25, 1.5, 2];
let rate = 1;
let player = null; // { audio, url, chunks, i, label, hl }

/** Gibt es Audio zur VL im Panel? Dann sind die Sätze anklickbar. */
async function refreshAudio() {
  if (!view || !audioSupported()) return;
  const label = view.vl.label;
  const has = (rec?.audio && rec.vl.label === label) || (await chunksFor(label).catch(() => [])).length > 0;
  if (view?.vl.label === label) view.body.classList.toggle('has-audio', !!has);
}

function onBodyClick(e) {
  const seg = e.target.closest?.('.tx-seg');
  if (!seg || e.detail !== 1 || !view.body.classList.contains('has-audio')) return;
  if (!getSelection().isCollapsed) return; // markiert (zum Kopieren): nicht abspielen
  clearTimeout(view.clickTimer);
  view.clickTimer = setTimeout(() => {
    if (!view || !getSelection().isCollapsed) return;
    const x = shown()?.items[+seg.dataset.i];
    if (x) playAt(x.at - 1500);
  }, 250);
}

async function playAt(ms) {
  if (!view) return;
  const label = view.vl.label;
  const chunks = await chunksFor(label).catch(() => []);
  let i = chunks.findIndex((c) => ms >= c.start && ms < c.end);
  if (i < 0) i = chunks.findIndex((c) => c.start > ms && c.start - ms < 5000);
  if (i < 0) {
    ui.toast(rec?.audio && ms > Date.now() - 70e3 ? 'Das Audio dieser Stelle wird noch aufgenommen – in einer Minute anhörbar'
      : 'Zu dieser Stelle gibt es kein Audio', 3500);
    return;
  }
  stopPlayer();
  const audio = new Audio();
  const p = { audio, url: null, chunks, i, label, hl: null };
  player = p;
  audio.addEventListener('timeupdate', onTime);
  audio.addEventListener('play', paintPlayer);
  audio.addEventListener('pause', paintPlayer);
  audio.addEventListener('ended', () => {
    if (player !== p) return;
    const c = p.chunks[p.i];
    const next = p.chunks[p.i + 1];
    if (next && next.start - c.end < 3000) loadChunk(p, p.i + 1, 0); else stopPlayer();
  });
  await loadChunk(p, i, Math.max(0, ms - chunks[i].start) / 1000);
}

async function loadChunk(p, i, offset) {
  const blob = await chunkBlob(p.chunks[i]).catch(() => null);
  if (player !== p) return;
  if (!blob) { ui.toast('Audio nicht mehr da'); stopPlayer(); return; }
  if (p.url) URL.revokeObjectURL(p.url);
  p.url = URL.createObjectURL(blob);
  p.i = i;
  p.audio.src = p.url;
  await new Promise((resolve) => { p.audio.addEventListener('loadedmetadata', resolve, { once: true }); p.audio.addEventListener('error', resolve, { once: true }); });
  if (player !== p) return;
  if (offset > 0) p.audio.currentTime = offset;
  p.audio.playbackRate = rate;
  await p.audio.play().catch(() => {});
  paintPlayer();
}

function onTime() {
  const p = player;
  if (!p || !view) return;
  const abs = p.chunks[p.i].start + p.audio.currentTime * 1000;
  view.playTime.textContent = clockSec(abs);
  // Satz, der gerade läuft, markieren
  const r = shown();
  let idx = -1;
  if (r) r.items.forEach((x, k) => { if (x.kind === 'seg' && x.at <= abs + 300) idx = k; });
  const el = idx >= 0 ? view.body.querySelector(`.tx-seg[data-i="${idx}"]`) : null;
  if (el !== p.hl) { p.hl?.classList.remove('tx-playing'); el?.classList.add('tx-playing'); p.hl = el; }
}

function stopPlayer() {
  const p = player;
  player = null;
  if (p) {
    p.audio.pause();
    p.audio.removeAttribute('src');
    if (p.url) URL.revokeObjectURL(p.url);
    p.hl?.classList.remove('tx-playing');
  }
  paintPlayer();
}

function paintPlayer() {
  if (!view) return;
  view.playerEl.hidden = !player;
  if (!player) return;
  view.playBtn.textContent = player.audio.paused ? '▶' : '⏸';
  view.rateBtn.textContent = `${String(rate).replace('.', ',')}×`;
}

// unentschiedenes Audio nach KEEP_DAYS Tagen löschen: kurz nach dem Start und dann täglich
if (audioSupported()) {
  const clean = () => cleanupAudio(Date.now(), rec?.audio?.id).catch(() => {});
  setTimeout(clean, 20000);
  setInterval(clean, 864e5);
}
