// „Gemeinsam bearbeiten“: frei gewählte Fragen (z. B. aus der Suche, auch aus verschiedenen VLs) in einem Fragen-Editor
// wie Study. Jede Frage bleibt ihre eigene Datei: Ordner, Tag-Zeile, Frontmatter (Lernstand) und Antworten bleiben,
// auch wenn sie nicht angezeigt werden. Am Rand steht pro Frage eine Nummer mit Herkunft (Stapel · Datum).
//
// Zuordnung Frage ↔ Datei: Jede Frage-Zeile hat eine unsichtbare Markierung, die beim Tippen mitwandert
// (CodeMirror-Positionen). Dadurch ist eindeutig, welche Frage umbenannt und welche gelöscht wurde – die Nummer am Rand
// zeigt die Zuordnung live. Fehlt eine Nummer, kommt die Datei beim Speichern (nach Rückfrage) in den Papierkorb.
// Die Frage-Zeile umschreiben = Datei umbenennen (Lernstand bleibt, [[Links]] ziehen mit). Reihenfolge und
// study-order bleiben, neue Fragen gibt es hier nicht.
import { StateField } from '../vendor/codemirror.js';
import { addTagsToText } from '../core.js';
import { h, copyQuestionLink, popMenu, closeMenu } from './dom.js';
import { createQuestionEditor, createIssues, questionLines } from './qeditor.js';
import { buildDoc, parseDoc, roundtripIssues, setContent, tagLineTags, dayOfNote } from './studydoc.js';
import { reviewState, nextReviewState, setReviewState, parseDecks, inDeck, isConfig } from './srs.js';
import { renameNote, checkTitle } from './rename.js';
import { createSteps, keepBackup } from './backup.js';
import { openPeek } from './peek.js';

const DRAFT_KEY = 'collection-draft';
const STATE_LABEL = { open: 'offen', ready: 'bereit', skip: 'nicht abfragen' };
const COLORS = 6;

let view = null; // { el, ui, originals: [{ id, path, title, text, label }], cm, states: Map id→state, ... }

/* ---------- Markierungen der Frage-Zeilen ---------- */

/**
 * StateField mit [{ id, pos }] – Positionen wandern mit jeder Änderung mit. Wird der Anfang einer Frage-Zeile zusammen
 * mit einem Zeilenumbruch gelöscht (die Frage ist weg), fällt ihre Markierung weg; wird nur Text innerhalb der Zeile
 * ersetzt (Frage umschreiben), bleibt sie.
 */
function markerField(initial) {
  return StateField.define({
    create: () => initial,
    update(markers, tr) {
      if (!tr.docChanged) return markers;
      const out = [];
      for (const m of markers) {
        let dead = false;
        tr.changes.iterChangedRanges((fromA, toA) => {
          if (fromA <= m.pos && m.pos < toA && tr.startState.doc.sliceString(fromA, toA).includes('\n')) dead = true;
        });
        if (!dead) out.push({ id: m.id, pos: tr.changes.mapPos(m.pos, -1) });
      }
      return out;
    },
  });
}

/** Ähnlichkeit zweier Titel (0…1): gemeinsame Wörter – für den seltenen Fall, dass zwei Markierungen auf einer Zeile landen. */
function similarity(a, b) {
  const wa = new Set(a.toLowerCase().split(/\W+/u).filter(Boolean));
  const wb = new Set(b.toLowerCase().split(/\W+/u).filter(Boolean));
  if (!wa.size || !wb.size) return 0;
  let n = 0;
  for (const w of wa) if (wb.has(w)) n++;
  return n / Math.max(wa.size, wb.size);
}

/**
 * Welche Frage-Zeile gehört zu welcher Datei? → Map Zeilenindex → id. Eine Markierung zählt nur am Anfang einer
 * Frage-Zeile; landen zwei auf derselben (Frage davor gelöscht), gewinnt die mit dem ähnlicheren ursprünglichen Titel.
 */
