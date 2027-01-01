// Review-Logik ohne DOM: Spaced Repetition mit FSRS (features/fsrs.js, Stand in der Frontmatter), Klausurmodus,
// feste Intervalle (#review/weekly, #review/3m, … + #reviewed/JJJJ/MM/TT) und Stapel aus Review.md.
import { parseTags, parseFrontmatter, setFrontmatterFields, splitFrontmatter, addTagsToText } from '../core.js';
import { GRADE, step, interval as fsrsInterval, retrievability, validWeights } from './fsrs.js';

export const CONFIG_PATH = 'Review.md';

// Karten fürs Leben: laufen nach der Klausur weiter (alle anderen des Stapels pausieren dann)
export const KEEP_TAG = 'keep';

const REVIEW_PREFIX = 'review/';
const REVIEWED_RE = /#reviewed\/\d{4}\/\d{2}\/\d{2}/;
const REVIEWED_TAG_RE = /^reviewed\/(\d{4})\/(\d{2})\/(\d{2})$/i;

/* ---------- Datum (lokale Kalendertage als ganze Zahlen) ---------- */

export const dayOf = (y, m, d) => Math.round(Date.UTC(y, m - 1, d) / 864e5);
export function today(now = new Date()) {
  return dayOf(now.getFullYear(), now.getMonth() + 1, now.getDate());
}
export function dayToIso(day) {
  return new Date(day * 864e5).toISOString().slice(0, 10);
}
export function isoToDay(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || '');
  return m ? dayOf(+m[1], +m[2], +m[3]) : null;
}
export const dayToTagDate = (day) => dayToIso(day).replace(/-/g, '/');
export const dayToGerman = (day) => dayToIso(day).split('-').reverse().join('.');

/* ---------- Algorithmus (FSRS) ---------- */

// Nochmal, Schwer, Gut, Leicht
export const RESPONSES = ['again', 'hard', 'good', 'easy'];

/**
 * Lastausgleich statt Zufall (wie im Obsidian-Plugin): im Fuzz-Bereich um `interval` den Tag mit den wenigsten
 * fälligen Karten nehmen. `dueDates` = { Tage ab heute: Anzahl } (wird verändert). Nie über `max` hinaus.
 */
function balance(interval, dueDates, max = Infinity) {
  if (!dueDates || interval <= 4) return Math.min(interval, max);
  const fuzz = interval < 7 ? 1 : interval < 30 ? Math.max(2, Math.floor(interval * 0.15)) : Math.max(4, Math.floor(interval * 0.05));
  let best = Math.min(interval, max);
  for (let i = 1; i <= fuzz; i++) {
    for (const ivl of [interval - i, interval + i]) {
      if (ivl < 1 || ivl > max) continue;
      if ((dueDates[ivl] || 0) < (dueDates[best] || 0)) best = ivl;
    }
  }
  dueDates[best] = (dueDates[best] || 0) + 1;
  return best;
}

// Tag, an dem eine Karte zum ersten Mal bewertet wurde (zählt fürs Tageslimit neuer Karten, auf allen Geräten gleich)
export const START_FIELD = 'sr-start';

const FSRS = { due: 'fsrs-due', stability: 'fsrs-stability', difficulty: 'fsrs-difficulty', last: 'fsrs-last', reps: 'fsrs-reps', lapses: 'fsrs-lapses' };
// Verlauf aller Bewertungen (zum späteren Trainieren des Modells auf die eigenen Daten):
// „JJJJ-MM-TT Note, …“ mit Note 1–4 (Nochmal … Leicht); 0 = Lernstand zurückgesetzt (⟲ Neu lernen);
// „4k14“ = Leicht, kannte ich schon (neue Karte, ersten Abstand 14 Tage selbst gewählt) – zählt beim Training
// nicht für den Startwert von „Leicht“
export const LOG_FIELD = 'fsrs-log';
const logAppend = (text, day, grade, known) => {
  const cur = String(parseFrontmatter(text)[LOG_FIELD] || '').trim();
  return (cur ? cur + ', ' : '') + `${dayToIso(day)} ${grade}${known ? 'k' + known : ''}`;
};

/** Verlauf einer Notiz: [{ day, grade, known? }] (für den Export bzw. das Training). */
export function reviewLog(text) {
  return String(parseFrontmatter(text)[LOG_FIELD] || '').split(',').map((x) => x.trim().split(/\s+/))
    .map(([d, g]) => {
      const m = /^([0-4])(?:k(\d+))?$/.exec(g || '');
      return m ? { day: isoToDay(d), grade: +m[1], ...(m[2] ? { known: +m[2] } : {}) } : null;
    })
    .filter((x) => x && x.day != null);
}
const SM2 = ['sr-due', 'sr-interval', 'sr-ease']; // alter Stand (Obsidian-Plugin): wird beim nächsten Bewerten übernommen

/**
 * Lernstand aus der Frontmatter: { due, last (Tage), stability, difficulty, reps, lapses } oder null für eine neue Karte.
 * Karten mit altem SM-2-Stand (sr-due/-interval/-ease) werden umgerechnet: Abstand → Stabilität (beide meinen
 * etwa „90 % nach so vielen Tagen“), Ease → Schwierigkeit (250 → 5, 130 → 9, 350 → 1,7).
 */
export function srState(text) {
  const fm = parseFrontmatter(text);
  const stability = parseFloat(fm[FSRS.stability]);
  const due = isoToDay(fm[FSRS.due]);
  if (stability > 0 && due != null) {
    const difficulty = parseFloat(fm[FSRS.difficulty]);
    return {
      due, stability, difficulty: difficulty >= 1 && difficulty <= 10 ? difficulty : 5,
      last: isoToDay(fm[FSRS.last]) ?? due - fsrsInterval(stability, 0.9),
      reps: parseInt(fm[FSRS.reps], 10) || 0, lapses: parseInt(fm[FSRS.lapses], 10) || 0,
    };
  }
  const smDue = isoToDay(fm['sr-due']);
  const ivl = parseFloat(fm['sr-interval']);
  const ease = parseFloat(fm['sr-ease']);
  if (smDue == null || !(ivl > 0) || !(ease > 0)) return null;
  return { due: smDue, stability: ivl, difficulty: Math.min(10, Math.max(1, 9 - (ease - 130) / 30)),
    last: smDue - Math.round(ivl), reps: 0, lapses: 0, migrated: true };
}

