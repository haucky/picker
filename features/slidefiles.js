// Dateien aus dem Folien-Ordner eines Stapels und ihre VLs. Eine Datei gehört zu einer VL, wenn ihr Name (oder ein Ordner
// darüber) das Datum enthält oder sie in Review.md zugeordnet ist (`- datei: JJJJ-MM-TT Pfad`, Ordner mit „/“ am Ende: alles darin). Zuordnen: in den Mitschrieb
// ziehen (aus der Folien-Liste oder dem Finder), ⊕ in der Liste oder „VL zuordnen …“ in der Fach-Übersicht. Dort stehen
// auch alle Dateien ohne VL, damit keine vergessen wird; `- ohne-vl: Pfad` nimmt Dateien und Ordner davon aus.
import { h, popMenu, closeMenu, SLIDES_ROOT } from './dom.js';
import { SOURCES, SOURCES_PART, pdfPath } from './pdfmark.js';
import { isoToDay, dayToIso, dayToGerman, isConfig, parseDecks, setDeckFiles } from './srs.js';

const DRAG_TYPE = 'application/x-picker-slide';

let ui, core;
export function installSlideFiles(_ui) { ui = _ui; core = ui.core; }

/* ---------- Pfade und Namen (ohne DOM) ---------- */

/** Pfad (absolut oder ab „ILIAS/“) → Teile unterhalb des ILIAS-Ordners; null, wenn „ILIAS“ nicht vorkommt. */
export function partsBelowRoot(path) {
  const parts = path.trim().split('/').filter(Boolean);
  if (parts[0] === SOURCES && !path.trim().startsWith('/')) return [SOURCES_PART, ...parts.slice(1)];
  const i = parts.indexOf(SLIDES_ROOT);
  return i < 0 ? null : parts.slice(i + 1);
}