function assign(state, field, originals) {
  const doc = state.doc;
  const lines = doc.toString().split('\n');
  const qs = new Map(questionLines(lines).map((q) => [q.line, q]));
  const byLine = new Map();
  for (const m of state.field(field)) {
    const l = doc.lineAt(Math.min(m.pos, doc.length));
    if (l.from !== m.pos || !qs.has(l.number - 1)) continue;
    const i = l.number - 1;
    const title = qs.get(i).title;
    const o = originals.find((x) => x.id === m.id);
    const score = o.title === title ? 2 : similarity(o.title, title);
    const prev = byLine.get(i);
    if (!prev || score > prev.score) byLine.set(i, { id: m.id, score });
  }
  return new Map([...byLine].map(([line, v]) => [line, v.id]));
}

/* ---------- Öffnen ---------- */

function decks(core) {
  const cfg = core.list().find((n) => isConfig(n.path));
  return cfg ? parseDecks(cfg.text) : [];
}

/** Herkunft für den Rand: „Soziologie · 21.04.“ (Stapel bzw. erstes Tag, Datum der VL). */
function originLabel(note, ds) {
  const deck = ds.find((d) => inDeck(note, d));
  const tag = deck ? deck.name : (tagLineTags(note.text).find((t) => !/^date\//i.test(t)) || '').split('/').pop();
  const day = dayOfNote(note);
  const date = day == null ? '' : new Date(day * 864e5).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', timeZone: 'UTC' });
  const short = tag.length > 18 ? tag.slice(0, 17) + '…' : tag;
  return [short, date].filter(Boolean).join(' · ');
}

function loadDraft() {
  try { return JSON.parse(localStorage.getItem(DRAFT_KEY)); } catch { return null; }
}
function dropDraft() { try { localStorage.removeItem(DRAFT_KEY); } catch { /* egal */ } }

/** Öffnet die Notizen `paths` zum gemeinsamen Bearbeiten (Reihenfolge: Datum, dann Titel). */
export function openCollection(ui, paths) {
  if (view) closeView({ force: true });
  const core = ui.core;
  const ds = decks(core);
  const notes = paths.map((p) => core.get(p)).filter(Boolean)
    .sort((a, b) => (dayOfNote(a) ?? Infinity) - (dayOfNote(b) ?? Infinity) || a.title.localeCompare(b.title, 'de'));
  // Notizen, deren Inhalt eine Zeile hat, die als Frage gelten würde, könnten nicht sauber zurückgeschrieben werden
  const skipped = notes.filter((n) => roundtripIssues([n], tagLineTags(n.text)).length);
  const usable = notes.filter((n) => !skipped.includes(n));
  if (!usable.length) { ui.toast('Diese Notizen lassen sich hier nicht bearbeiten (Inhalt mit Frage-Zeilen).', 4000); return; }

  const originals = usable.map((n, i) => ({ id: i + 1, path: n.path, title: n.title, text: n.text, label: originLabel(n, ds) }));
  const parts = originals.map((o) => buildDoc([{ title: o.title, text: o.text }], tagLineTags(o.text)));
  const base = parts.join('\n');
  const starts = [];
  let pos = 0;
  for (const p of parts) { starts.push(pos); pos += p.length + 1; }
  let markers = originals.map((o, i) => ({ id: o.id, pos: starts[i] }));
  const statesBase = new Map(originals.map((o) => [o.id, reviewState(o.text)]));
  let states = new Map(statesBase);
  let text = base;

  // Entwurf derselben Auswahl wiederherstellen (Text, Zuordnung, Status)
  const draft = loadDraft();
  const key = originals.map((o) => o.path).join('\n');
  if (draft && draft.key === key && draft.text !== base) {
    text = draft.text;
    markers = draft.markers;
    states = new Map([...statesBase, ...Object.entries(draft.states || {}).map(([k, v]) => [Number(k), v])]);
    ui.toast('Ungespeicherter Entwurf wiederhergestellt', 3500);
  }

  const field = markerField(markers);
  const host = h('div', { class: 'md-editor', 'aria-label': 'Fragen' });
  const issues = createIssues((line) => v.cm.jumpToLine(line));
  const save = h('button', { type: 'button', class: 'btn small', onclick: () => saveAll() }, 'Speichern');
  const count = h('span', { class: 'count' });
  const el = h('section', { class: 'collection-view', role: 'dialog', 'aria-label': 'Gemeinsam bearbeiten' },
    h('header', { class: 'bar' },
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Zurück', onclick: () => history.back() }, '←'),
      h('div', { class: 'bar-title' }, h('h1', { class: 'ellipsis' }, 'Gemeinsam bearbeiten'), h('div', { class: 'bar-sub' }, count)),
      save),
    h('p', { class: 'path' }, 'Jede Frage bleibt ihre Datei (Nummer am Rand). Frage umschreiben = umbenennen, Frage löschen = Papierkorb. ' +
      'Punkt antippen = Review-Status, lang drücken bzw. Rechtsklick = Menü.'),
    skipped.length ? h('div', { class: 'notice' }, h('strong', {}, 'Nicht im Editor: '),
      skipped.map((n) => n.title + '?').join(', '), ' – ihr Inhalt hat Zeilen, die als Frage gelten würden.') : null,
    issues.errors, issues.warnings, host);
  document.body.append(el);
  document.body.classList.add('collection-open');

  const v = { el, ui, core, originals, field, states, statesBase, base, key, issues, save, count, cm: null };
  view = v;

  const assignment = () => assign(v.cm ? v.cm.view.state : null, field, originals);
  const idAt = (line) => (v.cm ? assignment().get(line) : originals[questionIndex(line)]?.id);
  // vor dem ersten Aufbau (v.cm noch nicht da): n-te Frage-Zeile = n-te Datei
  const questionIndex = (line) => questionLines(text.split('\n')).findIndex((q) => q.line === line);

  v.cm = createQuestionEditor(ui, {
    parent: host,
    doc: text,
    onChange: () => { storeDraft(); update(); },
    questionExtra: (q, line) => {
      const id = idAt(line);
      if (id == null) return [];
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
    resolveImage: (link) => {
      const o = originals[0];
      return ui.resolveImage(link, o ? o.path : '_.md');
    },
    extensions: [field],
  });
  v.cm.refresh();

  /** Rand: Block jeder Frage farbig, an der Frage „Nummer · Herkunft“; Fragen ohne Datei rot. */
  function blockMarks(doc) {
    const lines = doc.split('\n');
    const qs = questionLines(lines);
    const map = v.cm ? assignment() : new Map(qs.map((q, i) => [q.line, originals[i]?.id]));
    const out = [];
    qs.forEach((q, k) => {
      const id = map.get(q.line);
      const end = k + 1 < qs.length ? qs[k + 1].line : lines.length;
      const cls = id == null ? 'cm-origin cm-origin-new' : `cm-origin cm-origin-${(id - 1) % COLORS}`;
      for (let i = q.line; i < end; i++) out.push({ line: i, class: cls + (i === q.line ? ' cm-origin-first' : '') });
      const o = originals.find((x) => x.id === id);
      out.push({ line: q.line, badge: {
        text: id == null ? 'neu – nicht möglich' : `${id}${o.label ? ' · ' + o.label : ''}`,
        class: 'origin-badge' + (id == null ? ' err' : ''),
        title: o ? o.path : 'Neue Fragen bitte in ihrer VL anlegen',
        at: lines[q.line].length,
      } });
    });
    return out;
  }

  function update() {
    const map = assignment();
    const gone = originals.filter((o) => ![...map.values()].includes(o.id));
    count.textContent = `${map.size} von ${originals.length} Fragen` + (gone.length ? ` · ${gone.length} wird gelöscht` : '');
    const parsed = parseDoc(v.cm.value);
    const errors = [...parsed.errors];
    for (const q of questionLines(v.cm.value.split('\n'))) {
      if (!map.has(q.line)) errors.push({ line: q.line, msg: 'Neue Fragen gehen hier nicht – bitte in ihrer VL anlegen (oder die Zeile zurück zu einer bestehenden Frage machen)' });
    }
    issues.show({ ...parsed, errors });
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

  function questionMenu(line, rect) {
    const id = assignment().get(line);
    const o = originals.find((x) => x.id === id);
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
      o ? h('div', { class: 'qmenu-label' }, `${o.id} · ${o.path}`) : null,
      item('🔗 Link kopieren', () => copyQuestionLink(ui, title), `[[${title}]] in die Zwischenablage`),
      o ? item('↗ Im Nebenfenster öffnen', () => { const n = core.get(o.path); if (n) openPeek(ui, n, { label: 'Datei' }); }) : null,
      ...(ai ? ui.prompts.list().slice(0, 3).map((pr) => item('✦ ' + pr.name, () => ui.prompts.run({
        input: pr.name, text: block().text,
        insert: (out) => { const b = block(); if (out) v.cm.view.dispatch({ changes: { from: b.endPos, insert: '\n' + out }, scrollIntoView: true }); },
        focusBack: () => {},
      }), pr.prompt)) : []),
    ].filter(Boolean)));
  }

  function storeDraft() {
    try {
      if (!isDirty()) { dropDraft(); return; }
      localStorage.setItem(DRAFT_KEY, JSON.stringify({ key, text: v.cm.value, markers: v.cm.view.state.field(field), states: Object.fromEntries(v.states) }));
    } catch { /* egal */ }
  }

  v.storeDraft = storeDraft;
  v.update = update;
  history.pushState({ collection: true }, '');
  update();
  window.scrollTo(0, 0);
}

function statesDiffer(a, b) {
  for (const k of new Set([...a.keys(), ...b.keys()])) if ((a.get(k) || 'open') !== (b.get(k) || 'open')) return true;
  return false;
}

const isDirty = () => !!view && !!view.cm && (view.cm.value !== view.base || statesDiffer(view.states, view.statesBase));

/* ---------- Schließen ---------- */

function closeView({ force = false } = {}) {
  if (!view) return true;
  if (!force && isDirty()) {
    if (!confirm('Ungespeicherte Änderungen verwerfen?\n\n(Sie bleiben als Sicherung erhalten.)')) return false;
    keepBackup('collection:' + view.key, { text: view.cm.value });
    dropDraft();
  }
  closeMenu();
  view.cm.destroy();
  view.el.remove();
  document.body.classList.remove('collection-open');
  view = null;
  return true;
}

window.addEventListener('popstate', () => {
  if (!view || (history.state && (history.state.collection || history.state.peek))) return;
  if (!closeView()) history.pushState({ collection: true }, '');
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
  const { core, ui, originals } = v;
  const doc = v.cm.value;
  const parsed = parseDoc(doc);
  const map = assign(v.cm.view.state, v.field, originals);
  const items = parsed.items.map((it) => ({ ...it, id: map.get(it.line) }));
  if (parsed.errors.length || items.some((it) => it.id == null)) {
    v.update();
    ui.toast('So kann nicht gespeichert werden – siehe oben.', 4000);
    return;
  }
  const plan = [];
  const deletes = [];
  for (const o of originals) {
    const it = items.find((x) => x.id === o.id);
    if (!it) { deletes.push(o); continue; }
    let text = setContent(o.text, it.body);
    const own = new Set(tagLineTags(o.text).map((t) => t.toLowerCase()));
    const extra = it.tags.filter((t) => !own.has(t.toLowerCase()));
    if (extra.length) text = addTagsToText(text, extra);
    const st = v.states.get(o.id) || 'open';
    if (st !== reviewState(o.text)) text = setReviewState(text, st);
    const rename = it.title !== o.title ? checkTitle(core, o.path, it.title, { question: true }) : null;
    if (rename?.error) { ui.toast(`„${it.title}?“: ${rename.error}`, 5000); v.cm.jumpToLine(it.line); return; }
    plan.push({ o, text, rename: rename && !rename.same ? rename : null });
  }
  const changes = plan.filter((p) => p.text !== p.o.text || p.rename);
  if (!changes.length && !deletes.length) { ui.toast('Nichts zu speichern'); return; }
  if (deletes.length && !confirm(`${deletes.length === 1 ? 'Diese Frage kommt' : 'Diese Fragen kommen'} in den Papierkorb (.trash):\n\n` +
    deletes.map((o) => `• ${o.id}: ${o.title}?  (${o.label || o.path})`).join('\n') + '\n\nSpeichern?')) return;

  saving = true;
  v.save.disabled = true;
  v.save.textContent = 'Speichert …';
  const step = createSteps(30000);
  const fail = [];
  const done = { updated: 0, renamed: 0, deleted: 0, relinked: 0 };
  try {
    await step(() => core.requireAccess(), 'Zugriff prüfen');
    // außerhalb geändert?
    const changed = [];
    for (const o of [...changes.map((p) => p.o), ...deletes]) {
      const cur = await step(() => core.read(o.path), 'Lesen').catch(() => null);
      if (cur != null && cur !== o.text) changed.push(o.title);
    }
    if (changed.length && !confirm('Seit dem Öffnen außerhalb geändert:\n\n' + changed.map((t) => `• ${t}`).join('\n') +
      '\n\nTrotzdem mit deinem Stand überschreiben?')) return;
    for (const p of changes) {
      try {
        if (p.text !== p.o.text) { await step(() => core.update(p.o.path, p.text)); done.updated++; }
        if (p.rename) {
          const res = await renameNote(core, p.o.path, p.rename, { step });
          done.renamed++;
          done.relinked += res.relinked;
          fail.push(...res.failed);
          p.o.path = res.path;
          p.o.title = p.rename.title;
        }
        p.o.text = core.get(p.o.path)?.text ?? p.text;
      } catch (err) {
        fail.push(`${p.o.title}: ${err.message}`);
      }
    }
    for (const o of deletes) {
      try { await step(() => core.trash(o.path)); done.deleted++; } catch (err) { fail.push(`${o.title}: ${err.message}`); }
    }
  } catch (err) {
    fail.push(err.message);
  } finally {
    saving = false;
    v.save.textContent = 'Speichern';
  }
  const summary = [done.updated && `${done.updated} geändert`, done.renamed && `${done.renamed} umbenannt`,
    done.deleted && `${done.deleted} gelöscht`, done.relinked && `Links in ${done.relinked} Notizen angepasst`].filter(Boolean).join(', ');
  if (fail.length) {
    alert('Nicht alles wurde gespeichert' + (summary ? ` (${summary})` : '') + ':\n\n' + fail.join('\n'));
    v.update();
    return;
  }
  // neu aufbauen: übrige Fragen mit frischem Stand
  dropDraft();
  const paths = originals.filter((o) => !deletes.includes(o)).map((o) => o.path);
  v.base = v.cm.value; // nicht mehr „ungespeichert“
  v.statesBase = new Map(v.states);
  closeView({ force: true });
  history.replaceState({ collection: true }, '');
  if (paths.length) reopen(ui, paths); else history.back();
  ui.toast(`Gespeichert ✓ ${summary}`, 4000);
}

/** Nach dem Speichern dieselbe Auswahl neu öffnen, ohne einen weiteren Verlaufseintrag. */
function reopen(ui, paths) {
  const push = history.pushState;
  history.pushState = () => {};
  try { openCollection(ui, paths); } finally { history.pushState = push; }
}
