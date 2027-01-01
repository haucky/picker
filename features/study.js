// Feature: Vorlesungen durcharbeiten. Stapel aus Review.md → VLs (Datum) → alle TILs einer VL als ein
// Fließtext-Dokument („Frage?“-Zeile + Inhalt). Speichern ändert, legt an und verschiebt in den Papierkorb.
import { relink, relinkNotes } from './rename.js';
import { h, stableView, copyQuestionLink } from './dom.js';
import { createQuestionEditor, createIssues, questionLines, popMenu, closeMenu } from './qeditor.js';
import { createConflicts } from './conflicts.js';
import { attachLecture, detachLecture, jumpToTranscript, hasTranscript } from './lecture.js';
import { parseFrontmatter, setFrontmatterFields } from '../core.js';
import { printVL, exportName, withoutTodos } from './export.js';
import { openDiagramDialog, openTimelineDialog, isTimelineTitle } from './aidiagram.js';
import { keepBackup, getBackup, dropBackup, backupTime, createSteps } from './backup.js';
import { bindDeckMenu } from './deckmenu.js';
import { setSlidesContext, toggleSlides, refreshSlideList, openSlideFile, fileLabel } from './slides.js';
import { acceptFiles, createFilesPanel, filesOfDay } from './slidefiles.js';
import { createVLCheck, sharedSuggestions, describe } from './vlcheck.js';
import { createSwarm } from './swarm.js';
import {
  CONFIG_PATH, parseDecks, inDeck, isConfig, today, dayToGerman, reviewState, nextReviewState, countStates, setVLTitle,
  srState, resetLearning, addDeck, tagFromName, isKeep, dayToIso, isoToDay, isOff, switchOff, switchOn,
} from './srs.js';
import {
  todos, todoItems, todoText, groupByDay, dayOfNote, PRIO_LABEL, buildDoc, parseDoc, planSave, roundtripIssues, baseTags, parseQuestion, parseDayLine,
  applyMerge,
} from './studydoc.js';

const DRAFT_PREFIX = 'study-draft:';
const WRITTEN_FIELD = 'written'; // Frontmatter: wann die Frage im VL-Editor getippt wurde (z. B. für die Stelle im Transkript)

/** Ortszeit als 2026-12-09T10:14:32 (ohne Zeitzone, wie Obsidian-Datumsfelder). */
function localStamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
const SAVE_TIMEOUT = 30000; // ms je Dateizugriff beim Speichern

let ui, core, root;
let listEl, editEl, listView;
let filesPanel;          // Dateien ohne VL unter der VL-Liste eines Fachs
let deckIndex = null;   // geöffneter Stapel (Index in decks())
let ed = null;          // offener VL-Editor, siehe openVL()
let busy = false;
let filter = '';        // Tippen in der Fächer- bzw. VL-Liste filtert (nur Anzeige, Reihenfolge bleibt)
let firstMatch = null;  // öffnet den markierten Treffer (Enter): firstMatch(index)
let active = 0;         // markierter Treffer (↑/↓), 0 = erster
let kbdNav = false;     // ohne Filter erscheint die Markierung erst mit dem ersten Pfeil
let deckPushed = false; // hat das geöffnete Fach einen eigenen Verlaufseintrag (openDeck)?
let markDeck = null;    // nach Esc aus dem Editor: dieses Fach in der Übersicht markieren
let matchCount = 0;
let swarm;              // alle VLs des Fachs abgehakt: die goldenen ✦ schwirren frei herum
let suggestions;         // offene Vorschläge von Claude je VL (Picker/KI/)
let suggestionsAt = 0;  // wann zuletzt nachgesehen
const SUGGEST_EVERY = 15000;

/* ---------- Daten ---------- */

function decks() {
  const cfg = core.list().find((n) => isConfig(n.path));
  return cfg ? parseDecks(cfg.text) : [];
}

/** Titel einer VL in Review.md setzen (leer = entfernen) – sofort gespeichert, unabhängig vom VL-Editor. */
async function saveVLTitle(deck, day, title) {
  const cfg = core.list().find((n) => isConfig(n.path));
  if (!cfg || day == null) return;
  try {
    await core.update(cfg.path, (text) => setVLTitle(text, deck.name, day, title));
    if (title.trim()) deck.titles.set(day, title.trim()); else deck.titles.delete(day);
  } catch (err) {
    ui.toast('Titel nicht gespeichert: ' + err.message, 4000);
  }
}

function dayLabel(day) {
  if (day == null) return 'Ohne Datum';
  const wd = new Date(day * 864e5).toLocaleDateString('de-DE', { weekday: 'short', timeZone: 'UTC' });
  return `${wd} ${dayToGerman(day)}`;
}

/** Kurz für enge Kopfzeilen: „Mi 14.10.“ (ohne Jahr). */
function shortDay(day) {
  if (day == null) return 'Ohne Datum';
  return dayLabel(day).replace(/(\d{2}\.\d{2}\.)\d{4}$/, '$1');
}

const countTodos = (notes) => notes.reduce((s, n) => s + todos(n.text).length, 0);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function todoBadge(n) {
  return n ? h('span', { class: 'todo-badge' }, plural(n, 'Todo', 'Todos')) : null;
}

const STATE_LABEL = { open: 'offen', ready: 'bereit', skip: 'nicht abfragen', attention: 'überarbeiten' };

/** Kleiner Stern, der wie eine Fee herumhüpft und Sternenstaub verliert (eigener Takt je Eintrag). */
let fairySeed = 0;
function fairy() {
  // fester Takt pro Position (nicht zufällig), damit ein Neuzeichnen ohne Änderung die Liste nicht austauscht
  const n = ++fairySeed;
  const delay = (max) => `${-(((n * 0.618034 * max) % max)).toFixed(2)}s`;
  const dust = [[-7, 5], [6, 7], [-2, 9]].map(([dx, dy]) =>
    h('span', { class: 'fairy-dust', style: `--dx: ${dx}px; --dy: ${dy}px; animation-delay: ${delay(2.5)}` }));
  return h('span', { class: 'fairy', 'aria-label': 'alles bearbeitet' },
    ...dust, h('span', { class: 'fairy-star', style: `animation-delay: ${delay(5)}` }, '✦'));
}

/** Keine offenen oder roten Fragen mehr (alle bereit oder nicht abfragen)? Dann wird der Eintrag hervorgehoben. */
const allSet = (notes) => notes.length > 0 && countStates(notes).open === 0 && countStates(notes).attention === 0;

/** Review-Status der Fragen: schmaler Balken (rot/bereit/offen/nicht abfragen) plus „N rot“, „N offen“ bzw. ✦. */
function stateBar(deck, notes, done = false) {
  if (!notes.length) return null;
  const c = countStates(notes);
  const title = `${c.open} offen · ${c.ready} bereit · ${c.skip} nicht abfragen` + (c.attention ? ` · ${c.attention} überarbeiten (rot)` : '');
  return h('span', { class: 'state-info', title },
    c.attention ? h('span', { class: 'state-att-count' }, `${c.attention} rot`) : null,
    c.open ? h('span', { class: 'state-open-count' }, `${c.open} offen`) : c.attention || done ? null : fairy(),
    h('span', { class: 'state-bar' }, ...['attention', 'ready', 'open', 'skip'].filter((k) => c[k])
      .map((k) => h('span', { class: 'state-seg ' + k, style: `flex-grow: ${c[k]}` }))));
}

/* ---------- Vorschläge von Claude und „abgehakt“ ---------- */

/** Nachsehen, was in Picker/KI/ liegt (höchstens alle 15 s, mit `force` sofort); bei Neuem die Liste neu zeichnen. */
async function loadSuggestions(force = false) {
  if (!force && Date.now() - suggestionsAt < SUGGEST_EVERY) return;
  suggestionsAt = Date.now();
  const changed = await suggestions.load();
  if (!suggestions.ready) suggestionsAt = 0; // noch kein Zugriff auf den Vault
  if (changed && !ed && !root.hidden) listView.request(renderList);
}

/** Vorschläge zu einer VL (Gruppe aus groupByDay), null = noch nicht gelesen. */
function suggestionsFor(deck, g) {
  const s = suggestions.get(deck, g.day, g.notes.map((n) => `${n.path}:${n.mtime}:${n.size}`).join('|'),
    () => buildDoc(g.notes, baseTags(g.notes.map((n) => n.text), deck.tag, g.day)));
  // Claudes Antworten auf Fragen an einzelnen Karten: ungelesen oder mit offenen Änderungen (zu finden auf Home)
  const own = new Set(g.notes.map((n) => n.path));
  const cards = s ? suggestions.cards().filter((c) => own.has(c.note.path)).flatMap((c) => [...(c.unread ? [{ art: 'kartenantwort' }] : []), ...c.open]) : [];
  return cards.length ? { ...s, open: [...s.open, ...cards] } : s;
}

/** VL abgehakt: alle Fragen bereit (oder „nicht abfragen“), kein Todo, kein offener Vorschlag und keine laufende Anfrage. */
function vlDone(deck, g) {
  if (!allSet(g.notes) || isOff(g.notes) || countTodos(g.notes)) return false;
  const s = suggestionsFor(deck, g);
  return !!s && !s.open.length && ['nie', 'aus', 'fertig'].includes(s.status);
}

/** Steht die Klausur noch an? */
const examAhead = (deck) => deck.exam != null && deck.exam >= today();

/** „🎓 26.01.2027 · in 28 Tagen“ */
function examBadge(deck) {
  if (!examAhead(deck)) return null;
  const n = deck.exam - today();
  return h('div', { class: 'exam-hint' }, `🎓 ${dayToGerman(deck.exam)} · ${n === 0 ? 'heute' : n === 1 ? 'morgen' : `in ${n} Tagen`}`);
}

/** VLs, die zählen (ohne ausgeschaltete). */
const activeVLs = (groups) => groups.filter((g) => !isOff(g.notes));

const countActive = (notes) => notes.filter((n) => reviewState(n.text) === 'ready').length;

/** Rechtsklick (Handy: lang drücken) auf eine VL: ein- bzw. ausschalten; bei schon aktiven Fragen mit der Wahl, was mit ihnen passiert. */
function vlMenu(deck, g, e) {
  if (!g.notes.length) return;
  e.preventDefault();
  const n = countActive(g.notes);
  const item = (label, keep) => h('button', { type: 'button', class: 'qmenu-item', role: 'menuitem', onclick: () => { closeMenu(); toggleVL(deck, g, keep); } }, label);
  popMenu({ left: e.clientX, top: e.clientY, bottom: e.clientY }, (box) => box.replaceChildren(
    h('div', { class: 'qmenu-label' }, dayLabel(g.day)),
    ...(isOff(g.notes) ? [item('VL wieder einschalten', false)] : !n ? [item('VL ausschalten', false)]
      : [item(`VL ausschalten, auch ${n === 1 ? 'die aktive Frage' : `die ${n} aktiven Fragen`}`, false), item(`VL ausschalten, ${n === 1 ? 'aktive Frage' : 'aktive Fragen'} im Review lassen`, true)])));
}

