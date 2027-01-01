// Gespräch mit Claude an einer Karte: eigene Fragen („- ?? …“ in den Antworten der Karte, siehe cardask.js) und Claudes
// Antworten als Chat – im Review unter der Karte und, von einer Mitteilung auf Home aus, als eigene Ansicht ohne Bewertung.
// Beantwortet wird am Computer von der Claude-Sitzung (/vl-watch, scripts/vl-ki.mjs). Schlägt sie Änderungen vor, öffnen sie
// sich zusammen im Editor „Gemeinsam bearbeiten“ (collection.js) mit denselben Bedienelementen wie bei einer VL.
import { h } from './dom.js';
import { renderMarkdown } from './markdown.js';
import { readAsks, openAsks } from './cardask.js';
import { sharedSuggestions, START } from './vlcheck.js';
import { openCollection } from './collection.js';
import { openPeek } from './peek.js';
import { appendAsk, cardBody, splitAnswers, today } from './srs.js';
import { contextOf } from './studydoc.js';

let inReview = null;      // zuletzt gezeichneter Chat im Review: { ui, box, redraw }
const drafts = new Map(); // angefangene Fragen (Pfad → Text)
const WATCH_FRESH = 15000;
const BUSY = 20 * 60 * 1000;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const plain = (md) => md.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();

/* ---------- Chat ---------- */

/** Antworten zu dieser Notiz (aus sharedSuggestions().cards()). */
const answersFor = (ui, note) => sharedSuggestions(ui.core).cards().filter((c) => c.note.path === note.path);

/** Kurzer Stand fürs Review: null ohne Fragen, sonst { n, text }. */
function chatState(ui, note) {
  const { asks } = readAsks(note.text);
  if (!asks.length) return null;
  const mine = answersFor(ui, note);
  const files = new Set(mine.flatMap((c) => c.open.map((s) => s.frage))).size;
  return { n: asks.length, text: mine.some((c) => c.unread) ? 'neue Antwort' : files ? plural(files, 'Datei ändern', 'Dateien ändern') : asks.some((a) => a.antwort == null) ? 'wartet' : '' };
}

export async function markRead(ui, note) {
  const store = sharedSuggestions(ui.core);
  for (const c of answersFor(ui, note).filter((x) => x.unread)) {
    try { await store.markRead(c, ui.desktop); } catch (err) { ui.toast('Nicht als gelesen gemerkt: ' + err.message, 4000); }
  }
}

function bubbles(ui, note, ctx) {
  const mine = answersFor(ui, note);
  const out = [];
  let tag = null;
  for (const a of readAsks(note.text).asks) {
    if (a.tag !== tag) out.push(h('div', { class: 'chat-day' }, tag = a.tag));
    out.push(h('div', { class: 'bubble me' }, a.frage));
    if (a.antwort == null) { out.push(h('div', { class: 'chat-wait' }, 'Wartet auf Claude')); continue; }
    const c = mine.find((x) => x.ask.frage === a.frage && x.ask.at === a.at);
    const files = c ? new Set(c.open.map((s) => s.frage)).size : 0;
    out.push(h('div', { class: 'bubble ai' + (c?.unread ? ' unread' : '') }, renderMarkdown(a.antwort, ctx),
      files ? h('button', { type: 'button', class: 'chat-files', title: 'Im Editor ansehen, annehmen oder ablehnen',
        onclick: () => openCollection(ui, c.notes.map((n) => n.path), { keepOrder: true, check: c.key }) },
      h('span', {}, '✎ ' + plural(files, 'Datei ändern', 'Dateien ändern')), h('span', { 'aria-hidden': 'true' }, '›')) : null));
  }
  return h('div', { class: 'chat' }, ...out);
}

