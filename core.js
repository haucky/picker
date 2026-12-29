// Core: Vault-Zugriff, Zwischenspeicher, Abgleich und CRUD für Notizen.
// Feature-Module greifen nur über dieses Modul auf Dateien zu.

const HIDDEN_DIRS = new Set(['.obsidian', '.trash', '.git', '.picker']);
const SLIDES_DIR = 'ILIAS'; // Folien (oberste Ebene, siehe slidefiles.js): keine Notizen, beim Abgleich überspringen
const APP_DIR = 'Picker';   // Dateien der App (Vorschläge von Claude, Embeddings): sichtbar, damit sie synchronisieren, aber keine Anhänge
const READ_CONCURRENCY = 16;
const CHANGE_LOG_DIR = '.picker';
const OLD_APP_DIR = '.picker';                     // hier lagen die Embeddings früher (synct nicht)
const CHANGE_LOG_FILE = 'changes.log';
const LOG_OVERLAP = 60 * 1000;                     // Plugin schreibt gebündelt; Einträge können etwas später ankommen
// Sicherheitsnetz für Änderungen, die nicht im Log stehen (siehe safetyCheck): ein getFile() je Notiz ist auf Android teuer
const SLICE = 300;                                 // so viele Notizen je Abgleich reihum prüfen
const LOG_CONCURRENCY = 8;                         // Dateien aus dem Log: die Anzeige wartet darauf
const SLICE_CONCURRENCY = 4;                       // sanft, es läuft neben der Bedienung
const LIST_EVERY = 7 * 24 * 60 * 60 * 1000;        // Ordner auflisten (neue/gelöschte Dateien), ohne die Dateien zu prüfen
const SYNC_META_KEY = 'syncMeta';
const ATTACH_KEY = 'attachIndex';               // Dateiname (klein) -> Pfade aller Nicht-Notizen, siehe resolveAttachment
const IMAGE_DIR = 'images';                      // dorthin legt die App eingefügte Bilder (app.js)
const FS_STUCK_TIMEOUT = 8 * 1000;               // so lange darf queryPermission dauern
const PERMISSION_TIMEOUT = 60 * 1000;             // unbeantwortete Zugriffsanfrage gilt danach als abgelehnt
const TAG_RE = /(?:^|[\s(,])#([\p{L}\p{N}_\-/]*[\p{L}_\-][\p{L}\p{N}_\-/]*)/gu;
const DATE_TAG_RE = /^date\/(\d{4})[/-](\d{1,2})(?:[/-](\d{1,2}))?$/;

/* ---------- Parsing ---------- */

/** .md-Datei außerhalb ausgeblendeter Ordner? */
export function isNotePath(path) {
  return path.toLowerCase().endsWith('.md') && !path.startsWith(SLIDES_DIR + '/') && !path.startsWith(APP_DIR + '/') && !path.split('/').slice(0, -1).some((d) => HIDDEN_DIRS.has(d));
}

/** Alle Tags einer Notiz ohne führendes '#', in Originalschreibweise, ohne Duplikate. */
export function parseTags(text) {
  const out = [];
  const seen = new Set();
  for (const m of text.matchAll(TAG_RE)) {
    const tag = m[1].replace(/\/+$/, '');
    const key = tag.toLowerCase();
    if (tag && !seen.has(key)) { seen.add(key); out.push(tag); }
  }
  return out;
}

/** Datum aus #date/YYYY/MM/DD (Zeitstempel in ms) oder null. */
export function parseDate(tags) {
  for (const t of tags) {
    const m = t.match(DATE_TAG_RE);
    if (m) return Date.UTC(+m[1], +m[2] - 1, +(m[3] || 1));
  }
  return null;
}

/** Ist die Zeile eine Tag-Zeile (beginnt mit #wort, nicht mit einer Überschrift "# Titel")? */
export function isTagLine(line) {
  return /^\s*#[^\s#]/.test(line);
}

/**
 * Teilt Text in YAML-Frontmatter und Rest: { bom, front, body }. `front` enthält beide '---'-Zeilen
 * samt Zeilenumbruch und ist '' ohne Frontmatter. bom + front + body === text.
 */
export function splitFrontmatter(text) {
  const bom = text.startsWith('\ufeff') ? '\ufeff' : '';
  const rest = bom ? text.slice(1) : text;
  const m = rest.match(/^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/);
  return m ? { bom, front: m[0], body: rest.slice(m[0].length) } : { bom, front: '', body: rest };
}

/** Einfache `schlüssel: wert`-Paare der obersten Ebene aus der Frontmatter (Werte als Text). */
export function parseFrontmatter(text) {
  const { front } = splitFrontmatter(text);
  const out = {};
  for (const line of front.split(/\r?\n/).slice(1, -2)) {
    const m = line.match(/^([\w-]+):[ \t]*(.*?)[ \t]*$/);
    if (m) out[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2');
  }
  return out;
}

/**
 * Setzt Felder der obersten Ebene in der Frontmatter (`null` entfernt ein Feld). Legt die Frontmatter
 * bei Bedarf an und entfernt sie wieder, wenn sie dadurch leer wird. Der Rest der Datei bleibt unverändert.
 */
export function setFrontmatterFields(text, fields) {
  const { bom, front, body } = splitFrontmatter(text);
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = front ? front.replace(/\r?\n$/, '').split(/\r?\n/).slice(1, -1) : [];
  for (const [key, value] of Object.entries(fields)) {
    const i = lines.findIndex((l) => l.startsWith(key + ':'));
    if (value == null) { if (i >= 0) lines.splice(i, 1); continue; }
    const line = `${key}: ${value}`;
    if (i >= 0) lines[i] = line; else lines.push(line);
  }
  if (!lines.length) return bom + body;
  return bom + ['---', ...lines, '---'].join(nl) + nl + body;
}

/** Hängt Tags (ohne '#') an die Tag-Zeile an (erste Zeile nach einer evtl. Frontmatter) bzw. setzt eine neue Tag-Zeile davor. */
export function addTagsToText(text, tags) {
  const present = new Set(parseTags(text).map((t) => t.toLowerCase()));
  const add = tags.filter((t) => !present.has(t.toLowerCase()));
  if (!add.length) return text;
  const str = add.map((t) => '#' + t).join(' ');
  const { bom: fmBom, front, body } = splitFrontmatter(text);
  const bom = fmBom + front;
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const end = body.indexOf('\n');
  const first = end < 0 ? body : body.slice(0, end).replace(/\r$/, '');
  if (isTagLine(first)) {
    const rest = end < 0 ? '' : body.slice(end - (body[end - 1] === '\r' ? 1 : 0));
    return bom + first.trimEnd() + ' ' + str + rest;
  }
  return bom + str + nl + body;
}

function makeNote({ path, size, mtime, text }) {
  const name = path.split('/').at(-1);
  const tags = parseTags(text);
  return {
    path, name, size, mtime, text, tags,
    title: name.replace(/\.md$/i, ''),
    tagsLower: tags.map((t) => t.toLowerCase()),
    date: parseDate(tags),
    lower: text.toLowerCase(),
    nameLower: name.replace(/\.md$/i, '').toLowerCase(),
  };
}

/* ---------- IndexedDB ---------- */

let dbPromise;
let pendingPermission = null; // laufende requestPermission-Anfrage (siehe hasPermission)
function db() {
  dbPromise ??= new Promise((resolve, reject) => {
    const open = indexedDB.open('vault-picker', 3);
    open.onupgradeneeded = () => {
      const d = open.result;
      if (!d.objectStoreNames.contains('handles')) d.createObjectStore('handles');
      if (!d.objectStoreNames.contains('notes')) d.createObjectStore('notes', { keyPath: 'path' });
      if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });
  return dbPromise;
}

async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => resolve(req && req.result);
    t.onerror = () => reject(t.error);
  });
}

