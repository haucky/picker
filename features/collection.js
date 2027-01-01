// „Gemeinsam bearbeiten“: frei gewählte Fragen (z. B. aus der Suche, auch aus verschiedenen VLs) in einem Fragen-Editor
// wie Study. Jede Frage bleibt ihre eigene Datei: Ordner, Tag-Zeile, Frontmatter (Lernstand) und Antworten bleiben,
// auch wenn sie nicht angezeigt werden. Am Rand steht pro Frage eine Nummer mit Herkunft (Stapel · Datum); antippen
// zeigt und ändert die ganze Tag-Zeile (z. B. in eine andere VL verschieben).
//
// Zuordnung Frage ↔ Datei: Jede Frage-Zeile hat eine unsichtbare Markierung, die beim Tippen mitwandert
// (CodeMirror-Positionen). Dadurch ist eindeutig, welche Frage umbenannt und welche gelöscht wurde – die Nummer am Rand
// zeigt die Zuordnung live. Fehlt eine Nummer, kommt die Datei beim Speichern (nach Rückfrage) in den Papierkorb.
// Die Frage-Zeile umschreiben = Datei umbenennen (Lernstand bleibt, [[Links]] ziehen mit). Eine neue Frage-Zeile wird
// eine neue Frage mit Ordner und Tags der Frage darüber (Rand in derselben Farbe, „neu“).
import { StateField, StateEffect } from '../vendor/codemirror.js';
import { parseTags } from '../core.js';
import { h, copyQuestionLink, popMenu, closeMenu } from './dom.js';
import { createQuestionEditor, createIssues, questionLines } from './qeditor.js';
import {
  buildDoc, parseDoc, roundtripIssues, setContent, setTagLine, tagLineTags, dayOfNote, newNoteText, studyOrder, titleProblem,
} from './studydoc.js';
import { reviewState, nextReviewState, setReviewState, parseDecks, isConfig, srState, resetLearning, copyLearning } from './srs.js';
import { renameNote, checkTitle } from './rename.js';
import { createSteps, keepBackup } from './backup.js';
import { openPeek } from './peek.js';
import study from './study.js';
import { beforeAnswers } from './cardask.js';
import { createVLCheck } from './vlcheck.js';
import { isStreamsConfig } from './streamsdoc.js';
import { PROMPTS_PATH } from './prompts.js';

const DRAFT_KEY = 'collection-draft';
const STATE_LABEL = { open: 'offen', ready: 'bereit', skip: 'nicht abfragen', attention: 'überarbeiten' };
const COLORS = 6;

let view = null; // siehe openCollection
let lastUi = null; // für das Wiederherstellen per Zurück (popstate)

/* ---------- Markierungen der Frage-Zeilen ---------- */

/** Ähnlichkeit zweier Titel (0…1): gemeinsame Wörter. */
function similarity(a, b) {
  const wa = new Set(a.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean));
  const wb = new Set(b.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean));
  if (!wa.size || !wb.size) return 0;
  let n = 0;
  for (const w of wa) if (wb.has(w)) n++;
  return n / Math.max(wa.size, wb.size);
}

const cleanTitle = (t) => t.replace(/\s#\S.*$/, '').trim().replace(/\?+$/, '').trim();

const addMarker = StateEffect.define();

/**
 * StateField mit [{ id, pos }] – Positionen wandern mit jeder Änderung mit:
 * - Anfang der Zeile samt Zeilenumbruch gelöscht → Frage ist weg, Markierung fällt weg.
 * - Nur Text in der Zeile ersetzt (Frage umschreiben) → Markierung bleibt.
 * - Zeilenumbruch genau am Zeilenanfang eingefügt (Enter vor der Frage) → Markierung geht mit der Frage nach unten.
 * - Zeile in der Mitte geteilt → Markierung bleibt bei dem Teil, der dem bisherigen Titel ähnlicher ist.
 * `titleOf(id)` = Titel, mit dem die Markierung verglichen wird.
 */
function markerField(initial, titleOf) {
  return StateField.define({
    create: () => initial,
    update(markers, tr) {
      let out = markers;
      if (tr.docChanged) {
        out = [];
        for (const m of markers) {
          let dead = false;
          let pos = null;
          tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
            const ins = inserted.toString();
            if (fromA <= m.pos && m.pos < toA && tr.startState.doc.sliceString(fromA, toA).includes('\n')) dead = true;
            if (fromA !== toA || !ins.includes('\n')) return;
            if (fromA === m.pos) { pos = tr.changes.mapPos(m.pos, 1); return; }
            const line = tr.startState.doc.lineAt(m.pos);
            if (line.from !== m.pos || fromA <= m.pos || fromA > line.to) return;
            const head = line.text.slice(0, fromA - line.from);
            const tail = ins.slice(ins.lastIndexOf('\n') + 1) + line.text.slice(fromA - line.from);
            const t = titleOf(m.id) || '';
            if (tail.trim() && similarity(t, cleanTitle(tail)) > similarity(t, cleanTitle(head))) pos = fromB + ins.lastIndexOf('\n') + 1;
          });
          if (!dead) out.push({ id: m.id, pos: pos ?? tr.changes.mapPos(m.pos, -1) });
        }
      }
      for (const e of tr.effects) if (e.is(addMarker)) out = [...out, e.value];
      return out;
    },
  });
}