/** Wahrscheinlichkeit, die Karte am Tag `day` zu wissen (0–1), oder null bei einer neuen Karte. */
export function recall(st, day) {
  return st ? retrievability(day - st.last, st.stability) : null;
}

/**
 * „Neu lernen“: Lernstand entfernen – die Karte kommt im Review wieder als neue. Der Review-Status bleibt „bereit“
 * (ohne Lernstand gälte sie sonst als offen und fiele aus dem Review).
 */
export function resetLearning(text, day = today()) {
  const st = reviewState(text);
  const clear = Object.fromEntries([...Object.values(FSRS), ...SM2, START_FIELD].map((k) => [k, null]));
  // der Verlauf bleibt (mit Markierung 0), damit ein späteres Training weiß, dass hier neu angefangen wurde
  if (parseFrontmatter(text)[LOG_FIELD]) clear[LOG_FIELD] = logAppend(text, day, 0);
  return setReviewState(setFrontmatterFields(text, clear), st === 'open' ? 'ready' : st);
}

/** Lernstand von `from` in die neue Karte `to` übernehmen (Aufteilen). Ohne Verlauf (sonst zählte er beim Training doppelt) und ohne sr-start (Tageslimit). */
export function copyLearning(from, to) {
  const fm = parseFrontmatter(from);
  const set = Object.fromEntries([...Object.values(FSRS), ...SM2].filter((k) => fm[k] != null).map((k) => [k, String(fm[k])]));
  return Object.keys(set).length ? setFrontmatterFields(to, set) : to;
}

/**
 * Nächster Stand nach einer Bewertung (`response`: again | hard | good | easy) am Tag `day`.
 * opts: { retention (Ziel-Erinnerung, 0.95), exam: { day, retention } (Klausur dieses Stapels, noch nicht vorbei),
 *   beforeExam (trotzdem kurz vor der Klausur nochmal), dueDates (Lastausgleich) }.
 * Klausur: Liegt die nächste Wiederholung hinter der Klausur und wüsste man die Karte am Klausurtag nicht mehr
 * mit exam.retention, kommt sie in den letzten EXAM_SPREAD Tagen davor noch einmal: am Tag mit den wenigsten Karten, an dem
 * sie danach (mit „Gut“) sicher genug sitzt. Mit beforeExam immer am Tag vor der Klausur.
 * Gibt { due, last, stability, difficulty, reps, lapses, examLast (vor der Klausur nicht mehr), examRecall } zurück.
 */
/** Erste Abstände zur Auswahl bei „Leicht“ auf einer neuen Karte (lang drücken / Rechtsklick). */
export const FIRST_EASY_DAYS = [4, 8, 14, 20, 30, 60];

/** Stabilität, bei der die Erinnerung nach `days` Tagen genau auf `retention` gefallen ist (aktuelles Modell). */
export function stabilityFor(days, retention) {
  let lo = 0.01, hi = 36500;
  for (let i = 0; i < 60; i++) {
    const mid = Math.sqrt(lo * hi);
    if (retrievability(days, mid) < retention) lo = mid; else hi = mid;
  }
  return hi;
}

export const EXAM_SPREAD = 5;

/** Tage bis zur letzten Wiederholung vor der Klausur (in `toExam` Tagen), bei gleich vielen Karten der spätere Tag. */
function lastBeforeExam(mem, toExam, retention, dueDates) {
  let best = Math.max(1, toExam - 1);
  for (let ivl = best - 1; ivl >= Math.max(1, toExam - EXAM_SPREAD); ivl--) {
    if (retrievability(toExam - ivl, step(mem, ivl, GRADE.good).stability) < retention) break; // noch früher erst recht nicht
    if ((dueDates?.[ivl] || 0) < (dueDates?.[best] || 0)) best = ivl;
  }
  return best;
}

export function nextState(st, response, day, opts = {}) {
  const g = GRADE[response];
  const mem = step(st, st ? day - st.last : 0, g);
  const retention = opts.retention || DEFAULTS.retention;
  const exam = opts.exam && opts.exam.day > day ? opts.exam : null;
  // neue Karte, „Leicht“ mit selbst gewähltem ersten Abstand („kenne ich schon“): Stabilität passend dazu
  const chosen = !st && g === GRADE.easy && opts.firstDays > 0 ? Math.round(opts.firstDays) : 0;
  if (chosen) mem.stability = Math.max(mem.stability, stabilityFor(chosen, retention));
  let ivl = chosen || fsrsInterval(mem.stability, retention);
  if (g === GRADE.again) ivl = 1;
  let examLast = false;
  if (exam) {
    const toExam = exam.day - day;
    if (ivl >= toExam) {
      const r = retrievability(toExam, mem.stability);
      if (opts.beforeExam) ivl = Math.max(1, toExam - 1); // ausdrücklich gewünscht: Tag davor
      else if (r < exam.retention) ivl = lastBeforeExam(mem, toExam, exam.retention, opts.dueDates);
      else examLast = true;
      if (!examLast) { if (opts.dueDates) opts.dueDates[ivl] = (opts.dueDates[ivl] || 0) + 1; } else ivl = balance(ivl, opts.dueDates);
    } else ivl = balance(ivl, opts.dueDates, Math.max(1, toExam - 1));
  } else if (chosen) { if (opts.dueDates) opts.dueDates[ivl] = (opts.dueDates[ivl] || 0) + 1; } // gewählt: genau so
  else ivl = balance(ivl, opts.dueDates);
  const due = day + ivl;
  return {
    due, last: day, grade: g, stability: mem.stability, difficulty: mem.difficulty, ...(chosen ? { known: chosen } : {}),
    reps: (st?.reps || 0) + 1, lapses: (st?.lapses || 0) + (st && g === GRADE.again ? 1 : 0),
    examLast: !!exam && due >= exam.day,
    examRecall: exam ? retrievability(exam.day - day, mem.stability) : null,
  };
}

