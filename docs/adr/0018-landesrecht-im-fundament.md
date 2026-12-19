---
status: angenommen
date: 2026-12-15
decision-makers: Projektleitung OpenGewerk
consulted: Feature-Gliederung v2.110 (1.7, 3.2, 4.9, 5.1), Planungskonzept OpenGewerk Haustechnik (2.3, 10), ADR 0004, ADR 0010, Diskussion #1272
informed: Mitwirkende der Organisation opengewerk
---

# Landesrecht im Fundament

## Kontext und Problemstellung

Beide Anwendungen lesen Recht der Länder. Die Handwerkersoftware zählt Urlaub, Arbeitszeit und Fristen nach den gesetzlichen Feiertagen aller 16 Länder (Paket `holidays`, #288). OpenGewerk Haustechnik schlägt die Prüfung technischer Anlagen in Sonderbauten vor, bisher nur nach dem Recht von Baden-Württemberg, und hat eigene Feiertage, ebenfalls nur für Baden-Württemberg. Beide Pakete hielten dieselbe Art Recht zweimal, in zwei Formaten und mit zwei Ständen.

Am 15.12.2026 hat Moritz entschieden, das Recht der Länder für beide Anwendungen vollständig zu machen, bevor ein zweites Land wie Österreich dazukommt (Antwort auf Diskussion #1272): die Feiertage, die Prüfpflichten aus den Prüfverordnungen und Sonderbauverordnungen, die Rauchwarnmelder der Landesbauordnungen, die Solarpflicht und den Bildungsurlaub, für alle 16 Länder, in einem gemeinsamen Paket im Fundament. Recherchiert und gegengelesen ist alles an den amtlichen Quellen der Länder; die Daten mit Fundstelle stehen in den Paketen selbst.

Daraus folgt die Frage: In welcher Form liegt dieses Recht im Fundament, und was bleibt Sache der Anwendung?

## Entscheidungstreiber

- Eine Quelle für dasselbe Recht: ein Feiertag, eine Prüffrist, eine Wartezeit steht einmal in der Organisation und nicht je Anwendung.
- Das Fundament kennt keine Anwendung (ADR 0010): keinen Datensatz einer Anwendung, keine Rolle, keinen Produktnamen, auch nicht im Text der Daten.
- Recht als Daten, nicht als Code (ADR 0004): jede Angabe mit Fundstelle, Tag des Beginns und, wo das Gesetz endet, Tag des Endes; ein neuer Stand ist eine neue Fassung in einer Datei, die jemand gegen das Gesetz lesen kann.
- Was niemand fachlich geprüft hat, sagt das selbst. Ein Land, das der Pilotbetrieb der Haustechnik abgenommen hat, steht neben 15, die nur gelesen und gegengelesen sind.
- Ein zweites Land wie Österreich soll später eines unter mehreren werden können, ohne dass heute mehr dafür gebaut wird als nötig (Hinweis aus der Sitzung zu #1272).

## Betrachtete Optionen

1. Jede Anwendung hält ihr Landesrecht selbst, die Haustechnik im Format ihres Katalogs, die Handwerkersoftware als Regelpaket.
2. Das Fundament hält nur Regeldatensätze (`RuleRecord`, ein Schlüssel, ein Wert); was eine Prüfpflicht ist, beschreibt jede Anwendung.
3. Das Fundament hält das Landesrecht als eigene, geprüfte Datensätze je Thema, mit einem Wortschatz, der kein Wort einer Anwendung braucht; jede Anwendung bildet ihn auf ihre eigenen Datensätze ab.

## Entscheidung

Gewählt: **Option 3**. Option 1 ist der Zustand, den die Entscheidung vom 15.12.2026 beendet. Option 2 passt für Feiertage, die schon heute Regeldatensätze sind, aber nicht für eine Prüfpflicht: deren Inhalt ist eine Liste von Anlagen mit je eigener Frist und eigenem Prüfer in einer Liste von Gebäudearten mit eigenen Schwellen, und in Schlüssel und Werte zerlegt könnte niemand sie mehr gegen die Verordnung lesen.

- **In `platform-domain`** (`rules/state-law.ts` und `rules/state-law/*.json`): fünf Pakete. `holidays` sind die Feiertage als Regeldatensätze wie bisher, unverändert aus der Handwerkersoftware herübergezogen. `state-inspections`, `state-smoke-alarms`, `state-solar` und `state-education-leave` sind Einträge je Land mit Schlüssel, Land, Gültigkeit, Fundstelle, Gesetz, Notiz und dem Vermerk `reviewed`, dazu die Felder ihres Themas.
- **Ein Eintrag gilt ab einem Tag bis zu einem Tag**, wie ein Regeldatensatz. Zwei Fassungen desselben Schlüssels im selben Land dürfen sich nicht überschneiden; so wechselt Niedersachsen am 01.09.2026 den Prüfer und am 01.01.2027 das Gesetz über die Bildungszeit, und Hessen und Bayern enden mit ihren Verordnungen. `inForce` gibt die Einträge eines Landes an einem Tag.
- **Der Wortschatz ist der des Bauordnungsrechts und des Arbeitsrechts**, nicht der einer Anwendung: Gebäudearten nach den Sonderbauten der Musterbauordnung, Anlagen nach den Prüfverordnungen, Prüfer nach Prüfsachverständigen, anerkannten Sachverständigen und Sachkundigen. Schwellen, unter denen eine Gebäudeart herausfällt, stehen als Text, weil nur wer das Gebäude kennt, sagen kann, ob es sie erreicht.
- **Geprüft wird beim Laden.** `stateLawOf` lehnt einen falschen Eintrag mit Paket, Schlüssel und Grund ab, bevor eine Anwendung ihn liest: unbekanntes Land, Art oder Anlage, Ende vor Beginn, eine fehlende Fundstelle, sich überschneidende Fassungen, Felder, die nicht zum Anlass passen. `shippedStateLaw` ist das geprüfte Recht, das ausgeliefert wird.
- **Was ein Text des Fundaments nicht sagen darf, gilt auch für die Daten.** Der Pakettest von `platform-domain` liest seit diesem ADR auch die JSON-Dateien.
- **Die Anwendung entscheidet, was sie daraus macht.** Die Handwerkersoftware liest die Feiertage über den Hauptindex des Pakets (`stateHolidays`); der Rest des Landesrechts hat einen eigenen Einstieg, `@opengewerk/platform-domain/state-law`, damit eine Anwendung, die nur Tage zählt, ihn weder lädt noch prüft. Die Oberflächen für Prüfvorschläge am Objekt, Bildungsurlaub und Solarhinweis baut die Handwerkersoftware in eigenen Issues; die Haustechnik bildet die Prüfpflichten auf ihre Anlagenarten und Gebäudearten ab und übernimmt Feiertage und Rauchwarnmelder in ihren Katalog.
- **Ein Ende wird angekündigt.** Der Workflow "Regelpakete erneuern" legt dreißig Tage vor dem Ende der letzten Fassung eines Eintrags ein Issue an, damit jemand im Gesetzblatt nachsieht, ob die Vorschrift verlängert, ersetzt oder ausgelaufen ist.
- **Das Land bleibt `FederalState`.** `nationwide = 'DE'` und die Liste der Länder bleiben, wie sie sind; ein zweites Land bekommt seinen Geltungsbereich mit dem ADR zu Österreich.

### Konsequenzen

- Gut, weil dasselbe Recht einmal in der Organisation steht und beide Anwendungen nach demselben Stand zählen und vorschlagen.
- Gut, weil ein Fehler in einem Paket beim Laden auffällt und nicht erst bei einer Frage.
- Gut, weil der Vermerk `reviewed` sichtbar macht, was nur gelesen und was fachlich abgenommen ist; eine Anwendung kann es so anzeigen.
- Schlecht, weil eine Änderung am Landesrecht jetzt das Fundament ändert und die Haustechnik ihr Submodul anheben muss, um sie zu bekommen.
- Schlecht, weil die Schwellen als Text keine Auswertung erlauben; eine Anwendung kann sie nur zeigen.

### Bestätigung

Die Tests in `platform-domain` halten fest, dass jedes Land Feiertage, eine Prüfpflicht und Rauchwarnmelder hat, welche Länder eine Solarpflicht und einen Bildungsurlaub haben, dass eine Fassung zu ihrem Tag gilt, und dass die Prüfungen beim Laden einen falschen Eintrag ablehnen. Gegenproben haben die Prüfungen, an denen ein Fehler eine falsche Antwort gäbe statt eines Absturzes: Land, Schlüssel, Gebäudeart und Anlage, Schwelle, Frist, Anteil, sich überschneidende Fassungen und die Felder, die nur zu einem Anlass oder einer Fiktion gehören. Der Pakettest hält die Wörter einer Anwendung aus den Daten.

## Mehr Informationen

Die Recherche mit Fundstellen, Gegenrecherche und Zusammenfassung lag während des Baus außerhalb des Repositories; was davon zählt, steht in den Notizen der Pakete. Gebaut mit #1292. Die Oberflächen der Handwerkersoftware kommen mit #1293 (Prüfvorschlag und Rauchwarnmelder am Objekt), #1294 (Bildungsurlaub) und #1295 (Solarhinweis im Angebot). Die fachliche Abnahme der Länder ohne Abnahme folgt mit #1296; Sachsen wird mit #1297 am amtlichen Portal gegengelesen, sobald REVOSax wieder ausliefert.
