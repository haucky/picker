// FSRS auf die eigenen Bewertungen trainieren (fsrs-log der Karten) – Nachbau des offiziellen FSRS-6-Optimierers
// (fsrs-rs, BSD-3, github.com/open-spaced-repetition/fsrs-rs: parameter_initialization.rs, training.rs, dataset.rs):
//  1. Ausreißer filtern: seltene oder sehr lange Abstände nach der ersten Bewertung fliegen samt Karte raus.
//  2. Start-Stabilitäten (w0–w3) direkt schätzen: Wie oft wusstest du eine Karte beim ersten Wiederholen,
//     je nach erster Bewertung und Abstand? Fehlende Bewertungen werden aus den anderen ergänzt.
//  3. Mini-Batch-Adam (5 Durchgänge, Lernrate 0,04 mit Kosinus-Abfall, Batches à 512) auf dem Log-Loss,
//     neuere Bewertungen stärker gewichtet, mit Strafterm zum Startpunkt (je Gewicht nach typischer Streuung).
//  4. Grenzen einhalten, Start-Stabilitäten am Ende ordnen.
// Abweichung: Gradienten numerisch statt per Autodiff (gleiche Richtung, nur langsamer). Alles läuft im Browser.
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
 * Lernverläufe → Sequenzen [{ dt, g, day }] (dt = Tage seit der vorigen Bewertung). Ein Neustart (Note 0,
 * ⟲ Neu lernen) beginnt eine neue Sequenz; Sequenzen mit nur einer Bewertung tragen nichts bei.
 */
export function buildDataset(logs) {
  const seqs = [];
  for (const log of logs) {
    let cur = [];
    let prev = null;
    for (const { day, grade, known } of [...log].sort((a, b) => a.day - b.day)) {
      if (grade === 0) { if (cur.length > 1) seqs.push(cur); cur = []; prev = null; continue; }
      if (!cur.length && known) cur.known = known; // „kannte ich schon“ (nur als erste Bewertung)
      cur.push({ dt: prev == null ? 0 : day - prev, g: grade, day });
      prev = day;
    }
    if (cur.length > 1) seqs.push(cur);
  }
  return seqs;
}

/*
 * „Kannte ich schon“ (seq.known = selbst gewählter erster Abstand): Die erste Bewertung sagt nichts darüber, wie
 * stabil eine *neu gelernte* Karte nach „Leicht“ ist. Daher: kein Beitrag zu den Start-Stabilitäten (w0–w3), der
 * Verlauf beginnt mit der Stabilität, die die App gesetzt hat (fest, nicht trainiert), und die erste Wiederholung
 * danach prüft nur diese Annahme – sie zählt nicht. Alle späteren Wiederholungen zählen normal (echte Daten über
 * Wachstum und Vergessen).
 */
const DEFAULT_MODEL = makeModel(WEIGHTS);
function knownStability(days, retention = 0.95) {
  let lo = 0.01, hi = 36500;
  for (let i = 0; i < 60; i++) { const mid = Math.sqrt(lo * hi); if (DEFAULT_MODEL.retrievability(days, mid) < retention) lo = mid; else hi = mid; }
  return hi;
}
/** Zustand nach der ersten Bewertung einer Sequenz. */
function firstMemory(m, seq) {
  const mem = m.step(null, 0, seq[0].g);
  return seq.known ? { ...mem, stability: knownStability(seq.known) } : mem;
}
/** Index der ersten Wiederholung mit Abstand ≥ 1 Tag (oder -1). */
const firstLongIndex = (seq) => seq.findIndex((r, k) => k > 0 && r.dt >= 1);
/** Zählt die Bewertung seq[i] fürs Training? */
const scored = (seq, i) => i > 0 && seq[i].dt > 0 && !(seq.known && i === firstLongIndex(seq));
/** Zustand vor seq[i]. */
function memoryBefore(m, seq, i) {
  let mem = firstMemory(m, seq);
  for (let k = 1; k < i; k++) mem = m.step(mem, seq[k].dt, seq[k].g);
  return mem;
}

