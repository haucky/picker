// KI im Review (✦ in der Kopfzeile): Erklären & korrigieren, Merkhilfe, Beispiel oder eigener Prompt zur aktuellen
// Karte. Die Antwort erscheint in einem Panel von unten (fürs Handy: Daumen-Reichweite, scrollbar, Zurück-Geste
// schließt). „Karte verbessern“ lässt die KI nur das Wichtigste korrigieren (dein Wortlaut bleibt) – als
// Änderungsansicht (Diff); Übernehmen speichert (im Review rückgängig machbar), Anpassen öffnet den Vorschlag zum Bearbeiten.
import { h } from './dom.js';
import { renderMarkdown } from './markdown.js';
import { chat } from './llm.js';
import { popMenu, closeMenu } from './qeditor.js';
import { buildPrompt } from './prompts.js';

const TIMEOUT = 120000;
const SYSTEM = 'Du bist eine geduldige Tutorin und hilfst beim Lernen mit Karteikarten aus Vorlesungsnotizen ' +
  '(Vorderseite = Frage, Rückseite = Inhalt). Antworte in der Sprache der Karte, als Markdown, ohne Einleitung und ' +
  'ohne Schlussformel. Erfinde nichts; wo du dir unsicher bist oder die Karte zu knapp ist, um etwas sicher zu sagen, ' +
  'sag das offen.';

export const ACTIONS = [
  {
    id: 'explain', label: 'Erklären & korrigieren', title: 'Inhalt verständlich erklären und auf Fehler oder Gewichtung hinweisen',
    task: 'Hilf mir, diese Karte wirklich zu verstehen. Gliedere deine Antwort in genau zwei Abschnitte:\n\n' +
      '## Erklärung\nErkläre den Inhalt der Karte noch einmal in gut verständlicher Sprache: worum es geht, wie die ' +
      'Punkte zusammenhängen und warum. Knapp, aber so, dass man es danach selbst erklären könnte.\n\n' +
      '## Hinweise\nWeise mich darauf hin, wenn etwas auf der Karte nicht ganz richtig, ungenau oder unvollständig ist, ' +
      'oder wenn ich etwas anders gewichten sollte (z. B. Wichtiges fehlt oder Nebensächliches zu viel Raum hat). ' +
      'Sag jeweils kurz, was genau und warum. Stimmt alles, schreib das in einem Satz.',
  },
  {
    id: 'mnemonic', label: 'Merkhilfe', title: 'Eselsbrücke, Merksatz oder Bild',
    task: 'Gib mir eine Merkhilfe für diese Karte: höchstens drei kurze Vorschläge (Eselsbrücke, Merksatz, Akronym ' +
      'oder ein einprägsames Bild), jeweils mit einem Halbsatz, woran man damit denkt. Lieber treffend als lustig.',
  },
  {
    id: 'example', label: 'Beispiel', title: 'Konkretes Beispiel oder Anwendungsfall',
    task: 'Gib ein oder zwei konkrete, möglichst alltagsnahe Beispiele oder Anwendungsfälle, die den Inhalt dieser ' +
      'Karte veranschaulichen. Kurz, und sag jeweils in einem Satz, welcher Punkt der Karte darin steckt.',
  },
];

const IMPROVE = 'Übernimm jetzt nur das Wichtigste aus deinen Hinweisen in die Rückseite der Karte – als minimale ' +
  'Korrektur, nicht als Neufassung:\n' +
  '- Ändere nur, was sachlich falsch oder deutlich ungenau ist, und ergänze nur, was für das Verständnis wirklich ' +
  'fehlt (bei Merkhilfe oder Beispiel: höchstens ein kurzer zusätzlicher Stichpunkt).\n' +
  '- Alles andere bleibt Wort für Wort, wie es ist: mein Wortlaut, meine Formulierungen, Reihenfolge, Stichpunkte, ' +
  'Einrückung, Hervorhebungen und Zeilenumbrüche. Nicht umformulieren, nicht glätten, nicht kürzen, nicht umsortieren, ' +
  'keine Stilverbesserungen.\n' +
  '- Eine Korrektur ändert möglichst wenige Wörter in der betroffenen Zeile; eine Ergänzung ist eine eigene, kurze ' +
  'neue Zeile an passender Stelle.\n' +
  '- Bilder (![[…]], ![](…)), Links und Code- oder Mermaid-Blöcke bleiben unverändert.\n' +
  '- Gibt es nichts Wichtiges zu korrigieren, gib die Rückseite unverändert zurück.\n' +
  'Gib NUR die vollständige Rückseite aus: ohne Frage, ohne Überschrift, ohne Kommentar, ohne Codeblock drumherum.';

/** Karte als Text für den Prompt: Stapel, VL, Frage, Rückseite, eigene Antworten. */
export function cardContext(card) {
  const parts = [];
  if (card.deck) parts.push('Stapel: ' + card.deck);
  if (card.vl) parts.push('Vorlesung: ' + card.vl);
  parts.push(`Frage (Vorderseite): ${card.title}?`);
  parts.push('Rückseite der Karte:\n"""\n' + (card.back.trim() || '(leer)') + '\n"""');
  if (card.answers.trim()) parts.push('Meine notierten Antworten (beim Wiederholen aus dem Kopf aufgeschrieben):\n"""\n' + card.answers.trim() + '\n"""');
  return parts.join('\n\n');
}

