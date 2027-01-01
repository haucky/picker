// Feature: Notizen wiederholen – Spaced Repetition (Stapel aus Review.md, Stand in der Frontmatter wie beim
// Obsidian-Plugin) und feste Intervalle (#review/weekly, #review/3m, …). Vorderseite = Dateiname, Rückseite = Inhalt.
import { parseTags } from '../core.js';
import { readAsks } from './cardask.js';
import { reviewChat } from './cardchat.js';
import { h, stableView, copyQuestionLink } from './dom.js';
import { renderMarkdown } from './markdown.js';
import {
  CONFIG_PATH, RESPONSES, parseDecks, buildCards, srState, nextState, writeState, dueDateCounts,
  formatInterval, setReviewed, seedDay, splitAnswers, appendAnswer, cardBody, today, isConfig,
  setReviewState, expectedItems, fixedInterval, reviewedDay, setFixedInterval, markDone, addInterval,
  formatFixed, formatIntervalShort, sameInterval, intervalTag, dayToGerman, setCardBack, resetLearning,
  reviewSettings, setReviewSetting, recall, setKeep, isKeep, forecast, inDeck, reviewState, parseRetention, reviewLog, dayToIso, FIRST_EASY_DAYS,
} from './srs.js';
import { studyOrder, dayOfNote } from './studydoc.js';
import { openReviewAI, sheetOpen } from './reviewai.js';
import { popMenu, closeMenu } from './qeditor.js';
import { relatedTo } from './similar.js';
import { openCollection } from './collection.js';
import { bindDeckMenu } from './deckmenu.js';
import { setWeights, WEIGHTS } from './fsrs.js';
import { buildDataset, countReviews, train, chain, WEIGHT_INFO, WEIGHT_GROUPS, MIN_REVIEWS, GOOD_REVIEWS } from './fsrstrain.js';
import { relatedRows, backlinks, backlinkRows } from './related.js';
import { openPeek, closePeek } from './peek.js';
import { checkTitle, affectedNotes, renameNote } from './rename.js';
import { createSteps, withTimeout } from './backup.js';
import { applyTheme } from './theme.js';
import { meditationQueue, openMeditation } from './meditation.js';

const RESPONSE_LABEL = { again: 'Nochmal', hard: 'Schwer', good: 'Gut', easy: 'Leicht' };
const MORE = 5; // „+5 weitere“
// Auswahl beim Erledigen fester Intervalle; die gewählte wird zum neuen Intervall der Notiz.
const DONE_CHOICES = [[1, 'd'], [1, 'w'], [1, 'm'], [2, 'm'], [3, 'm'], [1, 'y']].map(([n, unit]) => ({ n, unit }));
const INTERVAL_PRESETS = [[1, 'd'], [1, 'w'], [2, 'w'], [1, 'm'], [2, 'm'], [3, 'm'], [6, 'm'], [1, 'y'], [2, 'y']]
  .map(([n, unit]) => ({ n, unit }));
const UNIT_NAMES = { d: 'Tage', w: 'Wochen', m: 'Monate', y: 'Jahre' };
const ALL = 'all';
const FIXED = 'fixed';

const CONFIG_TEMPLATE = `# Review

Jede Überschrift ist ein Stapel. Eine Notiz gehört dazu, wenn sie den Tag hinter „tag:“ hat
(Untertags zählen mit). Abgefragt werden nur Fragen mit Review-Status „bereit“ (im Study-Editor über den
Punkt vor der Frage setzen). Notizen mit festem Intervall (review/daily, weekly, monthly, yearly oder z. B.
review/2w, review/3m, review/1y) werden nur nach ihrem festen Intervall wiederholt.

## Datenbanken WS26
- tag: #uni/dbs
`;

let ui, core, root;
let overviewEl, sessionEl, overviewView;
let session = null;  // { key, title, queue: [Karte], index, revealed, answering, history: [], rated }
let objectUrls = [];

/* ---------- Daten ---------- */

function configNote() {
  return core.list().find((n) => isConfig(n.path)) || null;
}

function decks() {
  const cfg = configNote();
  return cfg ? parseDecks(cfg.text) : [];
}

/** Einstellungen aus Review.md; nebenbei: eigene FSRS-Gewichte aktivieren (sonst Standard). */
function settings() {
  const st = reviewSettings(configNote()?.text);
  setWeights(st.weights);
  return st;
}

/**
 * Planungs-Optionen einer Karte: Ziel-Erinnerung (Stapel `- retention:`, sonst `retention`, Standard 0.95) und die
 * nächste noch nicht vorbeie Klausur ihrer Stapel ({ day, retention }, Ziel am Klausurtag Standard 0.95).
 */
function cardOpts(card, day = today(), ds = decks(), st = settings()) {
  const mine = card.decks.map((i) => ds[i]).filter(Boolean);
  const retention = mine.map((d) => d.retention).find((r) => r != null) ?? st.retention;
  const exams = mine.filter((d) => d.exam != null && d.exam > day).sort((a, b) => a.exam - b.exam);
  const exam = exams.length ? { day: exams[0].exam, retention: exams[0].examRetention ?? st.examRetention } : null;
  return { retention, exam };
}

const pct = (x) => `${Math.round(x * 100)} %`;
const examPassed = (d, day = today()) => d.exam != null && d.exam < day;

/* „+5 weitere“ für heute (nur auf diesem Gerät): { day, more: { Schlüssel: Anzahl } } */
const extraKey = (key, ds) => (key === ALL || key === FIXED ? key : 'deck:' + ds[key]?.name);
function extras(day = today()) {
  try {
    const x = JSON.parse(localStorage.getItem('review-more') || 'null');
    return x && x.day === day ? x.more : {};
  } catch { return {}; }
}
function addExtra(key, ds) {
  const day = today();
  const more = extras(day);
  const k = extraKey(key, ds);
  more[k] = (more[k] || 0) + MORE;
  localStorage.setItem('review-more', JSON.stringify({ day, more }));
}

/**
 * Was heute in einer Sitzung `key` drankommt: alle fälligen SR-Karten; neue Karten nur bis zum Tageslimit ihres
 * Stapels (`- neu: N` in Review.md, sonst neu-pro-tag, Standard 5); feste Intervalle bis intervalle-pro-tag
 * (Standard 5, die am längsten überfälligen zuerst). Heute schon Gelernte/Erledigte zählen mit (sr-start bzw.
 * #reviewed/heute), „+5 weitere“ erhöht das Limit für heute. Gibt { queue, waiting } zurück.
 */
function plan(key, cards, ds = decks()) {
  const st = settings();
  const more = extras();
  const left = ds.map((d, i) => Math.max(0, (d.newPerDay ?? st.newPerDay) + (more[extraKey(i, ds)] || 0)
    - cards.filter((c) => c.kind === 'sr' && c.startedToday && c.decks.includes(i)).length));
  let fixedLeft = Math.max(0, st.fixedPerDay + (more[FIXED] || 0) - cards.filter((c) => c.kind === 'fixed' && !c.first && c.doneToday).length);
  let bonus = key === ALL ? more[ALL] || 0 : 0; // „+5“ bei „Alle“: für alles, was über den Limits liegt
  const queue = [];
  let waiting = 0;
  for (const c of queueOf(cardsFor(key, cards).filter((c) => !c.paused), ds)) {
    if (c.kind === 'sr' && !c.isNew) { queue.push(c); continue; }
    let ok;
    if (c.kind === 'fixed' && c.first) ok = true; // #review/first zählt nicht zum Tageslimit
    else if (c.kind === 'fixed') { ok = fixedLeft > 0; if (ok) fixedLeft--; } else {
      ok = (key === ALL ? c.decks : [key]).some((i) => left[i] > 0);
      if (ok) for (const i of c.decks) left[i] = Math.max(0, left[i] - 1);
    }
    if (!ok && bonus > 0) { bonus--; ok = true; }
    if (ok) queue.push(c); else waiting++;
  }
  return { queue, waiting };
}

function cardsFor(key, cards) {
  if (key === ALL) return cards;
  if (key === FIXED) return cards.filter((c) => c.kind === 'fixed');
  return cards.filter((c) => c.kind === 'sr' && c.decks.includes(key));
}

const isDue = (c) => !c.isNew && c.overdue >= 0;

/**
 * Bogen einer Sitzung: #review/first (einstimmen) → fällige Lernkarten (am längsten überfällig oben) → neue Karten
 * (älteste Notiz/VL zuerst, innerhalb eines Datums wie im Study-Editor) → feste Intervalle zum Ausklingen.
 */
function queueOf(cards, ds = []) {
  const time = (c) => { const n = core.get(c.path); return n ? n.date ?? n.mtime : 0; };
  const order = (c) => { const n = core.get(c.path); return n ? studyOrder(n.text) : Infinity; };
  const due = cards.filter(isDue).sort((a, b) => b.overdue - a.overdue || a.path.localeCompare(b.path, 'de'));
  // Reihenfolge neuer Karten je Stapel (`- order:`): date-asc (Standard, älteste VL zuerst), date-desc (neueste zuerst),
  // random (gemischt, pro Tag fest – Übersicht, Sitzung und „+5“ passen zusammen); innerhalb einer VL wie im Study-Editor
  const how = (c) => ds[c.decks[0]]?.order || 'date-asc';
  const rank = { 'date-asc': 0, 'date-desc': 1, random: 2 };
  const day = today();
  const fresh = cards.filter((c) => c.isNew).map((c) => ({ c, k: how(c), t: time(c), o: order(c), x: how(c) === 'random' ? mix(c.path + '|' + day) : 0 }))
    .sort((a, b) => rank[a.k] - rank[b.k]
      || (a.k === 'random' ? a.x - b.x : (a.k === 'date-desc' ? b.t - a.t : a.t - b.t) || (a.o - b.o || 0))
      || a.c.path.localeCompare(b.c.path, 'de'))
    .map((x) => x.c);
  const all = [...due, ...fresh];
  const firsts = all.filter((c) => c.first);
  const rest = all.filter((c) => !c.first);
  return [...firsts, ...rest.filter((c) => c.kind !== 'fixed'), ...rest.filter((c) => c.kind === 'fixed')];
}

/** Karten nachträglich in die Sitzung: vor die noch offenen festen Intervalle, damit die am Schluss bleiben. */
function enqueue(...cards) {
  let k = session.queue.length;
  while (k > session.index + 1 && isTail(session.queue[k - 1])) k--;
  session.queue.splice(k, 0, ...cards);
}
const isTail = (c) => c.kind === 'fixed' && !c.first && !c.practice;

/** Gleichmäßig verteilte Zahl aus einem Text (FNV-1a) – feste „Zufalls“-Reihenfolge pro Tag. */
function mix(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 0x01000193);
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12;
  return h >>> 0;
}

/* ---------- Übersicht ---------- */

