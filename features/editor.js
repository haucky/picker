// Gemeinsamer Markdown-Editor (CodeMirror 6) mit Live-Vorschau wie in Obsidian: Markdown wird gerendert,
// nur wo der Cursor steht, ist der Quelltext zu sehen (Inline-Formatierung pro Element, Überschriften,
// Listen und Zitate pro Zeile). Ohne Fokus ist alles gerendert. ```mermaid-Blöcke erscheinen als Diagramm
// (mermaid.js), solange der Cursor nicht darin steht. Links auf Folien klappen nie auf (ihre Adressen sind sehr lang):
// ein Baustein, den der Cursor überspringt; kopiert wird trotzdem das ganze Markdown.
import {
  EditorState, EditorView, ViewPlugin, Decoration, WidgetType, keymap, placeholder as cmPlaceholder, Prec,
  StateField, StateEffect, showTooltip, EditorSelection,
  history, defaultKeymap, historyKeymap, indentMore, indentLess,
  Language, defineLanguageFacet, LanguageSupport, syntaxTree, markdownParser, GFM,
  autocompletion, acceptCompletion,
} from '../vendor/codemirror.js';
import { parseSize, splitAlt, sizeImage } from './image.js';
import { sentenceAround } from './aicorrect.js';
import { HIGHLIGHT_COLORS, HIGHLIGHT_EMOJI_RE, splitHighlight } from './highlight.js';
import { isMermaidFence, mermaidElement } from './mermaid.js';
import { smartTypography } from './typography.js';
import { h, popMenu, closeMenu, FINDER_KEY, openSlideLink, isSlideLink } from './dom.js';

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;
const WIKI_RE = /(!?)\[\[([^\]\n]+?)\]\]/g;
const TAG_RE = /(^|[\s(,])(#[\p{L}\p{N}_\-/]*[\p{L}_\-][\p{L}\p{N}_\-/]*)/gu;
const HIGHLIGHT_RE = /==(?=\S)([^=\n]*?\S)==/g; // ==markiert==, farbig ==🔴rot== (Obsidian, siehe highlight.js)
const INLINE_HIDE = { Emphasis: 'cm-em', StrongEmphasis: 'cm-strong', Strikethrough: 'cm-strike', InlineCode: 'cm-icode' };
const INLINE_MARKS = new Set(['EmphasisMark', 'CodeMark', 'StrikethroughMark']);
const CODE_NODES = new Set(['InlineCode', 'FencedCode', 'CodeBlock', 'CodeText']);

const markdownLang = new LanguageSupport(new Language(defineLanguageFacet(), markdownParser.configure([GFM]), [], 'markdown'));

/* ---------- Widgets ---------- */

// Aufzählungszeichen je Verschachtelungstiefe (wie in Obsidian/Browsern): •, ◦, ▪, dann wieder von vorn.
const BULLETS = ['•', '◦', '▪'];

/** Wie tief eine Liste verschachtelt ist (0 = oberste Ebene); zählt umgebende Listen beider Arten. */
function listDepth(node) {
  let depth = -1;
  for (let n = node; n; n = n.parent) if (n.name === 'BulletList' || n.name === 'OrderedList') depth++;
  return Math.max(depth, 0);
}

class BulletWidget extends WidgetType {
  constructor(depth) { super(); this.depth = depth; }
  eq(o) { return o.depth === this.depth; }
  toDOM() {
    const s = document.createElement('span');
    s.className = 'cm-bullet cm-bullet-' + (this.depth % BULLETS.length);
    s.textContent = BULLETS[this.depth % BULLETS.length];
    return s;
  }
}

class CheckboxWidget extends WidgetType {
  constructor(checked, pos) { super(); this.checked = checked; this.pos = pos; }
  eq(o) { return o.checked === this.checked && o.pos === this.pos; }
  toDOM(view) {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'cm-task';
    box.checked = this.checked;
    box.addEventListener('mousedown', (e) => e.preventDefault());
    box.addEventListener('click', (e) => {
      e.preventDefault();
      view.dispatch({ changes: { from: this.pos + 1, to: this.pos + 2, insert: this.checked ? ' ' : 'x' } });
    });
    return box;
  }
  ignoreEvent() { return true; }
}

/** Listen-Marker wie im Obsidian-Theme „Minimal“: - [*] Merke, - [!] wichtig, - [e] Beispiel. */
export const LIST_MARKERS = {
  '*': { icon: '★', cls: 'star', title: 'Merke' },
  '!': { icon: '⚠\uFE0E', cls: 'warn', title: 'Wichtig' },
  e: { icon: '✎\uFE0E', cls: 'example', title: 'Beispiel' },
};

class MarkerWidget extends WidgetType {
  constructor(kind) { super(); this.kind = kind; }
  eq(o) { return o.kind === this.kind; }
  toDOM() {
    const m = LIST_MARKERS[this.kind];
    const s = document.createElement('span');
    s.className = 'list-marker ' + m.cls;
    s.title = m.title;
    s.textContent = m.icon;
    return s;
  }
}

class LinkWidget extends WidgetType {
  constructor(text, target, open) { super(); this.text = text; this.target = target; this.open = open; }
  eq(o) { return o.text === this.text && o.target === this.target; }
  toDOM() {
    const a = document.createElement('span');
    a.className = 'cm-wikilink';
    a.textContent = this.text;
    a.addEventListener('mousedown', (e) => e.preventDefault());
    a.addEventListener('click', (e) => { e.preventDefault(); this.open?.(this.target); });
    return a;
  }
  ignoreEvent() { return true; }
}

const LINK_RE = /^\[([^\]]*)\]\(\s*<?([^)\s>]*)/;
/** Gehört `src` ([Text](URL)) zu einer Folie? */
const isSlideSource = (src) => { const m = LINK_RE.exec(src); return !!m && isSlideLink(m[2]); };

/** Gerenderter [Text](URL): nur der Text, wie ein Link; antippen öffnet (bearbeiten: Cursor per Pfeiltasten hinein, Folien: openLinkBox). */
class WebLinkWidget extends WidgetType {
  constructor(text, href, open) { super(); this.text = text; this.href = href; this.open = open; }
  eq(o) { return o.text === this.text && o.href === this.href; }
  toDOM() {
    const a = document.createElement('span');
    a.className = 'cm-link';
    a.textContent = this.text;
    a.title = this.href;
    a.addEventListener('mousedown', (e) => e.preventDefault());
    a.addEventListener('click', (e) => { e.preventDefault(); openHref(this.href, this.open); });
    return a;
  }
  ignoreEvent(e) { return !(e.type === 'contextmenu' && isSlideLink(this.href)); } // Rechtsklick: Linktext ändern
}

/** Farbknopf in einer Markierung (Cursor im Bereich): öffnet die Farbauswahl. */
class SwatchWidget extends WidgetType {
  constructor(color) { super(); this.color = color; }
  eq(o) { return o.color === this.color; }
  toDOM(view) {
    const b = document.createElement('span');
    b.className = 'cm-hl-swatch' + (this.color ? ' cm-hl-' + this.color : '');
    b.title = 'Farbe der Markierung ändern';
    b.setAttribute('role', 'button');
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', (e) => { e.preventDefault(); openHighlightPalette(view, view.posAtDOM(b), b.getBoundingClientRect()); });
    return b;
  }
  ignoreEvent() { return true; }
}

let paletteEl = null;
function closePalette() {
  if (!paletteEl) return;
  document.removeEventListener('pointerdown', paletteEl._outside, true);
  document.removeEventListener('keydown', paletteEl._key, true);
  paletteEl.remove();
  paletteEl = null;
}

/**
 * Farbauswahl für die Markierung, deren Inhalt bei `pos` beginnt (direkt hinter dem ersten ==): eine der sechs Farben
 * (Emoji wird gesetzt bzw. ersetzt) oder „Markierung entfernen“.
 */
function openHighlightPalette(view, pos, rect) {
  closePalette();
  const box = document.createElement('div');
  box.className = 'cm-hl-palette';
  const apply = (emoji) => {
    closePalette();
    const doc = view.state.doc;
    const old = HIGHLIGHT_EMOJI_RE.exec(doc.sliceString(pos, Math.min(doc.length, pos + 4)))?.[1] || '';
    if (emoji != null) {
      view.dispatch({ changes: { from: pos, to: pos + old.length, insert: emoji }, userEvent: 'input' });
    } else { // entfernen: öffnende ==, Emoji und schließende ==
      const line = doc.lineAt(pos);
      const end = line.text.indexOf('==', pos - line.from + old.length);
      if (end < 0) return;
      const close = line.from + end;
      view.dispatch({ changes: [{ from: pos - 2, to: pos + old.length }, { from: close, to: close + 2 }], userEvent: 'delete' });
    }
    view.focus();
  };
  for (const [emoji, name, label] of HIGHLIGHT_COLORS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cm-hl-choice cm-hl-' + name;
    b.title = label;
    b.setAttribute('aria-label', label);
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => apply(emoji));
    box.append(b);
  }
  const rm = document.createElement('button');
  rm.type = 'button';
  rm.className = 'cm-hl-remove';
  rm.textContent = '✕';
  rm.title = 'Markierung entfernen';
  rm.addEventListener('mousedown', (e) => e.preventDefault());
  rm.addEventListener('click', () => apply(null));
  box.append(rm);
  document.body.append(box);
  box.style.left = Math.max(8, Math.min(rect.left - 8, window.innerWidth - box.offsetWidth - 8)) + 'px';
  box.style.top = Math.min(rect.bottom + 6, window.innerHeight - box.offsetHeight - 8) + 'px';
  box._outside = (e) => { if (!box.contains(e.target)) closePalette(); };
  box._key = (e) => { if (e.key === 'Escape') { e.preventDefault(); closePalette(); view.focus(); } };
  document.addEventListener('pointerdown', box._outside, true);
  document.addEventListener('keydown', box._key, true);
  paletteEl = box;
}

