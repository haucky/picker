// Suchen (⌥ Space / Alt+Space, Strg/Cmd+Shift+Space, Rechtsklick im Editor → „Suchen …“): verschiebbarer Suchdialog
// mit Volltextsuche (wie Home); ein Treffer öffnet sich in einem kleinen Fenster nur zum Lesen. Es können mehrere
// Fenster offen bleiben – verschiebbar, in der Größe änderbar, mit Minimieren und Schließen; unten zeigt eine
// Taskleiste alle Fenster. Jedes Fenster kann seinen Link [[Titel]] kopieren, an der Cursorposition im zuletzt
// benutzten Editor einfügen oder die Notiz zum Bearbeiten öffnen (Fragen im Nebenfenster, sonst im Editor).
// Am Handy (schmales Fenster) liegen die Fenster als Blatt unten, immer nur eins sichtbar.
import { EditorView } from '../vendor/codemirror.js';
import { h, highlighted, copyQuestionLink, FINDER_KEY } from './dom.js';
import { findNotes, snippet } from './search.js';
import { renderMarkdown } from './markdown.js';
import { cardBody } from './srs.js';
import { contextOf } from './studydoc.js';
import { isQuestionNote } from './collection.js';
import { openPeek } from './peek.js';

const MAX_HITS = 30;
const POS_KEY = 'finder-pos';
const wide = matchMedia('(min-width: 900px)');

let ui = null;
let lastView = null; // zuletzt benutzter Editor (Ziel für „An Cursor einfügen“)
let finder = null; // { el, input, list, hint, hits, active }
let lastQuery = '';

/* ---------- Hilfen: Verschieben, im Bild halten ---------- */

const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));

/** Hält `el` im sichtbaren Bereich (Kopf bleibt immer greifbar). */
function keepInView(el) {
  const r = el.getBoundingClientRect();
  const left = clamp(r.left, 8, Math.max(8, window.innerWidth - r.width - 8));
  const top = clamp(r.top, 8, Math.max(8, window.innerHeight - r.height - 8));
  el.style.left = left + 'px';
  el.style.top = top + 'px';
}