const MONTHS = ['jan', 'feb', 'mär', 'apr', 'mai', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dez'];

/** Wie isoToDay, aber null für Tage, die es nicht gibt: „APuZ_2012-44-45“ ist eine Heftnummer. */
const realDay = (iso) => { const d = isoToDay(iso); return d != null && dayToIso(d) === iso ? d : null; };

/** Datum in einem Datei-/Ordnernamen als Tag (wie srs.js) oder null: 2026-12-07, 2026_10_13, 26_12_08, 02.12.2026, 10. Dez 2026. */
export function dayInName(name) {
  const n = name.normalize('NFC');
  const p = (x) => String(x).padStart(2, '0');
  let m = /(?<!\d)(20\d{2})[-_.](\d{2})[-_.](\d{2})(?!\d)/.exec(n);
  if (m) return realDay(`${m[1]}-${m[2]}-${m[3]}`);
  m = /(?<!\d)(\d{1,2})\.(\d{1,2})\.(20\d{2})(?!\d)/.exec(n);
  if (m) return realDay(`${m[3]}-${p(m[2])}-${p(m[1])}`);
  m = /(?<!\d)(\d{1,2})\. ?(\p{L}{3})\p{L}*\.? (20\d{2})(?!\d)/u.exec(n);
  if (m && MONTHS.includes(m[2].toLowerCase())) return realDay(`${m[3]}-${p(MONTHS.indexOf(m[2].toLowerCase()) + 1)}-${p(m[1])}`);
  m = /(?<!\d)(2\d)_(0[1-9]|1[0-2])_(0[1-9]|[12]\d|3[01])(?!\d)/.exec(n);
  return m ? realDay(`20${m[1]}-${m[2]}-${m[3]}`) : null;
}

/** Titel für eine VL aus ihrem Ordnernamen: „2027-01-19 7. Sitzung_ Postkoloniale Soziale Arbeit (Topp)“ → „Postkoloniale Soziale Arbeit“; '' bei „Vorlesung“. */
export function titleOfFolder(name) {
  const t = name.normalize('NFC')
    .replace(/(?<!\d)(20\d{2}[-_.]\d{2}[-_.]\d{2}|\d{1,2}\.\d{1,2}\.20\d{2}|\d{1,2}\. ?\p{L}{3}\p{L}*\.? 20\d{2}|2\d_\d{2}_\d{2})(?!\d)/u, ' ')
    .replace(/^\s*\d+\.\s*(Sitzung|Termin|Vorlesung|VL)\s*[_:–-]?\s*/i, '')
    .replace(/\s*[([][^()[\]]*[)\]]\s*$/, '')
    .replace(/\s*_\s+/g, ': ').replace(/_/g, ' ').replace(/\s+/g, ' ').replace(/^[\s:–-]+|[\s:–-]+$/g, '');
  return /^(Vorlesung|VL|Sitzung|Termin|Folien)?$/i.test(t) ? '' : t;
}

export const extOf = (name) => (/\.(\w+)$/.exec(name)?.[1] || '').toLowerCase();
export const stem = (name) => name.replace(/\.\w+$/, '');
export const KIND = { pdf: 'pdf', mp3: 'audio', m4a: 'audio', wav: 'audio', mp4: 'video', webm: 'video', png: 'img', jpg: 'img', jpeg: 'img', gif: 'img', webp: 'img' };

/* ---------- Zugriff auf den ILIAS-Ordner ---------- */

/** Ordner „ILIAS“ im Vault; null ohne Vault-Zugriff (fragt bei Bedarf – das geht nur direkt nach einem Klick). */
export async function rootHandle(parts = []) {
  if (!(await core.hasPermission(true))) return null;
  if (parts[0] === SOURCES_PART) return core.vault; // resolve() geht dann über „Quellen“
  try {
    return await core.vault.getDirectoryHandle(SLIDES_ROOT);
  } catch (err) {
    if (err.name !== 'NotFoundError') throw err;
    throw new Error(`Im Vault gibt es keinen Ordner „${SLIDES_ROOT}“ (am Handy: ist er schon synchronisiert?)`);
  }
}

/** Datei bzw. Ordner unterhalb von `dir`; Umlaute können auf der Platte anders zusammengesetzt sein (NFD). */
export async function resolve(dir, parts) {
  let cur = dir;
  const top = parts[0] === SOURCES_PART ? SOURCES : SLIDES_ROOT;
  if (top === SOURCES) parts = [SOURCES, ...parts.slice(1)];
  for (const [i, part] of parts.entries()) {
    const want = part.normalize('NFC');
    let next = null;
    for await (const [name, handle] of cur.entries()) {
      if (name.normalize('NFC') === want) { next = handle; break; }
    }
    if (!next || (next.kind !== 'directory' && i < parts.length - 1)) {
      throw new Error(`„${part}“ gibt es im Ordner ${top} nicht (mehr)`);
    }
    cur = next;
  }
  return cur;
}

const byName = (a, b) => a.name.localeCompare(b.name, 'de', { numeric: true });

/** Datei-Eintrag: `path` = Pfad ab Folien-Ordner des Stapels (so steht er in Review.md), `day` = Datum aus dem Namen. */
const fileEntry = (parts, base, day) => ({
  name: parts.at(-1), parts, day, kind: KIND[extOf(parts.at(-1))] || null, path: parts.slice(base).join('/').normalize('NFC'),
});

/** Ordnerinhalt: { name, parts, day, dirs, files } – ohne versteckte/leere Ordner und ohne PowerPoint, das es auch als PDF gibt. */
async function readTree(dir, parts, base = parts.length, day = null) {
  const node = { name: dir.name, parts, day: dayInName(dir.name) ?? day, dirs: [], files: [] };
  const subs = [];
  for await (const [name, handle] of dir.entries()) {
    if (name.startsWith('.') || name.startsWith('~$')) continue;
    if (handle.kind === 'directory') subs.push(readTree(handle, [...parts, name], base, node.day));
    else node.files.push(fileEntry([...parts, name], base, dayInName(name) ?? node.day));
  }
  node.dirs = (await Promise.all(subs)).filter((d) => d.dirs.length || d.files.length).sort(byName);
  const pdfs = new Set(node.files.filter((f) => f.kind === 'pdf').map((f) => stem(f.name)));
  node.files = node.files.filter((f) => !(/^pptx?$/.test(extOf(f.name)) && pdfs.has(stem(f.name)))).sort(byName);
  return node;
}

export const isSlides = (f) => /folie|skript|handout|pr(ä|ae)sentation/i.test(f.name.normalize('NFC'));
export const allFiles = (node) => [...node.files, ...node.dirs.flatMap(allFiles)];

/**
 * Rechtsklick auf `el`: Datei/Ordner (Teile ab dem ILIAS-Ordner) im Finder zeigen. Das darf eine Web-App nicht selbst, deshalb
 * über das Obsidian-Plugin „Picker Changelog“. `after` läuft, wenn man danach in die App zurückkommt.
 */
export function finderMenu(el, parts, after) {
  if (!ui.desktop) return el;
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    popMenu({ left: e.clientX, bottom: e.clientY - 4 }, (box) => box.replaceChildren(
      h('button', { type: 'button', class: 'qmenu-item', role: 'menuitem', title: 'Öffnet kurz Obsidian (Plugin „Picker Changelog“ ab 1.2)', onclick: () => {
        closeMenu();
        const path = pdfPath(parts);
        window.location.href = `obsidian://picker-finder?vault=${encodeURIComponent(core.vault.name)}&file=${encodeURIComponent(path)}`;
        if (after) backFromFinder = after;
      } }, 'Im Finder zeigen')));
  });
  return el;
}
let backFromFinder = null; // im Finder kann man umbenennen, verschieben, löschen: danach neu lesen
window.addEventListener?.('focus', () => backFromFinder?.());

