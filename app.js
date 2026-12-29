// App-Rahmen: Startseite, Tabs für Feature-Module, gemeinsamer Notiz-Editor.
import { core } from './core.js';
import home from './features/home.js';
import study from './features/study.js';
import review from './features/review.js';
import diary from './features/diary.js';
import syncTab from './features/sync.js';
import { applyTheme } from './features/theme.js';
import { createEditor } from './features/editor.js';
import { createSpell } from './features/spell.js';
import { aiCorrect } from './features/aicorrect.js';
import { createPrompts } from './features/prompts.js';
import { createTagIndex } from './features/tags.js';
import { installSlides } from './features/slides.js';
import { installFinder } from './features/finder.js';
import { autoUpdate } from './features/similar.js';

// Neue Feature-Module hier eintragen: { id, title, mount(root, ui), show?(), hide?() }
// Diary fasst Taggen und Streams zusammen (eigener Umschalter, siehe features/diary.js).
// Home ist der Startbildschirm (mit der Suche): beim Öffnen der App immer zuerst.
const FEATURES = [home, study, review, diary, syncTab];

const $ = (id) => document.getElementById(id);
const el = {
  viewStart: $('view-start'),
  unsupported: $('unsupported'),
  actions: $('actions'),
  btnOpen: $('btn-open'),
  app: $('app'),
  panels: $('panels'),
  tabs: $('tabs'),
  viewEditor: $('view-editor'),
  btnBack: $('btn-back'),
  btnSave: $('btn-save'),
  noteTitle: $('note-title'),
  notePath: $('note-path'),
  editor: $('editor'),
  toast: $('toast'),
};

let current = null; // { path, original }
let activeTab = null;
const panels = new Map();

/* ---------- gemeinsame UI-Funktionen für Module ---------- */

let toastTimer;
function toast(msg, ms = 2500) {
  el.toast.textContent = msg;
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.toast.hidden = true; }, ms);
}

let editor = null; // CodeMirror-Editor für Notizen, siehe init()
const isDirty = () => current !== null && editor.value !== current.original;

async function pickVault() {
  if (isDirty() && !confirm('Ungespeicherte Änderungen verwerfen?')) return;
  try {
    if (await core.pickVault()) showApp();
  } catch (err) {
    toast('Fehler: ' + err.message, 4000);
  }
}

async function openNote(path) {
  if (current && current.path !== path && isDirty() && !confirm('Ungespeicherte Änderungen verwerfen?')) return;
  try {
    const text = await core.read(path);
    const note = core.get(path);
    current = { path, original: text };
    el.noteTitle.textContent = note.title;
    el.notePath.textContent = path;
    editor.set(text);
    el.btnSave.disabled = true;
    el.app.hidden = true;
    el.viewEditor.hidden = false;
    window.scrollTo(0, 0);
    history.pushState({ note: path }, '');
  } catch (err) {
    if (err.name === 'NotFoundError') toast('Datei existiert nicht mehr.', 3000);
    else toast('Konnte Datei nicht öffnen: ' + err.message, 4000);
  }
}

/**
 * Öffnet einen [[Link]] wie Obsidian: Pfad ab Vault-Wurzel, sonst per Dateiname (kürzester Pfad gewinnt).
 * `#Abschnitt` wird ignoriert.
 */
function openLink(target) {
  const want = target.split('#')[0].trim().toLowerCase().replace(/\.md$/, '');
  if (!want) return;
  const notes = core.list();
  const hit = notes.find((n) => n.path.toLowerCase().replace(/\.md$/, '') === want)
    || notes.filter((n) => n.nameLower === want.split('/').at(-1)).sort((a, b) => a.path.length - b.path.length)[0];
  if (hit) openNote(hit.path); else toast(`„${target}“ nicht gefunden`);
}

/** Bild-Link (relativ zu `fromPath`) → Object-URL oder null. */
async function resolveImage(link, fromPath) {
  if (!(await core.hasPermission())) return null;
  const p = await core.resolveAttachment(link, fromPath);
  return p ? core.fileUrl(p) : null;
}

/* ---------- Bilder einfügen ---------- */

const IMAGE_DIR = 'images';
const IMAGE_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/bmp': 'bmp', 'image/avif': 'avif' };
let markdownLinks = null; // Obsidian-Einstellung „Wikilinks verwenden“ aus .obsidian/app.json

