// KI im Review (✦ in der Kopfzeile): Erklären & korrigieren, Merkhilfe, Beispiel oder eigener Prompt zur aktuellen
// Karte. Die Antwort erscheint in einem Panel von unten (fürs Handy: Daumen-Reichweite, scrollbar, Zurück-Geste
// schließt). „Karte verbessern“ lässt die KI nur das Wichtigste korrigieren (dein Wortlaut bleibt) – als
// Änderungsansicht (Diff); Übernehmen speichert (im Review rückgängig machbar), Anpassen öffnet den Vorschlag zum Bearbeiten.
import { h } from './dom.js';
import { renderMarkdown } from './markdown.js';
import { chat, extractJSON } from './llm.js';
import { popMenu, closeMenu } from './qeditor.js';
import { buildPrompt } from './prompts.js';

const TIMEOUT = 120000;
const SYSTEM = 'Du bist eine geduldige Tutorin und hilfst beim Lernen mit Karteikarten aus Vorlesungsnotizen ' +
  '(Vorderseite = Frage, Rückseite = Inhalt). Antworte in der Sprache der Karte, als Markdown, ohne Einleitung und ' +
  'ohne Schlussformel. Erfinde nichts; wo du dir unsicher bist oder die Karte zu knapp ist, um etwas sicher zu sagen, ' +
  'sag das offen.';

export const ACTIONS = [
  {
    id: 'explain', label: 'Erklären & korrigieren', tier: 'good', title: 'Inhalt verständlich erklären und auf Fehler oder Gewichtung hinweisen',
    task: 'Hilf mir, diese Karte wirklich zu verstehen. Gliedere deine Antwort in genau zwei Abschnitte:\n\n' +
      '## Erklärung\nErkläre den Inhalt der Karte noch einmal in gut verständlicher Sprache: worum es geht, wie die ' +
      'Punkte zusammenhängen und warum. Knapp, aber so, dass man es danach selbst erklären könnte.\n\n' +
      '## Hinweise\nWeise mich darauf hin, wenn etwas auf der Karte nicht ganz richtig, ungenau oder unvollständig ist, ' +
      'oder wenn ich etwas anders gewichten sollte (z. B. Wichtiges fehlt oder Nebensächliches zu viel Raum hat). ' +
      'Sag jeweils kurz, was genau und warum. Stimmt alles, schreib das in einem Satz.',
  },
  {
    id: 'mnemonic', label: 'Merkhilfe', tier: 'fast', title: 'Eselsbrücke, Merksatz oder Bild',
    task: 'Gib mir eine Merkhilfe für diese Karte: höchstens drei kurze Vorschläge (Eselsbrücke, Merksatz, Akronym ' +
      'oder ein einprägsames Bild), jeweils mit einem Halbsatz, woran man damit denkt. Lieber treffend als lustig.',
  },
  {
    id: 'example', label: 'Beispiel', tier: 'fast', title: 'Konkretes Beispiel oder Anwendungsfall',
    task: 'Gib ein oder zwei konkrete, möglichst alltagsnahe Beispiele oder Anwendungsfälle, die den Inhalt dieser ' +
      'Karte veranschaulichen. Kurz, und sag jeweils in einem Satz, welcher Punkt der Karte darin steckt.',
  },
];

const NAME_RULE = 'Eine Zeile, endet mit „?“, ohne die Zeichen \\ / : * " < > | # ^ [ ] (wird als Dateiname benutzt).';

const REPHRASE = 'Formuliere die Frage (Vorderseite) dieser Karte besser: klar und eindeutig, so dass die Rückseite ' +
  'genau die Antwort darauf ist, möglichst kurz, in der Sprache der Karte. Mach drei unterschiedliche Vorschläge ' +
  '(z. B. einer nah am Original, einer präziser, einer kürzer). ' + NAME_RULE + ' Gib NUR ein JSON-Array mit den ' +
  'drei Fragen als Strings aus, ohne Erklärung.';