/** Macht `el` an `handle` verschiebbar (Maus und Finger); Knöpfe und Eingabefelder im Griff bleiben bedienbar. */
function draggable(el, handle, { enabled = () => true, onEnd = () => {} } = {}) {
  handle.addEventListener('pointerdown', (e) => {
    if (!enabled() || e.button !== 0 || e.target.closest('button, input, a')) return;
    e.preventDefault();
    const r = el.getBoundingClientRect();
    const dx = e.clientX - r.left;
    const dy = e.clientY - r.top;
    handle.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
    const move = (ev) => {
      el.style.left = clamp(ev.clientX - dx, 8 - r.width + 80, window.innerWidth - 80) + 'px';
      el.style.top = clamp(ev.clientY - dy, 8, window.innerHeight - 40) + 'px';
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      el.classList.remove('dragging');
      keepInView(el);
      onEnd();
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  });
}

/** [[Ziel]] → Notiz wie Obsidian: Pfad ab Vault-Wurzel, sonst per Dateiname (kürzester Pfad gewinnt). */
function findLink(target) {
  const want = target.split('#')[0].split('|')[0].trim().toLowerCase().replace(/\.md$/, '');
  if (!want) return null;
  const notes = ui.core.list();
  return notes.find((n) => n.path.toLowerCase().replace(/\.md$/, '') === want)
    || notes.filter((n) => n.nameLower === want.split('/').at(-1)).sort((a, b) => a.path.length - b.path.length)[0] || null;
}

const liveView = () => (lastView && lastView.dom.isConnected ? lastView : null);

/** Fügt [[Titel]] (bzw. [[Titel|markierter Text]]) an der Cursorposition des zuletzt benutzten Editors ein. */
function insertLink(title) {
  const view = liveView();
  if (!view) { copyQuestionLink(ui, title); return false; }
  const sel = view.state.selection.main;
  const text = view.state.sliceDoc(sel.from, sel.to);
  const insert = text && !text.includes('\n') && text !== title ? `[[${title}|${text}]]` : `[[${title}]]`;
  view.dispatch({ ...view.state.replaceSelection(insert), scrollIntoView: true, userEvent: 'input' });
  view.focus();
  ui.toast(`Eingefügt: ${insert}`);
  return true;
}

/* ---------- Suchdialog ---------- */

function savedPos() {
  try { return JSON.parse(localStorage.getItem(POS_KEY)); } catch { return null; }
}

export function closeFinder() {
  if (!finder) return false;
  lastQuery = finder.input.value;
  document.removeEventListener('pointerdown', finder.outside, true);
  window.removeEventListener('resize', finder.fit);
  finder.el.remove();
  finder = null;
  return true;
}

function renderFinder() {
  const f = finder;
  const { terms, re, results } = findNotes(ui.core, f.input.value);
  f.hits = results.slice(0, MAX_HITS);
  if (f.active >= f.hits.length) f.active = f.hits.length - 1;
  if (f.active < 0 && f.hits.length) f.active = 0;
  f.list.replaceChildren(...f.hits.map((n, i) => {
    const snip = snippet(n, terms);
    const where = contextOf(n);
    return h('li', {},
      h('button', { type: 'button', class: 'finder-hit' + (i === f.active ? ' on' : ''), 'data-i': i,
        onmousedown: (e) => e.preventDefault(),
        onclick: (e) => { f.active = i; pick(e.metaKey || e.ctrlKey); },
        onmousemove: () => { if (f.active !== i) { f.active = i; markActive(); } } },
      h('div', { class: 'finder-name' }, highlighted(n.title, re)),
      where !== '–' || n.path !== n.name ? h('div', { class: 'finder-where' }, where !== '–' ? where : n.path.slice(0, -n.name.length - 1)) : null,
      snip ? h('div', { class: 'finder-snip' }, highlighted(snip, re)) : null));
  }));
  const more = results.length - f.hits.length;
  f.hint.textContent = !terms.length ? 'Frage, Notiz oder Text suchen'
    : !results.length ? (ui.core.syncing && !ui.core.notes.size ? 'Index wird aufgebaut …' : 'Keine Treffer.')
    : (more > 0 ? `${results.length} Treffer (erste ${f.hits.length}) · ` : '') +
      'Enter: im Fenster öffnen' + (liveView() ? ' · Strg/Cmd+Enter: Link an Cursor einfügen' : '');
  f.fit();
}

function markActive() {
  for (const b of finder.list.querySelectorAll('.finder-hit')) b.classList.toggle('on', +b.dataset.i === finder.active);
  finder.list.querySelector('.finder-hit.on')?.scrollIntoView({ block: 'nearest' });
}

/** Treffer übernehmen: im Fenster öffnen bzw. (`insert`) direkt als Link einfügen. Der Dialog geht zu. */
function pick(insert) {
  const n = finder?.hits[finder.active];
  if (!n) return;
  closeFinder();
  if (insert) insertLink(n.title);
  else openWindow(n);
}

/** Öffnet den Suchdialog (oder holt ihn nach vorn). `view`: Editor, in den „einfügen“ schreibt. */
export function openFinder({ view = null, query } = {}) {
  if (!ui) return;
  if (view) lastView = view;
  if (finder) { finder.input.focus(); finder.input.select(); return; }
  const input = h('input', { type: 'search', class: 'finder-input', autocomplete: 'off', autocapitalize: 'off',
    spellcheck: 'false', enterkeyhint: 'search', placeholder: 'Suchen … (Titel und Inhalt)', 'aria-label': 'Suchen' });
  input.value = query ?? lastQuery;
  const list = h('ol', { class: 'finder-list', role: 'listbox' });
  const hint = h('div', { class: 'finder-hint' });
  const head = h('div', { class: 'finder-head', title: 'Ziehen zum Verschieben' },
    h('span', { class: 'finder-grip', 'aria-hidden': 'true' }, '⠿'),
    h('span', { class: 'finder-label' }, 'Suchen'),
    h('span', { class: 'finder-key' }, FINDER_KEY),
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Schließen', onclick: () => closeFinder() }, '×'));
  const el = h('div', { class: 'finder', role: 'dialog', 'aria-label': 'Suchen' }, head, input, list, hint);
  document.body.append(el);

  const pos = savedPos();
  el.style.left = (pos ? pos.left : (window.innerWidth - el.offsetWidth) / 2) + 'px';
  el.style.top = (pos ? pos.top : window.innerHeight * 0.12) + 'px';
  // Liste wächst nach unten; wird es zu hoch, rückt der Dialog nach oben (gespeichert bleibt die gewählte Stelle)
  const fit = () => {
    if (!finder) return;
    const p = savedPos();
    if (p) { el.style.left = p.left + 'px'; el.style.top = p.top + 'px'; }
    keepInView(el);
  };
  finder = { el, input, list, hint, hits: [], active: 0, fit,
    outside: (e) => { if (!el.contains(e.target)) closeFinder(); } };
  draggable(el, head, { onEnd: () => {
    try { localStorage.setItem(POS_KEY, JSON.stringify({ left: parseFloat(el.style.left), top: parseFloat(el.style.top) })); } catch { /* egal */ }
  } });
  document.addEventListener('pointerdown', finder.outside, true);
  window.addEventListener('resize', fit);

  let timer;
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { if (finder) { finder.active = 0; renderFinder(); } }, 60); });
  input.addEventListener('keydown', (e) => {
    const f = finder;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFinder(); liveView()?.focus(); }
    else if (e.key === 'ArrowDown' && f.hits.length) { e.preventDefault(); f.active = (f.active + 1) % f.hits.length; markActive(); }
    else if (e.key === 'ArrowUp' && f.hits.length) { e.preventDefault(); f.active = (f.active - 1 + f.hits.length) % f.hits.length; markActive(); }
    else if (e.key === 'Enter') { e.preventDefault(); clearTimeout(timer); renderFinder(); pick(e.metaKey || e.ctrlKey); }
  });
  renderFinder();
  input.focus();
  input.select();
  setTimeout(() => { if (finder?.input === input && document.activeElement !== input) input.focus(); }); // nach Kontextmenü
}

