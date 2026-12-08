// Volltextsuche über Dateinamen und Inhalt – steht oben im Tab Home (createSearch), dazu Status und „Vault wechseln“.
import { h, highlighted, escapeRe } from './dom.js';
import { openCollection, isQuestionNote } from './collection.js';
import { cardBody } from './srs.js';

const MAX_HITS = 50;
const SNIPPET_BEFORE = 40;
const SNIPPET_LEN = 160;

let ui, core;
let q, hits;
// Auswahl (lang drücken bzw. Rechtsklick auf einen Treffer): Pfade, bleibt über neue Suchen hinweg bestehen
const selected = new Set();
let selectBar, selectCount;

/**
 * Volltextsuche: alle Suchwörter müssen (als Teilstring, ohne Groß-/Kleinschreibung) im Namen oder Inhalt vorkommen;
 * Treffer im Namen stehen oben. Gibt { terms, re (für highlighted), results: [Notiz] } zurück (auch für finder.js).
 */
export function findNotes(core, query) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const results = [];
  if (!terms.length) return { terms, re: null, results };
  for (const n of core.notes.values()) {
    let score = 0;
    let ok = true;
    for (const t of terms) {
      const inName = n.nameLower.includes(t);
      const pos = n.lower.indexOf(t);
      if (!inName && pos < 0) { ok = false; break; }
      if (inName) score += n.nameLower.startsWith(t) ? 150 : 100;
      if (pos >= 0) score += 1;
    }
    if (ok) results.push({ n, score });
  }
  results.sort((a, b) => b.score - a.score || a.n.nameLower.localeCompare(b.n.nameLower, 'de', { numeric: true }));
  return { terms, re: new RegExp(terms.map(escapeRe).join('|'), 'gi'), results: results.map((r) => r.n) };
}

function search() {
  const { terms, re, results } = findNotes(core, q.value);
  if (!terms.length) { hits.replaceChildren(); return; }
  const items = results.slice(0, MAX_HITS).map((n) => hitItem(n, terms, re));
  if (!results.length) {
    items.push(h('li', { class: 'empty' }, core.syncing && !core.notes.size ? 'Index wird aufgebaut …' : 'Keine Treffer.'));
  } else if (results.length > MAX_HITS) {
    items.push(h('li', { class: 'empty' }, `… und ${results.length - MAX_HITS} weitere. Suche genauer eingrenzen.`));
  }
  hits.replaceChildren(...items);
  renderSelection();
}

/**
 * Ausschnitt aus dem Inhalt (ohne Frontmatter und Tag-Zeile): um die erste Fundstelle, sonst der Anfang
 * (z. B. wenn der Suchbegriff nur im Titel oder in den Tags steht).
 */
export function snippet(n, terms) {
  const body = cardBody(n.text);
  if (!body.trim()) return '';
  const lower = body.toLowerCase();
  let pos = -1;
  for (const t of terms) {
    const p = lower.indexOf(t);
    if (p >= 0 && (pos < 0 || p < pos)) pos = p;
  }
  const start = pos < 0 ? 0 : Math.max(0, pos - SNIPPET_BEFORE);
  const s = body.slice(start, start + SNIPPET_LEN).replace(/\s+/g, ' ').trim();
  return (start > 0 ? '… ' : '') + s + (start + SNIPPET_LEN < body.length ? ' …' : '');
}

function renderSelection() {
  hits.classList.toggle('selecting', selected.size > 0);
  for (const li of hits.children) if (li.dataset.path) li.classList.toggle('selected', selected.has(li.dataset.path));
  selectBar.hidden = !selected.size;
  selectCount.textContent = `${selected.size} ausgewählt`;
}

function toggleSelect(path) {
  if (selected.has(path)) selected.delete(path); else selected.add(path);
  renderSelection();
}