/** Bewertungen, die fürs Training zählen (Abstand ≥ 1 Tag nach einer früheren Bewertung). */
export const countReviews = (seqs) => seqs.reduce((n, s) => n + s.filter((r, i) => scored(s, i)).length, 0);

const clampR = (R) => Math.min(0.9999, Math.max(0.0001, R));

/** Güte der Gewichte `w` auf den Daten: { logloss, n, predicted (mittlere Vorhersage), actual (gewusst-Quote) }. */
export function evaluate(w, seqs) {
  const m = makeModel(w);
  let sum = 0, n = 0, p = 0, y = 0;
  for (const seq of seqs) {
    let mem = firstMemory(m, seq);
    for (let i = 1; i < seq.length; i++) {
      const r = seq[i];
      if (scored(seq, i)) {
        const R = clampR(m.retrievability(r.dt, mem.stability));
        const ok = r.g > 1 ? 1 : 0;
        sum -= ok ? Math.log(R) : Math.log(1 - R);
        n++; p += R; y += ok;
      }
      mem = m.step(mem, r.dt, r.g);
    }
  }
  return { logloss: n ? sum / n : 0, n, predicted: n ? p / n : 0, actual: n ? y / n : 0 };
}

/* ---------- 1. Ausreißer (dataset.rs: outlier_bucket_decisions) ---------- */

/** Erste Wiederholung mit Abstand ≥ 1 Tag: { rating (erste Bewertung), dt, ok } oder null. */
function firstLongTerm(seq) {
  if (seq.known) return null; // „kannte ich schon“: nichts für die Start-Stabilitäten
  const i = firstLongIndex(seq);
  return i < 0 ? null : { rating: seq[0].g, dt: seq[i].dt, ok: seq[i].g > 1 };
}

/** Gibt { keep: Sequenzen fürs Training, init: erste Wiederholungen für die Start-Stabilitäten } zurück. */
export function filterOutliers(seqs) {
  const firsts = seqs.map(firstLongTerm);
  const buckets = new Map(); // "rating:dt" → { rating, dt, count }
  const totals = [0, 0, 0, 0, 0];
  for (const f of firsts) {
    if (!f) continue;
    const key = `${f.rating}:${f.dt}`;
    const b = buckets.get(key) || buckets.set(key, { rating: f.rating, dt: f.dt, count: 0 }).get(key);
    b.count++;
    totals[f.rating]++;
  }
  const removed = [0, 0, 0, 0, 0];
  const drop = new Set();
  // je erster Bewertung: kleinste Gruppen zuerst (bei Gleichstand kürzere Abstände)
  for (const b of [...buckets.values()].sort((a, c) => a.rating - c.rating || a.count - c.count || a.dt - c.dt)) {
    let discard;
    if (removed[b.rating] + b.count < Math.max(20, Math.floor(totals[b.rating] / 20))) {
      removed[b.rating] += b.count;
      discard = true;
    } else discard = b.count < 6 || b.dt > (b.rating !== 4 ? 100 : 365);
    if (discard) drop.add(`${b.rating}:${b.dt}`);
  }
  const keep = [], init = [];
  seqs.forEach((seq, i) => {
    const f = firsts[i];
    if (f && drop.has(`${f.rating}:${f.dt}`)) return;
    keep.push(seq);
    if (f) init.push(f);
  });
  return { keep, init };
}

/* ---------- 2. Start-Stabilitäten (parameter_initialization.rs) ---------- */

const INIT_S_MIN = 0.001; // = untere Grenze von w0–w3 in fsrs.js
const INIT_S_MAX = 100;

/** Steigung und Krümmung des Log-Loss der Standard-Vergessenskurve nach der Stabilität s. */
function lossDerivatives(data, s) {
  const decay = WEIGHTS[20];
  const factor = Math.pow(0.9, -1 / decay) - 1;
  let slope = 0, curvature = 0;
  for (const { dt, recall: y, count: n } of data) {
    const c = dt * factor;
    const p = Math.pow(1 + c / s, -decay);
    const b = (decay * c) / (s * (s + c));
    const a = (p - y) / (1 - p);
    slope += n * a * b;
    curvature += n * ((1 - y) * p * (b / (1 - p)) ** 2 - a * b * (1 / s + 1 / (s + c)));
  }
  return [slope, curvature];
}

