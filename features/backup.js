// Sicherungen verworfener Entwürfe (localStorage). Wer „Ungespeicherte Änderungen verwerfen?“ bestätigt – oder
// glaubt, längst gespeichert zu haben –, verliert den Text nicht endgültig: Er bleibt hier bis zu 30 Tage liegen
// und lässt sich beim nächsten Öffnen wiederherstellen. Pro `scope` (z. B. Entwurfs-Schlüssel einer VL) nur die neueste.

const KEY = 'draft-backups';
const MAX = 30;
const MAX_AGE = 30 * 864e5;

function all() {
  try {
    const list = JSON.parse(localStorage.getItem(KEY));
    return Array.isArray(list) ? list.filter((b) => b && Date.now() - b.at < MAX_AGE) : [];
  } catch {
    return [];
  }
}

function write(list) {
  // Speicher voll: älteste Sicherungen weglassen, bis es passt
  for (let l = list.slice(0, MAX); ; l = l.slice(0, -1)) {
    try {
      if (l.length) localStorage.setItem(KEY, JSON.stringify(l)); else localStorage.removeItem(KEY);
      return;
    } catch {
      if (!l.length) return;
    }
  }
}

/** Legt `data` (muss `text` enthalten) als Sicherung für `scope` ab; ersetzt eine ältere Sicherung desselben scope. */
export function keepBackup(scope, data) {
  if (!data || !data.text || !data.text.trim()) return;
  write([{ scope, at: Date.now(), data }, ...all().filter((b) => b.scope !== scope)]);
}

/** Neueste Sicherung für `scope`: { scope, at, data } oder null. */
export function getBackup(scope) {
  return all().find((b) => b.scope === scope) || null;
}

export function dropBackup(scope) {
  write(all().filter((b) => b.scope !== scope));
}

/** „30.11. 14:32“ */
export function backupTime(at) {
  const d = new Date(at);
  return d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' }) + ' ' +
    d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
}

/**
 * Promise mit Zeitlimit: Hängt ein Dateizugriff (Android, Berechtigung, Speicher), wird das als Fehler gemeldet,
 * statt dass „Speichern“ für immer ausgegraut bleibt und es so aussieht, als wäre alles gespeichert.
 */
export function withTimeout(promise, ms, what = 'Dateizugriff') {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        const err = new Error(`${what} hängt (keine Antwort nach ${Math.round(ms / 1000)} s) – Vault-Zugriff prüfen`);
        err.name = 'TimeoutError';
        reject(err);
      }, ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Für eine Folge von Dateizugriffen beim Speichern: `step(() => core.update(…))` mit Zeitlimit. Hängt ein Zugriff oder
 * fehlt die Berechtigung, werden die übrigen gar nicht erst versucht (sonst dauert es bei 20 Fragen 20 × das Zeitlimit).
 */
export function createSteps(ms) {
  let stuck = null;
  return async (fn, what) => {
    if (stuck) {
      const err = new Error('nicht versucht: ' + stuck.message);
      err.name = stuck.name;
      throw err;
    }
    try {
      return await withTimeout(fn(), ms, what);
    } catch (err) {
      if (err.name === 'TimeoutError' || err.name === 'NotAllowedError') stuck = err;
      throw err;
    }
  };
}
