// Aufruf: osascript -l JavaScript scripts/pdf-lesen.js text <pdf>                → Text je Seite („=== Seite 3 (Folie)“)
//         osascript -l JavaScript scripts/pdf-lesen.js bild <pdf> <seite> <png>  → eine Seite als Bild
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
  if (!(page >= 1 && page <= count)) throw new Error(`Seite ${pageArg} gibt es nicht (1–${count})`);
  const img = doc.pageAtIndex(page - 1).thumbnailOfSizeForBox($.NSMakeSize(1400, 1400), box);
  $.NSBitmapImageRep.imageRepWithData(img.TIFFRepresentation)
    .representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({})).writeToFileAtomically(out, true);
  return out;
}
