// Aufgaben für Claude Code im VL-Editor (Befehl /vl-watch, scripts/vl-ki.mjs): Mitschrieb mit den Dateien der VL
// vergleichen (Korrekturen, Ergänzungen, neue Fragen) und Belege suchen (Link auf die Folie hinter jedem Stichpunkt).
// Anfragen nur am Computer; durchgehen und annehmen auch am Handy. Eine Anfrage kann mehrere Aufgaben enthalten, dann liest
// Claude die Dateien nur einmal. Beide Seiten sprechen nur über Dateien in Picker/KI/ (sichtbar, damit Obsidian Sync sie
// überträgt; dort „Andere Dateitypen synchronisieren“ an): anfrage-<key>.json und gemerkt-<key>@<gerät>.json (je Gerät eine,
// damit sich gleichzeitige Entscheidungen nicht überschreiben) schreibt die App, antwort-<key>.json das Skript. Nur dessen
// Lebenszeichen watch.json bleibt lokal in .picker/ki/. Die Vorschläge stehen nie in den Notizen: Sie werden im Editor
// eingeblendet, und erst Annehmen ändert den Text (Speichern wie immer).
import { EditorView, Decoration, WidgetType, StateField, StateEffect } from '../vendor/codemirror.js';
import { h, openSlideLink } from './dom.js';
import { renderMarkdown } from './markdown.js';
import { questionLines } from './qeditor.js';
import { claudeAsk, parseQuestion, parseDayLine, groupByDay, buildDoc, tagLineTags } from './studydoc.js';
import { dayToIso } from './srs.js';
import { slideLink, fileLabel } from './slides.js';
import { readAsks, beforeAnswers } from './cardask.js';
import { loadFiles, allFiles, linkedFiles, daysOf, isSlides } from './slidefiles.js';

const DIR = ['Picker', 'KI'];       // synct mit (Obsidian Sync: andere Dateitypen)
const OLD_DIR = ['.picker', 'ki'];   // früher lag alles hier; jetzt nur noch watch.json (lokal)
const POLL = 2000;
const SLOW_POLL = 20000;             // fertig: ab und zu nachsehen, was das andere Gerät entschieden hat
const DEVICE_KEY = 'vlcheck-geraet'; // localStorage: Name dieses Geräts in gemerkt-<key>@<gerät>.json
const WATCH_FRESH = 15000;           // so alt darf das Lebenszeichen des wartenden Skripts sein
const STUCK = 20 * 60 * 1000;        // so lange „arbeitet“ → vermutlich hängt es
export const START = 'cd ~/CODE/picker && claude "/vl-watch"'; // startet die Claude-Seite im Terminal
/** Aufgaben im ✦-Menü. Eine neue braucht hier einen Eintrag, dazu ihre Arten in scripts/vl-ki.mjs und Regeln in vl-watch.md. */
const TASKS = [
  { id: 'pruefen', label: 'Mitschrieb prüfen', hint: 'Korrekturen (auch an der Frage selbst), Ergänzungen und fehlende Fragen' },
  { id: 'belege', label: 'Belege suchen', hint: 'Hinter jeden Stichpunkt ein kurzer Link auf die Folie, z. B. (p.20)' },
];
const TASK_KEY = 'vlcheck-aufgaben'; // localStorage: zuletzt angehakt
const WISH_KEY = 'vlcheck-wuensche'; // localStorage: die letzten Zusätze an Claude, für alle VLs gemeinsam
const WISHES = 5;
const wishes = () => { try { const l = JSON.parse(localStorage.getItem(WISH_KEY)); return Array.isArray(l) ? l : []; } catch { return []; } };
const keepWish = (w) => { try { localStorage.setItem(WISH_KEY, JSON.stringify([w, ...wishes().filter((x) => x !== w)].slice(0, WISHES))); } catch { /* egal */ } };
const pageLink = (q) => slideLink(q.parts, q.seite, q.wort, `(p.${q.seite})`, q.mark);
/** Arten von Änderungen im Text, in der Reihenfolge der Anzeige. */
const HREF_RE = /\(((?:ILIAS|Quellen)\/.*)\)$/; // Ziel in einem Link aus pageLink()
const KINDS = [
  { art: 'titel', icon: '✎', one: 'Umformulierung', many: 'Umformulierungen' },
  { art: 'korrektur', icon: '≠', one: 'Korrektur', many: 'Korrekturen' },
  { art: 'antwort', icon: '↳', one: 'Antwort', many: 'Antworten' }, // auf „?? …“ im Mitschrieb; Ergänzung mit `antwort: true`
  { art: 'wichtig', icon: '!', one: 'wichtige Ergänzung', many: 'wichtige Ergänzungen' }, // Ergänzung mit `wichtig: true`
  { art: 'ergaenzung', icon: '+', one: 'Ergänzung', many: 'Ergänzungen' },
  { art: 'tippfehler', icon: 'Aa', one: 'Tippfehler', many: 'Tippfehler' }, // auch alle auf einmal; nicht in „Durchgehen“
];
const kindOf = (s) => (s.art === 'ergaenzung' && s.antwort ? 'antwort' : s.art === 'ergaenzung' && s.wichtig ? 'wichtig' : s.art);
const LABEL = { titel: 'Frage umformulieren', korrektur: 'Korrektur', antwort: 'Antwort auf deine Frage', wichtig: 'Wichtige Ergänzung', ergaenzung: 'Ergänzung', tippfehler: 'Tippfehler', frage: 'Neue Frage' };

const tasksOf = (ids) => (Array.isArray(ids) ? ids : ['pruefen']); // ältere Anfragen haben keine Liste; leer = nur ??-Fragen und Zusatz
const taskNames = (ids) => TASKS.filter((t) => tasksOf(ids).includes(t.id)).map((t) => t.label).join(' + ') || 'nur Fragen und Zusatz';
const bump = StateEffect.define();
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** Name dieses Geräts (Browsers) für die eigene Entscheidungsdatei; bleibt gleich. */
function deviceName(desktop) {
  try {
    let d = localStorage.getItem(DEVICE_KEY);
    if (!d) localStorage.setItem(DEVICE_KEY, d = `${desktop ? 'pc' : 'handy'}-${Math.random().toString(36).slice(2, 6)}`);
    return d;
  } catch { return desktop ? 'pc' : 'handy'; }
}

/**
 * Entscheidungen der anderen Geräte dazunehmen (nur zur selben Anfrage; alte Dateien ohne `anfrage` zählen auch). Eigenes hat
 * Vorrang; Verworfenes wird vereinigt.
 */
export function mergeMemos(own, others, reqId) {
  const memo = { ...own, entschieden: { ...own.entschieden }, verworfen: [...(own.verworfen || [])], titel: { ...own.titel } };
  const seen = new Set(memo.verworfen.map((v) => JSON.stringify(v)));
  for (const o of others) {
    if (!o) continue;
    for (const v of o.verworfen || []) { const k = JSON.stringify(v); if (!seen.has(k)) { seen.add(k); memo.verworfen.push(v); } }
    if (o.anfrage && o.anfrage !== reqId) continue;
    for (const [id, what] of Object.entries(o.entschieden || {})) if (!(id in memo.entschieden)) memo.entschieden[id] = what;
    for (const [a, b] of Object.entries(o.titel || {})) if (!(a in memo.titel)) memo.titel[a] = b;
    if (o.gelesen) memo.gelesen = true; // Antwort auf eine Kartenfrage
    if (reqId && o.gesehen === reqId) memo.gesehen = reqId;
    if (o.notizWeg && !memo.notizWeg) memo.notizWeg = o.notizWeg;
  }
  return memo;
}

/** Schlüssel der VL in den Dateinamen (Fach + Datum). */
export const checkKey = (deck, day) => `${deck.name.normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '')}_${dayToIso(day)}`;

/* ---------- Offene Vorschläge je VL (Übersichten in Study) ---------- */

/** Jetziger Titel einer Frage aus der Anfrage: umbenannt, per Vorschlag geändert oder von Hand umgetippt. */
function currentTitle(text, req, memo, title, renamed = (t) => t) {
  const now = renamed(title);
  const known = now !== title ? now : renamed(memo.titel?.[title] ?? title);
  const list = text ? blocks(text) : [];
  if (!list.length || list.some((b) => b.title === known)) return known;
  // von Hand umgetippt: die ähnlichste Frage, die es bei der Anfrage noch nicht gab
  const old = new Set((req?.notizen || []).map((n) => n.frage));
  const best = list.filter((b) => !old.has(b.title)).map((b) => ({ t: b.title, v: similar(b.title, known) })).sort((a, b) => b.v - a.v)[0];
  return best?.v >= 0.6 ? best.t : known;
}

/** Ist ein nicht entschiedener Vorschlag noch nötig? Nein, wenn die Person ihn selbst erledigt hat (Titel geändert, Tippfehler weg). */
function stillOpen(text, s, title) {
  if (s.art === 'titel') return title === s.frage;
  if (s.art === 'tippfehler') return !!locate(text, s, title);
  return true;
}