/* ---------- Fenster ---------- */

const wins = []; // { path, el, body, chip, min, text, urls } – Reihenfolge = Stapel (letztes vorne)
let layer = null;
let bar = null;

/* Mit Maus blendet sich die Taskleiste aus und kommt, sobald der Zeiger an den unteren Rand geht (wie unter Windows);
   auf Touch-Geräten bleibt sie stehen. Neu geöffnete oder minimierte Fenster zeigen sie kurz an. */
const mouse = matchMedia('(hover: hover) and (pointer: fine)');
const EDGE = 8; // px vom unteren Rand, ab denen sie erscheint
let hideTimer = 0;

function showBar(ms = 0) {
  if (!bar || bar.hidden) return;
  bar.classList.add('show');
  clearTimeout(hideTimer);
  hideTimer = ms ? setTimeout(hideBar, ms) : 0;
}

function hideBar() {
  clearTimeout(hideTimer);
  hideTimer = 0;
  if (!bar || !mouse.matches) return;
  if (bar.matches(':hover') || bar.contains(document.activeElement)) { hideTimer = setTimeout(hideBar, 600); return; }
  bar.classList.remove('show');
}

function onMouseMove(e) {
  if (!barNeeded() || !mouse.matches) return;
  if (e.clientY >= window.innerHeight - EDGE) showBar();
  else if (bar.classList.contains('show') && !hideTimer && e.clientY < bar.getBoundingClientRect().top - 40) {
    hideTimer = setTimeout(hideBar, 500);
  }
}

function ensureLayer() {
  if (layer) return;
  layer = h('div', { class: 'fwin-layer' });
  bar = h('div', { class: 'taskbar', role: 'toolbar', 'aria-label': 'Offene Fenster', hidden: true,
    onmouseenter: () => { clearTimeout(hideTimer); hideTimer = 0; } });
  const auto = () => document.body.classList.toggle('tb-auto', mouse.matches);
  auto();
  mouse.addEventListener('change', auto);
  document.addEventListener('mousemove', onMouseMove, { passive: true });
  document.body.append(layer, bar);
}