function hitItem(n, terms, re) {
  let longPress = 0;
  let suppressClick = false;
  const btn = h('button', { type: 'button', class: 'hit',
    onclick: () => {
      if (suppressClick) { suppressClick = false; return; }
      if (selected.size) { toggleSelect(n.path); return; }
      // Fragen im Fragen-Editor (wie in Study), alles andere im normalen Editor
      if (!isQuestionNote(core, n) || !openCollection(ui, [n.path])) ui.openNote(n.path);
    },
    oncontextmenu: (e) => { e.preventDefault(); clearTimeout(longPress); if (!suppressClick) toggleSelect(n.path); suppressClick = false; },
    // Touch: eigener Timer, falls der Browser kein contextmenu meldet
    onpointerdown: (e) => {
      if (e.pointerType !== 'touch') return;
      clearTimeout(longPress);
      longPress = setTimeout(() => { suppressClick = true; toggleSelect(n.path); navigator.vibrate?.(15); }, 500);
    },
    onpointerup: () => clearTimeout(longPress),
    onpointercancel: () => clearTimeout(longPress),
    onpointermove: (e) => { if (Math.abs(e.movementY) > 4) clearTimeout(longPress); },
  },
  h('span', { class: 'pick', 'aria-hidden': 'true' }, '✓'),
  h('div', { class: 'name' }, highlighted(n.title, re)));
  if (n.path !== n.name) btn.append(h('div', { class: 'dir' }, n.path.slice(0, -n.name.length - 1)));
  const snip = snippet(n, terms);
  if (snip) btn.append(h('div', { class: 'snip' }, highlighted(snip, re)));
  const li = h('li', { 'data-path': n.path, class: selected.has(n.path) ? 'selected' : '' }, btn);
  return li;
}

/**
 * Suchleiste, Trefferliste und Statuszeile (Abgleich, „Zugriff erlauben“, „Vault wechseln“) für Home.
 * `onQuery(active)` meldet, ob gerade gesucht wird (dann blendet Home seinen übrigen Inhalt aus).
 * Gibt { bar, hits, footer, refresh } zurück.
 */
export function createSearch(_ui, { onQuery = () => {} } = {}) {
  ui = _ui;
  core = ui.core;
  q = h('input', {
    type: 'search', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
    enterkeyhint: 'search', placeholder: 'Suchen …', 'aria-label': 'Suchen', class: 'q',
  });
  hits = h('ol', { class: 'hits' });
  selectCount = h('span', { class: 'select-count' });
  selectBar = h('div', { class: 'select-bar', hidden: true }, h('div', {},
    selectCount,
    h('button', { type: 'button', class: 'btn small', onclick: () => {
      const paths = [...selected];
      selected.clear();
      renderSelection();
      openCollection(ui, paths);
    } }, '✎ Gemeinsam bearbeiten'),
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Auswahl aufheben', onclick: () => { selected.clear(); renderSelection(); } }, '×')));
  const status = h('span', { class: 'status-text' });
  const btnPermission = h('button', { type: 'button', class: 'link accent', hidden: true,
    onclick: () => core.hasPermission(true).catch((err) => alert(err.message)) }, 'Zugriff erlauben');

  let active = false;
  const run = () => {
    search();
    const now = !!q.value.trim();
    if (now !== active) { active = now; onQuery(active); }
  };

  let timer;
  q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 80); });
  q.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') hits.querySelector('.hit')?.click();
    if (e.key === 'Escape' && selected.size) { selected.clear(); renderSelection(); return; }
    if (e.key === 'Escape' && q.value) { q.value = ''; run(); }
  });

  let pending = false;
  core.on('change', () => {
    if (pending || !q.value.trim()) return;
    pending = true;
    requestAnimationFrame(() => { pending = false; search(); });
  });
  core.on('status', (st) => {
    status.textContent = st.text;
    btnPermission.hidden = !st.needsPermission;
  });
  status.textContent = core.statusText;

  return {
    bar: h('div', { class: 'search' }, q),
    hits: h('div', {}, hits, selectBar),
    footer: h('footer', { class: 'status' }, status, btnPermission,
      h('button', { type: 'button', class: 'link', onclick: ui.pickVault }, 'Vault wechseln')),
    refresh: run,
  };
}