/** Alle Dateien der Folien-Ordner: { trees, errors: [Text] }; null ohne Vault-Zugriff (`ask`: danach fragen, nur nach Klick). */
export async function loadFiles(deck, ask = true) {
  if (!ask && !(await core.hasPermission())) return null;
  const root = await rootHandle();
  if (!root) return null;
  const trees = [];
  const errors = [];
  for (const path of deck.slides) {
    const parts = partsBelowRoot(path);
    try {
      if (!parts) throw new Error(`Der Pfad enthält keinen Ordner „${SLIDES_ROOT}“`);
      const dir = await resolve(root, parts);
      if (dir.kind !== 'directory') throw new Error('Das ist kein Ordner');
      trees.push(await readTree(dir, parts));
    } catch (err) {
      errors.push(`${path}: ${err.message}`);
    }
  }
  return { trees, errors };
}

/** Anzeigbare Dateien einer VL, Folien vor Literatur; fragt nicht nach Zugriff (dann leer). */
export async function filesOfDay(deck, day) {
  const loaded = deck.slides?.length ? await loadFiles(deck, false) : null;
  return [...(loaded ? loaded.trees.flatMap(allFiles) : []), ...linkedFiles(deck)]
    .filter((f) => f.kind && daysOf(deck, f).includes(day)).sort((a, b) => isSlides(b) - isSlides(a));
}

/* ---------- Zuordnung ---------- */

export const dayText = (day) => dayToGerman(day);
/** Meint der Pfad aus Review.md (Datei oder Ordner mit „/“ am Ende) diese Datei? */
const covers = (path, f) => (path.endsWith('/') ? f.path.startsWith(path) : f.path === path);

/** Pfad, über den die Datei der VL `day` von Hand zugeordnet ist (sie selbst oder ein Ordner), sonst null. */
export const assignedBy = (deck, f, day) => {
  const hits = deck.files.filter((x) => x.day === day && covers(x.path, f)).map((x) => x.path);
  return hits.find((p) => p === f.path) ?? hits[0] ?? null;
};

/** Tage (VLs), zu denen die Datei gehört: aus dem Namen und aus Review.md. */
export const daysOf = (deck, f) => [...new Set([...(f.day != null ? [f.day] : []), ...deck.files.filter((x) => covers(x.path, f)).map((x) => x.day)])];

/** Zugeordnete Dateien aus anderen Kursen („ILIAS/…“ statt eines Pfads ab Folien-Ordner). */
export function linkedFiles(deck) {
  const paths = [...new Set(deck.files.map((x) => x.path))].filter((p) => p.startsWith(SLIDES_ROOT + '/'));
  return paths.map((p) => ({ ...fileEntry(p.split('/').slice(1), 0, null), path: p }));
}

const isNoVL = (deck, f) => deck.noVL.some((p) => covers(p, f));

/** Pfad (Teile unterhalb von ILIAS), wie er in Review.md steht: ab Folien-Ordner, für andere Kurse ab „ILIAS/“. */
function deckPath(deck, parts) {
  const full = parts.join('/').normalize('NFC');
  for (const s of deck.slides) {
    const base = partsBelowRoot(s)?.join('/').normalize('NFC');
    if (base && full.startsWith(base + '/')) return full.slice(base.length + 1);
  }
  return `${SLIDES_ROOT}/${full}`;
}

