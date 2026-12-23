// Folien (ILIAS) neben dem Mitschrieb: Fenster rechts (am Handy unten) mit den Dateien aus dem Folien-Ordner des
// Stapels (`- folien: /absoluter/Pfad` in Review.md) und PDF-Ansicht (vendor/pdfjs). Die aktuelle Folie lässt sich als
// Link [Titel · Folie 12](ILIAS/…/datei.pdf#page=12) in den Mitschrieb einfügen; ein Klick darauf (überall, auch im
// Review) öffnet sie wieder hier. Die Folien liegen im Vault im Ordner „ILIAS“. Absolute Pfade kennt der Browser nicht:
// Von einem Pfad zählt deshalb der Teil hinter „/ILIAS/“ – so gilt er auch auf dem Handy.
// Text markieren oder ▭ aufziehen ergibt einen Link auf genau diese Stelle (pdfmark.js); nur über ihn ist sie gelb zu sehen.
import { h, SLIDES_ROOT, SLIDE_EVENT } from './dom.js';
import {
  finderMenu, partsBelowRoot, extOf, stem, KIND, rootHandle, resolve, loadFiles, daysOf, assignedBy, allFiles, isSlides, linkedFiles,
  dragFile, changeFiles, dayText, installSlideFiles,
} from './slidefiles.js';
import { markToHash, hashToMark, mergeRects } from './pdfmark.js';

const LAST_KEY = 'slides-last';       // localStorage: zuletzt offene Datei je VL
const WIDTH_KEY = 'slides-width';     // localStorage: Breite in % des Fensters
const LAST_MAX = 60;
const LABEL_MAX = 60;                 // Zeichen des Dateinamens im Linktext
const VENDOR = new URL('../vendor/pdfjs/', import.meta.url).href;
const wide = matchMedia('(min-width: 900px)');

let ui;
let ctx = null;    // offene VL: { deck, day, insert(text) → true, wenn eingefügt }
let pane = null;   // { el, body, bar }
let viewer = null; // offene Datei: { path, page, destroy(), goTo(n) }
let run = 0;       // verwirft Ergebnisse überholter Ladevorgänge

/* ---------- Links ---------- */