/** Schreibt den Stand in die Frontmatter (alte sr-Felder fallen weg); beim ersten Bewerten dazu `sr-start`. */
export function writeState(text, st, day) {
  const first = day != null && !srState(text) && !parseFrontmatter(text)[START_FIELD];
  const r2 = (x) => String(Math.round(x * 100) / 100);
  return setFrontmatterFields(text, {
    ...(first ? { [START_FIELD]: dayToIso(day) } : {}),
    'sr-due': null, 'sr-interval': null, 'sr-ease': null,
    [FSRS.due]: dayToIso(st.due),
    [FSRS.stability]: r2(st.stability),
    [FSRS.difficulty]: r2(st.difficulty),
    [FSRS.last]: dayToIso(st.last),
    [FSRS.reps]: String(st.reps),
    [FSRS.lapses]: String(st.lapses),
    ...(st.grade ? { [LOG_FIELD]: logAppend(text, day ?? st.last, st.grade, st.known) } : {}),
  });
}

/** Hat die Notiz #keep (fürs Leben)? */
export const isKeep = (tags) => tags.some((t) => { const l = t.toLowerCase(); return l === KEEP_TAG || l.startsWith(KEEP_TAG + '/'); });

/** #keep setzen oder entfernen (in der Tag-Zeile). */
export function setKeep(text, on) {
  if (on) return isKeep(parseTags(text)) ? text : addTagsToText(text, [KEEP_TAG]);
  const { bom, front, body } = splitFrontmatter(text);
  const lines = body.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!/#keep(?![\w\-/])/i.test(lines[i])) continue;
    lines[i] = lines[i].replace(/(^|\s)#keep(?![\w\-/])/gi, '$1').replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+$/, '');
  }
  return bom + front + lines.join('\n');
}

/** { Tage ab heute: Anzahl } über alle Notizen mit SR-Stand (außer `exceptPath`). */
export function dueDateCounts(notes, day, exceptPath) {
  const out = {};
  for (const n of notes) {
    if (n.path === exceptPath) continue;
    const st = srState(n.text);
    if (!st) continue;
    const k = st.due - day;
    out[k] = (out[k] || 0) + 1;
  }
  return out;
}

/**
 * Vorschau ab `day` für `days` Tage: [{ day, due (Wiederholungen, je Karte nur der nächste Termin; Überfälliges heute),
 * fresh (neue Karten nach Tageslimit), exams: [Stapel] }]. `perDay(deck)` = neue Karten pro Tag.
 */
export function forecast(cards, decks, day, days, perDay) {
  const out = Array.from({ length: days }, (_, i) => ({ day: day + i, due: 0, fresh: 0, exams: decks.filter((d) => d.exam === day + i).map((d) => d.name) }));
  const over = (c, d) => !c.keep && c.decks.every((i) => decks[i].exam != null && decks[i].exam < d); // dann pausiert
  const left = decks.map(() => 0);
  for (const c of cards) {
    if (c.kind !== 'sr' || c.paused) continue;
    if (c.isNew) { left[c.decks[0]]++; continue; }
    const at = Math.max(c.due, day);
    if (at < day + days && !over(c, at)) out[at - day].due++;
  }
  decks.forEach((d, i) => {
    const started = cards.filter((c) => c.kind === 'sr' && c.startedToday && c.decks[0] === i).length;
    for (const o of out) {
      if (d.exam != null && o.day >= d.exam) break;
      const n = Math.min(left[i], Math.max(0, perDay(d) - (o.day === day ? started : 0)));
      o.fresh += n;
      left[i] -= n;
    }
  });
  return out;
}

/** Abstand für die Anzeige auf den Knöpfen. */
export function formatInterval(days) {
  if (days < 60) return `${days} T`;
  if (days < 365) return `${(days / 30).toFixed(1).replace('.', ',')} Mon.`;
  return `${(days / 365).toFixed(1).replace('.', ',')} J.`;
}

/* ---------- Feste Intervalle ---------- */

// Intervall = { n, unit } mit unit d (Tage), w (Wochen), m (Monate), y (Jahre). Monate und Jahre zählen nach dem
// Kalender (15.01. + 1 Monat = 15.02.; am Monatsende wird gekürzt). Tags: #review/daily|weekly|monthly|yearly
// oder #review/<n><einheit>, z. B. #review/3d, #review/2w, #review/3m, #review/2y.
const NAMED = { daily: { n: 1, unit: 'd' }, weekly: { n: 1, unit: 'w' }, monthly: { n: 1, unit: 'm' }, yearly: { n: 1, unit: 'y' } };
const MAX_N = 999;

/** Intervall aus dem Teil hinter #review/ ('weekly', '3m' …) oder null. */
export function parseInterval(s) {
  const k = String(s || '').toLowerCase();
  if (Object.hasOwn(NAMED, k)) return { ...NAMED[k] };
  const m = /^(\d{1,3})([dwmy])$/.exec(k);
  if (!m) return null;
  const n = +m[1];
  return n >= 1 && n <= MAX_N ? { n, unit: m[2] } : null;
}

/** Tag-Teil hinter #review/: die alten Namen für 1 Tag/Woche/Monat/Jahr (wie im Obsidian-Snippet), sonst z. B. 3m. */
export function intervalTag(iv) {
  if (iv.n === 1) return { d: 'daily', w: 'weekly', m: 'monthly', y: 'yearly' }[iv.unit];
  return iv.n + iv.unit;
}

export const sameInterval = (a, b) => !!a && !!b && a.n === b.n && a.unit === b.unit;