class ImageWidget extends WidgetType {
  constructor(link, resolve, size) { super(); this.link = link; this.resolve = resolve; this.size = size; }
  eq(o) { return o.link === this.link && JSON.stringify(o.size) === JSON.stringify(this.size); }
  toDOM() {
    // Hülle als Wurzel: Austausch darin (Bild fehlt) sieht CodeMirror nicht als Eingabe – sonst würde es den
    // Platzhaltertext „🖼 …“ als getippten Text ins Dokument übernehmen und ![[…]] überschreiben.
    const wrap = document.createElement('span');
    wrap.className = 'cm-img-wrap';
    const img = sizeImage(document.createElement('img'), this.size);
    img.classList.add('cm-img');
    img.alt = this.link;
    wrap.append(img);
    if (this.resolve) {
      this.resolve(this.link).then((url) => { if (url) img.src = url; else img.replaceWith(missing(this.link)); })
        .catch(() => img.replaceWith(missing(this.link)));
    }
    return wrap;
  }
}
function missing(link) {
  const s = document.createElement('span');
  s.className = 'cm-img-missing';
  s.textContent = `🖼 ${link}`;
  return s;
}

class HrWidget extends WidgetType {
  eq() { return true; }
  toDOM() { const hr = document.createElement('span'); hr.className = 'cm-hr'; return hr; }
}

/* ---------- Live-Vorschau ---------- */

/** Ziel eines Markdown-Links öffnen: Web-Adressen (mit Schema oder www.) im neuen Tab, sonst als Notiz (openLink). */
function openHref(href, openLink) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || /^www\./i.test(href)) {
    window.open(/^www\./i.test(href) ? 'https://' + href : href, '_blank', 'noopener');
  } else if (href && !openSlideLink(href)) {
    try { openLink?.(decodeURI(href)); } catch { openLink?.(href); }
  }
}

function livePreview({ openLink, resolveImage }) {
  return ViewPlugin.fromClass(class {
    constructor(view) { this.decorations = this.build(view); }
    update(u) {
      if (u.docChanged || u.viewportChanged || u.selectionSet || u.focusChanged) this.decorations = this.build(u.view);
    }
    build(view) {
      const { state } = view;
      const focused = view.hasFocus;
      const sel = state.selection.ranges;
      const touches = (from, to) => focused && sel.some((r) => r.from <= to && r.to >= from);
      const lineActive = (pos) => {
        const l = state.doc.lineAt(pos);
        return touches(l.from, l.to);
      };
      const out = [];
      const slides = []; // Folien-Links: für den Cursor ein Zeichen
      const hide = (from, to) => { if (to > from) out.push(Decoration.replace({}).range(from, to)); };
      const tree = syntaxTree(state);
      const code = [];
      // YAML-Frontmatter am Anfang nicht als Markdown rendern (sonst Trennlinie/Überschrift)
      const fm = /^---[ \t]*\n(?:[\s\S]*?\n)?---[ \t]*(?:\n|$)/.exec(state.doc.sliceString(0, Math.min(state.doc.length, 20000)));
      const fmEnd = fm ? fm[0].replace(/\n$/, '').length : 0;
      if (fmEnd) {
        for (let l = state.doc.line(1); ; l = state.doc.line(l.number + 1)) {
          out.push(Decoration.line({ class: 'cm-frontmatter' }).range(l.from));
          if (l.to >= fmEnd || l.number >= state.doc.lines) break;
        }
        code.push([0, fmEnd]);
      }

      for (const { from, to } of view.visibleRanges) {
        tree.iterate({
          from, to,
          enter: (node) => {
            if (node.from < fmEnd) return node.to > fmEnd;
            const name = node.name;
            if (CODE_NODES.has(name)) code.push([node.from, node.to]);
            const heading = /^ATXHeading(\d)$/.exec(name);
            if (heading) {
              out.push(Decoration.line({ class: `cm-h cm-h${heading[1]}` }).range(state.doc.lineAt(node.from).from));
              return;
            }
            if (name === 'HeaderMark') {
              if (!lineActive(node.from)) {
                const next = state.doc.sliceString(node.to, node.to + 1);
                hide(node.from, node.to + (next === ' ' ? 1 : 0));
              }
              return;
            }
            if (INLINE_HIDE[name]) {
              out.push(Decoration.mark({ class: INLINE_HIDE[name] }).range(node.from, node.to));
              if (!touches(node.from, node.to)) {
                const c = node.node.cursor();
                if (c.firstChild()) {
                  do { if (INLINE_MARKS.has(c.name)) hide(c.from, c.to); } while (c.nextSibling());
                }
              }
              return name !== 'InlineCode';
            }
            if (name === 'Link') {
              const slide = isSlideSource(state.doc.sliceString(node.from, node.to));
              if (!slide && touches(node.from, node.to)) return false;
              // - [*] / - [!] / - [e]: Listen-Marker, kein Link (der Parser liest [*] als Link ohne Ziel)
              if (/^\[[*!e]\]$/.test(state.doc.sliceString(node.from, node.to)) &&
                state.doc.sliceString(state.doc.lineAt(node.from).from, node.from).match(/^\s*[-*+]\s$/)) return false;
              const c = node.node.cursor();
              let textEnd = null;
              let href = '';
              if (c.firstChild()) {
                do {
                  if (c.name === 'LinkMark') { if (textEnd == null && state.doc.sliceString(c.from, c.to) === ']') textEnd = c.from; }
                  if (c.name === 'URL') href = state.doc.sliceString(c.from, c.to).replace(/^<|>$/g, '');
                } while (c.nextSibling());
              }
              if (textEnd == null) return false;
              if (href) {
                // nur der Linktext, hervorgehoben; antippen öffnet – die URL erscheint erst mit dem Cursor im Link
                const shown = state.doc.sliceString(node.from + 1, textEnd) || href;
                const deco = Decoration.replace({ widget: new WebLinkWidget(shown, href, openLink) }).range(node.from, node.to);
                out.push(deco);
                if (slide) slides.push(deco);
                code.push([node.from, node.to]); // darin keine ==Markierung== (der Link ist schon ersetzt)
                return false;
              }
              hide(node.from, node.from + 1);
              out.push(Decoration.mark({ class: 'cm-link' }).range(node.from + 1, textEnd));
              hide(textEnd, node.to);
              return false;
            }
            if (name === 'Image') {
              if (touches(node.from, node.to)) return false;
              const m = /^!\[([^\]]*)\]\(\s*<?([^)\s>]+)/.exec(state.doc.sliceString(node.from, node.to));
              if (m) out.push(Decoration.replace({ widget: new ImageWidget(decodeURI(m[2]), resolveImage, splitAlt(m[1]).size) }).range(node.from, node.to));
              return false;
            }
            if (name === 'ListMark') {
              const mark = state.doc.sliceString(node.from, node.to);
              const task = state.doc.sliceString(node.to, node.to + 5);
              const marker = /^ \[([*!e])\]/.exec(task);
              if (marker) {
                if (!lineActive(node.from)) {
                  hide(node.from, node.to + 1);
                  out.push(Decoration.replace({ widget: new MarkerWidget(marker[1]) }).range(node.to + 1, node.to + 4));
                } else {
                  out.push(Decoration.mark({ class: 'cm-listmark' }).range(node.from, node.to));
                }
              } else if (/^ \[[ xX]\]/.test(task)) {
                if (!lineActive(node.from)) {
                  hide(node.from, node.to + 1);
                  out.push(Decoration.replace({ widget: new CheckboxWidget(task[2] !== ' ', node.to + 1) }).range(node.to + 1, node.to + 4));
                }
              } else if (/^[-*+]$/.test(mark) && !lineActive(node.from)) {
                out.push(Decoration.replace({ widget: new BulletWidget(listDepth(node.node)) }).range(node.from, node.to));
              } else {
                out.push(Decoration.mark({ class: 'cm-listmark' }).range(node.from, node.to));
              }
              return;
            }
            if (name === 'Blockquote') {
              for (let l = state.doc.lineAt(node.from); ; l = state.doc.line(l.number + 1)) {
                out.push(Decoration.line({ class: 'cm-quote' }).range(l.from));
                if (l.to >= node.to || l.number >= state.doc.lines) break;
              }
              return;
            }
            if (name === 'QuoteMark') {
              if (!lineActive(node.from)) {
                const next = state.doc.sliceString(node.to, node.to + 1);
                hide(node.from, node.to + (next === ' ' ? 1 : 0));
              }
              return;
            }
            if (name === 'FencedCode') {
              for (let l = state.doc.lineAt(node.from); ; l = state.doc.line(l.number + 1)) {
                const fence = l.from === node.from || l.to >= node.to;
                out.push(Decoration.line({ class: fence ? 'cm-codeblock cm-fence' : 'cm-codeblock' }).range(l.from));
                if (l.to >= node.to || l.number >= state.doc.lines) break;
              }
              return false;
            }
            if (name === 'HorizontalRule') {
              if (!lineActive(node.from)) out.push(Decoration.replace({ widget: new HrWidget() }).range(node.from, node.to));
              return false;
            }
          },
        });

        // [[Wikilinks]], ![[Bilder]] und #Tags (nicht in Code)
        const inCode = (pos) => code.some(([a, b]) => pos >= a && pos < b);
        const text = state.doc.sliceString(from, to);
        for (const m of text.matchAll(WIKI_RE)) {
          const a = from + m.index;
          const b = a + m[0].length;
          if (inCode(a)) continue;
          const [target, alias] = m[2].split('|');
          if (touches(a, b)) { out.push(Decoration.mark({ class: 'cm-wikilink-src' }).range(a, b)); continue; }
          if (m[1] && IMAGE_EXT.test(target.trim())) {
            out.push(Decoration.replace({ widget: new ImageWidget(target.trim(), resolveImage, parseSize(alias)) }).range(a, b));
          } else {
            const shown = (alias || target).trim();
            out.push(Decoration.replace({ widget: new LinkWidget(shown, target.split('#')[0].trim(), openLink) }).range(a, b));
          }
        }
        // ==markiert== / ==🔴farbig==: == und Farb-Emoji nur sichtbar, wenn der Cursor im Bereich steht – dann
        // auch ein Farbknopf zum Umstellen (wie in Obsidian)
        for (const m of text.matchAll(HIGHLIGHT_RE)) {
          const a = from + m.index;
          const b = a + m[0].length;
          if (inCode(a) || inCode(b - 1)) continue;
          const { color, emoji, text: inner } = splitHighlight(m[1]);
          const cls = 'cm-highlight' + (color ? ' cm-hl-' + color : '');
          if (touches(a, b) || !inner.trim()) {
            out.push(Decoration.mark({ class: cls }).range(a, b));
            out.push(Decoration.widget({ widget: new SwatchWidget(color), side: 1 }).range(a + 2));
          } else {
            hide(a, a + 2 + emoji.length);
            out.push(Decoration.mark({ class: cls }).range(a + 2 + emoji.length, b - 2));
            hide(b - 2, b);
          }
        }
        for (const m of text.matchAll(TAG_RE)) {
          const a = from + m.index + m[1].length;
          if (!inCode(a)) out.push(Decoration.mark({ class: 'cm-tag' }).range(a, a + m[2].length));
        }
      }
      this.atomic = Decoration.set(slides, true);
      return Decoration.set(out, true);
    }
  }, { decorations: (v) => v.decorations, provide: (p) => EditorView.atomicRanges.of((view) => view.plugin(p)?.atomic || Decoration.none) });
}