/**
 * Liest alle Anfragen, Antworten und Entscheidungen aus Picker/KI/, um je VL zu zählen, was noch zu prüfen ist – mit denselben
 * Regeln wie im Editor, aber ohne Belege und Tippfehler (die nimmt man ohne Prüfen an, sie sind keine Arbeit). load() → true, wenn sich etwas geändert hat; `ready` = einmal gelesen (vorher weiß man nichts).
 */
function createSuggestions(core) {
  const files = new Map();  // Dateiname → { stamp, data }
  const counts = new Map(); // Schlüssel → { stamp, open }
  let vls = null;           // Schlüssel → { req, res, memos, stamp }
  let sig = '';
  let last = Promise.resolve(false);
  let cardList = null;

  async function scan() {
    let entries = [];
    try {
      let d = core.vault;
      if (!d) return false;
      for (const name of DIR) d = await d.getDirectoryHandle(name);
      for await (const e of d.entries()) if (/^(anfrage|antwort|gemerkt)-.+\.json$/.test(e[0])) entries.push(e);
    } catch (err) {
      if (err.name !== 'NotFoundError') return false; // z. B. noch kein Zugriff: später nochmal
      entries = [];
    }
    await Promise.all(entries.map(async ([name, handle]) => {
      try {
        const file = await handle.getFile();
        const stamp = `${file.lastModified}/${file.size}`;
        if (files.get(name)?.stamp !== stamp) files.set(name, { stamp, data: JSON.parse(await file.text()) });
      } catch { /* wird gerade geschrieben oder ist weg: alter Stand bleibt bis zum nächsten Mal */ }
    }));
    const there = new Set(entries.map(([name]) => name));
    for (const name of files.keys()) if (!there.has(name)) files.delete(name);
    const next = new Map();
    for (const name of [...files.keys()].sort()) {
      const [, what, key] = /^(anfrage|antwort|gemerkt)-(.+?)(?:@.*)?\.json$/.exec(name.normalize('NFC'));
      const { stamp, data } = files.get(name);
      if (!next.has(key)) next.set(key, { req: null, res: null, memos: [], stamp: '' });
      const vl = next.get(key);
      vl.stamp += `${name}:${stamp};`;
      if (what === 'anfrage') vl.req = data; else if (what === 'antwort') vl.res = data; else vl.memos.push(data);
    }
    const now = [...next.values()].map((v) => v.stamp).join('');
    const changed = !vls || now !== sig;
    vls = next;
    sig = now;
    return changed;
  }

  const load = () => (last = last.then(scan, scan));

  /** Notiz zu einem Eintrag der Anfrage, auch nach einer angenommenen neuen Frage. */
  const noteOf = (n, memo) => core.get(n.pfad) || core.get(n.pfad.replace(/[^/]*$/, '') + memo.titel?.[n.frage] + '.md') || null;

  return {
    get ready() { return !!vls; },
    load,
    /**
     * Beantwortete Kartenfragen (features/cardchat.js): [{ key, note, ask, at, unread, open (offene Vorschläge), notes (Karten mit
     * offenen Vorschlägen, die gefragte zuerst) }], neueste zuerst. Ist die Frage aus der Karte gelöscht, fehlt sie auch hier.
     */
    cards() {
      if (cardList) return cardList;
      setTimeout(() => { cardList = null; }); // Übersichten fragen beim Zeichnen für jede VL danach
      const out = [];
      for (const [key, { req, res, memos }] of vls || []) {
        if (!key.startsWith('karte_') || !req?.karte || res?.id !== req.id) continue;
        const memo = mergeMemos({}, memos, req.id);
        const has = (n) => n && n.text.includes('??') && readAsks(n.text).asks.find((a) => a.antwort != null && a.frage === req.karte.frage);
        const own = noteOf(req.notizen[0], memo);
        const note = has(own) ? own : core.list().find(has);
        if (!note) continue;
        const left = memo.gesehen === req.id ? [] : (res.vorschlaege || []).filter((s) => !memo.entschieden[s.id]);
        const open = [];
        const notes = new Set([note]);
        for (const s of left) {
          const entry = req.notizen.find((n) => n.frage === s.frage);
          const target = s.art === 'frage' ? note : entry === req.notizen[0] ? note : entry && noteOf(entry, memo);
          if (!target || !stillOpen(buildDoc([target], tagLineTags(target.text)), s, target.title)) continue; // gelöscht oder selbst erledigt
          open.push(s);
          notes.add(target);
        }
        out.push({ key, id: req.id, note, ask: has(note), at: res.at, unread: !memo.gelesen, open, notes: [...notes] });
      }
      return (cardList = out.sort((a, b) => b.at - a.at));
    },
    /** Antwort als gelesen merken (in der Entscheidungsdatei dieses Geräts). */
    async markRead({ key, id }, desktop) {
      let d = core.vault;
      for (const name of DIR) d = await d.getDirectoryHandle(name, { create: true });
      const handle = await d.getFileHandle(`gemerkt-${key}@${deviceName(desktop)}.json`, { create: true });
      let memo = {};
      try { memo = JSON.parse(await (await handle.getFile()).text()); } catch { /* neu */ }
      const w = await handle.createWritable();
      await w.write(JSON.stringify({ entschieden: {}, verworfen: [], ...memo, anfrage: id, gelesen: true }, null, 1));
      await w.close();
      await load();
      cardList = null;
    },
    /**
     * Stand einer VL: { status: 'nie' | 'aus' (Leiste ausgeblendet) | 'angefragt' | 'arbeitet' | 'fehler' | 'fertig', open: offene
     * Vorschläge } oder null (noch nicht gelesen). `stamp` steht für den Stand der Notizen, `text()` liefert sie als Dokument.
     */
    get(deck, day, stamp, text) {
      if (!vls) return null;
      const key = day == null ? null : checkKey(deck, day);
      const vl = vls.get(key);
      if (!vl?.req) return { status: 'nie', open: [] };
      const { req, res } = vl;
      const memo = mergeMemos({}, vl.memos, req.id);
      // „Claude zu dieser VL“ zählt mit, bis sie gelöscht ist
      const text0 = res?.id === req.id && res.status === 'fertig' ? res.nachricht : '';
      const note = text0 && !vl.memos.some((m) => m.notizWeg === text0) ? [{ art: 'rueckmeldung' }] : [];
      if (memo.gesehen === req.id) return { status: 'aus', open: note };
      if (res?.id !== req.id) return { status: 'angefragt', open: [] };
      if (res.status !== 'fertig') return { status: res.status, open: [] };
      const mark = vl.stamp + stamp;
      if (counts.get(key)?.mark !== mark) {
        const left = res.vorschlaege.filter((s) => s && !['beleg', 'tippfehler'].includes(s.art) && !memo.entschieden[s.id]);
        const doc = left.length ? text() : '';
        counts.set(key, { mark, open: left.filter((s) => stillOpen(doc, s, currentTitle(doc, req, memo, s.frage))) });
      }
      return { status: 'fertig', open: [...note, ...counts.get(key).open] };
    },
  };
}

let shared = null;
/** Ein Bestand für die ganze App (Study, Home, Review). */
export const sharedSuggestions = (core) => (shared ||= createSuggestions(core));

/** „3 Korrekturen · 2 Ergänzungen · 1 neue Frage“ für eine Liste von Vorschlägen. */
export const describe = (list) => [...KINDS, { art: 'frage', one: 'neue Frage', many: 'neue Fragen' }, { art: 'rueckmeldung', one: 'Rückmeldung', many: 'Rückmeldungen' }, { art: 'kartenantwort', one: 'ungelesene Antwort (auf Home)', many: 'ungelesene Antworten (auf Home)' }]
  .map((k) => [list.filter((s) => kindOf(s) === k.art).length, k]).filter(([n]) => n).map(([n, k]) => plural(n, k.one, k.many)).join(' · ');

/* ---------- Stelle im Text finden und Änderung berechnen (ohne DOM) ---------- */

let lastBlocks = []; // je Tastendruck fragen viele Vorschläge nach demselben Text (beim Tippen: alter und neuer Stand)
function blocks(text) {
  let hit = lastBlocks.find((x) => x.text === text);
  if (!hit) lastBlocks = [hit = { text, list: findBlocks(text) }, ...lastBlocks.slice(0, 1)];
  return hit.list;
}

