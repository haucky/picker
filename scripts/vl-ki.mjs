#!/usr/bin/env node
// Claude-Seite der VL-Prüfung (Befehl /vl-watch, PWA-Seite: features/vlcheck.js). Beide sprechen nur über Dateien in
// <Vault>/Picker/KI/: anfrage-<key>.json und gemerkt-<key>@<gerät>.json schreibt die PWA, antwort-<key>.json dieses Skript.
// Der Ordner ist sichtbar, damit Obsidian Sync ihn aufs Handy bringt (dort lassen sich die Vorschläge durchgehen; in Obsidian
// „Andere Dateitypen synchronisieren“ einschalten). Nur das Lebenszeichen watch.json bleibt lokal in <Vault>/.picker/ki/.
//   warten [vault]            wartet auf eine Anfrage, legt sie in .vl-ki/<key>/ ab (auftrag.md, quellen/) und endet
//   bild <key> <nr> <seite>   eine Seite der Quelle <nr> als PNG (für Folien, die vor allem aus Bildern bestehen)
//   fertig <key>              prüft .vl-ki/<key>/vorschlaege.json und nachricht.md und schickt beides an die PWA
//   fehler <key> <text>       meldet der PWA, dass es nicht geklappt hat
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORK = path.join(HERE, '..', '.vl-ki');
const MAX_NACHRICHT = 900; // Zeichen
const MAX = { ergaenzung: 40, frage: 8 }; // Ergänzungen: nur Notbremse, die Menge regelt vl-watch.md
const MAX_WUNSCH = { ergaenzung: 60, frage: 30 }; // mit Zusatz der Person („gern mehr Fragen“)
// Aufgaben (Kennungen wie TASKS in features/vlcheck.js) und welche Arten von Einträgen sie liefern; Regeln: vl-watch.md
// gemeinsam mit der PWA; als data:-URL, weil Node .js-Dateien ohne package.json nicht als ES-Modul lädt
const { mergeRects } = await import('data:text/javascript,' + encodeURIComponent(fs.readFileSync(path.join(HERE, '../features/pdfmark.js'), 'utf8')));
const AUFGABEN = { pruefen: ['titel', 'korrektur', 'ergaenzung', 'tippfehler', 'frage'], belege: ['beleg'] };
const aufgabenVon = (req) => (req.aufgaben || ['pruefen']).filter((x) => AUFGABEN[x]); // leer = nur ??-Fragen und Zusatz
const aufgabenText = (req) => aufgabenVon(req).join(', ') || 'keine (nur ??-Fragen beantworten' + (req.wunsch ? ' und den Zusatz erfüllen)' : ')');
const [cmd, ...args] = process.argv.slice(2);

const die = (msg) => { console.error(msg); process.exit(1); };
const readJSON = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
function writeJSON(f, data) { // über einen Zwischennamen (mit Punkt: synct nicht): die PWA liest nie eine halbe Datei
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = path.join(path.dirname(f), '.' + path.basename(f) + '.tmp');
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
  fs.renameSync(tmp, f);
}
const KI = ['Picker', 'KI'];          // synct (Anfragen, Antworten, Entscheidungen)
const LOCAL = ['.picker', 'ki'];      // bleibt auf dem Rechner (watch.json); früher lag hier alles
/** Ordner für Anfragen und Antworten; Dateien aus dem alten Ort ziehen einmal um. */
function kiDir(vault) {
  const ki = path.join(vault, ...KI);
  const old = path.join(vault, ...LOCAL);
  fs.mkdirSync(ki, { recursive: true });
  if (fs.existsSync(old)) {
    for (const n of fs.readdirSync(old)) {
      if (!/^(anfrage|antwort|gemerkt)-.+\.json$/u.test(n)) continue;
      const to = path.join(ki, n);
      if (fs.existsSync(to)) fs.rmSync(path.join(old, n)); else fs.renameSync(path.join(old, n), to);
    }
  }
  return ki;
}
/** Entscheidungen aller Geräte zu dieser Anfrage (je Gerät eine Datei gemerkt-<key>@<gerät>.json, früher gemerkt-<key>.json). */
function decided(ki, key, reqId) {
  const out = {};
  for (const n of fs.readdirSync(ki)) {
    const name = n.normalize('NFC');
    if (name !== `gemerkt-${key}.json` && !(name.startsWith(`gemerkt-${key}@`) && name.endsWith('.json'))) continue;
    const m = readJSON(path.join(ki, n));
    if (m && (!m.anfrage || m.anfrage === reqId)) Object.assign(out, m.entschieden || {});
  }
  return out;
}