/* ---------- Mermaid-Diagramme ---------- */

/**
 * Gerendertes Diagramm an Stelle eines ```mermaid-Blocks, so groß wie ein Bild; antippen zeigt es groß (wie Bilder).
 * Der Knopf „‹›“ (oder Antippen eines fehlerhaften Diagramms) setzt den Cursor hinein und zeigt den Code.
 */
class MermaidWidget extends WidgetType {
  constructor(code) { super(); this.code = code; }
  eq(o) { return o.code === this.code; }
  get estimatedHeight() { return 200; }
  toDOM(view) {
    const wrap = document.createElement('div');
    wrap.className = 'cm-mermaid';
    const diagram = mermaidElement(this.code);
    const edit = () => {
      const pos = view.posAtDOM(wrap);
      view.dispatch({ selection: { anchor: view.state.doc.lineAt(pos).to } });
      view.focus();
    };
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cm-mermaid-edit';
    btn.title = 'Code bearbeiten';
    btn.setAttribute('aria-label', 'Code bearbeiten');
    btn.textContent = '‹›';
    btn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); edit(); });
    wrap.append(diagram, btn);
    wrap.addEventListener('mousedown', (e) => e.preventDefault()); // Fokus/Cursor nicht verschieben
    wrap.addEventListener('click', () => { if (!diagram.classList.contains('ok')) edit(); });
    return wrap;
  }
  ignoreEvent() { return true; }
}

/**
 * ```mermaid-Blöcke als Diagramm zeigen, außer der Cursor steht darin (dann der Code, wie in Obsidian). Blöcke über
 * mehrere Zeilen ersetzen geht in CodeMirror nur aus einem StateField, nicht aus der Live-Vorschau (ViewPlugin).
 */
const FENCE_CLOSE_RE = /^\s*(`{3,}|~{3,})\s*$/;
function mermaidDecorations(state) {
  const out = [];
  const sel = state.selection.ranges;
  const doc = state.doc;
  for (let n = 1; n <= doc.lines; n++) {
    const first = doc.line(n);
    if (!isMermaidFence(first.text)) continue;
    const open = /^\s*(`{3,}|~{3,})/.exec(first.text)[1];
    let m = n + 1;
    while (m <= doc.lines) {
      const c = FENCE_CLOSE_RE.exec(doc.line(m).text);
      if (c && c[1][0] === open[0] && c[1].length >= open.length) break;
      m++;
    }
    if (m > doc.lines) break; // nicht geschlossen: Code zeigen
    const last = doc.line(m);
    n = m;
    if (sel.some((r) => r.from <= last.to && r.to >= first.from)) continue;
    const code = m > first.number + 1 ? doc.sliceString(doc.line(first.number + 1).from, doc.line(m - 1).to) : '';
    out.push(Decoration.replace({ widget: new MermaidWidget(code), block: true }).range(first.from, last.to));
  }
  return Decoration.set(out);
}
const mermaidBlocks = StateField.define({
  create: mermaidDecorations,
  update: (deco, tr) => (tr.docChanged || tr.selection ? mermaidDecorations(tr.state) : deco),
  provide: (f) => EditorView.decorations.from(f),
});

/* ---------- Zusätzliche Markierungen (z. B. Study: Fragen, Todos, Fehler) ---------- */

/**
 * Punkt am Zeilenanfang (z. B. Review-Status einer Frage): Klick ruft onClick(Zeilenindex) auf; Rechtsklick bzw.
 * langes Drücken (Touch) onMenu(Zeilenindex, Rechteck des Punkts), falls angegeben.
 */
class DotWidget extends WidgetType {
  constructor(cls, title, onClick, onMenu) { super(); this.cls = cls; this.title = title; this.onClick = onClick; this.onMenu = onMenu; }
  eq(o) { return o.cls === this.cls && o.title === this.title && o.onClick === this.onClick && o.onMenu === this.onMenu; }
  toDOM(view) {
    const wrap = document.createElement('span');
    wrap.className = 'cm-dot-wrap';
    const b = document.createElement('span');
    b.className = 'cm-dot ' + this.cls;
    b.title = this.title;
    b.setAttribute('role', 'button');
    const line = () => view.state.doc.lineAt(view.posAtDOM(wrap)).number - 1;
    let menuAt = 0;
    let timer = 0;
    const menu = () => { // contextmenu und Touch-Timer können beide auslösen: nur einmal öffnen
      clearTimeout(timer);
      if (Date.now() - menuAt < 700) return;
      menuAt = Date.now();
      this.onMenu(line(), b.getBoundingClientRect());
    };
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', (e) => {
      e.preventDefault();
      if (Date.now() - menuAt < 700) return; // Klick direkt nach langem Drücken
      this.onClick(line());
    });
    if (this.onMenu) {
      b.addEventListener('contextmenu', (e) => { e.preventDefault(); menu(); });
      // Touch: eigener Timer, falls der Browser kein contextmenu meldet
      b.addEventListener('touchstart', () => { clearTimeout(timer); timer = setTimeout(menu, 500); }, { passive: true });
      for (const ev of ['touchend', 'touchmove', 'touchcancel']) b.addEventListener(ev, () => clearTimeout(timer), { passive: true });
    }
    wrap.append(b);
    return wrap;
  }
  ignoreEvent() { return true; }
}