/** Minimiert Log-Loss + |s − Standard| / 16 (Newton mit Bisektion als Absicherung). */
function initialStability(data, def) {
  const [slope0] = lossDerivatives(data, def);
  if (Math.abs(slope0) <= 1 / 16) return def;
  let [low, high, prior] = slope0 > 0 ? [INIT_S_MIN, def, -1 / 16] : [def, INIT_S_MAX, 1 / 16];
  const boundary = slope0 > 0 ? low : high;
  const bSlope = lossDerivatives(data, boundary)[0] + prior;
  if ((slope0 > 0 && bSlope >= 0) || (slope0 < 0 && bSlope <= 0)) return boundary;
  let s = def;
  for (let k = 0; k < 80; k++) {
    const [d1, d2] = lossDerivatives(data, s);
    const slope = d1 + prior;
    if (slope > 0) high = s; else low = s;
    if (Math.abs(high - low) < 1e-7 * Math.max(1, high)) break;
    const newton = s - slope / d2;
    const next = d2 > 0 && newton > low && newton < high ? newton : (low + high) / 2;
    if (Math.abs(next - s) < 1e-9 * Math.max(1, s)) return next;
    s = next;
  }
  return (low + high) / 2;
}

/** Start-Stabilitäten ordnen (Nochmal ≤ Schwer ≤ Gut ≤ Leicht) und fehlende ergänzen; null ohne Daten. */
export function smoothAndFill(stab, count) {
  const st = new Map([...stab].filter(([r]) => count.has(r)));
  for (let changed = true; changed;) {
    changed = false;
    for (const [a, b] of [[1, 2], [2, 3], [3, 4], [1, 3], [2, 4], [1, 4]]) {
      if (st.has(a) && st.has(b) && st.get(a) > st.get(b)) {
        if (count.get(a) > count.get(b)) st.set(b, st.get(a)); else st.set(a, st.get(b));
        changed = true;
      }
    }
  }
  const w1 = 0.41, w2 = 0.54;
  let r = [null, st.get(1) ?? null, st.get(2) ?? null, st.get(3) ?? null, st.get(4) ?? null];
  const has = (i) => r[i] != null;
  const pw = Math.pow;
  if (st.size === 0) return null;
  if (st.size === 1) {
    const [rating, v] = [...st][0];
    const f = v / WEIGHTS[rating - 1];
    r = [null, ...WEIGHTS.slice(0, 4).map((x) => x * f).sort((a, b) => a - b)];
  } else if (st.size === 2) {
    const [, r1, r2, r3, r4] = r;
    const k = w1 + w2 - w1 * w2;
    if (!has(1) && !has(2)) { r[2] = pw(r3, 1 / (1 - w2)) * pw(r4, 1 - 1 / (1 - w2)); r[1] = pw(r[2], 1 / w1) * pw(r3, 1 - 1 / w1); }
    else if (!has(1) && !has(3)) { r[3] = pw(r2, 1 - w2) * pw(r4, w2); r[1] = pw(r2, 1 / w1) * pw(r[3], 1 - 1 / w1); }
    else if (!has(1) && !has(4)) { r[4] = pw(r2, 1 - 1 / w2) * pw(r3, 1 / w2); r[1] = pw(r2, 1 / w1) * pw(r3, 1 - 1 / w1); }
    else if (!has(2) && !has(3)) { r[2] = pw(r1, w1 / k) * pw(r4, 1 - w1 / k); r[3] = pw(r1, 1 - w2 / k) * pw(r4, w2 / k); }
    else if (!has(2) && !has(4)) { r[2] = pw(r1, w1) * pw(r3, 1 - w1); r[4] = pw(r[2], 1 - 1 / w2) * pw(r3, 1 / w2); }
    else if (!has(3) && !has(4)) { r[3] = pw(r1, 1 - 1 / (1 - w1)) * pw(r2, 1 / (1 - w1)); r[4] = pw(r2, 1 - 1 / w2) * pw(r[3], 1 / w2); }
  } else if (st.size === 3) {
    if (!has(1)) r[1] = pw(r[2], 1 / w1) * pw(r[3], 1 - 1 / w1);
    else if (!has(2)) r[2] = pw(r[1], w1) * pw(r[3], 1 - w1);
    else if (!has(3)) r[3] = pw(r[2], 1 - w2) * pw(r[4], w2);
    else if (!has(4)) r[4] = pw(r[2], 1 - 1 / w2) * pw(r[3], 1 / w2);
  }
  return r.slice(1, 5).map((v) => Math.min(INIT_S_MAX, Math.max(INIT_S_MIN, v)));
}