async function useMarkdownLinks() {
  if (markdownLinks == null) {
    try {
      const dir = await core.vault.getDirectoryHandle('.obsidian');
      const cfg = JSON.parse(await (await (await dir.getFileHandle('app.json')).getFile()).text());
      markdownLinks = cfg.useMarkdownLinks === true;
    } catch {
      markdownLinks = false;
    }
  }
  return markdownLinks;
}

/** Speichert ein eingefügtes Bild wie Obsidian als images/Pasted image JJJJMMTTHHMMSS.png und gibt den Link (klein) zurück. */
async function saveImage(file) {
  const ext = IMAGE_EXT[file.type] || (/\.(\w+)$/.exec(file.name || '')?.[1] ?? 'png');
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  let name = `Pasted image ${stamp}.${ext}`;
  for (let i = 1; await core.exists(`${IMAGE_DIR}/${name}`); i++) name = `Pasted image ${stamp} ${i}.${ext}`;
  await core.createFile(`${IMAGE_DIR}/${name}`, file);
  return (await useMarkdownLinks()) ? `![|small](${IMAGE_DIR}/${encodeURI(name)})` : `![[${name}|small]]`;
}

/* ---------- Korrekturvorschläge (nur Desktop: feiner Zeiger) ---------- */

const desktop = matchMedia('(hover: hover) and (pointer: fine)').matches;
const spell = desktop ? createSpell({ notes: () => core.list() }) : null;
if (spell) core.on('change', () => spell.invalidate());
const ai = desktop ? aiCorrect : null; // KI-Vorschläge per Doppelklick, ebenfalls nur am Computer
// KI-Prompts: am Computer auf markierten Text, überall über das Menü am Punkt einer Frage (Study)
const prompts = createPrompts({ notes: () => core.list() });

const tags = createTagIndex({ notes: () => core.list() }); // Tag-Vorschläge im Editor (auch auf dem Handy)
core.on('change', () => tags.invalidate());

const ui = { core, toast, openNote, openLink, resolveImage, saveImage, spell, ai, prompts, tags, desktop, pickVault, selectTab, activeTab: () => activeTab };

/* ---------- Editor ---------- */

function closeEditor() {
  current = null;
  el.viewEditor.hidden = true;
  el.app.hidden = false;
}

async function save() {
  if (!current) return;
  el.btnSave.disabled = true;
  try {
    const text = editor.value;
    await core.update(current.path, text);
    current.original = text;
    toast('Gespeichert ✓');
  } catch (err) {
    toast('Speichern fehlgeschlagen: ' + err.message, 5000);
  }
  el.btnSave.disabled = !isDirty();
}

// Bestätigung bei ungespeicherten Änderungen erfolgt im popstate-Handler.
function back() {
  if (history.state && history.state.note) history.back();
  else if (!isDirty() || confirm('Ungespeicherte Änderungen verwerfen?')) closeEditor();
}

/* ---------- Tabs ---------- */

function buildTabs() {
  for (const f of FEATURES) {
    const panel = document.createElement('section');
    panel.className = 'panel';
    panel.hidden = true;
    el.panels.append(panel);
    panels.set(f.id, panel);
    f.mount(panel, ui);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tab';
    btn.dataset.id = f.id;
    btn.textContent = f.title;
    btn.addEventListener('click', () => selectTab(f.id));
    el.tabs.append(btn);
  }
}

function selectTab(id) {
  if (id === 'tagging') id = 'diary'; // frühere eigene Tabs
  if (id === 'search') id = 'home';
  const f = FEATURES.find((x) => x.id === id) || FEATURES[0];
  if (activeTab && activeTab !== f.id) FEATURES.find((x) => x.id === activeTab)?.hide?.();
  activeTab = f.id;
  for (const [pid, panel] of panels) panel.hidden = pid !== f.id;
  for (const b of el.tabs.children) b.classList.toggle('active', b.dataset.id === f.id);
  window.scrollTo(0, 0);
  f.show?.();
}

function showApp() {
  el.viewStart.hidden = true;
  el.app.hidden = false;
  selectTab(activeTab ?? home.id); // Start immer auf Home, danach bleibt der gewählte Tab
}

/* ---------- Init ---------- */