function renderOverview() {
  if (session) return;
  const cfg = configNote();
  const ds = decks();
  const day = today();
  const cards = buildCards(core.list(), ds, day);
  const children = [h('header', { class: 'bar' }, h('h1', {}, 'Review'))];

  if (!core.notes.size) {
    children.push(h('p', { class: 'hint left' }, core.syncing ? 'Index wird aufgebaut …' : 'Keine Notizen.'));
    overviewView.show(children);
    return;
  }

  const entries = [];
  const st = settings();
  const fixedCount = cards.filter((c) => c.kind === 'fixed').length;
  entries.push({ key: ALL, title: 'Alle' });
  ds.forEach((d, i) => entries.push({ key: i, title: d.name, deck: d,
    sub: '#' + d.tag + (d.exam != null ? ` · 🎓 ${dayToGerman(d.exam)}` + (d.exam >= day ? ` (in ${d.exam - day} T)` : '') : '')
      + (d.newPerDay != null ? ` · ${d.newPerDay} neue/Tag` : '')
      + (d.order && d.order !== 'date-asc' ? ` · ${d.order === 'random' ? 'zufällig' : 'neueste zuerst'}` : '') }));
  if (fixedCount) entries.push({ key: FIXED, title: st.fixedName, sub: '#review/weekly · 3m · 1y …' });

  children.push(h('ul', { class: 'decks' }, ...entries.map((e) => {
    const { queue, waiting } = plan(e.key, cards, ds);
    const due = queue.filter((c) => !c.isNew).length;
    const fresh = queue.filter((c) => c.isNew).length;
    const tomorrow = cardsFor(e.key, cards).filter((c) => !c.isNew && !c.paused && c.overdue === -1).length;
    const empty = !queue.length;
    // Klausur vorbei: Stapel grau, keine eigene Sitzung mehr (#keep-Karten kommen in „Alle“ weiter dran)
    if (e.deck && examPassed(e.deck, day)) {
      const mine = cardsFor(e.key, cards);
      return bindDeckMenu(h('li', { class: 'deck-row' }, h('button', { type: 'button', class: 'deck done exam-over', disabled: true,
        title: 'Klausur vorbei: Karten mit #keep laufen in „Alle“ weiter, die übrigen sind pausiert' },
      h('div', { class: 'deck-main' }, h('div', { class: 'deck-title' }, e.title), h('div', { class: 'deck-sub' }, e.sub)),
      h('div', { class: 'deck-counts' }, h('span', { class: 'muted' }, 'Klausur vorbei'),
        h('span', { class: 'keep' }, `${mine.filter((c) => c.keep).length} ♾`),
        h('span', { class: 'muted' }, `${mine.filter((c) => c.paused).length} pausiert`)))), ui, e.deck);
    }
    // reicht das Tageslimit, um bis zur Klausur alle neuen Karten einzuführen?
    let warn = null;
    let pace = null;
    if (e.deck && e.deck.exam != null) {
      // offene Fragen zählen mit: Sie müssen auch noch gelernt werden, sobald sie bereit sind
      const ready = cardsFor(e.key, cards).filter((c) => c.isNew).length;
      const open = core.list().filter((n) => inDeck(n, e.deck) && !isConfig(n.path) && ['open', 'attention'].includes(reviewState(n.text)) && !fixedInterval(n.tags) && !srState(n.text)).length;
      const left = ready + open;
      const per = e.deck.newPerDay ?? st.newPerDay;
      const days = e.deck.exam - day;
      const what = `${left} neue übrig` + (open ? ` (${open === left ? 'alle' : open} noch nicht bereit)` : '');
      const room = Math.max(1, days - 1);
      if (left && !per) warn = `⚠ ${what}, aber 0 neue/Tag`;
      else if (left && Math.ceil(left / per) > room) warn = `⚠ ${what}: bei ${per}/Tag ${Math.ceil(left / per)} Tage, Klausur in ${days} → ${Math.ceil(left / room)}/Tag nötig`;
      else if (left) pace = `${what}: bei ${per}/Tag fertig am ${dayToGerman(day + Math.ceil(left / per) - 1).slice(0, 6)}`;
    }
    const row = h('li', { class: 'deck-row' }, h('button', {
      type: 'button', class: 'deck' + (empty ? ' done' : ''), disabled: empty,
      onclick: () => startSession(e.key, e.title),
    },
    h('div', { class: 'deck-main' },
      h('div', { class: 'deck-title' }, e.title),
      e.sub ? h('div', { class: 'deck-sub' }, e.sub) : null,
      warn ? h('div', { class: 'deck-warn' }, warn) : pace ? h('div', { class: 'deck-sub' }, pace) : null),
    h('div', { class: 'deck-counts' },
      empty ? h('span', { class: 'muted' }, tomorrow ? `morgen ${tomorrow}` : '✓') : null,
      due ? h('span', { class: 'due' }, `${due} fällig`) : null,
      fresh ? h('span', { class: 'new' }, `${fresh} neu`) : null,
      waiting ? h('span', { class: 'muted' }, `${waiting} warten`) : null)),
    empty && waiting ? h('button', { type: 'button', class: 'btn small deck-more', title: `Heute ${MORE} weitere lernen`,
      onclick: () => { addExtra(e.key, ds); renderOverview(); } }, `+${MORE}`) : null);
    return e.deck ? bindDeckMenu(row, ui, e.deck) : row;
  })));

  if (cards.some((c) => c.kind === 'sr')) children.push(forecastBox(cards, ds, day, st));
  if (cfg) children.push(limitFields(cfg, st, fixedCount), modelBox(cfg, st));

  const unseeded = cards.filter((c) => c.unseeded);
  if (unseeded.length) {
    children.push(h('div', { class: 'notice' },
      h('strong', {}, `${unseeded.length} Notiz${unseeded.length === 1 ? '' : 'en'} mit festem Intervall ohne #reviewed/…`),
      h('p', {}, 'Sie gelten als heute fällig. „Startdatum verteilen“ setzt wie das Obsidian-Snippet ein zufälliges ' +
        'Datum innerhalb des Intervalls, damit nicht alle auf einmal fällig sind.'),
      h('button', { type: 'button', class: 'btn small', onclick: () => seed(unseeded) }, 'Startdatum verteilen')));
  }

  if (!cfg) {
    children.push(h('div', { class: 'notice' },
      h('strong', {}, `Keine ${CONFIG_PATH} im Vault.`),
      h('p', {}, `Welche Notizen per Spaced Repetition wiederholt werden, steht in ${CONFIG_PATH} im obersten Ordner ` +
        'des Vaults. Jede Überschrift ist ein Stapel, darunter „- tag: #…“.'),
      h('button', { type: 'button', class: 'btn small', onclick: createConfig }, `${CONFIG_PATH} anlegen`)));
  } else {
    if (!ds.length) {
      children.push(h('p', { class: 'hint left' }, `${CONFIG_PATH} enthält noch keinen Stapel mit „tag:“.`));
    }
    children.push(h('button', { type: 'button', class: 'link', onclick: () => ui.openNote(cfg.path) }, `${CONFIG_PATH} bearbeiten`));
  }

  overviewView.show(children);
}

const FORECAST_DAYS = 30;
const FORECAST_KEY = 'review-vorschau'; // localStorage: aufgeklappt

/** Aufklappbare Vorschau: Balken je Tag, Wiederholungen und neue Karten gestapelt, 🎓 = Klausur; Antippen/Überfahren nennt die Zahlen. */
function forecastBox(cards, ds, day, st) {
  const list = forecast(cards, ds, day, FORECAST_DAYS, (d) => d.newPerDay ?? st.newPerDay);
  const max = Math.max(1, ...list.map((o) => o.due + o.fresh));
  const wd = (d) => new Date(d * 864e5).toLocaleDateString('de-DE', { weekday: 'short', timeZone: 'UTC' }).replace('.', '');
  const name = (o) => (o.day === day ? 'heute' : `${wd(o.day)} ${dayToGerman(o.day).slice(0, 6)}`);
  const text = (o) => `${name(o)}: ${o.due} ${o.due === 1 ? 'Wiederholung' : 'Wiederholungen'}, ${o.fresh} neue` + (o.exams.length ? ` · 🎓 ${o.exams.join(', ')}` : '');
  const peak = list.reduce((a, o) => (o.due + o.fresh > a.due + a.fresh ? o : a));
  const rest = `Vollster Tag – ${text(peak)}`;
  const info = h('div', { class: 'fc-info', 'aria-live': 'polite' }, rest);
  const say = (o) => { info.textContent = o ? text(o) : rest; };
  const bars = h('div', { class: 'fc-bars', onpointerleave: () => say(null) }, ...list.map((o, i) => h('button', {
    type: 'button', class: 'fc-day', 'aria-label': text(o), onpointerenter: () => say(o), onfocus: () => say(o), onclick: () => say(o),
  },
  h('span', { class: 'fc-exam' }, o.exams.length ? '🎓' : ''),
  h('span', { class: 'fc-col' },
    o.fresh ? h('span', { class: 'fc-new', style: `height: ${(o.fresh / max) * 100}%` }) : null,
    o.due ? h('span', { class: 'fc-due', style: `height: ${(o.due / max) * 100}%` }) : null),
  h('span', { class: 'fc-label' }, i % 7 === 0 ? (i ? dayToGerman(o.day).slice(0, 6) : 'heute') : ''))));
  const box = h('details', { class: 'fc-box', open: localStorage.getItem(FORECAST_KEY) === '1' },
    h('summary', {}, h('strong', {}, `Vorschau ${FORECAST_DAYS} Tage`)),
    h('div', { class: 'fc-legend' }, h('span', {}, h('i', { class: 'fc-due' }), 'Wiederholungen'), h('span', {}, h('i', { class: 'fc-new' }), 'neue Karten'), h('span', { class: 'fc-max' }, `höchstens ${max} am Tag`)),
    bars, info,
    h('p', { class: 'fc-note' }, 'Jede Karte zählt nur mit ihrem nächsten Termin. Durch neue und schwierige Karten kommen weitere Wiederholungen dazu, offene Fragen sind nicht dabei.'));
  box.addEventListener('toggle', () => { try { localStorage.setItem(FORECAST_KEY, box.open ? '1' : '0'); } catch { /* egal */ } });
  return box;
}

/** Felder „Neue Karten pro Tag“ und „Feste Intervalle pro Tag“ – schreiben in die Frontmatter von Review.md. */
function limitFields(cfg, st, fixedCount) {
  const field = (label, key, title, [min, max] = [0, 999], percent = false) => {
    const shown = percent ? Math.round(st[key] * 100) : st[key];
    const input = h('input', { type: 'number', min, max, value: shown, class: 'limit-num', 'aria-label': label });
    input.addEventListener('change', async () => {
      const n = Math.round(+input.value);
      if (!(n >= min && n <= max)) { input.value = shown; return; }
      const value = percent ? parseRetention(n) : n;
      try {
        await core.update(cfg.path, (text) => setReviewSetting(text, key, value));
      } catch (err) {
        ui.toast('Speichern fehlgeschlagen: ' + err.message, 4000);
      }
    });
    return h('label', { class: 'limit-field', title }, h('span', {}, label), input);
  };
  return h('div', { class: 'review-limits' },
    field('Neue Karten pro Tag', 'newPerDay', `Pro Stapel überschreibbar: „- new: 10“ unter dem Stapel in ${CONFIG_PATH}`),
    fixedCount ? field(`${st.fixedName} pro Tag`, 'fixedPerDay', 'Die am längsten überfälligen zuerst') : null,
    field('Ziel-Erinnerung %', 'retention', `So sicher sollst du eine Karte noch wissen, wenn sie wieder drankommt (70–99). Höher = öfter wiederholen. Pro Stapel: „- retention: 0.95“ in ${CONFIG_PATH}`, [70, 99], true),
    field('Am Klausurtag %', 'examRetention', `Mit Klausur (- exam: JJJJ-MM-TT unter dem Stapel): so sicher soll jede Karte am Klausurtag sitzen – schwächere kommen kurz davor noch einmal. Pro Stapel: „- exam-retention: 0.97“`, [70, 99], true));
}

/* ---------- Modell auf die eigenen Bewertungen trainieren ---------- */

let training = null; // { running, progress, result, error, reviews } – bleibt über Neuzeichnen der Übersicht erhalten

/** Alle gespeicherten Bewertungen (auch erste und am selben Tag), nur für die Anzeige. */
function loggedReviews() {
  return core.list().filter((n) => !isConfig(n.path) && n.text.includes('fsrs-log:'))
    .reduce((k, n) => k + reviewLog(n.text).filter((x) => x.grade > 0).length, 0);
}

function trainingData() {
  const logs = core.list().filter((n) => !isConfig(n.path) && n.text.includes('fsrs-log:')).map((n) => reviewLog(n.text));
  return buildDataset(logs);
}

