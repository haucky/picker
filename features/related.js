// Verwandte Fragen und Backlinks anzeigen (VL-Editor: Menü am „↔ N“ hinter einer gespeicherten Frage; Review: unter der
// Rückseite). Gefunden werden sie über die gespeicherten Embeddings (similar.js: relatedTo) – ohne Server.
import { h } from './dom.js';
import { judgedSame } from './similar.js';
import { contextOf } from './studydoc.js';
import { affectedNotes } from './rename.js';
import { cardBody } from './srs.js';

/**
 * Zeilen für verwandte Fragen `list` ([{ path, score }]) zu der Frage `title`: Titel, Primary Tag · Datum, Ähnlichkeit und ggf.
 * „dieselbe Frage“ (wenn das Sprachmodell das Paar schon so bewertet hat). Antippen ruft onPick(note) auf.
 */
export function relatedRows(core, title, list, onPick) {
  return list.map(({ path, score }) => {
    const n = core.get(path);
    if (!n) return null;
    const same = judgedSame(title, n.title) === true;
    return h('button', { type: 'button', class: 'rel-item', onclick: () => onPick(n) },
      h('span', { class: 'rel-title' }, n.title + '?'),
      h('span', { class: 'rel-meta' }, contextOf(n) + ' · ' + score.toFixed(2).replace('.', ',') + (same ? ' · dieselbe Frage' : '')));
  }).filter(Boolean);
}

/** Notizen, die auf `note` verlinken: [{ note, line }] mit der ersten Zeile, in der der Link steht. */
export function backlinks(core, note) {
  const probe = note.title + '\u0000'; // „Umbenennen“ auf einen unmöglichen Titel: was sich ändern würde, verlinkt hierher
  const hits = (text) => affectedNotes({ list: () => [{ path: '', text }] }, note.path, note.title, probe).length > 0;
  return affectedNotes(core, note.path, note.title, probe).map((n) => {
    const line = cardBody(n.text).split('\n').find(hits) || '';
    return { note: n, line: linkText(line) };
  }).sort((a, b) => a.note.title.localeCompare(b.note.title, 'de'));
}

/** Zeile ohne Markdown-Zeichen, Links als ihr Text. */
const linkText = (line) => line.replace(/!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, t, alias) => alias || t.split('/').at(-1).split('#')[0])
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^\s*(?:[-*+]|\d+[.)]|#+|>)\s+/, '').replace(/\*\*|==|`/g, '').trim();

export function backlinkRows(list, isQuestion, onPick) {
  return list.map(({ note: n, line }) => h('button', { type: 'button', class: 'rel-item', onclick: () => onPick(n) },
    h('span', { class: 'rel-title' }, n.title + (isQuestion(n) ? '?' : '')),
    line && line !== n.title ? h('span', { class: 'rel-line' }, line) : null,
    h('span', { class: 'rel-meta' }, contextOf(n))));
}