/** Ganze VL aus- bzw. einschalten: alle Fragen „nicht abfragen“ (mit `keepActive` ohne die bereiten) bzw. zurück auf ihren Status von vorher. */
async function toggleVL(deck, g, keepActive = false) {
  if (busy) return;
  if (loadDraft(draftKey(deck, g.day))) { ui.toast('In dieser VL ist noch ein ungespeicherter Entwurf – erst öffnen und speichern', 4000); return; }
  const off = isOff(g.notes);
  busy = true;
  let failed = null;
  for (const n of g.notes) {
    try { await core.update(n.path, (text) => (off ? switchOn(text) : switchOff(text, keepActive))); } catch (err) { failed = err; break; }
  }
  busy = false;
  renderList();
  listView.flush();
  if (failed) ui.toast('Nicht alle Fragen geändert: ' + failed.message, 5000);
  else ui.toast(`VL vom ${dayLabel(g.day)} ${off ? 'wieder eingeschaltet' : keepActive ? 'ausgeschaltet – aktive Fragen bleiben im Review' : 'ausgeschaltet – ihre Fragen werden nicht abgefragt'}`, 3500);
}

const RUNNING = { angefragt: 'angefragt', arbeitet: 'arbeitet …', fehler: 'Fehler' };

/** „✦ 12 Vorschläge“ (Tooltip: welche) bzw. ob Claude noch an einer Anfrage sitzt; für ein Fach die Summe seiner VLs. */
function suggestBadge(deck, groups) {
  const all = groups.map((g) => suggestionsFor(deck, g)).filter(Boolean);
  const open = all.flatMap((s) => s.open);
  const run = all.find((s) => RUNNING[s.status]);
  return [
    open.length ? h('span', { class: 'ki-badge', title: 'Noch nicht entschieden: ' + describe(open) }, '✦ ' + plural(open.length, 'Vorschlag', 'Vorschläge')) : null,
    run ? h('span', { class: 'ki-badge run', title: 'Anfrage an Claude' }, '✦ ' + RUNNING[run.status]) : null,
  ];
}

/** Goldene Fee, die aufgeregt über den ganzen Eintrag flirrt (abgehakt); wie fairy() mit festem Takt je Eintrag. */
function goldFairy() {
  const n = ++fairySeed;
  const delay = (max) => `${-(((n * 0.618034 * max) % max)).toFixed(2)}s`;
  return h('span', { class: 'gold-sky', role: 'img', 'aria-label': 'abgehakt' },
    h('span', { class: 'gold-fly', style: `animation-delay: ${delay(11)}` },
      ...[[-9, 6], [8, 9], [-3, 12], [5, -8]].map(([dx, dy]) => h('span', { class: 'fairy-dust', style: `--dx: ${dx}px; --dy: ${dy}px; animation-delay: ${delay(2.5)}` })),
      h('span', { class: 'fairy-star' }, '✦')));
}

/** Fortschritt eines Fachs oben in seiner VL-Liste: „5 von 13 VLs abgehakt“ mit Balken, am Ziel ein goldener Kasten. */
function progressBox(done, total) {
  if (total && done === total) {
    return h('div', { class: 'deck-trophy' }, h('span', { class: 'trophy', 'aria-hidden': 'true' }, '🏆'),
      h('div', {}, h('strong', {}, 'Alles abgehakt!'), h('div', { class: 'deck-sub' }, 'Keine offenen Fragen, Todos und Vorschläge – ab jetzt nur noch Karten reviewen.')));
  }
  return h('div', { class: 'deck-progress' }, h('span', {}, `${done} von ${plural(total, 'VL', 'VLs')} abgehakt`),
    h('span', { class: 'progress-bar' }, h('span', { style: `width: ${(100 * done) / total}%` })));
}

/** Nach dem Schließen einer VL: Vorschläge neu lesen und feiern, wenn sie (oder das ganze Fach) gerade fertig geworden ist. */
async function afterClose({ deck, day, wasDone }, written) {
  await Promise.resolve(written).catch(() => {});
  await loadSuggestions(true);
  if (wasDone !== false) return;
  const groups = groupByDay(core.list(), deck);
  const g = groups.find((x) => x.day === day);
  if (!g || !vlDone(deck, g)) return;
  ui.toast(deck.exam != null && activeVLs(groups).every((x) => vlDone(deck, x)) ? `🏆 ${deck.name}: alles abgehakt! Ab jetzt nur noch Karten reviewen.` : `🏆 VL vom ${dayLabel(day)} abgehakt`, 5000);
}

/** Schwarm an, wenn jede VL des Fachs abgehakt oder ausgeschaltet ist: ab den Stellen, an denen die ✦ gerade fliegen. */
function letSwarm(on) {
  if (on) swarm.start([...listEl.querySelectorAll('.gold-fly')].map((el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }));
  else swarm.stop();
  listEl.classList.toggle('swarming', swarm.running);
}

/* ---------- Übersicht: Stapel ---------- */

const matches = (text) => !filter || text.toLowerCase().includes(filter.toLowerCase());

/** Hinweis über der gefilterten Liste: „🔎 soz · 2 von 7 ✕“. */
function filterBar(shown, total) {
  return h('div', { class: 'type-filter' }, h('span', { 'aria-hidden': 'true' }, '🔎 '), h('strong', {}, filter),
    h('span', { class: 'muted' }, ` · ${shown} von ${total}` + (shown ? ' · ↑/↓ wählen, Enter öffnet' : '')),
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Filter aufheben', onclick: () => setFilter('') }, '×'));
}

function setFilter(value) {
  filter = value;
  active = 0;
  kbdNav = false;
  renderList();
}

/** Markierung mit ↑/↓ verschieben (bleibt in der Liste). */
function moveActive(delta) {
  if (!matchCount) return;
  if (!filter && !kbdNav) { kbdNav = true; active = delta > 0 ? 0 : matchCount - 1; } // erster Pfeil: Markierung erscheint
  else active = Math.max(0, Math.min(matchCount - 1, active + delta));
  renderList();
  requestAnimationFrame(() => listEl.querySelector('.deck.kbd-active')?.scrollIntoView({ block: 'nearest' }));
}

const activeCls = (k) => ((filter || kbdNav) && k === active ? ' kbd-active' : '');

function renderList() {
  if (ed) return;
  firstMatch = null;
  fairySeed = 0;
  loadSuggestions();
  const ds = decks();
  const notes = core.list();
  if (deckIndex != null && !ds[deckIndex]) deckIndex = null;
  if (deckIndex != null) { renderDeck(ds[deckIndex], notes); return; }
  filesPanel.hide();
  letSwarm(false);

  const children = [h('header', { class: 'bar' }, h('h1', {}, 'Study'))];
  if (!core.notes.size) {
    children.push(h('p', { class: 'hint left' }, core.syncing ? 'Index wird aufgebaut …' : 'Keine Notizen.'));
  } else if (!ds.length) {
    children.push(h('p', { class: 'hint left' },
      `Die Fächer stehen in ${CONFIG_PATH}. Dort ist noch keins mit „tag:“ eingetragen – leg eins an:`));
    newDeckOpen = true;
  } else {
    // Fächer mit Klausur zuerst (die nächste oben), der Rest wie in Review.md
    const shown = ds.map((d, i) => ({ d, i })).filter(({ d }) => matches(d.name + ' #' + d.tag))
      .sort((a, b) => (examAhead(a.d) ? a.d.exam : Infinity) - (examAhead(b.d) ? b.d.exam : Infinity) || a.i - b.i);
    if (markDeck != null && !filter) { kbdNav = true; active = Math.max(0, shown.findIndex((x) => x.i === markDeck)); }
    markDeck = null;
    if (filter) children.push(filterBar(shown.length, ds.length));
    matchCount = shown.length;
    if (active >= shown.length) active = Math.max(0, shown.length - 1);
    if (shown.length) firstMatch = (k) => openDeck(shown[k].i);
    else if (filter) children.push(h('p', { class: 'hint left' }, `Kein Fach passt zu „${filter}“.`));
    children.push(h('ul', { class: 'decks' }, ...shown.map(({ d, i }, k) => {
      const groups = groupByDay(notes, d);
      const all = groups.flatMap((g) => g.notes);
      const on = activeVLs(groups);
      const done = on.filter((g) => vlDone(d, g)).length;
      const complete = d.exam != null && done > 0 && done === on.length; // Fortschritt und Gold nur mit Klausur
      return bindDeckMenu(h('li', { title: 'Rechtsklick: Klausur, neue Karten pro Tag …' }, h('button', { type: 'button', class: 'deck' + (complete ? ' finished' : allSet(all) ? ' all-set' : '') + activeCls(k), onclick: () => openDeck(i) },
        h('div', { class: 'deck-main' },
          h('div', { class: 'deck-title' }, d.name),
          examBadge(d),
          h('div', { class: 'deck-sub' }, '#' + d.tag + (d.exam != null && done && !complete ? ` · ${done} von ${on.length} abgehakt` : ''))),
        h('div', { class: 'deck-counts' },
          todoBadge(countTodos(on.flatMap((g) => g.notes))),
          ...suggestBadge(d, on),
          stateBar(d, all, complete),
          h('span', { class: 'muted' }, `${plural(groups.filter((g) => g.day != null).length, 'VL', 'VLs')} · ${plural(all.length, 'Frage', 'Fragen')}`)), complete ? goldFairy() : null)), ui, d);
    })));
  }
  if (core.notes.size && !filter) children.push(newDeckOpen ? newDeckForm(ds) : h('div', { class: 'study-config' },
    h('button', { type: 'button', class: 'link', onclick: () => { newDeckOpen = true; renderList(); } }, '+ Neues Fach'),
    configPath() ? h('button', { type: 'button', class: 'link', onclick: () => ui.openNote(configPath()) }, `${CONFIG_PATH} bearbeiten`) : null));
  listView.show(children);
}

let newDeckOpen = false;
const configPath = () => core.list().find((n) => isConfig(n.path))?.path || null;

/** „+ Neues Fach“: Name und Tag (Vorschlag aus dem Namen) → neuer Abschnitt in Review.md. */
function newDeckForm(ds) {
  const name = h('input', { type: 'text', class: 'nd-name', placeholder: 'Name, z. B. Datenbanken WS26', 'aria-label': 'Name des Fachs' });
  const tag = h('input', { type: 'text', class: 'nd-tag', placeholder: '#uni/datenbanken-ws26', 'aria-label': 'Tag' });
  const msg = h('div', { class: 'nd-msg muted' }, 'Fragen mit diesem Tag (oder einem Untertag) gehören zum Fach.');
  let tagTouched = false;
  name.addEventListener('input', () => { if (!tagTouched) tag.value = tagFromName(name.value) ? '#' + tagFromName(name.value) : ''; });
  tag.addEventListener('input', () => { tagTouched = true; });
  const cancel = () => { newDeckOpen = false; renderList(); };
  const ok = async () => {
    const n = name.value.replace(/\s+/g, ' ').trim();
    const t = tag.value.trim().replace(/^#/, '');
    if (!n) { msg.textContent = 'Bitte einen Namen eingeben.'; name.focus(); return; }
    if (ds.some((d) => d.name.toLowerCase() === n.toLowerCase())) { msg.textContent = `„${n}“ gibt es schon.`; name.focus(); return; }
    if (!/^[\p{L}\p{N}_\-/]+$/u.test(t) || /^\d+$/.test(t)) { msg.textContent = 'Tag: nur Buchstaben, Ziffern, - _ / (z. B. #uni/dbs).'; tag.focus(); return; }
    try {
      if (configPath()) await core.update(configPath(), (text) => addDeck(text, n, t));
      else await core.create(CONFIG_PATH, addDeck('# Review\n', n, t));
    } catch (err) {
      msg.textContent = 'Speichern fehlgeschlagen: ' + err.message;
      return;
    }
    newDeckOpen = false;
    document.activeElement?.blur();
    ui.toast(`Fach „${n}“ angelegt (#${t})`);
    renderList();
  };
  const keys = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); ok(); }
    if (e.key === 'Escape') { e.preventDefault(); cancel(); }
  };
  name.addEventListener('keydown', keys);
  tag.addEventListener('keydown', keys);
  setTimeout(() => name.focus());
  return h('div', { class: 'new-deck' }, h('strong', {}, 'Neues Fach'), name, tag, msg,
    h('div', { class: 'btn-row' },
      ds.length ? h('button', { type: 'button', class: 'btn small', onclick: cancel }, 'Abbrechen') : null,
      h('button', { type: 'button', class: 'btn small', onclick: ok }, 'Anlegen')));
}