/** Kasten „Modell“: Stand, Knopf „Trainieren“, danach Vergleich alt → neu und Übernehmen. */
function modelBox(cfg, st) {
  const seqs = trainingData();
  const n = countReviews(seqs);
  const all = loggedReviews();
  const own = !!st.weights;
  const head = h('div', { class: 'model-head' }, h('strong', {}, '🧠 Modell'),
    h('span', { class: 'muted' }, own ? `eigene Gewichte${st.trained ? ` (${st.trained})` : ''}` : 'FSRS-6 Standard'));
  const parts = [head];
  if (training?.running) {
    parts.push(h('div', { class: 'model-progress' }, h('span', { style: `width: ${Math.round(training.progress * 100)}%` })),
      h('div', { class: 'muted small' }, `Trainiert auf ${training.reviews} Bewertungen …`));
  } else if (training?.result) {
    parts.push(trainingResult(cfg, st, training.result));
  } else {
    if (training?.error) parts.push(h('div', { class: 'model-err' }, training.error));
    parts.push(h('p', { class: 'muted small' }, n < MIN_REVIEWS
      ? `${n} Wiederholungen im Verlauf (fsrs-log)${all > n ? ` – dazu ${all - n} erste Bewertungen bzw. am selben Tag, die zählen erst, wenn die Karte an einem späteren Tag wiederkommt` : ''}. Training ab ${MIN_REVIEWS}, verlässlich ab etwa ${GOOD_REVIEWS}.`
      : `${n} Bewertungen im Verlauf.` + (n < GOOD_REVIEWS ? ` Verlässlich ab etwa ${GOOD_REVIEWS} – bis dahin bleibt das Ergebnis nah am Standard.` : '')
        + ' Das Training rechnet nur hier im Browser und ändert erst etwas, wenn du es übernimmst.'),
    h('div', { class: 'btn-row' },
      h('button', { type: 'button', class: 'btn small', disabled: n < MIN_REVIEWS, onclick: () => startTraining(seqs, st) }, 'Auf meine Bewertungen trainieren'),
      own ? h('button', { type: 'button', class: 'link', onclick: () => applyWeights(cfg, null, null) }, 'Zurück zum Standard') : null));
  }
  return h('div', { class: 'model-box' }, ...parts);
}

async function startTraining(seqs, st) {
  training = { running: true, progress: 0, reviews: countReviews(seqs) };
  renderOverview();
  let last = 0;
  try {
    const result = await train(seqs, {
      current: st.weights || WEIGHTS,
      onProgress: (p) => { training.progress = p; if (Date.now() - last > 150) { last = Date.now(); renderOverview(); } },
    });
    training = { result: { ...result, old: st.weights || WEIGHTS, retention: st.retention } };
  } catch (err) {
    training = { error: 'Training fehlgeschlagen: ' + err.message };
  }
  renderOverview();
}

const fmtW = (x) => (Math.abs(x) >= 10 ? x.toFixed(1) : Math.abs(x) >= 1 ? x.toFixed(2) : x.toFixed(3)).replace('.', ',');
const days = (list) => list.map((d) => (d >= 365 ? `${(d / 365).toFixed(1).replace('.', ',')} J` : `${d}`)).join(' → ');

/** Ergebnis: Güte vorher/nachher, Wirkung in Tagen, Gewichte mit Bedeutung (alt → neu). */
function trainingResult(cfg, st, r) {
  const { before, after, old, weights } = r;
  const better = after.logloss < before.logloss;
  const ret = r.retention;
  const effect = [['immer „Gut“', 3, 5], ['immer „Leicht“', 4, 4], ['immer „Schwer“', 2, 5]].map(([label, g, k]) =>
    h('tr', {}, h('td', {}, label), h('td', {}, days(chain(old, g, k, ret))), h('td', {}, days(chain(weights, g, k, ret)))));
  const rows = [];
  for (const [group, idx] of WEIGHT_GROUPS) {
    rows.push(h('tr', { class: 'grp' }, h('td', { colspan: 4 }, group)));
    for (const i of idx) {
      const d = old[i] ? (weights[i] - old[i]) / Math.abs(old[i]) : 0;
      const big = Math.abs(d) >= 0.2;
      rows.push(h('tr', { class: big ? 'big' : '' },
        h('td', { title: `w${i}` }, WEIGHT_INFO[i][0]),
        h('td', { class: 'num' }, fmtW(old[i])), h('td', { class: 'num' }, fmtW(weights[i])),
        h('td', { class: 'num ' + (d > 0.005 ? 'up' : d < -0.005 ? 'down' : '') }, Math.abs(d) < 0.005 ? '·' : `${d > 0 ? '+' : ''}${Math.round(d * 100)} %`)));
    }
  }
  return h('div', { class: 'model-result' },
    h('p', {}, `Trainiert auf ${r.reviews} Bewertungen${r.filtered ? ` (${r.filtered} davon als Ausreißer ausgelassen)` : ''}. `,
      h('strong', {}, better ? `Vorhersage um ${(((before.logloss - after.logloss) / before.logloss) * 100).toFixed(1).replace('.', ',')} % genauer` : 'Keine Verbesserung'),
      ` (Log-Loss ${before.logloss.toFixed(3)} → ${after.logloss.toFixed(3)}). Gewusst hast du ${pct(after.actual)}; vorhergesagt waren bisher ${pct(before.predicted)}, jetzt ${pct(after.predicted)}.`),
    h('table', { class: 'model-table effect' },
      h('tr', {}, h('th', {}, `Abstände in Tagen (Ziel ${pct(ret)})`), h('th', {}, 'bisher'), h('th', {}, 'neu')), ...effect),
    h('details', { class: 'model-weights' }, h('summary', {}, 'Die 21 Gewichte im Einzelnen'),
      h('table', { class: 'model-table' }, h('tr', {}, h('th', {}, 'Gewicht'), h('th', {}, 'bisher'), h('th', {}, 'neu'), h('th', {}, '')), ...rows)),
    h('div', { class: 'btn-row' },
      h('button', { type: 'button', class: 'btn small', onclick: () => { training = null; renderOverview(); } }, 'Verwerfen'),
      h('button', { type: 'button', class: 'btn small primary', disabled: !better,
        onclick: () => applyWeights(cfg, weights, `${dayToIso(today())}, ${r.reviews} Bewertungen`) }, 'Übernehmen')));
}

async function applyWeights(cfg, weights, info) {
  if (!weights && !confirm('Eigene Gewichte entfernen und zum FSRS-Standard zurück?')) return;
  try {
    await core.update(cfg.path, (text) => setReviewSetting(setReviewSetting(text, 'weights', weights), 'trained', info));
    training = null;
    ui.toast(weights ? 'Neue Gewichte übernommen – gelten ab der nächsten Bewertung' : 'Zurück zum FSRS-Standard');
  } catch (err) {
    ui.toast('Speichern fehlgeschlagen: ' + err.message, 4000);
  }
  renderOverview();
}

async function createConfig() {
  try {
    await core.create(CONFIG_PATH, CONFIG_TEMPLATE);
    ui.openNote(CONFIG_PATH);
  } catch (err) {
    ui.toast('Konnte nicht anlegen: ' + err.message, 4000);
  }
}

async function seed(cards) {
  if (!confirm(`${cards.length} Datei(en) bekommen einen #reviewed/…-Tag. Fortfahren?`)) return;
  const day = today();
  let ok = 0;
  for (const c of cards) {
    try {
      await core.update(c.path, (text) => setReviewed(text, seedDay(c.interval, day)));
      ok++;
    } catch (err) {
      ui.toast(`${c.path}: ${err.message}`, 4000);
      if (err.name === 'NotAllowedError') break;
    }
  }
  ui.toast(`${ok} Datei(en) aktualisiert.`);
  renderOverview();
}

/* ---------- Speichern im Hintergrund ---------- */

// Bewertungen (und Aussortieren) werden der Reihe nach im Hintergrund geschrieben – die nächste Karte kommt sofort.
// Was davon abhängt (Rückgängig, Umbenennen, Aufteilen, neue Sitzung), wartet vorher mit writesIdle().
let writeChain = Promise.resolve();
let pendingWrites = 0;
let failedWrites = []; // [{ entry, fn, title, error }]

/**
 * Hängt eine Änderung an die Schreib-Warteschlange: `fn(aktueller Text) → neuer Text` läuft auf dem frischen Stand der
 * Datei `entry.path` (Pfad zur Ausführungszeit – Umbenennen zieht ihn nach). Danach stehen in entry.before/after die
 * tatsächlichen Texte (für Rückgängig); entry.write ist ein Promise → true/false.
 */
function queueWrite(entry, fn, title) {
  pendingWrites++;
  saveState();
  entry.write = writeChain.then(() => withTimeout(core.update(entry.path, (text) => {
    const out = fn(text);
    entry.before = text;
    entry.after = out;
    return out;
  }), 30000, 'Speichern'))
    .then(() => true, (err) => {
      failedWrites.push({ entry, fn, title, error: err.message });
      ui.toast(`„${title}?“ nicht gespeichert: ${err.message}`, 5000);
      return false;
    })
    .finally(() => { pendingWrites--; saveState(); });
  writeChain = entry.write;
  return entry.write;
}

/** Wartet, bis alle Hintergrund-Schreibvorgänge durch sind. */
const writesIdle = () => writeChain;

/** Fehlgeschlagene Schreibvorgänge erneut versuchen. */
function retryWrites() {
  const list = failedWrites;
  failedWrites = [];
  for (const f of list) queueWrite(f.entry, f.fn, f.title);
  saveState();
}

/** Anzeige in der Kopfzeile: „speichert …“ bzw. „⚠ N nicht gespeichert“ (antippen = nochmal). */
function saveState() {
  const el = sessionEl?.querySelector('.review-save-state');
  if (!el) return;
  if (failedWrites.length) {
    el.replaceChildren(h('button', { type: 'button', class: 'link save-failed', title: failedWrites.map((f) => f.title + ': ' + f.error).join('\n'),
      onclick: retryWrites }, `⚠ ${failedWrites.length} nicht gespeichert – nochmal`));
  } else {
    el.replaceChildren(pendingWrites ? h('span', { class: 'save-pending', title: 'Bewertungen werden gespeichert' }, '●') : '');
  }
}

/* ---------- Sitzung ---------- */

async function startSession(key, title) {
  if (pendingWrites) await writesIdle(); // sonst käme eine gerade bewertete Karte noch einmal
  const { queue } = plan(key, buildCards(core.list(), decks(), today()));
  if (!queue.length) return;
  session = { key, title, queue, index: 0, revealed: false, answering: false, editingInterval: false, renaming: false, history: [], rated: 0, examDone: 0 };
  overviewEl.hidden = true;
  sessionEl.hidden = false;
  syncCalm();
  history.pushState({ review: true }, '');
  window.scrollTo(0, 0);
  renderCard();
}

/** „+5 weitere“ am Ende einer Sitzung: Limit für heute erhöhen und die nächsten Karten anhängen. */
async function more() {
  if (!session || busy) return;
  await writesIdle(); // gerade Bewertete zählen schon (sr-start / #reviewed)
  addExtra(session.key, decks());
  const have = new Set(session.queue.map((c) => c.path));
  const add = plan(session.key, buildCards(core.list(), decks(), today())).queue.filter((c) => !have.has(c.path));
  if (!add.length) { ui.toast('Keine weiteren Karten'); renderCard(); return; }
  enqueue(...add);
  renderCard();
}

function endSession() {
  session = null;
  clearUrls();
  sessionEl.hidden = true;
  sessionEl.replaceChildren();
  overviewEl.hidden = false;
  syncCalm();
  renderOverview();
}

function leave() {
  if (history.state && history.state.review) history.back(); // popstate beendet die Sitzung
  else endSession();
}

function clearUrls() {
  for (const u of objectUrls) URL.revokeObjectURL(u);
  objectUrls = [];
}

const current = () => session && session.queue[session.index];

const overdueText = (days) => `🔥 ${days} Tag${days === 1 ? '' : 'e'} überfällig`;