/** Zuordnung in Review.md ändern (siehe setDeckFiles) und in `deck` nachziehen. true, wenn gespeichert. */
export async function changeFiles(deck, paths, change) {
  const cfg = core.list().find((n) => isConfig(n.path));
  try {
    if (!cfg) throw new Error('Review.md fehlt');
    let text;
    await core.update(cfg.path, (t) => (text = setDeckFiles(t, deck.name, paths, change)));
    const now = parseDecks(text).find((d) => d.name === deck.name);
    if (now) Object.assign(deck, { files: now.files, noVL: now.noVL });
    return true;
  } catch (err) {
    ui.toast('Nicht gespeichert: ' + err.message, 4000);
    return false;
  }
}

/* ---------- In den Mitschrieb ziehen ---------- */

/** Macht `el` ziehbar (Datei `f`). */
export function dragFile(el, f) {
  el.draggable = true;
  el.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ parts: f.parts, path: f.path, day: f.day }));
    e.dataTransfer.effectAllowed = 'copy';
  });
  return el;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** Freier Name im Ordner; liegt dort schon dieselbe Datei (Name und Größe), wird sie genommen: { path, exists }. */
async function targetFor(dir, file) {
  for (let i = 1; ; i++) {
    const path = `${dir}/${i === 1 ? file.name : file.name.replace(/(\.\w+)?$/, ` (${i})$1`)}`;
    if (!(await core.exists(path))) return { path, exists: false };
    if ((await (await core.fileHandle(path)).getFile()).size === file.size) return { path, exists: true };
  }
}

/** Aus dem Finder gezogene Dateien der VL zuordnen; was nicht im ILIAS-Ordner liegt, vorher (nach Rückfrage) dorthin kopieren. */
async function assignDropped(deck, day, dropped) {
  if (!(await core.hasPermission(true))) { ui.toast('Kein Zugriff auf den Vault'); return false; }
  const inside = [];
  const outside = [];
  for (const handle of await Promise.all(dropped)) {
    if (!handle || handle.kind !== 'file') { ui.toast('Bitte einzelne Dateien ziehen, keine Ordner.', 3500); return false; }
    const at = await core.vault.resolve(handle);
    if (at?.[0] === SLIDES_ROOT) inside.push(at.slice(1)); else outside.push(handle);
  }
  if (outside.length) {
    const target = deck.slides.map(partsBelowRoot).find((p) => p?.length);
    if (!target) { ui.toast('Für dieses Fach ist noch kein Folien-Ordner eingetragen (Rechtsklick auf das Fach).', 4500); return false; }
    if (!confirm(`${outside.length === 1 ? 'Diese Datei liegt' : 'Diese Dateien liegen'} nicht im Ordner „${SLIDES_ROOT}“:\n\n${outside.map((x) => '• ' + x.name).join('\n')}\n\n` +
      `Nach „${target.at(-1)}“ kopieren und der VL vom ${dayText(day)} zuordnen?`)) return false;
    // vorhandenen Ordner nehmen (Schreibweise wie auf der Platte), nie einen neuen anlegen
    const at = await core.vault.resolve(await resolve(await rootHandle(), target));
    for (const handle of outside) {
      const file = await handle.getFile();
      const { path, exists } = await targetFor(at.join('/'), file);
      if (!exists) await core.createFile(path, file);
      inside.push(path.split('/').slice(1));
    }
  } else if (!confirmAssign(day, inside.map((p) => p.at(-1)))) return false;
  return changeFiles(deck, inside.map((p) => deckPath(deck, p)), { assign: day });
}

const confirmAssign = (day, names) => confirm(`Der VL vom ${dayText(day)} zuordnen?\n\n${names.map((n) => '• ' + n).join('\n')}`);

