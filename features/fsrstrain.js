// FSRS auf die eigenen Bewertungen trainieren (fsrs-log der Karten). Gleiches Modell und gleiche Fehlerfunktion
// wie der offizielle Optimierer (fsrs-rs): Log-Loss der vorhergesagten Erinnerung bei jeder Wiederholung mit
// Abstand ≥ 1 Tag („gewusst“ = Note 2–4). Training vereinfacht: Adam mit numerischen Gradienten über alle Daten,
// mit Strafterm zu den Standardgewichten (wirkt bei wenig Daten stark, bei vielen kaum) – keine Daten im Netz.
import { WEIGHTS, BOUNDS, makeModel } from './fsrs.js';

export const MIN_REVIEWS = 50; // darunter kein Training
export const GOOD_REVIEWS = 1000; // ab hier verlässlich

/** Was die Gewichte bedeuten (für die Anzeige). */
export const WEIGHT_INFO = [
  ['Start-Stabilität nach „Nochmal“', 'Tage'], ['Start-Stabilität nach „Schwer“', 'Tage'],
  ['Start-Stabilität nach „Gut“', 'Tage'], ['Start-Stabilität nach „Leicht“', 'Tage'],
  ['Start-Schwierigkeit', ''], ['Wie stark die erste Bewertung die Schwierigkeit verschiebt', ''],
  ['Wie stark jede Bewertung die Schwierigkeit ändert', ''], ['Rückkehr der Schwierigkeit zum Mittel', ''],
  ['Grundzuwachs der Stabilität beim Erinnern', ''], ['Bremse: weniger Zuwachs bei schon stabilen Karten', ''],
  ['Bonus, wenn eine fast vergessene Karte doch sitzt', ''],
  ['Stabilität nach dem Vergessen: Grundwert', ''], ['… Einfluss der Schwierigkeit', ''],
  ['… Einfluss der Stabilität davor', ''], ['… Einfluss, wie sicher sie vorher war', ''],
  ['Faktor für „Schwer“', ''], ['Faktor für „Leicht“', ''],
  ['Am selben Tag nochmal: Stärke', ''], ['Am selben Tag nochmal: Verschiebung', ''], ['Am selben Tag nochmal: Bremse', ''],
  ['Form der Vergessenskurve', ''],
];
export const WEIGHT_GROUPS = [
  ['Erste Bewertung', [0, 1, 2, 3, 4, 5]], ['Schwierigkeit', [6, 7]], ['Erinnern', [8, 9, 10, 15, 16]],
  ['Vergessen', [11, 12, 13, 14]], ['Am selben Tag', [17, 18, 19]], ['Vergessenskurve', [20]],
];

/**
 * Lernverläufe → Sequenzen [{ dt, g }] (dt = Tage seit der vorigen Bewertung). Ein Neustart (Note 0, ⟲ Neu lernen)
 * beginnt eine neue Sequenz; Sequenzen mit nur einer Bewertung tragen nichts bei.
 */
export function buildDataset(logs) {
  const seqs = [];
  for (const log of logs) {
    let cur = [];
    let prev = null;
    for (const { day, grade } of [...log].sort((a, b) => a.day - b.day)) {
      if (grade === 0) { if (cur.length > 1) seqs.push(cur); cur = []; prev = null; continue; }
      cur.push({ dt: prev == null ? 0 : day - prev, g: grade });
      prev = day;
    }
    if (cur.length > 1) seqs.push(cur);
  }
  return seqs;
}

/** Bewertungen, die fürs Training zählen (Abstand ≥ 1 Tag nach einer früheren Bewertung). */
export const countReviews = (seqs) => seqs.reduce((n, s) => n + s.filter((r, i) => i > 0 && r.dt > 0).length, 0);

/** Güte der Gewichte `w` auf den Daten: { logloss, n, predicted (mittlere Vorhersage), actual (gewusst-Quote) }. */
export function evaluate(w, seqs) {
  const m = makeModel(w);
  let sum = 0, n = 0, p = 0, y = 0;
  for (const seq of seqs) {
    let mem = null;
    for (const r of seq) {
      if (mem && r.dt > 0) {
        const R = Math.min(1 - 1e-6, Math.max(1e-6, m.retrievability(r.dt, mem.stability)));
        const ok = r.g > 1 ? 1 : 0;
        sum -= ok ? Math.log(R) : Math.log(1 - R);
        n++; p += R; y += ok;
      }
      mem = m.step(mem, r.dt, r.g);
    }
  }
  return { logloss: n ? sum / n : 0, n, predicted: n ? p / n : 0, actual: n ? y / n : 0 };
}

