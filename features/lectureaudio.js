// Audio zum Live-Transkript (lecture.js): Opus 24 kbit/s per MediaRecorder, gespeichert im Browser (Origin Private
// File System, nicht im Vault). Je Aufnahme ein Ordner lecture-audio/<id>/ mit meta.json und Stücken von je etwa
// einer Minute (eigenständige WebM-Dateien – so lässt sich schnell und genau an eine Stelle springen).
// Nach dem Beenden fragt die App, ob das Audio bleiben soll: „Behalten“ bleibt, „Löschen“ ist sofort weg, ohne
// Antwort wird es nach KEEP_DAYS Tagen beim Aufräumen gelöscht.
const ROOT = 'lecture-audio';
const MIME = 'audio/webm;codecs=opus';
const BITRATE = 24000;
const CHUNK_MS = (() => { try { return +localStorage.getItem('tx-chunk-ms') || 60000; } catch { return 60000; } })();
export const KEEP_DAYS = 7;

export const audioSupported = () => !!navigator.storage?.getDirectory && typeof MediaRecorder !== 'undefined' &&
  MediaRecorder.isTypeSupported(MIME);

async function rootDir(create = true) {
  const opfs = await navigator.storage.getDirectory();
  return opfs.getDirectoryHandle(ROOT, { create });
}

async function writeFile(dir, name, data) {
  const f = await dir.getFileHandle(name, { create: true });
  const w = await f.createWritable();
  await w.write(data);
  await w.close();
}

async function readMeta(dir) {
  try { return JSON.parse(await (await (await dir.getFileHandle('meta.json')).getFile()).text()); } catch { return null; }
}

/**
 * Neue Aufnahme anlegen: { id, label (VL), path (Transkript-Datei), started }. Gibt ein Objekt zurück, das je
 * Mikrofon-Strom (nach Pause neu) `record(stream)` startet und `pause()`/`finish()` die Stücke sicher schreibt.
 */
export async function createAudio({ label, path, started }) {
  const id = `${started}`;
  const dir = await (await rootDir()).getDirectoryHandle(id, { create: true });
  const meta = { id, label, path, started, decision: 'undecided', chunks: [], bytes: 0 };
  let writing = Promise.resolve();
  const saveMeta = () => writeFile(dir, 'meta.json', JSON.stringify(meta));
  await saveMeta();
  let cur = null; // { rec, start, timer, done }

  const startChunk = (stream) => {
    const rec = new MediaRecorder(stream, { mimeType: MIME, audioBitsPerSecond: BITRATE });
    const parts = [];
    const c = { rec, start: Date.now(), timer: 0, done: null };
    c.done = new Promise((resolve) => {
      rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
      rec.onstop = () => {
        const end = Date.now();
        const blob = new Blob(parts, { type: MIME });
        if (blob.size) {
          const file = `${c.start}.webm`;
          writing = writing.then(async () => {
            await writeFile(dir, file, blob);
            meta.chunks.push({ file, start: c.start, end, bytes: blob.size });
            meta.bytes += blob.size;
            await saveMeta();
          }).catch(() => {});
        }
        resolve(writing);
      };
    });
    rec.start();
    c.start = Date.now();
    // eigenständige Stücke: Ende und gleich neu (der Strom bleibt)
    c.timer = setTimeout(() => {
      if (cur !== c || stream.getAudioTracks().every((t) => t.readyState === 'ended')) return;
      cur = startChunk(stream);
      rec.stop();
    }, CHUNK_MS);
    return c;
  };

  const stopCur = async () => {
    const c = cur;
    cur = null;
    if (!c) return;
    clearTimeout(c.timer);
    if (c.rec.state !== 'inactive') c.rec.stop();
    await c.done;
    await writing;
  };

  return {
    id,
    meta,
    /** Aufnahme vom Strom starten (bei jedem Fortsetzen neu). */
    record(stream) { if (stream) cur = startChunk(stream); },
    /** Vor dem Stoppen des Mikrofons: laufendes Stück schreiben. */
    pause: stopCur,
    /** Ende: letztes Stück schreiben; gibt die Größe in Bytes zurück. */
    async finish() { await stopCur(); return meta.bytes; },
  };
}

/** Alle gespeicherten Aufnahmen (meta), älteste zuerst. */
export async function listAudio() {
  const out = [];
  try {
    const root = await rootDir(false);
    for await (const [name, h] of root.entries()) {
      if (h.kind !== 'directory') continue;
      const meta = await readMeta(h);
      if (meta) out.push(meta);
      else if (Date.now() - +name > 864e5) await root.removeEntry(name, { recursive: true }).catch(() => {}); // kaputt
    }
  } catch { /* noch nichts */ }
  return out.sort((a, b) => a.started - b.started);
}

/** Stücke aller Aufnahmen einer VL (nach Zeit): [{ id, file, start, end }]. */
export async function chunksFor(label) {
  return (await listAudio()).filter((m) => m.label === label)
    .flatMap((m) => m.chunks.map((c) => ({ id: m.id, ...c }))).sort((a, b) => a.start - b.start);
}

/** Datei eines Stücks als Blob. */
export async function chunkBlob(chunk) {
  const dir = await (await rootDir(false)).getDirectoryHandle(chunk.id);
  return (await dir.getFileHandle(chunk.file)).getFile();
}

/** Entscheidung speichern: 'keep' (bleibt) bzw. 'drop' (sofort löschen). */
export async function decideAudio(id, decision) {
  const root = await rootDir(false);
  if (decision === 'drop') { await root.removeEntry(id, { recursive: true }).catch(() => {}); return; }
  const dir = await root.getDirectoryHandle(id);
  const meta = await readMeta(dir);
  if (!meta) return;
  meta.decision = decision;
  meta.decidedAt = Date.now();
  await writeFile(dir, 'meta.json', JSON.stringify(meta));
}

/** Alle Aufnahmen einer VL löschen (z. B. wenn ihr Transkript gelöscht wird). */
export async function dropAudioFor(label) {
  for (const m of await listAudio()) if (m.label === label) await decideAudio(m.id, 'drop');
}

/** Aufräumen: unentschiedene Aufnahmen, älter als KEEP_DAYS Tage, löschen. Gibt die Zahl zurück. */
export async function cleanupAudio(now = Date.now(), skip = null) {
  let n = 0;
  for (const m of await listAudio()) {
    if (m.id === skip || m.decision === 'keep' || now - m.started < KEEP_DAYS * 864e5) continue;
    await decideAudio(m.id, 'drop');
    n++;
  }
  return n;
}

export const mb = (bytes) => (bytes < 1e6 ? Math.max(1, Math.round(bytes / 1e3)) + ' KB'
  : (bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0).replace('.', ',') + ' MB');
