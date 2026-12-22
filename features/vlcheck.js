// „Mitschrieb prüfen“ im VL-Editor (nur Desktop): Claude Code (Befehl /vl-watch, scripts/vl-ki.mjs) vergleicht den
// Mitschrieb mit den Dateien der VL und schlägt Korrekturen, Ergänzungen und neue Fragen vor. Beide Seiten sprechen nur
// über Dateien in .picker/ki/ (Obsidian zeigt und synchronisiert den Ordner nicht): anfrage-<key>.json und
// gemerkt-<key>.json schreibt die App, antwort-<key>.json und watch.json das Skript. Die Vorschläge stehen nie in den
// Notizen: Sie werden im Editor eingeblendet, und erst Annehmen ändert den Text (Speichern wie immer).
import { EditorView, Decoration, WidgetType, StateField, StateEffect } from '../vendor/codemirror.js';
import { h, openSlideLink } from './dom.js';
import { questionLines } from './qeditor.js';
import { parseQuestion, parseDayLine, groupByDay } from './studydoc.js';
import { dayToIso } from './srs.js';
import { slideLink, fileLabel } from './slides.js';
import { loadFiles, allFiles, linkedFiles, daysOf, isSlides } from './slidefiles.js';

const DIR = ['.picker', 'ki'];
const POLL = 2000;
const WATCH_FRESH = 15000;           // so alt darf das Lebenszeichen des wartenden Skripts sein
const STUCK = 20 * 60 * 1000;        // so lange „arbeitet“ → vermutlich hängt es
const START = 'cd ~/CODE/picker && claude "/vl-watch"'; // startet die Claude-Seite im Terminal
const LABEL = { korrektur: 'Korrektur', ergaenzung: 'Ergänzung', frage: 'Neue Frage' };
const ICON = { korrektur: '✎', ergaenzung: '＋', frage: '？' };

const bump = StateEffect.define();
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** Schlüssel der VL in den Dateinamen (Fach + Datum). */
export const checkKey = (deck, day) => `${deck.name.normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '')}_${dayToIso(day)}`;

/* ---------- Stelle im Text finden und Änderung berechnen (ohne DOM) ---------- */

/** Fragen im Text: [{ title, from (nach der Frage-Zeile), to (Ende des Inhalts), end (Ende der letzten nicht leeren Zeile) }]. */
function blocks(text) {
  const lines = text.split('\n');
  const starts = [];
  let pos = 0;
  for (const l of lines) { starts.push(pos); pos += l.length + 1; }
  const qs = questionLines(lines);
  return qs.map((q, k) => {
    let stop = k + 1 < qs.length ? qs[k + 1].line : lines.length;
    for (let i = q.line + 1; i < stop; i++) if (parseDayLine(lines[i])) stop = i;
    let last = stop - 1;
    while (last > q.line && !lines[last].trim()) last--;
    const from = Math.min(starts[q.line] + lines[q.line].length + 1, text.length);
    return { title: q.title, from, end: starts[last] + lines[last].length };
  });
}

const lineEnd = (text, pos) => { const i = text.indexOf('\n', pos); return i < 0 ? text.length : i; };

/** Wo der Vorschlag im Text steht: { from, to } (Korrektur: Stelle; Ergänzung: Einfügepunkt) oder null (Stelle geändert). */
export function locate(text, s, title = s.frage) {
  const b = blocks(text).find((x) => x.title === title);
  if (!b) return null;
  const quote = s.art === 'korrektur' ? s.alt : s.nach;
  if (!quote) return { from: b.end, to: b.end };
  const i = text.slice(0, b.end).indexOf(quote, b.from);
  if (i < 0) return null;
  if (s.art === 'korrektur') return { from: i, to: i + quote.length };
  const end = lineEnd(text, i + quote.length);
  return { from: end, to: end };
}

/** Ende des Texts für neue Fragen; vor einer Datumszeile, sonst gehörten sie zu einem anderen Tag. */
function appendAt(text) {
  const lines = text.split('\n');
  let pos = 0;
  for (const l of lines) {
    if (parseDayLine(l)) return pos;
    pos += l.length + 1;
  }
  return text.length;
}

