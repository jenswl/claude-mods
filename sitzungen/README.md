# sitzungen

Seitenbereich „Sitzungen“ für Claude Code (Desktop-App, im Terminal als Textliste).
Er zeigt das Projekt der geöffneten Sitzung, bei einer Sitzung in einem Worktree das des
Hauptordners. Gelesen werden alle Statusdateien `<Projekt>/.analysis/sitzungen/*.md`, die
Sitzungen nach dem Skill `sitzungsstatus` schreiben, dazu die aus den Worktrees unter
`.claude/worktrees` (bei gleichem Namen zählt die neuere). Dateien fertiger Sitzungen kann man
nach `.analysis/sitzungen/archiv` verschieben, dann erscheinen sie nicht mehr.

Je Sitzung gibt es eine Karte: Ampel, Titel, Fortschritt x/y, Stand, „wartet auf“, nächster
Schritt, dazu knapp Erfüllt, Offen und Probleme. Reihenfolge: rot, gelb mit „wartet auf Jens“,
übrige gelbe, unlesbare, grün;
Untersitzungen (Feld `eltern`) eingerückt unter ihrer Elternsitzung. Dateien, die seit über
24 h nicht geändert wurden, sind grau. Der Bereich liest alle 30 s neu (Option
`intervall`), öffnet sich beim Sitzungsstart und mit `/sitzungen`.

Optionen (`userConfig`): `projekt` (fester Projektpfad, Vorgabe leer: das Projekt der geöffneten
Sitzung), `intervall` (Sekunden, 10–600).

Karte: Kopfzeile mit Ampelpunkt und Titel; ein Klick darauf öffnet die Sitzung in der geteilten
Ansicht daneben (Desktop-App, Werkzeug `open_session_in`; für fremde Sitzungen fragt die App
zuerst). Darunter eine Zeile mit Balken, x/y, Uhrzeit des Stands und „✓ fertig“ (nur bei
grüner Ampel ohne „wartet auf“) bzw. „Teilziele erledigt, Abschluss offen“. Erfüllt, Offen
und Probleme als Stichpunkte in Grün, Gelb und Rot. Untersitzungen stecken in der Karte der
Elternsitzung. Das Werkzeug `mcp__sitzungen__stand` liefert dieselbe Liste als Text.