/** Vault: Argument, sonst der (offene) Obsidian-Vault mit einer Review.md. */
function findVault(arg) {
  if (arg) return path.resolve(arg.replace(/^~/, os.homedir()));
  const cfg = readJSON(path.join(os.homedir(), 'Library/Application Support/obsidian/obsidian.json'));
  const all = Object.values(cfg?.vaults || {}).sort((a, b) => !!b.open - !!a.open).map((v) => v.path);
  return all.find((p) => fs.existsSync(path.join(p, 'Review.md'))) || die('Kein Vault mit Review.md gefunden – Pfad angeben: warten <vault>');
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

function job(key) {
  if (!key || !/^[\p{L}\p{N}_-]+$/u.test(key)) die('Schlüssel der VL fehlt oder ist ungültig');
  const dir = path.join(WORK, key);
  const meta = readJSON(path.join(dir, 'meta.json')) || die(`Kein Auftrag „${key}“`);
  return { dir, meta, ki: kiDir(meta.vault) };
}

const pdf = (...a) => execFileSync('osascript', ['-l', 'JavaScript', path.join(HERE, 'pdf-lesen.js'), ...a.map(String)], { encoding: 'utf8', maxBuffer: 1 << 28 });

/* ---------- warten ---------- */

function openRequest(ki) {
  const names = fs.existsSync(ki) ? fs.readdirSync(ki).filter((n) => /^anfrage-[\p{L}\p{N}_-]+\.json$/u.test(n.normalize('NFC'))) : [];
  return names.map((n) => ({ key: n.normalize('NFC').slice(8, -5), req: readJSON(path.join(ki, n)) }))
    .filter(({ key, req }) => {
      if (!req?.id) return false;
      const res = readJSON(path.join(ki, `antwort-${key}.json`));
      return res?.id !== req.id || res.status === 'arbeitet'; // „arbeitet“ von einer beendeten Sitzung: noch einmal
    })
    .sort((a, b) => a.req.at - b.req.at)[0];
}

function prepare(vault, ki, { key, req }) {
  const dir = path.join(WORK, key);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'quellen'), { recursive: true });
  // Folien erkennt die PWA nur am Namen; „5. Termin.pdf“ verrät erst das Querformat
  const root = fs.realpathSync(path.join(vault, 'ILIAS'));
  const quellen = [];
  const probleme = [];
  for (const d of req.dateien || []) {
    try {
      const file = fs.realpathSync(path.join(root, ...d.parts));
      if (!file.startsWith(root + path.sep)) throw new Error('liegt nicht im ILIAS-Ordner');
      const text = pdf('text', file);
      const nr = quellen.length + 1;
      const ziel = path.join(dir, 'quellen', `${String(nr).padStart(2, '0')}.txt`);
      fs.writeFileSync(ziel, text);
      const worte = [...text.matchAll(/^=== Seite \d+ \((Folie|S\.)\)$/gm)].map((m) => m[1]);
      quellen.push({ nr, parts: d.parts, folien: !!d.folien || worte[0] === 'Folie', file, worte, zeichen: text.length });
    } catch (err) {
      probleme.push(`${d.parts.at(-1)}: ${String(err.message).split('\n').at(-1)}`);
    }
  }
  writeJSON(path.join(dir, 'meta.json'), { vault, key, req, quellen });
  const rel = path.relative(process.cwd(), dir) || '.';
  fs.writeFileSync(path.join(dir, 'auftrag.md'), [
    `# ${req.deck}, ${req.tag}${req.titel ? ' – ' + req.titel : ''}`, '',
    `AUFGABEN: ${aufgabenText(req)}`, '',
    ...(req.wunsch ? ['## Zusatz der Person zu dieser Anfrage (beachten, Regeln in vl-watch.md)', ...req.wunsch.split('\n').map((l) => '> ' + l), ''] : []),
    ...(req.letzte ? ['## Deine letzte Rückmeldung zu dieser VL (daran anknüpfen, nicht wiederholen)', ...req.letzte.split('\n').map((l) => '> ' + l), ''] : []),
    ...(offeneFragen(req).length ? ['## Fragen der Person im Mitschrieb (jede beantworten, `antwort` in vl-watch.md)', ...offeneFragen(req).map((q) => `- ${q.frage}? → ${q.zeile.trim()}`), ''] : []),
    '## Quellen', ...(quellen.length ? quellen.map((q) => `- Quelle ${q.nr} (${q.folien ? 'FOLIEN' : 'Literatur'}, ${q.worte.length} Seiten, ${q.zeichen} Zeichen${q.zeichen < q.worte.length * 60 ? ', KAUM TEXT → Seiten als Bild ansehen' : ''}): ${q.parts.at(-1)} → ${rel}/quellen/${String(q.nr).padStart(2, '0')}.txt`) : ['- keine Dateien zugeordnet: nur Allgemeinwissen, alles mit "wissen": true']),
    ...probleme.map((p) => `- NICHT LESBAR: ${p}`), '',
    '## Schon verworfen (nicht noch einmal vorschlagen, auch nicht sinngemäß)', ...((req.verworfen || []).map((v) => '- ' + JSON.stringify(v))), '',
    '## Fragen in anderen VLs dieses Fachs (nicht doppelt stellen)', ...((req.andere || []).map((t) => `- ${t}?`)), '',
    '## Mitschrieb (Zeilen der Antwort nummeriert; „12| “ gehört nicht zum Text, für „alt“ und „nach“ ohne Nummer exakt zitieren)', '',
    ...(req.notizen || []).flatMap((n) => [`<<<FRAGE status=${n.status}>>> ${n.frage}?`, ...n.antwort.split('\n').map((l, i) => `${i + 1}| ${l}`), '']),
  ].join('\n'));
  writeJSON(path.join(ki, `antwort-${key}.json`), { id: req.id, status: 'arbeitet', at: Date.now() });
  console.log(`ANFRAGE ${key}\nAufgaben: ${aufgabenText(req)}${req.wunsch ? '\nZusatz der Person: ' + req.wunsch.replace(/\n/g, ' / ') : ''}\nAuftrag: ${rel}/auftrag.md\nQuellen: ${quellen.length}${probleme.length ? ` (${probleme.length} nicht lesbar)` : ''}\nErgebnis nach: ${rel}/vorschlaege.json und ${rel}/nachricht.md, danach: node scripts/vl-ki.mjs fertig ${key}`);
}

