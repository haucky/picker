// Markierte Stellen in PDF-Links: #page=12&mark=120,340,600,28;… – Rechtecke [x, y, Breite, Höhe] in Promille der Seite, von
// oben links. So bleibt die Datei unverändert, und Text, Scan und Bild brauchen dasselbe Format.
// Ohne Importe: scripts/vl-ki.mjs nutzt die Funktionen auch in Node.
const MAX = 12; // so viele Rechtecke höchstens (sonst werden Links endlos)

export const markToHash = (rects) => (rects?.length ? '&mark=' + rects.map((r) => r.map(Math.round).join(',')).join(';') : '');

export function hashToMark(hash) {
  const m = /[&#?]?\bmark=([\d,;]+)/.exec(hash || '');
  const rects = (m ? m[1].split(';') : []).map((r) => r.split(',').map(Number)).filter((r) => r.length === 4 && r[2] > 0 && r[3] > 0);
  return rects.length ? rects : null;
}

/** Eigener Ordner im Vault für PDFs, die nicht aus ILIAS kommen; ihre Teile beginnen mit SOURCES_PART (so heißt nie ein Ordner). */
export const SOURCES = 'Quellen';
export const SOURCES_PART = SOURCES + '/';
/** Teile einer Datei (unterhalb von ILIAS oder mit SOURCES_PART vorn) → Pfad ab Vault. */
export const pdfPath = (parts) => (parts[0] === SOURCES_PART ? [SOURCES, ...parts.slice(1)] : ['ILIAS', ...parts]).join('/');
/** Link-Ziel auf eine Seite, `mark` = markierte Stelle. */
export const pdfHref = (parts, page, mark = null) => encodeURI(pdfPath(parts).normalize('NFC')).replace(/[()#?]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
  + (page ? '#page=' + page + markToHash(mark) : '');

const union = (a, b) => {
  const x = Math.min(a[0], b[0]);
  const y = Math.min(a[1], b[1]);
  return [x, y, Math.max(a[0] + a[2], b[0] + b[2]) - x, Math.max(a[1] + a[3], b[1] + b[3]) - y];
};

/** Textstücke (in Lesereihenfolge) → wenige Rechtecke: Stücke einer Zeile zusammen, volle Zeilen darunter zu einem Block. */
export function mergeRects(parts) {
  const lines = [];
  for (const r of parts) {
    if (!(r[2] > 0.5 && r[3] > 0.5)) continue;
    const l = lines.at(-1);
    const overlap = l && Math.min(l[1] + l[3], r[1] + r[3]) - Math.max(l[1], r[1]);
    const gap = l && Math.max(r[0] - (l[0] + l[2]), l[0] - (r[0] + r[2]));
    if (l && overlap > Math.min(l[3], r[3]) / 2 && gap < 40) lines[lines.length - 1] = union(l, r);
    else lines.push([...r]);
  }
  const out = [];
  for (const l of lines) {
    const b = out.at(-1);
    const below = b && l[1] > b[1] && l[1] - (b[1] + b[3]) < l[3];
    // gleicher linker Rand und ähnlich breit: ein Block; kürzere erste/letzte Zeilen bleiben für sich
    if (below && Math.abs(l[0] - b[0]) < 12 && Math.abs(l[2] - b[2]) < Math.max(b[2], l[2]) * 0.2) out[out.length - 1] = union(b, l);
    else out.push(l);
  }
  const fit = out.length > MAX ? [out.reduce(union)] : out;
  return fit.map(([x, y, w, h]) => {
    const x0 = Math.max(0, Math.round(x));
    const y0 = Math.max(0, Math.round(y));
    return [x0, y0, Math.max(1, Math.min(1000, Math.round(x + w)) - x0), Math.max(1, Math.min(1000, Math.round(y + h)) - y0)];
  });
}