/** Kleines Badge im Text (z. B. „!“ hinter einer Frage, die es schon gibt): Klick ruft onClick(Zeilenindex, Rechteck) auf. */
class BadgeWidget extends WidgetType {
  constructor(text, cls, title, onClick) { super(); this.text = text; this.cls = cls; this.title = title; this.onClick = onClick; }
  eq(o) { return o.text === this.text && o.cls === this.cls && o.title === this.title && o.onClick === this.onClick; }
  toDOM(view) {
    const b = document.createElement('span');
    b.className = 'cm-badge ' + this.cls;
    b.textContent = this.text;
    b.title = this.title;
    b.setAttribute('role', 'button');
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', (e) => {
      e.preventDefault();
      this.onClick(view.state.doc.lineAt(view.posAtDOM(b)).number - 1, b.getBoundingClientRect());
    });
    return b;
  }
  ignoreEvent() { return true; }
}

const refreshMarks = StateEffect.define();

/* ---------- Zeile kurz aufleuchten lassen (z. B. nach einem Sprung zu einer Frage) ---------- */

const setFlash = StateEffect.define();
const flashMarks = { line: Decoration.line({ class: 'cm-flash' }), text: Decoration.line({ class: 'cm-flash-text' }) };
const flashField = StateField.define({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) if (e.is(setFlash)) deco = e.value == null ? Decoration.none : Decoration.set([flashMarks[e.value.kind].range(e.value.pos)]);
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/**
 * `decorate(text)` → [{ line (0-basiert), class } | { line, from, to, class } | { line, dot: { class, title, onClick, onMenu } }
 * | { line, badge: { at (Spalte), text, class, title, onClick } }] (from/to = Spalten). Wird bei jeder Änderung (und bei refresh()) für das ganze Dokument neu berechnet (für
 * Dokumente in Notizgröße unkritisch).
 */
function extraMarks(decorate) {
  return ViewPlugin.fromClass(class {
    constructor(view) { this.decorations = this.build(view); }
    update(u) {
      if (u.docChanged || u.transactions.some((t) => t.effects.some((e) => e.is(refreshMarks)))) this.decorations = this.build(u.view);
    }
    build(view) {
      const doc = view.state.doc;
      const out = [];
      for (const d of decorate(doc.toString())) {
        if (d.line >= doc.lines) continue;
        const l = doc.line(d.line + 1);
        if (d.dot) out.push(Decoration.widget({ widget: new DotWidget(d.dot.class, d.dot.title, d.dot.onClick, d.dot.onMenu), side: -1 }).range(l.from));
        else if (d.badge) out.push(Decoration.widget({ widget: new BadgeWidget(d.badge.text, d.badge.class, d.badge.title, d.badge.onClick), side: 1 }).range(l.from + Math.min(d.badge.at, l.length)));
        else if (d.from == null) out.push(Decoration.line({ class: d.class }).range(l.from));
        else if (d.to > d.from) out.push(Decoration.mark({ class: d.class }).range(l.from + d.from, l.from + Math.min(d.to, l.length)));
      }
      return Decoration.set(out, true);
    }
  }, { decorations: (v) => v.decorations });
}

/**
 * Gesperrte Stellen: `locked(text)` → [{ from, to }] (Dokument-Positionen). Eingaben, Löschen, Einfügen, Rückgängig usw.,
 * die eine Sperre berühren, werden verworfen (Einfügen direkt davor oder dahinter geht) und `onLocked()` gerufen.
 * Änderungen aus dem Code (ohne userEvent, z. B. Umbenennen) gehen durch.
 */
function lockedRanges(locked, onLocked) {
  const USER = ['input', 'delete', 'move', 'undo', 'redo'];
  return EditorState.transactionFilter.of((tr) => {
    if (!tr.docChanged || !USER.some((e) => tr.isUserEvent(e))) return tr;
    const ranges = locked(tr.startState.doc.toString());
    if (!ranges.length) return tr;
    let blocked = false;
    tr.changes.iterChangedRanges((fromA, toA) => {
      for (const r of ranges) {
        if (fromA === toA ? fromA > r.from && fromA < r.to : fromA < r.to && toA > r.from) blocked = true;
      }
    });
    if (!blocked) return tr;
    onLocked?.();
    return [];
  });
}

/* ---------- Korrekturvorschläge (Desktop) ---------- */

const setSuggest = StateEffect.define();
const suggestField = StateField.define({
  create: () => null,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setSuggest)) return e.value;
    return tr.docChanged || tr.selection ? null : v;
  },
  provide: (f) => showTooltip.from(f, (v) => v && {
    pos: v.from,
    above: false,
    create(view) {
      const dom = document.createElement('div');
      dom.className = 'cm-suggest';
      v.suggestions.forEach((s, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = s;
        b.title = `Alt+${i + 1}`;
        b.addEventListener('mousedown', (e) => { e.preventDefault(); applySuggestion(view, i); });
        dom.append(b);
      });
      if (!v.suggestions.length) dom.append(Object.assign(document.createElement('span'), { className: 'cm-suggest-none', textContent: 'keine Vorschläge' }));
      return { dom };
    },
  }),
});

function applySuggestion(view, i) {
  const v = view.state.field(suggestField, false);
  if (!v || !v.suggestions[i]) return false;
  view.dispatch({ changes: { from: v.from, to: v.to, insert: v.suggestions[i] }, selection: { anchor: v.from + v.suggestions[i].length }, userEvent: 'input' });
  return true;
}

const SKIP_NODES = new Set([...CODE_NODES, 'URL', 'LinkLabel', 'HTMLTag', 'Comment']);

/** Steht das Wort ab `from` nicht im Fließtext (Tag, Code, URL, HTML, Kommentar, [[Link]])? */
function notProse(state, from) {
  if (state.sliceDoc(from - 1, from) === '#') return true;
  for (let n = syntaxTree(state).resolveInner(from, 1); n; n = n.parent) if (SKIP_NODES.has(n.name)) return true;
  const line = state.doc.lineAt(from);
  return /\[\[[^\]]*$/.test(state.sliceDoc(line.from, from));
}

/** Zeigt für das Wort am Cursor Vorschläge, wenn `spell` es nicht kennt (kurz nach dem letzten Tastendruck). */
function spellSuggest(spell) {
  const plugin = ViewPlugin.fromClass(class {
    constructor(view) { this.view = view; this.timer = 0; spell.ready().then(() => this.schedule()); }
    update(u) { if (u.docChanged || u.selectionSet || u.focusChanged) this.schedule(); }
    schedule() {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.check(), 250);
    }
    check() {
      const { view } = this;
      const { state } = view;
      const r = state.selection.main;
      if (!view.hasFocus || !r.empty) return;
      const range = state.wordAt(r.head);
      if (!range) return;
      const word = state.sliceDoc(range.from, range.to);
      if (!/^\p{L}+$/u.test(word) || spell.isKnown(word) || notProse(state, range.from)) return;
      view.dispatch({ effects: setSuggest.of({ from: range.from, to: range.to, suggestions: spell.suggest(word) }) });
    }
    destroy() { clearTimeout(this.timer); }
  });
  return [
    suggestField,
    plugin,
    keymap.of([1, 2, 3, 4].map((n) => ({ key: `Alt-${n}`, run: (view) => applySuggestion(view, n - 1) }))),
  ];
}

/* ---------- Wort-Menü per Doppelklick (Desktop): Wörterbuch + KI ---------- */

// Wert: { id, from, to, word, dict: [..], ai: null (aus) | 'loading' | 'timeout' | [..] }
const setWordMenu = StateEffect.define();
const wordMenuField = StateField.define({
  create: () => null,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setWordMenu)) return e.value;
    if (!v || tr.docChanged) return null;
    const r = tr.newSelection.main;
    return r.from === v.from && r.to === v.to ? v : null;
  },
  provide: (f) => showTooltip.from(f, (v) => v && { pos: v.from, above: false, create: (view) => ({ dom: renderWordMenu(view, v) }) }),
});

const menuItems = (v) => [...v.dict, ...(Array.isArray(v.ai) ? v.ai : [])];