/** Lesbarer Dateiname für Linktexte. */
export function fileLabel(name) {
  const label = stem(name).replace(/[[\]?#*`|<>]/g, '').replace(/[_\s]+/g, ' ').trim();
  return label.length > LABEL_MAX ? label.slice(0, LABEL_MAX).replace(/\s+\S*$/, '') + ' …' : label;
}

/** Markdown-Link auf Seite `page` der Datei (Teile unterhalb des ILIAS-Ordners): kurz „Folie 9“ (oder `text`), ohne Seite der Dateiname; `mark` = markierte Stelle. */
export function slideLink(parts, page, word = 'Folie', text = null, mark = null) {
  const href = [SLIDES_ROOT, ...parts].join('/').normalize('NFC');
  const enc = encodeURI(href).replace(/[()#?]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return `[${text ? text : page ? `${word} ${page}` : fileLabel(parts.at(-1))}](${enc}${page ? '#page=' + page + markToHash(mark) : ''})`;
}

/** Ziel eines Folien-Links → { parts, page, mark }. */
export function parseSlideLink(href) {
  const [raw, hash = ''] = href.split('#');
  let path = raw;
  try { path = decodeURIComponent(raw); } catch { /* war schon dekodiert */ }
  return { parts: partsBelowRoot(path), page: +(/page=(\d+)/.exec(hash)?.[1] || 0) || null, mark: hashToMark(hash) };
}

/* ---------- Zuletzt offene Datei je VL ---------- */

const vlKey = () => (ctx ? `${ctx.deck.name}:${ctx.day ?? 'ohne'}` : null);
function readLast() {
  try { return JSON.parse(localStorage.getItem(LAST_KEY)) || {}; } catch { return {}; }
}
function rememberLast() {
  const key = vlKey();
  if (!key || !viewer) return;
  const { [key]: _, ...rest } = readLast();
  const entries = [...Object.entries(rest), [key, { parts: viewer.parts, page: viewer.page }]].slice(-LAST_MAX);
  try { localStorage.setItem(LAST_KEY, JSON.stringify(Object.fromEntries(entries))); } catch { /* egal */ }
}

/* ---------- Fenster ---------- */

function setWidth(pct) {
  const v = Math.max(25, Math.min(75, pct));
  document.body.style.setProperty('--slides-w', v + 'vw');
  return v;
}

function openPane() {
  if (pane) return;
  setWidth(parseFloat(localStorage.getItem(WIDTH_KEY)) || 50);
  const grip = h('div', { class: 'slides-grip', title: 'Breite ziehen' });
  grip.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    let v = null;
    const move = (ev) => { v = setWidth((1 - ev.clientX / window.innerWidth) * 100); };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('lostpointercapture', () => {
      grip.removeEventListener('pointermove', move);
      if (v != null) try { localStorage.setItem(WIDTH_KEY, v.toFixed(1)); } catch { /* egal */ }
    }, { once: true });
  });
  const bar = h('div', { class: 'slides-bar' });
  const body = h('div', { class: 'slides-body', tabindex: '0' });
  const el = h('aside', { class: 'slides', 'aria-label': 'Folien' }, grip, bar, body);
  pane = { el, bar, body };
  document.body.append(el);
  document.body.classList.add('slides-open');
  document.addEventListener('keydown', onKey, true);
  // Am Handy schließt die Zurück-Geste das Fenster; am Computer steht es dauerhaft daneben (kein Verlaufseintrag)
  if (!wide.matches && !history.state?.slides) history.pushState({ ...(history.state || {}), slides: true }, '');
}

function teardown() {
  if (!pane) return;
  run++;
  closeFile();
  pane.el.remove();
  pane = null;
  document.body.classList.remove('slides-open');
  document.removeEventListener('keydown', onKey, true);
}

export function closeSlides() {
  if (!pane) return;
  teardown();
  if (history.state?.slides) history.back();
}

function closeFile() {
  if (!viewer) return;
  rememberLast();
  viewer.destroy();
  viewer = null;
}

function onKey(e) {
  if (!pane || !pane.el.contains(document.activeElement)) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSlides(); return; }
  if (!viewer?.goTo || e.ctrlKey || e.metaKey || e.altKey || document.activeElement.tagName === 'INPUT') return;
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); viewer.goTo(viewer.page + (e.key === 'ArrowRight' ? 1 : -1)); }
}

const iconBtn = (label, title, onclick) => h('button', { type: 'button', class: 'icon-btn', title, 'aria-label': title, onclick }, label);
const closeBtn = () => iconBtn('×', 'Folien schließen', closeSlides);
const message = (...children) => h('div', { class: 'slides-msg' }, ...children);

/** Kein Vault-Zugriff: Knopf zum erneuten Erlauben; danach weiter mit `retry`. */
function showAccess(retry) {
  pane.bar.replaceChildren(h('strong', { class: 'slides-title' }, 'Folien'), closeBtn());
  pane.body.replaceChildren(message(
    h('p', {}, 'Kein Zugriff auf den Vault.'),
    h('button', { type: 'button', class: 'btn', onclick: retry }, 'Zugriff erlauben')));
}

/* ---------- Dateiliste ---------- */