// Training in normierten Koordinaten x = (w − Standard) / scale, damit alle Gewichte ähnlich große Schritte machen
const SCALE = WEIGHTS.map((d, i) => Math.max(Math.abs(d) * 0.5, (BOUNDS[i][1] - BOUNDS[i][0]) * 0.02, 0.01));
const toW = (x) => {
  const w = x.map((v, i) => Math.min(BOUNDS[i][1], Math.max(BOUNDS[i][0], WEIGHTS[i] + v * SCALE[i])));
  for (let i = 1; i < 4; i++) w[i] = Math.max(w[i], w[i - 1]); // Start-Stabilität: Nochmal ≤ Schwer ≤ Gut ≤ Leicht
  return w;
};
const GAMMA = 2; // Strafterm-Stärke (geteilt durch die Anzahl Bewertungen)

/**
 * Trainiert neue Gewichte. `start` = bisher verwendete Gewichte (Startpunkt), onProgress(0..1) für die Anzeige;
 * gibt { weights, before, after, iterations } zurück. Läuft in kleinen Schritten, damit die Oberfläche reagiert.
 */
export async function train(seqs, { start = WEIGHTS, onProgress, maxIter = 300, signal } = {}) {
  const n = countReviews(seqs);
  if (n < MIN_REVIEWS) throw new Error(`Zu wenig Bewertungen (${n} von mindestens ${MIN_REVIEWS})`);
  const penalty = (x) => (GAMMA / n) * x.reduce((s, v) => s + v * v, 0);
  const objective = (x) => evaluate(toW(x), seqs).logloss + penalty(x);
  let x = start.map((v, i) => (v - WEIGHTS[i]) / SCALE[i]);
  const m = new Array(21).fill(0);
  const v = new Array(21).fill(0);
  const lr = 0.05, b1 = 0.9, b2 = 0.999, eps = 1e-8, h = 1e-3;
  let best = { x: [...x], f: objective(x) };
  let stale = 0;
  let it = 0;
  for (; it < maxIter; it++) {
    if (signal?.aborted) throw new Error('abgebrochen');
    const g = x.map((_, i) => {
      const a = [...x]; a[i] += h;
      const b = [...x]; b[i] -= h;
      return (objective(a) - objective(b)) / (2 * h);
    });
    for (let i = 0; i < 21; i++) {
      m[i] = b1 * m[i] + (1 - b1) * g[i];
      v[i] = b2 * v[i] + (1 - b2) * g[i] * g[i];
      const mh = m[i] / (1 - b1 ** (it + 1));
      const vh = v[i] / (1 - b2 ** (it + 1));
      x[i] -= (lr * mh) / (Math.sqrt(vh) + eps);
    }
    x = toW(x).map((w, i) => (w - WEIGHTS[i]) / SCALE[i]); // Grenzen einhalten
    const f = objective(x);
    if (f < best.f - 1e-7) { best = { x: [...x], f }; stale = 0; } else if (++stale >= 25) break;
    onProgress?.((it + 1) / maxIter);
    if (it % 2 === 1) await new Promise((r) => setTimeout(r));
  }
  onProgress?.(1);
  const weights = toW(best.x).map((w) => Math.round(w * 10000) / 10000);
  return { weights, before: evaluate(start, seqs), after: evaluate(weights, seqs), iterations: it, reviews: n };
}

/** Wirkung in Tagen: Abstände bei immer derselben Bewertung (neue Karte, pünktlich wiederholt). */
export function chain(w, grade, steps, retention) {
  const m = makeModel(w);
  let mem = null, dt = 0;
  const out = [];
  for (let k = 0; k < steps; k++) {
    mem = m.step(mem, dt, grade);
    dt = grade === 1 ? 1 : m.interval(mem.stability, retention);
    out.push(dt);
  }
  return out;
}