function badge(card) {
  if (card.kind === 'fixed') {
    let status;
    if (card.unseeded) status = 'noch nie';
    else if (card.overdue > 0) status = overdueText(card.overdue);
    else if (card.overdue === 0) status = 'heute fällig';
    else status = `fällig am ${dayToGerman(card.due)}`; // nach einer Intervall-Änderung in der Sitzung
    return h('div', { class: 'card-badge' },
      h('button', {
        type: 'button', class: 'interval-chip' + (session.editingInterval ? ' on' : ''),
        'aria-expanded': String(session.editingInterval), title: 'Intervall ändern',
        onclick: () => { session.editingInterval = !session.editingInterval; renderCard(); },
      }, `📅 ${formatFixed(card.interval)} ✎`),
      ' · ' + status);
  }
  if (card.practice) return h('div', { class: 'card-badge' }, '🔁 nochmal – gewusst?');
  let text = card.isNew ? '✨ neu' : card.overdue > 0 ? overdueText(card.overdue) : '🔔 heute fällig';
  const note = core.get(card.path);
  const st = note && srState(note.text);
  if (st) {
    const day = today();
    const { exam } = cardOpts(card, day);
    text += ` · 🧠 ${pct(recall(st, day))}` + (exam ? ` · 🎓 ${dayToGerman(exam.day)}: ${pct(recall(st, exam.day))}` : '');
    return h('div', { class: 'card-badge', title: 'Geschätzte Wahrscheinlichkeit, dass du die Antwort jetzt weißt' + (exam ? ' bzw. am Klausurtag (ohne weitere Wiederholung)' : '') }, text);
  }
  return h('div', { class: 'card-badge' }, text);
}

/** Auswahl für das feste Intervall: häufige Werte als Chips, dazu Zahl + Einheit frei. */
function intervalPicker(card) {
  const num = h('input', {
    type: 'number', min: 1, max: 999, value: card.interval.n, class: 'interval-num', 'aria-label': 'Anzahl',
  });
  const unit = h('select', { class: 'interval-unit', 'aria-label': 'Einheit' },
    ...Object.entries(UNIT_NAMES).map(([u, name]) => h('option', { value: u, selected: u === card.interval.unit }, name)));
  const custom = () => {
    const n = Math.round(+num.value);
    if (!(n >= 1 && n <= 999)) { ui.toast('Bitte eine Zahl von 1 bis 999.'); return; }
    changeInterval({ n, unit: unit.value });
  };
  num.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); custom(); } });
  return h('div', { class: 'interval-picker' },
    h('div', { class: 'picks' }, ...INTERVAL_PRESETS.map((iv) => h('button', {
      type: 'button', class: 'chip' + (sameInterval(iv, card.interval) ? ' on' : ''),
      title: '#review/' + intervalTag(iv), onclick: () => changeInterval(iv),
    }, formatIntervalShort(iv)))),
    h('div', { class: 'interval-custom' }, 'alle', num, unit,
      h('button', { type: 'button', class: 'btn small', onclick: custom }, 'Setzen')));
}

function mdContext(path) {
  return {
    openNote: (target) => {
      const want = target.toLowerCase().replace(/\.md$/, '');
      const notes = core.list();
      const hit = notes.find((n) => n.path.toLowerCase().replace(/\.md$/, '') === want)
        || notes.filter((n) => n.nameLower === want.split('/').at(-1)).sort((a, b) => a.path.length - b.path.length)[0];
      // im Nebenfenster öffnen – Zurück, × oder Esc führt genau an dieselbe Stelle im Review zurück
      if (hit) openPeek(ui, hit, { label: 'Verlinkt' }); else ui.toast(`„${target}“ nicht gefunden`);
    },
    resolveImage: async (link) => {
      if (!(await core.hasPermission())) throw new Error('kein Zugriff');
      const p = await core.resolveAttachment(link, path);
      if (!p) return null;
      const url = await core.fileUrl(p);
      objectUrls.push(url);
      return url;
    },
  };
}

/* ---------- Ringe, Aufdecken Schritt für Schritt, Bilanz ---------- */

const wasNew = (c) => !!(c.isNew || c.wasNew);
/** Wiederholung (keine neue Karte, kein festes Intervall): Antwort als Gerüst, Punkt für Punkt aufdecken. */
const stepMode = (c) => c.kind === 'sr' && !wasNew(c);

/** Erledigt/gesamt je Ring: außen Wiederholungen (inkl. feste Intervalle), innen neue Karten. */
function ringStats() {
  const s = { rev: [0, 0], new: [0, 0] };
  session.queue.forEach((c, i) => { const k = wasNew(c) ? 'new' : 'rev'; s[k][1]++; if (i < session.index) s[k][0]++; });
  return s;
}

function ringSvg(list, full) {
  return '<svg viewBox="0 0 40 40" aria-hidden="true">' + list.map(([k, , r]) => {
    const c = (2 * Math.PI * r).toFixed(2);
    return `<circle class="ring-track" cx="20" cy="20" r="${r}"/><circle class="ring-arc ${k}" cx="20" cy="20" r="${r}" stroke-dasharray="${c}" style="stroke-dashoffset:${full ? 0 : c}"/>`;
  }).join('') + '</svg>';
}

function ringList(s) {
  const both = s.rev[1] && s.new[1];
  return [['rev', s.rev, 17], ['new', s.new, both ? 11 : 17]].filter(([, [, t]]) => t);
}

/** Fortschritt oben rechts: zwei Ringe, in der Mitte die Anzahl übrig. Bewegt sich vom vorigen Stand aus. */
function ringsEl() {
  const s = ringStats();
  const list = ringList(s);
  const left = session.queue.length - session.index;
  const el = h('span', { class: 'rings', title: `${session.index + 1} / ${session.queue.length}` +
    (s.rev[1] ? ` · Wiederholungen ${s.rev[0]}/${s.rev[1]}` : '') + (s.new[1] ? ` · neu ${s.new[0]}/${s.new[1]}` : '') });
  el.innerHTML = ringSvg(list) + `<span class="rings-n">${left}</span>`;
  const prev = session.ringOff || {};
  const next = {};
  el.querySelectorAll('.ring-arc').forEach((a, i) => {
    const [k, [d, t], r] = list[i];
    const c = 2 * Math.PI * r;
    next[k] = c * (1 - d / t);
    a.style.strokeDashoffset = prev[k] ?? c;
  });
  session.ringOff = next;
  requestAnimationFrame(() => requestAnimationFrame(() => el.querySelectorAll('.ring-arc').forEach((a, i) => { a.style.strokeDashoffset = next[list[i][0]]; })));
  if (left <= 3 && session.queue.length > 3) el.classList.add('final');
  return el;
}

/** Endspurt: bei den letzten 3 Karten. */
function endspurt() {
  const left = session.queue.length - session.index;
  if (left > 3 || session.queue.length <= 3) return null;
  return h('div', { class: 'endspurt' }, `🏁 Noch ${left} – fast geschafft`,
    h('span', { class: 'pips' }, ...[0, 1, 2].map((k) => h('i', { class: k < 3 - left ? 'on' : '' }))));
}

/** Rückseite in Blöcke teilen (Stichpunkt samt Unterpunkten, Absatz, Bild, Tabelle …), jeder mit Gerüst-Balken. */
function makeSteps(backEl) {
  const md = backEl.querySelector('.md');
  if (!md) return [];
  const blocks = [];
  for (const ch of [...md.children]) {
    if (/^(UL|OL)$/.test(ch.tagName)) {
      for (const li of [...ch.children].filter((x) => x.tagName === 'LI')) {
        const cont = h('div', { class: 'step-cont' }, ...li.childNodes);
        li.classList.add('step-blk');
        li.append(stepBars(cont), cont);
        blocks.push(li);
      }
    } else {
      const blk = h('div', { class: 'step-blk' });
      ch.replaceWith(blk);
      ch.classList.add('step-cont');
      blk.append(stepBars(ch), ch);
      blocks.push(blk);
    }
  }
  return blocks;
}

/** Geschwärzte Form eines Blocks: ein Balken je Wort (Länge ≈ Wortlänge), Fettes dunkler, Bilder als 🖼. */
function stepBars(node) {
  const out = [];
  let words = 0;
  const walk = (n, bold) => {
    if (words > 40) return;
    if (n.nodeType === 3) {
      for (const w of n.textContent.split(/\s+/)) if (w && words++ <= 40) out.push(h('i', { class: bold ? 'b' : '', style: `width:${Math.min(84, 4 + w.length * 6)}px` }));
      return;
    }
    if (n.nodeType !== 1) return;
    if (n.tagName === 'IMG' || n.classList.contains('md-img-wrap')) { out.push(h('span', { class: 'step-pic' }, '🖼')); return; }
    if (n.tagName === 'UL' || n.tagName === 'OL') { out.push(h('br')); }
    const b = bold || /^(STRONG|B|MARK)$/.test(n.tagName);
    for (const c of n.childNodes) walk(c, b);
  };
  walk(node, false);
  if (!out.length) out.push(h('i', { style: 'width:60px' }));
  return h('span', { class: 'step-bars', 'aria-hidden': 'true' }, ...out);
}

/** Nächsten Block (bzw. alle) aufdecken; sind alle offen, erscheinen die Bewertungs-Knöpfe. */
function stepNext(all) {
  const st = session?.steps;
  if (!st || session.revealed) return;
  const hidden = st.blocks.filter((b) => b.classList.contains('step-hidden'));
  for (const b of all ? hidden : hidden.slice(0, 1)) { b.classList.remove('step-hidden'); b.classList.add('step-in'); }
  session.step = st.blocks.length - hidden.length + (all ? hidden.length : Math.min(1, hidden.length));
  if (session.step >= st.blocks.length) {
    session.revealed = true;
    session.allShownAt = performance.now();
    st.rest.hidden = false;
    st.allBtn.remove();
    st.hint.remove();
  }
}

/** Neue Karte: vor dem Aufdecken einschätzen (nur für diese Sitzung, für „Überraschung!“ und die Bilanz). */
function confRow() {
  const pick = (c) => { session.conf = c; reveal(); };
  return h('div', { class: 'conf-row' },
    h('div', { class: 'conf-btns' },
      h('button', { type: 'button', class: 'btn conf-sure', onclick: () => pick('sure') }, '🎯 Weiß ich sicher'),
      h('button', { type: 'button', class: 'btn conf-guess', onclick: () => pick('guess') }, '🤔 Eher geraten')),
    h('button', { type: 'button', class: 'link conf-skip', onclick: reveal }, 'einfach zeigen'));
}

const fmtGain = (d, short) => (d >= 365 ? `${(d / 365).toFixed(1).replace('.', ',')} J${short ? '' : 'ahre'}` : `${Math.round(d)} ${short ? 'T' : 'Tage'}`);
const sessionGain = () => (session?.history || []).reduce((s, e) => s + (e.stat?.gain || 0), 0);

/** Bilanz am Ende: Ring groß in der Mitte, Zahlen, was du nicht konntest. */
function summaryEl(waiting) {
  const rated = session.history.filter((e) => e.rated && e.stat);
  const firsts = rated.filter((e) => e.stat.sr);
  const ok = firsts.filter((e) => e.stat.ok).length;
  const fresh = rated.filter((e) => e.stat.isNew).length;
  const gain = rated.reduce((s, e) => s + (e.stat.gain || 0), 0);
  const seen = new Set();
  const missed = rated.filter((e) => e.stat.again && !seen.has(e.path) && seen.add(e.path));
  const s = ringStats();
  const ring = h('div', { class: 'hero-ring' });
  ring.innerHTML = ringSvg(ringList(s), true) + '<span class="hero-check">✓</span>';
  const tile = (n, label, fmt) => { const b = h('b', {}, '0'); return { el: h('div', {}, b, h('span', {}, label)), b, n, fmt }; };
  const tiles = [tile(session.rated, 'Karten'), tile(fresh, 'neu'), tile(firsts.length ? Math.round((ok / firsts.length) * 100) : 0, 'gewusst', (x) => x + ' %'),
    tile(gain, 'gesichert', (x) => fmtGain(x, true))];
  const conf = { sure: [0, 0], guess: [0, 0] };
  for (const e of firsts) if (e.stat.conf) { conf[e.stat.conf][1]++; if (e.stat.ok) conf[e.stat.conf][0]++; }
  const body = h('div', { class: 'sum-body' },
    h('h2', { class: 'sum-title' }, waiting ? 'Für heute geschafft' : 'Alles geschafft'),
    h('div', { class: 'sum-tiles' }, ...tiles.map((t) => t.el)),
    conf.sure[1] || conf.guess[1] ? h('p', { class: 'sum-conf' },
      conf.sure[1] ? `🎯 sicher: ${conf.sure[0]} von ${conf.sure[1]} gewusst` : null, conf.sure[1] && conf.guess[1] ? ' · ' : null,
      conf.guess[1] ? `🤔 geraten: ${conf.guess[0]} von ${conf.guess[1]}` : null) : null,
    session.examDone ? h('p', { class: 'hint exam-done' }, `🎓 ${session.examDone} Karte${session.examDone === 1 ? '' : 'n'} bis zur Klausur abgeschlossen`) : null,
    missed.length ? h('div', { class: 'sum-missed' }, h('h3', {}, 'Das konntest du heute nicht'),
      h('ul', {}, ...missed.map((e) => h('li', {}, h('button', { type: 'button', class: 'link', onclick: () => ui.openNote(e.path) }, e.stat.title + '?'))))) : null,
    rewardEl(),
    waiting ? h('p', { class: 'hint' }, `${waiting} neue warten noch.`) : null,
    waiting ? h('button', { type: 'button', class: 'btn', onclick: more }, `+${MORE} weitere lernen`) : null,
    h('button', { type: 'button', class: waiting ? 'link' : 'btn', onclick: leave }, 'Zurück zur Übersicht'));
  return { el: h('div', { class: 'review-summary' }, ring, body), ring, counters: tiles };
}

