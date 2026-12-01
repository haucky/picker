// Smart Typography wie das Obsidian-Plugin „Smart Typography“ (mgmeyers): ersetzt beim Tippen
//   ->  →   <-  ←   >=  ≥   <=  ≤   /=  ≠   ...  …   --  –   –-  —   —-  ---
// und setzt Anführungszeichen („…“ deutsch; ' zwischen Buchstaben wird zum Apostroph ’).
// Ein Backspace direkt danach macht die Ersetzung rückgängig. Nichts passiert in Code, Frontmatter, HTML,
// URLs, [[Links]] und #Tags. Nur getippte Zeichen zählen, Einfügen bleibt unverändert.
import {
  EditorView, StateField, StateEffect, Prec, keymap, syntaxTree, ViewPlugin, Decoration, RangeSetBuilder,
} from '../vendor/codemirror.js';

const KEY = 'typography-off';
export const typographyOn = () => { try { return localStorage.getItem(KEY) !== '1'; } catch { return true; } };
export const setTypographyOn = (on) => { try { if (on) localStorage.removeItem(KEY); else localStorage.setItem(KEY, '1'); } catch { /* egal */ } };

/** [Text vor dem Cursor inkl. getipptem Zeichen endet auf …, Ersatz] – längere zuerst. */
const RULES = [
  ['...', '…'],
  ['->', '→'], ['<-', '←'],
  ['>=', '≥'], ['<=', '≤'], ['/=', '≠'],
  ['—-', '---'], ['–-', '—'], ['--', '–'],
];

const SKIP = new Set(['InlineCode', 'FencedCode', 'CodeBlock', 'CodeText', 'CodeMark', 'Comment', 'HTMLBlock', 'HTMLTag',
  'URL', 'Autolink', 'LinkLabel', 'ProcessingInstructionBlock']);

/** Darf an Position `pos` (vor dem getippten Zeichen) ersetzt werden? */
function prose(state, pos) {
  // Frontmatter am Anfang
  const head = state.doc.sliceString(0, Math.min(state.doc.length, 20000));
  const fm = /^---[ \t]*\n(?:[\s\S]*?\n)?---[ \t]*(?:\n|$)/.exec(head);
  if (fm ? pos < fm[0].length : /^---[ \t]*\n/.test(head) && !/\n---[ \t]*(\n|$)/.test(head.slice(0, pos))) return false;
  for (let n = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) if (SKIP.has(n.name)) return false;
  const line = state.doc.lineAt(pos);
  const before = state.doc.sliceString(line.from, pos);
  if (/\[\[[^\]]*$/.test(before)) return false;         // in [[Link]]
  if (/(^|\s)#[^\s#]*$/.test(before)) return false;      // in #Tag
  if ((before.match(/`/g) || []).length % 2) return false; // offenes Inline-Code (noch nicht geparst)
  if (/^\s*```/.test(line.text)) return false;
  return true;
}

/** Gemerkte letzte Ersetzung { from, to, original } – Backspace direkt danach stellt das Getippte wieder her. */
const remember = StateEffect.define();
const lastReplace = StateField.define({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(remember)) return e.value;
    return tr.docChanged || tr.selection ? null : value;
  },
});

function handleInput(view, from, to, text) {
  if (from !== to || text.length !== 1) return false;
  const { state } = view;
  if (state.selection.ranges.length > 1 || !prose(state, from)) return false;
  const line = state.doc.lineAt(from);
  const before = state.doc.sliceString(Math.max(line.from, from - 3), from);
  const typed = before + text;

  let rule = RULES.find(([pat]) => typed.endsWith(pat));
  if (rule && rule[0] === '--') {
    const lineBefore = state.doc.sliceString(line.from, from);
    // Trennlinie/Frontmatter (--- am Zeilenanfang), Tabellen (|---|), HTML-Kommentar (<!--) bleiben
    if (/^\s*-+$/.test(lineBefore) || line.text.includes('|') || lineBefore.endsWith('<!-')) rule = null;
  }

  let insert;
  let start;
  if (rule) {
    insert = rule[1];
    start = from - (rule[0].length - 1);
  } else if (text === '"') {
    const prev = state.doc.sliceString(from - 1, from);
    insert = !prev || /[\s([{<'"‘“„‚—–-]/.test(prev) || from === line.from ? '„' : '“';
    start = from;
  } else if (text === "'") {
    const prev = state.doc.sliceString(from - 1, from);
    if (!/[\p{L}\p{N}]/u.test(prev)) return false; // nur Apostroph (geht’s, Peter’s)
    insert = '’';
    start = from;
  } else {
    return false;
  }
  const original = state.doc.sliceString(start, from) + text;
  view.dispatch({
    changes: { from: start, to: from, insert },
    selection: { anchor: start + insert.length },
    effects: remember.of({ from: start, to: start + insert.length, original }),
    userEvent: 'input.type',
  });
  return true;
}

function undoReplace(view) {
  const last = view.state.field(lastReplace, false);
  const sel = view.state.selection.main;
  if (!last || !sel.empty || sel.head !== last.to) return false;
  view.dispatch({
    changes: { from: last.from, to: last.to, insert: last.original },
    selection: { anchor: last.from + last.original.length },
    userEvent: 'delete.backward',
  });
  return true;
}

/**
 * Pfeile etwas größer und mittig zur Schrift (die Pfeile der Systemschriften sind klein und sitzen tief) – nur Anzeige,
 * auch wenn Smart Typography aus ist oder die Pfeile aus Obsidian kommen.
 */
const arrowMark = Decoration.mark({ class: 'sym-arrow' });
const ARROW_RE = /[←→↔⇒⇔]/g;
const arrows = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = this.build(view); }
  update(u) { if (u.docChanged || u.viewportChanged) this.decorations = this.build(u.view); }
  build(view) {
    const b = new RangeSetBuilder();
    for (const { from, to } of view.visibleRanges) {
      const text = view.state.doc.sliceString(from, to);
      ARROW_RE.lastIndex = 0;
      for (let m; (m = ARROW_RE.exec(text)); ) b.add(from + m.index, from + m.index + 1, arrowMark);
    }
    return b.finish();
  }
}, { decorations: (v) => v.decorations });

/** CodeMirror-Erweiterung: Pfeil-Darstellung immer, Ersetzen beim Tippen nur, wenn in Settings an. */
export function smartTypography() {
  if (!typographyOn()) return [arrows];
  return [
    arrows,
    lastReplace,
    EditorView.inputHandler.of(handleInput),
    Prec.highest(keymap.of([{ key: 'Backspace', run: undoReplace }])),
  ];
}