/** Eingabezeile; `sent()` läuft nach dem Speichern. */
function composer(ui, note, sent) {
  const ta = h('textarea', { rows: 1, 'aria-label': 'Frage an Claude', placeholder: readAsks(note.text).asks.length ? 'Nachfragen …' : 'Was fragst du dich?' });
  const btn = h('button', { type: 'button', class: 'chat-send', 'aria-label': 'Frage senden', title: 'Frage senden' }, '↑');
  const grow = () => { btn.disabled = !ta.value.trim(); ta.style.height = 'auto'; if (ta.scrollHeight) ta.style.height = ta.scrollHeight + 2 + 'px'; };
  const send = async () => {
    const text = ta.value.trim().replace(/^(\?\?|Frage:)\s*/i, '');
    if (!text || ta.readOnly) return;
    ta.readOnly = btn.disabled = true;
    try {
      await ui.core.update(note.path, (cur) => appendAsk(cur, text, today()));
      drafts.delete(note.path);
      ta.blur();
      sent();
    } catch (err) {
      ta.readOnly = btn.disabled = false;
      ui.toast('Speichern fehlgeschlagen: ' + err.message, 4000);
    }
  };
  ta.value = drafts.get(note.path) || '';
  ta.addEventListener('input', () => { drafts.set(note.path, ta.value); grow(); });
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && ui.desktop) { e.preventDefault(); send(); } });
  btn.addEventListener('click', send);
  grow();
  requestAnimationFrame(grow); // Höhe erst messbar, wenn es steht
  return h('div', { class: 'chat-compose' }, ta, btn);
}

/**
 * Im Review unter der Karte: eingeklappt „Deine Fragen an Claude“ bzw. ohne Fragen ein Link zum Stellen. `state` = { open } der
 * Karte (bleibt beim Neuzeichnen), `redraw()` zeichnet sie neu.
 */
export function reviewChat(ui, note, ctx, state, redraw) {
  const st = chatState(ui, note);
  const focus = () => setTimeout(() => document.querySelector('.card-chat textarea')?.focus());
  if (!st && !state.open) return h('button', { type: 'button', class: 'link accent', onclick: () => { state.open = true; redraw(); focus(); } }, '?? Frage an Claude stellen');
  const box = h('details', { class: 'answers card-chat', open: !!state.open },
    h('summary', {}, st ? `Deine Fragen an Claude (${st.n})` : 'Frage an Claude', st?.text ? h('span', { class: 'ki-badge' }, st.text) : null),
    bubbles(ui, note, ctx), composer(ui, note, () => { state.open = true; redraw(); }));
  inReview = { ui, box, redraw };
  box.addEventListener('toggle', () => { state.open = box.open; if (box.open) markRead(ui, note); });
  return box;
}

/* ---------- Ansicht von einer Mitteilung aus ---------- */

let view = null; // { ui, path, el, body, foot, text, off }

function draw(first = false) {
  const { ui, path, el, body, foot } = view;
  const note = ui.core.get(path);
  if (!note) { if (!first) history.back(); return; }
  const typing = foot.contains(document.activeElement);
  view.text = note.text;
  const ctx = {
    openNote: (target) => {
      const want = target.toLowerCase().replace(/\.md$/, '');
      const hit = ui.core.list().find((n) => n.path.toLowerCase().replace(/\.md$/, '') === want || n.nameLower === want.split('/').at(-1));
      if (hit) openPeek(ui, hit, { label: 'Verlinkt' }); else ui.toast(`„${target}“ nicht gefunden`);
    },
    resolveImage: (link) => ui.resolveImage(link, path),
  };
  const { back } = splitAnswers(cardBody(note.text));
  const { rest, count } = readAsks(note.text);
  const top = el.scrollTop;
  body.replaceChildren(
    h('div', { class: 'card-deck' }, contextOf(note)),
    h('button', { type: 'button', class: 'card-front', title: 'Notiz öffnen', onclick: () => { const p = path; close(); ui.openNote(p); } }, note.title + '?'),
    h('div', { class: 'card-back' }, back.trim() ? renderMarkdown(back, ctx) : h('p', { class: 'hint left' }, '(leer)')),
    ...(count ? [h('details', { class: 'answers' }, h('summary', {}, `Deine Antworten (${count})`), renderMarkdown(rest.replace(/^::(\d{2}\.\d{2}\.\d{4})::\s*$/gm, '#### $1'), ctx))] : []),
    bubbles(ui, note, ctx));
  foot.replaceChildren(composer(ui, note, () => { draw(); el.scrollTop = el.scrollHeight; }));
  if (typing) foot.querySelector('textarea').focus();
  if (!first) el.scrollTop = top;
}