const topWin = () => [...wins].reverse().find((w) => !w.min) || null;

/* Weitere Einträge anderer Module (z. B. ● REC der Transkription, lecture.js), rechts in der Leiste */
const extras = new Map(); // key → Element

/** Setzt (Element) bzw. entfernt (null) einen eigenen Eintrag in der Taskleiste; sie erscheint dann auch ohne Fenster. */
export function setTaskbarItem(key, el) {
  if (el) extras.set(key, el); else extras.delete(key);
  ensureLayer();
  renderBar();
}

const barNeeded = () => wins.length > 0 || extras.size > 0;

function renderBar() {
  bar.hidden = !barNeeded();
  document.body.classList.toggle('has-taskbar', barNeeded());
  const front = topWin();
  bar.replaceChildren(
    h('button', { type: 'button', class: 'taskbar-find', title: `Suchen (${FINDER_KEY})`, 'aria-label': 'Suchen',
      onclick: () => openFinder() }, '🔍'),
    ...wins.map((w) => h('div', { class: 'taskbar-chip' + (w === front ? ' on' : '') + (w.min ? ' min' : '') },
      h('button', { type: 'button', class: 'taskbar-name', title: w.title,
        onclick: () => { if (w === front) minimize(w); else restore(w); } }, w.title),
      h('button', { type: 'button', class: 'taskbar-x', 'aria-label': 'Schließen', title: 'Schließen', onclick: () => closeWin(w) }, '×'))),
    ...(wins.length > 1 ? [h('button', { type: 'button', class: 'taskbar-all', title: 'Alle Fenster schließen', onclick: closeAll }, 'Alle ×')] : []),
    ...(extras.size ? [h('span', { class: 'taskbar-gap' }), ...extras.values()] : []));
}

function stack() {
  wins.forEach((w, i) => { w.el.style.zIndex = String(i + 1); w.el.classList.toggle('front', w === topWin()); });
  renderBar();
}

function front(w) {
  const i = wins.indexOf(w);
  if (i < 0) return;
  wins.splice(i, 1);
  wins.push(w);
  stack();
}

function restore(w) {
  if (!wide.matches) for (const o of wins) if (o !== w) { o.min = true; o.el.hidden = true; } // Handy: eins zur Zeit
  w.min = false;
  w.el.hidden = false;
  front(w);
  if (wide.matches) keepInView(w.el);
  w.el.focus({ preventScroll: true });
}

function minimize(w) {
  w.min = true;
  w.el.hidden = true;
  stack();
  showBar(1500); // zeigen, wo es hin ist
}

function closeWin(w) {
  const i = wins.indexOf(w);
  if (i < 0) return;
  wins.splice(i, 1);
  w.el.remove();
  for (const u of w.urls) URL.revokeObjectURL(u);
  stack();
}

function closeAll() {
  for (const w of [...wins]) closeWin(w);
}

/** Inhalt des Fensters (neu) zeichnen – beim Öffnen und wenn sich die Notiz im Vault ändert. */
function fillWin(w) {
  const n = ui.core.get(w.path);
  if (!n) {
    w.text = null;
    w.where.textContent = 'Nicht mehr im Vault (gelöscht oder umbenannt)';
    return;
  }
  if (n.text === w.text) return;
  w.text = n.text;
  w.title = n.title;
  w.titleEl.textContent = n.title + (isQuestionNote(ui.core, n) ? '?' : '');
  w.where.textContent = [contextOf(n), n.path].filter((s) => s && s !== '–').join(' · ');
  const body = cardBody(n.text);
  w.body.replaceChildren(body.trim() ? renderMarkdown(body, {
    openNote: (t) => { const hit = findLink(t); if (hit) openWindow(hit); else ui.toast(`„${t}“ nicht gefunden`); },
    resolveImage: (link) => ui.resolveImage(link, n.path).then((u) => { if (u && u.startsWith('blob:')) w.urls.push(u); return u; }),
  }) : h('p', { class: 'hint left' }, '(leer)'));
}