/** Ablegen von Dateien auf `el` (VL-Editor) = der VL zuordnen; Bilder bleiben beim Editor. `target()` → { deck, day }, `done()` danach. */
export function acceptFiles(el, target, done) {
  const foreign = (e) => [...e.dataTransfer.items].filter((i) => i.kind === 'file' && !i.type.startsWith('image/'));
  const mine = (e) => e.dataTransfer.types.includes(DRAG_TYPE);
  const over = (on) => el.classList.toggle('drop-file', on);
  const onOver = (e) => {
    if (!mine(e) && !foreign(e).length) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    over(true);
  };
  el.addEventListener('dragenter', onOver, true);
  el.addEventListener('dragover', onOver, true);
  el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget)) over(false); });
  el.addEventListener('drop', async (e) => {
    over(false);
    const t = target();
    const items = foreign(e);
    if (!t || (!mine(e) && !items.length)) return;
    e.preventDefault();
    e.stopPropagation();
    if (t.day == null) { ui.toast('Diese Fragen haben kein Datum – nur einer VL mit Datum lassen sich Dateien zuordnen.', 4500); return; }
    try {
      let n = 1;
      let ok;
      if (mine(e)) {
        const f = JSON.parse(e.dataTransfer.getData(DRAG_TYPE));
        if (daysOf(t.deck, f).includes(t.day)) { ui.toast('Die Datei gehört schon zu dieser VL.'); return; }
        ok = confirmAssign(t.day, [f.parts.at(-1)]) && await changeFiles(t.deck, [f.path], { assign: t.day });
      } else {
        n = items.length;
        ok = await assignDropped(t.deck, t.day, items.map((i) => i.getAsFileSystemHandle())); // Handles gibt es nur sofort
      }
      if (ok) { ui.toast(`${plural(n, 'Datei', 'Dateien')} der VL vom ${dayText(t.day)} zugeordnet`); done(); }
    } catch (err) {
      ui.toast('Zuordnen fehlgeschlagen: ' + err.message, 4500);
    }
  }, true);
}

/* ---------- Fach-Übersicht: Dateien ohne VL ---------- */

/**
 * Teilt die Dateien auf: `none` (kein Datum, nicht zugeordnet), `noNotes` (Datum, an dem es keinen Mitschrieb gibt),
 * `ignored` (braucht keine VL). Dateien einer vorhandenen VL (`vlDays`) kommen nicht vor.
 */
export function sortFiles(deck, files, vlDays) {
  const out = { none: [], noNotes: [], ignored: [] };
  for (const f of files) {
    const days = daysOf(deck, f);
    if (days.some((d) => vlDays.has(d))) continue;
    if (isNoVL(deck, f)) out.ignored.push(f);
    else if (days.length) out.noNotes.push(f);
    else out.none.push(f);
  }
  return out;
}

/** Bereich unter den VLs eines Fachs: { update(deck, vlDays), hide() }; `open(parts)` zeigt eine Datei,
 * `create(deck, day, title, btn)` legt die VL eines Tages an. */