async function showList() {
  openPane();
  closeFile();
  const my = ++run;
  const { bar, body } = pane;
  const deck = ctx?.deck;
  bar.replaceChildren(h('strong', { class: 'slides-title' }, deck ? `Folien · ${deck.name}` : 'Folien'), closeBtn());
  if (!deck) { body.replaceChildren(message(h('p', {}, 'Die Dateiliste gibt es in einer geöffneten VL (Study).'))); return; }
  if (!deck.slides?.length) {
    body.replaceChildren(message(h('p', {}, 'Für diesen Stapel ist noch kein Folien-Ordner eingetragen: in Study Rechtsklick auf das Fach → „Folien-Ordner“.')));
    return;
  }
  body.replaceChildren(message(h('p', {}, 'Lese Ordner …')));
  let loaded;
  try {
    loaded = await loadFiles(deck);
  } catch (err) {
    if (my === run) body.replaceChildren(message(h('p', { class: 'slides-err' }, err.message)));
    return;
  }
  if (my !== run) return;
  if (!loaded) { showAccess(showList); return; }
  const { trees } = loaded;
  const errors = loaded.errors.map((t) => h('p', { class: 'slides-err' }, t));
  const { day } = ctx;
  const files = [...trees.flatMap(allFiles), ...linkedFiles(deck)];

  /** Zeile einer Datei: öffnen, in den Mitschrieb ziehen (= zuordnen) oder per Knopf zuordnen bzw. Zuordnung lösen. */
  const row = (f, where = false) => {
    const by = day != null ? assignedBy(deck, f, day) : null;
    const change = (what, text, path = f.path) => changeFiles(deck, [path], what).then((ok) => { if (ok) { ui.toast(text); render(search.value); } });
    return finderMenu(dragFile(h('div', { class: 'slides-row' },
      h('button', { type: 'button', class: 'slides-file', disabled: !f.kind,
        title: f.kind ? f.name : 'Dieses Format kann der Browser nicht anzeigen', onclick: () => openFile(f.parts) },
      h('span', { class: 'slides-ext' }, extOf(f.name)), h('span', {}, stem(f.name),
        where && f.parts.length > 2 ? h('small', {}, f.parts.slice(1, -1).join(' / ')) : null)),
      by ? iconBtn('×', by === f.path ? 'Zuordnung zu dieser VL lösen' : `Über den Ordner „${by.slice(0, -1)}“ zugeordnet – Zuordnung lösen`, () => {
        if (by !== f.path && !confirm(`Der ganze Ordner „${by.slice(0, -1)}“ ist dieser VL zugeordnet.\n\nZuordnung des Ordners lösen?`)) return;
        change({ unassign: day }, 'Zuordnung gelöst', by);
      })
        : day != null && !daysOf(deck, f).includes(day)
          ? iconBtn('⊕', `Dieser VL (${dayText(day)}) zuordnen – oder in den Mitschrieb ziehen`, () => change({ assign: day }, `Der VL vom ${dayText(day)} zugeordnet`)) : null), f), f.parts, refreshSlideList);
  };
  const opened = new Set(); // aufgeklappte Ordner bleiben beim Zuordnen offen
  const folder = (d) => {
    const key = d.parts.join('/');
    const el = h('details', { open: opened.has(key) }, h('summary', {}, d.name), ...d.files.map((f) => row(f)), ...d.dirs.map(folder));
    el.addEventListener('toggle', () => { if (el.open) opened.add(key); else opened.delete(key); });
    return el;
  };
  const list = h('div', { class: 'slides-list' });
  const render = (q) => {
    const words = q.toLowerCase().normalize('NFC').split(/\s+/).filter(Boolean);
    if (words.length) {
      const hits = files.filter((f) => { const p = f.parts.slice(1).join('/').toLowerCase().normalize('NFC'); return words.every((w) => p.includes(w)); });
      list.replaceChildren(...(hits.length ? hits.map((f) => row(f, true)) : [message(h('p', {}, 'Keine Datei passt.'))]));
      return;
    }
    const now = day == null ? [] : files.filter((f) => daysOf(deck, f).includes(day))
      .sort((a, b) => isSlides(b) - isSlides(a)); // Folien vor der Literatur
    list.replaceChildren(
      ...(now.length ? [h('h2', { class: 'section' }, 'Diese VL'), ...now.map((f) => row(f, true)), h('h2', { class: 'section' }, 'Alle')] : []),
      ...trees.flatMap((t) => [trees.length > 1 ? h('h3', { class: 'slides-tree' }, t.name) : null, ...t.dirs.map(folder), ...t.files.map((f) => row(f))]).filter(Boolean));
  };
  const search = h('input', { type: 'search', class: 'filter', placeholder: 'Datei suchen …', 'aria-label': 'Datei suchen' });
  search.addEventListener('input', () => render(search.value));
  render('');
  body.replaceChildren(...errors, files.length ? search : message(h('p', {}, 'Keine Dateien gefunden.')), list);
  body.scrollTop = 0;
}

/* ---------- Datei anzeigen ---------- */

