// Tab Home: Startbildschirm. Oben die Suche (features/search.js; während gesucht wird, nur die Treffer), darunter
// die Liste der wichtigen Todos (!!!! wichtig, !!!!! unbedingt schnell) aus allen Notizen – antippen springt im
// Study-Editor zur Stelle (bzw. öffnet die Notiz, wenn sie zu keinem Stapel gehört) – und die angepinnten Fragen
// (#pinned; #pinned/recent-answer = nur neueste Antwort; mit festem Intervall: nur wenn fällig, mit Antwortfeld –
// mit #pinned/always auch sonst, dann ohne Antwortfeld).
// Weitere Bereiche kommen als eigene Abschnitte dazu.
import { h, stableView } from './dom.js';
import { todoItems, dayOfNote, PRIO_IMPORTANT, PRIO_LABEL } from './studydoc.js';
import {
  parseDecks, inDeck, isConfig, dayToGerman, today, fixedInterval, reviewedDay, addInterval, formatFixed,
  appendAnswer, setReviewed, reviewState, isParked,
} from './srs.js';
import { entryParts } from './streamsdoc.js';
import { renderMarkdown } from './markdown.js';
import study from './study.js';
import { createSearch } from './search.js';
import { inboxEl, readWatch } from './cardchat.js';
import { sharedSuggestions } from './vlcheck.js';

let ui, core, root, view, search, content;
const openPins = new Set(); // aufgeklappte angepinnte Fragen (Pfad), bleibt beim Neuzeichnen
const drafts = new Map();   // angefangene Antworten (Pfad → Text)
let saving = false;
let watch = null; // Lebenszeichen des Watchers
const LOOK_EVERY = 15000;

const PIN = 'pinned';
const PIN_RECENT = 'pinned/recent-answer';
const PIN_ALWAYS = 'pinned/always'; // feste Intervalle auch zeigen, wenn nicht fällig

let todosOpen = false; // „Wichtige Todos“ aufgeklappt? (merkt sich Home, solange die App offen ist)

/** Todos ab „wichtig“ aus allen Notizen: dringendste zuerst, dann älteste Notiz zuerst. */
function importantTodos() {
  const notes = core.list();
  const cfg = notes.find((n) => isConfig(n.path));
  const decks = cfg ? parseDecks(cfg.text) : [];
  const out = [];
  for (const n of notes) {
    if (isConfig(n.path)) continue;
    for (const t of todoItems(n.text)) {
      if (t.prio < PRIO_IMPORTANT) continue;
      out.push({ ...t, note: n, deck: decks.find((d) => inDeck(n, d)) || null });
    }
  }
  const time = (n) => n.date ?? n.mtime ?? 0;
  return out.sort((a, b) => b.prio - a.prio || time(a.note) - time(b.note) || a.note.path.localeCompare(b.note.path, 'de'));
}

function where({ note, deck }) {
  const day = dayOfNote(note);
  return [deck?.name, day != null ? dayToGerman(day) : null, note.title + (deck ? '?' : '')].filter(Boolean).join(' · ');
}

function open(item) {
  ui.selectTab('study');
  study.openTodo(item.note.path, item.text);
}

/* ---------- Angepinnt ---------- */

/**
 * Angepinnte Notizen: [{ note, recent, fixed: { interval, due, isDue } | null }]. Mit festem Intervall nur, wenn
 * fällig oder #pinned/always. Fällige zuerst, sonst nach Titel.
 */
function pinnedNotes(day) {
  const out = [];
  for (const n of core.list()) {
    if (!n.tagsLower.some((t) => t === PIN || t.startsWith(PIN + '/'))) continue;
    const recent = n.tagsLower.includes(PIN_RECENT);
    const iv = isParked(reviewState(n.text)) ? null : fixedInterval(n.tags); // aussortiert oder rot: kein Review
    let fixed = null;
    if (iv) {
      const last = reviewedDay(n.tags);
      const due = last == null ? day : addInterval(last, iv);
      if (due > day && !n.tagsLower.includes(PIN_ALWAYS)) continue;
      fixed = { interval: iv, due, isDue: due <= day };
    }
    out.push({ note: n, recent, fixed });
  }
  return out.sort((a, b) => !!b.fixed?.isDue - !!a.fixed?.isDue || a.note.title.localeCompare(b.note.title, 'de'));
}

function mdCtx(path) {
  return { openNote: ui.openLink, resolveImage: (link) => ui.resolveImage(link, path) };
}

function answersEl(answers, path) {
  return h('div', { class: 'st-answers' }, ...answers.map((a) =>
    h('div', { class: 'st-answer' }, h('div', { class: 'st-answer-date' }, a.date), renderMarkdown(a.text, mdCtx(path)))));
}