const persist = (puts, dels = []) => tx('notes', 'readwrite', (s) => {
  for (const n of puts) s.put({ path: n.path, size: n.size, mtime: n.mtime, text: n.text });
  for (const p of dels) s.delete(p);
});

/* ---------- Core ---------- */

const listeners = { change: new Set(), status: new Set() };
const handles = new Map(); // path -> FileSystemFileHandle
const attachments = { index: null, at: 0, loading: null, stored: null, resolved: new Map() }; // siehe resolveAttachment

/** Anhang-Index aus einer Dateiliste (ohne Notizen) setzen und dauerhaft speichern. */
function setAttachments(files) {
  const index = new Map();
  for (const f of files) {
    const k = f.name.toLowerCase();
    if (!index.has(k)) index.set(k, []);
    index.get(k).push(f.path);
    if (f.handle) handles.set(f.path, f.handle);
  }
  attachments.index = index;
  attachments.at = Date.now();
  attachments.resolved.clear();
  tx('kv', 'readwrite', (s) => s.put({ at: attachments.at, entries: [...index] }, ATTACH_KEY)).catch(() => {});
}

/** Gespeicherten Anhang-Index einmal laden (falls im Speicher noch keiner ist). */
function loadAttachments(core) {
  if (attachments.index) return Promise.resolve();
  attachments.stored ??= core.kv.get(ATTACH_KEY).then((v) => {
    if (v && !attachments.index) { attachments.index = new Map(v.entries); attachments.at = v.at; }
  }).catch(() => {});
  return attachments.stored;
}
let syncRun = 0;