function renderWordMenu(view, v) {
  const el = (tag, className, text) => Object.assign(document.createElement(tag), { className, textContent: text });
  const dom = el('div', 'cm-wordmenu', '');
  let i = 0;
  const item = (s) => {
    const b = el('button', 'cm-wordmenu-item', s);
    const n = i++;
    b.type = 'button';
    if (n < 9) b.title = `Alt+${n + 1}`;
    b.addEventListener('mousedown', (e) => { e.preventDefault(); applyWordMenu(view, n); });
    dom.append(b);
  };
  v.dict.forEach(item);
  if (v.ai != null) {
    if (v.dict.length) dom.append(el('div', 'cm-wordmenu-sep', ''));
    if (v.ai === 'loading') dom.append(el('span', 'cm-wordmenu-note loading', 'KI-Vorschläge …'));
    else if (v.ai === 'timeout') dom.append(el('span', 'cm-wordmenu-note', 'KI-Vorschläge nicht verfügbar'));
    else v.ai.forEach(item);
  }
  if (!dom.childElementCount) dom.append(el('span', 'cm-wordmenu-note', 'keine Vorschläge'));
  return dom;
}

function applyWordMenu(view, i) {
  const v = view.state.field(wordMenuField, false);
  const s = v && menuItems(v)[i];
  if (!s) return false;
  view.dispatch({ changes: { from: v.from, to: v.to, insert: s }, selection: { anchor: v.from + s.length }, userEvent: 'input' });
  return true;
}

function closeWordMenu(view) {
  if (!view.state.field(wordMenuField, false)) return false;
  view.dispatch({ effects: setWordMenu.of(null) });
  return true;
}

/**
 * Doppelklick auf ein Wort öffnet ein Menü: sofort die Wörterbuch-Vorschläge (nur für unbekannte Wörter), darunter
 * KI-Vorschläge (`ai`, siehe aicorrect.js; nur mit Key und online), sobald sie da sind. Escape, Klick daneben oder
 * Tippen schließt es; ein neuer Doppelklick bricht die laufende Anfrage ab.
 */
function wordMenu({ spell, ai }) {
  let seq = 0;
  const plugin = ViewPlugin.fromClass(class {
    constructor(view) {
      this.view = view;
      this.ctrl = null;
      this.dictReady = !spell;
      spell?.ready().then(() => { this.dictReady = true; }, () => {});
      if (ai?.available()) ai.warmUp();
    }
    update(u) {
      if (u.startState.field(wordMenuField, false) && !u.state.field(wordMenuField, false)) this.abort();
      if (u.focusChanged && !u.view.hasFocus) setTimeout(() => { if (this.view.dom.isConnected) closeWordMenu(this.view); });
    }
    abort() { this.ctrl?.abort(); this.ctrl = null; }
    open() {
      const { view } = this;
      const { state } = view;
      let r = state.selection.main;
      if (r.empty) r = state.wordAt(r.head);
      if (!r) return;
      const word = state.sliceDoc(r.from, r.to);
      if (!/^\p{L}+$/u.test(word) || notProse(state, r.from)) return;
      this.abort();
      const dict = spell && this.dictReady && !spell.isKnown(word) ? spell.suggest(word, 5) : [];
      const useAi = !!ai && ai.available();
      const id = ++seq;
      view.dispatch({ effects: setWordMenu.of({ id, from: r.from, to: r.to, word, dict, ai: useAi ? 'loading' : null }) });
      if (!useAi) return;
      const line = state.doc.lineAt(r.from);
      const sentence = sentenceAround(line.text, r.from - line.from, r.to - line.from);
      const ctrl = this.ctrl = new AbortController();
      ai.suggest(word, sentence, ctrl.signal).then((list) => {
        const known = new Set(dict.map((s) => s.toLowerCase()));
        return list.filter((s) => !known.has(s.toLowerCase()));
      }, (err) => {
        if (err.name === 'AbortError') return undefined;
        if (err.name !== 'TimeoutError') console.warn('KI-Vorschläge:', err);
        return err.name === 'TimeoutError' ? 'timeout' : null; // andere Fehler: still nur Wörterbuch
      }).then((res) => {
        if (res === undefined || ctrl.signal.aborted) return;
        const cur = view.state.field(wordMenuField, false);
        if (cur && cur.id === id) view.dispatch({ effects: setWordMenu.of({ ...cur, ai: res }) });
      });
    }
    destroy() { this.abort(); }
  }, {
    eventHandlers: {
      dblclick() { setTimeout(() => this.open()); }, // nach CodeMirrors Wort-Auswahl
    },
  });
  return [
    wordMenuField,
    plugin,
    Prec.high(keymap.of([
      { key: 'Escape', run: closeWordMenu },
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({ key: `Alt-${n}`, run: (view) => applyWordMenu(view, n - 1) })),
    ])),
  ];
}

/* ---------- Prompt auf markierten Text (Desktop) ---------- */

/** Fügt `text` in einer neuen Zeile unter der Zeile mit dem Cursor ein. */
function insertBelow(view, text) {
  if (!text) return;
  const line = view.state.doc.lineAt(view.state.selection.main.to);
  const insert = '\n' + text;
  view.dispatch({ changes: { from: line.to, insert }, selection: { anchor: line.to + insert.length }, scrollIntoView: true, userEvent: 'input' });
  view.focus();
}

/**
 * Ist Text markiert (und steht kurz still), erscheint darunter ein Eingabefeld für einen Prompt (ohne den Fokus zu
 * nehmen; Strg/Cmd+J springt hinein). Abkürzungen aus `prompt.list()` werden darunter angeboten (Tab ergänzt).
 * Enter schickt Prompt + markierten Text an `prompt.run()` (siehe prompts.js), das die Antwort anzeigt.
 */
function selectionPrompt(prompt) {
  const setAsk = StateEffect.define();
  const close = (view) => {
    if (!view.state.field(askField, false)) return false;
    view.dispatch({ effects: setAsk.of(null) });
    return true;
  };

  function askTooltip(view, v) {
    const el = (tag, className, attrs = {}) => Object.assign(document.createElement(tag), { className }, attrs);
    const dom = el('div', 'cm-ask');
    const input = el('input', 'cm-ask-input', { type: 'text', placeholder: '✦ Prompt oder Abkürzung …', spellcheck: false });
    const chips = el('div', 'cm-ask-chips');
    dom.append(input, chips);
    const submit = (text) => {
      if (!text.trim()) return;
      const selected = view.state.sliceDoc(v.from, v.to);
      close(view);
      prompt.run({ input: text, text: selected, insert: (out) => insertBelow(view, out), focusBack: () => view.focus() });
    };
    const renderChips = () => {
      const t = input.value.trim().replace(/^\//, '').toLowerCase();
      const hits = /\s/.test(t) ? [] : prompt.list().filter((p) => p.name.startsWith(t));
      chips.replaceChildren(...hits.slice(0, 8).map((p) => {
        const b = el('button', 'cm-ask-chip', { type: 'button', textContent: p.name, title: p.prompt });
        b.addEventListener('mousedown', (e) => e.preventDefault());
        b.addEventListener('click', () => submit(p.name));
        return b;
      }));
      return hits;
    };
    input.addEventListener('input', renderChips);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); submit(input.value); } else if (e.key === 'Escape') { e.preventDefault(); close(view); view.focus(); } else if (e.key === 'Tab' && !e.shiftKey) {
        const [first] = renderChips();
        if (first && input.value.trim() && first.name !== input.value.trim().toLowerCase()) {
          e.preventDefault();
          input.value = first.name + ' ';
          renderChips();
        }
      }
    });
    input.addEventListener('blur', () => setTimeout(() => {
      if (!view.hasFocus && !dom.contains(document.activeElement)) close(view);
    }));
    renderChips();
    return {
      dom,
      mount() { if (v.focus) input.focus(); },
    };
  }

  const askField = StateField.define({
    create: () => null,
    update(v, tr) {
      for (const e of tr.effects) if (e.is(setAsk)) return e.value;
      if (!v || tr.docChanged) return null;
      const r = tr.newSelection.main;
      return r.from === v.from && r.to === v.to ? v : null;
    },
    provide: (f) => showTooltip.from(f, (v) => v && { pos: v.to, above: false, create: (view) => askTooltip(view, v) }),
  });

  const open = (view, focus) => {
    const r = view.state.selection.main;
    if (r.empty || !prompt.available()) return false;
    const cur = view.state.field(askField, false);
    if (cur && cur.from === r.from && cur.to === r.to && !focus) return true;
    view.dispatch({ effects: setAsk.of({ from: r.from, to: r.to, focus }) });
    return true;
  };

  const plugin = ViewPlugin.fromClass(class {
    constructor(view) {
      this.view = view;
      this.timer = 0;
      this.down = false;
      this.onUp = () => { if (this.down) { this.down = false; this.schedule(); } };
      document.addEventListener('mouseup', this.onUp);
      if (prompt.available()) prompt.warmUp();
    }
    update(u) {
      if (u.selectionSet) this.schedule();
      if (u.focusChanged && !u.view.hasFocus) {
        setTimeout(() => {
          if (this.view.dom.isConnected && !this.view.hasFocus && !document.activeElement?.closest('.cm-ask')) close(this.view);
        });
      }
    }
    schedule() {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.check(), 350);
    }
    check() {
      const { view } = this;
      const r = view.state.selection.main;
      if (this.down || !view.hasFocus || r.empty) return;
      if (view.state.field(wordMenuField, false)) return; // Doppelklick: Wort-Menü hat Vorrang
      if (view.state.sliceDoc(r.from, r.to).trim().length < 3) return;
      open(view, false);
    }
    destroy() { clearTimeout(this.timer); document.removeEventListener('mouseup', this.onUp); }
  }, {
    eventHandlers: {
      mousedown() { this.down = true; },
    },
  });

  return [
    askField,
    plugin,
    Prec.high(keymap.of([
      { key: 'Mod-j', run: (view) => open(view, true) },
      { key: 'Escape', run: close },
    ])),
  ];
}