/**
 * Welche Frage-Zeile gehört zu welcher Frage? → Map Zeilenindex → id. Eine Markierung zählt nur am Anfang einer
 * Frage-Zeile; landen zwei auf derselben, gewinnt die mit dem ähnlicheren Titel.
 */
function assign(state, field, entries) {
  const doc = state.doc;
  const qs = new Map(questionLines(doc.toString().split('\n')).map((q) => [q.line, q]));
  const byLine = new Map();
  for (const m of state.field(field)) {
    const l = doc.lineAt(Math.min(m.pos, doc.length));
    if (l.from !== m.pos || !qs.has(l.number - 1)) continue;
    const i = l.number - 1;
    const title = qs.get(i).title;
    const e = entries.get(m.id);
    const score = !e ? -1 : e.title === title ? 2 : similarity(e.title || '', title);
    const prev = byLine.get(i);
    if (!prev || score > prev.score) byLine.set(i, { id: m.id, score });
  }
  return new Map([...byLine].map(([line, v]) => [line, v.id]));
}

/* ---------- Herkunft ---------- */

function decks(core) {
  const cfg = core.list().find((n) => isConfig(n.path));
  return cfg ? parseDecks(cfg.text) : [];
}

/** Herkunft aus den Tags: „Soziologie · 21.04.“ (Stapel bzw. erstes Tag, Datum der VL). */
function labelFor(tags, ds) {
  const lower = tags.map((t) => t.toLowerCase());
  const deck = ds.find((d) => { const dt = d.tag.toLowerCase(); return lower.some((t) => t === dt || t.startsWith(dt + '/')); });
  const tag = deck ? deck.name : (tags.find((t) => !/^date\//i.test(t)) || '').split('/').pop();
  const dm = tags.map((t) => /^date\/(\d{4})[/-](\d{1,2})[/-](\d{1,2})/i.exec(t)).find(Boolean);
  const date = dm ? `${dm[3].padStart(2, '0')}.${dm[2].padStart(2, '0')}.` : '';
  const short = tag.length > 18 ? tag.slice(0, 17) + '…' : tag;
  return [short, date].filter(Boolean).join(' · ');
}

/** Gehören die Tags zu einem Stapel aus Review.md? (Nur dann gibt es einen Review-Status.) */
const deckOf = (tags, ds) => {
  const lower = tags.map((t) => t.toLowerCase());
  return ds.find((d) => { const dt = d.tag.toLowerCase(); return lower.some((t) => t === dt || t.startsWith(dt + '/')); }) || null;
};

/**
 * Ist die Notiz eine Frage, die sich hier öffnen lässt? Karten aus einem Stapel oder Notizen mit #date/… (z. B. Diary),
 * nicht Review.md/Streams.md/Prompts.md, und der Inhalt muss sich als Frage-Block darstellen lassen.
 */
export function isQuestionNote(core, note) {
  if (!note || isConfig(note.path) || isStreamsConfig(note.path) || note.path.toLowerCase() === PROMPTS_PATH.toLowerCase()) return false;
  const tags = tagLineTags(note.text);
  if (!deckOf(tags, decks(core)) && !tags.some((t) => /^date\//i.test(t))) return false;
  return !roundtripIssues([note], tags).length;
}

const sameTags = (a, b) => a.map((t) => t.toLowerCase()).join(' ') === b.map((t) => t.toLowerCase()).join(' ');

function loadDraft() {
  try { return JSON.parse(localStorage.getItem(DRAFT_KEY)); } catch { return null; }
}
function dropDraft() { try { localStorage.removeItem(DRAFT_KEY); } catch { /* egal */ } }

/* ---------- Öffnen ---------- */

/**
 * Öffnet die Notizen `paths` zum gemeinsamen Bearbeiten (Reihenfolge: Datum, dann Titel; `keepOrder`: wie übergeben).
 * `proposal` (nur mit einer Notiz): Vorschlag, der die Frage ersetzt – { title, note, state, items: [{ title, back }],
 * onSaved({ created, deleted }) }. Der Editor startet dann mit den vorgeschlagenen Fragen statt der alten (die beim
 * Speichern in den Papierkorb kommt); neue Fragen bekommen Ordner und Tags der alten und den Status `state`.
 * Nach dem Speichern schließt er und ruft onSaved auf; Zurück verwirft den Vorschlag.
 * `check`: Schlüssel einer Kartenfrage (cardchat.js) – zeigt Claudes Änderungsvorschläge dazu wie im VL-Editor; die gefragte
 * Karte steht vorn, neue Fragen bekommen ihren Ordner und ihre Tags.
 * `split` (nur mit einer Notiz, aus dem Review): { onSaved({ path, created, deleted }) } – Karte von Hand aufteilen. Eigene
 * Antworten sind ausgeblendet und bleiben bei der alten Karte; neue Fragen übernehmen Status und Lernstand. Speichern schließt.
 */
export function openCollection(ui, paths, { keepOrder = false, proposal = null, check = null, split = null } = {}) {
  return open(ui, paths, keepOrder, proposal, check, split);
}

function open(ui, paths, keepOrder, proposal, checkKey, split) {
  if (view) closeView({ force: true });
  const core = ui.core;
  const ds = decks(core);
  const notes = paths.map((p) => core.get(p)).filter(Boolean);
  if (!keepOrder) notes.sort((a, b) => (dayOfNote(a) ?? Infinity) - (dayOfNote(b) ?? Infinity) || a.title.localeCompare(b.title, 'de'));
  // Notizen, deren Inhalt eine Zeile hat, die als Frage gelten würde, könnten nicht sauber zurückgeschrieben werden
  const shown = (n) => ({ title: n.title, text: split ? beforeAnswers(n.text) : n.text });
  const skipped = notes.filter((n) => roundtripIssues([shown(n)], tagLineTags(n.text)).length);
  const usable = notes.filter((n) => !skipped.includes(n));
  if (!usable.length) { ui.toast('Diese Notizen lassen sich hier nicht bearbeiten (Inhalt mit Frage-Zeilen).', 4000); return false; }
  const single = usable.length === 1 && !skipped.length;

  // Einträge: vorhandene Dateien (id 1…n) und neue Fragen (höhere ids, path null)
  const entries = new Map();
  usable.forEach((n, i) => {
    const tags = tagLineTags(n.text);
    entries.set(i + 1, { id: i + 1, path: n.path, title: n.title, text: n.text, folder: n.path.includes('/') ? n.path.slice(0, n.path.lastIndexOf('/')) : '',
      tags, tagsBase: tags, color: i % COLORS, parent: null, tail: split ? n.text.slice(beforeAnswers(n.text).length).trim() : '' });
  });
  const parts = usable.map((n) => buildDoc([shown(n)], tagLineTags(n.text)));
  const base = parts.join('\n');
  const starts = [];
  let pos = 0;
  for (const p of parts) { starts.push(pos); pos += p.length + 1; }
  let markers = usable.map((n, i) => ({ id: i + 1, pos: starts[i] }));
  const statesBase = new Map(usable.map((n, i) => [i + 1, reviewState(n.text)]));
  const states = new Map(statesBase);
  let nextId = usable.length + 1;
  let text = base;
  if (proposal) {
    const orig = usable[0];
    text = buildDoc(proposal.items.map((it) => ({ title: it.title, text: setContent(orig.text, it.back || '') })), tagLineTags(orig.text));
    markers = []; // alte Frage ist nicht im Dokument → kommt beim Speichern in den Papierkorb
  }

  // Entwurf derselben Auswahl wiederherstellen (Text, Zuordnung, neue Fragen, Tags, Status)
  const key = (split ? 'aufteilen\n' : '') + usable.map((n) => n.path).join('\n');
  const draft = loadDraft();
  if (!proposal && draft && draft.key === key && draft.text !== base) {
    text = draft.text;
    markers = draft.markers;
    for (const [k, st] of Object.entries(draft.states || {})) states.set(Number(k), st);
    for (const d of draft.entries || []) {
      const e = entries.get(d.id);
      if (e) e.tags = d.tags;
      else entries.set(d.id, { id: d.id, path: null, title: d.title, text: null, folder: d.folder, tags: d.tags, tagsBase: [], color: d.color, parent: d.parent });
      nextId = Math.max(nextId, d.id + 1);
    }
    ui.toast('Ungespeicherter Entwurf wiederhergestellt', 3500);
  }

  const field = markerField(markers, (id) => entries.get(id)?.title);
  const host = h('div', { class: 'md-editor', 'aria-label': 'Fragen' });
  const issues = createIssues((line) => v.cm.jumpToLine(line));
  const save = h('button', { type: 'button', class: 'btn small', onclick: () => saveAll() }, 'Speichern');
  const count = h('span', { class: 'count' });
  const check = checkKey ? createVLCheck(ui, {
    key: checkKey,
    items: () => parseDoc(v.cm.value).items,
    state: () => 'open',
    titleNow: (title) => {
      const e = [...entries.values()].find((x) => x.path && x.title === title);
      const line = e && v.cm && [...assignment()].find(([, id]) => id === e.id)?.[0];
      return line == null ? title : questionLines(v.cm.value.split('\n')).find((q) => q.line === line)?.title ?? title;
    },
    rename: (from, value) => {
      const next = value.trim().replace(/\?+$/, '').trim();
      const problem = titleProblem(next);
      if (problem) { ui.toast(problem, 4000); return false; }
      const lines = v.cm.value.split('\n');
      const qs = questionLines(lines);
      if (next !== from && qs.some((q) => q.title === next)) { ui.toast('Diese Frage gibt es hier schon', 4000); return false; }
      const hit = qs.find((q) => q.title === from);
      if (!hit) return true;
      const at = lines.slice(0, hit.line).reduce((n, l) => n + l.length + 1, 0);
      v.cm.view.dispatch({ changes: { from: at, to: at + from.length, insert: next } });
      return true;
    },
    save: async () => false,
  }) : null;
  const el = h('section', { class: 'collection-view', role: 'dialog', 'aria-label': 'Gemeinsam bearbeiten' },
    h('header', { class: 'bar' },
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Zurück', onclick: () => history.back() }, '←'),
      h('div', { class: 'bar-title' }, h('h1', { class: 'ellipsis' }, proposal?.title || (split ? 'Bearbeiten oder aufteilen' : checkKey ? 'Vorschläge von Claude' : single ? 'Frage' : 'Gemeinsam bearbeiten')), h('div', { class: 'bar-sub' }, count)),
      single && !proposal && !split ? h('button', { type: 'button', class: 'icon-btn coll-more', 'aria-label': 'Mehr', title: 'In VL öffnen, als Datei bearbeiten …',
        onclick: (ev) => moreMenu(ev.currentTarget.getBoundingClientRect()) }, '⋯') : null,
      save),
    proposal ? h('p', { class: 'path' }, proposal.note) : split ? h('p', { class: 'path' }, 'Neue Zeile mit „?“ am Ende = neue Karte mit denselben Tags und demselben Lernstand.'
      + (entries.get(1).tail ? ' Deine Antworten sind ausgeblendet und bleiben bei der alten Karte.' : '')) : single || checkKey ? null : h('p', { class: 'path' }, 'Jede Frage bleibt ihre Datei (Nummer am Rand). Frage umschreiben = umbenennen, Frage löschen = Papierkorb, ' +
      'neue Frage = Ordner und Tags der Frage darüber. Nummer antippen = Tags/VL ändern. Punkt antippen = Review-Status, ' +
      'lang drücken bzw. Rechtsklick = Menü.'),
    skipped.length ? h('div', { class: 'notice' }, h('strong', {}, 'Nicht im Editor: '),
      skipped.map((n) => n.title + '?').join(', '), ' – ihr Inhalt hat Zeilen, die als Frage gelten würden.') : null,
    issues.errors, issues.warnings, check?.bar, host);
  document.body.append(el);
  document.body.classList.add('collection-open');

  const v = { el, ui, core, ds, entries, field, states, statesBase, base, key, issues, save, count, cm: null,
    check, checkKey, split, newState: proposal?.state || (split ? statesBase.get(1) : 'open'), onSaved: proposal?.onSaved || null };
  view = v;

  const assignment = () => assign(v.cm.view.state, field, entries);
  // vor dem ersten Aufbau (v.cm noch nicht da): n-te Frage-Zeile = n-te Datei
  const idAt = (line) => (v.cm ? assignment().get(line) : questionLines(text.split('\n')).findIndex((q) => q.line === line) + 1 || undefined);
  const badgeClick = (line, rect) => editTags(line, rect);

  v.cm = createQuestionEditor(ui, {
    parent: host,
    doc: text,
    onChange: () => { adoptNew(); storeDraft(); update(); },
    questionExtra: (q, line) => {
      const id = idAt(line);
      if (id == null) return [];
      if (!deckOf(entries.get(id)?.tags || [], ds)) return []; // Review-Status nur für Karten aus einem Stapel
      const st = v.states.get(id) || 'open';
      const out = [{ line, dot: { class: st, title: `Review: ${STATE_LABEL[st]} – antippen zum Ändern, lang drücken bzw. Rechtsklick für mehr`,
        onClick: (l) => cycleState(l), onMenu: (l, rect) => questionMenu(l, rect) } }];
      if (st !== 'open') out.push({ line, class: 'cm-q-' + st });
      return out;
    },
    decorateExtra: (doc) => blockMarks(doc),
    openLink: (target) => {
      const want = target.toLowerCase().replace(/\.md$/, '');
      const hit = core.list().find((n) => n.path.toLowerCase().replace(/\.md$/, '') === want || n.nameLower === want.split('/').at(-1));
      if (hit) openPeek(ui, hit, { label: 'Verlinkt' }); else ui.toast(`„${target}“ nicht gefunden`);
    },
    resolveImage: (link) => ui.resolveImage(link, usable[0].path),
    extensions: check ? [field, check.extension] : [field],
  });
  check?.attach(v.cm);
  if (check) host.addEventListener('focusin', (e) => { if (!e.target.closest('.vlc-neu, .vlc-beleg, .vlc-hier-btn, .vlc-text')) check.stop(); });
  v.cm.refresh();

  /**
   * Neue Frage-Zeilen (ohne Markierung) werden neue Fragen: Ordner, Tags und Farbe von der Frage darüber
   * (ganz oben: von der darunter). Läuft nach der Änderung, nicht während.
   */
  let adopting = false;
  function adoptNew() {
    if (adopting) return;
    adopting = true;
    setTimeout(() => {
      adopting = false;
      if (view !== v) return;
      const state = v.cm.view.state;
      const map = assignment();
      const qs = questionLines(state.doc.toString().split('\n'));
      const effects = [];
      for (const q of qs) {
        if (map.has(q.line)) continue;
        const above = [...map].filter(([l]) => l < q.line).sort((a, b) => b[0] - a[0])[0];
        const below = [...map].filter(([l]) => l > q.line).sort((a, b) => a[0] - b[0])[0];
        const parent = (checkKey && entries.get(1)) || entries.get((above || below || [])[1]) || [...entries.values()].find((e) => e.path) || null;
        const id = nextId++;
        // Reihenfolge (study-order) richtet sich nach der Datei-Frage, an der die neue hängt
        const anchor = parent && !parent.path ? parent.parent : parent?.id ?? null;
        entries.set(id, { id, path: null, title: q.title, text: null, folder: parent ? parent.folder : '', tags: parent ? parent.tags.filter((t) => !split || !/^n\/\d+$/i.test(t)) : [], // #n/4 (erwartete Punkte) gilt nur für die alte
         
          tagsBase: [], color: parent ? parent.color : 0, parent: anchor });
        v.states.set(id, v.newState);
        map.set(q.line, id);
        effects.push(addMarker.of({ id, pos: state.doc.line(q.line + 1).from }));
      }
      if (effects.length) { v.cm.view.dispatch({ effects }); v.cm.refresh(); storeDraft(); update(); }
    });
  }

  /** Rand: Block jeder Frage farbig, an der Frage „Nummer · Herkunft“ (antippen = Tags); neue Fragen „neu“. */
  function blockMarks(doc) {
    const lines = doc.split('\n');
    const qs = questionLines(lines);
    const map = v.cm ? assignment() : new Map(qs.map((q, i) => [q.line, i + 1]));
    const out = [];
    qs.forEach((q, k) => {
      const e = entries.get(map.get(q.line));
      const end = k + 1 < qs.length ? qs[k + 1].line : lines.length;
      const cls = e ? `cm-origin cm-origin-${e.color}` : 'cm-origin cm-origin-new';
      for (let i = q.line; i < end; i++) out.push({ line: i, class: cls + (i === q.line ? ' cm-origin-first' : '') });
      if (!e) return;
      const label = labelFor(e.tags, ds);
      const moved = e.path && !sameTags(e.tags, e.tagsBase);
      out.push({ line: q.line, badge: {
        text: `${e.path ? e.id : 'neu'}${label ? ' · ' + label : ''}${moved ? ' ✎' : ''}`,
        class: 'origin-badge' + (e.path ? '' : ' new') + (moved ? ' moved' : ''),
        title: (e.path || `neu in ${e.folder || '(oberster Ordner)'}`) + '\n' + e.tags.map((t) => '#' + t).join(' ') + '\nAntippen: Tags ändern',
        onClick: badgeClick,
        at: lines[q.line].length,
      } });
    });
    return out;
  }

  function update() {
    const map = assignment();
    const ids = new Set(map.values());
    const gone = [...entries.values()].filter((e) => e.path && !ids.has(e.id));
    const fresh = [...entries.values()].filter((e) => !e.path && ids.has(e.id));
    count.textContent = single
      ? [labelFor(entries.get(1).tags, ds) || entries.get(1).folder, fresh.length && `+ ${fresh.length} neu`, gone.length && 'wird gelöscht'].filter(Boolean).join(' · ')
      : `${[...ids].filter((id) => entries.get(id)?.path).length} von ${[...entries.values()].filter((e) => e.path).length} Fragen` +
        (fresh.length ? ` · ${fresh.length} neu` : '') + (gone.length ? ` · ${gone.length} wird gelöscht` : '');
    const parsed = parseDoc(v.cm.value);
    issues.show(parsed);
    save.disabled = !isDirty();
  }

  function cycleState(line) {
    const id = assignment().get(line);
    if (id == null) return;
    v.states.set(id, nextReviewState(v.states.get(id) || 'open'));
    storeDraft();
    v.cm.refresh();
    update();
  }

  /** Tags einer Frage bearbeiten: die ganze Tag-Zeile, mit Vorschau, wohin die Frage damit gehört. */
  function editTags(line, rect) {
    const e = entries.get(assignment().get(line));
    if (!e) return;
    const input = h('input', { type: 'text', class: 'qmenu-input tags-input', value: e.tags.map((t) => '#' + t).join(' '),
      'aria-label': 'Tags', autocapitalize: 'off', spellcheck: 'false' });
    const preview = h('div', { class: 'qmenu-note' });
    const msg = h('div', { class: 'card-rename-msg', hidden: true });
    const show = () => {
      const tags = parseTags(input.value);
      const label = labelFor(tags, ds);
      preview.textContent = tags.length ? `→ ${label || 'ohne Stapel'}` : 'Keine Tags';
    };
    const ok = () => {
      const tags = parseTags(input.value);
      if (!tags.length) { msg.textContent = 'Mindestens ein Tag (z. B. Stapel und #date/JJJJ/MM/TT).'; msg.hidden = false; return; }
      e.tags = tags;
      closeMenu();
      storeDraft();
      v.cm.refresh();
      update();
    };
    input.addEventListener('input', show);
    input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); ok(); } });
    const item = (label, run, cls = '') => h('button', { type: 'button', class: 'qmenu-item' + cls, onclick: run }, label);
    popMenu(rect, (box) => box.replaceChildren(
      h('div', { class: 'qmenu-label' }, e.path ? `${e.id} · ${e.path}` : `Neue Frage in ${e.folder || '(oberster Ordner)'}`),
      input, preview, msg,
      h('div', { class: 'qmenu-row' }, item('Abbrechen', closeMenu),
        !sameTags(e.tags, e.tagsBase) && e.path ? item('Zurücksetzen', () => { input.value = e.tagsBase.map((t) => '#' + t).join(' '); show(); }) : null,
        item('Übernehmen', ok, ' accent'))), 'tags-menu');
    show();
    setTimeout(() => input.focus());
  }

  function questionMenu(line, rect) {
    const e = entries.get(assignment().get(line));
    const title = questionLines(v.cm.value.split('\n')).find((q) => q.line === line)?.title;
    if (!title) return;
    const item = (label, run, t) => h('button', { type: 'button', class: 'qmenu-item', role: 'menuitem', title: t, onclick: () => { closeMenu(); run(); } }, label);
    const ai = ui.prompts && ui.prompts.available();
    const block = () => {
      const lines = v.cm.value.split('\n');
      const qs = questionLines(lines);
      const k = qs.findIndex((q) => q.line === line);
      const end = k + 1 < qs.length ? qs[k + 1].line : lines.length;
      return { text: lines.slice(line, end).join('\n').trim(), endPos: lines.slice(0, end).join('\n').replace(/\s+$/, '').length };
    };
    popMenu(rect, (box) => box.replaceChildren(...[
      e ? h('div', { class: 'qmenu-label' }, e.path ? `${e.id} · ${e.path}` : 'Neue Frage') : null,
      item('🔗 Link kopieren', () => copyQuestionLink(ui, title), `[[${title}]] in die Zwischenablage`),
      e ? item('🏷 Tags / VL ändern', () => editTags(line, rect)) : null,
      e && deckOf(e.tags, ds) ? item(v.states.get(e.id) === 'attention' ? '🟢 Überarbeitet – wieder bereit' : '🔴 Muss überarbeitet werden', () => {
        v.states.set(e.id, v.states.get(e.id) === 'attention' ? 'ready' : 'attention');
        storeDraft();
        v.cm.refresh();
        update();
      }, 'Rot: wird im Review übersprungen, bis die Frage wieder bereit (grün) ist (beim Speichern)') : null,
      e?.path && srState(e.text) ? item('⟲ Neu lernen', async () => {
        try {
          let after;
          await core.update(e.path, (t) => (after = resetLearning(t)));
          e.text = after; // sonst meldet Speichern „außerhalb geändert“
          v.states.set(e.id, v.states.get(e.id) === 'open' ? 'ready' : v.states.get(e.id));
          v.statesBase.set(e.id, reviewState(after));
          v.cm.refresh();
          update();
          ui.toast(`„${e.title}?“ kommt im Review wieder als neue Karte`, 3500);
        } catch (err) { ui.toast('Zurücksetzen fehlgeschlagen: ' + err.message, 5000); }
      }, 'Lernstand zurücksetzen – kommt im Review wieder als neue Karte (sofort gespeichert)') : null,
      e?.path ? item('↗ Im Nebenfenster öffnen', () => { const n = core.get(e.path); if (n) openPeek(ui, n, { label: 'Datei' }); }) : null,
      ...(ai ? ui.prompts.list().slice(0, 3).map((pr) => item('✦ ' + pr.name, () => ui.prompts.run({
        input: pr.name, text: block().text,
        insert: (out) => { const b = block(); if (out) v.cm.view.dispatch({ changes: { from: b.endPos, insert: '\n' + out }, scrollIntoView: true }); },
        focusBack: () => {},
      }), pr.prompt)) : []),
    ].filter(Boolean)));
  }

  /** ⋯ in der Kopfzeile (Einzelansicht): woanders öffnen, Link kopieren. */
  function moreMenu(rect) {
    const e = entries.get(1);
    const item = (label, run, t) => h('button', { type: 'button', class: 'qmenu-item', role: 'menuitem', title: t, onclick: () => { closeMenu(); run(); } }, label);
    popMenu({ left: rect.right - 260, top: rect.top, bottom: rect.bottom }, (box) => box.replaceChildren(...[
      deckOf(e.tags, ds) ? item('↗ In VL öffnen', () => leaveTo('vl'), 'Ganze VL in Study, an dieser Frage – Zurück kommt hierher') : null,
      item('✎ Als Datei bearbeiten', () => leaveTo('file'), 'Roher Editor mit Frontmatter und Tag-Zeile – Zurück kommt hierher'),
      item('🔗 Link kopieren', () => copyQuestionLink(ui, e.title), `[[${e.title}]] in die Zwischenablage`),
    ].filter(Boolean)));
  }

  /**
   * Diese Frage woanders öffnen: ganze VL in Study (an der Frage) oder roher Datei-Editor. Der Verlaufseintrag dieser
   * Ansicht bleibt – Zurück von dort öffnet sie wieder (siehe popstate), ein weiteres Zurück führt zur Suche.
   */
  function leaveTo(where) {
    if (isDirty()) { ui.toast('Erst speichern – sonst würden zwei Editoren dieselbe Datei ändern.', 3500); return; }
    const e = entries.get(1);
    closeView({ force: true });
    if (where === 'vl') { ui.selectTab('study'); study.openTodo(e.path, null, { direct: true }); } else ui.openNote(e.path);
  }

  function storeDraft() {
    if (v.onSaved) return; // Vorschlag: kein Entwurf (Zurück verwirft ihn, Sicherung über keepBackup)
    try {
      if (!isDirty()) { dropDraft(); return; }
      localStorage.setItem(DRAFT_KEY, JSON.stringify({
        key, text: v.cm.value, markers: v.cm.view.state.field(field), states: Object.fromEntries(v.states),
        entries: [...entries.values()].filter((e) => !e.path || !sameTags(e.tags, e.tagsBase))
          .map((e) => ({ id: e.id, title: e.title, folder: e.folder, tags: e.tags, color: e.color, parent: e.parent })),
      }));
    } catch { /* egal */ }
  }

  v.update = update;
  lastUi = ui;
  // Verlaufseintrag mit allem, was zum Wiederherstellen nötig ist (Zurück aus VL/Datei-Editor kommt hierher)
  v.nav = { collection: true, paths: usable.map((n) => n.path), tab: ui.activeTab?.(), check: checkKey };
  history.pushState(v.nav, '');
  if (proposal) adoptNew(); // vorgeschlagene Fragen als neue Fragen übernehmen
  update();
  window.scrollTo(0, 0);
  return true;
}

