// Belohnung nach dem Review: eine Karte mit #meditation (überall im Vault), höchstens einmal am Tag.
// Gemerkt wird über #reviewed/JJJJ/MM/TT in der Notiz (wie bei festen Intervallen) – so gilt es über Obsidian Sync
// auf allen Geräten. Die erste Zeile der Antwort „- Dauer: 120 s“ stellt den Timer; nach jeder Runde ein Gong,
// dann läuft die Zeit von vorn, endlos, bis man aufhört.
import { h } from './dom.js';
import { renderMarkdown } from './markdown.js';
import { reviewedDay, setReviewed, appendAnswer, cardBody, splitAnswers, today } from './srs.js';

const TAG = 'meditation';
const DEFAULT_SECONDS = 120;
const DUR_RE = /^\s*(?:[-*+]\s*)?Dauer:\s*(\d+(?:[.,]\d+)?)\s*(s|sek|sec|min|m)?\.?\s*$/i;

export const isMeditation = (tags) => tags.some((t) => { const k = t.toLowerCase(); return k === TAG || k.startsWith(TAG + '/'); });

/** Schon eine Meditation heute erledigt (in irgendeiner Notiz)? */
export function meditatedToday(notes, day) {
  return notes.some((n) => isMeditation(n.tags) && reviewedDay(n.tags) === day);
}

/**
 * Reihenfolge der Belohnungen: nie gemachte zuerst, dann die am längsten nicht gemachten; bei Gleichstand gemischt
 * (pro Tag fest). Leer, wenn heute schon meditiert wurde.
 */
export function meditationQueue(notes, day) {
  if (meditatedToday(notes, day)) return [];
  const mix = (s) => { let x = 0x811c9dc5; for (let i = 0; i < s.length; i++) x = Math.imul(x ^ s.charCodeAt(i), 0x01000193); return x >>> 0; };
  return notes.filter((n) => isMeditation(n.tags) && !/(^|\/)Review\.md$/i.test(n.path))
    .map((n) => ({ n, last: reviewedDay(n.tags) ?? -Infinity, x: mix(n.path + '|' + day) }))
    .sort((a, b) => a.last - b.last || a.x - b.x)
    .map((e) => e.n);
}

/** Dauer in Sekunden und die Rückseite ohne die Dauer-Zeile. */
export function parseMeditation(text) {
  const { back } = splitAnswers(cardBody(text));
  const lines = back.split(/\r?\n/);
  let seconds = DEFAULT_SECONDS;
  const i = lines.findIndex((l) => l.trim());
  if (i >= 0) {
    const m = DUR_RE.exec(lines[i]);
    if (m) {
      const v = parseFloat(m[1].replace(',', '.'));
      seconds = /^m/i.test(m[2] || 's') ? v * 60 : v;
      lines.splice(i, 1);
    }
  }
  return { seconds: Math.max(5, Math.round(seconds)), back: lines.join('\n').trim() };
}

/* ---------- Gong (synthetisch: Klangschale mit leichter Schwebung, langer Nachklang) ---------- */
let ac = null;
function audio() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  if (!ac) ac = new AC();
  if (ac.state === 'suspended') ac.resume();
  return ac;
}
export function gong(strength = 1) {
  const a = audio(); if (!a) return;
  const t = a.currentTime, base = 196;
  const out = a.createGain(); out.gain.value = 0.22 * strength; out.connect(a.destination);
  // Teiltöne einer Klangschale (nicht harmonisch), jeweils zwei leicht verstimmt → Schwebung
  for (const [ratio, g, d] of [[1, 1, 9], [2.76, 0.45, 6], [5.4, 0.2, 3.5], [8.9, 0.08, 2]]) {
    for (const det of [-0.6, 0.6]) {
      const o = a.createOscillator(), e = a.createGain();
      o.type = 'sine'; o.frequency.value = base * ratio + det * ratio;
      e.gain.setValueAtTime(0, t); e.gain.linearRampToValueAtTime(g * 0.5, t + 0.012); e.gain.exponentialRampToValueAtTime(0.0001, t + d);
      o.connect(e); e.connect(out); o.start(t); o.stop(t + d + 0.1);
    }
  }
}

/* ---------- Ansicht ---------- */
const fmtTime = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/**
 * Vollbild-Meditation zu `note`. onDone(true) nach „Fertig“ (gespeichert), onDone(false) beim Verwerfen.
 */