/** Tag `day` + Intervall (Monate/Jahre nach dem Kalender). */
export function addInterval(day, iv) {
  const n = iv.n;
  if (iv.unit === 'd') return day + n;
  if (iv.unit === 'w') return day + 7 * n;
  const d = new Date(day * 864e5);
  const months = iv.unit === 'm' ? n : 12 * n;
  const y = d.getUTCFullYear() + Math.floor((d.getUTCMonth() + months) / 12);
  const mo = (d.getUTCMonth() + months) % 12;
  const last = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
  return dayOf(y, mo + 1, Math.min(d.getUTCDate(), last));
}

/** „täglich“, „wöchentlich“, „alle 3 Monate“ … */
export function formatFixed(iv) {
  if (iv.n === 1) return { d: 'täglich', w: 'wöchentlich', m: 'monatlich', y: 'jährlich' }[iv.unit];
  const word = { d: 'Tage', w: 'Wochen', m: 'Monate', y: 'Jahre' }[iv.unit];
  return `alle ${iv.n} ${word}`;
}

/** Kurzform für Knöpfe: „1 W“, „3 M“, „1 J“. */
export const formatIntervalShort = (iv) => `${iv.n} ${{ d: 'T', w: 'W', m: 'M', y: 'J' }[iv.unit]}`;

/** Festes Intervall aus den Tags oder null. */
export function fixedInterval(tags) {
  for (const t of tags) {
    const k = t.toLowerCase();
    if (!k.startsWith(REVIEW_PREFIX)) continue;
    const iv = parseInterval(k.slice(REVIEW_PREFIX.length));
    if (iv) return iv;
  }
  return null;
}

