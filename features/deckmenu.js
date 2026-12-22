// Rechtsklick (bzw. lang drücken) auf einen Stapel in Review oder Study: Parameter des Stapels in Review.md ändern –
// neue Karten pro Tag, Reihenfolge, Ziel-Erinnerung, Klausurdatum, „Am Klausurtag %“ und Folien-Ordner. Leer = Standard aus der
// Review-Übersicht. Name und Tag bleiben in Review.md (Link „Review.md bearbeiten“).
import { h, popMenu, closeMenu } from './dom.js';
import { CONFIG_PATH, setDeckOptions, setDeckSlides, reviewSettings, parseRetention, dayToIso, today } from './srs.js';

const pctText = (x) => (x == null ? '' : String(Math.round(x * 1000) / 10));

/** Öffnet das Menü für Stapel `deck` (aus parseDecks) an `rect`. */
export function openDeckMenu(ui, deck, rect) {
  const core = ui.core;
  const cfg = core.get(CONFIG_PATH);
  if (!cfg) { ui.toast(`${CONFIG_PATH} fehlt`); return; }
  const st = reviewSettings(cfg.text);
  const field = (label, input, hint) => h('label', { class: 'deckmenu-field' }, h('span', {}, label), input, hint ? h('small', {}, hint) : null);

  const neu = h('input', { type: 'number', min: '0', max: '999', inputmode: 'numeric', value: deck.newPerDay ?? '', placeholder: String(st.newPerDay) });
  const order = h('select', {},
    ...[['', 'älteste VL zuerst (Standard)'], ['date-desc', 'neueste VL zuerst'], ['random', 'zufällig']].map(([v, t]) =>
      h('option', { value: v, selected: (deck.order && deck.order !== 'date-asc' ? deck.order : '') === v }, t)));
  const ret = h('input', { type: 'number', min: '70', max: '99', step: '1', inputmode: 'decimal', value: pctText(deck.retention), placeholder: pctText(st.retention) });
  const exam = h('input', { type: 'date', value: deck.exam != null ? dayToIso(deck.exam) : '' });
  const examRet = h('input', { type: 'number', min: '70', max: '99', step: '1', inputmode: 'decimal', value: pctText(deck.examRetention), placeholder: pctText(st.examRetention) });
  const slides = h('textarea', { rows: '2', spellcheck: 'false', placeholder: '/Users/…/ILIAS/…' });
  slides.value = deck.slides.join('\n');
  const clearExam = h('button', { type: 'button', class: 'link', onclick: () => { exam.value = ''; } }, 'keine Klausur');
  const msg = h('div', { class: 'card-rename-msg', hidden: true });

  const save = async () => {
    const err = (t) => { msg.textContent = t; msg.hidden = false; };
    const n = neu.value.trim();
    if (n && !(/^\d+$/.test(n))) return err('Neue Karten pro Tag: ganze Zahl (leer = Standard).');
    const r = ret.value.trim();
    if (r && parseRetention(r) == null) return err('Ziel-Erinnerung: 70–99 % (leer = Standard).');
    const er = examRet.value.trim();
    if (er && parseRetention(er) == null) return err('Am Klausurtag: 70–99 % (leer = Standard).');
    const x = exam.value;
    if (x && !/^\d{4}-\d{2}-\d{2}$/.test(x)) return err('Klausurdatum ungültig.');
    const opts = {
      new: n || null,
      order: order.value || null,
      retention: r ? String(parseRetention(r)) : null,
      exam: x || null,
      'exam-retention': er ? String(parseRetention(er)) : null,
    };
    try {
      await core.update(CONFIG_PATH, (text) => setDeckSlides(setDeckOptions(text, deck.name, opts), deck.name, slides.value.split('\n')));
    } catch (e) {
      return err('Speichern fehlgeschlagen: ' + e.message);
    }
    closeMenu();
    const past = x && x < dayToIso(today());
    ui.toast(`„${deck.name}“ gespeichert` + (x ? ` · Klausur ${x.split('-').reverse().join('.')}` + (past ? ' (liegt schon zurück)' : '') : ''), 3000);
  };
  const onKey = (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); save(); } };

  popMenu(rect, (box) => {
    box.addEventListener('keydown', onKey);
    box.replaceChildren(
      h('div', { class: 'qmenu-label' }, deck.name, h('span', { class: 'muted' }, '  #' + deck.tag)),
      h('div', { class: 'deckmenu' },
        field('Neue Karten pro Tag', neu),
        field('Reihenfolge neuer Karten', order),
        field('Ziel-Erinnerung %', ret, 'leer = Standard'),
        field('Klausur', h('div', { class: 'deckmenu-date' }, exam, clearExam)),
        field('Am Klausurtag %', examRet, 'so sicher soll jede Karte am Klausurtag sitzen'),
        field('Folien-Ordner', slides, 'ganzer Pfad, einer pro Zeile'),
        msg),
      h('div', { class: 'qmenu-row' },
        h('button', { type: 'button', class: 'qmenu-item', onclick: () => { closeMenu(); ui.openNote(CONFIG_PATH); } }, 'Review.md bearbeiten'),
        h('span', { style: 'flex: 1' }),
        h('button', { type: 'button', class: 'qmenu-item', onclick: closeMenu }, 'Abbrechen'),
        h('button', { type: 'button', class: 'qmenu-item accent', onclick: save }, 'Speichern')));
  }, 'deckmenu-box');
  setTimeout(() => exam.value ? neu.focus() : exam.focus());
}

/** Rechtsklick (am Handy: lang drücken, Chrome meldet das ebenfalls als contextmenu) auf `el` öffnet das Menü. */
export function bindDeckMenu(el, ui, deck) {
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); openDeckMenu(ui, deck, { left: e.clientX, top: e.clientY, bottom: e.clientY }); });
  return el;
}