/** Inhalt und eigene Antworten, eingeklappt (Zustand in openPins). */
function contentDetails(note, summary, sub = false) {
  const { body, answers } = entryParts(note.text);
  const details = h('details', { class: 'pin-details' + (sub ? ' sub' : ''), open: openPins.has(note.path) },
    h('summary', {}, summary),
    body ? renderMarkdown(body, mdCtx(note.path)) : h('p', { class: 'hint left' }, '(kein Inhalt)'),
    answers.length ? answersEl(answers, note.path) : null,
    sub ? null : h('button', { type: 'button', class: 'link', onclick: () => ui.openNote(note.path) }, '✏️ Bearbeiten'));
  details.addEventListener('toggle', () => { if (details.open) openPins.add(note.path); else openPins.delete(note.path); });
  return details;
}

function pinCard({ note, recent, fixed }, day) {
  const title = h('button', { type: 'button', class: 'st-card-title', title: 'Notiz öffnen', onclick: () => ui.openNote(note.path) }, note.title + '?');
  const meta = fixed ? h('div', { class: 'pin-meta' }, `📅 ${formatFixed(fixed.interval)} · ${dueText(fixed, day)}`) : null;
  const due = fixed?.isDue;
  // ohne recent-answer und nicht fällig: wie ein normales #pinned (Titel, Inhalt eingeklappt)
  if (!due && !recent) return h('li', { class: 'st-card pin-card' }, contentDetails(note, note.title + '?'), meta);

  const parts = [title, meta];
  if (recent) {
    const last = entryParts(note.text).answers.at(-1);
    parts.push(last ? answersEl([last], note.path) : h('div', { class: 'pin-meta' }, 'Noch keine Antwort.'));
  }
  if (due) parts.push(answerForm(note, fixed));
  if (due && !recent) parts.push(contentDetails(note, 'Inhalt & Antworten', true));
  return h('li', { class: 'st-card pin-card' + (due ? ' due' : '') }, ...parts);
}

function dueText(fixed, day) {
  const late = day - fixed.due;
  if (late > 0) return `🔥 ${late} Tag${late === 1 ? '' : 'e'} überfällig`;
  return late === 0 ? 'heute fällig' : `wieder am ${dayToGerman(fixed.due)}`;
}

/** Antwortfeld für eine fällige Karte mit festem Intervall: Bestätigen hängt die Antwort an und setzt #reviewed. */
function answerForm(note, fixed) {
  const ta = h('textarea', { class: 'answer-input', rows: 3, placeholder: 'Antwort …', 'aria-label': 'Antwort' }, drafts.get(note.path) || '');
  ta.addEventListener('input', () => { if (ta.value) drafts.set(note.path, ta.value); else drafts.delete(note.path); });
  const confirmBtn = h('button', { type: 'button', class: 'btn small', onclick: () => confirmAnswer(note.path, fixed, ta.value) }, 'Bestätigen');
  return h('div', { class: 'answer-box' }, ta, h('div', { class: 'btn-row' }, confirmBtn));
}

async function confirmAnswer(path, fixed, answer) {
  if (saving) return;
  if (!answer.trim() && !confirm('Ohne Antwort als erledigt markieren?')) return;
  saving = true;
  const day = today();
  try {
    await core.update(path, (text) => setReviewed(answer.trim() ? appendAnswer(text, answer, day) : text, day));
    drafts.delete(path);
    ui.toast(`Gespeichert ✓ – wieder am ${dayToGerman(addInterval(day, fixed.interval))}`);
  } catch (err) {
    ui.toast('Speichern fehlgeschlagen: ' + err.message, 5000);
  } finally {
    saving = false;
    if (document.activeElement && content.contains(document.activeElement)) document.activeElement.blur();
    view.request(render);
  }
}

/* ---------- Seite ---------- */