// Erster #review/<intervall>-Tag im Text (nicht #review/<etwas anderes>, nicht #reviewed/…).
const FIXED_TAG_RE = /(^|[\s(,])#review\/([\p{L}\p{N}_-]+)(?![\p{L}\p{N}_\-/])/giu;
function findFixedTag(text) {
  for (const m of text.matchAll(FIXED_TAG_RE)) {
    if (parseInterval(m[2])) return { index: m.index + m[1].length, length: m[0].length - m[1].length };
  }
  return null;
}

/** Setzt das feste Intervall: ersetzt den vorhandenen #review/…-Tag, sonst an die Tag-Zeile. */
export function setFixedInterval(text, iv) {
  const tag = '#' + REVIEW_PREFIX + intervalTag(iv);
  const hit = findFixedTag(text);
  if (hit) return text.slice(0, hit.index) + tag + text.slice(hit.index + hit.length);
  return addTagsToText(text, [tag.slice(1)]);
}

/** Wie viele Punkte die Antwort haben soll (#n/4 hinter der Frage) oder null. */
export function expectedItems(tags) {
  for (const t of tags) {
    const m = /^n\/(\d{1,2})$/i.exec(t);
    if (m && +m[1] > 0) return +m[1];
  }
  return null;
}

/** Letztes Review-Datum (Tag) aus #reviewed/JJJJ/MM/TT oder null. */
export function reviewedDay(tags) {
  for (const t of tags) {
    const m = REVIEWED_TAG_RE.exec(t);
    if (m) return dayOf(+m[1], +m[2], +m[3]);
  }
  return null;
}

/** Setzt #reviewed/… auf `day`: ersetzt den vorhandenen Tag, sonst hinter #review/<intervall>, sonst an die Tag-Zeile. */
export function setReviewed(text, day) {
  const tag = '#reviewed/' + dayToTagDate(day);
  if (REVIEWED_RE.test(text)) return text.replace(REVIEWED_RE, tag);
  const hit = findFixedTag(text);
  if (hit) return text.slice(0, hit.index + hit.length) + ' ' + tag + text.slice(hit.index + hit.length);
  return addTagsToText(text, [tag.slice(1)]);
}

/** Erledigt am Tag `day`, wieder fällig nach `iv` (wird zum neuen Intervall der Notiz). */
export function markDone(text, iv, day) {
  return setReviewed(setFixedInterval(text, iv), day);
}

/* ---------- Review.md ---------- */

/**
 * Stapel aus Review.md: jede Überschrift ist ein Stapel, darunter `tag: #a` (genau ein Tag; `tags:` geht auch,
 * dann zählt der erste) und optional Titel einzelner VLs: `vl: JJJJ-MM-TT Titel`. Alte `ohne:`-Zeilen werden
 * ignoriert (ersetzt durch den Review-Status „skip“).
 * Optional `- new: 10`: neue Karten pro Tag in diesem Stapel (sonst `new-per-day` aus der Frontmatter, Standard 5);
 * `- retention: 0.9`: Ziel-Erinnerung (sonst `retention`, Standard 0.95); `- exam: JJJJ-MM-TT`: Klausur,
 * `- exam-retention: 0.95`: so sicher soll jede Karte am Klausurtag sitzen (sonst `exam-retention`, Standard 0.95);
 * `- folien: /absoluter/Pfad/ILIAS/…`: Ordner mit den Folien (mehrere Zeilen möglich, siehe slides.js);
 * `- datei: JJJJ-MM-TT Pfad`: Datei daraus, die zu dieser VL gehört; `- ohne-vl: Pfad`: Datei bzw. Ordner („…/“), die keine
 * VL braucht (siehe slidefiles.js);
 * `- order: random | date-asc | date-desc`: Reihenfolge neuer Karten (ohne Angabe: date-asc, älteste VL zuerst).
 * Gibt [{ name, tag (Originalschreibweise), titles: Map Tag → VL-Titel, slides: [Pfad], files: [{ day, path }], noVL: [Pfad], newPerDay?, order? }] zurück (nur Stapel mit Tag).
 */
export function parseDecks(text) {
  const decks = [];
  let cur = null;
  for (const line of splitFrontmatter(text).body.split(/\r?\n/)) {
    const hm = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (hm) { cur = { name: hm[1], tag: null, titles: new Map(), slides: [], files: [], noVL: [] }; decks.push(cur); continue; }
    if (!cur) continue;
    const km = /^\s*(?:[-*+]\s+)?tags?\s*:\s*(.*)$/i.exec(line);
    if (km) { cur.tag ??= parseTags(' ' + km[1])[0] || null; continue; }
    const nm = /^\s*(?:[-*+]\s+)?(?:new|neu)\s*:\s*(\d+)\s*$/i.exec(line);
    if (nm) { cur.newPerDay = +nm[1]; continue; }
    const rm = /^\s*(?:[-*+]\s+)?(exam-retention|retention)\s*:\s*([\d.,]+)\s*%?\s*$/i.exec(line);
    if (rm && parseRetention(rm[2]) != null) { cur[rm[1].toLowerCase() === 'retention' ? 'retention' : 'examRetention'] = parseRetention(rm[2]); continue; }
    const xm = /^\s*(?:[-*+]\s+)?exam\s*:\s*(\d{4}-\d{2}-\d{2})\s*$/i.exec(line);
    if (xm && isoToDay(xm[1]) != null) { cur.exam = isoToDay(xm[1]); continue; }
    const fm = SLIDES_LINE_RE.exec(line);
    if (fm) { cur.slides.push(fm[1]); continue; }
    const dm = FILE_LINE_RE.exec(line);
    if (dm) { if (isoToDay(dm[1]) != null) cur.files.push({ day: isoToDay(dm[1]), path: dm[2].normalize('NFC') }); continue; }
    const wm = NO_VL_LINE_RE.exec(line);
    if (wm) { cur.noVL.push(wm[1].normalize('NFC')); continue; }
    const om = /^\s*(?:[-*+]\s+)?order\s*:\s*(random|date-asc|date-desc)\s*$/i.exec(line);
    if (om) { cur.order = om[1].toLowerCase(); continue; }
    const vm = VL_LINE_RE.exec(line);
    const day = vm && isoToDay(vm[1]);
    if (day != null && vm[2].trim()) cur.titles.set(day, vm[2].trim());
  }
  return decks.filter((d) => d.tag);
}

/** Optionen eines Stapels in Review.md und wie ihre Zeilen erkannt werden (Schreibweise beim Schreiben: erster Name). */
const DECK_OPTION_RE = {
  new: /^\s*(?:[-*+]\s+)?(?:new|neu)\s*:/i,
  order: /^\s*(?:[-*+]\s+)?order\s*:/i,
  retention: /^\s*(?:[-*+]\s+)?retention\s*:/i,
  exam: /^\s*(?:[-*+]\s+)?exam\s*:/i,
  'exam-retention': /^\s*(?:[-*+]\s+)?exam-retention\s*:/i,
};

/**
 * Setzt Optionen des Stapels `deckName` in Review.md: { new, order, retention, exam, 'exam-retention' } → Wert
 * (Text, wie er hinter `- key: ` stehen soll) oder null (Zeile entfernen). Vorhandene Zeilen werden ersetzt,
 * neue kommen hinter die letzte tag:/Options-Zeile des Abschnitts (vor die vl:-Zeilen).
 */
export function setDeckOptions(text, deckName, opts) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const isHead = (l) => /^#{1,6}\s/.test(l);
  const start = lines.findIndex((l) => { const m = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(l); return m && m[1] === deckName; });
  if (start < 0) throw new Error(`Stapel „${deckName}“ nicht in ${CONFIG_PATH}`);
  const sectionEnd = () => { const e = lines.findIndex((l, i) => i > start && isHead(l)); return e < 0 ? lines.length : e; };
  for (const [key, value] of Object.entries(opts)) {
    const re = DECK_OPTION_RE[key];
    if (!re) continue;
    let end = sectionEnd();
    // alle Zeilen dieser Option im Abschnitt (exam: nicht mit exam-retention: verwechseln)
    const hits = [];
    for (let i = start + 1; i < end; i++) if (re.test(lines[i]) && !(key === 'exam' && DECK_OPTION_RE['exam-retention'].test(lines[i]))) hits.push(i);
    if (value == null || value === '') { for (const i of hits.reverse()) lines.splice(i, 1); continue; }
    const line = `- ${key}: ${value}`;
    if (hits.length) {
      lines[hits[0]] = line;
      for (const i of hits.slice(1).reverse()) lines.splice(i, 1);
      continue;
    }
    end = sectionEnd();
    let at = start + 1;
    for (let i = start + 1; i < end; i++) {
      if (/^\s*(?:[-*+]\s+)?tags?\s*:/i.test(lines[i]) || Object.values(DECK_OPTION_RE).some((r) => r.test(lines[i]))) at = i + 1;
    }
    lines.splice(at, 0, line);
  }
  return lines.join(nl);
}

/** Zeilen des Abschnitts `deckName` in Review.md mit `fn(zeilen)` ersetzen. */
function editSection(text, deckName, fn) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => { const m = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(l); return m && m[1] === deckName; });
  if (start < 0) throw new Error(`Stapel „${deckName}“ nicht in ${CONFIG_PATH}`);
  let end = lines.findIndex((l, i) => i > start && /^#{1,6}\s/.test(l));
  if (end < 0) end = lines.length;
  lines.splice(start + 1, end - start - 1, ...fn(lines.slice(start + 1, end)));
  return lines.join(nl);
}

const isDeckOption = (l) => /^\s*(?:[-*+]\s+)?tags?\s*:/i.test(l) || SLIDES_LINE_RE.test(l) || Object.values(DECK_OPTION_RE).some((r) => r.test(l));

/** Folien-Ordner des Stapels `deckName` in Review.md setzen (ein Pfad je Zeile, leer = keiner): ersetzt alle `- folien:`-Zeilen. */
export function setDeckSlides(text, deckName, paths) {
  return editSection(text, deckName, (lines) => {
    const section = lines.filter((l) => !SLIDES_LINE_RE.test(l));
    // hinter die letzte tag:/Options-Zeile, vor die vl:-Zeilen
    section.splice(section.findLastIndex(isDeckOption) + 1, 0, ...paths.map((p) => p.trim()).filter(Boolean).map((p) => `- folien: ${p}`));
    return section;
  });
}