/** Karte mit Antwort und Gespräch zeigen, ohne Bewertung (das ist kein Review); ungelesene Antworten gelten danach als gelesen. */
export function openChat(ui, path) {
  if (view) close();
  const body = h('div', { class: 'card-frame' });
  const foot = h('div', { class: 'chat-foot' });
  const el = h('section', { class: 'collection-view chat-view', role: 'dialog', 'aria-label': 'Antwort von Claude' },
    h('header', { class: 'bar' }, h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Zurück', onclick: () => history.back() }, '←'), h('div', { class: 'bar-title' }, h('h1', {}, 'Antwort von Claude'))),
    body, foot);
  view = { ui, path, el, body, foot };
  draw(true);
  document.body.append(el);
  document.body.classList.add('chat-open');
  history.pushState({ chat: true }, '');
  const note = ui.core.get(path);
  const last = [...el.querySelectorAll('.bubble.unread')].at(-1) || [...el.querySelectorAll('.bubble.ai')].at(-1);
  if (last) el.scrollTop = Math.max(0, last.offsetTop - 140); // die eigene Frage darüber bleibt zu sehen
  if (note) markRead(ui, note);
  const mine = view;
  view.off = ui.core.on('change', () => { if (view === mine && ui.core.get(path)?.text !== mine.text) draw(); });
}

function close() {
  view?.off?.();
  view?.el.remove();
  view = null;
  document.body.classList.remove('chat-open');
}

// Zurück schließt die Ansicht; kommt man aus Editor, Nebenfenster oder Folie zurück, steht { chat } noch im Verlauf
window.addEventListener('popstate', (e) => {
  if (!view) return;
  if (history.state?.chat || history.state?.collection) return;
  e.stopImmediatePropagation();
  close();
  document.dispatchEvent(new Event('chat-closed'));
});

// Vorschläge im Editor durchgegangen: „x Dateien ändern“ neu zählen
document.addEventListener('suggestions-closed', async () => {
  const ui = view?.ui || inReview?.ui;
  if (!ui) return;
  await sharedSuggestions(ui.core).load();
  if (view) draw();
  if (inReview?.box.isConnected) inReview.redraw();
});

/* ---------- Home ---------- */

/** Abschnitt „Antworten von Claude“: Mitteilungen (weg, sobald gelesen), noch nicht entschiedene Änderungen, am Computer wartende Fragen. */
export function inboxEl(ui, watch) {
  const cards = sharedSuggestions(ui.core).cards();
  const fresh = cards.filter((c) => c.unread);
  const todo = cards.filter((c) => !c.unread && c.open.length);
  const waiting = ui.desktop ? ui.core.list().reduce((n, x) => n + openAsks(x.text).length, 0) : 0;
  const alive = watch && Date.now() - watch.at < (watch.status === 'arbeitet' ? BUSY : WATCH_FRESH);
  const off = waiting > 0 && !alive;
  if (!fresh.length && !todo.length && !off) return null;
  const row = (c) => {
    const files = new Set(c.open.map((s) => s.frage)).size;
    return h('button', { type: 'button', class: 'noti' + (c.unread ? '' : ' read'), onclick: () => openChat(ui, c.note.path) },
      h('span', { class: 'noti-icon', 'aria-hidden': 'true' }, '✦'),
      h('span', { class: 'noti-text' },
        h('span', { class: 'noti-top' }, h('span', {}, c.note.title + '?'), h('span', {}, new Date(c.at).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' }))),
        h('strong', {}, c.ask.frage), c.unread ? h('span', { class: 'noti-sub' }, plain(c.ask.antwort)) : null,
        files ? h('span', { class: 'ki-badge' }, plural(files, 'Datei ändern', 'Dateien ändern')) : null));
  };
  return h('section', { class: 'inbox' },
    h('h2', { class: 'section first' }, fresh.length ? `Antworten von Claude (${fresh.length})` : 'Antworten von Claude'),
    fresh.length || todo.length ? h('div', { class: 'notis' }, ...fresh.map(row), ...todo.map(row)) : null,
    off ? h('div', { class: 'vlc-bar inbox-off' }, h('span', {}, `${plural(waiting, 'Frage wartet', 'Fragen warten')}, der Watcher ist aus.`),
      h('button', { type: 'button', class: 'btn small', title: START, onclick: async () => {
        try { await navigator.clipboard.writeText(START); ui.toast('Kopiert – im Terminal einfügen'); } catch { ui.toast(START, 8000); }
      } }, 'Startbefehl kopieren')) : null);
}

/** Lebenszeichen des Watchers (nur am Computer, synct nicht). */
export async function readWatch(ui) {
  if (!ui.desktop) return null;
  try {
    let d = ui.core.vault;
    for (const name of ['.picker', 'ki']) d = await d.getDirectoryHandle(name);
    return JSON.parse(await (await (await d.getFileHandle('watch.json')).getFile()).text());
  } catch { return null; }
}