async function init() {
  applyTheme();
  if ('serviceWorker' in navigator) {
    // Neue Version installiert (neuer Service Worker übernimmt): Hinweis, die geladene Seite ist noch die alte.
    if (navigator.serviceWorker.controller) {
      navigator.serviceWorker.addEventListener('controllerchange', () => toast('Neue Version geladen – Seite neu laden.', 8000));
    }
    navigator.serviceWorker.register('service-worker.js').catch(() => {});
  }

  if (!core.supported) {
    el.unsupported.hidden = false;
    if (!window.isSecureContext) {
      el.unsupported.querySelector('p').textContent += ' Außerdem muss die Seite über HTTPS geladen werden.';
    }
    el.viewStart.hidden = false;
    return;
  }

  el.btnOpen.addEventListener('click', pickVault);
  el.btnBack.addEventListener('click', back);
  el.btnSave.addEventListener('click', save);
  editor = createEditor({
    parent: el.editor,
    onChange: () => { el.btnSave.disabled = !isDirty(); },
    openLink,
    resolveImage: (link) => resolveImage(link, current ? current.path : ''),
    saveImage,
    spell,
    ai,
    prompt: desktop ? prompts : null,
    tags,
    notes: () => core.list(), // Strg/Cmd+K: Vorschläge für Notiz-Links
  });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 's' && current) { e.preventDefault(); save(); }
  });
  // Android-Zurück-Taste / Geste schließt die Notiz.
  window.addEventListener('popstate', () => {
    // noch in derselben Notiz (z. B. Großansicht eines Bilds geschlossen)
    if (!current || (history.state && history.state.note === current.path)) return;
    if (isDirty() && !confirm('Ungespeicherte Änderungen verwerfen?')) {
      history.pushState({ note: current.path }, '');
      return;
    }
    closeEditor();
  });
  window.addEventListener('beforeunload', (e) => { if (isDirty()) e.preventDefault(); });

  // Tab / Shift+Tab: nächster bzw. vorheriger Bereich (Home, Study, Review, Diary, Settings) – nur außerhalb von
  // Text- und Eingabefeldern (im Editor rückt Tab ein) und wenn keine Ansicht darüber offen ist
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
    const a = document.activeElement;
    if (a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable || a.closest?.('.fwin, .finder, .taskbar'))) return;
    if (el.app.hidden || !el.viewEditor.hidden || document.body.classList.contains('study-editing') ||
      document.body.classList.contains('collection-open') || document.querySelector('aside.peek, .qmenu, .ai-sheet, .ai-dialog, .meditation')) return;
    e.preventDefault();
    const ids = FEATURES.map((f) => f.id);
    const i = Math.max(0, ids.indexOf(activeTab));
    selectTab(ids[(i + (e.shiftKey ? ids.length - 1 : 1)) % ids.length]);
    a?.blur?.();
  });

  installSlides(ui); // Folien neben dem Mitschrieb
  installFinder(ui); // Suchen (⌥ Space) mit Fenstern und Taskleiste
  const known = await core.init();
  buildTabs();
  if (!known) {
    el.actions.hidden = false;
    el.viewStart.hidden = false;
    return;
  }
  showApp();
  core.setStatus(core.countLabel());
  let synced = core.syncMeta?.lastSync; // letzter Abgleich vor diesem Start
  core.sync();
  core.watchPermission();
  if (desktop) {
    // Vektoren neuer Fragen still nachberechnen, sobald der Abgleich durch ist (und beim Zurückkehren zur App)
    const updateVectors = vectorBar();
    let timer = 0;
    const later = () => { clearTimeout(timer); timer = setTimeout(updateVectors, 5000); };
    core.on('status', () => {
      if (core.syncing || core.syncMeta?.lastSync === synced) return;
      synced = core.syncMeta?.lastSync;
      later();
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) later(); });
  }
}

/**
 * Leiste oben, wenn neue Fragen Vektoren brauchen, Ollama aber nicht läuft (oder das Modell fehlt). Bleibt stehen, bis es
 * klappt oder sie geschlossen wird (dann Ruhe bis zum nächsten Start). Gibt die Funktion zum Nachberechnen zurück.
 */