/* ---------- Menü ---------- */

/**
 * Menü am ✦: `rect` = Position des Knopfs, `card` = { title, back, answers, deck, vl }, `prompts` = ui.prompts,
 * `apply(newBack)` speichert eine neue Rückseite (async).
 */
export function openReviewAI(rect, { card, prompts, apply }) {
  const item = (label, onclick, title) => h('button', { type: 'button', class: 'qmenu-item', role: 'menuitem', onclick, title }, label);
  const run = (label, user) => { closeMenu(); openSheet({ label, user, card, apply }); };
  const input = h('input', { type: 'text', class: 'qmenu-input', placeholder: '✦ Eigener Prompt oder Abkürzung …', enterkeyhint: 'send',
    onkeydown: (e) => {
      if (e.key !== 'Enter' || !input.value.trim()) return;
      e.preventDefault();
      const { label, user } = buildPrompt(input.value, cardContext(card), prompts.list());
      run(label, user);
    } });
  popMenu(rect, (box) => box.replaceChildren(
    h('div', { class: 'qmenu-label' }, 'KI zu dieser Karte'),
    ...ACTIONS.map((a) => item('✦ ' + a.label, () => run(a.label, cardContext(card) + '\n\n' + a.task), a.title)),
    input), 'review-ai-menu');
}

/* ---------- Panel ---------- */

let sheet = null; // { el, ctrl, close(fromPop) }

export const sheetOpen = () => !!sheet;

function onPop() {
  if (sheet && !(history.state && history.state.reviewAi)) sheet.close(true);
}
window.addEventListener('popstate', onPop);