/** Öffnet `note` in einem Fenster (oder holt ein schon offenes nach vorn). */
export function openWindow(note) {
  ensureLayer();
  const had = wins.find((w) => w.path === note.path);
  if (had) { restore(had); return; }

  const titleEl = h('div', { class: 'fwin-title' });
  const where = h('div', { class: 'fwin-where' });
  const body = h('div', { class: 'fwin-body' });
  const w = { path: note.path, title: note.title, text: undefined, urls: [], min: false, titleEl, where, body, el: null };
  const btn = (label, title, onclick) => h('button', { type: 'button', class: 'icon-btn fwin-btn', title, 'aria-label': title, onclick }, label);
  const head = h('div', { class: 'fwin-head', title: wide.matches ? 'Ziehen zum Verschieben' : '' },
    titleEl,
    btn('🔗', 'Link kopieren ([[…]] in die Zwischenablage)', () => copyQuestionLink(ui, w.title)),
    btn('⤵', 'Link an der Cursorposition im Editor einfügen', () => insertLink(w.title)),
    btn('✎', 'Bearbeiten', () => {
      const n = ui.core.get(w.path);
      if (!n) return;
      if (isQuestionNote(ui.core, n)) openPeek(ui, n, { label: 'Fenster' });
      else ui.openNote(n.path);
    }),
    btn('–', 'Minimieren', () => minimize(w)),
    btn('×', 'Schließen', () => closeWin(w)));
  w.el = h('section', { class: 'fwin', role: 'dialog', 'aria-label': note.title, tabindex: '-1' }, head, where, body);
  w.el.addEventListener('pointerdown', () => { if (wins.at(-1) !== w) front(w); });
  w.el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); closeWin(w); liveView()?.focus(); }
  });
  draggable(w.el, head, { enabled: () => wide.matches });

  layer.append(w.el);
  fillWin(w);
  if (wide.matches) placeWin(w, wins.length);
  wins.push(w);
  restore(w);
  showBar(1500);
}

/** Startlage am Computer: etwas rechts der Mitte, jedes weitere Fenster ein Stück versetzt. */
function placeWin(w, i) {
  const k = i % 6;
  const width = w.el.offsetWidth;
  w.el.style.left = clamp((window.innerWidth - width) / 2 + 60 + k * 28, 8, Math.max(8, window.innerWidth - width - 8)) + 'px';
  w.el.style.top = clamp(70 + k * 28, 8, Math.max(8, window.innerHeight - 120)) + 'px';
}

/* ---------- Einbinden ---------- */

const isFinderKey = (e) => e.code === 'Space' && !e.repeat && (
  (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) || // ⌥ Space / Alt+Space
  ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey)); // Strg/Cmd+Shift+Space (falls Alt+Space das System nimmt)

/** Einmal beim Start: Kurzbefehl, Ziel-Editor merken, Änderungen im Vault in offene Fenster übernehmen. */
export function installFinder(_ui) {
  ui = _ui;
  document.addEventListener('focusin', (e) => {
    const ed = e.target.closest?.('.cm-editor');
    if (ed && !ed.closest('.peek-tags')) lastView = EditorView.findFromDOM(ed) || lastView;
  }, true);
  // vor CodeMirror (sonst tippt ⌥ Space am Mac ein geschütztes Leerzeichen)
  document.addEventListener('keydown', (e) => {
    if (!isFinderKey(e) || !ui.core.vault) return;
    e.preventDefault();
    e.stopPropagation();
    if (finder) closeFinder(); else openFinder();
  }, true);
  window.addEventListener('finder:open', (e) => openFinder(e.detail || {}));
  let queued = false;
  ui.core.on('change', () => {
    if (queued || !wins.length) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; for (const w of wins) fillWin(w); });
  });
  wide.addEventListener('change', () => {
    for (const [i, w] of wins.entries()) {
      // Handy: Blatt unten (ohne eigene Lage/Größe); Computer: wieder freie Fenster, versetzt
      w.el.style.width = w.el.style.height = '';
      if (wide.matches) placeWin(w, i);
      else w.el.style.left = w.el.style.top = '';
    }
    if (!wide.matches) { const t = topWin(); for (const w of wins) if (w !== t) minimize(w); }
  });
}
