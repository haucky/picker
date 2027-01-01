# Vault Picker

Minimale PWA, um auf dem Android-Handy einen lokalen Obsidian-Vault schnell zu durchsuchen (Dateiname **und** Inhalt), Notizen zu bearbeiten, TILs mit `#diary/…`-Tags einzusortieren und Notizen per Spaced Repetition zu wiederholen. Reines HTML/CSS/JS, kein Build-Schritt. Die Dateien bleiben auf dem Gerät – nichts wird hochgeladen.

**App:** https://oma.app/

## Installation auf dem Handy

1. Die URL oben in **Chrome** auf Android öffnen.
2. Menü **⋮** → **Zum Startbildschirm hinzufügen** (bzw. **App installieren**) → **Installieren**.
3. Die App vom Startbildschirm starten. Sie läuft danach im eigenen Fenster und startet auch offline.

## Benutzung

- **Vault öffnen** tippen und im Ordner-Dialog **nur den Vault-Ordner** auswählen (den Ordner, der `.obsidian/` enthält) – nicht „Interner Speicher“, „Documents“ o. Ä. Die App bekommt Lese- *und Schreib*zugriff auf genau diesen Ordner samt Unterordnern; gib ihr nicht mehr als nötig.
Unten (am Computer auch mit **Tab** / **Shift+Tab**, außerhalb von Text- und Eingabefeldern) wechselst du zwischen den Modulen **Home** (mit der Suche), **Study**, **Review**, **Diary** (darin **Schreiben**, **Einträge**, **Taggen** und **Streams**) und **Settings**. Beim Öffnen der App startet sie immer auf **Home**.

**Anleitung:** Das **?** links neben der Suche auf Home öffnet eine Übersicht aller Funktionen und der Syntax (`help.html`, mit Inhaltsverzeichnis und Suche; schließen mit ×, Esc oder Zurück).

### Suche (auf Home)

- Das Suchfeld steht oben auf **Home**; solange etwas drinsteht, zeigt Home nur die Treffer (Escape oder ✕ leert es). Ganz unten auf Home stehen der Stand des Abgleichs, ggf. „Zugriff erlauben“ und **Vault wechseln**.
- Getippter Text wird mit Dateinamen und Inhalt aller Notizen abgeglichen (Teilstring, ohne Groß-/Kleinschreibung; mehrere Wörter müssen alle vorkommen). Treffer im Namen stehen oben, darunter ein Textausschnitt mit markierter Fundstelle. Enter öffnet den ersten Treffer.
- Treffer antippen: **Fragen** (Karten aus einem Stapel oder Notizen mit `#date/…`, z. B. Diary) öffnen sich im **Fragen-Editor** wie in Study – `!!!`-Todos, Status-Punkt (nur bei Stapel-Karten), Menü, Umbenennen durch Umschreiben, Badge für Tags/VL, neue Fragen darunter (siehe „Gemeinsam bearbeiten“). Oben rechts **⋯**: **↗ In VL öffnen** (ganze VL in Study, an dieser Frage), **✎ Als Datei bearbeiten** (roher Editor mit Frontmatter), **🔗 Link kopieren**. Zurück führt Schritt für Schritt zurück: VL bzw. Datei → Frage → Suchergebnisse. Alles andere (Review.md, Notizen ohne Stapel/Datum, Inhalt mit Frage-Zeilen) öffnet sich im normalen Editor → **Speichern** schreibt die Datei direkt zurück. Läuft gerade eine Auswahl, markiert Antippen nur. Die Android-Zurück-Geste führt zurück zu Home (mit Warnung bei ungespeicherten Änderungen).
- Der Ausschnitt unter einem Treffer kommt aus dem Inhalt (ohne Frontmatter und Tag-Zeile): um die Fundstelle, sonst der Anfang der Antwort.
- `.obsidian/`, `.trash/` und `.git/` werden ignoriert.
- **Karte im Review aufteilen:** ✎ neben der Frage öffnet sie im Fragen-Editor. Eine neue Zeile mit „?“ am Ende wird eine neue Karte mit denselben Tags, demselben Status und einer Kopie des Lernstands (ohne Verlauf). Die alte Karte behält Datei, Verlauf, Antworten und Chat. Nach dem Speichern geht es an derselben Karte weiter, die neuen kommen ans Ende der Sitzung.
- **Fragen an Claude zu einer Karte** (`features/cardchat.js`, `features/cardask.js`): `- ?? Frage` in einem Antwort-Block (unter `::TT.MM.JJJJ::`), im Review über **?? Frage an Claude stellen**. Der Watcher (`/vl-watch`, `scripts/vl-ki.mjs`) findet sie ohne Anfrage, sobald die Notiz eine Minute ruht, schreibt die Antwort mit `→` darunter und legt `anfrage-/antwort-karte_<id>.json` in `Picker/KI/`. Home zeigt ungelesene Antworten als Mitteilung, **x Dateien ändern** öffnet die Karten samt Vorschlägen in „Gemeinsam bearbeiten“. Ungelesenes und offene Änderungen verhindern „abgehakt“. PDFs aus dem Netz liegen in `Quellen/`. `??` im Mitschrieb selbst gehört weiter zur Anfrage für die ganze VL.
- **Mehrere Fragen gemeinsam bearbeiten** (z. B. ähnliche Fragen aus verschiedenen VLs): Treffer **lang drücken** (Handy) bzw. **Rechtsklick** (Computer) startet die Auswahl, danach wählt Antippen weitere aus (die Auswahl bleibt auch bei einer neuen Suche). Unten: **✎ Gemeinsam bearbeiten**. Es öffnet sich der Fragen-Editor wie in Study – mit Review-Status-Punkt, Menü (Link kopieren, im Nebenfenster öffnen, KI-Prompts), Links (Strg/Cmd+K, Suchen mit ⌥ Space), Format-Leiste. Jede Frage bleibt ihre eigene Datei: Ordner, Tag-Zeile, Frontmatter (Lernstand) und Antworten bleiben, auch wenn sie nicht angezeigt werden. Am Rand hat jede Frage eine Farbe und hinter der Frage steht **Nummer · Stapel · Datum** (bzw. das erste Tag). Die Zuordnung Frage ↔ Datei hängt an der Frage-Zeile und wandert beim Tippen mit: **Frage umschreiben = Datei umbenennen** ([[Links]] ziehen mit), **Frage samt Zeile löschen = Papierkorb** (beim Speichern mit Rückfrage; die Kopfzeile zeigt „1 wird gelöscht“). Eine **neue Frage-Zeile** wird eine neue Frage mit Ordner und Tag-Zeile der Frage darüber (ganz oben: der darunter), Status offen, in der VL direkt dahinter (`study-order`); ihr Rand hat dieselbe Farbe, das Badge zeigt „neu“. Tippt man direkt am Anfang einer vorhandenen Frage und drückt Enter, bleibt die Datei bei dem Teil, der ihrem Titel ähnelt – die Nummer zeigt es. **Badge antippen** (oder Menü → Tags / VL ändern) zeigt die ganze Tag-Zeile zum Bearbeiten, mit Vorschau „→ Stapel · Datum“ – so lässt sich eine Frage in eine andere VL verschieben; geänderte Tags zeigt das Badge mit ✎ (Zurücksetzen möglich). Tags hinter einer Frage werden ergänzt. Die Reihenfolge der vorhandenen Fragen ändert sich nicht. Entwürfe bleiben erhalten wie im VL-Editor.
- Dauern Start oder Abgleich länger als einen Moment, zeigt in jedem Tab eine dünne Linie ganz oben mit kleinem Label, was gerade passiert („Lade Notizen 1200 / 4600“, „Öffne Vault …“, „Suche Dateien … 830“, „Prüfe Änderungen 12 / 80“); ist der Umfang noch unbekannt, zählen Sekunden mit. Wie lange die Schritte gedauert haben und warum vollständig abgeglichen wurde, steht unter Settings → Abgleich – man kann währenddessen schon im Review oder in Study arbeiten.

### Diary → Schreiben

Neue Diary-Einträge im selben Editor wie eine VL (Study), auch mehrere auf einmal:

```
Wie war der Tag?
- gut

Was habe ich gelernt? #review/monthly
- SQL

14.10.2026

Wie war die Vorlesung?
- lang
```

- Jede Frage wird beim **Speichern** eine eigene Notiz im obersten Ordner mit `#life/diary #date/…` von heute. Eine Zeile `TT.MM.JJJJ` (allein, nicht eingerückt) gilt für alle Fragen darunter: Sie bekommen dieses Datum. Text zwischen Datumszeile und nächster Frage ist ein Fehler. Weitere Tags hinter die Frage.
- **Wiederholen:** Chips „nein · täglich · wöchentlich · monatlich · alle 2/3 Monate · jährlich“ (gemerkt) setzen ein festes Intervall für alle neuen Einträge; eine Frage mit eigenem `#review/…` dahinter behält ihres. Einträge mit Intervall bekommen gleich `#reviewed/` mit ihrem Datum (sonst wären sie sofort fällig).
- **Frage gibt es schon:** wie im VL-Editor („!“ hinter der Frage, vorhandener Eintrag im Nebenfenster, Link einfügen; [[Links]] öffnen ebenfalls das Nebenfenster). Statt Zusammenführen gibt es **↪ Als Antwort anhängen:** beim Speichern wird dein Text als `::TT.MM.JJJJ::`-Antwort (Datum des Eintrags) an den vorhandenen Eintrag gehängt, und in dessen Frontmatter steht `asked-again: [JJJJ-MM-TT, …]` – so ist festgehalten, dass du dir die Frage von dir aus noch einmal gestellt hast (anders als eine Antwort über „Heute sehe ich das so …“). Ausgewertet wird das noch nicht.
- Sonst wird hier nur angelegt (kein Review-Status, nichts wird geändert oder gelöscht). Danach ist der Editor leer; was nicht angelegt werden konnte (z. B. Name gibt es schon), bleibt stehen. Der Text bleibt als Entwurf erhalten, auch wenn die App geschlossen wird.

### Diary → Einträge

Die letzten 100 Diary-Einträge (`#life/diary` mit `#date/…`) als ein Dokument im selben Editor wie eine VL: lesen, ändern, ergänzen, löschen und alles auf einmal **Speichern**. Neueste Tage oben, vor jedem Tag eine Datumszeile `TT.MM.JJJJ` (wie in Schreiben) – eine Frage unter ein anderes Datum geschoben bekommt beim Speichern dieses `#date/…`. Weitere Tags stehen hinter der Frage (z. B. `#diary/mental`). Kein Review-Status, keine `study-order`; Frontmatter (z. B. `asked-again`) bleibt.

- **Löschen:** Fehlt eine Frage im Dokument, kommt sie nach Rückfrage (mit Liste) in den Papierkorb.
- **Neue Fragen** bekommen `#life/diary` und das Datum der Datumszeile darüber (ohne: heute), im obersten Ordner; „gibt es schon“ und ähnliche Fragen werden wie in Schreiben geprüft.
- **Verwandte Fragen:** gespeicherte Einträge zeigen **↔ N** (siehe „Ähnliche Fragen“).
- **Nicht im Editor** (darunter aufgeführt, antippen öffnet sie einzeln): Einträge, deren Inhalt eine Zeile hat, die als Frage oder Datum gelten würde – eine Zeile ohne `- ` davor, die mit „?“ endet, oder nur `TT.MM.JJJJ` (Listenpunkte wie `- Warum eigentlich?` sind kein Problem) –, sonst würden sie beim Speichern aufgeteilt; und Einträge mit gleichem Namen wie ein anderer.
- **Umbenennen** einer Frage im Text = neuer Eintrag, der alte kommt in den Papierkorb (Inhalt samt Antworten bleibt, Frontmatter nicht).
- Ungespeicherte Änderungen bleiben als Entwurf erhalten; **Neu laden** verwirft sie. Ohne Änderungen wird beim Öffnen neu aus dem Vault geladen.

### Diary → Taggen

- Zeigt TILs mit dem Filter-Tag (voreingestellt `#life/diary`, inkl. Untertags), neueste zuerst nach `#date/JJJJ/MM/TT` (ohne Datums-Tag: Änderungsdatum der Datei).
- „nur ohne #diary/…“ (standardmäßig an) blendet TILs aus, die schon einen `#diary/…`-Tag haben.
- Rechts neben jedem TIL stehen die Tags dieser Sitzung und die 5 häufigsten `#diary/…`-Tags. Antippen weist zu bzw. nimmt die Zuweisung zurück. „+ neu“ öffnet ein Eingabefeld mit Vorschlägen (nur `#diary/…`), das Präfix `diary/` wird automatisch ergänzt.
- TIL links antippen klappt den ganzen Inhalt auf.
- Geschrieben wird erst über **Prüfen & bestätigen**: Die Tags werden an die Tag-Zeile in Zeile 1 (bzw. der ersten Zeile nach einer Frontmatter) angehängt (gibt es keine, wird dort eine neue Zeile eingefügt). Es wird nur hinzugefügt, nie entfernt. Wurde eine Datei inzwischen geändert, werden die Tags auf den aktuellen Stand gesetzt und die Datei wird gemeldet.
- Offene Zuweisungen bleiben gespeichert, auch wenn die App geschlossen wird.

### Diary → Streams

Ein Stream zeigt einen Tag über die Zeit, z. B. `#diary/mental` (Untertags zählen mit). Die Streams stehen in `Streams.md` im obersten Ordner des Vaults, aufgebaut wie `Review.md`, mit optionalen Kapiteln:

```markdown
## Mental
- tag: #diary/mental
- kapitel: 2026-01-12 bis 2026-02-20 Prüfungsphase
- kapitel: 2026-10-06 bis heute Wintersemester
```