const samePath = (a, b) => a.normalize('NFC') === b.normalize('NFC');

/**
 * Dateien (Pfade ab Folien-Ordner) in Review.md zuordnen: `change` = { assign: Tag } → `- datei: JJJJ-MM-TT Pfad`,
 * { unassign: Tag } → Zeile weg, { noVL: true | false } → `- ohne-vl: Pfad` setzen bzw. entfernen (Ordner enden mit „/“).
 */
export function setDeckFiles(text, deckName, paths, change) {
  return editSection(text, deckName, (lines) => {
    let out = lines;
    for (const path of paths.map((p) => p.normalize('NFC'))) {
      const isFile = (l, day) => { const m = FILE_LINE_RE.exec(l); return !!m && isoToDay(m[1]) === day && samePath(m[2], path); };
      const isNoVL = (l) => { const m = NO_VL_LINE_RE.exec(l); return !!m && samePath(m[1], path); };
      if (change.unassign != null) { out = out.filter((l) => !isFile(l, change.unassign)); continue; }
      out = out.filter((l) => !isNoVL(l)); // „braucht keine VL“ und eine Zuordnung schließen sich aus
      let line = null;
      if (change.assign != null) { if (!out.some((l) => isFile(l, change.assign))) line = `- datei: ${dayToIso(change.assign)} ${path}`; }
      else if (change.noVL) line = `- ohne-vl: ${path}`;
      if (!line) continue;
      const vl = change.assign == null ? -1 : out.findLastIndex((l) => (VL_LINE_RE.exec(l) || FILE_LINE_RE.exec(l))?.[1] === dayToIso(change.assign));
      const last = out.findLastIndex((l) => isDeckOption(l) || VL_LINE_RE.test(l) || FILE_LINE_RE.test(l) || NO_VL_LINE_RE.test(l));
      out.splice((vl >= 0 ? vl : last) + 1, 0, line); // direkt unter die VL, sonst ans Ende der Angaben
    }
    return out;
  });
}

/** Neues Fach (Stapel) ans Ende von Review.md: `## Name` und `- tag: #tag`. */
export function addDeck(text, name, tag) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const base = text.replace(/\s+$/, '');
  return (base ? base + nl + nl : '') + `## ${name}${nl}- tag: #${tag.replace(/^#/, '')}${nl}`;
}

/** Tag-Vorschlag aus dem Fachnamen: „Datenbanken WS26“ → uni/datenbanken-ws26. */
export function tagFromName(name) {
  const slug = name.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug ? 'uni/' + slug : '';
}

/* Einstellungen in der Frontmatter von Review.md (alle optional) */
export const DEFAULTS = { newPerDay: 5, fixedPerDay: 5, fixedName: 'Feste Intervalle', retention: 0.95, examRetention: 0.95, weights: null, trained: null };
const SETTING_KEYS = { newPerDay: 'new-per-day', fixedPerDay: 'fixed-per-day', fixedName: 'fixed-name', retention: 'retention', examRetention: 'exam-retention',
  weights: 'fsrs-weights', trained: 'fsrs-trained' };

/** Erinnerungsrate 0.7–0.99; „90“ bzw. „90 %“ geht auch. Ungültig → null. */
export function parseRetention(v) {
  let n = parseFloat(String(v ?? '').replace(',', '.'));
  if (!(n > 0)) return null;
  if (n > 1) n /= 100;
  n = Math.round(n * 1000) / 1000;
  return n >= 0.7 && n <= 0.99 ? n : null;
}

// kurzzeitig deutsch geschrieben: wird noch gelesen und beim nächsten Speichern ersetzt
const OLD_KEYS = { newPerDay: 'neu-pro-tag', fixedPerDay: 'intervalle-pro-tag', fixedName: 'intervalle-name', retention: 'retention', examRetention: 'exam-retention',
  weights: 'fsrs-weights', trained: 'fsrs-trained' };

/** { newPerDay, fixedPerDay, fixedName } aus der Frontmatter von Review.md, sonst die Standardwerte. */
export function reviewSettings(text) {
  const fm = parseFrontmatter(text || '');
  const get = (k) => fm[SETTING_KEYS[k]] ?? fm[OLD_KEYS[k]];
  const num = (k, d) => { const v = parseInt(get(k), 10); return v >= 0 ? v : d; };
  return {
    newPerDay: num('newPerDay', DEFAULTS.newPerDay),
    fixedPerDay: num('fixedPerDay', DEFAULTS.fixedPerDay),
    fixedName: (get('fixedName') || '').trim() || DEFAULTS.fixedName,
    retention: parseRetention(get('retention')) ?? DEFAULTS.retention,
    examRetention: parseRetention(get('examRetention')) ?? DEFAULTS.examRetention,
    // eigene (trainierte) Gewichte: 21 Zahlen, sonst Standard
    weights: (() => { const w = String(get('weights') || '').split(/[,\s]+/).filter(Boolean).map(Number); return validWeights(w) ? w : null; })(),
    trained: (get('trained') || '').trim() || null,
  };
}

/** Eine Einstellung in die Frontmatter von Review.md schreiben (Standardwert → Feld weg). */
export function setReviewSetting(text, key, value) {
  // start-ease galt nur für den alten Algorithmus (SM-2)
  const v = value == null || value === DEFAULTS[key] ? null : Array.isArray(value) ? value.join(', ') : String(value);
  return setFrontmatterFields(text, { 'start-ease': null, [OLD_KEYS[key]]: null, [SETTING_KEYS[key]]: v });
}