/* ---------- Links einfügen (Strg/Cmd+K) ---------- */

const URL_RE = /^(?:[a-z][a-z0-9+.-]*:\/\/|mailto:|www\.)\S+$/i;
const toHref = (s) => (/^www\./i.test(s) ? 'https://' + s : s);
let linkBoxEl = null;

function closeLinkBox(view) {
  if (!linkBoxEl) return false;
  document.removeEventListener('pointerdown', linkBoxEl._outside, true);
  linkBoxEl.remove();
  linkBoxEl = null;
  view?.focus();
  return true;
}

/**
 * Feld unter dem Cursor: eine URL ergibt [Text](URL), ein Notizname (Vorschläge aus `notes()`) [[Notiz]] bzw.
 * [[Notiz|Text]]. Markierter Text wird zum Linktext; steht der Cursor in einem [Text](URL), wird dessen URL bearbeitet.
 * Neben einem Folien-Link (oder `at` = Stelle davor) wird nur dessen Text bearbeitet, das Ziel bleibt.
 */
function openLinkBox(view, notes, { placeholder = 'URL oder Notiz …', at = null } = {}) {
  closeLinkBox();
  const { state } = view;
  const sel = state.selection.main;
  let from = sel.from;
  let to = sel.to;
  let text = state.sliceDoc(from, to);
  let value = '';
  let slide = null; // Ziel des Folien-Links, dessen Text bearbeitet wird
  const linkAt = (pos, side) => {
    for (let n = syntaxTree(state).resolveInner(pos, side); n; n = n.parent) if (n.name === 'Link') return n;
    return null;
  };
  const near = at != null ? [linkAt(at, 1)] : sel.empty ? [linkAt(sel.head, -1), linkAt(sel.head, 1)] : [linkAt(sel.from, 1)].filter((n) => n?.from === sel.from && n.to === sel.to);
  const hit = near.find((n) => n && isSlideSource(state.sliceDoc(n.from, n.to)));
  if (hit) {
    const src = state.sliceDoc(hit.from, hit.to);
    from = hit.from;
    to = hit.to;
    value = LINK_RE.exec(src)[1];
    slide = src.slice(value.length + 2); // alles ab der Klammer
    text = '';
  } else if (sel.empty) {
    for (let n = syntaxTree(state).resolveInner(sel.head, -1); n; n = n.parent) {
      if (n.name !== 'Link') continue;
      const m = LINK_RE.exec(state.sliceDoc(n.from, n.to));
      if (m) { from = n.from; to = n.to; text = m[1]; value = m[2]; }
      break;
    }
  }
  if (text.includes('\n')) text = '';
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'cm-linkbox-input';
  input.placeholder = slide ? 'Linktext' : placeholder;
  input.value = value;
  input.setAttribute('aria-label', slide ? 'Linktext' : 'Link: URL oder Notiz');
  const list = document.createElement('div');
  list.className = 'cm-linkbox-list';
  const hint = document.createElement('div');
  hint.className = 'cm-linkbox-hint';
  const box = document.createElement('div');
  box.className = 'cm-linkbox';
  box.append(input, list, hint);
  let hits = [];
  let active = -1;

  const apply = (note) => {
    const v = input.value.trim();
    let insert;
    if (slide) {
      const t = v.replace(/[[\]\\]/g, ''); // würde den Link zerstören
      if (!t || t === value) return closeLinkBox(view);
      insert = `[${t}]${slide}`;
    } else if (note) insert = text && text !== note.title ? `[[${note.title}|${text}]]` : `[[${note.title}]]`;
    else if (!v) return closeLinkBox(view);
    else if (URL_RE.test(v)) insert = `[${text || v}](${toHref(v)})`;
    else insert = text && text !== v ? `[[${v}|${text}]]` : `[[${v}]]`;
    closeLinkBox(view);
    view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: 'input' });
  };
  const render = () => {
    list.replaceChildren(...hits.map((n, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cm-linkbox-item' + (i === active ? ' on' : '');
      b.textContent = n.title;
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => apply(n));
      return b;
    }));
    const v = input.value.trim();
    hint.textContent = slide ? 'Enter: Linktext ändern, die Folie bleibt' : !v ? (text ? `Linktext: „${text}“` : 'URL einfügen oder Notiz suchen')
      : URL_RE.test(v) ? 'Enter: Web-Link' : hits.length ? 'Enter: Notiz-Link (↑/↓ wählen)' : `Enter: Link auf „${v}“`;
    place();
  };
  // erst nach dem Füllen der Liste ausrichten (sonst wächst sie unten aus dem Bild)
  const c = view.coordsAtPos(from) || view.dom.getBoundingClientRect();
  const place = () => {
    if (!box.isConnected) return;
    box.style.left = Math.max(8, Math.min(c.left, window.innerWidth - box.offsetWidth - 8)) + 'px';
    const below = c.bottom + 6;
    box.style.top = (below + box.offsetHeight <= window.innerHeight - 8 ? below
      : Math.max(8, c.top - 6 - box.offsetHeight)) + 'px';
  };
  const suggest = () => {
    const q = input.value.trim().toLowerCase();
    hits = slide || !q || URL_RE.test(q) || !notes ? [] : notes()
      .filter((n) => n.title.toLowerCase().includes(q))
      .sort((a, b) => b.title.toLowerCase().startsWith(q) - a.title.toLowerCase().startsWith(q) || a.title.length - b.title.length)
      .slice(0, 6);
    active = hits.length ? 0 : -1;
    render();
  };
  input.addEventListener('input', suggest);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); closeLinkBox(view); }
    else if (e.key === 'ArrowDown' && hits.length) { e.preventDefault(); active = (active + 1) % hits.length; render(); }
    else if (e.key === 'ArrowUp' && hits.length) { e.preventDefault(); active = (active - 1 + hits.length) % hits.length; render(); }
    else if (e.key === 'Enter' || (e.key === 'Tab' && active >= 0)) {
      e.preventDefault();
      apply(active >= 0 && !URL_RE.test(input.value.trim()) ? hits[active] : null);
    }
  });
  document.body.append(box);
  box._outside = (e) => { if (!box.contains(e.target)) closeLinkBox(); };
  document.addEventListener('pointerdown', box._outside, true);
  linkBoxEl = box;
  suggest();
  setTimeout(() => { input.focus(); input.select(); });
}

/** Strg/Cmd+K: Link einfügen; eine URL über markierten Text einfügen macht daraus [Text](URL) (auch am Handy). */
function linkInsert(notes) {
  return [
    Prec.highest(keymap.of([{ key: 'Mod-k', run: (view) => { openLinkBox(view, notes); return true; } }])),
    EditorView.domEventHandlers({
      paste(e, view) {
        const url = e.clipboardData?.getData('text/plain')?.trim();
        const sel = view.state.selection.main;
        if (!url || sel.empty || !/^(?:https?:\/\/|mailto:)\S+$/i.test(url)) return false;
        const text = view.state.sliceDoc(sel.from, sel.to);
        if (text.includes('\n') || /[[\]]/.test(text)) return false;
        e.preventDefault();
        const insert = `[${text}](${url})`;
        view.dispatch({ changes: { from: sel.from, to: sel.to, insert }, selection: { anchor: sel.from + insert.length }, userEvent: 'input.paste' });
        return true;
      },
    }),
  ];
}

/* ---------- Tag-Vorschläge ---------- */

/**
 * Beim Tippen von `#` + mindestens einem Zeichen: passende Tags aus dem Vault (`tags.suggest`, siehe tags.js).
 * ↑/↓ wählen, Enter oder Tab übernehmen (mit Leerzeichen dahinter), Escape schließt; auf dem Handy antippen.
 */