/* ---------- Stapel: VLs und Todos ---------- */

function openDeck(i) {
  pastOpen = false;
  deckIndex = i;
  deckPushed = true;
  filter = ''; kbdNav = false; active = 0;
  history.pushState({ study: 'deck' }, '');
  window.scrollTo(0, 0);
  renderList();
}

function renderDeck(deck, notes) {
  const groups = groupByDay(notes, deck);
  const day = today();
  const hasToday = groups.some((g) => g.day === day);
  const children = [
    h('header', { class: 'bar' },
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Zurück', onclick: leave }, '←'),
      h('h1', { class: 'ellipsis' }, deck.name)),
  ];
  if (hasToday) {
    children.push(h('button', { type: 'button', class: 'btn', onclick: (e) => openVL(deck, day, null, e.currentTarget) },
      `Heutige VL öffnen (${dayToGerman(day)})`));
  } else {
    // optionaler Titel direkt daneben – leer lassen und einfach anlegen geht wie bisher
    const titleIn = h('input', { type: 'text', class: 'filter vl-title-input', placeholder: 'Titel (optional)', 'aria-label': 'Titel der neuen VL (optional)' });
    const create = async (btn) => {
      if (titleIn.value.trim()) await saveVLTitle(deck, day, titleIn.value);
      openVL(deck, day, null, btn);
    };
    const btn = h('button', { type: 'button', class: 'btn', onclick: (e) => create(e.currentTarget) }, `+ Neue VL heute (${dayToGerman(day)})`);
    titleIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); create(btn); } });
    children.push(h('div', { class: 'vl-new' }, btn, titleIn));
  }
  children.push(pastVL(deck, groups));
  const on = activeVLs(groups);
  if (deck.exam != null && suggestions.ready && on.length && !filter) children.push(progressBox(on.filter((g) => vlDone(deck, g)).length, on.length));

  const open = [];
  for (const g of on) {
    for (const n of g.notes) for (const { text: t, prio } of todoItems(n.text)) open.push({ g, n, t, prio });
  }
  open.sort((a, b) => b.prio - a.prio); // wichtigste zuerst, sonst wie bisher (stabil)
  if (open.length && !filter) {
    children.push(h('h2', { class: 'section' }, `Offene Todos (${open.length})`),
      h('ul', { class: 'todo-list' }, ...open.map(({ g, n, t, prio }) => h('li', {},
        h('button', { type: 'button', class: 'todo-item', onclick: (e) => openVL(deck, g.day, { title: n.title, todo: t }, e.currentTarget) },
          h('span', { class: 'todo-text prio-' + prio }, prio > 1 ? h('span', { class: 'prio-tag' }, PRIO_LABEL[prio]) : null, t || '(ohne Text)'),
          h('span', { class: 'todo-where' }, `${dayLabel(g.day)} · ${n.title}?`))))));
  }

  const shown = groups.filter((g) => matches(`${dayLabel(g.day)} ${deck.titles.get(g.day) || ''}`));
  if (filter) children.splice(1, 0, filterBar(shown.length, groups.length));
  matchCount = shown.length;
  if (active >= shown.length) active = Math.max(0, shown.length - 1);
  if (shown.length) firstMatch = (k) => openVL(deck, shown[k].day, null);
  children.push(h('h2', { class: 'section' }, 'Vorlesungen'));
  if (!groups.length) children.push(h('p', { class: 'hint left' }, `Noch keine Notizen mit #${deck.tag}.`));
  else if (!shown.length) children.push(h('p', { class: 'hint left' }, `Keine VL passt zu „${filter}“.`));
  // Balken „heute“: darüber liegen künftige VLs (nur, wenn es welche gibt)
  const ahead = shown.filter((g) => g.day != null && g.day > day).length;
  const rows = shown.map((g, k) => h('li', { class: 'deck-row' + (isOff(g.notes) ? ' off' : ''), title: 'Rechtsklick: VL aus-/einschalten', oncontextmenu: (e) => vlMenu(deck, g, e) },
    h('button', { type: 'button', class: 'deck' + (isOff(g.notes) ? '' : vlDone(deck, g) ? ' finished' : allSet(g.notes) ? ' all-set' : '') + activeCls(k), onclick: (e) => openVL(deck, g.day, null, e.currentTarget) },
      h('div', { class: 'deck-main' },
        h('div', { class: 'deck-title' }, dayLabel(g.day),
          deck.titles.get(g.day) ? h('span', { class: 'vl-title' }, ' · ' + deck.titles.get(g.day)) : null),
        h('div', { class: 'deck-sub' }, plural(g.notes.length, 'Frage', 'Fragen'))),
      isOff(g.notes) ? h('div', { class: 'deck-counts' }, h('span', { class: 'ki-badge run' }, 'aus' + (countActive(g.notes) ? ` · ${countActive(g.notes)} aktiv` : '')))
        : h('div', { class: 'deck-counts' }, todoBadge(countTodos(g.notes)), ...suggestBadge(deck, [g]), stateBar(deck, g.notes, vlDone(deck, g))), vlDone(deck, g) ? goldFairy() : null)));
  if (ahead) rows.splice(ahead, 0, h('li', { class: 'vl-now', title: 'Darüber: VLs in der Zukunft' }, 'heute'));
  children.push(h('ul', { class: 'decks' }, ...rows));
  listView.show(children);
  if (!filter) letSwarm(on.length > 0 && on.every((g) => vlDone(deck, g))); // beim Filtern fliegen sie einfach weiter
  if (filter) filesPanel.hide(); else filesPanel.update(deck, groups.map((g) => g.day));
}

/**
 * Vorschlag für eine VL an einem anderen Tag: letzte gehaltene VL + häufigster Abstand zwischen den bisherigen VLs
 * (bei Gleichstand der kleinere); gibt es die schon, die nächste freie – auch in der Zukunft. Ohne Rhythmus: gestern.
 */
export function suggestDay(days, day = today()) {
  const has = new Set(days);
  const ds = [...has].filter((d) => d != null && d < day).sort((a, b) => a - b);
  if (ds.length < 2) return day - 1;
  const count = new Map();
  for (let i = 1; i < ds.length; i++) { const d = ds[i] - ds[i - 1]; count.set(d, (count.get(d) || 0) + 1); }
  const delta = [...count].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
  let s = ds[ds.length - 1] + delta;
  while (has.has(s)) s += delta;
  return s;
}

const PLACEHOLDER_RE = /^Was sind die Inhalte der VL .*\(\d\d\.\d\d\.\d{4}\)$/;

/** Neue VL gleich mit einer Platzhalter-Frage speichern: Ohne Frage stünde sie nicht in der Liste. */
async function createVL(deck, day, title, btn) {
  if (busy) return;
  if (title.trim() && !deck.titles.get(day)) await saveVLTitle(deck, day, title);
  await openVL(deck, day, null, btn);
  if (!ed || ed.day !== day || ed.cm.value.trim()) return; // es gibt schon Text (Entwurf)
  const name = (deck.titles.get(day) || deck.name).replace(/[\\/:*"<>|?#^[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 110).trim();
  ed.cm.set(`Was sind die Inhalte der VL ${name} (${dayToGerman(day)})?\n`);
  update();
  await save();
}

let pastOpen = false;

/** Dezenter Link „VL an anderem Tag anlegen …“ → Datum (vorgeschlagen, auch in der Zukunft), Titel (optional), Anlegen/Öffnen. */
function pastVL(deck, groups) {
  const wrap = h('div', { class: 'vl-past' });
  const show = () => {
    if (!pastOpen) {
      wrap.replaceChildren(h('button', { type: 'button', class: 'link vl-past-link', onclick: () => { pastOpen = true; show(); } }, 'VL an anderem Tag anlegen …'));
      return;
    }
    const existing = new Set(groups.map((g) => g.day));
    const dateIn = h('input', { type: 'date', class: 'filter vl-past-date', value: dayToIso(suggestDay([...existing])), 'aria-label': 'Datum der VL' });
    const titleIn = h('input', { type: 'text', class: 'filter vl-title-input', placeholder: 'Titel (optional)', 'aria-label': 'Titel der VL (optional)' });
    const btn = h('button', { type: 'button', class: 'btn small' });
    const msg = h('span', { class: 'hint left vl-past-msg' });
    const sync = () => {
      const d = isoToDay(dateIn.value);
      const has = d != null && existing.has(d);
      btn.textContent = has ? 'Öffnen' : 'Anlegen';
      titleIn.hidden = has;
      msg.textContent = d == null ? '' : has ? `Am ${dayToGerman(d)} gibt es schon eine VL${deck.titles.get(d) ? ' („' + deck.titles.get(d) + '“)' : ''}.` : '';
      btn.disabled = d == null;
    };
    const go = async () => {
      const d = isoToDay(dateIn.value);
      if (d == null) return;
      pastOpen = false;
      if (!existing.has(d) && d > today()) { createVL(deck, d, titleIn.value, btn); return; } // vorbereitet: soll in der Liste stehen
      if (!existing.has(d) && titleIn.value.trim()) await saveVLTitle(deck, d, titleIn.value);
      openVL(deck, d, null, btn);
    };
    btn.onclick = go;
    dateIn.addEventListener('input', sync);
    const keys = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); go(); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); pastOpen = false; show(); }
    };
    dateIn.addEventListener('keydown', keys);
    titleIn.addEventListener('keydown', keys);
    sync();
    wrap.replaceChildren(h('div', { class: 'vl-new' }, dateIn, titleIn, btn,
      h('button', { type: 'button', class: 'btn small', onclick: () => { pastOpen = false; show(); } }, 'Abbrechen')), msg);
    setTimeout(() => dateIn.focus());
  };
  show();
  return wrap;
}

/* ---------- VL-Editor ---------- */

