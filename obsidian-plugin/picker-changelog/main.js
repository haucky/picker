// Picker Changelog: schreibt jede Änderung an .md-Dateien als JSON-Zeile nach .picker/changes.log.
// Die Vault-Picker-PWA liest dieses Log und prüft beim Start nur die dort genannten Dateien.
// Das Log läuft nur auf Mobilgeräten (dort ist das Einlesen langsam). Auf dem Desktop zeigt das Plugin Dateien im Finder:
// obsidian://picker-finder?vault=<Vault>&file=<Pfad im Vault> – eine Web-App darf das nicht selbst.
'use strict';

const { Plugin, Platform, Notice } = require('obsidian');

const DIR = '.picker';
const LOG = '.picker/changes.log';
const FLUSH_MS = 500;                        // kurz sammeln, dann schreiben – Android kann Obsidian jederzeit beenden
const RETRY_MS = 5000;                       // nach einem Schreibfehler
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;    // Einträge älter als 30 Tage entfernen

module.exports = class PickerChangelog extends Plugin {
  onload() {
    if (!Platform.isMobile) {
      this.registerObsidianProtocolHandler('picker-finder', ({ file }) => this.showInFinder(file));
      return;
    }
    this.queue = new Map(); // path -> neuester Eintrag

    // Sofort mithören: Obsidian Sync holt schon beim Start Änderungen.
    this.registerEvent(this.app.vault.on('modify', (f) => this.record('modify', f.path)));
    this.registerEvent(this.app.vault.on('delete', (f) => this.record('delete', f.path)));
    this.registerEvent(this.app.vault.on('rename', (f, oldPath) => this.record('rename', f.path, oldPath)));
    // Beim Wechsel in den Hintergrund sofort schreiben, Android beendet Apps dort gern.
    this.registerDomEvent(document, 'visibilitychange', () => { if (document.hidden) this.flush(); });
    this.queue.set('', { t: Date.now(), op: 'start' });
    // Aufräumen in derselben Warteschlange wie das Schreiben, sonst gingen Einträge von dazwischen verloren
    this.writing = this.prune().catch((err) => console.error('[picker-changelog] prune', err));
    this.flush();

    // 'create' erst nach dem Start: Beim Laden des Vaults löst Obsidian es für jede Datei aus.
    this.app.workspace.onLayoutReady(() => {
      this.registerEvent(this.app.vault.on('create', (f) => this.record('create', f.path)));
    });
  }

  /** Datei oder Ordner im Finder (Explorer) zeigen; nur Pfade innerhalb des Vaults. */
  async showInFinder(file) {
    const { adapter } = this.app.vault;
    if (!file || file.startsWith('/') || file.split(/[\\/]/).includes('..')) return;
    if (!(await adapter.exists(file))) { new Notice(`Nicht gefunden: ${file}`); return; }
    require('electron').shell.showItemInFolder(adapter.getFullPath(file));
  }

  onunload() {
    if (this.queue) this.flush();
  }

  /** Bald schreiben (mehrere Änderungen kurz nacheinander zusammen). */
  schedule(ms = FLUSH_MS) {
    this.timer ??= window.setTimeout(() => this.flush(), ms);
  }

  record(op, path, oldPath) {
    const isNote = (p) => p && p.toLowerCase().endsWith('.md') && !p.startsWith(DIR + '/') && !p.startsWith('ILIAS/'); // ILIAS: Folien, keine Notizen
    if (!isNote(path) && !isNote(oldPath)) return;
    const entry = { t: Date.now(), op, path };
    if (oldPath) entry.oldPath = oldPath;
    this.queue.set(path, entry);
    this.schedule();
  }

  /** Schreibt die gesammelten Einträge; Aufrufe werden nacheinander ausgeführt, damit nichts verloren geht. */
  flush() {
    window.clearTimeout(this.timer);
    this.timer = undefined;
    this.writing = (this.writing || Promise.resolve()).then(() => this.writeQueue());
    return this.writing;
  }

  async writeQueue() {
    if (!this.queue.size) return;
    const entries = [...this.queue.values()];
    this.queue.clear();
    try {
      const lines = entries.map((e) => JSON.stringify(e)).join('\n') + '\n';
      const adapter = this.app.vault.adapter;
      if (!(await adapter.exists(DIR))) await adapter.mkdir(DIR);
      if (await adapter.exists(LOG)) await adapter.append(LOG, lines);
      else await adapter.write(LOG, lines);
    } catch (err) {
      console.error('[picker-changelog] flush', err);
      // beim nächsten Mal erneut versuchen (neuere Einträge desselben Pfads haben Vorrang)
      for (const e of entries) {
        const key = e.op === 'start' ? '' : e.path;
        if (!this.queue.has(key)) this.queue.set(key, e);
      }
      this.schedule(RETRY_MS);
    }
  }

  async prune() {
    const adapter = this.app.vault.adapter;
    if (!(await adapter.exists(LOG))) return;
    const cutoff = Date.now() - KEEP_MS;
    const lines = (await adapter.read(LOG)).split('\n').filter((l) => {
      try { return JSON.parse(l).t >= cutoff; } catch { return false; }
    });
    await adapter.write(LOG, lines.length ? lines.join('\n') + '\n' : '');
  }
};