function statesDiffer(a, b) {
  for (const k of b.keys()) if ((a.get(k) || 'open') !== (b.get(k) || 'open')) return true;
  return false;
}

const isDirty = () => !!view && !!view.cm && (view.cm.value !== view.base || statesDiffer(view.states, view.statesBase) ||
  [...view.entries.values()].some((e) => e.path && !sameTags(e.tags, e.tagsBase)));

/* ---------- Schließen ---------- */

function closeView({ force = false } = {}) {
  if (!view) return true;
  if (!force && isDirty()) {
    if (!confirm('Ungespeicherte Änderungen verwerfen?\n\n(Sie bleiben als Sicherung erhalten.)')) return false;
    keepBackup('collection:' + view.key, { text: view.cm.value });
    dropDraft();
    view.check?.discarded();
  }
  closeMenu();
  view.check?.destroy();
  view.cm.destroy();
  view.el.remove();
  document.body.classList.remove('collection-open');
  if (view.check) view.check.settled().catch(() => {}).then(() => document.dispatchEvent(new Event('suggestions-closed'))); // Chat an der Karte
  view = null;
  return true;
}

// Zurück schließt die Ansicht. Die anderen Module (Study, Review, Notiz-Editor) bekommen dieses Zurück nicht mit –
// es gehört der Ansicht (dieses Modul wird vor ihnen geladen, sein Listener läuft zuerst).
window.addEventListener('popstate', (e) => {
  const st = history.state;
  if (!view && st && st.collection && st.paths && lastUi) {
    // zurück auf den Eintrag einer geschlossenen Ansicht (z. B. aus der VL oder dem Datei-Editor): wieder öffnen –
    // erst nachdem die anderen Module ihr Zurück erledigt haben (z. B. VL schließen), und nur wenn es dabei bleibt
    setTimeout(() => {
      const now = history.state;
      if (view || !now || !now.collection || !now.paths || now.paths.join('\n') !== st.paths.join('\n')) return;
      if (now.tab) lastUi.selectTab(now.tab);
      reopen(lastUi, now.paths, now.check);
    });
    return;
  }
  if (!view || (st && (st.collection || st.peek))) return;
  e.stopImmediatePropagation();
  if (saving) {
    // während des Speicherns nicht schließen und nicht „verwerfen?“ fragen – gleich danach geht es normal weiter
    history.pushState(view.nav, '');
    view.ui.toast('Wird gespeichert … gleich nochmal Zurück', 2500);
    return;
  }
  if (!closeView()) history.pushState(view.nav, '');
});
window.addEventListener('beforeunload', (e) => { if (isDirty()) e.preventDefault(); });
document.addEventListener('keydown', (e) => {
  if (view && (e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); saveAll(); }
});