/** 🎁 Belohnung unter der Bilanz: eine #meditation-Karte (höchstens einmal am Tag), „↻ andere“ nimmt die nächste. */
function rewardEl() {
  const list = meditationQueue(core.list(), today());
  if (!list.length) return null;
  let i = 0;
  const box = h('div', { class: 'reward' });
  const draw = () => {
    const n = list[i % list.length];
    box.replaceChildren(
      h('div', { class: 'reward-head' }, '🎁 Deine Belohnung'),
      h('button', { type: 'button', class: 'reward-q', onclick: () => start(n) }, n.title + '?'),
      h('div', { class: 'reward-row' },
        h('button', { type: 'button', class: 'btn small', onclick: () => start(n) }, '▶ Beginnen'),
        list.length > 1 ? h('button', { type: 'button', class: 'link', onclick: () => { i++; draw(); } }, '↻ andere') : null));
  };
  const start = (n) => openMeditation(core.get(n.path) || n, { core, ctx: mdContext(n.path), toast: ui.toast,
    onDone: (saved) => { if (saved) box.replaceChildren(h('div', { class: 'reward-head' }, '🎁 Belohnung genossen ✓')); } });
  draw();
  return box;
}

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Ring fliegt von oben rechts in die Mitte, dann Zahlen hochzählen und Konfetti. */
function celebrate(from, ring, el, counters) {
  const count = () => counters.forEach((t) => {
    const fmt = t.fmt || String;
    if (reducedMotion()) { t.b.textContent = fmt(t.n); return; }
    const t0 = performance.now();
    const f = (now) => { const k = Math.min(1, (now - t0) / 900); t.b.textContent = fmt(Math.round(t.n * (1 - (1 - k) ** 3))); if (k < 1) requestAnimationFrame(f); };
    requestAnimationFrame(f);
  });
  if (reducedMotion()) { count(); return; }
  if (from && from.width) {
    const to = ring.getBoundingClientRect();
    ring.style.transition = 'none';
    ring.style.transform = `translate(${from.left + from.width / 2 - (to.left + to.width / 2)}px, ${from.top + from.height / 2 - (to.top + to.height / 2)}px) scale(${from.width / to.width})`;
    ring.getBoundingClientRect();
    ring.style.transition = '';
    ring.classList.add('flying');
    ring.style.transform = '';
  }
  el.classList.add('hero');
  setTimeout(count, 650);
  setTimeout(confetti, 900);
}

function confetti() {
  const box = h('div', { class: 'confetti', 'aria-hidden': 'true' });
  const cols = ['--yellow', '--orange', '--magenta', '--violet', '--accent', '--cyan', '--green'];
  for (let k = 0; k < 48; k++) {
    box.append(h('i', { style: `left:${Math.random() * 100}%;background:var(${cols[k % cols.length]});--dx:${(Math.random() - 0.5) * 120}px;--r:${Math.random() * 600}deg;` +
      `animation-duration:${1.7 + Math.random() * 1.3}s;animation-delay:${Math.random() * 0.35}s;${k % 3 ? '' : 'border-radius:50%;'}` }));
  }
  document.body.append(box);
  setTimeout(() => box.remove(), 3800);
}

/** Kurze Einblendung oben (Überraschung, Meilenstein). */
function popNote(text, cls = '', ms = 2600) {
  document.querySelectorAll('.pop-note').forEach((x) => x.remove()); // nie zwei übereinander
  const el = h('div', { class: 'pop-note ' + cls, role: 'status' }, ...[].concat(text));
  document.body.append(el);
  setTimeout(() => el.remove(), ms);
}

/* ---------- Ruhe-Modus (👁): farblos, echtes Schwarz – nur während einer Review-Sitzung ---------- */
const CALM_KEY = 'review-calm';
function calmOn() { try { return localStorage.getItem(CALM_KEY) === '1'; } catch { return false; } }
/** data-calm am <html> setzen, solange eine Sitzung im sichtbaren Review-Tab läuft (der Editor darüber bleibt ruhig). */
function syncCalm() {
  const on = calmOn() && !!session && !!root && !root.hidden && !sessionEl.hidden;
  const was = document.documentElement.hasAttribute('data-calm');
  if (on === was) return;
  document.documentElement.toggleAttribute('data-calm', on);
  if (on) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#000000');
  else applyTheme();
}
function toggleCalm() {
  const on = !calmOn();
  try { if (on) localStorage.setItem(CALM_KEY, '1'); else localStorage.removeItem(CALM_KEY); } catch { /* egal */ }
  syncCalm();
  const b = sessionEl.querySelector('.calm-btn');
  if (b) { b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }
}

const MILESTONES = [[730, '⭐', '2 Jahre'], [365, '🏔', '1 Jahr'], [90, '🌳', '3 Monate']];

function renderCard() {
  clearUrls();
  if (!session) return;
  const card = current();
  const header = h('header', { class: 'bar' },
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Zurück', onclick: leave }, '←'),
    h('h1', { class: 'ellipsis' }, session.title),
    h('span', { class: 'review-save-state' }),
    card && sessionGain() >= 1 ? h('span', { class: 'gain-chip', title: 'Heute gesichert: so viel länger hältst du deine Karten zusammen (FSRS-Stabilität)' }, `🧠 +${fmtGain(sessionGain(), true)}`) : null,
    card ? ringsEl() : null,
    h('button', { type: 'button', class: 'icon-btn calm-btn' + (calmOn() ? ' on' : ''), 'aria-pressed': String(calmOn()),
      'aria-label': 'Ruhe-Modus (farblos)', title: 'Ruhe-Modus: farblos, schwarz', onclick: toggleCalm }, '👁'),
    card && ui.prompts ? h('button', { type: 'button', class: 'icon-btn review-ai', 'aria-label': 'KI zu dieser Karte', title: 'KI zu dieser Karte',
      onclick: (e) => openAI(e.currentTarget.getBoundingClientRect()) }, '✦') : null);

  if (!card) {
    const from = sessionEl.querySelector('.bar .rings')?.getBoundingClientRect();
    const waiting = plan(session.key, buildCards(core.list(), decks(), today())).waiting;
    const { el, ring, counters } = summaryEl(waiting);
    sessionEl.replaceChildren(header, el, actions(null));
    saveState();
    celebrate(from, ring, el, counters);
    return;
  }

  const note = core.get(card.path);
  if (!note) { // inzwischen gelöscht oder umbenannt
    session.queue.splice(session.index, 1);
    renderCard();
    return;
  }

  const ctx = mdContext(note.path);
  const { back } = splitAnswers(cardBody(note.text));
  const { rest: answers, count } = readAsks(note.text); // ohne die Fragen an Claude, die stehen im Chat
  const parts = [
    header,
    endspurt(),
    deckLabel(card),
    badge(card),
    session.renaming ? renameBox(card, note) : h('div', { class: 'card-front-row' },
      h('button', { type: 'button', class: 'card-front', onclick: () => ui.openNote(note.path),
        oncontextmenu: (e) => { e.preventDefault(); cardMenu(card, note, { left: e.clientX, top: e.clientY, bottom: e.clientY }); } }, note.title + '?'),
      h('button', { type: 'button', class: 'icon-btn card-rename', 'aria-label': 'Karte bearbeiten oder aufteilen', title: 'Karte bearbeiten oder in mehrere aufteilen (Lernstand bleibt)',
        onclick: () => splitByHand(card) }, '✎')),
  ];
  const expected = expectedItems(note.tags); // #n/4: so viele Punkte soll die Antwort haben
  if (expected) parts.push(h('div', { class: 'card-expected' }, `${expected} Punkte erwartet`));
  if (card.kind === 'fixed' && session.editingInterval) parts.splice(2, 0, intervalPicker(card));
  if (note.path.includes('/')) parts.push(h('div', { class: 'card-path' }, note.path.slice(0, note.path.lastIndexOf('/'))));

  if (session.answering) parts.push(answerBox(note, expected));
  else parts.push(h('button', { type: 'button', class: 'link accent', onclick: () => { session.answering = true; renderCard(); } }, '✍️ Antwort notieren'));

  const stepped = stepMode(card);
  session.steps = null;
  if (!session.revealed && !stepped) {
    parts.push(card.isNew && card.kind === 'sr' ? confRow() : h('button', { type: 'button', class: 'btn reveal', onclick: reveal }, 'Antwort zeigen'));
  } else {
    const backEl = h('div', { class: 'card-back' + (stepped ? ' stepped' : ''), title: 'Doppelklick: bearbeiten',
      ondblclick: (e) => {
        if (e.target.closest('a, button, input, textarea, summary')) return;
        if (!session.revealed || performance.now() - (session.allShownAt || 0) < 700) return; // Doppeltippen zum Aufdecken
        getSelection()?.removeAllRanges(); ui.openNote(card.path);
      } }, back.trim() ? renderMarkdown(back, ctx) : h('p', { class: 'hint left' }, '(leer)'));
    if (session.conf && card.isNew) parts.push(h('div', { class: 'conf-chosen' }, session.conf === 'sure' ? '🎯 sicher getippt' : '🤔 geraten getippt'));
    parts.push(backEl);
    const after = [];
    if (count) {
      after.push(h('details', { class: 'answers' },
        h('summary', {}, `Deine Antworten (${count})`),
        renderMarkdown(answers.replace(/^::(\d{2}\.\d{2}\.\d{4})::\s*$/gm, '#### $1'), ctx)));
    }
    if (session.chat?.path !== card.path) session.chat = { path: card.path, open: false };
    after.push(reviewChat(ui, note, ctx, session.chat, renderCard), backlinkBox(note), relatedBox(note));
    after.push(ratingRow(card, note));
    if (stepped && !session.revealed) {
      const blocks = makeSteps(backEl);
      blocks.forEach((b, i) => { if (i >= (session.step || 0)) b.classList.add('step-hidden'); });
      const rest = h('div', { class: 'step-after', hidden: true }, ...after);
      const allBtn = h('button', { type: 'button', class: 'btn reveal step-all', onclick: () => stepNext(true) }, 'Alles zeigen');
      const hint = h('div', { class: 'step-hint' }, 'Tippen: nächster Punkt · doppelt tippen: alle');
      parts.push(hint, rest, allBtn);
      session.steps = { blocks, rest, allBtn, hint };
      if ((session.step || 0) >= blocks.length) { // leer oder nur Text ohne Blöcke
        session.revealed = true; rest.hidden = false; allBtn.remove(); hint.remove();
      }
    } else parts.push(...after);
  }
  // alles außer Kopfzeile und Knöpfen im Rahmen: golden, solange eine #keep-Karte ihre Klausur noch vor sich hat
  const frame = h('div', { class: 'card-frame' + (card.keep && examAhead(card) ? ' gold' : '') }, ...parts.slice(1).filter(Boolean));
  sessionEl.replaceChildren(header, frame, actions(card));
  saveState();
  // Bilder der aktuellen und der nächsten Karte schon suchen, bevor die Rückseite aufgedeckt wird
  prefetchImages(card.path);
  const next = session.queue[session.index + 1];
  if (next) prefetchImages(next.path);
}