/** Änderung für CodeMirror beim Annehmen: `value` = (angepasster) Text, `links` = Folien-Links oder ''. null, wenn die Stelle fehlt. */
export function changeFor(text, s, value, links, title = s.frage) {
  const val = value.replace(/\s+$/, '');
  if (s.art === 'frage') {
    const at = appendAt(text);
    const head = text.slice(0, at).trimEnd();
    const tail = text.slice(at);
    const insert = `${head ? '\n\n' : ''}${title}?\n${val}${links ? '\n- ' + links : ''}\n${tail ? '\n' : ''}`;
    return { from: head.length, to: at, insert };
  }
  const p = locate(text, s, title);
  if (!p) return null;
  // Hinter Tabellen, Codeblöcken und Diagrammen stört ein Link: dann als eigener Punkt darunter
  const withLinks = (line) => (!links ? '' : /^\s*(\||`{3}|~{3})/.test(line) ? '\n- ' + links : ' ' + links);
  if (s.art === 'ergaenzung') return { from: p.from, insert: '\n' + val + withLinks(val.split('\n').at(-1)) };
  const b = blocks(text).find((x) => x.title === title);
  const start = text.lastIndexOf('\n', p.from - 1) + 1;
  const end = lineEnd(text, p.to);
  const fences = (text.slice(b.from, p.from).match(/^\s*(`{3}|~{3})/gm) || []).length;
  const plain = !/^\s*\|/.test(text.slice(start, end)) && fences % 2 === 0;
  if (!links) return { from: p.from, to: p.to, insert: val };
  const at = plain ? end : b.end;
  return { from: p.from, to: at, insert: val + text.slice(p.to, at) + (plain ? ' ' : '\n- ') + links };
}

/* ---------- Editor ---------- */

/**
 * opts: { deck, day, items() → [{ title, body }], state(title), titleNow(alterTitel) → jetziger Titel, save() → true, wenn
 * alles gespeichert ist }. Gibt { extension, bar, attach(cm), start(), saved(), discarded(), destroy() } zurück.
 */
