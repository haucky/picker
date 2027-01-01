// Kleine DOM-Helfer für Feature-Module.

/** h('div', { class: 'x', onclick: fn, hidden: true }, 'Text', childNode, …) */
export function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'hidden') node.hidden = !!v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...children.filter((c) => c != null && c !== false));
  return node;
}

export function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Text mit <mark> für Treffer von `re` (global), ohne innerHTML. */
export function highlighted(text, re) {
  const frag = document.createDocumentFragment();
  let last = 0;
  re.lastIndex = 0;
  for (let m; (m = re.exec(text)); ) {
    if (!m[0]) { re.lastIndex++; continue; }
    if (m.index > last) frag.append(text.slice(last, m.index));
    frag.append(h('mark', {}, m[0]));
    last = m.index + m[0].length;
  }
  frag.append(text.slice(last));
  return frag;
}

/**
 * Für Listen, die bei Hintergrund-Änderungen (Abgleich) neu gezeichnet werden, ohne Tipps zu verschlucken:
 * show() ersetzt den Inhalt nur, wenn er sich wirklich geändert hat; request(render) zeichnet erst, wenn kein
 * Finger/keine Maus auf der Liste liegt und hold() false ist (sonst wird es nachgeholt, flush()).
 * Hintergrund: Wird ein Eintrag zwischen Drücken und Loslassen ersetzt, kommt der Klick nie an.
 */
export function stableView(el, { hold = () => false } = {}) {
  let pressing = false;
  let pending = null;
  const flush = () => {
    if (!pending || pressing || hold()) return;
    const render = pending;
    pending = null;
    render();
  };
  el.addEventListener('pointerdown', () => { pressing = true; });
  const release = () => {
    if (!pressing) return;
    pressing = false;
    if (pending) setTimeout(flush, 400); // erst nach dem click-Event
  };
  document.addEventListener('pointerup', release);
  document.addEventListener('pointercancel', release);
  return {
    show(children) {
      const next = h('div', {}, ...children);
      if (next.innerHTML !== el.innerHTML) el.replaceChildren(...next.childNodes);
    },
    request(render) { pending = render; flush(); },
    flush,
  };
}

/** Ordner mit den Folien (siehe slides.js); Links auf Folien beginnen mit „ILIAS/“. */
export const SLIDES_ROOT = 'ILIAS';
export const SLIDE_EVENT = 'open-slide';

/** Ist `href` ein Link auf eine Folie? Dann dort öffnen (slides.js hört auf das Ereignis) und true zurückgeben. */
export function openSlideLink(href) {
  if (!isSlideLink(href)) return false;
  document.dispatchEvent(new CustomEvent(SLIDE_EVENT, { detail: href }));
  return true;
}
export const isSlideLink = (href) => href.startsWith(SLIDES_ROOT + '/') || /^Quellen\/.+\.pdf(#|$)/i.test(href); // Quellen/: PDFs, die Claude geholt hat

/** Kurzbefehl für „Suchen …“ (finder.js), wie er auf diesem Gerät heißt. */
export const FINDER_KEY = /Mac|iPhone|iPad/.test(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent)
  ? '⌥ Space' : 'Alt+Space';

/* ---------- Kleines Menü (z. B. am Punkt oder am „!“ einer Frage) ---------- */

let menuEl = null;

export function closeMenu() {
  if (!menuEl) return;
  menuEl.remove();
  document.removeEventListener('pointerdown', menuEl._outside, true);
  document.removeEventListener('keydown', menuEl._key, true);
  menuEl = null;
}

/**
 * Öffnet ein Menü unter `rect`; `fill(el)` setzt den Inhalt (und darf ihn später austauschen), `cls` = zusätzliche
 * Klasse, `keep(node)` → true für Stellen außerhalb, an denen ein Klick das Menü nicht schließt. Gibt das Element zurück.
 */
export function popMenu(rect, fill, cls = '', keep = () => false) {
  closeMenu();
  const el = h('div', { class: 'qmenu' + (cls ? ' ' + cls : ''), role: 'menu' });
  fill(el);
  document.body.append(el);
  const w = el.offsetWidth;
  el.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - w - 8)) + 'px';
  el.style.top = Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - el.offsetHeight - 8)) + 'px';
  el._outside = (e) => { if (!el.contains(e.target) && !keep(e.target)) closeMenu(); };
  el._key = (e) => { if (e.key === 'Escape') { e.preventDefault(); closeMenu(); } };
  document.addEventListener('pointerdown', el._outside, true);
  document.addEventListener('keydown', el._key, true);
  menuEl = el;
  return el;
}

/** Kopiert einen Obsidian-Link [[Titel]] auf eine Frage/Notiz in die Zwischenablage (Meldung über ui.toast). */
export async function copyQuestionLink(ui, title) {
  const link = `[[${title}]]`;
  try {
    await navigator.clipboard.writeText(link);
    ui.toast(`Link kopiert: ${link} – mit Strg/Cmd+V oder Rechtsklick → Einfügen einsetzen`, 3500);
  } catch {
    ui.toast('Kopieren nicht möglich (Zwischenablage gesperrt)', 3500);
  }
}