const IMG_LINK_RE = /!\[\[([^\]|#]+)[^\]]*\]\]|!\[[^\]]*\]\(<?([^)\s>]+)/g;
const prefetched = new Set();

/** Sucht die Bilder einer Notiz im Hintergrund (Pfad bleibt gemerkt), damit die Rückseite sie sofort zeigt. */
function prefetchImages(path) {
  const note = core.get(path);
  if (!note || prefetched.has(path + note.mtime)) return;
  prefetched.add(path + note.mtime);
  for (const m of note.text.matchAll(IMG_LINK_RE)) {
    let link = m[1] || m[2];
    if (/^[a-z]+:/i.test(link)) continue; // Web-Bilder lädt der Browser selbst
    try { link = decodeURIComponent(link); } catch { /* so lassen */ }
    core.resolveAttachment(link, path)
      .then((p) => p && core.fileHandle(p)).then((h) => h && h.getFile()).catch(() => {});
  }
}

/** Rechtsklick auf die Frage: Link kopieren, Umbenennen. */
function cardMenu(card, note, rect) {
  const item = (label, run, title) => h('button', { type: 'button', class: 'qmenu-item', role: 'menuitem', title, onclick: () => { closeMenu(); run(); } }, label);
  popMenu(rect, (box) => box.replaceChildren(
    item('🔗 Link kopieren', () => copyQuestionLink(ui, note.title), `[[${note.title}]] in die Zwischenablage`),
    item('✎ Umbenennen', () => { session.renaming = true; renderCard(); })));
}

/** ✦-Menü: KI zur aktuellen Karte (features/reviewai.js); neue Rückseite wird wie eine Bewertung rückgängig machbar. */
function openAI(rect) {
  const card = current();
  const note = card && core.get(card.path);
  if (!note) return;
  if (!ui.prompts.available()) {
    popMenu(rect, (box) => box.replaceChildren(h('div', { class: 'qmenu-note' }, 'KI: unter Settings → KI einrichten (Claude, lokal oder Tinfoil)')));
    return;
  }
  const { back, answers } = splitAnswers(cardBody(note.text));
  const ds = decks();
  const deck = card.decks?.length ? ds[card.decks[0]] : null;
  const day = dayOfNote(note);
  const vl = day == null ? null : dayToGerman(day) + (deck?.titles.get(day) ? ' – ' + deck.titles.get(day) : '');
  openReviewAI(rect, {
    card: { title: note.title, back, answers, deck: deck?.name ?? null, vl },
    prompts: ui.prompts,
    apply: async (newBack) => {
      await writesIdle();
      busy = true;
      let before, after;
      try {
        await core.update(card.path, (text) => { before = text; after = setCardBack(text, newBack); return after; });
      } finally {
        busy = false;
      }
      session.history.push({ path: card.path, index: session.index, before, after, rated: false, revealed: session.revealed });
      session.revealed = true;
      renderCard();
      ui.toast('Rückseite aktualisiert – ↶ Rückgängig stellt sie wieder her', 3500);
    },
    rename: (value) => renameCard(card, value),
    edit: (items, note) => splitInEditor(card, items, note),
  });
}

/**
 * Frage umbenennen, ohne die Sitzung zu verlassen: Datei bekommt den neuen Namen (Lernstand, Status, Antworten bleiben),
 * [[Links]] in anderen Notizen ziehen mit (vorher Rückfrage mit Anzahl). Karte bleibt an ihrer Stelle, aufgedeckt bleibt aufgedeckt.
 */
/**
 * Benennt die Karte `card` um (Rückfrage bei Links in anderen Notizen); stellt die Sitzung auf den neuen Pfad um.
 * Gibt einen Fehlertext zurück oder null (umbenannt, abgebrochen oder unverändert).
 */
async function renameCard(card, value) {
  if (busy) return 'Einen Moment – es wird gerade gespeichert.';
  await writesIdle();
  const check = checkTitle(core, card.path, value, { question: card.kind === 'sr' });
  if (check.error) return check.error;
  if (check.same) return null;
  const affected = affectedNotes(core, card.path, check.oldTitle, check.title);
  if (affected.length && !confirm(`„${check.oldTitle}?“ → „${check.title}?“\n\n` +
    `Links in ${affected.length === 1 ? '1 Notiz werden' : affected.length + ' Notizen werden'} angepasst:\n` +
    affected.slice(0, 10).map((n) => '• ' + n.title).join('\n') + (affected.length > 10 ? `\n… und ${affected.length - 10} weitere` : '') +
    '\n\nUmbenennen?')) return 'Abgebrochen.';
  busy = true;
  const old = card.path;
  try {
    const res = await renameNote(core, old, check, { step: createSteps(30000) });
    // Sitzung auf den neuen Pfad umstellen (Warteschlange, Rückgängig)
    for (const c of session.queue) if (c.path === old) c.path = res.path;
    for (const e of session.history) if (e.path === old) e.path = res.path;
    if (res.failed.length) alert(`Umbenannt, aber nicht alle Links angepasst (${res.relinked} ok):\n\n` + res.failed.join('\n'));
    else ui.toast('Umbenannt ✓' + (res.relinked ? ` · Links in ${res.relinked} Notiz${res.relinked === 1 ? '' : 'en'} angepasst` : ''));
  } catch (err) {
    return 'Umbenennen fehlgeschlagen: ' + err.message;
  } finally {
    busy = false;
  }
  session.renaming = false;
  renderCard();
  return null;
}

/** Karte im Fragen-Editor bearbeiten oder von Hand aufteilen; danach geht es an derselben Karte weiter, neue kommen ans Ende der Sitzung. */
async function splitByHand(card) {
  if (busy) return;
  await writesIdle();
  const old = card.path;
  const ok = openCollection(ui, [old], { split: { onSaved: ({ path, created, deleted }) => {
    if (!session) return;
    for (const c of session.queue) if (c.path === old) c.path = path;
    for (const e of session.history) if (e.path === old) e.path = path;
    const gone = deleted.includes(path);
    if (gone) {
      const i = session.queue.indexOf(card);
      session.queue = session.queue.filter((c, k) => c.path !== path || k < i); // schon Bewertetes davor bleibt gezählt
      session.revealed = false;
    }
    enqueue(...buildCards(created.map((p) => core.get(p)).filter(Boolean), decks(), today()));
    session.answering = session.renaming = false;
    renderCard();
    const n = created.length;
    ui.toast(n ? `Aufgeteilt ✓ ${n} neue ${n === 1 ? 'Karte' : 'Karten'} am Ende dieser Sitzung` + (gone ? ' · alte im Papierkorb' : '') : gone ? 'Karte im Papierkorb' : 'Gespeichert ✓', 4000);
  } } });
  if (!ok) ui.toast('Diese Karte lässt sich nicht im Fragen-Editor öffnen.', 4000);
}

/**
 * Aufteilungs-Vorschlag der KI im Fragen-Editor (wie „Gemeinsam bearbeiten“) öffnen. Speichern legt die neuen Fragen
 * im Ordner und mit den Tags der alten an (bereit, study-order direkt dahinter) und die alte in den Papierkorb;
 * danach geht es in der Sitzung weiter: alte Karte raus, neue ans Ende.
 */
async function splitInEditor(card, items, note) {
  await writesIdle();
  const ok = openCollection(ui, [card.path], { proposal: {
    title: 'Frage aufteilen', note, state: 'ready', items,
    onSaved: ({ created, deleted }) => {
      if (!session) return;
      const i = session.queue.findIndex((c) => c.path === card.path);
      if (i >= 0 && deleted.includes(card.path)) {
        session.queue.splice(i, 1);
        if (i < session.index) session.index--;
      }
      enqueue(...buildCards(created.map((p) => core.get(p)).filter(Boolean), decks(), today()));
      session.revealed = false;
      session.answering = false;
      session.renaming = false;
      window.scrollTo(0, 0);
      renderCard();
      ui.toast(`Aufgeteilt ✓ ${created.length} neue Fragen am Ende dieser Sitzung` + (deleted.includes(card.path) ? ' · alte Karte im Papierkorb' : ''), 4000);
    },
  } });
  if (!ok) ui.toast('Diese Karte lässt sich nicht im Fragen-Editor öffnen.', 4000);
}

/** Aus welchem Stapel die Karte kommt (Name aus Review.md, nicht der Tag) – Kontext zum Verstehen der Frage. */
function deckLabel(card) {
  const names = card.kind === 'fixed' ? [settings().fixedName] : card.decks.map((i) => decks()[i]?.name).filter(Boolean);
  if (!names.length) return null;
  return h('div', { class: 'card-deck', title: 'Stapel' }, names.join(' · '));
}

function renameBox(card, note) {
  const input = h('input', { type: 'text', class: 'card-rename-input', value: note.title, 'aria-label': 'Neue Frage', enterkeyhint: 'done' });
  const msg = h('p', { class: 'card-rename-msg', hidden: true });
  const cancel = () => { session.renaming = false; renderCard(); };
  const ok = async () => {
    const err = await renameCard(card, input.value);
    if (err) { msg.textContent = err; msg.hidden = false; input.focus(); return; }
    if (session.renaming) cancel(); // unverändert
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); ok(); }
    if (e.key === 'Escape') { e.preventDefault(); cancel(); }
  });
  setTimeout(() => { input.focus(); input.select(); });
  return h('div', { class: 'card-rename-box' }, input, msg,
    h('div', { class: 'card-rename-actions' },
      h('button', { type: 'button', class: 'btn small', onclick: cancel }, 'Abbrechen'),
      h('button', { type: 'button', class: 'btn small', onclick: ok }, 'Umbenennen')));
}

/**
 * Verwandte Fragen (aus den gespeicherten Embeddings, ohne Server): eingeklappt unter der Rückseite, erscheint erst,
 * wenn es welche gibt. Antippen öffnet die Frage im Nebenfenster.
 */
function relatedBox(note) {
  const box = h('details', { class: 'answers related', hidden: true });
  relatedTo(core, note.path).then((list) => {
    const rows = relatedRows(core, note.title, list, (n) => openPeek(ui, n, { label: 'Verwandt' }));
    if (!rows.length || !box.isConnected) return;
    box.replaceChildren(h('summary', {}, `Verwandte Fragen (${rows.length})`), h('div', { class: 'rel-list' }, ...rows));
    box.hidden = false;
  }, () => {});
  return box;
}

/** Backlinks: Notizen, die auf diese Karte verweisen (aufgeklappt unter der Rückseite). Antippen öffnet sie im Nebenfenster. */
function backlinkBox(note) {
  const list = backlinks(core, note).filter(({ note: n }) => !isConfig(n.path));
  if (!list.length) return null;
  const ds = decks();
  return h('details', { class: 'answers related backlinks', open: true }, h('summary', {}, `↩ Verlinkt in (${list.length})`),
    h('div', { class: 'rel-list' }, ...backlinkRows(list, (n) => ds.some((d) => inDeck(n, d)), (n) => openPeek(ui, n, { label: 'Verlinkt hierher' }))));
}

/** Antwortfeld; mit `expected` (#n/N) zählt ein kleiner Zähler die Stichpunkte (eine Zeile = ein Punkt). */
function answerBox(note, expected) {
  const ta = h('textarea', { class: 'answer-input', rows: 4, placeholder: expected ? `${expected} Punkte – einer pro Zeile` : 'Was weißt du noch?', 'aria-label': 'Antwort' });
  const counter = expected ? h('span', { class: 'answer-count' }) : null;
  const count = () => {
    if (!counter) return;
    const n = ta.value.split('\n').filter((l) => l.replace(/^\s*(?:[-*+]|\d+[.)])?\s*/, '').trim()).length;
    counter.textContent = `${n} / ${expected}`;
    counter.classList.toggle('full', n >= expected);
  };
  ta.addEventListener('input', count);
  count();
  const save = async () => {
    const text = ta.value.trim();
    if (!text) { session.answering = false; renderCard(); return; }
    try {
      await core.update(note.path, (cur) => appendAnswer(cur, text, today()));
      session.answering = false;
      ui.toast('Antwort gespeichert ✓');
      renderCard();
    } catch (err) {
      ui.toast('Speichern fehlgeschlagen: ' + err.message, 4000);
    }
  };
  setTimeout(() => ta.focus(), 0);
  return h('div', { class: 'answer-box' }, ta,
    h('div', { class: 'btn-row' }, counter,
      h('button', { type: 'button', class: 'btn small', onclick: () => { session.answering = false; renderCard(); } }, 'Abbrechen'),
      h('button', { type: 'button', class: 'btn small', onclick: save }, 'Speichern')));
}