/** Öffnet eine Datei (Teile unterhalb des ILIAS-Ordners); ist sie schon offen, springt es nur zur Seite. `mark` = Stelle, die gelb erscheint. */
async function openFile(parts, page = null, mark = null) {
  openPane();
  const same = viewer && viewer.parts.join('/').normalize('NFC') === parts.join('/').normalize('NFC');
  if (same) { if (page) viewer.goTo?.(page, true, mark); return; }
  closeFile();
  const my = ++run;
  const { bar, body } = pane;
  const name = parts.at(-1);
  const head = (...tools) => bar.replaceChildren(
    ctx ? iconBtn('☰', 'Dateien dieses Fachs', showList) : '',
    h('strong', { class: 'slides-title', title: parts.join('/') }, stem(name)), ...tools, closeBtn());
  head();
  body.replaceChildren(message(h('p', {}, 'Lädt …')));
  try {
    const root = await rootHandle();
    if (my !== run) return;
    if (!root) { showAccess(() => openFile(parts, page, mark)); return; }
    const handle = await resolve(root, parts);
    if (handle.kind !== 'file') throw new Error('Das ist keine Datei');
    const file = await handle.getFile();
    if (my !== run) return;
    const kind = KIND[extOf(name)];
    if (kind === 'pdf') await showPdf(file, parts, page, my, head, mark);
    else if (kind) showMedia(file, kind, parts, head);
    else throw new Error('Dieses Format kann der Browser nicht anzeigen');
  } catch (err) {
    if (my === run && pane) body.replaceChildren(message(h('p', { class: 'slides-err' }, 'Konnte die Datei nicht öffnen: ' + err.message)));
  }
}

/** Link zur aktuellen Stelle in die Zwischenablage. */
async function copyLink(link) {
  try {
    await navigator.clipboard.writeText(link);
    ui.toast('Link zur Folie kopiert – im Mitschrieb einfügen');
  } catch { ui.toast('Kopieren nicht möglich (Zwischenablage gesperrt)', 3500); }
}

/** Knöpfe „Link kopieren“ und (in einer VL) „In den Mitschrieb“; `link()` liefert den Link zur aktuellen Stelle. */
function linkTools(link) {
  return [
    iconBtn('🔗', 'Link zu dieser Folie kopieren', () => copyLink(link())),
    ctx ? h('button', { type: 'button', class: 'btn small slides-insert', title: 'Link zu dieser Folie an der Cursor-Position im Mitschrieb einfügen',
      onmousedown: (e) => e.preventDefault(), // Cursor im Mitschrieb behalten
      onclick: () => { if (!ctx?.insert(link())) copyLink(link()); } }, '+ Mitschrieb') : '',
  ];
}

function showMedia(file, kind, parts, head) {
  const url = URL.createObjectURL(file);
  const el = h(kind, { src: url, class: 'slides-media', controls: kind !== 'img' });
  viewer = { parts, page: null, destroy: () => { el.removeAttribute('src'); URL.revokeObjectURL(url); } };
  head(...linkTools(() => slideLink(parts, null)));
  pane.body.replaceChildren(el);
  rememberLast();
}

const MAX_CANVAS = 16e6; // Pixel pro Seite (iOS zeichnet darüber nichts mehr)
const MAX_ZOOM = 5;

let pdfjsP = null;
/** pdf.js erst laden, wenn das erste PDF geöffnet wird. */
function loadPdfjs() {
  pdfjsP ??= import('../vendor/pdfjs/pdf.js').then((m) => {
    m.GlobalWorkerOptions.workerSrc = VENDOR + 'pdf.worker.js';
    return m;
  }).catch((err) => { pdfjsP = null; throw err; });
  return pdfjsP;
}