const draftKey = (deck, day) => `${DRAFT_PREFIX}${deck.name}:${day ?? 'ohne'}`;
function loadDraft(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}
const draftData = () => ({ text: ed.cm.value, base: ed.base, states: Object.fromEntries(ed.states), renames: Object.fromEntries(ed.renames), conflicts: ed.conflicts.toJSON(), written: Object.fromEntries(ed.written) });
function storeDraft() {
  try {
    if (!isDirty()) localStorage.removeItem(ed.draftKey);
    else localStorage.setItem(ed.draftKey, JSON.stringify(draftData()));
  } catch { /* egal */ }
}
function dropDraft(key) {
  try { localStorage.removeItem(key); } catch { /* egal */ }
}

/**
 * Stand der TILs der VL für den Abgleich beim Speichern – aus dem Zwischenspeicher (den der Abgleich aktuell hält),
 * ohne jede Datei neu zu lesen; das dauerte auf dem Handy pro Datei spürbar. Ob eine Datei seitdem außerhalb
 * geändert wurde, prüft save() vor dem Überschreiben direkt auf der Platte.
 */
function loadOriginals(deck, day) {
  const group = groupByDay(core.list(), deck).find((g) => g.day === day);
  return (group ? group.notes : []).map((n) => ({ path: n.path, title: n.title, text: n.text }));
}

function folderFor(deck, originals) {
  const pick = originals[0] || groupByDay(core.list(), deck).flatMap((g) => g.notes)[0];
  return pick && pick.path.includes('/') ? pick.path.slice(0, pick.path.lastIndexOf('/')) : '';
}

/** Öffnet den Editor einer VL; `focus` = { title, todo } springt zu einem Todo. */
async function openVL(deck, day, focus, btn) {
  if (busy) return;
  filter = ''; kbdNav = false; active = 0;
  busy = true;
  btn?.classList.add('loading'); // sofort sichtbar: das Einlesen dauert auf dem Handy etwas
  let originals;
  try {
    originals = await loadOriginals(deck, day);
  } catch (err) {
    ui.toast('Konnte VL nicht laden: ' + err.message, 4000);
    return;
  } finally {
    busy = false;
    btn?.classList.remove('loading');
    setTimeout(() => listView.flush());
  }
  const tags = baseTags(originals.map((o) => o.text), deck.tag, day);
  const base = buildDoc(originals, tags);
  const key = draftKey(deck, day);
  const draft = loadDraft(key);
  const states = new Map(originals.map((o) => [o.title, reviewState(o.text)]));
  const restore = draft && (draft.text !== base || statesDiffer(new Map(Object.entries(draft.states || {})), states));
  ed = {
    deck, day, originals, base, draftKey: key,
    wasDone: suggestions.ready ? vlDone(deck, { day, notes: originals }) : null, // für afterClose()
    states: restore && draft.states ? new Map([...states, ...Object.entries(draft.states)]) : new Map(states),
    statesBase: states,
    renames: new Map(restore && draft.renames ? Object.entries(draft.renames) : []), // neuer Titel → alter Titel
    // neue Frage (Titel klein) → wann sie fertig getippt war; kommt beim Anlegen als WRITTEN_FIELD in die Frontmatter
    written: new Map(restore && draft.written ? Object.entries(draft.written) : []),
    folder: folderFor(deck, originals),
    tags,
    issues: roundtripIssues(originals, tags),
  };
  // Fragen, die es woanders im Vault schon gibt (die TILs dieser VL selbst zählen nicht)
  ed.conflicts = createConflicts({
    ui, mode: 'vl',
    exclude: (n) => !!ed && ed.originals.some((o) => o.path === n.path),
    isNew: (title) => !!ed && !ed.originals.some((o) => o.title.toLowerCase() === title.toLowerCase()),
    pathOf: (title) => ed?.originals.find((o) => o.title.toLowerCase() === title.toLowerCase())?.path ?? null,
    onChange: () => { if (ed?.cm) { update(); storeDraft(); } },
    onWritten: (title) => { if (ed && !ed.written.has(title.toLowerCase())) ed.written.set(title.toLowerCase(), localStamp()); },
  });
  if (restore) ed.conflicts.load(draft.conflicts);
  history.pushState({ study: 'edit' }, '');
  document.body.classList.add('study-editing');
  letSwarm(false);
  listEl.hidden = true;
  filesPanel.hide();
  editEl.hidden = false;
  renderEditor(restore ? draft.text : base);
  if (restore) {
    ui.toast(draft.base === base ? 'Ungespeicherter Entwurf wiederhergestellt' :
      'Entwurf wiederhergestellt – die Dateien wurden inzwischen geändert, bitte prüfen', 5000);
  }
  window.scrollTo(0, 0);
  if (focus) requestAnimationFrame(() => jumpTo(focus));
}

/**
 * Titel der VL in der Kopfzeile: ohne Titel dezent „+ Titel“ hinter dem Datum, mit Titel eine eigene kleine Zeile.
 * Antippen zum Ändern: Enter (oder woanders hin tippen) speichert sofort in Review.md, Escape bricht ab.
 * Gibt [Teil für die Unterzeile, eigene Titelzeile] zurück.
 */
function titleControl() {
  const inline = h('span', { class: 'vl-title-ctl' });
  const line = h('div', { class: 'bar-sub vl-line', hidden: true });
  if (ed.day == null) return [null, null]; // „Ohne Datum“ hat keinen Titel
  const show = () => {
    const t = ed.deck.titles.get(ed.day);
    const btn = h('button', { type: 'button', class: 'vl-title-btn' + (t ? '' : ' empty'), title: 'Titel der VL ändern', onclick: edit }, t || '+ Titel');
    inline.replaceChildren(...(t ? [] : [' · ', btn]));
    line.replaceChildren(...(t ? [btn] : []));
    line.hidden = !t;
  };
  const edit = () => {
    const input = h('input', { type: 'text', class: 'vl-title-edit', value: ed.deck.titles.get(ed.day) || '', placeholder: 'Titel der VL', 'aria-label': 'Titel der VL' });
    let done = false;
    const finish = async (keep) => {
      if (done) return;
      done = true;
      if (keep && input.value.trim() !== (ed.deck.titles.get(ed.day) || '')) await saveVLTitle(ed.deck, ed.day, input.value);
      if (ed) show();
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
    inline.replaceChildren();
    line.replaceChildren(input);
    line.hidden = false;
    setTimeout(() => input.focus());
  };
  show();
  return [inline, line];
}

function renderEditor(text) {
  // Titel zweizeilig (Stapel, darunter Zähler und Datum – Wichtigstes vorn), damit er neben PDF/Speichern auch auf dem Handy Platz hat
  ed.count = h('span', { class: 'count' });
  const [titleInline, titleLine] = titleControl();
  const title = h('div', { class: 'bar-title' },
    h('h1', { class: 'ellipsis' }, ed.deck.name),
    h('div', { class: 'bar-sub ellipsis' }, ed.count, ' · ', shortDay(ed.day), titleInline),
    titleLine);
  ed.save = h('button', { type: 'button', class: 'btn small', onclick: save }, 'Speichern');
  const pdf = h('button', { type: 'button', class: 'btn small', onclick: exportPDF, title: 'Als PDF exportieren (Drucken → Als PDF speichern)' }, 'PDF');
  // erscheint nach dem ersten Blättern mit Tab (siehe browse)
  ed.rvBtn = h('button', { type: 'button', class: 'btn small rv-btn', hidden: !ed.rvShown, onclick: () => setReview(!ed.review),
    title: 'Review-Modus: VL grob wiederholen – alles verschwommen, Tab deckt Frage, dann Antwort auf (Shift+Tab zurück, Esc beendet)' }, '◐ Review');
  const vlAi = h('button', { type: 'button', class: 'icon-btn vl-ai', 'aria-label': 'KI für die ganze VL', title: 'KI für die ganze VL',
    onclick: (e) => openVLMenu(e.currentTarget.getBoundingClientRect()) }, '✦');
  const slides = h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Folien', title: 'Folien neben dem Mitschrieb (auf/zu)', onclick: toggleSlides }, '▥');
  setSlidesContext({ deck: ed.deck, day: ed.day, insert: insertSlideLink });
  ed.issuesBox = createIssues(jumpToLine);
  // „Mitschrieb prüfen“ mit Claude Code (anfragen am Computer, durchgehen auch am Handy)
  ed.check = ed.day != null ? createVLCheck(ui, {
    deck: ed.deck, day: ed.day,
    items: () => parseDoc(ed.cm.value).items,
    state: (title) => stateOf(title),
    titleNow: (title) => [...(ed?.renames || [])].find(([, old]) => old === title)?.[0] ?? title,
    rename: renameQuestion,
    save: async () => { if (isDirty()) await save(); return !!ed && !isDirty(); },
  }) : null;
  const host = h('div', { class: 'md-editor', 'aria-label': 'Fragen und Inhalte' });
  const tx = attachLecture(ui, { deck: ed.deck.name, day: ed.day }); // Live-Transkript (nur Computer mit WebGPU)

  const info = [h('span', {}, `Neue Fragen: ${ed.folder || '(oberster Ordner)'} · ${ed.tags.map((t) => '#' + t).join(' ')} – weitere Tags hinter die Frage`)];
  const parts = [
    h('header', { class: 'bar' },
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Zurück', onclick: leave }, '←'),
      title, ed.rvBtn, slides, vlAi, pdf, ed.save, ...tx.controls),
    h('p', { class: 'path' }, ...info),
  ];
  if (ed.issues.length) {
    parts.push(h('div', { class: 'notice' },
      h('strong', {}, 'Achtung: Inhalt mit Frage-Zeilen'),
      h('p', {}, 'In diesen Notizen gibt es Zeilen, die als neue Frage gelten würden (oder der Dateiname ist keine ' +
        'gültige Frage-Zeile). Beim Speichern würden sie aufgeteilt: ' + ed.issues.map((t) => `„${t}“`).join(', ') +
        '. Zeile mit „- “ beginnen oder das „?“ am Ende entfernen.')));
  }
  const backup = backupNotice(text);
  if (backup) parts.push(backup);
  if (ed.day != null && ed.originals.every((o) => PLACEHOLDER_RE.test(o.title))) parts.push(filesNotice());
  parts.push(ed.issuesBox.errors, ed.issuesBox.warnings, ...(ed.check ? [ed.check.bar, ed.check.note] : []), tx.panel ? h('div', { class: 'vl-body' }, host, tx.panel) : host);
  editEl.replaceChildren(...parts);
  ed.cm = createQuestionEditor(ui, {
    parent: host,
    doc: text,
    placeholder: 'Erste Frage?\n- Inhalt …\n\nZweite Frage? #tag\n- …\n!!! Todo bis Zeilenende\n\nTT.MM.JJJJ (folgende Fragen an diesem Tag)',
    onChange: onInput,
    questionExtra: stateDot,
    locked: lockedQuestions,
    onLocked: () => lockedHint(),
    folder: () => ed?.folder,
    conflicts: ed.conflicts,
    decorateExtra: reviewMarks,
    menuExtra: transcriptMenu, // Rechtsklick auf eine Frage: Stelle im Transkript
    extensions: ed.check ? [ed.check.extension] : undefined,
  });
  ed.check?.attach(ed.cm);
  // in den Text klicken = schreiben wollen: Review-Modus aus
  host.addEventListener('focusin', (e) => { if (e.target.closest('.vlc-neu, .vlc-beleg, .vlc-hier-btn, .vlc-text')) return; ed?.check?.stop(); if (ed) ed.cursorSet = true; if (ed?.review) setReview(false); });
  update();
}

/**
 * Link zu einer Folie an der Cursor-Position einfügen; steht der Cursor auf einer Frage- oder Datumszeile, als neuer
 * Punkt darunter. false, wenn der Cursor noch nie im Text war (dann kopiert slides.js den Link nur).
 */
function insertSlideLink(link) {
  if (!ed?.cm || !ed.cursorSet) return false;
  const { view } = ed.cm;
  const pos = view.state.selection.main.head;
  const line = view.state.doc.lineAt(pos);
  const own = parseQuestion(line.text) || parseDayLine(line.text);
  const at = own ? line.to : pos;
  const before = line.text.slice(0, pos - line.from);
  // Leerzeichen am Ende: Cursor steht dann hinter dem Link, sonst zeigt der Editor die ganze URL
  const insert = (own ? '\n- ' : before && !/\s$/.test(before) ? ' ' : '') + link + ' ';
  view.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length }, scrollIntoView: true, userEvent: 'input' });
  if (ui.desktop) view.focus(); // am Handy nicht: die Tastatur würde die Folie verdecken
  return true;
}

