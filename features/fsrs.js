// FSRS-6 (Free Spaced Repetition Scheduler): Gedächtnismodell mit Stabilität S (Tage, bis die Erinnerung auf 90 %
// fällt) und Schwierigkeit D (1–10). Formeln, Standardgewichte und Grenzen portiert aus ts-fsrs 6.0.1
// (https://github.com/open-spaced-repetition/ts-fsrs, MIT-Lizenz, © open-spaced-repetition), ohne Lernschritte:
// gerechnet wird in ganzen Tagen. Eigene (trainierte) Gewichte: setWeights() bzw. makeModel().

export const WEIGHTS = Object.freeze([
  0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796,
  1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
]);

// erlaubte Bereiche der Gewichte (wie ts-fsrs/fsrs-rs)
export const BOUNDS = Object.freeze([
  [0.001, 100], [0.001, 100], [0.001, 100], [0.001, 100], [1, 10], [0.001, 4], [0.001, 4], [0.001, 0.75],
  [0, 4.5], [0, 0.8], [0.001, 3.5], [0.001, 5], [0.001, 0.25], [0.001, 0.9], [0, 4], [0, 1], [1, 6],
  [0, 2], [0, 2], [0.01, 0.8], [0.1, 0.8],
]);

// Bewertungen: Nochmal, Schwer, Gut, Leicht
export const GRADE = { again: 1, hard: 2, good: 3, easy: 4 };

const S_MIN = 0.001;
const S_MAX = 36500;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/** Gültige Gewichte? (21 Zahlen in den Grenzen) */
export const validWeights = (w) => Array.isArray(w) && w.length === 21 && w.every((x, i) => Number.isFinite(x) && x >= BOUNDS[i][0] && x <= BOUNDS[i][1]);

/** Modell mit den Gewichten `w`: { retrievability, interval, step }. */
export function makeModel(w) {
  const DECAY = -w[20];
  const FACTOR = Math.exp(Math.log(0.9) / DECAY) - 1;

  /** Wahrscheinlichkeit, die Karte nach `days` Tagen noch zu wissen (Stabilität `s`). */
  const retrievability = (days, s) => (s > 0 ? Math.pow(1 + (FACTOR * Math.max(0, days)) / s, DECAY) : 0);

  /** Abstand in Tagen, nach dem die Erinnerung auf `retention` fällt (mindestens 1). */
  const interval = (s, retention) => Math.max(1, Math.round((s / FACTOR) * (Math.pow(retention, 1 / DECAY) - 1)));

  const initDifficulty = (g) => w[4] - Math.exp((g - 1) * w[5]) + 1;
  const D_EASY = initDifficulty(GRADE.easy);

  /**
   * Neuer Gedächtniszustand nach einer Bewertung `g` (1–4), `days` Tage nach der letzten Wiederholung.
   * `mem` = { stability, difficulty } oder null für eine neue Karte.
   */
  function step(mem, days, g) {
    if (!mem) return { stability: clamp(w[g - 1], S_MIN, S_MAX), difficulty: clamp(initDifficulty(g), 1, 10) };
    const s = mem.stability;
    const d = mem.difficulty;
    let next;
    if (days <= 0) { // am selben Tag nochmal
      const inc = Math.pow(s, -w[19]) * Math.exp(w[17] * (g - 3 + w[18]));
      next = s * (g >= GRADE.hard ? Math.max(inc, 1) : inc);
    } else {
      const r = retrievability(days, s);
      if (g === GRADE.again) {
        const forget = w[11] * Math.pow(d, -w[12]) * (Math.pow(s + 1, w[13]) - 1) * Math.exp((1 - r) * w[14]);
        next = Math.min(s / Math.exp(w[17] * w[18]), forget);
      } else {
        const hard = g === GRADE.hard ? w[15] : 1;
        const easy = g === GRADE.easy ? w[16] : 1;
        next = s * (1 + Math.exp(w[8]) * (11 - d) * Math.pow(s, -w[9]) * (Math.exp((1 - r) * w[10]) - 1) * hard * easy);
      }
    }
    const delta = -w[6] * (g - 3);
    const nd = d + (delta * (10 - d)) / 9; // lineare Dämpfung
    return { stability: clamp(next, S_MIN, S_MAX), difficulty: clamp(w[7] * D_EASY + (1 - w[7]) * nd, 1, 10) };
  }

  return { retrievability, interval, step };
}

let active = makeModel(WEIGHTS);
let activeWeights = WEIGHTS;

/** Eigene Gewichte verwenden (ungültig/null → Standard). */
export function setWeights(w) {
  const next = validWeights(w) ? w : WEIGHTS;
  if (next.join() === activeWeights.join()) return;
  activeWeights = next;
  active = makeModel(next);
}
export const currentWeights = () => activeWeights;

export const retrievability = (days, s) => active.retrievability(days, s);
export const interval = (s, retention) => active.interval(s, retention);
export const step = (mem, days, g) => active.step(mem, days, g);