async function showPdf(file, parts, startPage, my, head, startMark) {
  const pdfjs = await loadPdfjs();
  const data = await file.arrayBuffer();
  if (my !== run) return;
  const task = pdfjs.getDocument({ data, cMapUrl: VENDOR + 'cmaps/', standardFontDataUrl: VENDOR + 'standard_fonts/',
    wasmUrl: VENDOR + 'wasm/', iccUrl: VENDOR + 'iccs/' });
  let doc, first;
  try {
    doc = await task.promise;
    first = (await doc.getPage(1)).getViewport({ scale: 1 });
  } catch (err) {
    task.destroy();
    throw err;
  }
  if (my !== run) { task.destroy(); return; }

  const { body } = pane;
  const total = doc.numPages;
  const word = first.width >= first.height ? 'Folie' : 'S.'; // Hochformat: Text statt Folien
  let zoom = 1;
  const pages = Array.from({ length: total }, (_, i) => {
    const el = h('div', { class: 'slides-page' });
    el.style.aspectRatio = `${first.width} / ${first.height}`;
    return { n: i + 1, el, near: false, job: 0, task: null };
  });
  const holder = h('div', { class: 'slides-pages' }, ...pages.map((p) => p.el));

  let marked = null; // { n, rects } der über einen Link geöffneten Stelle
  const boxes = (rects, cls) => rects.map(([x, y, w, ht]) => {
    const el = h('div', { class: cls });
    Object.assign(el.style, { left: x / 10 + '%', top: y / 10 + '%', width: w / 10 + '%', height: ht / 10 + '%' });
    return el;
  });
  const paintMark = () => {
    holder.querySelectorAll('.slides-mark').forEach((el) => el.remove());
    if (marked) pages[marked.n - 1].el.append(...boxes(marked.rects, 'slides-mark'));
  };

  const clear = (p) => { p.job++; p.task?.cancel(); p.task = null; p.el.replaceChildren(); };
  const draw = async (p) => {
    const job = ++p.job;
    p.task?.cancel();
    try {
      const page = await doc.getPage(p.n);
      if (job !== p.job) return;
      const base = page.getViewport({ scale: 1 });
      p.el.style.aspectRatio = `${base.width} / ${base.height}`;
      const viewport = page.getViewport({ scale: p.el.clientWidth / base.width });
      // stark vergrößert: höchstens so viele Pixel, wie Handys als Canvas schaffen
      const dpr = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(MAX_CANVAS / (viewport.width * viewport.height)));
      const canvas = h('canvas', { width: Math.round(viewport.width * dpr), height: Math.round(viewport.height * dpr) });
      p.task = page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport, transform: dpr === 1 ? null : [dpr, 0, 0, dpr, 0, 0] });
      await p.task.promise;
      if (job !== p.job) return;
      // unsichtbarer Text darüber, damit man aus der Folie kopieren kann
      const text = h('div', { class: 'textLayer' });
      p.el.style.setProperty('--total-scale-factor', viewport.scale);
      p.el.replaceChildren(canvas, text);
      if (marked?.n === p.n) paintMark();
      if (picked?.n === p.n) dropPick(); // Vorschau hing an der alten Zeichnung
      await new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: text, viewport }).render();
    } catch (err) {
      if (job === p.job && err.name !== 'RenderingCancelledException') console.warn(`Folie ${p.n}:`, err);
    }
  };

  const input = h('input', { type: 'text', inputmode: 'numeric', class: 'slides-num', value: '1', 'aria-label': 'Folie' });
  const me = {
    parts, page: 1,
    goTo(n, flash = false, mark = null) {
      const p = pages[Math.max(1, Math.min(total, n)) - 1];
      if (flash) { marked = mark && { n: p.n, rects: mark }; paintMark(); }
      const rects = marked?.n === p.n ? marked.rects : null;
      // steht die Stelle weiter unten auf einer hohen Seite, so weit scrollen, dass sie zu sehen ist
      const bottom = rects ? Math.max(...rects.map((r) => r[1] + r[3])) / 1000 * p.el.offsetHeight : 0;
      const top = rects ? Math.min(...rects.map((r) => r[1])) / 1000 * p.el.offsetHeight : 0;
      const need = bottom + 60 > body.clientHeight ? Math.min(top - 60, bottom + 60 - body.clientHeight) : 0;
      body.scrollTop = p.el.offsetTop - 8 + Math.max(0, need);
      if (rects && holder.clientWidth > body.clientWidth) body.scrollLeft = Math.min(...rects.map((r) => r[0])) / 1000 * holder.clientWidth - 40;
      setPage(p.n);
      if (flash && !rects) { p.el.classList.remove('flash'); void p.el.offsetWidth; p.el.classList.add('flash'); }
    },
    destroy() {
      document.removeEventListener('selectionchange', onSelect);
      seen.disconnect();
      size.disconnect();
      clearTimeout(timer);
      body.removeEventListener('scroll', onScroll);
      for (const [ev, fn] of GESTURES) body.removeEventListener(ev, fn);
      body.classList.remove('pdf');
      pages.forEach(clear);
      task.destroy();
    },
  };
  function setPage(n) {
    me.page = n;
    if (document.activeElement !== input) input.value = n;
  }
  // aktuelle Folie = die oberste, die mindestens zur Hälfte zu sehen ist (passt zu goTo; ganz unten: die letzte)
  let raf = 0;
  const onScroll = () => {
    raf ||= requestAnimationFrame(() => {
      raf = 0;
      if (viewer !== me || holder.clientWidth !== lastWidth) return; // Breite ändert sich gerade: relayout hält die Stelle
      const atEnd = body.scrollTop > 0 && body.scrollTop + body.clientHeight >= body.scrollHeight - 2;
      // Nach goTo() ans Ende kann die gewünschte Folie über der letzten stehen: nur wechseln, wenn sie nicht mehr sichtbar ist
      const cur = pages[me.page - 1].el;
      if (atEnd && cur.offsetTop >= body.scrollTop - 10 && cur.offsetTop < body.scrollTop + body.clientHeight) return;
      const hit = atEnd ? pages.at(-1) : pages.find((p) => p.el.offsetTop + p.el.offsetHeight / 2 > body.scrollTop) || pages.at(-1);
      setPage(hit.n);
    });
  };
  // nur Folien in der Nähe zeichnen (Bücher haben Hunderte Seiten)
  const seen = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const p = pages[[...holder.children].indexOf(e.target)];
      p.near = e.isIntersecting;
      if (p.near) draw(p); else clear(p);
    }
  }, { root: body, rootMargin: '100% 0px' });
  // andere Breite (Ziehen, Zoom): Stelle halten und nach kurzer Pause scharf nachzeichnen
  let timer = 0;
  let lastWidth = 0;
  const sharpen = () => { clearTimeout(timer); timer = setTimeout(() => pages.filter((p) => p.near).forEach(draw), 200); };
  const relayout = () => {
    const w = holder.clientWidth;
    if (!w || w === lastWidth) return;
    if (lastWidth) me.goTo(me.page);
    lastWidth = w;
    sharpen();
  };
  const size = new ResizeObserver(relayout);
  const setZoom = (z) => { zoom = Math.max(0.5, Math.min(MAX_ZOOM, z)); holder.style.width = zoom * 100 + '%'; };

  /* Zwei Finger (Touch) bzw. Pinch am Trackpad: nur das PDF vergrößern, nicht die ganze App; danach scharf nachzeichnen */
  /** Stelle unter dem Punkt (Fensterkoordinaten): Seite und Anteil darauf. */
  const spotAt = (x, y) => {
    const p = pages.find((q) => q.el.getBoundingClientRect().bottom >= y) || pages.at(-1);
    const r = p.el.getBoundingClientRect();
    return { el: p.el, fx: (x - r.left) / r.width, fy: (y - r.top) / r.height };
  };
  /** Auf `z` vergrößern und die Stelle `spot` unter dem Punkt halten. */
  const zoomAt = (z, spot, x, y) => {
    setZoom(Math.max(1, z));
    const r = spot.el.getBoundingClientRect();
    body.scrollLeft += r.left + spot.fx * r.width - x;
    body.scrollTop += r.top + spot.fy * r.height - y;
    lastWidth = holder.clientWidth; // relayout soll nicht zur Seite springen
    dropPick();
    sharpen();
  };
  let pinch = null; // { dist, zoom, spot }
  const fingers = (e) => {
    const [a, b] = e.touches;
    return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2, dist: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)) };
  };
  const onTouch = (e) => {
    if (e.touches.length !== 2 || areaOn) { pinch = null; return; }
    if (e.cancelable) e.preventDefault();
    const f = fingers(e);
    if (e.type === 'touchmove' && pinch) zoomAt(pinch.zoom * f.dist / pinch.dist, pinch.spot, f.x, f.y);
    else pinch = { dist: f.dist, zoom, spot: spotAt(f.x, f.y) };
  };
  const onWheel = (e) => {
    if (!e.ctrlKey) return; // Pinch am Trackpad kommt als Strg+Mausrad an
    e.preventDefault();
    zoomAt(zoom * Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.01)), spotAt(e.clientX, e.clientY), e.clientX, e.clientY);
  };
  const noGesture = (e) => e.preventDefault(); // Safari
  const GESTURES = [['touchstart', onTouch], ['touchmove', onTouch], ['touchend', onTouch], ['touchcancel', onTouch], ['wheel', onWheel], ['gesturestart', noGesture]];

  input.addEventListener('focus', () => input.select());
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } });
  input.addEventListener('change', () => { const n = parseInt(input.value, 10); if (n) me.goTo(n); input.value = me.page; });

  /* Stelle auswählen: Text markieren oder ▭ aufziehen → kleine Leiste mit „+ Mitschrieb“ und 🔗 */
  let picked = null; // { n, rects, area } gerade ausgewählt, noch kein Link
  const pickBar = h('div', { class: 'slides-pick', hidden: true });
  const dropPick = () => { picked = null; pickBar.hidden = true; holder.querySelectorAll('.slides-area').forEach((el) => el.remove()); };
  const pickLink = () => slideLink(parts, picked.n, word, `(p.${picked.n})`, picked.rects);
  const pick = (n, rects, area) => {
    dropPick();
    picked = { n, rects, area };
    const p = pages[n - 1].el;
    if (area) p.append(...boxes(rects, 'slides-area'));
    const last = rects.at(-1);
    pickBar.hidden = false;
    const y = p.offsetTop + (last[1] + last[3]) / 1000 * p.offsetHeight + 8;
    pickBar.style.top = Math.min(y, body.scrollTop + body.clientHeight - pickBar.offsetHeight - 8) + 'px';
    pickBar.style.left = Math.max(body.scrollLeft + 8, Math.min(holder.offsetLeft + last[0] / 1000 * p.offsetWidth, body.scrollLeft + body.clientWidth - pickBar.offsetWidth - 8)) + 'px';
  };
  const use = (run_) => () => { const link = pickLink(); run_(link); getSelection().removeAllRanges(); dropPick(); setArea(false); };
  pickBar.append(...[
    ctx ? h('button', { type: 'button', class: 'btn small', title: 'Link auf genau diese Stelle am Cursor in den Mitschrieb', onclick: use((l) => { if (!ctx?.insert(l)) copyLink(l); }) }, '+ Mitschrieb') : null,
    h('button', { type: 'button', class: 'btn small', title: 'Link auf genau diese Stelle kopieren', onclick: use(copyLink) }, '🔗 Link zur Stelle'),
  ].filter(Boolean));
  for (const ev of ['pointerdown', 'mousedown']) pickBar.addEventListener(ev, (e) => e.preventDefault()); // Markierung und Cursor behalten

  /** Rechtecke des markierten Texts auf der Seite, auf der die Markierung beginnt. */
  const selected = () => {
    const sel = getSelection();
    if (!sel.rangeCount || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    const p = pages.find((x) => x.el.querySelector('.textLayer') && range.intersectsNode(x.el.querySelector('.textLayer')) && holder.contains(range.commonAncestorContainer));
    if (!p) return null;
    const box = p.el.getBoundingClientRect();
    const found = [];
    const walk = document.createTreeWalker(p.el.querySelector('.textLayer'), NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode(); t; t = walk.nextNode()) {
      if (!range.intersectsNode(t) || !t.data.trim()) continue;
      const r = document.createRange();
      r.setStart(t, t === range.startContainer ? range.startOffset : 0);
      r.setEnd(t, t === range.endContainer ? range.endOffset : t.length);
      if (!r.toString().trim()) continue;
      const c = r.getBoundingClientRect();
      found.push([(c.left - box.left) / box.width * 1000, (c.top - box.top) / box.height * 1000, c.width / box.width * 1000, c.height / box.height * 1000]);
    }
    const rects = mergeRects(found);
    return rects.length ? { n: p.n, rects } : null;
  };
  let selTimer = 0;
  const onSelect = () => {
    clearTimeout(selTimer);
    selTimer = setTimeout(() => {
      if (viewer !== me || areaOn) return;
      const s = selected();
      if (s) pick(s.n, s.rects, false); else if (picked && !picked.area) dropPick();
    }, 250);
  };
  document.addEventListener('selectionchange', onSelect);

  let areaOn = false;
  const areaBtn = iconBtn('▭', 'Bereich aufziehen (für Bilder und Scans) – ergibt einen Link auf diese Stelle', () => { dropPick(); setArea(!areaOn); });
  const setArea = (on) => { areaOn = on; holder.classList.toggle('area', on); areaBtn.setAttribute('aria-pressed', String(on)); };
  holder.addEventListener('pointerdown', (e) => {
    const p = areaOn && e.button === 0 && pages.find((x) => x.el.contains(e.target));
    if (!p) return;
    e.preventDefault();
    dropPick();
    const box = p.el.getBoundingClientRect();
    const at = (ev) => [Math.max(0, Math.min(1000, (ev.clientX - box.left) / box.width * 1000)), Math.max(0, Math.min(1000, (ev.clientY - box.top) / box.height * 1000))];
    const [x0, y0] = at(e);
    let rect = null;
    holder.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const [x, y] = at(ev);
      rect = [Math.min(x, x0), Math.min(y, y0), Math.abs(x - x0), Math.abs(y - y0)].map(Math.round);
      holder.querySelectorAll('.slides-area').forEach((el) => el.remove());
      p.el.append(...boxes([rect], 'slides-area'));
    };
    holder.addEventListener('pointermove', move);
    holder.addEventListener('lostpointercapture', () => {
      holder.removeEventListener('pointermove', move);
      if (rect && rect[2] > 8 && rect[3] > 8) pick(p.n, [rect], true); else dropPick();
    }, { once: true });
  });

  viewer = me;
  head(
    h('span', { class: 'slides-nav' }, iconBtn('‹', 'Vorherige Folie (←)', () => me.goTo(me.page - 1)), input, h('span', { class: 'muted' }, `/ ${total}`),
      iconBtn('›', 'Nächste Folie (→)', () => me.goTo(me.page + 1))),
    h('span', { class: 'slides-zoom' }, iconBtn('−', 'Kleiner', () => setZoom(zoom / 1.25)), iconBtn('+', 'Größer', () => setZoom(zoom * 1.25))),
    areaBtn, ...linkTools(() => slideLink(parts, me.page, word)));
  body.replaceChildren(holder, pickBar);
  body.scrollTop = 0;
  body.addEventListener('scroll', onScroll, { passive: true });
  for (const [ev, fn] of GESTURES) body.addEventListener(ev, fn, { passive: false });
  body.classList.add('pdf');
  for (const p of pages) seen.observe(p.el);
  size.observe(holder);
  if (startPage) me.goTo(startPage, true, startMark);
  rememberLast();
}