/** Neue VL (leer oder nur Platzhalter): kleiner Hinweis, wenn für den Tag schon Folien da sind (Name antippen = daneben öffnen); sonst unsichtbar. */
function filesNotice() {
  const box = h('div', { class: 'vl-files', hidden: true });
  const mine = ed;
  filesOfDay(ed.deck, ed.day).then((files) => {
    if (ed !== mine || !files.length) return;
    const few = files.length > 4 ? files.slice(0, 3) : files;
    box.replaceChildren(h('span', {}, '📄 Dateien für diese VL gefunden:'),
      ...few.map((f) => h('button', { type: 'button', class: 'link', title: 'Neben dem Mitschrieb öffnen', onclick: () => openSlideFile(f.parts) }, fileLabel(f.name))),
      ...(few.length < files.length ? [h('button', { type: 'button', class: 'link', onclick: toggleSlides }, `alle ${files.length}`)] : []),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Hinweis schließen', onclick: () => box.remove() }, '×'));
    box.hidden = false;
  }).catch((err) => console.warn('Dateien der VL', err)); // nur ein Hinweis, keine Meldung
  return box;
}

/** Hinweis auf einen verworfenen Entwurf dieser VL (siehe closeEditor) mit „Wiederherstellen“; null, wenn keiner da. */
function backupNotice(text) {
  const b = getBackup(ed.draftKey);
  if (!b || b.data.text === text || b.data.text === ed.base) return null;
  const n = parseDoc(b.data.text).items.length;
  const box = h('div', { class: 'notice backup-notice' },
    h('strong', {}, `Verworfener Entwurf vom ${backupTime(b.at)} (${plural(n, 'Frage', 'Fragen')})`),
    h('p', {}, 'Ungespeicherter Stand, der beim Verlassen verworfen wurde. Wiederherstellen ersetzt den Text im Editor; danach Speichern.'),
    h('div', { class: 'backup-actions' },
      h('button', { type: 'button', class: 'btn small', onclick: () => { restoreBackup(b); box.remove(); } }, 'Wiederherstellen'),
      h('button', { type: 'button', class: 'btn small', onclick: () => {
        if (confirm('Sicherung endgültig löschen?')) { dropBackup(ed.draftKey); box.remove(); }
      } }, 'Löschen')));
  return box;
}

function restoreBackup(b) {
  if (!ed) return;
  const d = b.data;
  ed.cm.set(d.text);
  ed.states = new Map([...ed.statesBase, ...Object.entries(d.states || {})]);
  ed.renames = new Map(Object.entries(d.renames || {}));
  if (d.conflicts) ed.conflicts.load(d.conflicts);
  storeDraft();
  dropBackup(ed.draftKey); // steht jetzt wieder als Entwurf im Editor
  ed.cm.refresh();
  update();
  ui.toast('Entwurf wiederhergestellt – jetzt Speichern', 4000);
}

let raf = 0;
function onInput() {
  storeDraft();
  if (!raf) raf = requestAnimationFrame(() => { raf = 0; update(); });
}

/** Fehler, Hinweise, Zähler und Speichern-Knopf aktualisieren (Markierungen im Text: qeditor.js + stateDot). */
function update() {
  if (!ed || !ed.cm) return;
  const text = ed.cm.value;
  const parsed = parseDoc(text);
  const open = parsed.items.filter((it) => stateOf(it.title) === 'open').length;
  ed.count.textContent = (open ? `${open} offen · ` : '') + plural(parsed.items.length, 'Frage', 'Fragen');
  ed.issuesBox.show({ ...parsed, errors: [...parsed.errors, ...ed.conflicts.issues(parsed.items)] });
  const dirty = isDirty();
  ed.save.disabled = busy || !dirty;
  ed.save.textContent = busy ? 'Speichert …' : 'Speichern';
  ed.save.title = busy ? 'Wird gerade gespeichert' : dirty ? 'Änderungen speichern (Strg+S)' : 'Alles gespeichert';
}

/* ---------- Review-Status der Fragen (offen → bereit → nicht abfragen) ---------- */

const stateOf = (title) => ed.states.get(title) || 'open';

function statesDiffer(a, b) {
  for (const k of new Set([...a.keys(), ...b.keys()])) if ((a.get(k) || 'open') !== (b.get(k) || 'open')) return true;
  return false;
}

/** Schaltet den Status der Frage in Zeile `line` weiter; gespeichert wird mit dem ganzen Dokument. */
function cycleState(line) {
  if (!ed) return;
  const q = parseQuestion(ed.cm.value.split('\n')[line] || '');
  if (!q) return;
  ed.states.set(q.title, nextReviewState(stateOf(q.title)));
  storeDraft();
  ed.cm.refresh();
  update();
}

/** Status-Punkt vor einer Frage (und Zeilenfarbe für bereit / nicht abfragen); übrige Markierungen: qeditor.js. */
function stateDot(q, line) {
  if (!ed) return [];
  const st = stateOf(q.title);
  const keep = (st === 'open' || st === 'ready') && isKeep(q.tags);
  const out = [{ line, dot: { class: st, title: `Review: ${STATE_LABEL[st]}${keep ? ' · ♾ fürs Leben (#keep)' : ''} – antippen zum Ändern, lang drücken bzw. Rechtsklick für mehr`,
    onClick: cycleState, onMenu: openQuestionMenu } }];
  if (keep) out.push({ line, class: 'cm-q-keep' }); // fürs Leben: lila statt grün
  else if (st !== 'open') out.push({ line, class: 'cm-q-' + st });
  return out;
}

/** Rot („überarbeiten“) setzen bzw. wieder auf bereit; gespeichert wird mit dem Dokument. */
function toggleAttention(title) {
  if (!ed) return;
  const on = stateOf(title) !== 'attention';
  ed.states.set(title, on ? 'attention' : 'ready');
  storeDraft();
  ed.cm.refresh();
  update();
  ui.toast(on ? '🔴 Überarbeiten – kommt nicht ins Review, bis sie wieder grün ist (beim Speichern)' : 'Wieder bereit (beim Speichern)', 3000);
}

/** #keep (fürs Leben) an der Frage in Zeile `line` setzen bzw. entfernen; gespeichert wird mit dem Dokument. */
function toggleKeep(line) {
  if (!ed) return;
  const doc = ed.cm.view.state.doc;
  const ln = doc.line(line + 1);
  const q = parseQuestion(ln.text);
  if (!q) return;
  const text = isKeep(q.tags)
    ? ln.text.replace(/\s+#keep(?:\/[^\s#]*)?(?=\s|$)/gi, '')
    : ln.text.replace(/\s+$/, '') + ' #keep';
  ed.cm.view.dispatch({ changes: { from: ln.from, to: ln.to, insert: text } });
  ui.toast(isKeep(q.tags) ? 'Nicht mehr fürs Leben – pausiert nach der Klausur (beim Speichern)' : '♾ Fürs Leben (#keep) – läuft nach der Klausur weiter (beim Speichern)', 3000);
}

/** Menüeintrag ♾ für die Frage in Zeile `line` (Rechtsklick im Editor und Menü am Punkt). */
function keepItem(line) {
  const q = ed && parseQuestion(ed.cm.value.split('\n')[line] || '');
  if (!q) return null;
  const on = isKeep(q.tags);
  return { label: on ? '♾ Nicht mehr fürs Leben' : '♾ Fürs Leben (#keep)', run: () => toggleKeep(line),
    title: on ? '#keep entfernen: nach der Klausur pausiert die Karte' : 'Tag #keep: die Karte läuft nach der Klausur im Review weiter' };
}

function jumpToLine(line) {
  ed.cm.jumpToLine(line);
}

function jumpTo({ title, todo }) {
  if (!ed) return;
  const lines = ed.cm.value.split('\n');
  let start = lines.findIndex((l) => parseQuestion(l)?.title === title);
  if (start < 0) start = 0;
  const i = lines.findIndex((l, k) => k >= start && todoText(l) === todo);
  const line = i >= 0 ? i : start;
  jumpToLine(line);
  ed.cm.flashLine(line); // kurz aufleuchten, damit man sieht, wo man gelandet ist
  ed.browse = questionLines(lines).findIndex((q) => q.line === start); // Blättern (Tab) geht von hier aus weiter
}

/* ---------- Review-Modus: VL grob wiederholen (Tab deckt Frage, dann Antwort auf) ---------- */

/** Fragen mit ihren Zeilen: [{ line, end (exkl., ohne Leerzeilen am Ende) }]. */
function questionBlocks() {
  const lines = ed.cm.value.split('\n');
  const qs = questionLines(lines);
  return qs.map((q, k) => {
    let end = k + 1 < qs.length ? qs[k + 1].line : lines.length;
    while (end > q.line + 1 && !lines[end - 1].trim()) end--;
    return { line: q.line, end };
  });
}

/** Zeilen-Markierungen im Review-Modus: noch nicht aufgedeckt = verschwommen, aktueller Schritt hervorgehoben. */
function reviewMarks(text) {
  if (!ed || !ed.review) return [];
  const n = text.split('\n').length;
  const blocks = ed.cm ? questionBlocks() : [];
  const shown = new Set();
  let current = [];
  const step = ed.rvStep;
  blocks.forEach((b, k) => {
    const qStep = 2 * k;
    if (step >= qStep) { shown.add(b.line); if (step === qStep) current = [b.line]; }
    if (step >= qStep + 1) {
      for (let i = b.line + 1; i < b.end; i++) shown.add(i);
      if (step === qStep + 1) current = Array.from({ length: b.end - b.line - 1 }, (_, i) => b.line + 1 + i);
    }
  });
  const out = [];
  for (let i = 0; i < n; i++) {
    if (!shown.has(i)) out.push({ line: i, class: 'cm-rv-hide' });
    else if (current.includes(i)) out.push({ line: i, class: 'cm-rv-cur' });
  }
  return out;
}

function setReview(on) {
  if (!ed) return;
  ed.review = on;
  ed.rvStep = -1;
  ed.rvBtn?.classList.toggle('on', on);
  editEl.querySelector('.md-editor')?.classList.toggle('rv-on', on);
  if (on) { document.activeElement?.blur?.(); window.scrollTo(0, 0); ui.toast('Review-Modus: Tab deckt Frage, dann Antwort auf · Shift+Tab zurück · Esc beendet', 3500); }
  ed.cm.refresh();
}

function reviewStep(delta) {
  const blocks = questionBlocks();
  if (!blocks.length) return;
  ed.rvStep = Math.max(0, Math.min(2 * blocks.length - 1, ed.rvStep + delta));
  ed.cm.refresh();
  const b = blocks[Math.floor(ed.rvStep / 2)];
  if (ed.rvStep % 2 === 0) ed.cm.reveal(b.line);
  else ed.cm.scrollToLine(Math.min(b.end - 1, b.line + Math.floor((b.end - b.line) / 2)));
}

/**
 * Blättern ohne Cursor (Editor nicht fokussiert): nächste bzw. vorherige Frage in die Mitte scrollen und dezent
 * aufleuchten lassen. `ed.browse` = Index der zuletzt gezeigten Frage (-1 = noch keine).
 */
function browse(delta) {
  if (ed.review) { reviewStep(delta); return; }
  if (!ed.rvShown) { ed.rvShown = true; if (ed.rvBtn) ed.rvBtn.hidden = false; } // Review-Modus anbieten
  const qs = questionLines(ed.cm.value.split('\n'));
  if (!qs.length) return;
  const cur = ed.browse ?? -1;
  // im Kreis: nach der letzten wieder die erste (Shift+Tab: vor der ersten die letzte)
  const next = cur < 0 ? (delta > 0 ? 0 : qs.length - 1) : (cur + delta + qs.length) % qs.length;
  ed.browse = next;
  ed.cm.reveal(qs[next].line);
}

const isDirty = () => !!ed && !!ed.cm && (ed.cm.value !== ed.base || statesDiffer(ed.states, ed.statesBase));

/** Rückfrage vor dem Verlassen mit ungespeicherten Änderungen; der Text bleibt danach als Sicherung erhalten. */
function confirmDiscard() {
  return confirm((busy ? 'Speichern ist noch nicht fertig. ' : '') +
    'Ungespeicherte Änderungen verwerfen?\n\n(Sie bleiben als Sicherung erhalten und lassen sich beim nächsten Öffnen dieser VL wiederherstellen.)');
}

function closeEditor({ discard = false } = {}) {
  closeMenu();
  if (discard) {
    if (isDirty()) { keepBackup(ed.draftKey, draftData()); ed.check?.discarded(); } // nie endgültig weg, siehe backupNotice()
    dropDraft(ed.draftKey);
  }
  ed.conflicts.destroy();
  ed.check?.destroy();
  afterClose(ed, ed.check?.settled());
  ed.cm?.destroy();
  detachLecture();
  setSlidesContext(null);
  ed = null;
  document.body.classList.remove('study-editing');
  editEl.hidden = true;
  editEl.replaceChildren();
  listEl.hidden = false;
  renderList();
}

function leave() {
  if (history.state && (history.state.study === 'edit' || history.state.study === 'deck')) { history.back(); return; }
  if (ed) {
    if (isDirty() && !confirmDiscard()) return;
    closeEditor({ discard: true });
  } else {
    deckIndex = null;
    filter = ''; kbdNav = false; active = 0;
    renderList();
  }
}

/* ---------- Fragen: Sperre, Kontextmenü (KI-Aktionen, Umbenennen) ---------- */

/** Fragen mit Status „bereit“ sind gesperrt (Text bis einschließlich „?“); ändern nur über „Umbenennen“. */
function lockedQuestions(text) {
  if (!ed) return [];
  const lines = text.split('\n');
  const starts = [];
  let pos = 0;
  for (const l of lines) { starts.push(pos); pos += l.length + 1; }
  return questionLines(lines).filter((q) => stateOf(q.title) === 'ready')
    .map((q) => ({ from: starts[q.line], to: starts[q.line] + q.tagsAt }));
}

let lockedHintAt = 0;
function lockedHint() {
  if (Date.now() - lockedHintAt < 3000) return;
  lockedHintAt = Date.now();
  ui.toast('Frage ist „bereit“ – ändern über den Punkt: lang drücken bzw. Rechtsklick → Umbenennen', 4000);
}

/** Frage `title` im aktuellen Text: { line, title, text (Frage + Inhalt ohne Todos), end (Position nach dem Inhalt) }. */
function questionBlock(title) {
  const lines = ed.cm.value.split('\n');
  const qs = questionLines(lines);
  const k = qs.findIndex((q) => q.title === title);
  if (k < 0) return null;
  const start = qs[k].line;
  let last = (k + 1 < qs.length ? qs[k + 1].line : lines.length) - 1;
  while (last > start && !lines[last].trim()) last--;
  const end = lines.slice(0, last + 1).reduce((n, l) => n + l.length + 1, 0) - 1;
  const body = withoutTodos(lines.slice(start + 1, last + 1).join('\n')).trim();
  return { line: start, title, text: title + '?' + (body ? '\n' + body : ''), end };
}

/** Rechtsklick in den Text einer Frage-Zeile: „Zur Stelle im Transkript“, wenn es Zeitpunkt und Transkript gibt. */
function transcriptMenu(line) {
  if (!ed) return [];
  const q = parseQuestion(ed.cm.value.split('\n')[line] || '');
  if (!q) return [];
  const keep = keepItem(line);
  if (!hasTranscript()) return [keep];
  const orig = ed.originals.find((o) => o.title === (ed.renames.get(q.title) ?? q.title));
  const at = writtenAt(q.title, orig);
  return at ? [{ label: '🎙 Zur Stelle im Transkript', run: () => jumpToTranscript(new Date(at).getTime()),
    title: `Getippt um ${at.slice(11, 16)} – Transkript an dieser Stelle aufklappen` }, keep] : [keep];
}

/** Wann die Frage getippt wurde (Frontmatter der Datei, bei neuen Fragen der gemerkte Zeitpunkt) oder null. */
function writtenAt(title, orig) {
  return (orig && parseFrontmatter(orig.text)[WRITTEN_FIELD]) || ed.written.get(title.toLowerCase()) || null;
}

/** Kontextmenü am Punkt einer Frage: oberste 3 Prompts aus Prompts.md, eigener Prompt, Diagramm, Umbenennen. */
function openQuestionMenu(line, rect) {
  if (!ed) return;
  closeMenu();
  const q = parseQuestion(ed.cm.value.split('\n')[line] || '');
  if (!q) return;
  const title = q.title;
  let el;
  const ai = ui.prompts && ui.prompts.available();
  const runPrompt = (input) => {
    if (!input.trim()) return;
    const block = questionBlock(title);
    if (!block) return;
    closeMenu();
    ui.prompts.run({
      input, text: block.text,
      // ans Ende der Frage (im dann aktuellen Text, falls sich inzwischen etwas verschoben hat)
      insert: (out) => {
        const b = questionBlock(title);
        if (!b || !out) return;
        ed.cm.view.dispatch({ changes: { from: b.end, insert: '\n' + out }, selection: { anchor: b.end + 1 + out.length }, scrollIntoView: true });
      },
      focusBack: () => {},
    });
  };
  const item = (label, onclick, attrs = {}) => h('button', { type: 'button', class: 'qmenu-item', role: 'menuitem', onclick, ...attrs }, label);
  const diagram = () => {
    const block = questionBlock(title);
    if (!block) return;
    closeMenu();
    openDiagramDialog({
      question: block.text, title,
      // ans Ende der Frage (im dann aktuellen Text)
      insert: (code) => {
        const b = questionBlock(title);
        if (!b) return;
        ed.cm.view.dispatch({ changes: { from: b.end, insert: '\n' + code }, scrollIntoView: true });
      },
    });
  };
  const showMain = () => {
    const parts = [];
    if (ai) {
      const input = h('input', { type: 'text', class: 'qmenu-input', placeholder: '✦ Eigener Prompt oder Abkürzung …',
        enterkeyhint: 'send', onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); runPrompt(input.value); } } });
      parts.push(input, ...ui.prompts.list().slice(0, 3).map((pr) => item('✦ ' + pr.name, () => runPrompt(pr.name), { title: pr.prompt })),
        item('◇ Als Diagramm erklären', diagram, { title: 'Drei Mermaid-Diagramme vorschlagen, eins auswählen' }));
    } else if (ui.prompts) {
      parts.push(h('div', { class: 'qmenu-note' }, 'KI: unter Settings → KI einrichten (Claude, lokal oder Tinfoil)'));
    }
    const orig = ed.originals.find((o) => o.title === (ed.renames.get(title) ?? title));
    parts.push(h('div', { class: 'qmenu-sep' }),
      item('🔗 Link kopieren', () => { closeMenu(); copyQuestionLink(ui, title); }, { title: `[[${title}]] in die Zwischenablage – woanders einfügen` }),
      writtenAt(title, orig) && hasTranscript() ? item('🎙 Zur Stelle im Transkript', () => { closeMenu(); jumpToTranscript(new Date(writtenAt(title, orig)).getTime()); },
        { title: `Getippt um ${writtenAt(title, orig).slice(11, 16)} – Transkript an dieser Stelle aufklappen` }) : null,
      (() => { const k = keepItem(line); return k ? item(k.label, () => { closeMenu(); k.run(); }, { title: k.title }) : null; })(),
      item(stateOf(title) === 'attention' ? '🟢 Überarbeitet – wieder bereit' : '🔴 Muss überarbeitet werden', () => { closeMenu(); toggleAttention(title); },
        { title: 'Rot: wird im Review übersprungen, bis die Frage wieder bereit (grün) ist. Der Lernstand bleibt.' }),
      orig && srState(orig.text) ? item('⟲ Neu lernen', () => { closeMenu(); relearn(orig); },
        { title: 'Lernstand zurücksetzen – kommt im Review wieder als neue Karte (sofort gespeichert)' }) : null,
      item('✎ Umbenennen', showRename));
    el.replaceChildren(...parts.filter(Boolean));
  };
  const showRename = () => {
    const input = h('input', { type: 'text', class: 'qmenu-input', value: title, 'aria-label': 'Neue Frage' });
    const ok = () => { if (renameQuestion(title, input.value)) closeMenu(); };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ok(); } });
    el.replaceChildren(h('div', { class: 'qmenu-label' }, 'Frage umbenennen (Lernstand bleibt)'), input,
      h('div', { class: 'qmenu-row' }, item('Abbrechen', closeMenu), item('Umbenennen', ok, { class: 'qmenu-item accent' })));
    setTimeout(() => { input.focus(); input.select(); });
  };
  popMenu(rect, (box) => { el = box; showMain(); });
}