const SPLIT = 'Diese Karte fragt zu viel auf einmal. Teile sie in mehrere kleinere Karten auf – eine Frage pro ' +
  'abgegrenztem Aspekt (meist 2–5). Verteile dabei den vorhandenen Inhalt der Rückseite auf die neuen Karten: ' +
  'wörtlich, ohne Neues hinzuzufügen und ohne umzuformulieren; jede Zeile (auch Bilder wie ![[…]]) landet in genau ' +
  'einer Karte. Fragen: ' + NAME_RULE + ' Gib NUR ein JSON-Array aus: [{"frage": "…?", "inhalt": "Markdown der Rückseite"}].';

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
 * `apply(newBack)` speichert eine neue Rückseite, `rename(title)` benennt die Frage um, `split([{ title, back }])`
 * legt neue Fragen an und entfernt die alte, `checkTitle(title)` → Fehlertext oder null (alle async außer checkTitle;
 * rename/split geben bei einem Problem einen Fehlertext zurück).
 */
export function openReviewAI(rect, { card, prompts, apply, rename, split, checkTitle }) {
  const item = (label, onclick, title) => h('button', { type: 'button', class: 'qmenu-item', role: 'menuitem', onclick, title }, label);
  const run = (label, user, tier = 'good') => { closeMenu(); openSheet({ label, user, tier, card, apply }); };
  const ctx = cardContext(card);
  const input = h('input', { type: 'text', class: 'qmenu-input', placeholder: '✦ Eigener Prompt oder Abkürzung …', enterkeyhint: 'send',
    onkeydown: (e) => {
      if (e.key !== 'Enter' || !input.value.trim()) return;
      e.preventDefault();
      const { label, user } = buildPrompt(input.value, cardContext(card), prompts.list());
      run(label, user);
    } });
  popMenu(rect, (box) => box.replaceChildren(
    h('div', { class: 'qmenu-label' }, 'KI zu dieser Karte'),
    item('✦ ' + ACTIONS[0].label, () => run(ACTIONS[0].label, ctx + '\n\n' + ACTIONS[0].task, ACTIONS[0].tier), ACTIONS[0].title),
    item('✦ Frage besser formulieren', () => { closeMenu(); openRephrase({ card, user: ctx + '\n\n' + REPHRASE, rename }); },
      'Drei Vorschläge; einer davon wird die neue Frage (Lernstand und Links bleiben)'),
    item('✦ Frage aufteilen', () => { closeMenu(); openSplit({ card, user: ctx + '\n\n' + SPLIT, split, checkTitle }); },
      'In mehrere kleinere Fragen aufteilen – du kannst alles vor dem Anlegen bearbeiten'),
    ...ACTIONS.slice(1).map((a) => item('✦ ' + a.label, () => run(a.label, ctx + '\n\n' + a.task, a.tier), a.title)),
    input), 'review-ai-menu');
}

/* ---------- Panel ---------- */

let sheet = null; // { el, ctrl, close(fromPop) }

export const sheetOpen = () => !!sheet;

function onPop() {
  if (sheet && !(history.state && history.state.reviewAi)) sheet.close(true);
}
window.addEventListener('popstate', onPop);

/**
 * Leeres Panel: { s (close), body, foot, title, btn(text, onclick, cls), status(text, err), stream(msgs, render, opts) }.
 * stream() gibt den Text zurück oder null (Fehler steht dann im Panel, Abbruch still).
 */
function createSheet(label) {
  sheet?.close();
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
  const stream = async (msgs, render, { tier = 'good', maxTokens = 2500 } = {}) => {
    s.ctrl = new AbortController();
    let raf = 0;
    let latest = '';
    try {
      const text = await chat({
        messages: msgs, tier, maxTokens, temperature: 0.3, timeout: TIMEOUT, signal: s.ctrl.signal,
        onDelta: (_, all) => { latest = all; if (render && !raf) raf = requestAnimationFrame(() => { raf = 0; render(latest); }); },
      });
      cancelAnimationFrame(raf);
      return text;
    } catch (err) {
      cancelAnimationFrame(raf);
      if (err.name === 'AbortError' || sheet !== s) return null;
      const msg = err.name === 'TimeoutError' ? 'Keine Antwort in 2 Minuten.' : 'Fehlgeschlagen: ' + (err.message || err.name);
      body.replaceChildren(...(latest.trim() && render ? [renderMarkdown(latest)] : []), status(msg, true));
      foot.replaceChildren(btn('Schließen', () => s.close()));
      return null;
    }
  };
  return { s, body, foot, title, btn, status, stream };
}