function vectorBar() {
  const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls, textContent: text });
  const bar = el('div', 'perm-bar info', '');
  bar.hidden = true;
  bar.setAttribute('role', 'status');
  const text = el('span', '', '');
  const retry = el('button', 'btn small', 'Nochmal versuchen');
  const close = el('button', 'icon-btn', '×');
  close.setAttribute('aria-label', 'Hinweis schließen');
  let closed = false;
  const run = async () => {
    const res = await autoUpdate(core);
    if (!res) return;
    const n = res.missing === 1 ? '1 neue Frage hat' : `${res.missing} neue Fragen haben`;
    text.textContent = (/nicht erreichbar/.test(res.error) ? 'Ollama läuft nicht' : res.error) + ` – ${n} noch keine verwandten Fragen.`;
    bar.hidden = !res.error || closed;
  };
  retry.addEventListener('click', async () => {
    retry.disabled = true;
    await run();
    retry.disabled = false;
    if (bar.hidden) toast('Neue Fragen berechnet ✓');
  });
  close.addEventListener('click', () => { closed = true; bar.hidden = true; });
  bar.append(text, retry, close);
  document.body.prepend(bar);
  return run;
}

/**
 * Leiste oben, sobald der Vault-Zugriff fehlt (überall sichtbar, auch im VL-Editor): Ohne Zugriff kann nichts
 * gespeichert werden, und fragen darf der Browser nur nach einem Klick.
 */
function permissionBar() {
  const bar = document.createElement('div');
  bar.className = 'perm-bar';
  bar.hidden = true;
  bar.setAttribute('role', 'alert');
  const text = document.createElement('span');
  text.textContent = 'Kein Zugriff mehr auf den Vault – Speichern geht erst wieder nach dem Erlauben.';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn small';
  btn.textContent = 'Zugriff erlauben';
  btn.addEventListener('click', async () => {
    try {
      if (await core.hasPermission(true)) toast('Zugriff erlaubt ✓');
      else toast('Zugriff wurde nicht erlaubt.', 4000);
    } catch (err) { toast(err.message, 6000); }
  });
  bar.append(text, btn);
  document.body.prepend(bar);
  core.on('status', () => {
    bar.hidden = !core.needsPermission && !core.fsStuck;
    text.textContent = core.fsStuck
      ? 'Der Browser antwortet beim Dateizugriff nicht mehr – Speichern geht nicht. Text kopieren, dann Chrome ganz beenden (⌘Q, alle Fenster) und neu starten.'
      : 'Kein Zugriff mehr auf den Vault – Speichern geht erst wieder nach dem Erlauben.';
    btn.hidden = core.fsStuck;
  });
}
permissionBar();

/**
 * Was beim Start und Abgleich gerade passiert, als dünne Linie mit kleinem Label oben in der Mitte – in jedem Tab, damit
 * man währenddessen schon im Review oder in Study weiterarbeiten kann (auf Home steht der Stand zusätzlich unten).
 */
function syncPill() {
  const pill = document.createElement('div');
  pill.className = 'sync-pill';
  pill.hidden = true;
  pill.setAttribute('role', 'status');
  const label = document.createElement('span');
  const bar = document.createElement('span');
  bar.className = 'sync-pill-bar';
  const fill = document.createElement('span');
  bar.append(fill);
  pill.append(label, bar);
  document.body.append(pill);
  let timer = 0;   // Verzögerung bis zum Einblenden
  let clock = 0;   // Sekundenzähler, solange sichtbar
  let kind = '';   // Schritt ohne Zahlen: beginnt ein neuer, zählen die Sekunden von vorn
  let since = 0;
  const render = () => {
    const pr = core.syncProgress;
    const s = Math.floor((Date.now() - since) / 1000);
    // Dauert ein Schritt ohne bekannten Umfang länger, zeigen die Sekunden, dass es weitergeht
    label.textContent = core.step + (!pr && s >= 2 ? ` · ${s} s` : '');
    bar.classList.toggle('indeterminate', !pr);
    fill.style.width = pr ? `${pr.total ? (pr.done / pr.total) * 100 : 100}%` : '';
  };
  core.on('status', ({ step }) => {
    if (!step) {
      clearTimeout(timer);
      clearInterval(clock);
      timer = clock = 0;
      kind = '';
      pill.hidden = true;
      return;
    }
    const k = step.replace(/\d+/g, '');
    if (k !== kind) { kind = k; since = Date.now(); }
    if (!pill.hidden) { render(); return; }
    // ganz kurze Abgleiche nicht aufblitzen lassen
    timer ||= setTimeout(() => {
      timer = 0;
      if (!core.step) return;
      render();
      pill.hidden = false;
      clock = setInterval(render, 1000);
    }, 250);
  });
}
syncPill();

init();
