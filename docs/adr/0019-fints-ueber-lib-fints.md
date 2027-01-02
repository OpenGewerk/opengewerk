---
status: angenommen
date: 2027-01-02
decision-makers: Projektleitung OpenGewerk
consulted: Feature-Gliederung v2.141, ADR 0009, Issue #1461
informed: Mitwirkende der Organisation opengewerk
---

# FinTS über lib-fints

## Kontext und Problemstellung

OpenGewerk liest Kontoauszüge im Format CAMT ein (#333), die jemand vorher bei der Bank heruntergeladen hat. Der nächste Schritt ist, die Umsätze selbst zu holen (#1461). Deutsche Banken und Sparkassen bieten dafür FinTS 3.0 an: Segmente in einem eigenen Textformat, in Base64 über HTTPS, in Dialogen mit Anmeldung, PIN und Freigabe.

Daraus folgt die Frage: Womit spricht OpenGewerk FinTS, und wie weit reicht diese Abhängigkeit in den Code?

## Entscheidungstreiber

- Wer eine Instanz betreibt, soll keinen weiteren Dienst brauchen und keinem Dritten seine Umsätze geben.
- Die Dateien der Bank sollen unverändert ankommen, damit derselbe Leser, dieselben Grenzen und dasselbe Archiv gelten wie beim eingelesenen Kontoauszug.
- PIN und Anmeldename dürfen weder in ein Log des Servers noch in eine Fehlermeldung geraten, auch dann nicht, wenn die Bank sie in ihrer Antwort wiederholt. Im Änderungsprotokoll der Datenbank steht die PIN ebenfalls nicht, der Anmeldename dagegen schon, wie jeder Wert des Bankzugangs; wer das Protokoll in OpenGewerk liest, sieht nur, dass er gesetzt wurde.
- Eine abgelehnte PIN soll nicht noch einmal gesendet werden, und nach zwei Abrufen mit unklarem Ausgang soll Schluss sein. Nach wenigen Versuchen sperrt die Bank den Zugang des Betriebs.
- Die Lizenz muss zur AGPL-3.0 passen.
- Was wenig gepflegt ist, muss sich austauschen lassen.

## Betrachtete Optionen

1. `lib-fints` in TypeScript, im Server von OpenGewerk.
2. `hbci4java` als eigener Dienst neben dem Server.
3. FinTS selbst schreiben.
4. Ein Anbieter für Kontoinformationen, der die Umsätze über seine Schnittstelle liefert.

## Entscheidung

Gewählt: **Option 1**. Option 2 braucht einen weiteren Container mit einer Java-Laufzeit, der die PIN ebenfalls sieht. Option 3 kostet am meisten und bringt die Fehler zurück, die eine Bibliothek schon hinter sich hat. Option 4 gibt die Umsätze des Betriebs an einen Dritten.

- **Genau eine Fassung.** In `packages/server/package.json` steht `1.7.0` ohne `^`. Eine neue Fassung ist eine bewusste Änderung mit einem Blick in den Quelltext und den Tests gegen die Übungsbank.
- **Eine Datei kennt die Bibliothek**, `packages/server/src/bank/fetching/fints.ts`. Hinaus gehen nur die Dateien der Bank oder eine Art von Ausgang mit den Codes der Bank, nie ein Satz der Bank und nie ein Fehler der Bibliothek.
- **OpenGewerk schickt die Nachrichten selbst.** Die Bibliothek schreibt und liest sie, der Weg zur Bank ist eine eigene Klasse auf ihrem `HttpClient`. Die Bibliothek sagt nämlich nicht, ob keine Antwort kam oder eine, die sie nicht lesen konnte, und behält deren Codes für sich. Eingesetzt wird die Klasse an einer Stelle, die die Bibliothek nicht nach außen gibt (`currentDialog`). Das ist nur mit der festen Fassung vertretbar, und Tests werden rot, wenn die Stelle fehlt.
- **Hat die Bank eine PIN abgelehnt, geht dieselbe PIN nicht noch einmal hinaus**, bis auf einen seltenen Fall (siehe unten). Es sperrt ein Code zur PIN irgendwo in der Antwort, auch neben dem Wunsch nach einer Freigabe, und bei der ersten Anmeldung jeder Fehler außer 9075. Die Sammelcodes 9000, 9050 und 9800 zählen neben 9075 nicht. Ein Code zur PIN ist auch einer zur Signatur oder zu einer Sperre, denn bei PIN/TAN unterschreibt die PIN. Vorsorglich sperrt eine Antwort auf eine Anmeldung mit HTTP 200, die als FinTS-Nachricht beginnt (`HNHBK`) und sich nicht lesen lässt. Eine Webseite, ein HTTP-Fehler ohne Code der Bank oder gar keine Antwort zählt als unklar (siehe unten). Nach einem Code zur PIN geht auch im selben Abruf nichts mehr hinaus.
- **Direkt vor der ersten Nachricht mit PIN steht in der Datenbank, dass eine Anmeldung offen ist** (`login_open`), und zwar, bis die Bank die letzte Anmeldung angenommen hat. Lässt es sich nicht schreiben, geht nichts hinaus. Stürzt der Server vorher ab, bleibt es stehen, und der Zugang gilt als gesperrt, bis jemand eine PIN speichert. Kann die Datenbank das Ende eines Abrufs nicht annehmen, merkt der Server es sich und schreibt es nach.
- **OpenGewerk zählt nach, ob alle Dokumente angekommen sind.** Die Bibliothek liest höchstens 99 je Segment und lässt den Rest ohne Meldung weg, ebenso ein Umsatzsegment in einer Version, die sie nicht kennt. Weicht die Zahl der gelieferten Dokumente von der in der Antwort ab, gilt die Antwort als nicht lesbar, und nichts davon wird übernommen.
- **Die Verbindung ist eine eigene**, `packages/server/src/bank/fetching/post.ts`: genau eine je Nachricht, TLS ab 1.2 mit geprüftem Zertifikat, keine Umleitung, kein Proxy aus der Umgebung, eine Grenze für Zeit und Größe.
- **Auch Umleitungen der Bank auf eine andere Adresse im Protokoll bleiben aus** (`followBankEndpoint`).
- **Der CAMT-Leser bleibt der eigene.** `lib-fints` bringt mit `fast-xml-parser` einen zweiten XML-Leser mit, für den die Grenzen von OpenGewerk nicht gelten. OpenGewerk nimmt nur die unveränderten Bytes und liest sie selbst.

### Konsequenzen

- Gut, weil der Abruf im selben Prozess läuft und niemand außer der Bank beteiligt ist.
- Gut, weil ein abgerufenes Dokument denselben Weg nimmt wie ein hochgeladenes, samt Virenscanner und Archiv.
- Gut, weil sich die Bibliothek ersetzen lässt, ohne dass Route, Tabelle oder Seite davon wissen.
- Schlecht, weil hinter `lib-fints` im Wesentlichen ein Entwickler steht. Hört er auf, muss OpenGewerk die Fassung selbst pflegen oder wechseln.
- Schlecht, weil acht weitere Pakete mitkommen, darunter der zweite XML-Leser, der Antworten der Bank trotzdem zu sehen bekommt. Er liest sie im Serverprozess, bevor Größengrenze und Virenscanner greifen, und ein präpariertes Dokument kann ihn lange beschäftigen. Bevor OpenGewerk eine echte Bank fragt, braucht das eine eigene Grenze (#1462).
- Schlecht, weil ein Absturz während der Anmeldung sperrt, obwohl die PIN vielleicht stimmt.
- Schlecht, weil zwei Störungen hintereinander sperren, auch wenn die PIN stimmt.
- Schlecht, weil ein Abruf auch dann nichts bringt, wenn nur die Frage nach den Konten ohne Antwort bleibt. Die Umsätze ließen sich auch ohne sie holen, aber nur mit weiteren Nachrichten mit PIN.
- Schlecht, weil eine Bank, die auf die Frage ohne PIN nie antwortet, nach einer Störung erst mit einer neu gespeicherten PIN wieder gefragt wird. Ob es solche Banken gibt, ist nicht bekannt.
- Schlecht, weil Umsätze doppelt ankommen können: Erkannt werden sie an der Nummer der Bank. Vergibt eine Bank bei jedem Abruf neue Nummern, kommen die letzten zehn Tage vor dem vorigen Abruf jedes Mal noch einmal. Ob es solche Banken gibt, ist nicht bekannt.
- Schlecht, weil ein Umsatz fehlen kann, wenn die Bank keine Nummern vergibt: Stehen zwei gleiche Umsätze eines Tages in zwei Dokumenten desselben Abrufs, kommt nur einer an. Der Vergleich mit dem Saldo merkt es nicht, weil er je Dokument rechnet.
- Schlecht, weil eine Bank nur eine begrenzte Zeit zurück Auskunft gibt. Liegt der Starttag oder der letzte Abruf davor, fehlen Tage, die kein späterer Abruf bringt. Die Seite nennt sie (`missing_from`, `missing_until`), bis jemand sagt, dass sie eingelesen sind. OpenGewerk schließt das nicht selbst aus einem Kontoauszug, weil nicht jeder nennt, welche Tage er umfasst, und ein Tag ohne Umsatz aussieht wie einer, der fehlt.
- Schlecht, weil kein Abruf möglich ist, wo der Server nur über einen Proxy ins Internet kommt.
- Schlecht, weil eine Installation eine eigene Registrierungsnummer für das Produkt braucht, die es noch nicht gibt.

Die Lizenz LGPL-2.1-or-later erlaubt die Verwendung in einem Programm unter AGPL-3.0. Die Bibliothek wird unverändert und als eigenes Paket geladen.

### Anmeldung ohne Antwort

Bleibt nach dem Senden die Antwort aus, weiß niemand, ob die Bank die PIN abgelehnt hat. Deshalb zählt `unclear_tries` die Abrufe hintereinander, bei denen eine Nachricht mit PIN ohne klare Antwort blieb. Bei zwei ist der Zugang gesperrt, bis jemand eine PIN speichert.

- **Gezählt werden Abrufe, nicht Nachrichten.** Ein Abruf, der klappt, schickt die PIN in jeder seiner Nachrichten, meist sechs. Nach der ersten unklaren Antwort geht in diesem Abruf keine weitere hinaus, auch kein Abmelden. Je gespeicherter PIN bleiben so höchstens zwei Nachrichten hintereinander ohne klare Antwort, das Abmelden ausgenommen. Lehnt die Bank nur die Frage nach den Konten ab, ohne einen Code zur PIN, läuft der Abruf weiter, denn manche Banken tun das auch bei richtiger PIN. Meint eine Bank damit doch die PIN, geht sie in diesem Abruf noch einmal hinaus; bei zwei Abrufen bleibt es.
- **Als gesendet gilt alles, was nicht sicher hier geblieben ist.** `post.ts` übergibt die Nachricht erst, wenn die Verbindung steht und das Zertifikat geprüft ist. Nur was davor scheitert, zählt nicht.
- **Auf null geht der Zähler erst, wenn die Bank auf die Umsatzabfrage klar geantwortet hat.** Ein Fehlercode, den OpenGewerk nicht kennt, ist keine klare Antwort. Jede Nachricht trägt die PIN, und wann eine Bank sie prüft, ist ihre Sache. Endet ein Abruf vorher mit einer klaren Antwort, etwa mit einer Freigabe oder einem unbekannten Konto, bleibt der Zähler, wie er war.
- **Angenommen ist eine Anmeldung nur mit einem Zeichen dafür**, dem Code 0020 oder 3920, ohne Fehler und ohne unbekannte Warnung zum Benutzer daneben.
- **Ein Abmelden ohne Antwort zählt nicht**, wenn die Bank die PIN in diesem Abruf angenommen hat.
- **Vor dem zweiten Versuch fragt OpenGewerk ohne PIN**, ob die Bank da ist. FinTS kennt dafür einen Dialog ohne Kunden. Antwortet sie nicht, geht die PIN nicht hinaus. So sperrt eine Wartung über Stunden niemanden.
- **Die Seite warnt**, solange der nächste unklare Versuch sperrt.
- **Bis eine PIN eingegeben werden kann (#1462), fragt der Server nur 127.0.0.1**, gleich welche Regel ihm gegeben wird. Ein gesperrter Betrieb käme sonst nicht mehr frei.

**Was bleibt:** Lehnt die Bank die PIN erst bei der Umsatzabfrage ab, nimmt die Datenbank das nicht an und stürzt der Server ab, bevor er es nachschreibt, dann ist die Ablehnung verloren. Dieselbe PIN geht dann noch in einem Abruf hinaus. Mehr werden es nicht, weil der erste schon als unklar gezählt ist.

### Bestätigung

Die Tests sprechen über das Netz mit einer Übungsbank, die FinTS eigenständig umsetzt und `lib-fints` nicht verwendet. Sie halten fest, dass die Dateien Byte für Byte ankommen, dass nach einer gespeicherten Ablehnung keine weitere Anmeldung hinausgeht und dass die PIN in keiner Antwort, keinem Protokoll und keiner Zeile der Datenbank steht. Zufällige Folgen aus Klick, Schweigen, Ablehnung, Absturz und Datenbankausfall zählen nach, dass höchstens zwei Nachrichten mit einer falschen PIN bei einer Bank ankommen, die sie prüft, gleich ob sie das ab der ersten Anmeldung tut, ab der Frage nach den Konten, ab der zweiten Anmeldung oder erst bei den Umsätzen. Eine echte Bank hat noch niemand gefragt.

## Mehr Informationen

Quelltext der Bibliothek: <https://github.com/robocode13/lib-fints>. In einer Installation ist der Abruf noch nicht erreichbar; Einrichtung des Zugangs und Freigabe in der App der Bank folgen mit #1462.