function warten() {
  const vault = findVault(args[0]);
  const ki = kiDir(vault);
  const watch = path.join(vault, ...LOCAL, 'watch.json');
  const other = readJSON(watch);
  if (other?.status === 'wartet' && Date.now() - other.at < 15000 && other.pid !== process.pid && alive(other.pid)) die('Es wartet schon eine andere Sitzung (/vl-watch läuft bereits).');
  const beat = (extra = {}) => writeJSON(watch, { pid: process.pid, status: 'wartet', at: Date.now(), ...extra });
  const stop = () => { fs.rmSync(watch, { force: true }); process.exit(0); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  let last = 0;
  const tick = () => {
    const hit = openRequest(ki);
    if (hit) {
      beat({ status: 'arbeitet', key: hit.key });
      try { prepare(vault, ki, hit); } catch (err) {
        writeJSON(path.join(ki, `antwort-${hit.key}.json`), { id: hit.req.id, status: 'fehler', at: Date.now(), text: 'Vorbereiten fehlgeschlagen: ' + err.message });
        console.error(`Vorbereiten von ${hit.key} fehlgeschlagen (der PWA gemeldet): ${err.message}`);
      }
      process.exit(0);
    }
    if (Date.now() - last > 4000) { beat(); last = Date.now(); }
    setTimeout(tick, 1000);
  };
  tick();
}

/* ---------- Fragen der Person im Mitschrieb („Aussage ?? Warum …?“) ---------- */

const FRAGE_RE = /(?:^|\s)\?\?[ \t]*(?![?#\s])\S/; // wie claudeAsk() in features/studydoc.js
const indent = (l) => /^\s*/.exec(l)[0].replace(/\t/g, '  ').length;
/** Noch ohne Antwort (= die Zeile darunter beginnt nicht mit „→“): [{ frage, zeile }]. */
const offeneFragen = (req) => (req.notizen || []).flatMap((n) => n.antwort.split('\n').flatMap((l, i, all) =>
  (FRAGE_RE.test(l) && !/^\s*(?:[-*+]\s+)?→/.test(all[i + 1] || '') ? [{ frage: n.frage, zeile: l }] : [])));

/* ---------- fertig ---------- */

const oneLine = (s) => typeof s === 'string' && !!s.trim() && !s.includes('\n');
const count = (text, part) => text.split(part).length - 1;
/** Zeilen, die die PWA als neue Frage läse (endet auf „?“, kein Listenpunkt, nicht eingerückt). */
const strayQuestion = (text) => text.split('\n').find((l) => /^(?![-*+>|\s#]|\d+[.)]\s).*\?(\s+#\S+)*\s*$/.test(l));

/** Folien-Links in einer Zeile als Schlüssel „Datei#Seite“. */
const pagesIn = (line) => [...line.matchAll(/\]\(ILIAS\/([^)]*?)#page=(\d+)\)/g)].map((m) => {
  let p = m[1];
  try { p = decodeURIComponent(p); } catch { /* war schon dekodiert */ }
  return `${p.normalize('NFC')}#${m[2]}`;
});

/** `stelle` einer Quelle prüfen: Zitat von der Seite oder (Scan, Bild) [x, y, Breite, Höhe] in Promille; „mark“ setzt später setMarks(). */
function withSpot(q, stelle, err) {
  if (stelle == null) return q;
  if (typeof stelle === 'string' && stelle.trim()) return { ...q, zitat: stelle, err };
  const rects = Array.isArray(stelle?.[0]) ? stelle : [stelle];
  if (rects.every((r) => Array.isArray(r) && r.length === 4 && r.every((n) => n >= 0 && n <= 1000) && r[2] > 0 && r[3] > 0)) return { ...q, mark: rects.map((r) => r.map(Math.round)) };
  err('„stelle“ muss ein Zitat oder [x, y, Breite, Höhe] in Promille sein');
  return q;
}

/** Zitate in den PDFs suchen (je Datei ein Aufruf) und als Rechtecke eintragen. */
function setMarks(refs, quellen) {
  for (const f of quellen) {
    const mine = refs.filter((q) => q.zitat && q.parts === f.parts);
    if (!mine.length) continue;
    const found = JSON.parse(pdf('stellen', f.file, JSON.stringify(mine.map((q) => [q.seite, q.zitat]))));
    mine.forEach((q, i) => {
      if (found[i].fehler) q.err(`Zitat „${q.zitat.slice(0, 50)}“ (Quelle ${f.nr}, Seite ${q.seite}): ${found[i].fehler}`);
      else q.mark = mergeRects(found[i]);
    });
  }
  for (const q of refs) { delete q.zitat; delete q.err; }
}

/** Belege einer Frage ([[zeile, quelle, seite, stelle?], …]) → Einträge für die PWA; steht das Folgende an derselben Stelle, nur einmal. */
function checkBelege(s, antwort, quellen, err) {
  const lines = antwort.split('\n');
  const want = new Map();
  if (!Array.isArray(s.belege)) { err('„belege“ muss eine Liste [[zeile, quelle, seite], …] sein'); return []; }
  for (const [zeile, quelle, seite, stelle] of s.belege) {
    const f = quellen.find((x) => x.nr === quelle);
    if (!lines[zeile - 1]?.trim()) { err(`Zeile ${zeile} gibt es nicht oder sie ist leer`); continue; }
    if (/^\s*(\||`{3}|~{3}|!\[)/.test(lines[zeile - 1])) { err(`Zeile ${zeile} ist Tabelle, Code oder Bild – dort keinen Beleg`); continue; }
    if (/^\s*(?:[-*+]\s+)?\?\?/.test(lines[zeile - 1])) { err(`Zeile ${zeile} ist nur eine Frage der Person – dort keinen Beleg`); continue; }
    if (!f || !Number.isInteger(seite) || !f.worte[seite - 1]) { err(`Zeile ${zeile}: Quelle ${quelle}, Seite ${seite} gibt es nicht`); continue; }
    want.set(zeile, [...(want.get(zeile) || []), withSpot({ parts: f.parts, seite, wort: f.worte[seite - 1] }, stelle, err)]);
  }
  const out = [];
  let prev = '';
  lines.forEach((l, i) => {
    if (!l.trim()) return;
    const there = pagesIn(l);
    const src = want.get(i + 1) || [];
    if (src.length > 2) err(`Zeile ${i + 1}: höchstens 2 Belege`);
    if (there.length) { prev = there.join(); return; } // hat schon einen Link
    const sig = src.map((q) => `${q.parts.join('/').normalize('NFC')}#${q.seite}${q.zitat || q.mark ? '@' + (q.zitat || q.mark) : ''}`).join();
    if (sig && sig !== prev) out.push({ art: 'beleg', zeile: l, nr: lines.slice(0, i).filter((x) => x.trimEnd() === l.trimEnd()).length, quellen: src });
    prev = sig;
  });
  return out;
}

/** `fest`: schon entschiedene Vorschläge (Nummer → wie zuletzt geschickt), bleiben beim erneuten Schicken unverändert. */
function check(all, { req, quellen }, fest = new Map()) {
  if (!Array.isArray(all)) return { errors: ['vorschlaege.json muss eine Liste sein'] };
  const list = all.map((s, i) => (fest.has(i + 1) ? null : s)); // null = entschieden oder zurückgezogen, hält nur die Nummer frei
  const neue = list.filter(Boolean);
  const errors = [];
  const notes = new Map((req.notizen || []).map((n) => [n.frage, n.antwort]));
  const titles = new Set([...notes.keys(), ...(req.andere || [])].map((t) => t.toLowerCase()));
  const aufgaben = aufgabenVon(req);
  const arten = (aufgaben.length || !req.wunsch ? aufgaben : Object.keys(AUFGABEN)).flatMap((a) => AUFGABEN[a]); // ohne Haken bestimmt der Zusatz
  const out = list.flatMap((s, i) => {
    if (!s) return [];
    const err = (m) => errors.push(`Nr. ${i + 1} (${s.art} · ${s.frage}): ${m}`);
    // Antworten auf „?? …“ gehen bei jeder Aufgabe
    if (!arten.includes(s.art) && !(s.art === 'ergaenzung' && s.antwort === true)) { err(`„art“ muss eine von ${arten.join(', ')} sein`); return []; }
    if (!oneLine(s.frage)) { err('„frage“ fehlt'); return []; }
    const frage = s.frage.trim().replace(/\?+$/, '').trim();
    if (s.art === 'titel') {
      const neu = oneLine(s.neu) ? s.neu.trim().replace(/\?+$/, '').trim() : '';
      if (!notes.has(frage)) err('Diese Frage gibt es im Mitschrieb nicht (Titel exakt übernehmen)');
      if (!neu) err('„neu“ fehlt (die ganze neue Frage, eine Zeile)');
      if (/[\\/:*"<>|?#[\]^]/.test(neu) || neu.length > 150) err('neue Frage: höchstens 150 Zeichen und keines von \\ / : * " < > | ? # [ ] ^ (Dateiname)');
      if (neu.toLowerCase() !== frage.toLowerCase() && titles.has(neu.toLowerCase())) err('Diese Frage gibt es schon');
      if (neu === frage) err('„neu“ ist gleich');
      if (!oneLine(s.grund) || s.grund.length > 300) err('„grund“: ein bis zwei kurze Sätze (max. 300 Zeichen, eine Zeile)');
      if (neue.filter((x) => x.art === 'titel' && x.frage === s.frage).length > 1) err('je Frage nur ein neuer Titel');
      titles.add(neu.toLowerCase());
      return { id: `${req.id}-${i + 1}`, art: 'titel', frage, neu, grund: s.grund, quellen: [], wissen: false };
    }
    if (s.art === 'beleg') {
      if (!notes.has(frage)) { err('Diese Frage gibt es im Mitschrieb nicht (Titel exakt übernehmen)'); return []; }
      return checkBelege(s, notes.get(frage), quellen, err).map((b, k) => ({ id: `${req.id}-${i + 1}-${k + 1}`, frage, ...b }));
    }
    if (typeof s.neu !== 'string' || !s.neu.trim()) err('„neu“ fehlt');
    else if (strayQuestion(s.neu)) err(`Zeile „${strayQuestion(s.neu)}“ würde als neue Frage gelesen – mit „- “ beginnen`);
    const tipp = s.art === 'tippfehler'; // braucht weder Grund noch Quelle
    if (!tipp && (!oneLine(s.grund) || s.grund.length > 300)) err('„grund“: ein bis zwei kurze Sätze (max. 300 Zeichen, eine Zeile)');
    if (s.art === 'frage') {
      if (/[\\/:*"<>|?#[\]^]/.test(frage)) err('Frage darf keines von \\ / : * " < > | ? # [ ] ^ enthalten (Dateiname)');
      if (frage.length > 150) err('Frage zu lang (max. 150 Zeichen)');
      if (titles.has(frage.toLowerCase())) err('Diese Frage gibt es schon');
      titles.add(frage.toLowerCase());
    } else if (!notes.has(frage)) err('Diese Frage gibt es im Mitschrieb nicht (Titel exakt übernehmen)');
    else {
      const ref = s.art === 'ergaenzung' ? s.nach : s.alt;
      if (s.art !== 'ergaenzung' && !ref) err('„alt“ fehlt');
      if (s.antwort === true && !ref) err('„antwort“ braucht „nach“ (Zitat aus der Zeile mit „??“)');
      if (ref) {
        const n = count(notes.get(frage), ref);
        if (n !== 1) err(`Zitat „${ref.slice(0, 60)}“ kommt ${n}-mal in der Antwort vor – muss genau einmal wörtlich vorkommen`);
        if (s.antwort === true && n === 1) {
          const l = notes.get(frage).split('\n').find((x) => x.includes(ref));
          if (!l || !FRAGE_RE.test(l)) err('„antwort“: „nach“ muss aus der Zeile mit „??“ sein');
          else if (!/^\s*- → \S/.test(String(s.neu))) err('„antwort“ muss mit „- → “ beginnen (daran ist sie als beantwortet zu erkennen)');
          else if (String(s.neu).split('\n').some((x) => !/^\s*- /.test(x) || indent(x) <= indent(l))) err('„antwort“: jede Zeile als Stichpunkt, weiter eingerückt als die Frage');
        }
        if (s.art !== 'ergaenzung' && ref === s.neu) err('„alt“ und „neu“ sind gleich');
      }
    }
    const src = (s.quellen || []).map((q) => {
      const f = quellen.find((x) => x.nr === q.quelle);
      if (!f) { err(`Quelle ${q.quelle} gibt es nicht`); return null; }
      if (!Number.isInteger(q.seite) || !f.worte[q.seite - 1]) { err(`Quelle ${q.quelle} hat keine Seite ${q.seite}`); return null; }
      return withSpot({ parts: f.parts, seite: q.seite, wort: f.worte[q.seite - 1], ...(s.art === 'frage' && Number.isInteger(q.zeile) ? { zeile: q.zeile } : {}) }, q.stelle, err);
    }).filter(Boolean);
    if (!src.length && s.wissen !== true && !tipp) err('ohne Quelle muss "wissen": true stehen');
    return { id: `${req.id}-${i + 1}`, art: s.art, frage, ...(s.alt ? { alt: s.alt } : {}), ...(s.nach ? { nach: s.nach } : {}), neu: s.neu, grund: s.grund || '', quellen: src, wissen: s.wissen === true, ...(s.art === 'ergaenzung' && s.antwort === true ? { antwort: true } : s.art === 'ergaenzung' && s.wichtig === true ? { wichtig: true } : {}) };
  });
  // Annehmen einer Korrektur darf das Zitat eines anderen Vorschlags nicht zerstören
  const spots = out.filter((s) => s.alt || s.nach).map((s) => { const q = s.alt || s.nach; const from = (notes.get(s.frage) || '').indexOf(q); return { s, q, from, to: from + q.length }; });
  for (const a of spots.filter((x) => x.s.alt)) {
    for (const b of spots) if (a !== b && a.s.frage === b.s.frage && a.from < b.to && b.from < a.to) errors.push(`„${a.q.slice(0, 40)}“ und „${b.q.slice(0, 40)}“ (${a.s.frage}) überschneiden sich – kürzer oder anders zitieren`);
  }
  setMarks(out.flatMap((s) => s.quellen || []), quellen);
  for (const [art, max] of Object.entries(req.wunsch ? MAX_WUNSCH : MAX)) {
    const n = neue.filter((s) => s.art === art).length;
    if (n > max) errors.push(`${n}× ${art}, erlaubt sind ${max} – die wichtigsten behalten`);
  }
  return { errors, out: [...out, ...[...fest.values()].flat()] };
}

function stillWanted(ki, meta) {
  const now = readJSON(path.join(ki, `anfrage-${meta.key}.json`));
  if (now?.id === meta.req.id) return true;
  console.log('Die Anfrage wurde inzwischen zurückgezogen oder erneuert – Ergebnis verworfen. Weiter mit: warten');
  return false;
}

function fertig() {
  const { dir, meta, ki } = job(args[0]);
  let list;
  try { list = JSON.parse(fs.readFileSync(path.join(dir, 'vorschlaege.json'), 'utf8')); } catch (err) { die('vorschlaege.json nicht lesbar: ' + err.message); }
  const fest = new Map();
  const vorher = readJSON(path.join(ki, `antwort-${meta.key}.json`));
  if (vorher?.id === meta.req.id && Array.isArray(vorher.vorschlaege)) {
    const entschieden = decided(ki, meta.key, meta.req.id);
    const nr = (s) => +s.id.split('-')[1];
    const zu = new Set(vorher.vorschlaege.filter((s) => entschieden[s.id]).map(nr));
    for (const s of vorher.vorschlaege) if (zu.has(nr(s))) fest.set(nr(s), [...(fest.get(nr(s)) || []), s]);
  }
  const { errors, out } = check(list, meta, fest);
  let nachricht = '';
  try { nachricht = fs.readFileSync(path.join(dir, 'nachricht.md'), 'utf8').trim(); } catch { /* fehlt */ }
  if (!nachricht) errors.push('nachricht.md fehlt (Rückmeldung an die Person, siehe vl-watch.md)');
  if (nachricht.length > MAX_NACHRICHT) errors.push(`nachricht.md: ${nachricht.length} Zeichen, höchstens ${MAX_NACHRICHT}`);
  for (const [all, nr, seite] of nachricht.matchAll(/\{(\d+):(\d+)\}/g)) {
    if (!meta.quellen.find((q) => q.nr === +nr)?.worte[seite - 1]) errors.push(`nachricht.md: ${all} gibt es nicht`);
  }
  if (errors.length) die('Noch nicht abgeschickt, bitte korrigieren:\n- ' + errors.join('\n- '));
  if (!stillWanted(ki, meta)) return;
  writeJSON(path.join(ki, `antwort-${meta.key}.json`), { id: meta.req.id, status: 'fertig', at: Date.now(), nachricht, quellen: meta.quellen.map(({ nr, parts, worte }) => ({ nr, parts, worte })), vorschlaege: out });
  const belege = out.filter((s) => s.art === 'beleg').length;
  const ohne = offeneFragen(meta.req).filter((q) => !out.some((s) => s.antwort && s.frage === q.frage && q.zeile.includes(s.nach)));
  if (ohne.length) console.log('Hinweis, noch ohne Antwort:\n' + ohne.map((q) => `- ${q.frage}? → ${q.zeile.trim()}`).join('\n'));
  console.log(`Abgeschickt, Vorschläge: ${out.length - belege}, Belege: ${belege}`);
}

if (cmd === 'warten') warten();
else if (cmd === 'fertig') fertig();
else if (cmd === 'bild') {
  const { dir, meta } = job(args[0]);
  const q = meta.quellen.find((x) => x.nr === +args[1]) || die('Diese Quelle gibt es nicht');
  try {
    console.log(path.relative(process.cwd(), pdf('bild', q.file, +args[2], path.join(dir, `quelle${q.nr}-seite${+args[2]}.png`)).trim()));
  } catch (err) { die(String(err.stderr || err.message).trim().split('\n').at(-1)); }
} else if (cmd === 'fehler') {
  const { meta, ki } = job(args[0]);
  if (stillWanted(ki, meta)) writeJSON(path.join(ki, `antwort-${meta.key}.json`), { id: meta.req.id, status: 'fehler', at: Date.now(), text: args.slice(1).join(' ') || 'Unbekannter Fehler' });
} else die('Aufruf: vl-ki.mjs warten [vault] | bild <key> <nr> <seite> | fertig <key> | fehler <key> <text>');