function openSheet({ label, user, tier, card, apply }) {
  const { s, body, foot, title, btn, status, stream: run } = createSheet(label);
  const messages = [{ role: 'system', content: SYSTEM }, { role: 'user', content: user }];
  const stream = (msgs, render, opts) => run(msgs, render, { tier, ...opts });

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
    if (text == null) return;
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
    // Korrigieren braucht Sorgfalt: immer die Stufe „Gut“, auch nach Merkhilfe/Beispiel
    const text = await stream([...messages, { role: 'assistant', content: answer }, { role: 'user', content: IMPROVE }],
      (t) => body.replaceChildren(h('pre', { class: 'ai-proposal-raw' }, t)), { tier: 'good' });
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

/* ---------- Frage besser formulieren ---------- */

const cleanTitle = (t) => String(t || '').replace(/\s+/g, ' ').trim().replace(/\?+$/, '').trim();

/** Drei Vorschläge (Stufe „Schnell“); antippen → im Feld anpassen → Umbenennen (Lernstand und Links bleiben). */
function openRephrase({ card, user, rename }) {
  const { s, body, foot, title, btn, status, stream } = createSheet('Frage besser formulieren');
  let options = [];
  const showList = () => {
    title.textContent = '✦ Frage besser formulieren';
    body.replaceChildren(
      h('p', { class: 'ai-proposal-hint' }, `Bisher: „${card.title}?“ – Vorschlag antippen, dann kannst du ihn noch anpassen.`),
      h('div', { class: 'ai-choices' }, ...options.map((o) =>
        h('button', { type: 'button', class: 'ai-choice', onclick: () => edit(o) }, o + '?'))));
    foot.replaceChildren(btn('Neue Vorschläge', ask), btn('Schließen', () => s.close()));
  };
  const edit = (value) => {
    const input = h('input', { type: 'text', class: 'card-rename-input', value: value + '?', 'aria-label': 'Neue Frage', enterkeyhint: 'done' });
    const msg = h('p', { class: 'card-rename-msg', hidden: true });
    const ok = async () => {
      for (const b of foot.querySelectorAll('button')) b.disabled = true;
      const err = await rename(input.value).catch((e) => e.message);
      if (!err) { s.close(); return; }
      for (const b of foot.querySelectorAll('button')) b.disabled = false;
      msg.textContent = err;
      msg.hidden = false;
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ok(); } });
    body.replaceChildren(h('p', { class: 'ai-proposal-hint' }, 'Neue Frage (Lernstand, Antworten und Links bleiben):'), input, msg);
    foot.replaceChildren(btn('Zurück', showList), btn('Umbenennen', ok, 'primary'));
    setTimeout(() => input.focus());
  };
  const ask = async () => {
    body.replaceChildren(status('Formuliert …'));
    foot.replaceChildren(btn('Abbrechen', () => s.close()));
    const text = await stream([{ role: 'system', content: SYSTEM }, { role: 'user', content: user }], null, { tier: 'fast', maxTokens: 400 });
    if (text == null) return;
    const list = extractJSON(text);
    options = (Array.isArray(list) ? list : []).map(cleanTitle).filter((t) => t && t !== card.title).slice(0, 3);
    if (!options.length) { body.replaceChildren(status('Keine brauchbaren Vorschläge bekommen.', true)); foot.replaceChildren(btn('Nochmal', ask), btn('Schließen', () => s.close())); return; }
    showList();
  };
  ask();
}

/* ---------- Frage aufteilen ---------- */

/**
 * KI schlägt mehrere Fragen mit ihrem Teil der Rückseite vor (Stufe „Gut“); alles ist bearbeitbar, einzelne lassen
 * sich entfernen oder ergänzen. „Anlegen“ ruft split([{ title, back }]) auf.
 */