function ratingRow(card, note) {
  const day = today();
  if (card.kind === 'fixed') {
    return h('div', { class: 'ratings done-choices' },
      h('div', { class: 'done-title' }, '✅ Erledigt – wieder:'),
      h('div', { class: 'done-grid' }, ...doneChoices(card.interval).map((iv) =>
        h('button', {
          type: 'button', class: 'rate' + (sameInterval(iv, card.interval) ? ' good' : ''),
          title: '#review/' + intervalTag(iv), onclick: () => rate('done', iv),
        }, doneLabel(iv), h('small', {}, dayToGerman(addInterval(day, iv)))))));
  }
  if (card.practice) {
    return h('div', { class: 'ratings' },
      h('button', { type: 'button', class: 'rate again', onclick: again, title: 'Taste N' }, 'Nochmal', h('small', {}, 'ans Ende')),
      h('button', { type: 'button', class: 'rate good', onclick: practiced, title: 'Enter' }, 'Gewusst ✓', h('small', {}, 'weiter')));
  }
  const st = srState(note.text);
  const dd = dueDateCounts(core.list(), day, note.path);
  const opts = cardOpts(card, day);
  const exam = opts.exam;
  const next = Object.fromEntries(RESPONSES.map((r) => [r, nextState(st, r, day, { ...opts, dueDates: { ...dd } })]));
  const label = (r) => {
    const n = next[r];
    if (r === 'again') return 'heute nochmal';
    if (n.examLast) return `🎓 ${pct(n.examRecall)}`;
    return formatInterval(n.due - day) + (exam ? ` · ${pct(n.examRecall)}` : '');
  };
  const pick = !st; // neue Karte: bei „Leicht“ den ersten Abstand selbst wählen (lang drücken / Rechtsklick)
  const pickHint = 'Lang drücken / Rechtsklick: ersten Abstand wählen (kenne ich schon)';
  const buttons = h('div', { class: 'ratings' }, ...RESPONSES.map((r) => {
    const b = h('button', {
      type: 'button', class: 'rate ' + r + (next[r].examLast ? ' exam-last' : '') + (pick && r === 'easy' ? ' can-pick' : ''),
      onclick: () => (r === 'again' ? again() : rate(r)),
      title: [r === 'again' ? 'Nicht gewusst: wird gespeichert und kommt am Ende dieser Sitzung noch einmal (Taste N)'
        : next[r].examLast ? `Danach erst nach der Klausur wieder – am Klausurtag geschätzt ${pct(next[r].examRecall)}`
        : exam ? `Am Klausurtag geschätzt ${pct(next[r].examRecall)}` : '', pick && r === 'easy' ? pickHint : ''].filter(Boolean).join('\n'),
    }, RESPONSE_LABEL[r], h('small', {}, label(r)));
    if (pick && r === 'easy') bindLongPress(b, (rect) => firstEasyMenu(rect, st, day, opts, dd));
    return b;
  }));
  // Letztes Mal vor der Klausur? Dann kurz innehalten: trotzdem nochmal kurz vorher, fürs Leben behalten?
  const last = RESPONSES.filter((r) => r !== 'again' && next[r].examLast);
  if (!exam || !last.length) return buttons;
  const names = last.map((r) => RESPONSE_LABEL[r]);
  const msg = last.length === 3 ? '🎓 Egal wie du bewertest: das letzte Mal vor der Klausur'
    : `🎓 ${names.join(' oder ')}: das letzte Mal vor der Klausur (${dayToGerman(exam.day)})`;
  const chip = (on, text, title, onclick) => h('button', { type: 'button', class: 'chip' + (on ? ' on' : ''), 'aria-pressed': String(on), title, onclick }, text);
  return h('div', { class: 'exam-box' },
    h('div', { class: 'exam-msg' }, msg),
    h('div', { class: 'exam-chips' },
      chip(session.beforeExam, '🔁 kurz vor der Klausur nochmal', 'Die Karte kommt am Tag vor der Klausur noch einmal, egal wie du bewertest',
        () => { session.beforeExam = !session.beforeExam; renderCard(); }),
      chip(card.keep, '♾ fürs Leben', 'Tag #keep: läuft nach der Klausur weiter (die übrigen Karten des Stapels pausieren)',
        toggleKeep)),
    buttons);
}

/** Langes Drücken (Touch/Maus) oder Rechtsklick ruft `fn(rect)` auf; der Klick danach wird geschluckt. */
function bindLongPress(el, fn) {
  let timer = 0, fired = false;
  const open = () => { fired = true; fn(el.getBoundingClientRect()); };
  const cancel = () => { clearTimeout(timer); timer = 0; };
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    fired = false; cancel();
    timer = setTimeout(() => { timer = 0; open(); }, 450);
  });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) el.addEventListener(ev, cancel);
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    cancel();
    if (!fired) open(); // Android meldet langes Drücken zusätzlich als contextmenu
  });
  el.addEventListener('click', (e) => {
    if (!fired) return;
    fired = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
}

/** Auswahl des ersten Abstands bei „Leicht“ (neue Karte). */
function firstEasyMenu(rect, st, day, opts, dd) {
  popMenu(rect, (box) => box.replaceChildren(
    h('div', { class: 'qmenu-note' }, 'Leicht – kenne ich schon. Wieder in:'),
    ...FIRST_EASY_DAYS.map((d) => {
      const n = nextState(st, 'easy', day, { ...opts, firstDays: d, dueDates: { ...dd } });
      const shift = n.due - day !== d ? ` → ${formatInterval(n.due - day)}` : '';
      return h('button', {
        type: 'button', class: 'qmenu-item first-easy', role: 'menuitem',
        title: opts.exam ? `Am Klausurtag geschätzt ${pct(n.examRecall)}` : '',
        onclick: () => { closeMenu(); rate('easy', null, d); },
      }, `${d} Tage`, h('small', {}, `${dayToGerman(n.due).slice(0, 6)}${shift}${opts.exam ? ' · 🎓 ' + pct(n.examRecall) : ''}`));
    })));
}

/** Kurze Zahl nach dem Bewerten (die nächste Karte ist schon da): wie sich die geschätzte Erinnerung verändert hat. */
function flashChange(before, after, where, gain = 0) {
  if (after == null) return;
  document.querySelectorAll('.recall-flash').forEach((x) => x.remove());
  const d = Math.round((after - (before ?? 0)) * 100);
  const text = before == null ? `${where} ${pct(after)}` : `${where} ${pct(before)} → ${pct(after)} (${d >= 0 ? '+' : ''}${d})`;
  const el = h('div', { class: 'recall-flash ' + (before == null || d >= 0 ? 'up' : 'down') },
    gain >= 1 ? h('div', { class: 'flash-gain' }, `+${fmtGain(gain)} gesichert`) : null, h('div', { class: 'flash-sub' }, text));
  document.body.append(el);
  setTimeout(() => el.remove(), 2200);
}

/** Feste Auswahl, dazu das aktuelle Intervall, falls es nicht dabei ist (z. B. 2 Wochen). */
function doneChoices(current) {
  return DONE_CHOICES.some((iv) => sameInterval(iv, current)) ? DONE_CHOICES : [current, ...DONE_CHOICES];
}

const doneLabel = (iv) => (iv.n === 1 && iv.unit !== 'm' ? formatFixed(iv)
  : `${iv.n} ${(iv.n === 1 ? { d: 'Tag', w: 'Woche', m: 'Monat', y: 'Jahr' } : { d: 'Tage', w: 'Wochen', m: 'Monate', y: 'Jahre' })[iv.unit]}`);

function actions(card) {
  return h('div', { class: 'card-actions' },
    card ? h('button', { type: 'button', class: 'link', onclick: () => ui.openNote(card.path) }, '✏️ Bearbeiten') : null,
    card ? h('button', { type: 'button', class: 'link', onclick: skip }, '↷ Überspringen') : null,
    card && card.kind === 'sr' && !card.isNew ? h('button', { type: 'button', class: 'link', onclick: relearn,
      title: 'Lernstand zurücksetzen – die Karte kommt in der nächsten Sitzung wieder als neue (z. B. nach großer Überarbeitung)' }, '⟲ Neu lernen') : null,
    card && card.kind === 'sr' && (card.keep || examAhead(card)) ? h('button', { type: 'button', class: 'link keep-btn' + (card.keep ? ' on' : ''), 'aria-pressed': String(!!card.keep), onclick: toggleKeep,
      title: 'Tag #keep: läuft nach der Klausur weiter (die übrigen Karten des Stapels pausieren). Bis zur Klausur mit goldenem Rand.' }, card.keep ? '♾ Fürs Leben ✓' : '♾ Fürs Leben') : null,
    card ? h('button', { type: 'button', class: 'link', onclick: needsAttention,
      title: 'Karte ist schlecht, jetzt keine Zeit: rot markieren. Sie wird übersprungen, bis sie in Study wieder bereit (grün) ist. Der Lernstand bleibt.' }, '🔴 Überarbeiten') : null,
    card ? h('button', { type: 'button', class: 'link', onclick: retire, title: card.kind === 'sr'
      ? 'Review-Status „nicht abfragen“ (wieder änderbar im Study-Editor)'
      : 'Review-Status „nicht abfragen“ – Intervall-Tags bleiben stehen (zurück: Zeile review-state: skip in der Frontmatter löschen)' }, '⊘ Aussortieren') : null,
    session.history.length ? h('button', { type: 'button', class: 'link', onclick: undo }, '↶ Rückgängig') : null);
}

function reveal() {
  session.revealed = true;
  renderCard();
}

function advance() {
  closePeek(true);
  session.index++;
  session.revealed = false;
  session.answering = false;
  session.editingInterval = false;
  session.renaming = false;
  session.beforeExam = false;
  session.step = 0;
  session.conf = null;
  session.allShownAt = 0;
  window.scrollTo(0, 0);
  renderCard();
}

function skip() {
  advance();
}

let busy = false;
/** Bewertung speichern; bei festem Intervall `response` = 'done' und `iv` = gewähltes Intervall (ohne = bisheriges). */
function write(response, iv, firstDays) {
  const card = current();
  if (!card || busy) return null;
  const day = today();
  let fn;
  let examLast = false;
  let stat = { sr: false, ok: true, gain: 0 };
  if (card.kind === 'fixed') {
    // Intervall aus der aktuellen Datei (kann inzwischen im Editor geändert worden sein)
    fn = (text) => markDone(text, iv || fixedInterval(parseTags(text)) || card.interval, day);
  } else {
    const opts = { ...cardOpts(card, day), beforeExam: !!session.beforeExam, firstDays };
    const before = srState(core.get(card.path)?.text || '');
    const preview = nextState(before, response, day, opts);
    // Anzeige: Erinnerung am Klausurtag bzw. in 30 Tagen, vorher → nachher
    const ref = opts.exam ? opts.exam.day : day + 30;
    const gain = Math.max(0, preview.stability - (before?.stability ?? 0));
    flashChange(before ? recall(before, ref) : null, recall(preview, ref), opts.exam ? '🎓' : 'in 30 T:', response === 'again' ? 0 : gain);
    const ok = response !== 'again';
    stat = { sr: !card.practice, isNew: !!card.isNew, ok, again: !ok, gain: ok ? Math.round(gain) : 0, conf: card.isNew ? session.conf || null : null };
    const ms = ok && MILESTONES.find(([t]) => (before?.stability ?? 0) < t && preview.stability >= t);
    if (ms) popNote([h('span', { class: 'pop-icon' }, ms[1]), h('span', {}, h('b', {}, 'Meilenstein: '), `diese Karte sitzt jetzt über ${ms[2]}`)], 'milestone', 2800);
    if (stat.conf === 'sure' && !ok) popNote('⚡ Überraschung! Du warst dir sicher – genau solche Fehler merkst du dir am besten. Gleich nochmal bewusst lesen.', 'surprise', 3600);
    else if (stat.conf === 'guess' && ok) popNote('😮 Mehr gewusst als gedacht!', 'pleasant');
    examLast = preview.examLast;
    if (examLast) session.examDone++;
    fn = (text) => writeState(text, nextState(srState(text), response, day, { ...opts, dueDates: dueDateCounts(core.list(), day, card.path) }), day);
  }
  stat.title = core.get(card.path)?.title ?? card.path;
  const entry = { path: card.path, index: session.index, rated: true, examLast, stat };
  session.history.push(entry);
  session.rated++;
  queueWrite(entry, fn, core.get(card.path)?.title ?? card.path); // im Hintergrund – nicht darauf warten
  return entry;
}

function rate(response, iv, firstDays) {
  if (write(response, iv, firstDays)) advance();
}

/** Nicht gewusst: als „Nochmal“ speichern (beim ersten Mal) und die Karte ans Ende der Sitzung hängen. */
function again() {
  const card = current();
  if (!card || busy || card.kind !== 'sr') return;
  const copy = { ...card, practice: true, isNew: false, wasNew: wasNew(card) };
  const entry = card.practice ? { path: card.path, index: session.index, local: true } : write('again');
  if (!entry) return;
  if (card.practice) session.history.push(entry);
  entry.requeued = copy;
  enqueue(copy);
  advance();
}

/** Wiederholung in der Sitzung gewusst: nichts speichern (bewertet wurde beim ersten Mal), weiter. */
function practiced() {
  if (current()?.practice) advance();
}

/** Karte, die „Nochmal“ ans Ende gehängt hat, wieder herausnehmen (Rückgängig). */
function unqueue(entry) {
  const k = entry.requeued ? session.queue.indexOf(entry.requeued) : -1;
  if (k > entry.index) session.queue.splice(k, 1);
}

/** Fälligkeit einer Karte mit festem Intervall aus dem (neuen) Text. */
function refreshFixed(card, text) {
  const tags = parseTags(text);
  const iv = fixedInterval(tags);
  if (!iv) return;
  const day = today();
  const last = reviewedDay(tags);
  card.interval = iv;
  card.due = last == null ? day : addInterval(last, iv);
  card.overdue = day - card.due;
  card.unseeded = last == null;
}

/** Festes Intervall der aktuellen Karte ändern (#review/…-Tag); Rückgängig wie bei einer Bewertung. */
async function changeInterval(iv) {
  const card = current();
  if (!card || card.kind !== 'fixed' || busy) return;
  if (sameInterval(iv, card.interval)) { session.editingInterval = false; renderCard(); return; }
  await writesIdle();
  busy = true;
  let before, after;
  try {
    await core.update(card.path, (text) => { before = text; after = setFixedInterval(text, iv); return after; });
    session.history.push({ path: card.path, index: session.index, before, after, rated: false, revealed: session.revealed });
    refreshFixed(card, after);
    session.editingInterval = false;
    ui.toast(`Intervall: ${formatFixed(iv)}`);
    renderCard();
  } catch (err) {
    ui.toast('Speichern fehlgeschlagen: ' + err.message, 5000);
  } finally {
    busy = false;
  }
}

/** Karte nicht mehr abfragen (Review-Status skip), z. B. Orga-Fragen; Rückgängig wie bei einer Bewertung. */
/** Lernstand zurücksetzen (im Hintergrund gespeichert, rückgängig machbar); weiter zur nächsten Karte. */
function relearn() {
  const card = current();
  if (!card || busy) return;
  const entry = { path: card.path, index: session.index, rated: false };
  session.history.push(entry);
  queueWrite(entry, resetLearning, core.get(card.path)?.title ?? card.path);
  ui.toast('Lernstand zurückgesetzt – kommt in der nächsten Sitzung als neue Karte');
  advance();
}

function retire() {
  const card = current();
  if (!card || busy) return;
  const entry = { path: card.path, index: session.index, rated: false };
  session.history.push(entry);
  queueWrite(entry, (text) => setReviewState(text, 'skip'), core.get(card.path)?.title ?? card.path);
  ui.toast('Aussortiert – wird nicht mehr abgefragt');
  advance();
}

/** Karte ist schlecht, soll aber später überarbeitet werden: Status attention (rot), Lernstand bleibt; rückgängig machbar. */
function needsAttention() {
  const card = current();
  if (!card || busy) return;
  const entry = { path: card.path, index: session.index, rated: false, revealed: session.revealed };
  session.history.push(entry);
  // Kopien aus „Nochmal“ weiter hinten nicht mehr zeigen
  session.queue = session.queue.filter((c, i) => i <= session.index || c.path !== card.path);
  queueWrite(entry, (text) => setReviewState(text, 'attention'), core.get(card.path)?.title ?? card.path);
  ui.toast('🔴 Markiert – übersprungen, bis sie wieder grün ist');
  advance();
}

/** Liegt für einen Stapel der Karte noch eine Klausur vor uns (auch heute)? */
const examAhead = (card) => card.decks.some((i) => decks()[i]?.exam != null && decks()[i].exam >= today());

/** ♾ #keep gleich umschalten (nicht erst mit der Bewertung); die Karte bleibt stehen und bekommt den goldenen Rand. */
function toggleKeep() {
  const card = current();
  if (!card || busy || card.kind !== 'sr') return;
  const on = !card.keep;
  const entry = { path: card.path, index: session.index, rated: false, revealed: session.revealed };
  session.history.push(entry);
  setCardKeep(card.path, on);
  queueWrite(entry, (text) => setKeep(text, on), core.get(card.path)?.title ?? card.path);
  ui.toast(on ? '♾ Fürs Leben – läuft nach der Klausur weiter' : 'Nicht mehr fürs Leben – pausiert nach der Klausur');
  if (!session.answering) { renderCard(); return; }
  // Antwortfeld offen: nicht neu zeichnen, sonst ginge der getippte Text verloren
  sessionEl.querySelector('.card-frame')?.classList.toggle('gold', on && examAhead(card));
  const b = sessionEl.querySelector('.keep-btn');
  if (b) { b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); b.textContent = on ? '♾ Fürs Leben ✓' : '♾ Fürs Leben'; }
}