/* ---------- Anbindung ---------- */

/** Offene VL setzen (Dateiliste, Einfügen in den Mitschrieb) bzw. mit null abmelden – das schließt die Folien. */
export function setSlidesContext(next) {
  if (!next) closeSlides();
  else teardown(); // aus der Fach-Übersicht geöffnete Datei (ohne closeSlides: das ginge im Verlauf zurück)
  ctx = next;
}

/** Offene Dateiliste neu aufbauen (z. B. nach dem Zuordnen durch Ziehen). */
export function refreshSlideList() {
  if (pane && !viewer && ctx) showList();
}

/** Datei öffnen (Teile unterhalb des ILIAS-Ordners). */
export const openSlideFile = (parts) => openFile(parts);

/** Knopf in der Kopfzeile der VL: Folien auf (zuletzt offene Datei dieser VL, sonst die Liste) bzw. zu. */
export function toggleSlides() {
  if (pane) { closeSlides(); return; }
  const last = readLast()[vlKey()];
  if (last?.parts) openFile(last.parts, last.page); else showList();
}

export function installSlides(_ui) {
  ui = _ui;
  installSlideFiles(ui);
  document.addEventListener(SLIDE_EVENT, (e) => {
    const { parts, page, mark } = parseSlideLink(e.detail);
    if (parts?.length) openFile(parts, page, mark);
  });
  window.addEventListener('popstate', () => { if (pane && !wide.matches && !history.state?.slides) teardown(); });
  window.addEventListener('pagehide', rememberLast);
}