function render() {
  const children = [];
  if (!core.notes.size) {
    children.push(h('p', { class: 'hint left' }, core.syncing ? 'Index wird aufgebaut …' : 'Keine Notizen.'));
    view.show(children);
    return;
  }

  children.push(inboxEl(ui, watch));

  // Wichtige Todos: eingeklappt (nehmen sonst viel Platz); die Überschrift zeigt, wie viele ganz dringend sind
  const items = importantTodos();
  const urgent = items.filter((it) => it.prio >= 3).length;
  const todos = h('details', { class: 'todos-fold', open: todosOpen },
    h('summary', { class: 'section first' }, items.length ? `Wichtige Todos (${items.length})` : 'Wichtige Todos',
      urgent ? h('span', { class: 'todos-urgent' }, ` · ${urgent} dringend`) : null),
    !items.length
      ? h('p', { class: 'hint left' }, 'Nichts Dringendes 🎉 – wichtige Todos mit !!!!, ganz dringende mit !!!!!.')
      : h('ul', { class: 'todo-list' }, ...items.map((it) => h('li', {},
        h('button', { type: 'button', class: 'todo-item', onclick: () => open(it) },
          h('span', { class: 'todo-text prio-' + it.prio }, h('span', { class: 'prio-tag' }, PRIO_LABEL[it.prio]), it.text || '(ohne Text)'),
          h('span', { class: 'todo-where' }, where(it)))))));
  todos.addEventListener('toggle', () => { todosOpen = todos.open; });
  children.push(todos);

  const day = today();
  const pins = pinnedNotes(day);
  if (pins.length) {
    children.push(h('h2', { class: 'section' }, `Angepinnt (${pins.length})`),
      h('ul', { class: 'pin-list' }, ...pins.map((p) => pinCard(p, day))));
  }
  view.show(children.filter(Boolean));
}

/** Antworten von Claude und (am Computer) das Lebenszeichen des Watchers nachsehen; Punkt am Tab, solange etwas ungelesen ist. */
async function lookForAnswers() {
  if (document.hidden || !core.vault) return;
  const store = sharedSuggestions(core);
  await store.load();
  watch = await readWatch(ui);
  document.querySelector('#tabs [data-id="home"]')?.classList.toggle('has-news', store.cards().some((c) => c.unread));
  if (!root.hidden && !content.hidden) view.request(render);
}

/* ---------- Anleitung ---------- */

let helpEl = null;

/** Öffnet help.html über der App (Zurück, ×, Esc schließen); die App bleibt darunter, wie sie war. */
function openHelp() {
  if (helpEl) return;
  const close = (fromPop = false) => {
    if (!helpEl) return;
    helpEl.remove();
    helpEl = null;
    removeEventListener('popstate', onPop);
    removeEventListener('message', onMsg);
    removeEventListener('keydown', onKey, true);
    if (!fromPop && history.state && history.state.help) history.back();
  };
  const onPop = () => close(true);
  const onMsg = (e) => { if (e.origin === location.origin && e.data?.picker === 'close-help') close(); };
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
  const frame = h('iframe', { src: 'help.html', title: 'Anleitung', class: 'help-frame' });
  helpEl = h('div', { class: 'help-overlay', role: 'dialog', 'aria-label': 'Anleitung' },
    h('button', { type: 'button', class: 'icon-btn help-close', 'aria-label': 'Anleitung schließen', title: 'Schließen (Esc)', onclick: () => close() }, '×'),
    frame);
  document.body.append(helpEl);
  history.pushState({ ...(history.state || {}), help: true }, '');
  addEventListener('popstate', onPop);
  addEventListener('message', onMsg);
  addEventListener('keydown', onKey, true);
  frame.addEventListener('load', () => frame.contentWindow?.focus());
}

export default {
  id: 'home',
  title: 'Home',

  mount(_root, _ui) {
    root = _root;
    ui = _ui;
    core = ui.core;
    content = h('div', { class: 'home' });
    // nicht neu zeichnen, solange in einem Antwortfeld getippt wird (sonst ginge der Fokus verloren)
    view = stableView(content, { hold: () => saving || (document.activeElement?.tagName === 'TEXTAREA' && content.contains(document.activeElement)) });
    content.addEventListener('focusout', () => setTimeout(() => view.flush()));
    search = createSearch(ui, { onQuery: (active) => { content.hidden = active; search.hits.hidden = !active; } });
    search.hits.hidden = true;
    root.classList.add('home-panel');
    root.append(search.bar, search.hits, content, search.footer);
    // ? oben links: Anleitung (help.html) als Overlay
    search.bar.classList.add('with-help');
    search.bar.prepend(h('button', { type: 'button', class: 'icon-btn help-btn', 'aria-label': 'Anleitung', title: 'Anleitung: alle Funktionen und Syntax', onclick: openHelp }, '?'));

    setInterval(lookForAnswers, LOOK_EVERY);
    document.addEventListener('visibilitychange', lookForAnswers);
    document.addEventListener('chat-closed', lookForAnswers);
    core.on('status', ({ needsPermission }) => { if (!needsPermission && !sharedSuggestions(core).ready) lookForAnswers(); });

    let queued = false;
    core.on('change', () => {
      if (root.hidden || queued || content.hidden) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; view.request(render); });
    });
  },

  show() {
    search.refresh();
    if (!content.hidden) render();
    lookForAnswers();
  },
};