- **Übersicht:** alle Streams mit Anzahl, letztem Eintrag und einer Kurve „Einträge pro Woche“ (12 Monate). **+ Neuer Stream** schlägt die 10 häufigsten `#diary/…`-Tags vor und trägt den Stream in `Streams.md` ein (die Datei wird bei Bedarf angelegt).
- **Zeitleiste:** oben ein Streifen mit einem Kästchen pro Woche (26 Wochen; antippen springt hin), darunter die Einträge nach Monaten (ältere werden beim Scrollen nachgeladen). Titel antippen klappt den Eintrag auf, **Bearbeiten** öffnet ihn im Editor. Kapitel erscheinen als violettes Band; **+ Kapitel** → ersten und letzten Eintrag antippen (oder „bis heute“) → Name.
- **Heute sehe ich das so …** (✍️ an jedem Eintrag): hängt wie im Review `::TT.MM.JJJJ::` + Antwort an die Notiz. Unter dem Eintrag steht die neueste Antwort, aufgeklappt alle.
- **Damals:** Einträge von vor 1 Monat, 3 Monaten und 1 Jahr (±7 Tage), ein zufälliger Eintrag mit „Was würdest du heute dazu sagen?“ und **Damals ↔ Heute**: Zu einem Stichwort (Vorschläge = Wörter, die früh und spät im Stream oft vorkommen, oder selbst eintippen) steht der früheste Eintrag neben einem späteren; ‹ › blättert durch alle dazwischen.
- **Muster:** auffällige Wörter pro Kapitel bzw. Quartal – Wörter, die dort deutlich häufiger vorkommen als im Rest des Stream. Füllwörter (die 400 häufigsten Wörter der deutschen und englischen Wortliste), Wörter unter 4 Buchstaben, Tags und Links zählen nicht. Ein Wort antippen zeigt es als Faden unter Damals.

### Study

Vorlesungen nacharbeiten. Die Stapel sind dieselben wie im Review (aus `Review.md`), eine **VL** sind alle Notizen eines Stapels mit demselben `#date/JJJJ/MM/TT` (Notizen ohne Datums-Tag stehen unter „Ohne Datum“).