/* ---------- KI für die ganze VL ---------- */

/** Menü am ✦ in der Leiste: Funktionen, die alle Fragen der VL nutzen. */
function openVLMenu(rect) {
  if (!ed) return;
  const ai = ui.prompts && ui.prompts.available();
  const item = (label, onclick, title) => h('button', { type: 'button', class: 'qmenu-item', role: 'menuitem', onclick, title }, label);
  popMenu(rect, (box) => box.replaceChildren(
    ...(ed.check ? ed.check.menu(closeMenu) : []),
    h('div', { class: 'qmenu-label' }, 'KI für die ganze VL'),
    ai ? item('◇ Zeitstrahl der VL', () => { closeMenu(); timeline(); },
      'Zeitstrahl aus allen Fragen – als eigene Frage oben in der VL (gibt es sie schon: Diagramm ersetzen)')
      : h('div', { class: 'qmenu-note' }, 'KI: unter Settings → KI einrichten (Claude, lokal oder Tinfoil)')));
}

/** Zeitstrahl der VL erzeugen lassen und als Frage „Was ist der Zeitstrahl von …?“ ganz oben einfügen bzw. ersetzen. */
function timeline() {
  const items = parseDoc(ed.cm.value).items;
  const questions = items.filter((it) => !isTimelineTitle(it.title))
    .map((it) => ({ title: it.title, body: withoutTodos(it.body) }));
  if (!questions.length) return ui.toast('Noch keine Fragen in dieser VL.');
  const vlTitle = ed.deck.titles.get(ed.day);
  openTimelineDialog({
    questions,
    label: vlTitle || `${ed.deck.name}, ${shortDay(ed.day)}`,
    fallbackTitle: 'Was ist der Zeitstrahl von ' + (vlTitle || ed.deck.name).replace(/[\\/:*"<>|?]/g, ' ').trim(),
    apply: applyTimeline,
  });
}

/**
 * Zeitstrahl übernehmen: Gibt es schon eine Zeitstrahl-Frage, wird ihr erstes Diagramm ersetzt (Titel, Status und
 * übriger Inhalt bleiben); sonst kommt eine neue Frage ganz nach oben, Status „nicht abfragen“.
 */
function applyTimeline(title, block) {
  if (!ed) return;
  const text = ed.cm.value;
  const existing = parseDoc(text).items.find((it) => isTimelineTitle(it.title));
  let change;
  if (existing) {
    const b = questionBlock(existing.title);
    const start = text.split('\n').slice(0, b.line + 1).reduce((n, l) => n + l.length + 1, 0);
    const m = /^```mermaid[ \t]*\n[\s\S]*?\n```[ \t]*$/m.exec(text.slice(start, b.end + 1));
    change = m ? { from: start + m.index, to: start + m.index + m[0].length, insert: block }
      : { from: b.end, insert: '\n' + block };
    title = existing.title;
  } else {
    change = { from: 0, insert: `${title}?\n${block}\n\n` };
    ed.states.set(title, 'skip');
  }
  ed.cm.view.dispatch({ changes: change, scrollIntoView: true });
  storeDraft();
  ed.cm.refresh();
  update();
  ui.toast(existing ? 'Zeitstrahl ersetzt – Speichern nicht vergessen' : 'Zeitstrahl-Frage oben eingefügt – Speichern nicht vergessen', 3500);
}

/**
 * „Neu lernen“: Lernstand der Datei sofort zurücksetzen (nur Frontmatter; der Text im Editor bleibt, wie er ist).
 * ed.originals bekommt den neuen Stand, damit Speichern das nicht als „außerhalb geändert“ meldet.
 */
async function relearn(orig) {
  try {
    let after;
    await core.update(orig.path, (text) => (after = resetLearning(text)));
    orig.text = after;
    ui.toast(`„${orig.title}?“ kommt im Review wieder als neue Karte`, 3500);
  } catch (err) {
    ui.toast('Zurücksetzen fehlgeschlagen: ' + err.message, 5000);
  }
}

/** Benennt eine Frage im Text um; beim Speichern zieht die Notiz mit Frontmatter (SR-Stand, Status) und Tags um. */
function renameQuestion(oldTitle, value) {
  const next = value.trim().replace(/\?+$/, '').trim();
  if (!next || next === oldTitle) return true;
  const q = parseQuestion(next + '?');
  if (!q || q.title !== next) { ui.toast('Das ist keine gültige Frage (eine Zeile, „?“ nur am Ende)', 4000); return false; }
  const lines = ed.cm.value.split('\n');
  const qs = questionLines(lines);
  if (qs.some((x) => x.title === next)) { ui.toast('Diese Frage gibt es in der VL schon', 4000); return false; }
  const hit = qs.find((x) => x.title === oldTitle);
  if (!hit) return true;
  const from = lines.slice(0, hit.line).reduce((n, l) => n + l.length + 1, 0);
  ed.cm.view.dispatch({ changes: { from, to: from + oldTitle.length, insert: next } }); // ohne userEvent: an der Sperre vorbei
  const orig = ed.renames.get(oldTitle) ?? (ed.originals.some((o) => o.title === oldTitle) ? oldTitle : null);
  ed.renames.delete(oldTitle);
  if (orig && orig !== next) ed.renames.set(next, orig);
  if (ed.states.has(oldTitle)) { ed.states.set(next, ed.states.get(oldTitle)); ed.states.delete(oldTitle); }
  storeDraft();
  ed.cm.refresh();
  update();
  return true;
}

/* ---------- Export ---------- */

/** Druckansicht der VL im aktuellen Stand des Editors (auch ungespeichert) → „Als PDF speichern“. */
async function exportPDF() {
  if (!ed) return;
  if (!parseDoc(ed.cm.value).items.length) return ui.toast('Keine Fragen zum Exportieren.');
  if (!exportName()) ui.toast('Tipp: Deinen Namen für den Export unter Settings eintragen.', 4000);
  try {
    await printVL({
      deck: ed.deck, day: ed.day, title: ed.deck.titles.get(ed.day), text: ed.cm.value,
      resolveImage: (link) => ui.resolveImage(link, ed.folder ? ed.folder + '/_.md' : '_.md'),
    });
  } catch (err) {
    ui.toast('Export fehlgeschlagen: ' + err.message, 4000);
  }
}

/* ---------- Speichern ---------- */

async function save() {
  if (!ed) return;
  if (busy) { ui.toast('Speichern läuft noch …'); return; }
  const text = ed.cm.value;
  const exists = (path) => {
    const p = path.toLowerCase();
    for (const k of core.notes.keys()) if (k.toLowerCase() === p) return true;
    return false;
  };
  const states = new Map(ed.states);
  const plan = planSave(text, ed.originals, {
    folder: ed.folder, base: ed.tags, day: ed.day, exists, states, renames: ed.renames,
    existing: ed.conflicts.existing, resolutions: ed.conflicts.resolutions, similarMerge: ed.conflicts.similarMerge,
  });
  if (plan.errors.length) {
    update();
    ui.toast(plan.errors[0].msg + (plan.errors.length > 1 ? ` (+${plan.errors.length - 1})` : ''), 4000);
    return;
  }
  const { updates, creates, moves, deletes, merges } = plan;
  if (!updates.length && !creates.length && !moves.length && !deletes.length && !merges.length) {
    ed.base = text;
    ed.statesBase = states;
    dropDraft(ed.draftKey);
    update();
    ui.toast('Nichts zu speichern');
    return;
  }
  if (deletes.length && !confirm(
    `${plural(deletes.length, 'Frage fehlt', 'Fragen fehlen')} im Dokument und ${deletes.length === 1 ? 'wird' : 'werden'} ` +
    'in den Papierkorb (.trash) verschoben:\n\n' + deletes.map((d) => `• ${d.title}?`).join('\n') + '\n\nSpeichern?')) return;

  busy = true;
  update();
  const ed0 = ed;
  const step = createSteps(SAVE_TIMEOUT);
  try {
    // zuerst (noch direkt nach dem Klick) den Vault-Zugriff sicherstellen – sonst fragt jeder Dateizugriff einzeln
    await step(() => core.requireAccess(), 'Zugriff prüfen');
    // Wurde etwas außerhalb geändert (Obsidian Sync, anderer Tab)?
    const touched = [...updates, ...deletes, ...moves.map((m) => ({ path: m.from }))].map((c) => ed0.originals.find((o) => o.path === c.path));
    const changed = (await Promise.all(touched.map(async (o) => {
      try {
        return (await step(() => core.read(o.path), 'Lesen')) !== o.text ? o.title : null;
      } catch (err) {
        if (err.name !== 'NotFoundError') throw err;
        return o.title + ' (gelöscht)';
      }
    }))).filter(Boolean);
    if (changed.length && !confirm('Seit dem Öffnen außerhalb geändert:\n\n' + changed.map((t) => `• ${t}`).join('\n') +
      '\n\nTrotzdem mit deinem Stand überschreiben?')) return;

    const done = { updated: 0, created: 0, moved: 0, deleted: 0, merged: 0 };
    const fail = [];
    // Erst löschen (frei gewordene Namen, z. B. bei geänderter Groß-/Kleinschreibung), dann ändern, dann anlegen.
    for (const d of deletes) {
      try {
        await step(() => core.trash(d.path));
        ed0.originals = ed0.originals.filter((o) => o.path !== d.path);
        done.deleted++;
      } catch (err) {
        if (err.name === 'NotFoundError') { ed0.originals = ed0.originals.filter((o) => o.path !== d.path); continue; }
        fail.push(`${d.title}: ${err.message}`);
      }
    }
    // Umbenennen: neue Datei mit dem bisherigen Inhalt (Frontmatter, Tags), dann die alte entfernen
    for (const m of moves) {
      try {
        await step(() => core.create(m.path, m.text));
        await step(() => core.remove(m.from));
        ed0.originals = ed0.originals.filter((o) => o.path !== m.from);
        ed0.originals.push({ path: m.path, title: m.title, text: m.text });
        done.moved++;
      } catch (err) {
        fail.push(`${m.oldTitle} → ${m.title}: ${err.message}`);
      }
    }
    for (const u of updates) {
      try {
        await step(() => core.update(u.path, u.text));
        ed0.originals.find((o) => o.path === u.path).text = u.text;
        done.updated++;
      } catch (err) {
        fail.push(`${u.title}: ${err.message}`);
      }
    }
    // Zusammenführen mit Fragen, die es schon gibt (andere VLs): an die vorhandene Notiz anhängen
    for (const m of merges) {
      try {
        await step(() => core.update(m.path, (cur) => applyMerge(cur, m, ed0.tags)));
        done.merged++;
      } catch (err) {
        fail.push(`${m.title}: ${err.message}`);
      }
    }
    for (const c of creates) {
      try {
        const at = ed0.written?.get(c.title.toLowerCase());
        if (at) c.text = setFrontmatterFields(c.text, { [WRITTEN_FIELD]: at });
        await step(() => core.create(c.path, c.text));
        ed0.originals.push({ path: c.path, title: c.title, text: c.text });
        done.created++;
      } catch (err) {
        fail.push(`${c.title}: ${err.message}`);
      }
    }
    // [[Links]] auf umbenannte Fragen in allen Notizen; die dieser VL zieht onRelinked() im Editor nach
    const relinks = [];
    let relinked = 0;
    if (!fail.length) ed0.base = text;
    for (const m of moves) {
      if (!ed0.originals.some((o) => o.path === m.path)) continue; // Umbenennen hat nicht geklappt
      const res = await relinkNotes(core, m.path, m.oldTitle, m.title, { step });
      relinked += res.relinked;
      relinks.push(...res.failed);
    }
    if (relinks.length) alert('Diese Notizen verlinken noch auf den alten Namen:\n\n' + relinks.join('\n'));
    const summary = [
      done.updated && `${done.updated} geändert`, done.created && `${done.created} neu`, done.moved && `${done.moved} umbenannt`,
      done.deleted && `${done.deleted} gelöscht`, done.merged && `${done.merged} zusammengeführt`,
      relinked && `Links in ${plural(relinked, 'Notiz', 'Notizen')} angepasst`,
    ].filter(Boolean).join(', ');
    if (fail.length) {
      alert('Nicht alles wurde gespeichert' + (summary ? ` (${summary})` : '') + ':\n\n' + fail.join('\n'));
    } else {
      ed0.statesBase = states;
      ed0.check?.saved(); // braucht die Umbenennungen noch
      ed0.renames = new Map();
      ed0.conflicts.clear();
      dropDraft(ed0.draftKey);
      if (ed !== ed0) { dropBackup(ed0.draftKey); ui.toast(`Gespeichert ✓ ${summary}`); return; } // Editor inzwischen geschlossen, Sicherung unnötig
      ed0.issues = [];
      if (plan.redated.length || merges.length) {
        // Fragen mit anderem Datum gehören jetzt zu anderen VLs, zusammengeführte stehen in der vorhandenen Notiz
        // (bzw. sind mit „hierher holen“ jetzt Teil dieser VL): VL neu aufbauen
        ed0.originals = loadOriginals(ed0.deck, ed0.day);
        ed0.base = buildDoc(ed0.originals, ed0.tags);
        ed0.states = new Map(ed0.originals.map((o) => [o.title, reviewState(o.text)]));
        ed0.statesBase = new Map(ed0.states);
        ed0.cm.set(ed0.base);
        ui.toast(`Gespeichert ✓ ${summary}` + (plan.redated.length ? ` – ${plural(plan.redated.length, 'Frage', 'Fragen')} an einem anderen Tag (andere VL)` : ''), 5000);
      } else {
        ui.toast(`Gespeichert ✓ ${summary}`);
      }
    }
  } catch (err) {
    ui.toast('Speichern fehlgeschlagen: ' + err.message, 5000);
  } finally {
    busy = false;
    update();
  }
}

/** Eine Notiz der offenen VL hat angepasste [[Links]] bekommen (Umbenennen hier, im Nebenfenster …): Editor nachziehen. */
function onRelinked({ detail: { path, oldTitle, newTitle } }) {
  const o = ed?.originals.find((x) => x.path === path);
  if (!o || !ed.cm) return;
  o.text = relink(o.text, oldTitle, newTitle);
  ed.base = relink(ed.base, oldTitle, newTitle);
  const old = ed.cm.value;
  const next = relink(old, oldTitle, newTitle);
  if (next === old) return;
  // Zeile für Zeile, damit Cursor und Markierungen bleiben (relink ändert nie die Zeilenzahl)
  const now = next.split('\n');
  let pos = 0;
  const changes = old.split('\n').flatMap((l, i) => { const from = pos; pos += l.length + 1; return l === now[i] ? [] : [{ from, to: from + l.length, insert: now[i] }]; });
  ed.cm.view.dispatch({ changes });
}
document.addEventListener('note:renamed', onRelinked);

/* ---------- Modul ---------- */

export default {
  id: 'study',
  title: 'Study',

  mount(_root, _ui) {
    root = _root;
    ui = _ui;
    core = ui.core;
    suggestions = sharedSuggestions(core);
    listEl = h('div', { class: 'study-list' });
    editEl = h('div', { class: 'study-edit', hidden: true });
    // nicht neu zeichnen, während eine VL geöffnet wird oder im Titel-Feld getippt wird
    listView = stableView(listEl, { hold: () => busy || (document.activeElement?.tagName === 'INPUT' && listEl.contains(document.activeElement)) });
    swarm = createSwarm(root);
    const filesEl = h('div', { class: 'study-files', hidden: true });
    filesPanel = createFilesPanel(filesEl, openSlideFile, createVL);
    root.append(listEl, filesEl, editEl);
    acceptFiles(editEl, () => ed && { deck: ed.deck, day: ed.day }, refreshSlideList); // Datei hineinziehen = der VL zuordnen

    // Zurück-Geste: Editor → Stapel → Übersicht
    window.addEventListener('popstate', () => {
      const st = history.state && history.state.study;
      if (ed && st !== 'edit') {
        if (isDirty() && !confirmDiscard()) {
          history.pushState({ study: 'edit' }, '');
          return;
        }
        closeEditor({ discard: true });
      }
      if (!ed && deckIndex != null && st !== 'deck' && st !== 'edit') {
        deckIndex = null;
        deckPushed = false;
        filter = ''; kbdNav = false; active = 0;
        renderList();
      }
    });
    window.addEventListener('beforeunload', (e) => { if (isDirty()) e.preventDefault(); });
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's' && ed && !root.hidden) { e.preventDefault(); save(); }
    });
    // Tab / Shift+Tab im VL, solange der Editor keinen Fokus hat: durch die Fragen blättern (ohne Cursor).
    // Mit Fokus rückt Tab wie gewohnt ein.
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab' || e.ctrlKey || e.metaKey || e.altKey || !ed || !ed.cm || root.hidden || ed.cm.focused) return;
      const a = document.activeElement;
      if (a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable)) return;
      if (document.body.classList.contains('collection-open') || document.querySelector('aside.peek, .qmenu, .ai-sheet, .ai-dialog')) return;
      e.preventDefault();
      a?.blur?.(); // z. B. ein Knopf in der Kopfzeile hatte den Fokus
      browse(e.shiftKey ? -1 : 1);
    });
    // Esc im VL-Editor: speichern und zur Fächer-Übersicht (das Fach ist dort markiert) – aber nur, wenn Esc nicht schon
    // etwas anderes geschlossen hat (Tag-Vorschläge, Link-Feld, Menüs, KI-Dialog, Nebenfenster …)
    document.addEventListener('keydown', async (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || !ed || root.hidden || busy) return;
      if (document.body.classList.contains('collection-open') || document.querySelector('aside.peek, .qmenu, .ai-sheet, .ai-dialog, .cm-linkbox')) return;
      e.preventDefault();
      if (ed.review) { setReview(false); return; } // erstes Esc beendet nur den Review-Modus
      if (isDirty()) {
        await save();
        if (!ed || isDirty()) return; // Speichern nicht durchgegangen (Fehler, Rückfrage abgebrochen): im Editor bleiben
      }
      markDeck = deckIndex;
      // Verlauf: VL-Eintrag (und den des Fachs) zurück – popstate schließt den Editor und zeigt die Übersicht
      if (history.state && history.state.study === 'edit') history.go(deckPushed ? -2 : -1);
      else { closeEditor(); deckIndex = null; renderList(); }
    });
    // Fächer- bzw. VL-Liste: einfach lostippen filtert (Enter öffnet den ersten Treffer, Esc hebt auf)
    document.addEventListener('keydown', (e) => {
      if (root.hidden || ed || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      const a = document.activeElement;
      if (a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable)) return;
      if (document.body.classList.contains('collection-open') || document.querySelector('aside.peek, .qmenu, .ai-sheet')) return;
      if (!document.getElementById('view-editor')?.hidden) return;
      if (e.key === 'Escape' && filter) { e.preventDefault(); setFilter(''); return; }
      if (e.key === 'Escape' && kbdNav) { e.preventDefault(); kbdNav = false; renderList(); return; }
      if (e.key === 'Backspace' && filter) { e.preventDefault(); setFilter(filter.slice(0, -1)); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (matchCount) { e.preventDefault(); moveActive(e.key === 'ArrowDown' ? 1 : -1); } return; }
      // ← eine Ebene hoch (VLs → Fächer; in der Fächer-Liste nichts), → öffnet den markierten Eintrag
      // (ohne Markierung: setzt sie wie ↓ auf den ersten – es öffnet sich nichts Ungesehenes)
      if (e.key === 'ArrowLeft') { if (deckIndex != null) { e.preventDefault(); leave(); } return; }
      if (e.key === 'ArrowRight') {
        if (!matchCount) return;
        e.preventDefault();
        if ((filter || kbdNav) && firstMatch) firstMatch(active); else moveActive(1);
        return;
      }
      if (e.key === 'Enter' && (filter || kbdNav) && firstMatch) { e.preventDefault(); firstMatch(active); return; }
      // Enter ohne Filter in einem Fach: VL von heute öffnen bzw. anlegen (wie „Heutige VL öffnen“ / „+ Neue VL heute“)
      if (e.key === 'Enter' && !filter && deckIndex != null) {
        const deck = decks()[deckIndex];
        if (deck) { e.preventDefault(); openVL(deck, today(), null); }
        return;
      }
      if (e.key.length === 1 && (filter || e.key !== ' ')) { e.preventDefault(); setFilter(filter + e.key); }
    });

    // Vorschläge: sobald der Vault lesbar ist und wenn man zur App zurückkommt (evtl. per Sync Neues da)
    core.on('status', ({ needsPermission }) => { if (!suggestions.ready && !needsPermission && !root.hidden && !ed) loadSuggestions(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && !root.hidden && !ed) loadSuggestions(true); });

    let queued = false;
    core.on('change', () => {
      if (root.hidden || ed || queued) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; listView.request(renderList); });
    });
  },

  show() {
    if (ed) update(); else renderList();
  },

  hide() {
    filter = ''; kbdNav = false; active = 0; // beim nächsten Besuch ungefiltert
  },

  /**
   * Springt zu einem Todo (z. B. aus Home): öffnet die VL der Notiz im Study-Editor an der Stelle des Todos.
   * Gehört die Notiz zu keinem Stapel, öffnet sie sich im normalen Editor. Der Tab muss schon gewählt sein.
   * `direct`: Zurück aus der VL führt zurück zum Aufrufer (z. B. Einzelansicht einer Frage), nicht zur Stapel-Liste.
   */
  openTodo(path, todo, { direct = false } = {}) {
    const n = core.get(path);
    if (!n) { ui.toast('Notiz gibt es nicht mehr.'); return; }
    if (ed) { ui.toast('Erst die offene VL schließen.', 3000); return; }
    const ds = decks();
    const i = ds.findIndex((d) => inDeck(n, d));
    if (i < 0) { ui.openNote(path); return; }
    // direct: ohne eigenen Verlaufseintrag für den Stapel – Zurück aus der VL führt dann gleich dorthin, woher man kam
    if (direct) { deckIndex = i; deckPushed = false; }
    else if (deckIndex !== i) openDeck(i);
    openVL(ds[i], dayOfNote(n), { title: n.title, todo });
  },
};