/* ---------- Speichern ---------- */

let saving = false;

async function saveAll() {
  const v = view;
  if (!v || saving) return;
  const { core, ui, entries } = v;
  const parsed = parseDoc(v.cm.value);
  const map = assign(v.cm.view.state, v.field, entries);
  const items = parsed.items.map((it) => ({ ...it, id: map.get(it.line) }));
  if (parsed.errors.length || items.some((it) => it.id == null)) {
    v.update();
    ui.toast(parsed.errors.length ? 'So kann nicht gespeichert werden – siehe oben.' : 'Einen Moment …', 3000);
    return;
  }
  const exists = (path) => { const p = path.toLowerCase(); for (const k of core.notes.keys()) if (k.toLowerCase() === p) return true; return false; };
  const fail = (line, msg) => { ui.toast(msg, 5000); v.cm.jumpToLine(line); };

  const plan = [];
  const creates = [];
  const deletes = [];
  const newPaths = new Set();
  for (const e of entries.values()) {
    const it = items.find((x) => x.id === e.id);
    if (!e.path) {
      if (!it) continue;
      // neue Frage: Ordner und Tags (von der Frage darüber bzw. geändert), Reihenfolge direkt hinter der Frage darüber
      const problem = titleProblem(it.title);
      if (problem) return fail(it.line, `„${it.title}?“: ${problem}`);
      const path = (e.folder ? e.folder + '/' : '') + it.title + '.md';
      if (exists(path) || newPaths.has(path.toLowerCase())) return fail(it.line, `„${it.title}?“ gibt es in ${e.folder || 'diesem Ordner'} schon`);
      newPaths.add(path.toLowerCase());
      const parent = entries.get(e.parent);
      const po = parent?.text ? studyOrder(parent.text) : Infinity;
      const order = Number.isFinite(po) ? +(po + 0.01 * (creates.filter((c) => c.parent === e.parent).length + 1)).toFixed(4) : null;
      const own = new Set(e.tags.map((t) => t.toLowerCase()));
      const tags = [...e.tags, ...it.tags.filter((t) => !own.has(t.toLowerCase()))];
      const fresh = newNoteText(tags, it.body, order, v.states.get(e.id) || 'open');
      creates.push({ e, path, parent: e.parent, title: it.title, text: v.split && parent?.text ? copyLearning(parent.text, fresh) : fresh });
      continue;
    }
    if (!it) { deletes.push(e); continue; }
    let text = setContent(e.text, [it.body, e.tail].filter(Boolean).join('\n\n'));
    if (!sameTags(e.tags, e.tagsBase)) text = setTagLine(text, e.tags);
    const own = new Set(e.tags.map((t) => t.toLowerCase()));
    const extra = it.tags.filter((t) => !own.has(t.toLowerCase()));
    if (extra.length) text = setTagLine(text, [...e.tags, ...extra]);
    const st = v.states.get(e.id) || 'open';
    if (st !== reviewState(e.text)) text = setReviewState(text, st);
    const rename = it.title !== e.title ? checkTitle(core, e.path, it.title, { question: true }) : null;
    if (rename?.error) return fail(it.line, `„${it.title}?“: ${rename.error}`);
    if (rename && newPaths.has(rename.path.toLowerCase())) return fail(it.line, `„${it.title}?“ gibt es hier zweimal`);
    plan.push({ e, text, rename: rename && !rename.same ? rename : null });
  }
  const changes = plan.filter((p) => p.text !== p.e.text || p.rename);
  if (!changes.length && !deletes.length && !creates.length) { ui.toast('Nichts zu speichern'); return; }
  if (v.onSaved) {
    // Vorschlag: immer nachfragen (⌘S aus Gewohnheit soll nicht gleich anlegen)
    const lines = items.map((it) => `• ${it.title}?${entries.get(it.id)?.path ? '' : '  (neu)'}`);
    if (!confirm(`So übernehmen?\n\n${creates.length === 1 ? '1 neue Frage' : creates.length + ' neue Fragen'}:\n${lines.join('\n')}` +
      (deletes.length ? `\n\nIn den Papierkorb (.trash):\n${deletes.map((e) => `• ${e.title}?`).join('\n')}` : ''))) return;
  } else if (deletes.length && !confirm(`${deletes.length === 1 ? 'Diese Frage kommt' : 'Diese Fragen kommen'} in den Papierkorb (.trash):\n\n` +
    deletes.map((e) => `• ${e.id}: ${e.title}?  (${labelFor(e.tagsBase, v.ds) || e.path})`).join('\n') + '\n\nSpeichern?')) return;

  saving = true;
  v.save.disabled = true;
  v.save.textContent = 'Speichert …';
  const step = createSteps(30000);
  const errors = [];
  const done = { updated: 0, renamed: 0, created: 0, deleted: 0, relinked: 0 };
  try {
    await step(() => core.requireAccess(), 'Zugriff prüfen');
    // außerhalb geändert?
    const changed = [];
    for (const e of [...changes.map((p) => p.e), ...deletes]) {
      const cur = await step(() => core.read(e.path), 'Lesen').catch(() => null);
      if (cur != null && cur !== e.text) changed.push(e.title);
    }
    if (changed.length && !confirm('Seit dem Öffnen außerhalb geändert:\n\n' + changed.map((t) => `• ${t}`).join('\n') +
      '\n\nTrotzdem mit deinem Stand überschreiben?')) return;
    for (const p of changes) {
      try {
        if (p.text !== p.e.text) { await step(() => core.update(p.e.path, p.text)); done.updated++; }
        if (p.rename) {
          const res = await renameNote(core, p.e.path, p.rename, { step });
          done.renamed++;
          done.relinked += res.relinked;
          errors.push(...res.failed);
          p.e.path = res.path;
          p.e.title = p.rename.title;
        }
      } catch (err) {
        errors.push(`${p.e.title}: ${err.message}`);
      }
    }
    for (const c of creates) {
      try {
        await step(() => core.create(c.path, c.text));
        c.e.path = c.path;
        done.created++;
      } catch (err) {
        errors.push(`${c.title}: ${err.message}`);
      }
    }
    for (const e of deletes) {
      try { await step(() => core.trash(e.path)); done.deleted++; } catch (err) { errors.push(`${e.title}: ${err.message}`); }
    }
  } catch (err) {
    errors.push(err.message);
  } finally {
    saving = false;
    v.save.textContent = 'Speichern';
  }
  const summary = [done.updated && `${done.updated} geändert`, done.renamed && `${done.renamed} umbenannt`, done.created && `${done.created} neu`,
    done.deleted && `${done.deleted} gelöscht`, done.relinked && `Links in ${done.relinked} Notizen angepasst`].filter(Boolean).join(', ');
  if (errors.length) {
    alert('Nicht alles wurde gespeichert' + (summary ? ` (${summary})` : '') + ':\n\n' + errors.join('\n'));
    v.update();
    return;
  }
  // Vorschlag: schließen und Bescheid geben (z. B. Review hängt die neuen Karten an)
  if (v.onSaved) {
    closeView({ force: true });
    history.back();
    v.onSaved({ created: creates.filter((c) => c.e.path).map((c) => c.path), deleted: deletes.map((e) => e.path) });
    return;
  }
  if (v.split) {
    dropDraft();
    closeView({ force: true });
    history.back();
    v.split.onSaved({ path: entries.get(1).path, created: creates.filter((c) => c.e.path).map((c) => c.path), deleted: deletes.map((e) => e.path) });
    return;
  }
  // neu aufbauen: übrige und neue Fragen mit frischem Stand, in der Reihenfolge des Dokuments
  dropDraft();
  const order = items.map((it) => entries.get(it.id)).filter((e) => e && e.path).map((e) => e.path);
  const tab = v.nav.tab;
  v.check?.saved(); // braucht die Umbenennungen noch
  await v.check?.settled();
  closeView({ force: true });
  history.replaceState({ collection: true, paths: order, tab, check: v.checkKey }, '');
  if (order.length) reopen(ui, order, v.checkKey); else history.back();
  ui.toast(`Gespeichert ✓ ${summary}`, 4000);
}

/** Nach dem Speichern dieselbe Auswahl neu öffnen, ohne einen weiteren Verlaufseintrag. */
function reopen(ui, paths, check = null) {
  const push = history.pushState;
  history.pushState = () => {};
  try { openCollection(ui, paths, { keepOrder: true, check }); } finally { history.pushState = push; }
  if (view) history.replaceState(view.nav, ''); // Eintrag auf den neuen Stand (z. B. umbenannte Pfade)
}