/** Fragen im Text: [{ title, from (nach der Frage-Zeile), at (Anfang der Frage-Zeile), end (Ende der letzten nicht leeren Zeile) }]. */
function findBlocks(text) {
  const lines = text.split('\n');
  const starts = [];
  let pos = 0;
  for (const l of lines) { starts.push(pos); pos += l.length + 1; }
  const qs = questionLines(lines);
  return qs.map((q, k) => {
    let stop = k + 1 < qs.length ? qs[k + 1].line : lines.length;
    for (let i = q.line + 1; i < stop; i++) if (parseDayLine(lines[i])) stop = i;
    for (let i = q.line + 1; i < stop; i++) if (/^::\d{2}\.\d{2}\.\d{4}::\s*$/.test(lines[i])) stop = i; // eigene Antworten bleiben unberührt
    let last = stop - 1;
    while (last > q.line && !lines[last].trim()) last--;
    const from = Math.min(starts[q.line] + lines[q.line].length + 1, text.length);
    return { title: q.title, at: starts[q.line], from, end: starts[last] + lines[last].length };
  });
}

const lineEnd = (text, pos) => { const i = text.indexOf('\n', pos); return i < 0 ? text.length : i; };

/** Wo der Vorschlag im Text steht: { from, to } (Frage umformulieren: ihr Titel; Korrektur: Stelle; Ergänzung: Einfügepunkt) oder null (Stelle geändert). */
export function locate(text, s, title = s.frage) {
  const b = blocks(text).find((x) => x.title === title);
  if (!b) return null;
  if (s.art === 'titel') return { from: b.at, to: b.at + b.title.length };
  const quote = s.art === 'ergaenzung' ? s.nach : s.alt;
  if (!quote) return { from: b.end, to: b.end };
  const i = text.slice(0, b.end).indexOf(quote, b.from);
  if (i < 0) return null;
  if (s.art !== 'ergaenzung') return { from: i, to: i + quote.length };
  const end = lineEnd(text, i + quote.length);
  return { from: end, to: end };
}

const words = (s) => new Set(s.replace(/\]\([^)]*\)/g, ' ').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
/** Ähnlichkeit zweier Zeilen (0–1, gemeinsame Wörter). */
function similar(a, b) {
  const x = words(a);
  const y = words(b);
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  return x.size + y.size ? (2 * n) / (x.size + y.size) : 0;
}

/**
 * Wohin ein Beleg gehört: Position am Ende seines Stichpunkts oder null. Wurde die Zeile inzwischen geändert (z. B. durch eine
 * angenommene Korrektur), zählt die ähnlichste Zeile der Antwort.
 */
