#!/bin/sh
# Wandelt PowerPoint-Dateien (.ppt/.pptx) mit Keynote in PDFs um, damit sie in der Folien-Ansicht erscheinen.
# Das PDF liegt neben dem Original (gleicher Name). Originale bleiben unverändert; vorhandene PDFs bleiben auch,
# außer das Original ist neuer. Aufruf: scripts/ppt-to-pdf.sh <Vault>/ILIAS
[ -d "$1" ] || { echo "Aufruf: $0 <Ordner>" >&2; exit 1; }
root=$(cd "$1" && pwd)

docs() { osascript -e 'tell application "Keynote" to count of documents' </dev/null 2>/dev/null || echo 0; }
[ "$(docs)" = 0 ] || { echo "Bitte erst alle Keynote-Dokumente schließen." >&2; exit 1; }

find "$root" -type f \( -iname '*.ppt' -o -iname '*.pptx' \) ! -name '~$*' ! -name '.*' | sort | while IFS= read -r src; do
  pdf="${src%.*}.pdf"
  [ -e "$pdf" ] && [ ! "$src" -nt "$pdf" ] && continue
  # über „open“ statt per AppleScript: nur so bekommt Keynote (Sandbox) Zugriff auf .ppt-Dateien
  open -g -a Keynote "$src" </dev/null
  i=0; while [ "$(docs)" = 0 ] && [ $i -lt 120 ]; do sleep 1; i=$((i + 1)); done
  if [ "$(docs)" = 1 ] && osascript - "$pdf" <<'A' >/dev/null
on run argv
  with timeout of 600 seconds
    tell application "Keynote"
      set d to front document
      try
        export d to (POSIX file (item 1 of argv)) as PDF
      on error m number n
        close d saving no
        error m number n
      end try
      close d saving no
    end tell
  end timeout
end run
A
  then echo "✓ ${pdf##*/}"
  else echo "✗ ${src##*/}" >&2; [ "$(docs)" = 0 ] || { echo "Abbruch: Keynote hat noch ein Dokument offen." >&2; exit 1; }
  fi
done
