// Fragen an Claude in einer Karte: „- ?? Frage“ in einem Antwort-Block (ab „::TT.MM.JJJJ::“), Claudes Antwort eingerückt
// darunter, beginnt mit „→“. Nur diese beantwortet der Watcher von selbst (scripts/vl-ki.mjs); ein „??“ in der Karte selbst
// gehört zum Mitschrieb und wartet auf die Anfrage zur ganzen VL. Ohne DOM und ohne Importe, damit auch das Skript es lädt.
const DATE_RE = /^::(\d{2}\.\d{2}\.\d{4})::\s*$/;
const ASK_RE = /^(\s*)(?:[-*+]\s+)?\?\?[ \t]*(?![?#\s])(.*\S)\s*$/;
const REPLY_RE = /^\s*(?:[-*+]\s+)?→\s*(.*)$/;
const width = (l) => /^\s*/.exec(l)[0].replace(/\t/g, '  ').length;
const bare = (l) => l.trim().replace(/^[-*+]\s+/, '');

/**
 * → { asks: [{ tag, frage, antwort (Markdown) oder null, at (Zeile, hinter die eine Antwort gehört), indent }], rest (übrige
 * Antworten samt Datumszeilen, ohne die Fragen), count (Datumszeilen in rest) }.
 */
export function readAsks(text) {
  const lines = text.split(/\r?\n/);
  const asks = [];
  const rest = [];
  let tag = null;
  let fence = false;
  let i = lines.findIndex((l) => DATE_RE.test(l));
  if (i < 0) return { asks, rest: '', count: 0 };
  while (i < lines.length) {
    const date = DATE_RE.exec(lines[i]);
    if (date) tag = date[1];
    if (/^\s*(`{3}|~{3})/.test(lines[i])) fence = !fence;
    const m = !date && !fence && ASK_RE.exec(lines[i]);
    if (!m) { rest.push(lines[i++]); continue; }
    const indent = width(lines[i]);
    const block = [];
    let j = i + 1;
    for (let k = j; k < lines.length && !DATE_RE.test(lines[k]); k++) { // Leerzeilen gehören nur dazu, wenn es danach weitergeht
      if (!lines[k].trim()) continue;
      if (width(lines[k]) <= indent && !REPLY_RE.test(lines[k])) break;
      while (j <= k) block.push(lines[j++]);
    }
    const r = block.findIndex((l) => REPLY_RE.test(l));
    const mine = r < 0 ? block : block.slice(0, r);
    asks.push({ tag, frage: [m[2], ...mine.map(bare).filter(Boolean)].join('\n'), antwort: r < 0 ? null : replyMd(block.slice(r)), at: i + mine.length, indent });
    i = j;
  }
  // Datumszeilen, unter denen nur Fragen standen, fallen weg
  const kept = rest.filter((l, k) => !DATE_RE.test(l) || rest.slice(k + 1, (rest.findIndex((x, n) => n > k && DATE_RE.test(x)) + 1 || rest.length + 1) - 1).some((x) => x.trim()));
  return { asks, rest: kept.join('\n').trim(), count: kept.filter((l) => DATE_RE.test(l)).length };
}

/** Punkte auf einer Höhe mit „→“ sind Absätze, tiefere bleiben Stichpunkte. */
function replyMd(lines) {
  const base = width(lines[0]);
  let list = false;
  return lines.reduce((out, l, i) => {
    if (!i) return REPLY_RE.exec(l)[1];
    if (!l.trim()) return out;
    const deep = width(l) > base;
    const md = deep ? (list ? '\n' : '\n\n') + ' '.repeat(Math.max(0, width(l) - base - 2)) + l.trim() : '\n\n' + bare(l);
    list = deep;
    return out + md;
  }, '');
}

/** Antwort (Zeilen; eingerückte „- “ bleiben Unterpunkte) unter die erste offene Frage mit diesem Wortlaut; null, wenn es sie nicht (mehr) gibt. */
export function insertReply(text, frage, reply) {
  const ask = readAsks(text).asks.find((a) => a.antwort == null && a.frage === frage);
  if (!ask) return null;
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const pad = ' '.repeat(ask.indent + 2);
  const out = reply.filter((l) => l.trim()).map((l, i) => (i && /^\s+[-*+]\s/.test(l) ? pad + '  ' + l.trim() : `${pad}- ${i ? '' : '→ '}${bare(l)}`));
  lines.splice(ask.at + 1, 0, ...out);
  return lines.join(nl);
}

/** Offene Fragen an Claude in einer Notiz. */
export const openAsks = (text) => (text.includes('??') ? readAsks(text).asks.filter((a) => a.antwort == null) : []);

/** Notiz bis vor den ersten Antwort-Block. */
export function beforeAnswers(text) {
  const lines = text.split('\n');
  const i = lines.findIndex((l) => DATE_RE.test(l));
  return i < 0 ? text : lines.slice(0, i).join('\n');
}