export function createVLCheck(ui, opts) {
  const { core } = ui;
  const { deck, day } = opts;
  const key = checkKey(deck, day);
  const bar = h('div', { class: 'vlc-bar', hidden: true });
  let cm = null;
  let req = null;            // laufende bzw. letzte Anfrage
  let res = null;            // Antwort dazu
  let memo = { entschieden: {}, verworfen: [], gesehen: null };
  let watch = null;
  let active = null;         // id des aufgeklappten Vorschlags
  let closed = false;
  let timer = 0;
  let writing = Promise.resolve();
  const unsaved = new Set(); // seit dem letzten Speichern angenommen
  const edits = new Map();   // id → angepasster Text (bleibt beim Zuklappen erhalten)

  /* ----- Dateien ----- */

  const dir = async (create = false) => {
    let d = core.vault;
    for (const name of DIR) d = await d.getDirectoryHandle(name, { create });
    return d;
  };
  const read = async (name) => {
    try { return JSON.parse(await (await (await (await dir()).getFileHandle(name)).getFile()).text()); } catch { return null; }
  };
  const write = (name, data) => {
    const text = JSON.stringify(data, null, 1);
    const run = writing.catch(() => {}).then(async () => {
      const w = await (await (await dir(true)).getFileHandle(name, { create: true })).createWritable();
      await w.write(text);
      await w.close();
    });
    writing = run;
    return run;
  };
  const saveMemo = () => write(`gemerkt-${key}.json`, memo).catch((err) => ui.toast('Entscheidung nicht gemerkt: ' + err.message, 4000));

  /* ----- Stand ----- */

  const open = () => (res?.status === 'fertig' ? res.vorschlaege.filter((s) => !memo.entschieden[s.id]) : []);
  const phase = () => {
    if (!req || memo.gesehen === req.id) return 'aus';
    if (!res || res.id !== req.id) return 'angefragt';
    return res.status;
  };

  async function poll() {
    clearTimeout(timer);
    if (closed) return;
    const before = JSON.stringify([req?.id, res?.id, res?.status]);
    [req, res, watch] = await Promise.all([read(`anfrage-${key}.json`), read(`antwort-${key}.json`), read('watch.json')]);
    if (closed) return;
    if (res && res.id !== req?.id) res = null;
    const now = phase();
    if (before !== JSON.stringify([req?.id, res?.id, res?.status])) {
      if (before !== '[null,null,null]' && now === 'fertig') ui.toast(open().length ? `Claude ist fertig: ${plural(open().length, 'Vorschlag', 'Vorschläge')}` : 'Claude ist fertig: nichts zu ändern ✓', 4000);
      refresh();
    } else if (now === 'angefragt' || now === 'arbeitet') paintBar();
    if (now === 'angefragt' || now === 'arbeitet') timer = setTimeout(poll, POLL);
  }

  /** Neu zeichnen: Leiste und Markierungen im Text. */
  function refresh() {
    paintBar();
    cm?.view.dispatch({ effects: bump.of(null) });
  }

  const link = (label, onclick, title = '') => h('button', { type: 'button', class: 'link', onclick, title }, label);

  /** Befehl für den Checker zum Kopieren. */
  const startHint = () => h('div', { class: 'vlc-start' }, h('code', {}, START),
    h('button', { type: 'button', class: 'btn small', onclick: async () => {
      try { await navigator.clipboard.writeText(START); ui.toast('Kopiert – im Terminal einfügen'); } catch { ui.toast('Kopieren ging nicht – bitte markieren und kopieren', 3500); }
    } }, 'Kopieren'), h('small', { class: 'muted' }, 'In einer offenen Claude-Sitzung im Ordner „picker“ reicht /vl-watch. Danach geht es hier von selbst weiter.'));

  function paintBar() {
    const p = phase();
    const list = open();
    const hide = link('Ausblenden', () => { memo.gesehen = req.id; saveMemo(); active = null; refresh(); });
    let parts = null;
    if (p === 'angefragt') {
      const waiting = watch && ((watch.status === 'wartet' && Date.now() - watch.at < WATCH_FRESH) || (watch.status === 'arbeitet' && Date.now() - watch.at < STUCK));
      parts = [waiting ? h('span', {}, 'Wartet auf Claude …')
        : h('span', {}, 'Angefragt, aber der Checker läuft noch nicht. Im Terminal starten:'), link('Abbrechen', cancel), waiting ? null : startHint()];
    } else if (p === 'arbeitet') {
      const min = Math.floor((Date.now() - res.at) / 60000);
      parts = [h('span', {}, `Claude prüft den Mitschrieb${min ? ` seit ${min} min` : ''} … Du kannst weiterschreiben.` + (Date.now() - res.at > STUCK ? ' Das dauert ungewöhnlich lange – läuft die Claude-Sitzung noch? Sonst neu starten:' : '')), link('Abbrechen', cancel), Date.now() - res.at > STUCK ? startHint() : null];
    } else if (p === 'fehler') {
      parts = [h('span', { class: 'vlc-err' }, 'Claude konnte nicht prüfen: ' + (res.text || 'unbekannter Fehler')), link('Nochmal', start), hide];
    } else if (p === 'fertig') {
      const n = (art) => list.filter((s) => s.art === art).length;
      parts = list.length ? [
        h('strong', {}, plural(list.length, 'Vorschlag', 'Vorschläge')),
        h('span', { class: 'muted' }, [n('korrektur') && plural(n('korrektur'), 'Korrektur', 'Korrekturen'), n('ergaenzung') && plural(n('ergaenzung'), 'Ergänzung', 'Ergänzungen'), n('frage') && plural(n('frage'), 'neue Frage', 'neue Fragen')].filter(Boolean).join(' · ')),
        h('button', { type: 'button', class: 'btn small', onclick: () => show(active ? next(active) : ordered()[0].id) }, active ? 'Nächster' : 'Durchgehen'),
      ] : [h('span', {}, res.vorschlaege.length ? 'Alle Vorschläge durchgesehen ✓' : 'Claude hat nichts zu ändern gefunden ✓'), hide];
    }
    bar.hidden = !parts;
    // Solange nur gewartet wird, nicht bei jedem Nachsehen neu zeichnen (sonst ginge eine Markierung im Befehl verloren)
    const sig = parts && parts.map((x) => x?.textContent ?? '').join('|');
    if (sig && sig === paintBar.sig) return;
    paintBar.sig = sig;
    bar.replaceChildren(...(parts || []).filter(Boolean));
  }

  /* ----- Anfrage ----- */

  async function start() {
    const p = phase();
    if (p === 'angefragt' || p === 'arbeitet') { ui.toast('Die Prüfung läuft schon.'); return; }
    if (day == null) { ui.toast('Nur VLs mit Datum lassen sich prüfen.', 3500); return; }
    if (open().length && !confirm(`${plural(open().length, 'offener Vorschlag verfällt', 'offene Vorschläge verfallen')}. Trotzdem neu prüfen?`)) return;
    if (!(await opts.save())) return;
    try {
      const loaded = deck.slides.length ? await loadFiles(deck) : { trees: [] };
      if (!loaded) { ui.toast('Kein Zugriff auf den Vault'); return; }
      const files = [...loaded.trees.flatMap(allFiles), ...linkedFiles(deck)].filter((f) => daysOf(deck, f).includes(day));
      const pdfs = files.filter((f) => f.kind === 'pdf');
      if (closed) return;
      if (!pdfs.length && !confirm('Dieser VL ist keine PDF zugeordnet (▥ → ⊕ oder in den Mitschrieb ziehen).\n\nOhne Folien kann Claude nur mit Allgemeinwissen prüfen. Trotzdem?')) return;
      const items = opts.items();
      const own = new Set(items.map((it) => it.title));
      req = {
        v: 1, id: String(Date.now()), at: Date.now(), deck: deck.name, tag: dayToIso(day), titel: deck.titles.get(day) || '',
        notizen: items.map((it) => ({ frage: it.title, antwort: it.body, status: opts.state(it.title) })),
        andere: groupByDay(core.list(), deck).flatMap((g) => g.notes.map((n) => n.title)).filter((t) => !own.has(t)),
        dateien: pdfs.sort((a, b) => isSlides(b) - isSlides(a)).map((f) => ({ parts: f.parts, folien: isSlides(f) })),
        verworfen: memo.verworfen,
      };
      res = null;
      active = null;
      memo.entschieden = {};
      await saveMemo();
      await write(`anfrage-${key}.json`, req);
      const other = files.length - pdfs.length;
      ui.toast(`Angefragt mit ${plural(pdfs.length, 'PDF', 'PDFs')}` + (other ? ` (${plural(other, 'andere Datei', 'andere Dateien')} kann Claude hier nicht lesen)` : ''), 3500);
      refresh();
      poll();
    } catch (err) {
      ui.toast('Anfrage fehlgeschlagen: ' + err.message, 4500);
    }
  }

  async function cancel() {
    try { await (await dir()).removeEntry(`anfrage-${key}.json`); } catch { /* schon weg */ }
    req = res = null;
    refresh();
  }

  /* ----- Entscheiden ----- */

  /** Offene Vorschläge in der Reihenfolge im Text; neue Fragen und nicht mehr gefundene Stellen am Ende. */
  function ordered(text = cm.value) {
    return open().map((s, i) => ({ s, i, at: s.art === 'frage' ? Infinity : locate(text, s, opts.titleNow(s.frage))?.from ?? Infinity }))
      .sort((a, b) => (a.at === b.at ? a.i - b.i : a.at - b.at)).map((x) => x.s);
  }
  const next = (id) => { const l = ordered(); const i = l.findIndex((s) => s.id === id); return l.length > 1 ? l[(i + 1) % l.length].id : id; };

  function show(id) {
    active = id;
    refresh();
    if (id) requestAnimationFrame(() => cm?.view.dom.querySelector('.vlc-card')?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
  }

  /** `after`: Vorschlag danach – beim Annehmen vor der Änderung bestimmt, denn danach ist die Stelle nicht mehr zu finden. */
  function decide(s, what, after = next(s.id)) {
    memo.entschieden[s.id] = what;
    edits.delete(s.id);
    if (what === 'angenommen') unsaved.add(s.id);
    else memo.verworfen.push({ art: s.art, frage: s.frage, ...(s.alt ? { alt: s.alt } : {}), neu: s.neu });
    saveMemo();
    show(after !== s.id ? after : null);
    if (!open().length) ui.toast(unsaved.size ? 'Alle Vorschläge durchgesehen – Speichern nicht vergessen' : 'Alle Vorschläge durchgesehen', 3500);
  }

  function accept(s, value, title, withLink) {
    if (!value.trim()) { ui.toast('Der Text ist leer – zum Ablehnen „Verwerfen“.'); return; }
    const text = cm.value;
    if (s.art === 'frage') {
      const q = parseQuestion(title + '?');
      if (!q || q.title !== title) { ui.toast('Das ist keine gültige Frage (eine Zeile, „?“ nur am Ende)', 4000); return; }
      if (blocks(text).some((b) => b.title.toLowerCase() === title.toLowerCase())) { ui.toast('Diese Frage gibt es in der VL schon', 4000); return; }
    }
    const links = withLink ? s.quellen.map((q) => slideLink(q.parts, q.seite, q.wort)).join(' ') : '';
    const change = changeFor(text, s, value, links, s.art === 'frage' ? title : opts.titleNow(s.frage));
    if (!change) { ui.toast('Die Stelle wurde inzwischen geändert – bitte von Hand übernehmen.', 4000); return; }
    const after = next(s.id);
    cm.view.dispatch({ changes: change, userEvent: 'input' });
    decide(s, 'angenommen', after);
  }

  /* ----- Anzeige ----- */

  function card(s, stale) {
    const list = ordered();
    const draft = edits.get(s.id) || {};
    const title = s.art === 'frage' ? h('input', { type: 'text', class: 'vlc-title', value: draft.title ?? s.frage + '?', 'aria-label': 'Frage' }) : null;
    const input = h('textarea', { class: 'vlc-new', rows: '1', 'aria-label': 'Vorschlag (anpassbar)' });
    input.value = draft.value ?? s.neu;
    // Link in den Mitschrieb nur bei neuem Inhalt; bei Korrekturen reicht er hier in der Karte
    const linkBox = h('input', { type: 'checkbox', onchange: () => keep() });
    linkBox.checked = draft.link ?? s.art !== 'korrektur';
    const fit = () => { input.style.height = 'auto'; input.style.height = input.scrollHeight + 2 + 'px'; };
    const keep = () => { edits.set(s.id, { value: input.value, title: title?.value, link: linkBox.checked }); fit(); };
    input.addEventListener('input', keep);
    title?.addEventListener('input', keep);
    requestAnimationFrame(fit);
    const yes = () => accept(s, input.value, title?.value.trim().replace(/\?+$/, '').trim(), s.quellen.length > 0 && linkBox.checked);
    const no = () => decide(s, 'verworfen');
    const el = h('div', { class: 'vlc-card vlc-' + s.art, role: 'group', 'aria-label': LABEL[s.art], onkeydown: (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); show(null); }
      if (e.altKey && e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (!stale) yes(); }
      if (e.altKey && e.key === 'Backspace') { e.preventDefault(); e.stopPropagation(); no(); }
    } },
    h('div', { class: 'vlc-head' }, h('strong', {}, `${ICON[s.art]} ${LABEL[s.art]}`), h('span', { class: 'muted' }, `${list.findIndex((x) => x.id === s.id) + 1} von ${list.length}`),
      h('button', { type: 'button', class: 'icon-btn', title: 'Zuklappen (Esc)', 'aria-label': 'Zuklappen', onclick: () => show(null) }, '×')),
    stale ? h('p', { class: 'vlc-err' }, `Die Stelle in „${s.frage}?“ hast du inzwischen geändert – der Vorschlag lässt sich nur noch von Hand übernehmen.`) : null,
    s.alt ? h('div', { class: 'vlc-old' }, s.alt) : null, title, input,
    h('p', { class: 'vlc-why' }, s.grund),
    h('div', { class: 'vlc-src' }, ...s.quellen.map((q) => {
      const [, page, href] = /^\[(.*?)\]\((.*)\)$/.exec(slideLink(q.parts, q.seite, q.wort));
      return h('button', { type: 'button', class: 'link accent', title: 'Folie daneben öffnen', onclick: () => openSlideLink(href) }, `▥ ${page} · ${fileLabel(q.parts.at(-1))}`);
    }), s.wissen ? h('span', { class: 'vlc-know' }, 'Allgemeinwissen – steht nicht in deinen Dateien') : null),
    h('div', { class: 'vlc-row' },
      h('button', { type: 'button', class: 'btn small vlc-yes', disabled: stale, title: 'Alt+Enter', onclick: yes }, '✓ Annehmen'),
      h('button', { type: 'button', class: 'btn small vlc-no', title: 'Alt+Rücktaste – wird nicht noch einmal vorgeschlagen', onclick: no }, '✗ Verwerfen'),
      s.quellen.length && !stale ? h('label', { class: 'vlc-link' }, linkBox, 'Folien-Link mit einfügen') : null,
      list.length > 1 ? link('Später', () => show(next(s.id))) : null));
    return el;
  }

  class Item extends WidgetType {
    constructor(s, open_, stale, block) { super(); Object.assign(this, { s, open: open_, stale, block }); }
    eq(o) { return o.s === this.s && o.open === this.open && o.stale === this.stale; }
    ignoreEvent() { return true; }
    toDOM() {
      if (this.open) return card(this.s, this.stale);
      const { s } = this;
      const label = !this.block ? `${ICON[s.art]} ${LABEL[s.art]}` : this.stale ? `${ICON[s.art]} ${LABEL[s.art]} (Stelle geändert): ${s.frage}?` : `${ICON[s.art]} ${s.frage}?`;
      const btn = h('button', { type: 'button', class: 'vlc-chip', title: s.grund, onmousedown: (e) => e.preventDefault(), onclick: () => show(s.id) }, label);
      return this.block ? h('div', { class: 'vlc-line' }, btn) : btn;
    }
  }

  function decorations(state) {
    const text = state.doc.toString();
    const out = [];
    if (phase() !== 'fertig') return Decoration.none;
    let side = 10;
    for (const s of open()) {
      const at = s.art === 'frage' ? null : locate(text, s, opts.titleNow(s.frage));
      const on = s.id === active;
      if (!at) { // neue Fragen und geänderte Stellen: unter dem Text
        out.push(Decoration.widget({ widget: new Item(s, on, s.art !== 'frage', true), block: true, side: side++ }).range(text.length));
        continue;
      }
      if (at.to > at.from) out.push(Decoration.mark({ class: 'vlc-mark' + (on ? ' on' : '') }).range(at.from, at.to));
      const end = lineEnd(text, at.to);
      out.push(Decoration.widget({ widget: new Item(s, on, false, on), block: on, side: on ? 5 : 1 }).range(end));
    }
    return Decoration.set(out, true);
  }

  const field = StateField.define({
    create: decorations,
    update: (deco, tr) => (tr.docChanged || tr.effects.some((e) => e.is(bump)) ? decorations(tr.state) : deco),
    provide: (f) => EditorView.decorations.from(f),
  });

  (async () => {
    memo = { ...memo, ...(await read(`gemerkt-${key}.json`)) };
    poll();
  })();

  return {
    extension: field, bar, start,
    attach(editor) { cm = editor; refresh(); },
    /** Nach dem Speichern: Angenommenes steht in den Notizen. */
    saved() { unsaved.clear(); },
    /** Änderungen verworfen: seit dem Speichern Angenommenes ist wieder offen. */
    discarded() {
      if (!unsaved.size) return;
      for (const id of unsaved) delete memo.entschieden[id];
      saveMemo();
    },
    destroy() { closed = true; clearTimeout(timer); cm = null; },
  };
}