function setCardKeep(path, on) {
  for (const c of session.queue) if (c.path === path) c.keep = on;
}

async function undo() {
  const last = session.history.at(-1);
  if (!last || busy) return;
  if (last.local) { // „Nochmal“ bei einer Wiederholung: nichts gespeichert
    session.history.pop();
    unqueue(last);
    session.index = last.index;
    session.revealed = true;
    renderCard();
    return;
  }
  busy = true;
  let changed = false;
  try {
    if (last.write && !(await last.write)) {
      // nie gespeichert: nur aus der Sitzung nehmen
      failedWrites = failedWrites.filter((f) => f.entry !== last);
      saveState();
      session.history.pop();
      if (last.rated) session.rated--;
      if (last.examLast) session.examDone--;
      unqueue(last);
      session.index = last.index;
      if (core.get(last.path)) setCardKeep(last.path, isKeep(core.get(last.path).tags));
      session.revealed = last.revealed ?? last.rated;
      session.answering = session.editingInterval = session.renaming = false;
      renderCard();
      return;
    }
    await core.update(last.path, (text) => {
      if (text !== last.after) { changed = true; return text; }
      return last.before;
    });
    session.history.pop();
    if (changed) {
      ui.toast('Datei wurde inzwischen geändert – nicht rückgängig gemacht.', 4000);
    } else {
      if (last.rated) session.rated--;
      if (last.examLast) session.examDone--;
      unqueue(last);
      session.index = last.index;
      session.revealed = last.revealed ?? last.rated;
      session.answering = false;
      session.editingInterval = false;
      session.renaming = false;
      const card = current();
      setCardKeep(last.path, isKeep(parseTags(last.before)));
      if (card && card.kind === 'fixed') refreshFixed(card, last.before);
      renderCard();
    }
  } catch (err) {
    ui.toast('Rückgängig fehlgeschlagen: ' + err.message, 5000);
  } finally {
    busy = false;
  }
}

/* ---------- Modul ---------- */

export default {
  id: 'review',
  title: 'Review',

  mount(_root, _ui) {
    root = _root;
    ui = _ui;
    core = ui.core;
    overviewEl = h('div', { class: 'review-overview' });
    sessionEl = h('div', { class: 'review-session', hidden: true });
    overviewView = stableView(overviewEl);
    root.append(overviewEl, sessionEl);

    // App schließen, während Bewertungen noch gespeichert werden (oder nicht gespeichert werden konnten): nachfragen
    window.addEventListener('beforeunload', (e) => { if (pendingWrites || failedWrites.length) e.preventDefault(); });

    // Zurück-Geste beendet die Sitzung (der Editor legt seinen eigenen Eintrag darüber).
    window.addEventListener('popstate', () => {
      if (session && !(history.state && (history.state.review || history.state.note))) endSession();
    });

    // Tippen irgendwo auf die Karte: nächster Punkt (Wiederholung) bzw. aufdecken (neue Karte); doppelt: alle
    let lastTap = 0;
    sessionEl.addEventListener('click', (e) => {
      if (!session || session.revealed || !current() || busy) return;
      if (e.target.closest('a, button, input, textarea, select, summary, details, label, img, header, .card-front-row, .card-rename-box, .interval-picker, .md-img-wrap')) return;
      if (String(getSelection() || '')) return;
      const now = performance.now();
      const dbl = now - lastTap < 350;
      lastTap = now;
      if (session.steps) stepNext(dbl);
      else if (!dbl && current().kind === 'sr') reveal();
    });

    let queued = false;
    core.on('change', (ev) => {
      if (root.hidden) return;
      if (session) {
        const card = current();
        if (card && (ev.paths || []).includes(card.path) && !busy && !session.answering) {
          const note = core.get(card.path);
          if (note && card.kind === 'fixed') refreshFixed(card, note.text); // z. B. Intervall im Editor geändert
          renderCard();
        }
        return;
      }
      if (!queued) {
        queued = true;
        requestAnimationFrame(() => { queued = false; overviewView.request(renderOverview); });
      }
    });

    // Tastatur (Laptop): Leertaste = zeigen, N = Nochmal, 1/2/3 = Schwer/Gut/Leicht, Enter = Erledigt (bisheriges Intervall),
    // 1–7 = Erledigt mit Intervall aus der Auswahl, u = rückgängig
    document.addEventListener('keydown', (e) => {
      if (!session || root.hidden || sessionEl.hidden || e.ctrlKey || e.metaKey || e.altKey || sheetOpen() || document.documentElement.classList.contains('meditating')) return;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable) return; // z. B. im Nebenfenster
      if (document.querySelector('aside.peek') || document.body.classList.contains('collection-open')) return; // Nebenfenster oder Fragen-Editor offen
      if (!document.getElementById('view-editor').hidden) return;
      const card = current();
      if (!card) return;
      if (!session.revealed && session.steps && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); stepNext(e.key === 'Enter'); return; }
      if (!session.revealed && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); reveal(); return; }
      if (e.key === 'u') { undo(); return; }
      if (!session.revealed) return;
      if (card.kind === 'fixed' && e.key === 'Enter') { e.preventDefault(); rate('done'); }
      if (card.kind === 'fixed' && /^[1-9]$/.test(e.key)) {
        const iv = doneChoices(card.interval)[+e.key - 1];
        if (iv) rate('done', iv);
      }
      if (card.kind === 'sr' && (e.key === 'n' || e.key === 'N')) { again(); return; }
      if (card.practice) { if (e.key === 'Enter' || e.key === '2') { e.preventDefault(); practiced(); } return; }
      if (card.kind === 'sr' && /^[123]$/.test(e.key)) rate(['hard', 'good', 'easy'][+e.key - 1]);
    });
  },

  show() {
    syncCalm();
    if (session) renderCard(); else renderOverview();
  },
  hide() {
    document.documentElement.removeAttribute('data-calm');
    applyTheme();
  },
};