function openSheet({ label, user, card, apply }) {
  sheet?.close();
  const messages = [{ role: 'system', content: SYSTEM }, { role: 'user', content: user }];
  const body = h('div', { class: 'ai-sheet-body' });
  const foot = h('div', { class: 'ai-sheet-foot' });
  const title = h('span', { class: 'ai-sheet-label' }, '✦ ' + label);
  const el = h('div', { class: 'ai-sheet', role: 'dialog', 'aria-label': 'KI: ' + label },
    h('div', { class: 'ai-sheet-scrim', onclick: () => s.close() }),
    h('div', { class: 'ai-sheet-panel' },
      h('div', { class: 'ai-sheet-head' }, h('span', { class: 'ai-sheet-grip' }), title,
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Schließen', onclick: () => s.close() }, '×')),
      body, foot));
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); s.close(); } };
  const s = {
    el, ctrl: null,
    close(fromPop = false) {
      if (sheet !== s) return;
      sheet = null;
      s.ctrl?.abort();
      document.removeEventListener('keydown', onKey, true);
      el.classList.remove('open');
      setTimeout(() => el.remove(), 200);
      if (!fromPop && history.state && history.state.reviewAi) history.back();
    },
  };
  sheet = s;
  document.addEventListener('keydown', onKey, true);
  document.body.append(el);
  history.pushState({ ...(history.state || {}), reviewAi: true }, ''); // Zurück-Geste schließt das Panel
  requestAnimationFrame(() => el.classList.add('open'));

  const btn = (text, onclick, cls = '') => h('button', { type: 'button', class: 'btn small' + (cls ? ' ' + cls : ''), onclick }, text);
  const status = (text, err = false) => h('span', { class: 'ai-dialog-note' + (err ? ' err' : ' loading') }, text);

  /** Streamt eine Antwort in `target`; `render(text)` zeigt Zwischenstände. Gibt den Text oder null (Fehler/Abbruch). */
  const stream = async (msgs, render) => {
    s.ctrl = new AbortController();
    let raf = 0;
    let latest = '';
    try {
      const text = await chat({
        messages: msgs, purpose: 'prompt', maxTokens: 2500, temperature: 0.3, timeout: TIMEOUT, signal: s.ctrl.signal,
        onDelta: (_, all) => { latest = all; if (!raf) raf = requestAnimationFrame(() => { raf = 0; render(latest); }); },
      });
      cancelAnimationFrame(raf);
      return text;
    } catch (err) {
      cancelAnimationFrame(raf);
      if (err.name === 'AbortError' || sheet !== s) return null;
      const msg = err.name === 'TimeoutError' ? 'Keine Antwort in 2 Minuten.' : 'Fehlgeschlagen: ' + (err.message || err.name);
      body.replaceChildren(...(latest.trim() ? [renderMarkdown(latest)] : []), status(msg, true));
      return null;
    }
  };

  let answer = '';

  // 1) Antwort der KI
  const showAnswer = () => {
    title.textContent = '✦ ' + label;
    body.replaceChildren(renderMarkdown(answer));
    body.scrollTop = 0;
    foot.replaceChildren(
      btn('Kopieren', (e) => navigator.clipboard?.writeText(answer.trim()).then(() => { e.target.textContent = 'Kopiert ✓'; }, () => {})),
      btn('✦ Karte verbessern', improve, 'primary'));
  };
  const ask = async () => {
    body.replaceChildren(status('Denkt nach …'));
    foot.replaceChildren(btn('Abbrechen', () => s.close()));
    const text = await stream(messages, (t) => body.replaceChildren(renderMarkdown(t)));
    if (text == null) { foot.replaceChildren(btn('Schließen', () => s.close())); return; }
    answer = text;
    if (!answer.trim()) { body.replaceChildren(status('Keine Antwort.', true)); return; }
    showAnswer();
  };

  // 2) Vorschlag für die Rückseite (als Diff)
  let proposal = '';
  const improve = async () => {
    title.textContent = '✦ Vorschlag für die Rückseite';
    body.replaceChildren(status('Überarbeitet die Karte …'));
    foot.replaceChildren(btn('Zurück', () => { s.ctrl?.abort(); showAnswer(); }));
    const text = await stream([...messages, { role: 'assistant', content: answer }, { role: 'user', content: IMPROVE }],
      (t) => body.replaceChildren(h('pre', { class: 'ai-proposal-raw' }, t)));
    if (text == null) return;
    proposal = unfence(text).trim();
    if (proposal === card.back.trim()) {
      showAnswer();
      body.prepend(h('p', { class: 'ai-proposal-hint' }, 'Nichts Wichtiges zu korrigieren – die Karte bleibt, wie sie ist.'));
      return;
    }
    showProposal();
  };
  const showProposal = () => {
    title.textContent = '✦ Vorschlag für die Rückseite';
    const lost = lostEmbeds(card.back, proposal);
    body.replaceChildren(
      h('p', { class: 'ai-proposal-hint' }, 'Grün = neu, rot durchgestrichen = fällt weg. Deine notierten Antworten bleiben, wie sie sind.'),
      ...(lost.length ? [h('p', { class: 'ai-dialog-note err' }, '⚠ Im Vorschlag fehlt: ' + lost.join(', '))] : []),
      diffView(card.back, proposal));
    body.scrollTop = 0;
    foot.replaceChildren(
      btn('Verwerfen', showAnswer),
      btn('Anpassen', edit),
      btn('Übernehmen', () => save(proposal), 'primary'));
  };
  const edit = () => {
    const ta = h('textarea', { class: 'ai-proposal-edit', 'aria-label': 'Rückseite bearbeiten', spellcheck: 'true' });
    ta.value = proposal;
    body.replaceChildren(ta);
    foot.replaceChildren(
      btn('Zurück', () => { proposal = ta.value; showProposal(); }),
      btn('Übernehmen', () => save(ta.value), 'primary'));
    setTimeout(() => { ta.style.height = Math.max(160, Math.min(ta.scrollHeight + 4, window.innerHeight * 0.55)) + 'px'; });
  };
  const save = async (back) => {
    if (!back.trim()) return;
    for (const b of foot.querySelectorAll('button')) b.disabled = true;
    try {
      await apply(back.trim());
      s.close();
    } catch (err) {
      for (const b of foot.querySelectorAll('button')) b.disabled = false;
      body.prepend(status('Speichern fehlgeschlagen: ' + err.message, true));
    }
  };

  ask();
}

/** Entfernt einen Codeblock um die ganze Antwort (falls das Modell doch einen setzt). */
function unfence(text) {
  const m = /^\s*```(?:markdown|md)?[ \t]*\n([\s\S]*?)\n```\s*$/.exec(text);
  return m ? m[1] : text;
}

/** Bilder/Diagramme der alten Rückseite, die im Vorschlag fehlen. */
function lostEmbeds(before, after) {
  const re = /!\[\[[^\]]+\]\]|!\[[^\]]*\]\([^)]+\)|```mermaid/g;
  const have = new Set(after.match(re) || []);
  return [...new Set(before.match(re) || [])].filter((x) => !have.has(x)).map((x) => (x === '```mermaid' ? 'Mermaid-Diagramm' : x));
}

/* ---------- Diff (zeilenweise, LCS) ---------- */

/** [{ type: 'same'|'del'|'add', line }] */
export function diffLines(a, b) {
  const x = a.replace(/\s+$/, '').split('\n');
  const y = b.replace(/\s+$/, '').split('\n');
  const n = x.length;
  const m = y.length;
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) { out.push({ type: 'same', line: x[i] }); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) out.push({ type: 'del', line: x[i++] });
    else out.push({ type: 'add', line: y[j++] });
  }
  while (i < n) out.push({ type: 'del', line: x[i++] });
  while (j < m) out.push({ type: 'add', line: y[j++] });
  return out;
}

function diffView(before, after) {
  return h('div', { class: 'ai-diff' }, ...diffLines(before, after).map((d) =>
    h('div', { class: 'ai-diff-line ' + d.type }, d.line || ' ')));
}