export function openMeditation(note, { core, ctx = {}, toast = () => {}, onDone = () => {} }) {
  const { seconds, back } = parseMeditation(note.text);
  const R = 46, C = 2 * Math.PI * R;
  const ring = h('div', { class: 'med-ring' });
  ring.innerHTML = `<svg viewBox="0 0 100 100"><circle class="med-track" cx="50" cy="50" r="${R}"/><circle class="med-arc" cx="50" cy="50" r="${R}" stroke-dasharray="${C}" stroke-dashoffset="${C}"/></svg>`;
  const arc = ring.querySelector('.med-arc');
  const info = h('div', { class: 'med-info' });
  ring.append(info);
  const text = h('div', { class: 'med-text' }, h('h2', { class: 'med-q' }, note.title + '?'), back ? renderMarkdown(back, ctx) : null);
  const endBtn = h('button', { type: 'button', class: 'med-end', onclick: (e) => { e.stopPropagation(); finish(); } }, 'Beenden');
  const stage = h('div', { class: 'med-stage' }, text, ring, endBtn);
  const el = h('div', { class: 'meditation', role: 'dialog', 'aria-label': 'Meditation' }, stage);
  document.body.append(el);
  document.documentElement.classList.add('meditating');
  const prevTheme = document.querySelector('meta[name="theme-color"]')?.content;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#000000');

  let wake = null;
  const keepAwake = async () => { try { wake = await navigator.wakeLock?.request('screen'); } catch { /* egal */ } };
  const onVis = () => { if (!document.hidden && !ended) keepAwake(); };
  document.addEventListener('visibilitychange', onVis);
  keepAwake();

  const t0 = performance.now();
  let rounds = 0, ended = false, fadeTimer = 0;
  gong(0.55); // leiser Gong zum Anfang
  const fadeOut = (ms) => { clearTimeout(fadeTimer); fadeTimer = setTimeout(() => text.classList.add('faded'), ms); };
  // Text erst nach dem ersten Gong ins Dunkel; Antippen zeigt ihn wieder
  el.addEventListener('click', () => { if (ended || rounds < 1) return; text.classList.remove('faded'); fadeOut(8000); });

  const tick = () => {
    if (ended) return;
    const s = (performance.now() - t0) / 1000;
    const r = Math.floor(s / seconds);
    if (r > rounds) {
      rounds = r; gong(1);
      if (rounds === 1) fadeOut(2500);
    }
    const k = (s % seconds) / seconds;
    arc.style.strokeDashoffset = String(C * (1 - k));
    info.textContent = fmtTime(seconds - (s % seconds));
    info.dataset.rounds = rounds ? `${rounds} ${rounds === 1 ? 'Runde' : 'Runden'}` : '';
  };
  const iv = setInterval(tick, 250);
  let raf = 0;
  const loop = () => { tick(); raf = requestAnimationFrame(loop); };
  loop();

  const close = () => {
    clearInterval(iv); cancelAnimationFrame(raf); clearTimeout(fadeTimer);
    document.removeEventListener('visibilitychange', onVis);
    document.removeEventListener('keydown', onKey, true);
    wake?.release?.().catch(() => {});
    el.remove();
    document.documentElement.classList.remove('meditating');
    if (prevTheme) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', prevTheme);
  };
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!ended) finish(); else { close(); onDone(false); } } };
  document.addEventListener('keydown', onKey, true);

  function finish() {
    if (ended) return;
    ended = true;
    const secs = (performance.now() - t0) / 1000;
    clearInterval(iv); cancelAnimationFrame(raf); clearTimeout(fadeTimer);
    const ta = h('textarea', { class: 'med-answer', rows: 3, placeholder: 'Was hast du bemerkt? (optional)', 'aria-label': 'Was hast du bemerkt?' });
    let saving = false;
    const done = async () => {
      if (saving) return;
      saving = true;
      try {
        const day = today();
        await core.update(note.path, (cur) => setReviewed(ta.value.trim() ? appendAnswer(cur, ta.value, day) : cur, day));
        close(); onDone(true);
      } catch (err) { saving = false; toast('Speichern fehlgeschlagen: ' + err.message, 5000); }
    };
    const mins = Math.max(1, Math.round(secs / 60));
    stage.replaceChildren(
      h('h2', { class: 'med-q' }, note.title + '?'),
      h('p', { class: 'med-sum' }, `${rounds} ${rounds === 1 ? 'Runde' : 'Runden'} · ${mins} Min`),
      ta,
      h('div', { class: 'med-btns' },
        h('button', { type: 'button', class: 'btn', onclick: done }, 'Fertig'),
        h('button', { type: 'button', class: 'link', onclick: () => { close(); onDone(false); } }, 'Verwerfen')));
    text.classList.remove('faded');
  }
  return { close };
}