function tagComplete(tags) {
  const source = (ctx) => {
    const m = ctx.matchBefore(/#[\p{L}\p{N}_\-/]+/u);
    if (!m) return null;
    const before = ctx.state.sliceDoc(m.from - 1, m.from);
    if (before && !/[\s(,]/.test(before)) return null; // z. B. URL-Anker oder Überschrift „##x“
    for (let n = syntaxTree(ctx.state).resolveInner(m.from, 1); n; n = n.parent) if (SKIP_NODES.has(n.name)) return null;
    const list = tags.suggest(m.text.slice(1));
    if (!list.length) return null;
    return {
      from: m.from,
      filter: false,
      options: list.map((t) => ({
        label: '#' + t,
        apply: (view, _c, from, to) => {
          const space = view.state.sliceDoc(to, to + 1) === ' ' ? '' : ' ';
          const insert = '#' + t + space;
          view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length + (space ? 0 : 1) }, userEvent: 'input.complete' });
        },
      })),
    };
  };
  return [
    autocompletion({ override: [source], icons: false, maxRenderedOptions: 6, closeOnBlur: true }),
    Prec.highest(keymap.of([{ key: 'Tab', run: acceptCompletion }])),
  ];
}

/* ---------- Bilder einfügen (Zwischenablage, Ziehen) ---------- */

function imagePaste(saveImage) {
  const insert = async (view, files) => {
    for (const file of files) {
      try {
        const md = await saveImage(file);
        // in die Zeile, mit Leerzeichen getrennt: mehrere eingefügte Bilder ergeben eine Reihe
        const { from, to } = view.state.selection.main;
        const before = /\S/.test(view.state.sliceDoc(from - 1, from)) ? ' ' : '';
        const insert = before + md + ' ';
        view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: 'input' });
      } catch (err) {
        alert('Bild konnte nicht gespeichert werden: ' + err.message);
      }
    }
  };
  const images = (list) => [...(list || [])].filter((f) => f.type.startsWith('image/'));
  return EditorView.domEventHandlers({
    paste(e, view) {
      const files = images(e.clipboardData?.files);
      if (!files.length) return false;
      e.preventDefault();
      insert(view, files);
      return true;
    },
    drop(e, view) {
      const files = images(e.dataTransfer?.files);
      if (!files.length) return false;
      e.preventDefault();
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
      if (pos != null) view.dispatch({ selection: { anchor: pos } });
      insert(view, files);
      return true;
    },
  });
}

/* ---------- Formatierung per Tastenkürzel (Strg/Cmd+B, Strg/Cmd+I) ---------- */

/** Ist der Bereich [from, to] von `mark` umschlossen (bei '*' nicht Teil von '**', außer '***')? */
function wrapped(state, from, to, mark) {
  const before = state.sliceDoc(Math.max(0, from - 3), from);
  const after = state.sliceDoc(to, to + 3);
  if (!before.endsWith(mark) || !after.startsWith(mark)) return false;
  if (mark === '*' && before.endsWith('**') && after.startsWith('**')) return before.endsWith('***') && after.startsWith('***');
  return true;
}

/**
 * Setzt bzw. entfernt `mark` um jede Auswahl. Ohne Auswahl: um das Wort am Cursor; außerhalb eines Worts
 * werden leere Marker eingefügt und der Cursor steht dazwischen.
 */
function toggleMark(mark) {
  return (view) => {
    const { state } = view;
    const n = mark.length;
    view.dispatch(state.changeByRange((r) => {
      let { from, to } = r;
      if (r.empty) {
        const word = state.wordAt(r.head);
        if (word) ({ from, to } = word);
      }
      const text = state.sliceDoc(from, to);
      // Auswahl schließt die Marker selbst ein: **fett** → fett
      if (text.length >= 2 * n && text.startsWith(mark) && text.endsWith(mark) && !(mark === '*' && text.startsWith('**') && !text.startsWith('***'))) {
        return { changes: [{ from, to: from + n }, { from: to - n, to }], range: EditorSelection.range(from, to - 2 * n) };
      }
      if (wrapped(state, from, to, mark)) {
        const map = (pos) => pos - n;
        return { changes: [{ from: from - n, to: from }, { from: to, to: to + n }],
          range: r.empty ? EditorSelection.cursor(map(r.head)) : EditorSelection.range(map(from), map(to)) };
      }
      return { changes: [{ from, insert: mark }, { from: to, insert: mark }],
        range: r.empty ? EditorSelection.cursor(r.head + n) : EditorSelection.range(from + n, to + n) };
    }), { userEvent: 'input' });
    return true;
  };
}

/* ---------- Listen fortsetzen ---------- */

/** Enter in einem Listenpunkt: nächster Punkt (Nummer +1, neue Checkbox); im leeren Punkt: Liste beenden. */
function continueList(view) {
  const { state } = view;
  const r = state.selection.main;
  if (!r.empty) return false;
  const line = state.doc.lineAt(r.head);
  const m = /^(\s*)(?:([-*+])|(\d+)([.)]))(\s+)(\[[ xX]\]\s+)?/.exec(line.text);
  if (!m || r.head < line.from + m[0].length) return false;
  const node = syntaxTree(state).resolveInner(r.head, -1);
  for (let n = node; n; n = n.parent) if (n.name === 'FencedCode' || n.name === 'CodeBlock') return false;
  if (!line.text.slice(m[0].length).trim()) {
    view.dispatch({ changes: { from: line.from, to: line.to, insert: m[1] }, selection: { anchor: line.from + m[1].length }, userEvent: 'delete' });
    return true;
  }
  const marker = m[2] || `${Number(m[3]) + 1}${m[4]}`;
  view.dispatch({ ...state.replaceSelection('\n' + m[1] + marker + m[5] + (m[6] ? '[ ] ' : '')), scrollIntoView: true, userEvent: 'input' });
  return true;
}

/* ---------- Format-Leiste über der Tastatur (Handy) ---------- */

// Eine Leiste für alle Editoren: erscheint, solange ein Editor auf einem Touch-Gerät den Fokus hat, und sitzt über
// der Bildschirmtastatur (visualViewport). Knöpfe nehmen dem Editor den Fokus nicht (Tastatur bleibt offen).
let fmtBar = null;
let fmtView = null;
let fmtNotes = null;
const isTouch = () => window.matchMedia('(pointer: coarse)').matches;

function placeFormatBar() {
  if (!fmtBar || fmtBar.hidden) return;
  const vv = window.visualViewport;
  const bottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
  fmtBar.style.top = Math.max(0, bottom - fmtBar.offsetHeight) + 'px';
  if (vv) { fmtBar.style.left = vv.offsetLeft + 'px'; fmtBar.style.width = vv.width + 'px'; }
}

function formatBar() {
  if (fmtBar) return fmtBar;
  const btn = (label, cls, title, run) => {
    const b = h('button', { type: 'button', class: 'fmt-btn ' + cls, title, 'aria-label': title }, label);
    b.addEventListener('pointerdown', (e) => e.preventDefault());
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => { if (fmtView) { run(fmtView); if (cls !== 'link') fmtView.focus(); } });
    return b;
  };
  const link = btn('🔗', 'link', 'Link (Notiz oder URL)', (view) => openLinkBox(view, fmtNotes, { placeholder: 'Frage, Notiz oder URL …' }));
  fmtBar = h('div', { class: 'fmt-bar', role: 'toolbar', 'aria-label': 'Formatieren', hidden: true },
    btn('B', 'bold', 'Fett', toggleMark('**')),
    btn('I', 'italic', 'Kursiv', toggleMark('*')),
    btn(h('span', {}, 'H'), 'mark', 'Markieren (==)', toggleMark('==')),
    link);
  fmtBar._link = link;
  document.body.append(fmtBar);
  window.visualViewport?.addEventListener('resize', placeFormatBar);
  window.visualViewport?.addEventListener('scroll', placeFormatBar);
  return fmtBar;
}

function formatBarExt(notes) {
  return [
    EditorView.domEventHandlers({
      focus(e, view) {
        if (!isTouch()) return false;
        const bar = formatBar();
        fmtView = view;
        fmtNotes = notes;
        bar._link.hidden = !notes;
        bar.hidden = false;
        placeFormatBar();
        return false;
      },
      blur(e, view) {
        // kurz warten: Fokus wandert evtl. nur in einen anderen Editor (oder ins Link-Feld)
        setTimeout(() => {
          if (fmtView === view && !view.hasFocus && !document.activeElement?.classList.contains('cm-linkbox-input') && fmtBar) {
            fmtBar.hidden = true;
            fmtView = null;
          }
        }, 150);
        return false;
      },
    }),
    // Cursor nicht hinter der Leiste verstecken
    EditorView.scrollMargins.of(() => (fmtBar && !fmtBar.hidden ? { bottom: fmtBar.offsetHeight + 8 } : null)),
  ];
}

/* ---------- Kontextmenü (Rechtsklick, nur mit Maus) ---------- */

/**
 * Rechtsklick in den Text: „Suchen …“ (Suchdialog aus finder.js, wie ⌥ Space; dessen „einfügen“ schreibt hier hinein),
 * dazu Ausschneiden/Kopieren/Einfügen. Shift+Rechtsklick zeigt das Menü des Browsers (z. B. Rechtschreibung).
 * Auf Touch-Geräten bleibt das lange Drücken, wie es ist. Widgets mit eigenem Menü (Punkt an der Frage) gehen vor.
 */