/** w0–w3 aus den ersten Wiederholungen schätzen; gibt { s0, count } zurück (s0 = null ohne Daten). */
export function initStabilities(init, averageRecall) {
  const groups = new Map(); // rating → Map(dt → [gewusst, gesamt])
  for (const { rating, dt, ok } of init) {
    const g = groups.get(rating) || groups.set(rating, new Map()).get(rating);
    const e = g.get(dt) || g.set(dt, [0, 0]).get(dt);
    e[0] += ok ? 1 : 0;
    e[1]++;
  }
  const stab = new Map(), count = new Map();
  for (const [rating, g] of groups) {
    const data = [...g].sort((a, b) => a[0] - b[0])
      // Laplace-Glättung zur mittleren Erinnerung hin
      .map(([dt, [ok, n]]) => ({ dt, count: n, recall: (ok + averageRecall) / (n + 1) }));
    count.set(rating, data.reduce((s, d) => s + d.count, 0));
    stab.set(rating, initialStability(data, WEIGHTS[rating - 1]));
  }
  return { s0: smoothAndFill(stab, count), count };
}

/* ---------- 3. Training (training.rs) ---------- */

const PARAMS_STDDEV = [6.43, 9.66, 17.58, 27.85, 0.57, 0.28, 0.6, 0.12, 0.39, 0.18, 0.33, 0.3, 0.09, 0.16, 0.57, 0.25,
  1.03, 0.31, 0.32, 0.14, 0.27];
const L2_WEIGHT = 0.5;
const EPOCHS = 5, BATCH = 512, LR = 0.04, BETA1 = 0.7, BETA2 = 0.98, EPS = 1e-8;
const MIN_ITEMS_TO_TRAIN = 64;

const clip = (w) => w.map((v, i) => Math.min(BOUNDS[i][1], Math.max(BOUNDS[i][0], v)));

/** Kleiner fester Zufallsgenerator (Mulberry32), damit gleiche Daten das gleiche Ergebnis geben. */
function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Gewichteter Log-Loss eines Batches, summiert (wie fsrs-rs; der Strafterm ist darauf abgestimmt) (Einträge { seq, i, weight }: Vorhersage für seq[i]). */
function batchLoss(w, batch) {
  const m = makeModel(w);
  let loss = 0;
  for (const { seq, i, weight } of batch) {
    const mem = memoryBefore(m, seq, i);
    const R = clampR(m.retrievability(seq[i].dt, mem.stability));
    loss -= (seq[i].g > 1 ? Math.log(R) : Math.log(1 - R)) * weight;
  }
  return loss;
}

/**
 * Trainiert neue Gewichte auf allen Daten. Ergebnis hängt nur von den Daten ab (nicht von bisher trainierten
 * Gewichten): beliebig oft wiederholbar. `current` = bisher verwendete Gewichte (nur für den Vergleich).
 * Gibt { weights, before, after, iterations, reviews, initial } zurück.
 */