export function createFilesPanel(host, open, create) {
  let deck = null;
  let days = [];         // Tage der vorhandenen VLs
  let loaded = null;     // Ergebnis von loadFiles für das aktuelle Fach
  let shown = '';        // Stand der letzten Anzeige: Hintergrund-Abgleiche zeichnen nur bei Änderungen neu
  let run = 0;
  const picked = new Set();                                   // ausgewählte Dateien (Pfade)
  const expanded = new Map([['none', true], ['noNotes', true]]); // auf-/zugeklappte Bereiche

  const read = async (ask = false) => {
    const my = ++run;
    let res;
    try { res = await loadFiles(deck, ask); } catch (err) { res = { trees: [], errors: [err.message] }; }
    if (my !== run) return;
    loaded = res || 'denied';
    shown = '';
    render();
  };

  const reread = () => { if (deck && host.isConnected && !host.hidden) read(); };

  const apply = async (paths, change, text) => {
    closeMenu();
    if (!(await changeFiles(deck, paths, change))) return;
    for (const p of paths) picked.delete(p);
    ui.toast(text);
    render();
  };

  /** Menü mit den VLs des Fachs (neueste zuerst) und freiem Datum. */
  const chooseVL = (e, paths, what = plural(paths.length, 'Datei', 'Dateien')) => {
    const date = h('input', { type: 'date', 'aria-label': 'Anderer Tag' });
    const assign = (day) => apply(paths, { assign: day }, `${what} der VL vom ${dayText(day)} zugeordnet`);
    popMenu(e.currentTarget.getBoundingClientRect(), (box) => box.replaceChildren(
      h('div', { class: 'qmenu-label' }, `${what} zuordnen: welche VL?`),
      ...days.filter((d) => d != null).sort((a, b) => b - a).map((d) => h('button', { type: 'button', class: 'qmenu-item', role: 'menuitem', onclick: () => assign(d) },
        dayText(d) + (deck.titles.get(d) ? ' · ' + deck.titles.get(d) : ''))),
      h('div', { class: 'qmenu-sep' }),
      h('div', { class: 'qmenu-row files-date' }, date,
        h('button', { type: 'button', class: 'qmenu-item accent', onclick: () => { const d = isoToDay(date.value); if (d != null) assign(d); } }, 'Anderer Tag'))), 'files-menu');
  };

  const small = (label, title, onclick) => h('button', { type: 'button', class: 'link files-act', title, onclick }, label);

  /** Tag, an dem für alle diese Dateien der Mitschrieb fehlt; sonst null. */
  const missingDay = (list) => {
    const ds = new Set(list.map((f) => daysOf(deck, f)[0] ?? null));
    return ds.size === 1 ? [...ds][0] : null;
  };
  const createBtn = (day, title) => h('button', { type: 'button', class: 'btn small files-new', title: `Neue VL am ${dayText(day)}${title ? ` · ${title}` : ''}`,
    onclick: (e) => create(deck, day, title, e.currentTarget) }, '+ Mitschrieb anlegen');

  const fileRow = (f, ignored, own = false) => {
    const box = h('input', { type: 'checkbox', 'aria-label': 'Auswählen', onchange: () => {
      if (box.checked) picked.add(f.path); else picked.delete(f.path);
      render();
    } });
    box.checked = picked.has(f.path);
    return finderMenu(h('div', { class: 'files-row' }, ignored ? null : box,
      h('button', { type: 'button', class: 'slides-file', disabled: !f.kind, title: f.kind ? f.name : 'Dieses Format kann der Browser nicht anzeigen', onclick: () => open(f.parts) },
        h('span', { class: 'slides-ext' }, extOf(f.name)),
        h('span', {}, stem(f.name), f.path.split('/').length > 2 ? h('small', {}, f.path.split('/').slice(1, -1).join(' / ')) : null)),
      own ? createBtn(daysOf(deck, f)[0], '') : null,
      !ignored ? small('VL zuordnen …', 'Zu welcher VL gehört die Datei?', (e) => chooseVL(e, [f.path]))
        : deck.noVL.includes(f.path) ? small('Doch anzeigen', 'Wieder unter „Ohne VL“ zeigen', () => apply([f.path], { noVL: false }, 'Steht wieder unter „Ohne VL“')) : null), f.parts, reread);
  };

  /** Dateien nach oberstem Ordner; `ignored`: Ordner lassen sich zurückholen statt ausnehmen. */
  const groups = (files, ignored = false) => {
    const by = new Map();
    for (const f of files) {
      const dir = f.path.includes('/') ? f.path.slice(0, f.path.indexOf('/') + 1) : '';
      by.set(dir, [...(by.get(dir) || []), f]);
    }
    return [...by].sort(([a], [b]) => (b === '') - (a === '') || a.localeCompare(b, 'de', { numeric: true })).flatMap(([dir, list]) => {
      // der Termin im Ordnernamen zählt, auch wenn einzelne Dateien darin ein anderes Datum tragen
      const named = dir ? dayInName(dir.slice(0, -1)) : null;
      const day = !dir || ignored ? null : named != null && !days.includes(named) ? named : missingDay(list);
      return [
      dir ? finderMenu(h('div', { class: 'files-dir' }, h('span', {}, '📁 ' + dir.slice(0, -1)),
        day != null ? createBtn(day, titleOfFolder(dir.slice(0, -1))) : null,
        !ignored ? small('Ordner einer VL zuordnen …', 'Alle Dateien darin (auch spätere) gehören zu einer VL', (e) => chooseVL(e, [dir], `Ordner „${dir.slice(0, -1)}“`)) : null,
        !ignored ? small('Ordner braucht keine VL', 'Alle Dateien darin (auch spätere) hier ausblenden', () => apply([dir], { noVL: true }, `„${dir.slice(0, -1)}“ braucht keine VL`))
          : deck.noVL.includes(dir) ? small('Doch anzeigen', 'Ordner wieder unter „Ohne VL“ zeigen', () => apply([dir], { noVL: false }, 'Steht wieder unter „Ohne VL“')) : null),
      list[0].parts.slice(0, list[0].parts.length - list[0].path.split('/').length + 1), reread) : null,
      ...list.map((f) => fileRow(f, ignored, !ignored && daysOf(deck, f).length > 0 && !daysOf(deck, f).includes(day)))];
    }).filter(Boolean);
  };

  const section = (key, title, hint, files, ignored) => {
    if (!files.length) return null;
    const el = h('details', { class: 'files-sec' }, h('summary', {}, h('strong', {}, `${title} (${files.length})`), h('small', {}, hint)), ...groups(files, ignored));
    el.open = !!expanded.get(key);
    el.addEventListener('toggle', () => expanded.set(key, el.open));
    return el;
  };

  function render() {
    if (!deck) return;
    const key = JSON.stringify([deck.name, deck.files, deck.noVL, days, [...deck.titles], [...picked], !!loaded]);
    if (key === shown) return;
    shown = key;
    if (!loaded) { host.replaceChildren(h('p', { class: 'hint left' }, 'Lese Folien-Ordner …')); return; }
    if (loaded === 'denied') {
      host.replaceChildren(h('button', { type: 'button', class: 'link', onclick: () => read(true) }, 'Dateien des Fachs anzeigen (Vault-Zugriff erlauben)'));
      return;
    }
    const files = loaded.trees.flatMap(allFiles);
    const { none, noNotes, ignored } = sortFiles(deck, files, new Set(days));
    const known = new Set(files.map((f) => f.path));
    const open_ = [...none, ...noNotes].map((f) => f.path);
    for (const p of picked) if (!open_.includes(p)) picked.delete(p);
    // zugeordnet, aber nicht mehr da (z. B. in ILIAS umbenannt); Dateien anderer Kurse werden hier nicht geprüft
    const gone = loaded.errors.length ? [] : deck.files.filter((x) => !(x.path.endsWith('/') ? files.some((f) => covers(x.path, f)) : known.has(x.path)) && !x.path.startsWith(SLIDES_ROOT + '/'));
    const sel = [...picked];
    host.replaceChildren(...[
      h('h2', { class: 'section' }, 'Dateien'),
      ...loaded.errors.map((t) => h('p', { class: 'slides-err' }, t)),
      ...gone.map((x) => h('p', { class: 'slides-err' }, `Nicht mehr gefunden: ${x.path} (VL ${dayText(x.day)}) `,
        small('Eintrag entfernen', 'Zeile aus Review.md löschen', () => apply([x.path], { unassign: x.day }, 'Eintrag entfernt')))),
      sel.length ? h('div', { class: 'files-bar' }, h('strong', {}, `${sel.length} ausgewählt`),
        h('button', { type: 'button', class: 'btn small', onclick: (e) => chooseVL(e, sel) }, 'VL zuordnen …'),
        h('button', { type: 'button', class: 'btn small', onclick: () => apply(sel, { noVL: true }, `${plural(sel.length, 'Datei braucht', 'Dateien brauchen')} keine VL`) }, 'Braucht keine VL'),
        small('Aufheben', 'Auswahl aufheben', () => { picked.clear(); render(); })) : null,
      none.length || noNotes.length ? null : h('p', { class: 'hint left' }, files.length ? '✓ Alle Dateien sind einer VL zugeordnet.' : 'Keine Dateien im Folien-Ordner.'),
      section('none', 'Ohne VL', 'keinem Tag zugeordnet', none),
      section('noNotes', 'Termin ohne Mitschrieb', 'Datum erkannt, aber noch keine VL an dem Tag', noNotes),
      section('ignored', 'Braucht keine VL', 'bewusst ausgenommen', ignored, true),
    ].filter(Boolean));
  }

  return {
    update(next, vlDays) {
      const same = deck?.name === next.name && deck.slides.join() === next.slides.join();
      const wasHidden = host.hidden;
      deck = next;
      days = vlDays;
      host.hidden = !deck.slides.length;
      if (host.hidden) { run++; loaded = null; return; }
      if (!same) { loaded = null; picked.clear(); shown = ''; host.replaceChildren(); }
      render();
      if (!same || wasHidden) read(); // beim (Wieder-)Öffnen des Fachs: neue Dateien vom ILIAS-Sync
    },
    hide() { host.hidden = true; },
  };
}
