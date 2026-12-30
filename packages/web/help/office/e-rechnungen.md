# E-Rechnungen

Hier liegen die E-Rechnungen, die andere dem Betrieb schreiben: Lieferanten, Dienstleister, Stadtwerke. Seit 2025 muss jeder Betrieb in Deutschland sie annehmen können. OpenGewerk liest sie, prüft sie und bewahrt die Datei so auf, wie sie angekommen ist.

## Schritt für Schritt

1. Mit „E-Rechnung aufnehmen“ die Datei wählen, auch mehrere auf einmal: eine XRechnung als XML oder ein ZUGFeRD-PDF. Jede Datei geht mit ihren Anhängen durch den Virenscanner, wenn auf dieser Instanz einer läuft, und wird dann geprüft.
2. Die Rechnung in der Liste öffnen. Sie steht dort in lesbarer Form mit Positionen, Steuern, Summen und Bankverbindung. Alles kommt aus der Datei, eingetippt wird nichts.
3. Steht bei „Prüfung“ ein Befund, dem Rechnungssteller Nummer und Satz schicken und um eine berichtigte Rechnung bitten. Die Nummer, zum Beispiel BR-CO-15, ist die der Norm, jedes Prüfprogramm kennt sie. Steht dort „Schema“, ist die Datei falsch aufgebaut, und die Meldung dazu ist auf Englisch.
4. Mit „Als Eingangsrechnung erfassen“ wird sie zur Rechnung, die der Betrieb bezahlt. Die Werte der Datei stehen schon im Formular; wie es weitergeht, steht unter [Eingangsrechnungen](/eingangsrechnungen).

## Gut zu wissen

- Das Original ist die Rechnung, nicht die Ansicht. Es lässt sich mit „Original herunterladen“ holen, Byte für Byte wie empfangen; die Prüfsumme (SHA-256) steht unter „Angaben“. Ändern oder löschen lässt sich eine aufgenommene Rechnung nicht.
- Auch eine Rechnung mit Befund wird aufbewahrt, denn sie ist angekommen. Nicht aufgenommen wird eine Datei, in der keine E-Rechnung steckt, etwa ein gewöhnliches PDF, ein Lieferschein oder ZUGFeRD in der alten Fassung 1.0. Der Grund steht über der Liste.
- Dieselbe Datei ein zweites Mal aufzunehmen schadet nicht: OpenGewerk erkennt sie und zeigt die vorhandene. Kommt dieselbe Rechnung als andere Datei, einmal als XML und einmal als PDF, steht an beiden ein Hinweis auf die andere.
- Geprüft werden die Pflichtangaben, die Summen und die Steuern nach EN 16931, bei einer XRechnung dazu die deutschen Regeln. Ob die Ware kam und der Preis stimmt, prüft das Büro.
- Was der Rechnungssteller in die Datei gelegt hat, zum Beispiel einen Lieferschein, steht unter „Anhänge“.
- Mit einem [Rechnungspostfach](/einstellungen/rechnungspostfach) kommen E-Rechnungen von selbst hierher. Ein einfaches PDF aus dem Postfach steht über der Liste und wartet auf „Erfassen“ oder „Weglegen“.
