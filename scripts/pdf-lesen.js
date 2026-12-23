// Aufruf: osascript -l JavaScript scripts/pdf-lesen.js text <pdf>                → Text je Seite („=== Seite 3 (Folie)“)
//         osascript -l JavaScript scripts/pdf-lesen.js bild <pdf> <seite> <png>  → eine Seite als Bild
//         osascript -l JavaScript scripts/pdf-lesen.js stellen <pdf> <json>     → [[seite, zitat], …] → je Zitat die Zeilen als
//           [x, y, Breite, Höhe] in Promille der Seite von oben links, sonst { fehler }. „Anfang … Ende“ kürzt lange Zitate.
// Nutzt PDFKit von macOS, braucht keine weiteren Programme.
ObjC.import('Quartz');
ObjC.import('AppKit');
function run([mode, file, pageArg, out]) {
  const doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(file));
  if (doc.isNil()) throw new Error('PDF nicht lesbar');
  const count = Number(doc.pageCount); // kommt als Text an
  const page = Number(pageArg);
  const box = $.kPDFDisplayBoxCropBox;
  if (mode === 'text') {
    const res = [];
    for (let i = 0; i < count; i++) {
      const p = doc.pageAtIndex(i);
      const { width, height } = p.boundsForBox(box).size;
      const wide = p.rotation % 180 ? height >= width : width >= height;
      res.push(`=== Seite ${i + 1} (${wide ? 'Folie' : 'S.'})\n${ObjC.unwrap(p.string) || ''}`);
    }
    return res.join('\n');
  }
  if (mode === 'stellen') {
    return JSON.stringify(JSON.parse(pageArg).map(([nr, zitat]) => find(doc.pageAtIndex(nr - 1), zitat, box)));
  }
  if (!(page >= 1 && page <= count)) throw new Error(`Seite ${pageArg} gibt es nicht (1–${count})`);
  const img = doc.pageAtIndex(page - 1).thumbnailOfSizeForBox($.NSMakeSize(1400, 1400), box);
  $.NSBitmapImageRep.imageRepWithData(img.TIFFRepresentation)
    .representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({})).writeToFileAtomically(out, true);
  return out;
}

/** Ohne Leerraum und Trennstriche vergleichen: Umbrüche im PDF stehen nicht im Zitat. */
function squeeze(s) {
  let text = '';
  const at = [];
  for (let i = 0; i < s.length; i++) if (!/[\s\u00ad\u200b-]/.test(s[i])) { text += s[i]; at.push(i); }
  return { text, at };
}
function find(p, zitat, box) {
  const { text, at } = squeeze(ObjC.unwrap(p.string) || '');
  const [a, b] = zitat.split(/\s*(?:…|\.\.\.)\s*/).map((x) => squeeze(x).text);
  const from = a ? text.indexOf(a) : -1;
  if (from < 0) return { fehler: 'steht nicht auf der Seite' };
  if (text.indexOf(a, from + 1) >= 0) return { fehler: 'kommt mehrmals vor – länger zitieren' };
  const end = b ? text.indexOf(b, from + a.length) : from;
  if (end < 0) return { fehler: 'das Ende steht nicht dahinter auf der Seite' };
  const last = end + (b || a).length - 1;
  const lines = p.selectionForRange($.NSMakeRange(at[from], at[last] - at[from] + 1)).selectionsByLine;
  const o = p.boundsForBox(box);
  const { x: ox, y: oy } = o.origin;
  const { width: W, height: H } = o.size;
  const turn = ((Number(p.rotation) % 360) + 360) % 360;
  const spot = (x, y) => { // PDF-Punkt (von unten links) → Anteil der angezeigten Seite (von oben links)
    const u = (x - ox) / W;
    const v = (y - oy) / H;
    return turn === 90 ? [v, u] : turn === 180 ? [1 - u, v] : turn === 270 ? [1 - v, 1 - u] : [u, 1 - v];
  };
  const out = [];
  for (let i = 0; i < Number(lines.count); i++) {
    const r = lines.objectAtIndex(i).boundsForPage(p);
    const [x1, y1] = spot(r.origin.x, r.origin.y);
    const [x2, y2] = spot(r.origin.x + r.size.width, r.origin.y + r.size.height);
    out.push([Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1)].map((n) => n * 1000));
  }
  return out;
}