export function belegSpot(text, s, title = s.frage) {
  const b = blocks(text).find((x) => x.title === title);
  if (!b || b.end < b.from) return null;
  let pos = b.from;
  const lines = text.slice(b.from, b.end).split('\n').map((l) => { const at = pos; pos += l.length + 1; return { l: l.trimEnd(), at }; });
  const same = lines.filter((x) => x.l === s.zeile.trimEnd());
  let hit = same[Math.min(s.nr || 0, same.length - 1)];
  if (!hit) {
    const best = lines.map((x) => ({ x, v: similar(x.l, s.zeile) })).sort((p, q) => q.v - p.v)[0];
    if (best?.v >= 0.5) hit = best.x;
  }
  if (!hit) return null;
  const has = s.quellen.every((q) => hit.l.includes(HREF_RE.exec(pageLink(q))[1]));
  if (has) return null;
  const ask = claudeAsk(hit.l); // „Aussage ?? Frage“: der Beleg gehört zur Aussage
  return hit.at + (ask < 0 ? hit.l.length : hit.l.slice(0, ask).trimEnd().length);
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

/** Änderung für CodeMirror beim Annehmen: `value` = (angepasster) Text, `links` = Folien-Links oder '' (neue Frage auch: je Zeile, [{ md, zeile }]),
 * `before` = neue Frage vor dieser Stelle (Zeilenanfang) statt am Ende. null, wenn die Stelle fehlt. */
export function changeFor(text, s, value, links, title = s.frage, before = null) {
  const val = value.replace(/\s+$/, '');
  // Hinter Tabellen, Codeblöcken und Diagrammen stört ein Link: dann als eigener Punkt darunter
  const withLinks = (line, md = links) => (!md ? '' : /^\s*(\||`{3}|~{3})/.test(line) ? '\n- ' + md : ' ' + md);
  if (s.art === 'frage') {
    const lines = val.split('\n');
    const code = /^\s*(`{3}|~{3}|\|)/m.test(val);
    for (const { md, zeile } of Array.isArray(links) ? links : links ? [{ md: links }] : []) {
      const i = !code && lines[zeile - 1]?.trim() ? zeile - 1 : lines.length - 1;
      lines[i] += withLinks(lines[i], md);
    }
    if (before != null) return { from: before, insert: `${title}?\n${lines.join('\n')}\n\n` };
    const at = appendAt(text);
    const head = text.slice(0, at).trimEnd();
    const tail = text.slice(at);
    const insert = `${head ? '\n\n' : ''}${title}?\n${lines.join('\n')}\n${tail ? '\n' : ''}`;
    return { from: head.length, to: at, insert };
  }
  const p = locate(text, s, title);
  if (!p) return null;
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

/* ---------- Vorschlag direkt im Text bearbeiten ---------- */

const isCode = (md) => /^\s*(`{3}|~{3}|\|)/m.test(md);
const BULLET_RE = /^(\s*)[•◦▪] ?/gm;

/** Markdown → DOM fürs Bearbeiten: Aufzählungszeichen wie im Editor, Folien-Links kurz (ein Baustein mit `data-md`), sonst Text. */
function mdNodes(md) {
  return md.split('\n').flatMap((line, i) => {
    const [, indent, bullet, rest] = /^(\s*)([-*+] )?(.*)$/.exec(line);
    const depth = Math.min(2, Math.floor(indent.replace(/\t/g, '  ').length / 2));
    const parts = rest.split(/(\[[^\]]*\]\((?:ILIAS|Quellen)\/[^)]*\))/).filter(Boolean).map((p) => {
      const m = /^\[([^\]]*)\]\(((?:ILIAS|Quellen)\/[^)]*)\)$/.exec(p);
      return m ? h('span', { class: 'vlc-link', contenteditable: 'false', 'data-md': p, onclick: () => openSlideLink(m[2]) }, m[1]) : p;
    });
    return [i ? '\n' : '', indent, ...(bullet ? [h('span', { class: `cm-bullet cm-bullet-${depth}` }, '•◦▪'[depth]), ' '] : []), ...parts].filter(Boolean);
  });
}

/** DOM (auch ein markierter Ausschnitt) → Markdown. */
function nodesMd(root) {
  let out = '';
  const walk = (n) => {
    if (n.nodeType === 3) { out += n.data; return; }
    if (n.dataset?.md) { out += n.dataset.md; return; }
    if (n.tagName === 'BR') { out += '\n'; return; }
    if (/^(DIV|P)$/.test(n.tagName) && out && !out.endsWith('\n')) out += '\n';
    n.childNodes.forEach(walk);
  };
  root.childNodes.forEach(walk);
  return out.replace(/\u00a0/g, ' ').replace(BULLET_RE, '$1- ');
}

/* ---------- Editor ---------- */

/**
 * opts: { deck, day (oder `key`: Vorschläge zu einer Kartenfrage, dann ohne Anfragen), items() → [{ title, body }], state(title), titleNow(alterTitel) → jetziger Titel, rename(alt, neu) → true, wenn es ging, save() → true, wenn
 * alles gespeichert ist }. Gibt { extension, bar, note (Rückmeldung von Claude), attach(cm), start(), saved(), discarded(), destroy() } zurück.
 */
export function createVLCheck(ui, opts) {
  const { core } = ui;
  const { deck, day } = opts;
  const key = opts.key || checkKey(deck, day);
  const bar = h('div', { class: 'vlc-bar', hidden: true });
  const note = h('section', { class: 'vlc-note', hidden: true, 'aria-label': 'Rückmeldung von Claude' });
  let cm = null;
  let req = null;            // laufende bzw. letzte Anfrage
  let res = null;            // Antwort dazu
  let memo = { anfrage: null, entschieden: {}, verworfen: [], gesehen: null };
  const device = deviceName(ui.desktop);
  const memoName = `gemerkt-${key}@${device}.json`;
  let othersSig = '';
  let watch = null;
  let scope = null;          // nur die Vorschläge dieser Frage (Titel bei der Anfrage), null = alle
  let active = null;         // Prüfmodus: id der Änderung, die gerade dran ist (null = aus, im Text ist dann nichts zu sehen)
  let closed = false;
  let timer = 0;
  let writing = Promise.resolve();
  const unsaved = new Set(); // seit dem letzten Speichern angenommen
  const foot = h('div', { class: 'vlc-foot', role: 'group', 'aria-label': 'Änderungen durchgehen' });

  /* ----- Dateien ----- */

  const dir = async (create = false, path = DIR) => {
    let d = core.vault;
    for (const name of path) d = await d.getDirectoryHandle(name, { create });
    return d;
  };
  const readIn = async (path, name) => {
    try { return JSON.parse(await (await (await (await dir(false, path)).getFileHandle(name)).getFile()).text()); } catch { return null; }
  };
  /** Datei aus Picker/KI/, sonst noch vom alten Ort (bis das Skript sie umgezogen hat). */
  const read = async (name) => (await readIn(DIR, name)) ?? (ui.desktop ? await readIn(OLD_DIR, name) : null);
  /** Entscheidungsdateien der anderen Geräte zu dieser VL (und die alte gemerkt-<key>.json). */
  const readOthers = async () => {
    const names = [];
    for (const path of ui.desktop ? [DIR, OLD_DIR] : [DIR]) {
      try {
        for await (const [n] of (await dir(false, path)).entries()) {
          const name = n.normalize('NFC');
          if (name !== memoName && (name === `gemerkt-${key}.json` || (name.startsWith(`gemerkt-${key}@`) && name.endsWith('.json')))) names.push([path, n]);
        }
      } catch { /* Ordner fehlt */ }
    }
    return Promise.all(names.map(([path, n]) => readIn(path, n)));
  };
  /** Eigene Entscheidungen mit denen der anderen Geräte zusammenführen; true, wenn sich dadurch etwas geändert hat. */
  const mergeOthers = async () => {
    const others = await readOthers();
    const sig = JSON.stringify(others);
    if (sig === othersSig) return false;
    othersSig = sig;
    const before = JSON.stringify(memo);
    memo = mergeMemos(memo, others, req?.id);
    return JSON.stringify(memo) !== before;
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
  const saveMemo = () => write(memoName, memo).catch((err) => ui.toast('Entscheidung nicht gemerkt: ' + err.message, 4000));

  /* ----- Stand ----- */

  /** Jetziger Titel einer Frage aus der Anfrage; `memo.titel` kennt angenommene neue Titel auch nach dem Speichern noch. */
  const titleNow = (title) => currentTitle(cm?.value ?? '', req, memo, title, opts.titleNow);

  const undecided = () => (res?.status === 'fertig' ? res.vorschlaege.filter((s) => !memo.entschieden[s.id]) : []);
  /** Offene Änderungen im Text; was die Person inzwischen selbst erledigt hat (Titel geändert, Tippfehler weg), fällt weg. */
  const open = () => undecided().filter((s) => KINDS.some((k) => k.art === s.art)
    && (!cm || stillOpen(cm.value, s, titleNow(s.frage))));
  const typos = () => open().filter((s) => s.art === 'tippfehler');
  const changes = () => open().filter((s) => s.art !== 'tippfehler');
  const kinds = (list) => KINDS.map((k) => [list.filter((s) => kindOf(s) === k.art).length, k]).filter(([n]) => n).map(([n, k]) => plural(n, k.one, k.many)).join(' · ');
  const fragen = () => undecided().filter((s) => s.art === 'frage');
  /** Offene Belege mit ihrer Stelle: [{ s, at }]; was nirgends mehr passt, fällt weg. */
  const belege = (text = cm?.value ?? '') => undecided().filter((s) => s.art === 'beleg')
    .map((s) => ({ s, at: belegSpot(text, s, titleNow(s.frage)) })).filter((b) => b.at != null);
  const summary = () => [changes().length && plural(changes().length, 'Änderung', 'Änderungen'), typos().length && plural(typos().length, 'Tippfehler', 'Tippfehler'), fragen().length && plural(fragen().length, 'neue Frage', 'neue Fragen'), belege().length && plural(belege().length, 'Beleg', 'Belege')].filter(Boolean).join(', ');
  const phase = () => {
    if (!req || memo.gesehen === req.id) return 'aus';
    if (!res || res.id !== req.id) return 'angefragt';
    return res.status;
  };

  async function poll() {
    clearTimeout(timer);
    if (closed) return;
    const before = JSON.stringify([req?.id, res?.id, res?.status]);
    [req, res, watch] = await Promise.all([read(`anfrage-${key}.json`), read(`antwort-${key}.json`), ui.desktop ? readIn(OLD_DIR, 'watch.json') : null]);
    if (closed) return;
    if (res && res.id !== req?.id) res = null;
    if (req && memo.anfrage !== req.id) { // neue Anfrage (auch von einem anderen Gerät): Entscheidungen zur alten gelten nicht mehr
      if (memo.anfrage) { memo.entschieden = {}; memo.titel = {}; }
      memo.anfrage = req.id;
    }
    const merged = await mergeOthers();
    if (closed) return;
    const now = phase();
    if (before !== JSON.stringify([req?.id, res?.id, res?.status])) {
      if (before !== '[null,null,null]' && now === 'fertig') ui.toast(`Claude ist fertig: ${summary() || 'nichts gefunden ✓'}`, 4000);
      refresh();
    } else if (merged) refresh();
    else if (now === 'angefragt' || now === 'arbeitet') paintBar();
    if (now === 'angefragt' || now === 'arbeitet') timer = setTimeout(poll, POLL);
    else if (now === 'fertig') timer = setTimeout(poll, SLOW_POLL);
  }

  /** Neu zeichnen: Leiste und Markierungen im Text. */
  function refresh() {
    if (active && !open().some((s) => s.id === active)) active = null;
    if (!active) scope = null;
    paintBar();
    paintNote();
    paintFoot();
    if (fragen().length || open().length) document.body.classList.add('vlc-fragen'); // Platz links für ✓, × und die Hinweise; bleibt bis zum Schließen, sonst spränge der Text
    cm?.view.dispatch({ effects: bump.of(null) });
  }

  const link = (label, onclick, title = '') => h('button', { type: 'button', class: 'link', onclick, title }, label);

  /** Befehl für den Checker zum Kopieren. */
  const startHint = () => h('div', { class: 'vlc-start' }, h('code', {}, START),
    h('button', { type: 'button', class: 'btn small', onclick: async () => {
      try { await navigator.clipboard.writeText(START); ui.toast('Kopiert – im Terminal einfügen'); } catch { ui.toast('Kopieren ging nicht – bitte markieren und kopieren', 3500); }
    } }, 'Kopieren'), h('small', { class: 'muted' }, 'In einer offenen Claude-Sitzung im Ordner „picker“ reicht /vl-watch. Danach geht es hier von selbst weiter.'));

  /** Alle Änderungen nacheinander, von oben; läuft es schon, beenden. */
  function walk() {
    const run = !!active;
    scope = null;
    show(run ? null : queue()[0].id);
  }

  // Dasselbe klein unten in der Mitte, sobald der Kasten oben aus dem Bild gescrollt ist
  const pill = h('button', { type: 'button', class: 'vlc-pill', title: 'Alle Änderungen nacheinander, von oben', onmousedown: (e) => e.preventDefault(), onclick: walk });
  let barSeen = true;
  const barWatch = new IntersectionObserver((es) => { barSeen = es.at(-1).isIntersecting; paintPill(); }, { rootMargin: '-56px 0px 0px' }); // 56px: Kopfzeile
  barWatch.observe(bar);
  function paintPill() {
    const n = !closed && cm && !active && !barSeen && phase() === 'fertig' ? changes().length : 0;
    document.body.classList.toggle('vlc-pill-on', !!n);
    if (!n) { pill.remove(); return; }
    const label = `▶ ${plural(n, 'Änderung', 'Änderungen')}`;
    if (pill.textContent !== label) pill.textContent = label;
    if (!pill.isConnected) document.body.append(pill);
  }

  function paintBar() {
    paintPill();
    const p = phase();
    const list = changes();
    const hide = link('Ausblenden', () => { memo.gesehen = req.id; saveMemo(); active = null; refresh(); });
    let parts = null;
    if (p === 'angefragt') {
      const waiting = watch && ((watch.status === 'wartet' && Date.now() - watch.at < WATCH_FRESH) || (watch.status === 'arbeitet' && Date.now() - watch.at < STUCK));
      parts = !ui.desktop ? [h('span', {}, 'Angefragt – die Vorschläge kommen über Obsidian Sync, sobald Claude am Computer fertig ist.'), link('Abbrechen', cancel)]
        : [waiting ? h('span', {}, 'Wartet auf Claude …')
          : h('span', {}, 'Angefragt, aber der Checker läuft noch nicht. Im Terminal starten:'), link('Abbrechen', cancel), waiting ? null : startHint()];
    } else if (p === 'arbeitet') {
      const min = Math.floor((Date.now() - res.at) / 60000);
      const stuck = Date.now() - res.at > STUCK;
      parts = [h('span', {}, `Claude arbeitet (${taskNames(req.aufgaben)})${min ? ` seit ${min} min` : ''} … Du kannst weiterschreiben.` + (stuck ? ` Das dauert ungewöhnlich lange – läuft die Claude-Sitzung ${ui.desktop ? 'noch? Sonst neu starten:' : 'am Computer noch?'}` : '')), link('Abbrechen', cancel), stuck && ui.desktop ? startHint() : null];
    } else if (p === 'fehler') {
      parts = [h('span', { class: 'vlc-err' }, 'Claude ist gescheitert: ' + (res.text || 'unbekannter Fehler')), ui.desktop ? link('Nochmal', () => start(tasksOf(req.aufgaben), req.wunsch)) : null, hide];
    } else if (p === 'fertig') {
      parts = list.length ? [
        h('strong', {}, plural(list.length, 'Änderung', 'Änderungen')),
        h('span', { class: 'muted' }, kinds(list)),
        h('button', { type: 'button', class: 'btn small', title: 'Alle Änderungen nacheinander. Oder einfach lesen: links neben jeder Frage steht, ob es Vorschläge dazu gibt', onclick: walk }, active ? (ui.desktop ? 'Beenden (Esc)' : 'Beenden') : '▶ Durchgehen'),
      ] : [];
      const tipp = typos();
      if (tipp.length) {
        parts.push(h('div', { class: 'vlc-belege' }, h('strong', {}, plural(tipp.length, 'Tippfehler', 'Tippfehler')),
          h('span', { class: 'muted' }, 'einzeln: links neben der Frage'),
          h('button', { type: 'button', class: 'btn small', onclick: fixTypos }, tipp.length > 1 ? 'Alle korrigieren' : 'Korrigieren'),
          link('Verwerfen', () => { for (const s of tipp) mark(s, 'verworfen'); refresh(); })));
      }
      const neu = fragen();
      if (neu.length) {
        parts.push(h('div', { class: 'vlc-belege' }, h('strong', {}, plural(neu.length, 'neue Frage', 'neue Fragen')), h('span', { class: 'muted' }, 'lila = noch nicht übernommen'),
          h('button', { type: 'button', class: 'btn small', onclick: () => { show(null); cm.view.dom.querySelector('.vlc-neu')?.scrollIntoView({ block: 'center', behavior: 'smooth' }); } }, 'Ansehen')));
      }
      const found = belege();
      if (found.length) {
        parts.push(h('div', { class: 'vlc-belege' }, h('strong', {}, plural(found.length, 'Beleg', 'Belege')),
          h('span', { class: 'muted' }, 'als Vorschau im Text – antippen öffnet die Folie'),
          h('button', { type: 'button', class: 'btn small', onclick: insertBelege }, found.length > 1 ? 'Alle einfügen' : 'Einfügen'),
          link('Verwerfen', () => { for (const { s } of found) memo.entschieden[s.id] = 'verworfen'; saveMemo(); refresh(); })));
      }
      if (!parts.length) parts = [h('span', {}, res.vorschlaege.length ? 'Alles durchgesehen ✓' : 'Claude hat nichts gefunden ✓'), hide];
    }
    bar.hidden = !parts;
    // Solange nur gewartet wird, nicht bei jedem Nachsehen neu zeichnen (sonst ginge eine Markierung im Befehl verloren)
    const sig = parts && parts.map((x) => x?.textContent ?? '').join('|');
    if (sig && sig === paintBar.sig) return;
    paintBar.sig = sig;
    bar.replaceChildren(...(parts || []).filter(Boolean));
  }

  /** Rückmeldung von Claude zur ganzen VL, über der ersten Frage; bleibt bis zur nächsten Anfrage, zugeklappt nur eine Zeile. */
  function paintNote() {
    let text = req && res?.id === req.id && res.status === 'fertig' ? res.nachricht : '';
    if (text && memo.notizWeg === text) text = ''; // gelöscht; eine neue Rückmeldung erscheint wieder
    note.hidden = !text;
    const zu = memo.notizZu === req?.id;
    const sig = text ? `${res.at}|${zu}` : '';
    if (sig === paintNote.sig) return;
    paintNote.sig = sig;
    if (!text) { note.replaceChildren(); return; }
    const md = text.replace(/\{(\d+):(\d+)\}/g, (all, nr, seite) => { // {Quelle:Seite} → kurzer Link auf die Folie
      const q = res.quellen?.find((x) => x.nr === +nr);
      return q ? pageLink({ parts: q.parts, seite: +seite, wort: q.worte[seite - 1] }) : all;
    });
    const weg = () => {
      memo.notizWeg = text;
      saveMemo();
      paintNote();
    };
    note.replaceChildren(
      h('button', { type: 'button', class: 'vlc-note-del', title: 'Löschen', 'aria-label': 'Rückmeldung löschen', onclick: weg }, '×'),
      h('button', { type: 'button', class: 'vlc-note-head', 'aria-expanded': String(!zu), onclick: () => { memo.notizZu = zu ? null : req.id; saveMemo(); paintNote(); } },
        h('span', {}, '✦ Claude zu dieser VL'), h('span', { class: 'muted' }, zu ? 'anzeigen' : 'einklappen')),
      ...(zu ? [] : [h('div', { class: 'vlc-note-text' }, renderMarkdown(md))]));
  }

  /* ----- Anfrage ----- */

  let draft = ''; // getippter Zusatz; überlebt, wenn das Menü versehentlich zugeht

  /** Fragt die Aufgaben an (Kennungen aus TASKS), `wunsch` = freier Zusatz; wartet noch eine Anfrage, kommt beides dort dazu. */
  async function start(aufgaben, wunsch = '') {
    const p = phase();
    if (p === 'arbeitet') { ui.toast('Claude arbeitet schon an dieser VL – danach geht die nächste Anfrage.', 3500); return; }
    if (p === 'angefragt') {
      aufgaben = TASKS.map((t) => t.id).filter((id) => aufgaben.includes(id) || tasksOf(req.aufgaben).includes(id));
      wunsch = [...new Set([req.wunsch, wunsch].filter(Boolean))].join('\n');
    }
    if (day == null) { ui.toast('Nur VLs mit Datum lassen sich prüfen.', 3500); return; }
    if (summary() && !confirm(`Noch offen: ${summary()}. Das verfällt bei einer neuen Anfrage. Trotzdem?`)) return;
    if (!(await opts.save())) return;
    try {
      const loaded = deck.slides.length ? await loadFiles(deck) : { trees: [] };
      if (!loaded) { ui.toast('Kein Zugriff auf den Vault'); return; }
      const files = [...loaded.trees.flatMap(allFiles), ...linkedFiles(deck)].filter((f) => daysOf(deck, f).includes(day));
      const pdfs = files.filter((f) => f.kind === 'pdf');
      if (closed) return;
      if (!pdfs.length && !confirm('Dieser VL ist keine PDF zugeordnet (▥ → ⊕ oder in den Mitschrieb ziehen).\n\nOhne Folien kann Claude nur mit Allgemeinwissen prüfen und keine Belege finden. Trotzdem?')) return;
      const items = opts.items();
      const own = new Set(items.map((it) => it.title));
      req = {
        v: 1, id: String(Date.now()), at: Date.now(), deck: deck.name, tag: dayToIso(day), aufgaben, wunsch, titel: deck.titles.get(day) || '',
        notizen: items.map((it) => ({ frage: it.title, antwort: it.body, status: opts.state(it.title) })),
        andere: groupByDay(core.list(), deck).flatMap((g) => g.notes.map((n) => n.title)).filter((t) => !own.has(t)),
        dateien: pdfs.sort((a, b) => isSlides(b) - isSlides(a)).map((f) => ({ parts: f.parts, folien: isSlides(f) })),
        verworfen: memo.verworfen,
        ...(res?.nachricht ? { letzte: res.nachricht } : {}), // damit Claude an die letzte Rückmeldung anknüpfen kann
      };
      res = null;
      active = null;
      memo.anfrage = req.id;
      memo.entschieden = {};
      memo.titel = {};
      await saveMemo();
      await write(`anfrage-${key}.json`, req);
      draft = '';
      const other = files.length - pdfs.length;
      ui.toast(`Angefragt: ${taskNames(aufgaben)}${wunsch && aufgaben.length ? ' + Zusatz' : ''} mit ${plural(pdfs.length, 'PDF', 'PDFs')}` + (other ? ` (${plural(other, 'andere Datei', 'andere Dateien')} kann Claude hier nicht lesen)` : ''), 3500);
      refresh();
      poll();
    } catch (err) {
      ui.toast('Anfrage fehlgeschlagen: ' + err.message, 4500);
    }
  }

  async function cancel() {
    for (const path of [DIR, OLD_DIR]) try { await (await dir(false, path)).removeEntry(`anfrage-${key}.json`); } catch { /* schon weg */ }
    req = res = null;
    refresh();
  }

  /** Einträge fürs ✦-Menü: Aufgaben anhaken, freier Zusatz (↺ = die letzten), einmal anfragen. */
  function menu(close) {
    if (!ui.desktop) return []; // anfragen nur am Computer (dort läuft Claude Code)
    let last = null;
    try { last = JSON.parse(localStorage.getItem(TASK_KEY)); } catch { /* egal */ }
    if (!Array.isArray(last)) last = ['pruefen'];
    const boxes = TASKS.map((t) => { const box = h('input', { type: 'checkbox', value: t.id, onchange: () => sync() }); box.checked = last.includes(t.id); return box; });
    const chosen = () => boxes.filter((b) => b.checked).map((b) => b.value);
    const submit = () => {
      const ids = chosen();
      if (go.disabled) return;
      const wunsch = wish.value.trim();
      if (wunsch) keepWish(wunsch);
      try { localStorage.setItem(TASK_KEY, JSON.stringify(ids)); } catch { /* egal */ }
      close();
      start(ids, wunsch);
    };
    const go = h('button', { type: 'button', class: 'btn small', onclick: submit }, 'Anfragen');
    const grow = () => { wish.style.height = 'auto'; wish.style.height = wish.scrollHeight + 2 + 'px'; };
    const wish = h('textarea', { class: 'qmenu-input', rows: 2, maxlength: 2000, 'aria-label': 'Zusatz für Claude',
      placeholder: 'Zusatz für Claude, z. B. „war nicht da, gern mehr Fragen“', title: 'Enter fragt an, Umschalt+Enter macht eine neue Zeile',
      oninput: () => { draft = wish.value; grow(); sync(); },
      onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } } });
    wish.value = draft;
    const old = h('div', { class: 'vlc-old', hidden: true }, h('div', { class: 'qmenu-label' }, 'Zuletzt benutzt'),
      ...wishes().map((w) => h('button', { type: 'button', class: 'qmenu-item', title: w, onclick: () => {
        wish.value = draft = w;
        old.hidden = true;
        hist.setAttribute('aria-expanded', 'false');
        grow();
        sync();
        wish.focus();
      } }, h('span', {}, w))));
    const hist = h('button', { type: 'button', class: 'vlc-hist', title: 'Letzte Zusätze', 'aria-label': 'Letzte Zusätze', 'aria-expanded': 'false', disabled: !wishes().length,
      onclick: () => { old.hidden = !old.hidden; hist.setAttribute('aria-expanded', String(!old.hidden)); } }, '↺');
    requestAnimationFrame(grow); // Höhe erst messbar, wenn das Menü steht
    const asks = opts.items().reduce((n, it) => n + beforeAnswers(it.body).split('\n').filter((l, i, all) => claudeAsk(l) >= 0 && !/^\s*(?:[-*+]\s+)?→/.test(all[i + 1] || '')).length, 0);
    const sync = () => {
      go.disabled = !chosen().length && !wish.value.trim() && !asks;
      go.title = go.disabled ? 'Aufgabe anhaken, Zusatz schreiben oder „?? Frage“ in den Mitschrieb' : '';
    };
    sync();
    return [h('div', { class: 'qmenu-label' }, 'Claude Code – mit den Dateien dieser VL'),
      ...TASKS.map((t, i) => h('label', { class: 'qmenu-item vlc-task' }, boxes[i], h('span', {}, t.label, h('small', {}, t.hint)))),
      asks ? h('div', { class: 'qmenu-label' }, `+ ${plural(asks, 'offene ??-Frage wird', 'offene ??-Fragen werden')} beantwortet, auch ohne Haken`) : null,
      h('div', { class: 'vlc-wish' }, wish, hist), old,
      h('div', { class: 'qmenu-row vlc-go' }, go), h('div', { class: 'qmenu-sep' })];
  }

  /* ----- Entscheiden ----- */

  /** Alle Belege auf einmal ans Ende ihrer Stichpunkte (ein Schritt fürs Rückgängigmachen). */
  function insertBelege() {
    const found = belege();
    for (const { s } of found) { memo.entschieden[s.id] = 'angenommen'; unsaved.add(s.id); }
    saveMemo();
    cm.view.dispatch({ changes: found.map(({ s, at }) => ({ from: at, insert: ' ' + s.quellen.map(pageLink).join(' ') })), userEvent: 'input' });
    refresh();
    ui.toast(`${plural(found.length, 'Beleg', 'Belege')} eingefügt – Speichern nicht vergessen`, 3500);
  }

  /** Alle Tippfehler auf einmal (ein Schritt fürs Rückgängigmachen). */
  function fixTypos() {
    let end = -1;
    const found = typos().map((s) => ({ s, at: locate(cm.value, s, titleNow(s.frage)) })).sort((a, b) => a.at.from - b.at.from)
      .filter(({ at }) => { const ok = at.from >= end; if (ok) end = at.to; return ok; });
    for (const { s } of found) mark(s, 'angenommen');
    cm.view.dispatch({ changes: found.map(({ s, at }) => ({ ...at, insert: s.neu })), userEvent: 'input' });
    refresh();
    ui.toast(`${plural(found.length, 'Tippfehler', 'Tippfehler')} korrigiert – Speichern nicht vergessen`, 3500);
  }

  function dropBeleg(s) {
    memo.entschieden[s.id] = 'verworfen';
    memo.verworfen.push({ art: 'beleg', frage: s.frage, zeile: s.zeile, seiten: s.quellen.map((q) => `${q.parts.at(-1)} p.${q.seite}`) });
    saveMemo();
    refresh();
  }

  /** Offene Änderungen in der Reihenfolge im Text, nicht mehr gefundene Stellen am Ende. */
  function ordered(text = cm.value) {
    return open().map((s, i) => ({ s, i, at: locate(text, s, titleNow(s.frage))?.from ?? Infinity }))
      .sort((a, b) => (a.at === b.at ? a.i - b.i : a.at - b.at)).map((x) => x.s);
  }
  /** Was gerade durchgegangen wird: alle oder nur die einer Frage. */
  const queue = () => ordered().filter((s) => (scope ? s.frage === scope : s.art !== 'tippfehler'));
  const next = (id, step = 1) => { const l = queue(); const i = l.findIndex((s) => s.id === id); return l.length > 1 ? l[(i + step + l.length) % l.length].id : id; };

  /** Prüfmodus auf Änderung `id` stellen (null = beenden). */
  function show(id) {
    active = id;
    refresh();
    if (!active) return;
    cm.view.contentDOM.blur(); // Enter & Co. gelten jetzt dem Vorschlag, nicht dem Text
    const s = open().find((x) => x.id === active);
    const at = locate(cm.value, s, titleNow(s.frage));
    if (at) cm.view.dispatch({ effects: EditorView.scrollIntoView(at.from, scope ? { y: 'nearest', yMargin: 140 } : { y: 'center' }) }); // beim Lesen möglichst nichts verschieben
  }

  /** Beim Lesen: nur die Vorschläge dieser Frage zeigen, danach steht man noch an derselben Stelle. */
  function showHere(frage, art) {
    if (scope === frage && active && kindOf(open().find((s) => s.id === active)) === art) { show(null); return; }
    scope = frage;
    show(queue().find((s) => kindOf(s) === art).id);
  }

  // Von Hand geänderte Vorschläge: id → { base (wie von Claude), titel, text }
  const edits = new Map();
  const edited = (s, part) => { const e = edits.get(s.id); return e?.base === s.neu ? e[part] : undefined; };

  /**
   * Text eines Vorschlags, in dem man wie im Mitschrieb klicken, markieren, kopieren und schreiben kann. `accept()` = annehmen:
   * Enter (mit `enter`: Strg/Cmd+Enter), `multi` = mehrere Zeilen (Umschalt+Enter bzw. Enter), Esc verlässt den Text.
   */
  function textField(s, part, start, { accept, multi = false, enter = false, tag = 'span', cls = '' }) {
    const box = h(tag, { class: ('vlc-text ' + cls).trim(), contenteditable: 'plaintext-only', spellcheck: 'false', role: 'textbox', 'aria-label': 'Vorschlag bearbeiten' }, ...mdNodes(edited(s, part) ?? start));
    const value = () => nodesMd(box);
    /** Cursor an Anfang (-1) oder Ende (1) der Zeile; der Browser spränge aus dem Vorschlag in den Mitschrieb. */
    const toEdge = (dir, extend) => {
      const sel = getSelection();
      const texts = [];
      const walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT, (n) => (n.parentElement.closest('.vlc-link') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT));
      while (walk.nextNode()) texts.push(walk.currentNode);
      const caret = document.createRange();
      caret.setStart(sel.focusNode, sel.focusOffset);
      const spots = texts.flatMap((n) => [...n.data].reduce((l, _, i) => [...l, i], []).filter((i) => n.data[i] === '\n').map((i) => ({ n, i })));
      const cmp = (n, i) => caret.comparePoint(n, i); // -1 = vor dem Cursor
      let to;
      if (dir < 0) { const nl = spots.filter(({ n, i }) => cmp(n, i) < 0).at(-1); to = nl ? [nl.n, nl.i + 1] : [box, 0]; } else {
        const nl = spots.find(({ n, i }) => cmp(n, i) >= 0);
        to = nl ? [nl.n, nl.i] : [box, box.childNodes.length];
      }
      if (extend) sel.extend(...to); else sel.collapse(...to);
    };
    const newLine = () => {
      const sel = getSelection();
      const r = document.createRange();
      r.selectNodeContents(box);
      r.setEnd(sel.getRangeAt(0).startContainer, sel.getRangeAt(0).startOffset);
      const [, indent, bullet] = /^(\s*)(- )?/.exec(nodesMd(r.cloneContents()).split('\n').at(-1));
      document.execCommand('insertText', false, '\n' + indent + (bullet ? '•◦▪'[Math.min(2, Math.floor(indent.length / 2))] + ' ' : ''));
    };
    box.addEventListener('input', () => edits.set(s.id, { ...(edits.get(s.id)?.base === s.neu ? edits.get(s.id) : {}), base: s.neu, [part]: value() }));
    // Doppelklick = Wort, Dreifachklick = Zeile: selbst gesetzt, sonst zieht der Browser die Auswahl über den Rand in den Mitschrieb
    box.addEventListener('mousedown', (e) => {
      if (e.detail < 2 || e.button) return;
      const at = document.caretRangeFromPoint?.(e.clientX, e.clientY);
      if (at?.startContainer.nodeType !== 3 || !box.contains(at.startContainer)) return;
      e.preventDefault();
      const text = at.startContainer.data;
      const stop = e.detail === 2 ? /[^\p{L}\p{N}_-]/u : /\n/;
      let [from, to] = [at.startOffset, at.startOffset];
      while (from > 0 && !stop.test(text[from - 1])) from--;
      while (to < text.length && !stop.test(text[to])) to++;
      box.focus();
      getSelection().setBaseAndExtent(at.startContainer, from, at.startContainer, to);
    });
    box.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); getSelection().selectAllChildren(box); return; }
      const edge = e.key === 'Home' || (e.metaKey && e.key === 'ArrowLeft') ? -1 : e.key === 'End' || (e.metaKey && e.key === 'ArrowRight') ? 1 : 0;
      if (edge) { e.preventDefault(); toEdge(edge, e.shiftKey); return; }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); box.blur(); getSelection().removeAllRanges(); return; }
      if (e.key !== 'Enter') return;
      e.preventDefault();
      e.stopPropagation();
      const mod = e.metaKey || e.ctrlKey;
      if (mod || (!enter && !e.shiftKey)) { if (!e.repeat) accept(); } else if (multi) newLine();
    });
    for (const type of ['copy', 'cut']) {
      box.addEventListener(type, (e) => { // ganzes Markdown, wie im Editor
        const sel = getSelection();
        if (sel.isCollapsed || !sel.rangeCount) return;
        e.preventDefault();
        e.stopPropagation();
        e.clipboardData.setData('text/plain', nodesMd(sel.getRangeAt(0).cloneContents()));
        if (type === 'cut') document.execCommand('delete');
      });
    }
    return box;
  }

  const doneToast = () => { if (!summary()) ui.toast(unsaved.size ? 'Alles durchgesehen – Speichern nicht vergessen' : 'Alles durchgesehen', 3500); };

  function mark(s, what) {
    memo.entschieden[s.id] = what;
    if (what === 'angenommen') unsaved.add(s.id);
    else memo.verworfen.push({ art: s.art, frage: s.frage, ...(s.alt ? { alt: s.alt } : {}), neu: s.neu });
    saveMemo();
  }

  /** Aktuelle Änderung annehmen oder verwerfen, dann weiter zur nächsten. */
  function decide(yes) {
    const s = open().find((x) => x.id === active);
    if (!s) return;
    const multi = s.art === 'ergaenzung';
    const neu = multi ? (edited(s, 'text') ?? s.neu).trimEnd() : (edited(s, 'text') ?? s.neu).replace(/\s*\n\s*/g, ' ');
    if (yes && !neu.trim()) { ui.toast('Der Vorschlag ist leer – ablehnen oder etwas hineinschreiben', 3500); return; }
    const after = next(s.id); // vor der Änderung bestimmen, danach ist die Stelle nicht mehr zu finden
    if (yes && s.art === 'titel') {
      if (!opts.rename(titleNow(s.frage), neu)) return;
      memo.titel = { ...memo.titel, [s.frage]: neu.trim().replace(/\?+$/, '').trim() };
    } else if (yes) {
      // Link nur bei neuem Inhalt; bei Korrekturen reicht er unten in der Leiste
      const change = changeFor(cm.value, s, neu, multi ? s.quellen.map(pageLink).join(' ') : '', titleNow(s.frage));
      if (!change) { ui.toast('Die Stelle wurde inzwischen geändert – bitte von Hand übernehmen.', 4000); return; }
      cm.view.dispatch({ changes: change, userEvent: 'input' });
    }
    mark(s, yes ? 'angenommen' : 'verworfen');
    show(after !== s.id ? after : null);
    doneToast();
  }

  /**
   * Platz einer offenen neuen Frage: vor der nächsten schon übernommenen aus derselben Liste (Zeilenanfang), sonst null = am
   * Ende. So bleibt die Reihenfolge der Vorschläge, und beim Übernehmen springt nichts.
   */
  function placeOf(text, s) {
    const all = res.vorschlaege.filter((x) => x.art === 'frage');
    for (const later of all.slice(all.indexOf(s) + 1)) {
      if (memo.entschieden[later.id] !== 'angenommen') continue;
      const b = blocks(text).find((x) => x.title === titleNow(later.frage));
      if (b) return b.at;
    }
    return null;
  }

  /** Neue Frage an ihrem Platz übernehmen oder verwerfen. */
  function decideFrage(s, yes) {
    if (yes) {
      const title = (edited(s, 'titel') ?? s.frage).replace(/\s+/g, ' ').trim().replace(/\?+$/, '').trim();
      const text = (edited(s, 'text') ?? answerText(s)).trimEnd();
      if (!title || !text.trim()) { ui.toast('Frage und Antwort dürfen nicht leer sein', 3500); return; }
      if (blocks(cm.value).some((b) => b.title.toLowerCase() === title.toLowerCase())) { ui.toast('Diese Frage gibt es in der VL schon', 4000); return; }
      cm.view.dispatch({ changes: changeFor(cm.value, s, text, isCode(s.neu) ? s.quellen.map((q) => ({ md: pageLink(q), zeile: q.zeile })) : '', title, placeOf(cm.value, s)), userEvent: 'input' });
      if (title !== s.frage) memo.titel = { ...memo.titel, [s.frage]: title };
    }
    mark(s, yes ? 'angenommen' : 'verworfen');
    refresh();
    doneToast();
  }

  const onKey = (e) => {
    if (!active || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
    if (e.target.closest?.('input, textarea, select, [contenteditable="true"], .vlc-text, .slides, .qmenu')) return;
    const run = { Enter: () => decide(true), Backspace: () => decide(false), ArrowRight: () => show(next(active)), ArrowLeft: () => show(next(active, -1)), Escape: () => show(null) }[e.key];
    if (!run) return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) run();
  };
  document.addEventListener('keydown', onKey, true);

  /* ----- Anzeige ----- */

  /** Leiste unten im Prüfmodus: Begründung, Folie, Entscheidung. */
  function paintFoot() {
    paintPill();
    document.body.classList.toggle('vlc-pruefen', !!active);
    document.body.classList.toggle('vlc-hier', !!scope); // beim Lesen tritt der übrige Text nicht zurück
    if (!active) { foot.remove(); return; }
    const list = queue();
    const i = list.findIndex((x) => x.id === active);
    const s = list[i];
    const stale = !locate(cm.value, s, titleNow(s.frage));
    const btn = (label, title, onclick, cls = '', disabled = false) => h('button', { type: 'button', class: cls, title, disabled, onclick }, label);
    foot.replaceChildren(
      h('span', { class: 'vlc-pos' }, `${i + 1} / ${list.length}`),
      h('div', { class: 'vlc-why' }, h('span', {}, s.grund || `${s.alt} → ${s.neu}`), h('small', {}, `${LABEL[kindOf(s)]}${s.quellen.length ? ' · ' : ''}`,
        ...s.quellen.map((q) => btn(`${q.wort} ${q.seite}`, `${fileLabel(q.parts.at(-1))} daneben öffnen`, () => openSlideLink(HREF_RE.exec(pageLink(q))[1]), 'vlc-src')),
        s.wissen ? ' · Allgemeinwissen, steht nicht in deinen Dateien' : ''),
      stale ? h('small', { class: 'vlc-stale' }, `Die Stelle in „${s.frage}?“ hast du inzwischen geändert. Vorschlag: ${s.neu}`) : null),
      h('div', { class: 'vlc-btns' },
        btn('←', 'Vorheriger (Pfeil links)', () => show(next(active, -1)), '', list.length < 2),
        btn(ui.desktop ? 'Ablehnen ⌫' : 'Ablehnen', 'Wird nicht noch einmal vorgeschlagen', () => decide(false), 'vlc-nein'),
        btn(ui.desktop ? 'Annehmen ⏎' : 'Annehmen', ui.desktop ? 'Den grünen Text kannst du vorher anklicken und ändern' : 'Den grünen Text kannst du vorher antippen und ändern', () => decide(true), 'vlc-ja', stale),
        btn('→', 'Nächster (Pfeil rechts)', () => show(next(active)), '', list.length < 2)));
    if (!foot.isConnected) document.body.append(foot);
  }

  /** Vorgeschlagener Text im Prüfmodus, grün hinter bzw. unter der Stelle. */
  class Neu extends WidgetType {
    constructor(s) { super(); this.s = s; }
    eq(o) { return o.s === this.s; }
    ignoreEvent() { return true; }
    toDOM() {
      const { s } = this;
      const multi = s.art === 'ergaenzung';
      return h(multi ? 'div' : 'span', { class: multi ? 'vlc-plus-line' : 'vlc-plus-in' }, textField(s, 'text', s.neu, { accept: () => decide(true), multi, cls: 'vlc-plus' }));
    }
  }

  /** Links neben der Frage: was Claude dazu hat, je Art eine Zeile untereinander; antippen zeigt nur die Vorschläge dieser Frage. */
  class Hier extends WidgetType {
    constructor(frage, list, on) {
      super();
      this.frage = frage;
      this.on = on; // Art, die gerade gezeigt wird
      this.rows = KINDS.map((k) => [k, list.filter((s) => kindOf(s) === k.art).length]).filter(([, n]) => n);
      this.sig = JSON.stringify([frage, on, this.rows.map(([k, n]) => [k.art, n])]);
    }
    eq(o) { return o.sig === this.sig; }
    ignoreEvent() { return true; }
    toDOM() {
      return h('span', { class: 'vlc-hier-col' }, ...this.rows.map(([k, n]) => {
        const label = plural(n, k.one, k.many);
        const on = this.on === k.art;
        return h('button', { type: 'button', class: `vlc-hier-btn ${k.art}` + (on ? ' on' : ''), title: `${label} – ${on ? 'schließen (Esc)' : 'ansehen'}`, 'aria-label': label,
          onmousedown: (e) => e.preventDefault(), onclick: () => showHere(this.frage, k.art) },
        h('span', { class: 'vlc-hier-icon' }, k.icon), ` ${n}`, h('span', { class: 'vlc-hier-word' }, ' ' + (n === 1 ? k.one : k.many)));
      }));
    }
  }

  /** Antwort einer neuen Frage als Markdown, die Folien-Links schon an ihren Zeilen; bei Tabellen, Code und Diagrammen ohne. */
  function answerText(s) {
    const lines = s.neu.trimEnd().split('\n');
    for (const q of isCode(s.neu) ? [] : s.quellen) lines[lines[q.zeile - 1]?.trim() ? q.zeile - 1 : lines.length - 1] += ' ' + pageLink(q);
    return lines.join('\n');
  }

  /** Eine neue Frage, gesetzt wie eine normale, aber lila; links davor im Rand ✓ und ×, damit beim Übernehmen nichts verrutscht. `gap`: Leerzeile davor. */
  class Frage extends WidgetType {
    constructor(s, gap) { super(); this.s = s; this.gap = gap; }
    eq(o) { return o.s === this.s && o.gap === this.gap; }
    ignoreEvent() { return true; }
    toDOM() {
      const { s } = this;
      const accept = () => decideFrage(s, true);
      return h('div', { class: 'vlc-neu' + (this.gap ? ' gap' : '') },
        h('div', { class: 'vlc-q', title: s.grund }, h('span', { class: 'vlc-act' },
          h('button', { type: 'button', class: 'vlc-ok', title: 'Übernehmen', 'aria-label': `Frage übernehmen: ${s.frage}`, onclick: accept }, '✓'),
          h('button', { type: 'button', class: 'vlc-no', title: 'Verwerfen – wird nicht noch einmal vorgeschlagen', 'aria-label': `Frage verwerfen: ${s.frage}`, onclick: () => decideFrage(s, false) }, '×')),
          h('span', { class: 'cm-dot-wrap' }, h('span', { class: 'cm-dot' })), textField(s, 'titel', s.frage + '?', { accept }),
          s.wissen ? h('small', {}, 'Allgemeinwissen') : null),
        textField(s, 'text', answerText(s), { accept, multi: true, tag: 'div', enter: true }));
    }
  }

  class Beleg extends WidgetType {
    constructor(s) { super(); this.s = s; }
    eq(o) { return o.s === this.s; }
    ignoreEvent() { return true; }
    toDOM() {
      const { s } = this;
      const hold = (e) => e.preventDefault(); // Cursor bleibt, wo er ist
      return h('span', { class: 'vlc-beleg' }, ...s.quellen.map((q) => h('button', { type: 'button', class: 'vlc-page', onmousedown: hold,
        title: `${fileLabel(q.parts.at(-1))} · ${q.wort} ${q.seite}`, onclick: () => openSlideLink(HREF_RE.exec(pageLink(q))[1]) }, `(p.${q.seite})`)),
      h('button', { type: 'button', class: 'vlc-x', title: 'Diesen Beleg verwerfen', 'aria-label': 'Beleg verwerfen', onmousedown: hold, onclick: () => dropBeleg(s) }, '×'));
    }
  }

  function decorations(state) {
    const text = state.doc.toString();
    const out = [];
    if (phase() !== 'fertig') return Decoration.none;
    for (const { s, at } of belege(text)) out.push(Decoration.widget({ widget: new Beleg(s), side: 1 }).range(at));
    const neu = fragen();
    let first = text.trim() !== '' && !text.endsWith('\n'); // sonst ist die leere letzte Zeile schon der Abstand
    neu.forEach((s, i) => {
      const at = placeOf(text, s);
      out.push(Decoration.widget({ widget: new Frage(s, at == null && first), block: true, side: at == null ? 10 + i : i - 1000 }).range(at ?? text.length));
      if (at == null) first = false;
    });
    if (!active || scope) {
      const per = Map.groupBy ? Map.groupBy(open(), (x) => x.frage) : open().reduce((m, x) => m.set(x.frage, [...(m.get(x.frage) || []), x]), new Map());
      for (const [frage, list] of per) {
        const b = blocks(text).find((x) => x.title === titleNow(frage));
        if (!b) continue;
        const cur = scope === frage && list.find((x) => x.id === active);
        const on = cur ? kindOf(cur) : null;
        out.push(Decoration.line({ class: 'vlc-hier-line' }).range(b.at), Decoration.widget({ widget: new Hier(frage, list, on), side: -1 }).range(b.at));
      }
    }
    const s = active && open().find((x) => x.id === active);
    const title = s && titleNow(s.frage);
    const at = s && locate(text, s, title);
    if (at) {
      // hell bleiben die Frage und die Zeile(n) der Stelle, der Rest tritt zurück (CSS)
      const now = Decoration.line({ class: 'vlc-now' });
      out.push(now.range(state.doc.lineAt(Math.max(0, blocks(text).find((b) => b.title === title).from - 1)).from));
      for (let l = state.doc.lineAt(at.from); ; l = state.doc.line(l.number + 1)) {
        out.push(now.range(l.from));
        if (l.to >= at.to) break;
      }
      if (at.to > at.from) out.push(Decoration.mark({ class: 'vlc-minus' }).range(at.from, at.to));
      out.push(Decoration.widget({ widget: new Neu(s), block: s.art === 'ergaenzung', side: s.art === 'ergaenzung' ? 2 : 0 }).range(at.to));
    }
    return Decoration.set(out, true);
  }

  const field = StateField.define({
    create: decorations,
    update: (deco, tr) => (tr.docChanged || tr.effects.some((e) => e.is(bump)) ? decorations(tr.state) : deco),
    provide: (f) => EditorView.decorations.from(f),
  });

  (async () => {
    memo = { ...memo, ...(await read(memoName)) };
    poll();
  })();

  return {
    extension: field, bar, note, menu,
    /** Prüfmodus beenden (jemand schreibt im Text). */
    stop() { if (active) show(null); },
    attach(editor) { cm = editor; refresh(); },
    /** Nach dem Speichern: Angenommenes steht in den Notizen. */
    saved() {
      unsaved.clear();
      const moved = (req?.notizen || []).map((n) => [n.frage, titleNow(n.frage)]).filter(([a, b]) => a !== b && memo.titel?.[a] !== b);
      if (moved.length) { memo.titel = { ...memo.titel, ...Object.fromEntries(moved) }; saveMemo(); } // umbenannte Fragen wiederfinden
    },
    /** Änderungen verworfen: seit dem Speichern Angenommenes ist wieder offen. */
    discarded() {
      if (!unsaved.size) return;
      for (const id of unsaved) {
        delete memo.entschieden[id];
        const s = res?.vorschlaege?.find((x) => x.id === id);
        if (s?.art === 'titel') delete memo.titel?.[s.frage];
      }
      saveMemo();
    },
    /** Wartet, bis die letzte Entscheidung geschrieben ist. */
    settled: () => writing,
    destroy() { closed = true; barWatch.disconnect(); clearTimeout(timer); document.removeEventListener('keydown', onKey, true); active = null; paintFoot(); document.body.classList.remove('vlc-fragen'); cm = null; },
  };
}
