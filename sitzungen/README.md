# sitzungen

Seitenbereich „Sitzungen“ für Claude Code (Desktop-App, im Terminal als Textliste): was wartet
auf dich, was läuft, was ist fertig, für alle Sitzungen des geöffneten Projekts.

Drei Quellen werden zusammengeführt:

- **Sitzungsliste der Desktop-App**: arbeitet, wartet auf Eingabe, ruht, archiviert, welche
  Sitzung welche gestartet hat. Ihr Zustand geht vor, wenn die Statusdatei etwas anderes sagt.
- **Statusdateien** `<Projekt>/.analysis/sitzungen/*.md`, die Sitzungen nach dem Skill
  `sitzungsstatus` schreiben, dazu die aus den Worktrees unter `.claude/worktrees` (bei gleichem
  Namen zählt die neuere): Fortschritt, nächster Schritt, Erfüllt, Offen, Probleme. Was im
  Unterordner `archiv` liegt, erscheint nicht.
- **Selbstmeldungen laufender Sitzungen**: Ziel (`/goal`), aktuelle Aufgabe, Unteragenten. So
  zeigt auch ein stundenlanger Lauf ohne neue Statusdatei, woran er gerade ist. Agenten aus
  Workflows zählt die Schnittstelle nicht mit. Die Meldungen liegen im Speicher der Mod auf
  diesem Rechner; eine Sitzung meldet sich, sobald sie mit dieser Fassung gestartet ist.

Reihenfolge: Problem, Wartet auf dich, Läuft, Offen; zugeklappt darunter Fertig, Alte ohne
Zuordnung und Ruhende ohne Statusdatei. Untersitzungen stehen unter ihrer Elternsitzung; wartet
eine auf dich oder hat ein Problem, steht sie zusätzlich oben. Statusdateien archivierter oder
gelöschter Sitzungen werden ausgeblendet, nicht gelöscht.

Ein Klick auf den Titel öffnet die Sitzung in der geteilten Ansicht daneben, „Details“ zeigt
Erfüllt, Offen und Probleme. Der Bereich aktualisiert sich alle 30 s (Option `intervall`) und bei
jedem Zustandswechsel. Er öffnet sich beim Start einer Hauptsitzung, wenn das Projekt
Statusdateien hat, und jederzeit mit `/sitzungen`. Das Werkzeug `mcp__sitzungen__stand` liefert
dieselbe Übersicht als Text.

Ohne Desktop-App (Terminal) gibt es keine Sitzungsliste; dann zählen nur die Statusdateien.

Optionen (`userConfig`): `projekt` (fester Projektpfad, Vorgabe leer: das Projekt der geöffneten
Sitzung), `intervall` (Sekunden, 10–600).
