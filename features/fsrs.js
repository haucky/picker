// FSRS-6 (Free Spaced Repetition Scheduler): Gedächtnismodell mit Stabilität S (Tage, bis die Erinnerung auf 90 %
// fällt) und Schwierigkeit D (1–10). Formeln und Standardgewichte portiert aus ts-fsrs 6.0.1
// (https://github.com/open-spaced-repetition/ts-fsrs, MIT-Lizenz, © open-spaced-repetition), ohne Lernschritte:
// gerechnet wird in ganzen Tagen.

export const WEIGHTS = Object.freeze([
  0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796,
  1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
]);

// Bewertungen: Nochmal, Schwer, Gut, Leicht
export const GRADE = { again: 1, hard: 2, good: 3, easy: 4 };

const S_MIN = 0.001;
const S_MAX = 36500;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

const w = WEIGHTS;
const DECAY = -w[20];
const FACTOR = Math.exp(Math.log(0.9) / DECAY) - 1;

/** Wahrscheinlichkeit, die Karte nach `days` Tagen noch zu wissen (Stabilität `s`). */
export function retrievability(days, s) {
  if (!(s > 0)) return 0;
  return Math.pow(1 + FACTOR * Math.max(0, days) / s, DECAY);
}

/** Abstand in Tagen, nach dem die Erinnerung auf `retention` fällt (mindestens 1). */
export function interval(s, retention) {
  return Math.max(1, Math.round((s / FACTOR) * (Math.pow(retention, 1 / DECAY) - 1)));
}

const initStability = (g) => clamp(w[g - 1], S_MIN, S_MAX);
const initDifficulty = (g) => w[4] - Math.exp((g - 1) * w[5]) + 1;

function nextDifficulty(d, g) {
  const delta = -w[6] * (g - 3);
  const next = d + (delta * (10 - d)) / 9; // lineare Dämpfung
  return clamp(w[7] * initDifficulty(GRADE.easy) + (1 - w[7]) * next, 1, 10); // Rückkehr zum Mittel
}

function recallStability(d, s, r, g) {
  const hard = g === GRADE.hard ? w[15] : 1;
  const easy = g === GRADE.easy ? w[16] : 1;
  return clamp(s * (1 + Math.exp(w[8]) * (11 - d) * Math.pow(s, -w[9]) * (Math.exp((1 - r) * w[10]) - 1) * hard * easy), S_MIN, S_MAX);
}

function forgetStability(d, s, r) {
  return clamp(w[11] * Math.pow(d, -w[12]) * (Math.pow(s + 1, w[13]) - 1) * Math.exp((1 - r) * w[14]), S_MIN, S_MAX);
}

function sameDayStability(s, g) {
  const inc = Math.pow(s, -w[19]) * Math.exp(w[17] * (g - 3 + w[18]));
  return clamp(s * (g >= GRADE.hard ? Math.max(inc, 1) : inc), S_MIN, S_MAX);
}

/**
 * Neuer Gedächtniszustand nach einer Bewertung `g` (1–4), `days` Tage nach der letzten Wiederholung.
 * `mem` = { stability, difficulty } oder null für eine neue Karte. Gibt { stability, difficulty } zurück.
 */
export function step(mem, days, g) {
  if (!mem) return { stability: initStability(g), difficulty: clamp(initDifficulty(g), 1, 10) };
  const { stability: s, difficulty: d } = mem;
  let next;
  if (days <= 0) next = sameDayStability(s, g);
  else {
    const r = retrievability(days, s);
    next = g === GRADE.again ? clamp(s / Math.exp(w[17] * w[18]), S_MIN, forgetStability(d, s, r)) : recallStability(d, s, r, g);
  }
  return { stability: next, difficulty: nextDifficulty(d, g) };
}