const SLIDES_LINE_RE = /^\s*(?:[-*+]\s+)?folien\s*:\s*(\S.*?)\s*$/i;
const FILE_LINE_RE = /^\s*(?:[-*+]\s+)?datei\s*:\s*(\d{4}-\d{2}-\d{2})\s+(\S.*?)\s*$/i;
const NO_VL_LINE_RE = /^\s*(?:[-*+]\s+)?ohne-vl\s*:\s*(\S.*?)\s*$/i;
const VL_LINE_RE = /^\s*(?:[-*+]\s+)?vl\s*:\s*(\d{4}-\d{2}-\d{2})\s+(.*)$/i;

/**
 * Setzt den Titel der VL `day` im Stapel `deckName` in Review.md: ersetzt die vorhandene `- vl:`-Zeile, entfernt sie
 * (leerer Titel) oder fügt sie am Ende des Stapel-Abschnitts ein (nach den tag:/vl:-Zeilen, sortiert nach Datum).
 */
export function setVLTitle(text, deckName, day, title) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => { const m = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(l); return m && m[1] === deckName; });
  if (start < 0) throw new Error(`Stapel „${deckName}“ nicht in ${CONFIG_PATH}`);
  let end = lines.findIndex((l, i) => i > start && /^#{1,6}\s/.test(l));
  if (end < 0) end = lines.length;
  const iso = dayToIso(day);
  const t = String(title || '').replace(/\s+/g, ' ').trim();
  const line = `- vl: ${iso} ${t}`;
  const at = lines.findIndex((l, i) => i > start && i < end && VL_LINE_RE.exec(l)?.[1] === iso);
  if (at >= 0) {
    if (t) lines[at] = line; else lines.splice(at, 1);
    return lines.join(nl);
  }
  if (!t) return text;
  // nach der letzten tag:/vl:-Zeile mit früherem Datum einfügen
  let pos = start + 1;
  for (let i = start + 1; i < end; i++) {
    const vm = VL_LINE_RE.exec(lines[i]);
    if (/^\s*(?:[-*+]\s+)?tags?\s*:/i.test(lines[i]) || (vm && vm[1] < iso)) pos = i + 1;
  }
  lines.splice(pos, 0, line);
  return lines.join(nl);
}

const hasTag = (tagsLower, wanted) => tagsLower.some((t) => wanted.some((w) => t === w || t.startsWith(w + '/')));

/** Gehört die Notiz zum Stapel? */
export function inDeck(note, deck) {
  return hasTag(note.tagsLower, [deck.tag.toLowerCase()]);
}

/* ---------- Review-Status ---------- */

// Pro Frage: open (unbearbeitet, Standard), ready (wird abgefragt), skip (nicht abfragen, z. B. Orga-Fragen),
// attention (rot: die Karte ist schlecht und muss überarbeitet werden – bis dahin nicht abfragen, Lernstand bleibt).
export const STATE_FIELD = 'review-state';
export const STATES = ['open', 'ready', 'skip', 'attention'];
/** Kommt eine Karte mit diesem Status in keinem Review vor (auch nicht mit festem Intervall)? */
export const isParked = (state) => state === 'skip' || state === 'attention';

/** Status ohne Feld: Notizen mit SR-Stand wurden schon wiederholt und gelten als ready, sonst open. */
const implicitState = (text) => (srState(text) ? 'ready' : 'open');

/** Status aus der Frontmatter (`review-state`), ohne Feld siehe implicitState. */
export function reviewState(text) {
  const v = String(parseFrontmatter(text)[STATE_FIELD] || '').toLowerCase();
  return STATES.includes(v) ? v : implicitState(text);
}

/** Setzt den Status; das Feld steht nur in der Datei, wenn es vom Standard abweicht (open meist ohne Feld). */
export function setReviewState(text, state) {
  const without = setFrontmatterFields(text, { [STATE_FIELD]: null });
  return reviewState(without) === state ? without : setFrontmatterFields(text, { [STATE_FIELD]: state });
}

/** Antippen des Punkts: offen → bereit → nicht abfragen → offen; rot → bereit (überarbeitet). */
export const nextReviewState = (state) => ({ open: 'ready', ready: 'skip', skip: 'open', attention: 'ready' }[state]);

/** { open, ready, skip, attention } über Notizen. */
export function countStates(notes) {
  const out = { open: 0, ready: 0, skip: 0, attention: 0 };
  for (const n of notes) out[reviewState(n.text)]++;
  return out;
}

export const isConfig = (path) => path.toLowerCase() === CONFIG_PATH.toLowerCase();

/* ---------- Ganze VL ausschalten ---------- */

const BEFORE_FIELD = 'review-state-vorher'; // Status vor dem Ausschalten, damit Einschalten ihn genau wiederherstellt

const before = (text) => { const v = parseFrontmatter(text)[BEFORE_FIELD]; return STATES.includes(v) ? v : null; };

/**
 * Ausgeschaltete VL: über den Schalter (nur von Hand grau zählt nicht) alle Fragen „nicht abfragen“; beim Ausschalten
 * aktiv gelassene dürfen bereit sein. Kommt eine offene oder rote dazu, zählt die VL wieder.
 */
export const isOff = (notes) => notes.length > 0 && notes.every((n) => ['skip', 'ready'].includes(reviewState(n.text))) && notes.some((n) => before(n.text));

/** Frage ausschalten (nicht abfragen, Status gemerkt; Lernstand bleibt). Mit `keepActive` werden bereite weiter abgefragt. */
export function switchOff(text, keepActive = false) {
  const st = reviewState(text);
  if (st === 'skip' && before(text)) return text;
  return setFrontmatterFields(keepActive && st === 'ready' ? text : setReviewState(text, 'skip'), { [BEFORE_FIELD]: st });
}

/** Wieder einschalten: gemerkter Status (ohne gemerkten bleibt sie, wie sie ist). */
export function switchOn(text) {
  const st = before(text);
  const clean = setFrontmatterFields(text, { [BEFORE_FIELD]: null });
  return st && reviewState(text) === 'skip' ? setReviewState(clean, st) : clean;
}

/* ---------- Karten ---------- */