export async function train(seqs, { current = WEIGHTS, onProgress, signal } = {}) {
  const n = countReviews(seqs);
  if (n < MIN_REVIEWS) throw new Error(`Zu wenig Bewertungen (${n} von mindestens ${MIN_REVIEWS})`);
  const { keep, init } = filterOutliers(seqs);

  // Trainingsbeispiele: jede Wiederholung mit Abstand ≥ 1 Tag, nach Datum geordnet (für die Gewichtung)
  let items = [];
  for (const seq of keep) for (let i = 1; i < seq.length; i++) if (scored(seq, i)) items.push({ seq, i, day: seq[i].day ?? 0 });
  items.sort((a, b) => a.day - b.day);
  const total = items.length;
  const span = Math.max(1, total - 1);
  items.forEach((it, idx) => { it.weight = 0.25 + 0.75 * (idx / span) ** 3; });

  const averageRecall = total ? items.filter((it) => it.seq[it.i].g > 1).length / total : 0.9;
  const { s0, count } = initStabilities(init, averageRecall);
  const start = (s0 || WEIGHTS.slice(0, 4)).concat(WEIGHTS.slice(4));
  let w = [...start];
  let steps = 0;

  if (total >= MIN_ITEMS_TO_TRAIN) {
    // Batches aus ähnlich langen Verläufen, Reihenfolge pro Durchgang gemischt
    const byLen = [...items].sort((a, b) => a.i - b.i);
    const batches = [];
    for (let k = 0; k < byLen.length; k += BATCH) batches.push(byLen.slice(k, k + BATCH));
    const horizon = (Math.floor(total / BATCH) + 1) * EPOCHS;
    const rand = rng(2023);
    const m1 = new Array(21).fill(0), m2 = new Array(21).fill(0);
    const order = batches.map((_, i) => i);
    let lr = LR;
    const allSteps = EPOCHS * batches.length;
    for (let epoch = 0; epoch < EPOCHS; epoch++) {
      for (let k = order.length - 1; k > 0; k--) { const j = Math.floor(rand() * (k + 1)); [order[k], order[j]] = [order[j], order[k]]; }
      for (const bi of order) {
        if (signal?.aborted) throw new Error('abgebrochen');
        const batch = batches[bi];
        const scale = (L2_WEIGHT * batch.length) / total;
        const grad = w.map((v, i) => {
          const hstep = Math.max(1e-4, Math.abs(v) * 1e-3);
          const a = [...w]; a[i] += hstep;
          const b = [...w]; b[i] -= hstep;
          const g = (batchLoss(a, batch) - batchLoss(b, batch)) / (2 * hstep);
          return g + (2 * (v - start[i]) / PARAMS_STDDEV[i] ** 2) * scale;
        });
        // Kosinus-Abfall der Lernrate (wie CosineAnnealingLR)
        if (steps > 0) lr = ((1 + Math.cos((Math.PI * steps) / horizon)) / (1 + Math.cos((Math.PI * (steps - 1)) / horizon))) * lr;
        steps++;
        const mc = 1 - BETA1 ** steps, vc = 1 - BETA2 ** steps;
        for (let i = 0; i < 21; i++) {
          m1[i] = m1[i] * BETA1 + grad[i] * (1 - BETA1);
          m2[i] = m2[i] * BETA2 + grad[i] ** 2 * (1 - BETA2);
          w[i] -= (lr * (m1[i] / mc)) / (Math.sqrt(m2[i] / vc) + EPS);
        }
        w = clip(w);
        onProgress?.(steps / allSteps);
        await new Promise((r) => setTimeout(r));
      }
    }
  }
  // 4. Start-Stabilitäten ordnen (mit den Anzahlen der ersten Bewertungen)
  const filled = smoothAndFill(new Map(w.slice(0, 4).map((v, i) => [i + 1, v])), count.size ? count : new Map([[1, 1], [2, 1], [3, 1], [4, 1]]));
  if (filled) w.splice(0, 4, ...filled);
  onProgress?.(1);
  const weights = clip(w).map((v) => Math.round(v * 10000) / 10000);
  return { weights, before: evaluate(current, seqs), after: evaluate(weights, seqs), iterations: steps, reviews: n, filtered: n - total, initial: start };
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