function openSplit({ card, user, split, checkTitle }) {
  const { s, body, foot, title, btn, status, stream } = createSheet('Frage aufteilen');
  let rows = [];
  const row = (q = '', back = '') => {
    const input = h('input', { type: 'text', class: 'ai-split-title', value: q ? q + '?' : '', placeholder: 'Frage?', 'aria-label': 'Frage' });
    const ta = h('textarea', { class: 'ai-split-back', 'aria-label': 'Rückseite', rows: 3 });
    ta.value = back;
    const fit = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight + 2, 320) + 'px'; };
    ta.addEventListener('input', fit);
    const msg = h('p', { class: 'card-rename-msg', hidden: true });
    const r = { input, ta, msg };
    r.el = h('div', { class: 'ai-split-item' },
      h('div', { class: 'ai-split-head' }, h('span', { class: 'ai-split-num' }),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Frage entfernen', title: 'Entfernen',
          onclick: () => { rows = rows.filter((x) => x !== r); r.el.remove(); renumber(); } }, '×')),
      input, ta, msg);
    setTimeout(fit);
    return r;
  };
  const list = h('div', { class: 'ai-split-list' });
  const renumber = () => {
    rows.forEach((r, i) => { r.el.querySelector('.ai-split-num').textContent = `Frage ${i + 1}`; });
    create.textContent = `${rows.length} Fragen anlegen`;
    create.disabled = rows.length < 2;
  };
  const create = btn('Anlegen', async () => {
    let bad = false;
    const seen = new Set();
    const items = rows.map((r) => {
      const t = cleanTitle(r.input.value);
      const err = !t ? 'Frage fehlt.' : seen.has(t.toLowerCase()) ? 'Diese Frage steht schon weiter oben.' : checkTitle(t);
      seen.add(t.toLowerCase());
      r.msg.textContent = err || '';
      r.msg.hidden = !err;
      if (err) bad = true;
      return { title: t, back: r.ta.value.trim() };
    });
    if (bad) { body.querySelector('.card-rename-msg:not([hidden])')?.scrollIntoView({ block: 'center' }); return; }
    for (const b of foot.querySelectorAll('button')) b.disabled = true;
    const err = await split(items).catch((e) => e.message);
    if (!err) { s.close(); return; }
    for (const b of foot.querySelectorAll('button')) b.disabled = false;
    body.prepend(status(err, true));
    body.scrollTop = 0;
  }, 'primary');
  const ask = async () => {
    body.replaceChildren(status('Teilt die Karte auf …'));
    foot.replaceChildren(btn('Abbrechen', () => s.close()));
    const text = await stream([{ role: 'system', content: SYSTEM }, { role: 'user', content: user }], null, { tier: 'good', maxTokens: 4000 });
    if (text == null) return;
    const parsed = extractJSON(text);
    const items = (Array.isArray(parsed) ? parsed : [])
      .map((x) => ({ q: cleanTitle(x && (x.frage ?? x.question ?? x.title)), back: String((x && (x.inhalt ?? x.back ?? x.content)) || '').trim() }))
      .filter((x) => x.q);
    if (items.length < 2) {
      body.replaceChildren(status(items.length ? 'Die KI sieht hier nur eine Frage – Aufteilen lohnt sich wohl nicht.' : 'Keine brauchbare Aufteilung bekommen.', true));
      foot.replaceChildren(btn('Nochmal', ask), btn('Schließen', () => s.close()));
      return;
    }
    rows = items.map((x) => row(x.q, x.back));
    list.replaceChildren(...rows.map((r) => r.el));
    const lost = lostEmbeds(card.back, items.map((x) => x.back).join('\n'));
    body.replaceChildren(
      h('p', { class: 'ai-proposal-hint' }, 'Alles lässt sich noch ändern. „Anlegen“ erstellt die Fragen (bereit, kommen ans Ende dieser Sitzung) und legt die bisherige Karte in den Papierkorb.'),
      ...(lost.length ? [h('p', { class: 'ai-dialog-note err' }, '⚠ In keiner neuen Frage steht: ' + lost.join(', '))] : []),
      list,
      h('button', { type: 'button', class: 'link', onclick: () => { const r = row(); rows.push(r); list.append(r.el); renumber(); r.input.focus(); } }, '+ Frage hinzufügen'));
    body.scrollTop = 0;
    foot.replaceChildren(btn('Abbrechen', () => s.close()), create);
    renumber();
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
