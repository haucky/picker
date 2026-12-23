// Notiz (Frage) umbenennen wie in Obsidian: Datei bekommt den neuen Namen, Inhalt samt Frontmatter (Lernstand,
// Review-Status, study-order) bleibt, und [[Links]] in anderen Notizen ziehen mit.
import { escapeRe } from './dom.js';
import { titleProblem } from './studydoc.js';

const FORBIDDEN_RE = /[\\/:*"<>|?#^[\]]/; // Dateiname + was Obsidian-Links stört

/**
 * Ersetzt Links auf `oldTitle` durch `newTitle`: [[Alt]], [[Ordner/Alt]], [[Alt.md]], [[Alt#Abschnitt]], [[Alt|Alias]],
 * ![[…]] und Markdown-Links [Text](Alt%20Frage.md). Groß-/Kleinschreibung egal (wie Obsidian auf Mac/Windows).
 */
export function relink(text, oldTitle, newTitle) {
  const wiki = new RegExp(`(\\[\\[(?:[^\\]|#\\n]*/)?)${escapeRe(oldTitle)}((?:\\.md)?)(?=[\\]|#])`, 'gi');
  const enc = (t) => t.replace(/ /g, '%20');
  const md = new RegExp(`(\\]\\(<?(?:[^)\\n]*/)?)(${escapeRe(enc(oldTitle))}|${escapeRe(oldTitle)})(\\.md>?\\))`, 'gi');
  return text
    .replace(wiki, (_, pre, ext) => pre + newTitle + ext)
    .replace(md, (m, pre, old, post) => pre + (pre.includes('<') ? newTitle : enc(newTitle)) + post);
}

/**
 * Prüft den neuen Titel; gibt { title, path, oldTitle } oder { error } zurück. `question`: Notiz aus einem Stapel –
 * dann muss der Name auch als Frage-Zeile im Study-Editor taugen (sonst würde die VL sie aufteilen).
 */
export function checkTitle(core, path, value, { question = false } = {}) {
  const title = value.trim().replace(/\?+$/, '').trim();
  const oldTitle = path.split('/').at(-1).replace(/\.md$/i, '');
  if (!title) return { error: 'Die Frage ist leer.' };
  if (title === oldTitle) return { title, path, same: true };
  if (FORBIDDEN_RE.test(title)) return { error: 'Nicht erlaubt im Namen: \\ / : * " < > | ? # ^ [ ]' };
  if (title.startsWith('.')) return { error: 'Der Name darf nicht mit „.“ beginnen.' };
  const problem = question ? titleProblem(title) : title.length > 200 ? 'Name zu lang (max. 200 Zeichen)' : null;
  if (problem) return { error: problem + '.' };
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
  const next = dir + title + '.md';
  const lower = next.toLowerCase();
  const taken = core.list().some((n) => n.path.toLowerCase() === lower && n.path !== path);
  if (taken) return { error: `„${title}“ gibt es in diesem Ordner schon.` };
  return { title, path: next, oldTitle };
}

/** Notizen (außer der umbenannten), deren Links angepasst werden müssen. */
export function affectedNotes(core, path, oldTitle, newTitle) {
  return core.list().filter((n) => n.path !== path && relink(n.text, oldTitle, newTitle) !== n.text);
}

/**
 * Links auf `oldTitle` in allen anderen Notizen anpassen (nach dem Umbenennen). Offene Editoren erfahren es über
 * `note:renamed` und ziehen ihren Text nach. Gibt { relinked, failed: [Meldungen] } zurück.
 */
export async function relinkNotes(core, path, oldTitle, newTitle, { step = (fn) => fn() } = {}) {
  const failed = [];
  let relinked = 0;
  for (const n of affectedNotes(core, path, oldTitle, newTitle)) {
    try {
      await step(() => core.update(n.path, (t) => relink(t, oldTitle, newTitle)));
      relinked++;
      document.dispatchEvent(new CustomEvent('note:renamed', { detail: { path: n.path, oldTitle, newTitle } }));
    } catch (err) {
      failed.push(`${n.title}: ${err.message}`);
    }
  }
  return { relinked, failed };
}

/**
 * Benennt um: neue Datei mit dem aktuellen Inhalt, alte entfernen, dann Links anpassen. Nur Groß-/Kleinschreibung
 * geändert (dieselbe Datei auf Mac/Windows): erst entfernen, dann anlegen – schlägt das fehl, kommt die alte zurück.
 * Gibt { path, relinked, failed: [Meldungen] } zurück; wirft, wenn die Notiz selbst nicht umbenannt werden konnte.
 */
export async function renameNote(core, path, check, { step = (fn) => fn() } = {}) {
  const text = await step(() => core.read(path));
  if (check.path.toLowerCase() === path.toLowerCase()) {
    await step(() => core.remove(path));
    try {
      await step(() => core.create(check.path, text));
    } catch (err) {
      await core.create(path, text).catch(() => {});
      throw err;
    }
  } else {
    await step(() => core.create(check.path, text));
    await step(() => core.remove(path));
  }
  return { path: check.path, ...(await relinkNotes(core, check.path, check.oldTitle, check.title, { step })) };
}
