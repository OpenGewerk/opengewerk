# Bank

Hier stehen die Umsätze der Bankkonten. Zu jedem macht OpenGewerk einen Vorschlag, wie er gebucht wird, und nennt den Grund. Gebucht wird erst mit einem Klick.

## Schritt für Schritt

1. Im Online-Banking den Kontoauszug im Format **CAMT** herunterladen, oft heißt er „CAMT.053“ oder „CAMT.052“. Viele Banken packen ihn in eine ZIP-Datei, auch die liest OpenGewerk.
2. Auf „Kontoauszug einlesen“ klicken und die Datei wählen. Das Konto legt OpenGewerk beim ersten Mal selbst an.
3. Bei jedem Umsatz den Vorschlag prüfen und „Buchen“ klicken. Passt keiner, hilft „Von Hand buchen“.

## Gut zu wissen

- Überschneiden sich zwei Auszüge, kommt ein Umsatz nur einmal hinein. OpenGewerk erkennt ihn an der Nummer, die ihm die Bank gegeben hat. Fehlt sie, zählen Tag, Betrag, Name und Verwendungszweck: Schreibt die Bank später etwas anderes dazu, steht der Umsatz zweimal da, bitte dann einen davon „Ohne Buchung“ stellen. Zwei ganz gleiche Umsätze eines Tages in zwei Dateien zählen ohne Nummer als einer.
- Nennt ein Auszug eine Sammelbuchung als Ganzes und ein anderer ihre einzelnen Teile, bleibt stehen, was zuerst eingelesen wurde.
- Ein Vorschlag kommt zustande, wenn die Nummer der Rechnung oder der Mahnung im Verwendungszweck steht, wenn Name und Betrag passen oder wenn eine Regel greift. Steht „bitte prüfen“ dabei, ist etwas nicht eindeutig: Es passt nur der Betrag, etwas passt mehrfach, oder es ist eine Sammelbuchung mehrerer Zahler.
- Steht die Nummer einer Mahnung dort, schlägt OpenGewerk ihre Rechnungen vor, dazu Gebühr, Zinsen und Pauschale. Hat der Kunde nur die Rechnungen bezahlt, bleibt der Rest der Mahnung offen.
- **Schon gebucht:** Hat jemand die Zahlung vorher von Hand erfasst, schlägt OpenGewerk vor, den Umsatz nur zuzuordnen. So wird nichts doppelt gebucht. Nennt die Bank dabei weder den Kunden noch die Rechnung, steht „bitte prüfen“ dabei, denn zwei Kunden können in derselben Woche denselben Betrag überweisen. Dasselbe gilt, wenn sie nur die offene Rechnung von jemand anderem nennt. Nach dem Storno einer Schlussrechnung mit Barzahlung trägt eine Rückzahlung daraus den Tag des Stornos. Ihr Umsatz wird trotzdem gefunden, auch wenn der Kontoauszug erst danach kommt.
- **Von Hand buchen** geht auf eine offene Rechnung oder auf ein Konto, etwa für Bankgebühren, Steuern oder Privatentnahmen. Mit „Beim nächsten Mal genauso vorschlagen“ wird daraus eine Regel.
- Was Umsatzsteuer enthält, gehört zuerst unter [Eingangsrechnungen](/eingangsrechnungen). Danach passt der Umsatz zur Rechnung.
- **Ohne Buchung** ist für Umsätze, die nichts buchen, etwa Geld von einem eigenen Konto auf ein anderes.
- Geld aus der Kasse: Die Einzahlung aus dem [Kassenbuch](/kassenbuch) schlägt OpenGewerk als Geldtransit vor, jede Zeile für einen Umsatz. Wer so einen Umsatz von Hand auf Geldtransit bucht, sieht die passende Zeile und kann eine andere oder „Keine davon“ wählen.
- Wird eine Zahlung storniert, ist ihr Umsatz wieder offen.
- Acht Jahre nach dem Ende des Jahres, in dem ihn die Bank erstellt hat, steht ein Kontoauszug unter [Datenschutz](/einstellungen/datenschutz) zum Löschen. Ist der Tag nicht bekannt, zählt der Tag des Einlesens; das gilt auch für Auszüge, die schon da waren, bevor es das Löschen gab. Steht eine spätere Buchung darin, zählt deren Tag. Mit dem Auszug gehen seine Umsätze, die Buchungen bleiben. Steht ein Umsatz auf zwei Auszügen, gehört er zu dem, der zuerst eingelesen wurde, und geht mit diesem.
- Eine Rechnung bezahlen kann hier nur, wer außer dem Journal auch Zahlungen erfassen darf. Wer Kundenzahlungen oder Eingangsrechnungen nicht ansehen darf, bekommt dazu keinen Vorschlag und liest bei schon Gebuchtem keinen Namen.
- In der Auskunft an einen Kunden steht ein Umsatz nur, wenn er ganz auf ihn gebucht ist und die Bank genau seinen Namen nennt. Sonst können Name und IBAN von jemand anderem sein, etwa bei einer Überweisung für zwei Kunden, oder wenn jemand für ihn gezahlt hat. Die Zahlung selbst steht immer darin. Heißt der andere genauso, etwa Vater und Sohn, kann OpenGewerk die beiden nicht unterscheiden: Vor dem Weitergeben bitte die Umsätze ansehen. Hat der Kunde doch selbst überwiesen, seine Angaben bitte von Hand ergänzen, etwa wenn er als „Familie Berg“ angelegt ist und die Bank „Thomas Berg“ schreibt.
- Zu den Umsätzen eines gelöschten oder gesperrten Kunden zeigt die Seite weder Namen noch IBAN und Verwendungszweck. Ihre Zuordnung lässt sich deshalb nicht lösen. War sie falsch, die Zahlung oder die Buchung stornieren: Dann ist der Umsatz wieder offen und zeigt die Angaben der Bank, bis er neu gebucht ist. Ist er danach ganz auf andere gebucht, bleiben sie stehen, auf einem Konto oder ohne Buchung nicht. Steht der Name in einer Regel, bleibt er dort: bitte die Regel entfernen.
- Überweist ein gelöschter Kunde noch einmal, obwohl nichts mehr offen ist, das Geld zurücküberweisen und beide Umsätze von Hand auf „Durchlaufende Posten“ buchen (Konto 1590 im SKR03, 1370 im SKR04). Fehlt das Konto noch, legt es jemand mit dem Recht auf die Einstellungen vorher unter [Einstellungen, Kontenrahmen](/einstellungen/kontenrahmen) als eigenes Konto an.
- Im Journal laufen alle Bankkonten über das eine Konto „Bank“.