- **Übersicht:** Stapel mit Zahl der offenen Todos, VLs und Fragen, dazu ein schmaler Balken mit dem Review-Status der Fragen (rot überarbeiten, grün bereit, gelb offen, grau nicht abfragen) und „N rot“ / „N offen“ – so sieht man, was noch nachzuarbeiten ist. Dasselbe pro VL in der Liste des Stapels. Gibt es keine offenen und keine roten Fragen mehr, wird der Eintrag dezent hervorgehoben (leicht grüner Hintergrund, ein kleiner ✦ hüpft herum).
- **Fächer mit Klausur** (`- exam:`) stehen oben, die nächste zuerst, mit dem Hinweis „🎓 26.01.2027 · in 28 Tagen“. Nach der Klausur rutscht das Fach zurück an seinen Platz aus `Review.md`.
- **✦ N Vorschläge** (lila) an Fach und VL: so viele Vorschläge von Claude sind noch nicht entschieden (am Computer zeigt der Tooltip, welche). Gezählt wird wie im Editor: Was du selbst erledigt oder ausgeblendet hast, fällt weg. „Claude zu dieser VL“ zählt als ein Vorschlag, bis du es mit × löschst. Belege und Tippfehler zählen nicht, auch nicht für „abgehakt“: Die lassen sich ohne Prüfen auf einmal annehmen. Läuft noch eine Anfrage, steht dort „✦ angefragt“ bzw. „✦ arbeitet …“.
- **Goldenes ✦, das über den ganzen Eintrag flirrt** = abgehakt: In der VL sind keine Fragen offen oder rot, es gibt keine Todos und keine offenen Vorschläge oder Anfragen – ab jetzt nur noch Karten reviewen. VLs, die Claude nie geprüft hat, zählen auch. Bei Fächern mit Klausur steht oben in der VL-Liste der Fortschritt („5 von 13 VLs abgehakt“); sind alle fertig, wird das ganze Fach golden.
- **Schwarm:** Sind alle VLs eines Fachs abgehakt oder ausgeschaltet, brechen die goldenen ✦ in seiner VL-Liste aus und schwirren über den ganzen Bildschirm; treffen sich zwei, verschmelzen sie kurz und leuchten in einer zufälligen Farbe auf. Mit „Bewegung reduzieren“ (System) bleiben sie still.
- **Rechtsklick auf eine VL** (Handy: lang drücken) → **VL ausschalten** nimmt sie ganz heraus (z. B. nicht klausurrelevant): Alle ihre Fragen werden grau („nicht abfragen“), die VL ist grau hinterlegt, und ihre Todos und Vorschläge zählen für das Fach nicht mehr mit. Sind schon Fragen aktiv (bereit), bietet das Menü beides an: dass sie auch deaktiviert werden oder im Review bleiben („aus · 3 aktiv“). **VL wieder einschalten** im selben Menü macht es rückgängig; jede Frage bekommt ihren Status von vorher zurück (gemerkt in der Frontmatter als `review-state-vorher`), der Lernstand bleibt. Sind alle Fragen nur von Hand grau, bleibt die VL an, und ihre Vorschläge zählen weiter.
- **Stapel antippen:** „+ Neue VL heute“ (bzw. „Heutige VL öffnen“), darunter alle offenen Todos des Stapels (antippen springt im Editor zur Stelle) und die VLs, neueste zuerst.
- **VL an einem anderen Tag anlegen** (nachtragen oder vorbereiten): der kleine Link **„VL an anderem Tag anlegen …“** darunter zeigt ein Datumsfeld, auch für die Zukunft. Vorgeschlagen wird der nächste freie Termin im üblichen Abstand nach der letzten VL (ohne erkennbaren Abstand: gestern). Gibt es am gewählten Tag schon eine VL, heißt der Knopf **Öffnen**. Neue Fragen bekommen beim Speichern dieses Datum. In der Liste trennt ein blauer Balken („heute“) künftige VLs von den bisherigen. Künftige VLs bekommen gleich die Platzhalter-Frage „Was sind die Inhalte der VL … (Datum)?“, damit sie in der Liste stehen. Unter **Termin ohne Mitschrieb** legt **+ Mitschrieb anlegen** am Ordner die VL direkt an, mit Datum und Titel aus dem Ordnernamen. Sind für den Tag schon Dateien im Folien-Ordner, nennt sie ein kleiner Hinweis über dem leeren Editor; antippen öffnet sie daneben.
- **VL-Titel (optional):** z. B. „Chapter 1 + 2“ oder „Besprechung Hausarbeit“. Neben „+ Neue VL heute“ steht ein Feld „Titel (optional)“ – leer lassen und einfach anlegen geht wie bisher. Im VL-Editor steht ohne Titel dezent „+ Titel“ hinter dem Datum, mit Titel eine eigene Zeile darunter; antippen ändert ihn (Enter speichert sofort, leer = entfernen). In der VL-Liste steht er hinter dem Datum, im PDF unter dem Stapel-Namen. Gespeichert wird er in `Review.md` unter dem Stapel als `- vl: JJJJ-MM-TT Titel` (eine Zeile pro VL, nach Datum sortiert; dort auch von Hand änderbar). Ziehen Fragen per Datumszeile auf ein anderes Datum, bleibt der Titel beim alten Datum.
- **VL antippen:** Alle Fragen der VL als ein Text:

  ```
  Was ist ein Equi-Join?
  - Join mit Gleichheitsbedingung

  Wozu Normalisierung? #not-for-exam
  - Anomalien vermeiden
  !!! Folie 23 nochmal anschauen
  ```

  **Eine Frage** ist jede Zeile, die nicht eingerückt ist, mit `?` endet und kein Markdown-Element ist (beginnt nicht mit `-`, `*`, `+`, `1.`, `>`, `#`, `|`, `` ` ``, `!`, `<`, `~` oder `::`); Zeilen in Codeblöcken zählen nie. Alles bis zur nächsten Frage ist ihr Inhalt. Fragen werden lila hinterlegt, Todos orange, Fehler rot – so sieht man beim Tippen sofort, was als Frage gilt.

  **Todos:** `!!! Text bis Zeilenende` (am Zeilenanfang, nach einem Listenzeichen oder nach einem Leerzeichen; „Wichtig!!!“ zählt nicht). Erledigt = Zeile löschen. Die Zahl der Ausrufezeichen ist die Priorität: `!!!` normal (orange), `!!!!` wichtig (magenta), `!!!!!` unbedingt schnell (rot, fett). In den Todo-Listen stehen die wichtigsten oben; alle ab „wichtig“ erscheinen zusätzlich auf **Home**.

  **Datumszeile:** Eine Zeile `TT.MM.JJJJ` (allein, nicht eingerückt, violett) beendet die Frage davor; alle Fragen darunter bekommen beim Speichern dieses `#date/…` und gehören danach zu der VL dieses Tages (der Editor lädt die VL danach neu und meldet, wie viele Fragen weggezogen sind). So lassen sich z. B. Fragen nachtragen oder falsch einsortierte verschieben.

  **Frage gibt es schon:** Sobald du die Zeile einer Frage verlässt, wird geprüft, ob es im Vault schon eine Notiz mit diesem Namen gibt (Groß-/Kleinschreibung egal; die Fragen dieser VL selbst zählen nicht). Dann ist die Frage orange unterkringelt und dahinter steht ein **!**. Antippen öffnet die vorhandene Frage im **Nebenfenster** (kein Overlay, der Editor bleibt bedienbar; am Computer rechts am Rand, auf dem Handy unten): oben Primary Tag (erster Tag der Notiz) und Datum, darunter Frage, Tag-Zeile (z. B. `#uni/dbs #date/2026/10/14`, daran sieht man die VL) und Inhalt – alles direkt bearbeitbar, mit Tag-Vorschlägen. **Speichern** speichert sofort nur diese Notiz (umbenennen nimmt Lernstand und Tags mit), **In den Papierkorb** löscht sie. Ist der Name danach frei, verschwindet das „!“. Die Optionen stehen am Computer als Menü neben dem „!“, auf dem Handy als Knöpfe oben im Fenster:
  - **↪ Zusammenführen:** beim Speichern wird dein Inhalt an die vorhandene Frage angehängt (vor ihren eigenen Antworten, ihre Tags bekommen deine zusätzlichen Tags); sie bleibt in ihrer VL und behält ihren Lernstand. Die Frage verschwindet dann aus dieser VL.
  - **⇢ Zusammenführen und hierher holen:** genauso, und die vorhandene Frage zieht in diese VL um (Datum und Stapel-Tag dieser VL).
  - **🔗 Link einfügen:** setzt `[[Vorhandene Frage]]` als eigene Zeile ans Ende deiner Frage. Der Namenskonflikt bleibt – deine Frage anders formulieren (einfach im Editor) oder zusammenführen.

  Zusammenführen wird erst mit **Speichern** ausgeführt; bis dahin zeigt das Badge die Entscheidung (grünes ↪ bzw. ⇢), sie lässt sich ändern oder aufheben. Fragen mit „!“ ohne Entscheidung verhindern das Speichern. **[[Links]]** im VL-Editor (und im Nebenfenster) öffnen die verlinkte Notiz ebenfalls im Nebenfenster.

  **Tags hinter der Frage:** Die Grund-Tags der VL (Stapel-Tag bzw. dessen Untertag und `#date/…`) werden nicht angezeigt. Alle anderen Tags aus der Tag-Zeile einer Notiz stehen hinter ihrer Frage und lassen sich dort ändern, hinzufügen oder löschen (z. B. `#not-for-exam`).

  Farben (Solarized): Fragen blau, Tags cyan, Todos orange, Antwort-Daten magenta, Code cyan, Fehler rot unterkringelt.

**Fach schnell finden (Computer):** In der Fächer-Liste von Study einfach lostippen – die Liste zeigt nur noch Fächer, deren Name oder Tag den Text enthält (Reihenfolge bleibt), darüber „🔎 soz · 1 von 7“. der erste Treffer ist grün markiert, **↑/↓** verschieben die Markierung, **Enter** öffnet den markierten, **Backspace** korrigiert, **Esc** oder × hebt den Filter auf. In einem Fach filtert Tippen genauso die VLs (Datum, Wochentag, Titel); die offenen Todos sind dabei ausgeblendet. **→** öffnet den markierten Eintrag (ohne Markierung setzt es sie auf den ersten), **←** geht eine Ebene hoch (VLs → Fächer; im Editor und in Textfeldern bewegen die Pfeile wie gewohnt den Cursor). Auch **ohne Filter** wählen **↑/↓** einen Eintrag (die grüne Markierung erscheint mit dem ersten Pfeil, Esc blendet sie aus), Enter öffnet ihn. **Enter ohne Filter und ohne Pfeil** in einem Fach öffnet die VL von heute bzw. legt sie an. **Blättern im VL:** Solange der Editor keinen Fokus hat (z. B. direkt nach dem Öffnen), springt **Tab** zur nächsten, **Shift+Tab** zur vorherigen Frage (im Kreis: nach der letzten kommt wieder die erste) – ohne Cursor: die Frage wird in die Mitte gescrollt und ihre Schrift leuchtet kurz auf. Nach einem Klick in den Text rückt Tab wie gewohnt ein. Nach dem ersten Tab erscheint oben **◐ Review**: der **Review-Modus** zum groben Wiederholen der VL – alles ist verschwommen und grau, **Tab** deckt Schritt für Schritt auf (Frage 1, Antwort 1, Frage 2 …), **Shift+Tab** nimmt den letzten Schritt zurück. Beenden: Knopf nochmal, **Esc** (das nächste Esc führt dann wie gewohnt zur Übersicht) oder in den Text klicken. **Esc im VL-Editor** speichert und führt zur Fächer-Übersicht, das Fach ist dort markiert (ohne Änderungen geht es direkt; schlägt das Speichern fehl, bleibt man im Editor). Hat Esc gerade etwas anderes geschlossen (Tag-Vorschläge, Link-Feld, Menü, KI-Dialog), bleibt man im Editor. Ablauf ohne Maus: Esc → Fach tippen → Enter → Enter (VL von heute).

**Review-Status:** Jede Frage ist *offen* (unbearbeitet, Standard), *bereit* (wird im Review abgefragt) oder *nicht abfragen* (z. B. „Welche Modalitäten hat die Klausur?“). Den Punkt vor der Frage antippen schaltet weiter: offen (leerer Kreis) → bereit (grün, Zeile leicht grün) → nicht abfragen (grau, Zeile leicht grau) → offen. Neben dem Titel steht, wie viele Fragen der VL noch offen sind. Gespeichert wird der Status mit **Speichern** (bis dahin im Entwurf) in der Frontmatter der Notiz: `review-state: ready` bzw. `review-state: skip`, bei offen gibt es kein Feld. Notizen ohne Feld, die schon einen SR-Stand haben (also schon wiederholt wurden), gelten als bereit; wird so eine Notiz auf offen gestellt, steht dort `review-state: open`.

**Rot (überarbeiten):** für Karten, die schlecht sind, wenn gerade keine Zeit ist. Setzen im Review mit **🔴 Überarbeiten** oder im Menü am Punkt (**🔴 Muss überarbeitet werden**). Die Zeile ist rot, die Karte kommt in keinem Review vor (auch nicht mit festem Intervall), der Lernstand bleibt. Den roten Punkt antippen macht sie wieder *bereit*. In der Datei: `review-state: attention`.

**Menü an der Frage:** Den Punkt vor einer Frage lang drücken (am Computer: Rechtsklick) öffnet ein Menü:
- **KI-Aktionen:** die obersten 3 Abkürzungen aus `Prompts.md` direkt als Knöpfe, darüber ein Feld für einen eigenen Prompt oder eine andere Abkürzung (auch auf dem Handy). Geschickt wird die ganze Frage samt Inhalt und eigenen Antworten (ohne Todos und Tags); **Einfügen** setzt die Antwort ans Ende dieser Frage.
- **◇ Als Diagramm erklären:** öffnet einen Dialog mit einem optionalen Feld für Wünsche ans Diagramm (z. B. „als Ablauf“, „nur die Ursachen“, „Zeitstrahl“) und **Erzeugen** (Enter genügt, auch mit leerem Feld). Das Sprachmodell (Stufe „Gut“) schlägt drei verschiedene [Mermaid](https://mermaid.js.org)-Diagramme vor – möglichst unterschiedliche Typen (Ablauf, Mindmap, Sequenz, Zustände, Zeitstrahl …), die einen Kernzusammenhang der Frage zeigen, ohne alles abdecken zu müssen (höchstens etwa 12 Knoten, kurze Beschriftungen, ohne eigene Farben, eher breit als hoch – z. B. `flowchart LR` statt `TD` –, damit es sich in den Lesefluss einfügt). Jeder Vorschlag erscheint gerendert, sobald er fertig ist; lässt er sich nicht rendern, wird er einmal mit der Fehlermeldung zur Korrektur zurückgegeben (Stufe „Schnell“), sonst steht der Fehler auf der Karte. Antippen eines Vorschlags (oder **Einfügen**) setzt ihn als ```` ```mermaid ````-Block ans Ende der Frage; **Neu erzeugen** fragt mit geänderten Wünschen nochmal. Geschickt wird die Frage samt Inhalt ohne Todos und ohne schon vorhandene Diagramme.
- **Umbenennen:** ändert die Frage, ohne dass der Lernstand verloren geht – beim Speichern zieht die Notiz mit Frontmatter (SR-Stand, Status) und Tags unter den neuen Namen um ([[Links]] in anderen Notizen ziehen mit, wie beim Umbenennen im Review, in „Gemeinsam bearbeiten“ und im Nebenfenster).

Fragen mit Status *bereit* sind gegen versehentliches Ändern gesperrt (der Text bis zum „?“); Inhalt und Tags dahinter bleiben frei. Ändern geht über **Umbenennen** – oder den Status vorher auf offen stellen.

- **Speichern** gleicht über den Dateinamen ab (Dateiname = Frage ohne `?`):
  - gleiche Frage → nur der Inhalt wird ersetzt; Frontmatter (SR-Stand) und Tag-Zeile bleiben,
  - neue Frage → neue Notiz im Ordner der anderen TILs der VL (bei neuer VL: Ordner der neuesten Notiz im Stapel) mit den Grund-Tags der VL plus den Tags hinter der Frage,
  - fehlende Frage → Datei wandert nach Rückfrage in den Papierkorb `.trash/` (wie in Obsidian).

  Eine direkt im Text umformulierte Frage ist also eine neue Notiz (der SR-Stand der alten geht verloren) – zum Umformulieren mit Lernstand **Umbenennen** im Menü an der Frage nehmen. Die Reihenfolge im Text wird als `study-order` in der Frontmatter gespeichert. Wurden Dateien seit dem Öffnen außerhalb geändert (z. B. per Obsidian Sync), fragt die App vor dem Überschreiben. Ungespeicherter Text bleibt als Entwurf im Browser erhalten und wird beim nächsten Öffnen der VL wiederhergestellt. Auch wer beim Verlassen „Ungespeicherte Änderungen verwerfen?“ bestätigt, verliert nichts endgültig: Der Stand bleibt 30 Tage als Sicherung im Browser, und beim nächsten Öffnen der VL steht oben **Verworfener Entwurf vom … → Wiederherstellen**. Während gespeichert wird, zeigt der Knopf „Speichert …“; hängt ein Dateizugriff länger als 30 s, meldet die App einen Fehler (die übrigen Dateien werden dann gar nicht erst versucht), statt still ausgegraut zu bleiben. Ob der Vault-Zugriff noch besteht, prüft die App alle 30 s und beim Zurückkehren in den Tab; fehlt er (Chrome entzieht ihn z. B. nach längerer Zeit im Hintergrund), steht oben eine Leiste **Zugriff erlauben**. Speichern fragt zuerst einmal nach dem Zugriff (eine unbeantwortete Anfrage gilt nach 60 s als abgelehnt).
- Nicht erlaubt (Speichern wird verhindert): Text vor der ersten Frage, doppelte Fragen, Zeichen, die in Dateinamen verboten sind (`\ / : * " < > |` und `?` mitten in der Frage), Fragen, deren Datei es woanders im Vault schon gibt.
- **✦ KI für die ganze VL** (im VL-Editor oben, neben PDF) öffnet ein Menü mit Funktionen, die alle Fragen der VL nutzen:
  - **◇ Zeitstrahl der VL:** Das Sprachmodell (Stufe „Gut“) liest alle Fragen mit Antworten (ohne Todos und vorhandene Diagramme) und macht daraus einen Mermaid-Zeitstrahl (`timeline`) – nur mit Jahreszahlen, Personen und Ereignissen, die in deinen Antworten stehen, nichts aus eigenem Wissen. Stehen keine Zeitangaben drin, sagt es das. Wie beim Diagramm zu einer Frage: optionales Wunschfeld (z. B. „nur Personen“, „nach Epochen“), **Erzeugen**, dann zwei gerenderte Vorschläge – **grob** (Epochen/Abschnitte) und **fein** (einzelne Ereignisse) – zum Antippen. Übernommen wird er als eigene Frage **ganz oben** in der VL: „Was ist der Zeitstrahl von …?“, wobei „…“ knapp den Inhalt der VL beschreibt (z. B. „der Entstehung der Sozialen Arbeit in Deutschland 1850–1933“) – so ist der Titel eindeutig. Status: *nicht abfragen* (grau); wer den Zeitstrahl im Review sehen will, stellt sie auf *bereit*. Gibt es die Zeitstrahl-Frage schon (Titel beginnt mit „Was ist der Zeitstrahl“), ersetzt ein neuer Zeitstrahl nur ihr Diagramm – Titel, Status, Stelle und alles andere darin bleiben. Gespeichert wird wie immer mit **Speichern**.
- **PDF** (im VL-Editor oben) exportiert die VL so, wie sie gerade im Editor steht, als schlichtes Dokument im LaTeX-Stil (Schrift Latin Modern, A4) – z. B. um sie anderen Studis zu geben. Es öffnet sich der Druckdialog, dort **Als PDF speichern** wählen. Oben stehen Stapel-Name, dein Name (aus **Settings**) und das Datum der VL, darunter jede Frage nummeriert mit ihrem Inhalt und Bildern (`small` = drei nebeneinander, `normal` ≈ ¾ Seitenbreite, `big` = volle Breite). Eigene Antworten stehen mit drin („Antwort vom …“). Todos (`!!!`) und die Tags hinter den Fragen lässt der Export weg.

**Mitschrieb prüfen und Belege suchen mit Claude Code (anfragen am Computer, durchgehen auch am Handy):** Einmal in Claude Code in diesem Ordner `/vl-watch` starten, danach läuft alles in der PWA: in einer VL **✦**, Aufgaben anhaken (auch mehrere, dann liest Claude die Dateien nur einmal) und **Anfragen**. Im Feld darunter lässt sich ein freier Zusatz mitgeben („war nicht da, gern mehr Fragen“); ↺ zeigt die letzten 5 aus allen VLs. **Belege suchen** setzt hinter jeden Stichpunkt einen kurzen Link auf die Folie, z. B. `(p.20)`; steht das Folgende auf derselben Folie, nur einmal. Die Belege erscheinen als Vorschau, lassen sich antippen, einzeln verwerfen (×) und gesammelt einfügen. Bei **Mitschrieb prüfen** vergleicht Claude den Mitschrieb mit den PDFs dieser VL und schlägt Korrekturen (fachliche Fehler, und Fragen, die kaputt oder unverständlich formuliert sind; der Lernstand bleibt), Ergänzungen (was auf den Folien steht und in der Antwort fehlt; zentrale Punkte sind als wichtig markiert), Tippfehler (auch alle auf einmal korrigierbar) und höchstens 8 neue Fragen vor, jeweils mit Begründung und Link zur Folie. Änderungen sind beim Lesen unsichtbar; **▶ Durchgehen** zeigt eine nach der anderen im Text (alt rot, neu grün), unten steht die Begründung (Enter annehmen, Rücktaste ablehnen, Pfeile blättern, Esc beenden). Wer lieber Frage für Frage liest: Links neben jeder Frage steht klein untereinander, ob es dazu etwas gibt („✎ 1 Umformulierung“, „≠ 1 Korrektur“, „! 1 wichtige Ergänzung“, „+ 2 Ergänzungen“, „Aa 1 Tippfehler“; bei wenig Platz nur Zeichen und Zahl); antippen zeigt nur diese Vorschläge, danach geht es an derselben Stelle weiter. Über der ersten Frage steht eine kurze Rückmeldung von Claude zur ganzen VL (höchstens drei Sätze: Fehler auf Folien, was ausgelassen wurde, was sitzen muss; bei überladenen Antworten auch ein Vorschlag, in welche Fragen man sie aufteilen könnte), einklappbar und mit × löschbar. Neue Fragen stehen gesammelt lila unter dem Text, jede mit ✓ und × davor; angenommene bleiben an ihrem Platz und verlieren nur die Farbe. Der Link (kurz `(p.9)`) kommt nur bei neuem Inhalt mit in den Mitschrieb. Verworfenes kommt nicht wieder. In die Notizen kommt nur Angenommenes, gespeichert wird wie immer. Anfragen, Antworten und Entscheidungen liegen in `Picker/KI/` im Vault (sichtbar, damit Obsidian Sync sie aufs Handy bringt: dort **Einstellungen → Sync → Andere Dateitypen synchronisieren** einschalten; Obsidian zeigt `.json` im Dateibaum nicht an). Am Handy lassen sich die Vorschläge genauso durchgehen und annehmen (Prüfleiste als Blatt unten mit großen Knöpfen), nur anfragen geht dort nicht. Jedes Gerät schreibt seine Entscheidungen in eine eigene Datei `gemerkt-<VL>@<gerät>.json`; beide Seiten lesen alle zusammen, so überschreibt sich nichts. Nur das Lebenszeichen des Skripts (`watch.json`) bleibt lokal in `.picker/ki/`; ältere Dateien von dort zieht das Skript beim nächsten Start um. Die Regeln für Claude stehen in `.claude/commands/vl-watch.md`.

**Vorschläge ändern:** Der Text eines Vorschlags (grün, neue Fragen lila) lässt sich vor dem Annehmen anklicken, markieren, kopieren und umschreiben. Enter bzw. ✓ übernimmt den geänderten Text, Umschalt+Enter macht eine neue Zeile (bei neuen Fragen Enter, übernehmen mit Strg/Cmd+Enter), Esc verlässt den Text; die Änderung bleibt bis zum Schließen der VL.

**Fragen an Claude im Mitschrieb:** `?? <Frage>` als eigene Zeile oder am Ende eines Stichpunkts (`- Hat nicht lange gehalten ?? Warum?`) ist eine Frage an Claude, keine Karteikarten-Frage. Sie erscheint im Editor violett. Bei der nächsten Anfrage, egal welche Aufgabe (auch ohne Haken im ✦-Menü), schlägt Claude darunter eingerückt eine kurze Antwort vor (`- → …`, links `↳ 1 Antwort`), mit Quelle, falls es eine gibt. Steht darunter schon eine Zeile mit `→`, gilt sie als beantwortet. Belege kommen vor das `??`.

**PDF vergrößern:** Zwei Finger (Handy) oder Pinch am Trackpad vergrößern nur das PDF (bis 5-fach), nicht die App; danach wird es scharf nachgezeichnet.

**Folien neben dem Mitschrieb:** **▥** im VL-Editor öffnet rechts (Handy: unten) die Dateien aus dem Folien-Ordner des Stapels; Dateien, deren Name oder Ordner das Datum der VL enthält, stehen oben. **+ Mitschrieb** fügt einen Link zur aktuellen Folie am Cursor ein, z. B. `[Folie 12](ILIAS/…/datei.pdf#page=12)`; ein Klick darauf (auch im Review) öffnet die Folie wieder. Der Ordner `ILIAS` liegt im Vault, je Stapel steht in `Review.md` `- folien: /ganzer/Pfad/ILIAS/Ordner` (mehrere Zeilen möglich, auch per Rechtsklick auf das Fach; es zählt der Teil hinter `/ILIAS/`, daher gilt der Pfad auch auf dem Handy). **Zuordnen:** Dateien ohne Datum im Namen lassen sich in den VL-Editor ziehen (aus der Liste oder dem Finder; von außerhalb werden sie nach Rückfrage in den Folien-Ordner kopiert) oder mit **⊕** zuordnen → `- datei: JJJJ-MM-TT Pfad` in `Review.md`. Unter den VLs eines Fachs stehen alle Dateien **ohne VL** und mit **Termin ohne Mitschrieb**; dort lassen sich auch ganze Ordner einer VL zuordnen (Pfad mit `/` am Ende, gilt auch für spätere Dateien darin). „Braucht keine VL“ nimmt Dateien oder Ordner aus (`- ohne-vl: Pfad`, Ordner mit `/` am Ende). Der Ordner `ILIAS` wird beim Abgleich der Notizen übersprungen. PowerPoint vorher mit `scripts/ppt-to-pdf.sh <Vault>/ILIAS` in PDFs umwandeln (Mac, Keynote). PDF-Anzeige: pdf.js in `vendor/pdfjs/` (wird erst beim ersten PDF geladen), aktualisieren: Version in `package.json`, dann `build.sh`. **Genaue Stelle:** Text markieren oder mit **▭** einen Bereich aufziehen (Bilder, Scans) → **+ Mitschrieb** bzw. **🔗 Link zur Stelle**. Die Markierung steckt nur im Link (`#page=12&mark=x,y,breite,höhe;…` in Promille der Seite, `features/pdfmark.js`) und ist nur zu sehen, wenn man ihn öffnet; Links von „Belege suchen“ markieren genauso.

### Home

Startbildschirm, beim Öffnen der App immer zuerst. Oben die Suche (siehe oben), darunter:

- **Wichtige Todos** (eingeklappt; die Überschrift zeigt die Anzahl und wie viele ganz dringend sind, antippen klappt auf): alle Todos mit `!!!!` (wichtig) und `!!!!!` (unbedingt schnell) aus dem ganzen Vault, die dringendsten oben, darunter die älteste Notiz zuerst. Darunter steht, wo das Todo steht (Stapel · Datum · Frage). Antippen öffnet die VL im Study-Editor an der Stelle des Todos; gehört die Notiz zu keinem Stapel, öffnet sie sich im normalen Editor. Normale Todos (`!!!`) stehen weiter nur im Study-Tab.
- **Angepinnt:** alle Notizen mit `#pinned` (oder einem Untertag davon). Zusätzliche Tags legen fest, wie sie erscheinen:
  - nur `#pinned`: Titel, antippen klappt Inhalt und eigene Antworten auf (bleibt beim Neuzeichnen offen), darin **✏️ Bearbeiten**.
  - `#pinned/recent-answer`: Titel (antippen öffnet die Notiz) und nur die neueste eigene Antwort (`::TT.MM.JJJJ::`-Block).
  - mit festem Intervall (`#pinned` + `#review/weekly` usw.): erscheint nur, wenn die Karte fällig ist (dann ganz oben, blau umrandet), mit einem Antwortfeld. **Bestätigen** hängt `::TT.MM.JJJJ::` + Antwort an und setzt `#reviewed/…` auf heute – wie „✅ Erledigt“ im Review, das Intervall bleibt; danach verschwindet die Karte bis zum nächsten Termin. Ohne Antwort fragt die App nach, ob nur erledigt werden soll. Mit `#pinned/recent-answer` steht die neueste Antwort über dem Feld. Im Review-Tab erscheinen diese Karten weiterhin.
  - `#pinned/always` (nur mit festem Intervall wirksam): die Karte bleibt auch an den übrigen Tagen sichtbar, dann ohne Antwortfeld mit „📅 wöchentlich · wieder am TT.MM.JJJJ“ – mit `#pinned/recent-answer` samt neuester Antwort, sonst wie ein normales `#pinned`. Beispiel: `#review/weekly #pinned/recent-answer #pinned/always`. Jeder Untertag von `#pinned` zählt schon als angepinnt, ein zusätzliches `#pinned` braucht es nicht.

### Review

Notizen wie Karteikarten wiederholen: **Vorderseite = Dateiname**, **Rückseite = Inhalt** (ohne Frontmatter und Tag-Zeile, als Markdown mit Bildern). Alle Angaben stehen in den Notizen selbst, daher funktioniert es auf Handy und Laptop gleich (über Obsidian Sync).

**Welche Notizen?** Das steht in `Review.md` im obersten Ordner des Vaults (die App bietet an, sie anzulegen). Jede Überschrift ist ein Stapel:

```markdown
## Datenbanken WS26
- tag: #uni/dbs
- vl: 2026-10-14 Chapter 1 + 2

## Analysis I
- tag: #uni/ana1
```

Neue Fächer lassen sich auch in **Study** mit **+ Neues Fach** anlegen (Name und Tag; der Tag wird aus dem Namen vorgeschlagen, z. B. `#uni/datenbanken-ws26`) – das hängt den Abschnitt an `Review.md` an. Daneben öffnet **Review.md bearbeiten** die Datei im Editor (auch unten in der Review-Übersicht).

Jeder Stapel hat genau einen Tag hinter `tag:` (bei `tags:` mit mehreren zählt der erste). Eine Notiz gehört zum Stapel, wenn sie diesen Tag hat (Untertags zählen mit). Abgefragt werden nur Notizen mit Review-Status *bereit* (siehe Study); offene und „nicht abfragen“ kommen nie dran. `Review.md` selbst wird nie abgefragt. (Frühere `ohne:`-Zeilen werden ignoriert.)

**Spaced Repetition mit FSRS** (Free Spaced Repetition Scheduler, Version 6 – wie in Anki; Formeln und Standardgewichte aus [ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs), MIT). Das Modell schätzt pro Karte **Stabilität** (nach wie vielen Tagen du sie nur noch mit 90 % weißt) und **Schwierigkeit** (1–10) und legt die nächste Wiederholung auf den Tag, an dem die geschätzte Erinnerung auf die **Ziel-Erinnerung** fällt (Standard 95 %). Gerechnet wird in ganzen Tagen; im Fuzz-Bereich nimmt die App den Tag mit den wenigsten fälligen Karten. Der Stand steht in der Frontmatter:

```markdown
---
review-state: ready
sr-start: 2026-12-10
fsrs-due: 2026-12-31
fsrs-stability: 16.44
fsrs-difficulty: 4.99
fsrs-last: 2026-12-15
fsrs-reps: 3
fsrs-lapses: 0
fsrs-log: 2026-12-10 3, 2026-12-12 3, 2026-12-15 4
---
#uni/ana #date/2026/12/01
…
```

`fsrs-log` ist der Verlauf aller Bewertungen dieser Karte (Datum und Note 1 = Nochmal … 4 = Leicht; 0 = ⟲ Neu lernen). Er wird nur angehängt und ist dafür da, das Modell später auf die eigenen Erfahrungswerte zu trainieren (siehe **Modell trainieren** unten); er steht in der Notiz, damit er mit Obsidian Sync auf alle Geräte kommt und Umbenennen übersteht. „Gewusst ✓“ bei einer Wiederholung in derselben Sitzung wird nicht eingetragen.

**Ablauf einer Sitzung:** Oben rechts zeigen zwei Ringe den Fortschritt – außen (blau) die Wiederholungen, innen (grün) die neuen Karten; daneben **🧠 +X** = in dieser Sitzung gewonnene Tage Stabilität (Summe der Zuwächse). Nach jeder Bewertung blinkt kurz „+X Tage gesichert“; überschreitet eine Karte 3 Monate, 1 Jahr oder 2 Jahre, erscheint ein Meilenstein. Bei den letzten 3 Karten: „🏁 Noch N – fast geschafft“.
- **Wiederholungen** zeigen statt „Antwort zeigen“ das **Gerüst** der Antwort: jeder Stichpunkt (oberste Ebene) als graue Balken, ein Balken pro Wort. Irgendwo auf die Karte tippen deckt den nächsten Punkt auf, doppelt tippen alle (Computer: Leertaste / Enter, oder „Alles zeigen“). Erst dann kommen die Bewertungsknöpfe.
- **Neue Karten** fragen erst „Sicher?“ – 🎯 Weiß ich sicher / 🤔 Eher geraten (oder „einfach zeigen“) – und zeigen dann die ganze Antwort. Sicher, aber „Nochmal“ → kurzer Hinweis „⚡ Überraschung!“ (solche Fehler merkt man sich besonders gut); geraten, aber gewusst → „Mehr gewusst als gedacht!“. Die Trefferquote lebt nur in der Sitzung.
- **👁 Ruhe-Modus** (im Kopf der Sitzung neben ✦, an/aus, gemerkt in `localStorage`): farblos zum Digital Detox – echtes Schwarz `#000` (OLED-Pixel aus, Karten nur mit feiner Linie statt grauer Fläche, damit beim Scrollen nichts schmiert), gedämpftes Hellgrau statt Weiß, alles andere über `filter: grayscale(1)` grau (Emojis, Bilder, Konfetti). Unterschiede über Form: „Nochmal“ gestrichelt, „Gut“ heller umrandet, Ringe außen dick/hell und innen dünn/dunkel, `==Markierungen==` unterstrichen. Die Gestenleiste ganz unten färbt Chrome bei installierten Apps fest nach `theme_color` im Manifest – die Seite kann sie nicht umfärben; deshalb ist sie immer schwarz (`#000000`). Gilt nur während einer Review-Sitzung (und im Editor darüber); Home, Study usw. bleiben in Solarized. Alle Funktionen bleiben gleich.
- **Geschafft:** Sind beide Ringe voll, fliegt der Ring in die Mitte, Konfetti, dann die Bilanz: Karten, neue, % gewusst, Tage gesichert, 🎯/🤔-Trefferquote und „Das konntest du heute nicht“ (antippen öffnet die Karte). Wer vorher aufhört, bekommt keine Bilanz. Mit „Reduzierte Bewegung“ im System gibt es keine Animationen.

Notizen ohne diese Felder sind „neu“. Karten mit altem Stand des Obsidian-Plugins (`sr-due`/`sr-interval`/`sr-ease`) gelten weiter: Der Abstand wird zur Stabilität, die Ease zur Schwierigkeit (250 → 5); beim nächsten Bewerten werden die alten Felder durch die neuen ersetzt (das Obsidian-Plugin rechnet damit nicht mehr weiter). Mit 90 % ergibt immer „Gut“ etwa 2 → 11 → 46 Tage, immer „Leicht“ 8 → 66, mit 95 %: Gut 1 → 3 → 8 → 19, Leicht 3 → 14 → 52.

**Feste Intervalle** wie bisher in Obsidian: `#review/daily`, `#review/weekly`, `#review/monthly`, `#review/yearly` oder frei als Zahl + Einheit, z. B. `#review/3d`, `#review/2w`, `#review/3m`, `#review/2y` (d = Tage, w = Wochen, m = Monate, y = Jahre), dazu `#reviewed/JJJJ/MM/TT`. Fällig, wenn seit dem letzten Review das Intervall vergangen ist; Monate und Jahre zählen nach dem Kalender (15.01. + 3 Monate = 15.04.). Notizen mit festem Intervall werden nie zusätzlich per Spaced Repetition abgefragt. Fehlt `#reviewed/…`, gilt die Notiz als heute fällig; „Startdatum verteilen“ setzt (nach Rückfrage) ein zufälliges Datum innerhalb des Intervalls.

- **Erledigt mit Auswahl:** Unter „✅ Erledigt – wieder:“ stehen täglich, wöchentlich, 1/2/3 Monate und jährlich (jeweils mit dem nächsten Datum); das bisherige Intervall ist hervorgehoben (ist es ein anderes, z. B. 2 Wochen, steht es zusätzlich vorne). Antippen setzt `#reviewed/…` auf heute und den `#review/…`-Tag auf das gewählte Intervall (für 1 Tag/Woche/Monat/Jahr als `daily`/`weekly`/`monthly`/`yearly`, sonst z. B. `3m`).
- **Intervall ändern, ohne zu erledigen:** Auf der Karte das Intervall (📅 monatlich ✎) antippen: Chips für 1 T, 1/2 W, 1/2/3/6 M, 1/2 J oder frei „alle N Tage/Wochen/Monate/Jahre“. Ersetzt sofort den `#review/…`-Tag; beides ist rückgängig machbar. Im Editor kann man den Tag natürlich auch direkt ändern.

**Reihenfolge einer Sitzung (Einstimmen → Lernen → Ausklingen):** zuerst Karten mit `#review/first` (z. B. „Wofür bist du heute dankbar?“ oder Lernstrategie-Karten), dann fällige Lernkarten (am längsten überfällige oben), dann neue Karten, ganz am Schluss die festen Intervalle. `#review/first` ändert nur die Reihenfolge: allein gilt es als täglich, mit zusätzlichem `#review/weekly` o. ä. gilt dieses Intervall; es geht auch bei normalen Stapelkarten. `#review/first`-Karten zählen nicht zum Tageslimit der festen Intervalle. „Nochmal“-Wiederholungen, „+5 weitere“ und beim Aufteilen entstandene Karten werden vor die noch offenen festen Intervalle einsortiert.

**🎁 Belohnung:** Ist eine Sitzung geschafft (beide Ringe voll), steht unter der Bilanz eine Meditation – eine Notiz mit `#meditation` (irgendwo im Vault, kein Stapel nötig). Zuerst kommen nie gemachte, dann die am längsten nicht gemachten; „↻ andere“ nimmt die nächste. Höchstens einmal am Tag: Hat eine `#meditation`-Notiz schon `#reviewed/` von heute, gibt es keine mehr (gilt über Sync auf allen Geräten). Die erste Zeile der Antwort setzt den Timer: `- Dauer: 120 s` (auch `2 min`; ohne Zeile 120 s), sie wird nicht angezeigt.
```
Was lehrt dich der ästhetische Blick? #meditation
- Dauer: 120 s
- Wenn du einen Schritt zurücktrittst …
```
Die Meditation ist schwarz und ruhig: ein leiser Gong zum Anfang, ein dünner Ring zeigt die Runde, am Ende jeder Runde ein Gong, dann läuft die Zeit von vorn – endlos. Nach dem ersten Gong verblasst der Text (antippen zeigt ihn 8 s), der Bildschirm bleibt wach. **Beenden** zeigt „3 Runden · 6 Min“ und ein Feld „Was hast du bemerkt?“; **Fertig** setzt `#reviewed/` auf heute und hängt die Antwort (falls vorhanden) wie gewohnt als `::TT.MM.JJJJ::` an, **Verwerfen** speichert nichts (dann gibt es heute noch eine).

**Tageslimits:** Fällige Karten kommen immer alle dran. **Neue Karten** nur bis zum Limit pro Tag (Standard 5), **feste Intervalle** höchstens 5 am Tag (die am längsten überfälligen zuerst; der Rest wartet bis morgen). Beides steht als Feld unten in der Review-Übersicht und landet in der Frontmatter von `Review.md`; pro Stapel überschreibt `- new: 10` das Limit, und der Name des Eintrags „Feste Intervalle“ lässt sich ändern:

```markdown
---
new-per-day: 5
fixed-per-day: 5
fixed-name: Wiederholen
retention: 0.95
exam-retention: 0.95
---
## Analysis I
- tag: #uni/ana1
- new: 10
- order: random
- retention: 0.92
- exam: 2027-02-10
- exam-retention: 0.97
```

**Ziel-Erinnerung:** Feld „Ziel-Erinnerung %“ in der Übersicht (`retention:`, Standard 95 %, 70–99), pro Stapel `- retention: 0.92` (`92` geht auch). Höher = öfter wiederholen, sicherer behalten.

**Klausur:** `- exam: JJJJ-MM-TT` unter dem Stapel. Ziel: Am Klausurtag soll jede Karte mit mindestens **„Am Klausurtag %“** sitzen (Feld in der Übersicht, `exam-retention:`, Standard 95 %, pro Stapel `- exam-retention: 0.97`).
- Liegt die nächste Wiederholung hinter der Klausur und wüsstest du die Karte dort noch mit mindestens diesem Wert, ist sie **abgegolten** – vor der Klausur kommt sie nicht mehr. Sonst kommt sie in den letzten fünf Tagen davor noch einmal: am Tag mit den wenigsten Karten, an dem sie danach bis zur Klausur sicher genug sitzt. So staut sich am Tag vor der Klausur nicht alles.
- **Reicht die Zeit?** Unter jedem Stapel mit Klausur steht, bis wann alle neuen Karten eingeführt sind, offene Fragen eingerechnet; reicht das Tageslimit nicht, warnt eine Zeile und nennt, wie viele pro Tag nötig wären.
- **Vorschau 30 Tage** (unter den Stapeln, aufklappbar): Wiederholungen und neue Karten je Tag als Balken, 🎓 = Klausur. Jede Karte zählt mit ihrem nächsten Termin, spätere Wiederholungen kommen noch dazu.
- Auf der Karte steht oben, wie sicher du sie **jetzt** weißt (🧠 87 %) und – ohne weitere Wiederholung – **am Klausurtag** (🎓 64 %). Unter jedem Knopf steht der nächste Abstand und die Schätzung für den Klausurtag; führt ein Knopf hinter die Klausur, steht dort 🎓 und der Wert.
- Ist es für einen Knopf **das letzte Mal vor der Klausur**, steht darüber „🎓 Gut oder Leicht: das letzte Mal vor der Klausur“ – ein Moment zum Innehalten. Dazu zwei Schalter: **🔁 kurz vor der Klausur nochmal** (die Karte kommt am Tag vor der Klausur trotzdem noch einmal) und **♾ fürs Leben** (setzt `#keep`; geht auch vorher jederzeit über **♾ Fürs Leben** unter der Karte).
- Nach dem Bewerten erscheint kurz, wie sich die Schätzung verändert hat – mit Klausur für den Klausurtag („🎓 64 % → 93 % (+29)“), sonst für „in 30 Tagen“. Die nächste Karte ist da schon zu sehen.
- Am Ende der Sitzung: „🎓 N Karten bis zur Klausur abgeschlossen“.
- Die Übersicht zeigt das Datum („🎓 10.02.2027 (in 57 T)“) und warnt, wenn das Tageslimit nicht reicht, um bis dahin alle neuen Karten einzuführen.
- **Nach der Klausur** ist der Stapel grau und lässt sich nicht mehr starten („Klausur vorbei · 25 ♾ · 180 pausiert“). Karten mit **`#keep`** laufen in **Alle** normal weiter (ohne Klausur-Grenze), alle anderen des Stapels sind **pausiert** (Lernstand bleibt; wieder aktiv mit `#keep` oder ohne/mit späterem `exam:`). Gehört eine Karte noch zu einem anderen Stapel ohne vergangene Klausur, läuft sie weiter.

**Stapel-Parameter per Rechtsklick:** Rechtsklick (Handy: lange drücken) auf einen Stapel in Review oder auf ein Fach in Study öffnet ein kleines Formular: neue Karten pro Tag, Reihenfolge, Ziel-Erinnerung, Klausurdatum (mit „keine Klausur“ zum Entfernen) und „Am Klausurtag %“. Speichern schreibt die Zeilen (`- new:`, `- order:`, `- retention:`, `- exam:`, `- exam-retention:`) in den Abschnitt des Stapels in `Review.md`; leere Felder entfernen die Zeile.

**Modell trainieren:** Unter den Feldern der Übersicht steht der Kasten **🧠 Modell** – „FSRS-6 Standard“ oder „eigene Gewichte (Datum, N Bewertungen)“. Ab 50 Bewertungen im `fsrs-log` aller Karten (verlässlich ab etwa 1000) passt **„Auf meine Bewertungen trainieren“** die 21 Gewichte des Modells an deine Bewertungen an: Es sucht die Gewichte, mit denen die vorhergesagte Erinnerung am besten trifft, ob du eine Karte gewusst hast (alles außer „Nochmal“). Das Verfahren ist ein Nachbau des offiziellen FSRS-6-Optimierers (fsrs-rs, wie in Anki): Ausreißer aussortieren, Start-Stabilitäten direkt aus den ersten Wiederholungen schätzen, dann 5 Durchgänge Adam mit neueren Bewertungen stärker gewichtet und einer Bremse zum Startpunkt, sodass wenige Daten nichts verbiegen. Auf Testdaten liefert es praktisch dieselben Gewichte wie das Original. Gerechnet wird nur im Browser (Sekunden). Danach siehst du, **bevor sich etwas ändert**:
- wie viel genauer die Vorhersage wird (Log-Loss vorher → nachher) und gewusst vs. vorhergesagt,
- die Wirkung in Tagen: Abstände bei immer „Gut“/„Leicht“/„Schwer“ bisher und neu,
- aufklappbar die 21 Gewichte mit Bedeutung, bisher → neu und Änderung in % (große Änderungen fett).

**Übernehmen** schreibt `fsrs-weights: …` und `fsrs-trained: JJJJ-MM-TT, N Bewertungen` in die `Review.md` (gilt damit auf allen Geräten), **Verwerfen** lässt alles wie es ist, **Zurück zum Standard** entfernt die eigenen Gewichte. Der Knopf lässt sich beliebig oft drücken; jedes Training rechnet auf dem ganzen Verlauf neu (vom Standard aus, nicht von den zuletzt trainierten Gewichten) – gleiche Daten geben das gleiche Ergebnis, es sammelt sich nichts auf. Neue Gewichte gelten ab der nächsten Bewertung – der gespeicherte Stand (Stabilität, Schwierigkeit, Fälligkeit) bestehender Karten wird nicht umgerechnet. Den offiziellen Optimierer selbst (Rust/WASM) kann die App nicht laden, er braucht Cross-Origin-Isolation; der Nachbau rechnet die Gradienten numerisch statt per Autodiff.

**Stapel auf der Karte:** Über jeder Karte steht, aus welchem Stapel sie kommt – der Name aus der Überschrift in `Review.md` (nicht der Tag), bei mehreren Stapeln alle; bei festen Intervallen deren Anzeigename. So ist der Kontext auch in „Alle“ klar.

**Fürs Leben (`#keep`):** ein normaler Tag – im VL-Editor per **Rechtsklick auf die Frage** (oder Menü am Punkt) **♾ Fürs Leben (#keep)** bzw. **♾ Nicht mehr fürs Leben**; die Zeile ist dann **lila** statt grün hinterlegt, `#keep` steht hinter der Frage (gespeichert mit dem Dokument). Im Review jederzeit mit **♾ Fürs Leben** unter der Karte (sofort gespeichert, die Karte bleibt stehen), oder einfach von Hand in die Tag-Zeile schreiben. Bis zur Klausur hat die Karte im Review einen **goldenen Rand**, danach nicht mehr.

Reihenfolge neuer Karten pro Stapel mit `- order:` – `date-asc` (Standard, auch ohne Angabe: älteste VL zuerst), `date-desc` (neueste VL zuerst) oder `random` (gemischt, pro Tag fest, damit Übersicht, Sitzung und „+5“ zusammenpassen). Innerhalb einer VL gilt die Reihenfolge aus dem Study-Editor.

Gezählt wird, was heute schon gelernt wurde – auf allen Geräten gleich: Beim ersten Bewerten einer neuen Karte kommt `sr-start: JJJJ-MM-TT` in die Frontmatter (⟲ Neu lernen entfernt es wieder), bei festen Intervallen zählt `#reviewed/` von heute. Die Übersicht zeigt „5 neu · 3 warten“. Ist ein Stapel durch, holt **+5** (in der Übersicht) bzw. **+5 weitere lernen** (am Ende der Sitzung) heute fünf weitere dazu – beliebig oft; das gilt nur heute und nur auf diesem Gerät. Bei „Alle“ hält jeder Stapel sein eigenes Limit ein.

**Ablauf:** Übersicht mit „Alle“, je einem Eintrag pro Stapel und „Feste Intervalle“ (fällig / neu / warten). Pro Karte:

- Titel antippen öffnet die Notiz (am Computer auch Doppelklick auf die Rückseite), **Antwort zeigen** deckt die Rückseite auf. Eigene Antworten (`::TT.MM.JJJJ::`-Blöcke) stehen eingeklappt darunter.
- **✍️ Antwort notieren** hängt `::TT.MM.JJJJ::` + `- Antwort` ans Dateiende (wie „New Answer“ im Obsidian-Snippet).
- **Listen-Fragen:** `#n/4` hinter der Frage (bzw. in der Tag-Zeile) heißt „4 Punkte erwartet“ – das steht unter der Frage, und beim Antwort-Notieren zählt ein kleiner Zähler „3 / 4“ mit (eine nicht leere Zeile = ein Punkt). In den Tag-Vorschlägen erscheinen `#n/…` erst, wenn man `#n/` tippt.
- **Nochmal** (Taste N): nicht gewusst – wird als *Nochmal* gespeichert (FSRS: vergessen, morgen wieder), und die Karte kommt am Ende dieser Sitzung noch einmal („🔁 nochmal – gewusst?“). Dort **Gewusst ✓** (Enter) geht weiter, ohne erneut zu bewerten; **Nochmal** hängt sie wieder ans Ende. Rückgängig nimmt auch die Wiederholung wieder heraus.
- **Schwer / Gut / Leicht** zeigen den nächsten Abstand (mit Klausur dazu die Schätzung für den Klausurtag); die nächste Karte kommt sofort, gespeichert wird im Hintergrund der Reihe nach (ein kleiner Punkt in der Kopfzeile, solange etwas aussteht). Klappt ein Speichern nicht, steht dort „⚠ N nicht gespeichert – nochmal“; Schließen der App fragt dann nach. Rückgängig, Umbenennen, Aufteilen und eine neue Sitzung warten, bis alles gespeichert ist. **↶ Rückgängig** stellt die letzte Bewertung wieder her (nur, wenn die Datei seitdem nicht geändert wurde). **↷ Überspringen** lässt die Karte unverändert. **⟲ Neu lernen** (bei Karten mit Lernstand) setzt den Lernstand zurück (`fsrs-…`- bzw. alte `sr-…`-Felder weg, Status bleibt *bereit*) – z. B. nach einer großen Überarbeitung der Antwort; die Karte kommt in der nächsten Sitzung als neue, rückgängig machbar. Dasselbe gibt es im Menü am Punkt einer Frage im VL-Editor und in „Gemeinsam bearbeiten“ (dort sofort gespeichert). **⊘ Aussortieren** setzt den Review-Status auf *nicht abfragen* (z. B. für Orga-Fragen; rückgängig machbar, im Study-Editor wieder änderbar). Das geht auch bei Karten mit festem Intervall: `#review/…` und `#reviewed/…` bleiben stehen, die Notiz kommt aber in keinem Review mehr vor (zurückholen: Zeile `review-state: skip` in der Frontmatter löschen).
- **Leicht – kenne ich schon:** Bei einer *neuen* Karte (erste Bewertung) öffnet **lang drücken** bzw. **Rechtsklick** auf „Leicht“ (erkennbar an „⋯“) eine Auswahl: wieder in **4, 8, 14, 20, 30 oder 60 Tagen**. Picker setzt dann die Start-Stabilität so, dass du die Karte an diesem Tag noch mit deiner Ziel-Erinnerung weißt (z. B. 95 %); danach rechnet FSRS normal weiter. Im `fsrs-log` steht es als `4k14` (Leicht, kannte ich schon, 14 Tage). Beim **Modell trainieren** zählen solche Karten nicht für den Startwert von „Leicht“ (der soll beschreiben, wie lange eine *neu gelernte* einfache Karte hält), und ihre erste Wiederholung prüft nur den selbst gewählten Abstand und zählt ebenfalls nicht; alle späteren Wiederholungen zählen normal. Mit Klausur greift wie immer die Klausur-Regel (sitzt die Karte am Klausurtag nicht sicher genug, kommt sie am Tag davor noch einmal). Gilt für alle Stapel; ein normaler Klick auf „Leicht“ bleibt wie bisher.
- **✎ neben der Frage** benennt sie um, ohne die Sitzung zu verlassen: Die Datei bekommt den neuen Namen, Inhalt, Lernstand und Status bleiben, `[[Links]]` (auch mit `|Alias` oder `#Abschnitt`) und Markdown-Links in anderen Notizen werden angepasst (vorher Rückfrage mit den betroffenen Notizen). Die Karte bleibt an ihrer Stelle, eine aufgedeckte Antwort bleibt aufgedeckt. Fragen aus einem Stapel müssen dabei gültige Frage-Zeilen bleiben (wie im Study-Editor).
- **✦ KI zu dieser Karte** (oben rechts in der Kopfzeile): **Erklären & korrigieren** (erklärt den Inhalt verständlich und weist in einem zweiten Abschnitt darauf hin, was auf der Karte nicht ganz stimmt, fehlt oder anders gewichtet werden sollte), **Merkhilfe**, **Beispiel** oder ein eigener Prompt (Abkürzungen aus `Prompts.md` gehen auch). Mitgeschickt werden Frage, Rückseite, deine notierten Antworten sowie Stapel und VL (Datum, Titel). Es nimmt die Stufe „Gut“ (Claude: Opus mit Thinking). Die Antwort erscheint nach und nach in einem Panel von unten; Zurück-Geste, × oder daneben tippen schließt es, die Karte bleibt, wie sie war.
  - **Frage besser formulieren:** drei Vorschläge; antippen, bei Bedarf anpassen, **Umbenennen** – wie im Menü der Frage (Lernstand, Antworten bleiben, Links ziehen mit).
  - **Frage aufteilen:** Die KI verteilt die Rückseite wörtlich auf mehrere kleinere Fragen. Der Vorschlag öffnet sich im **Fragen-Editor** (wie „Gemeinsam bearbeiten“): Fragen umschreiben, löschen, neue Zeilen ergänzen, Antworten anpassen – alles wie in der VL; die alte Frage steht nicht mehr drin („wird gelöscht“). **Speichern** (auch ⌘/Strg+S) fragt immer nach („So übernehmen?“ mit allen neuen Fragen) und legt sie dann im selben Ordner mit der Tag-Zeile der alten Karte an, Status *bereit* und `study-order` direkt dahinter; sie kommen ans Ende der laufenden Sitzung, die alte Karte kommt in den Papierkorb (`.trash/`). **Zurück** verwirft den Vorschlag. Steht ein Bild der alten Karte in keiner neuen Frage, steht ein Hinweis über dem Editor.
  - **Modelle:** Erklären & korrigieren, Karte verbessern und Aufteilen nehmen die Stufe „Gut“ (Opus mit Thinking – hier zählt Richtigkeit), Umformulieren, Merkhilfe und Beispiel die Stufe „Schnell“ (Haiku, etwa 40× günstiger). Jede Funktion ist ein eigener, kurzer Aufruf: Die Karte als Input kostet kaum etwas, teuer sind die Antworten (Output, bei Opus inkl. Thinking) – alles auf einmal zu erzeugen wäre teurer.
  - **✦ Karte verbessern** lässt die KI nur das Wichtigste korrigieren oder knapp ergänzen – dein Wortlaut, Reihenfolge und Format bleiben, sonst wird nichts umformuliert (gibt es nichts Wichtiges, sagt sie das) – und zeigt die Änderungen (grün neu, rot fällt weg; fehlt ein Bild oder Diagramm im Vorschlag, steht ein Hinweis darüber). **Übernehmen** speichert sie – Frontmatter, Tag-Zeile und deine notierten Antworten bleiben, **↶ Rückgängig** stellt die alte Rückseite wieder her. **Anpassen** öffnet den Vorschlag vorher zum Bearbeiten, **Verwerfen** geht zurück zur Erklärung.
- **Bilder** auf der Rückseite werden schon gesucht, sobald die Karte (und die nächste) erscheint. Wo welches Bild liegt, merkt sich die App dauerhaft (Liste aller Anhänge, wird beim vollständigen Abgleich mit erstellt); eingefügte Bilder findet sie direkt in `images/`.
- Fällige Karten kommen zuerst (am längsten überfällige oben), danach neue: älteste VL (`#date/…`) zuerst, innerhalb einer VL in der Reihenfolge aus dem Study-Editor (`study-order`).
- Tastatur am Laptop: Leertaste/Enter = Antwort zeigen, N = Nochmal, 1/2/3 = Schwer/Gut/Leicht (bei einer Wiederholung: Enter = Gewusst), Enter = Erledigt (bisheriges Intervall), 1–7 = Erledigt mit Intervall aus der Auswahl, u = Rückgängig.

### Editor

Notiz-Editor (Suche → Notiz) und VL-Editor (Study) sind derselbe Markdown-Editor ([CodeMirror 6](https://codemirror.net/)) mit Live-Vorschau wie in Obsidian: Markdown wird gerendert, nur wo der Cursor steht, erscheint der Quelltext (fett/kursiv/Code/Links pro Element, Überschriften, Listen und Zitate pro Zeile). Gerendert werden Überschriften, **fett**, *kursiv*, ~~durchgestrichen~~, ==markiert== (gelb hinterlegt; farbig wie in Obsidian 1.14 mit Emoji am Anfang: `==🔴rot==`, 🟠 🟡 🟢 🔵 🟣 – steht der Cursor in einer Markierung, erscheint ein Farbknopf, der die Farbe ändert oder die Markierung entfernt), `Code`, Codeblöcke, Listen (Aufzählungszeichen je Ebene • → ◦ → ▪, danach wieder von vorn; ebenso auf der Review-Rückseite), Checkboxen (antippen schaltet um), Zitate, Trennlinien, `[[Links]]` (antippen öffnet die Notiz), Bilder (`![[bild.png]]`, `![](pfad)`) und `#Tags`. Tabellen und Formeln bleiben Text, die Frontmatter wird gedämpft angezeigt. Enter in einer Liste setzt sie fort (leerer Punkt beendet sie), Tab/Shift-Tab rückt ein/aus. Strg/Cmd+B macht fett, Strg/Cmd+I kursiv (um die Auswahl bzw. das Wort am Cursor; nochmal drücken entfernt es wieder).

**Diagramme (Mermaid):** Ein Codeblock ```` ```mermaid ```` (wie in Obsidian) erscheint als Diagramm – im Editor, solange der Cursor nicht darin steht, auf der Review-Rückseite, in Streams/Home und im PDF-Export. Es ist so groß wie ein Bild ohne Größenangabe (höchstens 480 × 320 px, kleine Diagramme bleiben in ihrer Größe); **antippen zeigt es groß** wie ein Bild (eingepasst, nochmal antippen = doppelt so groß und scrollbar; Hintergrund, ×, Esc oder Zurück schließt). Im Editor setzt der kleine Knopf **‹›** oben rechts den Cursor hinein und zeigt den Code (ein fehlerhaftes Diagramm genügt antippen). Gerendert wird mit [Pele](https://github.com/obsidianmd/pele), dem Mermaid-Renderer, den Obsidian für seine nächste Version gebaut hat: alle eingebauten Mermaid-Diagrammtypen (Flowchart, Sequenz, Klassen, Zustände, ER, Mindmap, Zeitstrahl, Gantt, Kuchen …), schnell und offline. Die Farben kommen aus dem Solarized-Theme und wechseln mit hell/dunkel mit; eigene Farben im Diagramm (`style`, `classDef`) bleiben fest. Bei einem Syntaxfehler stehen die Meldung (mit Zeile) und der Code da. Pele (`vendor/pele.js`, ~270 KB gzip) wird erst geladen, wenn ein Diagramm vorkommt. Aktualisieren: Version in `vendor/pele/package.json`, dann `vendor/pele/build.sh`.

**Fragen verlinken:** Rechtsklick auf den Punkt einer Frage (VL-Editor) bzw. auf die Frage im Review → **🔗 Link kopieren** legt `[[Frage]]` in die Zwischenablage. **Rechtsklick in den Text** (in allen Editoren, nur mit Maus) öffnet ein Menü mit **🔍 Suchen … (⌥ Space)** (siehe „Suchen in Fenstern“) sowie Ausschneiden, Kopieren und Einfügen. **Shift+Rechtsklick** zeigt weiter das Menü des Browsers (z. B. Rechtschreibung); auf dem Handy bleibt langes Drücken, wie es ist. Im **Review** öffnet ein Link auf der Rückseite die verlinkte Frage im Nebenfenster (lesen, bearbeiten); Zurück-Geste, × oder Esc führt an dieselbe Stelle im Review zurück.

**Live-Transkript der Vorlesung (nur am Computer, Chrome/Edge mit WebGPU):** Im VL-Editor stehen oben ganz rechts (hinter Speichern) zwei kleine Knöpfe übereinander: **○** für die Aufnahme und **▤** für das Panel. Klick auf **○** startet die Transkription vom Mikrofon (beim ersten Mal wird das Sprachmodell *Cohere Transcribe 2.0* einmalig geladen und im Browser gespeichert, danach offline). Während der Aufnahme zeigt der Knopf nur eine sich langsam drehende **🌞** (ohne Timer); Klick pausiert (**⏸**), nochmal Klick setzt fort, **Rechtsklick → ■ Aufnahme beenden**. **▤** darunter klappt das Transkript als Teil des Editors rechts auf (und wieder zu) – sonst sieht man nichts davon. Der Text erscheint als Fließtext, spätestens alle 15 Sekunden mit Uhrzeit auf die Sekunde (über einem Satz zeigt die Maus seine genaue Zeit), der noch vorläufige Rest grau am Ende; das Panel bleibt am Ende, außer man scrollt hoch (**↓ Live** springt zurück). Markieren und mit Strg/Cmd+C kopieren wie überall; beim Markieren verschiebt sich nichts. **Rechtsklick auf markierten Text → ✦ Stichpunkte (KI)** (kleines Claude-Modell, Stufe „Schnell“): lesbare Stichpunkte, die die Formulierungen des Profs wörtlich übernehmen und nur Füllwörter, Versprecher und Wiederholungen entfernen; sie stehen hinter der Stelle, × entfernt sie. Die Aufnahme läuft weiter, wenn man den Editor verlässt; die Taskleiste zeigt dann **🌞 Stapel** (Klick pausiert, ■ beendet).
**Audio:** Während der Aufnahme wird das Audio als Opus mit 24 kbit/s mitgeschnitten (≈ 16 MB je 90 Minuten), im Browser (Origin Private File System) – nicht im Vault – in Stücken von einer Minute. Nach **■ Beenden** fragt die App genau dort, wo beendet wurde: **🔊 Behalten** oder **🔇 Löschen**. Ohne Antwort bleibt es 7 Tage zum Anhören und wird dann beim Aufräumen (kurz nach dem Start und täglich) gelöscht; nachträglich entscheiden geht über Rechtsklick auf ○ (**🔊 Audio behalten** / **🔇 Audio dieser VL löschen**, mit Größe). Gibt es Audio, ist jeder Satz im Panel anklickbar: Klick spielt ab 1,5 s davor (der laufende Satz wird markiert, am Stückende geht es nahtlos weiter); unten im Panel ▶/⏸, Uhrzeit, Geschwindigkeit 1×–2× und ×. Markieren zum Kopieren spielt nichts ab. Das Audio der laufenden Minute ist erst nach dem Stück anhörbar. Wer den Browserspeicher löscht, löscht auch das Audio. Rechtlich: Tonaufnahmen der Vorlesung nur mit Zustimmung (§ 201 StGB).
Das Transkript selbst ist Text im Vault: `Transkripte/<Stapel> <TT.MM.JJJJ>.md` (alle paar Sekunden und beim Pausieren/Beenden; Frontmatter `vl`, `datum`; je Aufnahme ein Abschnitt `## Aufnahme HH:MM`, Zeilen mit **HH:MM:SS** (höchstens 15 s je Zeile), KI-Stichpunkte als Callout). Damit findet es auch die Suche. Das Panel zeigt immer alle Aufnahmen der VL (frühere zum Lesen, mit Trennzeile „Aufnahme HH:MM“); eine neue Aufnahme kommt unten dazu. Stichpunkte zu früherem Text landen in der Datei hinter dem jeweiligen Absatz.
**Fragen in der Zeitleiste:** Ist eine neue Frage im VL-Editor fertig getippt (Zeile verlassen – dann wird sie auch auf vorhandene geprüft), merkt sich die App die Uhrzeit; beim Speichern steht sie in der Frontmatter der neuen Datei als `written: JJJJ-MM-TTTHH:MM:SS`. **Rechtsklick auf die Frage** (in den Text oder auf den Punkt) → **🎙 Zur Stelle im Transkript** klappt das Transkript auf und springt an die Stelle kurz vor diesem Zeitpunkt – in der laufenden Aufnahme auf den Satz genau, aus der gespeicherten Datei auf die Zeile (≤ 15 s).
Technik: Spracherkennung im Browser mit der Engine von [Earshot](https://github.com/rjwittams/earshot) (Apache-2.0, unverändert in `vendor/earshot/`, siehe `NOTICE`), ONNX Runtime Web von jsDelivr (vom Service Worker für offline gespeichert), Modell [rjwittams/cohere-transcribe-2-onnx-q4](https://huggingface.co/rjwittams/cohere-transcribe-2-onnx-q4). Rechtsklick auf ○ → **🗑 Transkript dieser VL löschen** (Datei in den Papierkorb `.trash`, eine laufende Aufnahme dieser VL wird vorher beendet; danach startet ○ neu) bzw. „Sprachmodell vom Computer löschen“.

**Suchen in Fenstern:** **⌥ Space** (Mac) bzw. **Alt+Space** – oder **Strg/Cmd+Shift+Space**, falls das System Alt+Space schon belegt (z. B. Alfred, PowerToys, Fenstermenü unter Windows) – oder Rechtsklick in den Text → **🔍 Suchen …** öffnet überall in der App einen Suchdialog mit Volltextsuche wie auf Home (Titel und Inhalt, Ausschnitt mit markierter Fundstelle). Der Dialog lässt sich an der Kopfzeile verschieben (die Stelle wird gemerkt) und bleibt immer im Bild; die letzte Suche steht beim nächsten Öffnen wieder drin. ↑/↓ wählt, **Enter** öffnet den Treffer in einem **Fenster**, **Strg/Cmd+Enter** fügt `[[Frage]]` direkt an der Cursorposition des zuletzt benutzten Editors ein, Esc schließt.
Fenster zeigen die Notiz nur zum Lesen (gerendert, ohne Tag-Zeile und Frontmatter) und aktualisieren sich, wenn sie sich im Vault ändert. Es können mehrere offen bleiben: an der Kopfzeile verschieben, unten rechts in der Größe ziehen, Klick holt nach vorn. Knöpfe: **🔗** Link `[[…]]` kopieren (zum Einfügen mit Strg/Cmd+V), **⤵** Link an der Cursorposition im zuletzt benutzten Editor einfügen (markierter Text wird der Linktext), **✎** bearbeiten (Fragen im Nebenfenster, sonst im Editor), **–** minimieren, **×** schließen (Esc im Fenster ebenso). Ein [[Link]] im Fenster öffnet ein weiteres Fenster. Unten zeigt eine **Taskleiste** alle Fenster: antippen holt ein Fenster nach vorn bzw. minimiert das vorderste, × schließt, **Alle ×** schließt alle, 🔍 öffnet die Suche. Am Handy liegen die Fenster als Blatt unten, immer nur eins sichtbar.

**Formatieren am Handy:** Solange ein Editor auf dem Handy den Fokus hat (auch „Bearbeiten“ aus dem Review und das Nebenfenster), sitzt über der Tastatur eine Leiste mit **B** (fett), *I* (kursiv), **H** (==markieren==) und 🔗 (Link auf Notiz/Frage oder URL, wie Strg/Cmd+K). Mit Auswahl wirkt ein Knopf auf die Auswahl, sonst auf das Wort am Cursor; nochmal tippen nimmt es wieder weg. Die Tastatur bleibt dabei offen.

**Smart Typography** (wie das Obsidian-Plugin „Smart Typography“): beim Tippen wird `->` zu →, `<-` zu ←, `>=` zu ≥, `<=` zu ≤, `/=` zu ≠, `...` zu …, `--` zu – und `–-` (also drei Striche) zu —; `"` wird zu „ bzw. “, ein `'` zwischen Buchstaben zum Apostroph ’ (geht’s). **Backspace direkt danach** macht die Ersetzung rückgängig. Nicht ersetzt wird in Code, Frontmatter, HTML, URLs, `[[Links]]` und `#Tags`, ebenso `---` am Zeilenanfang (Trennlinie), Tabellenzeilen und `<!--`. Eingefügter Text bleibt, wie er ist. Abschalten unter Settings → Darstellung. Pfeile (←→↔⇒⇔) werden etwas größer und auf Höhe der Kleinbuchstaben gezeigt, weil sie in den Systemschriften klein sind und tief sitzen (nur Anzeige).

**Listen-Marker** wie im Obsidian-Theme „Minimal“: `- [*]` ★ (gelb, Merke), `- [!]` ⚠ (orange, wichtig), `- [e]` ✎ (Beispiel) – im Editor, auf der Review-Rückseite und im PDF. In Obsidian zeigt das Minimal-Theme dieselben Symbole.

**Tag-Vorschläge:** Beim Tippen von `#` und mindestens einem Zeichen erscheinen bis zu 6 passende Tags aus dem Vault – erst solche, die mit dem Getippten anfangen, dann solche, bei denen ein Teil nach `/` passt (`#dbs` → `#uni/dbs`), jeweils häufigste zuerst. ↑/↓ wählen, Enter oder Tab übernehmen (mit Leerzeichen dahinter), Escape schließt; auf dem Handy antippen. `#date/…` und `#reviewed/…` erscheinen nur, wenn man sie ausdrücklich tippt. Die Liste wird aus den aktuellen Notizen berechnet: Ein neuer Tag taucht auf, sobald eine Notiz damit gespeichert ist; Tags, die in keiner Notiz mehr stehen, verschwinden von selbst. Neue Tags einfach weitertippen. Gilt im Notiz- und im VL-Editor (auch hinter einer Frage), auf Handy und Computer.

**Bilder einfügen:** Ein Bild aus der Zwischenablage (Screenshot, kopiertes Bild) oder per Ziehen landet als `images/Pasted image JJJJMMTTHHMMSS.png` im Vault (Ordner wird angelegt), an der Cursor-Stelle wird `![[Pasted image ….png|small]]` in die Zeile eingefügt (mehrere eingefügte Bilder ergeben eine Reihe; für ein Bild allein vorher Enter) – bzw. ein Markdown-Link, wenn in Obsidian „Wikilinks verwenden“ aus ist. Das Bild wird sofort gespeichert, auch wenn die Notiz danach nicht gespeichert wird.

**Bildgröße** hinter `|` wie in Obsidian: `![[bild.png|100]]` (Breite in px), `![[bild.png|100x145]]`, `![Alt|100](pfad)` – zusätzlich `small`, `normal` (Standard, höchstens 480×320 px) und `big` (volle Breite). Bilder stehen im Text (inline): mehrere `![[…|small]]` in einer Zeile ergeben eine Reihe kleiner Vorschaubilder, z. B. Folien-Ausschnitte. Ein Bild antippen öffnet es groß als Overlay (nochmal antippen = Originalgröße zum Scrollen; Hintergrund, ×, Esc oder Zurück schließt). Stehen mehrere Bilder in derselben Zeile, blättert man dort mit den Pfeilen ‹ ›, den Pfeiltasten ←/→ oder durch Wischen (ohne Umlauf, Anzeige „2 / 3“). Gilt im Editor und auf der Review-Rückseite. Obsidian zeigt `small`/`normal`/`big` einfach in Standardgröße.

**Folien-Links** klappen im Editor nie zum Quelltext auf; der Cursor überspringt sie, Rücktaste löscht sie ganz, kopiert wird das volle Markdown. Den Linktext ändert ein Rechtsklick auf den Link oder Strg/Cmd+K mit dem Cursor daneben.

**Links:** **Strg/Cmd+K** öffnet unter dem Cursor ein kleines Feld (in allen Editoren: Notiz, VL, Diary, Nebenfenster). Eine URL eintippen oder einfügen + Enter → `[Text](URL)` (markierter Text wird der Linktext, ohne Markierung die URL; `www.…` bekommt `https://`). Einen Notiznamen tippen → Vorschläge aus dem Vault (↑/↓, Enter/Tab) → `[[Notiz]]` bzw. `[[Notiz|markierter Text]]`. Steht der Cursor in einem vorhandenen `[Text](URL)`, bearbeitet Strg/Cmd+K dessen URL. Am Handy (und am Computer): Text markieren und eine kopierte URL einfügen → `[Text](URL)`. Gerendert wird nur der Linktext, violett unterstrichen; die URL erscheint erst, wenn der Cursor im Link steht (per Pfeiltasten oder daneben tippen und hineinlaufen). Antippen öffnet Web-Links in einem neuen Tab, Links ohne Schema als Notiz.

**Korrekturvorschläge (nur am Computer):** Steht der Cursor in einem Wort, das weder in den Wortlisten (Deutsch, Englisch, je ~50.000 häufigste Wörter) noch mindestens zweimal im eigenen Vault vorkommt, erscheinen darunter bis zu 4 Vorschläge – kleinster Tippabstand zuerst, dann das häufigste Wort. Klick oder Alt+1…4 ersetzt das Wort. Fachbegriffe, die man öfter in Notizen verwendet, gelten damit automatisch als bekannt. Die rote Unterkringelung kommt weiter vom Browser.

**KI-Korrektur (nur am Computer):** Doppelklick auf ein Wort öffnet ein kleines Menü: oben sofort die Vorschläge aus dem Wörterbuch (wenn das Wort unbekannt ist), darunter bis zu 5 Vorschläge eines Sprachmodells, sobald sie da sind (Duplikate fallen weg). Klick oder Alt+1…9 ersetzt das Wort; Escape, Klick daneben oder Weitertippen schließt das Menü. An das Modell geht nur der Satz um das Wort. Dafür unter **Settings → KI** Claude, ein lokales Modell oder Tinfoil einrichten (siehe „KI: Claude, lokal oder Tinfoil“). Ohne KI gibt es nur die Wörterbuch-Vorschläge; antwortet das Modell nicht innerhalb von 5 Sekunden, steht „KI-Vorschläge nicht verfügbar“ im Menü. Gleiche Anfragen (Wort + Satz) werden bis zum Neuladen gemerkt.

**KI-Prompts auf markierten Text (nur am Computer):** Text markieren – darunter erscheint ein Eingabefeld (es nimmt den Fokus nicht weg, Weitertippen ersetzt wie gewohnt die Markierung; **Strg/Cmd+J** springt hinein). Dort einen eigenen Prompt tippen oder eine Abkürzung wie `summary` oder `explain` (Vorschläge darunter antippen, Tab ergänzt; hinter der Abkürzung sind weitere Anweisungen möglich, z. B. `summary auf Englisch`). Enter schickt Prompt + markierten Text ans Modell, die Antwort erscheint nach und nach in einem kleinen Dialog: **Einfügen** setzt sie in eine neue Zeile unter den Cursor und schließt, **Schließen**/Escape schließt ohne Einfügen, **Kopieren** kopiert sie.

Die Abkürzungen stehen in `Prompts.md` im obersten Ordner des Vaults (ohne die Datei gibt es nur eigene Prompts). Jede `##`-Überschrift ist eine Abkürzung, der Text darunter der Prompt; `{{text}}` steht für den markierten Text (fehlt es, kommt der Text ans Ende):

```markdown
## summary
Fasse den Text in höchstens 5 Stichpunkten zusammen.

## eli5
Erkläre {{text}} so, dass es ein Kind versteht.
```

### KI: Claude, lokal oder Tinfoil

Alle KI-Funktionen (Korrektur, Prompts, KI-Aktionen an einer Frage, ähnliche Fragen) laufen über `features/llm.js` (`chat()` mit Streaming). Dort stehen die Anbieter hinter einer gemeinsamen Schnittstelle (`PROVIDERS`: `usable()`, `model(stufe)`, `chat(…)`) in einer festen Reihenfolge (`ORDER`): gefragt wird der erste nutzbare, ist er nicht erreichbar oder überlastet, der nächste. Einen Anbieter tauschen oder ergänzen heißt nur, dort ein Objekt einzutragen – die Features merken davon nichts.

**Vorrang hat Claude** (Anthropic, direkt an `https://api.anthropic.com`, native Messages-API), sobald unter **Settings → KI → Claude** ein **Claude-API-Key** gespeichert ist (anlegen unter console.anthropic.com) und das Gerät online ist; der Schalter dort nimmt Claude wieder heraus. Der Key wird verschlüsselt im Browser gespeichert – AES-GCM mit einem nicht exportierbaren WebCrypto-Schlüssel, beides in einer eigenen IndexedDB (`vault-picker-secrets`, `features/secret.js`); im Klartext steht er weder in localStorage noch auf der Platte, und das Feld zeigt ihn nie wieder an (neu eingeben ersetzt ihn, ✕ löscht ihn). Er geht nur an Anthropic, und zwar direkt aus dem Browser (Header `anthropic-dangerous-direct-browser-access`, ohne den die API Browser-Anfragen per CORS ablehnt). Code, der auf der Seite selbst läuft, könnte ihn trotzdem benutzen – mehr Schutz geht im Browser nicht; für eine App nur für sich selbst ist das in Ordnung. **Schnell** (Korrektur, ähnliche Fragen vergleichen) nimmt standardmäßig `claude-haiku-5-5` ohne Thinking (schnelle Antwort); **Gut** (KI-Aktionen an einer Frage, Prompts auf markierten Text) nimmt `claude-opus-5-5` mit Thinking (adaptiv, Standard-Effort des Modells; die Antwort bekommt dafür 8000 Tokens zusätzlich). Andere Modelle (z. B. `claude-sonnet-5-5`, `claude-fable-5-2`) lassen sich je Stufe eintragen; für Schnell nur Modelle, bei denen sich Thinking abschalten lässt (Haiku, Sonnet bis 5). **Testen** prüft Key, Modelle und je Stufe eine kurze Anfrage. Bei ungültigem Key, unbekanntem Modell oder einer Ablehnung durch Claude steht das in der Fehlermeldung; bei Überlastung oder ohne Netz übernimmt lokal bzw. Tinfoil. Embeddings für ähnliche Fragen kommen weiterhin von Ollama.

Sonst gilt: **Standard ist ein lokales Modell** über [Ollama](https://ollama.com) am eigenen Computer – nichts verlässt das Gerät. **Tinfoil** ([tinfoil.sh](https://tinfoil.sh), verschlüsselt, die Enclave wird vor jeder Sitzung geprüft) ist die letzte Option: Es wird nur genutzt, wenn es unter **Settings → KI** eingeschaltet ist (auch mit eingetragenem Key) und Claude und lokal nicht verfügbar sind. Ohne alles gibt es keine KI-Funktionen, alles andere funktioniert normal. Der lokale Server wird erst angesprochen, wenn er eingeschaltet ist – wer kein Ollama hat, bekommt also auch keine Rückfrage von Chrome.

Zwei Stufen, je Anbieter in Settings änderbar (leer = Standard):

| Stufe | wofür | Claude (Standard) | lokal (Standard) | Tinfoil (Standard) |
|---|---|---|---|---|
| Schnell | Korrektur, Fragen vergleichen | `claude-haiku-5-5`, ohne Thinking | `qwen3.5:4b` (~3,5 GB) | `gemma4-31b` |
| Gut | Prompts, KI-Aktionen | `claude-opus-5-5`, mit Thinking | `qwen3.5:9b` (~7 GB) | `deepseek-v4-1-flash` |

Lokal läuft immer ohne „Thinking“ (schneller, für kurze Antworten reicht es). Qwen 3.5 ist mehrsprachig und schreibt gutes Deutsch; beide laufen auf einem M3 (16 GB). Mit 8 GB RAM für beide Stufen `qwen3.5:4b` nehmen. Alternativen zum Ausprobieren: `gemma4:e4b` (schnell), `gemma4:12b` (gut).

**KI lokal einrichten (Mac, einmalig):**

1. Ollama installieren: App von [ollama.com/download](https://ollama.com/download) oder `brew install ollama`.
2. Modelle laden (Terminal): `ollama pull qwen3.5:4b`, `ollama pull qwen3.5:9b` und für ähnliche Fragen `ollama pull qwen3-embedding:0.6b`. Jeweils warten, bis `success` dasteht.
3. Ollama erlauben, Anfragen von der App anzunehmen (sonst blockt der Browser):
   - mit der Ollama-App: `launchctl setenv OLLAMA_ORIGINS "https://oma.app"`, dann die Ollama-App beenden und neu starten (gilt bis zum Neustart des Macs; danach wiederholen oder in ein Login-Skript schreiben);
   - ohne App: Ollama-App beenden und `OLLAMA_ORIGINS="https://oma.app" ollama serve` im Terminal laufen lassen.
4. In der App **Settings → KI → Lokal → Testen**: prüft Server und Modelle (fehlt eins, steht der `ollama pull`-Befehl da) und schaltet „Lokales Modell verwenden“ ein. Chrome fragt beim ersten Mal, ob die Seite auf Geräte im lokalen Netzwerk zugreifen darf → **Zulassen** (zurücksetzen über das Schloss-Symbol neben der Adresse → Website-Einstellungen).

**Wenig Arbeitsspeicher (8–16 GB):** Ollama hält benutzte Modelle ein paar Minuten im Speicher; mehrere gleichzeitig (Embedding, Schnell, Gut) können einen Laptop ausbremsen. Die App hält lokal das Kontextfenster klein und nimmt vor „Mit Sprachmodell prüfen“ die anderen Modelle aus dem Speicher. Reicht das nicht: in Settings für beide Stufen `qwen3.5:4b` eintragen und/oder Ollama nur ein Modell gleichzeitig laden lassen – `launchctl setenv OLLAMA_MAX_LOADED_MODELS 1`, dann Ollama neu starten.

Tinfoil: SDK `vendor/tinfoil.js` (wird erst bei der ersten Tinfoil-Anfrage geladen) prüft die Attestierung und verschlüsselt Ende-zu-Ende. SDK aktualisieren: Version in `vendor/tinfoil/package.json`, dann `vendor/tinfoil/build.sh`.

CodeMirror liegt fertig gebündelt in `vendor/codemirror.js` (die App braucht weiterhin kein npm). Neu bauen bzw. aktualisieren: Versionen in `vendor/codemirror/package.json` anpassen, dann `vendor/codemirror/build.sh`.

### Darstellung

Farbschema [Solarized](https://ethanschoonover.com/solarized/) hell und dunkel. Standard ist „Automatisch“ (folgt der Einstellung des Handys); umstellen unter **Settings → Darstellung**.

### Zwischenspeicher

Damit die Suche schnell ist, hält die App eine Kopie aller Notizen im Browser-Speicher (IndexedDB) – nur auf dem Gerät, nichts wird hochgeladen.

- Beim **ersten** Öffnen eines Vaults wird alles einmal eingelesen; das dauert je nach Größe etwas.
- Bei jedem weiteren Start ist die Suche sofort da. Im Hintergrund prüft die App, was sich geändert hat, und liest nur neue/geänderte Dateien neu ein (Status unten: „aktualisiere …“).
- Mit dem Obsidian-Plugin (siehe unten) prüft die App dabei nur die Dateien, die das Plugin als geändert gemeldet hat. Ohne Plugin wird jede Datei geprüft, was bei einigen tausend Notizen dauert.
- Fragt Chrome nach einem Neustart erneut nach der Berechtigung, ist die Suche trotzdem nutzbar; beim Antippen eines Treffers (oder über „Zugriff erlauben“) wird der Zugriff erneut erteilt.
- Werden die Website-Daten in Chrome gelöscht, baut die App den Zwischenspeicher einfach neu auf.

### Settings

- **Name:** steht beim PDF-Export einer VL unter dem Titel (wird nur im Browser gespeichert).
- **KI:** Claude (an/aus, API-Key verschlüsselt, Modelle Schnell/Gut, **Testen**), lokal (Ollama: an/aus, Server, Modelle Schnell/Gut, **Testen**) und Tinfoil (an/aus, Key, Modelle, **Testen**), gefundene Abkürzungen aus `Prompts.md` – siehe „KI: Claude, lokal oder Tinfoil“.
- **Ähnliche Fragen:** siehe unten.
- **Darstellung** (Automatisch / Hell / Dunkel).
- **Abgleich:** wann und wie zuletzt abgeglichen wurde, mit **Jetzt abgleichen** und **Komplett abgleichen**.
- Darunter die letzten Einträge des Plugin-Logs (zur Kontrolle, ob das Plugin läuft).

### Ähnliche Fragen

Findet Fragen, die dasselbe meinen, aber anders heißen (z. B. „Was ist ein Equi-Join?“ ↔ „Wozu ein Join mit Gleichheitsbedingung?“). Zwei Stufen, beide lokal (siehe „KI lokal einrichten“, Modell `qwen3-embedding:0.6b`):

1. **Embeddings:** Jede Frage (nur der Dateiname, nicht der Inhalt) bekommt einen Vektor. Die Vektoren stehen in `Picker/embeddings.json` im Vault (int8, 1024 Werte, bei 5.000 Fragen ≈ 7,5 MB). Die Datei synct nur, wenn in Obsidian Sync **Andere Dateitypen synchronisieren** eingeschaltet ist (auf beiden Geräten), und ab 5 MB nur im Tarif Plus (Standard: höchstens 5 MB pro Datei). Eine Datei am alten Ort `.picker/embeddings.json` wird noch gelesen und zieht beim nächsten Berechnen um. Danach werden nur noch neue und umbenannte Fragen berechnet, und zwar von selbst: Läuft Ollama, holt die App das am Computer beim Start und beim Zurückkehren still nach (höchstens stündlich, weil Obsidian Sync danach die ganze Datei überträgt); läuft Ollama nicht und es fehlen welche, meldet das eine Leiste oben; bei einem anderen Modell alle neu. Das findet Kandidaten – aber auch Fragen, die nur dasselbe Thema oder dieselbe Person betreffen.
2. **Sprachmodell (Stufe „schnell“):** entscheidet pro Kandidat, ob beide im Kern dasselbe fragen – JA auch bei Tippfehlern, anderer Wortwahl oder leichter Umformulierung, NEIN bei anderem Aspekt, anderer Person, anderem Detail. Fast gleich geschriebene Fragen (≥ 85 % gleiche Zeichen, z. B. nur ein Tippfehler) gelten ohne Rückfrage als gleich.

**Settings → Ähnliche Fragen → Berechnen & vergleichen** berechnet die Vektoren und zeigt die ähnlichsten Paare (Schwelle wählbar, Fragen antippen öffnet sie). **Mit Sprachmodell prüfen** teilt sie in „Dieselbe Frage“ und „Nur verwandt“ (ein Paar nach dem anderen; nochmal tippen bricht ab, geprüfte Paare bleiben in `Picker/embeddings.json` gespeichert und werden beim nächsten Mal übersprungen). Größeres Embedding-Modell: `ollama pull qwen3-embedding:4b` und Namen dort eintragen.

**Im Editor** (VL-Editor, Diary → Schreiben): Beim Verlassen der Zeile einer neuen Frage wird zuerst nach fast gleich geschriebenen Fragen gesucht (Tippfehler; sofort, ohne KI – das geht auch ohne Ollama und am Handy). Mit eingeschaltetem lokalem Server und einmal berechneten Vektoren werden die 3 ähnlichsten vorhandenen Fragen (ab 0,75) dem Sprachmodell vorgelegt. Solange das läuft, dreht sich hinter der Frage ein kleiner Kreis (mehrere Fragen werden nacheinander geprüft, auch eingefügte). Sagt das Modell „dieselbe Frage“, steht ein violettes **≈** dahinter; sonst erscheint kurz ein grauer **✓** (antippen zeigt, wie viele ähnliche geprüft wurden), bei einem Fehler kurz **⚠**. Gibt es noch keine berechneten Vektoren, erscheint einmal kurz **i** mit dem Hinweis, sie unter Settings zu berechnen; danach werden solche Fragen von selbst nochmal geprüft. Ohne eingeschalteten lokalen Server gibt es nur die Tippfehler-Prüfung. Antippen öffnet die vorhandene Frage im Nebenfenster mit denselben Optionen wie beim „!“ (Zusammenführen bzw. als Antwort anhängen – in die ähnliche Frage, Link einfügen) und **✕ Keine Dublette**. Anders als das „!“ blockiert das „≈“ das Speichern nicht. Verglichen wird auch mit den anderen Fragen der gerade offenen VL; ist die ähnliche Frage eine davon, bietet das Menü **Zur Frage springen**, **Link einfügen** und **Keine Dublette** (Zusammenführen geht dann direkt im Text). Fragen, die nach dem letzten Berechnen dazukamen, werden erst nach dem nächsten **Berechnen & vergleichen** gefunden.

**Verwandte Fragen (gespeicherte):** Für Fragen, die schon Vektoren haben, zeigt die App verwandte Fragen – ohne Sprachmodell und ohne Server (die Vektoren liegen ja im Vault). Am Handy wird nur gelesen, berechnet wird am Computer; fehlt dort die Datei oder der Vektor einer Frage, erscheint einfach nichts:
- **VL-Editor:** hinter jeder gespeicherten Frage mit verwandten ein dezentes **↔ N**. Antippen listet sie (Frage, Primary Tag · Datum, Ähnlichkeit, ggf. „dieselbe Frage“, wenn das Sprachmodell das Paar schon so bewertet hat); eine antippen öffnet sie im Nebenfenster bzw. springt hin, wenn sie in dieser VL steht.
- **Backlinks im Review:** unter der Antwort steht **↩ Verlinkt in (N)** – alle Notizen, die auf die Karte verweisen, mit der Zeile, in der der Link steht. Antippen öffnet sie im Nebenfenster.
- **Review-Rückseite:** unter der Antwort eingeklappt **Verwandte Fragen (N)**, antippen öffnet die Frage im Nebenfenster.

Verwandt sind die bis zu 5 ähnlichsten ab **Verwandt ab** (Settings → Ähnliche Fragen, Standard 0,80). Anders als das ≈ ist das kein Dubletten-Hinweis, sondern zum Nachschlagen gedacht.

## Obsidian-Plugin „Picker Changelog“

Am Computer (ab 1.2): Rechtsklick auf eine Datei oder einen Ordner in der Dateien-Übersicht eines Fachs oder im Folien-Fenster → **Im Finder zeigen**. Eine Web-App darf den Finder nicht selbst öffnen, deshalb geht das über Obsidian und dieses Plugin.

Das Plugin in `obsidian-plugin/picker-changelog/` schreibt jede Änderung an Notizen (neu, geändert, gelöscht, umbenannt) als Zeile nach `.picker/changes.log` im Vault. Die PWA liest beim Start nur dieses Log und prüft genau die genannten Dateien. Das Plugin ist nur auf Mobilgeräten aktiv; auf dem Desktop tut es nichts.

**Installation (mit Obsidian Sync inkl. Plugin-Sync):**

1. Auf dem Desktop den Ordner `picker-changelog` (mit `manifest.json` und `main.js`) nach `<Vault>/.obsidian/plugins/` kopieren.
2. Warten, bis Obsidian Sync ihn aufs Handy übertragen hat.
3. Auf dem Handy: **Einstellungen → Community-Plugins** → ggf. den eingeschränkten Modus ausschalten → „Picker Changelog“ aktivieren.
4. Kontrolle: Im Tab **Settings** der PWA erscheint unter „Plugin-Log“ ein Eintrag „Obsidian gestartet“.

**Verhalten:**

- Änderungen werden nach einer halben Sekunde gesammelt geschrieben (sowie sofort, wenn Obsidian in den Hintergrund geht). Einträge älter als 30 Tage werden entfernt.
- Änderungen von anderen Geräten (Obsidian Sync) landen im Log, sobald Obsidian auf dem Handy sie empfängt.
- Ein vollständiger Abgleich findet weiterhin statt: beim ersten Mal, wenn das Log fehlt oder nicht weit genug zurückreicht, und per Button. Sonst prüft die App nach jedem Abgleich nebenher 300 Notizen reihum und listet einmal pro Woche die Ordner auf – so werden auch Änderungen gefunden, die am Plugin vorbei passiert sind, ohne jedes Mal alle Dateien zu prüfen (auf Android langsam). Stand: Settings → „Reihum geprüft“.
- Eigene Änderungen der PWA (z. B. Tags) kennt die PWA ohnehin; erkennt Obsidian sie später, steht ein `modify` im Log, das die PWA nur kurz prüft.

## Unterstützte Browser

Benötigt die File System Access API (`showDirectoryPicker`):

| Browser | Status |
|---|---|
| Chrome / Edge / Brave auf **Android** | ✅ |
| Chrome / Edge auf Windows, macOS, Linux | ✅ |
| **Firefox** (alle Plattformen) | ❌ |
| **Safari** und alle Browser auf **iOS/iPadOS** | ❌ |

In nicht unterstützten Browsern zeigt die App einen entsprechenden Hinweis.

## Aufbau

- `core.js` – Datenschicht: Vault-Zugriff, Zwischenspeicher (IndexedDB), Abgleich, CRUD (`read`, `create`, `update`, `remove`), Auslesen von Tags/Datum, Events (`change`, `status`).
- `app.js` – Rahmen: Startseite, Tab-Leiste, gemeinsamer Editor.
- `features/srs.js` – Review-Logik ohne DOM (Planung, Klausur, feste Intervalle, `Review.md`); `features/fsrs.js` – FSRS-6-Gedächtnismodell (aus ts-fsrs, MIT); `features/fsrstrain.js` – Training der Gewichte auf dem `fsrs-log`; `features/markdown.js` – Markdown-Renderer für die Rückseite.
- `features/vlcheck.js` – Aufgaben für Claude Code (`TASKS`: Mitschrieb prüfen, Belege suchen): Anfrage, Vorschläge im Editor; Gegenstück für Claude Code: `scripts/vl-ki.mjs` (warten, prüfen, abschicken) und `scripts/pdf-lesen.js` (PDF-Text und Seitenbilder über macOS).
- `features/slidefiles.js` – Folien-Dateien und ihre VLs: Ordner lesen, zuordnen (Ziehen, Menü), Übersicht „Ohne VL“.
- `features/slides.js` – Folien-Fenster (Dateiliste, PDF-Ansicht, Folien-Links); Links erkennt `openSlideLink` in `features/dom.js`.
- `features/mermaid.js` – Mermaid-Diagramme mit Pele (`vendor/pele.js`) rendern, für Editor und Markdown-Renderer; `features/aidiagram.js` – KI: Frage als Diagramm (drei Vorschläge, Auswahl-Dialog).
- `features/swarm.js` – Schwarm der goldenen ✦, wenn ein ganzes Fach abgehakt ist (Canvas).
- `features/similar.js` – ähnliche Fragen: Embeddings über Ollama, `Picker/embeddings.json`, Paare finden, verwandte Fragen (Oberfläche in Settings, `features/conflicts.js`, `features/related.js`).
- `features/conflicts.js` – Fragen, die es schon gibt: Erkennen, Optionen, Link einfügen; `features/peek.js` – Nebenfenster zum Bearbeiten einer vorhandenen Notiz (Frage, Tags, Inhalt).
- `features/qeditor.js` – gemeinsamer Fragen-Editor (Markierungen, Fehler/Hinweise) für den VL-Editor (Study) und Diary → Schreiben; die Logik dazu (Fragen, Datumszeilen, Speichern planen) in `features/studydoc.js`.
- `features/home.js` – Startbildschirm (Suche aus `features/search.js`, wichtige Todos); weitere Bereiche als eigene Abschnitte dort.
- `obsidian-plugin/picker-changelog/` – Obsidian-Plugin, das Änderungen protokolliert (Handy) und Dateien im Finder zeigt (Computer, `obsidian://picker-finder`; wird nicht von der PWA geladen).
- `features/*.js` – Feature-Module `{ id, title, mount(root, ui), show() }`, in `app.js` unter `FEATURES` registriert. Module greifen nur über den Core auf Dateien zu.

## Deployment

GitHub Pages veröffentlicht direkt aus dem Branch `ccr-24a76550-4wcodz`, Ordner `/ (root)` (**Settings → Pages → Source: Deploy from a branch**), erreichbar unter der eigenen Domain aus `CNAME` (oma.app). Jeder Push auf diesen Branch geht automatisch live. `.nojekyll` sorgt dafür, dass die Dateien unverändert ausgeliefert werden. Bei Änderungen an der App-Shell die `CACHE`-Version in `service-worker.js` erhöhen.