/** Für Fortschritts-Meldungen: true höchstens alle 120 ms. */
function throttle() {
  let last = 0;
  return () => { const now = performance.now(); if (now - last < 120) return false; last = now; return true; };
}

export const core = {
  /** @type {FileSystemDirectoryHandle|null} */
  vault: null,
  /** path -> Notiz (siehe makeNote) */
  notes: new Map(),
  syncing: false,
  needsPermission: false,
  statusText: '',

  supported: 'showDirectoryPicker' in window,

  on(event, fn) { listeners[event].add(fn); return () => listeners[event].delete(fn); },
  emit(event, data) { for (const fn of listeners[event]) fn(data); },

  /** Was gerade läuft (Laden, Vault öffnen, Abgleich) als kurzer Text für die Anzeige oben, sonst null. */
  step: null,
  /** Fortschritt dieses Schritts: { done, total } oder null (Umfang noch unbekannt). */
  syncProgress: null,

  setStep(text, progress = null) {
    this.step = text;
    this.syncProgress = progress;
    this.statusText = this.notes.size && !this.loading ? `${this.countLabel()} · ${text}` : text;
    this.emitStatus();
  },
  emitStatus() {
    this.emit('status', { text: this.statusText, needsPermission: this.needsPermission, syncing: this.syncing, step: this.step, progress: this.syncProgress });
  },

  /** Ruhezustand bzw. Meldung; während eines Abgleichs bleibt dessen Schritt stehen. */
  setStatus(text) {
    this.statusText = text;
    if (!this.syncing) { this.step = null; this.syncProgress = null; }
    this.emitStatus();
  },
  countLabel() {
    const n = this.notes.size;
    return `${n} Notiz${n === 1 ? '' : 'en'}`;
  },

  /** Einfacher Key-Value-Speicher für Feature-Module (z. B. Sitzungsdaten). */
  kv: {
    get: (key) => tx('kv', 'readonly', (s) => s.get(key)),
    set: (key, value) => tx('kv', 'readwrite', (s) => s.put(value, key)),
    del: (key) => tx('kv', 'readwrite', (s) => s.delete(key)),
  },

  /** Lädt gespeicherten Vault + Zwischenspeicher. Gibt true zurück, wenn ein Vault bekannt ist. */
  async init() {
    try {
      this.vault = (await tx('handles', 'readonly', (s) => s.get('vault'))) || null;
      if (this.vault) {
        this.loading = true;
        this.setStep('Lade Notizen …');
        const stored = await tx('notes', 'readonly', (s) => s.getAll());
        const due = throttle();
        due();
        for (const n of stored) {
          this.notes.set(n.path, makeNote(n));
          if (!due()) continue;
          this.setStep(`Lade Notizen ${this.notes.size} / ${stored.length}`, { done: this.notes.size, total: stored.length });
          await new Promise((r) => setTimeout(r)); // sonst zeichnet der Browser die Anzeige nicht
        }
        this.syncMeta = (await this.kv.get(SYNC_META_KEY)) || null;
      }
    } catch { /* IndexedDB nicht verfügbar */ }
    this.loading = false;
    return !!this.vault;
  },

  /** Ordner-Dialog. Gibt false zurück, wenn abgebrochen. */
  async pickVault() {
    let handle;
    try {
      handle = await window.showDirectoryPicker({ id: 'vault', mode: 'readwrite' });
    } catch (err) {
      if (err.name === 'AbortError') return false;
      throw err;
    }
    // isSameEntry fragt den alten Ordner – hängt der Dateizugriff (siehe queryPermission), reicht der gleiche Name
    let timer;
    const same = this.vault && (await Promise.race([
      this.vault.isSameEntry(handle).catch(() => false),
      new Promise((resolve) => { timer = setTimeout(() => resolve(handle.name === this.vault.name), FS_STUCK_TIMEOUT); }),
    ]).finally(() => clearTimeout(timer)));
    this.fsStuck = false;
    this.vault = handle;
    await tx('handles', 'readwrite', (s) => s.put(handle, 'vault'));
    if (!same) {
      syncRun++;               // laufenden Abgleich des alten Vaults verwerfen
      this.syncing = false;
      this.notes.clear();
      handles.clear();
      Object.assign(attachments, { index: null, at: 0, stored: Promise.resolve() });
      attachments.resolved.clear();
      await this.kv.del(ATTACH_KEY).catch(() => {});
      await tx('notes', 'readwrite', (s) => s.clear());
      this.syncMeta = null;
      await this.kv.del(SYNC_META_KEY);
      this.emit('change', { reset: true });
    }
    this.sync();
    return true;
  },

  /**
   * Zugriff auf den Vault vorhanden? Mit `request` wird bei Bedarf gefragt (braucht einen Klick kurz davor). Gleichzeitige
   * Anfragen teilen sich eine (mehrere parallele requestPermission-Aufrufe können in Chrome hängen bleiben), und eine
   * Anfrage, die nicht beantwortet wird, gilt nach PERMISSION_TIMEOUT als abgelehnt.
   */
  async hasPermission(request = false) {
    if (!this.vault) return false;
    const opts = { mode: 'readwrite' };
    let ok = (await this.queryPermission()) === 'granted';
    if (!ok && request) {
      if (!pendingPermission) {
        let timer;
        pendingPermission = Promise.race([
          this.vault.requestPermission(opts).then((r) => r === 'granted', () => false),
          new Promise((resolve) => { timer = setTimeout(() => resolve(false), PERMISSION_TIMEOUT); }),
        ]).finally(() => { clearTimeout(timer); pendingPermission = null; });
      }
      ok = await pendingPermission;
    }
    this.setPermission(ok);
    return ok;
  },

  /** true, wenn der Dateizugriff des Browsers nicht mehr antwortet (siehe queryPermission). */
  fsStuck: false,

  /**
   * queryPermission mit Zeitlimit. Antwortet nicht einmal das, hängt der Dateizugriff im Browser selbst (z. B. hinter
   * einem nie beendeten Schreibvorgang) – dann hilft nur, den Browser ganz neu zu starten; das wird gemeldet.
   */
  async queryPermission() {
    let timer;
    const result = await Promise.race([
      this.vault.queryPermission({ mode: 'readwrite' }),
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), FS_STUCK_TIMEOUT); }),
    ]).finally(() => clearTimeout(timer));
    const stuck = result === null;
    if (stuck !== this.fsStuck) {
      this.fsStuck = stuck;
      this.setStatus(stuck ? `${this.countLabel()} · Dateizugriff des Browsers antwortet nicht` : this.countLabel());
    }
    if (stuck) {
      const err = new Error('Der Browser antwortet beim Dateizugriff nicht mehr – Chrome ganz beenden (alle Fenster, ⌘Q) und neu starten');
      err.name = 'TimeoutError';
      throw err;
    }
    return result;
  },

  /** Merkt sich, ob Zugriff besteht; meldet Änderungen (Hinweis „Zugriff erlauben“) und gleicht nach Rückkehr ab. */
  setPermission(ok) {
    if (ok === !this.needsPermission) return;
    this.needsPermission = !ok;
    if (ok) { this.setStatus(this.countLabel()); this.sync(); } else this.setStatus(`${this.countLabel()} · Zugriff auf den Vault nötig`);
  },

  /**
   * Prüft regelmäßig (alle 30 s und beim Zurückkehren in den Tab), ob der Vault-Zugriff noch da ist – Chrome entzieht
   * ihn z. B. nach längerer Zeit im Hintergrund. Fragen darf nur ein Klick; dafür zeigt die App dann „Zugriff erlauben“.
   */
  watchPermission() {
    const check = async () => {
      if (!this.vault || document.hidden) return;
      try { this.setPermission((await this.queryPermission()) === 'granted'); } catch { /* fsStuck, siehe queryPermission */ }
    };
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    setInterval(check, 30000);
  },

  /** Stand des letzten Abgleichs: { lastSync, lastFull, mode: 'log'|'full', changed, duration } */
  syncMeta: null,

  /**
   * Abgleich im Hintergrund. Normalerweise über das Änderungsprotokoll des Obsidian-Plugins
   * (nur dort genannte Dateien werden geprüft, danach läuft safetyCheck nebenher); vollständig beim ersten Mal,
   * wenn das Log fehlt oder nicht weit genug zurückreicht oder `full` gesetzt ist.
   */
  async sync({ full = false } = {}) {
    if (!this.vault || this.syncing) return;
    const opened = Date.now();
    this.setStep('Öffne Vault …');
    if ((await this.queryPermission().catch(() => null)) !== 'granted') {
      this.needsPermission = true;
      this.setStatus(`${this.countLabel()} · Zugriff nötig für Aktualisierung`);
      return;
    }
    if (this.syncing) return;
    this.needsPermission = false;
    const run = ++syncRun;
    this.syncing = true;
    const started = Date.now();
    const meta = { ...(this.syncMeta || (await this.kv.get(SYNC_META_KEY).catch(() => null)) || {}) };
    const times = { open: started - opened }; // Dauer je Schritt (Settings), um langsame Starts zu verstehen
    let why = full ? 'von Hand' : 'erster Abgleich';

    try {
      let mode = 'full';
      let changed = 0;
      if (!full && this.notes.size && meta.lastSync && meta.lastFull) {
        this.setStep('Lese Änderungen …');
        const log = await this.readChangeLog().catch(() => null);
        times.log = Date.now() - started;
        why = log?.length ? 'Plugin-Log reicht nicht weit genug zurück' : 'kein Plugin-Log';
        // Das Log muss vor dem letzten Abgleich beginnen, sonst könnten Änderungen fehlen.
        if (log && log.length && log[0].t <= meta.lastSync) {
          mode = 'log';
          changed = await this.applyLog(log, meta.lastSync - LOG_OVERLAP, run);
        }
      }
      if (mode === 'full') changed = await this.fullScan(run, times);
      if (run !== syncRun) return;

      Object.assign(meta, { lastSync: started, mode, changed, duration: Date.now() - started, times, why: mode === 'full' ? why : '' });
      if (mode === 'full') Object.assign(meta, { lastFull: started, cursor: '', checkedTo: 0, checkedFixed: 0 });
      this.syncMeta = meta;
      await this.kv.set(SYNC_META_KEY, meta).catch(() => {});
      this.syncing = false;
      this.setStatus(this.countLabel());
      if (mode === 'log') this.safetyCheck(run).catch((err) => console.warn('Prüfung im Hintergrund:', err)); // nächstes Mal wieder
    } catch (err) {
      if (run !== syncRun) return;
      this.syncing = false;
      if (err.name === 'NotAllowedError') {
        this.needsPermission = true;
        this.setStatus(`${this.countLabel()} · Zugriff nötig für Aktualisierung`);
      } else {
        this.setStatus(`${this.countLabel()} · Fehler beim Aktualisieren: ${err.message}`);
      }
    }
  },

  /** Vollständiger Abgleich: prüft jede Datei (Größe/Änderungsdatum). Gibt die Zahl geänderter Dateien zurück. */
  async fullScan(run, times = {}) {
    const first = this.notes.size === 0;
    const listing = Date.now();
    const due = throttle();
    this.setStep('Suche Dateien …');
    // alle Dateien in einem Durchgang: Notizen abgleichen, den Rest als Anhang-Index merken (Bilder im Review)
    const all = await listFiles(this.vault, '', [], true, (n) => {
      if (run === syncRun && due()) this.setStep(`Suche Dateien … ${n}`);
    });
    if (run !== syncRun) return 0;
    times.list = Date.now() - listing;
    const found = all.filter((f) => f.name.toLowerCase().endsWith('.md'));
    setAttachments(all.filter((f) => !f.name.toLowerCase().endsWith('.md')));
    const seen = new Set();
    let pending = [];
    let changed = 0;
    let done = 0;
    let next = 0;
    const report = () => this.setStep(`${first ? 'Lese' : 'Prüfe'} ${done} / ${found.length}`, { done, total: found.length });
    report();

    const flush = async () => {
      if (!pending.length) return;
      const batch = pending;
      pending = [];
      await persist(batch);
      this.emit('change', { paths: batch.map((n) => n.path) });
    };
    const worker = async () => {
      while (next < found.length && run === syncRun) {
        const f = found[next++];
        seen.add(f.path);
        handles.set(f.path, f.handle);
        const file = await f.handle.getFile();
        const old = this.notes.get(f.path);
        if (!old || old.size !== file.size || old.mtime !== file.lastModified) {
          const n = makeNote({ path: f.path, size: file.size, mtime: file.lastModified, text: await file.text() });
          this.notes.set(n.path, n);
          pending.push(n);
          changed++;
          if (pending.length >= 200) await flush();
        }
        done++;
        if (run === syncRun && due()) report();
      }
    };
    await Promise.all(Array.from({ length: READ_CONCURRENCY }, worker));
    if (run !== syncRun) return changed;
    await flush();

    const gone = [...this.notes.keys()].filter((p) => !seen.has(p));
    for (const p of gone) { this.notes.delete(p); handles.delete(p); }
    if (gone.length) {
      await persist([], gone);
      this.emit('change', { paths: gone, removed: true });
    }
    return changed + gone.length;
  },

  /** Prüft nur die Dateien, die seit `since` im Änderungsprotokoll stehen. */
  async applyLog(log, since, run) {
    const touched = new Set();
    for (const e of log) {
      if (e.t < since) continue;
      for (const p of [e.path, e.oldPath]) if (p && isNotePath(p)) touched.add(p);
    }
    const total = touched.size;
    const due = throttle();
    const report = (done) => { if (run === syncRun && due()) this.setStep(`Prüfe Änderungen ${done} / ${total}`, { done, total }); };
    if (total) report(0);
    return this.checkPaths([...touched], run, LOG_CONCURRENCY, report);
  },

  /** Prüft einzelne Notizen (Größe/Änderungsdatum), liest geänderte neu ein und vergisst gelöschte. Gibt die Zahl der Änderungen zurück. */
  async checkPaths(paths, run, concurrency = 1, onProgress = null) {
    let changed = 0;
    let done = 0;
    let next = 0;
    const worker = async () => {
      while (next < paths.length && run === syncRun) {
        const path = paths[next++];
        const had = this.notes.has(path);
        try {
          const file = await (await this.handle(path)).getFile();
          const old = this.notes.get(path);
          if (old && old.size === file.size && old.mtime === file.lastModified) continue;
          const text = await file.text();
          if (run !== syncRun || this.notes.get(path) !== old) continue; // inzwischen in der App gespeichert: das ist neuer
          this.remember(path, file, text);
          changed++;
        } catch (err) {
          if (err.name !== 'NotFoundError' && err.name !== 'TypeMismatchError') throw err;
          this.forget(path);
          if (had) changed++;
        } finally {
          onProgress?.(++done);
        }
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
    return changed;
  },

  /**
   * Sicherheitsnetz nach einem Abgleich übers Log, ohne Anzeige: die nächsten SLICE Notizen reihum prüfen (nach einigen
   * Starts war jede einmal dran) und alle LIST_EVERY die Ordner auflisten, um neue und gelöschte Dateien zu finden.
   */
  async safetyCheck(run) {
    const save = async (fields) => {
      if (run !== syncRun) return;
      this.syncMeta = { ...this.syncMeta, ...fields };
      await this.kv.set(SYNC_META_KEY, this.syncMeta).catch(() => {});
    };
    const paths = [...this.notes.keys()].sort();
    const cursor = this.syncMeta?.cursor ?? '';
    let from = paths.findIndex((p) => p > cursor);
    if (from < 0) from = 0; // einmal durch: von vorn
    const slice = paths.slice(from, from + SLICE);
    const fixed = await this.checkPaths(slice, run, SLICE_CONCURRENCY);
    if (run !== syncRun) return;
    await save({ cursor: slice.at(-1) ?? '', checkedTo: from + slice.length, checkedFixed: (this.syncMeta?.checkedFixed || 0) + fixed });

    const { lastList = 0, lastFull = 0 } = this.syncMeta;
    const now = Date.now();
    if (now - Math.max(lastList, lastFull) < LIST_EVERY) return;
    const all = await listFiles(this.vault, '', [], true);
    if (run !== syncRun) return;
    const isNote = (f) => f.name.toLowerCase().endsWith('.md');
    setAttachments(all.filter((f) => !isNote(f)));
    const found = new Set(all.filter(isNote).map((f) => f.path));
    // neue einlesen; bei fehlenden nachsehen, ob es sie wirklich nicht gibt (evtl. gerade erst angelegt)
    const diff = [...[...found].filter((p) => !this.notes.has(p)), ...[...this.notes.keys()].filter((p) => !found.has(p))];
    const missed = await this.checkPaths(diff, run, SLICE_CONCURRENCY);
    await save({ lastList: now, checkedFixed: (this.syncMeta?.checkedFixed || 0) + missed });
  },

  /** Einträge aus .picker/changes.log (vom Obsidian-Plugin), aufsteigend nach Zeit. null, wenn es kein Log gibt. */
  async readChangeLog() {
    let text;
    try {
      const dir = await this.vault.getDirectoryHandle(CHANGE_LOG_DIR);
      text = await (await (await dir.getFileHandle(CHANGE_LOG_FILE)).getFile()).text();
    } catch (err) {
      if (err.name === 'NotFoundError') return null;
      throw err;
    }
    const out = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line);
        if (typeof e.t === 'number') out.push(e);
      } catch { /* unvollständige Zeile, z. B. während Obsidian gerade schreibt */ }
    }
    return out.sort((a, b) => a.t - b.t);
  },

  /* ----- CRUD ----- */

  get(path) {
    return this.notes.get(path);
  },

  list() {
    return [...this.notes.values()];
  },

  /** Liest die Datei frisch von der Platte und aktualisiert den Zwischenspeicher. */
  async read(path) {
    await this.requireAccess();
    const handle = await this.handle(path);
    const file = await handle.getFile();
    const text = await file.text();
    this.remember(path, file, text);
    return text;
  },

  async create(path, text) {
    await this.requireAccess();
    const parts = path.split('/');
    let dir = this.vault;
    for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create: true });
    try {
      await dir.getFileHandle(parts.at(-1));
      throw new Error(`„${path}“ existiert bereits`);
    } catch (err) {
      if (err.name !== 'NotFoundError') throw err;
    }
    const handle = await dir.getFileHandle(parts.at(-1), { create: true });
    handles.set(path, handle);
    await write(handle, text);
    this.remember(path, await handle.getFile(), text);
  },

  /**
   * Aktualisiert eine Notiz. `change` ist der neue Text oder eine Funktion (aktueller Text) => neuer Text;
   * die Funktion bekommt immer den frischen Stand von der Platte.
   * Gibt { changedExternally } zurück: true, wenn die Datei seit dem letzten Einlesen verändert wurde.
   */
  async update(path, change) {
    await this.requireAccess();
    const handle = await this.handle(path);
    const file = await handle.getFile();
    const old = this.notes.get(path);
    const changedExternally = !!old && (old.size !== file.size || old.mtime !== file.lastModified);
    const current = await file.text();
    const text = typeof change === 'function' ? change(current) : change;
    if (text !== current) await write(handle, text);
    this.remember(path, await handle.getFile(), text);
    return { changedExternally };
  },

  async remove(path) {
    await this.requireAccess();
    const parts = path.split('/');
    let dir = this.vault;
    for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p);
    await dir.removeEntry(parts.at(-1));
    this.forget(path);
  },

  /** Verschiebt eine Notiz in den Papierkorb von Obsidian (.trash/ im Vault); Namenskonflikte dort bekommen „ 1“, „ 2“ … */
  async trash(path) {
    await this.requireAccess();
    const text = await (await (await this.handle(path)).getFile()).text();
    const dir = await this.vault.getDirectoryHandle('.trash', { create: true });
    const name = path.split('/').at(-1);
    const base = name.replace(/\.md$/i, '');
    let target = name;
    for (let i = 1; ; i++) {
      try {
        await dir.getFileHandle(target);
        target = `${base} ${i}.md`;
      } catch (err) {
        if (err.name !== 'NotFoundError') throw err;
        break;
      }
    }
    await write(await dir.getFileHandle(target, { create: true }), text);
    await this.remove(path);
  },

  /* ----- Anhänge (z. B. Bilder) ----- */

  /**
   * Löst einen Link auf einen Anhang auf wie Obsidian: Pfad relativ zur Notiz, ab Vault-Wurzel,
   * sonst irgendwo im Vault per Dateiname (kürzester Pfad). Gibt den Pfad oder null zurück.
   */
  /**
   * Pfad eines Anhangs (Bild) zu einem Link in `fromPath`. Reihenfolge: neben der Notiz, ab Vault-Wurzel, im Ordner
   * für eingefügte Bilder, dann über den Anhang-Index (Dateiname → Pfade). Der Index wird beim vollständigen Abgleich
   * mit aufgebaut und dauerhaft gespeichert – früher wurde dafür nach jedem App-Start der ganze Vault aufgelistet,
   * was auf Android lange dauert. Neu aufgelistet wird nur, wenn ein Name fehlt und der Index älter als 1 min ist.
   */
  async resolveAttachment(link, fromPath) {
    const clean = link.split(/[#|]/)[0].trim().replace(/^\/+/, '');
    if (!clean) return null;
    const dir = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/')) : '';
    const key = dir + '\n' + clean;
    if (attachments.resolved.has(key)) return attachments.resolved.get(key);
    const name = clean.split('/').at(-1).toLowerCase();
    const remember = (p) => { if (p) attachments.resolved.set(key, p); return p; };
    // schon bekannt (Index aus dem Speicher): ohne Dateizugriff
    await loadAttachments(this);
    const find = () => {
      const list = attachments.index?.get(name) || [];
      const want = clean.toLowerCase();
      return list.find((p) => p.toLowerCase() === want || p.toLowerCase().endsWith('/' + want)) ||
        [...list].sort((a, b) => a.length - b.length)[0] || null;
    };
    if (!clean.includes('/') && find()) return remember(find());
    const tries = [];
    if (dir) tries.push(normalizePath(dir + '/' + clean));
    tries.push(normalizePath(clean));
    if (!clean.includes('/')) tries.push(normalizePath(IMAGE_DIR + '/' + clean));
    for (const p of tries) {
      if (!p) continue;
      try { await this.fileHandle(p); return remember(p); } catch { /* weiter */ }
    }
    if (!find() && Date.now() - attachments.at > 60 * 1000) {
      attachments.loading ??= listFiles(this.vault, '', [], true)
        .then((files) => setAttachments(files.filter((f) => !f.name.toLowerCase().endsWith('.md'))))
        .finally(() => { attachments.loading = null; });
      await attachments.loading;
    }
    return remember(find());
  },

  /** Object-URL für eine Datei im Vault (z. B. Bild). Mit URL.revokeObjectURL wieder freigeben. */
  /** Legt eine Datei (z. B. ein eingefügtes Bild) an; Ordner werden erzeugt. Fehler, wenn es sie schon gibt. */
  async createFile(path, blob) {
    await this.requireAccess();
    const parts = path.split('/');
    let dir = this.vault;
    for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create: true });
    try {
      await dir.getFileHandle(parts.at(-1));
      throw new Error(`„${path}“ existiert bereits`);
    } catch (err) {
      if (err.name !== 'NotFoundError') throw err;
    }
    const handle = await dir.getFileHandle(parts.at(-1), { create: true });
    await write(handle, blob);
    handles.set(path, handle);
    const k = parts.at(-1).toLowerCase();
    if (attachments.index) attachments.index.set(k, [...(attachments.index.get(k) || []), path]);
  },

  /** App-Datei (z. B. Embeddings) als Text lesen: aus Picker/, sonst noch vom alten Ort .picker/; null, wenn es sie nicht gibt. */
  async readAppFile(name) {
    for (const d of [APP_DIR, OLD_APP_DIR]) {
      try {
        const dir = await this.vault.getDirectoryHandle(d);
        return await (await (await dir.getFileHandle(name)).getFile()).text();
      } catch (err) {
        if (err.name !== 'NotFoundError') throw err;
      }
    }
    return null;
  },

  /** App-Datei in Picker/ schreiben (Ordner und Datei werden bei Bedarf angelegt); danach die am alten Ort löschen. */
  async writeAppFile(name, text) {
    await this.requireAccess();
    const dir = await this.vault.getDirectoryHandle(APP_DIR, { create: true });
    await write(await dir.getFileHandle(name, { create: true }), text);
    try { await (await this.vault.getDirectoryHandle(OLD_APP_DIR)).removeEntry(name); } catch { /* gibt es dort nicht (mehr) */ }
  },

  /** Gibt es die Datei (beliebiger Typ)? */
  async exists(path) {
    try { await this.fileHandle(path); return true; } catch { return false; }
  },

  async fileUrl(path) {
    const file = await (await this.fileHandle(path)).getFile();
    return URL.createObjectURL(file);
  },

  /* ----- intern ----- */

  /** Handle für beliebige Dateien (nicht nur Notizen), ohne den Notiz-Zwischenspeicher anzufassen. */
  async fileHandle(path) {
    if (handles.has(path)) return handles.get(path);
    const parts = path.split('/');
    let dir = this.vault;
    for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p);
    const h = await dir.getFileHandle(parts.at(-1));
    handles.set(path, h);
    return h;
  },

  async requireAccess() {
    if (!(await this.hasPermission(true))) {
      const err = new Error('Kein Zugriff auf den Vault – oben „Zugriff erlauben“ antippen und im Browser bestätigen');
      err.name = 'NotAllowedError';
      throw err;
    }
  },

  async handle(path) {
    if (handles.has(path)) return handles.get(path);
    const parts = path.split('/');
    let dir = this.vault;
    try {
      for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p);
      const h = await dir.getFileHandle(parts.at(-1));
      handles.set(path, h);
      return h;
    } catch (err) {
      if (err.name === 'NotFoundError') this.forget(path);
      throw err;
    }
  },

  remember(path, file, text) {
    const old = this.notes.get(path);
    if (old && old.text === text && old.mtime === file.lastModified && old.size === file.size) return;
    const n = makeNote({ path, size: file.size, mtime: file.lastModified, text });
    this.notes.set(path, n);
    persist([n]);
    this.emit('change', { paths: [path] });
  },

  forget(path) {
    if (!this.notes.delete(path)) return;
    handles.delete(path);
    persist([], [path]);
    this.emit('change', { paths: [path], removed: true });
  },
};

/** Löst './' und '../' auf; null, wenn der Pfad aus dem Vault herausführt. */
function normalizePath(path) {
  const out = [];
  for (const p of path.split('/')) {
    if (!p || p === '.') continue;
    if (p === '..') { if (!out.length) return null; out.pop(); } else out.push(p);
  }
  return out.join('/') || null;
}

async function write(handle, text) {
  const w = await handle.createWritable();
  await w.write(text);
  await w.close();
}

async function listFiles(dir, prefix, out, all = false, onFound = null) {
  const subdirs = [];
  for await (const [name, handle] of dir.entries()) {
    const path = prefix ? `${prefix}/${name}` : name;
    if (handle.kind === 'directory') {
      if (!HIDDEN_DIRS.has(name) && path !== SLIDES_DIR && path !== APP_DIR) subdirs.push(listFiles(handle, path, out, all, onFound));
    } else if (all || name.toLowerCase().endsWith('.md')) {
      out.push({ path, name, handle });
      onFound?.(out.length);
    }
  }
  await Promise.all(subdirs);
  return out;
}