function contextMenu(notes, menuExtra) {
  return EditorView.domEventHandlers({
    contextmenu(e, view) {
      if (e.defaultPrevented || e.shiftKey) return false;
      if (e.sourceCapabilities?.firesTouchEvents || !window.matchMedia('(any-pointer: fine)').matches) return false;
      if (e.target.closest?.('input, button, img, .cm-mermaid')) return false;
      e.preventDefault();
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
      const sel = view.state.selection.main;
      if (pos != null && (sel.empty || pos < sel.from || pos > sel.to)) view.dispatch({ selection: { anchor: pos } });
      view.focus();
      const range = view.state.selection.main;
      const selected = view.state.sliceDoc(range.from, range.to);
      const item = (label, run, title) => h('button', { type: 'button', class: 'qmenu-item', role: 'menuitem', title,
        onmousedown: (ev) => ev.preventDefault(), onclick: () => { closeMenu(); run(); } }, label);
      const clip = navigator.clipboard;
      const link = e.target.closest?.('.cm-link');
      const linkPos = link ? view.posAtDOM(link) : -1;
      const onSlide = link && isSlideLink(link.title);
      const extra = menuExtra ? menuExtra(view.state.doc.lineAt(range.head).number - 1) || [] : [];
      popMenu({ left: e.clientX, top: e.clientY, bottom: e.clientY }, (box) => box.replaceChildren(...[
        ...extra.map((x) => item(x.label, x.run, x.title)),
        onSlide ? item('Linktext ändern …', () => openLinkBox(view, notes, { at: linkPos })) : null,
        extra.length || onSlide ? h('div', { class: 'qmenu-sep' }) : null,
        item(`🔍 Suchen … (${FINDER_KEY})`, () => window.dispatchEvent(new CustomEvent('finder:open', { detail: { view } })),
          'Volltextsuche, Treffer im Fenster öffnen; dort Link kopieren oder hier einfügen'),
        h('div', { class: 'qmenu-sep' }),
        selected ? item('Ausschneiden', () => clip?.writeText(selected).then(() =>
          view.dispatch({ ...view.state.replaceSelection(''), userEvent: 'delete.cut' }), () => {})) : null,
        selected ? item('Kopieren', () => clip?.writeText(selected).catch(() => {})) : null,
        item('Einfügen', () => clip?.readText().then((t) => {
          if (t) view.dispatch({ ...view.state.replaceSelection(t), scrollIntoView: true, userEvent: 'input.paste' });
          view.focus();
        }, () => {})),
        h('div', { class: 'qmenu-note' }, 'Shift+Rechtsklick: Browser-Menü')].filter(Boolean)), 'editor-menu');
      return true;
    },
  });
}

/* ---------- Editor ---------- */

/**
 * opts: { parent, doc, onChange(text), placeholder, decorate(text), openLink(target), resolveImage(link) → Promise<URL>,
 *         spell (siehe spell.js, nur am Desktop übergeben), ai (siehe aicorrect.js, nur am Desktop),
 *         prompt (siehe prompts.js, nur am Desktop), tags (siehe tags.js: Tag-Vorschläge),
 *         locked(text) → [{ from, to }] + onLocked() (gesperrte Stellen, siehe lockedRanges),
 *         onCursorLine(line) (Zeile mit dem Cursor hat gewechselt, -1 = ohne Fokus),
 *         notes() → [{ title }] (Vorschläge für Notiz-Links bei Strg/Cmd+K),
 *         saveImage(file) → Promise<Markdown-Link>, typography / formatBar (false = aus, z. B. Tag-Feld),
 *         menuExtra(line) → [{ label, run, title }] (zusätzliche Einträge oben im Rechtsklick-Menü für diese Zeile) }
 * Gibt { view, value, set(text), focus(), jumpToLine(i), refresh(), destroy() } zurück.
 */
export function createEditor(opts) {
  const urls = new Map(); // Bild-Link → Object-URL (einmal auflösen, beim Neuladen freigeben)
  const resolveImage = opts.resolveImage && ((link) => {
    if (!urls.has(link)) urls.set(link, opts.resolveImage(link).catch(() => null));
    return urls.get(link);
  });
  const freeUrls = () => {
    for (const p of urls.values()) p.then((u) => { if (u && u.startsWith('blob:')) URL.revokeObjectURL(u); });
    urls.clear();
  };

  let cursorLine = -1;
  const extensions = () => [
    markdownLang,
    history(),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({ spellcheck: 'true', autocorrect: 'on', autocapitalize: 'sentences' }),
    Prec.high(keymap.of([
      { key: 'Enter', run: continueList },
      { key: 'Tab', run: indentMore },
      { key: 'Shift-Tab', run: indentLess },
      { key: 'Mod-b', run: toggleMark('**') },
      { key: 'Mod-i', run: toggleMark('*') },
    ])),
    keymap.of([...defaultKeymap, ...historyKeymap]),
    livePreview({ openLink: opts.openLink, resolveImage }),
    mermaidBlocks,
    opts.decorate ? extraMarks(opts.decorate) : [],
    opts.placeholder ? cmPlaceholder(opts.placeholder) : [],
    opts.spell ? spellSuggest(opts.spell) : [],
    opts.spell || opts.ai ? wordMenu({ spell: opts.spell, ai: opts.ai }) : [],
    opts.prompt ? selectionPrompt(opts.prompt) : [],
    opts.tags ? tagComplete(opts.tags) : [],
    opts.locked ? lockedRanges(opts.locked, opts.onLocked) : [],
    opts.saveImage ? imagePaste(opts.saveImage) : [],
    linkInsert(opts.notes),
    opts.notes ? contextMenu(opts.notes, opts.menuExtra) : [],
    opts.formatBar === false ? [] : formatBarExt(opts.notes),
    opts.extensions || [],
    flashField,
    opts.typography === false ? [] : smartTypography(),
    EditorView.updateListener.of((u) => { if (u.docChanged) opts.onChange?.(u.state.doc.toString()); }),
    // Zeile mit dem Cursor (-1 = Editor ohne Fokus), z. B. um eine Frage erst nach dem Verlassen der Zeile zu prüfen
    opts.onCursorLine ? EditorView.updateListener.of((u) => {
      if (!u.selectionSet && !u.docChanged && !u.focusChanged) return;
      const line = u.view.hasFocus ? u.state.doc.lineAt(u.state.selection.main.head).number - 1 : -1;
      if (line !== cursorLine) { cursorLine = line; opts.onCursorLine(line); }
    }) : [],
  ];

  const view = new EditorView({
    parent: opts.parent,
    state: EditorState.create({ doc: opts.doc || '', extensions: extensions() }),
  });

  return {
    view,
    get value() { return view.state.doc.toString(); },
    /** Neuer Inhalt mit frischem Verlauf (Rückgängig beginnt neu). */
    set(text) {
      freeUrls();
      view.setState(EditorState.create({ doc: text, extensions: extensions() }));
    },
    focus() { view.focus(); },
    jumpToLine(i) {
      const n = Math.min(Math.max(1, i + 1), view.state.doc.lines);
      const pos = view.state.doc.line(n).from;
      view.focus();
      view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
    },
    /** Zeile `i` (0-basiert) kurz aufleuchten lassen; kind 'line' (Hintergrund) oder 'text' (dezent, nur die Schrift). */
    flashLine(i, kind = 'line') {
      const n = Math.min(Math.max(1, i + 1), view.state.doc.lines);
      view.dispatch({ effects: setFlash.of({ pos: view.state.doc.line(n).from, kind }) });
      clearTimeout(view._flashTimer);
      view._flashTimer = setTimeout(() => { if (view.dom.isConnected) view.dispatch({ effects: setFlash.of(null) }); }, 1600);
    },
    /** Zeile `i` in die Mitte scrollen und dezent aufleuchten lassen – ohne Cursor und ohne Fokus (Blättern). */
    reveal(i) {
      const n = Math.min(Math.max(1, i + 1), view.state.doc.lines);
      view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.line(n).from, { y: 'center' }) });
      this.flashLine(i, 'text');
    },
    /** Zeile `i` in die Mitte scrollen, ohne Cursor, Fokus und Aufleuchten. */
    scrollToLine(i) {
      const n = Math.min(Math.max(1, i + 1), view.state.doc.lines);
      view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.line(n).from, { y: 'center' }) });
    },
    /** Hat der Editor den Fokus? */
    get focused() { return view.hasFocus; },
    /** decorate() neu auswerten (wenn sich etwas außerhalb des Texts geändert hat). */
    refresh() { view.dispatch({ effects: refreshMarks.of(null) }); },
    destroy() { freeUrls(); view.destroy(); },
  };
}