/**
 * Alle Karten am Tag `day`. Feste Intervalle haben Vorrang: eine Notiz mit #review/<intervall>
 * ist nie zusätzlich eine SR-Karte. Aus den Stapeln zählen nur Notizen mit Review-Status ready;
 * Notizen mit Status skip (aussortiert) oder attention (überarbeiten) kommen gar nicht vor – auch nicht mit festem Intervall.
 * Karte: { path, kind: 'sr'|'fixed', decks: [Index], isNew, due, overdue, interval, unseeded,
 *   startedToday (sr: heute zum ersten Mal bewertet), doneToday (fest: heute erledigt), keep (#keep),
 *   paused (Klausur vorbei, nicht #keep), recall (sr: Erinnerung heute 0–1, null bei neuen) }
 */
/** #review/first: Karte kommt am Anfang der Sitzung (z. B. „Wofür bist du heute dankbar?“). */
export const isFirst = (tags) => tags.some((t) => t.toLowerCase() === REVIEW_PREFIX + 'first');

export function buildCards(notes, decks, day) {
  const cards = [];
  for (const n of notes) {
    if (isConfig(n.path)) continue;
    const first = isFirst(n.tags);
    // nur #review/first ohne eigenes Intervall: täglich
    const iv = fixedInterval(n.tags) || (first ? { n: 1, unit: 'd' } : null);
    if (iv) {
      if (isParked(reviewState(n.text))) continue;
      const last = reviewedDay(n.tags);
      const due = last == null ? day : addInterval(last, iv);
      cards.push({ path: n.path, kind: 'fixed', decks: [], interval: iv, isNew: false, first,
        unseeded: last == null, due, overdue: day - due, doneToday: last === day });
      continue;
    }
    if (reviewState(n.text) !== 'ready') continue;
    const idx = [];
    decks.forEach((d, i) => { if (inDeck(n, d)) idx.push(i); });
    if (!idx.length) continue;
    const st = srState(n.text);
    const keep = isKeep(n.tags);
    // Klausur aller Stapel der Karte vorbei und nicht fürs Leben: pausiert
    const paused = !keep && idx.every((i) => decks[i].exam != null && decks[i].exam < day);
    cards.push({ path: n.path, kind: 'sr', decks: idx, isNew: !st, first, due: st ? st.due : null,
      overdue: st ? day - st.due : 0, unseeded: false, keep, paused, recall: recall(st, day),
      startedToday: !!st && isoToDay(parseFrontmatter(n.text)[START_FIELD]) === day });
  }
  return cards;
}

/** Zufälliges Startdatum für ein festes Intervall ohne #reviewed/… (wie im Obsidian-Snippet). */
export function seedDay(iv, day, rand = Math.random) {
  return day - Math.floor(rand() * (addInterval(day, iv) - day));
}

/* ---------- Antworten ---------- */

const ANSWER_RE = /^::\d{2}\.\d{2}\.\d{4}::\s*$/;

/** Teilt den Inhalt in Rückseite und eigene Antworten (ab der ersten Zeile `::TT.MM.JJJJ::`). */
export function splitAnswers(body) {
  const lines = body.split(/\r?\n/);
  const i = lines.findIndex((l) => ANSWER_RE.test(l));
  if (i < 0) return { back: body, answers: '', count: 0 };
  return {
    back: lines.slice(0, i).join('\n'),
    answers: lines.slice(i).join('\n'),
    count: lines.filter((l) => ANSWER_RE.test(l)).length,
  };
}

/**
 * Ersetzt die Rückseite (Inhalt zwischen Tag-Zeile und erster `::TT.MM.JJJJ::`-Antwort) durch `back`.
 * Frontmatter (Lernstand, Status), Tag-Zeile und die notierten Antworten bleiben unverändert.
 */
export function setCardBack(text, back) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const { bom, front, body } = splitFrontmatter(text);
  const lines = body.split(/\r?\n/);
  const head = lines.length && /^\s*#[^\s#]/.test(lines[0]) ? [lines.shift()] : [];
  const i = lines.findIndex((l) => ANSWER_RE.test(l));
  const answers = i < 0 ? [] : lines.slice(i);
  while (answers.length && !answers.at(-1).trim()) answers.pop();
  const parts = [...head, ...back.trim().split(/\r?\n/)];
  if (answers.length) parts.push('', ...answers);
  return bom + front + parts.join(nl) + nl;
}

/** Hängt eine Antwort wie das Snippet („New Answer“) ans Dateiende an. */
export function appendAnswer(text, answer, day) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  // „?? …“ (Frage an Claude, cardask.js) wird ein eigener Punkt
  const item = answer.trim().split(/\r?\n/).reduce((out, l, i) => {
    const ask = /^\s*(?:[-*+]\s+)?(\?\?.*)$/.exec(l);
    return out + (i ? nl : '') + (ask ? '- ' + ask[1] : (i ? '  ' : '- ') + l);
  }, '');
  const base = text.replace(/\s+$/, '');
  return base + nl + nl + `::${dayToGerman(day)}::` + nl + item + nl;
}

/** Frage an Claude anhängen („- ?? …“), unter die heutige Datumszeile, wenn sie schon die letzte ist. */
export function appendAsk(text, frage, day) {
  const last = [...text.matchAll(/^::(\d{2}\.\d{2}\.\d{4})::\s*$/gm)].at(-1);
  if (last?.[1] !== dayToGerman(day)) return appendAnswer(text, '?? ' + frage.trim(), day);
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  return text.replace(/\s+$/, '') + nl + '- ?? ' + frage.trim().split(/\r?\n/).join(nl + '  ') + nl;
}

/** Text ohne Frontmatter und ohne Tag-Zeile am Anfang. */
export function cardBody(text) {
  const lines = splitFrontmatter(text).body.split(/\r?\n/);
  if (lines.length && /^\s*#[^\s#]/.test(lines[0])) lines.shift();
  return lines.join('\n').replace(/^\s*\n/, '');
}
