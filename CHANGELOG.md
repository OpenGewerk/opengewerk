# Änderungsprotokoll

Alle nennenswerten Änderungen an diesem Projekt werden in dieser Datei festgehalten.

Das Format orientiert sich an [Keep a Changelog](https://keepachangelog.com/de/1.1.0/),
die Versionsnummern folgen der [Semantischen Versionierung](https://semver.org/lang/de/).

## [Unreleased]

### Hinzugefügt

- Umsätze mit einem Knopf von der Bank holen, vorerst nur in der Vorschau (#1461). Unter „Buchhaltung“, „Bank“ holt
  „Jetzt abrufen“ die gebuchten Umsätze über FinTS und nennt danach, wann abgerufen wurde und wie viele neu sind. Was
  schon da ist, auch aus einem eingelesenen Kontoauszug, erkennt OpenGewerk an der Nummer der Bank und übernimmt es
  nicht noch einmal. Ausnahme: Vergibt eine Bank bei jedem Abruf neue Nummern, kommen die Umsätze der letzten zehn Tage
  vor dem vorigen Abruf jedes Mal noch einmal. Ob es solche Banken gibt, zeigt erst der Test mit einem echten Konto.
  Vergibt eine Bank gar keine Nummern, kommt von zwei gleichen Umsätzen eines Tages nur einer an, wenn sie in zwei
  Dokumenten stehen.
  Lehnt die Bank die Anmeldung ab, versucht es OpenGewerk nicht noch einmal, damit die Bank den Zugang nicht sperrt.
  Bleibt eine klare Antwort aus, nachdem die PIN hinausging, endet der Abruf, und die Seite warnt: Geht es beim nächsten
  Mal wieder so aus, ist der Abruf gesperrt, bis eine neue PIN gespeichert ist. Bringt ein Abruf nichts, nennt die Seite
  den Grund und was jetzt zu tun ist: Bank nicht erreichbar, keine Antwort, Anmeldung abgelehnt, Freigabe verlangt, kein
  CAMT oder Antwort nicht lesbar. Läuft schon ein Abruf, sagt sie auch das. Gibt die Bank Umsätze nicht so weit zurück
  heraus, wie es nötig wäre, nennt die Seite die fehlenden Tage und bittet um einen Kontoauszug dafür. Der Hinweis
  bleibt auch nach weiteren Abrufen, bis jemand auf „Ist eingelesen“ klickt. Kein Umsatz ändert sich dabei.
  Einschränkung: In einer Installation gibt es den Knopf noch nicht, denn es fehlen die Einrichtung des Zugangs und die
  Freigabe in der App der Bank; die Vorschau fragt nur eine erfundene Übungsbank. Warum: Den Kontoauszug bei der Bank
  herunterzuladen und hier einzulesen sind jeden Tag dieselben Handgriffe. Die Migration 0223 bringt eine Tabelle.
- Rechnungen und Mahnungen sagen, welche Nummer der Kunde bei der Überweisung angeben soll (#1466), und tragen einen
  QR-Code dafür (#1468). Scannt der Kunde ihn mit der App seiner Bank, sind Empfänger, IBAN, Betrag und Nummer schon
  eingetragen. Die E-Rechnung nennt dieselbe Nummer im Feld für den Verwendungszweck (BT-83). Warum: Steht die Nummer
  im Verwendungszweck, findet der Bankabgleich die Zahlung, und bisher sagte die Rechnung nur, bis wann zu zahlen ist.
  Zur Nummer einer Mahnung schlägt er jetzt ihre Rechnungen vor, mit Gebühr und Zinsen. Den QR-Code gibt es nur mit
  einer IBAN aus dem SEPA-Raum im Briefkopf, außerhalb des Europäischen Wirtschaftsraums nur mit der BIC; ausschalten
  lässt er sich unter „Einstellungen“, „Zahlungsziel“. Schon festgeschriebene Belege ändern sich nicht. Migration 0220.
- Datenzugriff für die Betriebsprüfung (#345). Unter „Buchhaltung“, „Betriebsprüfung“ legen Inhaber oder Buchhaltung den
  Prüfungszeitraum an und laden die steuerlichen Daten dieser Tage als ZIP-Datei herunter: Journal, Konten, Rechnungen,
  Mahnungen, Zahlungen, Kassenbuch, offene Posten, Kunden und Lieferanten, mit einer Beschreibung nach dem Standard der
  Finanzverwaltung und deren amtlichem Dokumenttyp (#1339). Will der Prüfer selbst lesen, bekommt er einen Zugang mit
  der neuen Rolle „Betriebsprüfung“. Er sieht dieselben Tabellen, nur diesen Zeitraum und nur bis zu einem festen Tag,
  und jede Abfrage wird protokolliert. Warum: Das Finanzamt darf diesen Zugriff verlangen (§ 147 Abs. 6 AO), und bisher
  ließ er sich nicht geben. Einschränkung: Eingelesen hat die Dateien noch kein Prüfprogramm. Migration 0215.
- Verfahrensdokumentation (#346). Unter „Einstellungen“, „Verfahrensdokumentation“ beschreibt OpenGewerk, wie der
  Betrieb Belege und Buchungen macht, wer was darf, welche Einstellungen gelten und wie lange alles aufbewahrt wird.
  Warum: Die GoBD verlangen so eine Beschreibung, und in kleinen Betrieben fehlt sie oft. Sie entsteht aus den
  Einstellungen und nennt nur, was der Betrieb nutzt. Vier Texte schreibt er selbst: Belege auf Papier, Kontrollen,
  andere Programme und der Betrieb des Servers. Jeden Tag vergleicht OpenGewerk den Text mit der letzten Fassung und
  legt bei einer Änderung eine neue an. Alte Fassungen bleiben als PDF abrufbar und lassen sich nicht ändern.
  Einschränkung: Eine Steuerberatung hat den Text noch nicht geprüft. Migration 0216.
- Rechnungspostfach (#339). Unter „Einstellungen“, „Rechnungspostfach“ trägt der Inhaber ein Postfach wie
  rechnung@betrieb.de ein, und OpenGewerk sieht alle fünf Minuten nach. Eine E-Rechnung kommt zu den E-Rechnungen, ein
  einfaches PDF wartet dort, bis es jemand erfasst oder weglegt. Warum: Viele Lieferanten schicken ihre Rechnung per
  E-Mail, und bisher musste jemand jeden Anhang herunterladen und wieder hochladen. Läuft der Virenscanner, prüft er
  jede Datei vorher. Im Postfach wird nichts gelöscht oder verschoben. Das Passwort liegt versiegelt in der Datenbank.
  Einschränkung: Angemeldet wird mit Benutzername und Passwort; Microsoft 365 lässt das nicht mehr zu, dort hilft eine
  Weiterleitung in ein anderes Postfach. Neu dazu kommen die Pakete `imapflow` und `postal-mime`. Migration 0217.
- Kanzlei verbinden (#351, #352). Arbeitet die Kanzlei mit OpenGewerk Kanzlei, lädt der Inhaber sie unter
  „Einstellungen“, „Steuerberater“ mit einem Code ein und legt fest, was sie sehen darf: Journal und offene Posten,
  Belege, Monate und Voranmeldung. Der Code gilt einmal und einen Tag. Geänderte Freigaben und „Trennen“ wirken sofort,
  und was sie abgerufen hat, steht im Zugriffsprotokoll. Warum: Die Kanzlei soll direkt in der Buchhaltung des Betriebs
  lesen, ohne dass jemand Dateien verschickt, und die Daten bleiben beim Betrieb. Grundlage ist der Vertrag aus
  `opengewerk-api-spec` in Fassung 0.8.0; seine Konformitätstests laufen in der CI. Einschränkung: Rückfragen und
  Buchungsvorschläge der Kanzlei kommen mit Phase 3b, und Guthaben von Kunden stehen noch nicht unter den offenen
  Posten, ebenso wenig Forderungen aus einer Rückzahlung (#1512). Migration 0219.
- Import und Export der Stammdaten (#349). Unter „Einstellungen“, „Import und Export“ kommen Kunden, Objekte,
  Ansprechpartner, Anlagen und Artikel aus Excel oder CSV herein. Warum: Wer von einem anderen Programm kommt, hat
  seine Kunden und Artikel als Liste und musste bisher jeden Eintrag abtippen. Bekannte Spalten erkennt OpenGewerk
  selbst, und eine Vorschau zeigt vorher, was neu ist, was es wohl schon gibt und welche Zeile warum nicht geht.
  Übernommen wird alles oder nichts. Dieselben Listen gibt es zum Mitnehmen, und sie lassen sich wieder einlesen, auch
  wenn zwei Kunden gleich heißen: Dann entscheidet die Anschrift. Auch beim Anlegen eines Kunden steht jetzt ein
  Hinweis, wenn es ihn wohl schon gibt. Die Vorlagen für den Proxy (`docker/proxy/apache.conf`,
  `docker/proxy/nginx.conf`) lassen Tabellen über 2 MB durch; wer sie übernommen hat, zieht die geänderte Zeile nach.
  Einschränkung: Zwei vorhandene Kunden lassen sich nicht zusammenführen, und eine Zeile mit mehr als 2.000 Zeichen in
  den Notizen wird abgelehnt. Ein Blatt fasst beim Einlesen 10.000 Zeilen; eine längere Liste muss vorher geteilt
  werden, auf mehrere Blätter oder, wenn sie für eine Datei zu groß ist, auf mehrere Dateien.
- Kontoauszüge löschen, sobald sie nicht mehr aufzubewahren sind (#1331). Acht Jahre nach dem Ende des Jahres, in dem
  die Bank sie erstellt hat, stehen sie unter „Einstellungen“, „Datenschutz“ zum Löschen, auf Wunsch gehen sie von
  selbst. Warum: Auf einem Kontoauszug stehen Namen, Kontonummern, Löhne und Privates, und einen Weg, das wieder
  loszuwerden, gab es nicht. Mit dem Auszug gehen seine Datei und seine Umsätze, im Änderungsprotokoll wird er
  geschwärzt, und die Buchungen im Journal bleiben. Löschkonzept und Verzeichnis der Verarbeitungstätigkeiten nennen
  Kontoauszüge jetzt. Bei einem Auszug, der schon vor dem Update eingelesen war, zählt der Tag des Einlesens, bei einer
  späteren Buchung darin deren Tag. Im Änderungsprotokoll steht ein neuer Auszug als ein Eintrag und nicht mehr mit
  jedem Wert seiner Umsätze: Die stehen unter „Bank“, und Löschen hielt sonst bei tausenden Umsätzen minutenlang alle
  anderen auf. Migration 0213.

### Geändert

- Das Security-Review startet nur noch über `pull_request` (#1526). Warum: GitHub sperrt `pull_request_target` in
  öffentlichen Repositories seit Dezember, und jeder Push an einen Pull Request hinterließ deshalb unter „Actions“
  einen roten Lauf, der gar nicht erst begann. An den Reviews ändert sich nichts: Pull Requests von außen und von
  Dependabot werden wie bisher vor dem Merge lokal geprüft.
- OpenGewerk duzt die Leute im Betrieb jetzt überall (#1481). Warum: Die meisten Texte sagten schon „du“, ein Teil der
  Anmeldung, der Baustelle, der Hilfe und der Fehlermeldungen aber noch „Sie“. Umgestellt sind auch die E-Mails zum
  eigenen Zugang, etwa Einladung und neues Passwort. Was ein Kunde liest, siezt weiterhin: Belege, Mahnungen, E-Mails
  an Kunden, Auskünfte und die Seiten, die er auf dem Gerät unterschreibt. Nur über der Unterschrift im Prüfprotokoll
  steht jetzt ein Satz ohne Anrede, weil dort auch Leute aus dem Betrieb unterschreiben. Eine Prüfung in der CI lehnt
  die falsche Anrede ab, soweit sie sich am Satz erkennen lässt.
- Lohnvorbereitung und Lohnabrechnung rechnen auch nach vielen Jahren mit Zeiteinträgen zügig (#1353). Warum: Für die
  Frist von drei Monaten an einem Ort lasen sie jeden Besuch, den es je gab, und gingen ihn für jeden Monat neu durch,
  den die Abrechnung nachrechnet. Jetzt zählt je Person und Ort nur, was nach der letzten Unterbrechung von mehr als
  vier Wochen kam, denn damit beginnt die Frist neu. An den Beträgen ändert sich nichts. Bei zehn Personen und acht
  Jahren ging die Zeit für einen Monat von 0,6 auf 0,3 Sekunden zurück, für 13 Monate von gut 2 auf 1,1.
- CodeRabbit prüft Pull Requests von Dependabot nicht mehr von selbst (`.coderabbit.yaml`). Warum: Ein Versionssprung
  bringt ihm nichts zu prüfen und belegt nur sein Kontingent; bisher hat es Bots von sich aus ausgelassen, seit Ende
  Dezember nicht mehr. Die CI und das Security-Review vor dem Merge bleiben.

### Behoben

- Eine Änderung, deren Antwort verloren ging, überholt die nächste nicht mehr (#1532). Hing sie noch in der Leitung,
  während jemand den Wert zurückstellte und neu speicherte, konnte sie danach ankommen und den alten Wert wieder
  eintragen, obwohl schon „Gespeichert.“ dastand. Jetzt wartet die neue Anfrage, bis die alte fertig ist, höchstens
  zehn Sekunden. Kommt die alte erst später an, schreibt der Server sie nicht mehr. Nicht erfasst ist eine neu
  geladene Seite: Sie weiß nicht mehr, was vorher ohne Antwort blieb.
- Kommt auf eine Änderung eine Minute lang keine Antwort, hört die Seite auf zu warten (#1537). Warum: Bei einer
  hängenden Verbindung blieb ein Dialog, der gerade speichert, minutenlang gesperrt, und nach dem Neuladen war die
  Eingabe weg. Ohne diese Grenze laufen weiter: Dateien, der Abgleich eines Geräts, Importe, das Löschen nach der
  Aufbewahrungsfrist, der Vergleich der Verfahrensdokumentation, der Push-Test und alles, was erst einen Mailserver
  fragt.
- Nach der Rücknahme einer Migration läuft das nächste Update wieder durch (#1525). Warum: Bei 39 Migrationen brach es
  ab, weil die Rücknahme einen Datenbanktyp dem Superuser überließ oder einen neuen Wert darin stehen ließ. Betroffen
  war nur, wer von Hand auf eine ältere Fassung zurückging; Daten gingen dabei nicht verloren. Nimmt
  eine Rücknahme einen Wert aus seinem Typ, löscht sie jetzt auch die Einstellungen, Nummernkreise und Nachrichten, die
  ihn tragen; bisher blieben einige davon liegen. Sind solche Zeilen Nachweise, hält sie stattdessen an, ebenso einige
  ältere Rücknahmen bei Einstellungen. Bei acht neueren Migrationen bleibt der Wert weiter stehen, bis eine ältere
  Rücknahme den Typ neu anlegt oder ganz entfernt. Ein Test spielt jede Migration ein, nimmt sie zurück und spielt sie
  wieder ein.
- Ein hochgeladenes Foto, über das beim Abgleich noch ein Konflikt offen ist, bleibt auf dem Server, bis ihn jemand
  entschieden hat (#1520). Warum: Seit 0.12.0 geht eine Datei, die niemand abgelegt hat, nach 30 Tagen, und ein offener
  Konflikt zählte dabei nicht. Hatte sich am selben Gerät inzwischen jemand anderes angemeldet, wäre das Foto damit
  verloren gewesen. Für alles, was jemand vor dem Update auf 0.12.0 hochgeladen hat, laufen die 30 Tage noch.
  Entscheidet den Konflikt niemand, etwa weil das Telefon verloren ging, hält er das Foto höchstens ein halbes Jahr.
  Gehört es zu einem Kunden, der gelöscht wird, hält der Konflikt es nicht zurück. Das Löschkonzept des Betriebs nennt
  die 30 Tage jetzt auch, dort fehlten sie. Migration 0221.
- Im Änderungsprotokoll steht bei jeder Änderung auf Deutsch, auf welchem Weg sie kam (#1519). Sieben Wege standen
  dort als Schlüssel aus dem Code, etwa `dunning.automatic` oder `membership`: automatische Mahnungen, genehmigter
  Bildungsurlaub nach Ablauf der Frist, Funde des Virenscanners, nachgebuchte Zahlungen, gelöschte nicht abgelegte
  Dateien, was jemand in eigener Sache einträgt und im Protokoll der Instanz ein neuer Schlüssel zum Signieren der
  PDFs. Ältere Einträge zeigen das Wort ebenfalls. Warum: Das Protokoll liest, wer den Betrieb leitet.
- Für Anwendungen auf dem Fundament: Der tägliche Lauf über nicht abgelegte Dateien kann vor der Suche alle Zeilen öffnen,
  die eigene Regeln verdecken, etwa Bereiche (#1521). Warum: Ohne Person sah er dort kein Dokument, hielt jede ältere
  Datei für nicht abgelegt und prüfte sie einzeln. Gelöscht wurde dabei nichts Falsches.
- Bricht beim Speichern die Verbindung ab, lässt sich ein Wert jetzt auch wieder zurückstellen (#1522). Warum: Die
  Änderung kann trotzdem angekommen sein. Wer danach den alten Wert eintrug und noch einmal speicherte, hatte für
  OpenGewerk nichts geändert. Das Formular ging zu, und auf dem Server blieb der Wert, den niemand mehr wollte. Das
  betraf Kunden, Objekte, Lieferanten, Ansprechpartner, Zugänge, einzelne Fristen, übernommene Prüfpflichten und die
  Stufe einer Mahnung. Bei den Prüfpflichten rechnete OpenGewerk die nächste Prüfung dann nach dem falschen Tag. In
  einigen Einstellungen blieb in dem Fall „Speichern“ gesperrt: bei Feiertagen, Nummernkreisen, Fristen, beim
  Kontenrahmen, bei den eigenen Angaben im Konto und in den Einstellungen der Instanz. Unter „Zugänge“, bei den
  Fristen und beim Lieferanten (Metallpreise, Artikel) zeigt die Seite danach auch gleich, was auf dem Server steht,
  etwa ob jemand wirklich gesperrt ist. Den Aufschlag eines Lieferanten liest sie neu, sobald du das Formular
  abbrichst oder die Seite wieder öffnest. Scheitert auch dieses Lesen, bleibt alles stehen, mit dem Hinweis, dass es
  von vorher ist. Die Rollen unter „Zugänge“ sind so lange gesperrt, weil ein Haken immer alle Rollen speichert. Kommt
  die Antwort zu einer Frist erst, wenn schon eine andere offen ist oder dieselbe noch einmal, bleibt diese jetzt
  offen, samt dem, was darin eingetragen ist.
- Ließ sich eine Frist nicht speichern oder nicht als erledigt markieren, steht das jetzt immer irgendwo (#1522): auf
  ihrer Karte, in ihrer Zeile oder über der Liste. Solange eine Änderung unterwegs ist, geht zu derselben Frist keine
  zweite hinaus. Warum: Bisher konnte die spätere Antwort verdecken, was aus der anderen Änderung geworden war, und die
  Frist sah erledigt aus, obwohl sie es nicht war.
- Wer unter „Zugänge“ zwei Rollen schnell hintereinander anhakte, verlor die erste wieder (#1522). Die Kästen warten
  jetzt, bis die Liste neu gelesen ist.
- Nach „Verwerfen“ einer wartenden E-Mail-Adresse zeigt das Feld wieder die geltende (#1522). Die verworfene blieb
  darin stehen, und das nächste Speichern forderte sie noch einmal an.
- Wer „Zugang anlegen“ verließ, während noch gespeichert wurde, und gleich den nächsten anlegte, verlor dessen
  Eingabe, sobald die Antwort kam (#1522). Das Formular lässt sich jetzt erst nach der Antwort verlassen. Und lehnt der
  Mailserver den Link an eine neue E-Mail-Adresse spät ab, bleibt eine Adresse stehen, die inzwischen danach
  eingetragen wurde.
- Für Anwendungen auf dem Fundament: `RecordForm` gibt das Formular jetzt als drittes Argument an `onSubmit` (#1522).
  Erst wer es an `client.update` weiterreicht, kann einen Wert nach einer verlorenen Antwort wieder zurückstellen.
  `discardWaitingAddress` und `discardCorrectedAddress` verlangen jetzt die Adressen, die verworfen werden sollen. Warum:
  Sonst träfe „Verwerfen“ auch eine Adresse, die inzwischen jemand anderes eingetragen hat.
- Ein offenes Formular bleibt nicht mehr stehen, wenn du direkt zum nächsten Datensatz wechselst (#1530). Warum: Ein
  getippter Aufschlag oder Metallpreis stand danach beim nächsten Lieferanten im Formular, und „Speichern“ hätte ihn dort
  eingetragen. Jetzt öffnet die Seite eines Datensatzes frisch, auch ihre Listen beginnen wieder vorn. Der Baum der
  Anlagenstruktur und die Tage unter „Zeiten“ bleiben stehen, damit du darin weitergehen kannst; ein offenes Formular
  für einen neuen Teil der Anlage schließt sich, sobald du einen anderen wählst.
- Lässt sich ein Metallpreis nicht entfernen, steht der Grund jetzt auch auf dem Telefon da (#1531). Warum: Die Meldung
  stand nur in der Tabelle, und auf dem Telefon zeigt die Seite Karten. Dort blieb der Preis einfach stehen.
- Wird eine Einstellung zweimal am selben Tag geändert, steht jetzt „ab dem“ und der nächste Tag dabei (#1466). Warum:
  Die zweite Änderung gilt erst am Tag darauf, und bisher stand dort „seit dem“ mit einem Tag, der noch nicht da war.
  Betroffen waren Zahlungsziel, Aufschlag auf Material, Notdienstzuschläge und die E-Mail nach dem Unterschreiben.
- Ein Tag, an dem nur eine Pause ein Objekt im Ausland nennt, zählt in der Lohnvorbereitung jetzt immer als Ausland
  (#1515). Warum: Dort gilt die Verpflegungspauschale für Deutschland nicht. War die Person noch nie zum Arbeiten an dem
  Objekt, ging die Auslöse bisher steuerfrei hinaus. Betrifft das einen Monat, der schon übergeben ist, kommt der
  Unterschied als Nachtrag mit dem nächsten.
- Kopieren, das nicht geht, sagt es jetzt (#1513). Lehnt der Browser ab oder läuft OpenGewerk ohne Zertifikat, tat der
  Knopf bei Einladungslinks und der Kalenderadresse nichts. Jetzt steht dort, dass der Text von Hand zu kopieren ist.
  Warum: Ein Einladungslink wird nur einmal angezeigt, und wer ihn nicht kopiert hat, merkte es erst beim Einfügen.
- Belege und Belehrungen gehen auch an E-Mail-Adressen mit Apostroph wie o'connor@example.org (#1509). Warum: Die
  Adresse ist gültig und ließ sich beim Kunden eintragen, beim Verschicken hieß es aber, das sei keine E-Mail-Adresse.
  Als Absender in den Einstellungen des Mailservers geht sie jetzt ebenso. Steckt in einer Adresse ein unsichtbares
  Steuerzeichen, geht keine E-Mail mehr dorthin, auch keine, die von selbst hinausgeht, und der Import von Kunden lehnt
  die Zeile ab. Beim Verschicken wurde daraus bisher eine andere Adresse. Der Briefkopf nimmt deshalb
  nur noch eine gültige E-Mail-Adresse an.
- `glob` ist auf 15.0.20 angehoben und `ws` auf 8.23.4 (#1504, #1506). Warum: Für die bisherigen Fassungen sind
  Schwachstellen gemeldet. Beide laufen nur beim Bauen und in den Tests mit, eine Instanz war nicht betroffen.
- Drei Randfälle beim Rechnungspostfach (#1502). „Jetzt abholen“ antwortet spätestens nach 45 Sekunden. Dauert der Abruf
  länger, läuft er weiter, und die Liste füllt sich von selbst. Bisher konnte der Proxy vorher aufgeben, und das Büro
  sah einen Fehler, obwohl alles ankam. Nummeriert der Mailserver seine E-Mails neu, bringt eine schon übernommene
  keinen zweiten Hinweis, und was sie gebracht hat und weggelegt ist, bleibt weg. Das gilt, solange die E-Mail beim
  Umzug unverändert blieb; eine, die sich nie holen ließ, meldet OpenGewerk noch einmal. Unter „Aus dem Postfach“ stehen
  wartende Dateien vor den Hinweisen, und alle gezeigten Hinweise lassen sich auf einmal weglegen. Eine Rückfrage behält
  den Fokus, wenn sich der Bildschirm dahinter erneuert. Migration 0218.
- In den Dokumenten zum Datenschutz bleibt ein eingetragener Text, der mit einem Strich oder einer Nummer beginnt, Text
  und wird keine Liste mehr (#346). Warum: Aus „- Büro“ wurde im PDF sonst ein Listenpunkt, aus „---“ eine Linie.
- „Codeabdeckung an GitHub melden“ wird nicht mehr rot, wenn der Pull Request schon geschlossen ist (#1479). Warum: Auf
  die Abdeckung wartet beim Merge niemand. Kam ihr Bericht danach, war der Zweig gelöscht, und GitHub lehnte ihn ab;
  fast jeder gemergte Pull Request sah deshalb gescheitert aus. Den Bericht zu diesem Stand liefert der Lauf auf `main`.
- Ein Storno im Kassenbuch geht jetzt auch, wenn aus der Zahlung schon Guthaben einer Rechnungskorrektur zurückgezahlt ist
  und die Rückzahlung dabei Umsatzsteuer oder Erlös gebucht hat (#1319). Ihre Buchung geht mit zurück, und der überwiesene
  Betrag wird am selben Tag als „Forderung aus Rückzahlung“ neu gebucht. Warum: Bisher lehnte OpenGewerk das Storno ab, und
  eine falsch erfasste Zeile ließ sich nicht mehr korrigieren. Eine Rückzahlung, die so stehen blieb, zählt außerdem als
  letzter Kontakt, ab dem die Löschfrist des Kunden läuft. Die Migration 0214 bringt die neue Art von Buchung; ihre
  Rücknahme hält an, solange es eine gibt.
- Kästchen sind überall kupfern, auch bei Abwesenheiten, Feiertagen, Wartungsverträgen und auf der Plantafel (#1482).
  Warum: Jedes Kästchen brauchte dafür eine eigene Klasse, und an elf Bildschirmen fehlte sie; dort zeigte der Browser
  sein Blau. Jetzt gilt die Farbe im gemeinsamen Stylesheet für alle.
- Das Änderungsprotokoll nennt einen Artikel aus einem DATANORM-Import beim Namen, wenn ihn später jemand ändert
  (#1485). Warum: Ein Import steht dort als ein Eintrag, und bei der Änderung von Hand hieß es deshalb nur „Artikel ohne
  Bezeichnung“. Fehlt der Name im Protokoll, kommt er jetzt aus dem Datensatz, ebenso bei Bankumsätzen.
- Unter „Einstellungen“, „Datenschutz“ lassen sich mehr als 200 fällige Einträge auf einmal löschen (#1331). Warum: Der
  Server nimmt höchstens 200 je Anfrage und lehnte sonst die ganze Auswahl ab. Jetzt gehen sie in mehreren Anfragen
  hinaus.
- Der Test zu den Notdiensttarifen läuft auch am 31. Dezember (#1501). Warum: Er rechnete mit dem Kalenderjahr statt mit
  366 Tagen, und an diesem einen Tag war jede Prüfung rot.
- Neun Tests laufen auch nach dem Jahreswechsel (#1487). Sechs erwarteten Belegnummern aus 2026, drei zum Ende der
  Übergangsfrist bei der E-Rechnung stellten die Uhr zurück, die Datenbank aber nicht. Warum: Ab dem 1. Januar 2027 wäre
  jede Prüfung rot gewesen, ohne dass sich am Programm etwas geändert hat.
- **Leiste der laufenden Zeit am Telefon:** Lief eine Fahrt länger als 24 Stunden, waren ihre drei Knöpfe zusammen
  breiter als das Telefon. „Stopp“ ragte über den Rand, und die ganze Seite ließ sich seitlich schieben. Die Knöpfe
  stehen jetzt in zwei Zeilen, wenn sie nicht nebeneinander passen. Die automatische Prüfung der Breiten sieht die
  Leiste seitdem mit laufender Uhr, vorher lief dort nie eine (#1491).
- **Prüfung der Sicherung in der CI:** Sie verglich den Bestand nach dem Zurückspielen, während die Anwendung im
  Hintergrund die Verfahrensdokumentation ablegte, und wurde je nach Zeitpunkt rot. Jetzt wartet sie vor der
  Momentaufnahme, bis jeder Betrieb seine Fassung hat. Die Prüfung des Updates lässt diese Einträge ebenfalls zu. Warum:
  Eine Prüfung, die ohne Grund rot wird, verdeckt einen echten Fehler an der Sicherung (#1493).

### Sicherheit

- Das Löschen nach dem Löschkonzept leert auch Konflikte des Abgleichs zu Datensätzen, die nie entstanden sind
  (GHSA-9fqg-2836-72wm), etwa ein Foto oder eine Notiz zu einem Auftrag, den das Büro inzwischen entfernt hatte. Ein
  Konflikt, der erst nach dem Löschen ankommt, bekommt keine Werte, und das Update leert die aus früheren Löschungen.
  Warum: Was jemand zu einem gelöschten Kunden geschrieben hatte, stand dort weiter und war auf dem Gerät noch zu lesen.
  Abgewiesene Arbeitszeiten, Bargeldnotizen und Lagerbuchungen bleiben dabei stehen, ein Mangel oder Protokoll an einer
  Anlage oder einem Gerät bis zum Löschen des Objekts, so wie die angenommenen auch. Die abgewiesenen Arbeitszeiten und
  Bereitschaften gehen jetzt mit ihrem Jahr. Migration 0222.
- Eine präparierte E-Rechnung hält die Instanz nicht mehr an (#339). Jede E-Rechnung, ob PDF oder XML, wird jetzt in
  einem eigenen Prozess gelesen, höchstens zehn Sekunden lang und mit begrenztem Speicher; aus einer XML-Datei liest
  OpenGewerk höchstens 40 Millionen Zeichen aus. Warum: Eine eigens dafür gebaute Datei von wenigen Kilobyte
  beschäftigte den Server lange oder brauchte mehrere Gigabyte, und solange bekam niemand eine Antwort, auch kein
  anderer Betrieb. Es brauchte dazu einen Zugang mit dem Recht, Eingangsrechnungen zu erfassen. Betroffen ist 0.12.0.
  Eine Datei, die länger braucht, lehnt OpenGewerk ab; ein PDF aus dem Rechnungspostfach wartet dann als einfaches PDF.
- Ein Anhang in einer E-Rechnung endet jetzt auf das, was er ist (#339): Aus `Lieferschein.exe` wird
  `Lieferschein.exe.bin`, bei einem PDF `Lieferschein.exe.pdf`. Warum: Den Namen schreibt der Aussteller der Rechnung,
  und ein Programm ließ sich so unter den Anhängen speichern und starten. Betroffen ist 0.12.0.

## [0.12.0] - 2026-12-30

Mit der zwölften Fassung führt der Betrieb seine Bücher in OpenGewerk. E-Rechnungen von Lieferanten kommen unter
„Eingangsrechnungen“ herein, werden geprüft, freigegeben und bezahlt (#337, #338). Das Kassenbuch hält jede Bewegung von
Bargeld fest (#336), und unter „Bank“ liest das Büro den Kontoauszug ein und bucht jeden Umsatz auf Vorschlag (#333).
Daraus rechnen die Umsatzsteuer-Voranmeldung (#342), die EÜR (#341) und die BWA (#343). Voranmeldung und EÜR sind eine
Vorschau: Abgegeben wird in ELSTER, OpenGewerk schickt nichts an das Finanzamt. Die Steuerkanzlei bekommt einen
eigenen Zugang, der nur liest und am Beleg nachfragt (#326).

Unter „Lohnvorbereitung“ stehen Zuschläge, Auslöse und Verpflegung aus der Zeiterfassung (#347), und der Monat geht als
Datei an DATEV LODAS, DATEV Lohn und Gehalt oder als Tabelle hinaus (#348). Ein Objekt kennt die Prüfpflichten
seines Bundeslands (#1293), und Bildungsurlaub ist eine eigene Art der Abwesenheit (#1294). Der Basiszinssatz ab dem
1. Januar 2027 ist eingetragen (#1219); ohne dieses Update lässt sich ab dann keine Mahnung mit Verzugszinsen
festschreiben.

Wer ein eigenes Briefpapier hat, druckt seine Belege jetzt darauf (#1411). Und was jemand anderes einträgt, etwa ein Foto
vom Handy, erscheint auf einer offenen Seite von selbst (#1460).

Für das Update:

- Ein Virenscanner prüft jetzt jede Datei, bevor sie gespeichert wird (#340). Er startet mit, braucht rund 1 GB
  Arbeitsspeicher und holt seine Signaturen aus dem Internet. Wer das nicht hat, setzt vor dem Start `SCANNER_REPLICAS=0` in
  `docker/.env`. In den ersten Minuten lehnt OpenGewerk Dateien ab, bis er bereit ist; ein Gerät schickt sie von selbst noch einmal.
- Wer seinen Proxy nach einer unserer Vorlagen eingerichtet hat, übernimmt eine Änderung von Hand, sonst weist er
  Kontoauszüge und E-Rechnungen über 2 MB ab (#1385). Sie steht unter „Geändert“.
- Wer die verschlüsselte Sicherung vor längerer Zeit eingerichtet hat, tauscht am besten den Schlüssel (#1404). Der alte
  gilt weiter, hält aber einem künftigen Quantencomputer nicht stand. `start.sh` und die Einstellungen der Instanz sagen,
  ob es dich betrifft, der Weg steht in `docs/betrieb.md`.
- Wer seit 0.10.0 bei einem schweren Kabel das Formular „Metall“ gespeichert hat, sieht am Artikel nach, ob das Gewicht
  noch stimmt (#1430). Ab 1.000 kg wurde daraus ein Tausendstel, und der Metallzuschlag war viel zu niedrig. Bestehende
  Werte ändert das Update nicht.
- Jeder Betrieb bekommt die Rollen „Buchhaltung“ und „Steuerberater“. Zugang dazu hat erst, wem der Inhaber sie gibt.
- Die Migrationen 0186 bis 0212 laufen beim Start.

Der Abschnitt „Sicherheit“ schließt Lücken beim Löschen von Kunden und Leads, beim Sperren eines Zugangs und bei der
Sicherung. Welche Fassungen betroffen waren, steht in den Advisories.

### Hinzugefügt

- Eigenes Briefpapier (#1411). Der Inhaber lädt unter „Einstellungen“, „Briefkopf“ eine A4-Seite als PNG oder JPEG hoch,
  sieht sie an einem Musterbeleg mit mehreren Seiten und aktiviert sie; danach liegt sie randlos hinter neuen Belegen,
  auch im ZUGFeRD-PDF, und Name und Logo oben entfallen. Warum: Bisher ließ sich nur ein Logo hinterlegen, und wer ein
  gestaltetes Briefpapier hat, konnte es für Belege nicht verwenden. Weil jedes Briefpapier anders aufgeteilt ist, sind
  vier Dinge einstellbar: ob es auf allen Seiten liegt oder nur auf Seite 1, wie viel Raum auf Folgeseiten oben frei
  bleibt (15 bis 80 mm), ob die kleine Absenderzeile über der Anschrift gedruckt wird, und um wie viel die Fußzeile höher
  steht (0 bis 20 mm), damit sie keinen Balken am unteren Rand berührt. Die Vorschau zeigt die Einstellungen schon, bevor
  sie übernommen sind. Die Pflichtangaben in der Fußzeile kommen weiter aus dem Briefkopf, die amtliche Mitteilung zur
  Gewährleistung und die Kennzeichnung einer Haltbarkeitsgarantie bleiben ohne Briefpapier. Was schon festgeschrieben
  ist, bleibt, wie es ist. Das Bild steckt in jedem PDF und macht es um seine Größe größer. Die Migration 0211 bringt
  vier Spalten, einen Index und die Fassung 20 des Inhalts eines Belegs; zurück geht es danach nur, solange kein Beleg
  mit ihr festgeschrieben und kein Briefpapier hinterlegt ist.
- Zu jedem Paket einer Fassung gehört jetzt ein Herkunftsnachweis nach SLSA, `opengewerk-<fassung>.tar.gz.intoto.jsonl`
  auf der Release-Seite (#1467). Er nennt den Commit und den Lauf, aus denen das Paket stammt, und lässt sich mit `cosign`
  prüfen. Warum: Die Signatur sagte bisher, wer das Paket gepackt hat, und nicht, woraus.
- Wer seine Sicherungen noch an einen Schlüssel aus einer früheren Fassung schickt, erfährt es jetzt (#1404): im Bereich
  der Instanz unter „Einstellungen“ mit dem Weg zum neuen Schlüssel, im Büro unter „Einstellungen“, „Sicherung“, und
  beim Start mit `sh docker/start.sh`. So ein Schlüssel gilt weiter, aber ein künftiger Quantencomputer könnte lesen,
  was damit verschlüsselt ist. In der Oberfläche steht der Hinweis ab der ersten Sicherung nach dem Update. Der Bereich
  der Instanz sagt dort auch, wenn die letzte Sicherung unverschlüsselt liegt. Warum: Bisher warnte nur age im Protokoll
  der Sicherung, auf Englisch, und das liest kaum jemand.
- Wer die Verschlüsselung der Sicherung einschaltet und danach ein älteres, unverschlüsseltes Archiv prüfen oder
  zurückspielen will, erfährt jetzt den Weg dahin (#1404): Mit `-e BACKUP_AGE_RECIPIENT=` für den einen Lauf nimmt es die
  Instanz und vergleicht seine Prüfsumme weiter. Warum: Die Meldung nannte nur `--skip-origin-check`, und das schaltet
  den Vergleich ab.
- Die Anleitung sagt, wann die Verbindung zur Instanz auch gegen einen Quantencomputer geschützt ist und wie man es an
  der eigenen Adresse nachsieht, und eine neue Seite `docs/verschluesselung.md` nennt für jede Stelle das Verfahren
  (#1405). Mit OpenSSL ab 3.5 einigen sich Browser und Proxy von selbst auf `X25519MLKEM768`; die CI prüft das für
  beide Vorlagen. Warum: Es hängt an der Fassung des Servers, und darüber stand bisher nirgends etwas.
- Eine Seite zum [Sicherheitsmodell](docs/sicherheit.md) sagt, was OpenGewerk schützt, vor wem und wo der Schutz aufhört.
  Die README zeigt mehr Abzeichen, darunter die beiden der OpenSSF, und ein Workflow ermittelt deren Scorecard einmal in
  der Woche und bei jedem Merge. Warum: Wer eine Instanz betreiben will, soll vorher nachlesen können, worauf er sich
  verlassen kann, und die Abzeichen belegen es von außen.
- Der Basiszinssatz für das erste Halbjahr 2027 ist eingetragen: 2,02 Prozent ab 01.01.2027 (#1219). Warum: Das
  Regelpaket endete am 31.12.2026, und ohne den neuen Satz ließe sich ab Januar keine Mahnung mit Verzugszinsen
  festschreiben. Gegenüber Unternehmen sind es damit 11,02 Prozent Verzugszinsen, gegenüber Verbrauchern 7,02 Prozent.
  Das Paket reicht jetzt bis zum 30.06.2027.
- Zugang für die Steuerkanzlei (#326). Die neue Rolle „Steuerberater“ liest ausgestellte Rechnungen mit PDF und
  E-Rechnung, Eingangsrechnungen, Journal, Bank, offene Posten, Kassenbuch, Mahnwesen und Auswertungen und ändert
  nichts davon. Bisher musste der Betrieb der Kanzlei alles schicken oder ihr einen Zugang mit viel zu vielen Rechten
  geben. Zu einem Beleg stellt sie eine Rückfrage, die das Büro unter „Rückfragen“ oder am Beleg beantwortet. Auf ihrem
  Rechner liegt nichts vom Betrieb, jede Abfrage geht an den Server, und der Inhaber sieht sie unter „Einstellungen“,
  „Zugriffsprotokoll“. Ist ein Kunde nach einer Löschanfrage gesperrt, liest die Kanzlei seinen Namen nicht mehr, auch
  nicht in der Bank; an einer Eingangsrechnung fehlt dann für alle die Bezeichnung seines Auftrags. Eingeladen wird sie
  unter „Zugänge“, ein zweiter Faktor ist Pflicht. Einschränkungen: Auf einen Zeitraum, etwa ein Geschäftsjahr, lässt
  sich der Zugang noch nicht begrenzen. Und ein Umsatz der Bank, der keine Belegnummer nennt und keinem Kunden
  zugeordnet war, steht wie im Kontoauszug da, auch wenn er von einem gesperrten Kunden ist; nur solange er offen ist
  und eine Zahlung dieses Kunden dazu passt, fehlt der Name. Die Migration 0207 bringt drei Tabellen und gibt die Rolle
  bestehenden Betrieben.
- Metallzuschlag nach der Zuschlagsstaffel eines DATANORM-Katalogs (#798). Viele Artikel von Siemens, Schneider und
  anderen Herstellern tragen ihr Metall nicht als Basis und Gewicht, sondern als Staffel in den Z-Sätzen: für einen
  Metallpreis von bis einen Betrag je Preiseinheit. Bisher zählte die Vorschau sie nur, und diese Artikel bekamen
  keinen Zuschlag. Jetzt übernimmt der Import eine Staffel in Cent, und eine Position nimmt den Betrag der Zeile, in
  die der Metallpreis des Lieferanten am Tag fällt. Gelesen ist die Staffel aus den Katalogen von vier
  Großhändlern und einer Rechnung, eine Beschreibung der Felder gibt es nicht. Einschränkungen: Eine Staffel in
  Prozent übernimmt der Import weiter nicht, weil nicht belegt ist, worauf sich der Prozentsatz bezieht
  (#1354); die Vorschau zählt sie. Die Artikelseite zeigt die Staffel noch nicht. Basis und Gewicht, die das Büro für dasselbe
  Metall einträgt, gehen ihr vor, bis der nächste Import das Metall neu schreibt. Der Metallpreis gilt auch für
  Silber je 100 kg, also das Hundertfache des Preises je Kilogramm. Eine Staffel mit mehr als 1.000 Zeilen übernimmt
  der Import nicht. Löscht der Großhändler einen Zuschlag (Z-Satz mit `L`), meldet es die Vorschau; bisher nahm der
  Import ihn als gültige Angabe. Weggenommen wird am Artikel nichts, das bleibt beim Büro. Die Migration 0205 bringt eine Tabelle.
- Kontoauszug einlesen und Umsätze buchen (#333). Unter „Buchhaltung“, „Bank“ liest das Büro den Kontoauszug im Format
  CAMT ein, wie ihn die Bank im Online-Banking anbietet. Zu jedem Umsatz schlägt OpenGewerk vor, wohin er gehört: zu
  einer offenen Rechnung, auch abzüglich Skonto, zu einer Eingangsrechnung, zu Zahlungen, die schon von Hand erfasst
  sind, zur Einzahlung aus der Kasse oder nach einer eigenen Regel auf ein Konto. Dabei steht der Grund, und gebucht wird
  erst mit einem Klick. In der EÜR zählt der Tag der Bank, auch wenn der Monat schon festgeschrieben ist und das Journal
  den Umsatz später führt. Überschneiden sich zwei Auszüge, erkennt OpenGewerk einen Umsatz an der Nummer der Bank wieder,
  auch eine Sammelbuchung, die der eine als Ganzes und der andere in Teilen nennt; ohne Nummer nur, wenn auch Name und
  Verwendungszweck gleich geblieben sind. Bisher verglich das Büro Kontoauszug und offene Posten von Hand. Einschränkungen: Umsätze direkt
  von der Bank abrufen kann OpenGewerk noch nicht (#332), und ein Umsatz mit Umsatzsteuer gehört zuerst unter
  „Eingangsrechnungen“. Gelöscht werden Kontoauszüge nach Ablauf der Aufbewahrungsfrist noch nicht (#1331). In der Auskunft
  an einen Kunden steht ein Umsatz nur, wenn er ganz auf ihn gebucht ist und die Bank genau seinen Namen nennt, denn Name und IBAN
  können sonst von jemand anderem sein. Eine Rechnung bezahlt auch hier nur, wer Zahlungen erfassen darf, und
  vorgeschlagen bekommt sie nur, wer sie sehen darf. Eine IBAN aus
  dem SEPA-Raum muss jetzt auch die Länge haben, die ihr Land vorschreibt, ebenso im Briefkopf: Eine Null zu viel fiel an
  der Prüfsumme nicht auf. Die Migration 0204 bringt fünf Tabellen.
- Monat an die Lohnabrechnung übergeben, für DATEV LODAS, DATEV Lohn und Gehalt und als Tabelle (#348). Unter
  „Lohnvorbereitung“ steht je Mitarbeiter, was hinausgeht: Arbeitszeit, ausgezahlte Überstunden, Urlaub, Krankheit,
  Feiertage, Zuschläge und Auslöse. Bisher musste das Büro die Zahlen abtippen. Ein übergebener Monat steht fest, auch
  seine Dateien, wenn das Programm oder eine Personalnummer später wechselt. Was sich danach ändert, kommt als Nachtrag
  mit dem nächsten. Überstunden bleiben auf dem Zeitkonto, bis sie jemand auszahlt; dann verlassen sie es zum
  Monatsende. Programm, Lohnarten und Personalnummern stehen unter „Einstellungen“,
  „Lohnabrechnung“. Einschränkungen: Gebaut sind die Dateien nach den Beschreibungen von DATEV (LODAS Juni 2026),
  eingelesen hat sie noch keine Kanzlei. Vor dem ersten echten Monat bitte einen Probeimport machen (#1356). Ein Monat, der noch
  nicht begonnen hat, wird nicht gerechnet, denn mit vielen Mitarbeitern dauerte das Sekunden (#1357). Hat jemand
  seit dem Monatsende Stunden abgefeiert, steht neben dem Feld für die Auszahlung auch der Stand bis gestern (#1358). Wird der Zugang
  einer Akte nach einer Übergabe entfernt oder gewechselt, nimmt der nächste Nachtrag ihre Zuschläge und ihre Auslöse
  zurück, ohne vereinbarte Arbeitszeit auch die erfassten Stunden (#1351). Ist keine Arbeitszeit vereinbart, gehen
  Urlaub, Krankheit und Feiertage ohne Stunden hinaus, nur als ganzer oder halber Tag, und die Seite nennt Name und
  Tage. Ist von einem Jahr nur noch das
  Änderungsprotokoll da, etwa weil alle Monate einer Akte ohne Zugang zurückgenommen sind, gehen seine Werte erst mit
  dem Namen (#1352). Fällt in einem
  übergebenen Monat eine Abwesenheit weg, nennt die Seite den Tag, denn die Datei für Lohn und Gehalt kann ihn im
  Kalender nicht leeren. Ein Feiertag in einer Krankheit steht dort als „Krank am Feiertag“, bei Gehalt ohne Lohnart,
  sonst hätte die Krankheit eine Lücke oder die Kanzlei sähe den Feiertag nicht. Haben zwei Personen die Seite „Lohnabrechnung“ offen, lehnt der Server ab, was eine Änderung am
  Lohnprogramm, an den Angaben einer Person oder an einer Auszahlung zurücksetzen würde, auch wenn eine Anfrage erst nach der Korrektur
  ankommt, ebenso eine Auszahlung in einen Monat, der inzwischen übergeben, zurückgenommen
  oder neu übergeben ist. Die Dateien von DATEV nennen je Lohnart nur die Stunden; hat ein Zuschlag zwei Sätze oder
  zwei steuerfreie Anteile, teilen sich zwei Zuschläge oder ein Zuschlag und die Arbeitszeit eine Lohnart oder steht die
  steuerfreie Auslöse unter der Lohnart der steuerpflichtigen, sagt es die Seite, und die CSV-Tabelle nennt
  beides je Zeile. Steht in Lohn und Gehalt eine Lohnart für Stunden und für die Auslöse, hält das die Übergabe an,
  denn das Programm läse den Betrag sonst als Stunden; liegt es an der früheren Lohnart eines Nachtrags, sagt es die Seite nur. In LODAS
  geht ein Betrag unter einer Nummer ab 9000 als Netto-Bezug hinaus, etwa die steuerfreie Auslöse unter 9979, sonst als Lohnart; Stunden unter so einer Nummer halten die Übergabe an, bis eine andere eingetragen ist. Ein Nachtrag rundet so wie die Datei des Monats, damit beide zusammen aufgehen. Krankheitstage
  bleiben in den Lohnzeilen eines übergebenen Monats als Lohnunterlage und gehen erst mit dem Jahr dieses Monats,
  frühestens acht Jahre nach seinem Ende; das sagen jetzt auch Löschkonzept, Auskunft und Verzeichnis der Verarbeitungstätigkeiten. Ein Nachtrag nimmt unter
  der Lohnart zurück, unter der eine Art für seinen Monat zuerst hinausging, ob mit ihm oder mit einem früheren
  Nachtrag, solange das Programm dasselbe ist; hat sich seitdem eine Personal-, Berater- oder Mandantennummer
  geändert, sagt die Seite das. Zeit ohne Mitarbeiterakte nennt sie auch, wenn die Person vor dem Monat ausgetreten ist. Ging die
  letzte Schicht am letzten Tag eines Monats über Mitternacht, stehen ihre Zuschläge danach im nächsten Monat, ebenso der Tag der Rückreise nach einer letzten Nacht auswärts. Geht ein
  Monat erst mehr als ein Jahr nach seinem Beginn zum ersten Mal hinaus, können Krankheiten daraus schon gelöscht sein
  und als Arbeitszeit darin stehen; die Seite weist vor der Übergabe darauf hin. Übergeben, zurückgenommen, ausgezahlt und
  heruntergeladen wird nur der Stand, den die Seite zeigte, und eine Auszahlung, die erst nach Ablauf des Jahres als
  Nachtrag hinausginge, nimmt die Seite nicht an. Auszahlen, übergeben und zurücknehmen darf nur, wer auch die
  Arbeitszeiten der anderen sieht. Einen Monat, der zu lange her ist, um ihn neu zu übergeben, nimmt die Seite nicht
  mehr zurück. Ebenso wenig einen, mit dem etwas hinausging, das danach fehlen würde: ein Nachtrag für einen Monat,
  der inzwischen vor mehr als einem Jahr begann, eigene Krankheitstage, wenn er selbst so lange her ist, oder Angaben
  zu einer Person, deren Akte inzwischen gelöscht ist. Vor dem Zurücknehmen nennt die
  Seite den Tag, bis zu dem er vollständig neu hinausgeht. Die Dateien von
  DATEV ordnen die Personen nach der Personalnummer, damit ein Monat nach einer Namensänderung unverändert herunterkommt. Eine Akte, die zum Löschen fällig ist, bleibt, bis eine
  Auszahlung von Überstunden übergeben ist, sonst fehlte dem Monat ihre Personalnummer und kein Monat ginge mehr
  hinaus; ist deren Monat zu lange her, um noch hinauszugehen, wird die Akte trotz offener Auszahlung gelöscht. Während ein Monat hinausgeht, wartet jede Änderung an Personalnummer und erster Tätigkeitsstätte.
  Eine Auszahlung aus einem Monat, der noch nicht übergeben ist, hält jeden späteren
  Monat auf, bis er hinausgeht; liegt er bis zum Ende des folgenden Jahres, geht er nicht mehr hinaus, und die
  Auszahlung muss das Büro der Kanzlei selbst sagen. Ebenso eine Auszahlung aus einem übergebenen Monat, wenn der nächste Monat so lange liegen
  bleibt, dass ihr Nachtrag erst mehr als ein Jahr nach dem Beginn ihres Monats hinausginge. Die
  Migration 0203 bringt fünf Tabellen. Werden die Daten eines Mitarbeiters nach dem Löschkonzept gelöscht, verschwinden auch
  zurückgenommene Monate, Auszahlungen und Übernachtungen aus dem Änderungsprotokoll. Der vorgeschlagene Zweck der
  Mitarbeiterakte im Verzeichnis der Verarbeitungstätigkeiten nennt jetzt den Lohn und die vorgeschlagene Rechtsgrundlage
  § 147 AO, nach dem die Lohnzeilen aufbewahrt werden; wer einen der beiden Texte in der alten Fassung unverändert
  bestätigt hatte, bestätigt ihn unter „Einstellungen, Datenschutz“ bitte neu. Wer die alte Fassung dort noch einmal
  einträgt, bekommt gesagt, dass sie nicht mehr reicht.
- Lohnvorbereitung: Zuschläge, Auslöse und Verpflegung aus der Zeiterfassung (#347). Unter „Lohnvorbereitung“ stehen
  für jeden Monat und jeden Mitarbeiter die Stunden mit Nacht-, Sonntags-, Feiertags- und Notdienstzuschlag und die
  Tage auswärts, dazu jeweils, was davon steuerfrei bleibt. Bisher musste das Büro sie aus den Arbeitszeiten
  heraussuchen. Wie viel der Betrieb zahlt, trägt er unter „Einstellungen“, „Lohnzuschläge“ ein, ab einem Tag und so,
  wie es der Arbeits- oder Tarifvertrag sagt. Was steuerfrei ist, steht mit Fundstelle in einem neuen Regelpaket (§ 3b
  und § 9 Abs. 4a EStG), auch die Grenze von drei Monaten am selben Ort. Übernachtungen trägt das Büro ein, denn aus
  der Zeiterfassung gehen sie nicht hervor. Ob ein Tag Feiertag ist, sagt das Bundesland des Objekts; ein gewöhnlicher
  Sonntag bleibt auch in Hessen ein Sonntag. Je Person steht
  unter „Lohnabrechnung“, ob der Betrieb ihre erste Tätigkeitsstätte ist, vorbelegt mit Ja; dann zählt die Zeit dort
  nicht als Abwesenheit, samt einer Pause direkt davor, danach oder darum herum. Die Auslöse ohne Übernachtung gibt es wie die Pauschale erst ab mehr als acht Stunden
  auswärts, und fällt ein Feiertag auf einen Sonntag, zählt der höhere der beiden Zuschläge. Ob es am 24. und am 31. Dezember ab 14 Uhr
  den Satz für Weihnachten und für Feiertage gibt, sagt der Betrieb mit einem Häkchen, denn Feiertage sind beide nicht. Ein übergebener Monat behält die Angabe von seiner Übergabe, wie das Gehalt. Eine Schicht über Mitternacht zählt für die drei Tage in der Woche an einem Ort an beiden
  Tagen. Für die Pauschale zählt sie ohne Übernachtung an dem Tag, auf den der größere Teil fällt; hat der andere Tag
  allein mehr als acht Stunden auswärts, zählt er ebenso, und keine Stunde zählt doppelt. Ab 24 Stunden am Stück sind es
  28 € auch ohne Übernachtung (BMF-Schreiben vom 25.11.2020, Rn. 47 und Beispiel 31). Einschränkungen:
  Örtliche Feiertage des Betriebs zählen im ganzen eigenen Bundesland, auch wo sie nicht gelten. Für Tage im Ausland
  und für die Rückreise von dort nennt OpenGewerk keine Pauschale. Den Stundenlohn kennt OpenGewerk nicht, die Grenzen dafür prüft die
  Lohnabrechnung. Stellt der Betrieb das Essen, kürzt sie auch die Pauschale. Fachlich abgenommen ist das Regelpaket
  noch nicht. Die Migration 0202 bringt die Tabelle `nights_away` und läuft nach ihrer Rücknahme auch erneut.
- Einfuhrumsatzsteuer an der Eingangsrechnung (#1473). Bisher ließ sie sich nirgends buchen und fehlte in Kennzahl 62
  der Voranmeldung und in der EÜR. Ein Bescheid des Zolls braucht dafür keine Pflichtangaben einer Rechnung, Skonto gibt
  es auf diese Steuer nicht. Die Rücknahme der Migration 0212 hält an, solange eine Rechnung sie enthält.
- Einkäufe in der EU mit der Steuer, die der Betrieb selbst schuldet (#1325). Eine Eingangsrechnung kennt jetzt
  „EU-Einkauf“ zu 19 % und 7 % für Ware und „EU-Leistung“ für Software, Werbung und Ähnliches. OpenGewerk bucht die
  Steuer auf beiden Seiten, als Schuld und als Vorsteuer, und beim Kleinunternehmer als Teil des Aufwands. In der
  Voranmeldung stehen sie in ihren eigenen Kennzahlen: 89, 93 und 61 für Ware, 46, 47 und 67 für Leistungen. Bisher
  fehlte die Erwerbsteuer in den Büchern, und eine Leistung aus der EU ließ sich nur wie eine Bauleistung eintragen und
  stand dann in der falschen Zeile. Eine E-Rechnung mit der Kategorie K lässt sich ohne Tippen erfassen; den Satz
  schlägt OpenGewerk vor, denn auf der Rechnung steht er nicht. Die Migration 0201 bringt die drei neuen Arten, ihre
  Rücknahme hält an, solange eine Rechnung eine davon hat. Stehen Ware, Bauleistung und EU-Leistung auf einer Rechnung,
  zählt jede Steuer in dem Monat, in dem sie entsteht (#1349): bei der EU-Leistung mit der Leistung, bei Ware und
  Bauleistung mit der Rechnung, spätestens am Ende des Monats nach der Lieferung. Fällt das auf einen anderen Tag als
  die Buchung der Rechnung, bekommt die Steuer eine eigene; die Migration 0209 bringt die Spalte für die der
  EU-Leistung, und ihre Rücknahme hält an, solange eine Rechnung eine solche Buchung hat. Ware zum Nullsteuersatz, etwa
  für die eigene Photovoltaikanlage, hat eine eigene Auswahl ohne Steuer; ihr Wert steht in Kennzahl 90 der
  Voranmeldung (#1347), auch er in dem Monat, in dem die Steuer entstünde.
- Eingangsrechnungen bar aus der Kasse bezahlen (#1324). Wer im Baumarkt Schrauben bar bezahlt, konnte die Rechnung
  bisher erfassen, aber nicht aus der Kasse bezahlen, und das Kassenbuch stimmte nicht mit der Kasse überein. Jetzt
  fragt die Zahlung, ob über die Bank oder bar bezahlt wurde, und das Kassenbuch bekommt die Zeile mit Lieferant und
  Nummer in derselben Transaktion. Reicht der Bestand nicht, sagt die Ablehnung, wie viel in der Kasse ist. Storniert
  wird nur im Kassenbuch, danach ist die Rechnung wieder offen. Wer freigeben und Zahlungen erfassen darf, erledigt den
  kleinen Einkauf mit „Freigeben und bar bezahlen“ in einem Schritt. Die Migration 0200 bringt dafür
  `cash_entries.incoming_payment_id`; ihre Rücknahme hält an, solange so eine Zeile im Kassenbuch steht. Auslagen
  eines Mitarbeiters gehören nicht dazu, dieses Geld kam nicht aus der Kasse.
- Gründe für eine Ablehnung, Ausnahmen von der Bewilligung und der halbe Anspruch im zweiten Jahr stehen im Regelpaket
  zum Bildungsurlaub als Felder (#1314). Nennt das Gesetz eines Landes dafür eine Zahl, sagt die Akte einer Person
  jetzt, wann der Betrieb ablehnen darf, zum Beispiel in Thüringen gestaffelt nach der Größe des Betriebs. Bisher stand das
  nur im Text, den eine Anwendung nicht auswerten kann, und welches Land eine Schiedsstelle kennt, stand im Code. Die
  Zahlen rechnet OpenGewerk nicht nach: Wie viele Beschäftigte zählen, weiß der Betrieb.
- Bildungsurlaub in Sachsen ab dem 01.01.2027 (#1297). Das Sächsische Qualifizierungszeitgesetz gibt drei Tage im
  Kalenderjahr, zum ersten Mal für 2027. Anzukündigen sind sie zwölf Wochen vorher, und ohne Ablehnung binnen vier Wochen
  gelten sie als erteilt; beides rechnet OpenGewerk jetzt wie bei den anderen Ländern aus. Weil die Ankündigung so lange vorher
  fällig ist, lässt sich ein Kurs für 2027 schon 2026 beantragen. Auf der Baustelle steht unter „Urlaub“ deshalb auch, was
  erst im nächsten Jahr oder danach beginnt, und lässt sich dort zurückziehen; bisher war ein solcher Antrag bis zum
  Jahreswechsel nicht zu sehen, auch einer auf Urlaub. Eine Person kann höchstens 50 offene Anträge zugleich haben, damit
  die Liste des Büros schnell bleibt. In jedem Land, das die Wochen ab dem Antrag zählt, endet
  die Frist für die Ablehnung außerdem nie an einem Wochenende oder Feiertag, sondern am nächsten Werktag (§ 193 BGB).
  Sonst gälte ein Antrag zu früh als bewilligt. Bisher fehlte das Gesetz, weil das
  amtliche Portal am 15.12.2026 nichts ausgeliefert hat. Wer mit Kundschaft oder Beschäftigten in Sachsen arbeitet, hat damit auch
  Prüfpflichten und Rauchwarnmelder aus dem amtlichen Text statt aus einer Abschrift; geändert hat sich an ihnen
  nichts.
- BWA je Monat (#343). Unter „BWA“ steht, was ein Monat gebracht und gekostet hat, vom Umsatz über den Rohertrag bis zum
  vorläufigen Ergebnis, daneben der Vormonat, derselbe Monat im Vorjahr und die Summen seit Januar, soweit es dafür
  Buchungen gibt. Banken und Steuerberatungen fragen im laufenden Jahr danach, und der Betrieb sieht, welcher Monat sich
  gelohnt hat. Gerechnet wird aus dem Journal nach den Rechnungen, nicht nach den Zahlungen. Als PDF geht sie auf eine
  Seite zum Weitergeben, mit denselben Vergleichen und den Beträgen, die in keine Zeile gehören. Löhne und Abschreibungen zählen nur, wenn sie von Hand gebucht sind; die Seite und das PDF sagen
  es. Sehen können sie Inhaber und Buchhaltung.
- Einnahmenüberschussrechnung aus der Buchhaltung und Buchungen von Hand (#341). Unter „EÜR“ steht der Gewinn eines
  Jahres in den Zeilen und Kennzahlen der Anlage EÜR, zum Übertragen in ELSTER, als CSV und als PDF. Es zählt der Tag,
  an dem Geld fließt: eine Rechnung im Jahr ihrer Zahlung, eine Eingangsrechnung mit dem Teil, der überwiesen ist.
  Umsatzsteuer, die in den ersten zehn Tagen eines Jahres fällig ist und bezahlt wird, zählt zum Jahr davor. Nicht
  abziehbare Beträge stehen daneben und mindern den Gewinn nicht. Was keine Rechnung hat, bucht der Betrieb jetzt im
  Journal mit „Buchung erfassen“: Löhne, Versicherungen, die Umsatzsteuer an das Finanzamt und die Abschreibungen, die
  es bis zur Anlagenbuchhaltung nur so gibt. Auf Konten mit Umsatzsteuer, auf Kasse, Forderungen und Verbindlichkeiten
  geht keine Buchung von Hand, damit Voranmeldung, Kassenbuch und offene Posten stimmen. Eine solche Buchung lässt sich
  stornieren. Die Migration 0199 lässt die neue Art der Buchung zu; ihre Rücknahme hält an, solange es eine gibt.
  Einschränkungen: Hinterlegt ist der Vordruck für 2026. Andere Zahlungen um den Jahreswechsel, die sich regelmäßig
  wiederholen, ordnet OpenGewerk nicht um, Guthaben von Kunden stehen erst darin, wenn sie einer Rechnung zugeordnet
  sind, dann aber an dem Tag, an dem das Geld kam, eine Buchung von Hand zählt an ihrem Tag, auch wenn das Geld erst
  später fließt, und die private Nutzung eines Firmenwagens lässt sich noch nicht buchen. Was eine Rechnungskorrektur
  dem Kunden gutschreibt, bleibt Einnahme, bis es zurückgezahlt ist, und Storniertes zählt in keinem Jahr. Wie die
  Voranmeldung trägt die EÜR „Vorschau, nicht abgabefertig“. Zahlungen, die vor dem Kontenrahmen eingegangen sind,
  stehen nicht im Journal, zählen hier aber mit; den Teil der Rechnung, den sie bezahlt haben, trägt der erste Start
  nach dem Update nach, und bis dahin sagt es ein Hinweis. Material auf Lager und Anzahlungen an Lieferanten zählen mit
  ihrer Zahlung, und eine Zahlung ohne passende Zeile steht unter „Ohne Zeile“, statt zu fehlen; Gewinnabführung und
  Verlustübernahme erscheinen auch in der BWA (#1472). Umsatzsteuer, die in einer Buchung gezahlt und erstattet wird,
  steht womöglich nur mit dem Unterschied da. Die Zuordnung der Konten ist damit gegen Kontenrahmen und Anleitung
  geprüft (#1146).
- Umsatzsteuer-Voranmeldung aus dem Journal (#342). Bisher rechnete der Betrieb sie außerhalb von OpenGewerk, obwohl
  jede Steuer schon gebucht war. Unter „Umsatzsteuer“ stehen jetzt die Voranmeldungen eines Jahres mit dem Tag, bis zu
  dem sie abzugeben sind, und jede zeigt ihre Beträge so, wie der Vordruck des Finanzamts sie ordnet: Zeile, Kennzahl,
  Bemessungsgrundlage in vollen Euro und Steuer. Wer sie abgibt, liest sie ab und tippt sie in ELSTER ein; OpenGewerk
  schickt nichts an das Finanzamt. Danach wird die Abgabe vermerkt. Das schreibt die Monate im Journal fest und hält die
  gemeldeten Werte, wie sie waren. Ist in der Zwischenzeit etwas gebucht worden, sagt es die Seite, statt andere Werte
  festzuhalten, als jemand abgelesen hat. Das gilt auch für Beträge, die in keine Kennzahl gehören, und für eine
  Zahlung, die erfasst wird, während jemand ihren Monat festschreibt: Sie wird abgelehnt und lässt sich gleich noch
  einmal erfassen, sonst stünde sie in keiner Voranmeldung. Steht eine Zahlung von früher noch nicht im Journal, sagen es Voranmeldung, EÜR und BWA, und vermerkt wird erst danach. Ein Storno, eine Buchung von Hand und das Festschreiben
  brachen bisher manchmal ab, wenn im selben Moment jemand eine Zahlung erfasste; jetzt warten sie kurz aufeinander
  (#1342). Ein Umsatz zählt bei Soll-Versteuerung mit der Leistung, bei Ist-Versteuerung mit der Zahlung, eine Anzahlung
  immer mit dem Geld. Monat oder Quartal, Dauerfristverlängerung und Sondervorauszahlung stehen unter „Einstellungen“,
  „Steuern“; die Sondervorauszahlung gilt für ihr Jahr und wird in der letzten Voranmeldung angerechnet. Einem
  Kleinunternehmer sagt die Seite, dass er keine abgibt, außer er schuldet Steuer nach § 13b UStG. Zeiträume, die vor
  der ersten Buchung im Journal lagen, stehen ohne Mahnung in der Liste. Die Werte lassen sich als CSV speichern. Über
  jeder Voranmeldung steht „Vorschau, nicht abgabefertig“, bis eine Steuerberatung die Auswertung geprüft hat. Sehen
  können sie Inhaber und Buchhaltung. Die Migration 0198 legt die Tabelle der abgegebenen Voranmeldungen an; ihre
  Rücknahme hält an, solange eine vermerkt ist. Einschränkungen: Hinterlegt ist der Vordruck für 2026, für ein anderes
  Jahr zeigt OpenGewerk keine Kennzahlen; der für 2027 kommt mit #1326. Für einen steuerfreien Umsatz ohne Rechnung,
  etwa aus dem Kassenbuch, nennt die Seite den Betrag und keine Zeile.
- Die Buchhaltung wird gegen Fälle mit Quelle und gegen ganze Betriebe geprüft (#323). Für jede Belegart und jede
  Steuergruppe steht ein Buchungssatz mit seiner Fundstelle in den Tests, aus einem Fachbeitrag oder, wo es keinen gab,
  nach Gesetz und Kontenrahmen. Dazu erzeugen sie zufällige Betriebe mit Rechnungen, Zahlungen und Stornos und rechnen
  nach, dass Soll und Haben gleich sind und die Umsatzsteuer im Journal der auf den Belegen entspricht. Beim Bau der
  Voranmeldung hat das schon geholfen: Es fand Abschläge, deren Steuer auf null Cent rundet und die dadurch nicht
  mitzählten.
- Eingangsrechnungen erfassen, freigeben und bezahlen (#338). Bisher endete der Weg einer Lieferantenrechnung in der
  Ablage: OpenGewerk kannte die Forderungen des Betriebs, aber nicht, was er selbst schuldet. Eine empfangene E-Rechnung
  wird jetzt ohne Tippen zur Eingangsrechnung, mit Nummer, Tagen, Skonto und einem Betrag je Steuersatz; den Lieferanten
  kennt das Formular von der letzten Rechnung oder am Namen. Eine Rechnung auf Papier wird eingetragen und bekommt ihre
  Datei dazu, ein PDF oder ein Bild. Jeder Betrag hat sein Konto, seine Steuer und wahlweise einen Auftrag. Das Formular
  bietet nur Konten an, die zur Steuer passen. Wer freigeben darf, gibt die Rechnung frei, und damit ist sie gebucht:
  Aufwand, Vorsteuer und Verbindlichkeit, bei einer Bauleistung nach § 13b UStG Umsatzsteuer und Vorsteuer zugleich, bei
  einem Kleinunternehmer brutto. Gezählt wird die Vorsteuer ab dem Tag, an dem Leistung und Rechnung beide da sind. Die
  Steuer nach § 13b entsteht schon mit dem Rechnungsdatum, nicht vor der Leistung und spätestens am Ende des Monats
  danach; gehört sie damit zu einem anderen Tag als der Rest, bekommt sie ihre eigene Buchung. Ist ihr Monat
  festgeschrieben, steht sie im ersten offenen. Fehlt eine Pflichtangabe nach § 14 Abs. 4 UStG, steht das an der Rechnung,
  bis 250 Euro mit den Erleichterungen für Kleinbeträge, die bei § 13b nicht gelten. Ihre Vorsteuer
  wird erst mit einer vollständigen Rechnung abgezogen, bis dahin ist der ganze Betrag Aufwand. Unter „Zu zahlen“ steht, was zuerst zu
  überweisen ist: nach dem letzten Tag mit Skonto, sonst nach der Fälligkeit. Eine Frist erinnert daran, und ihre Aufgabe
  bekommt nur, wer Eingangsrechnungen sehen darf. Überwiesen wird bei der Bank; die Zahlung trägt das Büro danach ein, auch in
  Teilen. Das Skonto richtet sich nach dem Tag der Zahlung, nicht nach dem Tag, an dem sie eingetragen wird; mehrere
  Zahlungen in der Frist teilen sich ein Skonto, und es mindert Aufwand und Vorsteuer. Eine falsche Zahlung und eine freigegebene Rechnung lassen sich
  stornieren, die Buchungen werden mit Gegenbuchungen aufgehoben. Freigeben dürfen Inhaber und Buchhaltung, erfassen auch
  das Büro; die Migration 0197 gibt Inhabern und Buchhaltung das neue Recht `incoming_invoice.approve` und legt die Tabellen an. Ihre
  Rücknahme hält an, solange eine Rechnung erfasst ist. Die empfangenen E-Rechnungen stehen jetzt unter `/e-rechnungen`.
  Das Recht `payment.write` heißt jetzt „Zahlungen erfassen“, denn es gilt für Eingänge und für Zahlungen an Lieferanten.
  Einschränkungen: Eine Rechnung in fremder Währung trägt das Büro in
  Euro umgerechnet ein. Wird sie erst nach der Freigabe berichtigt, ist sie zu stornieren und neu zu erfassen.
- E-Rechnungen empfangen (#337). Unter „Buchhaltung“ gibt es jetzt „Eingangsrechnungen“: Das Büro nimmt dort eine
  XRechnung in UBL oder CII oder ein ZUGFeRD-PDF auf, sieht sie in lesbarer Form und kann das Original Byte für Byte
  wieder herunterladen. Seit 2025 muss jeder Betrieb im Inland E-Rechnungen annehmen können, und wer das XML nur im
  Postfach liegen hat, kann es weder lesen noch so aufbewahren, wie es kam. Beim Aufnehmen prüft OpenGewerk die
  Pflichtangaben, Summen und Steuern nach EN 16931 und bei einer XRechnung die deutschen Regeln, bei CII dazu das Schema.
  Jeder Befund steht mit der Nummer der Regel und einem deutschen Satz da, den das Büro dem Rechnungssteller schicken
  kann; nur was das Schema meldet, steht auf Englisch dabei. Aufbewahrt wird die Rechnung trotzdem. Damit OpenGewerk
  nichts beanstandet, was erlaubt ist, hält ein Test diese Regeln gegen 292 amtliche Prüffälle der EN 16931 (#1339). Fehlt bei CII die
  Währung an der Umsatzsteuer, sagt OpenGewerk das jetzt auch. Die
  Datei kommt von außen: Auch ihre Anhänge gehen durch den Virenscanner, und ein PDF wird nur so weit ausgepackt, wie
  eine Rechnung groß sein kann. Dieselbe Datei wird beim zweiten Mal erkannt, und kommt dieselbe Nummer
  vom selben Rechnungssteller in einer anderen Datei, weist die Ansicht darauf hin. Sehen und aufnehmen dürfen das
  Inhaber, Büro und Buchhaltung; die Migration 0196 gibt diesen Rollen die beiden neuen Rechte und legt die Tabelle
  `received_invoices` an. Ihre Rücknahme hält an, solange eine Rechnung aufgenommen ist. Einschränkung: UBL und das
  Profil EXTENDED von ZUGFeRD werden nicht gegen ihr Schema gehalten.
- Prüfpflicht des Landes je Anlage (#1304). Hat ein Objekt zwei Anlagen derselben Art, etwa zwei Lüftungsanlagen aus
  verschiedenen Jahren, lässt sich die Pflicht mit dem Plus an der übernommenen für die weitere Anlage noch einmal
  übernehmen, mit eigener letzter Prüfung. Bisher gab es je Objekt und Anlagenart nur eine, obwohl die beiden an
  verschiedenen Tagen geprüft werden. Dieselbe Anlage bekommt die Pflicht nur einmal, auch wenn zwei Leute den Vorschlag
  zugleich offen haben. Die Migration 0195 ändert dafür den Index; ihre Rücknahme hält an, solange ein Objekt die Pflicht
  für mehrere Anlagen hat.
- Die Frist einer Prüfung nach Landesrecht fragt nach dem Tag der Prüfung (#1307). In der Liste der Fristen steht dort
  „Geprüft“ statt „Erledigt“; der Tag wird die letzte Prüfung am Objekt, und die Frist rückt sofort auf die nächste vor.
  Warum: Die nächste Prüfung zählt ab der letzten. Wurde die Frist erledigt, ohne dass jemand am Objekt den Tag eintrug,
  kam nie wieder eine Erinnerung. Die Aufgabe „Prüfung veranlassen“ schließt die Frist deshalb auch nicht mehr: Ist sie
  erledigt, ist die Prüfung beauftragt, aber noch nicht gemacht.
- Hinweis der Verordnung an einer übernommenen Prüfpflicht (#1308). Manche Prüfverordnungen sagen zu einer Anlage noch
  etwas dazu, etwa dass in Berlin bei der Sicherheitsbeleuchtung nur bestimmte Sachkundige prüfen dürfen. Der Vorschlag am
  Objekt zeigte das schon, nach der Übernahme war es weg. Jetzt wird der Hinweis mit übernommen und steht in beiden
  Dialogen, so wie er am Tag der Übernahme lautete; ändert sich die Verordnung später, bleibt die Pflicht, wie sie ist.
  Pflichten von vor dem Update haben keinen Hinweis. Die Migration 0194 bringt dafür `site_state_duties.system_note`.
- Kunde an einer Zeile im Kassenbuch und an einer Eröffnungsbuchung (#1291). Bei einer Einlage, einer Entnahme, einer
  Bareinnahme ohne Rechnung und einer Eröffnungsbuchung im Journal lässt sich jetzt der Kunde wählen, um den es geht.
  Bisher hatten diese Einträge nur einen freien Text, und ein Name darin, etwa „Rückgabe an Familie Berg“, stand in
  keiner Auskunft nach Art. 15 DSGVO. Mit dem Kunden findet die Auskunft den Eintrag samt seinem Storno, bei einer
  Eröffnungsbuchung auch ihre Konten und Beträge. Das Formular sagt, dass Namen nicht in den Text gehören, weil er sich
  später nicht mehr ändern lässt. Der Kunde steht danach in der Zeile, außer er ist nach einer Löschanfrage gesperrt
  oder gelöscht; einen solchen nimmt ein neuer Eintrag nicht an. Eine Zeile im Kassenbuch zählt als Kontakt
  für die Löschfrist, solange sie nicht storniert ist, so wie eine Zahlung. Wird der Kunde gelöscht, bleibt der Eintrag mit seinem Text
  stehen, denn Kassenbuch und Journal werden aufbewahrt und nie geändert. Einschränkung: Einträge von vor dem Update
  nennen keinen Kunden und bekommen auch keinen mehr; ein Name, der dort im Text steht, fehlt weiter in der Auskunft.
  Die Migration 0193 bringt dafür `cash_entries.customer_id` und `journal_entries.customer_id`.
- Hinweis auf die Solarpflicht im Angebot einer PV-Anlage (#1295). Ein Angebot über eine PV-Anlage an einem Objekt in
  Deutschland hat jetzt eine Karte mit der Solarpflicht des Landes, gelesen aus dem Recht der Länder im Fundament. Sie
  steht neben dem festgeschriebenen Angebot und im Entwurf unter den Positionen, weil der Kopf des Entwurfs die ganze
  Breite braucht. Das Büro wählt den Anlass, also Neubau, Dachsanierung, Parkplatz oder was das Gesetz des Landes
  sonst kennt, und die Karte nennt je Nutzung, ab wann die Pflicht gilt und, wo das Gesetz es nennt, bis wann, ab
  welcher Fläche oder Zahl der Stellplätze, den Mindestanteil der Fläche, den Nachweis mit seiner Frist, wo das Gesetz
  einen verlangt, und die Fundstelle. Ab 2027 gilt daneben in jedem Land die Solarpflicht des Bundes (§ 106 GModG); sie
  steht als Bundesrecht dabei (#1474). Als Angebot über eine PV-Anlage zählt eines, dessen Anlage eine PV-Anlage ist,
  oder eines ohne Anlage mit einer Position zum Nullsteuersatz; eines, dessen Anlage ein Speicher ist, zählt nicht.
  Das Land ist das am Objekt eingetragene oder das seiner Postleitzahl, und das Objekt ist das des Angebots, sonst das
  seiner Anlage oder seines Auftrags. Gespeichert wird der Anlass nicht, denn die Karte ist eine Information fürs
  Gespräch mit dem Kunden: Ob die Pflicht greift, entscheidet der Betrieb.
- Bildungsurlaub als Art einer Abwesenheit (#1294). Neben Urlaub und Krankheit gibt es jetzt Bildungsurlaub in den
  Ländern mit einem Gesetz; Bayern hat keines, Sachsen erst ab 2027 (#1297). Was gilt, kommt aus dem Recht der Länder im
  Fundament: die Tage je Zeitraum, ob der Zeitraum ein oder zwei Jahre dauert und wo er beginnt, die Wartezeit, wie
  lange vorher anzukündigen ist und bis wann das Büro ablehnen kann. Maßgeblich ist das Land, in dem die Person
  arbeitet; vorgegeben ist das Land des Betriebs, und an den Abwesenheiten einer Person lässt sich ein anderes
  einstellen. Beantragt wird wie Urlaub, auf der Baustelle mit der Wahl der Art. Wo das Gesetz eine Bewilligung ohne
  Antwort kennt (nicht in Bremen, Hamburg, Mecklenburg-Vorpommern, Rheinland-Pfalz, Sachsen-Anhalt und
  Schleswig-Holstein), sieht das Büro bei jedem Antrag den letzten Tag für eine Ablehnung. Er wird beim Antrag
  festgehalten, ein später geändertes Land verschiebt ihn nicht, und ein offener Antrag lässt sich deshalb nicht ändern.
  Danach lässt sich der Antrag nicht mehr ablehnen, und der Lauf jede Minute trägt ihn als freigegeben ein, weil das
  Gesetz ihn dann als bewilligt ansieht. Bildungsurlaub zählt nicht auf den Jahresurlaub, im Zeitkonto zählt er wie
  Urlaub, und ein Tag, an dem jemand krank ist, zählt auch hier nicht. Wer weniger als fünf Tage in der Woche arbeitet,
  hat anteilig weniger Tage, gerundet auf halbe. Wer in Mecklenburg-Vorpommern oder Rheinland-Pfalz in einem geraden
  Jahr eintritt, hat in diesem Jahr die Hälfte. Wartezeit, späte Ankündigung und mehr Tage als der Anspruch sind
  Hinweise, keine Sperre, weil ein Betrieb freiwillig mehr geben darf. Ob ein Kleinbetrieb ablehnen darf, nennt die
  Seite als Hinweis mit Fundstelle; die Beschäftigten zählt OpenGewerk nicht. Einschränkungen: Die Wartezeit zählt ab
  dem Eintritt in diesen Betrieb, nicht ab der ersten Arbeit in dem Land. Ein Antrag, der erst nach dem Tag gestellt
  wird, bis zu dem das Büro ablehnen kann, löst keine Bewilligung von selbst aus. Nennt ein Gesetz Gründe für eine
  Ablehnung mit einer Zahl, stehen sie in der Akte, etwa in Baden-Württemberg der Kleinbetrieb mit Stichtag und Zählung
  der Teilzeit (#1314). Dass dort die Bewilligung ohne Antwort entfällt, wenn die Schiedsstelle angerufen ist, trägt das
  Büro am offenen Antrag ein, solange der letzte Tag für eine Antwort noch kommt: Danach gibt der Lauf ihn nicht von
  selbst frei, und ablehnen bleibt möglich. Ist zu einem Gesetz noch eine Frage offen, sagt die Seite das.
- Prüfpflichten des Landes und Rauchwarnmelder am Objekt (#1293). Ein Objekt kennt jetzt sein Bundesland, das die
  Postleitzahl setzt und das Büro ändern kann, und wahlweise die Gebäudeart eines Sonderbaus. Am Objekt stehen dann die
  Prüfungen, die die Prüfverordnung des Landes für diese Gebäudeart verlangt, je Anlage mit Frist, Prüfer und
  Fundstelle, und die Pflicht zu Rauchwarnmeldern aus der Landesbauordnung. Ein Vorschlag wird erst zur Frist, wenn das
  Büro ihn übernimmt: fällig eine Frist nach der letzten Prüfung, ohne bekanntes Datum sofort, und wo die Verordnung
  keine Frist nennt (Bayern), legt das Büro sie fest. Gilt eine Verordnung für jedes Gebäude, aber nur für Anlagen,
  die das Bauordnungsrecht fordert, fragt der Vorschlag danach, statt eine Pflicht zu behaupten. Bisher lag das
  Landesrecht nur im Fundament bereit; jetzt erinnert die Fristen-Engine an die Prüfungen, die ein Elektrobetrieb für
  seine Kunden veranlassen oder selbst machen darf. Die Zuordnung der Postleitzahlen stammt von GeoNames (CC BY 4.0);
  wo eine Postleitzahl in zwei Ländern liegt, bleibt das Land offen, bis das Büro es wählt. Codes von Großempfängern
  zählen dabei nicht, und ein Code, der über die Grenze eines Stadtstaats reicht, bleibt ebenfalls offen. Eine Pflicht
  hängt wahlweise an einer Anlage des Objekts; wird die Anlage gelöscht oder an ein anderes Objekt verschoben, erinnert
  die Pflicht ohne sie weiter. Mehrere Anlagen derselben Art haben je ihren eigenen Prüftermin (#1304), und
  erledigt ist eine solche Frist mit dem Tag der Prüfung (#1307).
- Das Recht der Länder für alle 16 Länder im Fundament (#1292, ADR 0018): die gesetzlichen Feiertage, die Prüfung technischer
  Anlagen nach dem Bauordnungsrecht, die Rauchwarnmelder der Landesbauordnungen, die Solarpflicht und der
  Bildungsurlaub, je Land mit Fundstelle, Gesetz und dem Tag, ab dem und bis zu dem es gilt. Bisher stand nur das
  Feiertagsrecht für alle Länder bereit, das Bauordnungsrecht nur für Baden-Württemberg in der Haustechnik. Jede
  Angabe ist an der amtlichen Quelle gelesen und ein zweites Mal dagegen geprüft; wo etwas offen blieb, sagt sie es selbst (#1296). Ein falscher Eintrag fällt beim Laden auf, nicht erst bei einer Frage, und dreißig Tage bevor eine Vorschrift
  mit festem Ende ausläuft, legt der Workflow „Regelpakete erneuern“ ein Issue an. Die Feiertage liest die
  Handwerkersoftware jetzt von dort; das übrige Recht hat einen eigenen Einstieg
  (`@opengewerk/platform-domain/state-law`), und was sie daraus macht, steht unter #1293, #1294 und #1295.
- Ein Kassenbuch ohne Kassenfunktion unter „Buchhaltung“ (#336). Jede Bewegung von Bargeld steht auf einer eigenen
  Zeile mit fortlaufender Nummer, Tag, Betrag und dem Bestand danach; am Ende jedes Tages steht der Bestand der Kasse.
  Eingetragen werden eine Rechnung, die bar bezahlt wurde (eine Zahlung auf die Kasse, wie unter „Offene Posten“), eine
  Bareinnahme ohne Rechnung mit ihrer Umsatzsteuer und einer Notiz, Einlage und Entnahme sowie Abhebung und Einzahlung
  über Geldtransit. Jede Zeile wird sofort gebucht und festgeschrieben, eine falsche hebt ein Storno mit eigener Nummer
  auf, und der Bestand fällt nach keiner Zeile unter null. Auf der Baustelle vermerkt der Monteur am Auftrag, was ein
  Kunde bar bezahlt hat. Im Büro steht es als „Beim Monteur“, bis das Büro das Geld entgegennimmt; die Zahlung zählt
  dann ab dem Tag beim Kunden, in die Kasse kommt das Geld am Tag der Übergabe. Eine Barzahlung wird im Kassenbuch
  storniert, nicht unter „Offene Posten“. Nimmt das Storno einer Schlussrechnung eine Barzahlung mit, erfasst es sie
  selbst als Guthaben des Kunden neu (eine Neubuchung und ein Storno im Kassenbuch), denn ein Storno bewegt kein
  Bargeld. Bargeld beim Monteur hält die Löschung des Kunden auf. Warum: Im Handwerk wird auch bar bezahlt, etwa bei
  der Abrechnung vor Ort, und das musste bisher außerhalb von OpenGewerk aufgezeichnet werden. Eine Registrierkasse ist
  das Kassenbuch nicht: Es druckt keinen Bon und kassiert nicht. Eine Barausgabe für Material ist eine
  Eingangsrechnung, die aus der Kasse bezahlt wird (#1324). Einschränkungen: Einlage und Entnahme buchen auf die Privatkonten, auch in einer GmbH. Skonto bietet das
  Kassenbuch nicht an; zieht ein Kunde bei Barzahlung Skonto ab, bleibt der Rest der Rechnung offen. Bargeld beim
  Monteur nimmt das Büro auch für einen Kunden entgegen, der inzwischen gelöscht oder nach einer Löschanfrage gesperrt
  ist, dann als Guthaben, das ihm nur zurückgezahlt wird; die Rechnungen eines gesperrten Kunden stehen dabei noch
  nicht zur Wahl (#1289).

- Ein Virenscanner prüft jede Datei, bevor sie gespeichert wird (#340): Fotos und Dateien aus Baustelle und Büro, das
  Logo des Briefkopfs und die Dateien eines Artikelimports. Findet ClamAV etwas, wird die Datei nicht gespeichert, und
  jeder Inhaber bekommt eine Aufgabe am Tag, die die Funde nennt. Kann der Scanner eine Datei gerade nicht prüfen, etwa während er startet,
  wird sie für diesmal abgelehnt, und ein Gerät schickt sie später noch einmal; lässt sie sich gar nicht ganz prüfen, etwa ein zu
  tief verschachteltes Archiv oder eines mit Passwort, wird sie abgelehnt. Er prüft höchstens zwei Dateien zugleich, je
  Betrieb und je Konto eine, damit kein Absender ihn den anderen Betrieben der Instanz wegnimmt. Der Dienst startet von Haus aus mit und braucht rund 1 GiB Speicher; mit
  `SCANNER_REPLICAS=0` in `docker/.env` ist er aus, dann steht überall, wo Dateien hereinkommen, dass nichts geprüft wird. Warum:
  Mit dem Empfang von E-Rechnungen kommen Dateien von außen in die Instanz, und ein Foto vom Telefon kann ebenso
  etwas mitbringen.

- Die Rolle Buchhaltung, unter „Zugänge“ wählbar wie die anderen (#325). Sie liest Kunden, Aufträge und Belege, trägt
  Zahlungen ein und führt das Journal, und sie arbeitet nur mit zweitem Faktor. Belege schreibt und stellt sie nicht aus,
  und Objekte, Anlagen und Dateien sieht sie nicht; „Objekte“ und „Anlagen“ stehen nur noch in der Navigation, wer sie
  lesen darf.
  Jeder Betrieb, den es schon gibt, bekommt die Rolle mit dem Update. Warum: Die Buchhaltung ist der Kern von Phase 3,
  und wer die Bücher führt, braucht weder die Arbeit auf der Baustelle noch das Recht, Belege auszustellen. Einschränkung:
  Legt eine ältere Fassung in der kurzen Zeit zwischen Migration und Neustart einen Betrieb an, fehlt ihm die Rolle; das
  gilt genauso für ein neues Recht.

- Eine festgeschriebene Mahnung lässt sich stornieren (#1261). Das Storno ist ein eigener Beleg aus dem Nummernkreis
  der Mahnungen: Es nennt die Mahnung, nimmt Gebühr, Zinsen und Pauschale mit umgekehrtem Vorzeichen zurück und
  storniert ihre Buchung, die Rechnungen selbst berührt es nicht. Danach zählt die Mahnung im Mahnwesen nicht mehr,
  weder als Stufe noch für den Beginn des Verzugs, die Zinsen oder die Pauschale. Storniert wird sie erst, wenn ihre
  Zahlungen storniert sind und keine spätere Mahnung ihrer Rechnungen mehr steht. Eine Mail zu einer stornierten
  Mahnung nimmt OpenGewerk nicht mehr an, und eine schon eingereihte scheitert, wenn sie an die Reihe kommt; nur eine,
  die in den Sekunden des Versands storniert wird, geht noch hinaus. Die Mail zum Storno nennt keinen Betrag.
  Warum: Eine Zahlung, die schon vor
  der Mahnung da war und erst danach erfasst wurde, oder ein Verzicht auf Gebühr und Zinsen ließ die Forderung bisher
  stehen, ohne Weg hinaus.
- Ein Fund des Virenscanners kommt jetzt auch per E-Mail und Push an jeden Inhaber, der noch im Betrieb arbeitet (#1299),
  einmal je Person und Tag, neben der Aufgabe. Die E-Mail nennt wie die Aufgabe Absender, Fund und Prüfsumme, die
  Push-Nachricht nur, dass eine Datei abgewiesen wurde; unter „Konto“ lässt sie sich abschalten. Ob jemand heute schon
  per Push davon erfahren hat, hält die neue Tabelle `infected_file_marks` bis zum nächsten Tag fest, unabhängig von der
  E-Mail und von den Geräten (Migration `0189_infected_file_messages`). Warum: Wer gerade nicht in OpenGewerk schaut,
  erfuhr von einem Fund bisher erst später.
- An jedem Pull Request steht jetzt, wie viel des Codes die Tests durchlaufen, verglichen mit `main` (#1340). Die CI misst
  alle sieben Pakete und meldet GitHub einen gemeinsamen Bericht. Warum: Bisher sagte ein grüner Lauf nur, dass die
  vorhandenen Tests stimmen; dass zu neuem Code gar keiner gehört, fiel erst beim Lesen auf. Gemessen wird in eigenen Jobs
  neben den Tests, weil das Messen den Code bremst und einige Tests eine Zeitschranke halten. Auf dem eigenen Rechner geht
  es je Paket mit `--coverage`. Pull Requests aus Forks und von Dependabot bleiben ohne Zahl, ihr Token darf nichts melden.

### Geändert

- Alle Actions in den Workflows sind an einen Commit geheftet, auch die von GitHub selbst, und die CI lehnt einen Aufruf
  mit einem bloßen Tag ab (#1467). Warum: Ein Tag lässt sich nachträglich verschieben, und dann liefe beim Bauen Code,
  den hier niemand gesehen hat.
- Das Fundament legt die Identität einer Anfrage unter neutralen Namen ab, `platformIdentity` und `platformUser`, und die
  Anwendung übernimmt sie von dort (#1426). Warum: Beide trugen den Produktnamen, und das Fundament soll keine Anwendung
  kennen. Am Verhalten ändert sich nichts.
- Die Tests laufen in der CI in sieben Teilen nebeneinander, jeder mit eigener Datenbank, und „Breiten und Auflösungen“
  misst hell und dunkel in zwei Jobs (#1454). Warum: Ein Durchlauf dauerte bis zu 45 Minuten, und 43 davon liefen zwei
  Testreihen nacheinander, weil sie sich eine Datenbank teilten. Welche Datei in welchen Teil kommt, richtet sich nach
  ihrer Dauer, und eine Prüfung stellt sicher, dass jede genau einmal lief. Ein neuer Push auf einen Pull Request beendet
  dessen Lauf davor, und die Codeabdeckung beginnt erst nach den Tests.
- better-auth und sein Passkey-Baustein stehen auf 1.7.32 statt 1.7.29 (#1415). Warum: Es ist die neueste Fassung, und sie
  verlangt von sich aus ein zod mit der Korrektur zu GHSA-mrhx-c7xc-m3w5. Der eigene Eintrag dafür in
  `pnpm-workspace.yaml` entfällt damit.
- Dependabot hebt die Schritte von `github/codeql-action` jetzt zusammen in einem Pull Request an. Warum: `init` und
  `analyze` müssen dieselbe Fassung haben, sonst bricht die Analyse ab. In OpenGewerk/.github hatte Dependabot für jeden
  der beiden Schritte einen eigenen Pull Request geöffnet, und beide blieben rot (OpenGewerk/.github#79,
  OpenGewerk/.github#80).
- Die Vorlagen für den Proxy (`docker/proxy/apache.conf`, `docker/proxy/nginx.conf`) lassen Kontoauszüge, E-Rechnungen und
  den Beleg zu einer Eingangsrechnung über 2 MB durch (#1385). Wer seinen Proxy nach einer der Vorlagen eingerichtet hat,
  übernimmt die Änderung von Hand: bei nginx den neuen Block, bei Apache die erste Bedingung. Sonst antwortet er auf
  größere Dateien mit 413. Warum: Die Anwendung nimmt sie bis 25 MB an, und ein Kontoauszug über ein ganzes Jahr oder ein
  PDF mit eingescannten Anhängen liegt leicht über 2 MB.
- Zuständig für eine Frist kann nur noch jemand sein, der sehen darf, worum es geht (#338). Das gilt für Zahlungen an
  Lieferanten, überfällige Rechnungen, Auskunfts- und Löschanfragen und die Löschfristen. Steht in den Einstellungen
  jemand ohne das passende Recht, übergeht OpenGewerk die Person und nimmt den Nächsten, zuletzt den Inhaber. Bisher
  bekam so jemand eine Aufgabe, deren Frist ihm die Liste nicht zeigt.
- Die Meldung eines Funds des Virenscanners per Mail und Push ist robuster (#1303). Mail und Push aller Inhaber
  starten nebeneinander, damit kein Push hinter einer wartenden Mail kurz vor Mitternacht verfällt. Lässt sich der Name
  des Absenders nicht lesen, steht in Aufgabe und Mail „Jemand“, statt dass die Meldung ganz ausfällt. Ein Betrieb ohne
  eingerichteten Mailserver bekommt keine Mail eines Funds mehr; sie hätte ohne Ende gewartet und wäre nach dem
  Einrichten an die damaligen Inhaber gegangen. Aufgabe und Push melden den Fund weiter. Die Frist einer Meldung gilt
  jetzt auch für jedes Lesen des Briefkopfs und des Kontos und im Fundament für jede Anweisung beim Schreiben eines
  Push, die warten kann, das erste Lesen der Geräte und die Prüfung ihrer Anmeldung eingeschlossen (`until` an einer
  Push-Nachricht, `holdToTimeLeft`, nie über der Grenze des Pools). Ist die Mail des Tages schon geschrieben, liest eine spätere Meldung
  Briefkopf und Konto nicht mehr. Warum: Das Review von #1302 hatte diese Restpunkte gefunden.

- Eine Datei, an der der Virenscanner immer wieder scheitert, wird abgelehnt (#1286): nach dem dritten Mal über
  mindestens eine Stunde, und nur, wenn er zwischendurch andere Dateien geprüft hat. Auf dem Gerät kommt sie dann als
  Konflikt zurück, wo jemand sie loslassen kann, und was danach entstanden ist, geht an den Server. Gemerkt wird das
  je Betrieb im Speicher des Servers; ein Neustart, eine gelungene Prüfung der Datei oder ein Tag ohne Versuch
  fängt von vorn an. Warum: Eine solche Datei blieb vorn stehen, und
  nichts, was das Gerät danach aufnahm, kam noch beim Büro an. Ein Scanner, der an jeder Datei scheitert, etwa mit
  vollem `/tmp` über Nacht, lehnt so keine Datei endgültig ab.

- Dass kein Virenscanner läuft, steht jetzt an jeder Stelle, an der Dateien hereinkommen (#1284): auf der Baustelle
  bei Fotos und Dateien, Mängeln, Protokoll und Bericht, am Mangel im Büro, beim Logo des Briefkopfs, beim Artikelimport und beim
  Nachweis einer Qualifikation in der Mitarbeiterakte, bisher nur
  auf der Karte „Dateien“ im Büro. `SCANNER_REPLICAS` liest die Anwendung dabei als Zahl, `00` schaltet den Scanner
  also ab wie bei Docker Compose. Warum: Wer auf der Baustelle ein Foto aufnimmt, soll genauso wissen, dass es niemand
  prüft. Bei `00` startete Compose keinen Scanner, die Anwendung erwartete aber einen und lehnte jede Datei ab.

- Kann der Virenscanner eine einzelne Datei nicht prüfen, schickt ein Gerät die Dateien danach trotzdem hoch (#1285),
  und die abgewiesene Datei geht als letzte, solange die Seite offen ist. Das geht einmal je Runde: Lehnt der Scanner
  in derselben Runde eine zweite Datei so ab, scheitert er an jeder, und die Runde endet. Ebenso endet sie, wenn das
  Stundenkontingent erreicht ist, der Platz auf dem Server erschöpft oder der Scanner nicht zu erreichen. Was auf dem
  Gerät nach dem Eintrag der abgewiesenen Datei entstanden ist, wartet weiter hinter ihr, auch die Einträge der
  anderen Dateien, etwa das Foto am Auftrag; so kommt nichts vor ihr beim Server an, was auf sie zeigt. Was mit einer
  Datei geschieht, an der der Scanner dauerhaft scheitert, klärt #1286. Warum: Eine solche Datei stand vorn, und keine
  Datei des Geräts kam mehr auf den Server.

- Sagt der Server zu einer Datei „nicht jetzt“, etwa weil das Kontingent einer Stunde erreicht ist oder der
  Virenscanner gerade startet, läuft der Abgleich weiter (#340): Die Datei wartet auf dem Gerät, alles andere geht
  hinaus und kommt herein, und der Streifen sagt danach den Satz des Servers. Warum: Bisher hielt eine einzige
  wartende Datei den ganzen Abgleich an, und ein Gerät bekam die Aufträge des nächsten Tages nicht.

- Eine Mahnung heißt im PDF und im Betreff ihrer E-Mail wie ihre Stufe, etwa „Zahlungserinnerung“ oder „1. Mahnung“,
  und nur ohne Namen „Mahnung“ (#1262). Warum: Bisher stand auf jeder Stufe „Mahnung“, und der Kunde sah nicht, wie
  weit das Mahnwesen schon war.

- Der Renderer für die PDFs läuft auf browserless/chromium 2.68.0 statt 2.65.0, im Betrieb wie in der Prüfung der
  E-Rechnung und in `docs/entwicklung.md` (#1264, #1389). Warum: Es ist die neueste Fassung. Seit 2.66.1 prüft sie
  Anfragen strenger und liefert nur noch Dateien aus ihren öffentlichen Ordnern aus, und die CI prüft die PDFs mit
  demselben Renderer, mit dem eine Instanz sie erzeugt.
- Die Datenbank läuft auf dem neueren Abbild von PostgreSQL 19.0, und die Sicherung baut auf demselben (#1390). Das
  Abbild von 18 für den Umzug älterer Installationen ist ebenso angehoben. Warum: Beide stehen jetzt auf Alpine 3.25,
  mit den Korrekturen von OpenSSL und den übrigen Bibliotheken. An der Datenbank selbst ändert sich nichts, auch die
  Sortierung bleibt, und es ist nichts neu aufzubauen.
- Neue Schlüssel für die Sicherung erzeugt age 1.4 in einer Form, die auch einem künftigen Quantencomputer standhalten
  soll (#1390). Der öffentliche Schlüssel ist dadurch rund 2.000 Zeichen lang. Bestehende Schlüssel gelten weiter, beim
  Sichern und Zurückspielen mit ihnen steht aber eine Warnung von age im Protokoll. Wie man umsteigt, steht in
  `docs/betrieb.md` unter „Verschlüsselung und Aufbewahrung“. Warum: age kommt mit dem neuen Abbild und hat seine
  Vorgabe geändert.
- Der Dienst für Aktualisierungen prüft die Signaturen mit cosign 3.1.7 und spricht mit Docker über die CLI 29.10.2
  (#1391, #1392). Warum: Er ist der einzige Teil des Stapels mit Rechten auf dem Host. Die neue CLI bringt
  Sicherheitskorrekturen in der Laufzeit von Go und in den Bibliotheken für das Netz mit, und cosign kommt mit den
  Schlüsseln zurecht, auf die Sigstore umsteigen will.
- Der Abgleich auf dem Server lässt eine Anwendung einen neuen Datensatz selbst schreiben (`SyncApplication.insert`):
  gefragt nach allen Prüfungen, mit den Werten, wie sie geschrieben würden, für genau diese eine Operation. So kommt eine
  Spur auch dann an, wenn der Ort inzwischen außerhalb dessen liegt, was die sendende Person sieht, ohne dass die übrigen
  Operationen derselben Übertragung mehr sehen dürfen; nur den Datensatz, den die Übertragung selbst angelegt hat, sehen
  sie wie jeden anderen, den sie anlegt (opengewerk/opengewerk-haustechnik#702). Lehnt der Haken ab, geht auch zurück,
  was `complete` für die Operation geschrieben hat. Ohne den Haken schreibt der Abgleich wie bisher; die
  Handwerkersoftware braucht dafür nichts.
- Der eigene Kalender ist ein Baustein des Fundaments: in `@opengewerk/platform-domain` die Datei im Format iCalendar
  (`calendarFileOf`, `calendarEventLines`, `calendarText`, `folded`), jetzt auch mit ganzen Tagen ohne Uhrzeit, und mit
  dem Namen der Anwendung und der Domäne der UID als Argument, dazu `berlinInstant`, der Zeitpunkt zu einer Uhrzeit in
  Deutschland; in `@opengewerk/platform-server` die Tabelle der Adressen
  als Fabrik (`calendarFeedsSchema`) und das Erzeugen, Beenden und Finden einer Adresse. Die Handwerkersoftware nimmt
  beides, ohne Migration und mit derselben Datei wie bisher, denn OpenGewerk Haustechnik bekommt dasselbe Abo für die
  Termine ihrer Leute (opengewerk/opengewerk-haustechnik#659).
- Die Zugänge sind ein Baustein des Fundaments: in `@opengewerk/platform-domain` die Regeln eines Zugangs und seines Werts
  (`accessProblem`, die Längen, `AccessValueState`), in `@opengewerk/platform-server` der versiegelte Wert je Zugang
  (`accessValues`), die Auslieferung des Werts an ein Gerät beim Abgleich und die Prüfung, ob ein Gerät einen Wert
  aufgedeckt haben kann (`accessDelivery`), (opengewerk/opengewerk-haustechnik#654). Die Zugänge einer Baustelle nehmen
  das von dort; ihre Tabellen, Rechte und Routen bleiben, und am Verhalten ändert sich nichts. Warum: Auch OpenGewerk
  Haustechnik hängt Zugänge mit versiegeltem Code an Liegenschaften und Räume, und nach ADR 0010 zieht, was beide
  brauchen, ins Fundament, statt abgeschrieben zu werden.
- Der Leser von DATANORM liegt im Fundament (`@opengewerk/platform-server`, Ordner `datanorm/`): Zeichen, Archive,
  Sätze und der Katalog einer Lieferung, dazu in `@opengewerk/platform-domain` Preiseinheit, Metalle, Kupferangaben und
  die Einheiten, die er erkennt (opengewerk/opengewerk-haustechnik#652). Die Handwerkersoftware nimmt ihn von dort; ihr
  Abgleich mit dem Bestand, die Preise und die Übernahme bleiben bei ihr, und am Import ändert sich nichts. Warum: Auch
  OpenGewerk Haustechnik übernimmt Artikel aus DATANORM, und nach ADR 0010 zieht, was beide brauchen, ins Fundament,
  statt abgeschrieben zu werden.
- `docker/test-release-update.sh` nimmt die Namen der Anwendung aus `application.env` und `compose.yaml` in dem Ordner, den
  `APPLICATION_DIRECTORY` nennt: Repository, Projekt und Paket, Port und die Fassung, mit der der Dienst für
  Aktualisierungen kam (opengewerk/opengewerk-haustechnik#680). Warum: So prüft auch OpenGewerk Haustechnik nach jedem
  Release, ob ein Update von der vorigen Fassung über den Updater durchgeht, mit demselben Skript.
- Das Review der Organisation steht auf `c7d92ce` von OpenGewerk/.github (OpenGewerk/.github#75, OpenGewerk/.github#73). Die Sandbox des Agenten sperrt jetzt auch `~/.config` gegen Schreiben, wo git seine globale Konfiguration sucht, und das Review richtet Node mit `actions/setup-node` 7.2.0 ein. Warum: Bisher schützte nur die angeheftete Fassung von Claude Code `~/.config/git`; jetzt sperrt das Review den ganzen Ordner, unabhängig von der Fassung.
- Das Review der Organisation steht auf `ad78574` von OpenGewerk/.github (OpenGewerk/.github#83). Die Prüfung der privaten Befunde startet nur noch, wenn sich ihr eigenes leeres Repository anlegen ließ, und ein Befund gilt nur dann als behoben, wenn seine Datei wirklich aus der Basis stammt. Warum: Bisher lief die Prüfung auch ohne dieses Repository weiter, und Hilfsdateien des Reviews zählten als Dateien der Basis.
- Die Einstellungen von CodeRabbit für dieses Repository stehen jetzt in `.coderabbit.yaml` statt nur im Dashboard: die verknüpften Repositories als Wissensquelle, der Hinweis zur Haustechnik dabei genauer gefasst, alles andere aus den Standards der Organisation. Warum: Das lokale Review mit der CLI vor dem Push las die Einstellungen des Repositorys im Dashboard nicht sicher mit; die Datei lesen am Pull Request und lokal beide.

### Behoben

- Was andere eintragen, erscheint jetzt von selbst (#1460). Wer am Handy ein Bild an einen Auftrag hängt, sieht es am PC
  nach wenigen Sekunden, ohne die Seite neu zu laden. Dasselbe gilt für Kunden, Termine, Belege, Zeiten und die Listen
  der Buchhaltung. Der Server sagt einer sichtbaren Seite über eine offene Leitung sofort Bescheid. Lässt ein Reverse
  Proxy sie nicht durch, fragt die Seite alle zehn Sekunden nach. Hinter den Vorlagen für Apache und nginx ist nichts
  einzustellen; was eine eigene Konfiguration braucht, steht in der Betriebsdoku unter „Änderungen sofort
  anzeigen“. Eine Seite im Hintergrund holt alles nach, sobald sie wieder zu
  sehen ist. Begonnene Eingaben bleiben stehen, auch im Briefkopf, bei den Mahnstufen, in einer Mahnung, beim
  Mailserver und im Verzeichnis der Verarbeitungstätigkeiten, wo eine fremde Änderung sie bisher leerte. Nimmt der
  Server eine Datei gerade nicht an, etwa weil der Virenscanner startet, schickt die Seite sie nach einer Weile von
  selbst noch einmal. Wer die Rolle eines Zugangs ändert, nimmt dabei nicht mehr den
  letzten Tag zurück, den jemand anderes inzwischen gesetzt hat. Auch bei Belehrungen, Textbausteinen, Abwesenheiten,
  Bereitschaften, der Preisbildung am Artikel und den Zugängen einer Baustelle schreibt das Speichern nicht mehr den Stand vom Öffnen des Formulars zurück. Antwortet der Server nach
  einer Störung wieder, verschwindet auch „Keine Verbindung“ von selbst. Warum: Bisher holte eine offene Seite Neues nur
  nach einer eigenen Eingabe, und auch der Wechsel des Menüs half nicht. Die Nachfrage allein hält niemanden angemeldet:
  Nach zwölf Stunden ohne Bedienung läuft die Sitzung im Büro weiter ab. Auch die Steuerberatung sieht Neues von selbst,
  solange jemand an der Seite ist. Auf ihrem Gerät liegt weiterhin nichts, und jede Antwort steht im Zugriffsprotokoll.
- CodeQL meldet sechs Tage aus der Adresse einer Anfrage nicht mehr als Typverwechslung (#1412). Eine Lücke war es nicht,
  jeder dieser Tage wurde schon geprüft, nur in einem Paket, in das CodeQL nicht hineinsieht. Kalender, Abwesenheiten,
  Zeitkonto und die Frist zur Abnahme prüfen jetzt an einer gemeinsamen Stelle. Warum: Solange sechs falsche Meldungen
  der höchsten Stufe offen stehen, fällt eine echte daneben kaum auf.
- Ein Lieferant mit einem großen Katalog lässt sich wieder löschen (#1443): 100.000 importierte Artikel mit ihren
  Preisen gehen in knapp 20 Sekunden mit, vorher brauchten 20.000 schon 72. Der Rest des Betriebs speichert
  währenddessen weiter, bisher wartete er so lange. Das Änderungsprotokoll hält das Löschen als einen Eintrag fest und
  nennt die Zahl der Artikel, der Preise und der Artikel mit neuem Hauptlieferanten; von Hand Eingetragenes steht weiter
  einzeln darin. Warum: Es bekam für jeden importierten Artikel vier Einträge, obwohl der Import selbst als einer darin
  steht.
- Löscht jemand einen Lieferanten, während ein DATANORM-Import für ihn läuft, bricht die Übernahme ab und sagt es (#1443).
  Ebenso bekommt ein Artikel keinen Lieferanten mehr, den jemand im selben Moment löscht. Warum: Die Artikel blieben an
  einem Lieferanten hängen, den es nicht mehr gab.
- Ein Artikel mit Lieferanten behält immer einen Hauptlieferanten, auch wenn jemand den bisherigen löscht und im selben
  Moment jemand anderes oder ein Import einen neuen einträgt (#1446). Zwei erste Lieferanten zugleich gehen nacheinander
  durch. Warum: Der Artikel blieb sonst ohne Hauptlieferanten, und sein Verkaufspreis folgte keinem Einkaufspreis mehr.
  Fehlt er einem Artikel schon, wählt man ihn dort unter Lieferanten.
- Trägt jemand während einer Übernahme einen Preis für denselben Artikel und denselben Tag ein, nennt der abgebrochene
  Import den Grund (#1444). Nimmt jemand dem Artikel die EAN, über die der Import ihn gefunden hat, merkt die Übernahme
  auch das. Warum: Im Büro stand nur, dass die Übernahme abgebrochen ist.
- Im Stapeltest „Sicherung und Rückspielen“ ruht der Zeitplan der Sicherung, solange der Test seine eigene macht (#1433).
  Warum: Kurz nach 02:30 Uhr hätte der Zeitplan eine zweite Sicherung hinterhergeschickt, und zurückgespielt wird immer
  die neueste. Der Test wäre rot geworden, obwohl nichts fehlt.
- Ein Test zu abgelehnten Änderungen wartet, bis der Knopf zum Verwerfen wieder frei ist (#1436). Warum: Er klickte
  manchmal zu früh, und die CI wurde rot, obwohl nichts kaputt war.
- Die Tests der Oberfläche warten bis zu vier Sekunden auf das, was sie erwarten, statt nur eine (#1451). Warum: Auf
  einer ausgelasteten Maschine der CI reichte die eine Sekunde nicht immer, und ein Test wurde rot, obwohl nichts kaputt
  war. Ein Test zur Messung der Seitenbreiten wartet aus demselben Grund auf die anderen Messungen statt auf eine feste
  Zeit.
- Eine erfasste oder geänderte Eingangsrechnung steht mit ihren Positionen ganz in der Transaktion der Anfrage (#1448).
  Warum: Eine verschachtelte Transaktion schloss sie vorzeitig ab, und ein Fehler danach hätte die Rechnung nicht mehr
  zurückgenommen.
- Wer den Betrieb nicht als erste Tätigkeitsstätte hat, bekommt auch für einen Tag nur im Betrieb die Pauschale für
  Verpflegung genannt, wenn er länger als acht Stunden dauert (#1360). Solche Tage fehlten in der Lohnvorbereitung,
  obwohl 14 € steuerfrei möglich sind (§ 9 Abs. 4a EStG). Dasselbe gilt für einen Tag nur mit Fahrten, bei allen. Eine
  Auslöse gibt es dafür nicht, und an die Lohnabrechnung geht nichts. Für den Betrieb gilt bei diesen Personen jetzt
  auch die Grenze von drei Monaten: Wer dort drei Tage in der Woche oder öfter arbeitet, dessen Zeit im Betrieb zählt
  danach nicht mehr mit, bis er vier Wochen nicht dort war. Bisher blieb an Tagen mit Laden und einem kurzen Auftrag zu
  viel steuerfrei.
- Die Vorschläge zu den Prüfpflichten der Länder sagen genauer, was gemeint ist (#1410). Baden-Württemberg, Bayern,
  das Saarland und Thüringen schlagen die maschinelle Rauchfreihaltung von Rettungswegen jetzt eigens vor, Bayern dazu
  die trockenen Steigleitungen, die Sachkundige prüfen, und Hamburg die Sicherheitsbeleuchtung, auch in Schulen. In
  Schleswig-Holstein nennt der Vorschlag zum Rauchabzug die Rauchfreihaltung mit, wie die Verordnung. An
  der Anlage steht, welche gemeint ist, etwa bei Lüftungsanlagen und Steigleitungen, und in Sachsen-Anhalt, wann ein
  natürlicher Rauchabzug einen Prüfsachverständigen braucht. „Maschinelle Rauchabzugsanlagen“ heißt eine Pflicht nur
  noch, wo die Verordnung allein diese meint; sonst gehören auch natürliche dazu. Berichtigt sind auch Fundstellen: Die
  Rauchwarnmelder in Hamburg standen bis Ende 2025 in § 45 Abs. 6 HBauO, in Nordrhein-Westfalen bis Ende 2023 in § 47
  Abs. 3 BauO NRW.
  Eine Pflicht, die das Büro schon übernommen hat, behält Frist, Prüfer, Hinweis und Fundstelle. In Bayern steht neben
  einer schon übernommenen Pflicht für nichtselbsttätige Feuerlöschanlagen wieder je ein Vorschlag für nasse und
  trockene Steigleitungen, weil sie nicht sagt, welche gemeint ist. Ein Dialog, der vor dem Update offen war, übernimmt
  keine Pflicht, zu der es jetzt einen anderen Hinweis gibt. Warum: Beim Abgleich
  mit den Verordnungen fielen falsche und zu knappe Angaben auf, und nach ihnen richtet sich, was der Betrieb seinem
  Kunden zur Prüfung anbietet.
- Eine Datei, die hochgeladen und nie abgelegt wurde, geht nach 30 Tagen (#1388). Schloss jemand das Formular nach dem
  Hochladen, brach die Verbindung ab oder lehnte der Server den Datensatz ab, blieb die Datei für immer im Speicher,
  auch ein Foto mit Personen, und niemand sah sie noch, um sie zu löschen. Gezählt wird ab dem letzten Hochladen.
  Ebenso geht eine Datei, deren Datensatz es nicht mehr gibt, etwa ein ersetztes Logo, das in keinem Beleg steht. Ein
  Gerät, das lange offline war, schickt eine Datei nach 20 Tagen von selbst noch einmal, bevor es den Datensatz dazu
  überträgt. Für alles, was vor dem Update hochgeladen wurde, beginnen die 30 Tage mit dem Update, außer bei Dateien
  ohne vermerkte Person, etwa einem Dokument, das der Server von sich aus gedruckt hat. Jedes Gerät sollte in den 30
  Tagen nach dem Update einmal abgleichen, und Tabs, die beim Update offen sind, sollten danach neu geladen werden.
  Das Änderungsprotokoll nennt jede Datei, die geht. Die Migration 0208 bringt zwei Funktionen und stellt den
  Zeitpunkt der vorhandenen Uploads auf das Update.
- Kommt eine Datei beschädigt am Server an, schickt das Gerät sie beim nächsten Abgleich noch einmal, wenn sie dort
  noch heil ist (#1435). Nach drei Versuchen insgesamt gibt es sie auf, damit nichts für immer hinter ihr wartet.
  Warum: Der Server kündigte das neue Schicken an, das Gerät gab die Datei aber beim ersten Mal auf, und der Datensatz
  dazu kam als Konflikt zurück.
- Bricht das Aufräumen des Dateispeichers mittendrin ab, liegt die Datei, die es gerade beiseitegelegt hatte, gleich
  nach dem nächsten Start wieder unter ihrem Namen und nicht erst eine Stunde später (#1438). Warum: Eine Sicherung aus
  dieser Stunde hätte sie ausgelassen.
- Fünf Tests zu Uploads, die hängen oder abbrechen, warten jetzt, bis der Server den Upload wirklich hält, statt auf
  feste Zeiten zu setzen (#1437). Warum: Auf einem ausgelasteten Rechner war die Zeit schon um, bevor sie nachsahen.
- Eine Akte bleibt stehen, wenn nach dem eingetragenen letzten Tag noch gearbeitet wurde (#1381). Hatte jemand
  versehentlich einen Tag eingetragen, der Jahre zurückliegt, war die Akte sofort zum Löschen fällig, und mit
  eingeschaltetem automatischen Löschen nahm der nächste Lauf sie mit. Jetzt halten sie Arbeitszeiten und Lohnzeilen aus
  der Zeit danach. Der Tag nach dem letzten zählt noch nicht, denn die letzte Schicht kann über Mitternacht gehen, und
  eine Auszahlung von Überstunden nach dem Austritt auch nicht. Unter „Einstellungen, Datenschutz“ steht jetzt, welche
  fällige Akte noch bleibt und warum; bisher fiel eine zurückgehaltene Akte niemandem auf.
- Das Änderungsprotokoll nennt bei einem früheren Nachweis die Person (#1383). Bisher stand dort nur der Dateiname, und
  der sagt oft nicht, wessen Nachweis ersetzt wurde.
- Die Wahl des Betriebs und das Zurücksetzen des zweiten Faktors bleiben nicht mehr halb, wenn die Datenbank mittendrin
  abbricht (#1377). Scheiterte bei der Wahl der letzte Schritt, arbeitete die Person schon im Betrieb, ohne dass der
  Beginn im Änderungsprotokoll stand. Jetzt steht beides oder keins, und wer noch einmal wählt, holt beides nach. Ist
  das Protokoll gerade belegt, bittet die Seite nach einigen Sekunden darum, statt weiter zu warten. Beim Zurücksetzen
  gehen der zweite Faktor und alle Anmeldungen zusammen mit den Einträgen im Änderungsprotokoll. Scheitert ein Schritt
  oder ist das Protokoll zu lange belegt, bleibt alles, wie es war, und der nächste Versuch macht alles. Bisher ging der
  Faktor schon beim ersten, und die Seite bot das Zurücksetzen danach nicht mehr an. Wer einen Passkey löscht, meldet im
  selben Zug alle anderen Geräte ab.
  Kommt das Löschen im Änderungsprotokoll eines Betriebs nicht an, holt es der stündliche Lauf über die Sitzungen nach,
  mit dem Namen dessen, der gelöscht hat. Ohne Namen steht dort nur ein Passkey, zu dem keiner festgehalten wurde, etwa
  weil ihn noch eine ältere Fassung gelöscht hat. Ebenso schließt der Lauf die Arbeitsabschnitte, die beim Zurücksetzen,
  beim Löschen oder beim Wechsel des Betriebs offen blieben, mit dem Zeitpunkt und dem Grund von damals. Kann ein
  Betrieb gerade nicht schreiben, schließt der Lauf die Abschnitte der anderen trotzdem. Eine Einschränkung bleibt:
  Wechselt jemand den Betrieb genau während der eigenen Sperrung, endet der Abschnitt wie bisher erst mit der Sperrung.
  Ist ein Passkey gelöscht und nur der Eintrag darüber scheitert, meldet die Seite nicht mehr, er ließe sich nicht
  löschen.
  Auf der Baustelle versucht es ein Gerät nach zehn Sekunden selbst noch einmal, wenn der Server bei seiner Anmeldung
  belegt war, und ein zweiter Tab holt die Sitzung nicht mehr in den Betrieb zurück, den sie verlassen hat.
- Das Änderungsprotokoll hält auch dann fest, wann, warum und durch wen ein Arbeitsabschnitt endete, wenn er erst
  später schließt (#1403): beim Abmelden, beim Abmelden eines Geräts durch die Person oder das Büro, bei einem neuen
  Passwort, beim Einrichten der App als zweiter Faktor, bei der Anmeldung mit ihrem Code, beim Entfernen der
  Kontodaten und bei Sitzungen, die abgelaufen oder durch neue Zugangsdaten ungültig sind. Später schließt er, wenn
  der Server genau dazwischen anhält oder das Protokoll des Betriebs belegt ist. Bisher trug der stündliche Lauf dann
  seine eigene Zeit ein und niemanden, der es war. Das Abmelden über die eingebaute Route der Anmeldebibliothek
  (`/api/auth/sign-out`), die unsere Oberfläche nicht benutzt, ist abgeschaltet, weil sie auch dann Erfolg meldete,
  wenn die Sitzung blieb. Wer sich abmeldet, wartet außerdem höchstens fünf Sekunden auf ein belegtes Protokoll.
  Erfährt ein Betrieb von einem Passkey erst, wenn er gelöscht ist, haben Beginn und Ende bei ihm jetzt dieselbe Zeit.
  Bisher lag das Ende vor dem Beginn.
- Sperrt das Büro einen Zugang, während das Protokoll des Betriebs belegt ist, meldet es die Person jetzt sofort ab und
  wartet erst danach (#1441). Meldete sie sich bisher in dieser Wartezeit selbst ab, stand ihr Arbeitsabschnitt mit einem
  zu späten Ende im Protokoll, und die Person konnte bis dahin weiterarbeiten.
- Wer sein Passwort über den Link aus der Mail neu setzt oder die App als zweiten Faktor einrichtet, wartet höchstens
  fünf Sekunden auf ein belegtes Änderungsprotokoll (#1424). Was dann noch fehlt, trägt der Server nach, mit der Uhrzeit
  von damals, und der Tag, in dem sich nach einem neuen Passwort kein zweiter Faktor einrichten lässt, beginnt trotzdem
  sofort. Warum: Speicherte im Betrieb gerade jemand etwas Großes, dauerte es bis zu zwei Minuten, und dann meldete die
  Seite einen Fehler, obwohl das neue Passwort schon galt.
- Wer unter „Eingangsrechnungen“ mehrere E-Rechnungen auf einmal aufnimmt und dabei den Betrieb wechselt, nimmt die
  übrigen nicht mehr in den neuen Betrieb auf (#1380). Sie lagen dort sonst für dessen Leute sichtbar, und im richtigen
  Betrieb fehlten sie. Eine veröffentlichte Fassung war nicht betroffen.
- Das Änderungsprotokoll nennt bei Einträgen, die zu einer Mitarbeiterakte gehören, jetzt auch die Person (#1382), etwa
  „01.08.2026, Jonas Monteur“: bei Abwesenheiten, Arbeitszeiten, Qualifikationen, Urlaubstagen, Übernachtungen,
  Auszahlungen und den Angaben für die Lohnabrechnung. Bisher stand dort nur der Tag, der Monat oder die Art. Was
  inzwischen entfernt ist, steht jetzt auch in den Änderungen davor mit seinem letzten Namen statt „ohne Bezeichnung“.
  Warum: Wer nach dem Weg zurück auf eine Sicherung wiederholt, was seitdem geschah, muss sehen, für wen es galt.
- Überschneiden sich zwei Zeiteinträge einer Person, zählt die gemeinsame Zeit im Zeitkonto, in der Tagessumme und am
  Auftrag nur noch einmal (#1379). Sie gehört zu dem Eintrag, der später begonnen hat, bei Arbeit und Fahrt zur
  selben Zeit wie bei zwei Aufträgen. Warum:
  Bisher zählte sie doppelt, und der Saldo war zu hoch, obwohl der Hinweis am Tag das Gegenteil sagte. Wo es solche
  Einträge gibt, sinkt der Stand des Zeitkontos mit dem Update.
- Ein halber Tag Urlaub und ein halber Tag Krankheit am selben Tag nehmen im Zeitkonto jetzt den ganzen Tag vom Soll, wenn
  der eine den Vormittag und der andere den Nachmittag betrifft (#348). Bisher zählte nur einer der beiden, und der
  Person fehlte die Hälfte ihres Tagessolls. Betreffen beide dieselbe Hälfte, bleibt die andere wie bisher im Soll.
- Ein großer DATANORM-Import gelingt auch direkt nach einem anderen (#1372), und ebenso eine Datei nur mit Preisen
  gleich nach dem ersten großen Katalog. Die Vorschau stand bei der letzten Messung mit 20.000 Artikeln nach
  3,5 Sekunden und mit 100.000 nach 8,4 Sekunden da. Warum: Die Datenbank hatte die gerade geschriebenen Zeilen noch
  nicht gezählt und ging für jeden Artikel alle Metalle von vorn durch, sodass die Vorschau schon bei 20.000 Artikeln
  nach zwei Minuten mit „Die Dateien ließen sich nicht lesen.“ endete.
- Ändert jemand die Nummer oder den Hauptlieferanten eines Artikels, während ein Import ihn gerade übernimmt, bricht der
  Import mit einem Satz dazu ab und übernimmt nichts (#1372). Warum: Er hätte einen Preis sonst an einen Artikel
  schreiben können, der diese Nummer nicht mehr hat.
- Wer einen Artikel, einen Lieferanten oder den Lieferanten eines Artikels löscht, während ein Import an diesen Artikel
  schreibt, wartet auf den Import (#1372). Warum: Beide konnten aufeinander warten, und dann brach der ganze Import ab.
- Berichte gehören zum Mandanten der Seite, von der sie geöffnet werden (#1350). Wechselte jemand in einem anderen Tab
  den Mandanten und drückte danach auf der noch offenen Seite auf „Als PDF“, kam ohne Hinweis der Bericht aus dem
  anderen. Der Browser lädt einen Link selbst, und dabei fehlte, für welchen Mandanten die Seite steht. Jetzt steht er
  in der Adresse, bei allen Berichten, Dateien und Anhängen, und der Server weist einen Link ab, der nicht passt.
- Formulare in den Einstellungen gehen nach dem Speichern erst wieder auf, wenn der neue Stand da ist (#1365). Riss die
  Verbindung in dem Moment ab, stand dort der alte Stand, und ein zweiter Klick konnte ihn zurückschreiben oder dasselbe
  noch einmal eintragen. Lässt sich der neue Stand nicht laden, sagt es die Seite und bietet „Noch einmal laden“ an. Was
  gerade getippt ist, bleibt stehen; bisher verschwand bei einem Fehler das ganze Formular. Das gilt auch für den
  Mailserver, die Rechtstexte, Fristen und Nummernkreise, für Mahnungen, Förderprogramme, Netzbetreiber, den Datenschutz
  und die Steuern.
  Eine Akte oder ein Lagerort heißt bei einem Aussetzer des Servers auch nicht mehr „Nicht gefunden“. Betrag, Prozentsatz
  und Nachtzeiten eines Notdienstzuschlags werden jetzt zusammen gespeichert: Brach das Speichern dazwischen ab, galten
  Pauschale und Prozentsatz am selben Tag beide. Geht nur die Antwort verloren und der Zuschlag ist trotzdem gespeichert,
  sagt die Seite das auch. Vorher stand dort ein Fehler, und der nächste Klick trug dasselbe ab einem späteren Tag noch
  einmal ein. Genauso ist es jetzt bei der Voranmeldung, den Erklärungen in den Steuern, Zahlungsziel, Aufschlag,
  Metallzuschlag, Lohnzuschlägen und den Mails an Kunden. „Reste schwärzen“ im Datenschutz geht erst wieder, wenn der
  neue Stand gelesen ist, denn geschwärzt ist endgültig. Die Auskunft vor dem Auftrag liest sie auch aus einem einzigen Stand:
  Änderte jemand den Zuschlag genau in diesem Moment, konnte sie die alte Pauschale mit dem neuen Prozentsatz nennen.
  Ein Förderprogramm oder ein Netzbetreiber lässt sich erst wieder speichern, wenn der neue Stand da ist, denn dabei
  gehen alle Felder hinaus. Wer in einer Akte etwas ändert, auch eine Arbeitszeit oder einen
  Nachweis, oder im Lager Platz und Mindestbestand eines Artikels, schickt nur noch das Geänderte: Vorher ging alles mit
  hinaus, was beim Öffnen dastand, auch wenn es inzwischen jemand berichtigt hatte. Ein Mindestbestand, der keine Zahl
  ist, wird jetzt abgewiesen und löscht nicht mehr den gespeicherten. Bei den Fristen, den Rechtstexten und den Feldern des Regieberichts übernimmt die
  offene Seite, was jemand anderes gespeichert hat, solange dort niemand tippt. Der Mailserver der Instanz beginnt dann
  mit den neuen Angaben von vorn, wie der des Betriebs.
- Eine Einstellung mit einem Tag, ab dem sie gilt, löst keinen Wert mehr ab, den die Seite nicht gezeigt hat (#1370).
  Hatten zwei Leute dasselbe Formular offen, ersetzte der zweite ohne Hinweis, was der erste gespeichert hatte. Jetzt
  weist der Server das ab, die Seite zeigt, was inzwischen gilt, und wer dabei bleibt, speichert noch einmal. Betroffen
  waren Zahlungsziel, Aufschläge, Versand per E-Mail, Notdienst, Lohnzuschläge und die Angaben zu den Steuern. Beim
  Notdienst steht jetzt auch dabei, von wann bis wann die Nacht gilt. Zahlungsziel und Aufschlag zeigen im Feld den Wert,
  der inzwischen gilt, solange dort niemand tippt; bisher blieb der vom Öffnen der Seite stehen.
- Ein Notdienstzuschlag gilt ab dem Tag, an dem er gespeichert wird (#1378). Blieb die Seite über Mitternacht offen, galt
  er rückwirkend ab dem Tag davor, und zu sehen war das erst in der Meldung nach dem Speichern. Dasselbe gilt jetzt für
  Zahlungsziel, Aufschlag, Metallzuschlag, den Versand per E-Mail und die Erklärung zur Übergangsfrist.
- „Gespeichert“ verschwindet, sobald etwas anderes gilt (#1417). Änderte jemand anderes den Wert später, stand der neue
  Wert neben der alten Meldung, als hätte man ihn selbst gespeichert. Das betraf die Mails an Kunden, Metallzuschlag und
  Lohnzuschläge, die Erklärungen in den Steuern, Kontenrahmen, Lohnprogramm und Personalnummern, das Metall am Artikel,
  die Nummernkreise und den Bereich der Instanz. Bei den Nummernkreisen nannte der Satz unter Umständen eine nächste
  Nummer, die schon vergeben war. Einstellungen und Maßnahmen der Instanz und das Metall am Artikel übernehmen jetzt
  auch, was jemand anderes gespeichert hat, solange im Feld niemand tippt. „Artikel bearbeiten“ schickt nur noch das
  Geänderte und nimmt damit nichts mehr zurück, was inzwischen jemand berichtigt hat. Lässt sich ein geöffneter Artikel
  einmal nicht neu laden, bleibt er stehen und heißt nicht mehr „Nicht gefunden“.
- Nach dem Speichern bleibt der Fokus, wo er war (#1422). Briefkopf, Mahnstufen, Mahnung, Nummernkreise und die beiden
  Seiten für den Mailserver ließen ihn los, und wer mit der Tastatur arbeitet, fing wieder oben auf der Seite an.
- Ein Metallgewicht ab 1.000 kg bleibt beim Speichern, wie es ist (#1430). Im Formular „Metall“ stand zum Beispiel
  „1.200“, und beim Speichern wurden daraus 1,2 kg, auch wenn jemand nur die Basis änderte. Der Metallzuschlag auf
  Angeboten und Rechnungen war danach viel zu niedrig. Das betrifft die Fassungen seit 0.10.0: Wer dort bei einem
  schweren Kabel das Metall gespeichert hat, sollte das Gewicht am Artikel nachsehen, denn bestehende Werte ändert
  OpenGewerk nicht von selbst. Ein Punkt vor genau drei Ziffern ist jetzt auch beim Aufschlag und bei Kapazität und
  Leistung eines Speichers ein Tausenderpunkt. Steht eine Null davor, ist er überall ein Komma: „0.250“ sind auch bei
  einer Menge 0,25 und nicht mehr 250. Punkte, die keine Tausender trennen, etwa in „1.2.3“ oder „12.34,5“, lehnt jedes
  Zahlenfeld ab; bisher las es daraus eine Zahl.
- Ein Feld lässt sich nach einem Verbindungsabbruch wieder zurücksetzen (#1431). War die Änderung schon gespeichert und
  nur die Antwort verloren, blieb der verworfene Wert stehen, obwohl das Formular ohne Fehler schloss. In den
  Einstellungen sprang das Feld beim nächsten Lesen von selbst auf den verworfenen Wert zurück.
- Wird ein Wartungsvertrag gekündigt, während jemand seine Laufzeit ändert, stimmt das Vertragsende (#1432). Bisher
  konnte es noch nach der alten Laufzeit gerechnet sein.
- Ein Lead und ein Wartungsvertrag behalten, was getippt ist, wenn kurz die Verbindung oder der Server ausfällt (#1429).
  Bisher ersetzte eine Meldung das ganze Formular, und bei einem Aussetzer des Servers hieß es „Nicht gefunden“, obwohl
  es den Lead noch gab. Gespeichert wird nur noch, was geändert ist.
- Scheitert das Entfernen einer Abwesenheit, steht der Grund im Dialog, und er lässt sich wieder schließen (#1428).
  Bisher blieben beide Knöpfe gesperrt, bis jemand die Seite neu lud.
- Ein DATANORM-Import übernimmt keine Metallangaben mehr, wenn der Betrieb den Artikel in einer anderen Einheit zählt
  als der Großhändler (#1371). Das Kupfer eines Rings stand sonst am Artikel in Metern, und eine Position rechnete
  den Zuschlag eines Rings auf jeden Meter. Die Vorschau sagt, dass Preise und Metallangaben bleiben, wie sie sind.
  Was ein früherer Import so eingetragen hat, bleibt stehen: Bei Artikeln mit abweichender Einheit bitte Basis und
  Gewicht am Artikel prüfen.
- Das Zeitkonto fällt nicht mehr, wenn eine Krankheit oder ein altes Jahr nach dem Löschkonzept gelöscht wird (#1329).
  Das vereinbarte Soll blieb stehen, und ohne den Eintrag galt der Tag als nicht gearbeitet: acht Stunden je
  Krankheitstag, bei einem ganzen Jahr alle Stunden. Jetzt hält OpenGewerk vor dem Löschen fest, wo jedes Zeitkonto
  des Betriebs steht, und zählt von dort weiter. Weil das für alle am selben Tag geschieht, ist nicht zu sehen, wer
  krank war. Danach, und wo Krankheiten oder Jahre von selbst gelöscht werden, geht der Stand mit jedem neuen Monat
  weiter, auch ohne eine Löschung: Sonst verriete der Zeitpunkt, dass vor einem Jahr jemand krank war. Verliert eine
  Akte zwischendurch ihren Zugang oder hängt sie an einem falschen, stimmt ihr Konto wieder, sobald sie ihren
  zurückhat. Die Tage davor zählen nicht mehr einzeln; eine spät nachgetragene oder berichtigte Arbeitszeit zählt
  trotzdem. Einschränkungen: Wer für diese Tage eine Abwesenheit, die vereinbarte Arbeitszeit, den Eintritt oder den
  letzten Arbeitstag ändert, ändert den Stand nicht mehr, und ein Eintritt danach lässt das Konto neu beginnen. Wird ein
  Jahr mit Arbeitszeit des falschen Zugangs gelöscht, solange die Akte an ihm hängt, kommen früher gelöschte Stunden des
  richtigen nicht zurück. Auf einer Instanz, die schon gelöscht hat, bleibt der Stand, wie er ist. Aus einem Monat davor lassen sich keine
  Überstunden mehr auszahlen, aus jedem späteren schon; eine Auszahlung, die dort noch steht, lässt sich zurücknehmen,
  und die Stunden kommen aufs Zeitkonto zurück. Die Migration 0206 bringt die Tabelle `time_account_carries`.
- Wer im Zeitkonto ein früheres Jahr gewählt hat und zu einer Person wechselt, deren Konto erst danach beginnt, kommt
  über die Jahresauswahl wieder ins laufende Jahr (#1329). Bisher verschwand die Auswahl, und es half nur, den
  Bildschirm neu zu öffnen.
- „Einstellungen“, „Steuern“ zeigt das Feld für die Sondervorauszahlung jetzt nach der Liste der Voranmeldungen (#1348).
  Warum: Das Formular rechnete selbst nach und lag in zwei seltenen Fällen daneben. Hat ein Betrieb nur noch Quartale
  und steht für das Jahr trotzdem ein Betrag da, rechnet ihn die letzte Voranmeldung mit Verlängerung an, aber zu
  sehen und zu berichtigen war er nicht, im neuen Jahr auch der vom Vorjahr nicht. Und wechselte der Betrieb mitten im
  Quartal an dem Tag zu Quartalen, an dem die Verlängerung endete, und hatte sie erst in diesem Quartal begonnen, nahm
  das Formular einen Betrag, den keine Voranmeldung anrechnet.
- Der Satz über diesem Formular nennt die Sondervorauszahlung jetzt genau dann, wenn eine eingetragen ist oder noch
  fehlt, auch wenn die Verlängerung inzwischen aufgegeben ist, und im Januar bietet das Formular das Vorjahr an, sobald
  die Verlängerung ab dem Vorjahr gewählt ist (#1359). Warum: „Noch nicht eingetragen“ stand auch da, wenn es kein Feld
  dafür gab, ohne laufende Verlängerung stand nie ein Betrag da, und wer die Verlängerung im Januar rückwirkend eintrug,
  sah nicht, dass sich die Sondervorauszahlung für das Vorjahr danach nicht mehr eintragen lässt. Dass eine fehlt, liest
  nur, wer die Voranmeldungen sehen darf, und erst, wenn sie geladen sind.
- Wer unter „Einstellungen“, „Steuern“ die Dauerfristverlängerung ändert und dabei die Sondervorauszahlung einträgt oder
  berichtigt, speichert beides zusammen: Lehnt der Server das eine ab, gilt auch das andere nicht (#1348). Warum: Bisher
  ging erst die Verlängerung hinaus und dann der Betrag. Wurde dazwischen eine Voranmeldung vermerkt, rechnete sie den
  alten Betrag an, und berichtigen ließ er sich danach nicht mehr.
- Ein getippter Betrag verschwindet dort nicht mehr, wenn für sein Jahr doch keine Voranmeldung eine Sondervorauszahlung
  anrechnet (#1348). Das Formular sagt es und speichert erst, wenn das Feld leer ist. Warum: Es sprang bisher ohne
  Hinweis auf das andere Jahr oder ließ den Betrag beim Speichern weg.
- Beendet jemand anderes die Dauerfristverlängerung, während das Formular offen ist, zeigt es das jetzt an (#1348).
  Warum: Es behielt „Ja“, und wer danach nur den Betrag berichtigte, trug die Verlängerung wieder ein.
- Während dieses Formular speichert, sind seine Felder gesperrt, bis der neue Stand geladen ist, auch wenn die Verbindung
  dazwischen abbricht, und eine Auswahl bleibt jetzt auch dann stehen, wenn jemand anderes den Betrag berichtigt (#1364).
  Ersetzt der getippte Betrag dabei den eines anderen, steht es vor dem Speichern da.
  Warum: Was in dieser Zeit eingegeben wurde, verschwand mit der Antwort des Servers, ohne gespeichert zu sein. Scheitert
  das Laden, bleiben die Formulare unter „Steuern“ mit dem zuletzt geladenen Stand und der Eingabe stehen, und ein Hinweis
  darüber bietet an, es noch einmal zu versuchen. Bis das gelingt, sind sie gesperrt, denn jemand anderes kann inzwischen
  etwas geändert haben, das ein Speichern aus dem alten Stand wieder ablöste. Wer gerade in einem Feld steht, landet
  solange im Hinweis und danach wieder im Feld, auch ohne Maus.
- Bleibt „Steuern“ über den Jahreswechsel offen, springt das Formular für die Sondervorauszahlung von einem Jahr weg, das
  sich nicht mehr eintragen lässt (#1348). Ein dafür getippter Betrag bleibt stehen, und das Formular speichert erst, wenn
  das Feld leer ist. Warum: Es prüfte den Betrag sonst an den Voranmeldungen eines anderen Jahres oder ließe ihn weg,
  während es die Dauerfristverlängerung daneben speichert.
- Einen Tag, den es nicht gibt, etwa den 30. Februar, lehnt der Server jetzt auch beim Beginn einer Einstellung, in den
  Abwesenheiten der Plantafel, beim Eingang einer Kündigung am Wartungsvertrag und bei der Grundlage für Erinnerungen
  mit einem Satz ab, und einen 13. Monat auch bei den ausgenommenen Tagen einer Terminserie (#1362). Warum: Statt des
  Satzes kam dort ein Fehler 500. Über die Datumsfelder der Oberfläche kam so ein Tag nicht zustande.
- Dasselbe gilt jetzt überall, wo ein Tag angenommen wird, auch beim Belegdatum, bei der Leistungszeit, bei Kunden,
  Anlagen, Aufgaben und Protokollen, in den Filtern des Protokolls der Änderungen und bei dem, was ein Gerät überträgt,
  und als Tag zählt nur einer ab dem Jahr 1000 (#1363). Die Datumsfelder lassen ein halb getipptes Jahr wie 0026 und
  eines mit einer Ziffer zu viel wie 20266 nicht mehr durch, und ein Prüfprotokoll ohne Tag lässt sich nicht mehr
  speichern. Warum: Ein solcher Tag kam als Fehler ohne Angabe des Feldes zurück oder wurde als Jahr 26 gespeichert. Ein
  geleerter Tag im Prüfprotokoll hielt auf dem Gerät alles auf, was danach übertragen werden sollte.
- Ein Prüfprotokoll überträgt seinen Tag und seine Werte nur noch, wenn sie auf diesem Gerät geändert wurden (#1363).
  Warum: Hatte das Büro sie inzwischen geändert, stand nach dem Speichern auf der Baustelle wieder das Alte da.
- Arbeiten Büro und Baustelle zugleich an einem Prüfprotokoll, bleiben jetzt die Antworten beider Seiten stehen, auch
  innerhalb eines Stromkreises (#1366). Haben beide dieselbe Antwort geändert, nennt „Speichern“ die andere und speichert
  erst beim zweiten Mal; das gilt auch für die Daten eines Stromkreises, die beide aus dem Verzeichnis neu übernommen
  haben. Wird das Protokoll auf der Baustelle stattdessen verlassen, entsteht darüber ein Konflikt, in dem beide
  Fassungen stehen, und alles andere geht wie sonst hinaus.
  Warum: Alle Antworten reisen als ein Feld, und wer zuletzt speicherte, nahm die des anderen ohne ein Wort weg.
- Wartet eine Änderung auf dem Gerät noch auf die Übertragung, gilt für die nächste am selben Datensatz derselbe
  Ausgangsstand (#1366). Warum: Kam dazwischen der Stand eines anderen auf das Gerät, nahm der Server die zweite
  Änderung ohne Vergleich an, und sie überschrieb, worüber die erste gerade zum Konflikt geworden war.
- Wer ohne Netz etwas ändert und danach löscht, bekommt dafür keinen Konflikt mehr, solange niemand anderes dazwischen
  etwas geändert hat (#1397). Wurde die Änderung zum Konflikt, wird es jetzt auch das Löschen. Die Karte sagt dann, dass
  das Gerät den Eintrag löschen wollte, und lässt die Wahl; bisher stand dort, der Datensatz sei nicht mehr zu sehen.
  Warum: Der Server zählte die eigene Änderung als eine fremde, und umgekehrt ging das Löschen durch, während über die
  Änderung noch zu entscheiden war.
- Die Unterschrift unter einem Prüfprotokoll nennt dem Server jetzt auch den Tag, der dabei auf dem Gerät stand (#1366).
  Hat das Büro ihn inzwischen geändert, wird sie zum Konflikt, und das Protokoll bleibt ein Entwurf. Warum: Der Server
  schrieb es bisher mit dem Tag des Büros fest, den die unterschreibende Person nicht gesehen hatte, und berichtigen
  ließ er sich danach nicht mehr.
- Ändert das Büro ein Prüfprotokoll, während auf der Baustelle das Unterschriftsfeld offen ist, wird nicht mehr
  unterschrieben (#1374). Ein Satz sagt es und schickt zurück ins Protokoll. Warum: Der Schritt zeigt keine Antworten,
  und die Unterschrift galt für einen Stand, den dort niemand gesehen hatte. Ein halb getippter Tag aus einer früheren
  Fassung steht jetzt unter dem, was vor der Unterschrift fehlt.
- Haben zwei dieselbe Antwort eines Prüfprotokolls geändert, zeigt die Karte unter „Konflikte“ diese Antwort mit Name,
  Stromkreis und Einheit statt zweier Rohtexte. „Fassung vom Gerät übernehmen“ setzt nur noch die Antworten, die auf
  der Karte stehen; ein unterschriebenes Protokoll geht hinein, wie es unterschrieben wurde (#1367). Wurde ein Wert noch
  einmal geändert, ohne dass die Karte ihn schon zeigt, entsteht beim Übernehmen ein neuer Konflikt. Geht es um ein
  Löschen und hat sich der Datensatz auf dem Gerät geändert, seit die Karte dasteht, sagt sie es und löscht erst beim
  zweiten Mal; kennt das Gerät die Änderung noch nicht, meldet der Server nach dem Übernehmen einen neuen Konflikt, außer
  der Datensatz ist dort schon gelöscht.
  Warum: Der Knopf schrieb alle Antworten, und was andere seit dem Konflikt eingetragen hatten, war danach weg.
- Eine Karte unter „Konflikte“ nennt jetzt auch, was mit dem Strittigen zurückgehalten wird. Ein Prüfprotokoll, zu dem
  ein Konflikt offen ist, sagt es im Büro und auf der Baustelle und führt zur Entscheidung (#1367). Warum: Mit „Stand
  im System behalten“ ging der Rest der Änderung verloren, ohne dass es jemand las, und nach der Unterschrift lässt
  sich die Fassung vom Gerät nicht mehr übernehmen.
- Hat jemand die Angaben eines Geräts berichtigt, während auf der Baustelle ohne Netz dessen Prüfung unterschrieben
  wurde, sagt die Karte unter „Konflikte“ jetzt, dass die Messwerte mit den neuen Grenzwerten anzusehen sind und es
  eine neue Unterschrift braucht (#1367). Dasselbe gilt, wenn ein Foto aus dem Protokoll inzwischen gelöscht oder
  woanders abgelegt wurde (#1398). Warum: „Fassung vom Gerät übernehmen“ schickte dieselbe Unterschrift noch einmal und
  führte in denselben Konflikt, und beim Foto hieß es, den Datensatz gebe es nicht mehr.
- Die eigenen Angaben eines Berichts nehmen auf der Baustelle auf, was ein anderer inzwischen eingetragen hat (#1369).
  Eine Zahl, die noch nicht fertig getippt ist, bleibt dabei im Feld, auch in einem Prüfprotokoll; darunter steht, was
  dort inzwischen eingetragen ist. Warum: Wer den Bericht offen hatte und eine Angabe eintrug, schrieb die anderen so
  zurück, wie sie beim Öffnen standen.
- Endet eine Terminserie an einem Tag, den es nicht gibt, lehnt der Server sie jetzt ab, und in der Plantafel ist dieser
  Tag ein Pflichtfeld (#1363). Warum: Aus dem 30. Februar wurde still der 1. März, ein 13. Monat gab einen Fehler 500,
  und bei leerem Feld tat „Speichern“ nichts, ohne es zu sagen.
- Nimmt jemand einer Person die Rolle der Leitung, gibt ihr einen letzten Tag oder sperrt sie, während im selben
  Augenblick ein Gerät etwas überträgt, das eine Leitung nennt, wartet die eine Seite kurz auf die andere (#1368).
  Bisher konnte die Datenbank eine von beiden abbrechen; das Gerät übertrug dann beim nächsten Abgleich noch einmal,
  oder im Büro stand „bitte noch einmal versuchen“. Warum: Die Änderung hielt die Zugänge der Leitungen strenger fest als
  nötig. Dass sich zwei Leitungen nicht im selben Moment gegenseitig die Rolle nehmen (#478), bleibt so.
- Abwesenheiten einer Person bieten auf dem Telefon dieselben Handlungen an wie die Tabelle: Freigeben und Ablehnen an
  einem Antrag, Ändern und Entfernen an einem Eintrag (#1334). Warum: auf den Karten fehlten die Knöpfe, und für Ändern
  und Entfernen gab es dort keinen anderen Weg.
- Die Löschung eines Kunden oder Leads rechnet jetzt selbst nach, ob er fällig ist (#1330). Bisher nahm sie den Tag,
  den der letzte Lauf der Fristen gespeichert hatte. Kam in der Minute seitdem ein neuer Kontakt dazu, etwa ein
  Auftrag, wurde er trotzdem gelöscht. Kommt beim automatischen Löschen ein solcher Kontakt dazwischen, geht es weiter,
  sobald der Kunde oder Lead wieder fällig ist; bisher blieb es danach für immer aus. Führt die Person, die das
  automatische Löschen eingeschaltet hat, den Betrieb nicht mehr, warten die Fristen wie bisher unter „Datenschutz“, bis
  jemand sie bestätigt oder das automatische Löschen neu einschaltet. Ein eingestellter Vorlauf zieht eine Löschung nicht
  vor, und die Liste der Fristen nennt deshalb den Tag der Löschung selbst.
- Das automatische Löschen lässt nichts Fälliges mehr für immer stehen (#1335). War eine Löschfrist gerade entfallen oder
  erledigt, als jemand das automatische Löschen einschaltete, etwa weil den Kunden ein Auftrag hielt, galt sie später als
  schon behandelt, und er wurde nie gelöscht. Dasselbe passierte, wenn sich eine Krankheit, ein Jahr, eine Akte oder ein
  Objekt genau beim Löschen änderte. Beides holt jetzt der nächste Lauf nach. Einen Vorlauf bieten Einstellungen und Liste
  für Löschfristen nicht mehr an, weil er nichts bewirkt.
- Kommt auf eine Buchung keine Antwort, fragt das nächste Formular an derselben Stelle danach (#1318). Riss die Verbindung ab oder wurde die
  Seite verlassen, während die Anfrage noch lief, wusste das neu geöffnete Formular davon nichts. Wer alles noch einmal
  eingab, buchte das Geld womöglich zweimal. Jetzt nennt das Formular die offene Anfrage und lässt die Wahl: „Noch einmal
  senden“ schickt genau dieselbe, und doppelt gebucht wird dabei nichts; „Neue Buchung“ beginnt eine weitere. Das gilt für
  Zahlungen, Verrechnungen, Rückzahlungen, Forderungen und das Kassenbuch. Unter „Offene Posten“, im Kassenbuch und in der Kundenakte steht
  jede Buchung ohne Antwort in einer Liste, mit Kunde oder Rechnung, auch wenn die Zeile verschwunden ist, an der sie entstand.
  Einschränkung: Gemerkt wird die Anfrage bis zum Neuladen der Seite.
- Eine Zahlung, die schon gebucht ist, wird bei der Wiederholung auch dann beantwortet, wenn ihr Kunde inzwischen als
  gelöscht markiert oder nach einer Löschanfrage gesperrt ist (#1318). Bisher kam auf die Wiederholung ein Nein, und das
  Formular hielt die Zahlung für nicht gebucht. Kommt von einem gelöschten Kunden mehr Geld, als seine Rechnungen fordern,
  sagt die Ablehnung jetzt, wie es zu erfassen ist: den Kunden neu anlegen und den Rest bei ihm buchen.
- Bargeld beim Monteur lässt sich bei einem gesperrten Kunden auf eine seiner Rechnungen buchen (#1289). Ist ein Kunde
  nach einer Löschanfrage gesperrt, zeigt keine Liste seine Rechnungen, auch der Dialog "Geld vom Monteur
  entgegennehmen" nicht, und das Geld konnte nur Guthaben werden, das ihm zurückgezahlt werden muss, obwohl er eine
  Rechnung offen hat. Jetzt lädt der Dialog die offenen Rechnungen am Vermerk selbst, auch die eines gesperrten
  Kunden, und sagt dazu, dass er gesperrt ist. Die Route dafür (`GET /cash-notes/:id/invoices`) braucht das Recht,
  Zahlungen zu erfassen, und antwortet nur, solange der Vermerk offen ist. Was bei einem gesperrten Kunden über die
  gewählte Rechnung hinausgeht, wird sein Guthaben und ihm zurückgezahlt; bei jedem anderen Kunden lehnt das
  Entgegennehmen dann wie bisher ab. Im Kassenbuch steht an den Zeilen eines gesperrten Kunden keine Rechnungsnummer
  mehr, auch an älteren und auch nicht im Text, den das Storno einer Schlussrechnung schreibt; die Zeilen selbst
  bleiben, denn das Geld ist geflossen.
- Ein Storno im Kassenbuch bucht eine schon überwiesene Rückzahlung nicht mehr zurück (#1318). War aus dem Guthaben
  einer Barzahlung schon etwas zurückgezahlt, nahm das Storno der Zeile auch die Rückzahlung aus dem Journal, obwohl
  das Geld die Bank verlassen hatte. Jetzt bleibt die Rückzahlung stehen, und der Betrag wird eine Forderung an den
  Kunden: Sie steht unter den offenen Posten und in der Kundenakte, wird mit einem Guthaben des Kunden verrechnet
  (`POST /payments/:id/claim-set-offs`) oder an ihr wird erfasst, was er zurückzahlt
  (`POST /payments/:id/repayments`, deckt sie gleich, so weit sie offen ist, auch bei einem gesperrten Kunden; der Rest
  wird sein Guthaben, außer bei einem als gelöscht markierten Kunden), und sie hält ihn vor dem Löschen fest, solange sie offen ist. Die Umbuchung nach dem Storno
  einer Schlussrechnung nimmt eine Verrechnung mit einer Forderung mit. Die Migration 0192
  bringt dafür `payments.refunds_kept` und die Zuordnung der Art `claim`. Eine Zahlung, die eine Forderung an einen
  inzwischen gelöschten Kunden deckt, wird nicht storniert, sonst stünde die Forderung wieder offen; kam sie über die Bank,
  lässt sich dann auch die Schlussrechnung nicht stornieren, die sie abzieht. Ebenso keine Zeile
  eines gelöschten Kunden, aus deren Zahlung etwas zurückgezahlt ist. Einen Kunden mit offener Forderung lässt
  `DELETE /customers/:id` nicht als gelöscht markieren, denn danach bekäme er kein Guthaben mehr, das sie deckt
  (#1320). Einschränkung: Hat
  die Rückzahlung mit einer Rechnungskorrektur Umsatzsteuer oder Erlös gebucht, bei Ist-Versteuerung oder an einer
  Rechnung von vor dem Kontenrahmen, lehnt das Storno ab, weil diese Buchung sonst stehen bliebe, während
  die Korrektur zurückgeht; vorher ließ es sich stornieren, mit der falschen Rückbuchung der Bank. Wie das Storno in
  diesem Fall bucht, ist in #1319 offen.
- Ein Dialog „Geld vom Monteur entgegennehmen“, der offen stehen blieb, nimmt einen Vermerk nicht noch einmal entgegen,
  den das Büro inzwischen entgegengenommen und storniert hat (#1321). Der Dialog sendet die Fassung des Vermerks mit, die
  das Kassenbuch beim Öffnen gezeigt hat, und `POST /cash-notes/:id/taking` lehnt jede andere ab. Warum: Nach dem Storno ist
  der Vermerk wieder offen, und der alte Dialog buchte ihn bisher auf dieselbe Rechnung, auch wenn gerade die falsch
  war. Eine Seite, die noch von vor dem Update offen ist, nennt keine Fassung und muss einmal neu geladen werden.
- Eine Frist, deren Quelle erst mit einem Update dazukam, öffnet auch in einer Seite, die noch von davor offen ist (#1309).
  Für eine unbekannte Quelle stehen jetzt allgemeine Worte da, und die Frist lässt sich ansehen, zuweisen und erledigen.
  Warum: Die Seite lädt nach einem Update zwar von selbst neu, aber erst beim nächsten Wechsel der Seite oder wenn niemand
  hinsieht. Bis dahin brach die Karte der Frist beim Öffnen ab. Dasselbe gilt für eine unbekannte Handlung unter
  „Einstellungen“, die bisher als „undefined“ da stand.
- Drei Stellen an der Fristen-Engine (#1310). „Erledigt“ gilt jetzt für den Tag, den die Liste zeigt: Ist die Frist
  inzwischen auf einen anderen Tag gewandert, lehnt der Server ab, und die Liste zeigt den neuen Tag. Bisher erledigte
  ein Klick in einer älteren Ansicht den neuen Termin mit, ohne dass ihn jemand gesehen hatte. Wandert eine offene Frist,
  schließt sich die Aufgabe des alten Tags, und der neue Tag bekommt seine eigene; vorher blieb die alte Aufgabe offen,
  auch wenn der Anlass später entfiel. Rückt die Frist auf ihren alten Tag zurück, ist dessen Aufgabe wieder offen. Aufgaben, die vor dem Update so stehen geblieben sind, schließt erst ein Mensch.
  Und kurz vor einer Erinnerung fragt die Engine noch einmal nach, ob es den Anlass noch gibt, damit keine Mail für
  etwas hinausgeht, das gerade gelöscht wurde. Eine Ablehnung in der Liste steht jetzt sichtbar neben dem Knopf, oder mit dem
  Namen der Frist über der Liste, wenn die Frist inzwischen weiter hinten steht; bisher las sie nur ein Screenreader vor. Eine Seite, die noch von vor dem Update offen ist, muss zum Erledigen einmal neu
  geladen werden.
- Ein Urlaub, den eine Krankheit nur mittags berührt, zählt keinen halben Tag mehr als krank ab (#1312). Warum: Ab
  Mittag Urlaub und bis Mittag krank teilen keinen halben Tag, gezählt wurde aber, wie viele Hälften jede belegt, nicht
  welche. Jetzt zählt nur dieselbe Hälfte, beim Urlaub wie beim Bildungsurlaub.
- Der Dienst für Aktualisierungen entfernt die letzte Ablehnung, sobald ein Update beginnt (#1266). Warum: Sie nennt,
  wer den abgelehnten Auftrag gab, und blieb bisher liegen, bis der nächste Auftrag abgelehnt wurde, nach lauter
  gelungenen Läufen also ohne Ende. Jetzt liegt der Name dort höchstens bis zum nächsten Auftrag, wie im Auftrag selbst.

- Kommt die Antwort auf das Ändern oder Entfernen eines Datensatzes, der nur mit Verbindung gespeichert wird, erst an,
  nachdem sich jemand anderes angemeldet hat, sagt das Formular jetzt genau das, statt „Das geht nur mit Verbindung“
  (#1267). Dasselbe gilt für den Abgleich, der dann nicht mehr „Keine Verbindung“ meldet. Warum: Eine Verbindung war
  da, die Antwort gehörte nur zur Anmeldung davor. Der Sync-Client des Fundaments nahm sie als fehlende Verbindung,
  das traf beide Anwendungen.

- Die Downloads der Handwerkersoftware kodieren den Dateinamen in `filename*` jetzt nach RFC 5987, auch `'`, `(`, `)`
  und `*` (#1277). Warum: `encodeURIComponent` ließ diese Zeichen stehen, und ein Titel wie „Widerruf (Muster)“ ergab
  einen Kopf, den ein strenger Leser ablehnt. Bisher kodierte so nur `dispositionFor` im Fundament (Anhänge, Tabellen)
  und das PDF eines Belegs; jetzt liegt die Kodierung als `encodedFileName` in `@opengewerk/platform-server`, und alle
  elf Downloads nehmen sie.

- Mahnungen und ihre Stornos zählen bei der Löschung eines Kunden als Buchungsbelege, nicht mehr als Geschäftsbriefe
  (#1275). Warum: Sie buchen ins Journal, und ein Kunde, dessen jüngster Beleg eine Mahnung war, hätte vor dem Ende
  der Frist für Buchungsbelege gelöscht werden können.
- Die Mahnstufen weisen eine Gebühr über 1.000 € schon im Formular ab, wie der Server (#1262). Die Karte „Mahnwesen“ in
  der Kundenakte sagt, wenn sie sich nicht lesen ließ, statt zu verschwinden, und eine Mahnung, die es auf dem Server
  nicht mehr gibt, heißt nicht mehr „ohne Verbindung nicht anzuzeigen“. Warum: Alle drei Fälle sagten bisher nicht,
  was los war.

- Der Zeitpunkt, zu dem der Wert eines Zugangs an einer Baustelle gesetzt wird, kommt jetzt von der Datenbank und liegt immer mindestens eine Millisekunde nach dem vorigen (#1271). Er kam aus der Uhr des Servers, und zwei Werte in derselben Millisekunde oder ein Server mit nachgehender Uhr hätten einem Gerät den neuen Wert unter dem Zeitpunkt des alten ausliefern können.
- Der Stapeltest „Sicherung und Rückspielen“ wartet vor der Momentaufnahme, bis die eigenen Läufe der Anwendung ihre
  Arbeit getan haben (der Haken `before_snapshot` in `test-material.sh`), hält sie dann bis zum Ende der Sicherung an, und
  weicht der Bestand nach dem Rückspielen ab, nennt er die Einträge, die das Protokoll seit der Momentaufnahme bekam
  (opengewerk/opengewerk-haustechnik#678). Warum: Die laufende Anwendung schrieb gelegentlich zwischen der Zählung und
  der Sicherung, etwa im ersten Lauf der Fristen nach dem Neustart; die Sicherung hielt das, die Zählung nicht, und der
  Test wurde rot, ohne dass etwas fehlte.

### Sicherheit

- Das Löschen eines Kunden schwärzt im Änderungsprotokoll auch, was schon vorher von Hand entfernt wurde
  (GHSA-j5j6-vv34-2hwf): den Grund einer zurückgenommenen Ablehnung zu einem Angebot und die Bezeichnung eines entfernten
  Wartungsvertrags. Bisher fand das Löschen beides nur, solange es noch als Datensatz da war, und wer das
  Änderungsprotokoll lesen darf, konnte darin weiter über den Kunden lesen. Hat ein Betrieb schon Kunden gelöscht, zeigen
  die Einstellungen zum Datenschutz, was davon übrig ist, und wer den Betrieb führt, schwärzt es dort mit einem Knopf.
  Gefunden wird, wovon das Protokoll noch sagt, zu wem es gehörte. Hat jemand gerade diese Angabe schon überall
  geschwärzt, sind die übrigen Werte einzeln zu schwärzen.
- Ein von Hand gelöschter Lead steht jetzt ebenfalls unter diesen Resten (GHSA-r5rr-r595-rxq3). Bisher blieben Name,
  Anliegen und Kontaktdaten ohne Frist im Änderungsprotokoll, denn geschwärzt wurde nur ein Lead, den das Löschkonzept
  gelöscht hat. Das Büro darf Leads löschen, schwärzen darf nur, wer den Betrieb führt; deshalb geschieht es nicht von
  selbst. Auch früher von Hand gelöschte Leads stehen dort.
- Offene Links zu einem neuen Passwort speichert OpenGewerk jetzt nur als Hash, so wie Einladungen und die Links zum
  Kalender (#1415, GHSA-pcc8-qfr5-gg86, GHSA-89mm-6h27-927p). Links, die beim Update offen sind, gelten bis zum Ende ihrer Stunde weiter. Bekommt das Konto eine
  neue Adresse, gelten offene Links nicht mehr, auch keiner, der gerade erst unterwegs ist. Warum: Bisher stand der Wert
  aus dem Link lesbar in der Datenbank, solange er galt. Wer sie oder eine frische Kopie davon lesen konnte, hätte damit
  ein neues Passwort setzen können. Und ein Link, der genau beim Wechsel der Adresse entstand, ging noch an die alte.
- Ein neuer Name lässt die E-Mail-Adresse des Kontos jetzt in Ruhe (#1447). Warum: Wer den Namen änderte, während eine
  neue Adresse bestätigt wurde, setzte damit die alte wieder ein, obwohl das Protokoll die neue nannte. Name und Eintrag
  ins Protokoll kommen außerdem zusammen oder gar nicht. Ist das Protokoll länger belegt, sagt es die Seite nach wenigen
  Sekunden.
- Ein Passkey, der genau in dem Moment angelegt wird, in dem jemand den zweiten Faktor des Kontos zurücksetzt oder das
  Passwort ersetzt, bleibt nicht mehr stehen (#1399, GHSA-3q6p-mr5w-c76h). Die Anfrage kam noch mit der alten
  Anmeldung durch, gespeichert wurde der Passkey erst danach, und er meldete weiter an. Jetzt wird nach dem Speichern
  gefragt, ob die Anmeldung noch gilt. Wenn nicht oder wenn die Frage scheitert, geht der Passkey gleich wieder, und
  mit ihm enden die Anmeldungen des Kontos wie beim Löschen eines Passkeys, denn eine davon kann schon mit ihm
  begonnen haben. Wie dort verfällt auch ein offener Link für ein neues Passwort. Dasselbe gilt für einen Passkey, der
  sich nicht im Protokoll festhalten oder nicht melden ließ; angemeldet bleibt dann nur das Gerät, das ihn anlegen
  wollte. Nur wenn der Server genau dazwischen abstürzt oder die Datenbank ausfällt oder überlastet ist, kann etwas
  davon stehen bleiben: der Passkey unter „Konto“, die Anmeldung unter den angemeldeten Geräten, und beides lässt sich
  dort beenden. Ist er der einzige zweite Faktor des Kontos, geht das nicht aus einer Anmeldung nur mit dem Passwort;
  dann entfernt ihn ein Zurücksetzen des zweiten Faktors.
- Ein neues Passwort verwirft eine App für den zweiten Faktor, deren Einrichtung begonnen, aber nie bestätigt wurde
  (#1399). Bisher blieb sie stehen und ließ sich später ohne Passwort bestätigen. Wer gerade dabei war, fängt nach dem
  neuen Passwort noch einmal an; eine bestätigte App bleibt. Wird sie genau dann bestätigt, wenn ein neues Passwort
  oder ein Zurücksetzen sie entfernt, meldet OpenGewerk das jetzt, statt sie als eingerichtet zu melden.
- Einen Zugang zu sperren scheitert nicht mehr daran, dass die Person im selben Moment den Betrieb wechselt
  (GHSA-52qc-7rf5-73q4, #1400). Beide schließen denselben Arbeitsabschnitt und warteten dabei aufeinander, bis die
  Datenbank einen von beiden abbrach. Traf es die Sperrung, musste das Büro sie wiederholen. Jetzt nehmen alle Wege, die
  Arbeitsabschnitte schließen, zuerst das Änderungsprotokoll des Betriebs, auch der stündliche Lauf.
- Das PDF der technischen und organisatorischen Maßnahmen liest die Angaben der Instanz jetzt, bevor es die des Betriebs
  liest (GHSA-3f5j-j523-m729). Bisher brauchte ein Abruf zwei Verbindungen zur Datenbank zugleich, und viele Abrufe im
  selben Moment konnten die Instanz für alle Betriebe aufhalten. Abrufen kann es nur, wer die Einstellungen lesen darf.
  Daten wurden dabei nicht sichtbar und nicht verändert. Damit so etwas nicht wiederkommt, lehnen die Tests eine zweite
  Verbindung innerhalb einer Transaktion jetzt ab. Eine Anwendung auf dem Fundament sagt der Liste der Fristen dafür nur
  noch, welche Konten sie nennt, und bekommt deren Namen, sobald die Transaktion vorbei ist.
- Eine Aufgabe, deren Frist jemand nicht sehen darf, kommt nicht mehr auf sein Gerät und nicht mehr als Mail am Tag der
  Fälligkeit (#338). Bisher stand die Aufgabe „Auskunft beantworten“ mit dem Tag der Anfrage auch beim Büro, dem die Liste
  der Fristen sie verbirgt. Den Namen der Person nannte sie nicht.
- Vite 8.4.4 statt 8.3.3. Bis 8.3.6 konnte eine Anfrage an den Entwicklungsserver fremden Code ausführen
  (GHSA-p4f5-76q4-ffq7), wenn jemand ihn mit `--host` oder `server.host` ins Netz gestellt hat. OpenGewerk selbst
  startet ihn nie so, und das Abbild enthält Vite nicht. Betroffen sein konnte nur, wer am Code arbeitet. Dazu `semver`
  7.8.6 und 6.3.2 (GHSA-rfgr-cjwv-66j6) und `minimatch` 11.0.30 (GHSA-p9q2-3w37-w9wr), weil präparierte Eingaben die
  alten Fassungen lange rechnen ließen; auch das steckt nur in Werkzeugen zum Bauen und Prüfen.
- pnpm 12.30.1 statt 12.4.2 (#1376). Vor 12.10.0 konnte ein präpariertes Paket beim Installieren Dateien außerhalb
  des globalen virtuellen Stores schreiben (GHSA-jg5c-8mvg-5wph). OpenGewerk schaltet diesen Store nirgends ein, und
  das Abbild enthält pnpm nicht. Warum trotzdem: Wer ihn auf dem eigenen Rechner eingeschaltet hat, war beim Arbeiten
  am Code betroffen. Corepack holt die neue Fassung beim nächsten Aufruf von selbst. Das Abbild wird dabei gut 30 MB
  kleiner: Die alte Fassung nahm `drizzle-kit` und dessen Werkzeuge mit hinein, die nur zum Entwickeln da sind.
- Die PDF-Datei eines Belegs bleibt nicht mehr stehen, wenn sein Kunde gelöscht wird, während sie zum ersten Mal
  entsteht (GHSA-pq99-h7vp-hvpw). Bisher las OpenGewerk Beleg und Stand, druckte die Datei und legte sie in einer
  zweiten Transaktion ab. Lief die Löschung dazwischen, nahm sie die Dateien mit, die es gab, und danach kam ein PDF
  mit Name und Adresse des Gelöschten dazu. Jetzt liest das Ablegen nach dem Schreiben nach, ob der Kunde inzwischen
  gelöscht ist; dann nimmt es die Verknüpfung zurück und lehnt ab. Eine Mail mit dieser Datei geht nicht hinaus.
- Die Sicherung bricht bei jedem Dateinamen über mehrere Zeilen im Dateispeicher ab (GHSA-xh5q-rp58-jj8m, #1390).
  Bisher ging einer durch, dessen zweite Zeile mit `./` beginnt. Er konnte eine andere Datei als schon gesichert
  ausgeben, und sie fehlte dann in dieser einen Sicherung. Auch einer, der während der Sicherung dazukommt, bevor sie
  den Speicher zum zweiten Mal liest, beendet sie jetzt, ebenso eine Zählung des Speichers, die scheitert. OpenGewerk
  legt solche Namen nie an, dafür braucht es Schreibrechte im Dateispeicher selbst. Aufgefallen ist es mit
  BusyBox 1.38, dessen `tar` einen Zeilenumbruch in einer seiner beiden Listen als Fragezeichen zeigt.

## [0.11.0] - 2026-12-10

Mit der elften Fassung kommt Geld in die Buchhaltung: offene Posten, Zahlungen und Mahnungen. Unter „Buchhaltung,
Offene Posten“ steht jede festgeschriebene Rechnung, bis sie bezahlt oder storniert ist. Eine Zahlung verteilt sich
auf die offenen Rechnungen eines Kunden, was übrig bleibt, wird sein Guthaben, und eine falsch erfasste Zahlung wird
storniert. Ist der Kontenrahmen gewählt, bucht jede Zahlung ins Journal. Am Tag nach dem Zahlungsziel entsteht eine
Aufgabe, der Zahlung nachzugehen (#327).

Das neue Mahnwesen schlägt eine überfällige Rechnung vor, sobald ihre nächste Mahnstufe fällig ist; Rechnungen mit
Mahnsperre und Kunden, die nicht gemahnt werden, bleiben außen vor. Die Mahnung ist ein eigener Beleg mit
Nummernkreis. Ist der Kunde schon im Verzug, verlangt sie Verzugszinsen nach § 288 BGB, gegenüber Unternehmen einmal
je Rechnung die Pauschale von 40 € und gegenüber Verbrauchern die Gebühr der Stufe; die Mahnung, die den Verzug erst
herbeiführt, verlangt nichts davon. Der Verzug beginnt nach § 286 BGB; Rechnungen an Verbraucher weisen deshalb jetzt
auf die 30 Tage hin. Je Kunde lässt sich wählen, ob er vorgeschlagen, automatisch oder gar nicht gemahnt wird (#328).
Dazu kommen Zahlungsziel und Skonto je Kunde (#329), Skonto auf Abschlagsrechnungen (#1226) und die Rechnungskorrektur
einer festgeschriebenen Rechnung (#330).

Für das Update: Die Datenbank läuft jetzt auf PostgreSQL 19 (#1197). `sh docker/start.sh` zieht den Cluster vor dem
Start selbst um und lässt den alten als Weg zurück liegen; bis er von Hand entfernt ist, liegt die Datenbank zweimal
auf der Platte, wie das geht, steht in `docs/betrieb.md`. Die Migrationen 0167 bis 0185 laufen beim Start. Eine
festgeschriebene Mahnung lässt sich noch nicht stornieren, das kommt mit #1261, und der Basiszinssatz ab Januar 2027
mit #1219.

Der Abschnitt „Sicherheit“ schließt Lücken beim Löschen von Kunden und Objekten, im Abgleich der Geräte und bei
Drucken, die mehr zeigten, als die Rechte erlauben. Welche Fassungen betroffen waren, steht in den Advisories.

### Hinzugefügt

- Mahnwesen (#328). Unter „Mahnwesen“ steht jede überfällige Rechnung, deren nächste Mahnstufe fällig ist, und daneben, was eine Mahnung zusätzlich verlangen würde. Das Büro legt die Mahnung an, ändert Stufe, Frist und Text und schreibt sie fest. Sie ist ein eigener Beleg mit Nummernkreis (`MA-2026-0001`), geht als PDF und per E-Mail hinaus und verlangt den offenen Betrag, Verzugszinsen nach § 288 BGB, gegenüber Verbrauchern die Gebühr der Stufe und gegenüber Unternehmen einmal je Forderung die Pauschale von 40 €. Der Verzug beginnt nach § 286 BGB mit der ersten Mahnung, sonst 30 Tage nach Fälligkeit und Zugang der Rechnung, gegenüber Verbrauchern nur mit Hinweis; den tragen Rechnungen an Verbraucher jetzt unter den Summen. Die Mahnung, die den Verzug erst herbeiführt, verlangt keine Gebühr, weil die Gebühr Schaden des Verzugs ist; gegenüber Unternehmen geht sie in der Pauschale auf (§ 288 Abs. 5 Satz 3 BGB), deshalb gibt es sie nur gegenüber Verbrauchern. Zinsen verlangt jede Mahnung erst ab der vorigen (#1260). Gebühr, Zinsen und Pauschale sind eine eigene Forderung ohne Umsatzsteuer: Sie stehen in den offenen Posten, nehmen Zahlungen an und werden auf Forderungen gegen Zinserträge gebucht (SKR03 2650, SKR04 7100). Die Stufen stellt der Inhaber unter Einstellungen ein. Eine Rechnung, über die gestritten wird, bekommt eine Mahnsperre. Je Kunde wird gewählt, ob er vorgeschlagen, automatisch oder gar nicht gemahnt wird, automatisch nur von jemandem, der Belege festschreiben darf; automatisch schreibt die Fristen-Engine die fällige Mahnung selbst fest und schickt sie per E-Mail; ein Kunde ohne Adresse wird nicht automatisch gemahnt, weil seine Mahnung nicht hinausginge, und einer Mahnung, deren Mail nicht hinausging, folgt keine weitere von selbst. Die nächste Stufe ist frühestens fällig, wenn der Tag verstrichen ist, bis zu dem die vorige zu zahlen bat. Zu einer Rechnung gibt es höchstens einen Entwurf einer Mahnung, der Vorschlag öffnet ihn. Beim Festschreiben bekommt die Mahnung das Datum des Tages, ihre Frist rückt mit, und sie geht nur hinaus, solange jede gemahnte Rechnung offen und ohne Mahnsperre ist. Eine Mahnung entsteht nur im Mahnwesen; Belegart, Kunde und Kopf ändern sich an keinem anderen Weg, und Positionen hat sie keine (#1259). Ihren Entwurf, auch als PDF, sieht nur, wer Zahlungen einsehen darf (#1260). Fehlt in den Regeln der Basiszinssatz eines neuen Halbjahrs, nennt der Vorschlag die Zinsen „noch nicht bekannt“, die automatische Mahnung wartet, und erst das Festschreiben weist ab. Eine Zahlung auf eine Mahnung, die vor der Wahl des Kontenrahmens festgeschrieben wurde, bucht bei Ist-Versteuerung die Forderung gegen die Zinserträge. Die Löschung eines Kunden nimmt seine Mahnsperren, die Texte seiner Mahnungen und seine Mahnart mit. Die Migration 0185 bringt die Tabellen und Fassung 19 des Belegs; ihre Rücknahme bricht ab, solange es eine Mahnung oder einen Beleg in Fassung 19 gibt. Einschränkungen: Als Zugang einer Rechnung zählt nur der Versand per E-Mail aus OpenGewerk, ohne ihn beginnt der Verzug erst mit der ersten Mahnung. Ein vereinbarter Zahlungstag nach dem Kalender (§ 286 Abs. 2 Nr. 1 BGB) setzt keinen früheren Verzug. Die Zinsen rechnen mit dem Betrag, der am Tag der Mahnung offen ist, auch für die Zeit vor einer Teilzahlung. Eine festgeschriebene Mahnung lässt sich noch nicht stornieren; das kommt mit #1261. Der Basiszinssatz ab Januar 2027 kommt mit #1219.
- Skonto auf Abschlagsrechnungen (#1226). Eine Abschlagsrechnung nennt Skonto, wenn es am Beleg eingetragen ist; das Skonto des Kunden gilt für sie nicht, weil ein Skonto auf Abschläge eigens vereinbart sein muss. Die Schlussrechnung zieht das gewährte Skonto neben dem Eingang ab, im PDF, in der E-Rechnung und in der Ansicht im Büro als eigene Zeile, damit der Kunde das Skonto nicht mit der Schlussrechnung nachzahlt. Vor dem Festschreiben bestätigt das Büro je Abschlag Eingang und Skonto, und der Server prüft beides (#1254). Belege, die vor dieser Fassung festgeschrieben wurden, lesen sich ohne Skonto auf ihre Abschläge. Die Migration 0184 bringt die neue Fassung des Belegs; ihre Rücknahme bricht ab, solange ein Beleg in dieser Fassung festgeschrieben ist, weil die Fassung davor ihn nicht lesen kann.
- Rechnungskorrektur (#330). An einer festgeschriebenen Rechnung legt „Rechnungskorrektur“ einen Entwurf an, mit Kunde,
  Auftrag und Umsatzsteuer der Rechnung und eigenen Positionen mit Minus: ein Nachlass oder über „Position aus der
  Rechnung“ eine Position der Rechnung mit der zurückgenommenen Menge. Festgeschrieben nimmt sie die nächste Nummer der
  Rechnungen und mindert, was die Rechnung fordert; mehr als die Rechnung nach ihren Korrekturen fordert, nimmt sie
  nicht zurück, auch nicht zu einem einzelnen Steuersatz, und sie bleibt bei den Steuersätzen der Rechnung. Was schon bezahlt war und darüber hinausgeht, wird Guthaben des Kunden, zuerst der Zahlung, die zuletzt
  etwas auf die Rechnung brachte, bis zu allem, was sie dort als Geld gezahlt hat (Zuordnungsart `release`, Migration 0181). Gebucht wird sie als Minderung der Erlöse samt Umsatzsteuer, so
  versteuert wie die Rechnung; unter Ist-Versteuerung und bei einer Abschlagsrechnung sinkt die schon fällige Steuer
  erst, wenn das Guthaben zurückgezahlt oder verrechnet wird (§ 17 Abs. 1 UStG). Die E-Rechnung ist eine Gutschrift
  (381) mit positiven Beträgen und dem Verweis auf die Rechnung; das PDF nennt die Rechnung im ersten Satz. Eine
  Schlussrechnung zieht eine korrigierte Abschlagsrechnung mit dem ab, was diese nach ihren Korrekturen fordert. Eine
  korrigierte Rechnung wird nicht mehr storniert, und eine Abschlagsrechnung, die eine Schluss- oder Abschlagsrechnung
  schon abzieht, nicht mehr korrigiert. „Gutschrift“ heißt in der Oberfläche überall „Rechnungskorrektur“. Warum: Eine
  Rechnung ließ sich nur ganz stornieren, ein Nachlass oder eine Rücknahme nach dem Festschreiben ging nicht, und das
  Wort Gutschrift meint im Umsatzsteuergesetz die Rechnung, die der Kunde ausstellt.
  Bei einer Rechnung mit mehreren Steuersätzen verteilt die Korrektur, was die Zahlungen noch bezahlen, auf die Sätze, die
  die Rechnung danach fordert, wie eine Zahlung beim Eingang verteilt wird; unter Ist-Versteuerung und bei einer
  Abschlagsrechnung wandert die fällige Steuer mit, und ein Storno der Zahlung nimmt das zurück (#1236). Bisher blieben
  die bezahlten Anteile, wie sie waren, und die Steuer konnte beim falschen Satz stehen. Gebucht wird die Umverteilung als
  Änderung nach § 17 Abs. 1 UStG im Monat der Korrektur, auch für eine Zahlung von vor der Wahl des Kontenrahmens, wie die
  Rückgabe einer Freigabe. Einschränkung: Hat eine
  Korrektur einer Abschlagsrechnung Geld als Guthaben freigegeben oder die bezahlten Anteile umverteilt, verlegt die
  Schlussrechnung unter Soll-Versteuerung die Steuer von Zahlungen nach dem Tag der Arbeit nicht mehr auf diesen Tag;
  sie bleibt am Tag der Zahlung gebucht, wie bei Zahlungen von vor #327. Eine Rechnungskorrektur
  nimmt nicht mehr zurück, als neben einem gewährten Skonto noch steht. Nach einer Korrektur rechnet das Skonto mit dem, was die Rechnung noch fordert, zum gedruckten Satz und bis zum gedruckten Tag.

- Jede Zahlung eines Kunden in seiner Kundenakte (#1165). Unter „Offene Posten“ steht die Karte „Zahlungen“: jede
  Zahlung, die neueste oben, mit Betrag, wohin das Geld ging und Stand (Guthaben, Erledigt, Storniert), und
  „Stornieren“ mit derselben Rückfrage wie in den offenen Posten. Bisher stand eine Zahlung, die ganz Guthaben war und
  danach zurückgezahlt wurde, an keiner Stelle mehr, und ein Erfassungsfehler ließ sich nicht stornieren. Das Storno
  einer zurückgezahlten Zahlung bucht die Rückzahlung mit zurück, und die Rückfrage sagt das jetzt. Die Kundenakte
  neben der Kundenliste zeigt beide Karten jetzt auch; „Offene Posten“ fehlte dort seit #327 (#1240). Damit das
  Bündelbudget des Büros hält, lädt die Kundenliste die beiden Karten und das Formular eines neuen Auftrags erst, wenn
  sie gebraucht werden; ihr erstes Bündel sinkt von 449,9 auf 387,5 kB.
- Unterschied nach einem geänderten Vertragsende (#1239). Ändert sich das Ende eines Wartungsvertrags, nachdem die
  Rechnungskorrektur über den Rest einer Dauerrechnung festgeschrieben ist, nennt die Rechnung, was die Korrektur
  zurücknahm und was nach dem neuen Ende zurückzunehmen wäre. Der Unterschied wird anteilig nach Tagen zwischen dem
  alten und dem neuen Ende gerechnet, je Position mit ihrem Steuersatz, sodass ein vor dem Festschreiben geänderter
  Betrag bleibt. Bei einem früheren Ende legt „Rechnungskorrektur über den Unterschied“ eine weitere Korrektur an, an der Rechnung, die die Tage berechnet: an einer Rechnung über den Unterschied für deren Tage und nach ihren eigenen Beträgen (frühere Korrekturen an ihr über etwas anderes nennt der Hinweis, rechnet sie aber nicht ein, wie bei #1040), für Tage davor danach an der Dauerrechnung (#1244). Bei
  einem späteren oder einer zurückgenommenen Kündigung „Rechnung über den Unterschied“ eine Rechnung, die die Tage
  wieder berechnet und die Dauerrechnung in `rebilled_invoice_id` nennt (Migration 0183); so hat es Moritz
  entschieden, statt die Korrektur zu stornieren. Ihren Zeitraum legt OpenGewerk fest, die Datenbank lehnt eine Änderung ab (OG022), denn aus ihm liest es das gültige Ende; als Vertragsende zählt auch das Ende der ersten Laufzeit eines Vertrags ohne Verlängerung. Eine Rechnung über einen einzigen Tag zählt mit diesem Tag als Ende (#1245), sie beginnt nie vor dem Zeitraum der Dauerrechnung (#1247) und wird erst storniert, wenn keine später festgeschriebene Rechnung über den Unterschied derselben Dauerrechnung mehr steht und keine als Entwurf wartet (#1248), und ein Storno einer solchen Rechnung zur selben Zeit wartet auf den neuen Entwurf oder dieser auf das Storno (#1246). Bisher korrigierte das Büro den Unterschied von Hand. Einschränkung:
  Die Rechnung über den Unterschied nimmt ihren Steuersatz nach ihrem eigenen Zeitraum, nicht nach dem Tag der Wartung
  der Dauerrechnung; ändert sich der Satz dazwischen, weist sie den neuen aus.
- Rechnungskorrektur über den Rest einer Dauerrechnung nach einer Kündigung (#1040). Geht der Zeitraum einer
  festgeschriebenen Dauerrechnung über das Ende ihres gekündigten Wartungsvertrags hinaus, nennt der Dialog der Kündigung
  sie, und an der Rechnung steht, was anteilig nach Tagen berechnet bleibt. „Rechnungskorrektur über den Rest“ legt den
  Entwurf mit dem Rest als Minus je Position an, mit dem Steuersatz der Rechnung; den Betrag kann das Büro vor dem
  Festschreiben ändern; frühere Rechnungskorrekturen der Rechnung nennt der Hinweis, rechnet sie aber nicht ein. Solange
  ein Entwurf wartet, öffnet der Hinweis ihn. Bisher blieb eine schon verschickte Jahresrechnung nach einer Kündigung
  einfach stehen.
- Zahlungsbedingungen je Kunde und Skonto (#329). Ein Kunde kann ein eigenes Zahlungsziel und ein Skonto haben,
  zwischen der Einstellung des Betriebs und dem eigenen eines Belegs; ein Beleg kann ein eigenes Skonto haben oder mit
  0 und 0 keins. Die Rechnung nennt das Skonto mit dem letzten Tag, dem Betrag und dem, was dann zu zahlen ist, auch in
  der E-Rechnung (`#SKONTO#TAGE=…#PROZENT=…#` in BT-20); Angebot, Kostenvoranschlag und Auftragsbestätigung nennen
  Satz und Tage. Eine Zahlung, die bis zum letzten Tag eingeht (am Wochenende oder Feiertag der nächste Werktag) und
  die Rechnung mit dem Skonto ausgleicht, nimmt es im Dialog „Zahlung erfassen“ und an der Karte „Zahlungseingänge“ der Rechnung mit „… abziehen“ mit. Ein festgeschriebener Beleg zeigt im Kopf das Zahlungsziel und Skonto, mit denen er hinausging, nicht die heutigen des Kunden. Gebucht wird es
  als Minderung der Erlöse je Steuersatz samt Umsatzsteuer, in einer Buchung mit der Zuordnung der Zahlung zur
  Rechnung (der Eingang auf der Bank ist eine eigene), und ein Storno nimmt es zurück. Eine Rechnung von vor der Wahl des Kontenrahmens bekommt die Minderung unter Soll-Versteuerung ebenso, denn ihre Steuer war schon fällig; unter Ist-Versteuerung bucht ihr Skonto nichts. Ob die Umsatzsteuer dabei fällig
  war, richtet sich nach der Buchung der Rechnung, nicht nach der heutigen Einstellung zur Ist-Versteuerung (seit #1230 hält die Buchung die Versteuerung selbst fest; nur bei
  einer Buchung von davor, die es nicht erkennen lässt, entscheidet weiter die Einstellung); das gilt
  seitdem auch für die Zuordnung ohne Skonto (#1228). Zahlung und Skonto müssen die Rechnung genau ausgleichen; hat sich der offene Betrag seit dem Öffnen der Karte geändert, wird die Zahlung abgelehnt, statt den Unterschied als Guthaben zu buchen. Ein Skonto wird je Rechnung einmal gewährt und danach nicht mehr angeboten, auch wenn eine Zahlung daneben
  storniert wird. Abschlagsrechnungen bieten kein Skonto an, bis geklärt ist, wie die Schlussrechnung es abzieht.
  Migration 0179, Fassung 17 von `DocumentContent`. Warum: Ein Zahlungsziel gab es nur für den Betrieb und den
  einzelnen Beleg, und ein Skonto ließ sich weder anbieten noch beim Zahlungseingang abziehen; die Rechnung blieb dann
  mit dem Skontobetrag offen.

- Unter „Einstellungen, Datenschutz“ steht ein Hinweis, wenn Löschungen von früher nicht vollständig sind, und wer den
  Betrieb führt, schwärzt die Reste mit „Reste schwärzen“ in eigenem Namen (#1171). Warum: Migration 0170 holte das
  Leeren der Mails nur für Löschungen nach, deren Löschende den Betrieb noch führten, weil das Protokoll nennt, wer
  schwärzt. Bei den anderen standen die Mails zu Aufgaben und Fristen weiter mit Namen im Postausgang. Gefunden werden
  sie wie in 0170 (Funktion `erasure_mails`, Migration 0177), nur bei Fristen anders: Eine Frist bleibt nach dem Löschen
  als „Gelöscht“ stehen und kann wieder erinnern, ohne Namen. Von ihren Mails zählen deshalb nur die, die bis eine
  Stunde nach der Löschung geschrieben wurden; das schließt einen Mail-Lauf ein, der sich mit der Löschung kreuzte. Eine
  Erinnerung, deren Betreff die Frist schon als „Gelöscht“ nennt, zählt nicht.
- Offene Posten im Büro unter „Buchhaltung“ (#327): jede festgeschriebene Rechnung, bis sie bezahlt oder storniert ist,
  mit Fälligkeit, überfälligen Tagen und dem, was offen ist, dazu die Guthaben von Kunden. Eine Zahlung verteilt sich
  auf die offenen Rechnungen ihres Kunden, die am längsten fällige zuerst, und was darüber hinausgeht, wird Guthaben,
  das sich mit einer späteren Rechnung verrechnen oder zurückzahlen lässt. Die Kundenakte zeigt dieselben Posten für den
  Kunden, mit „Verrechnen“, „Zurückzahlen“ und „Zahlung erfassen“; storniert wird eine Zahlung unter „Offene Posten“
  oder an der Rechnung. Damit weiß OpenGewerk, was bezahlt ist, und Mahnwesen, Skonto und EÜR bauen darauf auf. Ein Kunde, der nach
  einer Löschanfrage gesperrt ist, steht dort wie in jeder Liste nicht und bekommt kein neues Guthaben; erfasst wird
  bei ihm höchstens, was seine Rechnungen noch fordern.
- Zahlungen und Rückzahlungen buchen ins Journal, sobald der Betrieb seinen Kontenrahmen gewählt hat: der Betrag
  zwischen Bank und Forderungen, und bei Ist-Versteuerung und bei Abschlagsrechnungen dazu die Umsatzsteuer, die mit
  der Zahlung fällig wird, anteilig je Steuersatz. Eine Verrechnung bucht nur diese Steuer. So steht die
  Umsatzsteuer in dem Monat, in dem sie entsteht. Ist die Rechnung von vor der Wahl des Kontenrahmens und hat
  deshalb keine eigene Buchung, buchen Zahlung und Verrechnung in diesen beiden Fällen Erlös und Umsatzsteuer aus den
  Forderungen, denn sonst stünde der Erlös nirgends.
- Die Frist „Rechnung überfällig“ (#327): Am Tag nach dem Zahlungsziel entsteht eine Aufgabe, der Zahlung nachzugehen.
  Die Frist entfällt, sobald die Rechnung bezahlt, storniert oder von einer Schlussrechnung abgezogen ist. Die Aufgabe
  hängt an keinem Kunden, Auftrag oder Objekt und kommt deshalb nicht auf die Geräte der Monteure dort, nur auf das
  Gerät dessen, der sie erledigt, und auf die Geräte im Büro. Wer sie erledigt, ist von Haus aus der Inhaber und lässt
  sich unter „Einstellungen, Fristen“ ändern.
- Einschränkung: Entfällt eine Frist, bleibt ihre Aufgabe offen, bis jemand sie erledigt; das gilt für jede Frist mit
  Aufgabe, auch für „Angebot nachfassen“ (#1166).
- Einschränkung: Eine Zahlung, die ganz Guthaben war und ganz zurückgezahlt ist, steht weder an einer Rechnung noch bei
  einem Guthaben und lässt sich deshalb in der Oberfläche nicht stornieren; dafür braucht es eine Liste aller Zahlungen
  (#1165).

### Geändert

- Die Buchung eines Belegs hält fest, ob er unter Ist- oder Soll-Versteuerung gebucht wurde (#1230, Migration 0180).
  Zahlungen und Skonto auf die Rechnung buchen ihre Umsatzsteuer danach. Warum: Aus den Zeilen der Buchung ließ sich
  das nicht in jedem Fall ablesen, etwa bei einer Schlussrechnung, deren Abzüge die eigene Steuer aufheben. Dann
  entschied die heutige Einstellung, und wurde sie nach dem Buchen rückwirkend geändert, landeten Zahlung und Skonto
  auf dem falschen Steuerkonto. Buchungen von vor 0180 lesen weiter wie bisher.
- Die Datenbank läuft auf PostgreSQL 19, die Sicherung und die Testdatenbanken mit (#1197). Eine Installation zieht
  ihren Cluster beim nächsten `sh docker/start.sh` selbst um, bevor die Datenbank startet: mit `pg_upgrade`, und der
  Cluster von 18 bleibt unverändert als Weg zurück liegen. Ohne diesen Schritt startet 19 gar nicht: Das Abbild findet
  nur den Cluster von 18 und bricht ab, und mit ihm die Instanz. Scheitert der Umzug, läuft eine Datenbank, die vorher
  lief, wieder auf 18. Bis der alte Cluster von Hand entfernt ist, liegt die Datenbank zweimal auf der Platte; fehlt
  dafür der Platz, zieht der Start nichts um und sagt es. Wie der alte Cluster entfernt wird, steht in
  `docs/betrieb.md`. Lief der Cluster von 18 nach dem Umzug noch einmal, etwa auf dem Weg zurück, startet die Instanz
  nicht auf dem älteren Cluster von 19, sondern der Start hält an und sagt, was zu tun ist.
- „Stornieren und neu anlegen“ steht an jeder festgeschriebenen Dauerrechnung eines Wartungsvertrags oben neben
  „Stornieren“, nicht mehr nur, wenn sich ihr Steuersatz geändert hat (#1130). Warum: Eine Dauerrechnung, die aus
  einem anderen Grund storniert werden musste, ließ sich sonst nur von Hand neu anlegen, ohne Vertrag und mit dem Satz
  vom Ende des Zeitraums statt vom Tag der Wartung. Der Hinweis zum geänderten Satz bleibt und nennt beide Sätze.
- Protokolle nehmen beim Speichern nur noch an, was ein Formular selbst schreibt (#1191). Eine Unterschrift hält
  Namen, Pfad und Zeitpunkt, ein Block seinen Eintrag und seine Werte, der Stromkreis eines Blocks die Felder aus dem
  Stromkreisplan. Alles darüber hinaus wird abgelehnt, im Abgleich ebenso wie bei den Feldern eines Berichts. Werte,
  die tiefer als acht Ebenen verschachtelt sind, liest OpenGewerk nicht mehr als Formular. Warum: Die Anwendung schreibt
  solche Eigenschaften nie, und sehr tief verschachtelte Werte hatten jede Abfrage gestört, die PostgreSQL die Werte als
  JSON lesen lässt. Ein schon gespeichertes Protokoll mit so tiefen Werten erscheint wie eines ohne Werte.
- Das Abbild enthält keine Werkzeuge der Tests mehr: vitest, vite, happy-dom, ws und terser fehlen jetzt (#1202).
  Warum: better-auth nennt vitest als optionale Peer-Abhängigkeit für seine Testhilfen, die die Anwendung nicht lädt.
  pnpm löste sie mit dem vitest der Entwicklung auf, und `pnpm deploy --prod` nahm alles mit, was daran hängt. Ein
  Override erreicht keine Peer-Abhängigkeit, deshalb liest `.pnpmfile.cjs` das Manifest von better-auth ohne diesen
  Eintrag. Das Dockerfile kopiert die Datei mit, weil die Sperrdatei ihre Prüfsumme trägt.
- Die Werkzeuge der Entwicklung nutzen minimatch 11.0.10 statt 11.0.4 und glob 15.0.0 statt 14.0.3 (Overrides in
  `pnpm-workspace.yaml`), die Tests ws 8.23.1 statt 8.21.3 (#1200). Warum: Die alten Fassungen hatten Advisories, und
  der Kommentar über den Overrides verspricht Fassungen ohne. glob bringt minimatch 11.0.5 in einem eigenen Bündel
  mit; ein Patch stellt es auf seine ungebündelten Dateien um, damit auch der Bau mit workbox minimatch 11.0.10 nutzt.
  Die Muster kommen aus der Konfiguration des Repositorys, und minimatch, glob und ws stecken nicht im Abbild.
- In der Sperrdatei stehen cross-spawn 7.1.2 statt 7.0.6 und terser 5.51.4 statt 5.51.2 (#1198). Warum: Die alten
  Fassungen hatten Advisories, cross-spawn eine Befehlsinjektion unter Windows, über die eslint auf Rechnern der
  Entwicklung `npm` startet, terser Quelltext in Sourcemaps. Beide stecken nicht im Abbild.
- Der Dienst für Aktualisierungen läuft auf der Docker CLI 29.10.1 statt 29.10.0 (#1196). Warum: Es ist die neueste
  Fassung, und der Dienst ist der einzige Teil des Stapels mit Rechten auf dem Host.
- Der Renderer für die PDFs läuft auf browserless/chromium 2.65.0 statt 2.64.4, im Betrieb, in der Prüfung der
  E-Rechnung und in `docs/entwicklung.md` (#1194). Warum: Die neue Fassung bringt Node 26.14.0, und die CI prüft die
  PDFs mit demselben Renderer, mit dem eine Instanz sie erzeugt.
- Eine falsch erfasste Zahlung wird storniert, an der Rechnung oder bei einem Guthaben unter „Offene Posten“; entfernen
  lässt sie sich nicht mehr (#327). Das Storno bucht alles zurück, und die Buchungen bleiben im Journal stehen, wie
  es die GoBD verlangen.
- Mehr als offen ist, lässt sich an einer Rechnung jetzt erfassen (#327). Der Rest wird Guthaben des Kunden; bisher
  lehnte OpenGewerk den Eingang ab.
- Bei Soll-Versteuerung bucht die Schlussrechnung die Umsatzsteuer einer Abschlagszahlung, die erst nach dem Ende
  der Arbeit eingegangen ist, mit der Arbeit und storniert die Buchung der Zahlung (#327). Die Steuer der ganzen
  Leistung entsteht an deren Ende und gehört in diese Voranmeldung, nicht in die des Zahlungseingangs. Wird die
  Schlussrechnung storniert, ist die Steuer der Zahlung wieder fällig; eine neue Schlussrechnung bucht sie wieder mit
  der Arbeit, und ein späteres Storno der Zahlung nimmt sie mit zurück.
- Zahlung, Verrechnung und Rückzahlung schickt das Formular mit einem Schlüssel (#327). Geht eine Antwort verloren und
  dieselbe Anfrage kommt noch einmal, bucht der Server sie nicht ein zweites Mal.
- Ein Kunde, dem der Betrieb aus einem Guthaben noch Geld schuldet, wird nicht gelöscht (#327). Solange das Guthaben
  weder verrechnet noch zurückgezahlt ist, läuft mit ihm noch etwas; der Tag einer Zahlung und einer Rückzahlung zählt
  als Kontakt. Beim Löschen geht eine Zahlung mit dem Kunden, wenn sie nichts gebucht hat; eine gebuchte bleibt mit
  ihren Buchungen und zeigt auf den geleerten Kunden.
- Die Karte an einer Abschlagsrechnung, die eine Schlussrechnung abzieht, nennt diese Schlussrechnung statt eines
  offenen Betrags und bietet weder Erfassen noch Stornieren an (#327). Den Rest fordert die Schlussrechnung.
- Die Zahlungen, die seit der Wahl des Kontenrahmens an Rechnungen erfasst wurden, bucht der Server beim ersten
  Start nach dem Update einmal nach (#327). Zahlungen aus der Zeit davor bleiben außerhalb des Journals, wie die
  Belege aus dieser Zeit. Eine Zahlung, die an einer Abschlagsrechnung erst erfasst wurde, nachdem eine festgeschriebene
  Schlussrechnung diese schon abgezogen hatte, geht mit dem Update zuerst an die Abschlagsrechnung, soweit dort weniger
  erfasst ist, als die Schlussrechnung als eingegangen abgezogen hat, dann an die Schlussrechnung bis zu dem, was diese
  fordert; der Rest wird Guthaben des Kunden. Warum: Ganz an der Abschlagsrechnung hätte die Zahlung Steuer oder Erlös
  ein zweites Mal gebucht, ganz an der Schlussrechnung hätte sie mehr sein können, als diese fordert.
- Einschränkung: Ein Kunde, der schon vor dem Update nach einer Löschanfrage gesperrt wurde, kann aus einer solchen
  Zahlung ein Guthaben bekommen, das keine Liste zeigt und ihn vor dem Löschen hält (#1169).
- Einschränkung: Eine Rechnung, auf die etwas gezahlt ist, wird weiter erst storniert, wenn ihre Zahlungen storniert
  sind. Nur eine Schlussrechnung nimmt eine Zahlung, die auch eine von ihr abgezogene Abschlagsrechnung bezahlt hat,
  beim Storno mit, wenn das Büro das bestätigt: Diese Zahlung lässt sich erst nach der Schlussrechnung stornieren, und
  ohne das Mitnehmen ginge keine der beiden mehr zurück. Deshalb geht das Guthaben einer solchen Zahlung mit keiner
  anderen Schlussrechnung als der, die sie bindet, und bei zwei bindenden mit keiner; mit jeder anderen Rechnung und
  als Rückzahlung geht es weiter. Eine bezahlte Rechnung lässt sich in dieser Fassung auch mit einer Rechnungskorrektur (#330) mindern, statt
  sie zu stornieren; was das an der Umsatzsteuer ändert (§ 17 UStG), steht dort.
- Das Review der Organisation steht auf `5d6e762` von OpenGewerk/.github (OpenGewerk/.github#66, OpenGewerk/.github#70, OpenGewerk/.github#71, OpenGewerk/.github#58, OpenGewerk/.github#61, OpenGewerk/.github#65). Seine Befunde stehen jetzt als Threads an den Zeilen des Pull Requests, und der nächste Lauf schließt sie selbst, sobald sie behoben sind. Es misst den Pull Request an seiner Beschreibung und den Issues, die er schließt (nicht an Issues, die jemand von außerhalb der Organisation geschrieben hat oder die in einem fremden Repository liegen; die nennt der Bericht nur), lässt vorher semgrep und gitleaks über die geänderten Dateien laufen und arbeitet nach der Methodik von Strix: Beweis vor Befund, ein Abschluss für jeden Kandidaten, Severity erst danach. Das Ergebnis ist die Prüfung `PR-Security-Review`; ohne API-Guthaben endet sie neutral statt rot. Der Aufruf gibt dafür `checks: write`, `issues: read` und `contents: write` frei; schreiben darf nur der Job, der veröffentlicht, um die Threads früherer Läufe zu schließen. Warum: Seit dem 17.11.2026 startete die Shell des Reviews nicht mehr, weil `ubuntu-latest` auf Ubuntu 26.04 wechselte, und jedes Review lief nur lesend; Befunde ließen sich bisher nur im Bericht verfolgen.

### Behoben

- Nach einer Rechnungskorrektur an einer bezahlten Abschlagsrechnung bleibt keine Umsatzsteuer mehr auf dem Konto der nicht fälligen Steuer stehen (#1255). Die Korrektur nahm ihre Steuer dort weg, die Zahlung hatte sie aber schon fällig gestellt, und zurück kam sie erst mit dem Geld. Ging das Guthaben erst nach der Schlussrechnung zurück oder wurde dann verrechnet, bewegte das unter Sollversteuerung keine Steuer mehr, und der Rest blieb für immer auf beiden Konten stehen. Jetzt schiebt die Rückzahlung oder Verrechnung die Steuer auch nach der Schlussrechnung zurück.
- Lehnt der Server das Festschreiben einer Schlussrechnung ab, weil Eingang oder Skonto eines Abschlags nicht bestätigt sind, nennt die Meldung jetzt beides (#1257).
- Rechnungskorrekturen nehmen die Steuer zurück, die noch übrig ist (#1250). Jede Korrektur rundete ihre Steuer je Satz
  für sich, und nahmen zwei zusammen alles zurück, wollte die zweite oft einen Cent mehr Steuer zurücknehmen, als noch
  offen war; das Festschreiben lehnte sie ab. Jetzt rechnet eine Korrektur beim Festschreiben je Satz gegen das, was die
  Rechnung nach ihren Korrekturen und dem gewährten Skonto noch fordert: Übrig bleibt die Steuer auf das verbleibende
  Netto, gerundet wie jede Rechnung, und wer den Rest ganz zurücknimmt, nimmt auch die ganze Steuer zurück; Steuer
  hinzu nimmt eine Korrektur nie. Die Steuer einer Korrektur kann dadurch um wenige Cent, nie um mehr als 50 Cent, vom Netto mal Satz abweichen,
  was die Regeln der E-Rechnung zulassen. Ein Entwurf rechnet ohne das Skonto, das eine Zahlung ist und das sieht, wer
  Zahlungen sehen darf (#1251). Einschränkung: Der Bildschirm eines Entwurfs rechnet die Steuer nach seinen Positionen, sein PDF gegen die Rechnung ohne das Skonto; beide können sich um einige Cent unterscheiden und beim Festschreiben noch ändern.
- Ein eigenes Konto unter „Einstellungen, Kontenrahmen“ bestätigt die Seite jetzt mit „Konto 4987 ist angelegt.“, auch
  wenn das Neulesen danach scheitert (#1147). Bisher leerte sie nur das Formular, und weil die Liste noch den Stand von
  vorher zeigte, war nicht zu sehen, ob das Konto angelegt war oder noch einmal angelegt werden musste.

- Die Belegroute prüft das Skonto, wie das Paar gespeichert würde (#1232): Wer nur eine Hälfte auf leer setzt, während die andere bleibt,
  bekommt jetzt den Satz „Zum Skonto gehören der Satz in Prozent und die Frist in Tagen.“ Warum: Bisher lehnte erst
  die Datenbank ab, mit einem allgemeinen Fehler. Abgleich und Kundenroute prüften schon so.
- Die Rücknahmen der Migrationen 0048, 0060, 0106, 0108 und 0160 halten an, solange ein Beleg in der Fassung seines
  Inhalts festgeschrieben ist, die mit der Migration kam, oder in einer neueren (#1229). Warum: Ein festgeschriebener
  Beleg ändert sich nicht, und die Fassung davor kann ihn nicht lesen. In den offenen Posten fehlte er dann still,
  Druck und E-Rechnung brachen ab. Welche Belege anhalten, zeigt eine Abfrage in der Rücknahme. Jede der fünf steht
  jetzt in einem einzigen Block und ändert deshalb nichts, wenn sie anhält, auch unter psql Anweisung für Anweisung;
  bei 0160 lief der Rest bisher weiter, wenn ihre Prüfung der Dauerrechnungen anschlug.
- Die Auskunft nennt in der Historie der Zeilen keinen Schlüssel mehr, der auf einen anderen Kunden, einen Lead, einen
  Kontakt oder eine ihrer Zeilen zeigt (#1218, #1223). Kam etwa ein Objekt von einem anderen Kunden zu ihm, stand dessen
  Kennung beim Anlegen und beim Umzug darin. Jetzt steht dort nur, dass ein Wert gesetzt war. Das gilt auch für die
  Anlagen, die ein Wartungsvertrag führt, und für den Datensatz, dem eine Frist folgt. Beschäftigte bleiben mit Namen
  darin.

- Die Auskunft nach Art. 15 DSGVO konnte je nach Plan der Datenbank mit einem Fehler abbrechen (#1220). Welche Spalten
  sie lesen darf, fragte sie über den Namen einer Tabelle, und PostgreSQL konnte das schon für Tabellen des Katalogs
  fragen, bevor es auf das eigene Schema eingrenzte; einen Namen wie `public.pg_proc` gibt es nicht. Jetzt fragt sie über
  die Tabelle selbst.
- Das Guthaben eines Kunden, der nach einer Löschanfrage gesperrt ist, steht wieder unter „Offene Posten“, mit
  „Kunde gesperrt“, und lässt sich zurückzahlen; Verrechnen lehnt der Server ab (#1169). Eine falsch erfasste Zahlung, etwa eine doppelt erfasste, lässt sich stornieren wie jede andere; was sie auf seine Rechnungen gezahlt hat, ist danach wieder offen, außerhalb der Liste. Die Nummern seiner Rechnungen nennt die Liste nicht. Warum:
  Ein gesperrter Kunde fehlte mit allem in jeder Liste, auch mit einem Guthaben aus einer doppelten Zahlung von vor den
  offenen Posten. Das Büro konnte es weder sehen noch zurückzahlen, und es hielt den Kunden auf Dauer vor dem Löschen
  fest. Der Betrieb schuldet ihm das Geld, und das darf er trotz der Sperre auszahlen (Art. 18 Abs. 2 DSGVO).
- Entfällt eine Frist, weil ihre Quelle sie nicht mehr verlangt, ist auch die Aufgabe erledigt, die ihre Erinnerung für
  ihren Tag angelegt hat (#1166). Kommt die Frist für denselben Tag zurück, ist die Aufgabe wieder offen. Eine Aufgabe, die sie
  mit einer noch offenen Frist am selben Objekt für denselben Tag teilt, bleibt offen. Warum: Bisher blieb „Zahlung nachgehen“ nach dem
  Zahlungseingang offen, ebenso „Angebot nachfassen“ nach der Auftragsbestätigung, und wer sie sah, ging einer
  erledigten Sache nach. Ein Update schließt die Aufgaben von Fristen, die schon vorher entfallen sind (Migration 0176).
- Fristenlauf und Löschen verklemmen sich nicht mehr (#1174). Der Lauf sperrt jetzt den Kunden und den Ort einer Frist,
  bevor er sie vermerkt, und bei einer Frist, die automatisch löscht, den Datensatz, den sie löscht. Warum: Das Löschen
  sperrt zuerst den Kunden und nimmt erst danach die Schreibsperren des Betriebs. Der Lauf nahm sie in umgekehrter
  Reihenfolge, beim Vermerk der Frist, bei der Aufgabe oder Mail an den Kunden und beim automatischen Löschen. Trafen
  beide aufeinander, brach PostgreSQL eine Seite ab. Daten gingen dabei nicht verloren.
- Auch der Abgleich der Fristen mit ihren Quellen verklemmt sich nicht mehr mit einem Löschen (#1208). Er plant jetzt
  zuerst, was er schreibt, und sperrt vor dem ersten Schreiben die Kunden und Objekte dieser Fristen und der Fristen,
  die er nach ihrer erledigten Aufgabe schließt, dazu die Fristen, die sich eine Aufgabe mit einer entfallenden teilen.
  Unter diesen Sperren plant er noch einmal, damit er nach dem Warten nichts zurückschreibt, was ein Löschen geleert hat.
  Kommt dabei etwas anderes heraus, beginnt er in einer neuen Transaktion von vorn, statt unter den Sperren weitere zu
  nehmen.
  Warum: Mit dem ersten Schreiben nahm er die Schreibsperren des Betriebs, und jede weitere Frist prüfte ihren Kunden
  danach, in umgekehrter Reihenfolge zum Löschen. Eine Frist, die jemand erledigt, während der Lauf sie entfallen
  lässt, bleibt jetzt erledigt; bisher setzte er sie trotzdem auf „entfallen“.
- Fristenlauf und Personen, die eine Frist oder Aufgabe ändern, verklemmen sich nicht mehr (#1208, #1210). Der Lauf
  sperrt vor seinem ersten Schreiben auch die Fristen, die er schreibt oder nach ihrer erledigten Aufgabe schließt, und
  die Aufgaben, die er schließt oder wieder öffnet. Eine Übertragung vom Gerät sperrt die Aufgaben, die sie ändert, vor
  ihrer ersten Operation und davor die Kunden und Objekte, auf die sie sich bezieht, und das Löschen eines Kunden oder Objekts die Aufgaben, die es leert, vor seinem ersten
  Schreiben. Eine Frist, deren Aufgabe erst nach diesen Sperren erledigt wird, schließt der nächste Lauf, ebenso die Aufgabe einer beantworteten Löschanfrage, die erst danach wieder geöffnet wird. Warum: Wer
  eine Frist im Büro erledigte oder eine Aufgabe änderte, sperrte die Zeile zuerst und die Schreibsperren danach, der
  Lauf in umgekehrter Reihenfolge.
- Der Chip „Offen“ der Belegliste zeigt nichts mehr aus dem Zwischenspeicher, wenn das Recht, Zahlungen zu sehen,
  während der Sitzung entzogen wurde (#1168). Warum: Bisher blieb er stehen und zeigte weiter, auf welchen Rechnungen
  noch etwas offen ist.
- Die Webtests der Felder eines Berichts auf der Baustelle scheitern nicht mehr gelegentlich (#1184). Sie warten jetzt,
  bis der Entwurf geschrieben ist, bevor sie ihn lesen, und bis der Text gesichert ist, bevor sie unterschreiben lassen.
  Warum: Sie lasen den Entwurf gleich nach dem Verlassen des Feldes und fanden manchmal noch nichts, ohne dass am
  Bildschirm etwas falsch war.
- Das Abholen fälliger Mails und der Vermerk, wie ihr Versand ausging, verklemmen sich nicht mehr mit dem Löschen eines
  Kunden oder Objekts (#1172). Das Abholen nimmt jetzt zuerst die Schreibsperren des Betriebs, wie jede protokollierte Änderung, und erst
  dann ihre Zeilen; ebenso der Vermerk, dass eine Mail hinaus ist oder gescheitert. Ist keine Mail fällig, nimmt das Abholen keine Sperre und wartet auf keine andere Änderung. Hat es auf die Sperren gewartet, rechnet es den Anspruch auf eine Mail vom Ende dieser Wartezeit an; vorher konnte er beim Schreiben schon abgelaufen sein, und ein zweiter Lauf holte dieselbe Mail gleich wieder ab. Warum: Holte der Mail-Lauf gerade eine Mail ab, die das Löschen leeren wollte, brach PostgreSQL eine
  der beiden Seiten mit einer Verklemmung ab.
- Push-Nachrichten verklemmen sich nicht mehr mit dem Entfernen eines Geräts (#1176). Abholen, Aufgeben und die
  Vermerke des Push-Laufs nehmen zuerst die Schreibsperren des Betriebs, ebenso das Entfernen eines Geräts, das seine
  wartenden Nachrichten mitnimmt, ob über den Lauf, das Abmelden oder das Weitergeben eines Browsers, und das Schreiben
  einer Nachricht. Die geht nur noch an Geräte, die es dann noch gibt; bisher scheiterte sie am Schlüssel, wenn eines
  dazwischen entfernt wurde. Entfernen und erneutes Anmelden eines Browsers sperren vor den Schreibsperren nur die Zeilen des Geräts, wie es das Löschen einer Person tut. Ist keine Nachricht fällig oder zu spät, nehmen Abholen und Aufgeben keine Sperre, und den Anspruch auf eine Nachricht rechnet das Abholen wie bei Mails vom Ende der Wartezeit an. Den nächsten Versuch nach einem Fehler rechnet der Lauf ab der Antwort des Push-Dienstes, nicht mehr ab seinem Beginn, und die Lebensdauer beim Dienst ab dem Moment, in dem die Nachricht hinausgeht; ist sie bis dahin abgelaufen, geht sie nicht mehr hinaus. Eine Probenachricht holt nur ab, was noch kein Lauf beansprucht hat, eine neue Nachricht öffnet die Anwendung dort, wo das Gerät beim Schreiben angemeldet ist, und das Abmelden eines Geräts, das es nicht gibt, wartet auf keine Sperre. Eine abgeholte Nachricht geht nur noch hinaus, solange sie noch wartet: Wurde ihr Gerät entfernt oder der Browser an jemand anderen weitergegeben, während der Lauf an einer anderen Nachricht arbeitete, lässt er sie aus. Der Fehlervermerk eines Versuchs, den ein späterer überholt hat, ändert nichts mehr, und ein Datum in `Retry-After` zählt auf die Millisekunde ab der Antwort des Dienstes. Warum:
  Der Push-Lauf sperrte zuerst seine Nachrichten und wollte danach die Schreibsperren. Ein Entfernen, das die
  Schreibsperren schon hielt, etwa beim Löschen einer Person, wollte danach über den Schlüssel dieselben Nachrichten,
  und PostgreSQL brach eine der beiden Seiten ab. Abmelden, Weitergeben und Schreiben nehmen die Sperren jetzt ebenfalls
  zuerst, sonst stießen sie umgekehrt mit dem Lauf zusammen.
- Ein Fehler beim Versand gilt nur noch für den Versuch, zu dem er gehört. Ein Lauf darf eine Mail wieder abholen,
  wenn die zehn Minuten vorbei sind, für die ein anderer sie beansprucht hat; meldete der erste seinen Fehler erst
  danach, gab er die Mail auf oder verschob sie, obwohl der neue Versuch sie gerade verschicken wollte. Ein solcher Fehler zählt im Lauf nicht mehr mit und landet nicht im Log, auch nicht mit der Adresse eines Kunden, die ein Löschen inzwischen geleert hat. Ein überholter Versuch macht auch keinen neuen Link für eine Einladung: Er verschickt nichts, und der Link der Mail, die hinaus ist, bleibt gültig. Der Link entsteht dafür unter den Schreibsperren des Betriebs, die auch das Abholen nimmt, sodass kein späterer Versuch zwischen Prüfung und Schreiben kommt; davor sperrt er die Einladung, wie es Zurückziehen, erneutes Einladen und Einlösen tun. Nimmt der Mailserver eine Mail an und scheitert danach nur das Ende der Transaktion, vermerkt der Lauf sie als versendet, statt sie noch einmal zu schicken; scheitert der Vermerk selbst, versucht er ihn ein zweites Mal und macht keinen Fehler des Versands daraus. Scheitert die Datenbank, während der Lauf die Mail zum Versand hält und bevor er den Mailserver fragt, zählt das nicht als gescheiterter Versand, auch nicht beim letzten Versuch: Der Anspruch läuft ab, und ein späterer Lauf schickt die Mail. Ob eine Einladung noch offen ist, prüft der Link erst nach dem Warten auf die Sperren. Ebenso vermerkt ein Versuch nur sich selbst als versendet: Hat ein späterer die Mail übernommen, weil der Anspruch abgelaufen war, schickt dieser sie noch einmal, bei einer Einladung mit seinem eigenen, gültigen Link. Warum: Eine
  Mail ging dann nicht hinaus, weil ein überholter Versuch gescheitert war.
- Die Tests, die den Fristenlauf anstoßen, scheitern nachts nicht mehr (#1182). Sie lassen ihn jetzt am späten Vormittag
  ihres Tages laufen statt zur Uhrzeit des Laufs, und die Tests der Löschanfrage nehmen ihren Tag zu Beginn jedes Tests.
  Warum: Der Fristenlauf erinnert erst ab sechs Uhr morgens in Berlin. Zwischen Mitternacht und sechs Uhr legte er
  keine Aufgabe an, und sieben Tests der Löschanfrage wurden rot, obwohl am Code nichts falsch war.
- Zwei Testdateien scheitern nicht mehr gelegentlich (#1178, #1179). Der Test, der einen Serviceeinsatz samt neuem
  Kunden und Termin anlegt, darf zwanzig Sekunden statt fünf brauchen; brach er ab, ging sein Termin erst im nächsten
  Test hinaus, und der sah einen Termin, wo keiner hingehörte. Die beiden Tests der Grenze für Dateien eines Imports
  warten, bis die zurückgehaltene Datei wirklich gelesen wird, statt gleichzeitig eine zweite zu schicken, die ihr den
  Platz wegnehmen konnte. Warum: Beide wurden ohne eine Änderung am Code rot; Bildschirm und Grenze arbeiten richtig.

### Sicherheit

- Die Löschung eines Kunden oder Objekts leert auch Mails über das, was ihm gehörte, als sie geschrieben wurden, und
  seitdem zu einem anderen gegangen ist (#1215, GHSA-82h8-4fj7-889r): ein Objekt oder Auftrag bei einem anderen Kunden,
  eine Aufgabe, ein Auftrag oder eine Anlage an einem anderen Objekt, auch über zwei Schritte. Bisher suchte sie nur
  über die Bezüge von heute, und solche Mails nannten den Gelöschten weiter. Jetzt hält die Tabelle `mail_subjects`
  beim Einreihen einer Mail fest, welche Kunden und Objekte sie betrifft, mit Kennungen und ohne Namen, und die
  Löschung liest nur noch dort. Eine Mail über das, was erst später zu ihm kam, bleibt stehen (#1217), egal wie nah
  die Zeitpunkte von Mail und Umzug beieinander liegen. Das Schwärzen erreicht die Tabelle nicht: Eine spätere Löschung
  findet die Mail auch dann, wenn eine frühere die Historie im Änderungsprotokoll geschwärzt hat (ADR 0013, Nachtrag
  vom 07.12.2026). Neu geht eine Mail über einen Auftrag auch mit der Löschung seines Objekts. Ob eine Mail vor der
  Löschung geschrieben wurde, entscheidet ihr Platz im Änderungsprotokoll, nicht ihr Zeitstempel: Eine Mail aus der
  Zeit, in der die Löschung lief, blieb sonst stehen. „Reste schwärzen“ holt das für frühere Löschungen nach. Für Mails von vor diesem Update rechnet Migration 0178 die Bezüge einmal aus dem
  Änderungsprotokoll nach, in der Reihenfolge seiner Einträge, auch für Zeilen, die seitdem gelöscht wurden. Den
  Kunden, den Migration 0171 bei wartenden Mails nachgetragen hat, nimmt sie nicht als Empfänger. Einschränkung: Wo eine Löschung den Wert vor einem Umzug
  schon geschwärzt hat, fehlt der Bezug, solange keine spätere Änderung ihn nennt. Die
  Auskunft an einen Kunden nennt die Mails, die ihn betrafen, mit den Objekten, die sie damals nannten, als Kennungen.
- Die Löschung eines Kunden oder Objekts leert jetzt auch den Fehlertext einer Mail, die vorher fehlgeschlagen war
  (#1214, GHSA-5fh3-qwjq-hmm2). Das ist die Antwort des Mailservers, und bei einer abgelehnten Adresse nennt sie diese.
  Bisher blieb sie im Postausgang stehen. Für frühere Löschungen holt „Reste schwärzen“ unter „Einstellungen,
  Datenschutz“ das nach; dafür findet es bei einem Kunden auch seine eigenen Mails, über ihn, seine Belege und Aufträge.
- Legt ein Gerät über den Abgleich einen Datensatz unter einer Kennung an, die schon vergeben ist, verrät die Antwort
  auf dieses Anlegen das nicht mehr (GHSA-w67h-gjjv-8499, GHSA-g352-hcgf-h75m). Bisher hieß es `already_there`, wenn
  der Datensatz im Betrieb außerhalb der Sicht der Person lag, und bei einer Kennung aus einem anderen Betrieb
  scheiterte die ganze Übertragung am Primärschlüssel. Jetzt läuft in beiden Fällen dasselbe Anlegen unter einer
  frischen Kennung mit allen Prüfungen, wird wieder zurückgenommen, und seine Antwort geht an das Gerät, samt Version
  oder Konflikt. Geschrieben wird nichts, auch nicht von einer Änderung, die in derselben Übertragung folgt. Ein
  zweites Anlegen derselben Kennung in derselben Übertragung wird beantwortet wie bei einer freien, meist mit
  `already_there`. Ganz verbergen lässt sich eine vergebene Kennung damit nicht, und das ist so entschieden: Jeder
  weitere Schritt mit ihr kann sie zeigen. Eine Änderung oder ein Datensatz darunter bekommt `record_missing` statt
  `applied`, auch in derselben Übertragung; ein Anlegen derselben Kennung in einer späteren Übertragung bekommt
  `applied` statt `already_there`; dasselbe Anlegen unter derselben Vorgangskennung kommt ohne Version zurück; beim
  nächsten Abholen fehlt der Datensatz, und die Liste der Konflikte kann andere Werte zeigen; und was das Anlegen an anderen Datensätzen bewirkt hätte (ein Beleg, der mit
  der Unterschrift `signed` wird), bleibt aus, sodass eine Operation daran danach anders beantwortet werden kann. Nur
  die Antwort auf das Anlegen selbst sagt nichts mehr. Sendet die Person ihr eigenes Anlegen noch einmal, heißt die
  Antwort weiter `already_there`, solange sie den Datensatz sieht.
- Eine neue Fassung einer Datei, die ein Gerät über den Abgleich anlegt, nennt fremde Bytes nur noch aus einer Fassung,
  die das Gerät selbst hält (GHSA-ghj8-7hg6-r32m). Bisher reichte jede Fassung im Betrieb, die die Person lesen darf:
  Wer den Hash einer Datei an einem fremden Auftrag kannte, konnte sie an einen eigenen Anhang hängen und danach
  abrufen, und an der Antwort ablesen, ob es sie gibt. Jetzt bekommt eine solche Datei dieselbe Antwort wie eine, die
  nie hochgeladen wurde, für die Vorschau genauso. Was die Person selbst hochgeladen hat, bleibt nennbar, und ein
  Auftrag zählt dabei wie bei den Bezügen noch 30 Tage, nachdem das Gerät ihn verloren hat. An den Routen, über die das
  Büro Dateien anhängt, ändert sich nichts.
- Ein Gerät hängt, was es anlegt oder ändert, nur noch an Datensätze, die der Abgleich der Person gibt
  (GHSA-2g8f-93q4-fqj4): Eine Notiz, eine Zeit, eine Aufgabe oder ein Protokoll an einem Auftrag, einem Kunden oder
  einer Anlage außer Sicht bekommt dieselbe Antwort wie an einem, den es nicht gibt, und wird nicht geschrieben;
  ebenso eine Anfrage auf frühen Beginn und ein unterschriebenes Protokoll mit einem Gerät oder Foto außer Sicht. Was
  dieselbe Übertragung oder die Person selbst angelegt hat, gilt dabei als sichtbar, ebenso Kunde, Objekt und Anlage
  jedes Auftrags, den sie sieht: Was der Bildschirm eines Einsatzes aus der Bereitschaft für ihn schreibt, kommt an.
  Ein Auftrag bleibt für diese Prüfung noch 30 Tage sichtbar, nachdem das Gerät ihn verloren hat (weil das Büro die
  Person abgezogen hat oder 30 Tage nach dem Abschluss, je nachdem, was früher kam; abholen kann das Gerät ihn nicht),
  und mit ihm, was der Abgleich mit ihm gab: Anlagen und Geräte am Objekt, Fotos und Dateien. Was das Gerät ohne Netz
  erfasst hat, als die Person noch zugeordnet war, eine Zeit, eine Notiz, ein Protokoll oder eine Anfrage, kommt an;
  eine Unterschrift oder Zeile unter einem Beleg folgt weiter der Sicht auf den Beleg. Die Korrektur oder Rücknahme
  einer eigenen Zeit darf den Auftrag des korrigierten Eintrags auch nach dieser Frist nennen, solange es ihn gibt.
  Ein eingeschränkter Kunde bleibt außer Sicht, auch sein Objekt neben dem Auftrag eines anderen Kunden, und was ein
  fehlendes Leserecht verwehrt, öffnet sich weder neben einem Auftrag noch im Fenster. Ausgenommen sind ein Artikel
  aus dem ganzen Katalog, den ein Gerät nur aus Platzgründen nicht hält, das Zeigen eines Zugangswerts, das ankommen
  muss, auch wenn der Auftrag inzwischen abgeschlossen ist, und beim Anlegen der Kunde eines Auftrags für alle, die
  Aufträge anlegen dürfen, wie an der Route, sowie Kunde und Objekt eines Entwurfs. Ein Einsatz aus der Bereitschaft
  nennt einen Kunden in Sicht, wie ihn sein Bildschirm anbietet. Warum: Der Server fragte nur, ob es den Datensatz im
  Betrieb gibt. Ein Monteur konnte so an einen fremden Auftrag schreiben und an der Antwort ablesen, ob es eine
  Kennung gibt.
- Das Löschen nach dem Löschkonzept leert jetzt auch die Konflikte aus dem Abgleich zu den Datensätzen, die es leert
  (GHSA-6c73-4mm5-wv3m). Das gilt für Kunden, Objekte und die Daten von Beschäftigten, für offene wie entschiedene
  Konflikte. Sie bleiben ohne Felder und Werte stehen, so wie ein Gerät einen Konflikt über einen Datensatz bekommt, den
  es nicht sieht. Ein Konflikt, der danach oder während des Löschens zu einem dieser Datensätze entsteht, bleibt ebenso
  ohne Werte, und Konflikte aus früheren Löschungen leert das Update. Verklemmt sich das Löschen eines Kunden oder Objekts
  dabei mit einer gleichzeitigen Übertragung, bricht PostgreSQL eine der beiden ab: das Löschen sagt dann in einem Satz,
  dass es noch einmal versucht werden muss, wie schon bei den Daten von Beschäftigten, eine Übertragung schickt das Gerät
  erneut, und ihr Konflikt kommt ohne Werte an. Warum: Ein Konflikt hält, was ein Gerät schreiben
  wollte, was es gesehen hatte und was der Server hatte, etwa Name und Anschrift eines Kunden. Das Löschen ließ diese
  Werte stehen, und die Liste der Konflikte gab sie weiter heraus.
- Der Abgleich gibt ein Protokoll so heraus, wie die Drucke es zeigen (GHSA-cf5m-c47g-5jrv): eine Abnahme ohne Anlage nur
  an einen Zugang mit „Aufträge ansehen“, ein Protokoll, das den Kunden als Betreiber oder Auftraggeber nennt oder von
  dieser Seite unterschrieben ist, nur an einen mit „Kunden ansehen“. Ein Gerät, dem eines der beiden Rechte genommen
  wird, wirft die Protokolle weg und holt sie neu, ebenso, wenn ein Protokoll in seinem Bereich erst später den Kunden
  nennt oder ihn nicht mehr nennt. Wer den Betreiber ohne „Kunden ansehen“ selbst einträgt, behält das Protokoll, bis
  jemand anders es ändert oder er selbst mit dem Recht oder auf anderem Weg als dem Abgleich.
  Was ein Konflikt über ein Protokoll vom Gerät hält, misst der Server beim Ablegen des Konflikts an
  derselben Regel, und die Liste der Konflikte geht nach dieser Messung; ein Konflikt von vorher gilt als einer, der den
  Kunden und einen Auftrag nennt. Die mitgelieferten Rollen betrifft das nicht. Warum: Der Abgleich verlangte nur „Anlagen ansehen“, und
  eine eigene Rolle bekam so Namen, Anschriften und Aufträge auf ihr Gerät, die er ihr sonst nicht gab.
- Eine Änderung oder Löschung, die ein Gerät an einen Datensatz schickt, den der Abgleich der Person vorenthält,
  beantwortet der Server jetzt wie eine an einen Datensatz, den es nicht gibt (GHSA-qg23-8ww6-j93h): Sie wird nicht
  angewendet, ihr Konflikt hält keinen Wert des Servers, und die Antwort ist dieselbe, gleich was das Gerät für den Inhalt
  hielt. Unter einem Beleg außer Sicht legt er auch keine Zeile und keine Unterschrift an (GHSA-284x-98pp-pwh3). Was die Person sieht,
  gilt so, wie es beim Eingang der Übertragung stand; was ein Datensatz enthält, so, wie es beim Schreiben steht. Die Liste der Konflikte zeigt den
  Stand des Servers so, wie der Datensatz heute ist und die Person ihn sieht,
  nicht mehr so, wie er beim Konflikt war. Warum: Der Server prüfte beim Schreiben nur das Recht zu schreiben. Ein Gerät
  konnte so einen Datensatz ändern, den es nicht lesen durfte, und an der Antwort ablesen, ob ein geratener Wert stimmte,
  und ein Konflikt zeigte die Werte, die der Datensatz beim Konflikt hatte, sobald er wieder in Sicht war.
- Drucke rund um Anlagen nennen Objekt, Kunde und Auftrag nur noch mit den Rechten dazu (GHSA-3j7w-89qg-mfxh). Die
  Prüfberichte nach DGUV Vorschrift 3 und eines Objekts verlangen zusätzlich „Objekte ansehen“ und nennen den Kunden nur
  mit „Kunden ansehen“. Das PDF eines Protokolls, Stringplan und Komponentenliste, die Mappe einer Übergabe, das
  Stromkreisverzeichnis und das QR-Etikett nennen Objekt und Kunde nur mit den Rechten dazu, und eine Abnahme ohne Anlage
  druckt nur, wer Aufträge sehen darf. Den Betreiber oder Auftraggeber, den ein Protokoll aus dem Kunden übernimmt, samt seiner
  Unterschrift, ersetzt ohne „Kunden ansehen“ ein Hinweis. Die mitgelieferten Rollen betrifft das nicht. Warum: Diese Drucke verlangten nur
  „Anlagen ansehen“, und eine eigene Rolle las über sie Anschriften, Kunden und Aufträge, die sie sonst nirgends sah.
- Ändert sich etwas, worauf der Mail-Lauf die Prüfung einer wartenden Mail stützt, fragt er vor dem Versand neu
  (GHSA-p46h-gvvf-m75x). Bei einer Erinnerung sind das Widerspruch, Bestätigung des Hinweises, Adresse, Vertrag und
  Frist, bei jeder Mail der Kunde von Auftrag, Dokument oder Termin, bei einer Rechnung als PDF die Übergangsregel für
  E-Rechnungen. Eine Mail, die gerade hinausgeht, hält ihre Zeile; die Änderung wartet, bis sie draußen ist. Warum: Der
  Lauf fragte, bevor er die Dateien einer Mail machte, und hielt sie danach nur fest, solange sie wartete. Kam eine
  solche Änderung dazwischen, ging die Mail trotzdem hinaus, etwa eine Erinnerung nach einem Widerspruch oder an die alte
  Adresse, oder die Datei eines Auftrags, der inzwischen einem anderen Kunden gehört, an den ersten.
- Wird ein Kunde auf einen Antrag auf Löschung eingeschränkt oder gelöscht, gibt die Datenbank die Mails auf, die noch
  für ihn warten (GHSA-f2jx-4jhv-f898). Eine, die in diesem Moment hinausgeht, hält ihre Zeile, die Änderung wartet, bis
  sie hinaus ist, und danach steht sie als versendet da. Mails an Mitarbeiter, etwa zu einer fälligen Aufgabe, bleiben.
  Eine Mail, die noch aus einer älteren Fassung wartet und deshalb keinen Kunden nennt, bekommt beim Update den Kunden,
  um den es in ihr geht (über Dokument, Auftrag, Termin oder den Anlass einer Erinnerung).
  Warum: Der Mail-Lauf prüfte Einschränkung und Löschen, bevor er die Dateien einer Mail machte. Kam eines davon
  zwischen dieser Prüfung und dem Versand, ging die Mail trotzdem an den Kunden.
- Förderunterlagen, Unterlagen für den Netzbetreiber, Aufforderung zur Abnahme und Mängelbericht drucken nur noch, was
  der Zugang selbst lesen darf (GHSA-xcrg-3hmf-jfwm). Die Förderunterlagen verlangen neben „Förderprogramme ansehen“
  jetzt „Anlagen ansehen“, „Kunden ansehen“ und „Objekte ansehen“, weil sie Anlage, Protokolle, Betreiber und Objekt
  drucken. Fotos liegen nur mit „Dateien ansehen“ bei, Rechnungen nur mit „Belege ansehen“; fehlt eins der beiden
  Rechte, sagt das Deckblatt an dieser Stelle, welches. Anmeldung, Fertigmeldung und die Ausfüllhilfe für das
  Marktstammdatenregister verlangen zusätzlich „Kunden ansehen“ und „Objekte ansehen“, die Aufforderung zur Abnahme
  „Kunden ansehen“, und das Objekt nennt sie nur mit „Objekte ansehen“. Der Mängelbericht druckt Kunde und Objekt nur mit
  den Rechten dazu, die Fotos der Mängel nur mit „Dateien ansehen“ und Anlage, Abnahme und Gewährleistung nur mit
  „Anlagen ansehen“. Die mitgelieferten Rollen betrifft das nicht, sie haben diese Rechte immer zusammen. Warum: Mit einer
  eigenen Rolle ließen sich über diese Papiere Kunden, Objekte, Anlagen, Fotos und Rechnungen lesen, die dieser Zugang
  sonst nirgends sah.
- Nennt ein Push-Dienst in `Retry-After` eine Wartezeit, die über jedes Datum hinausreicht, gibt der Push-Lauf die
  Nachricht auf, statt abzubrechen (GHSA-v35c-q5rf-w293). Warum: Der nächste Versuch wurde zum ungültigen Datum, der
  Vermerk scheiterte, und die übrigen Nachrichten des Betriebs gingen in diesem Lauf nicht hinaus. Ein Mitglied mit
  eigenem Push-Endpunkt konnte so die Nachrichten der anderen aufhalten.
- Die Aufgabe zu einer Löschanfrage hängt an keinem Kunden mehr und kommt nicht mehr auf die Geräte derer, die für den
  Kunden arbeiten (GHSA-pp52-55hm-2pv7). Ihre Frist hängt wie die einer Auskunftsanfrage an niemandem, und Aufgaben,
  die schon angelegt sind, verlieren ihren Kunden mit dem Update (Migration 0169); ein Gerät, das eine hielt, lässt sie
  beim nächsten Abgleich los. Mit der Antwort auf die Anfrage ist ihre Aufgabe erledigt; bisher nahm das Löschen oder
  Sperren des Kunden sie mit. Ob für einen Kunden eine Löschanfrage läuft, zeigen Kundenakte, Übersicht „Datenschutz“
  und Liste der Fristen nur noch dem, der Kunden ändern und damit Anfragen erfassen darf; Kunden, die nach dem
  Löschkonzept fällig sind, sieht, löscht und stellt auf automatisch ebenso nur er, und nur er
  beantwortet eine Anfrage mit dem Sperren des Kunden. Warum: Ein Monteur mit einem Auftrag beim Kunden sah in seiner App, dass der
  Kunde um die Löschung seiner Daten gebeten hat, und jeder, der Kunden lesen darf, sah es in der Kundenakte.
- Wird ein Kunde oder ein Objekt gelöscht, bleibt im Postausgang keine Mail mehr stehen, die ihn nennt
  (GHSA-vjv2-xvpr-pp34). Die Mail zu einer fälligen Aufgabe nennt den Kunden, sein Objekt oder seinen Auftrag, hängt aber
  nur an der Aufgabe; die Mail zu einer Frist an einem Objekt nennt das Objekt. Beide blieben bisher stehen. Jetzt leert
  das Löschen sie und gibt eine Mail auf, die noch auf ihren Versand wartet. Das gilt auch für die Mail zur Aufgabe einer
  Löschanfrage, die geschrieben wurde, als die Aufgabe noch am Kunden hing. Schreibt der Mail-Lauf gerade, während
  gelöscht wird, liest er die Aufgabe oder Frist danach noch einmal und schreibt nichts, wenn das Löschen sie geleert hat.
  Für Löschungen von vorher holt das Update das nach (Migration 0170): Es leert die Mails zu dem, was die Löschung
  geleert hat, und schwärzt deren Werte im Änderungsprotokoll, im Namen der Person, die gelöscht hat. Warum: Name und Aufgabe eines gelöschten Kunden standen weiter in einer Mail, die der Betrieb nicht mehr
  braucht.
- Einschränkung: Führt die Person, die gelöscht hat, den Betrieb nicht mehr, holt das Update ihre Löschung nicht nach,
  denn schwärzen darf nur, wer führt (#1171).
- Eine Mail an einen Kunden entsteht nicht mehr, wenn er eingeschränkt oder nach dem Löschkonzept gelöscht wird, während sie
  geschrieben wird, und eine, die niemand von Hand schickt, auch nicht, wenn er gelöscht wird. Eine schon abgeholte Mail
  geht nicht mehr hinaus, wenn ein Löschen nach dem Löschkonzept sie vor ihrem Versand geleert hat, und der Vermerk
  „Kunde gelöscht“ bleibt stehen (GHSA-rwx6-q8x4-7q47). Belege, Bestätigungen zu Terminen und Serviceaufträgen, die Anweisungen eines Serviceauftrags und
  ein unterschriebener Bericht prüfen nach dem Schreiben noch einmal, ob der Kunde inzwischen gelöscht oder eingeschränkt ist;
  ist er es, wird die Mail verworfen. Das Schreiben wartet auf ein Löschen, das gerade läuft. Ein Löschen nach dem
  Löschkonzept, das danach beginnt, leert die Mail mit. Was eine Person von Hand schickt, geht an einen gelöschten Kunden
  weiter, an einen nach dem Löschkonzept gelöschten aber nicht mehr. Wird so eine Mail abgewiesen, nennt die Antwort jetzt den Grund, gelöscht oder eingeschränkt, statt nur zu melden, dass sie sich nicht anlegen ließ. Der Mail-Lauf verschickt eine Mail nur, solange sie noch wartet, und hält ihre Zeile, bis sie hinaus ist;
  ein Löschen nach dem Löschkonzept, das sie gerade leeren will, wartet so lange, und mit ihm jede andere Änderung des Betriebs. Braucht der
  Mailserver dafür länger als die zwei Minuten, die eine Anweisung warten darf, bricht das Löschen ab und lässt sich
  wiederholen. Den Vermerk eines Löschens überschreibt er danach nicht mehr. Weil das Halten der Zeile zwischen der
  letzten Frage nach dem Übergang nach § 27 Abs. 38 UStG und dem Mailserver liegt, schaut diese Frage jetzt 27 statt
  20 Minuten voraus: In den letzten 27 Minuten des Übergangs geht eine Rechnung, die als PDF ohne E-Rechnung gehen
  sollte, nicht mehr hinaus. Warum: Eine Mail, die während des Löschens entstand oder schon abgeholt war, ging mit
  Namen und Adresse hinaus, und der Vermerk überschrieb „Kunde gelöscht“.
- Einschränkung: Laufen zwei Prozesse den Mail- oder den Push-Lauf zugleich, was eine Instanz von sich aus nicht tut,
  kann ein Vermerk am Ende falsch stehen. Eine Mail, die der erste zugestellt hat, steht als gescheitert da, wenn der
  zweite sie nach Ablauf des Anspruchs übernommen hat und endgültig scheitert.
- Einschränkung: Bricht die Verbindung zur Datenbank genau ab, während eine Mail an einen Kunden hinausgeht, ist ihre
  Zeile nicht mehr gehalten. Ein Löschen dieses Kunden im selben Moment kann dann vor dem Ende des Versands durchgehen.
- Einschränkung: Das automatische Löschen aus dem Fristenlauf schreibt zuerst die Frist und sperrt erst dann den Kunden.
  Schreibt in diesem Moment eine Mail an ihn, können sich beide verklemmen; PostgreSQL bricht eine Seite ab, ohne dass
  etwas abfließt (#1174).

## [0.10.0] - 2026-11-30

Mit der zehnten Fassung beginnt Phase 3 mit der Buchhaltung. Ein Betrieb wählt unter „Einstellungen, Kontenrahmen“
SKR03 oder SKR04, und von da an bucht jede Rechnung beim Festschreiben selbst ins neue Journal: Forderung an Erlös und
Umsatzsteuer je Satz, bei Soll- wie bei Ist-Versteuerung, eine Stornorechnung als Storno der Buchung. Das Journal
führt doppelt, eine Buchung ist ab dem Speichern unveränderlich und wird nur durch ein Storno korrigiert, und einen
vergangenen Monat schreibt der Inhaber fest. Vorerst sieht und bebucht es nur er. Belege, die vor der Wahl des
Kontenrahmens festgeschrieben wurden, bucht OpenGewerk nicht nach. EÜR, Umsatzsteuer-Voranmeldung und BWA, die aus
dem Journal rechnen, folgen in den nächsten Fassungen.

Daneben nimmt eine Dauerrechnung den Steuersatz vom Tag der Wartung, wenn der Wartungsvertrag das so festlegt, und
die Angabe zur Ist-Versteuerung auf einer Rechnung richtet sich nach dem Tag der Leistung. Ein festgeschriebener
Beleg zeigt die Summen, die er beim Festschreiben festgehalten hat, und lehnt der Server etwas ab, steht dort ein
deutscher Satz statt „Internal Server Error“. Aus Phase 2 fehlen weiter der Messgeräte-Import (#309) und DATANORM 5
mit der Zuschlagsstaffel aus den Z-Sätzen (#455, #798).

Der Abschnitt „Sicherheit“ schließt fünf Lücken. Viele große Übertragungen zugleich konnten die Sperrtabelle der
Datenbank füllen, langsam gesendete Uploads hielten Speicher und Plätze der Instanz fest, und nach einem Wechsel des
Kontos auf demselben Gerät konnten eine späte Antwort oder die Dateien eines Imports beim neuen Konto landen. Welche
Fassungen betroffen waren, steht in den Advisories.

Vor dem Update: Die Migrationen 0159 bis 0166 laufen beim Start. Eine Instanz ab 0.9.0 spielt diese Fassung auf
Linux über „Aktualisierung“ im Bereich der Instanz ein, mit einer Sicherung vorher; der Weg von Hand aus
`docs/betrieb.md` bleibt daneben. Wer seinen Proxy nach `docker/proxy/apache.conf` oder `docker/proxy/nginx.conf`
eingerichtet hat, übernimmt den neuen Block für die Dateien eines Imports von Hand, sonst lehnt der Proxy jeden
Katalog über 2 MB ab.

### Hinzugefügt

- `bodyReads.read` im Fundament nimmt einen Halter für Routen ohne Anmeldung, also Konto und Mandant aus einer Menge, die
  die Route vorher geprüft hat. Das Fundament legt diese Schlüssel in einen eigenen Namensraum, damit kein Halter je ein
  angemeldetes Konto oder ein Mandant ist. Ein Halter hält höchstens 10 MB, die Halter eines Mandanten 20 MB und alle
  zusammen 40 MB, so viel wie vorher alle Absender ohne Anmeldung zusammen; eine Route liest für einen Halter höchstens
  10 MB, damit einer, der alles hält, was er darf, keinen anderen aussperrt. Wer nach einem Abbruch wartet, steht in der
  Reihenfolge der Abbrüche in der Liste, und eine Lesung sieht nur bis zum ersten nach, der noch wartet. Warum: Ohne Halter zählten alle Absender einer solchen
  Route als ein Konto, zusammen mit jedem anderen, der nicht angemeldet ist, und ein abgeschnittener Absender ließ sie
  alle warten. Die Haustechnik braucht das für die Fotos zu Meldungen von außen.
- Ausgangsbelege verbuchen sich von selbst ins Journal (#322). Rechnung, Schlussrechnung, Sammelrechnung,
  Abschlagsrechnung, Teilrechnung und Dauerrechnung buchen beim Festschreiben, in derselben Transaktion: Forderungen an
  Erlös und Umsatzsteuer je Satz, aus dem eingefrorenen Stand des Belegs. Bei Soll-Versteuerung steht die Buchung am Tag
  der Leistung und die Steuer auf „Umsatzsteuer“, bei Ist-Versteuerung am Datum der Rechnung und auf „Umsatzsteuer nicht
  fällig“. Eine Abschlagsrechnung bucht ihre Steuer immer auf „nicht fällig“, denn sie entsteht erst mit der Zahlung. Die
  Schlussrechnung bucht, was die Leistung zu den Abschlägen hinzufügt, und bei Soll-Versteuerung wird mit ihr die Steuer
  der Abschläge fällig, die noch nicht bezahlt ist. Von einem Abschlag ohne Buchung, festgeschrieben vor der Wahl des
  Kontenrahmens, zieht sie nur ab, was auf ihn eingegangen ist, und bucht den Rest als Teil der Leistung mit, ohne Steuer
  umzubuchen, die nie auf dem Konto stand. Kleinunternehmer und § 13b buchen ohne Steuer auf ihre
  eigenen Erlöskonten, der Nullsteuersatz für PV auf Erlöse 0 %. Eine Stornorechnung storniert die Buchung der Rechnung,
  mit ihrem eigenen Datum als Belegdatum. Der Buchungstext nennt Belegart und Nummer, nicht den Kunden: Eine Buchung wird
  nie geändert oder gelöscht, und ein Name darin bliebe nach der Löschung des Kunden stehen; wessen Beleg es ist, sagt der
  Beleg, auf den sie verweist, und die Auskunft an den Kunden enthält seine Buchungen mit ihren Zeilen. Liegt der
  Tag in einem festgeschriebenen Monat, steht die Buchung am ersten Tag des nächsten offenen. Scheitert die Buchung, wird
  der Beleg nicht festgeschrieben, und jeder Beleg bucht höchstens einmal. Ein Betrieb ohne gewählten Kontenrahmen
  schreibt fest wie bisher. Warum: Die EÜR, die Voranmeldung und die BWA der Phase 3 rechnen aus dem Journal, und ohne
  die Ausgangsbelege fehlte darin der größte Teil der Erlöse.
- Das Journal der Buchhaltung unter „Buchhaltung, Journal“ (#321): doppelte Buchführung auf den Konten des Kontenrahmens,
  je Monat mit den Zeilen jeder Buchung im Soll und im Haben. Eine Buchung wird mit ihren Zeilen geschrieben und in
  derselben Transaktion versiegelt; dabei prüft die Datenbank, dass Soll und Haben gleich sind, und danach ändert und
  löscht sie keine Rolle mehr, auch nicht der Eigentümer der Tabellen, ebenso wenig ein `TRUNCATE`. Eine Korrektur ist
  ein Storno, das die Zeilen der Buchung umkehrt und auf sie verweist; die Datenbank lässt je Buchung eines zu und kein
  Storno eines Stornos. Die Nummer einer Buchung zählt je Jahr ab 1 ohne Lücke. Der Inhaber schreibt einen Monat von
  Hand fest, sobald er vorbei ist; danach nimmt er keine Buchung mehr an und öffnet sich nicht wieder, und eine Sperre
  je Betrieb und Jahr hält Buchung und Festschreiben auseinander. Für den Start gibt es Eröffnungsbuchungen auf
  Bestandskonten gegen 9000 Saldenvorträge. Sobald etwas gebucht ist, bleibt der Kontenrahmen, und ein eigenes Konto mit
  Buchungen lässt sich nicht mehr entfernen. Nummer und Kontenrahmen eines eigenen Kontos ändert auch die Datenbank nicht mehr,
  nur seinen Namen. Das Journal sieht und bebucht vorerst nur der Inhaber, mit den neuen
  Rechten „Das Journal ansehen“ und „Buchen und Monate festschreiben“; eine Migration gibt sie dem Inhaber jedes
  bestehenden Betriebs. Die Auskunft nach Art. 15 DSGVO nennt beim Festschreiben eines Monats, wann es geschah. Warum: Die Buchhaltung der Phase 3 bucht in dieses Journal, von den Belegen (#322) bis zu EÜR,
  Voranmeldung und BWA. Jede Buchung ist damit ab dem Speichern unveränderlich, wie es Rz. 85 der GoBD verlangt.
- Der Kontenrahmen eines Betriebs, SKR03 oder SKR04, unter „Einstellungen, Kontenrahmen“ (#320). Mitgeliefert werden nur die Konten,
  die OpenGewerk selbst bebucht, jedes mit seiner Seite im DATEV-Kontenrahmen 2026, und die Nummernbereiche beider Rahmen. Von jedem
  Konto mit Steuerautomatik (AM, AV) stehen Nummer, Steuer und Seite dabei, ohne Bezeichnung, und die Erlösbereiche sind nach dem
  Steuerstatus ihrer Konten geteilt. Damit hat jedes Konto, auch ein eigenes, seine Art, seine Position in der
  Einnahmenüberschussrechnung und der BWA und seine Gruppe in der Umsatzsteuer-Voranmeldung. Die Zeilen eines Jahres ordnet #341 den
  Positionen der EÜR zu; die Kennzahlen der Voranmeldung bringt #342, auch dort, wo eine Gruppe mehrere Kennzahlen umfasst (etwa die
  steuerfreien Umsätze mit und ohne Vorsteuerabzug). Jede Steuergruppe eines Belegs hat in beiden Rahmen ihr Erlöskonto. Die Einfuhrumsatzsteuer zählt in der EÜR zur Vorsteuer. Ihr
  Steuerschlüssel gilt nur für ein Erlöskonto ohne Automatik, das DATEV nicht mit KU (keine Umsatzsteuer) oder V (nur Vorsteuer) kennzeichnet; ein
  Automatikkonto bucht die Steuer selbst. Ein Konto mit Gültigkeit wirkt nur
  in seinem Zeitraum: Die Erlöse als Kleinunternehmer stehen bis 2024 auf 8195 bzw. 4185, seit 2025 auf 8192 bzw. 4184, und außerhalb
  dieses Zeitraums gibt der Kontenrahmen für die Nummer keine Antwort. Die Konten, die OpenGewerk bebucht, stehen mit ihrer Gültigkeit
  seit 2024 in den Daten. Die Automatik einer Nummer, unter der OpenGewerk kein Konto mitliefert, stammt aus der Ausgabe 2026 und gilt
  ab 2026; für einen früheren Tag gibt der Kontenrahmen für eine solche Nummer keine Antwort, weil sie damals eine andere
  Automatik gehabt haben kann (etwa 8196 bzw. 4186, bis 2025 ein Erlöskonto, seit 2026 reserviert). Eigene Konten legt der Inhaber unter einer freien Nummer aus vier
  Ziffern an, mit einer Bezeichnung bis 60 Zeichen ohne Steuerzeichen, und solange es welche gibt, bleibt der Kontenrahmen; das hält
  auch die Datenbank fest, und treffen ein Wechsel und ein neues eigenes Konto gleichzeitig aufeinander, sagt die Antwort auf das
  spätere, was geschehen ist, und die Seite liest den Kontenrahmen neu; zwei gleiche erste Wahlen zugleich gelingen beide. Ein neues eigenes Konto nennt den Kontenrahmen, unter dem es begonnen wurde; hat ihn inzwischen jemand
  gewechselt, etwa in einem anderen Tab, lehnt der Server ab, und die Seite liest den Kontenrahmen neu. Auf der Seite geht eine
  Änderung zur Zeit hinaus, auch wenn jemand sie verlässt und zurückkommt, bevor die Änderung angekommen ist; neu gelesen wird
  dann trotzdem. Ist ein eigenes Konto
  beim Umbenennen oder Entfernen schon weg oder wird es im selben Moment entfernt, etwa aus einem anderen Tab, sagt die Seite das und
  liest neu. Nicht nehmen kann ein eigenes Konto
  eine Nummer, deren Automatik OpenGewerk noch nicht einordnet. Das sind die Konten, bei denen DATEV für einen Erwerb, eine Leistung
  nach § 13b oder ein Skonto keinen Steuersatz nennt (etwa die Sammelkonten für Skonti), die Konten des Dreiecksgeschäfts auf der
  Seite des Erwerbs (etwa 3552 und 3553 bzw. 5552 und 5553), deren Steuer die Voranmeldung nicht bei den Erwerben führt, die Konten
  für ein Umsatzsteuerlager, die Nummern, die DATEV freihält (R), und die 0000, die DATEV als fehlendes Konto liest. Scheitert nach
  einer Änderung das Neulesen der Seite oder wartet es auf das Netz, bleibt sie, wie sie ist, und sagt, dass das Gezeigte veraltet
  sein kann; die gespeicherte Wahl bleibt dann stehen, auch nach dem Verlassen der Seite, und zurück zum Rahmen davor lässt sie sich
  trotzdem wählen. Eine Migration legt
  dafür zwei Tabellen an, bestehende Daten ändern sich nicht. Warum: Die
  Buchhaltung der Phase 3 bucht auf diese Konten, und ihre Auswertungen lesen aus ihnen. Die ganze Kontenliste liefert OpenGewerk nicht mit, weil DATEV sie auch auszugsweise nicht
  nachgedruckt haben will. Die Zuordnung zu EÜR und BWA wartet noch auf ihre fachliche Abnahme (#1146).
- Nach jedem Release prüft ein Job im Workflow „Release“ ein echtes Update von der Fassung davor über den Dienst für
  Aktualisierungen (#1107): Paket der vorigen Fassung holen und prüfen, starten, einen Betreiber anlegen, ein Update auf
  die neue Fassung beauftragen und warten, bis der Lauf durch ist und `/health` mit ihr bereit ist. Warum: Bisher
  prüften die Tests jeden Schritt des Updates nur mit Attrappen, ein echtes Update von einer erschienenen Fassung auf
  die nächste prüfte nichts. Vor einem Release geht das nicht, weil der Dienst nur ein Paket annimmt, das der Workflow
  seines Tags signiert hat. Der erste echte Lauf ist der dieser Fassung, von 0.9.0 auf 0.10.0. Hat die vorige Fassung keinen solchen
  Dienst (vor 0.9.0) oder ist die neue nicht die neueste auf GitHub, sagt der Job das und endet grün.

### Geändert

- Eine Dauerrechnung nimmt den Steuersatz vom Tag der Wartung, für die ihr Zeitraum zahlt, wenn der Wartungsvertrag
  das so festlegt; bei einer laufenden Leistung wie einer Bereitschaft bleibt es das Ende des Zeitraums (#1037).
  Warum: Eine Wartung zu einem Tag ist keine Dauerleistung, ihr Satz ist der vom Tag der Wartung. Ein neuer Vertrag
  steht auf dem Tag der Wartung, einer von vor dieser Fassung behält das Ende des Zeitraums, bis das Büro es am
  Vertrag ändert. Die Rechnung nennt den Tag neben dem Leistungszeitraum, im PDF, in der E-Rechnung und schon im Kopf
  des Entwurfs. Ändert das Büro den Zeitraum eines Entwurfs, geht der Tag mit. Ihr Steuerfall, etwa die
  Kleinunternehmerregelung, richtet sich nach demselben Tag wie der Satz; bisher galt der Beginn des Zeitraums.
  Weichen im Entwurf einer Dauerrechnung Pauschale, Steuerfall oder dieser Tag vom heutigen Stand ab, sagt ein Hinweis
  welche, und „Neue Werte übernehmen“ setzt sie. Was das Büro im Entwurf selbst geändert hat, nennt er nicht. Kennt
  eine neue Fassung für den Tag einer festgeschriebenen Dauerrechnung einen anderen Satz, bleibt die Rechnung, wie sie
  ist, und ein Hinweis bietet „Stornieren und neu anlegen“ an: die Stornorechnung und ein neuer Entwurf für denselben
  Zeitraum mit allem, was das Büro an der Rechnung gesetzt hatte (Kunde, Positionen, Texte, Steuerfall, Zahlungsziel),
  aber mit dem Tag der Leistung nach dem heutigen Vertrag. Was sich sonst geändert hat, nennt danach der Hinweis im
  Entwurf. Einen neuen Entwurf aus einem Konflikt an einer festgeschriebenen Dauerrechnung eines Vertrags bietet der
  Abgleich nicht mehr an, weil er den Zeitraum ein zweites Mal abrechnen würde.
- Der Renderer für die PDFs läuft auf browserless/chromium 2.64.4 statt 2.64.3, im Betrieb wie in der Prüfung der
  E-Rechnung (#1125). Warum: Es ist die neueste Fassung. Sie behebt einen Fehler in den Netzfiltern von BrowserQL, die
  OpenGewerk nicht nutzt, und die CI prüft die PDFs mit demselben Renderer, mit dem eine Instanz sie erzeugt.

### Behoben

- Tempo, Frist und Wartezeit großer Inhalte laufen auf einer Uhr, die nicht springt, in `bodyReads` im Fundament wie
  beim Import aus DATANORM (#1162). Warum: An der Systemuhr hätte ein Sprung nach vorn, etwa nach einem Abgleich per NTP,
  einen Upload im verlangten Tempo abgeschnitten und eine Wartezeit zu früh beendet; ein Sprung zurück hätte das Tempo
  eine Weile nicht geprüft.
- Reißt beim Hochladen einer Datei eines Imports die Verbindung ab, sagt der Bildschirm jetzt, dass die Datei auch zu
  langsam gekommen sein kann und ein neuer Versuch in beiden Fällen erst in ein paar Minuten geht (#1156). Bisher stand dort nur
  „Keine Verbindung“, und hinter einem Proxy, der für die geschlossene Verbindung 502 oder 504 antwortet, „Der Server hat
  die Anfrage abgelehnt (502)“. Warum: Schneidet die Route eine Datei ab, schließt sie die Verbindung, bevor ihr eigener
  Satz den Browser erreicht, und wer gleich noch einmal hochlud, bekam fünf Minuten lang eine Ablehnung, ohne zu wissen,
  warum.
- Die Route für die Dateien eines Imports aus DATANORM sagt einer Datei nur noch die Zeit zu, die sie wirklich hat (#1153):
  knapp fünf Minuten statt zehn. Node beendet jede Anfrage, deren Inhalt fünf Minuten nach ihrem ersten Byte nicht da
  ist, und die zehn Minuten galten deshalb nie; ein großer Katalog brach ab und zählte als „kam nicht vollständig an“, mit
  fünf Minuten Wartezeit danach. Knapp fünf Minuten reichen für einen gezippten Katalog von etwa 100 MB bei 2,7 Mbit/s
  oder für 200 MB bei etwa 5,5 Mbit/s. Warum nicht länger: Die Grenze von Node gilt für jede Route des Servers, und sie
  für einen Import anzuheben, ließe auch jede andere Anfrage, ohne Anmeldung eingeschlossen, doppelt so lange langsam
  senden.
- Die Vorlagen für den Proxy (`docker/proxy/apache.conf`, `docker/proxy/nginx.conf`) lassen eine Datei eines Imports aus
  DATANORM bis 200 MB durch (#1155). Bisher bekam jeder Katalog über 2 MB vom Proxy sofort 413, bevor die Anwendung ihn
  sah, weil nur `/files/` und `/sync` größer sein durften. Wer seinen Proxy nach einer der Vorlagen eingerichtet hat,
  übernimmt den neuen Block für `/suppliers/<Lieferant>/imports/files/<Prüfsumme>` von Hand; `docs/betrieb.md` nennt den
  Pfad jetzt bei den Grenzen. Warum: Der Import nimmt eine Datei bis 200 MB an, und hinter den Vorlagen ging davon nichts
  über 2 MB durch.
- Lehnt der Server etwas ohne eigenen Satz ab, steht auf dem Bildschirm ein deutscher Satz statt „Not Found“,
  „Forbidden“ oder „Internal Server Error“ (#1145), ebenso für einen Pfad ohne Route. Warum: Im Server werfen 147
  Stellen ein 404 ohne Satz, und Nest schickt dann sein englisches Wort, das die Bildschirme unverändert zeigten. Die
  Übersetzung sitzt an einer Stelle im Fundament und wirkt damit für jede Anfrage, auch für das Hochladen einer
  Importdatei, das an `request` vorbeigeht, und für die Haustechnik nach dem Anheben des Submoduls. Wo eine Route einen
  eigenen Satz hat, bleibt er.
- Ein NUL-Zeichen in einem Textfeld ergibt 400 statt 500 (#1143), an jeder Route, auch an denen der Anmeldung, und im
  Abgleich, der die Übertragung dann mit ihrer Operation ablehnt. Warum: PostgreSQL nimmt ein NUL in keinem Text an, weder in einer Textspalte (22021) noch
  in einem Wert aus JSON (22P05). Der Fehler liegt beim Aufrufer, und ein Gerät soll eine Ablehnung bekommen, die es
  zeigen und verwerfen kann, statt eines Serverfehlers, mit dem es dieselbe Übertragung immer wieder schickt. Ein
  Passwort ist ausgenommen: Es kommt nur als Hash in die Datenbank, und ein Konto, das eines mit NUL hat, meldet sich
  weiter damit an.
- Der Test mit dem Katalog von 700.000 Artikeln baut ihn in einem Drittel der Zeit auf (#1135). Warum: In der CI
  überschritt sein Aufbau das Limit von fünf Minuten. Jede der 1,4 Millionen Zeilen der Suchtabelle prüfte und sperrte
  über die Fremdschlüssel einzeln ihren Artikel und, wo sie eine hat, die Nummer ihres Lieferanten, und der
  Trigramm-Index wurde Zeile für Zeile fortgeschrieben. Jetzt läuft auch diese Kopie an den Triggern vorbei, und den Index baut der Test am Ende
  in einem Zug, nach der Definition aus den Migrationen. Auf der Arbeitsstation dauert der Aufbau 31 statt 102
  Sekunden. Was der Test prüft, bleibt gleich.
- Die Leiste des Abgleichs auf der Baustelle zeigt bei wartenden Änderungen auch, was ein Server nach seinem ersten
  Satz sagt, und die Zahl dahinter (#1139). Warum: Sie setzte die Zahl an die Stelle des Rests, und von „Gleichzeitig
  wurde etwas anderes gespeichert. Geändert ist nichts, bitte noch einmal versuchen.“ blieb nur der erste Satz stehen.
  Nur bei „Keine Verbindung.“ steht die Zahl weiter allein, weil der zweite Satz dort dasselbe sagt.
- Ein Lohnjahr, das nach dem Löschkonzept gelöscht ist, nimmt keine Arbeitszeit, Rufbereitschaft oder Abwesenheit und
  keinen Urlaubsanspruch mehr an, auch nicht, wenn ein solcher Eintrag in das Jahr verschoben wird (#1043). Kommt er,
  während das Jahr gelöscht wird, wartet er, bis das Löschen durch ist, und wird dann abgelehnt. Hat eine Übertragung
  vorher schon etwas anderes geschrieben, bricht PostgreSQL eins von beiden ab: Das Löschen löscht dann nichts und sagt
  das, eine Übertragung kommt wieder. Warum: Das Jahr hat genau eine Zeile im Protokoll, und ein Eintrag, der danach
  dazukam, ließ sich nie mehr löschen.
- Eine Akte lässt sich nicht mehr mit einem Zugang verknüpfen, der Arbeitszeit oder Rufbereitschaft in einem Jahr der
  Akte hat, das nach dem Löschkonzept gelöscht ist (#1132). Schreibt der Zugang gerade dann einen Eintrag in dieses
  Jahr, wartet das eine auf das andere, und das zweite wird abgelehnt. Verknüpft das Büro die Akte, während das Jahr
  gelöscht wird, wird die Verknüpfung abgelehnt, oder das Löschen lässt das Jahr liegen und nimmt es beim nächsten Mal
  mit dem neuen Zugang ganz. Warum: Arbeitszeit und Rufbereitschaft eines Zugangs zählen zu der Akte, die ihn nennt, und
  kamen so doch noch in das gelöschte Jahr, das sich danach nicht mehr löschen ließ und die Akte ihren Namen behalten
  ließ.
- Bricht die Datenbank eine Anfrage ab, weil sie sich mit einer anderen getroffen hat, antwortet der Server mit 503 und
  „Gleichzeitig wurde etwas anderes gespeichert. Geändert ist nichts, bitte noch einmal versuchen.“ statt mit einer 500
  ohne Satz (#1132). Ein Gerät behält eine solche Übertragung wie vorher im Postausgang und sendet sie mit der
  nächsten Runde, wenn das Netz wiederkommt, jemand „Erneut versuchen“ drückt oder die nächste
  Änderung wartet; von selbst sendet es sie nicht noch einmal (#1138). Warum: Mit #1132 kann eine Verknüpfung
  im Büro mit einer Übertragung desselben Zugangs so aufeinandertreffen, und eine 500 sagte weder, dass nichts geändert
  ist, noch, dass ein zweiter Versuch reicht.
- Eine Korrektur der Arbeitszeit zählt im Löschkonzept zum Jahr des Eintrags, mit dem ihre Kette beginnt, auch hinter
  dem hundertsten Glied (#1044). Jeder Zeiteintrag hält dieses Jahr jetzt selbst, und die Migration trägt es für
  bestehende Einträge nach, ohne zu ändern, wann sie erfasst wurden. Warum: Die Datenbank suchte den ersten Eintrag nur
  hundert Glieder weit. Eine längere Kette aus einer früheren Fassung zählte dahinter zum Jahr eines anderen Glieds, und
  zwei Jahre konnten sich gegenseitig festhalten, sodass keines gelöscht wurde.
- Ob eine Rechnung die Angabe „Versteuerung nach vereinnahmten Entgelten“ trägt, richtet sich nach der Erklärung
  zur Ist-Versteuerung am Tag der Leistung, wie der Steuersatz, im PDF wie in der E-Rechnung (#1038). Bisher zählte
  das Belegdatum. Warum: Ein Umsatz bleibt so besteuert, wie es für seinen Zeitraum galt. Wechselt ein Betrieb zum
  1. Januar 2029 zur Soll-Versteuerung, fehlte die Angabe bisher auf der Rechnung im Januar über Arbeit aus dem
  Dezember, und nach einem Wechsel zur Ist-Versteuerung stand sie auf einer Rechnung für Arbeit, die noch nach
  vereinbarten Entgelten versteuert wird. Ob eine Rechnung die Angabe braucht, sagt weiter ihr Datum: die Pflicht
  gilt ab 2028.
- Ein Konflikt an einem inzwischen festgeschriebenen Beleg, für den es keinen anderen Weg gibt, zeigt die Felder, die
  das Gerät geschrieben hat, je mit dem Stand im System (#1037). Bisher stand dort nur der Status, an dem der Server
  die Änderung abwies. Warum: Bei einer Stornorechnung und jetzt auch bei einer Dauerrechnung eines Vertrags, die
  keinen neuen Entwurf mehr anbietet, war sonst nicht zu sehen, was verloren geht.
- Am Wartungsvertrag steht eine stornierte Dauerrechnung in der Tabelle „Rechnungen“ als „Storniert“ und nicht mehr
  als „Festgeschrieben“, auf der Karte am Telefon mit „storniert“ hinter der Nummer (#1128). Warum: Nach „Stornieren
  und neu anlegen“ steht derselbe Zeitraum zweimal da, und man sah nicht, welche Rechnung noch gilt.
- Ein ausgestellter oder stornierter Beleg zeigt in Büro und Baustelle die Summen, die er beim Festschreiben
  festgehalten hat, auch ohne Netz (#1035). Warum: Beide Bildschirme rechneten sie aus den Positionen und dem
  Regelpaket der laufenden Fassung neu, während PDF, E-Rechnung und Zahlungen den festgeschriebenen Stand lesen.
  Hätte eine spätere Fassung geändert, was für einen vergangenen Tag gilt, wäre die Anzeige vom verschickten PDF
  abgewichen. Die Datenbank schreibt die Summen jetzt beim Festschreiben aus diesem Stand an den Beleg, Migration 0159
  trägt sie für die schon ausgestellten Belege nach, und der Abgleich bringt sie auf die Geräte; neu gerechnet wird nur,
  was noch nicht festgeschrieben ist. Auch `GET /documents/{id}/totals` antwortet für einen ausgestellten Beleg mit diesen Summen. Hält ein
  Gerät einen ausgestellten Beleg noch aus der Zeit vor dem Update, steht dort bis zum nächsten Abgleich ein Satz dazu
  und keine Summe.

- `docker/start.sh` lehnt in einem Checkout eine eingetragene Fassung ab, zu der ein Dienst kein Abbild hat, und sagt,
  was zu ändern ist (#1115). Warum: Mit `OPENGEWERK_VERSION=0.8.0` in der `.env` fehlte das Abbild des Dienstes
  `updater`, den es erst ab 0.9.0 gibt. Docker Compose brach dann mit einem Satz zur Verbindung zu ghcr.io ab, obwohl
  das Netz in Ordnung war, oder baute den Dienst aus dem Quelltext unter dem Tag der alten Fassung. Jetzt nennt der
  Dienst in `compose.yaml` unter `x-since` die erste Fassung mit seinem Abbild, und der Start sagt vorher, dass die
  Zeile in der `.env` leer sein oder eine Fassung ab 0.9.0 nennen muss; bei einer Variable aus der Umgebung nennt er
  `unset` und was danach gilt, auch eine Fassung aus der `.env`. Der Hinweis eines Pakets mit Digests zu einer
  eingetragenen Fassung sagt jetzt ebenso, ob sie aus der Umgebung oder aus der `.env` kommt.
- In einem Paket mit Digests meldet die Anwendung die Fassung des Pakets, auch wenn in der `.env` noch eine ältere
  steht und ohne `start.sh` gestartet wird (#1118). Warum: Die Abbilder waren fest, die Umgebung der Anwendung las
  ihre Fassung aber weiter aus der `.env`, und Gesundheitsprüfung, Anmeldung und „Aktualisierung“ nannten dann eine
  Fassung, die gar nicht lief. `docker/kit-images.sh` schreibt die Fassung jetzt als Wert dorthin; der Ausdruck bleibt
  als Kommentar dahinter, weil `start.sh` und der Updater jeder Fassung die Fassung eines Pakets dort lesen.
- `docker/test-start.sh` läuft auch, wenn `/bin/sh` eine bash ist, etwa in Git Bash unter Windows (#1116). Warum:
  Der Ersatz für Docker las den Pfad der `compose.yaml` mit `${*#...}`, und wie das auf `$*` wirkt, lässt POSIX offen.
  Auch eine in der Shell exportierte `OPENGEWERK_VERSION` lässt ihn nicht mehr in Fall 1 abbrechen (#1124).
- Die Wiederholungsprüfung gibt in Fassung 3 für die Isolation keinen Mindestwert je Volt, wenn der Kopf des
  Protokolls eine Nennspannung über 500 V nennt (#1120, Paket Elektro 0.17.0). Warum: Bei 690 V im Kopf rechnete Fassung 2 für jeden
  Stromkreis bis 500 V einen Mindestwert je Volt dieser 690 V, bei 1000 Ω je Volt also 0,690 MΩ, und ließ 0,700 MΩ
  als in Ordnung gelten. Über 500 V gilt der Mindestwert aber je Volt der Nennspannung des Stromkreises, und die
  kennt das Stromkreisverzeichnis nicht; einen Stromkreis über 500 V beurteilte das Protokoll schon bisher deshalb
  nicht. SELV und PELV behalten ihre 0,25 MΩ, bei genau 500 V wird weiter je Volt gerechnet, und die Legende im PDF
  sagt „bis 500 V“. Ein schon ausgefülltes Protokoll urteilt weiter nach Fassung 2, damit sich das Urteil eines
  unterschriebenen Protokolls nicht nachträglich ändert.
- Das Kapitel „Update“ im Handbuch, `docs/betrieb.md` und die Seite „Aktualisierung“ sagen für einen Checkout des Quelltexts, dass `start.sh` nur aus dem Quelltext baut, solange `OPENGEWERK_VERSION` in `docker/.env` leer ist, und was zu tun ist, wenn dort eine Fassung steht; eine Fassung vor 0.9.0 passt in einen Checkout ab 0.9.0 nicht mehr. Das Beispiel im Handbuch nennt keinen alten Tag mehr (#1114). `start.sh` sagt in einem Checkout mit eingetragener Fassung nicht mehr, es hole „die signierten Abbilder“, denn geprüft wird die Signatur nur beim Start aus einem Paket. Warum: Wer eine Fassung eingetragen hatte und der alten Anleitung folgte, blieb nach `git pull` unbemerkt auf ihr stehen, und wer das Beispiel abschrieb, landete auf 0.3.1.

### Sicherheit

- Eine Datei eines Imports aus DATANORM hält ihren Platz nicht mehr mit einem Byte je halbe Minute. Die Route las eine
  Datei je Betrieb und hatte zwei Plätze auf der Instanz, gleich wie groß die Datei war, und schnitt sie erst nach 30
  Sekunden Stille ab, gemessen am Socket; ein Absender, der ab und zu ein Byte oder bei `chunked` nur Rahmenzeichen
  schickte, hielt so einen der zwei Plätze fast fünf Minuten, und andere Betriebe konnten keinen Katalog hochladen. Jetzt
  zählt die Instanz angekündigte Bytes wie `bodyReads` im Fundament, höchstens 400 MB zugleich, die Stille wird an den
  Daten der Datei gemessen, und nach den ersten 30 Sekunden gilt das Tempo, mit dem die angekündigte Länge in der Zeit
  ankäme, dazu mindestens 10 kB/s, bis die Datei da ist. Warum: Zwei Konten in zwei Betrieben hielten sonst den Import der
  ganzen Instanz fest.
- Große Inhalte an die Ablage (`/files/`), den Postausgang (`POST /sync`), die Tabellen des Fundaments und das Logo im
  Briefkopf werden nur noch in begrenzter Menge gleichzeitig gelesen. Bisher hielt der Prozess jeden solchen Inhalt ganz
  im Speicher, bevor er ihn prüfte, und die Budgets je Stunde zählten ihn erst danach; wer viele Uploads öffnete und das
  letzte Byte zurückhielt, hielt bis zu fünf Minuten je 25 MB fest. Jetzt zählt ein Inhalt nach der Länge, die er
  ankündigt, gegen 40 MB je Konto, 65 MB je Mandant und 256 MB für die Instanz; darüber antwortet der Server vor dem
  ersten Byte mit 429, und der Abgleich schickt später noch einmal. Ein Inhalt, der 30 Sekunden stockt, länger als vier
  Minuten braucht oder nach den ersten 30 Sekunden langsamer kommt, als es für seine angekündigte Länge in den vier Minuten
  nötig wäre, wird abgeschnitten, und sein Konto wartet danach zwei Minuten, ebenso nach einem Abbruch durch den Absender.
  So hält ein Konto keinen Platz mit einem Byte je halbe Minute fest, und neben einem Konto, das alles hält, was es darf,
  hat im Mandanten noch die größte Datei Platz.
  Warum: Ein angemeldetes Konto konnte so den Speicher der Instanz füllen, bis sie neu startete.
- Eine Antwort, die erst ankommt, nachdem auf derselben Seite jemand anderes angemeldet ist, landet nicht mehr im
  Zwischenspeicher. Bisher leerte die Seite beim Wechsel des Kontos oder Betriebs ihren Zwischenspeicher, eine Antwort auf
  eine Änderung, die noch unterwegs war, schrieb sich danach aber hinein, und ein Bildschirm des neuen Kontos zeigte sie
  bis zum nächsten Lesen. Das betraf ein geteiltes Gerät, auf dem in einem zweiten Tab ab- und mit einem anderen Konto
  angemeldet wurde, während im ersten eine Änderung lief. Jetzt merkt sich `request` beim Absenden, wer angemeldet ist,
  und verwirft eine Antwort, die erst nach dem Wechsel ankommt. Warum: Der Zwischenspeicher nennt in seinen Schlüsseln
  weder Konto noch Betrieb; nur so gehört jede Antwort sicher zu dem, der gefragt hat.
- Die Dateien eines Imports gehen nach einem Wechsel des Kontos nicht mehr unter dem neuen Konto hoch. Bisher lief die
  Warteschlange der Uploads weiter, wenn sich auf einem geteilten Gerät in einem zweiten Tab jemand ab- und mit einem
  anderen Konto angemeldet hatte, und jede Datei, die noch wartete, ging mit dessen Anmeldung an den Lieferanten des
  Betriebs davor. Die Route prüfte den Lieferanten nicht, und die Datei lag danach im Dateispeicher des anderen Betriebs.
  Jetzt merkt sich die Warteschlange beim Einreihen, für wen sie läuft, und schickt nach dem Wechsel nichts mehr; eine
  Antwort, die erst danach ankommt, wird verworfen. Lehnt der Server einen Upload ab, weil inzwischen ein anderes Konto
  angemeldet ist, fragt die Seite wie bei jeder anderen Anfrage neu, wer angemeldet ist. Die Route lehnt einen
  Lieferanten, der nicht zum Betrieb gehört, mit 404 ab, bevor sie die Datei liest. Einschränkung: Eine Datei, die vor
  dieser Fassung so in einen anderen Betrieb kam, bleibt dort liegen; sie steht in keiner Liste und wird nicht eingelesen,
  und von einem eigenen Upload dieses Betriebs ist sie nicht zu unterscheiden. Warum: Der Upload läuft über
  `XMLHttpRequest`, weil nur so zu sehen ist, wie weit eine Datei ist, und damit an `request` vorbei, das den Wechsel seit
  #1151 abfängt.
- better-auth und sein Passkey-Baustein stehen auf 1.7.29 statt 1.7.18, und `pnpm-workspace.yaml` hebt zod mit einem
  Override auf 4.6.7 (#1119, #1143). Warum: Für zod 4.6.5 gibt es die Sicherheitsmeldung GHSA-mrhx-c7xc-m3w5 (eine übergroße
  Sammlung konnte beim Prüfen den Speicher erschöpfen), und better-auth verlangt auch in 1.7.29 nur `^4.5.4`. Ob das
  hier ausnutzbar war, ist nicht belegt: `body-bytes.ts` begrenzt die Größe eines Anfragekörpers, bevor better-auth
  ihn prüft. Zwischen den Fassungen von better-auth liegen nur Korrekturen, keine verlangt eine Änderung am Code. Seit
  1.7.29 behält eine Sitzung, die beim Einrichten der App für den zweiten Faktor ersetzt wird, den Zeitpunkt ihrer
  Anmeldung.
- Eine Übertragung des Abgleichs nimmt für ihre Vorgänge höchstens 65 Sperren statt bis zu 2000 (GHSA-9f85-85g8-g7w3):
  bis 64 Vorgänge eine je Vorgang wie bisher, darüber eine für den ganzen Betrieb, und eine Kennung in Großbuchstaben
  trifft dieselbe Sperre. Ein Vorgang, den der Abgleich wiederholt, weil sein Datensatz sich zwischendurch geändert hat,
  lässt keine offene Ebene der Transaktion mehr zurück, die bis zum Ende einen Platz unter den Sperren hielt.
  Arbeitszeit und Rufbereitschaft nimmt OpenGewerk nur noch für die Jahre 1970 bis zum nächsten Jahr an, mit einem Satz,
  der das sagt (Migration 0163), und das Gerät prüft das schon vor dem Postausgang. Ein Eintrag aus der Zeit davor in
  einem Jahr außerhalb davon lässt sich weiter berichtigen und zurückziehen, und beim Verknüpfen einer Akte prüft
  OpenGewerk solche Jahre ohne Sperre; das Löschen eines solchen Jahres hält dafür die Akte. Warum: Alle Sitzungen einer
  Instanz teilen sich eine Tabelle für Sperren. Seit 0161 nimmt jeder Eintrag des Personals dazu eine Sperre für sein
  Jahr, und die Jahre hatten keine Grenze. Mehrere große Übertragungen zugleich konnten diese Tabelle füllen, und dann
  scheiterte jede andere Sitzung der Instanz, die eine Sperre brauchte.

## [0.9.0] - 2026-11-25

Die neunte Fassung schließt Phase 2 bis auf drei Punkte ab. Zwei Neuerungen helfen vor allem Betrieben ohne
eigenen Administrator: Wer die Instanz betreibt, bringt sie jetzt aus ihrem Bereich auf eine neue Fassung, mit einer
Sicherung vorher und geprüfter Signatur, und im Büro gibt es zu jeder Seite eine Hilfe, auf der Baustelle eine im
Menü, beide auch ohne Netz. Beim Notdienst halten Telefon und Büro fest, welchen Zuschlag sie einem Verbraucher vor
dem Auftrag genannt haben, mit seiner Umsatzsteuer, und die Rechnung nimmt höchstens diesen. Im Entwurf rechnet sich die Zeile des
Zuschlags neu, sobald sich Stunden, Anruf oder Steuer ändern. Die Protokolle der Erstprüfung, der
Wiederholungsprüfung, der Geräteprüfung und der Wallbox urteilen so, wie es die fachliche Abnahme am 20.11.2026
entschieden hat, und ein Stromkreis nennt seine Nennspannung. Der Steuersatz einer Rechnung richtet sich nach dem Tag
der Leistung, und beim Festschreiben bekommt sie den Tag ihrer Ausstellung als Datum.

Aus Phase 2 fehlen noch der Messgeräte-Import nach dem Proof of Concept (#309) und DATANORM 5 mit der
Zuschlagsstaffel aus den Z-Sätzen (#455, #798). Der Abschnitt „Sicherheit“ schließt zwei Lücken in Sicherung und
Rückspielen, die eine kompromittierte Anwendung hätte nutzen können; welche Fassungen betroffen waren, steht in den
Advisories.

Vor dem Update: OpenGewerk braucht jetzt Docker Engine 28.3.3 oder neuer, `sh docker/start.sh` bricht mit einer
älteren ab. Die Migrationen 0151 bis 0158 laufen beim Start. Dieses eine Mal wird noch von Hand aktualisiert, wie in
`docs/betrieb.md` beschrieben, denn den Dienst `updater` bringt erst diese Fassung mit. Ab der nächsten geht es auf
Linux über „Aktualisierung“ im Bereich der Instanz; eine Installation aus dem Quelltext oder unter Docker Desktop
auf Windows oder macOS bleibt beim Weg von Hand.

### Hinzugefügt

- Der Betreiber aktualisiert die Instanz aus ihrem Bereich auf eine neuere Fassung (#1093). Unter „Aktualisierung“ steht, welche Fassung läuft, die neueste mit ihren Versionshinweisen, der Teil Sicherheit zuerst, und wann zuletzt nachgesehen wurde. Ein neuer Dienst `updater` in `docker/compose.yaml` fragt dafür einmal am Tag GitHub. Aktualisiert wird nur auf Knopfdruck und nach der Bestätigung mit Passwort und Code: zuerst eine Sicherung, ohne die nichts weitergeht, dann das Paket der neuen Fassung mit geprüfter Signatur, über die Installation entpackt, dann `start.sh` dieser Fassung. Jede Datei kommt dabei erst unter eigenem Namen in den Ordner und ersetzt dann die alte, damit eine volle Platte keine abgeschnittene Datei hinterlässt, und ein Abbruch ab dem ersten Schreiben sagt, dass schon Dateien der neuen Fassung dort liegen (#1106). Fertig ist es erst, wenn die Anwendung die neue Fassung nennt. Die Seite zeigt die Schritte und bei einem Abbruch, wo er war, was er hinterlassen hat und das Ende des Protokolls; alle Betreiber bekommen eine E-Mail. Wie ein Lauf ausging, steht außerdem im Protokoll der Instanz und im Änderungsprotokoll jedes Betriebs, auch ohne Mailserver (Tabellen `instance_updates` und `update_notices`, Migration 0156). Der Dienst hat den Socket von Docker, aber keinen Port und ein Netz für sich, und mit der Anwendung spricht er nur über zwei Volumes, je eines für jede Richtung; die Fassung nimmt er nie aus dem Auftrag, sondern nur die neueste, die er selbst gefunden hat. `start.sh` schreibt dafür auf Linux den Ordner der Installation als `OPENGEWERK_DIRECTORY` in die `.env`. Ein Checkout und eine Installation unter Docker Desktop auf Windows oder macOS werden weiter von Hand aktualisiert, und die Seite sagt, wie. Der Release baut und signiert das Abbild `ghcr.io/opengewerk/updater` mit. Warum: Ein Betrieb ohne jemanden, der sich mit Servern auskennt, soll eine neue Fassung, vor allem eine mit einer Sicherheitskorrektur, einspielen können, ohne eine Konsole zu öffnen.
- Nimmt das Büro einen Notdiensteinsatz für einen Verbraucher am Telefon an, nennt „Serviceeinsatz erfassen“ unter dem Zeitpunkt des Anrufs den Zuschlag, den der Kunde vor dem Auftrag hören muss, eine Pauschale mit Umsatzsteuer oder den Prozentsatz auf die Arbeitszeit (#1080). `GET /on-call-shifts/tariffs` nimmt dafür einen ersten Tag `from`, weil das Büro einen Anruf auch nachträglich einträgt. Warum: § 312e BGB gilt am Telefon des Büros wie in der Bereitschaft.
- Ein Notdiensteinsatz hält fest, welchen Zuschlag Telefon oder Büro einem Verbraucher vor dem Auftrag genannt haben, und die Rechnung aus seinem Regiebericht nimmt höchstens diesen; wurde keiner genannt, weil das Gerät keinen kannte oder ihn gerade erst holte, nimmt sie keinen (#1081, Migration 0154). Die Mail mit den Belehrungen nennt den genannten. Einschränkungen: Ein Gerät mit einer Fassung von vorher hält nichts fest, seine Einsätze rechnet die Rechnung wie bisher nach den Einstellungen des Tages ab, bis es aktualisiert ist. Festgehalten wird der Betrag mit der Steuer, mit der er genannt wurde (#1083, Migration 0158): Die Rechnung nimmt höchstens so viel, dass die Zeile mit ihrer eigenen Steuer nicht über den genannten Gesamtbetrag kommt, auch wenn sich zwischen Anruf und Bericht die Kleinunternehmerregelung oder der Steuersatz geändert hat, und die Mail nennt ihn mit dieser Steuer. Die Steuer der Zeile ist die, mit der auch die Summen rechnen, also die am Tag der Leistung und nicht am Datum der Rechnung; ohne Tag der Leistung die am Datum, das die Rechnung beim Festschreiben bekommt. Gefragt wird nach ihr nur, wo ein genannter Betrag sie braucht; kennt die Anwendung für den Tag keinen Steuersatz, etwa bei einem vertippten Jahr, bleibt die Zeile, wie sie ist, bis der Tag stimmt, und festschreiben lässt sich der Entwurf erst dann; ist dort gar kein Zuschlag mehr fällig, fällt sie weg. Liegt der Anruf selbst an einem Tag ohne Regeln, etwa aus der Zeit vor #1085, wartet die Zeile ebenso, ohne eine Änderung der Einstellungen aufzuhalten, und das Festschreiben lehnt mit einem Hinweis auf den Tag des Anrufs ab. Ändert jemand den genannten Betrag ohne seine Steuer, etwa ein Gerät mit einer älteren Fassung, gilt danach keine Steuer als festgehalten; kommt der Betrag unverändert noch einmal, bleibt sie. Am Auftrag steht der Zuschlag mit dieser Steuer, wie die Mail ihn nennt. Einen Anruf von vorher oder von einem Gerät mit einer älteren Fassung hält sie netto fest wie bisher. Warum: Ändert das Büro einen Zuschlag, nachdem ein Gerät den Tarif zuletzt geholt hat, nannte das Telefon den alten Betrag und die Rechnung nahm den neuen; mehr als genannt darf der Betrieb nach § 312e BGB nicht verlangen.
- Wer in der Bereitschaft einen Einsatz für einen Verbraucher anlegt, sieht auf dem Telefon den Notdienstzuschlag zum Zeitpunkt des Anrufs, eine Pauschale mit Umsatzsteuer, auch ohne Netz aus dem Stand, den das Gerät zuletzt geholt hat (`GET /on-call-shifts/tariffs`, je Abschnitt der nächsten 28 Tage mit gleichen Werten), und die Mail mit den Belehrungen eines Notdiensteinsatzes nennt ihn ebenfalls (#1024). Warum: Sonstige Kosten darf ein Betrieb einem Verbraucher nach § 312e BGB nur berechnen, wenn er vorher darüber informiert hat, und ein Notdienst entsteht meist am Telefon.
- Ein Stromkreis nennt seine Nennspannung, wie Tabelle 6.1 der DIN VDE 0100-600 sie unterscheidet, bis 500 V, SELV oder PELV oder über 500 V, und ob sein RCD selektiv ist (Teil von #1021). Beides steht im Formular des Stromkreises im Büro und auf der Baustelle; die Anzeige nennt es, wenn es vom Normalfall abweicht, und das Stromkreisverzeichnis den selektiven RCD. Selektiv ist nur ein RCD mit Typ; wer den Typ entfernt, entfernt selektiv mit, am Server ebenso, damit ein Gerät, das selektiv nicht mitschickt, nicht abgelehnt wird; stellt jemand selektiv ein, während ein anderer den Typ entfernt hat, ist das ein Konflikt zum Ansehen. Ein Stromkreis von vorher ist einer bis 500 V mit einem RCD ohne Verzögerung. Warum: Das Prüfprotokoll der Erstprüfung urteilt künftig danach, denn SELV und PELV haben einen eigenen Mindestwert der Isolation, und ein selektiver RCD darf später abschalten als einer ohne Verzögerung.
- Die Hilfe im Büro und auf der Baustelle (#269), nach Abschnitt 8 der Feature-Gliederung v2.81 und den Tafeln aus Version
  168 des Canvas: Das Fragezeichen in der Kopfleiste öffnet neben jeder Seite des Büros ihren Text: wofür sie da ist
  und, wo sie einen Ablauf hat, seine Schritte; auf einem schmalen Bildschirm steht „Hilfe zu dieser Seite“ im Menü. Unter „Hilfe“ stehen
  die Kurzanleitungen zu Angebot, Regiebericht und Rechnung, Plantafel und Prüfprotokoll, eine Suche über die Texte
  des Büros, die Kurzanleitungen und die Versionshinweise, und „Was ist neu“ mit den Versionshinweisen in der Sprache eines Betriebs. Auf der Baustelle führt das Menü zur Hilfe,
  mit Texten zu den Aufträgen, einem Auftrag, Scannen, Zeiten und Konflikten und denselben Kurzanleitungen. Wer die Instanz betreibt, findet im Bereich der Instanz
  das Handbuch mit Installation, Update, Sicherung und weiteren Betrieben. Die Texte kommen mit der Anwendung und sind
  ohne Netz da; der Fuß der Anmeldung führt zur Hilfe auf opengewerk.de, weil vor der Anmeldung nichts von der
  Anwendung geladen ist. Ein Test hält fest, dass jede Seite des Büros einen Text hat. Warum: Wer neu in OpenGewerk
  arbeitet, soll an der Stelle nachlesen können, an der die Frage aufkommt, auch im Keller ohne Netz.

### Geändert

- Der Workflow „Docker Hub“ spiegelt auch den Dienst für Aktualisierungen als `opengewerk/updater`, mit seinen Signaturen und einer eigenen Seite (#1093). Warum: Anwendung und Sicherung lagen schon auf Docker Hub, der neue Dienst aus #1093 fehlte dort.
- Die Datenbank läuft auf PostgreSQL 18.7 statt 18.6, und die Sicherung baut auf demselben Abbild (#1109). Warum: Die Fassung bringt die Korrekturen von PostgreSQL seit 18.6, und `pg_dump` der Sicherung muss zur Fassung des Servers passen.
- Die Rechnung aus dem Bericht eines Wartungsbesuchs mit Vertragspauschale trägt bei einem Notdiensteinsatz den Notdienstzuschlag nach der Pauschale, wie die Sammelrechnung desselben Auftrags; dort steht er jetzt ebenfalls nach der Pauschale und nicht mehr auf derselben Position (#1096). Ein Zuschlag in Prozent zählt die Stunden des Entwurfs, neben der Pauschale also keine. Warum: Beide Wege zur Rechnung nahmen den Zuschlag verschieden, entschieden ist, dass ihn beide tragen (Moritz, 24.11.2026).
- Im Entwurf einer Rechnung rechnet sich die Zeile des Notdienstzuschlags neu, sobald sich die Stunden ändern, im Büro wie über den Abgleich. Dasselbe passiert, wenn sich am Auftrag der Anruf oder der genannte Zuschlag ändert, wenn der Entwurf zu einem anderen Auftrag wandert, wenn sich seine Steuerbehandlung, sein Leistungszeitraum oder sein Datum ändert oder wenn sich die Zuschläge in den Einstellungen oder die Feiertage ändern, und ein letztes Mal beim Festschreiben. Jede Stunde zählt mit dem Preis, den sie im Entwurf hat, eine ohne Preis mit nichts; liegen die Stunden zusammen unter null, ist ein Zuschlag in Prozent 0,00 €. Höchstens gilt weiter der Zuschlag, der vor dem Auftrag genannt wurde. Ändert das Büro Text, Betrag oder Steuersatz der Zeile von Hand, gehört sie ihm und bleibt, wie sie ist; entfernt es sie, bleibt sie weg, auch wenn ein Gerät sie erst entfernt, nachdem der Server sie schon weggenommen hatte. Hat der Server sie seit dem letzten Abgleich neu gerechnet, kommt das Entfernen wie jede Änderung dazwischen in die Liste der Konflikte, und ist sie gerade weggenommen, gilt es nicht. Fällt der Zuschlag weg, etwa weil der Anruf doch tagsüber war, verschwindet die Zeile und kommt zurück, sobald der Anruf wieder einen hat; ebenso entsteht sie in einer Rechnung, die beim Anlegen keinen Zuschlag hatte, sobald einer anfällt, sofern ihr Auftrag da schon ein Notdiensteinsatz war. Ob ein Entwurf seinem Anruf folgt, hält ein Feld am Beleg fest, gesetzt für jede Rechnung aus einem Bericht und jede Sammelrechnung (#1097, Migration 0157): Wird ihr Auftrag erst später zum Notdiensteinsatz oder wandert der Entwurf zu einem, entsteht die Zeile, sobald ein Zuschlag fällig wird. Ändert oder entfernt das Büro oder ein Gerät die Zeile von Hand, oder trägt jemand einen eigenen Zuschlag ein, folgt der Entwurf seinem Anruf nicht mehr. Neben einem Zuschlag, den das Büro selbst eingetragen oder ein Gerät aus einem anderen Entwurf hierher verschoben hat, kommt keine zweite Zeile, und eine, die schon dasteht, tritt dafür zurück. Hat ein Entwurf schon die höchstens 2.000 Positionen, wartet ein fälliger Zuschlag, und der Entwurf lässt sich erst festschreiben, wenn eine Position entfernt ist; ebenso, wenn der Zuschlag mehr wäre, als eine Position fasst. Entwürfe von vorher bekommen das für die Zeile, die ihre Rechnung beim Anlegen bekam, solange niemand sie geändert hat (Migration 0155); eine Position, die aus dem Bericht in die Rechnung kopiert wurde, bleibt, wie sie ist; ein Entwurf von vorher aus einem Bericht oder eine Sammelrechnung ohne Zuschlag des Büros folgt seinem Anruf und bekommt die Zeile mit der nächsten Änderung, spätestens beim Festschreiben (Migration 0157). Hat das Büro die Zeile des Servers dort schon vorher geändert, umbenannt, entfernt oder ihr einen eigenen Steuersatz gegeben, folgt er nicht; das liest die Migration aus dem Änderungsprotokoll und dem Steuersatz der Zeile. Am Auftrag eines Notdiensteinsatzes steht im Büro unter „Zuschlag“, welchen Zuschlag er festhält oder dass er keinen festhält (#1087). Warum: Bisher entstand die Zeile einmal beim Anlegen der Rechnung und blieb dann so. Bepreiste das Büro die Stunden erst danach, stand ein Prozentsatz bei 0,00 € oder der genannte Betrag dort, wo der Zuschlag des Tages kleiner war. Und wer in der Rolle Büro festschreibt, konnte den festgehaltenen Zuschlag nicht prüfen, das sah nur der Inhaber im Änderungsprotokoll.
- Der Dienst für Aktualisierungen prüft die Signaturen mit cosign 3.1.5 statt 3.1.4 (#1111). Warum: Er ist der einzige Teil des Stapels mit Rechten auf dem Host, und sein Werkzeug für die Signaturen soll auf dem neuesten Stand sein.
- Die Mitteilung zur gesetzlichen Gewährleistung gehört zu jedem Angebot an einen Verbraucher, das Waren liefert, auch bei Arbeiten mit Material: eine Position aus einem Artikel oder eine, die nicht nach Stunden oder Tagen abgerechnet wird, die Pauschale eingeschlossen (#1024, Feature-Gliederung v2.94). Bisher hing sie allein an der Auswahl „Lieferung von Waren mit Montage“. Warum: Art. 246 und 246a EGBGB verlangen sie „für Waren“, ob ein Werkvertrag mit Material darunterfällt, ist nicht entschieden, und eine fehlende Mitteilung ist abmahnbar, eine zusätzliche nicht.
- Eine Auftragsbestätigung an einen Verbraucher, vor der in ihrer Kette kein festgeschriebener Beleg eine Widerrufsbelehrung trug, etwa nach einem Kostenvoranschlag, bekommt Widerrufsbelehrung, Hinweise zum Erlöschen und Muster-Widerrufsformular vorgeschlagen, und die Karte der Belehrungen sagt, warum (#1024). Warum: Die Widerrufsfrist beginnt nicht vor der Belehrung (§ 356 Abs. 3 BGB), und Wertersatz für schon erbrachte Arbeit gibt es nur nach einer ordnungsgemäßen (§ 357a Abs. 2 BGB). Ein festgeschriebenes Angebot zählt dabei als belehrt, auch wenn es nicht verschickt wurde: Ob es den Kunden erreicht hat, weiß die Software nicht, und von Hand lassen sich die Belehrungen dazunehmen. Wie am Angebot lässt sich eine solche Auftragsbestätigung erst festschreiben, wenn der Briefkopf hat, was die Belehrungen nennen, oder wenn sie am Beleg abgeschaltet sind.
- Die Karte der Belehrungen im Büro fragt den Server neu, sobald eine Position Waren liefert oder nicht mehr, und noch einmal, wenn der Abgleich alles hochgeladen hat (#1024). Warum: Der Vorschlag hängt jetzt an den Positionen, und der Server antwortet aus dem, was bei ihm angekommen ist.
- Abschnitt 5.1 der Feature-Gliederung gibt dem Messgeräte-Import eine zweite Stufe (v2.82, #309): Ein Betrieb, der in der Software des Herstellers prüft und unterschreibt, übernimmt je abgeschlossener Prüfung nur Tag, Art, Ergebnis und Prüffrist und legt deren Protokoll als Dokument an Gerät oder Anlage, zugeordnet innerhalb eines Objekts und mit Vorschau. Die importierte Prüfung ist ein Nachweis wie ein unterschriebenes Protokoll und zählt nach denselben Regeln für Frist, Prüfbericht je Objekt, Aufbewahrung, PV-Mappe und Förderunterlagen; ein zweites Protokoll zur selben Prüfung entsteht durch den Import nicht, auch nicht bei einem wiederholten. Wird der Kunde gelöscht, geht die Importdatei mit ihm, und das abgelegte Protokoll bleibt als Nachweis mit seinen Daten. Warum: Wer die Software des Herstellers als führendes System behält, hätte sonst jede Prüfung zweimal, in zwei Fassungen, ohne dass klar wäre, welche gilt (Hinweis in #68).
- Der Renderer für PDFs läuft auf `browserless/chromium` 2.63.2 statt 2.62.0, im Stapel, im Job der E-Rechnung und in `docs/entwicklung.md` (#990). Warum: Es ist die neueste Fassung, mit Chromium 159 statt 158, Node 26.13.1 und strenger durchgesetzter Anmeldung an den Routen; das Token in der Adresse nimmt sie weiter an, ohne oder mit falschem Token antwortet sie an den Routen, die eines verlangen, mit 401, und die Musterrechnungen drucken mit ihr wie vorher.
- Das Security-Review steht auf `fa57df6` von OpenGewerk/.github und wechselt jetzt auch beim Ausgabenlimit eines Arbeitsbereichs auf das zweite Konto (OpenGewerk/.github#62). Warum: Die Meldung dazu lautet seit dem 17.11.2026 anders, das Review erkannte sie nicht und endete am Pull Request ohne Bericht.
- Gebraucht wird jetzt Docker Engine ab 28.3.3, so steht es in README, `docs/betrieb.md`, Handbuch und auf der Release-Seite. Warum: Vor 28.0.0 erreichen Rechner im selben Netz Ports, die nur auf `127.0.0.1` veröffentlicht sind, und 28.2.0 bis 28.3.2 öffnen sie nach einem Neuladen von firewalld wieder (CVE-2025-54388); OpenGewerk steht dort hinter einem Proxy mit TLS.
- `sh docker/start.sh` bricht mit einer Docker Engine älter als 28.3.3 ab, bevor es etwas holt oder einrichtet, und nennt die laufende Fassung und den Grund (#985); eine Fassung, die sich nicht als Zahlen lesen lässt, gilt als zu alt, eine Vorabfassung von 28.3.3 ebenso. Geprüft wird die Engine des Kontexts, in dem danach auch gestartet wird, und vor jedem Schritt, der Container startet, noch einmal, und `restore.sh` nennt die Mindestfassung, bevor es die Anmeldung sperrt, denn erst `start.sh` gibt sie zurück. Auf einer älteren Engine bleibt die Anmeldung nach dem Rückspielen einer älteren Sicherung deshalb gesperrt, bis Docker aktualisiert ist und `start.sh` gelaufen ist; die Daten sind dann schon zurückgespielt, nur laufen soll die Instanz auf dieser Engine nicht. Warum: Bisher stand die Voraussetzung nur in der Dokumentation, und wer sie übersah, betrieb OpenGewerk auf einer Fassung, mit der Rechner im selben Netz am Proxy vorbei an die Anwendung kommen.
- `docker/setup.sh` nimmt eine Adresse mit `http://` nur für `localhost` und `127.0.0.1` an; für jede andere verlangt es `https://` und zeigt auf die Vorlagen unter `docker/proxy/` (#984). Die Adresse schreibt es so, wie der Browser sie sendet: den Namen klein, den Port nur zwischen 1 und 65535 und ohne den des Schemas. Einen Namen, den ein Browser anders schriebe (Umlaute, Angaben vor dem Namen, IPv4 in Kurzform), eine IPv6-Adresse oder einen Port, den Browser sperren (etwa 6000), lehnt es mit einem Satz ab, statt die Anwendung danach nicht starten zu lassen; geprüft wird dabei die Adresse, die es einträgt, eine schon eingetragene prüft die Anwendung. Den Port der Adresse, die es bei Enter vorschlägt, fragt es Docker Compose selbst (`docker compose config`), statt die `.env` zu lesen, und schlägt ihn nur vor, wenn ein Browser ihn öffnet; sonst ist die Adresse einzugeben. `test-stack.sh` fragt ebenso. Die Anwendung hält beim Start für jeden Eintrag in `TRUSTED_ORIGINS` dieselbe Regel, dort mit `[::1]` als drittem Namen dieser Maschine, egal ob er aus der `.env`, aus der Umgebung oder von Hand kam; einen Namen mit einem Punkt am Ende lehnen beide ab, weil ein Browser ihn nur mitschickt, wenn er auch in der Adresszeile steht, ebenso einen Port, den Browser sperren, und einen Eintrag mit Benutzer oder Passwort vor dem Namen, den keine Meldung wiederholt. Eine Instanz, die dort eine solche Adresse hat, startet nach dem Update erst wieder, wenn die Adresse passt: `http://` zu einer anderen Maschine wird `https://`, ein Punkt am Ende fällt weg (aus `https://betrieb.example.` wird `https://betrieb.example`), und ein gesperrter Port weicht am Proxy und in `TRUSTED_ORIGINS` einem anderen, auch bei `http://localhost`. Steht `TRUSTED_ORIGINS` auch in der Umgebung der Shell, gilt dieser Wert vor der `.env` und ist dort ebenso zu ändern. Dieselbe Prüfung läuft schon im Schritt `migrate`, der dafür `TRUSTED_ORIGINS` mitbekommt, vor der ersten Änderung: Ein Update mit einer solchen Adresse bricht dort ab, und die Datenbank bleibt auf dem Stand davor. Für jede Adresse, die die Anwendung so neu ablehnt, gilt: Vorher erfasst niemand mehr etwas, und jedes Gerät sendet unter der alten Adresse, was bei ihm wartet, denn den Postausgang hält der Browser je Adresse, und unter der neuen sieht er ihn nicht mehr; wieder erfasst wird erst unter der neuen. Warum: Mit `http://` und einem Proxy ohne TLS gingen Einrichtungscode und Passwörter lesbar durchs Netz, und das Skript nahm eine solche Adresse ohne Hinweis an.
- Der Renderer für die PDFs läuft auf browserless/chromium 2.64.3 statt 2.63.2, im Betrieb wie in der Prüfung der E-Rechnung (#1110). Warum: Die neue Fassung bringt die Korrekturen von Chromium seit 2.63.2, und die CI prüft die PDFs mit demselben Renderer, mit dem eine Instanz sie erzeugt.

### Behoben

- Das Festschreiben sperrt den Beleg und seinen Vorgänger nur noch gegen Änderungen, nicht mehr gegen Verweise auf sie (#1095). Ruft jemand während des Festschreibens einer Schlussrechnung zum ersten Mal das PDF, die XRechnung oder die ZUGFeRD-Datei ihrer Auftragsbestätigung ab, oder verschickt der Mail-Job sie, warteten beide aufeinander, und PostgreSQL brach einen der beiden mit einem Fehler ab. Zeilen, Kopf und Positionen warten weiter auf das Festschreiben. Warum: Ein Abruf eines Dokuments darf das Festschreiben nicht scheitern lassen.
- Scheitert eine Übertragung im Abgleich an einem Fehler des Servers selbst, steht die Ursache jetzt mit ihrem Stack im Log (#1105). Warum: Daraus wurde eine Antwort mit 500, und solche Antworten schrieb der Filter nicht ins Log. Das Gerät schickte die Übertragung immer wieder, und niemand sah, warum sie scheiterte.
- Kommen zwei Übertragungen zugleich an denselben Datensatz, schreibt der Abgleich eine Änderung nur noch auf die Fassung, nach der er sie entschieden hat (#1074). Hat inzwischen eine andere Transaktion den Datensatz geändert, liest er ihn neu und entscheidet noch einmal, höchstens fünfmal; was Prüfungen und `complete` in einem verworfenen Versuch geschrieben haben, nimmt ein Savepoint zurück. Ebenso liest er ihn neu, bevor eine Prüfung ihn auf dem Stand vom Lesen ablehnt, und nachdem er auf die Sperre seines Elternteils gewartet hat. Was der Server mit einer Änderung mitsetzt (ein weggenommener Typ eines RCD nimmt „selektiv“ mit, #1021), schickt das Gerät jetzt selbst mit, damit es denselben Stand hält; sonst ging eine spätere Änderung, die „selektiv“ wieder setzte, verloren. Hängt der Datensatz danach an einem anderen Datensatz als vorher, geht die Übertragung an das Gerät zurück, das sie wieder schickt. Warum: Beide Übertragungen lasen denselben Stand, und die spätere schrieb an der früheren vorbei. Eine Änderung ging ohne Konflikt verloren, ein Wert, den der Server aus dem Datensatz rechnet, stand auf dem alten Stand, und eine Regel über zwei Felder brach erst beim Schreiben und nahm die ganze Übertragung mit. Eine Sperre beim Lesen kam nicht infrage, sie wartete im Kreis mit dem Zähler der Änderungen.
- Jede Änderung an einem Stromkreis, einem Teil der PV-Anlage oder einem Verteiler, die ein Gerät einreiht, prüft es vorher so, wie der Teil danach stünde, mit denselben Regeln wie der Server (#1072). Besteht er so nicht, kommt nichts in den Postausgang, und der Satz der Regel steht im Formular oder bei „Fassung vom Gerät übernehmen“, wo der Konflikt offen bleibt. Warum: Der Server lehnte eine solche Fassung als Fehler des Geräts ab, mit der ganzen Übertragung, und der Postausgang hing, bis jemand die Änderung verwarf; der Konflikt galt da schon als entschieden. Die Prüfung (`structureProblem`, `circuitAlong`) liegt dafür jetzt in `platform-domain`, der Server reicht sie unter denselben Namen weiter.
- Formulare schicken beim Speichern nur noch die Felder, die in ihnen geändert wurden (#1057). `update` bekommt dafür den Stand, mit dem das Formular geöffnet wurde; `RecordForm`, die Formulare für Stromkreise und für die PV-Anlage, für Positionen eines Belegs und Mängel und die Formulare für Lieferanten und Objekte geben ihn mit. Ein geändertes Feld geht wie jede Änderung von dem Wert aus, den das Gerät hält. Hat ein anderes Gerät dasselbe Feld geändert, bleibt es wie bisher: Hat dieses Gerät die Änderung schon geholt, setzt sich das spätere Speichern durch, sonst wird es ein Konflikt. Stammdaten gehen weiter direkt an ihre Route. Warum: Ein Formular legt beim Öffnen fest, was es zeigt, und gab beim Speichern jedes Feld zurück. Hatte ein anderes Gerät inzwischen ein Feld geändert, stand es danach wieder so wie beim Öffnen, obwohl hier niemand es angefasst hatte.
- Eine Empfängeradresse ohne Namen erreicht dasselbe Postfach wie mit Namen (#1104). Warum: Als blanken Text las nodemailer sie mit seinem Parser und machte aus `a(b)@example.de` die Adresse `a@example.de`, mit Namen ging sie in Anführungszeichen hinaus. Dasselbe gilt für die Antwortadresse.
- Weist der Mailserver einen Empfänger nur vorläufig ab, mit einer Antwort von 400 bis 499 wie bei Greylisting oder einem vollen Postfach, versucht der Postausgang die Nachricht später wieder (#1103). Warum: nodemailer meldet auch das als `EENVELOPE`, und das galt als endgültig. Gerade die erste Nachricht an eine neue Adresse ging so bei einem Server mit Greylisting verloren.
- Lehnt der Mailserver eines Mandanten den Absender ab, gibt der Postausgang die Nachrichten nicht mehr beim ersten Versuch endgültig auf (#1102). Er versucht die erste später wieder, und die übrigen des Durchgangs warten ungefragt, wie bei einem Server, der gerade nicht annimmt: bis zum zwanzigsten Versuch, rund 46 Stunden. Als abgelehnter Absender gilt eine Ablehnung bei `MAIL FROM` und eine bei `RCPT TO`, deren Antwort nur den Absender nennt und keine andere Adresse, bei einer Domain mit Umlauten auch in der Form, in der sie gesendet wurde; Postfix lehnt in seiner Voreinstellung erst dort ab. Das Protokoll nennt dann die Absenderadresse statt eines Servers, der nicht antwortet. Warum: nodemailer meldet eine Ablehnung bei `MAIL FROM` als `EENVELOPE`, und das galt als endgültig. Jede Nachricht des Mandanten stand danach auf fehlgeschlagen, auch wenn die Absenderadresse längst berichtigt war.
- In der Vorschau (`pnpm run preview`) öffnet sich der Bereich der Instanz wieder (#1100). Ihre Sitzung stand nicht in `auth_sessions` und trug damit keinen zweiten Faktor, also wies der Bereich die Vorschau ab. Warum: Jede Oberfläche wird in der Vorschau gegen ihre Tafel geprüft, auch die der Instanz.
- Eine Übertragung von einem Gerät, die zuerst etwas schreibt und danach eine Position oder Unterschrift eines Belegs, den Beleg selbst oder den Anruf eines Notdiensteinsatzes ändert, wartet auf ein laufendes Festschreiben dieses Belegs, statt mit ihm im Kreis zu warten. Dafür fragt das Fundament die Anwendung vor der ersten Operation einer Übertragung, was sie sperren will (`beforeOperations`), und die Handwerkersoftware sperrt dort alle Belege, die die Übertragung berühren wird, nach ihrer Kennung geordnet; welche Einträge an einem Beleg hängen, liest sie aus den Regeln des Abgleichs. Hat inzwischen eine andere Übertragung eine Position in einen anderen Beleg verschoben, liest sie unter der Sperre nach und sperrt auch diesen, wenn er frei ist; sonst antwortet sie mit 503, bevor sie etwas schreibt, und das Gerät behält alles für den nächsten Abgleich. Die Sammelrechnung sperrt ihre Berichte in derselben Reihenfolge. Das Festschreiben sperrt einen Beleg mit seiner ganzen Kette von Vorgängern in derselben Reihenfolge, bevor es schreibt (#1094). Warum: Das Festschreiben sperrt erst den Beleg und schreibt dann; eine Übertragung, die schon geschrieben hatte, kam erst danach zum Beleg, und PostgreSQL brach eine der beiden mit einem Fehler 500 ab.
- Trägt ein Regiebericht den Notdienstzuschlag schon als eigene Position, etwa weil der Monteur ihn vor Ort aufgeschrieben hat, bekommt weder die Rechnung aus dem Bericht noch die Sammelrechnung einen zweiten dazu (#1098). Warum: Der Server legte seine Zeile neben die kopierte, und die Rechnung nahm den Zuschlag zweimal.
- Ein Zahlenfeld eines Arbeitsberichts nimmt beim Eintragen nur so viele Nachkommastellen an, wie das Feld zeigt, und sagt es am Feld, etwa „Eine ganze Zahl, ohne Nachkommastellen.“ (#1090). Warum: In der Maske stand „25,5“, und der Kunde unterschrieb „26 km“.
- Ein Messwert steht mit allen Stellen da, die eingetragen wurden, und ein Grenzwert so genau, wie er gilt; die untere Grenze des Auslösestroms heißt „über 15,0 bis 30,0 mA“ statt „zwischen 15,1 und 30,0 mA“, eine Schleifenimpedanz etwa „höchstens 1,916 Ω“ statt „1,91 Ω“ (#1089). Warum: 15,01 mA standen als „15,0 mA“ ohne Markierung neben „zwischen 15,1 und 30,0 mA“, und 1,912 Ω als innerhalb neben „höchstens 1,91 Ω“. Das Urteil selbst ändert sich nicht, es galt schon für den gemessenen Wert. Auch ein Zahlenfeld eines Protokolls zeigt jetzt alle eingetragenen Stellen; die Angaben eines Arbeitsberichts bleiben bei den Stellen ihres Feldes, so wie Bericht und Unterschrift sie festhalten. Ein schon unterschriebenes Protokoll druckt ebenfalls mit allen eingetragenen Stellen und den genauen Grenzen; seine gespeicherten Werte, Urteile und Unterschrift bleiben, wie sie sind.
- Das Inbetriebnahmeprotokoll einer Wallbox beurteilt in Fassung 2 den Auslösestrom der RCD wie die Erstprüfung seit #1021: über der Hälfte bis zum vollen Bemessungsdifferenzstrom der RCD (#1075, Paket Elektro 0.16.0). Den fragt es jetzt ab, 30 oder 10 mA, und ohne Angabe gilt 30 mA, also über 15,0 bis 30,0 mA. Warum: Fassung 1 urteilte nur nach oben, und ein Auslösestrom von 12 mA stand als innerhalb da, obwohl eine RCD, die unter der Hälfte auslöst, zu empfindlich ist oder der Stromkreis Ableitströme hat. Die Schleifenimpedanz bleibt ohne Grenzwert, weil das Protokoll den Überstromschutz nicht kennt. Ein schon ausgefülltes Protokoll urteilt weiter nach Fassung 1.
- Ein Notdiensteinsatz nimmt keinen Anruf vor 2007 mehr an, im Abgleich und an der Route, und „Serviceeinsatz erfassen“ nimmt einen Anruf von heute bis höchstens ein Jahr zurück (#1085). Warum: Ein beim Tippen halb gebliebenes Jahr wie 0026 ging durch, und die Rechnung fand für den Tag keinen Steuersatz und scheiterte.
- „Serviceeinsatz erfassen“ legt einen Notdiensteinsatz nicht mehr mit leerem Tag des Anrufs an, sondern sagt am Feld, dass Tag und Uhrzeit fehlen (#1084). Warum: Aus dem leeren Tag wurde ein Anruf vom 01.01.1900, und die Rechnung suchte den Zuschlag für diesen Tag.
- Der Test der Wiederholungsprüfung mit IT-System wartet auf die Übersicht, bevor er eine Zeile daraus nimmt (#1079). Warum: Der Schritt wird beim Verlassen gespeichert, und in der CI kam die Übersicht manchmal erst nach der Suche.
- Die Prüfung eines Geräts nach DGUV Vorschrift 3 verlangt in Fassung 4 nach einer Instandsetzung bei Schutzklasse I den Schutzleiterstrom, und ein Gerät mit sicher getrennter Ausgangsspannung, etwa ein Trenntransformator oder Ladegerät, bekommt den Nachweis der Trennung: mindestens 2 MΩ zwischen Eingang und Ausgang, höchstens 25 V Wechsel- oder 60 V Gleichspannung am Ausgang (#1023). Dafür kennt die Formular-Engine eine Pflicht unter einer Bedingung, an einer Antwort des Formulars und an einer Eigenschaft des Geräts. Warum: Seit 2021 misst DIN EN 50678 (VDE 0701) den Schutzleiterstrom an jedem Gerät mit Schutzleiter, und das Protokoll ließ sich ohne ihn unterschreiben; die Trennung konnte es gar nicht aufnehmen. Ein schon ausgefülltes Protokoll fragt weiter nach seiner Fassung.
- Die Wiederholungsprüfung nach DIN VDE 0105-100 fragt in Fassung 2 alles, was die Besichtigung nach Abschnitt 3.3 der DGUV Information 203-072 mindestens umfasst, und beurteilt den Isolationswiderstand nach der ganzen Tabelle 11 (#1022). Neu sind die Schutzmaßnahmen ohne Schutzleiter, die Bemessung der Leitungen, die Auswahl nach äußeren Einflüssen, Brandschutz und Schutz gegen thermische Einflüsse, negative Veränderungen und die Räume und Anlagen besonderer Art; je Stromkreis die Umgebung, trocken oder feucht. Danach, nach der Netzform und nach der Nennspannung des Stromkreises richtet sich der Mindestwert der Isolation: feucht 500 und 150 Ω je Volt, im IT-System 50 Ω je Volt, bei SELV und PELV 0,25 MΩ. Je Volt zählt die Nennspannung, die das Protokoll nennt, ohne Angabe 230 V. Schleifenimpedanz, Auslösestrom und die Auslösezeit einer selektiven RCD beurteilt sie wie die Erstprüfung seit #1021. Warum: Sechs Punkte, die die Besichtigung mindestens umfasst, fehlten im Protokoll, und ein einwandfreier Stromkreis im Bad oder in einem IT-System stand mit seinem Isolationswiderstand als außerhalb da. Ein schon ausgefülltes Protokoll urteilt weiter nach seiner Fassung.
- Das Prüfprotokoll der Erstprüfung nach DIN VDE 0100-600 urteilt in Fassung 4 wie in der fachlichen Abnahme am 20.11.2026 entschieden (#1021). Die Schleifenimpedanz gilt gegen zwei Drittel von U0 / Ia nach Anhang D, und darüber sagt das Protokoll, dass es eine genauere Bewertung nach Anhang D braucht. Der Auslösestrom liegt über 0,5 IΔn, bei dem eine RCD nicht auslösen darf, und höchstens bei IΔn, die Auslösezeit einer selektiven RCD zwischen 130 und 500 ms, und der Isolationswiderstand richtet sich nach der Nennspannung des Stromkreises, 0,5 MΩ bei SELV und PELV. Warum: An allen vier Stellen urteilte das Protokoll zu milde oder zu streng; eine einwandfreie selektive RCD mit 400 ms und ein SELV-Stromkreis mit 0,6 MΩ standen als außerhalb da, ein Auslösestrom von 0,5 IΔn oder darunter als innerhalb. Ein schon ausgefülltes Protokoll urteilt weiter nach seiner Fassung.
- Kommt eine Änderung an einem Regiebericht, einem Lieferschein oder der Belehrung an der Tür aufs Gerät, nachdem der Kunde schon ins Feld gezeichnet hat, ist das Feld wieder leer, und die Seite sagt, dass er noch einmal lesen und neu unterschreiben soll (#1063). Bisher blieb die Zeichnung stehen und ging mit dem neuen Stand hinaus, über einer Seite, die der Kunde beim Unterschreiben so nicht gesehen hatte. Der Name bleibt stehen. Was das Gerät noch nicht hat, lehnt der Server weiter ab, weil der Fingerabdruck nicht passt.
- Der Test des unterschriebenen Lieferscheins nennt den Lieferschein mit dessen eigenem Datum (#1069). Er erwartete das Datum der Unterschrift, die er fünf Minuten zurückdatiert, und wurde deshalb rot, wenn er kurz nach Mitternacht lief.
- Eine Nachricht, die noch im Postausgang wartet, geht nicht mehr hinaus, wenn ihr Kunde inzwischen gelöscht ist, gleich welcher Art: Beleg, Auftragseingang, Terminbestätigung oder Erinnerung (#1055). Das Löschen eines Kunden fragt nicht nach seinen Belegen oder Aufträgen, und eine Nachricht, die etwa wartete, weil der Mailserver nicht erreichbar war, ging danach noch an ihn. Der Postausgang gibt sie jetzt mit dem Grund auf, wie bei einem Kunden, der auf einen Antrag auf Löschung eingeschränkt ist. Eine Nachricht, die das Büro erst nach dem Löschen verschickt, geht wie bisher hinaus.
- Was der Betrieb von selbst an einen Kunden schreibt, schreibt er einem gelöschten Kunden nicht mehr (#1065): die Bestätigung eines Termins, die Eingangsbestätigung eines Notdiensteinsatzes, die Belehrungen, nachdem ein Kunde an der Tür den sofortigen Beginn verlangt hat, die Dauerrechnung eines Wartungsvertrags und den unterschriebenen Regiebericht oder Lieferschein. Seit #1055 gibt der Postausgang nur auf, was vor dem Löschen geschrieben wurde, und diese Anlässe fragten nicht, ob der Kunde noch da ist. Der Postausgang gibt eine solche Nachricht jetzt auch dann auf, wenn das Löschen noch lief, während sie geschrieben wurde. Was das Büro von Hand verschickt, geht wie bisher.
- Öffnet jemand im Büro einen zweiten Ansprechpartner, während der erste noch gespeichert wird, bleibt dessen Formular offen (#1059). Bisher schloss das Ende des Speicherns das Formular, das gerade offen war, auch wenn es inzwischen ein anderes war; auf einer langsamen Maschine wurde daran auch ein Test rot, der nicht auf das Ende des Speicherns wartete.
- Am Wartungsvertrag sagen Ansicht und Formular, dass eine Dauerrechnung früher entsteht, wenn die Frist „Rechnung eines Wartungsvertrags“ einen Vorlauf hat (#1051), und unter Einstellungen, Fristen sagt es der Text dieser Frist neben dem Feld für den Vorlauf. Bisher stand dort nur „zu Beginn jedes Zeitraums“, obwohl ein Betrieb einen Vorlauf einstellen kann. Seit #1039 trägt eine Dauerrechnung den Tag, an dem sie entsteht, also auch den früheren; schreibt das Büro einen Entwurf erst später fest, trägt sie den Tag der Festschreibung.
- Setzt das Büro den zweiten Faktor einer Person zurück, schließen ihre Arbeitsabschnitte im Namen der Person aus dem Büro und mit dem Grund des Rücksetzens (#1048). Bisher stand dort die Person selbst, obwohl die Änderung am Faktor richtig das Büro nannte.
- Entfernt das Büro die Daten einer Person, deren Zugang auch in einem anderen Betrieb vorbei ist, enden ihre Arbeitsabschnitte dort sofort: mit dem Ende des Zugangs oder, wo eine Sitzung vorher ablief, zu dieser Zeit (#1050). Bisher blieben sie offen, bis der stündliche Lauf sie mit dem Ende des Zugangs schloss, auch wenn die Sitzung schon vorher abgelaufen war.
- Die beiden Mailtests zur Frist einer Nachricht prüfen jetzt, dass der Server `DATA` bekommen und seine Lesepause begonnen hat (#1054). Lief die Frist auf einer langsamen Maschine schon vorher ab, blieben sie grün, ohne ihren Fall zu erreichen.
- Werden unter Datenschutz mehrere Arten gelöscht und lehnt der Server eine spätere ab, lädt die Liste neu und die Meldung nennt, was davor schon gelöscht wurde (#1033). Jede Art geht für sich ganz oder gar nicht; bisher blieben die schon gelöschten Einträge ausgewählt, und die Meldung sagte, nichts sei gelöscht. Kommt vom Server keine Antwort, sagt sie, dass sich das Ergebnis nicht bestätigen ließ: Er kann die Art festgeschrieben und nur die Antwort verloren haben.
- Arbeitszeiten, Rufbereitschaft und Urlaub eines Jahres zählen ihre acht Jahre ab dem Ende des Jahres, in dem ihr letzter Eintrag erfasst oder berichtigt wurde, wenn das nach dem Jahr selbst liegt (#1033, Feature-Gliederung v2.85). Ein Eintrag, der ins nächste Jahr reicht, eine Abwesenheit, eine Rufbereitschaft, eine Arbeitszeit über Mitternacht an Silvester oder eine Korrektur, die die Zeit über Neujahr schiebt, zählt zu seinem Jahr und hält es bis zum Ende des Jahres, in dem er endet, denn die Zeit nach Neujahr gehört zum Lohn des Folgejahres. Bisher zählte allein das Jahr der Arbeit, und ein Eintrag für die letzten Tage des Dezembers, der im Januar erfasst wurde, oder eine Korrektur Monate später ging ein Jahr zu früh, obwohl ein Buchungsbeleg ab dem Schluss des Jahres zählt, in dem er entstanden ist (§ 147 Abs. 4 AO). Ein Jahr, das der Lauf schon fällig fand, wird nicht gelöscht, wenn inzwischen ein späterer Eintrag dazukam: Das Löschen liest das Jahr vor seiner Zeile im Protokoll noch einmal, Rufbereitschaft, Abwesenheiten und Urlaubsanspruch unter Sperre, und löscht genau das, was es dabei las. Eine Berichtigung, die zwischen der Liste und dem Löschen festgeschrieben wird, lässt das Jahr deshalb stehen, und eine, die währenddessen kommt, wartet. Eine Krankheit und die Akte einer ausgetretenen Person werden ebenso noch einmal gelesen, die Akte mit ihrem Zugang. Von Hand hält jedes Löschen des Personals vor seiner ersten Zeile im Protokoll die Zeilen, die eine andere Änderung in Arbeit haben kann, bei der Akte auch Arbeitszeit, Qualifikationen, Geräte und Kalender, so wie jede Änderung des Personals ihre Zeile nimmt, bevor sie die Audit-Kette des Betriebs nimmt; eine neue Zeile, die auf die Akte zeigt, wartet dabei nicht. Das Löschen von selbst hält die Kette schon mit der Frist, die der Lauf dafür beansprucht, und wartet deshalb auf keine Sperre: Wird dieselbe Person gerade von Hand gelöscht oder hält eine Änderung eine ihrer Zeilen, gibt es auf, gelöscht ist nichts, und der nächste Lauf versucht es wieder; bis dahin zählt der Lauf als gescheitert. Kommt eine Korrektur der Arbeitszeit oder ein neuer Eintrag des Jahres genau dazwischen, antwortet das Löschen mit einem Konflikt, und gelöscht ist nichts. Ein Eintrag lässt sich höchstens hundertmal hintereinander korrigieren: Die Datenbank findet den Anfang einer Kette nur hundert Glieder weit, und dahinter zählte eine Korrektur zu einem anderen Jahr. Gehört in einer längeren Kette aus einer früheren Fassung eine Korrektur zu einem späteren Jahr als der Eintrag, den sie korrigiert, kommt dessen Jahr erst nach dem späteren in die Liste, denn sein Eintrag geht erst nach der Korrektur; bisher stand es dort und ließ sich nie löschen. Pendelt eine solche Kette mehrmals über Neujahr, halten sich zwei Jahre gegenseitig fest; das löst #1044. Eine Einschränkung bleibt: Ein Eintrag, der erst nach dem Löschen in ein gelöschtes Jahr kommt, auch einer, der während des Löschens auf die Audit-Kette wartet, lässt sich bisher nicht mehr löschen, weil das Jahr nur eine Zeile im Protokoll bekommt (#1043); fällig wird das erste Lohnjahr einer neuen Installation frühestens 2035. Löschkonzept, Fristen, Verzeichnis, Auskunft und der Hinweis unter „Zum Löschen fällig“ sagen es so.
- Ein Regiebericht zu einem Auftrag an einer PV-Anlage oder einem Speicher trägt jetzt die Erklärung des Kunden zum Nullsteuersatz nach Abschnitt 12.18 Abs. 6 UStAE, über der Unterschrift und im PDF (#1046). Ohne Angebot und Auftragsbestätigung, etwa beim Tausch eines Wechselrichters nach einem Anruf, trug bisher kein Beleg sie, und der Betrieb musste sie außerhalb von OpenGewerk einholen. Weil auf der Baustelle niemand einen Steuersatz wählt, gilt der Satz für die Positionen, die das Büro mit der Rechnung zu 0 % abrechnet. Die Unterschrift hält fest, ob der Kunde die Erklärung abgegeben hat, und das Büro sieht es an ihr. Ein Gerät mit der vorherigen Fassung zeigt sie nicht; seine Unterschrift kommt weiter an und trägt dann keine.
- Ein Angebot und eine Auftragsbestätigung mit Positionen zu 0 % tragen jetzt die Erklärung des Kunden nach Abschnitt 12.18 Abs. 6 UStAE (#1025): dass er Betreiber der Photovoltaikanlage ist und dass sie bei einer Wohnung oder einem Gebäude für dem Gemeinwohl dienende Tätigkeiten liegt oder laut Marktstammdatenregister höchstens 30 kW (peak) hat. Den Nachweis für den Nullsteuersatz führt der Betrieb, und diese Erklärung reicht dafür. Sie darf im Vertrag stehen, und der Kunde gibt sie mit der Annahme des Angebots oder mit seinem Auftrag ab. Bisher hielt OpenGewerk keine fest. Einschränkung: Ein Auftrag ohne Angebot und ohne Auftragsbestätigung, etwa ein Serviceauftrag über einen Regiebericht, trägt die Erklärung noch auf keinem Beleg (#1046).
- Läuft die Zeit ab, die eine Nachricht beim Mailserver hat (zwei Minuten), endet jetzt auch die Verbindung zu ihm (#1036). Bisher gab nur der Postausgang das Warten auf, und nodemailer übertrug im Hintergrund weiter: Nahm ein langsamer Mailserver die Nachricht danach doch noch an, war sie zugestellt, galt aber als nicht verschickt und ging beim nächsten Versuch ein zweites Mal hinaus, und eine PDF-Rechnung konnte ihn noch nach dem Ende des Übergangs nach § 27 Abs. 38 UStG erreichen. nodemailer steht dafür auf 10.6.1 statt 10.2.1; seit 10.5.0 lässt sich eine Nachricht mit einem `AbortSignal` abbrechen, und ihre Verbindung endet dabei. Einschränkung: Was OpenGewerk vor dem Ablauf schon abgeschickt hat, holt der Abbruch nicht zurück. Ist die Nachricht ganz abgeschickt und fehlt nur noch die Antwort des Mailservers, kann er sie trotzdem annehmen, auch wenn sie erst danach bei ihm ankommt; eine Nachricht von einigen hundert Kilobyte ist meist schon kurz nach dem Beginn der Übertragung ganz abgeschickt. Das lässt SMTP selbst offen, und der nächste Versuch schickt sie dann ein zweites Mal.
- Eine Rechnung trägt beim Festschreiben den Tag ihrer Ausstellung als Belegdatum (#1039). Bisher behielt sie das Datum ihres Entwurfs, auch wenn sie Tage später festgeschrieben wurde oder der Entwurf einen Tag voraus nannte, obwohl eine Rechnung ihr Ausstellungsdatum angibt (§ 14 Abs. 4 Satz 1 Nr. 3 UStG). Zahlungsziel, Angabe zur Ist-Versteuerung und, ohne Leistungszeitraum, der Steuersatz richten sich nach diesem Tag. Der Schritt „Festschreiben“ im Büro nennt ihn vorher. Das gilt auch für eine Dauerrechnung, die ein Vorlauf an ihrer Frist vor ihrem Zeitraum entstehen lässt, ob das Büro sie festschreibt oder sie von selbst ausgestellt wird: Sie trug bisher den ersten Tag des Zeitraums, obwohl sie früher ausgestellt und verschickt war. Wofür sie ist, sagt der Leistungszeitraum, und ihr Steuersatz richtet sich seit #1017 nach ihm. Eine Rechnung, die ein Kunde in einer Fassung vor 0.6.3 unterschrieben hat, behält ihr Datum, denn was unterschrieben ist, ändert sich nicht. Eine Stornorechnung nimmt Datum, Nummer und Ausstellung jetzt aus einem Zeitpunkt; kurz vor Mitternacht trug sie sonst den Vortag ihrer Ausstellung. Angebote, Berichte und die übrigen Belege behalten ihr Datum.
- Ein Kunde ohne Wartungsvertrag bekommt als Bestandskunde nach § 7 Abs. 3 UWG erst dann Erinnerungen per E-Mail, wenn das Büro im Kundenformular bestätigt, dass er bei der Erhebung seiner Adresse auf sein Widerspruchsrecht hingewiesen wurde, am Tag unter „Seit“ (#1026). Nr. 4 verlangt den Hinweis bei der Erhebung und bei jeder Verwendung. Jede Erinnerung trug ihn, ob er bei der Erhebung gegeben war, hat OpenGewerk aber nicht gefragt. Gespeichert wird die Adresse, für die der Hinweis bestätigt ist, und er gilt nur, solange der Kunde diese Adresse hat: Eine neue Adresse braucht die Bestätigung neu, gleich auf welchem Gerät oder mit welcher Fassung sie eingetragen wird, und ebenso die alte, wenn der Kunde später zu ihr zurückkehrt. Wer schon als Bestandskunde eingetragen ist, hat die Bestätigung noch nicht: Die Kundenakte sagt „Hinweis bei der Erhebung nicht bestätigt“, und ohne Vertrag geht an ihn keine Erinnerung hinaus, bis das Büro den Haken setzt. Eine Erinnerung, die vorher fällig wird, kommt nicht nach: Wie bei einer Einwilligung, die erst später kommt, erinnert OpenGewerk je Fälligkeit einmal, und die Frist selbst bleibt im Büro sichtbar. Ein Betrieb, der so erinnert, bestätigt das nach dem Update bei den Kunden, bei denen der Hinweis gegeben wurde; dafür genügt der Haken allein. Im Formular ist der Haken gesetzt, solange die Adresse eingetragen ist, für die er bestätigt ist; ohne Adresse gibt es nichts zu bestätigen. Eine Bestätigung, die im Formular niemand am Haken geändert hat, geht nicht mit, auch wenn ein anderes Gerät sie geändert hat, während das Formular offen war. Eine nur anders geschriebene Adresse lässt sie stehen, eine neue nimmt sie zurück, auch wenn niemand den Haken anfasst. Das Kundenformular schickt beim Bearbeiten nur, was in ihm geändert wurde, gemessen am Stand beim Öffnen; eine Adresse, die ein anderes Gerät inzwischen geändert hat, setzt es nicht mehr zurück, und ein zweiter Versuch, nachdem die Tags gescheitert sind, schickt nur, was sich seit dem ersten geändert hat. Für die übrigen Formulare steht dasselbe als #1057. Eine Erinnerung, die schon im Postausgang wartet, geht nur hinaus, solange ihre Grundlage noch gilt und der Kunde die Adresse noch hat, an die sie geht; das trifft auch eine, die vor dem Update geschrieben wurde, eine an einen Kunden, der inzwischen abbestellt hat oder gelöscht ist, und eine zu einem Vertrag, der den Tag oder die Anlage nicht mehr umfasst. Die Rücknahme der Migration bricht ab, solange es eine Bestätigung gibt, auch wenn sie Anweisung für Anweisung eingespielt wird. Behoben ist dabei auch, dass sich der Tag unter „Seit“ seit #316 nicht allein ändern ließ: Das Büro schickt nur geänderte Felder, und die Route lehnte den Tag ohne die Grundlage ab; sie prüft jetzt gegen den gespeicherten Stand.
- Eine Erinnerung an eine Prüfung gehört nur zu einem Wartungsvertrag, der an ihrer Fälligkeit schon läuft (#1056). Bisher zählte auch einer, der erst danach beginnt: Die Erinnerung nannte ihn und ging auch an einen Kunden, den OpenGewerk ohne Vertrag nicht erinnern dürfte. Der Postausgang fragt dasselbe noch einmal vor dem Versand.
- Die Fristen des Löschkonzepts nach der fachlichen Abnahme (#1019, Feature-Gliederung v2.83). Das Objekt eines gelöschten Kunden bleibt mit Anlagen und Protokollen dreißig statt zehn Jahre nach dem jüngsten Protokoll oder einem späteren abgeschlossenen Auftrag dort: § 199 Abs. 3 Satz 1 Nr. 1 BGB zählt die zehn Jahre ab dem Schaden, nicht ab der Prüfung, und ein Brand 15 Jahre danach ließ den Anspruch bis ins 25. Jahr offen, der Nachweis aber war weg. Ein Auftrag ohne Protokoll nach dem letzten Protokoll zählte bisher nicht, obwohl auch aus ihm ein Anspruch kommen kann. Arbeitszeiten, Rufbereitschaft und Urlaub eines Jahres bleiben als Lohnbelege acht statt sechs Jahre, ein unterschriebener Regiebericht als Teil des Belegs der Rechnung, die ihn nennt, ebenso. Die Bestätigung vor dem Löschen eines Jahres, der Schalter auf automatisch, die Tafel der Fristen und das Löschkonzept nennen dazu § 28f Abs. 1 SGB IV: Lohnunterlagen eines Jahres, das die Rentenversicherung noch nicht geprüft hat, bleiben bis zum Ende des Jahres nach ihrer Prüfung.
- Fundstellen und Notizen der Regelpakete nach der fachlichen Abnahme (#1020, #731). Die Fristen der VOB/B gelten ab der VOB/B 2002 (29.10.2002), weil die Fassung 2000 andere hatte. Die Grenzwerte der Erstprüfung nennen DIN EN 60898-1 (VDE 0641-11) in der geltenden Ausgabe 2025-08 statt der zurückgezogenen von 2020-11, dazu Abschnitt und Tabelle in DIN EN 61008-1 und 61009-1; eine Fundstelle mit Ausgabe gilt ab dem Monat dieser Ausgabe, und ein Protokoll von einem Tag davor nennt die Norm wie bisher ohne Ausgabe. Die 30 mA an einer Ladeeinrichtung stehen in 722.531.3.101, Tabelle 2 der IEC 62446-1 gilt bis 10 kWp, und der Hinweis zum Nullsatz nennt Wallbox, Wärmepumpe und Zählerschrank nach den BMF-Schreiben vom 27.02.2023 und 30.11.2023: ein Zählerschrank, der für die Anlage erweitert wird, geht zu 0 %, auch allein beauftragt. Warum: Jede Fundstelle soll dahin führen, wo der Wert steht.
- Der Hinweis am Wartungsvertrag nach § 309 Nr. 9 BGB sucht die Fassung am späteren von Angebotsdatum und Vertragsbeginn (#1020). Art. 229 § 60 EGBGB knüpft an den Vertragsschluss, und der liegt nach dem Angebot; nach dem Beginn allein bekam ein Vertrag, der vor dem 01.03.2022 begann und danach geschlossen wurde, die alte Fassung.
- Die Zustimmung des Netzbetreibers zu Wallboxen sagt in Anmeldung und Förderunterlagen, dass das Gesetz je Netzanschluss zählt und OpenGewerk je Objekt (#1020): „nötig“ gilt, sofern die Wallboxen am selben Netzanschluss hängen, „nicht nötig“, sofern dort keine weitere Ladeeinrichtung hängt.
- Die Aufforderung zur Abnahme sagt einer Verbraucherin auch, dass sie nach der Abnahme einen Mangel beweisen muss (#1027, § 640 Abs. 2 Satz 2 BGB). Ein Mangel, der in der Gewährleistung gemeldet wurde, sagt dazu, dass Verhandlungen die Verjährung hemmen und nach VOB/B eine schriftliche Rüge, die vor dem Ende der Gewährleistung zugeht, zwei Jahre eigene Frist gibt, damit niemand einen solchen Anspruch zu früh für verjährt hält.
- Teil A der technischen und organisatorischen Maßnahmen, Löschkonzept und Verzeichnis sagen, dass eine Sitzung spätestens zwölf Stunden und ein Gerät dreißig Tage nach der letzten Nutzung endet, und Teil A, dass eine Sicherung nur mit eingetragenem Schlüssel verschlüsselt ist (#1028). Vorher stand dort, sie sei es immer.
- Ist der letzte Tag eines Zugangs vorbei, enden seine Sitzungen im Betrieb und sein offener Arbeitsabschnitt dort; der Lauf über die Sitzungen nimmt sie mit (#1030). Bisher lehnte der Server zwar jede Anfrage in den Betrieb ab, die Sitzung blieb aber, verlängerte sich sogar bei den abgelehnten Anfragen, und das Protokoll des Betriebs sagte weiter, die Person arbeite noch. Der Abschnitt endet um Mitternacht nach dem letzten Tag, als der Zugang endete, mit dem Grund „Von selbst, letzter Tag des Zugangs vorbei“, auch einer, den eine frühere Fassung offen ließ oder dessen Sitzung schon weg ist. Lief die Sitzung schon vor dem Ende des Zugangs ab, endet ihr Abschnitt zu ihrem Ablauf; es zählt, was zuerst kam, auch wenn die Sitzung vor dem nächsten Lauf auf anderem Weg geht: beim Abmelden, beim Wechsel in einen anderen Betrieb, wenn die Person oder das Büro ein Gerät abmeldet, mit einem neuen Passwort, auch über die Kommandozeile, einem aufgegebenen oder neu eingerichteten Faktor, einer Sperre, dem Entfernen der Daten des Zugangs oder wenn better-auth sie nach ihrem Ablauf löscht. Ein Gerät, das schon abgelaufen war, als es abgemeldet wird, beendet seinen Abschnitt zu seinem Ablauf und als abgelaufen, auch ohne letzten Tag. Wird der letzte Tag verschoben, während der Lauf läuft, zählt, wer den Zugang zuerst sperrt: Ist die Verschiebung geschrieben, bevor der Lauf ihn sperrt, wartet der Lauf auf sie, und Sitzungen und Abschnitt bleiben; sperrt der Lauf zuerst, wartet die Verschiebung bis zu seinem Commit, der Abschnitt endet mit dem bis dahin abgelaufenen Zugang, die Sitzungen gehen danach, und der Zugang gilt wieder. Scheitert das Schließen, schließt der nächste Lauf den Abschnitt so, wie er enden soll, statt ihn als verwaist zu nehmen; scheitert der Schritt in einem Betrieb, warten dort auch die abgelaufenen Sitzungen auf den nächsten Lauf, in den anderen Betrieben nicht. Eine Einschränkung bleibt: Geht eine Sitzung auf einem der Wege, die erst löschen und dann schließen (Abmelden, Gerät abmelden, neues Passwort und die übrigen oben), scheitert danach das Schließen und wird der Zugang vor dem nächsten Lauf verlängert, schließt der Lauf über die verwaisten Abschnitte einen solchen Abschnitt zu seiner Zeit und mit seinem Grund. Der Lauf selbst löscht die Sitzungen erst nach dem Commit, bei ihm kommt das nicht vor. Ebenso bleibt offen: Scheitert der Lauf, bevor er einen Abschnitt geschlossen hat, und wird der Zugang vor dem nächsten verlängert, während seine Sitzung im Betrieb noch arbeitet, endet der Abschnitt erst mit ihr; genauer ginge es nur mit einem gespeicherten, ausstehenden Schließen. Scheitert vor einer Sperre oder dem Entfernen der Daten das Schließen mit dem Ende des Zugangs, gehen beide trotzdem durch, denn die Person muss draußen sein; der Abschnitt endet dann zu ihrer Zeit. Sitzungen derselben Person in einem anderen Betrieb bleiben, und eine Sitzung, deren Zugang im gewählten Betrieb abgelaufen ist, wird nicht mehr verlängert. Teil A der technischen und organisatorischen Maßnahmen sagt das jetzt so.
- Abmelden und das Abmelden eines Geräts löschen zuerst die Sitzung und schließen danach ihren Arbeitsabschnitt (#1031). Bisher war es umgekehrt: Scheiterte das Löschen, arbeitete die Sitzung weiter, und das Protokoll des Betriebs zeigte für sie keinen offenen Abschnitt mehr. Scheitert jetzt das Schließen, gelingt die Abmeldung trotzdem, und der Lauf über die Sitzungen findet den Abschnitt als verwaist und schließt ihn. Ebenso beim Wechsel in einen anderen Betrieb: Scheitert dort das Schließen des Abschnitts im ersten, antwortet der Wechsel nicht mehr mit einem Fehler, während die Sitzung schon im zweiten arbeitet, und der Lauf schließt einen Abschnitt, dessen Sitzung inzwischen woanders arbeitet, mit dem Grund des Wechsels; kommt sie vorher zurück, schließt ihn der Wechsel zurück. Bisher blieb er offen, bis die Sitzung endete. Eine Einschränkung bleibt: Scheitert das Schließen schon beim Wegwechsel, endet der alte Abschnitt erst mit dem Lauf oder dem Rückwechsel, nicht zur Zeit des Wegwechsels, und scheitert es auch beim Rückwechsel, bleibt er offen, bis die Sitzung endet; dafür müsste ein ausstehendes Schließen gespeichert werden.
- Sitzungen, die erst beim Schreiben eines neuen Passworts gehen, etwa eine, die sich angemeldet hat, nachdem better-auth die übrigen gelöscht hatte, schließen ihren Arbeitsabschnitt jetzt unter „Passwort geändert“ oder „Passwort zurückgesetzt“ und im Namen der Person, eine schon abgelaufene als abgelaufen, gemessen am Moment, in dem das Passwort sie löscht (#1034). Bisher blieb er offen, bis der Lauf ihn als verwaist mit falschem Grund und falscher Zeit schloss.
- Eine abgelaufene Sitzung geht mit Netzadresse, Browser und Gerät spätestens einen Tag danach; ein Lauf räumt jede Stunde auf (#1029). Bisher blieb ihre Zeile, bis dasselbe Cookie wiederkam oder Passwort, Sperre oder Konto sie mitnahmen, obwohl das Löschkonzept zusagte, sie gehe von selbst. Ihr Arbeitsabschnitt im Betrieb endet zu dem Zeitpunkt, an dem sie ablief, auch wenn better-auth sie beim nächsten Aufruf selbst löscht; bis dahin blieb er offen, und das Protokoll des Betriebs sagte, die Person arbeite noch. Abschnitte, die eine frühere Fassung so offen ließ, schließt der erste Lauf nach dem Update zu seinem eigenen Zeitpunkt, weil der wahre nicht mehr bekannt ist. Der Lauf arbeitet in Runden von höchstens tausend Sitzungen, damit auch ein großer Rückstand in einem Durchgang geht. Eine abgelaufene Sitzung verlängert weder eine Anfrage noch die Wahl des Betriebs, auch wenn sie die Sitzung einen Augenblick vor dem Ablauf gelesen haben; es entscheidet die Uhr der Datenbank im Moment des Schreibens. Beendet das Einrichten der App oder eine Rücknahme der Zugangsdaten eine Sitzung, endet ihr Abschnitt sofort, mit diesem Grund im Protokoll; bisher blieb er offen. Richtet jemand die App in einer Sitzung ein, die schon im Betrieb arbeitet, bekommt die Sitzung, die an ihre Stelle tritt, einen eigenen Abschnitt, aber nur, solange der Zugang dort noch gilt. Ein neues Passwort, ob von der Person, über den Link oder über die Kommandozeile, schließt die Abschnitte seiner Sitzungen sofort, mit seinem Grund und, wo die Person es gesetzt hat, in ihrem Namen. Scheitert dabei das Schließen, nachdem die Sitzungen schon gelöscht sind, gelingt der Vorgang trotzdem, der Server schreibt es in sein Log, und der nächste Lauf schließt die Abschnitte. Trifft ein Lauf genau das Fenster zwischen dem Löschen der Sitzungen und dem Schließen ihrer Abschnitte durch einen anderen Weg, steht ein solcher Abschnitt mit dem Grund des Laufs im Protokoll; er endet trotzdem. Eine andere Anwendung auf dem Fundament startet den Lauf selbst, wie die Bereinigung der E-Mail-Adressen.
- Der Steuersatz einer Rechnung richtet sich nach dem Tag der Leistung, nicht nach dem Belegdatum (#1017): dem Ende des Leistungszeitraums, dem Tag der Leistung oder, ohne beides, dem Belegdatum. § 27 Abs. 1 Satz 1 UStG wendet eine Änderung auf Umsätze an, die ab ihrem Inkrafttreten ausgeführt werden; Arbeit vom Juni 2020, abgerechnet im Juli 2020, kam bisher auf 16 statt 19 Prozent. Heute ist keine Änderung der Sätze angekündigt, eine Rechnung von heute ändert sich also nicht. Die Summen eines Belegs (`GET /documents/:id/totals`) antworten für einen Tag, den die Regeln nicht kennen, mit 422 und deren Satz statt mit 500, wie das Ausstellen. Eine Einschränkung bleibt: Büro und Baustelle rechnen die Summen eines ausgestellten Belegs weiter aus seinen Positionen, und bei einem Beleg, der vor diesem Update mit Leistung und Belegdatum in verschiedenen Zeiträumen der Steuersätze ausgestellt wurde, kann die Anzeige vom ausgestellten PDF abweichen, das gilt. Seit 2021 gelten dieselben Sätze; dass ausgestellte Belege ihre festgeschriebenen Summen zeigen, steht in #1035.
- Eine Dauerrechnung trägt den Tag, an dem sie entsteht, als Ausstellungsdatum (#1017, § 14 Abs. 4 Satz 1 Nr. 3 UStG). Bisher trug sie den ersten Tag des Zeitraums, auch wenn sie nach einem Ausfall Tage später entstand. Ihr Steuersatz ist der vom Ende des Zeitraums. Ändert sich ein Satz innerhalb eines Zeitraums, reicht das nicht für jeden Fall: eine schon ausgestellte Dauerrechnung wäre zu berichtigen, und eine Pauschale für eine einzelne Wartung nähme den Satz vom Tag der Wartung. Heute ist keine Änderung angekündigt; das steht in #1037.
- Die E-Rechnung einer Schlussrechnung nennt je Abschlagsrechnung, was sie absetzt, Entgelt und Umsatzsteuer, als Hinweis (#1018). § 14 Abs. 5 Satz 2 UStG verlangt beides, und die Steuer stand bisher nur in der Summe je Satz.
- Der Postausgang schickt eine Rechnung, die als PDF ohne E-Rechnung gehen sollte, nicht mehr nach dem Ende des Übergangs (#1018). § 27 Abs. 38 UStG fragt, wann eine Rechnung übermittelt wird; angefordert am 31.12.2026 um 23:50 und um 00:10 verschickt, wäre sie zu spät gewesen. Die Nachricht wird mit dem Grund aufgegeben. Geprüft wird für den Tag, an dem sie den Mailserver spätestens erreicht, zwanzig Minuten nach der Prüfung, einmal vor dem Erzeugen des PDFs und einmal danach: in den letzten zwanzig Minuten des Übergangs geht eine solche Nachricht nicht mehr hinaus, und ihr Grund sagt dann, dass der Übergang um Mitternacht endet; welche Angaben fehlen, nennt das Verschicken ab Mitternacht. Dafür wartet der Versand im Fundament höchstens 15 Sekunden auf die Auflösung des Namens des Mailservers und behandelt einen Resolver, der nicht antwortet, wie einen Namen, der sich nicht auflösen lässt; bisher wartete er ohne Grenze, und ein solcher Resolver hielt den Versand aller Betriebe an. Eine Einschränkung bleibt: Die zwei Minuten einer Nachricht beenden nur das Warten auf den Mailserver, nicht die Übertragung; nimmt ein Server, der jeden Schritt rechtzeitig beantwortet, die Nachricht erst danach an, kann sie ihn nach dem Ende des Übergangs erreichen. Das steht in #1036.
- Die Angabe „Versteuerung nach vereinnahmten Entgelten“ ab 2028 steht auch auf einer Rechnung nach § 13b UStG (#1018): § 14 Abs. 4 Satz 1 Nr. 6a knüpft an die Berechnung des Betriebs nach § 20, nicht an den Ausweis der Steuer.
- Die Sperre zwischen Sicherung und Rückspielen liegt ohne eigene Angabe neben dem Verzeichnis der Sicherungen (`BACKUP_STATUS_PATH`), und `compose.yaml` nennt sie in `BACKUP_LOCK_PATH`, damit sie auf dem Volume bleibt, wenn ein Lauf das Verzeichnis umlenkt (#1015). Warum: Bisher lag sie fest unter `/var/lib/opengewerk/backup-status`. Die Skripte gehören aber allen Anwendungen, und eine, die das Volume woanders einhängt, hätte damit keine Sicherung und kein Rückspielen mehr machen können.
- Nach einem Rückspielen, das nicht durchlief, startet `sh docker/start.sh` weder die Anwendung noch die nächtliche Sicherung (#1012). Ist die Rolle der Anwendung nach den Migrationen noch gesperrt, ohne den Vermerk eines Rückspielens, das auf die Migrationen wartet, bricht der Start ab und sagt, warum; ebenso, wenn sich das nicht prüfen lässt. `backup.sh` sichert nichts, solange die Anwendung ausgesperrt ist, nachts wie von Hand. Sicherung und Rückspielen schließen sich außerdem über eine Sperre auf `.running` im Volume `backup-status` aus: Jede Sicherung hält sie geteilt, `restore.sh` allein, bevor es etwas ändert; läuft eine Sicherung, lehnt das Rückspielen ab, und während es läuft, beginnt keine. Läuft schon ein anderes Rückspielen, lehnt ein zweites ebenso ab, sagt das und schickt niemanden zu `sh docker/start.sh`, das sonst die Migrationen auf der Datenbank des anderen ausführen würde. Wartete ein früheres Rückspielen auf die Migrationen, nimmt `restore.sh` dessen Vermerk gleich nach dem Aussperren von der Rolle und schreibt ihn nur zurück, wenn der Lauf scheitert, bevor die Datenbank ersetzt ist; bisher entfernte es ihn erst beim Abbruch, und scheiterte das an derselben Verbindung, hätte `start.sh` auf dem halben Stand die Anmeldung zurückgegeben. Ein neuer Schritt in „Sicherung und Rückspielen“ prüft Start und Sicherung bei gesperrter Anwendung an einem laufenden Stapel, und der Schritt des Rückspielens prüft jetzt, dass ein Lauf den Satz zum Aussperren ausgibt, nach dem die Prüfungen der abgelehnten Läufe suchen. Warum: Startete jemand die Instanz nach einem halben Rückspielen trotzdem, sicherte die nächtliche Sicherung die Datenbank aus dem Archiv zusammen mit dem unvollständigen Dateispeicher. Das wurde die neueste Sicherung, genau die, die `restore.sh latest` danach nimmt, und ihre Prüfungen gingen durch. Dasselbe konnte eine Sicherung von Hand anrichten, die schon lief, als das Rückspielen begann.
- Das Handbuch sagt für ein Rückspielen, das vor jeder Änderung abbricht, etwa an einer beschädigten Datei in der Sicherung, was gleich bleibt, nämlich Datenbank und Dateispeicher, und dass Anwendung und nächtliche Sicherung angehalten sind; es nennt auch, was dann zu tun ist (#1010). `restore.sh` sagt das ebenso am Ende jedes Laufs, der vor dem Aussperren mit einem Fehler endet, mit `sh docker/start.sh` als Weg zurück, außer neben einem anderen Rückspielen (#1012); hat ein früheres Rückspielen die Anwendung ausgesperrt, weil es nicht durchlief, gilt dessen Meldung, und gestartet wird erst nach einem Rückspielen, das durchläuft. Warum: Es sagte „dann bleibt alles, wie es war“. Wegen `&&` startete aber niemand die Instanz wieder, sie stand still, und die nächtliche Sicherung lief nicht, bis es jemand merkte.
- Ein Lauf von Hand im Dienst `backup`, ob Sicherung, Rückspielen oder Prüfen, endet beim Anhalten mit `docker stop` so sauber wie mit Strg+C (#1007). Der Dienst läuft unter einem Init (`init: true` mit `TINI_KILL_PROCESS_GROUP`), das das Signal an jeden Prozess des Laufs gibt, und Docker wartet bis zu zwei Minuten. `backup.sh` räumt dann auf wie im Zeitplan, `verify.sh` löscht die ausgepackten Ketten. `restore.sh` und `verify.sh` fangen HUP, INT und TERM jetzt selbst ab und enden, sobald der laufende Schritt vorbei ist; ein zweites Signal bricht das Aufräumen nicht mehr ab. Die Anmeldung der Anwendung gibt `restore.sh` dabei aus einer eigenen Sitzung zurück, denn `psql` nimmt seine Anweisung bei einem SIGINT auch dann zurück, wenn das Signal ignoriert wird. Scheitert das Zurückgeben trotzdem, etwa an der Verbindung, sagt der Lauf das jetzt, nennt den Befehl, der die Anmeldung zurückgibt, und endet mit einem Fehler; bisher blieb die Anwendung dann ohne ein Wort ausgesperrt. Nur während des Einspielens merkt sich `restore.sh` das Signal bloß: Ein abgebrochenes Einspielen fragt die Datenbank noch, wie die Transaktion ausging, und der Lauf endet dann auf demselben Weg wie bei jedem anderen Fehler. Ab dem Einspielen gilt die Datenbank dabei als ersetzt, bis die Datenbank den Abbruch bestätigt oder die Transaktion nie begann; ein Anhalten zwischen dem Ende des Einspielens und der nächsten Zeile gibt der Anwendung die Anmeldung also nicht zurück. Die Nummer der Transaktion liest `sed` jetzt allein, ohne Pipe: Scheitert das Nachschlagen, bleibt die Anwendung ausgesperrt. Bisher zählte nur der Status von `head` am Ende der Pipe, und ein `sed`, das ein zweites Strg+C beendet hatte, galt als Transaktion, die nie begann. Warum: `docker stop` erreichte nur den ersten Prozess, und der sah das Signal erst nach dem laufenden Schritt, etwa `pg_dump` oder dem Einspielen. Dauerte der länger als zehn Sekunden, beendete das KILL nach der Frist den Lauf ohne Aufräumen.
- `restore.sh` prüft den Dateispeicher, bevor es die Datenbank anfasst (#1000). Es packt beide Teile in einen Ordner im Container aus, nimmt dort heraus, was keine Datei des Speichers ist, und prüft jede übrige gegen ihren Hash. Passt eine nicht, bricht es ab, bevor es die Anwendung aussperrt, und Datenbank und Dateispeicher bleiben, wie sie waren. Erst nach der Datenbank kommt der geprüfte Stand in den Speicher. Im Container braucht das kurz etwa doppelt so viel Platz wie der Dateispeicher. Warum: Bisher kam die Prüfung der Hashes erst nach dem Import der Datenbank. Eine beschädigte Datei im Archiv, etwa von einer Platte, die beim Packen des ersten Teils einen Fehler hatte, brach das Rückspielen dann ab, und die Datenbank war schon die aus dem Archiv, der Speicher aber unvollständig.
- `docker/setup.sh` und `docker/start.sh` lesen `TRUSTED_ORIGINS` wie Docker Compose (#996): Steht die Variable in der Umgebung der Shell, gilt dieser Wert vor der `.env`, und ein Windows-Zeilenende gehört nicht zur Adresse. Eine `.env`, die Compose anders liest als die Skripte, nimmt `setup.sh` nicht mehr an, und weil `start.sh` es aufruft, startet die Instanz damit nicht. Das gilt für `export` vor einem Namen, ein Leerzeichen vor dem `=`, eine Zeile ohne `=`, einen Wert, der nicht mit einem sichtbaren Zeichen aus ASCII beginnt (Compose überspringt dort neben dem Leerzeichen auch andere, etwa ein geschütztes Leerzeichen; ein Umlaut am Anfang steht deshalb in Anführungszeichen), einen Wert in Anführungszeichen, der nicht auf seiner Zeile endet oder einen `\` enthält, Text hinter dem schließenden Anführungszeichen außer einem Kommentar, eine Byte Order Mark am Anfang der Datei, ein Nullbyte und einen Namen, der zweimal dasteht. `TRUSTED_ORIGINS` selbst steht dort nur mit den Adressen und Kommas dazwischen, ohne Anführungszeichen, Leerzeichen, Kommentar oder `$`, denn nur dann ist der Text in der Datei der Wert, den Compose nimmt. `OPENGEWERK_VERSION` enthält nur die Fassung, auf Wunsch in Anführungszeichen und mit einem Kommentar dahinter, aber ohne `$` und ohne Tabulator, denn `start.sh` liest auch die Fassung aus ihrer Zeile und holte sonst eine andere als die, die Compose startet (#1001). Die Meldung nennt die Nummer der Zeile, beim Nullbyte nur die Datei, und was zu ändern ist, nie einen Wert, und die Datei bleibt, wie sie war. Wer die `.env` so von Hand geschrieben hat, bringt die Zeile vor dem Update in diese Form; steht ein Name zweimal da, bleibt die letzte Zeile, denn mit ihrem Wert läuft die Instanz bisher. Die Rückfrage nach der Adresse nimmt nur noch eine; weitere kommen danach von Hand dazu, durch Komma getrennt. Ist `TRUSTED_ORIGINS` in der Umgebung leer oder die Beispieladresse, bricht `setup.sh` ab, statt nach einer Adresse zu fragen, die dann doch nicht gälte. Warum: Bisher nahmen beide Skripte die erste Zeile mit `TRUSTED_ORIGINS=` so, wie sie dastand. Stand der Schlüssel zweimal da, in der Umgebung oder in Anführungszeichen, nannte `start.sh` hinter "Im Browser:" eine andere Adresse als die, mit der die Anwendung läuft, und `setup.sh` fragte womöglich nicht nach einer Adresse, obwohl der Wert, den Compose nimmt, leer war.
- Wird der Dienst `backup-schedule` angehalten, während eine geplante Sicherung läuft (`docker stop`, `docker compose down`, ein Update), räumt die Sicherung vorher auf (#1004). `schedule.sh` fängt das Signal zum Anhalten ab, gibt TERM an ihre Prozessgruppe weiter, wartet, bis sie fertig ist, und endet dann; der Dienst hat dafür zwei Minuten statt zehn Sekunden. In der Pause zwischen zwei Prüfungen endet `schedule.sh` sofort. Räumt eine Sicherung schon auf, etwa nach einem eigenen Fehler, bricht ein weiteres Signal das Aufräumen nicht mehr ab. Für eine Sicherung von Hand im Dienst `backup` gilt das seit #1007 ebenso. Warum: `schedule.sh` läuft als erster Prozess seines Containers, und ohne Trap verwarf der Kernel das Signal zum Anhalten. Das KILL nach der Frist beendete die Sicherung dann, bevor sie aufräumen konnte, und die verborgene Datei auf dem Ziel und die Teile im Container blieben liegen.
- Eine Sicherung endet spätestens zwölf Stunden nach ihrem Start, mit allem, was sie gestartet hat (#999). Ein Wächter schickt dann TERM an ihre Prozessgruppe, `pg_dump`, `tar` und `age` enden, und die Sicherung räumt auf wie nach jedem anderen Fehler: kein Archiv, keine versteckte Datei auf dem Ziel, keine Teile im Container. Lässt sich ihre Laufzeit nicht mehr messen, endet sie ebenso. Dafür braucht die Sicherung eine eigene Prozessgruppe. `schedule.sh` startet sie deshalb mit `setsid`, und eine mit `docker compose --profile backup run --rm backup backup.sh` gestartete hat als erster Prozess ihres Containers ohnehin eine. Ruft ein eigenes Skript `backup.sh` in einem Container auf, gilt dort weiter nur die Grenze für das Lesen des Dateispeichers, denn das TERM träfe auch das Skript. Antwortet das Ziel auch beim Aufräumen nicht mehr, gibt die Sicherung dort nach spätestens 35 Sekunden auf. Lässt sich eine Datei auf dem Ziel nicht entfernen, aus diesem oder einem anderen Grund, etwa weil das Ziel nur noch lesbar ist, nennt die Sicherung sie, und sie bleibt liegen: die versteckte Datei oder, wenn die Sicherung erst nach dem Umbenennen scheiterte, das Archiv. Ein Prozess, der im Kernel ununterbrechbar auf ein Laufwerk wartet, etwa beim Zurückschreiben auf ein NFS-Laufwerk mit `hard`, das nicht mehr antwortet, endet weder mit TERM noch mit KILL; dann endet die Sicherung erst, wenn das Laufwerk wieder antwortet. Warum: Blieb `pg_dump` etwa hinter einer Sperre hängen oder das Schreiben aufs Sicherungsziel, wartete die Sicherung ohne Ende, und `schedule.sh`, das auf sie wartet, machte in keiner Nacht danach eine neue.
- `schedule.sh` fragt die Uhrzeit der Sicherung mit Grenzen für Sperre (30 Sekunden), Abfrage (60 Sekunden) und Verbindung (30 Sekunden) und nimmt 02:30, wenn eine davon greift (#1003). Warum: Hielt jemand eine Sperre auf `instance_settings`, etwa eine Migration, die in ihrer Transaktion hängt, wartete der Zeitplan selbst ohne Ende und machte gar keine Sicherung mehr.
- Eine Sicherung sichert den Dateispeicher um die Datenbank herum: zuerst `storage.tar`, dann den Dump, dann in `storage-late.tar` jede Datei, die der Speicher jetzt hat und der erste Teil nicht; `restore.sh` spielt beide Teile zurück (#991). Warum: Bisher kam der Speicher erst nach dem Dump, und das tägliche Aufräumen konnte eine Datei, deren letzte Zeile gleich nach dem Dump ging, dazwischen herausnehmen; das Archiv nannte sie dann im Dump und hatte sie nicht. Ein Archiv von vorher hat keinen zweiten Teil und geht zurück wie bisher. Welche Dateien in den zweiten Teil gehören, liest die Sicherung aus dem ersten und nicht aus einer Uhr. Er nimmt nur Dateien, deren Name der SHA-256 ihres Inhalts ist, und keine Links. Eine Datei, die gerade geschrieben wird oder während des Packens verschwindet, beendet die Sicherung nicht; jeder andere Fehler beim Lesen des Speichers beendet sie, ebenso eine Sicherung, die beim Ende des Lesens schon zwölf Stunden unterwegs ist, und ein Name im Speicher, der über mehrere Zeilen geht und so in der Liste des ersten Teils einen Eintrag vortäuschen könnte; ebenso ein Link, eine Pipe oder sonst etwas außer Dateien und Ordnern im ersten Teil, denn der Speicher legt so etwas nie an. Jedes `tar` und `find` über den Speicher endet spätestens mit diesen zwölf Stunden, denn eine Datei, die im falschen Moment gegen eine Pipe getauscht wird, ließe `tar` sonst für immer warten. Beim Rückspielen bleibt im Speicher nur, was dort hingehört: eine Datei, die nicht wie eine Datei des Speichers heißt oder nicht in den Ordnern liegt, in denen der Speicher sie sucht, nimmt `restore.sh` heraus und nennt jede, und eine Datei, deren Inhalt nicht zu ihrem Namen passt, kommt nicht in den Speicher.
- Der Test der Ansprechpartner wartet nach jedem Klick, der ein Formular öffnet, auf ein Element dieses Formulars, bevor er es benutzt (#992). Warum: Unter der Last der CI suchte er "Entfernen", bevor das Formular gezeichnet war, und wurde rot, ohne dass sich etwas geändert hatte.
- Eine Sicherung einer älteren Fassung geht in eine Datenbank einer neueren zurück, und ein gescheitertes
  Zurückspielen lässt die Datenbank, wie sie war (#988). Warum: `restore.sh` räumte mit `pg_restore --clean` auf, das
  nur verwirft, was im Dump steht. Was spätere Migrationen angelegt hatten, blieb stehen, und der Lauf brach mitten im
  Aufräumen ab, ohne Policies und Auslöser. Jetzt leert er alles, was dem Eigentümer gehört, und spielt den Dump in
  derselben Transaktion ein; `sh docker/start.sh` migriert danach auf die laufende Fassung. Bis dahin bleibt die
  Anwendung nach einer älteren Sicherung ausgesperrt, damit sie nicht auf dem älteren Schema arbeitet, und `start.sh`
  gibt ihr nach den Migrationen die Anmeldung zurück. Scheitert der Lauf erst nach der Datenbank, oder war die
  Anwendung schon von einem früheren, gescheiterten Lauf ausgesperrt, bleibt sie es, und die Meldung sagt das.
- Am Ende eines Zurückspielens nennt `restore.sh` `sh docker/start.sh` als nächsten Schritt (#987). Warum: Der
  Befehl `docker compose restart app` fand im Ordner der Installation keine `compose.yaml` und schlug fehl.
- Abschnitt 1.2 der Feature-Gliederung nennt das Löschen nach dem Löschkonzept unter den Aktionen der Fristen-Engine
  (v2.80), und der Kommentar über `deadlineActions` und der Name ihres Tests zählen nicht mehr vier (#979). Warum:
  Gebaut ist es seit #317, und das Konzept ist die verbindliche Quelle für den Funktionsumfang.
- Der Test des Regieberichts auf der Baustelle wartet nach jedem Schritt auf das, was der Schritt zeichnet, nach dem
  Text auch darauf, dass sein Formular zu ist (#982). Warum: Unter der Last der CI suchte er den nächsten Knopf, bevor
  er da oder frei war, und wurde rot, ohne dass sich etwas geändert hatte. Dazu prüft er auf der Seite für den Kunden
  auch „Weitere Arbeitszeit eintragen“ und „Eine Viertelstunde mehr“; die Prüfung nannte bisher nur den Knopf, den es
  nach der ersten Arbeitszeit nicht mehr gibt.
- `docs/entwicklung.md` beschreibt den Stand nach 0.8.0, wo sie bisher Erschienenes als kommend oder fehlend nannte
  (#978): die Arten und Aktionen der Fristen-Engine und die Bedingungen der Wiedervorlage, die Protokolle aus
  Abschnitt 5.1 mit der Frist der nächsten Prüfung, die Widerrufsbelehrung am Angebot, Material aus dem Lager im
  Regiebericht, die Plantafel, die Mails an Kunden und die Anlässe für Push, von denen Termin und Urlaub nur als Push
  kommen. Warum: Wer sich in den Code einliest, hielt sonst Gebautes für offen.

### Sicherheit

- Eine Datei im Dateispeicher, die eine kompromittierte Anwendung während der Sicherung gegen einen Link oder eine Pipe tauscht, bringt über das Rückspielen keinen fremden Inhalt mehr in den Speicher und hält die Sicherung nicht mehr für immer an (#995). Jedes `tar` und `find` über den Speicher endet spätestens mit der Grenze von zwölf Stunden, solange es nicht im Kernel auf ein Laufwerk wartet, das nicht mehr antwortet (siehe #999); der zweite Teil der Sicherung nimmt nur Dateien, deren Name der SHA-256 ihres Inhalts ist, und `restore.sh` nimmt alles heraus, was nicht wie eine Datei des Speichers heißt und dort liegt, wo der Speicher sie sucht; passt der Inhalt einer Datei nicht zu ihrem Namen, bricht es ab, bevor sie in den Speicher kommt. Warum: Das `tar` aus BusyBox sieht sich eine Datei an und öffnet sie danach, ohne Links abzulehnen; dazwischen ließ sie sich tauschen, etwa gegen `/proc/self/environ` mit dem Passwort der Datenbank, oder gegen eine Pipe, an der `tar` für immer wartete.
- `restore.sh` leert und füllt den Dateispeicher mit den Rechten seines Eigentümers, des Benutzers der Anwendung, statt als root, und ohne die Passwörter der Datenbank. Den geprüften Ordner liest root in seinem eigenen Arbeitsordner und gibt ihn als `tar` an den Eigentümer weiter, der ihn mit den Rechten aus dem Archiv auspackt; das `chown -R` danach entfällt, und Ordner, die das Archiv ohne Schreibrecht für den Eigentümer hält, bekommen es vorher. Dafür hat der Dienst `backup` die Capabilities `SETUID` und `SETGID`, dazu `KILL`, damit `docker stop` über das Init auch diese Schritte erreicht; ohne sie wartete der Lauf auf ein langes Leeren bis zum KILL am Ende der Frist. Bevor sich etwas ändert, lehnt `restore.sh` ab, wenn ihm `SETUID` oder `SETGID` fehlen und der Speicher nicht root gehört, wenn der Eigentümer in das Ziel der Sicherungen oder in `BACKUP_STATUS_PATH` schreiben darf, ausprobiert und nicht aus den Rechten abgelesen (scheitert die Probe aus einem anderen Grund als fehlendem Recht, etwa an einem vollen Ziel, wird ebenso abgelehnt), etwa auf einer Freigabe, die beim Einhängen ihm zugeordnet ist oder jeden Benutzer gleich behandelt, und wenn im Speicher ein Ordner liegt, den der Eigentümer nicht leeren darf, etwa einer, der nach einem halben Kopieren vor #1000 root gehört; die Meldung nennt dann die Befehle, die den Speicher seinem Eigentümer zurückgeben. Gehört der Speicher root, läuft alles wie bisher. `test-backup.sh` läuft in der CI mit den Capabilities des Dienstes. Die Haustechnik braucht beim Anheben des Submoduls dieselben Capabilities für ihren Dienst `backup`. Warum: Der dokumentierte Ablauf hält die Anwendung vor dem Rückspielen an, ob sie wirklich steht, sieht `restore.sh` aber nicht. Eine kompromittierte Anwendung, die weiterlief, konnte zwischen zwei Schritten einen Ordner gegen einen Link tauschen, und root folgte ihm aus dem Speicher hinaus. Löschen, Schreiben und `chown` trafen dann Dateien im Container der Sicherung, die Archive unter `BACKUP_PATH` etwa.

## [0.8.0] - 2026-11-17

Die achte Fassung bringt fast den ganzen Rest von Phase 2 und eine lange Reihe von Sicherheitskorrekturen. Neu sind
die Serviceaufträge mit Schnellerfassung und Abrechnung vor Ort, der Notdienst mit Rufbereitschaftsplan und
Zuschlägen, Wartungsverträge mit Intervall, Laufzeit und Kündigungsfrist samt Dauerrechnung, Erinnerungen an Kunden
zu Prüfungen und Wartungen und Bestätigungsmails zu Termin und Auftragseingang. Für den Vertrieb gibt es Leads mit
einer Pipeline, abgelehnte Angebote und den Verlauf am Kunden und am Objekt. Dazu kommen die Funktionen für den
Datenschutz: Kunden sperren und löschen, das Löschkonzept für Leads, Kunden, Objekte und Beschäftigte, Auskunft und
Datenexport je Person und das Verzeichnis der Verarbeitungstätigkeiten mit TOM und Löschkonzept als Dokumente. Wer
die Instanz betreibt, pflegt dort jetzt Impressum und Datenschutzhinweise.

Der Abschnitt „Sicherheit“ ist diesmal lang. Er schließt die Befunde aus einem Deep Scan von CodeRabbit vom
08.11.2026 und einige, die bei ihrer Behebung dazukamen; welche Fassungen betroffen waren, steht in den Advisories.
Die Migrationen 0120 bis 0150 laufen beim Start. Vor dem Update sollte jedes Gerät senden, was bei ihm wartet: Eine
Unterschrift, die noch mit der alten Prüfsumme wartet, kommt danach als Konflikt zurück und muss neu geleistet
werden. Nach dem Update holt jedes Gerät beim ersten Öffnen alles neu, weil seine Ablage aus 0.7.0 noch kein Konto nennt,
und zeigt ohne Netz bis dahin nichts von dem, was es vorher vom Server geholt hatte; was bei ihm noch wartet, und eine laufende Stoppuhr bleiben. Wer sich genau während
des Updates angemeldet hat, meldet sich noch einmal an. Wer die Datenbank nicht
über den mitgelieferten Stapel betreibt: Die Anwendung startet nicht, wenn ihre Rolle im Schema `public` anlegen
darf oder über eine Mitgliedschaft Superuser oder `BYPASSRLS` erreicht, und die Meldung im Log sagt, was zu ändern
ist.

Noch nicht dabei sind aus Phase 2 die Hilfe (#269) und der Import aus Messgeräten (#309), dazu DATANORM 5 (#455),
die Zuschlagsstaffel aus den Z-Sätzen (#798) und fünf Grenzwerte im Paket Elektro (#731). Vor dem produktiven Einsatz
stehen weiter die fachliche Abnahme der Regelpakete und Grenzwerte (#31) und der Praxistest der E-Rechnung bei einem
echten Empfänger (#133).

### Hinzugefügt

- Wer die Instanz betreibt, pflegt Impressum und Datenschutzhinweise der Instanz unter „Instanz verwalten“,
  „Rechtstexte“ (#619). Der Bildschirm kommt aus dem Fundament, die Handwerkersoftware bindet ihn in die Navigation
  ihres Bereichs der Instanz; die Seite unter /rechtliches nennt diesen Weg. Warum: Bisher konnte auf einer Instanz der
  Handwerkersoftware niemand ein Impressum hinterlegen, und der Fuß der Anmeldung zeigte keinen Link dazu.
- Die Prüfung eines Geräts nach DGUV Vorschrift 3 kennt Geräte mit Heizelementen und Anschlussleitungen über 1,5 mm²
  (#816, Migration 0147, Paket Elektro 0.12.0, Fassung 3 des Formulars). Am Gerät stehen, beide freiwillig, die
  Heizleistung in kW und der Querschnitt der Anschlussleitung in mm², im Büro und auf der Baustelle. Ein Gerät der
  Schutzklasse I mit Heizelementen wird beim Isolationswiderstand gegen 0,3 MΩ gemessen, und über 3,5 kW darf sein
  Schutzleiterstrom 1 mA je kW betragen, höchstens 10 mA. Über 3,5 kW ist ein solches Gerät nach der Quelle auch mit
  weniger als 0,3 MΩ einwandfrei, wenn der Schutzleiterstrom eingehalten ist; das Protokoll zeigt den Wert trotzdem
  als außerhalb, damit er auch ohne gemessenen Strom auffällt, und der Prüfer entscheidet im Ergebnis. Eine Leitung
  über 1,5 mm² mit Länge wird gegen ihren berechneten Widerstand gemessen, Länge durch Leitfähigkeit von Kupfer und
  Querschnitt, zuzüglich 0,1 Ω für den Übergang, höchstens 1 Ω wie in der Tabelle. Ohne Heizleistung bleibt es bei
  den strengeren Werten wie bisher. Ohne Querschnitt gilt wie bisher die Tabelle für 1,5 mm², die für eine dickere
  Leitung großzügiger ist als ihr berechneter Widerstand; wer den Querschnitt einträgt, misst eine solche Leitung nie
  großzügiger. Den Schutzleiterstrom je kW kennt erst Fassung 3; ein Entwurf, der vor dem Update in einer älteren
  Fassung begonnen wurde, misst ihn weiter gegen 3,5 mA. Ein unterschriebenes Protokoll hält die beiden Angaben mit
  fest (#954); eines, das vorher unterschrieben wurde, behält, womit es unterschrieben wurde. Das Löschen eines
  Objekts leert sie mit den übrigen Angaben des Geräts. Die Werte stehen im Regelpaket mit Fundstelle und gehen zur
  fachkundigen Abnahme in #31. Warum: Ein Heizlüfter mit 0,5 MΩ stand bisher als außerhalb des Grenzwerts im
  Protokoll, obwohl er in Ordnung ist. Das Fundament kennt dafür die Einheit `square_micrometres`.
- Ein Gerät des Verzeichnisses hat Dateien wie eine Anlage, und die Prüfung nach DGUV Vorschrift 3 hat in Fassung 2
  ihres Formulars ein Foto (#817, Migration 0143, Paket Elektro 0.11.0). Auf der Baustelle nimmt der Monteur im
  Ergebnis der Prüfung ein „Foto zum Mangel“ auf, auch ohne Netz; es liegt bei den Dateien des Geräts und lässt sich
  als Foto des Protokolls wählen; angeboten werden nur Bilder (JPEG, PNG, WebP), die das PDF auch zeigt. Ein
  unterschriebenes Protokoll zeigt das Foto auch in der Anwendung als Bild, in derselben Fassung und mit demselben
  Namen wie sein PDF, auch wenn die Datei danach aus den Akten entfernt wurde (#937). Im Büro zeigt die Seite des
  Geräts seine Dateien. Warum: Eine beschädigte Anschlussleitung ließ sich bisher nur in Worten festhalten, weil
  Dateien an Kunde, Objekt, Anlage oder Auftrag hingen, nicht an einem Gerät. Das PDF eines Prüfprotokolls zeigt jetzt
  das gewählte Foto selbst statt „bei den Dateien der Anlage“, bei Anlagen wie bei Geräten, für alle, die Dateien
  sehen dürfen; je Seite höchstens 20 Fotos und zusammen 6 MB, bei einer großen Seite entsprechend weniger, damit die
  Seite in eine Anfrage an den Renderer passt; ein Foto darüber nennt wie ein fehlendes nur seinen Ort. Ein
  unterschriebenes Protokoll zeigt die Fassung des Fotos, die der Server bei der Unterschrift hatte, mit ihrem
  Dateinamen (auf 120 Zeichen gekürzt), auch wenn die Datei danach umbenannt oder aus den Akten entfernt wird;
  umhängen lässt sie sich dann nicht mehr (#934); erst wenn sie endgültig gelöscht ist, nennt das PDF nur noch, wo das
  Foto lag. Hatte der Server bei der Unterschrift keine Fassung, nennt es dauerhaft nur den Ort, ebenso bei einer
  Datei, die im Speicher fehlt, statt den Druck abzubrechen. Mit der Löschung eines Objekts gehen auch die Dateien
  seiner Geräte; eine Datei, die zugleich ein anderes Objekt nennt, bleibt bei diesem, statt die Löschung abzubrechen,
  wie es bisher auch eine Datei an einer Anlage tat. Die Löschung eines Kunden nimmt wie bei Anlagen jede Datei mit,
  die ihn nennt. Prüfbericht je Objekt und die anderen Sammel-PDFs zeigen das Foto ebenso (#935).
- Jeder Push auf `main`, jeder Tag und jedes Löschen eines Zweigs wird nach Codeberg gespiegelt
  (codeberg.org/OpenGewerk), über einen Deploy Key nur für dieses Repository. Warum: der Code soll
  auch außerhalb von GitHub liegen; GitHub bleibt die Quelle, auf Codeberg wird nichts gepflegt.
- Die Demo zum Ausprobieren im Konzept (Meilenstein „Demo“, #857, #858, #859): Die Feature-Gliederung v2.77, Abschnitt 9, legt fest, was die Zugänge „Demo“ und „admin“ in zwei Betrieben dürfen, was der Server sperrt, wie die Demo jede volle Stunde zurückgesetzt wird und dass sie auf einem eigenen Server läuft; ADR 0017 legt sie als eigenes Abbild aus diesem Repository fest. Warum: Wer OpenGewerk kennenlernen will, soll es ansehen können, ohne es zu installieren, und keine Ausnahme der Demo darf eine Instanz mit echten Daten erreichen.

- Verzeichnis der Verarbeitungstätigkeiten, technische und organisatorische Maßnahmen und Löschkonzept als Dokumente (#319), nach der Feature-Gliederung v2.76, den Entscheidungen vom 05.11.2026 und den Tafeln aus Version 144 des Canvas: Unter „Einstellungen, Datenschutz“ steht je Dokument eine Karte, und jedes entsteht beim Herunterladen frisch als PDF; aufbewahrt wird keine Fassung. Das Verzeichnis nach Art. 30 DSGVO nennt nur die Tätigkeiten, die der Betrieb nutzt, abgelesen aus seinen Daten, je Tätigkeit mit Zweck, Rechtsgrundlage, betroffenen Personen, Daten, Empfängern und Löschung. Zweck und Rechtsgrundlage schlägt die Anwendung vor, bis der Inhaber sie auf der Seite „Verzeichnis der Verarbeitungstätigkeiten“ bestätigt oder ändert; dort trägt er auch ein, wer verantwortlich ist (vorgegeben aus dem Briefkopf), den Datenschutzbeauftragten, Verarbeitungen außerhalb von OpenGewerk und die Empfänger, die seitdem auch in jeder Auskunft nach #318 stehen. Die Maßnahmen sind Anlage 1 zum Vertrag zur Auftragsverarbeitung: Teil A aus der Vorlage `packages/server/templates/measures.md`, Teil B und die Unterauftragsverarbeiter aus dem neuen Bildschirm „Maßnahmen“ im Bereich der Instanz. Das Löschkonzept entsteht aus den Arten des Löschkonzepts, dem Regelpaket der Aufbewahrungsfristen mit Fundstelle und dem, was der Betrieb eingestellt hat. Die Karte der Maßnahmen verweist auf die Vorlage des Vertrags auf opengewerk.de, die nicht rechtlich geprüft ist. Neue Tabellen `processing_record_settings` und `processing_record_activities`, die nur beschreibt, wer den Betrieb führt (Migration 0134). Das Fundament bringt dafür `plainInMarkdown` und den Druck eines Dokuments aus Markdown mit. Warum: Ein Betrieb muss das Verzeichnis führen und die Maßnahmen seines Auftragsverarbeiters kennen, und vieles davon weiß die Anwendung besser als jemand, der es von Hand aufschreibt.

- Auskunft und Datenexport je Person (#318), nach der Feature-Gliederung v2.75 und den Entscheidungen vom 05.11.2026: Unter „Einstellungen, Datenschutz“ erfasst der Inhaber eine Auskunftsanfrage eines Kunden, Ansprechpartners, Leads oder Mitarbeiters mit dem Tag des Eingangs und dem Weg, gefunden über den Namen; eine Frist „Auskunft beantworten“ erinnert einen Monat danach, und der Bildschirm erinnert daran, die Identität des Fragenden zu prüfen. Die Auskunft kommt als ein ZIP: ein PDF nach Art. 15 DSGVO mit Zwecken, Empfängern, Speicherdauer, Rechten und Herkunft und allen Daten der Person in den Worten des Änderungsprotokolls, dieselben Daten als JSON-Datei nach Art. 20 und die gespeicherten Dateien. Was hineingehört, liest der Server aus dem Katalog der Personenbezüge und den Fremdschlüsseln der Datenbank; ein Test wird rot, wenn eine Tabelle mit Personenbezug keinen Weg in die Auskunft hat oder eine Spalte mit einem Schlüssel hinausginge. Namen der Mitarbeiter bleiben, Daten anderer Kunden und Betriebe nicht, von dem, was ein Mitarbeiter an fremden Datensätzen tat, nur dass und wann. Neues Recht `privacy.access` nur für den Inhaber, neue Tabelle `access_requests` (Migration 0133). Am Telefon zeigen Auskunfts- und Löschanfragen Karten statt einer zu breiten Tabelle. Warum: Fragt jemand, was der Betrieb über ihn gespeichert hat, muss der Betrieb innerhalb eines Monats vollständig antworten, und von Hand wäre das bei einem Kunden mit Jahren an Aufträgen kaum zu schaffen.

- Objekte gelöschter Kunden im Löschkonzept (#848), nach der Feature-Gliederung v2.74 und den Entscheidungen vom 04. und 05.11.2026: Unter „Einstellungen, Datenschutz“ schlägt der Löschlauf das Objekt eines gelöschten Kunden zehn Jahre nach dem jüngsten unterschriebenen Protokoll daran vor, an einer Anlage, einem Gerät des Verzeichnisses oder als Abnahme eines Auftrags dort; ohne Protokoll zählen die zehn Jahre ab dem letzten abgeschlossenen Auftrag am Objekt, ohne Auftrag geht es gleich mit dem Kunden. Ein Wartungsvertrag am Objekt, der nicht beendet ist, hält es. Mit dem Objekt gehen seine Anlagen samt Struktur und PV-Struktur, das Geräteverzeichnis, die Protokolle, Etiketten, Mängel samt Schritten, Zugänge mit ihren Spuren, Übergaben der PV-Dokumentation, Dateien und Fristen; was auf die Geräte reist, wird ganz geleert, die Fachwerte eingeschlossen, und als gelöscht markiert, und jeder Wert im Änderungsprotokoll wird geschwärzt. Die Frist steht im Regelpaket der Aufbewahrungsfristen (§ 199 Abs. 3 Satz 1 Nr. 1 BGB), die Schlösser in Migration 0132. Warum: Nach #845 blieben Objekt, Anlagen und Protokolle eines gelöschten Kunden als Nachweis stehen, aber ohne Ende; jetzt gehen sie, wenn kein Anspruch mehr kommen kann.

- Beschäftigte im Löschkonzept (#846), nach der Feature-Gliederung v2.73 und den Entscheidungen vom 04.11.2026: Unter „Einstellungen, Datenschutz“ schlägt der Löschlauf eine Krankheit zwölf Monate nach ihrem letzten Tag vor, die Arbeitszeiten, die Rufbereitschaft, den Urlaub und den Urlaubsanspruch eines Jahres einer Person sechs Jahre nach dem Ende des Jahres und die Akte einer ausgetretenen Person drei Jahre nach dem Ende ihres Austrittsjahres, sobald ihr Zugang geendet hat. Mit der Akte gehen die vereinbarte Arbeitszeit, die Qualifikationen samt Zertifikat, die Geräte des Zugangs und am Konto Anmeldung, Passkeys, zweiter Faktor und Adresse; ihr Name bleibt, solange noch Jahre der Person aufbewahrt werden, und geht mit dem letzten, dann auch am Konto, wenn es in keinem anderen Betrieb ist. Jeder Wert im Änderungsprotokoll wird geschwärzt; ein gelöschtes Jahr lässt jedes Gerät seine Arbeitszeiten und Rufbereitschaft neu holen. Die Regeln dazu stehen im Regelpaket der Aufbewahrungsfristen mit Fundstelle (§ 41 Abs. 1 Satz 9 EStG, § 167 Abs. 2 SGB IX, § 195 BGB), die Schlösser in Migration 0131. Eine Frist des Löschkonzepts zeigt die Liste der Fristen nur, wer ihre Art lesen darf, eine Krankheit also nur, wer Abwesenheiten pflegt; dafür kennt das Fundament die Regel `hiddenFrom` und `removeAccountName`. Warum: Ohne die Beschäftigten war das Löschkonzept unvollständig, und eine Krankheit ist ein Gesundheitsdatum, das nicht länger bleiben darf als nötig.
- Kunden sperren und löschen (#845), nach der Feature-Gliederung v2.72: In der Kundenakte erfasst das Büro eine Löschanfrage nach Art. 17 DSGVO mit dem Tag des Eingangs und dem Weg; eine Frist „Löschanfrage beantworten“ erinnert einen Monat danach. Unter „Einstellungen, Datenschutz“ beantwortet sie, wer den Betrieb führt: gelöscht wird ein Kunde, mit dem nichts mehr läuft, gesperrt einer, den noch Belege oder eine Gewährleistung halten. Ein gesperrter Kunde verschwindet mit allem, was an ihm hängt, aus Listen und von jedem Gerät und bekommt keine E-Mail mehr. Ohne Anfrage schlägt der Löschlauf einen Kunden vor, wenn kein Auftrag offen ist, kein Wartungsvertrag läuft, kein Beleg mehr aufzubewahren ist und keine Gewährleistung läuft, drei Jahre nach dem letzten Kontakt (die Dauer steht unter Fristen bei „Kunde löschen“). Gelöscht werden Name, Anschrift, Ansprechpartner, Verlauf, Belege mit ihren Dateien, Zahlungen, Aufgaben und die Dateien des Kunden; was auf die Geräte reist, wird geleert und als gelöscht markiert, damit jedes Gerät es beim Abgleich erfährt, und jeder Wert im Änderungsprotokoll wird geschwärzt. Objekt, Anlagen und Prüfprotokolle bleiben ohne Kundendaten stehen, bis das Löschkonzept sie mit ihrer eigenen Frist nimmt (#848), Aufträge als leere Hülle, weil Arbeitszeiten auf sie zeigen. Die Schlösser an festgeschriebenen Belegen öffnen sich dafür nur in der Transaktion, die die Zeile im Protokoll des Löschkonzepts schreibt (Migration 0130). Warum: Der Teil des Löschkonzepts, der die meisten Personendaten betrifft, und eine Anfrage nach Art. 17 braucht eine Antwort innerhalb eines Monats.
- Die Grundlage des Löschkonzepts (#317), nach der Feature-Gliederung v2.71: Unter „Einstellungen, Datenschutz“ steht, was zum Löschen fällig ist, zuerst die Leads, die nie Kunde wurden, zwölf Monate nach dem letzten Kontakt (die Dauer steht unter Fristen bei „Lead löschen“). Wer den Betrieb führt, bestätigt das Löschen oder stellt die Art auf automatisch; dann löscht der Lauf der Fristen in seinem Namen, solange er den Betrieb führt. Gelöscht wird wirklich, jeder Wert des Datensatzes im Änderungsprotokoll wird geschwärzt, und eine Zeile im Protokoll des Löschkonzepts sagt was, wann und von wem, ohne Namen. Dazu das Regelpaket der Aufbewahrungsfristen mit Fundstelle und Gültigkeit, Buchungsbelege und Rechnungen seit 2025 acht Jahre, und ein Katalog, welche Tabellen und Spalten Personenbezug haben, den ein Test gegen die Datenbank hält. Warum: Daten, die nicht mehr gebraucht werden, sind zu löschen, und das Löschen muss sich nachweisen lassen, ohne das Gelöschte wieder festzuhalten.
- Der Verlauf am Kunden und am Objekt (#313), nach der Feature-Gliederung v2.70: Notizen und Anrufe mit Richtung, Gesprächspartner und Inhalt, mit wer und wann, danach unveränderlich; daneben von allein die E-Mails, die der Kunde von OpenGewerk bekam, und die Termine seiner Aufträge, die kommenden oben. Neue Tabelle `communications` (Migration 0128), in die die Anwendung nur schreiben und nicht ändern darf. Warum: Was mit einem Kunden besprochen wurde, stand bisher nirgends, und wer anrief, wusste nicht, was der Kollege am Telefon zugesagt hatte.
- Ein Angebot lässt sich als abgelehnt markieren (#841), nach der Feature-Gliederung v2.69: am festgeschriebenen Angebot und Kostenvoranschlag, solange ihm nichts folgt, mit dem Tag und einem Grund, den das Büro weglassen darf, und wieder zurücknehmen. Ein abgelehntes Angebot steht nicht mehr in der Vertriebspipeline, seine Wiedervorlage entfällt, und es bekommt bis zur Rücknahme keinen Folgebeleg und keinen Wartungsvertrag. Neue Tabelle `offer_declines` (Migration 0127). Warum: Ein Angebot wird nicht storniert, und ohne die Markierung blieb ein abgelehntes für immer unter „Angebot“, mit einer Wiedervorlage, die immer wiederkam.
- Leads und Vertriebspipeline (#312), nach der Feature-Gliederung v2.68: Das Büro erfasst einen Lead mit Anliegen, Quelle und Stand der Qualifizierung, ohne dass ein Kunde entsteht, und macht ihn in einem Schritt zum Kunden mit Objekt; die Quelle bleibt am Kunden. Unter „Vertrieb“ steht die Pipeline von Lead über Angebot und Auftrag bis abgeschlossen, abgelesen aus den Belegen, mit der Wiedervorlage offener Angebote. Neue Tabelle `prospects`, die Spalte `customers.source` und die Rechte `prospect.read` und `prospect.write` für Inhaber und Büro (Migration 0126). Damit hält OpenGewerk fest, woher Kunden kommen und wie aus einer Anfrage ein Auftrag wird, was die Auswertungen in Phase 6 brauchen.
- Erinnerungen an Kunden zu Prüfungen und Wartungen (#316), nach der Feature-Gliederung v2.67 und den Tafeln aus
  Version 135 des Canvas: Rückt die Wiederholungsprüfung einer Anlage, die Prüfung der Geräte eines Objekts oder die
  Wartung aus einem Vertrag näher, bekommt der Kunde eine E-Mail mit der Bitte um einen Termin, aus dem neuen Text für
  E-Mails „Erinnerung an Prüfung oder Wartung“, einmal je Frist und Tag, die Geräte eines Objekts zusammen. Ohne
  E-Mail-Adresse entsteht eine Aufgabe, ihn anzurufen. Mit Wartungsvertrag gehört die Erinnerung zum Vertrag; ohne
  ihn braucht sie am Kunden eine Grundlage, eine Einwilligung oder Bestandskunde nach § 7 Abs. 3 UWG, und nennt dann
  den Widerruf oder das Widerspruchsrecht. Als Bestandskunde wird niemand angerufen, ein abbestellter Kunde bekommt
  keine Erinnerung mehr. Der Betrieb schaltet sie unter „E-Mail-Einstellungen“ ab einem Tag ein. Warum: Eine fällige
  Prüfung ist Arbeit, die der Kunde sonst vergisst, und ohne Einwilligung darf eine solche E-Mail nur unter den
  engen Voraussetzungen von § 7 UWG hinaus.
- Dauerrechnung zu Wartungsverträgen (#295), nach der Feature-Gliederung v2.66 und den Tafeln aus Version 132 des
  Canvas: Ein Wartungsvertrag mit Pauschale lässt sich je Wartung, monatlich, vierteljährlich oder jährlich abrechnen;
  die Pauschale gilt dann je Zeitraum. Am ersten Tag jedes Zeitraums legt die Frist „Rechnung eines
  Wartungsvertrags“ eine Dauerrechnung mit dem Zeitraum als Leistungszeitraum und der Pauschale als einer Position an,
  einmal je Vertrag und Zeitraum, auch nach einem Ausfall nachgeholt, auf den Beginn des Zeitraums datiert und damit
  mit dessen Steuersatz. Die erste eines Vertrags wartet als Entwurf; auf Wunsch schreibt OpenGewerk die folgenden
  ohne Zutun fest und schickt sie per E-Mail an den Kunden, als E-Rechnung, wo er sie braucht. Ein Zeitraum über das
  Ende des Vertrags hinaus bleibt Entwurf. Am Vertrag steht die Karte „Rechnungen“. Warum: Ein Wartungsvertrag mit
  monatlicher Zahlung braucht sonst jeden Monat jemanden im Büro, der an die Rechnung denkt.
- Wartungsverträge mit Intervall, Laufzeit und Kündigungsfrist (#294), nach der Feature-Gliederung v2.65 und den
  Tafeln aus Version 129 des Canvas: Aus einem festgeschriebenen Angebot entsteht über „Wartungsvertrag anlegen“ ein
  Vertrag mit eigener Nummer (WV-), Kunde und Objekt aus dem Angebot, den Anlagen des Objekts, den enthaltenen
  Leistungen aus seinen Positionen und der Summe als Pauschale. Er hält Beginn, erste Wartung, Intervall,
  Laufzeit, was danach geschieht (endet, verlängert sich um eine feste Zeit oder auf unbestimmte Zeit),
  Kündigungsfrist und Preis, als Pauschale je Wartung oder nach Aufwand. Rechtzeitig vor jeder Wartung legt die
  Frist „Wartung fällig“ einen Serviceauftrag mit den Anlagen und Leistungen an, einen je Vertrag und Tag, der auf
  der Plantafel unter „Ohne Termin“ mit dem Tag der Wartung als Vorschlag wartet; die Rechnung aus seinem
  Regiebericht trägt bei einer Pauschale diese als eine Position. Vor dem letzten Tag einer Kündigung erinnert die
  Frist „Kündigungsfrist eines Wartungsvertrags“; eine Kündigung beendet den Vertrag mit der Laufzeit, für die sie
  rechtzeitig kam, und danach entsteht keine Wartung mehr. Bei einem Verbraucher nennt das Formular, was § 309 Nr. 9
  BGB in Allgemeinen Geschäftsbedingungen ausschließt, ohne zu sperren; die Grenzen stehen im neuen Regelpaket
  `contract`. Die Karte „Wartungsverträge“ steht an Kunde, Objekt und Anlage. Anlegen, ändern und kündigen darf, wer
  Belege festschreibt. Warum: Wartungsverträge sind ein Schwerpunkt von Phase 2, und ohne sie hängt jede Wartung
  davon ab, dass jemand im Büro an sie denkt.
- Bestätigungsmails zu Termin und Auftragseingang mit Textbausteinen für E-Mails (#315), nach der Feature-Gliederung
  v2.64 und den Tafeln aus Version 127 des Canvas: Unter „E-Mail-Einstellungen“ schaltet der Betrieb die Bestätigung
  zum Termin und die zum Auftragseingang einzeln ein. Wird ein Termin an einem Auftrag vereinbart, verschoben oder
  abgesagt, bekommt der Kunde eine E-Mail mit einer Kalenderdatei, die seinen Kalender nachzieht; legt das Büro einen
  Serviceauftrag an, bekommt er eine Bestätigung, ein Verbraucher mit den Belehrungen als PDF, wenn der Briefkopf
  dafür vollständig ist; sonst geht die Bestätigung ohne sie, und das Büro schickt sie vom Auftrag aus oder druckt sie.
  Unter „Textbausteine“ gibt es Texte für E-Mails, je Anlass einer, mit Betreff, Platzhaltern und einer Vorschau;
  ohne eigenen gilt der mitgelieferte (Migration 0122). Warum: Der Kunde soll ohne Anruf wissen, wann jemand kommt,
  und ein Verbraucher, der am Telefon beauftragt, bekommt die Belehrungen auf dem Weg, den es ohnehin gibt.
- Notdienst mit Rufbereitschaftsplan und Notdienstzuschlägen (#293), nach der Feature-Gliederung v2.63 und den Tafeln
  aus Version 125 des Canvas: Unter der Plantafel steht die Rufbereitschaft, Zeiten mit Person, Beginn und Ende, die das
  Büro einträgt, ändert, entfernt und tauscht; die Plantafel zeigt in einer Zeile über den Personen, wer an welchem Tag
  Bereitschaft hat (Migration 0121). Der Bereitschaftsmonteur bekommt das neue Recht „Serviceeinsätze in der
  Bereitschaft anlegen“ und legt den Einsatz auf dem Telefon an, auch ohne Netz, mit dem Zeitpunkt des Anrufs; der
  Abgleich nimmt ihn nur in einer Zeit seines Plans und höchstens zwei Tage nach dem Anruf; den ganzen Plan sieht das
  Büro, ein Monteur seine eigenen Zeiten. Das Büro kennzeichnet einen Auftrag in der Schnellerfassung als
  Notdiensteinsatz. Unter „Einstellungen“ stellt der Betrieb für Nacht, Wochenende und Feiertag eine Pauschale oder
  einen Aufschlag auf die Arbeitszeit ein, dazu Beginn und Ende der Nacht; die Rechnung aus dem Regiebericht des
  Einsatzes und die Sammelrechnung bekommen den Zuschlag als letzte Position. Warum: Nachts ist das Büro nicht da, und
  ein Einsatz außerhalb der Zeiten kostet den Kunden mehr, als die Rechnung sonst ausweist.
- Serviceaufträge mit Schnellerfassung, Dispatch und Abrechnung vor Ort (#292), nach der Feature-Gliederung v2.62
  und den Tafeln aus Version 124 des Canvas: Im Büro wird ein Anruf auf einem Bildschirm zu Serviceeinsatz und
  Termin. Gefragt wird, wer anruft (ein Kunde, den die Suche nach Name, Telefon oder Ort findet, oder ein neuer mit
  wenigen Feldern), wo (ein Objekt des Kunden oder eine Anschrift, aus der eines wird), was los ist und wann und wer;
  wer den Termin bekommt, steht am Auftrag und bekommt ihn per Web-Push. Am Auftrag im Büro stehen seine Termine.
  Der Auftragszettel auf der Baustelle zeigt bei einem Serviceeinsatz den Termin und das Anliegen zuerst.
  Eine dringende Reparatur, die der Kunde ausdrücklich angefordert hat, trägt ein Kennzeichen mit dem Hinweis, dass
  für sie kein Widerrufsrecht besteht (§ 312g Abs. 2 Nr. 11 BGB, Migration 0120). Ein Verbraucher bekommt die
  Belehrungen auch ohne Angebot: Widerrufsbelehrung, Hinweise zum Erlöschen, Muster-Widerrufsformular und der
  Vordruck für den vorzeitigen Beginn, in der Fassung des Betriebs. An der Tür zeigt sie das Gerät, der Kunde
  unterschreibt das Verlangen auf vorzeitigen Beginn wie einen Regiebericht, auch ohne Netz, und bekommt danach alles
  als PDF per E-Mail; der Server nimmt die Unterschrift nur unter der Fassung, die der Kunde gelesen hat. Für einen
  Auftrag am Telefon nimmt die Bestätigungsmail (#315) sie mit, wenn der Betrieb die Bestätigung zum Auftragseingang
  eingeschaltet hat und der Briefkopf vollständig ist; sonst schickt das Büro sie vom Auftrag aus oder druckt sie. Aus dem unterschriebenen Regiebericht legt der Monteur vor Ort den Entwurf der Rechnung
  an, mit den Preisen von heute; festgeschrieben und verschickt wird sie im Büro, und der Bericht bekommt dabei
  zuerst seine Nummer. Warum: Ein Serviceauftrag kommt per Telefon und muss Sekunden später auf einem Bildschirm und
  auf dem Telefon des Monteurs stehen, und ein Verbraucher, der ohne Angebot beauftragt, hat dieselben Rechte wie
  einer mit Angebot.
- Der Nachweis einer Qualifikation als Datei (#802): Im Dialog „Qualifikation hinzufügen“ und beim Ändern wählt
  der Inhaber ein PDF oder Foto, es geht über `PUT /files/:sha256` in den Speicher des Betriebs, und die
  Qualifikation nennt es mit Hash und Namen (Spalte `certificate_name`, Migration 0138). Die Akte zeigt eine Spalte
  „Nachweis“ mit dem Namen der Datei, der sie in einem neuen Tab öffnet, über die Route
  `GET /people/:id/qualifications/:qualificationId/certificate` unter dem Recht der Akten, nicht unter dem der
  Ablage. Abgelehnt wird ein Hash, den dieser Betrieb nicht gespeichert hat oder den die Person nicht nennen darf,
  weil sie die Datei weder selbst hochgeladen hat noch eine Qualifikation sieht, die sie nennt. Die Notiz steht
  unter Art und Stufe, auf dem Telefon öffnet der Kasten den Nachweis und hat den Knopf zum Ändern. Beim Ändern
  nimmt „Abnehmen“ den Nachweis ab, ohne die Qualifikation zu löschen. Die eigene
  Akte unter „Konto“ nennt, dass es einen Nachweis gibt, öffnet ihn aber nicht. Ein ersetzter oder abgenommener
  Nachweis bleibt als früherer Nachweis bis zum Löschen der Akte im Speicher (Tabelle `replaced_certificates`,
  Migration 0139), ohne in der Oberfläche zu stehen; die Auskunft nach Art. 15 gibt ihn mit, und das Löschen der
  Akte nimmt ihn samt Datei. Dabei bleibt eine Datei, solange ein anderer Datensatz sie nennt, auch die Dateien
  eines DATANORM-Imports und das Logo im festgeschriebenen Inhalt eines Belegs, die eine Datei ohne Fremdschlüssel
  nennen. Warum: Ein Gesellenbrief oder eine Unterweisung gehört zur Qualifikation, und nach ADR 0012 liest ihn
  nur, wer die Akte liest; ein Fehlgriff im Dialog soll keine Datei kosten. Einschränkung: Eine Datei, die
  hochgeladen wurde, deren Qualifikation dann aber nicht gespeichert wird (Netz weg, Ablehnung durch den Server),
  bleibt im Speicher des Betriebs.

### Geändert

- Ein langer Tag bricht in seiner Pille um, statt mit „…“ gekürzt zu werden (#449). Warum: Den ganzen Namen trug die
  Pille nur im `title`, und der erscheint nur mit einer Maus; am Telefon ließ sich ein gekürzter Tag nirgends ganz
  lesen. Ein Name hat höchstens 40 Zeichen und passt so auch in einer schmalen Spalte in drei Zeilen.
- Eine Liste im Büro hält eine Seite an einem Eintrag fest statt an ihrer Nummer: vorwärts an dem, mit dem sie
  beginnt, zurück an dem, vor dem sie endet. Warum: Die Größe
  einer Seite misst die Liste an der Höhe einer Zeile, und ein Tag in zwei Zeilen macht eine Zeile höher. Änderte
  sich die Größe zwischen zwei Seiten, begann die nächste weiter hinten, als die letzte endete, und die Einträge
  dazwischen erschienen nie (CodeRabbit an #969). Als Karten ohne Seiten zeigt eine Liste immer alle Einträge ab dem
  ersten, auch nach dem Blättern in einem breiteren Fenster. Gemessen wird jetzt an der niedrigsten Zeile der Seite
  statt an der ersten (#971): Eine hohe Zeile oben machte die Seite kürzer, die kürzere begann mit einer niedrigen
  und wurde wieder länger, und so konnte die Größe hin und her springen. Eine Seite mit einigen hohen Zeilen reicht
  dafür etwas über das Fenster hinaus. Das gilt für jede Liste des Fundaments; die Haustechnik bekommt es mit dem
  nächsten Anheben ihres Submoduls.
- Die Prüfung „Breiten und Auflösungen“ misst auch die Formulare hinter einem Knopf, der den Namen dessen trägt,
  was er bearbeitet, etwa „Maria Weber bearbeiten“ an einem Ansprechpartner oder „Schlüsseltresor Hof bearbeiten“
  an einem Zugang (#448). Das Werkzeug des Fundaments nimmt dafür neben Namen auch Muster als Knöpfe, hier
  `/ bearbeiten$/`, und drückt den ersten passenden Knopf einer Seite. Warum: Gerade dort stehen lange Namen neben
  einem Kreuz oder in einer schmalen Zeile, und die Prüfung kam bisher nur hinter einen Knopf „Bearbeiten“. Die
  Vorschau legt dafür an ihren ersten beiden Kunden je einen Ansprechpartner und an ihren ersten beiden Objekten je
  einen Zugang mit langem Namen an; vorher hatte sie keinen Zugang und nur einen Ansprechpartner an einem Lieferanten.
- Transaktionen eines Betriebs und der Instanz laufen ausdrücklich mit `READ COMMITTED`, nicht mit der Voreinstellung des Datenbankservers. Warum: Mehrere Prüfungen nehmen erst eine Sperre und lesen danach, was sie prüfen (Abwesenheiten einer Person, Aufdecken eines Zugangscodes, Zähler der Zugangsdaten); unter einer strengeren Voreinstellung hätten sie einen Stand von vor dem Warten gelesen.
- Die Tests des Servers, die einen Wettlauf erzwingen, halten ihre Abfrage über eine gemeinsame Hilfsfunktion an, die den Datenbank-Client bei Testende in jedem Fall wiederherstellt. Warum: Fünf Tests hielten sie mit je einer eigenen Kopie derselben Konstruktion an, und wurde die Abfrage nie erreicht, blieb der überschriebene Client nach dem Timeout für die übrigen Tests der Datei stehen.
- Die Ansprechpartner eines Lieferanten hängen am Recht „Lieferanten ansehen“ statt an „Kunden ansehen“: Die Liste aller Kontakte zeigt sie nur noch mit diesem Recht, die neue Route `GET /suppliers/:id/contacts` gibt sie mit ihm allein heraus, und der Abgleich folgt beiden. Ein Ansprechpartner wechselt nicht mehr zwischen einem Lieferanten und einem Kunden oder Objekt, weil ein Gerät mit nur einem der beiden Rechte von dem Wechsel nichts erführe. Warum: Bis jetzt sah eine Rolle mit „Kunden ansehen“ die Ansprechpartner von Lieferanten, die sie selbst nicht sehen darf, und eine Rolle, die nur die Lieferanten pflegt, sah deren Ansprechpartner nicht (opengewerk#883). Für die mitgelieferten Rollen ändert sich nichts.
- Die Ansprechpartner eines Lieferanten legt an, ändert und entfernt, wer „Lieferanten pflegen“ hat, auch ohne ein Recht auf die Kunden; gelesen werden sie mit „Lieferanten ansehen“ (opengewerk#883). Warum: Anlegen ging über den Abgleich mit diesem Recht, Ändern und Entfernen an der Route verlangte zusätzlich „Kunden bearbeiten“, obwohl der Bildschirm es anbot (opengewerk#884). Das Fundament kennt dafür `keptBy` an den Routen der Kontakte und `AlsoWith` an der Prüfung der Rechte. Für die mitgelieferten Rollen ändert sich nichts.
- Das Review der Organisation steht auf `520efcc` von OpenGewerk/.github (OpenGewerk/.github#54) und prüft neben der Sicherheit auch die Korrektheit eines Pull Requests. Mit Opus statt Sonnet läuft es seit demselben Tag über die Variable `SECURITY_REVIEW_MODEL` der Organisation, nicht über diesen Pin. Warum: es hatte zwei Fehler übersehen, die CodeRabbit fand, eine nicht gehaltene Frist und eine am Telefon fehlende Spalte.
- Das Review der Organisation steht auf `b98002a` von OpenGewerk/.github (OpenGewerk/.github#56, OpenGewerk/.github#57, OpenGewerk/.github#59, OpenGewerk/.github#60): Pull Requests von außen bekommen jetzt einen Bericht, auch aus einem Fork. Das Review bietet dem Agenten nur noch die erlaubten Werkzeuge an und prüft das vor dem Lauf, entfernt bei Pull Requests von außen jeden symbolischen Link aus dem Checkout, und Dateien des Pull Requests können Diff, Pin und Submodule nicht mehr vor ihm verbergen. Pull Requests des Coding-Agents von CodeRabbit laufen wie die eines Mitglieds, bekommen aber nie ein Approve. Das Ergebnis zählt nur noch aus den Schlusszeilen der Antwort, sodass eine zitierte Zeile es nicht mehr auf grün kippt, und private Befunde gehen nicht mehr verloren. Warum: Seit Beginn brach das Review von außen vor seiner ersten Antwort ab, weil es bubblewrap verlangte, Bash war dort nicht abgeschaltet, und seit actions/checkout v7 scheiterte ein Fork schon beim Checkout.
- Das Security-Review steht auf `e53047a` von OpenGewerk/.github (OpenGewerk/.github#50) und wird
  unter dem neuen Namen der Organisation aufgerufen. Der Stand nimmt den Namen im Pin und in einer
  Submodul-Adresse in beiden Schreibweisen an.
- Die Organisation auf GitHub heißt jetzt OpenGewerk statt opengewerk. Links, Release-Notizen und die
  Beschreibungen auf Docker Hub nennen den neuen Namen. `start.sh` prüft die Signatur einer Fassung gegen
  `OpenGewerk/opengewerk`, weil GitHub den Namen genau so in die Identität des Release-Workflows schreibt;
  Fassungen bis 0.7.0 sind noch unter dem alten Namen signiert und bringen ihre eigene `application.env`
  mit. Die Namen der Abbilder auf ghcr.io und Docker Hub bleiben klein geschrieben, dort sind
  Großbuchstaben nicht erlaubt.
- Büro und Baustelle laden einen Bildschirm erst, wenn ihn jemand öffnet (#831). Das erste Bündel hält nur die Hülle
  und die erste Seite, im Büro die Liste der Kunden, auf der Baustelle die offenen Aufträge; der einzelne Auftrag der
  Baustelle ist dafür ein eigenes Modul geworden. Der Service Worker hält jeden Teil vom ersten Besuch an, sodass ein
  Bildschirm auch ohne Netz aufgeht. Beim ersten Laden kommen jetzt im Büro 372,6 statt 463,1 kB gzip, auf der
  Baustelle 231,1 statt 296,8 kB, und die Grenze des Büros ist von 500 wieder auf 450 kB gesunken. Warum: Jedes Issue
  bringt eigene Bildschirme mit, und die Baustelle hatte bis zur Grenze von 300 kB aus ADR 0004 noch gut 3 kB Luft.

### Behoben

- Tests der Oberfläche warten auf das, was ein Klick sendet, bevor sie es lesen (#972): zwei der Prüfprotokolle,
  drei des Bildschirms der Konflikte und einer der Leiste des Abgleichs. Warum: Der Klick sendet einen Takt später,
  und unter der Last der CI war beim Lesen noch nichts da. Die Tests, die festhalten, dass nichts gesendet wird,
  waren dadurch immer grün; sie prüfen jetzt erst, wenn die Entscheidung durch ist.
- Der Test des Tors, der das Konto wechselt, merkt sich das nächste Konto auch für den Browser (#973). Warum: Ohne
  Netz beantwortet die Seite die Frage, wer angemeldet ist, aus dem Gemerkten, und eine erneute Frage nach dem
  Wechsel brachte sie zum ersten Konto zurück; der Test war nur grün, wenn er das kurze Fenster dazwischen traf, und
  wurde auf `main` trotz #962 wieder rot.
- Das Änderungsprotokoll eines Lieferanten und eines Artikels sagt unter der Überschrift, was es mitnimmt (#557):
  „mit Ansprechpartnern, Aufschlag und Metallpreisen“ und „mit Verkaufspreisen, Aufschlag und Bezugsquellen samt
  Einkaufspreisen und Metall“. Warum: Die Änderungen dieser Teile standen schon in der Liste, nur sagte die Seite
  nicht, warum unter einem Lieferanten die Änderung an einer Person steht. Ein Test hält jeden Datensatz mit Knopf
  und Teilen gegen diese Sätze. Die älteren Sätze nennen jetzt ebenfalls alles, was ihr Protokoll mitnimmt: beim
  Kunden die Tags, beim Objekt Geräte, Tags und Zugänge, bei der Anlage Mängel und Etiketten, beim Auftrag Mängel und
  das Verlangen auf vorzeitigen Beginn, beim Beleg Belehrungen und Herkunft.
- Der Knopf „Änderungen“ an einem Mangel zeigt den Mangel mit seinen Schritten statt des ganzen Protokolls (#967).
  Warum: Der Mangel fehlte seit #311 in der Liste der Datensätze mit Knopf, und die Seite schränkte auf nichts ein.
  Ein Test hält jetzt jeden Knopf „Änderungen“ des Büros gegen diese Liste. Aus dem Protokoll führt „Zum Mangel“
  zurück zu ihm, wie zu jedem anderen Datensatz mit Knopf.
- Viele protokollierte Änderungen in einer Transaktion brauchen je Änderung etwa gleich lange (#953). Bisher
  schrieb jede Änderung die Zählerzeile des Abgleichs und die Kettenzeile des Änderungsprotokolls neu und fand beide
  über ihren Schlüssel wieder, vorbei an jeder Fassung, die die Transaktion von ihnen schon geschrieben hatte. Jetzt
  geht der Zähler über die Adresse der eigenen Fassung, und die Kette nimmt ihren Kopf aus den eigenen Einträgen und
  schreibt ihn einmal, vor dem Commit (Spalte `audit_chains.opened_in`, Migration 0148). Gemessen in einer
  Testdatenbank: 2000 geänderte Geräte in 0,35 s, 20 000 in 3,8 s; vorher brauchten 8000 schon 17 s. Warum:
  Migrationen, Importe und Löschungen nach dem Löschkonzept schreiben viel in einer Transaktion, und 152 000
  Änderungen waren nach neun Minuten nicht durch. Den Rest beim Zähler des Abgleichs behebt #965, der nächste Eintrag.
- Der Zähler des Abgleichs braucht für jede Nummer gleich lange, auch in sehr großen Transaktionen (#965). Seine
  Zeile bekam je Nummer eine neue Fassung, und mit jeder vollen Seite prüfte sein eindeutiger Schlüssel alle früheren
  Fassungen der Transaktion; die Zeit je Nummer stieg von 15 µs bei den ersten 100 000 auf 120 µs bei 1,5 Millionen.
  Jetzt kommen die Nummern aus einer Sequenz je Mandant (`sync_counter_t…`, `take_sync_numbers`): Die erste
  Nummer einer Transaktion setzt sie auf die letzte festgeschriebene, und `close_sync_counter` schreibt die letzte
  einmal vor dem Commit in die Zeile (Spalte `sync_sequences.opened_in`, Migration 0149). Auf der Testdatenbank
  15 bis 17 µs je Nummer über 1,5 Millionen, vorher 74 bis 92 µs und steigend. Warum: Importe, Migrationen und
  Löschungen nach dem Löschkonzept vergeben viele Nummern in einer Transaktion. Die Nummern kommen weiter in der
  Reihenfolge der Commits, und eine Transaktion, die zurückrollt, hinterlässt keine Lücke. Eine Lücke entsteht neu
  nur innerhalb einer Transaktion: Nummern unter einem Savepoint, der zurückgerollt wird, vergibt sie nicht noch
  einmal. Nimmt der Savepoint auch das Öffnen des Zählers zurück, beginnt sie wieder bei der letzten
  festgeschriebenen Nummer und vergibt die zurückgerollten neu; in keiner festgeschriebenen Zeile steht eine davon
  zweimal. Ein Abruf liest bis zur letzten festgeschriebenen Nummer und braucht keine lückenlose Folge. Eine
  Sequenz unter dem Namen eines Mandanten nimmt der Zähler nur, wenn sie dem Eigentümer der Tabellen gehört, sonst
  bricht er ab: In einem Cluster, der von einer Fassung vor PostgreSQL 15 kam, darf jede Rolle in `public` anlegen.
  Aus demselben Grund löst in seinen Funktionen nichts auf etwas auf, das eine andere Rolle in `public` oder in
  ihrem temporären Schema angelegt hat: Sie suchen nur in `pg_catalog` und zuletzt in `pg_temp`, nennen alles aus
  `public` mit seinem Schema, vergleichen Kennungen als `oid` und geben die Zahl der Nummern als `bigint` weiter,
  sodass keine Überladung und kein Operator aus `public` besser passt; ihre Rücknahme schreibt Funktionen, Tabellen
  des Katalogs und `LIKE` ebenso mit Schema. Die Haustechnik braucht beim Anheben des Submoduls eine Migration wie
  0149.
- Ein Test des Tors, der unter der Last der CI manchmal rot wurde, wartet auf den Namen des nächsten Kontos (#962).
  Warum: Er fragte im selben Takt, in dem die Bildschirme des alten Kontos gingen, und die Seite nennt das neue
  einen Takt später; die Reihenfolge, um die es geht, hält eine eigene Zusicherung.
- Ein unterschriebenes Prüfprotokoll eines Geräts rechnet jetzt mit den Angaben, mit denen es unterschrieben wurde,
  auf dem Bildschirm und im PDF (#954). Warum: Die Grenzwerte der Geräteprüfung hängen an der Schutzklasse und der
  Länge der Anschlussleitung, und beide wurden bei jedem Aufruf neu vom Gerät gelesen. Wer danach eine Angabe am Gerät
  berichtigte, änderte Grenzwerte und Urteil eines Nachweises, den niemand angefasst hatte. Jetzt hält das Protokoll
  beim Unterschreiben die Angaben fest (Migration 0146). Hat das Büro sie geändert, während das Gerät offline war,
  lehnt der Server die Unterschrift als Konflikt ab; das Protokoll bleibt ein Entwurf mit den neuen Grenzwerten und
  wird noch einmal unterschrieben. Ein Entwurf folgt weiter dem Gerät. Protokolle, die vor dem Update unterschrieben
  wurden, bekommen die Angaben, die ihr Gerät beim Update hat; was davor am Gerät geändert wurde, ist nicht mehr
  bekannt. Eine Fassung der Anwendung von vor dem Update schickt keine Angaben mit; der Server liest sie dann beim
  Unterschreiben vom Gerät, ohne zu vergleichen.
- Der Abgleich ordnet die Änderungen eines Geräts jetzt nach der Reihenfolge, in der sie eingegeben wurden, und nicht
  mehr nach der Uhr des Geräts (#950, #955). Warum: Wurde die Uhr zurückgestellt, gingen zwei Änderungen, die zugleich
  warteten, in umgekehrter Reihenfolge hinaus, und die letzte Eingabe ging verloren. Die Anzeige ordnete auch, was der
  Server schon angenommen hatte, nach der Uhr: Eine Löschung ließ die Datei wieder als vorhanden erscheinen, und eine
  Änderung zeigte den Wert von vorher, bis ein Abruf durchkam. Jetzt bekommt jede Änderung beim Speichern eine Stelle
  im Ausgang des Geräts, auch über mehrere Tabs hinweg, und nach ihr sendet das Gerät und wendet der Server an.
  Anzeige, Papierkorb und die Frage nach der Reihenfolge aus #937 legen die Änderungen in dieser einen Reihenfolge an,
  auch nach einer verlorenen Antwort des Servers. Was vor dem Update schon wartete, hat keine Stelle und geht wie
  bisher nach der Uhr hinaus, vor allem, was danach gespeichert wird.
- Ein Datensatz, der auf einem Gerät angelegt wurde, zeigt die Felder, die der Server vergibt, sobald seine Zeile
  zurück ist (#956). Warum: Bis ein Abruf ganz durchkam, legte das Gerät die Anlage über die Zeile des Servers und
  zeigte nur, was es selbst gesendet hatte; scheiterte ein späterer Teil des Abrufs, fehlten etwa die Nummer und der
  Stand der Zeile, bis der nächste ganz durchkam.
- Eine Änderung, die der Server angenommen hat, bleibt auf dem Gerät sichtbar, bis eine Zeile zurück ist, die sie
  enthält (#959). Warum: Das Gerät hielt jede Zeile für eine solche, die neuer war als die beim Senden. Hatte ein
  anderer Tab eine Zeile von vor der Annahme gelesen und legte sie danach in den Speicher, zeigte das Gerät deren
  Wert statt der eigenen Eingabe, und nichts deutete auf eine offene Änderung hin. Jetzt nennt der Server in jeder
  Quittung die Version, die der Datensatz mit der Änderung hat, und das Gerät vergleicht mit ihr.
- Hört ein Abruf an der Grenze seiner Seiten auf, zeigt das Gerät weiter, was der Server schon angenommen hat (#960).
  Warum: Nach jedem Abruf ließ das Gerät los, was es über die Zeilen legte, auch wenn der Abruf noch nicht alle Zeilen
  gebracht hatte; bis zum nächsten Abgleich zeigte es dann den Wert von vorher.
- Zieht eine Anlage oder ein Gerät auf das Objekt eines Auftrags um, kommen ihre Dateien, Protokolle und was sonst an
  ihr hängt jetzt auch auf ein Gerät, das schon abgeglichen hat (#938). Warum: Der Bereich eines Geräts änderte seinen
  Wert nur mit den Aufträgen, und was an der Anlage hing, lag mit seinen Änderungen hinter dem Stand des Geräts. Jetzt
  nimmt der Bereich die Anlagen und Geräte, die er erreicht und die schon einmal umgezogen sind, mit ihrem letzten
  Umzug aus dem Protokoll der Änderungen in seinen Wert; ein anderer Wert lässt das Gerät neu abrufen, wie bei einem
  neuen Auftrag. Ein neu angelegtes Gerät ändert ihn nicht, an ihm hängt noch nichts, das hinter dem Stand liegt.
- Wechselt ein Auftrag seinen Kunden, sein Objekt oder seine Anlage, oder zieht ein Wechselrichter, ein Verteiler, ein
  Kreis, ein String, ein Beleg oder eine Datei auf etwas, das ein Gerät eines Monteurs hält, kommt jetzt auch, was
  daran hängt, auf ein Gerät, das schon abgeglichen hat (#946, #947). Ebenso lässt das Gerät jetzt los, was von dem
  wegzieht, was es hält: eine Anlage oder ein Gerät, das vom Objekt eines Auftrags wegzieht, eine Aufgabe, die jemand
  anderem übergeben wird, eine Datei, die an etwas anderes kommt. Warum: Der Bereich eines Geräts nahm seit #938 nur
  die Umzüge der Anlagen und Geräte in seinen Wert, die er danach noch erreicht. Jetzt nimmt er jeden Schlüssel, dem er
  folgt, in beide Richtungen: den Umzug von etwas, das er erreicht, und den Umzug weg von etwas, das er erreicht.
  Schwärzt eine Löschung oder der Inhaber einen Wert im Protokoll, ruft jedes Gerät eines Monteurs einmal neu ab, denn
  den Umzug dahinter fände der Bereich danach nicht mehr. Zwei Teilindizes auf dem Protokoll der Änderungen (Migration
  0145) halten das schnell, ohne sie läse jeder Abruf das ganze Protokoll. Beim Update baut die Migration sie auf, und
  so lange warten Änderungen auf das Protokoll, bei zwei Millionen Einträgen in den bisherigen Messungen wenige
  Sekunden, je nach Rechner und Bestand. Nach dem Update ruft jedes Gerät eines Monteurs einmal neu ab, wenn im Betrieb
  schon einmal ein Wert geschwärzt wurde, sonst jedes, in dessen Bereich früher etwas weg- oder hineingezogen ist.
- Ein unterschriebenes Protokoll zeigt in der Anwendung jetzt dasselbe Foto wie sein PDF, auch wenn die Datei nach der
  Unterschrift aus den Akten entfernt wurde; eine Datei, die schon vor der Unterschrift entfernt war, zeigt es nicht
  (#937). Dafür gibt der Server die Fassung einer solchen Datei weiter heraus, solange ein unterschriebenes Protokoll
  ihres Gegenstands sie nennt, und das Gerät liest die entfernten Dateien, die es ohnehin behält. Ebenso zeigt die
  Anwendung die neueste Fassung, solange der Server eine Unterschrift angenommen hat, der Abgleich danach aber noch
  nicht durchkam, auch wenn eine frühere Änderung des Protokolls schon zurück ist. Eine Fassung, die das Gerät erst
  nach der Unterschrift aufgezeichnet hat, zeigt es dabei nicht, wie das PDF. Eine Datei, die auf dem Gerät nach der
  Unterschrift entfernt wurde, bleibt im Protokoll, auch bevor ihre Löschung oder die Unterschrift zurück ist, und auch
  eine, die das Gerät selbst angelegt hat. Die Reihenfolge, in der das Gerät beides aufgezeichnet hat, liest es dafür
  so, wie es gesendet hat, nicht nach seiner Uhr. Warum: Bisher fehlte das Bild in der Anwendung, während das PDF es
  zeigte, und im zweiten Fall zeigte die Anwendung eine ältere Fassung. Das Fundament bekommt dafür `keptInBin` an den
  Dateirouten, `binned`, `isSettling` und `isRecordedAfter` am Client; `isSettling` misst an der Fassung, die die Zeile
  auf dem Gerät hatte, als der Server die Änderung annahm. Die Haustechnik bekommt beides mit dem nächsten Anheben des
  Submoduls.
- Der Abgleich eines Geräts schickt seine Änderungen in der Reihenfolge, in der sie entstanden sind, auch wenn eine
  Datei noch hochgeladen wird (#939). Bisher hielt der Ausgang im Fundament nur den Datensatz zurück, der auf die Datei
  wartet; eine spätere Änderung an etwas anderem ging sofort hinaus. Warum: So konnte die Unterschrift unter einem
  Protokoll den Server vor der Fassung des Fotos erreichen, das sie zeigt, und das Protokoll zeigte dieses Foto nie.
  Was vor der wartenden Datei entstand, geht weiter sofort hinaus, alles danach mit der nächsten Runde nach dem Upload.
  Die Haustechnik bekommt das mit dem nächsten Anheben des Submoduls.
- Der Prüfbericht je Objekt, die PV-Mappe, die Förderunterlagen und die Fertigmeldung an den Netzbetreiber binden ein
  unterschriebenes Protokoll jetzt mit seinen Fotos ein, so wie es für sich gedruckt wird (#935). Bisher nannten sie
  an der Stelle des Fotos nur, wo es liegt. Warum: Abschnitt 5.1 der Feature-Gliederung sagt, im Prüfbericht folge das
  Protokoll jeder Anlage, wie es für sich gedruckt wird, und ein Protokoll soll an keiner Stelle anders aussehen. Das
  Sammeln der Fotos (welche Fassung, welche Datei, wer sie sehen darf, wie viele auf eine Seite passen) steht dafür an
  einer Stelle. Jede Seite wird erst gebaut, wenn sie gedruckt wird, und die Protokolle einer Sammlung lesen zusammen
  höchstens 60 Fotos und 18 MB, dreimal die Grenze einer Seite; ein Protokoll darüber nennt wie bisher, wo sein Foto
  liegt. Die Seite mit den Fotos der Anlage in den Förderunterlagen behält ihre eigene Grenze (#940). Die heutigen
  Formulare für den Netzbetreiber haben kein Fotofeld.
- Ein Protokoll wird nur noch mit Fotos aus den Dateien dessen unterschrieben, was es prüft: der Anlage, des Geräts oder
  bei einer Abnahme des Auftrags (#934). Nennt ein Gerät beim Unterschreiben eine andere Datei, eine im Papierkorb oder
  eine, die das Büro inzwischen umgehängt hat, meldet der Abgleich einen Konflikt für dieses Protokoll, und es bleibt
  ein Entwurf; eine Kennung in Großbuchstaben oder mit Escape lehnt er ab. Eine Datei, die ein unterschriebenes
  Protokoll als Foto nennt, lässt sich danach nicht mehr umhängen (Migration 0144), umbenennen weiter. Seite und
  Anwendung zeigen bei einem unterschriebenen Protokoll nur ein Foto, dessen Datei an seinem Gegenstand hängt. Warum:
  Seit #817 zeigte das PDF eines unterschriebenen Protokolls die genannte Datei, ohne zu prüfen, woran sie hängt, und
  über den Abgleich konnte ein Gerät jede Kennung schicken. Einschränkung: Ein Protokoll, das vor diesem Stand
  unterschrieben wurde und dessen Datei danach umgehängt wurde, zeigt sein Foto nicht und sagt wie vor #817 nur, bei
  welchen Dateien die Fotos seines Gegenstands liegen.
- Ein Fotofeld und das Foto eines Prüfpunkts nehmen nur noch die Kennung einer Datei an, eine UUID; bisher ging jeder
  Text von 1 bis 64 Zeichen durch (#933). Warum: Über die Oberfläche steht dort immer die Kennung einer Datei, über den
  Abgleich konnte ein Gerät aber jeden kurzen Text schicken, auch in ein Protokoll, das danach unterschrieben und
  festgeschrieben wird. Die Regel liegt im Fundament und gilt beim Speichern; ein schon unterschriebenes Protokoll mit
  einem anderen Wert bleibt, wie es ist, und sein PDF sagt weiter, wo das Foto liegt. Die Haustechnik bekommt die
  Regel mit dem nächsten Anheben des Submoduls.
- Mängelbericht und Förderunterlagen lesen ihre Fotos jetzt in derselben Grenze wie das Prüfprotokoll seit #817:
  höchstens 20 Fotos und 6 MB je Seite, weniger, wenn die Seite selbst schon groß ist (#940). Was nicht mehr
  hineinpasst, wird nicht gelesen; der Mängelbericht sagt je Mangel, wie viele weitere Fotos beim Mangel stehen, die
  Förderunterlagen nennen auf dem Deckblatt und auf der Seite der Fotos, wie viele bei den Dateien der Anlage
  bleiben. Warum: Beide lasen bisher jedes Foto ganz in den Speicher und schrieben es in die Seite, ohne Grenze; ein
  Auftrag mit vielen großen Fotos füllte so mit einer Anfrage den Speicher des Servers, und der Renderer nimmt je
  Anfrage höchstens 10 MiB an. Die Grenze steht jetzt an einer Stelle für alle drei Seiten.
- Kann der Dateispeicher eine Datei der Auskunft nach Art. 15 nicht mehr lesen, liegt der Hinweis darauf im ZIP jetzt
  im eigenen Ordner `fehlende Dateien`, etwa `fehlende Dateien/Bericht.pdf/fehlt.txt`, statt als
  `dateien/Bericht.pdf (fehlt).txt` neben den gespeicherten Dateien (#916). Warum: Hieß eine gespeicherte Datei
  derselben Person genau wie der Hinweis, gab das ZIP ihr einen anderen Namen als PDF und `daten.json`, und wer die
  Auskunft las, fand sie dort nicht. Im eigenen Ordner kann keine gespeicherte Datei liegen, und das PDF sagt, wo die
  Hinweise liegen.
- Die Namen im ZIP der Auskunft lassen sich auf Windows, macOS und Linux unter dem Namen entpacken, den PDF und
  `daten.json` nennen (#916, #919, #920, #922, #924). Warum: Der Abgleich lässt Dateinamen bis 100 000 Zeichen und mit beliebigen
  Zeichen durch, und manche davon legt ein Entpacker anders oder gar nicht an. Im Einzelnen:
  - Jeder Teil eines Namens verliert den Leerraum am Anfang und die Punkte und den Leerraum am Ende, wie Windows sie
    streicht, bevor die Endung seiner Art dazukommt: Ein Nachweis `..` als PDF heißt `Datei.pdf`, eine Datei `...`
    heißt `Datei`. Bisher konnte so ein Name den Pfad `dateien` selbst ergeben oder `dateien/...`, an dem das
    Entpacken unter Windows scheiterte.
  - Ein Schrägstrich in einem Dateinamen wird `_`, statt einen Ordner anzulegen (#919): `a` und `a/b.pdf` machten `a`
    zugleich zur Datei und zum Ordner.
  - Ein Name wird auf 200 Byte gekürzt, eine Endung aus zwei bis fünf Buchstaben oder Ziffern bleibt, und das Kürzen
    erzeugt keine neue; so bleibt jeder Teil
    eines Pfads unter den 255 Byte, die ext4 und macOS zulassen. Das ZIP lehnt einen Namen über 65 535 Byte ab, statt
    sein Längenfeld überlaufen zu lassen, das hätte die Auskunft unlesbar gemacht.
  - Ein Name, den Windows einem Gerät vorbehält (`CON`, `NUL`, `COM1` und so weiter, auch mit Endung oder mit
    Leerzeichen davor), bekommt ein `_` dahinter, etwa `CON_.pdf`. Das gilt auch für einen Namen, den erst ein
    Entpacker unter Windows beim Umwandeln in seine Codepage zu einem Gerät macht, etwa `ＣＯＮ.pdf` aus
    Vollbreitenzeichen, `ĈON.pdf`, `ŁPT1.txt` oder einen Namen, aus dem er Akzente streicht (#920); geprüft gegen
    die Umwandlung von Windows in 32 Codepages. Unter einem solchen Namen legte Windows die Datei je nach Fassung
    nicht an.
  - Namen stehen in der Unicode-Form aus einem Zeichen je Buchstaben (`für`, wie iPhone und Mac es auch zerlegt
    schreiben). Gleiche Namen erkennt das ZIP erst in Klein-, dann in Großbuchstaben, so wie macOS `ẞ`, `ß` und `SS`
    gleich behandelt; ein Name bekommt dabei höchstens eine Nummer wie `(2)`, die Windows nicht bräuchte, zwei Dateien
    tragen im ZIP nie denselben Namen. In Kleinbuchstaben allein hing das Sigma am Wortende vom Zusammenhang ab.
  - Zwei Namen, die ein Entpacker unter Windows beim Umwandeln in seine Codepage zum selben Namen macht, gelten
    ebenfalls als gleich, und der zweite bekommt eine Nummer (#922): `Ｆｏｔｏ.jpg` und `Foto.jpg`, `Łódź.pdf` und
    `Lodz.pdf` (in 1251), `è.pdf` und `c.pdf` (in 775), auch wenn Windows dabei Akzente oder Punkte am Ende streicht.
    Verglichen wird je Codepage, deshalb bleiben `cat.pdf` und `eat.pdf` zwei Namen, obwohl `è` je nach Codepage `c`
    oder `e` wird. Zwei Namen, die nur in zwei verschiedenen Codepages gleich lesen (etwa `¤.pdf` und `Œ.pdf`),
    bekommen dabei ebenfalls eine Nummer, die kein Entpacker bräuchte; eine Datei geht so nie verloren. Die
    Abbildungen stehen als Tabelle in `privacy/best-fit.ts`, gewonnen mit WideCharToMultiByte über jedes Zeichen in 32
    Codepages (`scripts/best-fit-dump.ps1`, `scripts/best-fit-table.js`). Bisher konnte so ein Entpacker eine Datei
    der Auskunft mit einer anderen überschreiben. Weil dieser Vergleich je Name mehr kostet, rechnet der Server die
    Pfade einer Auskunft einmal und in Paketen von 256 Dateien, zwischen denen andere Anfragen drankommen, und lehnt
    eine Auskunft mit mehr Dateien, als ein ZIP fasst, vorher mit 413 ab statt erst beim Schreiben des ZIP.
  - Ein Zeichen, das ein Entpacker unter Windows beim Umwandeln in seine ANSI-Codepage zu einem Punkt, Schrägstrich
    oder Doppelpunkt machen könnte (etwa `／`, `．`, `¥` oder `´`), wird `_`, damit aus `．．／` kein `../` wird. Die
    DOS-Codepage 860 macht aus `Š` einen Rückstrich, die DOS-Codepages 860, 861 und 865 machen aus einem Akut einen
    Schrägstrich, auch hinter einem Buchstaben. Deshalb wird `Š` zu `S` (`Šimek.pdf` heißt `Simek.pdf`) und ein Akut,
    der nach der Unicode-Form noch allein steht (etwa in `q́` oder `Ива́н`), zu `_` (#922). Sonst entstünden dort aus
    einem Namen Ordner, zwei Namen wie `q́b.pdf` und `qŠb.pdf` würden derselbe Pfad, und ein Teil dahinter könnte ein
    Gerätename sein. Ein Teil, der ohne seine Akzente nur aus Punkten und Leerraum besteht, auch aus Zeichen, die
    erst in ihrer Kompatibilitätsform Leerraum sind (`¨` oder das breite Leerzeichen U+3000), fällt weg wie `..`
    selbst: Ein Entpacker, der Akzente streicht, machte aus `..` mit Umlaut sonst `..` (#922).
  - Eine Tilde vor einer Ziffer wird `_`, auch eine, die erst ein Entpacker beim Umwandeln zur Tilde macht (`～`,
    `〜`, `∼`): Aus `FOTOAL~1.JPG` wird `FOTOAL_1.JPG` (#924). Windows gibt einer Datei wie
    `Fotoalbum Baustelle.jpg` auf manchen Laufwerken zusätzlich den Kurznamen `FOTOAL~1.JPG` und öffnet sie unter
    beiden Namen; eine zweite Datei mit diesem Namen hätte sie beim Entpacken überschrieben. Jeder Kurzname, den
    Windows bildet, hat eine Tilde mit Ziffern dahinter. Auf die Länge des Teils kommt es dabei nicht an, so heißt
    auch `Bericht~2 alt.pdf` im ZIP `Bericht_2 alt.pdf`.
  - Ein halbes Zeichen (ein Surrogat ohne seine andere Hälfte) wird `_`, weil das ZIP es als U+FFFD und `daten.json`
    es als `\ud800` geschrieben hätte. Folgen von mehr als 30 kombinierenden Zeichen werden auf 30 gekürzt, weil ihre
    Ordnung sonst mit dem Quadrat ihrer Länge Zeit braucht.
  - Vom Namen einer Datei liest die Auskunft nur die ersten 1000 Zeichen und 32 vom Ende, vor bis zu 1000 Zeichen am
    Schluss, die die Reinigung ohnehin streicht (Leerzeichen, Punkte, Schrägstriche und ganze letzte Teile, die sie als
    nichts liest), bevor sie ihn reinigt und auf 200 Byte kürzt; so bleibt die Endung. Beim Ausrechnen der Pfade gibt
    sie auch nach 16 ms Arbeit für andere Anfragen ab, nicht nur nach 256 Dateien (#929). Warum: Der Abgleich lässt
    Namen bis 100 000 Zeichen durch; ganz gereinigt kostete ein solcher Name rund 56 ms, und 256 davon hielten den
    Server rund 14 s am Stück auf.
- Jede protokollierte Änderung eines Betriebs sperrt jetzt zuerst den Zähler des Abgleichs und dann die Kette des
  Änderungsprotokolls, in derselben Reihenfolge wie jede Änderung einer abgeglichenen Zeile (#914, Migration 0142).
  Bis jetzt nahm eine Änderung an einer Tabelle ohne Abgleich nur die Kette; das Löschen nach dem Löschkonzept
  schrieb so zuerst seine Protokollzeile und danach abgeglichene Zeilen. Lief im selben Augenblick eine gewöhnliche
  Änderung im selben Betrieb, warteten beide aufeinander, und PostgreSQL brach eine nach einer Sekunde ab. Dieselbe
  Reihenfolge nehmen die Sperren aus #911 und das Schwärzen eines Werts im Protokoll, bevor es den Eintrag sperrt.
  Warum: Eine Änderung im Büro oder auf dem Gerät soll nicht scheitern,
  weil gleichzeitig ein Kunde oder eine Akte nach dem Löschkonzept geht.
- Die Auskunft nach Art. 15 nennt zwei Dateien desselben Namens im PDF und in `daten.json` unter den Pfaden, die sie
  im ZIP haben, etwa `dateien/scan.pdf` und `dateien/scan (2).pdf` (#913). Warum: Das ZIP machte die Namen eindeutig,
  PDF und JSON nannten beide Male den ersten Pfad, und wer die Auskunft las, fand die zweite Datei dort nicht. Mit
  einem früheren Nachweis neben dem von jetzt (#802) oder Fotos vom Telefon, die alle `image.jpg` heißen, kam das
  häufiger vor.
- Eine Datei geht nur noch endgültig, wenn weder ein Fremdschlüssel noch ein Wert sie nennt, auf jedem Weg, der eine
  Datei nimmt (#911): die Fassungen der Ablage, wenn ein Dokument mit seinem Kunden geht, und die Dateien eines
  Belegs fragen jetzt wie die Nachweise einer Qualifikation, ob ein DATANORM-Import sie als Datei oder ein
  festgeschriebener Beleg sie als Logo nennt. Dazu sperrt jede solche Prüfung die Kette des Änderungsprotokolls des
  Betriebs, die das Löschen mit seinem Protokoll ohnehin hält. Der Import nimmt dieselbe Sperre, bevor er seine
  Dateien liest, und das Festschreiben eines Belegs hält sie schon, wenn es das Logo vor dem Speichern noch einmal
  nachsieht; ist das alte Logo im selben Augenblick endgültig gegangen, wird der Beleg ohne Logo festgeschrieben. Im
  Fundament stehen dafür `file_named_by_a_value` mit dem Haken `application_file_named_by_a_value` der Anwendung und
  `file_naming_lock` im Baustein `attachments.sql` (Migration 0140); ein Index über das Logo im Inhalt der Belege
  hält die Frage kurz, während die Kette gesperrt ist (Migration 0141). Warum: Lag das Logo des Briefkopfs zugleich
  als Anhang bei einem Kunden, der nach dem Löschkonzept ging, druckte danach kein früherer Beleg mehr, und ein
  Import, der im selben Augenblick dieselben Bytes nannte, konnte seine Datei verlieren.
- Büro und Baustelle desselben Browsers ziehen ihre Datensätze nicht mehr gegeneinander neu (#907). Das Büro hält die Datensätze, die es abruft, und den Stand seines Abrufs in einem eigenen Teil der Ablage; die Baustelle behält den bisherigen. Was auf den Versand wartet, Fotos, Konflikte und was eine Anwendung für das Gerät hält, etwa eine laufende Stoppuhr, bleiben beiden gemeinsam. Hielt die Ablage schon ein Konto, wie auf einem Stand von `main` nach #878, übernimmt das Büro beim ersten Start nach dem Update die Datensätze, die sie bis dahin hielt, damit es ohne Netz weiter zeigt, was es vorher zeigte, und holt beim ersten Abgleich alles einmal neu; was sich seit dem letzten Abgleich vor dem Update an der Eingrenzung geändert hat, geht dabei auch aus dem bisherigen Teil, und ein Gerät, das beide Einstiege nutzt, holt für die Baustelle danach einmal alles neu. Eine Ablage aus 0.7.0 nennt noch kein Konto und beginnt leer, siehe „Sicherheit“. Wechselt eine Seite zwischen Büro und Mobil, auch im selben Tab, holt der Teil, den sie öffnet, aus dem anderen nach, was dort seither neuer ist, für die Arten, die der Server beiden gleich eingegrenzt hat; so zeigt Mobil auch ohne Netz, was das Büro eben abgeglichen hat. Hat sich die Eingrenzung einer Art geändert, zeigt der andere Einstieg sie ohne Netz erst nach seinem eigenen Abgleich wieder. Die Zugänge mit ihren Werten bleiben dabei beim Einstieg, der sie geholt hat. Was die Eingrenzung nicht mehr erlaubt, etwa ein Kunde, der nach einem Antrag auf Löschung gesperrt ist, oder was eine kleinere Rolle nicht mehr sieht, geht mit dem Abgleich eines Einstiegs aus jedem Teil, der die Art gleich oder gar nicht eingegrenzt hielt, und ein gelöschter oder geleerter Datensatz ist es in jedem Teil, der ihn hält; die Zugänge bereinigt jeder Einstieg selbst, bei seinem eigenen Abgleich: schließt ein Auftrag, bleiben die Werte seiner Zugänge im Teil der Baustelle, bis die Baustelle abgleicht, wie auf einem Gerät, das nur sie nutzt. Warum: Der Server grenzt beide verschieden ein, die Baustelle hält die Werte der Zugänge zu den Objekten ihrer offenen Aufträge, das Büro nicht. In einer gemeinsamen Ablage hielt jeder die Eingrenzung des anderen für eine geänderte, begann von vorn und nahm der Baustelle die Werte, bis sie wieder abglich. Wer beide Einstiege in einem Browser nutzt, hält die Datensätze jetzt zweimal auf dem Gerät, ebenso ein Gerät mit einer solchen Ablage, das nur das Büro nutzt: die bisherigen bleiben für die Baustelle stehen, bis sich jemand abmeldet, und verlieren dabei, was die Eingrenzung nicht mehr erlaubt. Ein Tab, der noch eine Fassung von vor dieser ausführt, zieht im Büro weiter in den Teil der Baustelle, bis er neu geladen ist. Übernimmt ein anderes Konto die Ablage, auch in einem solchen Tab, beginnt jeder Teil beim nächsten Öffnen neu.
- Wer sich in einem Tab abmeldet, der noch für ihn offen ist, nachdem sich in einem anderen Tab desselben Browsers jemand anderes angemeldet hat, nimmt nur noch mit, was ihm gehört (#905). Die Ablagen, die der Browser für das andere Konto führt, bleiben dessen; aus ihnen gehen nur die Änderungen und Fotos, die die abmeldende Person dort noch zum Senden liegen hatte, und was eine Anwendung für sie auf dem Gerät hielt, etwa eine laufende Stoppuhr mit ihrem Startort. Nur diese Änderungen zählt die Frage vor dem Abmelden. Wer angemeldet ist, merkt sich der Browser dafür eigens, auch solange das andere Konto noch keinen Betrieb gewählt hat oder ohne Netz einen anderen wählt. Jede andere Ablage geht wie bisher. Das gemerkte Konto des anderen, seine Betriebe und die Kennung seiner Sitzung bleiben stehen, und es wird keine Abmeldung für den nächsten Start vorgemerkt. Hat das andere Konto noch keinen Betrieb gewählt, steht dort noch das Konto der abmeldenden Person; das geht jetzt mit der Abmeldung, und der Browser vergisst es ohnehin, sobald der Server eine andere Person nennt, damit ein Start ohne Netz nicht mehr als die vorige Person öffnet. Warum: Der Knopf zählte und löschte jede Ablage im Browser und vergaß, was der Browser für alle Tabs gemeinsam hält. Er nahm dem anderen Konto so seine noch nicht gesendeten Änderungen und das Gemerkte, mit dem sein Tab ohne Netz startet. Was eine Anwendung vor dieser Fassung für das Gerät gespeichert hat, trägt noch keine Person und bleibt in der Ablage des anderen Kontos stehen, bis es neu geschrieben wird; die Handwerkersoftware zeigt eine Stoppuhr nur der Person, der sie gehört. Bis ein Tab dieser Fassung einmal beim Server gefragt hat, wer angemeldet ist, gilt dafür das gemerkte Konto, mit dem ein Gerät ohne Netz startet, ebenso, wenn ein Tab einer älteren Fassung seither die Person gewechselt hat; der Browser merkt sich, wer angemeldet ist, mit der Kennung der Sitzung, und passt sie nicht mehr, zählt der Vermerk nicht. Öffnet der andere Tab eine Ablage genau in dem Moment zum ersten Mal, in dem die Abmeldung sie löscht, geht sie wie bisher mit.
- Die Frage vor dem Abmelden sagt bei einer einzigen Änderung „Auf diesem Gerät liegt noch 1 Änderung, die den Server nicht erreicht hat“ (#905). Warum: Der Satz stand immer in der Mehrzahl.
- Zwei Tabs eines Browsers verlieren beim Abgleich keine Datensätze mehr (#899). Ein Abruf schreibt seine Datensätze und den Stand, bis zu dem er reicht, zusammen in die Ablage, und nur solange die Ablage noch dort steht, wo er begonnen hat; sonst holt der Tab Stand und Datensätze aus der Ablage und fragt von dort weiter. Der Neubeginn nach einer geänderten Eingrenzung ist ein einziger Schritt, ebenso der Start eines Tabs, der die Liste der Arten mit dem Stand liest und für seine Arten schreibt, und die Angabe, dass alle Datensätze da sind, kommt mit der letzten Seite. Laufen nach einem Update zwei Tabs verschiedener Fassungen, deren neuere eine Art Datensatz mehr kennt, schreibt die ältere keine Datensätze mehr in die Ablage, sobald die neuere sie führt (hört sie eine neue Eingrenzung zuerst, leert sie die Ablage noch für den Neubeginn, und die neuere zieht nach; wird die ältere später geöffnet, schreibt sie, bis die neuere die Ablage zurückholt und einmal alles neu zieht); die ältere hält, was sie zieht, in ihrem Speicher und bietet in der Leiste „Neu laden“ an, ebenso auf dem Bildschirm „Konflikte“ der Baustelle, der keine Leiste hat; im Büro sagen es auch die Karte „Stand des Abgleichs“ und die Zeile unter „Abgleich“. Die Artikelsuche zählt sie dabei nicht als ohne Netz. Warum: Die Tabs teilen sich die Ablage eines Betriebs und stimmten sich beim Abruf nicht ab. Begann einer nach einer neuen Eingrenzung von vorn und wurde mitten darin geschlossen, schrieb ein zweiter einen späteren Stand über Datensätze, die nie angekommen waren, und das Gerät blieb ohne sie, bis sich die Eingrenzung wieder änderte. Ein Tab, der noch eine Fassung von vor dieser ausführt, schreibt weiter ohne diese Prüfung; hat er den Stand der Ablage weitergeschoben, beginnt ein Tab dieser Fassung bei seinem nächsten Abgleich für die Ablage von vorn, statt den Stand zu übernehmen, auch wenn der Stand danach wieder derselbe ist, solange sich die Eingrenzung geändert hat. Beginnt ein solcher Tab zweimal neu und steht danach bei derselben Eingrenzung und demselben Stand wie zuvor, bleibt das unbemerkt.
- Am Telefon steht die Karte „Warenausgang“ eines Auftrags jetzt im Reiter „Belege“ unter den Belegen (#828). Seit #298 stand sie nur in der Spalte für breite Bildschirme und in keinem der vier Reiter, so dass im Büro am Telefon nicht zu sehen war, was ein Auftrag aus dem Lager genommen hat. Unter den Belegen, weil jede Buchung aus einem unterschriebenen Regiebericht kommt; jeder Kasten führt mit einem kleinen Knopf zu diesem Bericht, wie die Spalte „Bericht“ der Tabelle.
- Eine neue E-Mail-Adresse, deren Link abgelaufen ist, ohne dass jemand ihn geöffnet hat, wird jetzt entfernt, geprüft wird jede Stunde (#862), samt der Angabe, wer sie angefordert hat, und dem Hash des Links; das Löschkonzept nennt die Frist. Warum: Seit #754 wartete eine solche Adresse in `auth_address_confirmations` ohne Ende, obwohl sie zu nichts mehr taugt. Das Fundament bringt dafür `startAddressSweep` mit, die Haustechnik bindet den Lauf mit dem nächsten Submodul ein.
- Der Kopf einer Seite drückt seinen Titel nicht mehr auf einen Buchstaben je Zeile (#312). Ab 1024 Pixeln blieb er immer eine Zeile, und die Knöpfe behielten ihre Breite: ein festgeschriebenes Angebot mit seinen drei Folgebelegen schob den Titel zusammen und die Knöpfe bei 1024 Pixeln 63 Pixel über den Rand. Jetzt weicht der Titel bis auf 15rem, reicht das nicht, stehen die Knöpfe unter ihm und brechen dort um. Aufgefallen ist es, als die Prüfung der Breiten über die neuen Links der Pipeline zuerst ein solches Angebot traf.
- Ein Angebot, aus dem ein Wartungsvertrag wurde, bekommt keine Wiedervorlage mehr (#312). Bis jetzt galt es weiter als offen, weil ihm kein Beleg folgt, und die Fristen-Engine hätte 14 Tage nach dem Festschreiben die Aufgabe „Angebot nachfassen“ angelegt; der Vertrag ist aber sein Auftrag. In der Vertriebspipeline steht es deshalb unter „Abgeschlossen“.
- Die Brotkrume „Kunden“ über einem Beleg ohne Auftrag führt zur Liste der Kunden (#295). Warum: Sie zeigte auf `/kunden`, eine Adresse ohne Seite; aufgefallen ist es an der ersten Dauerrechnung, dem ersten Beleg ohne Auftrag, den die Prüfung der Breiten erreichte.
- Die Rechnung vor Ort aus #292 schreibt die Einheit einer Position kurz wie das gedruckte Dokument, „1 Std.“ statt
  „1 Stunden“ (#293). Warum: Neben einer Menge stand die ausgeschriebene Einheit der Auswahlliste, die nur im Plural
  passt.

### Sicherheit

- Die Triggerfunktionen des Fundaments, die mit den Rechten des Eigentümers der Tabellen laufen, darf nicht mehr jede Rolle ausführen (#975): das Protokoll, sein Schwärzen, die Instanz, die Versionen einer Datei und der Zähler des Abgleichs. Die Prüfung der Definer-Funktionen nimmt Triggerfunktionen nicht mehr aus (Migration 0150). Warum: Jede Rolle darf in ihrer Sitzung eine temporäre Tabelle anlegen und eine Triggerfunktion daran hängen, die sie ausführen darf; mit SQL als Anwendungsrolle ließen sich so Einträge im Protokoll eines anderen Mandanten schreiben. Trigger an den Tabellen feuern wie bisher, das Recht prüft PostgreSQL beim Anhängen. Die Triggerfunktionen der Anwendung waren schon gesperrt. Außerdem entzieht 0150 `PUBLIC` das Recht, im Schema `public` anzulegen; was eine Rolle einzeln bekommen hat, bleibt. Die Anwendung startet nicht, wenn ihre Rolle es doch hat, auch über eine Rolle, der sie angehört, oder wenn ihr dort schon Funktionen, Operatoren oder Typen gehören. Warum: Ein Cluster, der von einer Fassung vor PostgreSQL 15 kam, erlaubt es jeder Rolle, und was die Anwendungsrolle dort vorher anlegt, etwa eine Überladung von `to_jsonb`, fänden die Funktionen, die mit den Rechten des Eigentümers laufen. Und jede Funktion nennt das temporäre Schema zuletzt in ihrem Suchpfad, auch die zehn, die bisher keinen setzten, in den Bausteinen und für die Funktionen der Anwendung per `ALTER FUNCTION` in 0150. Warum: Nicht genannt, durchsucht PostgreSQL es für Tabellen und Typen zuerst, und einen Typ dort, etwa eine Domain mit eigener Prüfung, legt jede Rolle in ihrer Sitzung an; eine Funktion, die mit den Rechten des Eigentümers läuft und eine Variable dieses Typs deklariert, hätte die Prüfung mit diesen Rechten ausgeführt. Die Startprüfung lehnt jetzt auch eine Rolle ab, die selbst weder Superuser ist noch `BYPASSRLS` hat, aber per `SET ROLE` zu einer solchen Rolle wechseln kann. Warum: Beide Merkmale werden nicht vererbt, mit `SET ROLE` hat sie sie aber sofort. Gezählt wird jede Mitgliedschaft, auch eine ohne `SET`, denn mit `ADMIN OPTION` erlaubt sich eine Rolle das Wechseln zu einer Rolle mit `BYPASSRLS` selbst. Die Haustechnik braucht beim Anheben des Submoduls eine Migration wie 0150.
- Ein Tab lässt die Datensätze anderer Personen bei seinem nächsten Abgleich los, wenn ein anderer Tab desselben Browsers inzwischen nach einer kleineren Rolle von vorn begonnen hat, auch wenn die Ablage danach wieder beim selben Stand steht, sich die Eingrenzung seither noch einmal geändert hat oder der Tab gerade erst geöffnet wird (#899). Ein Neubeginn verwirft nur noch, solange die Ablage die Eingrenzung hält, nach der er die Arten gewählt hat, und ein Tab liest Stand, Eingrenzung und Datensätze der Ablage in einem Schritt. Warum: Der Tab verglich die Eingrenzung des Servers nur mit der, die die Ablage hält, nicht mit der, für die die Datensätze in seinem Speicher geholt waren, und zeigte die Datensätze der anderen bis zum Neuladen weiter.
- Jede Anfrage einer Seite nennt das Konto, für das die Seite arbeitet, und der Server lehnt sie mit 409 ab, bevor er etwas liest oder schreibt, wenn im Browser inzwischen ein anderes Konto angemeldet ist: an jeder Route der Anwendung, vor und nach der Wahl des Betriebs, im Bereich der Instanz und an den Routen der Anmeldung außer der Frage, wer angemeldet ist (#882). Die Seite fragt dann neu, wer angemeldet ist, und nimmt die Bildschirme der vorigen Person im selben Schritt weg, in dem sie das neue Konto nennt; was der Abgleich direkt an eine Route schreibt, nennt die Person, für die die Ablage geöffnet wurde. Ein Abmelden nennt das Konto, dessen Bildschirm es verlangt hat, und eine Abmeldung, die ohne Netz auf später wartet, beendet nur noch eine Sitzung dieses Kontos. Warum: Das Cookie einer Sitzung gehört dem Browser, nicht dem Tab. Meldete sich in einem zweiten Tab jemand anderes an, las und schrieb ein Tab, der noch für die erste Person offen war, unter dem Namen und mit den Rechten der zweiten; abgefangen war das bisher nur für Übertragung, Abruf und Upload des Abgleichs (#878). Ein Tab einer älteren Fassung nennt kein Konto und wird wie bisher angenommen, ebenso eine Datei, die der Browser vom Server in einem neuen Fenster öffnet. Was ein Abmelden in einem Tab der vorigen Person auf dem Gerät löscht, regelt #905, siehe „Behoben“.
- Ein Import aus DATANORM fragt bei jedem Lesen die gespeicherten Größen seiner Dateien, auch wenn er mit anderen Optionen neu gelesen oder übernommen wird. Warum: Nur der Start fragte sie, und ein Import aus der Zeit davor mit einer zu großen Lieferung lud beim erneuten Lesen alles in den einen Prozess.
- Das Aufdecken eines Zugangscodes liest Zeile und Wert unter einer Sperre, auf die eine Änderung des Werts wartet. Warum: Kam eine Änderung zwischen beide, zeigte das Aufdecken den neuen Wert und hielt im Protokoll den Zeitpunkt des alten fest.
- Wer die Abwesenheiten einer Person auf Überschneidung prüft, hält sie dabei, und eine Änderung an einer Abwesenheit schreibt nur, solange sie noch so ist, wie sie gelesen wurde. Warum: Zwei überlappende Anträge oder zwei Genehmigungen zugleich fanden die Tage beide frei, und eine Änderung schrieb auf eine Abwesenheit, die inzwischen zurückgezogen oder entschieden war.
- Die Belehrungen per Mail gehen nur hinaus, solange der Auftrag noch dem Kunden gehört, dessen Adresse die Route genommen hat. Warum: Adresse und Inhalt kamen aus zwei Transaktionen, und gab das Büro den Auftrag dazwischen einem anderen Kunden, gingen dessen Angaben an die Adresse des ersten.
- Die Belehrungen und die Kalenderdatei, die eine Mail beim Versand mitbekommt, entstehen nur für den Kunden, für den die Mail geschrieben wurde, geprüft an derselben Lesung, aus der sie gedruckt werden. Warum: Der Versand prüfte den Kunden in einer eigenen Transaktion und las Auftrag, Kunde und Objekt danach in einer zweiten; gab das Büro den Auftrag dazwischen einem anderen Kunden, standen dessen Name und Anschrift im Anhang an die Adresse des ersten. Bei einer Mail von vor der Fassung, die ihren Kunden festhält, lässt sich ein solcher Wechsel weiterhin nicht feststellen.
- Eine Anmeldung, die das Passwort oder den Passkey geprüft hat, kurz bevor die Zugangsdaten zurückgenommen wurden, bekommt keine Sitzung mehr. Jedes Konto führt dafür einen Zähler seiner Zugangsdaten: Ein neues Passwort auf jedem der drei Wege (ändern, Link aus der Mail, Befehlszeile), das Abmelden der anderen Geräte, das Einrichten der App und das Entfernen eines Kontos zählen es hoch, in derselben Transaktion, die die Sitzungen beendet. Eine Anmeldung nimmt den Stand, bevor sie etwas davon liest, und die Datenbank nimmt keine Sitzung, deren Stand nicht mehr der des Kontos ist; jede Anfrage fragt dasselbe noch einmal. Eine Anmeldung, die auf ihren zweiten Faktor wartet, und ein offener Link zum Zurücksetzen enden mit, eine gewöhnliche Anmeldung mit der App oder einem Passkey zählt nicht hoch, und ein Passwortwechsel meldet die anderen Geräte immer ab, auch wenn die Anfrage es nicht verlangt, und schreibt nichts, wenn ein Widerruf ihn überholt hat. Warum: Das Beenden aller Sitzungen erreichte keine Sitzung, die in genau diesem Moment geschrieben wurde. Sie war gegen das alte Passwort geprüft und kam erst nach dem Löschen der alten Sitzungen in die Datenbank. Eine Sitzung, die eine ältere Fassung während eines Updates schreibt, gilt nach dem Update nicht; wer sich in diesem Moment angemeldet hat, meldet sich noch einmal an.
- better-auth und sein Passkey-Baustein stehen auf 1.7.18. Warum: Der Baustein lehnt seither selbst eine Antwort ohne Bestätigung am Gerät ab; die eigene Prüfung dahinter bleibt als zweite, und die Meldung der Oberfläche nennt diesen Grund jetzt mit. Den Wettlauf zwischen Widerruf und Anmeldung schließt die Fassung nur für Sitzungen in einem zweiten Speicher, OpenGewerk hält sie allein in der Datenbank, darum der Zähler oben.
- Meldet sich ein Browser für Push bei einer anderen Person desselben Betriebs an, bekommt er eine neue Zeile, und was für die vorige Person noch wartete, wird verworfen. Warum: Die Zeile wechselte nur ihren Besitzer und behielt ihre Kennung, und Nachrichten, die schon für die vorige Person eingereiht waren, gingen an den Browser der neuen. Melden zwei denselben Browser zugleich an, kommen sie nacheinander dran. Eine Nachricht, die im selben Augenblick schon gesendet wird, geht noch hinaus.
- Eine Mail an einen Kunden hält fest, für wen sie geschrieben wurde. Gehört ihr Auftrag beim Versand einem anderen Kunden, geht sie nicht mehr hinaus, und die Löschung eines Kunden leert jede Mail an ihn, auch seine Erinnerungen. Warum: Der Anhang einer Mail wurde beim Versand aus dem heutigen Stand von Auftrag, Objekt und Kunde gemacht, und gab das Büro den Auftrag vorher einem anderen, gingen dessen Angaben an die Adresse des ersten; eine Erinnerung nannte nichts, worüber die Löschung sie fand (#896). Bei einer Mail von vor dieser Fassung lässt sich ein solcher Wechsel nicht mehr feststellen.
- Eine Nachricht an einen Kunden, der nach ihrem Einreihen auf einen Antrag auf Löschung eingeschränkt wurde, geht nicht mehr hinaus und wird mit diesem Grund aufgegeben. Warum: Das Einreihen fragte die Einschränkung schon (#845), der Versand nicht mehr, und eine Nachricht von vorher ging samt Beleg an den Kunden, nachdem seine Verarbeitung eingeschränkt war. Eine Nachricht, die im selben Augenblick schon gesendet wird, geht noch hinaus.
- Eine Einladung tritt nur mit dem Konto bei, das beim Öffnen des Links für die Adresse da war, oder mit einem neuen, das sie selbst anlegt. Warum: Entstand das Konto der Adresse in der Zwischenzeit, etwa über `add-staff` auf dem Server, bekam es die Mitgliedschaft, ohne dass sich jemand damit angemeldet hatte. Jetzt heißt es auch dann: erst anmelden.
- Einen Urlaubsantrag zurückziehen und über ihn entscheiden geht nur, solange er im Moment des Schreibens noch offen ist. Warum: Beides prüfte den Stand beim Lesen und schrieb danach nur über die Kennung; zog jemand seinen Antrag zurück, während das Büro entschied, verschwand eine entschiedene Abwesenheit, die nur das Büro entfernen darf, oder ein zurückgezogener Antrag wurde noch genehmigt.
- Ein Markdown-Text mit vielen öffnenden eckigen Klammern wird in einem Durchgang gelesen, im PDF wie auf dem Bildschirm. Warum: Jede Klammer ohne den Rest eines Verweises ließ die Suche bis zum Ende der Zeile laufen, und ein kurzer Text mit zehntausenden Klammern hielt den Server oder den Browser für Sekunden an. Ein Verweis, dessen Worte oder Ziel selbst eine öffnende eckige Klammer enthalten, wird dadurch nicht mehr als Verweis gelesen und bleibt Text.
- Die Sicherheitsrichtlinie eines gedruckten Dokuments steht nur dann im Kopf der Seite, wenn dieser vor allem anderen steht, sonst am Anfang der Seite. Warum: Ein `<head>` in einem Kommentar galt als Kopf der Seite, die Richtlinie landete im Kommentar, und der Browser des Renderers lud dann, was die Seite verlangte.
- Ein gedrucktes Protokoll gibt den Tag einer Unterschrift als Text aus, und ein Formular nimmt als Zeitpunkt einer Unterschrift nur einen echten Zeitpunkt an. Warum: Der Zeitpunkt war eine beliebige Zeichenkette und stand ungeschützt im HTML; ein Wert, der einen Kommentar öffnete, versteckte im Druck alle Unterschriften danach.
- Ein Import aus DATANORM wird schon beim Anlegen abgelehnt, wenn seine Dateien zusammen größer sind, als sich eine Lieferung entpacken darf (400 MB). Warum: Die Größen standen bei den gespeicherten Dateien, geprüft wurde aber erst nach dem Laden, und eine kleine Anfrage konnte so Gigabytes in den einen Prozess der Anwendung holen.
- Die Löschung eines Jahres einer Person nimmt ihre Zeiteinträge Ebene für Ebene, jede Runde nur mit ihren eigenen Einträgen. Warum: Jede Runde nannte alle übrigen Einträge, und eine lange Kette von Korrekturen kostete mit dem Quadrat ihrer Länge.
- Gleich benannte Dateien im Archiv einer Auskunft zählen dort weiter, wo der Name zuletzt stand. Warum: Jede weitere Datei desselben Namens fing wieder bei 2 an, und viele gleiche Namen kosteten mit dem Quadrat ihrer Zahl.
- Ein Verlangen auf vorzeitigen Beginn hält den Wortlaut der Belehrungen fest, unter dem der Kunde unterschrieben hat, und sein PDF druckt genau diesen. Warum: Das PDF setzte den Wortlaut bei jedem Druck neu aus den Einstellungen zusammen, und wer die Belehrungen anders formulierte, ließ eine bestehende Unterschrift unter Worten erscheinen, die der Kunde nie gelesen hat. Ein Verlangen, das vor #889 auf einem Stand von `main` entstand, hat nur seine Prüfsumme: Es wird mit dem Wortlaut der Einstellungen gedruckt, solange der noch zu ihr passt, sonst lehnt der Druck mit einem Satz ab. Diese Prüfung ist nur so stark wie die alte Prüfsumme mit 32 Bit.
- Die Wahl der Belehrungen eines Belegs sperrt den Beleg, bevor sie nachsieht, ob er noch ein Entwurf ist. Warum: Landete eine Unterschrift oder ein Festschreiben zwischen der Prüfung und dem Schreiben, änderte die Wahl die Belehrungen eines schon unterschriebenen Belegs.
- Was ein Kunde unterschreibt, hält der Server jetzt mit SHA-256 gegen den Beleg, und dazu gehören auch der Kopf der Seite (Betreff, Belegdatum, Kunde und Auftrag) und die Fassung der Definition der Berichtsfelder. Warum: Die Prüfsumme hatte 32 Bit, und wer einen Entwurf schreiben darf, hätte einen anderen Text mit derselben Prüfsumme bauen können, unter dem die echte Unterschrift landet; einen anderen Kunden, Auftrag oder ein anderes Datum und eine andere Fassung der Felddefinition mit anderen Beschriftungen und Einheiten bemerkte sie gar nicht. Kunde und Auftrag zählen über ihre Kennung, ein berichtigter Name ist also keine andere Seite. Eine Unterschrift, die ein Gerät bei dem Update noch mit der alten Prüfsumme wartet, kommt als Konflikt zurück und muss neu geleistet werden.
- Der Abgleich gibt den Wert eines Zugangs nur mit dem Zeitpunkt heraus, zu dem er gesetzt wurde, und hält auch nur dieses Paar als zugestellt fest. Warum: Zeile und verschlüsselter Wert wurden in zwei Schritten gelesen, und ein dazwischen gesetzter neuer Wert ging mit dem Zeitpunkt des alten hinaus, sodass das Protokoll, wer welchen Wert bekam, nicht mehr stimmte.
- Der Abgleich nimmt keine Änderung mehr an, die ein Feld zweimal nennt, und fragt bei einem Löschen den übergeordneten Datensatz, unter dem der Datensatz steht, nicht den, den ein Feld des Löschens nennt; die Liste der Konflikte zeigt die Werte eines Datensatzes nur noch, wo ein Abgleich ihn der Person auch geben würde, und nie den Stempel der letzten Änderung, auch bei Konflikten von vorher. Warum: Die Prüfung des übergeordneten Datensatzes fragte den ersten von zwei Werten und geschrieben wurde der zweite, ein Löschen mit einem solchen Feld ging an einem festgeschriebenen Beleg vorbei, und ein Konflikt verriet, was in einem Datensatz steht, den die Person nicht holen darf, samt Zeit, Person und Gerät der letzten Änderung.
- Der Abgleich gibt Kunden, Lieferanten, Objekte, Anlagen, Aufträge mit ihren Terminen, Belege, Aufgaben, Anhänge und Artikel nur noch, wem auch die gewöhnlichen Routen das Lesen erlauben, etwa Belege nur mit „Belege ansehen“; Kontakte gibt er wie ihre Routen, die eines Lieferanten mit „Lieferanten ansehen“, die übrigen mit „Kunden ansehen“. Fehlt das Recht, meldet er sie als auf nichts eingegrenzt, und ein Gerät verwirft, was es davon hält, auch eines, das schon vor der ersten Eingrenzung geholt hatte. Warum: Bis jetzt reichte das Recht zum Abgleich, und eine selbst zusammengestellte Rolle ohne Leserecht bekam über den Abgleich, was ihr die Routen verweigern. Für die mitgelieferten Rollen ändert sich nichts.
- Server und gespeichertes Passwort des Mailservers eines Betriebs kommen jetzt aus einem Stand der Datenbank, beim Versand wie bei der Prüfung der Verbindung, und jedes Speichern und Entfernen der Einstellungen nimmt zuerst eine Sperre je Betrieb. Warum: Las eine Prüfung den Server und das Passwort getrennt, oder speicherten zwei Leute gleichzeitig, konnte das Passwort für den einen Server an einen anderen gehen, den jemand mit dem Recht auf die Einstellungen dazwischen eingetragen hatte.
- Ein Browser, auf dem nacheinander zwei Leute arbeiten, gibt dem zweiten nichts mehr vom ersten: Ein Abmelden, das der Server ohne Netz nicht gehört hat, beendet die alte Sitzung beim nächsten Start, bevor etwas geöffnet wird, erkannt an ihrer Kennung beim Server und nicht an der Uhr des Geräts, auch nach einem zweiten Abmelden ohne Netz; jede neue Anmeldung lässt die gemerkte Kennung fallen, und kennt der Browser keine, beendet er die Sitzung, die er findet; die Antworten der Bildschirme gehen aus dem Zwischenspeicher, sobald ein anderes Konto oder ein anderer Betrieb angemeldet ist; und das Abmelden löscht die Ablagen aller Betriebe, die der Browser geöffnet hat, auch wo er seine Datenbanken nicht auflisten kann; Ablagen, die eine ältere Fassung dort geöffnet hat, findet es über die Betriebe des angemeldeten Kontos. Warum: Bis jetzt öffnete der nächste Start die alte Sitzung wieder, ein Bildschirm zeigte bis zur neuen Antwort die Auskunftsanfragen oder Push-Einstellungen des vorigen Kontos, und auf manchen Browsern blieben Ablagen früherer Betriebe mit ihren Daten liegen.
- Was ein Gerät vom Server geholt hat, gehört dem Konto, für das es geholt wurde: Öffnet ein anderes Konto desselben Betriebs die Ablage im selben Browser, gehen Datensätze, Konflikte, zwischengespeicherte Dateien und der Stand des Abgleichs, bevor ein Bildschirm sie liest; Warteschlange, wartende Fotos und was das Gerät für sich behält, etwa eine laufende Stoppuhr, bleiben für ihre Person. Eine Ablage aus der Zeit vor diesem Update sagt nicht, für wen sie geholt wurde, und gilt deshalb als die eines anderen Kontos: Das erste Konto, das sie öffnet, holt alles neu; ohne Netz zeigt das Gerät bis zum ersten Abgleich nichts davon. Eine Änderung oder ein Foto, das eine Fassung vor 0.5.0 eingereiht und nie gesendet hat, nennt keine Person und geht nicht mehr hinaus, auch nicht unter dem Namen dessen, der die Ablage als Nächstes öffnet; es wartet auf dem Gerät, bis die angemeldete Person ausdrücklich bestätigt, es erfasst zu haben, und geht dann unter ihrem Namen und mit ihren Rechten hinaus. Gezeigt wird es unter „Abgleich“ im Büro und unter „Konflikte“ auf der Baustelle, mit einer Leiste dorthin; „Verwerfen“ nimmt es vom Gerät, wie es auch das Abmelden tut, das es mitzählt. Einschränkung: Die Karte zeigt, was diese Einträge schreiben, und ihre Fotos jedem Konto, das die Ablage im selben Browser öffnet, auch einem, das den zugehörigen Datensatz nicht sehen darf; ohne den Inhalt erkennt niemand die eigenen wieder. Ein Tab, der noch für das vorige Konto offen ist, liest und schreibt davon nichts mehr und meldet sich ab, auch wenn bei ihm noch Änderungen warten oder die Übernahme genau in seinen Start fällt; direkt an eine Route schreibt er nach der Übernahme ebenfalls nicht mehr. Bei allen übrigen Anfragen prüft der Server das Konto seit #882, siehe oben. Übertragung, Abgleich und Upload nennen dazu das Konto, für das sie laufen; ist im Browser inzwischen ein anderes angemeldet, lehnt der Server ab, bevor er etwas schreibt oder herausgibt, und der Tab meldet sich ab. Warum: Bis jetzt sah das nächste Konto bis zum ersten Abgleich, was für das vorige geholt worden war, Zugangscodes von Objekten eingeschlossen, und ein Client, der für das vorige weiterlief, schickte dessen Änderungen unter dem neuen Namen.
- Eine E-Mail-Adresse, die die Leitung eines Mandanten für eine Person korrigiert hat, gilt beim Öffnen des Links nur noch, wenn die Korrektur dann noch hätte gemacht werden dürfen: das Konto arbeitet weiter nur in diesem Mandanten und betreibt die Instanz nicht, und wer korrigiert hat, ist dort nicht gesperrt, hat keinen letzten Tag hinter sich und hat weiter das Recht, die Leute des Betriebs zu verwalten. Geprüft wird das Konto in der Transaktion, die die Adresse setzt, unter einer Sperre auf seiner Zeile, so dass ein gleichzeitiger Beitritt wartet oder gesehen wird. Warum: Bis jetzt galt der Link auch, nachdem das Konto einem weiteren Mandanten beigetreten war, und die Leitung des ersten hätte die Adresse für die Wiederherstellung eines Kontos umgelenkt, das ihr nicht mehr allein gehört.
- Eine Einladung, die per Mail kam, bestätigt keine Adresse mehr: Ein Konto aus einer Einladung ist unbestätigt, bis die Person ihre Adresse über den Link der Instanz unter „Konto“ bestätigt, und ein bestehendes Konto wird durch den Beitritt nicht bestätigt. Beitreten geht über den Link aus der Mail wie bisher. Warum: Die Einladung geht über den Mailserver des Mandanten, den dessen Leitung einrichtet und lesen kann; sie hätte so ein Konto unter einer fremden, noch freien Adresse als bestätigt anlegen können.
- Grenzen für Arbeit, die mit einer Eingabe wuchs, vor der Arbeit: Bei den gelesenen Einträgen eines ZIP-Archivs darf die Summe der gepackten Größen die Archivgröße nicht überschreiten und jeder lokale Header-Offset nur einmal vorkommen; unterschiedliche Offsets schließen überlappende Datenbereiche nicht aus; eine Arbeitsmappe klassifiziert jedes eigene Zahlenformat einmal, wie viele Stile es auch nennen, und beendet eine geteilte Zeichenkette oder Zelle nur, wo eine begonnen hat; die Planung eines DATANORM-Imports sucht die nächste freie Nummer mit Kürzel dort weiter, wo sie zuletzt aufgehört hat, statt bei jeder Schreibweise einer Nummer von vorn; der Lauf der Fristen sammelt die Protokolle einer Anlage, ohne die Liste für jedes zu kopieren; und die Zeichnung der Kennzeichnung einer Haltbarkeitsgarantie, rund 300 KB, steht einmal im Beleg, jede Anlage verwendet sie und trägt nur ihre drei Felder. Warum: Jeder dieser Wege ließ eine kleine Datei oder ein Beleg den Server Sekunden bis Minuten rechnen oder Hunderte Megabyte belegen und hielt so andere Anfragen und die Importe anderer Betriebe auf.
- Der Abgleich schickt einem Gerät nur noch, was die Regeln der Anwendung einem Gerät zuordnen. Bis jetzt gingen mit `GET /sync` auch die Tabellen mit, die nur Spalten des Abgleichs tragen und auf dem Server bleiben sollen: die Akten der Beschäftigten, ihre Arbeitszeiten, Qualifikationen, Abwesenheiten samt Krankheit, Urlaubsansprüche und Feiertage, an jeden mit dem Recht `sync.read`, also auch an Monteure. Kein Gerät hat sie gespeichert, in der Antwort standen sie trotzdem. Jetzt fragt der Abruf im Fundament nach der Regel jeder Entität und lässt aus, was keine hat. Warum: Diese Daten liest jede Person nur online und nur für sich, das Büro mit eigenem Recht; der Abgleich darf daran nichts ändern.
- Eine Abwesenheit liegt in den Jahren 2000 bis 2100, wie schon der Urlaubsanspruch eines Jahres, und das Zeitkonto beantwortet nur Zeiträume in den Jahren 1900 bis 2100. Kein Zeitraum wird länger gezählt als diese Jahre, auch nicht aus Daten von früher (`daysFrom` lehnt ab statt zu zählen). Warum: Ein Antrag von `0001-01-01` bis `9999-12-31` oder ein Zeitkonto mit einem Tag im Jahr 1 ließ den Server Millionen Tage einzeln aufbauen, bis der Speicher ausging, und hielt so jede andere Anfrage desselben Prozesses auf.
- Sicherung, Prüfung, Rückspielen und Zeitplan lesen die Datenbank als `postgres` nur noch mit `search_path = pg_catalog`, in einer Transaktion, die die Tabelle zuerst sperrt, dann im Katalog prüft, dass sie eine gewöhnliche Tabelle mit Spalten aus `pg_catalog` ist, und erst dann liest (`checked_query` in `docker/backup/superuser-reads.sh`). Die Sperre hält die Antwort bis zum Lesen: umbenennen lässt sich die Tabelle erst danach. Bis jetzt fragten `backup.sh`, `verify.sh`, `restore.sh` und der Zeitplan (`schedule.sh`) nach dem Rückspielen `audit_chains`, `audit_entries`, `tenants` und `instance_settings` unqualifiziert ab; ein manipuliertes Archiv hätte dort eine Sicht hinterlassen können, deren Funktion dann als Superuser läuft, mehr als der Eigentümer der Tabellen darf. Warum: Das Rückspielen beschränkt `pg_restore` absichtlich auf `opengewerk_owner`, und diese Grenze soll auch danach gelten. Ein neuer Schritt in „Sicherung und Rückspielen“ setzt eine solche Sicht ein und verlangt, dass die Sicherung anhält, bevor sie läuft.
- Der Renderer für PDFs läuft auf `browserless/chromium` 2.62.0 statt 2.57.3, im Stapel, im Job der E-Rechnung und in
  der Anleitung für die Entwicklung (#856, #925). Warum: 2.58.3 bringt Node 26.13.0 mit, 2.62.0 ist die neueste
  Fassung, und der Job der E-Rechnung prüft nur, was auch im Betrieb läuft.
- Die Abhängigkeiten tragen keine Fassung mit offener Sicherheitsmeldung mehr. Nest steht auf 12.3.3, das multer
  2.5.0 mitbringt (GHSA-q7qp-rjg7-q26m, ein abgebrochener Upload konnte Anfragen auf Dauer belegen). happy-dom 21.0.4 steht auch an der
  Wurzel, damit kein Test mehr 20.14.5 nachzieht. Für minimatch, glob und das alte esbuild unter drizzle-kit setzt
  `pnpm-workspace.yaml` Overrides, die nur die betroffenen Fassungen anheben. deepmerge hat keine reparierte Fassung;
  `@rollup/plugin-node-resolve` kopierte damit nur seine eigenen Vorgaben und tut das jetzt über einen Patch mit
  `structuredClone`, sodass deepmerge ganz aus dem Baum ist. Warum: Dependabot meldete acht offene Befunde, und jeder
  Override fällt weg, sobald das Paket darüber selbst eine reparierte Fassung verlangt.

## [0.7.0] - 2026-11-03

Die siebte Fassung bringt den größten Teil von Phase 2, dem Kern für Elektro und PV. Zu den Prüfungen kommen das
Protokoll der Wiederholungsprüfung nach DIN VDE 0105-100, das Geräteverzeichnis mit der Prüfung nach DGUV Vorschrift
3, die Prüfung der Elektroinstallation als Prüfbericht je Objekt und die Prüffrist der Erstprüfung, jeweils mit der
Frist der nächsten Prüfung. Für PV, Wallbox und Speicher gibt es das Inbetriebsetzungsprotokoll nach VDE-AR-N 4105,
die PV-Anlagendokumentation, die Netzbetreiber mit Anmeldung, Fertigmeldung und der Ausfüllhilfe für das
Marktstammdatenregister, die Inbetriebnahme von Wallbox und Speicher und die Förderunterlagen. Am Auftrag stehen
jetzt das Abnahmeprotokoll mit der Gewährleistungsfrist, die Aufforderung zur Abnahme und die Mängel mit Status und
Mängelbericht.

Dazu kommen Material und Lager: Verkaufspreise aus Einkaufspreis und Aufschlag, der Metallzuschlag, der Import aus
DATANORM mit eigenen Bildschirmen, die Kennzeichnung einer Haltbarkeitsgarantie des Herstellers, Lagerorte und
Fahrzeuge mit Bestand, der Lieferschein und das Scannen von Material auf der Baustelle. Für die Leute im Betrieb
gibt es die Mitarbeiterakte, Urlaub und Krankheit mit den gesetzlichen Feiertagen, das Zeitkonto, die Plantafel und
das Kalender-Abo. Entwürfe lassen sich löschen, im Büro und auf der Baustelle.

Noch nicht dabei sind aus Phase 2 die Serviceaufträge, der Notdienst, Wartungsverträge mit Dauerrechnung, die
Erinnerungen an Kunden, Leads und die Kommunikationshistorie, die DSGVO-Funktionen, die Hilfe und der Import aus
Messgeräten. Ein Update braucht keinen eigenen Schritt, die neuen Migrationen laufen beim Start. Vor dem produktiven
Einsatz stehen weiter die fachliche Abnahme der Regelpakete und Grenzwerte (#31) und der Praxistest der E-Rechnung
bei einem echten Empfänger (#133).

### Hinzugefügt

- Mängel und Reklamationen mit Status und Mängelbericht (#311), nach der Feature-Gliederung v2.61 und den Tafeln
  aus Version 123 des Canvas: Ein Mangel hängt an einem Auftrag, an einer Anlage oder an beiden, mit Beschreibung,
  wer ihn gemeldet hat und wann, der Frist des Kunden zur Beseitigung und Fotos, die bei den Dateien des Auftrags
  oder der Anlage liegen und dem Mangel zugeordnet sind (Migration 0119). Auf der Baustelle entsteht er am Auftrag
  ohne Netz, im Büro auch als Reklamation an einer Anlage. Jeder Schritt (in Bearbeitung, behoben, abgenommen) ist
  ein eigener Eintrag mit Person und Uhrzeit; abgenommen ist ein Mangel erst mit Name und Unterschrift des Kunden
  auf dem Gerät, danach ändert er sich nicht mehr. Die Vorbehalte eines unterschriebenen Abnahmeprotokolls werden
  von der Datenbank zu Mängeln, eine Zeile je Mangel. Ein Mangel nach der Abnahme zeigt, ob der Tag seiner Meldung in
  der Gewährleistung liegt. Aus der Frist des Kunden wird die neue Frist „Mangel beseitigen“, und je Auftrag gibt es
  den Mängelbericht als PDF mit Verlauf, Unterschrift und Fotos. Warum: Bisher standen Mängel nur als Text im
  Abnahmeprotokoll, ohne Stand, ohne Frist und ohne Nachweis, wann sie beseitigt und abgenommen wurden.

- Abnahmeprotokoll nach § 640 BGB mit Gewährleistungsfrist ab Abnahme (#310), nach der Feature-Gliederung v2.60 und
  den Tafeln aus Version 121 des Canvas: Die Abnahme ist ein Formular am Auftrag, auf dem Gerät ausgefüllt und
  vorbelegt aus Kunde und Auftrag, mit dem Ergebnis (abgenommen, mit Vorbehalten, verweigert), den Vorbehalten wegen
  bekannter Mängel, dem Vorbehalt einer Vertragsstrafe, Bauwerk, VOB/B und Wartung, Foto und den Unterschriften von
  Auftraggeber und Auftragnehmer; danach ändert es sich nicht mehr. Bauwerk und VOB/B stehen am Auftrag, mit einem
  Vorschlag nach der Art (Migration 0118). Aus dem letzten unterschriebenen Protokoll wird die neue Frist
  „Gewährleistung endet“, fünf oder zwei Jahre nach § 634a BGB, vier nach § 13 Abs. 4 VOB/B und bei VOB/B ohne
  übertragene Wartung zwei für die wartungsbedürftigen Teile, als Regelpaket `warranty`. Das PDF des Protokolls nennt
  das Ende der Gewährleistung; die Aufforderung zur Abnahme mit Frist entsteht am Auftrag als Brief, bei einer
  privaten Kundin mit dem Hinweis nach § 640 Abs. 2 Satz 2 BGB. An der Anlage folgt die Gewährleistung aus der
  Abnahme, die Herstellergarantie hat ein eigenes Feld. Warum: Mit dem Tag der Abnahme beginnt die Gewährleistung,
  und bisher hielt OpenGewerk weder den Tag noch die Frist.

- Wallbox und Speicher: Inbetriebnahme, Förderunterlagen und Prüfintervalle (#307), nach der Feature-Gliederung v2.59
  und den Tafeln aus Version 120 des Canvas: Eine Wallbox bekommt ihr Inbetriebnahmeprotokoll als Erstprüfung nach
  DIN VDE 0100-600 mit den Anforderungen der DIN VDE 0100-722, mit RCD je Ladepunkt höchstens 30 mA, Schutz bei
  Gleichfehlerströmen (RCD Typ B oder Fehlergleichstrom-Überwachung höchstens 6 mA, beides als Regel im Paket Elektro
  0.9.0) und der Prüffrist bis zur ersten Wiederholungsprüfung, aus der die Frist an der Anlage wird; der Prüfbericht je
  Objekt nennt es als Prüfung der Anlage. Ein Speicher bekommt das Inbetriebnahmeprotokoll nach den Angaben des
  Herstellers neben dem nach VDE-AR-N 4105, das allein hinter der Fertigmeldung an den Netzbetreiber geht. Speicher und
  Wallbox nennen ihre nutzbare Kapazität und Bemessungsleistung (Migration 0117), und Anmeldung, Fertigmeldung und
  Ausfüllhilfe drucken sie statt leerer Zeilen. Förderprogramme sind Vorlagen unter „Stammdaten“: die Nachweise eines
  Programms in seiner Reihenfolge, aus OpenGewerk oder vom Betreiber, und der Text der Fachunternehmererklärung mit
  Platzhaltern. An einer PV-Anlage, einem Speicher oder einer Wallbox entstehen daraus die Förderunterlagen als ein PDF:
  die Liste der Nachweise mit dem, was beiliegt, fehlt oder der Betreiber bringt, dahinter Erklärung, Seriennummern,
  Inbetriebnahmeprotokolle, Fotos und Rechnungen. Neue Rechte „Förderprogramme ansehen“ und „Förderprogramme pflegen“
  für Inhaber und Büro. Warum: Nach der Montage einer Wallbox oder eines Speichers fehlten Protokoll, Frist und die
  Unterlagen für die Förderung, und Förderprogramme wechseln zu oft, um sie in den Code zu schreiben.
- Netzbetreiber, Netzbetreiber-Anmeldung und die Ausfüllhilfe für das Marktstammdatenregister (#306), nach der
  Feature-Gliederung v2.58 und den Tafeln aus Version 117 des Canvas: Unter „Stammdaten“ pflegen Inhaber und Büro ihre
  Netzbetreiber mit dem, was sie verlangen, ihrem Portal, einem Ansprechpartner und der Eintragung des Betriebs in ihr
  Installateurverzeichnis (Nummer, gültig bis, verantwortliche Elektrofachkraft). Vor dem letzten Tag einer Eintragung
  erinnert die neue Frist „Eintragung im Installateurverzeichnis läuft ab“ (Paket Elektro 0.8.0). Eine PV-Anlage und ein
  Speicher oder eine Wallbox, die zu keiner PV-Anlage gehören, nennen ihren Netzbetreiber und die Kennung dort
  (Migration 0116). Daraus entstehen Anmeldung und Fertigmeldung als vorausgefüllte Datenblätter mit der Eintragung des
  Betriebs als E-Installateur-Nachweis; hinter der Fertigmeldung folgen die unterschriebenen Inbetriebsetzungsprotokolle.
  Die Ausfüllhilfe nennt jede Frage, die das Register nach der Anlage zur MaStRV an Betreiber, Solareinheit, EEG-Anlage
  und Speicher stellt, mit der Antwort aus der Anlage oder einer Zeile für den Betreiber, und oben seine Frist von einem
  Monat nach der Inbetriebnahme (§ 5 Abs. 5 MaStRV, als Regel im Paket). Neue Rechte „Netzbetreiber ansehen“ und
  „Netzbetreiber pflegen“ für Inhaber und Büro. Warum: Jede PV-Anlage, jeder Speicher und jede Wallbox geht an den
  Netzbetreiber, und alles, was er und das Register fragen, steht schon in Kunde, Objekt und PV-Struktur.
- Die PV-Anlagendokumentation (#305), nach der Feature-Gliederung v2.57 und den Tafeln aus Version 115 des Canvas:
  die Prüfung der Gleichstromseite nach DIN EN IEC 62446-1 als Formular, je String aus der PV-Struktur mit Polarität,
  Leerlaufspannung, Kurzschlussstrom und Isolationswiderstand gegen den Mindestwert von 1 MΩ (Paket Elektro 0.7.0); die
  Ertragsprognose als Wert mit Quelle an der PV-Anlage (Migration 0115); „Stringplan und Komponentenliste“ als PDF aus
  der Struktur; und an der PV-Anlage im Büro „Übergeben“, das die Mappe für den Betreiber festhält: Komponenten,
  Stringplan, Ertragsprognose und die letzten unterschriebenen Protokolle, so wie an diesem Tag, als ein PDF. Eine
  Übergabe lässt sich weder ändern noch löschen. Warum: Ein Betrieb übergibt jede PV-Anlage mit ihren Unterlagen, und
  was er übergeben hat, muss er später genau so wieder zeigen können.
- Das Inbetriebsetzungsprotokoll nach VDE-AR-N 4105 (#304), nach der Feature-Gliederung v2.56 und den Tafeln aus
  Version 113 des Canvas: An einer PV-Anlage oder einem Speicher entsteht es nach Formular F.9 der Fassung 2026-03,
  vorbelegt aus dem Kunden des Objekts und der PV-Struktur (Anlagenbetreiber mit Anschrift, Wechselrichter, Speicher,
  Zählernummer, SAmax, PAmax und Modulleistung). Die Begrenzung der Einspeisung auf 60 Prozent ohne intelligentes
  Messsystem steht als Regel mit Gültigkeit ab dem 25.02.2025 im Paket Elektro 0.6.0 und wird gemessen wie ein
  Messwert. Anlagenbetreiber und Elektrofachbetrieb unterschreiben auf dem Gerät, der Betrieb zuletzt; dafür nimmt der
  Schritt „Unterschreiben“ auf der Baustelle jetzt alle Unterschriften eines Formulars auf. Neu in der Formular-Engine
  des Fundaments ist das Feld „Datum“, hier für den ersten Netzparallelbetrieb, und ein Formular kann sagen, für welche
  Arten von Anlagen es ist, was es aus der Struktur vorbelegt und dass es keine Prüfung ist: der Prüfbericht je Objekt
  nennt es nicht. Warum: Jeder PV-Anlage folgt das Protokoll für den Netzbetreiber, und alles, was es fragt, steht
  schon in Kunde, Objekt und PV-Struktur.
- Die Prüfung der Elektroinstallation als Prüfbericht je Objekt (#302), nach der Feature-Gliederung v2.53 und den
  Tafeln aus Version 109 des Canvas: Am Objekt im Büro öffnet „Prüfung der Elektroinstallation“ ein PDF, dessen erste
  Seite das Ergebnis des Ganzen nennt, je Anlage die letzte unterschriebene Prüfung der ganzen Anlage
  (Wiederholungsprüfung oder Erstprüfung) und je Gerät die letzte Prüfung nach DGUV Vorschrift 3, jeweils mit Ergebnis
  und dem Tag der nächsten, dazu den nächsten Prüftag am Objekt. Dahinter folgt das Protokoll jeder Anlage, wie es für
  sich gedruckt wird. Eine Erstprüfung nach einer Erweiterung oder Änderung zählt nicht als Prüfung der ganzen Anlage,
  eine Heizung erscheint nur, wenn sie mit einem Protokoll einer Anlage geprüft ist. Warum: Ein Betrieb gibt seinem Kunden
  nach der Prüfung nach DIN VDE 0100-600, DIN VDE 0105-100 und DGUV Vorschrift 3 einen Bericht über das ganze Objekt,
  ohne etwas doppelt zu erfassen; die Fristen bleiben an den Protokollen.
- Die Erstprüfung nach DIN VDE 0100-600 nennt die Prüffrist bis zur ersten Wiederholungsprüfung (#814), nach der
  Feature-Gliederung v2.52: Fassung 3 des Protokolls hat das Feld im Ergebnis, mit den Prüffristen aus Tabelle 1A der
  DGUV Vorschrift 3 als Hinweis. Bei einer Neuanlage ist es Pflicht, und aus dem unterschriebenen Protokoll wird die
  Frist „Wiederholungsprüfung der Anlage“; nach einer Erweiterung oder Änderung bleibt die Frist der letzten Prüfung
  stehen, das Formular und das PDF sagen das an Stelle des Tags. Protokolle der Fassungen 1 und 2 nennen keine Frist
  und lassen eine bestehende stehen; vorher hätte eine solche Erstprüfung nach einer Wiederholungsprüfung deren Frist
  gelöscht, sobald das Formular das Feld bekommt. Warum: Nach einer Neuanlage erinnerte OpenGewerk erst, wenn die
  erste Wiederholungsprüfung unterschrieben war, also nie von selbst an diese erste.
- Das Geräteverzeichnis und die Prüfung nach DGUV Vorschrift 3 (#303), nach der Feature-Gliederung v2.51 und den
  Tafeln aus Version 106 des Canvas: Jedes Objekt hat ein Verzeichnis seiner Geräte, die an keinem Stromkreis hängen,
  mit Inventarnummer, Bezeichnung, Hersteller, Typ, Seriennummer, Schutzklasse, ortsveränderlich oder ortsfest,
  Standort und der Länge der Anschlussleitung. Im Büro steht es als Karte am Objekt und als eigene Seite mit Suche,
  Filtern und dem Prüfbericht als PDF; ein Gerät hat seine Prüfprotokolle wie eine Anlage. Auf der Baustelle führt
  die Karte „Geräte“ am Auftrag zu den Geräten des Objekts: ein Tippen öffnet den Entwurf von heute oder beginnt eine
  Prüfung mit dem letzten Protokoll des Geräts als Vorlage, ein fehlendes Gerät wird dort angelegt und gleich
  geprüft, alles ohne Netz, und nach der Unterschrift geht es zum nächsten Gerät. Das Protokoll prüft nach DIN EN
  50699 (VDE 0702) oder nach Instandsetzung nach DIN EN 50678 (VDE 0701) Schutzleiterwiderstand,
  Isolationswiderstand, Schutzleiter- und Berührungsstrom; die Grenzwerte nach DGUV Information 203-070, Tabelle 1,
  richten sich nach der Schutzklasse und beim Schutzleiterwiderstand nach der Länge der Leitung. Die Prüffrist in
  Monaten nennt die Richtwerte aus Tabelle 1B der DGUV Vorschrift 3, und aus dem letzten unterschriebenen Protokoll
  wird je Gerät eine Frist; die Fristen eines Objekts, die am selben Tag für dieselbe Person anstehen, teilen sich
  eine Aufgabe. Dafür kennt die Regel-Engine Milliohm, Mikroampere und Millimeter. Grenzwerte und Prüffristen gehen
  zur fachkundigen Abnahme in #31. Warum: Die Prüfung ortsveränderlicher Geräte ist für viele Elektrobetriebe Arbeit
  an jedem Tag, bei einem Kunden schnell ein paar hundert Geräte, und bis jetzt kannte OpenGewerk nur Anlagen.
- Das Prüfprotokoll der Wiederholungsprüfung nach DIN VDE 0105-100 (#301), nach der Feature-Gliederung v2.50 und den
  Tafeln aus Version 104 des Canvas: An jeder Anlage steht es neben der Erstprüfung, mit Besichtigen, Erproben und
  Messen je Stromkreis aus dem Stromkreisverzeichnis. Den Isolationswiderstand misst es ohne oder mit angeschlossenen
  Verbrauchern, jedes mit seinem Mindestwert nach DGUV Information 203-072, Tabelle 11 (0,230 MΩ und 0,069 MΩ bei
  230 V); Schleifenimpedanz und Fehlerstromschutz prüft es wie die Erstprüfung. Im Ergebnis nennt es die Prüffrist bis
  zur nächsten Prüfung in Monaten, mit den Prüffristen aus Tabelle 1A der DGUV Vorschrift 3 als Hinweis, und darunter
  den Tag, auf den sie fällt; das PDF druckt ihn mit. Aus dem letzten unterschriebenen Protokoll einer Anlage wird eine
  Frist „Wiederholungsprüfung der Anlage“, die erste Fristart eines Gewerks: 60 Tage vorher eine Aufgabe und eine
  Erinnerung für die Person, die unterschrieben hat; ein neues Protokoll verschiebt sie, mit der Anlage entfällt sie.
  Ein neues Protokoll nimmt das letzte unterschriebene der Anlage als Vorlage, auch aus dem anderen Formular, und
  übernimmt nur, was das neue Formular dafür kennzeichnet. Die Grenzwerte gehen zur fachkundigen Abnahme in #31.
  Warum: Ein Elektrobetrieb prüft die Anlagen seiner Kunden wiederkehrend, und bis jetzt ließ sich nur die Erstprüfung
  dokumentieren und niemand erinnerte an die nächste.
- Nachrichten zum Urlaub (#806), nach der Feature-Gliederung v2.49 und den Tafeln aus Version 101 des Canvas: Ein neuer
  Urlaubsantrag kommt per Push zu allen im Betrieb, die Abwesenheiten pflegen, außer zu der Person, die ihn stellt; die
  Entscheidung darüber kommt zu der Person, die ihn gestellt hat. Die Nachricht nennt nur den Zeitraum und „freigegeben“
  oder „abgelehnt“, keinen Namen und keine Antwort. Unter „Konto“ und im Menü der Baustelle stehen dafür die Anlässe
  „Urlaubsanträge“ und „Entscheidung über Urlaub“, einzeln abschaltbar. Warum: Bis dahin erfuhr niemand von einem
  Antrag, solange er nicht selbst nachsah.
- Das Kalender-Abo (#291), nach der Feature-Gliederung v2.48 und den Tafeln aus Version 100 des Canvas: Unter „Konto“
  und unter „Meine Termine“ erstellt jede Person die Adresse ihres eigenen Kalenders, im Format iCalendar, das Google
  Kalender, Apple, Outlook, Thunderbird und auf Android ICSx⁵ lesen. Der Kalender zeigt ihre Termine mit Auftrag, Kunde,
  Anschrift und Notiz, Serien mit Regel und ausgenommenen Tagen, in deutscher Zeit, von 90 Tagen zurück an. Die Adresse
  steht nur gleich nach dem Erstellen da, gespeichert ist nur ihr Hash; eine neue beendet die alte, und ein beendetes Abo
  und das einer Person, die nicht mehr im Betrieb arbeitet, liefern einen leeren Kalender. Warum: Ein Monteur will seine
  Termine im Kalender seines Telefons sehen, ohne OpenGewerk zu öffnen, und OpenGewerk soll dafür keine Zugangsdaten
  fremder Kalender halten; ein CalDAV-Server, nur lesend, folgt später (#810).
- Die Plantafel (#290), nach der Feature-Gliederung v2.47 und den Tafeln aus Version 98 des Canvas: Unter „Arbeit“,
  „Plantafel“ steht für jede Person mit Zugang eine Zeile, eine Woche oder vier Wochen nebeneinander, dazu die
  freigegebenen Abwesenheiten und die Feiertage des Betriebs; am Rand warten die offenen Aufträge, die ab heute keinen
  Termin haben. Ein Termin hängt an einem Auftrag und hat Beginn, Ende, eine kurze Notiz und die Personen, die
  hingehen; Serien werden als Regel nach RFC 5545 gespeichert (RRULE und EXDATE), und ein einzelner Tag lässt sich
  ausnehmen. Verschoben, verlängert und umgehängt wird mit Maus oder Finger und ebenso im Formular; ein Termin in einer
  Abwesenheit bekommt eine Warnung. Wer einen Termin bekommt, wird dem Auftrag zugeordnet und hat ihn damit auf dem
  Gerät; über einen neuen, geänderten oder entfallenen Termin sagt eine Push-Nachricht Bescheid (Anlass „Termine“),
  und auf der Baustelle bestätigt der Monteur unter „Meine Termine“ die Fassung, die er gesehen hat. Termine reisen
  auf die Geräte, geschrieben werden sie an den Routen unter `/appointments` und nur in der Fassung, die die Tafel
  gelesen hat (Migration `0111_appointments`, Nachtrag in ADR 0005). Warum: Ein Betrieb mit mehreren Monteuren plant
  bisher an der Wand oder in einer Tabelle, und der Monteur erfährt den Termin am Telefon; jetzt steht er auf dem
  Gerät, mit dem Auftrag, den er dafür braucht.
- Das Zeitkonto (#289), nach der Feature-Gliederung v2.46 und den Tafeln aus Version 97 des Canvas: Unter
  „Zeiterfassung“ steht in der Woche das Soll jedes Tages mit dem Saldo bis gestern, darunter die Karte „Zeitkonto“
  mit dem Übertrag aus dem Vorjahr, Soll, Ist und Saldo je Monat und dem Stand; auf der Baustelle zeigt die Karte
  „Zeitkonto“ unter „Zeiten“ den eigenen Stand, `/m/zeitkonto` die Woche und die Monate. Das Soll ist die vereinbarte
  Arbeitszeit des Tages, Feiertage, freigegebener Urlaub und Krankheit nehmen es, ein halber Tag die Hälfte; es zählen
  Arbeit und Fahrt aus den gültigen Einträgen, eine Korrektur an ihrem eigenen Tag, gezählt wird bis gestern, und der
  Saldo läuft über den Jahreswechsel weiter. Das Konto rechnet der Server (`GET /time-account`, `/time-account/mine`),
  weil Akte und Abwesenheiten auf keinem Gerät liegen. Damit muss niemand mehr Überstunden aus Stundenzetteln
  zusammenzählen; Auszahlen und Übertragen gehören zum Lohnexport.
- Urlaub und Krankheit (#288), nach der Feature-Gliederung v2.45 und den Tafeln aus Version 95 des Canvas: Unter
  „Personal“, „Abwesenheiten“ trägt das Büro Urlaub und Krankheit ein, ganze und halbe Tage, gibt Anträge frei oder
  lehnt sie mit einer Antwort ab und hält je Person und Jahr Anspruch und Übertrag; den Übertrag schlägt die Anwendung
  aus dem Rest des Vorjahrs vor, verfallen lässt sie ihn nicht von selbst (Migration `0110_absences`). Ein Monteur
  beantragt Urlaub auf der Baustelle unter „Zeiten“, „Urlaub“ und sieht dort seine Abwesenheiten mit Art und Antwort;
  ohne Netz sagt die Seite das. Ein Urlaubstag ist ein Arbeitstag nach der vereinbarten Arbeitszeit, der kein
  Feiertag ist, und ein Tag, an dem jemand krank ist, zählt nicht als Urlaub (§ 9 BUrlG). Von einer Krankheit hält die
  Anwendung nur Dauer, kein Notizfeld. Pflegen darf Abwesenheiten das neue Recht „Abwesenheiten pflegen“, von Haus aus
  Inhaber und Büro; wer nur plant, bekommt über `GET /absences/planning` „absent“ statt der Art, als Datenquelle für die
  Plantafel (#290). Warum: Moritz hat am 27.09. und 01.11.2026 entschieden, dass zur Urlaubsverwaltung Anspruch, Rest
  und Antrag gehören und wer die Art einer Krankheit sieht, einem Gesundheitsdatum.
- Die gesetzlichen Feiertage aller 16 Länder als Regelpaket `holidays` (#288), mit Fundstelle und dem Tag, ab dem ein
  Feiertag galt; das Bundesland und die örtlichen Feiertage (Mariä Himmelfahrt und Augsburger Friedensfest in Bayern,
  Fronleichnam in Teilen Sachsens und Thüringens) stellt der Inhaber unter Einstellungen, „Feiertage“ ein. Für den Buß-
  und Bettag kennt das Fundament die Einheit `wednesday_before`, für die Sonntage in Hessen gilt die Regel
  `holiday.every_sunday`. Warum: ohne Feiertage zählte jeder Urlaub über Ostern zwei Tage zu viel, und das Zeitkonto
  (#289) braucht dieselben Tage.
- Die Mitarbeiterakte (#287), nach ADR 0016, der Feature-Gliederung v2.44 und den Tafeln aus Version 93 des Canvas:
  Unter „Personal“, „Mitarbeiter“ liegt je Person eine Akte, mit Zugang oder ohne, mit Name, Eintritt und Austritt
  (Migration `0109_people`). Die vereinbarte Arbeitszeit steht als Stunden je Wochentag ab einem Tag und gilt bis zum
  Tag vor der nächsten; hat ihr Tag begonnen, bleibt sie, wie sie ist, und eine neue beginnt frühestens heute. Die
  Qualifikationen hängen an der Person, mit einer Art aus dem Katalog (Elektrofachkraft, PV-Zertifizierung,
  Höhenarbeit, Führerschein) oder einer eigenen Art des Betriebs, mit gültig bis und Notiz; die Akte zeigt, was bald
  abläuft und was abgelaufen ist. Lesen und pflegen darf die Akten nur der Inhaber, mit den neuen Rechten „Akten der
  Mitarbeiter ansehen“ und „Akten der Mitarbeiter pflegen“; jede Person liest ihre eigene unter „Konto“ in der Karte
  „Meine Akte“. Läuft eine Qualifikation ab, legt die Fristen-Engine 60 Tage vorher eine Aufgabe „Qualifikation
  erneuern: Höhenarbeit von Anna Weber“ an, zuständig die Leitung des Betriebs; Art und Person stehen damit auch in
  Fristen und Aufgaben des Büros (entschieden am 01.11.2026). Den Nachweis als Datei bringt #802. Warum: Urlaub,
  Zeitkonto und Plantafel lesen aus der Akte, und ein Helfer ohne Telefon braucht eine Akte und Qualifikationen,
  obwohl er keinen Zugang hat.

- Die Kennzeichnung einer Haltbarkeitsgarantie des Herstellers (#433), nach der Feature-Gliederung v2.43 und den Tafeln
  aus Version 91 des Canvas: Am Artikel stehen Dauer, Hersteller und Modellkennung, alle drei oder keine (Migration
  `0108_article_durability`), die Dauer in ganzen oder halben Jahren über zwei. Ein Angebot, dem die Mitteilung zur
  gesetzlichen Gewährleistung beiliegt, trägt dann je Ware eine Seite „Anlage 1“ und folgende mit der Kennzeichnung nach
  Anhang II der Durchführungsverordnung (EU) 2025/1960, vor der Mitteilung, und an der Position einen Verweis darauf.
  Gedruckt wird die Datei der Kommission in Farbe, unverändert bis auf ihre drei Felder, in 95 × 100 mm und in Inter
  (`@fontsource/inter`). Der Beleg hält die Angaben fest, die der Artikel beim Ausstellen trägt (Inhalt in Fassung 15).
  Warum: seit dem 27.09.2026 verlangen Art. 246 Abs. 1 Nr. 5a und Art. 246a § 1 Abs. 1 Satz 1 Nr. 11a EGBGB die
  Kennzeichnung, sobald der Hersteller dem Betrieb eine solche Garantie mitteilt.

- Material scannen auf der Baustelle (#263), nach der Feature-Gliederung v2.42 und den Tafeln aus Version 90 des
  Canvas: Neben „Material eintragen“ im Regiebericht öffnet „Material scannen“ die Kamera, die die EAN auf der Packung
  oder am Regal liest. Der Artikel mit dieser EAN kommt mit Bezeichnung und Einheit in „Material eintragen“, und nur die
  Menge bleibt einzutragen. Gesucht wird zuerst unter den Artikeln auf dem Gerät, auch ohne Netz, mit Netz dann im
  ganzen Katalog über den neuen Filter `ean` der Artikelliste, der genau diese EAN findet und keine Artikelnummer, in
  der sie steckt. Haben mehrere Artikel die EAN, stehen sie zur Wahl; ein Code, der keine EAN ist, und eine EAN, die
  kein Artikel hat, sagen das, mit „Nochmal scannen“ und „Von Hand eintragen“. Die Kamera ist die der Seriennummern und
  Etiketten, mit ZXing in Browsern ohne eigene Erkennung. Warum: Abschnitt 4.5 nennt die Materialentnahme per Barcode
  in der App, und seit DATANORM tragen die Artikel ihre EAN.

- Metall aus den Z-Sätzen von DATANORM (#782), nach der Feature-Gliederung v2.41 und den Tafeln aus Version 89 des
  Canvas: Ein Import liest die Z-Sätze, die Basis und Gewicht eines Metalls nennen, wie das Kupfer des zweiten Satzes
  und vor ihm, und kennt dafür Silber und Messing neben Kupfer und Aluminium (Migration `0107_silver_and_brass`). Ein
  Metall, über das die Lieferung nichts sagt, bleibt, etwa ein von Hand eingetragenes Aluminium. Eine Zuschlagsstaffel
  der Z-Sätze übernimmt er nicht, ebenso wenig einen Z-Satz, dessen Gewicht sich auf eine andere Menge bezieht oder sein
  Feld füllt; dort bleibt das Kupfer, das der Artikel schon hat. Die Vorschau zählt die Artikel je Metall und die Staffeln, die
  nicht übernommen werden. Warum: In der Lieferung von Rexel tragen rund 6.800 Artikel Silber, 811 Aluminium und 166
  Messing nur in den Z-Sätzen; Moritz hat am 31.10.2026 entschieden, erst diese Form zu lesen und die Staffel, in der
  die übrigen 20.620 Kupferartikel stehen, erst, wenn eine Rechnung zeigt, wie ihr Betrag gemeint ist.

- Entwürfe lassen sich löschen, im Büro und auf der Baustelle (#786), entschieden von Moritz am 30.10.2026: „Entwurf
  löschen“ im Kopf eines Entwurfs und leise unter einem Regiebericht auf dem Gerät, mit Rückfrage, auch ohne Netz über
  den Postausgang. Den eigenen Entwurf löscht, wer Belege bearbeiten darf, einen fremden nur, wer das neue Recht
  „Entwürfe anderer löschen“ (`document.delete`) hat; Inhaber und Büro haben es (Migration `0102_draft_creator`), der
  Monteur auf Wunsch des Inhabers. Wer einen Beleg angelegt hat, steht jetzt in `documents.created_by`, für die
  vorhandenen Entwürfe aus dem Änderungsprotokoll nachgetragen. Route und Abgleich prüfen dieselbe Regel; ein
  festgeschriebener oder unterschriebener Beleg wird weiter nie gelöscht. Warum: ein Entwurf ist noch kein Beleg, er
  hat keine Nummer und hat den Betrieb nie verlassen, und GoBD Rz. 59 und 110 verlangen für eine Löschung nur, dass sie
  mit Löschmerker und Protokoll nachvollziehbar bleibt; bisher blieb ein verworfener Entwurf für immer in den Listen.
- Das Lager am Server (#298, erster Teil): Lagerorte des Betriebs, Lager und Fahrzeuge mit Kennzeichen, der Bestand je
  Artikel und Lagerort aus Bewegungen (Zugang, Umlagerung, Zählung mit Grund), Lagerplatz und Mindestbestand, ein
  neues Recht „Lager buchen“ für Inhaber und Büro. Ein Regiebericht nennt seinen Lagerort und bucht beim
  Unterschreiben jede Zeile eines Artikels, den ein Lager führt, einmal als Abgang am Auftrag ab. Unter dem
  Mindestbestand legt die Fristen-Engine eine Aufgabe „Nachbestellen“ an, ein Bestand unter null wird gezählt und
  nicht gesperrt, und jedes Gerät hält die Lagerorte und den Bestand der Fahrzeuge. Routen und Tabellen kommen als
  Bausteine aus dem Fundament (ADR 0011), dessen Tabellenfabrik dafür eigene Spalten an Lieferant und Lagerort und eine
  eigene Liste der Einheiten annimmt. Warum: Abschnitt 4.5 der Feature-Gliederung (v2.39), entschieden von Moritz am
  31.10.2026; die Bildschirme kommen mit dem zweiten Teil.
- Der Lieferschein (#299), nach der Feature-Gliederung v2.40 und den Tafeln aus Version 86 des Canvas: Aus einer
  ausgestellten Auftragsbestätigung entsteht mit „Lieferschein erstellen“ einer, als Glied der Kette, mit ihren Positionen
  und Mengen. Er zeigt keine Preise; seine Positionen behalten die der Auftragsbestätigung ungesehen, und die Rechnung aus
  ihm stellt diese. Im Entwurf wählt das Büro unter „Material aus“ den Lagerort und ändert Mengen. Auf dem Gerät steht er
  am Auftrag unter „Lieferscheine“, und der Empfänger kann ihn unterschreiben, auch ohne Netz; das schreibt ihn fest und
  bucht seine Positionen aus dem Lagerort ab, die Nummer vergibt das Büro beim Festschreiben; unterschrieben wird nur ein
  Lieferschein, der an einer Auftragsbestätigung hängt, damit kein Entwurf mit geänderter Art am Recht zum Festschreiben
  vorbei fixiert wird. Unterschreibt niemand,
  schreibt das Büro ihn fest, und das bucht ab; abgebucht wird in beiden Fällen einmal (Migration `0105_delivery_note`).
  Im PDF steht unter einem unterschriebenen „Empfangen:“ mit Name und Zeit, unter einem anderen zwei leere Linien zum
  Unterschreiben auf Papier. Warum: Abschnitt 4.2 kennt den Lieferschein seit Phase 0, gebaut war er nicht, und Moritz
  hat am 31.10.2026 entschieden, dass die Unterschrift möglich und keine Pflicht ist.
- Zwei Nachträge zum Lieferschein (#299), nach den Tafeln aus Version 88 des Canvas: Sein PDF nennt die
  Auftragsbestätigung, aus der er stammt, mit Nummer und Datum, und das Datum heißt dort „Lieferdatum“; dafür trägt der
  eingefrorene Inhalt eines Belegs ab Fassung 14 das Feld `delivers`, ein älterer Stand wird ohne gelesen. Unter
  „E-Mail-Einstellungen“ schaltet der Inhaber eigens ein, dass ein Lieferschein, den der Empfänger auf der Baustelle
  unterschreibt, gleich als PDF an den Kunden geht, wie es das für den Regiebericht schon gibt
  (`delivery_note.mail_on_signature`, Migration `0106_delivery_note_mail_on_signature`); die Nachricht nennt, wer den
  Empfang unterschrieben hat, weil das nicht der Kunde sein muss. Warum: wer die Ware annimmt, prüft sie gegen die
  Bestellung, und Moritz hat am 31.10.2026 die Mail an den Kunden mit eigenem Schalter gewählt.
- Die Bildschirme des Lagers (#298, zweiter Teil), nach den Tafeln aus Version 84 des Canvas: im Büro „Lager“ mit allen
  Lagerorten, was unter dem Mindestbestand und unter null liegt, und „Neuer Lagerort“ mit Kennzeichen für ein
  Servicefahrzeug; ein Lagerort mit seinem Bestand, Lagerplatz und Mindestbestand je Artikel, seinen Bewegungen und den
  Buchungen „Zugang buchen“, „Umlagern“ und „Zählen“ mit Grund. Gebucht wird nur mit dem Recht „Lager buchen“, ohne
  es zeigt der Bildschirm keine Buchung an. Am Auftrag die Karte „Warenausgang“ mit dem, was seine Regieberichte
  abgebucht haben. Im Regiebericht auf dem Gerät wählt der Monteur unter „Material aus“ den Lagerort, und in „Material
  eintragen“ steht neben jedem Artikel, was das gewählte Fahrzeug davon hat, aus den Buchungen auf dem Gerät, auch ohne
  Netz; für ein Lager im Gebäude, dessen Buchungen auf keinem Gerät liegen, steht dort nichts. Lagerorte, Lagerort und
  Buchungen sind Bildschirme des Fundaments, die Wörter der Buchungen und die Rechte kommen von der Anwendung
  (ADR 0011). Warum: ohne Bildschirme ließ sich das Lager aus dem ersten Teil nur über die Routen buchen.
- Die Bildschirme des Imports aus DATANORM, Teil von #297, nach den Tafeln aus Version 79 des Canvas: am Lieferanten
  die Karte „Importe aus DATANORM“ mit den letzten Importen und „Dateien einlesen“; die Seite „Import aus DATANORM“, auf
  der die Dateien einer Lieferung nacheinander hochgehen, mit Fortschritt, und das Einlesen beginnt, sobald alle oben
  sind; die Vorschau mit ihren Zahlen, den Verkaufspreisen aus dem Aufschlag oder dem Satz, dass ohne Aufschlag keiner
  entsteht, einer Auswahl der Artikel, den Dateien, dem, was nicht übernommen wird, und den Einstellungen „Preise
  gelten ab“ und „Zeichensatz“; „Übernehmen“ mit Fortschritt und „Verwerfen“; und was ein übernommener, verworfener
  oder gescheiterter Import tat. Nur für Inhaber und Büro mit dem Recht, Einkaufspreise zu pflegen. Warum: bisher
  ließ sich ein Import nur über die Routen anstoßen; jetzt kann das Büro die Lieferung eines Großhändlers selbst
  einlesen und vor der Übernahme sehen, was sie ändert.
- Die Bildschirme zum Metallzuschlag, zweiter Teil von #462, nach den Tafeln aus Version 76 des Canvas: unter
  „Einstellungen“ in „Aufschlag auf Material“ die Karte „Metallzuschlag“, ob der Aufschlag auch auf den Zuschlag kommt,
  an oder aus ab einem Tag; am Lieferanten in der Karte „Aufschlag auf Material“ dasselbe für ihn und die neue Karte
  „Metallpreise“ mit dem Metallpreis je Metall ab einem Tag; am Artikel das Metall jedes Lieferanten unter seinem Namen,
  im Formular einer Verbindung der Abschnitt „Metall“ mit Basis und Gewicht für Kupfer und Aluminium, ein Satz zum
  Zuschlag über den Verkaufspreisen und in der Preisbildung das Wort zum Metall. An der Position im Büro steht der
  Metallzuschlag zwischen Einkaufspreis und Aufschlag, mit dem Metallpreis, aus dem er kommt; Aufschlag und
  Einzelpreis rechnen einander mit dem Zuschlag. Warum: das Büro soll den Metallpreis des Großhändlers eintragen und an
  jeder Position sehen, welcher Teil des Preises Metallzuschlag ist, ohne dass der Kunde mehr als den Einzelpreis
  sieht.
- Der Metallzuschlag eines Kabels, erster Teil von #462, hier Datenmodell, Import und Server: das Metall eines Artikels
  steht je Lieferant in `supplier_article_metals`, Metall, Basis in Euro je 100 kg und Gewicht je 1000 Einheiten, das
  Kupfer aus dem B-Satz von DATANORM, jedes Metall auch von Hand (`PUT /articles/:id/suppliers/:linkId/metals`); die
  Spalten `copper_base_euros` und `copper_grams_per_thousand` aus 0098, die in keiner Fassung erschienen sind, ziehen
  dorthin um (Migration `0101_metal_surcharge`). Der Metallpreis eines Lieferanten gilt ab einem Tag und wird im Büro
  eingetragen (`supplier_metal_prices`, `GET`, `POST` und `DELETE /suppliers/:id/metal-prices`). Der Preis, den eine
  Position an ihrem Belegdatum nimmt, trägt den Zuschlag: was der Metallpreis des Hauptlieferanten an diesem Tag über
  der Basis liegt, für das Gewicht des Artikels, in der Auswahl eines Artikels (`GET /articles?on=`) wie in der
  Rechnung aus einem Regiebericht. Ob der Aufschlag auch auf den Zuschlag kommt, sagt die Einstellung
  `material.markup_on_metal`, ein Lieferant und ein Artikel, der engere gewinnt, voreingestellt nicht.
  `GET /articles/:id/purchase?on=` nennt das Metall mit dem Metallpreis des Tages, damit das Büro an der Position
  sieht, welcher Teil des Preises Metallzuschlag ist. Warum: ein Kabel aus DATANORM steht sonst um den Metallzuschlag
  zu billig im Angebot, beim Beispiel aus dem Issue um rund 46 %, und der Kunde soll einen Endpreis sehen, wie die
  Preisangabenverordnung ihn Verbrauchern schuldet.
- Die Bildschirme zum Verkaufspreis aus Einkaufspreis und Aufschlag, Teil 2b von #463, nach den Tafeln aus Version 72
  des Canvas: unter „Einstellungen“ die Seite „Aufschlag auf Material“ für den Aufschlag des Betriebs, am Lieferanten die
  Karte „Aufschlag auf Material“ mit seinem eigenen Aufschlag und in seiner Artikelliste die Spalte „Hauptlieferant“, am
  Artikel über den Verkaufspreisen die Preisbildung, fest oder aus Einkaufspreis und Aufschlag, die Spalte „Entstanden
  aus“ und bei den Lieferanten Hauptlieferant, „Zum Hauptlieferanten“ und ihr Aufschlag. Ein Artikel, der dem
  Einkaufspreis folgt, bietet keinen Preis von Hand an. Dazu Teil 3: eine Position aus einem Artikel zeigt im Büro den
  Einkaufspreis des Hauptlieferanten am Belegdatum (`GET /articles/:id/purchase?on=`), den Aufschlag und den
  Einzelpreis; ändert man den Aufschlag, rechnet sich der Einzelpreis, ändert man den Einzelpreis, der Aufschlag. Die
  Position behält nur den Einzelpreis, Einkaufspreis und Aufschlag stehen so nie im Druck, in der E-Rechnung oder auf
  der Baustelle. Die Vorschau legt dafür 25 % für den Betrieb und 22 % für einen Großhändler an, und die Mantelleitung
  folgt dem Einkaufspreis. Warum: der Betrieb soll seinen Aufschlag selbst
  einstellen und sehen, woraus ein Verkaufspreis entstand, ohne dass ein Einkaufspreis die Hand des Büros verlässt.
- Ein Verkaufspreis, der dem Einkaufspreis folgt, rechnet sich neu, wenn sich etwas ändert, dem er folgt, zweiter
  Teil von #463, hier der Server: der Aufschlag des Betriebs (`POST /settings/parameters`), der eines Lieferanten
  (`GET` und `PUT /suppliers/:id/markup`), die Preisbildung eines Artikels, fest oder mit eigenem Aufschlag
  (`PUT /articles/:id/pricing`), ein anderer Hauptlieferant (`PUT /articles/:id/suppliers/:linkId/main`) und ein
  Einkaufspreis von Hand. Neu gerechnet wird ab heute, nie rückwirkend, für ein Lieferantensortiment oder den ganzen
  Betrieb im Hintergrund in Stücken zu 500 Artikeln (`selling_price_runs`, Migration `0100_selling_price_origins`),
  und nach einem Neustart weiter. Woraus ein solcher Verkaufspreis entstand, Einkaufspreis und Aufschlag, steht in
  `article_price_origins`, beim Import wie beim Neurechnen, und die Ansicht eines Artikels zeigt es mit der
  Preisbildung, den Aufschlägen der Lieferanten und dem Hauptlieferanten, alles nur für Inhaber und Büro. Warum: der
  Verkaufspreis soll dem Einkaufspreis folgen, wie Moritz es am 28.09.2026 entschieden hat, und der ganze Katalog
  eines Großhändlers sind Hunderttausende Artikel, die kein Gerät warten lassen dürfen; die Herkunft liegt neben dem
  Verkaufspreis, weil der auf die Geräte reist und Einkaufspreis und Aufschlag nie.
- Der Verkaufspreis eines Artikels entsteht aus dem Einkaufspreis seines Hauptlieferanten und einem Aufschlag, erster
  Teil von #463: das Datenmodell und der Import aus DATANORM. Der Aufschlag des Betriebs ist eine Einstellung ab einem
  Tag (`material.markup_basis_points`), ein Lieferant und ein Artikel können einen eigenen haben (`supplier_markups`,
  `article_markups`, Migration `0099_markups`), und der engere gewinnt. Hauptlieferant ist der Lieferant, der einen
  Artikel zuerst bringt; geht er, rückt der älteste nach, beides hält die Datenbank. Ein Import übernimmt den Listenpreis
  als Einkaufspreis, ein Nettopreis geht ihm vor, und schreibt für jeden Artikel, dessen Hauptlieferant er ist, den
  Verkaufspreis ab demselben Tag; ohne Aufschlag schreibt er keinen, und die Zusammenfassung der Vorschau sagt es. Ein
  Verkaufspreis von Hand macht den Preis eines Artikels fest, und Artikel, deren letzter Verkaufspreis von Hand
  eingetragen ist, bleiben fest. Warum: so hat es Moritz am 28.09.2026 nach dem Test mit einer echten Lieferung
  entschieden (Feature-Gliederung v2.37), ein Großhandel bringt nur Einkaufs- und Listenpreise. Aufschlag und Einkaufspreis
  reisen nicht mit dem Abgleich und liegen deshalb in eigenen Tabellen statt an Lieferant und Artikel, die auf jedem
  Gerät sind. Die Bildschirme und das Neurechnen nach einem geänderten Aufschlag kommen im zweiten Teil, Einkaufspreis
  und Aufschlag an der Position im dritten.

### Geändert

- Die Anmeldung beim Netzbetreiber sagt bei einer Wallbox, ob die Mitteilung reicht oder es seine Zustimmung braucht:
  sie rechnet die Bemessungsleistungen der Wallboxen am Objekt zusammen und vergleicht mit 12 kVA (§ 19 Abs. 2 NAV,
  Regel im Paket Elektro 0.10.0). Warum: Bisher stand nur der allgemeine Satz da, und ob eine Wallbox zustimmungspflichtig
  ist, lässt sich aus den Daten der Anlage beantworten.

- Eine Erstprüfung nach einer Erweiterung oder Änderung kann die Frist der Anlage verkürzen (#822, Feature-Gliederung
  v2.55): Nennt sie eine Prüffrist und endet die früher als die Frist der letzten Prüfung der ganzen Anlage, gilt ihr
  Tag, für die Erinnerung wie im Prüfbericht je Objekt, der unter der Prüfung nennt, welche Erweiterung oder Änderung
  ihn vorgezogen hat.
  Ohne Prüffrist oder mit einer längeren bleibt die Frist stehen, und eine Teilprüfung vor der letzten Prüfung der
  ganzen Anlage zählt nicht mehr. Feld, Zeile darunter und PDF sagen, dass der Tag nur gilt, wenn die Frist der
  letzten Prüfung nicht früher endet. Warum: Ein erweiterter oder geänderter Teil kann früher geprüft werden müssen
  als der Rest der Anlage, etwa in einem Raum besonderer Art, und diese Frist ging bisher verloren.
- Konzept, Funktionsumfang und der Bericht der Prüfung der Elektroinstallation nennen die Normen, nach denen geprüft
  wird, statt der Marke des ZVEH (Feature-Gliederung v2.54). Warum: Die Marke ist den Innungsbetrieben vorbehalten,
  und OpenGewerk soll sie auch nicht als Zweck eines Berichts nennen.
- Die Kennzeichnung einer Haltbarkeitsgarantie (#433) steht als Text im Code (`documents/durability-label.ts`)
  und wird zum Drucken nicht mehr aus `assets/legal` gelesen; ein Test hält den Text Byte für Byte gegen die Datei
  der Kommission und die Datei gegen ihre Prüfsumme. Warum: CodeQL meldete mit Alert 25 (`js/file-access-to-http`),
  dass der Druck Dateiinhalt an den Renderer schickt. Eine fehlende Datei hält seitdem auch keinen Beleg mehr auf.
- Die README nennt OpenGewerk im Kopf und im ersten Satz eine Open-Source-Handwerkersoftware, self-hosted, mit CRM
  und ERP, zählt unter "Stand" auf, was gebaut ist, und verweist auf den Vergleich auf opengewerk.de. Warum: mit
  diesen Wörtern sucht, wer eine Handwerkersoftware für den eigenen Server will, und "Open Source" stand bisher nur
  in der Lizenz.
- Der Baustein der Qualifikationen im Fundament hängt eine Qualifikation an eine Person aus der neuen Fabrik
  `peopleSchema` statt an ein Konto (`person_id` statt `user_id`, ADR 0016, ergänzt ADR 0012). Warum: eine Person ohne
  Zugang hält sonst keine Qualifikation. OpenGewerk Haustechnik braucht dafür beim nächsten Anheben des Submoduls eine
  Migration, die je Konto mit Qualifikation eine Person anlegt.

- Die Suche im Artikelkatalog antwortet auch bei einem ganzen Großhandelssortiment schnell (#461): über eine eigene
  Suchtabelle mit Trigramm-Index für Nummer, Bezeichnung, EAN und die Nummern der Lieferanten, die die Trigger der
  Artikel und ihrer Lieferanten pflegen. Gemessen an 700.000 Artikeln braucht eine Suche jetzt 10 bis 110 ms statt
  1,35 s und jede Seite der Liste rund 0,15 s, auch die letzte, statt bis zu 5,5 s; beide Sortierungen haben einen
  Index, aus dem eine Seite ohne Blick in die Tabelle kommt.
  Dieselbe Abfrage bedient die Liste im Büro, „Position aus Artikel“ und „Material eintragen“. Warum: unter
  Row-Level Security nimmt PostgreSQL für `LIKE` keinen Index, und jede Eingabe las den ganzen Katalog. Die
  Suchtabelle ist deshalb die einzige Tabelle ohne FORCE; die Anwendung hat kein Recht an ihr und erreicht sie nur
  über eine Funktion, die selbst nach dem Betrieb fragt. Entschieden von Moritz am 30.10.2026, festgehalten in ADR 0015.
- Die Feature-Gliederung (v2.40) legt den Lieferschein fest, wie Moritz es am 31.10.2026 entschieden hat (#299): einer
  je Auftragsbestätigung, im Büro angelegt, ohne Preise; der Empfänger kann ihn auf dem Gerät unterschreiben, muss es
  aber nicht, und sobald er festgeschrieben ist, bucht er sein Material aus dem gewählten Lagerort ab. Warum: Die
  Unterschrift war seit v2.24 Pflicht, belegt aber nur die Übergabe, und mehrere Lieferscheine aus einer
  Auftragsbestätigung hätten die Kette verzweigt.
- Die Feature-Gliederung (v2.39) legt das Lager fest, wie Moritz es am 31.10.2026 entschieden hat (#298):
  Lagerorte sind Lager und Servicefahrzeuge, der Bestand je Artikel und Lagerort entsteht aus Bewegungen, unter dem
  Mindestbestand bekommt das Büro eine Aufgabe, und Material im Regiebericht kommt aus einem je Bericht gewählten
  Lagerort und wird beim Unterschreiben einmal abgebucht; ein Bestand unter null nach dem Abgleich ist eine Warnung.
  Warum: Abschnitt 4.5 nannte nur Lagerbestand und Fahrzeuglager, und gebaut wird, was im Konzept steht.
- Ein Import aus DATANORM hält die Geräte nicht mehr auf (#297, Punkt 4): Artikel und Verkaufspreise, die kein Gerät
  hält, bekommen beim Schreiben die feste Nummer 1 des Abgleichs statt am Ende eine eigene. Ein Gerät holt sie, sobald
  der Artikel in seine Menge kommt, wie bisher beim Neuholen der Menge ab 0. Nummeriert werden am Ende nur noch die
  Zeilen der Artikel, die Geräte halten. Warum: beim Sortiment eines Großhändlers lief das Nummerieren 128 s, und so
  lange konnte kein Gerät des Betriebs Änderungen senden. Entschieden von Moritz am 30.10.2026, mit dem Restrisiko,
  dass ein Artikel, der in den Millisekunden vor dem Abschluss erstmals in einer Position steht, auf einem Gerät, das
  genau dann seine Menge neu holt, bis zu seiner nächsten Änderung in der alten Fassung bleibt.
- Die Feature-Gliederung (v2.37) trägt die Preisbildung ein, die Moritz am 28.09.2026 nach dem Test mit einer echten
  Lieferung aus DATANORM entschieden hat: der Listenpreis wird Einkaufspreis des Lieferanten, ein Nettopreis geht ihm
  vor; der Verkaufspreis entsteht aus dem Einkaufspreis des Hauptlieferanten und einem Aufschlag für den Betrieb, je
  Lieferant, je Artikel oder fest; ein Artikel mit Metallangaben bekommt den Metallzuschlag am Belegdatum in den
  Einzelpreis; Langtexte übernimmt ein Import nicht. Aufschlag auf Material und Metallzuschlag gehören damit zu Phase 2.
  Warum: bisher stand im Konzept noch der Listenpreis als Verkaufspreis, und gebaut wird, was dort steht.
- Was jemand bei einem Ansprechpartner ist (Bauleitung, Buchhaltung, Hausmeister), heißt im Formular und im
  Konfliktbildschirm jetzt „Funktion“, wie schon im Änderungsprotokoll (#556). Warum: „Rolle“ steht in dieser
  Anwendung für das, was ein Zugang darf (Inhaber, Büro, Monteur), und wer im Protokoll „Funktion: Hausmeister“ las,
  suchte das Feld im Formular unter einem anderen Wort.
- Die Aufgaben im Büro und auf der Baustelle zeigt jetzt die Liste des Fundaments (`@opengewerk/platform-web/tasks`),
  die Handwerkersoftware gibt nur noch die Anrede, ihr Recht `task.write` und den Link zum Auftrag herein (#597). Warum:
  Reihenfolge, „überfällig“ und die Zeile einer Aufgabe standen zweimal im Code, einmal hier und einmal im Fundament.
  Das HTML der Karten ist vorher und nachher gleich; nur „noch nicht übertragen“ steht jetzt in der Farbe dessen, was
  wartet, wie überall sonst. Das Formular für eine neue Aufgabe bleibt das eigene, weil es eine Notiz kennt.
- Ein Import aus DATANORM schreibt keinen Verkaufspreis mehr aus dem Listenpreis, der Haken „Listenpreis als
  Verkaufspreis übernehmen“ entfällt; er übernimmt Kupferbasis und Kupfergewicht aus dem B-Satz an die Verknüpfung von
  Artikel und Lieferant (Migration `0098_supplier_copper`) und keine Langtexte mehr, eine Datei nur mit Langtexten
  liest er gar nicht (#297). Warum: so hat es Moritz am 28.09.2026 nach dem Test mit einer echten Lieferung
  entschieden (Feature-Gliederung v2.37); der Verkaufspreis entsteht künftig aus Einkaufspreis und Aufschlag (#463),
  der Metallzuschlag aus dem Kupfer (#462), und die Langtexte kamen ohne Umlaute und mitten im Wort abgeschnitten.
- Die Dateien eines Imports aus DATANORM werden über eine eigene Route gespeichert,
  `PUT /suppliers/:supplierId/imports/files/:sha256`, mit bis zu 200 MB statt der 25 MB jeder anderen Datei, unter
  denselben Budgets je Stunde und demselben freien Platz (#297). Warum: das ganze Sortiment eines Großhändlers hatte
  am 28.09.2026 gepackt 24,6 MB und wächst, eine größere Lieferung hätte sich nicht mehr hochladen lassen. Gelesen
  wird je Betrieb eine solche Datei zur Zeit und auf der Instanz höchstens zwei, eine weitere bekommt 429, bevor ihr
  Inhalt gelesen ist, weil die Budgets erst nach dem Lesen zählen (Security-Review von #777). Wer langsam sendet,
  hält keine Stelle: nach 30 Sekunden ohne Daten oder 10 Minuten insgesamt bricht die Route ab, und Konto und Betrieb
  warten danach 5 Minuten, ebenso nach einer Datei, die ihr Absender selbst abbricht.
- Ein Import aus DATANORM wird in einem eigenen Thread gelesen und mit dem Bestand verglichen, die Anwendung antwortet
  währenddessen weiter (#297). Warum: das Sortiment eines Großhändlers zu lesen hielt die Anwendung 5 Sekunden lang
  an, jede andere Anfrage wartete so lange. Der Thread bekommt die Hälfte des Heaps; reicht sie für eine Lieferung
  nicht, endet nur er, mit einem Satz in der Vorschau. Die Tests des Servers bauen ihn vorher, und die Vorschau baut
  den Server mit.

- Ein Import aus DATANORM mit Preisen und Löschsätzen allein lädt vom Bestand des Betriebs nur noch, was an den
  Nummern dieser Lieferung hängt: die Verbindungen des Lieferanten, ihre Artikel und deren Preise (#297, Punkt 5).
  Warum: bisher lud jede Lieferung den ganzen Bestand, beim Sortiment eines Großhändlers Sekunden und denselben
  Speicher zweimal, im Server und im Thread, der plant, auch für die Preisänderungen eines Monats. Eine Lieferung
  mit Artikelsätzen lädt weiter alles, weil Nummer und EAN eines neuen Artikels gegen jeden Artikel geprüft werden.

### Behoben

- Die Blätter der Unterlagen für den Netzbetreiber (#306), der Förderunterlagen (#307) und der Aufforderung zur Abnahme
  kommen mit ihrer Fußzeile und in Barlow aus dem Renderer (#310). Warum: `sheetJob` brachte die Schrift nicht in die
  Seite, und ohne sie ließ Chromium die Fußzeile mit der Seitenzahl ganz weg; gedruckt wurde in einer Ersatzschrift.

- Wird ein Kunde oder ein Objekt entfernt, gehen seine Ansprechpartner mit, wie beim Lieferanten schon bisher (#555).
  Warum: sie blieben als lebende Zeilen stehen, `GET /contacts` lieferte sie weiter, und ein Gerät, das sie hielt,
  erfuhr nie, dass es sie fallen lassen soll; Namen, Telefonnummern und Adressen von Personen, die an nichts mehr
  hingen. Ein Trigger in der Datenbank markiert sie im selben Augenblick, damit es für jeden Weg gilt. Die Migration
  `0097_contacts_follow_deletion` holt es für Kunden und Objekte nach, die schon vorher entfernt wurden, mit deren
  Zeitpunkt und der Migration als Grund im Änderungsprotokoll.
- Ein abgebrochener Auftrag bietet auf der Baustelle nicht mehr „Auftrag abschließen“ an, sondern sagt „Dieser Auftrag
  ist abgebrochen.“ (#735). Warum: er bleibt noch 30 Tage auf den Geräten, und seit der Abgleich eine Stornierung nicht
  mehr über `job.progress` aufheben lässt, endete ein Druck auf den Knopf als Konflikt in der Liste des Geräts.

## [0.6.5] - 2026-10-30

Eine Korrekturfassung zu 0.6.4. Deren Migration `0095_address_confirmations` bestätigte auf einer Instanz keine
E-Mail-Adresse, die es schon gab, anders als unter 0.6.4 beschrieben; ein solches Konto ließ sich nicht zum Betreiber
benennen und nicht über `add-staff` oder `add-tenant` an die Arbeit setzen. Wer 0.6.3 oder älter betreibt,
aktualisiert gleich auf 0.6.5.

Aktualisiert wird wie bei jeder Fassung, vorher gesichert. Eine Migration kommt dazu,
`0096_confirm_existing_addresses`; von 0.6.3 aus laufen 0095 und 0096 zusammen.

### Behoben

- Jede E-Mail-Adresse, die es vor 0.6.4 schon gab, gilt jetzt als bestätigt, wie es unter 0.6.4 versprochen war. Die
  Migration `0096_confirm_existing_addresses` holt das nach. Warum: `0095_address_confirmations` lief auf einer Instanz
  als Eigentümer der Tabellen, und der darf `auth_users` unter `FORCE ROW LEVEL SECURITY` nur lesen; ihr `UPDATE` traf
  keine Zeile, ohne Fehler. Ein Konto blieb so unbestätigt, ließ sich nicht zum Betreiber benennen und nicht über
  `add-staff` oder `add-tenant` an die Arbeit setzen. 0096 bestätigt nur Konten, die es vor 0095 gab: kommen beide
  Migrationen mit demselben Update, alle; hat eine Instanz 0.6.4 schon, die vor dem Erscheinen von 0.6.4 angelegten.
  Ein Konto, das seitdem über einen Link mit einer nie erreichten Adresse entstand, bleibt unbestätigt. Zwei Tests
  migrieren als Eigentümer und prüfen beide Wege.

## [0.6.4] - 2026-10-30

Eine Sicherheitsfassung mit dem letzten Punkt aus der Sicherheitsprüfung der Handwerkersoftware vom Oktober 2026:
Eine neue E-Mail-Adresse gilt erst, wenn der Link in einer Mail an sie geöffnet ist (#754). Damit ist jeder Befund
und jeder Hinweis dieser Prüfung behoben.

**Ohne Mailserver der Instanz ändert sich ab dieser Fassung keine E-Mail-Adresse mehr**, der Name schon; wer
Adressen ändern will, richtet im Bereich der Instanz einen Mailserver ein. Jede Adresse, die es beim Update schon
gibt, gilt als bestätigt. Wer ein Konto zum Betreiber benennt oder über `add-staff` oder `add-tenant` an die Arbeit
setzt, braucht dafür eine bestätigte Adresse.

Aktualisiert wird wie bei jeder Fassung, vorher gesichert. Eine Migration kommt dazu, `0095_address_confirmations`.

### Sicherheit

- Eine neue E-Mail-Adresse gilt erst, wenn der Link in einer Mail an sie geöffnet ist (#754). Unter „Konto“ und
  als Berichtigung unter „Zugänge“ wartet sie, an sie geht ein Link, der einen Tag und einmal gilt, und bis dahin
  gilt die bisherige; „Mail erneut senden“ und „Verwerfen“ stehen daneben. Die Seite des Links bestätigt erst mit
  einem Knopf. Danach steht die Änderung im Änderungsprotokoll jedes Betriebs des Kontos, ein offener Link für ein
  neues Passwort endet, und die bisherige Adresse bekommt einen Hinweis. Ohne Mailserver der Instanz ändert sich
  keine Adresse, der Name schon. Wer die Instanz betreibt, ein Konto über `add-staff` oder `add-tenant` an die
  Arbeit setzt oder es per Link einlädt, findet es nur noch über eine bestätigte Adresse; eine Einladung per Mail
  bestätigt sie beim Einlösen. Die Migration `0095_address_confirmations` bringt die Tabelle
  `auth_address_confirmations` und setzt jede Adresse, die es schon gibt, auf bestätigt (Moritz, 30.10.2026).
  Warum: Eine Adresse kam bisher ohne Nachweis an ein Konto, und spätere Vergaben fanden das Konto genau über
  sie; wer eine fremde Adresse eintrug, bekam so eine Benennung oder einen Zugang, der einer anderen Person galt
  (Befund N28 der Sicherheitsprüfung).

### Behoben

- „Faktor zurücksetzen“ steht auch in der Liste der Zugänge mit Dialogen (`StaffDialogsScreen`), die OpenGewerk
  Haustechnik nutzt, mit derselben Rückfrage wie in `StaffScreen`. Warum: #762 hatte den Knopf nur in `StaffScreen`
  eingebaut; in der Haustechnik setzte den zweiten Faktor eines Zugangs dann nur `reset-second-factor` auf dem Server
  zurück, obwohl die Route der Leitung offensteht.
- Der Knopf „Faktor zurücksetzen“ heißt für Bildschirmleser „Faktor zurücksetzen für <Name>“, in beiden Listen der
  Zugänge. Warum: Sein Name war „Zweiten Faktor von <Name> zurücksetzen“ und enthielt den sichtbaren Text nicht; wer
  mit Sprache steuert, sagt, was er sieht, und traf ihn so nicht. Die Prüfung der Breiten in der Haustechnik (axe,
  `label-content-name-mismatch`) hat es gezeigt.

## [0.6.3] - 2026-10-29

Eine Sicherheitsfassung mit den Korrekturen aus der Sicherheitsprüfung der Handwerkersoftware vom 27. bis
29.10.2026: 16 bestätigte Befunde, keiner kritisch oder hoch, und 29 Hinweise, die behoben oder gehärtet sind. Sie
betreffen vor allem Belege, die beim Ausstellen und Stornieren jetzt gesperrt werden, den Abgleich, die Anmeldung
mit zweitem Faktor und Grenzen für alles, was sich die Betriebe einer Instanz teilen. Einer, die Bestätigung einer
neuen E-Mail-Adresse, steht noch aus (#754).

**Das Update meldet einmal jedes Gerät ab**, weil die Cookies der Anmeldung jetzt `__Host-better-auth.*` heißen;
danach meldet sich jeder neu an. Wer einen Passkey als zweiten Faktor hat und sich mit dem Passwort anmeldet,
richtet daraus keine App mehr ein und ändert nichts an seinen Passkeys, sondern meldet sich dafür mit dem Passkey
an. Neu im Bereich der Instanz sind unter „Einstellungen“ die Grenzen eines Betriebs, ab Werk ohne Grenze für den
Speicher. Das Installationspaket ist jetzt signiert und lässt sich vor dem Entpacken mit `cosign verify-blob`
prüfen.

Aktualisiert wird wie bei jeder Fassung, vorher gesichert. Sechs Migrationen kommen dazu,
`0089_line_waits_for_its_document`, `0090_sign_only_a_report`, `0091_document_bounds`, `0092_audit_value_nonces`,
`0093_second_factor_changes` und `0094_tenant_limits`.

### Sicherheit

- Im Bereich der Instanz gibt es unter „Einstellungen“ die Karte „Betriebe“: „Speicher je Betrieb“ ist eine Grenze in
  GB für alles, was ein Betrieb im Dateispeicher ablegt, ab Werk ohne Grenze; „Inhaber dürfen weitere Betriebe
  anlegen“ ist ab Werk an, und ein Konto legt höchstens fünf eigene Betriebe an. Ein Betrieb an seiner Grenze
  bekommt beim Hochladen 507 mit einem Satz, alle anderen legen weiter ab. Die Liste der Betriebe zeigt in der neuen
  Spalte „Belegt“, wie viel jeder belegt. Beide Einstellungen stehen in der Migration `0094_tenant_limits`. Warum:
  Der Dateispeicher ist einer für alle Betriebe der Instanz, und nur die freie Reserve für Datenbank, Drucke und
  Sicherung begrenzte, was einer behält; der erste Betrieb, der sie erreichte, sperrte das Hochladen für alle
  anderen. Und jeder Inhaber konnte beliebig viele eigene Betriebe anlegen, die keiner löscht und die jeden
  Durchgang der Hintergrundläufe und jeden Start der Instanz verlängern.
- Hat ein Konto einen zweiten Faktor, ändert eine Anmeldung ohne ihn nichts mehr daran: eine App einrichten, einen
  Passkey hinzufügen oder löschen und sich unter „Konto“ bestätigen, etwa für Name und E-Mail, geht nur noch aus
  einer Sitzung mit dem Passkey oder dem Code aus der App, sonst antwortet der Server mit 403. Das Tor schickt ein
  solches Konto zur neuen Anmeldung statt zur Einrichtung der App. Wer seinen einzigen zweiten Faktor verloren hat,
  bekommt ihn vom Inhaber unter „Zugänge“ zurückgesetzt („Faktor zurücksetzen“), ein Konto, das auch in einem
  anderen Betrieb arbeitet oder die Instanz betreibt, mit `reset-second-factor` auf dem Server; die App und alle
  Passkeys gehen, alle Geräte werden abgemeldet, das Passwort bleibt. Das Einrichten einer App und jedes Zurücksetzen
  stehen als Zeile der neuen Tabelle `second_factor_changes` (Migration `0093_second_factor_changes`) im
  Änderungsprotokoll jedes Betriebs, in dem der Zugang arbeitet, und das Konto bekommt eine Mail. Warum: Ein Konto,
  dessen zweiter Faktor ein Passkey ist, meldet sich auch mit dem Passwort allein an, und aus einer solchen Sitzung
  ließ sich eine App einrichten, deren Sitzung dann jede leitende Rolle und den Bereich der Instanz öffnete, ohne
  dass der Passkey je vorgezeigt wurde; die Einrichtung der App stand nirgends und meldete sich nicht. Dabei fiel
  auf, dass die Liste der Zugänge ein Konto, dessen zweiter Faktor ein Passkey ist, nie als „zweiter Faktor
  eingerichtet“ zeigte: Ihre Abfrage verglich den Passkey mit seiner eigenen Kennung statt mit dem Konto.
- Wer einen Passkey löscht oder neue Wiederherstellungscodes erzeugt, meldet damit alle anderen Geräte des Zugangs
  ab, wie mit einem neuen Passwort; was sie in einem Mandanten offen hatten, wird geschlossen. Warum: Eine Sitzung
  hält nicht fest, welcher Passkey oder welcher Code ihr den zweiten Faktor gab, und eine, die mit dem gelöschten
  Passkey oder einem Code des alten Satzes begann, kam so weiter in jede Rolle, die einen zweiten Faktor verlangt,
  solange sie benutzt wurde. Die Dialoge unter „Konto“ sagen es dazu.
- Der Cursor eines Abrufs geht nicht mehr über die Nummer hinaus, die der Zähler des Mandanten vor der ersten Tabelle
  zeigte, und eine Übertragung des Postausgangs trägt höchstens 2000 Vorgänge (413 darüber); der Web-Client teilt
  seinen Postausgang zusätzlich in Teile von höchstens 1000. Warum: Bestätigte während eines Abrufs eine Transaktion
  Zeilen in zwei Tabellen, sah der Abruf nur die höhere Nummer, und das Gerät bekam die niedrigere nie; und acht
  Megabyte der kleinsten Vorgänge waren Zehntausende Zeilen in einer Transaktion, die den Zähler des Mandanten hält.
- Die Cookies der Anmeldung heißen `__Host-better-auth.*` statt `__Secure-better-auth.*`. **Das Update meldet einmal
  jedes Gerät ab**, danach meldet sich jeder neu an. Warum: Ein Cookie mit `__Secure-` darf auch eine andere
  Subdomain derselben Domain setzen, etwa eine Firmenwebsite neben der Instanz, und mit dem Token einer eigenen
  Sitzung davor gesetzt las die Anmeldung dieses statt des eigenen. Ein Cookie mit `__Host-` behält der Browser nur
  für genau den Host, der es gesetzt hat.
- Ein Beleg wird beim Ausstellen, beim Stornieren und beim Schreiben seiner Positionen gesperrt. Das Ausstellen liest
  den Beleg mit einer Zeilensperre, bevor es festhält, was in den Schnappschuss kommt, und die Vorgänger, die es
  abzieht, mit einer geteilten Sperre; das Stornieren sperrt die Rechnung vor seinen Prüfungen; die Routen der
  Positionen sperren den Entwurf wie der Abgleich seit #582, und der Trigger an den Positionen wartet mit der
  Migration `0089_line_waits_for_its_document` auf eine Transaktion, die den Beleg gerade ausstellt oder
  unterschreibt. Warum: Eine Position, die im selben Moment geschrieben wurde, kam in den Beleg, aber nicht in seinen
  Schnappschuss, und ein Storno konnte eine Rechnung treffen, auf die gerade eine Zahlung oder eine abziehende
  Folgerechnung kam. Beides widerspricht der Festschreibung, die die GoBD verlangen.
- Ein Anhang, den das Gerät hält, öffnet nur noch als Bild oder PDF in einem neuen Fenster; jede andere Datei wird
  unter ihrem Namen gespeichert, wie der Server sie ausgibt (`shownInPlace`, jetzt im Fundament der Domäne). Eine
  Vorschau, die kein Bild ist, wird weder behalten noch gezeigt. Warum: Geöffnet wurde jede Datei vom Gerät als
  blob-Seite im Ursprung der Anwendung, unter dem Typ, den ein Browser beim Hochladen angab, eine XML-Datei
  eingeschlossen, und über eine Version, die eine andere Datei des Mandanten als Vorschau nennt, kam so eine auch auf
  die Geräte anderer.
- Die Leser für Tabellen im Fundament gehen ihre Eingabe einmal durch: CSV wird Wert für Wert gelesen (`readCsv`),
  sodass die Grenzen beim Lesen gelten; Formate einer Arbeitsmappe, ihre Attribute und Deklarationen werden ohne
  Muster gelesen, die von jeder Stelle aus neu probierten; ein geteilter Text wird einmal zum Text einer Zelle statt
  für jede Zelle, die auf ihn zeigt. Der CSV-Export setzt auch Werte mit Komma oder Tabulator in Anführungszeichen.
  Warum: Eine hochgeladene Tabelle konnte den gemeinsamen Prozess mit dem Quadrat ihrer Größe beschäftigen oder ein
  Vielfaches ihrer Größe in den Speicher legen, und ein Programm, das das Komma oder den Tabulator für das
  Trennzeichen hält, begann mitten in einem exportierten Wert eine Zelle, vor der kein Apostroph mehr stand.
- Die Anmeldung reicht nur noch Pfade an better-auth weiter, für die es eine Route gibt; jeder andere unter `/api/auth`
  bekommt vorher eine 404, auch die beiden Routen mit einem Wert im Pfad, die hier niemand braucht. Die Route für das Logo liest ihren Body selbst, nach den Guards und ohne ihn zu entpacken,
  statt eines Parsers davor. Warum: Die Ratengrenzen von better-auth legten für jeden ausgedachten Pfad eine Zeile in
  der Datenbank an, von jedem und ohne Sitzung, und der Parser vor dem Logo las und entpackte den Body jeder Anfrage
  mit einem Bildtyp, bevor gefragt war, wer sie schickt.
- Die Sperre nach zehn falschen Codes bei der Anmeldung zählt jeden Versuch, bevor der Code geprüft wird, und der
  zehnte setzt sie im selben Schritt; das gilt für den Code aus der App und für Wiederherstellungscodes. Die Sperre von
  better-auth ist dafür abgeschaltet. Warum: better-auth sah vor dem Code nach, ob das Konto gesperrt ist, und zählte
  erst danach, sodass gleichzeitig geschickte Versuche alle bis zum Code kamen; im Test waren es 25 von 25 statt 10.
- Drei Wege gehen in einem Durchgang statt mit dem Quadrat ihrer Eingabe: der DATANORM-Leser findet die gefüllten
  Zeilen ohne ein Muster, das eine lange Zeile aus Leerzeichen von jeder Stelle aus neu probierte; der Stromkreisplan
  gruppiert Abschnitte und Stromkreise einmal, statt sie für jeden Verteiler und Abschnitt neu zu filtern; der Abruf
  eines Geräts fragt je Zeile über einen Index, ob die Person sie angelegt hat, statt die Liste all ihrer Einträge zu
  durchsuchen. Warum: Alle drei laufen im gemeinsamen Prozess oder auf dem gemeinsamen Pool, und eine Eingabe eines
  Mandanten hielt so die Anfragen aller anderen über Sekunden bis Minuten auf.
- Das Installationspaket ist ab dieser Fassung signiert wie die Abbilder, ohne Schlüssel über Sigstore, und die
  Release-Seite trägt die Datei `opengewerk-<fassung>.tar.gz.sigstore.json` und den Befehl `cosign verify-blob` dazu.
  Warum: Das Paket legt fest, welche Abbilder der Start prüft und gegen welchen Workflow, und seine Skripte laufen mit
  den Rechten von Docker; die Prüfsumme daneben stammt von derselben Seite und sagt nur, dass beides zusammen
  hochgeladen wurde.
- Fristen und Grenzen im Fundament: der Pool der Datenbank wartet höchstens 30 Sekunden auf eine Verbindung, eine
  Anweisung hat zwei Minuten und eine untätige Transaktion fünf; eine Mail hat zwei Minuten bis zur Annahme; der Name
  eines Push-Abos drei Sekunden zum Auflösen; eine Person höchstens 20 Geräte für Push; `GET /sync/conflicts` liefert
  die ältesten 200 offenen Konflikte. Warum: Ohne sie konnte eine Anfrage oder ein Lauf eines Betriebs eine Verbindung,
  den Versand der Mails oder die Auflösung von Namen für alle anderen ohne Ende festhalten.
- Drucke warten im Prozess auf den Renderer: einer zur Zeit, wie der Renderer sie nimmt, höchstens zehn wartend, davon
  drei für einen Mandanten, keiner länger als eine Minute (`queuedRenderer`); darüber hinaus antwortet die Route mit
  503 und dem Satz, dass der Renderer gerade für andere druckt. Warum: Jede Route, die druckt, rendert bei jedem Aufruf
  neu, eine Instanz hat einen Renderer, und jeder Auftrag ging sofort an ihn. Wer einen Druck öffnen durfte, hielt ihn
  so für alle Mandanten besetzt, und die Aufträge stauten sich dahinter.
- Ablehnungen von Mailserver und Push-Dienst verraten nicht mehr, was der Resolver der Instanz geantwortet hat: ein
  Name, der nach innen zeigt, wird wie ein Name abgelehnt, der sich nicht auflösen lässt, beim Mailserver mit demselben
  Satz und derselben Art von Fehler (`unreachableName`, `EDNS`), beim Push mit `endpointNameRefused`, und keine
  Ablehnung nennt mehr die interne Adresse. Eine interne Adresse, die jemand selbst einträgt, wird weiter als solche
  benannt. Warum: Wer einen Mailserver einträgt oder ein Gerät für Push anmeldet, konnte so Name für Name erfragen,
  welche Namen und Adressen im Netz der Instanz liegen; beim Push genügte dafür jede Rolle.
- Ein Beleg hat Grenzen: die Bezeichnung einer Position höchstens 1000 Zeichen, ihre Beschreibung 30.000, der Betreff
  500, die Texte vor und nach den Positionen je 30.000, und ein Beleg höchstens 2000 Positionen. Routen und Abgleich
  lehnen mit einem Satz ab, die Migration `0091_document_bounds` hält dasselbe mit Checks und dem Trigger
  `document_lines_within_count` (OG007); vorhandene Belege bleiben, wie sie sind. Warum: Wer Belege schreiben darf,
  konnte die gemeinsame Datenbank mit Positionen beliebiger Länge und Zahl füllen, und das Prüfprotokoll hält jede davon
  für immer.
- Abzüge und PDF eines Schlussrechnungsentwurfs gibt es nur noch mit dem Recht, Zahlungen einzusehen; ohne es antwortet
  der Server mit 403 und einem Satz. Warum: Der Entwurf rechnet mit dem, was auf die Abschlagsrechnungen eingegangen
  ist, und so sah ein Monteur Zahlungen, die ihm der Rechtekatalog ausdrücklich nicht zeigt.
- Ein Text, den der Abgleich in einer Operation bringt, ist höchstens 100.000 Zeichen lang, so lang, wie eine Route
  ihn annimmt; die Werte eines Formulars dürfen bis zu ihrer Prüfung reichen. Dazu zählt jedes Konto, was es in einer
  Stunde als JSON ändert, über alle Mandanten zusammen, und über 100 MB antwortet jede Route mit 429. Warum: Über den
  Abgleich kam in ein einzelnes Feld ein Text von fast 8 MB, und wie oft jemand schrieb, hatte keine Grenze; ein
  Mitglied konnte so die Datenbank füllen, die alle Mandanten teilen.
- Eine E-Rechnung über 10 MB wird nicht mehr geschrieben, sondern mit einem Satz abgelehnt (422), bevor ihr XML in den
  Parser kommt (`largestCiiBytes`). Warum: Die Schemaprüfung kopiert jede E-Rechnung in den einen Parser des Prozesses
  und baut einen Baum daraus, und ein Beleg mit langen Positionstexten, jedes `&` als `&amp;` geschrieben, kam auch
  innerhalb der neuen Grenzen auf Hunderte Megabyte; der Prozess stand dann für jeden Mandanten.
- Ein Monteur nimmt über den Abgleich keinen stornierten Auftrag mehr wieder auf, und eine Unterschrift landet nur
  noch unter einem Regiebericht im Entwurf, der an keinem anderen Beleg hängt. Die Prüfung `jobProgress` fragt den
  gespeicherten Status, `signatureRefusal` die Art und den Vorgänger, und die Migration `0090_sign_only_a_report`
  lässt `sign_document` nur noch einen solchen Bericht festschreiben. Mail und Datei geben einen unterschriebenen
  Beleg ohne Nummer nur noch als Bericht heraus. Warum: Das Recht für eine Statusänderung hing nur am neuen Status,
  und eine Unterschrift unter einer Rechnung, einem Angebot oder einer Auftragsbestätigung schrieb den Entwurf mit
  `document.write` fest, an `document.issue` vorbei.
- Das Änderungsprotokoll schreibt jeden neuen Eintrag in Fassung 3: jeder Wert bekommt 32 zufällige Bytes in
  `audit_value_nonces`, sein Fingerabdruck geht über diese und den Wert, und das Schwärzen löscht sie mit dem Wert
  (Migration 0092, Nachtrag zu ADR 0013). Warum: Der Fingerabdruck war SHA-256 des Werts allein und blieb beim
  Schwärzen stehen, sodass ein Name oder ein Datum aus Datenbank und Sicherung zu erraten war. Einträge, die schon
  geschrieben sind, behalten ihren Fingerabdruck, weil kein Eintrag der Kette neu geschrieben wird.
- Der Lauf der Fristen erinnert je Mandant und Durchgang an höchstens 100 Fristen, die früheste zuerst; die übrigen
  kommen im nächsten Durchgang eine Minute später (`mostRemindersPerPass`), der hinter der zuletzt versuchten Frist
  weitermacht, damit Fristen, deren Erinnerung jedes Mal scheitert, die späteren nicht aufhalten. Warum: Ein Durchgang
  geht die Mandanten nacheinander durch, und ein geändertes Intervall macht jede offene Frist einer Art auf einmal
  fällig, jede mit einer eigenen Transaktion und einer Aufgabe. Ohne Grenze hielt ein Mandant damit die Erinnerungen
  aller anderen auf.
- Die stündlichen Grenzen für Uploads zählen ein Konto für sich, in welchem Mandanten es auch ablegt, und dazu die
  ganze Instanz (`instanceBytesPerHour`, 20 GB). Ein DATANORM-Import hat ein Budget von 400 MB für alle seine Dateien
  und Archive zusammen statt eines je Archiv, nimmt jede Datei nur einmal an, und Importe laufen im Prozess
  nacheinander statt einer je Mandant zugleich. Warum: Ein Mandant ist in einer Minute angelegt, und Grenzen je Konto
  im Mandanten, je Archiv und je Mandant vervielfachten sich so mit der Zahl der Mandanten und Dateien, die eine
  Person öffnet oder nennt.
- Belegdateien, die der Server selbst erzeugt (PDF, XRechnung, ZUGFeRD), lassen das letzte Gigabyte auf dem Speicher
  frei (`lastFreeBytes`) und zählen je Mandant höchstens 500 MB in der Stunde (`tenantMadeBytesPerHour`); darüber
  antwortet der Beleg mit 507 oder 429, und die Mail mit dem Beleg versucht es später wieder. Von zwei gleichzeitigen
  ersten Anfragen nimmt die, die den Beleg nicht verknüpft, ihre Zeile in `files` zurück. Warum: Drucke fragten keine
  Grenze, und die Drucke eines Mandanten konnten den Speicher bis zum letzten Byte füllen, auf dem auch Datenbank und
  Sicherung liegen.
- nodemailer 10.2.1 statt 10.0.10 im Server, mit der Sperrdatei (Dependabot-Alerts 3 bis 7). Die älteren Fassungen
  zerlegten eine Adresse mit Kommentar, Anführungszeichen oder spitzer Klammer an der falschen Stelle, sodass aus
  Anzeigetext ein Empfänger werden konnte, und erkannten die Anmeldeverfahren eines Mailservers mit einem Ausdruck,
  der bei einer langen Antwort quadratisch lief. 10.3.1 ist erst seit heute erschienen und noch nicht alt genug für
  die Wartezeit der Sperrdatei. Dazu happy-dom 21.0.4 in beiden Oberflächen (Alerts 8 bis 13); das läuft nur in
  den Tests, nicht im gebauten Paket.

## [0.6.2] - 2026-10-23

Eine Sicherheitsfassung. Das Abbild baut auf Node 24.22.1, und der Renderer für PDFs läuft auf 2.57.3, das dieselbe
Fassung von Node mitbringt; beide schließen damit die Lücken aus dem Sicherheitsrelease von Node vom 21.10.2026,
darunter CVE-2026-111497. Dazu kommen die Bausteine, die das Fundament seit 0.6.1 für OpenGewerk Haustechnik bekam:
Routen, die nur ein Mitglied verlangen, ein Schlüssel der Instanz zum Signieren von PDFs und Buchungen im Lager ohne
die Person, die gebucht hat. In der Handwerkersoftware zu sehen ist davon nur, dass die Karte eines Etiketts das PDF
herunterlädt.

Aktualisiert wird wie bei jeder Fassung, vorher gesichert. Eine Migration kommt dazu, `0088_instance_signing`, mit
den Spalten für den Schlüssel der Instanz.

### Hinzugefügt

- Eine Route kann sagen, dass sie nur ein Mitglied des Mandanten verlangt und kein Recht (`RequiresMembership`): der
  Guard stellt fest, wer fragt, im Mandanten der Sitzung, und reicht die Identität mit dem Grund `membership` weiter;
  der Gang über die Routen zählt sie als eigene Art (`needsMembershipOnly`). Warum: OpenGewerk Haustechnik zeigt die
  eigenen Qualifikationen und die eigene Pflichtenübertragung einer Person ohne ein Recht, weil es ihre eigenen Daten
  sind (opengewerk/opengewerk-haustechnik#543).
- Die Instanz hat einen Schlüssel zum Signieren von PDFs, mit einem Zertifikat, das sie sich selbst ausstellt, und
  das Fundament eine CMS-Signatur, wie PAdES sie in ein PDF setzt (`signDetached`, `instanceSigningKey`). Der
  Schlüssel entsteht mit dem ersten signierten PDF oder in den Einstellungen der Instanz, versiegelt in
  `instance_settings`, und das Protokoll der Instanz hält ihn nie; ein früheres Zertifikat bleibt bekannt.
  Warum: OpenGewerk Haustechnik signiert jedes PDF mit einer Unterschrift darin, damit eine spätere Änderung in
  jedem PDF-Programm auffällt (opengewerk/opengewerk-haustechnik#457). Die Handwerkersoftware signiert noch nichts
  und zeigt die Karte "Signatur der PDFs" deshalb nicht; sie bekommt die Spalten mit der Migration
  `0088_instance_signing`.

### Geändert

- Die Karte eines Etiketts lädt das PDF herunter, unter dem Namen "Etikett" mit dem gedruckten Code, statt es in einem Tab zu
  öffnen; der Knopf heißt "PDF herunterladen". Warum: in einem Tab ohne die Leiste eines PDF-Programms, etwa in der
  installierten Anwendung, ließ sich das Etikett ansehen, aber nicht speichern (opengewerk/opengewerk-haustechnik#509).
- Eine Buchung im Lager darf ohne die Person stehen, die gebucht hat (`stock_movements.booked_by` nimmt null).
  Warum: OpenGewerk Haustechnik lässt die Person nach drei Jahren gehen und behält die Buchung
  (opengewerk/opengewerk-haustechnik#412). Die Handwerkersoftware legt die Tabelle nicht an.
- Das Security-Review steht auf `731e352` von opengewerk/.github (opengewerk/.github#45), dem Stand, der ein
  angehobenes Submodul selbst belegt, wie in den übrigen Repositories der Organisation.

### Sicherheit

- Das Abbild baut auf `node:24-alpine` mit Node 24.22.1 statt 24.22.0, und der Renderer für PDFs läuft auf
  `browserless/chromium` 2.57.3 statt 2.57.1, das ebenfalls Node 24.22.1 mitbringt. Warum: Node 24.22.1 schließt die
  Lücken aus dem Sicherheitsrelease vom 21.10.2026, darunter CVE-2026-111497 (der Brotli-Decoder schreibt außerhalb
  seines Puffers, was fremden Code ausführen lässt).

## [0.6.1] - 2026-10-21

Eine Sicherheitsfassung. Teil 2 der Prüfung vor der nächsten Fassung von OpenGewerk Haustechnik hat im
gemeinsamen Fundament vier Wege gefunden, auf denen eine offene Sitzung mehr konnte, als die Bestätigung mit
Passwort und Code erlauben soll: den zweiten Faktor lesen, abschalten oder mit neuen Codes umgehen, die Betreiber
der Instanz ändern, den Namen eines Zugangs ohne Spur ändern und das gespeicherte Passwort eines Mailservers ohne
Verschlüsselung hinausschicken. Alle vier sind geschlossen, die Advisories erscheinen mit dieser Fassung. Dazu
kommen Vite 8.3.3 und der Renderer 2.57.1.

Aktualisiert wird wie bei jeder Fassung, vorher gesichert; eine Migration gibt es nicht. Danach fragt „Konto“ für
neue Wiederherstellungscodes nach Passwort und Code, der Bereich der Instanz fragt vor dem Benennen oder Entfernen
eines Betreibers und vor einem Betrieb für jemand anderen nach der Bestätigung, und wer bei einem Mailserver ohne
Verschlüsselung den Port ändert, gibt das Passwort neu ein.

### Geändert

- Der Renderer für PDFs läuft auf `browserless/chromium` 2.57.1, im Stapel, im Job der E-Rechnung und im
  Befehl für die Entwicklung mit demselben Digest. Die Fassung bringt Node 24.22 und schließt eine Verbindung
  über WebSocket nach einer Zeitüberschreitung sauber; der Job prüft, dass er denselben Renderer nutzt wie der
  Betrieb, deshalb ziehen alle drei Stellen gemeinsam nach.

### Behoben

- Die Prüfung der Breiten wartet nach dem Laden einer Seite höchstens zehn Sekunden auf ein ruhiges Netz und
  misst ohne Service Worker. Sie war gelegentlich rot an einer Seite, die niemand angefasst hatte, weil das
  Vorladen der Anwendung oder die Suche nach einer neuen Fassung das Netz länger als 30 Sekunden beschäftigte
  (opengewerk/opengewerk-haustechnik#492); ob eine Seite steht, entscheidet weiter, ob ihr Inhalt gezeichnet ist.

### Sicherheit

- Teil 2 der Sicherheitsprüfung für OpenGewerk Haustechnik (opengewerk/opengewerk-haustechnik#360) fand vier
  Wege, auf denen eine offene Sitzung mehr konnte, als die Bestätigung mit Passwort und Code erlauben soll. Alle
  vier sind geschlossen:
  - Das Geheimnis der Authenticator-App lesen und die App abschalten ging mit Sitzung und Passwort; beide Routen
    von better-auth sind abgeschaltet. Neue Wiederherstellungscodes gibt es nur nach Passwort und Code, nicht am
    ersten Tag nach einem neuen Passwort, und der Zugang bekommt eine E-Mail darüber. Unter „Konto“ fragt das
    Formular dafür nach beidem.
  - Benennen und Entfernen eines Betreibers und ein Betrieb mit Einladung für jemand anderen verlangen dieselbe
    Bestätigung wie der Mailserver der Instanz, denn wer Betreiber wird, kann diesen danach ändern. Jede Änderung
    an den Betreibern geht per E-Mail an alle Betreiber und an den entfernten.
  - `/update-user` von better-auth änderte den Namen eines Zugangs ohne Bestätigung und ohne Eintrag im
    Protokoll. Abgeschaltet ist jetzt jede Route von better-auth, die die Oberfläche nicht nutzt, und ein Test
    hält die Liste der übrigen.
  - Das gespeicherte Passwort eines Mailservers ging bei gleichem Server und Benutzer auch an einen anderen Port
    ohne Verschlüsselung, über eine Prüfung ohne Bestätigung. Ohne TLS geht es jetzt nur noch über genau die
    gespeicherte Verbindung, mit TLS weiter an jeden Port desselben Servers.
- Vite 8.3.3 in beiden Oberflächen, mit der Sperrdatei. Die Fassung bringt `launch-editor` 2.14.2, das unter
  Windows `%` in Argumenten nicht maskierte (Dependabot-Alerts 1 und 2); betroffen war nur der Server für die
  Entwicklung, nicht das gebaute Paket.

## [0.6.0] - 2026-10-20

Die sechste Fassung schließt acht Sicherheitslücken, die eine Prüfung vor der nächsten Fassung von
OpenGewerk Haustechnik im gemeinsamen Fundament gefunden hat; die Advisories erscheinen mit ihr. Am
schwersten wog, dass die Anmeldung den Körper einer Anfrage ohne Grenze las, bevor irgendetwas
geprüft war. Dazu kommen der zweite Faktor an der Sitzung statt am Konto, eine Grenze für das
Ablegen von Dateien, kein HTTP-Cache für Antworten der Anwendung, Grenzen nach der Adresse hinter
dem Reverse Proxy, Konflikte des Abgleichs, die Gerät und Person gehören, und eine Sicherung, die
nur fertig und verschlüsselt auf das Ziel kommt und nur eigene Archive zurückspielt. Die Dienste
laufen gehärtet, der Renderer in einem eigenen Netz, und das Paket nennt jedes Abbild mit Digest und
prüft seine Signatur vor dem Start.

Das meiste, was seit 0.5.0 sonst dazukam, sind Bausteine des Fundaments für OpenGewerk Haustechnik.
In der Handwerkersoftware zeigt das Änderungsprotokoll geänderte Werte, ein Ansprechpartner hat eine
zweite Nummer, und eine neue Fassung wird von selbst übernommen.

Aktualisiert wird wie bei jeder Fassung, vorher gesichert; die Migrationen `0069_contacts_kept` bis
`0087_purge_attachments` laufen von selbst. Danach:

- Wer die Instanz betreibt, trägt unter „Instanz verwalten“, „Einstellungen“ den Mailserver der
  Instanz ein. Über ihn gehen jetzt der Link zu einem neuen Passwort und der Hinweis auf einen neuen
  Passkey, und bis er eingetragen ist, geht keines von beiden hinaus.
- Wer nur mit dem Passwort auf einem Konto mit Authenticator-App angemeldet war, meldet sich neu an.
- Sicherungen von vor dem Update spielt `restore.sh` nur mit `--skip-origin-check` zurück. Wer
  verschlüsselt sichert, löscht auf dem Ziel jedes Archiv `.tar.gz` ohne Gegenstück `.age`.

### Hinzugefügt

- Eine Anwendung, die ihre Fristen an Orten hält, die nicht jeder sieht, sagt dem Fundament, wer eine Frist dort
  bekommen darf (`MayAnswer`, im Lauf der Fristen und in den Regeln der Liste, opengewerk/opengewerk-haustechnik#473).
  Die Erinnerung geht dann an die erste Person in der gewohnten Reihenfolge, die das darf, die Leitung eingeschlossen,
  und an niemanden, wo es niemand darf; die Liste nennt dieselbe Person, und als Person einer Frist lehnt die Route
  jemanden ab, der den Ort nicht sieht. Ohne die Frage bleibt alles, wie es war. Warum: die Erinnerung ging nach der
  Mitgliedschaft und nannte einer Person ohne den Bereich Art, Tag und Kennung der Frist, gefunden in der
  Sicherheitsprüfung der Haustechnik.

- Ein Dokument und seine Dateien lassen sich nach Ablauf einer Aufbewahrung endgültig löschen (#658), auf dem einen Weg,
  den eine Anwendung dafür öffnet: `purge_attachment(dokument, titel)` löscht die Fassungen, lässt das Dokument als
  gelöschte Hülle mit dem gegebenen Titel stehen, damit ein Gerät davon erfährt. Die Zeile jeder Datei in `files`, auf
  die danach kein Schlüssel mehr zeigt, nimmt ein Trigger der Fassung mit, samt dem Eintrag, wer sie abgelegt hat; die
  Anwendung selbst darf in `files` nicht löschen, eine Datei geht nur mit der Fassung, die sie nennt. Wann, entscheidet
  die Anwendung mit `application_attachment_may_go`; ohne sie geht nichts, und die Riegel lehnen jedes andere Löschen
  einer Fassung oder einer Datei ab, auch für den Eigentümer der Tabellen. Das Änderungsprotokoll schreibt dabei nichts
  ab. Diese Anwendung öffnet den Weg nicht; Migration `0087_purge_attachments`. Warum: die Haustechnik markierte ein
  Dokument nach Ablauf der Aufbewahrung nur als entfernt, und Titel, Dateinamen und Dateien blieben.

- Der Dateispeicher räumt sich auf (#657): einmal am Tag nimmt ein Lauf die Bytes jeder Datei heraus, die kein
  Betrieb mehr hält und die älter als ein Tag ist, dazu liegengebliebene Reste abgebrochener Schreibvorgänge. Welche
  Namen noch gehalten werden, beantwortet `files_held` mit den Rechten des Eigentümers (Migration `0086_file_sweep`,
  Policy `readable_by_the_owner` an `files`); ein erneutes Ablegen derselben Bytes macht eine Datei wieder neu, und
  eine Datei wird vor dem Löschen beiseitegelegt, damit ein gleichzeitiges Ablegen sie nicht verliert. Warum: mit dem
  Löschen nach Ablauf einer Aufbewahrung verschwinden Zeilen, und die Bytes blieben sonst für immer auf der Platte.

- Vorlagen für den Reverse Proxy unter `docker/proxy/`, `apache.conf` für Apache 2.4 und `nginx.conf` für nginx, jede
  für sich vollständig: die Weiterleitung von HTTP auf HTTPS, das Zertifikat unter dem Pfad, den certbot anlegt, der Proxy
  auf `127.0.0.1:23700` mit Host, Protokoll und ergänztem `X-Forwarded-For`, die Grenzen je Pfad und 300 Sekunden für
  lange Drucke, ohne Sicherheits-Header. Jede Zeile, die zur eigenen Instanz passen muss, trägt einen Kommentar. Die
  Vorlagen liegen auch im Installationspaket, die CI prüft beide mit `nginx -t` und `httpd -t` in der ältesten Fassung,
  die eine noch unterstützte Distribution mitbringt, und in der neuesten (`docker/test-proxy.sh`), und das README hat
  dazu den Abschnitt „Reverse Proxy“. Die Zeilen für Apache, die bisher dort standen, begrenzten nichts: Apache wendet
  `LimitRequestBody` auf eine Anfrage, die es mit `ProxyPass` weiterreicht, nicht an. Die Vorlage vergleicht deshalb
  die Länge, die eine Anfrage angibt, mit mod_rewrite. Warum: wer installiert, musste sich den vHost bisher aus
  einzelnen Zeilen im README zusammensetzen.

- Ein Weg in die Ansicht für unterwegs im Kontomenü des Büros (für opengewerk-haustechnik#464): unter einem Strich
  zwischen „Instanz verwalten“ und „Abmelden“ steht der Satz `entry.goTo.site` der Anwendung mit einem Telefon und der
  Zeile „Große Knöpfe, auch ohne Netz“, auch im Bereich der Instanz; in der Handwerkersoftware heißt er „Zur
  Baustellenansicht“. Er merkt sich die Wahl wie der Weg ins Büro im Menü vor Ort und öffnet `/m/`, danach führt `/` auf
  diesem Gerät in die Ansicht für unterwegs, bis dort wieder das Büro gewählt wird. Warum: vor Ort gab es einen Weg ins
  Büro, im Büro keinen zurück; wer am Schreibtisch oder auf einem Tablet in der Desktop-Ansicht wechseln wollte, hatte nur
  die Leiste mit dem Vorschlag, die nicht immer erscheint, oder musste `/m` von Hand eingeben.

- Eine zweite Nummer am Ansprechpartner, „Mobil“ (für opengewerk-haustechnik#428): `contactsSchema` hat die Spalte
  `mobile`, `contactTextFields` das Feld zwischen Telefon und E-Mail, und Formular, Karte im Büro, die Zeile je Person und
  die Liste vor Ort zeigen sie wie die erste Nummer, zum Antippen. Vor Ort steht die erste Nummer jetzt mit einem Hörer,
  die mobile mit einem Telefon in der Hand. Die Handwerkersoftware bekommt die Spalte mit der Migration
  `0080_contact_mobile`, ihr Abgleich nennt sie „Mobil“, und die Vorschau eines Kunden zeigt beide Nummern. Warum: viele
  Ansprechpartner haben Festnetz mit Durchwahl und ein Mobiltelefon, und bisher blieb die zweite Nummer in der Funktion
  oder ging verloren; Moritz hat am 18.10.2026 das eigene Feld entschieden.

- Maßnahmen der Instanz (für opengewerk-haustechnik#358): Teil B der technischen und organisatorischen Maßnahmen
  (B.1 bis B.9 der Vorlage zur Auftragsverarbeitung auf opengewerk.de) und die Unterauftragsverarbeiter pflegt, wer
  die Instanz betreibt, auf einem eigenen Bildschirm ihres Bereichs (`InstanceMeasuresScreen`, `GET` und `PUT
  instance/measures`), mit einem Speichern für alles. Gehalten in zwei Spalten der Einstellungen der Instanz
  (`measures`, `subprocessors`), deren Änderungen wie jede andere im Protokoll der Instanz stehen; eine Anwendung
  liest sie mit `readMeasures` für die Dokumente eines Mandanten, ohne den Namen dessen, der sie geändert hat. Die
  Handwerkersoftware bekommt die Spalten mit der Migration `0079_instance_measures`; ihren Bildschirm bindet sie erst
  mit einer Tafel. Warum: die Haustechnik erzeugt die Maßnahmen eines Betreibers als Anlage 1 zum Vertrag zur
  Auftragsverarbeitung, und was beim Betrieb der Instanz sichergestellt ist, weiß nur, wer sie betreibt.

- Ein Foto zu einem Punkt auch aus der Galerie (für die Rundgänge der Haustechnik): `PhotoTaker` hat neben
  „Foto aufnehmen“, das die Kamera sofort öffnet, einen zweiten Knopf „Aus der Galerie“ ohne `capture`. Mit
  `multiple` hält ein Punkt mehrere Fotos: ein weiteres kommt dazu statt das vorige zu ersetzen, und aus der Galerie
  lassen sich mehrere auf einmal wählen. Warum: mit `capture` öffnete das Telefon nur die Kamera, ein Foto, das schon
  gemacht war, ließ sich nicht hinzufügen. Auf dem Telefon stehen die beiden Knöpfe untereinander, weil nebeneinander
  jede Beschriftung in zwei Zeilen umbrach; wo beide Platz haben, wie im Büro, stehen sie nebeneinander. Mit `compact`
  (für opengewerk-haustechnik#451) sind es zwei kurze Knöpfe „Foto“ und „Galerie“ nebeneinander unter den Fotos, für
  einen Punkt unter vielen in einer Liste, wo zwei Knöpfe über die ganze Breite an jedem Punkt die Liste doppelt so lang
  machten. Mit `accept` (für opengewerk-haustechnik#458) bieten Kamera und Galerie nur die genannten Dateiarten an, weil
  eine Seite ohne Anmeldung nur JPEG, PNG und WebP annimmt und ein anderes Bild aus der Galerie erst beim Senden
  abgelehnt würde.

- Einen Wert im Änderungsprotokoll schwärzen (für opengewerk-haustechnik#355, ADR 0013): wer den Mandanten führt,
  leert den Wert davor oder danach eines Eintrags mit einem Grund (`POST audit/entries/:id/redactions`, Tabelle
  `audit_redactions`, Migration 0078). Die Kette bleibt ganz: neue Einträge (Fassung 2) rechnen ihren Fingerabdruck
  über einen Fingerabdruck je Wert, der beim Schwärzen bleibt, und für einen Eintrag von vorher hält die Schwärzung
  einen Zeugen des ganzen Eintrags fest; kein bestehender Eintrag wird umgeschrieben. Liste und Tabelle zeigen
  „geschwärzt“ mit Zeitpunkt, Person und Grund, das Protokoll des Büros bietet „Schwärzen“ mit einer Rückfrage an, und
  die Schwärzung selbst steht im Protokoll, ohne den Wert. Warum: die Haustechnik muss einen personenbezogenen Wert
  aus dem Protokoll nehmen können, etwa auf einen Antrag auf Löschung hin, ohne dass die Prüfung der Kette danach eine
  Manipulation meldet.

- Die Angaben eines beendeten Zugangs entfernen (für opengewerk-haustechnik#356): `removeAccountData` nimmt nach dem
  letzten Tag einer Zugehörigkeit die Geräte der Person in diesem Mandanten und die Passkeys, die er von ihr kennt.
  Arbeitet das Konto für keinen anderen Mandanten mehr, oder nur für solche, deren letzter Tag ebenfalls vorbei ist,
  und betreibt es die Instanz nicht, gehen auch seine Adresse (`removedAddress`), seine Passkeys, sein zweiter Faktor
  und sein Passwort; der Name bleibt, weil das, was die Person unterschrieben hat, sie nennt. Warum: die Haustechnik
  entfernt nach einer einstellbaren Frist, was kein Nachweis mehr braucht, und das liegt bei den Konten im Fundament.
  Dazu bekommt der Dialog eines Zugangs unter dem letzten Tag einen Platz für die Anwendung (`afterLastDay`), sobald
  ein Tag eingetragen ist, etwa für das, was noch an der Person hängt.

- Regeln zählen auch in reinen Kilogramm (für opengewerk-haustechnik#351): die Einheit `kilograms` in `ruleUnits`, und
  Migration 0077 nimmt sie in den Typ `rule_unit` von `tenant_parameters` auf, wie 0066 und 0071. Warum: die
  F-Gas-Verordnung von 2024 setzt die Schwellen der Dichtheitskontrolle für ungesättigte Kältemittel in Kilogramm,
  nicht in CO2-Äquivalent.

- Das Änderungsprotokoll als Tabelle spricht mit den Wörtern des Mandanten (für opengewerk-haustechnik#426):
  `tenantWords` in den Teilen des Protokolls bildet die Wörter der Werte je Anfrage in der Transaktion des Mandanten,
  an der Stelle der Wörter, die die Anwendung einmal mitgibt. Warum: was ein Mandant selbst anlegt, etwa eigene
  Anlagenarten und Felder, stand in der Tabelle mit seinem Schlüssel statt mit seiner Bezeichnung.

- Vor dem Einschalten von Push steht, über welchen Dienst die Nachrichten gehen (für opengewerk-haustechnik#390): auf
  der Karte „Benachrichtigungen“ im Konto und im Menü vor Ort ein Satz, dass Push über den Dienst des
  Browser-Herstellers in den USA geht, den Inhalt verschlüsselt, mit dem Risiko bei den Diensten ohne Zertifizierung
  nach dem EU-US Data Privacy Framework und dem Verweis auf die Datenschutzhinweise der Instanz (`pushNotice`).
  Warum: für Safari und Firefox ist das Einschalten die Einwilligung nach Art. 49 Abs. 1 lit. a DSGVO, und die gilt
  nur, wenn die Person vorher vom Risiko weiß.

- Eine Ausbuchung im Lager (für opengewerk-haustechnik#430): die Art `write_off` einer Buchung nimmt Bestand weg wie
  eine Entnahme und nennt ihren Grund, in Domäne und Datenbank (`stock_movements_write_off_with_a_reason`). Warum:
  Material, das für etwas ohne Auftrag gebraucht wird, ließ sich bisher nur über eine Zählung ausbuchen, die den
  Bestand setzt, statt zu sagen, was weggenommen wurde und wofür.

- Ein Artikel im Lager hat einen Lagerplatz (für opengewerk-haustechnik#385): die Spalte `bin` an `store_articles`, frei
  als Text bis zur Länge des Orts eines Lagers, mit ihrer Prüfung in Domäne und Datenbank. Warum: Wo im Lager ein
  Artikel liegt, stand bisher behelfsweise in seiner Beschreibung, die aber für jedes Lager gilt.

- Ein Datensatz, über den sein Protokoll schweigt, heißt dort, wie die Anwendung ihn angelegt hat (für
  opengewerk-haustechnik#422): `firstValues` in den Teilen des Änderungsprotokolls fragt die Anwendung nach den Werten,
  mit denen ein Datensatz geschrieben wurde, nur für ein Namensfeld, das sein Protokoll nie geschrieben hat, und was
  das Protokoll hat, gewinnt. Warum: Zeilen, die eine Anwendung in einem Zug schreibt und als einen Eintrag
  protokolliert, hießen im Protokoll „ohne Bezeichnung“.

- Über dem Protokoll eines Datensatzes kann eine Anwendung sagen, woher er stammt (für opengewerk-haustechnik#174):
  `lead` in den Wörtern des Änderungsprotokolls, ein Baustein mit Tabelle und Kennung, der nichts zeichnet, wo die
  Anwendung nichts weiß. Warum: dass ein Datensatz aus einem Import stammt, sagt keine Änderung, und das Protokoll
  begann bisher mit seiner ersten.

- Dateien, die ein Gerät behält und wieder freigibt (für opengewerk-haustechnik#348): `holdVersion` holt die Datei
  einer Fassung auf das Gerät und behält sie nur, wenn ihre Bytes die sind, die die Fassung nennt
  (`rememberChecked`); `forgetFile` gibt eine geholte Datei wieder frei, eine hier gemachte erst, wenn der Server
  sie hat (`dropFile` im lokalen Speicher). Warum: bisher hielt ein Gerät Vorschauen und eigene Fotos, aber nie die
  Datei eines Dokuments, und eine einmal geholte Datei blieb, bis die ganze Ablage ging.

- Rollen, die ein Mandant selbst führt (für opengewerk-haustechnik#346): die Anwendung darf an einer Zeile von
  `tenant_roles` jetzt Bezeichnung, Rechte, zweiten Faktor und die neue Spalte `offered_rights` ändern und eine
  Zeile entfernen; Schlüssel und `leads` bleiben, wie die Zeile geschrieben wurde. `offered_rights` hält, was der
  Katalog beim letzten Speichern einer eigenen Rolle zur Wahl stellte, damit ein Recht einer späteren Fassung von
  einem weggelassenen zu unterscheiden ist. Welche Zeilen ein Mandant ändert und welche Rechte eine eigene Rolle
  bekommt, entscheidet die Anwendung an ihren Routen; dahinter hält ein Auslöser (`tenant_role_stays_whole` im
  Baustein `setup.sql`) eine führende Rolle mit jedem Recht und dem zweiten Faktor und lässt keine Rolle gehen, die
  ein Zugang oder eine offene Einladung nennt (`OG004`, `OG005`). Wer Rollen vergibt, hält ihre Zeilen bis zum
  Schreiben (`holdRoles`): eine Rolle, die im selben Augenblick entfernt wird, wird nicht vergeben, sondern mit
  „Unbekannte Rollen“ abgelehnt. Die Handwerkersoftware bietet noch keine eigenen
  Rollen an und zieht Spalte, Rechte und Auslöser mit `0076_tenant_roles_of_their_own` nach. Warum: der Pilotbetrieb der Haustechnik braucht
  Zuschnitte, die die festen Rollen nicht hergeben.
- Ein Zugang mit letztem Tag (für opengewerk-haustechnik#339 und #356): `memberships.last_day` und
  `invitations.last_day`, gesetzt mit der Einladung oder dem Wechsel der Rolle (`lastDay` an `POST /staff` und
  `PATCH /staff/:userId`) und beim Einlösen übernommen. Nach dem letzten Tag, dem Tag in Deutschland, gilt der
  Zugang wie gesperrt, ohne dass jemand etwas tut: die Identität wird abgelehnt (`endedInTenant`), die Auswahl nach
  der Anmeldung bietet den Mandanten nicht mehr an, und wer Fristen verantwortet, Aufgaben und Aufträge bekommt,
  erinnert wird oder in der Liste der Kollegen aktiv steht, ist sie nicht mehr (`stillWorks`, `beforeItsEnd`).
  `AccessRules.endingRoles` nennt die Rollen, die es nur mit
  letztem Tag gibt; die letzte Person, die einen Mandanten führt, bekommt keinen. „Zugänge“ mit Dialogen fragt nach
  dem letzten Tag und nennt ihn im Zustand („Aktiv bis 30.11.2026“). Die Handwerkersoftware zieht die Spalten mit
  `0075_membership_last_day` nach. Warum: die Haustechnik gibt einem Prüfer von außen einen befristeten Zugang, und
  das Ende einer Zugehörigkeit (#356) braucht dieselbe Naht.
- Qualifikationen der Mitarbeiter als Baustein (ADR 0012, für opengewerk-haustechnik#337): Regeln in
  `platform-domain` (`model/qualification.ts`: Stufen einer Person, Prüfungen, Stand an einem Tag und ob jemand
  die geforderte Art hält) und die Tabellenfabrik `qualificationSchema()` in `platform-server` mit den eigenen
  Arten eines Mandanten und den Qualifikationen je Person, gültig bis, mit Nachweis. Warum: die Haustechnik weist
  beim Zuteilen auf eine fehlende oder abgelaufene Qualifikation hin, und die Handwerkersoftware plant dieselben
  Angaben für ihre Mitarbeiterakte; ein Modell statt zwei.
- Ein Anlass für Push kann ein Recht nennen (für opengewerk-haustechnik#398): `right` an den Wörtern eines
  Anlasses, und „Konto“ bietet ihn nur an, wer das Recht hält. Bisher stand jeder Anlass bei jeder Person,
  auch einer, die er nie betreffen kann, etwa „Eingegangene Störungen“ bei jemandem, der keine annehmen
  darf; ein solcher Schalter ließ sich umlegen und blieb stumm. Ohne Recht steht ein Anlass wie bisher für alle da.
- Eine Seite der Anwendung vor der Anmeldung (für opengewerk-haustechnik#332): `signedOutPage` der
  Anwendung bekommt die Adresse, unter der die Seite geöffnet wurde, und was es zurückgibt, steht für
  jemanden ohne Anmeldung an der Stelle der Anmeldung. Gefragt wird erst, wenn feststeht, dass niemand
  angemeldet ist und die Instanz eingerichtet ist; wer angemeldet ist, bekommt wie bisher die Bildschirme
  hinter dem Tor. Die Haustechnik braucht das für die Störmeldung ohne Konto über das Etikett, dessen
  Adresse angemeldet die Akte öffnet.
- Zwei Schalter am Rahmen vor Ort (für opengewerk-haustechnik#392): `SiteFrame` lässt mit
  `conflicts={false}` den Reiter „Konflikte“ weg und mit `office={false}` den Vorschlag, das Büro zu
  nehmen, samt dem Weg dorthin im Menü. Beide stehen ohne Angabe da wie bisher. Eine Anwendung
  braucht das für Personen, auf deren Gerät nichts in Konflikt geraten kann und für die es kein
  Büro gibt: der Reiter bliebe immer leer, und das Büro schickte sie gleich wieder zurück.
- Die Umbuchung im Lager (für opengewerk-haustechnik#391, Nachtrag in ADR 0011): zwei neue Arten
  einer Buchung, `transfer_out` und `transfer_in`, mit dem anderen Lager in `counterpart_store_id`,
  und der Bestand rechnet sie mit. Damit zieht ein Artikel, der im falschen Lager angelegt wurde, mit
  seinem Bestand um, ohne dass eine Zählung vorgibt, es sei gezählt worden.
- Ein Leserecht je Elternteil für die Ansprechpartner (für opengewerk-haustechnik#328):
  `ContactRoutes.parentReadRight` nennt zu einer Art Datensatz das Recht, das eine Person braucht,
  um dessen Ansprechpartner zu sehen, und `GET /contacts` lässt alle anderen aus. Bisher gab es das
  nur fürs Schreiben (`parentRight`); eine Anwendung, deren Ansprechpartner auch an etwas ohne Ort
  hängen, braucht es fürs Lesen genauso.
- Lager, Artikel und Lieferanten als Baustein des Fundaments (ADR 0011, für
  opengewerk-haustechnik#325): Regeln, Einheiten und der Bestand aus seinen Buchungen in
  `platform-domain`, die Tabellenfabrik `stockSchema` in `platform-server`. Die Haustechnik braucht
  ein Lager vor der Abschaltung der Vorgängeranwendung beim Pilotbetrieb, und es soll in der
  Organisation nur ein Modell davon geben; die Handwerkersoftware bindet es mit #298. Die Prüfung
  einer EAN zieht dafür aus der Handwerkersoftware ins Fundament.
- Der Scan vor Ort liest auch den kurzen Strichcode EAN-8 über den Leser des Browsers, für die
  Entnahme von Material per Scan in opengewerk-haustechnik#326. Kleine Artikel tragen oft nur ihn,
  und das Lager nimmt eine EAN mit 8 Ziffern an; ZXing las ihn schon, der Leser des Browsers wurde
  nicht danach gefragt.
- Der Import schlägt eine Spalte auch vor, wenn ihr Kopf ä, ö, ü und ß ausschreibt
  (STRASSE, GEBAEUDE), und umgekehrt, für opengewerk-haustechnik#177. Listen aus Programmen
  ohne Umlaute oder aus der Schweiz bekamen sonst für diese Spalten keinen Vorschlag. Das gilt nur
  für die Köpfe der Spalten (`tableHeadKey`); die Werte, an denen ein Import wiedererkennt, bleiben
  genau, damit nicht zwei ähnliche Namen zusammenfallen.
- "Angemeldete Geräte" unter "Konto" nennt an jedem Gerät die Netzadresse, von der es sich
  angemeldet hat, soweit der Webserver davor sie durchreicht (#563). Die Zeile der Sitzung hielt die
  Adresse schon, nur las sie niemand; wer jetzt eine Adresse sieht, die er nicht kennt, erkennt eine
  Anmeldung, die nicht seine ist, und meldet das Gerät ab. Die Geräte einer Person, die die Leitung
  unter "Zugänge" sieht, nennen sie nicht. Die Feature-Gliederung sagt es in v2.36.
- Je Fristart lässt sich einstellen, wie eine Frist erinnert: per E-Mail und Push, nur per E-Mail
  oder mit keiner Nachricht (`opengewerk-haustechnik#269`). Bisher erinnerte jede Frist auf beiden
  Wegen. Ohne Nachricht steht sie weiter in der Liste und legt ihre Aufgabe oder ihren Auftrag an;
  nur per Push gibt es nicht, weil Push nur die erreicht, die es für sich eingeschaltet haben. Die
  Handwerkersoftware bekommt die Spalte mit Migration 0074, und ihre E-Mails und Push-Nachrichten
  fragen die Einstellung vor dem Schreiben und vor dem Senden.
- Auch ein errechneter Grenzwert kann einer sein, unter dem ein Messwert bleiben muss (`under` an
  `WorkedOutValue`, `opengewerk-haustechnik#299`): die Formular-Engine nimmt dann den Grenzwert
  selbst als außerhalb und schreibt "unter". Die Haustechnik braucht das für einen eigenen Wert mit
  Quelle in einer Vorlage, etwa den Maßnahmenwert für Legionellen; bisher konnte nur eine Regel
  eines Pakets so messen.
- Ein Grenzwert aus einer Regel, unter dem ein Messwert bleiben muss (`below` an `RuleLimit`,
  `opengewerk-haustechnik#93`): schon das Erreichen ist außerhalb, die Formular-Engine schreibt
  "unter 100 je 100 ml" und `limitMark` zeigt `<`, ebenso der kurze Grenzwert im Protokoll vor Ort
  und die Liste der Grenzwerte im gedruckten Protokoll, die ihre Worte jetzt aus der Engine nimmt.
  Die Trinkwasserverordnung verlangt Maßnahmen,
  sobald ein Befund den technischen Maßnahmenwert für Legionellen erreicht; mit "höchstens" wäre
  genau dieser Befund als innerhalb durchgegangen.
- Eine Einladung sagt, wofür der Zugang ist (`#623`): `GET /invitation/:token` nennt die Rollen
  mit den Namen, die der Mandant ihnen gibt, und einen Satz der Anwendung über das, was sie zur
  Einladung hält (`offered` an `MembershipAdditions`, gelesen im Mandanten des Tokens, nur
  lesend und ohne Anmeldung); der Satz `newAccount` bekommt beides herein. Nur solange der Link
  gilt, ein verbrauchter nennt beides nicht mehr. Die Tafel der Haustechnik zeigt Rolle und
  Bereich, damit die eingeladene Person vor dem Passwort sieht, wofür das Konto ist.
- Eigene Angaben unter "Konto" (`opengewerk-haustechnik#128`): Name und E-Mail-Adresse des
  eigenen Kontos ändert jede Person selbst, nach der Bestätigung mit Passwort und Code aus der
  App (`PATCH /auth/account`). Die Änderung steht im Änderungsprotokoll jedes Mandanten, für den
  das Konto arbeitet, mit dem Weg "Eigene Angaben geändert", und ein offener Link zu einem neuen
  Passwort endet mit der neuen Adresse. Ein Konto, das für mehrere Mandanten arbeitet oder die
  Instanz verwaltet, ließ sich bisher gar nicht berichtigen, denn das tut nur die Person selbst.
  Die Bestätigung zieht dafür aus dem Anlegen eines Passkeys in `Reconfirmation` um.
- Rechtstexte der Instanz (`opengewerk-haustechnik#129`): Impressum und Datenschutzhinweise
  pflegt, wer die Instanz betreibt, in deren Bereich, und jeder liest sie ohne Anmeldung unter
  `/rechtliches`. Der Fuß der Anmeldung verlinkt nur einen Text, der hinterlegt ist, und zeigt
  jetzt auch auf dem Telefon Lizenz und Version. Bisher stand ein Impressum nirgends, und im
  Quelltext hätte es für jede Instanz falsch gestanden. Die Handwerkersoftware bekommt die
  Spalten mit der Migration `0073_instance_legal_texts`; ihren Bildschirm bindet sie erst mit
  einer Tafel. Eine Vorschau, die ohne die Anmeldung des Fundaments startet, gibt die Texte mit
  `legalTexts` an `authenticationParts` trotzdem aus, damit ihre Seite dort zu sehen ist.
- Das Büro bekommt eine Hilfe neben dem Bildschirm (`opengewerk-haustechnik#131`): gibt eine
  Anwendung dem Rahmen ihre Texte herein (`help` an `OfficeFrame`), steht in der Kopfleiste
  ab 1024 Pixeln das Fragezeichen "Hilfe zu dieser Seite" zwischen Suche und Person und
  darunter derselbe Eintrag am Fuß der Navigation hinter "Menü". Die Schublade zeigt den Text
  der Seite, die gerade steht, und folgt der Adresse; ab 1024 Pixeln liegt sie neben dem
  Bildschirm, der dabei bedienbar bleibt, darunter über ihm. Die Texte kommen als Markdown
  von der Anwendung und werden erst geholt, wenn jemand sie lesen will. Dazu `Markdown`, ein
  kleiner Leser für einen festen Teil von Markdown (Überschriften, Absätze, Listen, fett,
  Code, Verweise): aus einem Text wird nie HTML, ein Verweis führt nur in die Anwendung oder
  über https hinaus, und `markdownProblems` nennt dem Test einer Anwendung, was ein Text
  darüber hinaus benutzt. Mit `level` sagt eine Anwendung, auf welcher Ebene die Überschriften
  eines Textes stehen: ist der Text der Bildschirm und nennt dessen Kopf den Titel, folgen die
  Abschnitte als zweite Ebene, damit keine Ebene übersprungen wird. Eine Anwendung ohne Hilfe
  zeigt weder Knopf noch Eintrag, weil die Texte zu den Bildschirmen einer Anwendung gehören
  und das Fundament keine hat.
- Das Änderungsprotokoll benennt auch eine Liste von Verweisen (`opengewerk-haustechnik#171`):
  ein Feld, das mehrere Kennungen anderer Datensätze hält, nennt eine Anwendung in ihrem
  Vokabular unter `referenceLists`, mit der Tabelle, in die es zeigt. Bildschirm und Tabelle
  schreiben dann die Namen der Datensätze statt ihrer Kennungen und eine leere Liste als "leer",
  der Server liefert die Namen mit der Seite, und `auditVocabularyGaps` nennt eine solche Angabe,
  zu der es Tabelle oder Spalte nicht gibt. Vorher ging das nur für ein Feld mit genau einer
  Kennung, und eine Liste stand als Reihe von Kennungen im Protokoll.
- Fristen, Zugänge und das Änderungsprotokoll als Tabelle (`opengewerk-haustechnik#236`): `GET /deadlines/table`, `GET /staff/table` und `GET /audit/table` schreiben, was die Liste unter ihrem Filter zeigt, ganz und nicht als Seite, als Excel oder CSV, und die drei Bildschirme bekommen den Knopf "Als Tabelle" (die Fristen über die Eigenschaft `table`). Was die Anwendung daneben zeigt, gibt sie über `listAsTable`, `inTable` und `words` an `auditLogParts` herein. Eine Person nennt eine Tabelle nur für wen die Zugänge sieht (`tableNamesPeople`), und nur wer sie sieht, grenzt die Fristen als Tabelle auf eine Person ein: so hat es die Projektleitung am 11.10.2026 für die Haustechnik entschieden. Das Änderungsprotokoll nennt in jeder Zeile Personen, auch dort, wo ein Datensatz nach einer Person heißt, und geht deshalb als Tabelle nur an wen die Zugänge sieht; wer es nur liest, bekommt die Absage in einem Satz und keinen Knopf. Eine Liste mit mehr als 50.000 Zeilen lehnt `tableAnswer` mit einem Satz ab und kürzt sie nie (`refuseOverlongTable`), damit eine Tabelle den Speicher des Servers nicht beliebig füllt. Die Wörter dieser Listen und der Name eines Geräts stehen dafür in `platform-domain`, damit Bildschirm und Tabelle dasselbe sagen.
- Die Bausteine der Aufgaben, wie die Tafeln der Haustechnik sie zeichnen
  (`opengewerk-haustechnik#124`): im Formular einer Karte steht der Text allein in seiner Zeile,
  Tag und Person teilen sich die nächste (ab 1024 Pixeln der Tag in 112 Pixeln); `note` setzt
  einen Satz unter die Knöpfe, vor Ort etwa, dass eine Aufgabe auf dem Gerät gesichert ist. Eine
  abgehakte Aufgabe, die noch nicht beim Server ist, sagt "noch nicht übertragen" in der Farbe
  dessen, was wartet. Vorher standen Text und Tag in einer Spalte von 320 Pixeln nebeneinander,
  und der Hinweis fiel im Rest der Zeile nicht auf.
- Die Aufgaben als Baustein (`opengewerk-haustechnik#124`): `platform-domain` hat `taskEntity`,
  `taskStatuses`, `TaskBase` und die Regeln, die Formular und Abgleich gleich fragen
  (`taskTitleProblem`, `isTaskOverdue`, `compareTasksForWork`, `mayNameForTask`, `mayChangeTask`):
  eine Aufgabe nennt sich selbst jede Person, eine andere nur, wer Aufgaben verteilt, und ändern
  darf sie, für wen sie ist, und wer verteilt. Der neue Einstieg `@opengewerk/platform-web/tasks`
  bringt die Zeile einer Aufgabe, die Liste in der Reihenfolge, in der jemand sie abarbeitet, und das
  Formular für eine neue, im Büro und vor Ort. Woran eine Aufgabe hängt, wen sie erreichen darf und
  wie die Anwendung die Person anredet, gibt die Anwendung herein (ADR 0010), damit die Haustechnik
  ihre Aufgaben an Ort, Anlage und Vorgang hängt, ohne den Bildschirm ein zweites Mal zu bauen. Die
  Handwerkersoftware nimmt die beiden Zustände einer Aufgabe von dort, ihre Tabelle bleibt, wie sie
  ist; ob sie auf den Baustein umzieht, steht in #597.
- Die Suche über die Datensätze einer Anwendung (`opengewerk-haustechnik#125`): `OfficeFrame` nimmt
  eine Quelle (`search`) und zeigt ab 1024 Pixeln ein Feld in der Kopfleiste, darunter eine Lupe,
  die die Suche über dem Bildschirm öffnet; Strg K (Cmd K) springt von jedem Bildschirm hinein.
  `SiteSearch` legt dasselbe vor Ort über das, was ein Bildschirm zeigt, und setzt die Treffer an
  dessen Stelle, solange Wörter dastehen. Die Treffer stehen in Gruppen in der Reihenfolge der Arten,
  das Gesuchte markiert, der erste gewählt; Pfeiltasten wählen, Eingabe öffnet. Was gesucht wird, wo
  und wie die Arten heißen, gibt die Anwendung herein (ADR 0010): eine Quelle mit Arten, Wörtern und
  einer Funktion, die findet. Gefragt wird sie auch ohne Netz, damit sie dann im Bestand des Geräts
  sucht, und erst ab der kürzesten Länge, die sie nennt. Eine Art mit mehr Treffern sagt es ohne
  Zahl. Ein Treffer, dessen Adresse vom Server wegführt, wird nicht gezeigt (`isOwnAddress`),
  damit kein Link und kein `location.assign` ihr folgt, gleich welche Anwendung sie liefert: die
  Adresse beginnt mit `/`, hat kein Leer- und kein Steuerzeichen (ein Browser streicht Tabulator
  und Zeilenumbruch, und aus `/<Tab>/host` würde `//host`) und bleibt, wie ein Browser sie liest,
  auf dem eigenen Server. Ohne Quelle hat die Kopfleiste keine Suche, die Handwerkersoftware
  bleibt, wie sie ist. Mit Quelle steht unter 640 Pixeln die Marke ohne den Namen daneben, damit Lupe und Person auf ein
  Telefon passen; der Name bleibt der Name des Links.
- Eine Liste des Büros geht als Tabelle hinaus (`opengewerk-haustechnik#138`): `tableAnswer` im
  Server schreibt, was die Route einer Liste unter den Rechten und in den Bereichen der fragenden
  Person liest, als Arbeitsmappe (.xlsx) oder als Text mit Semikolon (.csv), und `useTableExport`
  im Büro gibt der Liste den Knopf "Als Tabelle" mit beiden Formaten, ab der Breite eines Tablets.
  Geschrieben wird ohne Paket, wie der Import liest: die Arbeitsmappe ist ein ZIP mit wenigen
  Teilen XML (`zipped` neben `unzip`), die CSV ist UTF-8 mit der Marke am Anfang, damit Excel in
  Deutschland Umlaute, Zahlen mit Komma und Tage ohne Nacharbeit liest. Ein Wert, der mit `=`,
  `+`, `-`, `@`, einem Tabulator oder einem Wagenrücklauf beginnt, wird nie als Formel
  ausgeführt: in der Arbeitsmappe ist jeder Text eine Textzelle mit dem Zeichen, dass sie Text
  bleibt, in der CSV steht ein Apostroph davor. Was der Leser des Imports als Tag, Zahl und Text
  liest, schreibt der Schreiber so, damit eine ausgegebene Liste sich wieder einlesen lässt.
  `requestFile` holt eine solche Datei mit der Sitzung und dem Mandanten, in dem die Seite arbeitet.
- Die Regeln kennen einen Tag im Jahr und den Abstand zu Ostersonntag (`opengewerk-haustechnik#200`):
  die Einheiten `month_day` (der Monat mal hundert und der Tag, 1003 ist der 3. Oktober) und
  `days_from_easter` (-2 ist Karfreitag), dazu `easterSunday(year)` im Kalender und `ruleDayIn`,
  das aus einer solchen Regel den Tag eines Jahres macht. Ein Tag, den nicht jedes Jahr hat, wird
  beim Bau des Regelsatzes abgelehnt. Damit sind gesetzliche Feiertage eines Landes Regeln wie alle
  anderen, mit Fundstelle und Gültigkeit. Ostern ist gegen die Gaußsche Osterformel als zweite
  Rechnung über die Jahre 1583 bis 9999 geprüft. Migration 0071 nimmt die beiden Werte in den Typ
  `rule_unit` der Einstellungen auf, wie 0066; die Handwerkersoftware speichert keinen davon
- Die Prüfung der Breiten prüft auf Wunsch einer Anwendung jede Art von Seite auch auf
  Barrierefreiheit (`accessibility` an `checkWidths`, `opengewerk-haustechnik#132`): mit axe-core
  nach WCAG 2.1 in den Stufen A und AA, wie die EN 301 549 sie öffentlichen Stellen abverlangt,
  und den bewährten Regeln von axe, hell und dunkel, bei der Breite eines Telefons und eines
  Desktops. Beschriftungen, Rollen, die Reihenfolge der Überschriften und der Kontrast gehören
  dazu; die experimentellen Regeln nicht. Ein Verstoß nennt die Regel und die Elemente und macht
  die Prüfung rot. Das Skript kommt über das Protokoll des Browsers in die Seite, die Richtlinie
  der Anwendung bleibt an. Ohne die Option bleibt die Prüfung, wie sie war; die
  Handwerkersoftware schaltet sie noch nicht ein

- Bausteine für die Feldarten eines Formulars unter dem neuen Einstieg `@opengewerk/platform-web/forms`
  (`opengewerk-haustechnik#107`): der Prüfpunkt mit seinen vier Antworten, groß für einen Punkt auf
  eigener Seite und kurz in einer Reihe, der Messwert mit Grenzwert, Urteil und Fundstelle, die Zahl
  und der Zählerstand mit der Einheit im Feld und einer Rückfrage bei einem Wert, der unmöglich
  aussieht, die Bemerkung oder der Grund unter einer Antwort, das Foto eines Punkts, die Antwort in
  einer Liste von Punkten mit dem Fortschritt und der Schlüssel eines neuen Blocks. Die Engine der
  Formulare liegt seit dem 04.10.2026 im Fundament, gezeichnet hat sie bisher nur die
  Handwerkersoftware in ihrem eigenen Prüfprotokoll; Prüfpunkt und Zählerstand zeigte keine
  Anwendung. Die Bausteine halten weder Formular noch Datensatz, wie eine Antwort gespeichert wird,
  sagt die Anwendung.
- Der Nummernkreis des Fundaments gibt mehrere Nummern in einem Schritt aus (`assignNumbers`,
  `opengewerk-haustechnik#100`). Wer eine ganze Liste übernimmt, zog bisher je Datensatz eine
  Nummer, und jede Ziehung ist eine Änderung am Zähler, die im Änderungsprotokoll steht: ein
  Import von tausend Anlagen schrieb tausend Einträge über den Zähler neben den einen über den
  Import. Jetzt rückt der Zähler in einer Anweisung um die Zahl weiter, seine Zeile wird einmal
  gesperrt, und im Protokoll steht eine Änderung. Die Nummern sind dieselben, stehen in ihrer
  Reihenfolge und gehen wie eine einzelne mit der Transaktion zurück, die sie gezogen hat.
  `assignNumber` bleibt, wie es ist.
- "Zugänge" gibt es im Fundament ein zweites Mal: mit einer Rolle je Zugang, die in einem Dialog
  vergeben wird (`opengewerk-haustechnik#84`). Die Haustechnik führt neben einer Zugehörigkeit
  die Bereiche einer Person, und Rolle und Bereiche sind eine Entscheidung mit einem "Speichern";
  die Zeile mit den Kästchen hat dafür keinen Platz. Der neue Bildschirm (`StaffDialogsScreen`)
  zeigt je Zugang seine Rolle und eine Spalte der Anwendung, legt einen Zugang in einem Dialog
  an und bearbeitet ihn in einem zweiten, in dem auch Name und E-Mail berichtigt werden und die
  Geräte der Person stehen. Die Handwerkersoftware behält ihren Bildschirm, wie er ist. Dazu
  kommen zwei Bausteine für beide Einstiege: `Dialog`, ein kurzes Formular über der Seite, und
  `Choice`, eine von wenigen als Karten oder in einer Zeile.
- Wer die Zugänge verwaltet, berichtigt Name und E-Mail eines Kontos
  (`opengewerk-haustechnik#84`). Ein Name, der bei der Einladung falsch geschrieben wurde, und
  eine Adresse, die sich geändert hat, ließen sich bisher von niemandem ändern. Das Fundament
  bekommt dafür die Route `PATCH /staff/:userId/account`, hinter demselben Recht wie die Rollen.
  Ein Konto gehört der Instanz und nicht einem Betrieb, deshalb hat die Route eine Schranke:
  arbeitet das Konto auch in einem anderen Betrieb der Instanz oder betreibt es die Instanz,
  lehnt sie ab, und Name und E-Mail bleiben Sache der Person. An die Adresse geht der Link für
  ein neues Passwort, und wer sie ändern darf, käme sonst an ein Konto, das nicht allein seinem
  Betrieb gehört. Was von was in was berichtigt wurde, steht im Änderungsprotokoll des Betriebs,
  über die neue Tabelle `account_corrections` (Migration 0070): eine Zeile je Berichtigung, die
  die Anwendung nur lesen und einfügen darf. Lässt sich die Zeile nicht schreiben, wird die
  Änderung am Konto zurückgenommen. Ein Link für ein neues Passwort, der noch offen ist, endet
  mit der alten Adresse. Die Oberfläche dieser Anwendung zeigt davon noch nichts.
- Eine Anwendung schreibt mit, wenn jemand eingeladen wird, beitritt oder andere Rollen bekommt
  (`opengewerk-haustechnik#84`). Das Fundament kennt eine Zugehörigkeit nur mit ihren Rollen. Die
  Haustechnik führt daneben, in welchen Bereichen jemand arbeitet, und das soll schon mit der
  Einladung feststehen und mit einem Rollenwechsel in einem Zug gespeichert werden, statt in
  einem zweiten Schritt, der scheitern kann. Die Regeln einer Anwendung nehmen dafür `additions`
  (`MembershipAdditions`): das Fundament ruft sie in der Transaktion, die die Einladung oder die
  Zugehörigkeit schreibt, nach seiner eigenen Zeile, mit dem, was der Rumpf unter `additions`
  nannte, und lehnt die Anwendung ab, wird nichts geschrieben. Beim Einlösen eines Einmal-Links
  läuft der Aufruf im Mandanten und als die Person, die beitritt. `invite` und `setRoles` der
  Oberfläche reichen dasselbe durch. Für diese Anwendung ändert sich nichts, sie führt nichts
  neben einer Zugehörigkeit.
- Ein Formular lässt sich zeichnen, wie eine Tafel es zeichnet, und die schmale Spalte einer Seite
  steht auf Wunsch links (`opengewerk-haustechnik#85`). Die Tafel "Neue Liegenschaft" der
  Haustechnik hat eine Notiz über mehrere Zeilen, eine Postleitzahl, die schmaler ist als der Ort
  daneben, und ein Sternchen an jedem Pflichtfeld; die Tafel "Liegenschaft" zeichnet Anschrift und
  Ansprechpartner links und die Gebäude rechts. Das Formular über einem Datensatz (`RecordForm`)
  kannte nur einzeilige Felder in gleich breiten Zellen. Ein Feld der Art `textarea` ist jetzt ein
  Kasten für mehr als eine Zeile, über die ganze Breite, wenn es nichts anderes sagt; `place`
  nennt, wie viele Spalten des Rasters ein Feld nimmt, `placeholder` ein Beispiel im leeren Feld,
  und mit `starred` steht neben dem Namen jedes Pflichtfelds ein Sternchen. Das Sternchen steht
  neben dem Namen und nicht darin, damit der Name bleibt, wie ein Bildschirmleser ihn vorliest,
  und es steht nur, wo ein Bildschirm es verlangt: die Anmeldung fragt nur Pflichtfelder und
  markiert keines. `RecordColumns` nimmt `sideFirst` und setzt die schmale Spalte dann an den
  Anfang, auf dem Bildschirm und in der Seite. Was eine Liste vor ihrem ersten Eintrag sagt, steht
  als `EmptyState` auch für sich: die Liste der Liegenschaften zeigt die Gebäude unter jeder
  Liegenschaft und ist deshalb keine Tabelle aus flachen Zeilen, soll leer aber dasselbe sagen wie
  jede andere. Für diese Anwendung ändert sich nichts, ihre Formulare, Seiten und Listen stehen
  wie bisher.
- Eine Anwendung zeichnet die Karte eines Konflikts selbst, wo weder eine der beiden Fassungen noch
  ein einzelner weiterer Knopf sagt, was zu entscheiden ist (`opengewerk-haustechnik#99`). Die
  Haustechnik braucht das für eine mögliche Dublette aus der Bestandsaufnahme: die Karte zeigt die
  Anlage, die es schon gibt, und fragt "Ist dieselbe Anlage" oder "Trotzdem anlegen", und das Foto
  und das Etikett derselben Aufnahme werden mit ihr entschieden statt als drei weitere Karten.
  Dafür nimmt `records` im Wert der Anwendung `ownDecision`: die Antwort ist die Karte, nichts für
  einen Konflikt, der mit einem anderen entschieden wird, oder die Karte des Fundaments wie bisher.
  Den Rahmen dazu gibt `DecisionFrame` aus `@opengewerk/platform-web/sync`, im Büro und vor Ort
  derselbe wie um die Karten des Fundaments. Die Handwerkersoftware nutzt es nicht.

- Das Fundament liest Tabellen, wie jemand sie in einer Tabellenkalkulation führt, und gibt einer
  Anwendung, was sie braucht, um eine solche Liste zu übernehmen (`opengewerk-haustechnik#100`). Die
  Haustechnik importiert damit Liegenschaften, Gebäude, Geschosse, Räume und Anlagen; die
  Handwerkersoftware nutzt es noch nicht und kann es für Kunden oder Artikel auf demselben Weg tun.
  - `platform-domain` beschreibt die Tabelle (`TableFile`, `TableSheet`), ihre Grenzen
    (`tableLimits`: 10 MB je Datei, 10.000 Zeilen, 100 Spalten), die Zuordnung der Spalten zu den
    Feldern einer Anwendung mit einem Vorschlag nach den Namen der Spalten (`suggestedMapping`,
    `columnMappingProblem`), die Zeilen als Datensätze mit ihrer Zeile in der Datei
    (`tableRecords`) und liest CSV mit Semikolon, Komma oder Tabulator (`csvRows`).
  - `platform-server` liest eine Datei in diese Tabelle (`tableFileOf`): eine Arbeitsmappe (.xlsx)
    mit ihren Blättern oder eine CSV-Datei in UTF-8, UTF-16 oder Windows-1252. Jede Zelle wird der
    Text, den jemand darin liest: ein Tag als 02.10.2026, eine Zahl mit Komma, ja und nein.
    **Dafür kommt kein Paket dazu.** Geprüft wurden vier: `exceljs` ist seit 2023 ohne Fassung und
    bringt neun Abhängigkeiten mit, die Fassung von `xlsx` auf npm hat zwei offene Meldungen der
    Stufe hoch, `hucre` ist ein halbes Jahr alt und liest sieben Formate, und `read-excel-file` ist
    gepflegt, entpackt aber ohne Grenze: eine Arbeitsmappe von 293 kB, die sich auf 300 MB
    entpackt, hielt den Prozess 63 Sekunden an und belegte 1 GB. Eine Arbeitsmappe ist ein
    ZIP-Archiv aus vier Arten von XML-Teilen, und der ZIP-Leser mit Grenze war für DATANORM schon
    da; er liegt jetzt im Fundament (`unzip`), entpackt nur die Teile, die gefragt sind, und hält
    eine Arbeitsmappe bei 60 MB an.
  - Eine Tabelle erreicht eine Route auf zwei Wegen, und für beide gibt es den Baustein
    (`uploadedTable`, `tableBodyOf` mit `AcceptsTableFile` und `AcceptsTable`). Als Datei geht sie
    als Bytes mit ihrem Namen im Kopf; gespeichert wird dabei nichts, weil eine Liste ansehen noch
    kein Übernehmen ist. Mit dem, was über sie entschieden wurde, geht sie als JSON unter einem
    eigenen Typ, `application/x.table+json`: ein solcher Inhalt ist Megabytes groß, der Leser vor
    den Routen nimmt weiter nur 100 kB JSON an, und gelesen wird er erst für den, den die Guards
    durchlassen (`bodyBytesOf`, bisher nur in der Dateiroute).
  - `@opengewerk/platform-web/office` bringt die Schrittanzeige (`Steps`), die Karte der Datei mit
    Blattwahl (`TableFilePanel`) und die Zuordnung der Spalten (`ColumnsPanel`), dazu die beiden
    Anfragen (`readTableFile`, `sendTable`). Was die Felder sind und was aus den Zeilen wird, sagt
    die Anwendung.
- Das Änderungsprotokoll nennt einen Datensatz mit dem, woran er hängt, wo eine Anwendung das sagt (`standsAt` im Vokabular, `opengewerk-haustechnik#258`): hinter seinem Namen steht der Name des Datensatzes, auf den das erste der genannten Felder zeigt, das einen Wert hat, etwa "Zange fehlt, Werkzeug". Datensätze, die sich in ihrer Tabelle einen Namen teilen, standen in der Liste gleich untereinander, und erst der geöffnete Eintrag zeigte, welcher gemeint ist. Der Titel auf der Seite des Protokolls trägt dafür `at`, und die Seite bringt den Namen dieses Datensatzes mit, auch wenn keine Änderung auf ihr auf ihn zeigt. Es gilt in der Liste, am Chip eines einzelnen Datensatzes, wo ein Feld auf den Datensatz zeigt, und im Protokoll als Tabelle. Hängt das, woran ein Datensatz hängt, selbst an etwas, steht das nicht mehr dahinter. Der Abgleich des Vokabulars mit der Datenbank meldet ein solches Feld, das die Tabelle nicht hat oder das auf nichts zeigt. Eine Anwendung, die nichts nennt, sieht keinen Unterschied.
- Das Änderungsprotokoll liest einen Wert als Datensatz, wo er hinter einer Vorsilbe auf einen zeigt (`prefixedReferences` im Vokabular, `opengewerk-haustechnik#259`): ein Feld, das sonst ein Wort einer Liste hält, nennt mit einer Vorsilbe und einer Kennung einen Datensatz, und im Protokoll stand dafür die Kennung. Die Seite bringt den Namen dieses Datensatzes mit, auch wenn sonst nichts auf ihr auf ihn zeigt, und Bildschirm und Tabelle schreiben ihn statt des Werts. Jeder andere Wert des Felds liest sich wie bisher. Für ein Feld, dessen Wert das Protokoll für sich behält, gilt es nicht. Der Abgleich des Vokabulars mit der Datenbank meldet eine solche Angabe, deren Spalte oder Tabelle es nicht gibt oder die keine Vorsilbe nennt.
- Das Änderungsprotokoll fragt die Anwendung, wie ein Wert zu schreiben ist, den seine Regeln nicht lesen können (`written` in den Wörtern des Protokolls, `opengewerk-haustechnik#263`): was ein Feld als strukturierte Angabe hält, stand als roher Text da. Die Anwendung bekommt Tabelle, Feld und Wert und dazu, wie Zahlen und Tage geschrieben werden, wo gelesen wird; Bildschirm und Tabelle fragen dieselben Wörter. Kein Text heißt, dass die Regeln des Protokolls gelten, ein leerer Text, dass es keinen Wert gibt, und ein langer wird gekürzt wie jeder andere. Für ein Feld, dessen Wert das Protokoll für sich behält, wird die Anwendung nicht gefragt.
- Mailserver der Instanz (`opengewerk-haustechnik#81`): im Bereich der Instanz steht unter „Einstellungen“ die Karte „Mailserver der Instanz“. Über ihn gehen die Mails an ein Konto, der Link zu einem neuen Passwort und der Hinweis auf einen neuen Passkey, und über den Mailserver keines Mandanten: ein Konto gehört der Instanz, und wer einen Mandanten leitet, könnte ein Konto zu sich holen, einen eigenen Mailserver eintragen und den Link dort lesen. Eintragen, prüfen und entfernen kann ihn nur, wer die Instanz betreibt und einen zweiten Faktor hat (`GET`, `PUT`, `DELETE /instance/mail-server`, `POST /instance/mail-server/check`). Das Passwort steht versiegelt an der Zeile der Einstellungen der Instanz, für diesen Zweck allein, und geht an keinen anderen Server und keinen anderen Benutzernamen als die, für die es eingegeben wurde. Das Protokoll der Instanz hält fest, wann ein Passwort gesetzt wurde, und nie das Passwort, auch nicht versiegelt: der Trigger `record_instance_change` lässt die Spalte aus. Eine Anwendung bindet die beiden Nähte der Authentifizierung mit `accountMails` und gibt ihre Texte und ihren Namen herein; ohne Mailserver der Instanz geht nichts hinaus. Jede Anwendung braucht dafür eine Migration: sieben Spalten an `instance_settings`, drei Bedingungen und der geänderte Trigger.
- Mailserver eines Mandanten und Push als Bausteine der Oberfläche (`opengewerk-haustechnik#126`): die Karte „Mailserver“ mit Signatur und Vorschau (`MailServerSection`), der eine Satz für alle ohne das Recht (`MailStatusSection`), die Karte „Benachrichtigungen“ unter „Konto“ (`PushPanel`), Push im Menü vor Ort (`SitePush`) und was ein Gerät dafür braucht (`usePush`, `usePushRefresh`, `leavePush`) liegen im Fundament. Bisher lagen sie in der Handwerkersoftware, und die Haustechnik braucht dieselben Bildschirme. Was nur eine Anwendung weiß, kommt als Wörter herein: was über den Mailserver hinausgeht, woher der Name des Absenders kommt, was eine Signatur enthalten darf und was eine Push-Nachricht sagt; Anlässe und Einstiege sind die Schlüssel, die der Server nennt. Die Handwerkersoftware bindet die Bausteine mit ihren Wörtern, an ihren Bildschirmen ändert sich nichts.
- Eine Push-Nachricht kann sagen, dass sie kommt, auch wenn ihre Person den Anlass abgeschaltet hat (`always` am Entwurf, `opengewerk-haustechnik#126`). Die Haustechnik braucht das für einen Auftrag der Dringlichkeit „sofort“. An ein abgemeldetes Gerät geht auch eine solche Nachricht nicht.
- Die Sicht des Mailservers eines Mandanten nennt nicht mehr, wann seine Zeile zuletzt geändert wurde (`updatedAt`, `opengewerk-haustechnik#126`). Die Haustechnik sagt zu, dass keine Antwort einen solchen Stempel herausgibt (`opengewerk-haustechnik#157`), und das Formular braucht ihn nicht: es erkennt einen anderen Mailserver an dem, was es zeigt, und an dem Zeitpunkt, zu dem das Passwort gesetzt wurde.

### Geändert

- Die Release-Seite nimmt den Abschnitt einer Fassung bis 120.000 Zeichen, bisher 110.000; GitHub nimmt 125.000, und
  Hinweis und Anleitung darunter brauchen weniger als 2.500. Warum: 0.6.0 hatte mit seiner Einleitung rund 111.000
  Zeichen, und die Seite hätte sonst nur auf den CHANGELOG verwiesen.
- Die README hält nur noch das Wichtigste: was OpenGewerk ist, den Stand, den Schnellstart, wo die Dokumentation
  steht, Hilfe und Lizenz. Betrieb, Entwicklung sowie Funktionsumfang und Stand stehen unverändert in
  `docs/betrieb.md`, `docs/entwicklung.md` und `docs/funktionsumfang.md`; Meldungen, Kommentare, die Seite der
  Sicherung im Büro und die Beschreibung auf Docker Hub verweisen dorthin. Warum: mit 1463 Zeilen stand die
  Installation erst nach 560 Zeilen über den Bau.
- Die Dienste in `docker/compose.yaml` laufen gehärtet (#688, gefunden in der Sicherheitsprüfung
  opengewerk-haustechnik#360). Jeder gibt alle Capabilities von root ab (`cap_drop: [ALL]`) und kann über ein
  setuid-Programm keine gewinnen (`no-new-privileges`); Anwendung, Migration, Renderer und Datenbank laufen mit
  einem Dateisystem, in das nichts schreibt, die Datenbank von Anfang an als `postgres`. Die Sicherung bleibt root
  mit beschreibbarem Dateisystem und behält `CHOWN`, `DAC_OVERRIDE` und `FOWNER`, der Zeitplan nur `DAC_OVERRIDE`,
  der Grund steht jeweils an ihr. Die Anwendung hat eine Speichergrenze von 10 GB (`OPENGEWERK_MEMORY_LIMIT`), ihr
  Heap endet bei drei Vierteln davon. `10-roles.sh` setzt die Passwörter mit `:'…'`, so dass auch eines mit
  Anführungszeichen oder Doppelpunkt gilt. Zwei neue Schritte der CI prüfen beides (`test-stack.sh hardening`,
  `test-roles.sh`). Warum: Ohne Grenze trifft ein voller Speicher womöglich die Datenbank, und ein Dienst, der
  übernommen wird, soll so wenig dürfen wie möglich.

- Eine neue Fassung kommt von selbst (für opengewerk-haustechnik#465, Nachtrag in ADR 0004): die Leiste „Eine neue
  Fassung liegt bereit.“ mit „Jetzt übernehmen“ (`UpdateBar`) ist aus Büro, Baustelle und dem Bereich der Instanz
  entfernt, mit `offerUpdate`, `subscribeToUpdates`, `updateWaiting` und `applyUpdate`. Eine Anwendung übergibt die
  Registrierung ihres Service Workers an `takeUpdates` aus `@opengewerk/platform-web/shell`, und die Seite übernimmt die
  wartende Fassung selbst: beim Öffnen, wenn sie schon wartete, wenn die Seite verborgen wird, und wenn die Adresse
  wechselt (`useUpdateOnNavigation` in den drei Rahmen). Nie, solange etwas sie hält (`holdUpdates`, `useHoldUpdates`):
  `RecordForm` mit Eingaben, die nicht gespeichert sind, eine Unterschrift auf dem `SignaturePad`, der Postausgang,
  während er gesendet wird, und was seit dem letzten Wechsel der Adresse getippt wurde; in der Handwerkersoftware dazu
  der Entwurf eines Protokolls. Ohne Netz bleibt die Seite bei ihrer Fassung. Eine Seite, die offen bleibt, fragt jede
  Stunde und bei jeder Rückkehr nach einer neuen Fassung. Für Tests steht `standInWorker` in
  `@opengewerk/platform-web/testing`. Die Handwerkersoftware registriert ihren Service Worker mit `onRegisteredSW` und
  einem leeren `onNeedReload`. Warum: eine neue Fassung soll ohne Zutun ankommen, auch auf einer Seite, die tagelang
  offen steht und sonst bei der alten bliebe, selbst wenn die mit dem Server nicht mehr abgleichen kann; das Neuladen
  ist nötig, weil eine Seite der alten Fassung ihre Bildschirme je Adresse nachlädt und der neue Worker nur die Stücke
  der neuen hält.

- Die Formulare mit Stromkreis sind ein Teil des Fundaments (Nachtrag in ADR 0014, für opengewerk-haustechnik#350). In
  `platform-domain` stehen, was ein Block von seinem Stromkreis hält (`CircuitFacts`, `BlockCircuit`, `isBlockCircuit`),
  die Liste einer Gruppe je Stromkreis (`circuitList`) und die Rechner der Grenzwerte für Schleifenimpedanz und
  Auslösestrom (`loopImpedance`, `residualTripCurrent`), für die Begriffe jeder Anwendung; in `platform-web` unter
  `/electrical` die Stromkreise eines Datensatzes in der Reihenfolge des Stromkreisverzeichnisses (`useBlockCircuitsOf`).
  Die Handwerkersoftware bindet beides, ihre Protokolle rechnen und ordnen wie bisher. Warum: die Haustechnik misst bei
  der Prüfung ihrer elektrischen Anlagen je Stromkreis gegen dieselben Grenzwerte, und eine zweite Fassung der Rechner
  liefe auseinander.

- Die Elektro-Struktur und die PV-Struktur sind ein Baustein des Fundaments (ADR 0014, für
  opengewerk-haustechnik#180). In `platform-domain` stehen Arten, Grenzen, Prüfungen und Texte von Verteiler, Feld,
  Stromkreis, Betriebsmittel, Wechselrichter, String und Modul samt den Wörtern des Änderungsprotokolls
  (`structureAuditTables`); in `platform-server` die Fabriken `electricalSchema` und `photovoltaicSchema`, die Prüfungen
  des Abgleichs (`structureProblem`, `sectionRefusal`) und das Stromkreisverzeichnis (`circuitChartJob`); in
  `platform-web` unter dem neuen Einstieg `/electrical` die Formulare und Teile der Bildschirme. Woran ein Verteiler und
  ein Wechselrichter hängen, gibt eine Anwendung als eigene Spalte hinein. Die Handwerkersoftware bindet den Baustein
  sofort, ihre Tabellen behalten ihre Namen und `drizzle-kit generate` findet keinen Unterschied, eine Instanz braucht
  also keine Migration. Was ein Formular über eine unbekannte Art sagt, nennt keinen Produktnamen mehr („Diese
  Schutzeinrichtung ist unbekannt.“). Warum: die Haustechnik braucht dieselbe Struktur unter ihrer
  Niederspannungsanlage (opengewerk-haustechnik#349), und zwei Fassungen liefen auseinander; Moritz hat den Umzug am
  08.10.2026 entschieden und das ADR am 19.10.2026 angenommen.

- Bei einer Liste, die nie null ist (`.array().notNull()`), nimmt der Abgleich die leere Liste als das, was ein Gerät
  sah, wenn es dort nichts gesehen hat (für opengewerk-haustechnik#451). Ein Gerät hält eine Zeile von vor der
  Spalte ohne sie und schickt beim ersten Ändern `from: null`; die Spalte kam aber mit der leeren Liste, und jede erste
  Änderung wäre ein Konflikt gewesen. Eine Liste, die null sein darf, behält null als Wert. Warum: Die Haustechnik
  bekommt eine solche Liste an ihren Antworten, und ein Rundgang, der beim Update läuft, soll weitere Fotos nehmen.

- `describe` der Fristen einer Anwendung bekommt, wer fragt (für opengewerk-haustechnik#337). Warum: eine Frist
  liest, wer Fristen ansehen darf, was sie über eine Person sagt, aber vielleicht nur, wer ein weiteres Recht hält;
  so nennt die Haustechnik den Namen an der Frist einer Qualifikation nur, wer Qualifikationen ansieht.
- Die Läufe auf einem Stapel halten ihn mit allen Profilen an (#566). Ein Profil auf der
  Kommandozeile tritt bei Docker Compose an die Stelle des Profils aus der `.env`, und "down" mit
  dem Profil der Sicherung ließ den Renderer weiterlaufen, im Schritt "Datenplatte verlieren" wie
  beim Aufräumen der CI. Der Schritt sagt jetzt, wenn ein Container bleibt.
- Wer genau einem Mandanten angehört, wird nach der Anmeldung nicht mehr gefragt, welchem
  (#624): `TenantScreen` öffnet ihn selbst, wie ein Klick auf seine Kachel, mit dem Gerät vom
  Eingang vor Ort, und zeigt die Kachel mit dem Grund nur, wenn das nicht ging. Das war ein
  überflüssiger Klick bei jeder Anmeldung, gerade direkt nach der Ersteinrichtung.
- Die Bildschirme vor der Anmeldung, der Bereich der Instanz, "Konto" und die Konflikte vor Ort
  folgen ihren Tafeln (`opengewerk-haustechnik#128`), die bis dahin niemand gegen die gebaute
  Oberfläche gehalten hatte. Eine Anwendung kann ihren Namen an der Anmeldung als Familie und
  Linie zeigen (`brand`, die Linie in Kupfer); eine Meldung allein in der Karte steht so groß wie
  "Einen Moment"; der Schlüssel für die Authenticator-App steht in Vierergruppen. Im Bereich der
  Instanz tragen die Tabellen der Mandanten und der Verwaltung eine Überschrift (ihr Satz
  `caption`), das eigene Konto heißt dort "Sie" wie in den Zugängen, der Knopf
  zum Benennen trägt den Satz der Anwendung, der Link für einen neuen Mandanten steht ohne
  sichtbare Beschriftung (`hideLabel` an `Field`), "Mandant anlegen" bleibt gesperrt, solange er
  zu sehen ist, und das Protokoll der Instanz zieht seine Karte nicht mehr bis zum Ende des
  Fensters. Zwei Sätze zum Mailserver nennen die Anwendung nicht mehr, und der Befehl
  `reset-password` steht als Code (`accountMailMissing` nimmt dafür ein `ReactNode`). "Konto"
  stellt seine Karten wie die Tafel: Eigene Angaben und Darstellung, Zweiter Faktor und Passwort,
  dann die Passkeys; unter dem Titel stehen die Rollen. Vor Ort steht über den Konflikten kein
  Streifen mehr, der zu ihnen führt.
- `completeInitialMigration` stellt in der ersten Migration einer Anwendung einen eindeutigen
  Index vor die Fremdschlüssel und sagt es im Kopf der Datei (#568). `drizzle-kit` schreibt jeden
  Schlüssel vor jeden Index, und eine Anwendung, deren erste Migration Dateispeicher und Ablage
  zugleich anlegt, scheiterte am Schlüssel einer Fassung auf `files`. Die Migrationen beider
  Anwendungen bleiben, wie sie sind.
- Der Dialog mit einem Formular (`Dialog`) steht auch unter 640 Pixeln in der Mitte des Fensters
  (`opengewerk-haustechnik#147`). Auf einem Telefon stand er am oberen Rand, damit eine Tastatur
  ihn nicht verdeckt; damit stand dieselbe Karte je nach Breite an zwei Stellen, und die Frage
  daneben seit dem Eintrag darunter in der Mitte. Das Feld, das den Fokus hat, holt der Browser
  selbst ins Bild. Ein Dialog, der höher ist als das Fenster, beginnt weiter an seinem oberen Rand
  und lässt sich schieben.
- Die Frage vor etwas, das sich nicht zurücknehmen lässt (`Confirm`), steht in der Mitte des
  Fensters, bei jeder Breite (`opengewerk-haustechnik#147`). Sie stand ein Fünftel der Höhe von
  oben, also nur in der Breite mittig, während der Dialog mit einem Formular seit
  `opengewerk-haustechnik#115` in der Mitte steht; auf einem hohen Bildschirm hing sie damit weit
  über dem, worauf sie sich bezieht. Eine Frage, die höher ist als das Fenster, beginnt an seinem
  oberen Rand und lässt sich schieben.
- Die Formulare der Ansprechpartner in der schmalen Karte (`opengewerk-haustechnik#147`): zeichnet
  eine Anwendung die Karte mit einer Zeile je Person (`dense`), fragen ihre Formulare nach einer
  Sache je Zeile, und "Entfernen" steht in einer eigenen Zeile über "Abbrechen" und "Speichern".
  `RecordForm` und `NewContactForm` nehmen dafür `narrow`. In einer Spalte von 340 Pixeln standen
  zwei Felder nebeneinander: von einer E-Mail-Adresse war nur der Anfang zu lesen, der Hinweis
  unter einem Feld brach in drei Zeilen um, und die drei Knöpfe waren ein paar Pixel breiter als
  die Karte, so dass "Speichern" allein in die nächste Zeile rutschte. Die Karte, wie sie zuerst
  gezeichnet war, bleibt, wie sie ist.
- Wann ein Datensatz zuletzt geändert wurde, von wem und von welchem Gerät, verlässt den Server
  nicht mehr (`opengewerk-haustechnik#157`). Der Abruf eines Geräts lässt `updatedAt`, `updatedBy`
  und `deviceId` weg (`travellingRows`), und der neue `StampInterceptor` nimmt sie aus jeder
  Antwort einer Route, an jedem Datensatz, wie tief er auch steht; `updatedBy` überall. Eine
  Anwendung meldet ihn für ihr ganzes Modul an, die Handwerkersoftware tut es. In der Zeile und im
  Änderungsprotokoll bleiben alle drei. Kein Gerät und kein Bildschirm las sie, aber sie lagen auf
  jedem Gerät, das den Datensatz lesen darf, und eine Arbeitnehmervertretung fragt genau danach.
  „Zuletzt geändert“ in den Listen des Büros ordnet deshalb nach der Nummer im Änderungsstrom
  statt nach dem Zeitpunkt; die Reihenfolge ist dieselbe. Ein Gerät, das einen Datensatz schon
  hält, verliert den Stempel daran mit dessen nächster Änderung.
- Ein Dialog des Büros steht auf breiten Bildschirmen senkrecht in der Mitte des Fensters statt
  oben unter dem Kopf (`opengewerk-haustechnik#115`). Die Tafeln beider Anwendungen zeichnen ihn über
  dem Bildschirm, zu dem er gehört, und das Fundament setzte jeden bei 8 % der Fensterhöhe an; einer,
  der höher ist als das Fenster, beginnt am oberen Rand und rollt. Auf dem Telefon bleibt er oben, wo
  die Tastatur ihn sichtbar lässt.
- Der Testbaukasten setzt eine Testdatenbank in einem Bruchteil der Zeit auf den frisch
  migrierten Stand zurück (#578). `resetToMigrated` legt sie als Kopie einer Vorlage neu an, in
  die die Migrationen je Lauf einmal liefen, statt das Schema zu löschen und alle Migrationen neu
  laufen zu lassen: 0,2 bis 0,3 statt 2 Sekunden je Mal. Die Vorlage heißt nach einem
  Fingerabdruck der Migrationen, eine geänderte Migration bekommt eine eigene. Die Tests des
  Fundaments (über `probeFoundation().empty()`) und 60 Testdateien dieser Anwendung nutzen sie;
  die Tests der Migrationen selbst bauen weiter. Viele Tests setzten die Datenbank vor jedem
  einzelnen Test neu auf, und die Servertests waren der längste Teil der CI
- Die Liste der Fristen blättert auf dem Server (`opengewerk-haustechnik#104`, `#75`). Ein
  Mandant der Haustechnik hat vom ersten Tag an ein paar tausend offene Fristen, und
  `GET /deadlines` gab alle Zeilen eines Stands auf einmal; der Bildschirm suchte und filterte
  dann im Browser. Jetzt nimmt die Route Stand, Art, Person, Suche, die Filter der Anwendung
  und die Seite (`offset`, `limit`, ohne Angabe 50, höchstens 200) und antwortet mit einer
  Seite, ihrer Zahl und ob weitere folgen; der Bildschirm lädt mit "Weitere laden" nach und
  sagt "50 von 248". Eingegrenzt auf eine Person nennt die Liste keine Zahl, weder über der
  Liste noch darunter: wie viele Fristen jemand hat und wie viele davon überfällig sind, ist
  eine Auswertung über eine Person. Eine Anwendung gibt mit `searchIn` an ihren Regeln, worin
  die Suche außerdem sieht, und mit `filters` eigene Filter, die der Bildschirm zwischen Art und
  Person zeigt. Die Auswahl der Personen kommt aus `usePeople` der Anwendung statt aus den
  geladenen Zeilen. Mit `late=true` fragt eine Anwendung nach den überfälligen Fristen, um sie
  zu zählen, und eine Spalte der Anwendung kann in der Tabelle mehr zeigen als ihren Text
  (`cell`). Die Handwerkersoftware findet den Kunden einer Frist jetzt auf dem Server.

- Der ZIP-Leser der DATANORM-Lieferungen liegt im Fundament (`packages/platform/server/src/files/zip.ts`),
  weil eine Arbeitsmappe ebenfalls ein Archiv ist (`opengewerk-haustechnik#100`). Er nennt die Dateien
  jetzt mit ihrem Ordner und entpackt auf Wunsch nur die gefragten; für DATANORM ändert sich nichts,
  `packages/server/src/datanorm/zip.ts` reicht die Dateien wie bisher unter ihrem bloßen Namen
  weiter, mit derselben Grenze von 400 MB und denselben Sätzen.
- Das Etikett mit QR-Code ist ein Baustein des Fundaments, und woran ein Etikett hängt, sagt die
  Anwendung (`opengewerk-haustechnik#98`). Die Haustechnik klebt Etiketten an Anlagen und an die
  Türen von Räumen, und Abschnitt 2.1 ihres Konzepts nennt die Etiketten dieser Anwendung unter
  dem, was sich fast unverändert nutzen lässt; hier hingen Code, Druck und Karte an der Anlage
  eines Kunden. Was ein Etikett ist, steht jetzt im Fundament: in `platform-domain` der Code mit
  seinem Alphabet, die Adresse im QR-Code, das nachsichtige Lesen eines Scans, die beiden Formate
  und die Prüfung eines Drucks (`labelCodeFrom`, `labelAddress`, `labelCodeFromScan`,
  `labelLayouts`, `labelPrintProblem`, dazu `labelPolicy` für den Abgleich), in `platform-server`
  das Ziehen eines Codes mit Wiederholung (`withLabelCode`), die Seite für Etikettendrucker und
  Bogen (`labelPrintJob`, `qrSvg`), die zwei Spalten jeder Tabelle von Etiketten (`labelColumns`,
  `labelCodeShaped`, `labelIsValid`) und der neue Baustein `sql/labels.sql` mit der Funktion, die
  ein gesperrtes Etikett gesperrt hält, und in `platform-web` die Karte des Büros (`LabelCard`).
  Ein Druck nimmt jetzt eine Liste von Etiketten, jedes mit eigenem Code und eigenen drei Zeilen,
  weil die Haustechnik einen Bogen mit vielen verschiedenen druckt. Diese Anwendung bindet die
  Teile an ihre Anlage, ihr Recht, ihre Routen und ihre Sätze. Für sie ändert sich nichts: die
  Tabelle bleibt, wie sie war, es gibt keine Migration, und Routen, Abgleich, Karte und PDF
  antworten wie vorher. Der Scanner vor Ort und die Seite nach dem Scan sind nicht mit umgezogen,
  sie folgen den Tafeln dieser Anwendung. Nachtrag in ADR 0010.
- Die Ablage mit ihren Fassungen ist ein Baustein des Fundaments, und woran eine Datei hängt, sagt
  die Anwendung (`opengewerk-haustechnik#97`). Die Haustechnik legt Dokumente an Liegenschaft,
  Gebäude, Raum, Anlage und Vorgang ab, und die Ablage dieser Anwendung kannte Kunde, Objekt,
  Anlage und Auftrag in jeder Schicht beim Namen. Was eine Datei und eine Fassung sind, steht jetzt
  im Fundament: die Regeln (`attachmentRules`), die beiden Tabellen als Fabrik
  (`attachmentsSchema`) mit dem Riegel, der eine Fassung hält, wie sie geschrieben wurde (neuer
  Baustein `sql/attachments.sql`), die Auslieferung nach der Kennung einer Fassung unter
  `/attachments` (`attachmentParts`), was der Abgleich von einer Datei und einer Fassung fragt
  (`attachmentRecordRules`, `attachmentVersionFiles`) und, unter dem neuen Einstieg
  `@opengewerk/platform-web/attachments`, was auf dem Gerät aus einer gewählten Datei wird: ein
  Foto verkleinert, eine Vorschau für die Liste, die Bytes vor dem Datensatz geschickt, auch ohne
  Netz. Diese Anwendung bindet sie an ihre vier Orte, ihr Recht und ihre zwei Sätze. Für sie
  ändert sich nichts: ihre Tabellen bleiben, wie sie waren, es gibt keine Migration, und Routen,
  Abgleich und Bildschirme antworten wie vorher. Die Karte des Büros und die Liste vor Ort sind
  nicht mit umgezogen, sie folgen den Tafeln dieser Anwendung. Nachtrag in ADR 0010.
- Die Oberfläche der Ansprechpartner steht im Fundament (`opengewerk-haustechnik#85`). Die Karte
  "Ansprechpartner" des Büros (`ContactsPanel`), die Liste zum Antippen vor Ort (`ContactList`) und
  das Formular für einen neuen (`NewContactForm`, neuer Einstieg
  `@opengewerk/platform-web/contacts`) nehmen von der Anwendung, woran ein Ansprechpartner hängt,
  wer anlegen und berichtigen darf, und ihre Wörter. Für die Haustechnik kann die Karte einen
  Ansprechpartner an seiner Route anlegen statt über den Postausgang (`make`) und zeichnet auf
  Wunsch eine Zeile je Person (`dense`). Für diese Anwendung ändert sich nichts: das HTML ihrer
  Karte und ihrer Liste ist in 26 gemessenen Zuständen vor und nach dem Umzug gleich. Nicht mit
  umgezogen ist, was die Liste vor Ort konnte und kein Bildschirm je anbot, das Berichtigen und
  Entfernen. Nachtrag in ADR 0010.
- Die Ansprechpartner sind ein Baustein des Fundaments, und woran einer hängt, sagt die Anwendung
  (`opengewerk-haustechnik#85`). Die Haustechnik führt Ansprechpartner an der Liegenschaft, und der
  Baustein dieser Anwendung kannte Kunde, Objekt und Lieferant in jeder Schicht beim Namen. Wer
  jemand ist und wie man ihn erreicht, steht jetzt im Fundament: die Regeln (`contactRules`), die
  Tabelle als Fabrik (`contactsSchema`), die Routen unter `/contacts` (`contactParts`) und was der
  Abgleich von einem Kontakt fragt (`contactRecordRules`, `contactWithoutParent`). Diese Anwendung
  bindet sie an ihre drei Eltern, ihre Rechte und ihre zwei Sätze; ihre Tabelle bleibt, wie sie
  war. Vier Antworten sind dabei anders geworden. Die Route kürzt Texte, speichert einen leer
  gelassenen als keinen, wie die Formulare es immer geschickt haben, und lehnt ab, was kein Text
  ist. Ein Kontakt ohne Nachnamen wird mit "Der Nachname fehlt." abgelehnt. Ein Kontakt, den es
  nicht mehr gibt, wird mit einem Satz gemeldet statt mit "Not Found". Und der Konflikt eines
  Kontakts ohne Elternteil nennt alle drei Felder, der Lieferant fehlte dort seit #296. Nachträge
  in ADR 0010 und ADR 0005.
- Die Anwendungsrolle entfernt keinen Ansprechpartner mehr endgültig (Migration 0069,
  `opengewerk-haustechnik#85`). Ein Kontakt wird als gelöscht markiert, damit ein Gerät, das
  gerade kein Netz hatte, davon erfährt; das Recht zum Löschen stammte aus der ersten Vergabe über
  alle Tabellen und wurde nie benutzt. Die Beschreibung der Tabelle im Fundament sagt "markiert,
  nie entfernt", und die Migration macht das hier wahr, wie 0064 bei den Nummernkreisen. Keine
  Zeile wird angefasst.
- Die Navigation des Büros nimmt einen Eintrag vor den Gruppen und Einträge der Anwendung am Fuß,
  und vor Ort gibt es den Pfad (`opengewerk-haustechnik#83`). Die Tafeln der Haustechnik zeichnen
  über den Gruppen eine Übersicht ohne Titel und am Fuß einen Katalog vor "Abgleich" und
  "Einstellungen". Beides ließ der Rahmen nicht zu: eine Gruppe brauchte einen Titel, und der Fuß
  gehörte dem Fundament allein. Eine Gruppe ohne Titel steht jetzt als ihre Einträge allein, ohne
  leere Zeile darüber, und `OfficeFrame` nimmt unter `foot` Einträge der Anwendung, die so leise
  stehen wie die beiden des Fundaments. `SiteCrumbs` unter `/site` zeichnet den Pfad über einer
  Seite vor Ort aus denselben Schritten wie `Crumbs` im Büro, in der Schrift vor Ort und mit
  Umbruch am Telefon; der Typ `Crumb` steht dafür bei den gemeinsamen Bausteinen. Für diese
  Anwendung ändert sich nichts, sie nutzt keines der drei.
- Die Prüfung "Breiten und Auflösungen" misst auf mehreren Seiten des Browsers zugleich (#576):
  hell und dunkel nebeneinander, und je Farbwahl teilen sich zwei Seiten die Arten von Seiten,
  jede nimmt die nächste, sobald sie frei ist. Eine Anwendung kann die Zahl je Farbwahl nennen
  (`lanes`). Geprüft wird dasselbe wie vorher, und die Befunde stehen in derselben Reihenfolge.
  Nacheinander brauchte der Job in OpenGewerk Haustechnik zuletzt 30 Minuten, nahe an der
  Frist, die der Browser einer Sitzung in der CI lässt, und er war der längste der CI. Jede Seite
  öffnet ihre erste Adresse vor der ersten Breite, auch wenn ihre erste Art ein Dialog ist: eine
  nie geöffnete Seite behält die 800 Pixel, mit denen sie entsteht, und die Prüfung brach in der
  Haustechnik daran ab.
- Das Security-Review jedes Pull Requests läuft in GitHub Actions, mit dem Workflow der
  Organisation (`opengewerk/.github#27`): für einen Branch dieses Repositorys von einem Mitglied
  mit einer Shell in der Sandbox von Claude Code, für einen PR von außen nur lesend und erst
  nach der Freigabe eines Maintainers. Geprüft wird der neueste Commit, ein
  neuer Push bricht den Lauf davor ab; das Ergebnis steht als Kommentar am PR und als Status
  `PR-Security-Review`. Der Aufruf heftet einen Commit des Workflows an. Bisher lief das Review
  auf dem Rechner von Moritz mit einem kostenlosen Modell, dessen Kontingent am 10.10.2026
  aufgebraucht war
- Das Security-Review gibt einen PR frei oder verlangt Änderungen, wie früher der lokale Reviewer,
  und läuft mit einem zweiten Konto weiter, wenn das Guthaben des ersten aufgebraucht ist
  (`opengewerk/.github#32` bis `#34`, Aufruf angehoben). Ein PR von außen bekommt nie eine
  Freigabe, nur einen Kommentar: über ihn urteilt ein Modell, das Text aus dem PR lenken kann.
  Hebt ein PR den Aufruf an, liest das Review den Diff des Workflows aus dessen Repository; bisher
  blieb der neue Commit für das Review ein offener Punkt.
- Das Security-Review stoppt Docker, bevor es sudo abschaltet, und prüft beides; den Checkout, in
  dem der Agent schreiben kann, entfernt es gleich nach ihm, bevor der Post-Schritt von
  `actions/checkout` dort git aufruft. Lässt sich das Review am PR nicht ablegen, steht der Status
  auf `error` statt dauerhaft auf "läuft" (`opengewerk/.github#35` und `#36`, Aufruf angehoben).
  Vorher war Docker ein zweiter Weg zu root, und eine Git-Konfiguration aus der Sandbox hätte nach
  ihr außerhalb laufen können.
- Das Security-Review kann Tests ausführen, auch mit Datenbank: es startet die Testdatenbank dieses
  Repositorys als PostgreSQL 18 in seiner Sandbox, erreicht die Registry über deren Proxy, findet
  `pnpm` im Pfad und installiert in einer Kopie des Checkouts (`opengewerk/.github#38` und `#40`,
  Aufruf angehoben, mit der Eingabe `database`). Vorher ließ sich in der Sandbox nichts
  installieren, und was erst die Datenbank durchsetzt, Policies, Trigger und die Rechte der Rollen,
  blieb nur gelesen.
- Die Prüfung "Breiten und Auflösungen" nimmt von einer Anwendung Muster für Adressen, die einen
  Eintrag mit seinem Schlüssel statt einer Kennung nennen (`keys` an `checkWidths`,
  `opengewerk-haustechnik#227`). Was eine Gruppe eines Musters fängt, zählt wie eine Kennung, und
  Seiten, die sich nur dort unterscheiden, sind eine Art. Bisher war jeder solche Eintrag eine Art
  für sich, die bei jeder Breite hell und dunkel gemessen wurde, und der Gang wuchs mit jedem
  Eintrag; in der Haustechnik waren es 50 der 177 Arten, alle Seiten ihres Katalogs
- Handwerkersoftware: der Link zu einem neuen Passwort und der Hinweis auf einen neuen Passkey gehen über den Mailserver der Instanz und nicht mehr über den Mailserver eines Betriebs (`opengewerk-haustechnik#81`, Migration `0072_instance_mail_server`). Die Regel, dass solche Mails nur auf einer Instanz mit genau einem Betrieb hinausgehen (`mayMailAccounts`), entfällt damit, und der Hinweis auf einen Passkey steht nicht mehr im Postausgang eines Betriebs. Beide Mails unterschreibt OpenGewerk und nicht mehr ein Betrieb. **Nach dem Update zu tun:** wer eine Instanz betreibt, trägt unter „Instanz verwalten“, „Einstellungen“ den Mailserver der Instanz ein. Bis dahin geht kein Link zu einem neuen Passwort und kein Hinweis auf einen Passkey hinaus, auch nicht auf einer Instanz mit einem Betrieb, auf der das bisher über dessen Mailserver ging; der Weg zurück in ein Konto ist solange der Inhaber oder `reset-password` auf dem Server.
- Das Änderungsprotokoll nennt in der Spalte "Änderung" die Werte, wenn sich ein oder zwei
  Felder geändert haben: "Telefon: 040 987 654 32 → 0621 400 18 24" statt "Telefon"
  (opengewerk-haustechnik#260). Wer das Protokoll las, sah bisher nur, welches Feld sich geändert
  hatte, und musste jede Zeile öffnen, um zu sehen, wie. Ab drei Feldern bleibt es bei den
  Namen. Ein Wert mit mehr als 24 Zeichen wird nicht ausgeschrieben, die Zeile sagt dann, was
  mit dem Feld geschah: "Notizen neu", "geändert" oder "entfernt". So auch bei einem Wert, den
  das Protokoll für sich behält und der vorher wie nachher "gesetzt" heißt. Dasselbe steht in
  der Tabelle, die das Protokoll hinausgibt, und im Protokoll der Instanz
- Die Beschreibung von `versionColumns` an `attachmentsSchema` sagt, dass eine eigene Spalte an
  der Fassung einer Datei nach dem Anlegen feststeht und keinem Schlüssel mit `ON UPDATE CASCADE`
  folgen kann (#569). Der Auslöser, der eine Fassung hält, wie sie geschrieben wurde, lehnt auch die
  Änderung ab, die die Kaskade auslöst, und die Anweisung dahinter scheitert als Ganzes; die nächste
  Anwendung sucht dieselbe Stunde nicht noch einmal.
- Die Nummernkreise und die Sicherung unter "Einstellungen" gehören jetzt dem Fundament
  (`opengewerk-haustechnik#127`, ADR 0010): die Routen `GET` und `PUT /settings/number-ranges`
  als `numberRangeParts`, die Bildschirme "Nummernkreise" und "Sicherung" und die Leiste
  "Sicherung überfällig" als `NumberRangesScreen`, `BackupScreen` und `BackupBar` in
  `@opengewerk/platform-web/office`. Die Haustechnik braucht dieselben Bildschirme; welche
  Nummernkreise es gibt, wer sie sehen und ändern darf und was die Sätze sagen, gibt die
  Anwendung mit. In der Handwerkersoftware sehen beide Bildschirme aus wie vorher. Der Lauf
  "Sicherung und Rückspielen" ruft nach dem Schritt `record` den Haken `after_record` der
  Anwendung, damit sie dort ihre Route der letzten Sicherung fragt.
- Ein Test hält fest, dass die Breitenprüfung auf einen Knopf wartet, der erst mit einer Antwort
  des Servers erscheint, und einen, den eine Breite nie zeichnet, weiter meldet (#565). Das Warten
  selbst kam schon mit #591; vorher galt ein solcher Knopf als "nicht zu sehen", und die Prüfung
  wurde an einer Seite rot, die niemand angefasst hatte.

### Behoben

- Das Tor richtet die Authenticator-App eines Kontos, das sie schon hat, nicht noch einmal ein (#691). Kam die
  Anmeldung ohne zweiten Faktor und verlangt eine Rolle ihn, sagt es jetzt, dass die Anmeldung ihn braucht, und bietet
  das Abmelden an, wie die Tafel "Zweiter Faktor fehlt in der Anmeldung" der Haustechnik es zeigt. Warum: seit #690
  gehört der zweite Faktor zur Sitzung, better-auth lehnt ein zweites Einrichten mit "already enabled" ab, und die
  Person steckte fest.

- Die Karte eines Konflikts, dessen Datensatz die Person nicht mehr sieht, sagt, warum sie leer ist (#697): "Nicht
  mehr sichtbar" unter der Art des Datensatzes, der Satz, dass die Änderung deshalb nicht übernommen wurde, und nur
  "Schließen", im Büro und vor Ort wie die Tafeln "Konflikt ohne Werte" der Haustechnik. Warum: seit #696 kommt ein
  solcher Konflikt ohne Felder und Werte, und die Karte mit Grund, ohne Zeilen und mit zwei Knöpfen, die beide nur
  schließen, sah aus wie ein Fehler der Anzeige.

- Der Fehlerfilter (`DatabaseExceptionFilter`) schreibt einen Fehler, den er nicht kennt, mit Stack ins Protokoll des
  Servers, bevor er mit 500 und einem allgemeinen Satz antwortet (#694, gefunden bei opengewerk-haustechnik#475). Was
  er kennt, eine Ablehnung der Datenbank, einen zu großen Körper oder eine fertige Antwort, bleibt draußen. Warum: Der
  Filter steht für jede Route und ersetzt damit den von Nest, der den Fehler sonst protokolliert hätte; ein Lesefehler
  vor einem Druck stand so in keinem Protokoll.

- Eine neue Fassung wird nicht mehr übernommen, während die Kamera oder die Dateiauswahl eines Dateifelds offen ist,
  und das eben aufgenommene Foto geht nicht mehr beim Neuladen verloren (für opengewerk-haustechnik#465, Nachtrag in
  ADR 0004). Ein Dateifeld öffnet auf dem Telefon die Kamera oder die Auswahl und verbirgt damit die Seite, und eine
  verborgene Seite übernahm eine wartende Fassung und lud neu. Jetzt hält `takeUpdates` die Fassung für jedes Dateifeld
  der Seite vom Klick an, auch wenn ein Knopf es anklickt, bis es liefert oder aufgegeben wird (`cancel`, sonst ein
  kurzer Augenblick nach der Rückkehr auf den Bildschirm); was es geliefert hat, hält sie danach wie Getipptes bis zum
  nächsten Wechsel der Adresse. Warum: Die Halte kannten Formulare, Unterschriften und Getipptes, aber nicht den
  Augenblick, in dem ein Foto entsteht, und genau dann sieht niemand auf die Seite.

- Die Auswahl „Charakteristik“ im Formular eines Stromkreises zeigt ihren Wert ganz, auch „nicht angegeben“
  (gefunden bei opengewerk-haustechnik#349). Vor Ort teilte sie sich die Zeile zu gleichen Hälften mit dem Nennstrom,
  im Büro bekam sie ein Viertel des Kastens; auf einem Telefon von 390 Pixeln und in einem schmalen Dialog war das zu
  wenig, und der Wert brach ab. Jetzt ist ihre Spalte mindestens so breit wie ihre längste Wahl, der Rest geht an die
  Felder daneben. Warum: Was im Feld steht, muss man lesen können, bevor man es ändert.

- Eine Zahl im Formular eines Stromkreises, die keine ist, meldet `readFigure` sofort, auch hinter einem Vorzeichen
  und einer langen Folge von Leerzeichen oder Tabulatoren (Code-Scanning-Alert 22, `js/polynomial-redos`). Das Muster,
  das „keine Zahl“ von „zu viele Nachkommastellen“ trennt, hatte Leerzeichen auf beiden Seiten einer Wahl, und bei
  einer Eingabe, die am Ende scheitert, probierte es jede Teilung durch, mit einer Zeit, die mit dem Quadrat der Länge
  wuchs. Jetzt kommen die Vorzeichen zuerst ab, und der Rest wird mit einem Muster ohne Wahl geprüft. Warum: Eine
  eingefügte Zeichenfolge soll den Browser nicht anhalten können.

- Ein Foto, das abgelegt wird, während der Abgleich die Dateien davor hochlädt, kommt nicht mehr als Konflikt
  `record_missing` an seiner Prüfsumme zurück (gefunden bei opengewerk-haustechnik#451). Seine Version stand schon im
  Ausgang, die Datei aber erst auf der Liste für den nächsten Abgleich, und der Server fand sie nicht. Jetzt wartet eine
  Änderung, die eine noch wartende Datei nennt, samt den späteren am selben Datensatz, bis die Datei oben ist, und der
  Abgleich geht dafür eine Runde weiter. Warum: Mehrere Fotos aus der Galerie auf einmal, bei langsamem Netz, trafen
  das fast jedes Mal.

- Ein Gerät vor Ort sieht die Konflikte, die der Server für es abgelegt hat, auch wenn die Anmeldung im Büro begann
  (gefunden bei opengewerk-haustechnik, 19.10.2026). Das Büro schickt ein Telefon auf die Seite für vor Ort, und eine
  dort angekommene Anmeldung nannte kein Gerät: Der Abgleich sendete unter der Kennung des Geräts, die Liste der
  Konflikte fragte nach der der Anmeldung und blieb leer. Ein abgelehntes Foto eines Rundgangs verschwand so ohne ein
  Wort. Jetzt trägt der Start vor Ort das Gerät für die Anmeldung ein (`registerDevice`), wie es die Anmeldung vor Ort
  selbst tut, sobald der Server eine Anmeldung ohne Gerät oder mit einem anderen nennt; danach gilt die lange Anmeldung
  eines Geräts (ADR 0006). Im Büro bleibt es bei der kurzen ohne Gerät. Warum: Was der Server ablehnt, muss auf dem
  Gerät ankommen, das es geschickt hat, sonst geht es verloren.

- Eine Antwort ohne Inhalt gilt in `request` nicht mehr als Fehler (gefunden bei opengewerk-haustechnik#346). Eine
  Route, die etwas entfernt, antwortet mit 200 und leerem Körper; die Seite las ihn als JSON, scheiterte, nachdem
  der Server getan hatte, worum er gebeten war, und blieb mit „ohne Verbindung“ auf einem Datensatz stehen, den es
  nicht mehr gab, etwa auf einem entfernten Entwurf einer Übertragung.
- Auf dem Telefon öffnet sich der Einstieg vor Ort von selbst, und die Anwendung schaltet um, wenn der Browser
  zwischen seiner mobilen und seiner Desktop-Ansicht wechselt. Bisher öffnete die Adresse der Instanz immer das
  Büro: eine gemerkte Wahl hielt nur den Vorschlag still, und ein Telefon, das für seinen Stift einen feinen
  Zeiger meldet, bekam gar keinen; man musste `/m` von Hand eingeben. Die Datei vor dem Einstieg
  (`tools/entry-guard.js`) entscheidet das jetzt, bevor ein Bündel lädt. Ein Link ins Büro bleibt das Büro, ein
  Schreibtisch auf der Seite vor Ort bleibt dort, und wer auf dem Telefon das Büro wählt, behält es.
- Die Rechtstexte der Instanz bleiben nicht mehr leer, wenn sie auf einen Pfad verweisen
  (opengewerk-haustechnik#386). `Markdown` zeichnete jeden Pfad als `Link` des Routers, die
  Rechtsseite steht aber vor dem Router; dort fand der `Link` keinen und riss die ganze Seite mit,
  bei einer Instanz die Datenschutzhinweise mit einem Verweis auf das Impressum. Ohne Router wird ein
  Pfad jetzt ein gewöhnlicher Verweis im selben Fenster. Unter "Rechtstexte" steht dazu, unter welchen
  Adressen Impressum und Datenschutzhinweise zu lesen sind, damit ein Verweis zwischen beiden stimmt.
- Fett und Überschriften eines Texts zum Durchlesen passen zum Text (opengewerk-haustechnik#387).
  Ein Abschnitt eines Rechtstexts (`##`) kam als graues Etikett in Kapitälchen, kleiner als der Text
  darunter, und Fett stand mit dem Gewicht 700 des Browsers, schwerer als jede Überschrift der
  Anwendung. In `reading` ist ein Abschnitt jetzt eine Überschrift in der Farbe des Texts mit Abstand
  davor, Fett hat überall das Gewicht 600. Die Hilfe neben einem Bildschirm behält ihre Etiketten.
- Der Abgleich legt keinen Konflikt mehr vor, wenn ein Feld anderswo schon auf den Wert gesetzt
  wurde, den das Gerät setzen will (#601). Er verglich den Wert des Servers nur mit dem, was das
  Gerät gesehen hatte; in der Haustechnik bekam so jeder einen Konflikt, der die Aufgabe "Zähler
  ablesen" abhakte, nachdem die Fristen-Engine sie mit den Ständen schon erledigt hatte. Steht jedes
  Feld schon so, wird die Änderung übersprungen, wie eine, die zweimal ankommt; ein dritter Wert
  bleibt ein Konflikt.
- In "Zugänge" stehen die Knöpfe einer Zeile bei 1280 Pixeln wieder nebeneinander, auch wenn die
  Spalte der Anwendung einen langen Namen zeigt (#562). Die Knöpfe gaben als Erste nach, und jede
  Zeile wurde doppelt so hoch; in der Haustechnik traf das jeden Zugang mit dem Bereich "Alle
  Liegenschaften". Jetzt kürzt sich die Adresse unter dem Namen mit Auslassungspunkten, und die
  Spalten haben die Breiten der Tafel.
- Eine Runde des Abgleichs, die während eines laufenden Austauschs angefragt wurde, findet auch
  statt, wenn dieser Austausch scheitert (#572). Hing eine Anfrage an einer schwachen Verbindung und
  kam das Netz in der Zeit zurück, fiel die Runde des Netzes mit dem Fehler weg, und der Streifen
  sagte "Keine Verbindung" auf einem Gerät mit Netz, bis etwas anderes eine Runde anstieß. Eine
  gescheiterte Runde fragt weiter nichts von sich aus an, damit aus einer Ablehnung keine Schleife
  wird.
- Ein Knopf, der gesperrt wird, während er den Fokus hat, behält ihn (#629). Wer mit der Tastatur
  ein Formular abschickte und eine Ablehnung bekam, stand danach am Anfang der Seite, weil ein
  gesperrtes Element keinen Fokus halten kann; ein Bildschirmleser verlor den Ort. Jetzt trägt der
  Knopf in dieser Lage `aria-disabled`, lässt keinen Druck durch und hält den Fokus. Gesperrt,
  während der Fokus woanders steht, ist er gesperrt wie bisher.
- Ein Hinweiskasten mit zwei Knöpfen lässt dem Satz auf dem Telefon wieder seine Breite (#564).
  Symbol, Satz und Knöpfe standen in einer Zeile, die nicht umbrach, und der Satz lief Buchstabe für
  Buchstabe nach unten. Jetzt gehen die Knöpfe unter den Satz, wo sie nicht daneben passen, und
  stehen auf dem Desktop weiter rechts.
- Das Feld für einen Messwert oder Zählerstand zeigt mit der Tastatur den Rahmen in Kupfer wie
  jedes andere Bedienelement (`opengewerk-haustechnik#132`). Das Feld nahm ihn sich selbst
  (`outline-none`), und sein Rahmen wurde nur dunkler; wer mit der Tastatur durch einen
  Rundgang ging, sah kaum, wo er stand. Jetzt zeichnet der Rahmen um das Feld den Ring.
- Die Breitenprüfung drückt nur einen Öffner, der sich drücken lässt
  (`opengewerk-haustechnik#128`): ein gesperrter Knopf öffnet nichts, und auf ihn zu warten
  beendete den Lauf nach einer halben Minute. Unter "Konto" ist "Ändern" der eigenen Angaben
  gesperrt, bis sich etwas geändert hat.
- Ein Text in `Markdown` lässt keine Ebene der Überschriften mehr aus
  (`opengewerk-haustechnik#129`): beginnt er bei `##` oder überspringt er eine, folgen die
  Überschriften trotzdem lückenlos auf den Kopf der Seite. Rechtstexte der Instanz schreibt,
  wer sie betreibt, und die Datenschutzhinweise der Vorschau sprangen auf der Seite
  "Rechtliches" von der ersten auf die dritte Ebene, was die Breitenprüfung als Befund meldet.
- Das Menü vor Ort zeigt seine Trennlinien wieder (`opengewerk-haustechnik#131`): war das Menü
  höher als das Fenster, wurden die Linien von einem Pixel auf null gestaucht und fehlten ganz.
  Dasselbe galt für die Linie vor dem Fuß der Navigation hinter "Menü" im Büro und im Bereich
  der Instanz. Die Linie unter den Zeilen der Anwendung zieht jetzt das Menü selbst, bevor "Zur
  Büroansicht" und "Abmelden" folgen, wie die Tafel "Menü" sie zeichnet; bisher hing sie am
  Teil für Push und stand damit vor jeder Zeile, die eine Anwendung nach Push einhängt.
- Der Kopf einer Seite im Büro bleibt auf dem Desktop eine Zeile, wie auf den Tafeln: Der Titel
  gibt nach und seine Abzeichen brechen um, die Knöpfe bleiben rechts daneben. Bisher brach die
  ganze Zeile um, sobald Titel, Abzeichen und Knöpfe nicht nebeneinander passten, und die Knöpfe
  standen unter dem Titel. Aufgefallen am Nachweis der Haustechnik, der mit
  `opengewerk-haustechnik#111` einen dritten Knopf bekommt. Unter der Breite eines Desktops
  bleibt es beim Umbruch.
- Was die neue Prüfung der Barrierefreiheit in den Bausteinen fand (`opengewerk-haustechnik#132`):
  Ein Eintrag der Navigation mit Zahl heißt "Fristen, 4 überfällig", sichtbar stand aber
  "Fristen4" ohne Trennung, und wer per Sprache "Fristen 4" sagt, fand das im Namen nicht; jetzt
  steht ein Leerzeichen davor. Die Initialen im Knopf des Kontos stehen nicht mehr als Text vor dem
  Namen, sondern werden aus einem Attribut gezeichnet. Die Leiste unten vor Ort ist eine benannte
  Region ("Aktionen"), damit ihr Inhalt in einer Landmark steht (WCAG 2.5.3 und 1.3.1)
- Das Tor einer Zeile im Abgleich (`gateFrom`) liest den Datensatz, an dem die Zeile hängt, jetzt
  mit Sperre (#582). Bisher las es ihn ohne: Eine Transaktion, die den Datensatz zur selben Zeit
  festschrieb, wurde nicht abgewartet, die Zeile wurde gegen den Stand von vorher geprüft und
  landete, nachdem die Festschreibung die Zeilen schon gelesen hatte. In der Haustechnik konnte so
  eine Antwort ankommen, nachdem eine Unterschrift die Seite gelesen hatte, und der Nachweis hielt
  eine andere Antwort als die Zeile. Die Sperre ist die einer Änderung, keine geteilte: Zwei
  Übertragungen, die denselben Datensatz geteilt halten und ihn danach ändern, etwa zwei
  Unterschriften unter denselben Vorgang, warten sonst im Kreis aufeinander, und die Datenbank
  beendet eine von beiden mit einem Fehler. Gefunden im Security-Review von
  `opengewerk-haustechnik#197`.
- Ein Ansprechpartner ohne Nachnamen kommt auf keinem Weg mehr in den Bestand
  (`opengewerk-haustechnik#85`). Die Route verlangte den Nachnamen, der Abgleich nicht: ein Name
  aus lauter Leerzeichen bestand die Prüfung des Browsers für ein Pflichtfeld und wurde über den
  Postausgang als leerer Name gespeichert, und ein ganz fehlender scheiterte erst an der
  Datenbank, mit "Die Angaben passen nicht zum Datenmodell." für die ganze Übertragung.
  Formulare, Route und Abgleich fragen jetzt dieselbe Regel des Fundaments, das Formular zuerst.
- Eine Auswahlliste zeigt, was das Formular hält (`opengewerk-haustechnik#85`). Hielt ein Formular
  einen Wert, den die Liste nicht anbietet, zeigte der Browser ihre erste Auswahl, und gespeichert
  wurde etwas anderes, als auf dem Bildschirm stand. Aufgefallen ist es am Formular einer neuen
  Liegenschaft: dort fiel "Bitte wählen" aus der Liste, sobald die ersten Datensätze auf einem
  neuen Gerät ankamen, die Liste zeigte "Baden-Württemberg", und das Formular meldete "Das
  Bundesland fehlt.". `SelectField` zeigt einen solchen Wert jetzt als das, was er ist, und er lässt
  sich nicht wieder wählen; hält ein Pflichtfeld nichts, hält der Browser das Formular an wie bei
  einem leeren Feld. In den Tests der Bildschirme dieser Anwendung hält keine Liste einen Wert, den
  sie nicht anbietet, gemessen mit einer Probe, die in diesem Fall einen Fehler wirft; für sie
  ändert sich also nichts.
- Die Prüfung "Breiten und Auflösungen" wartet, bis ein Bildschirm gezeichnet ist
  (`opengewerk-haustechnik#231`): nach dem Laden, bis `main` etwas enthält, und vor "ist nicht zu
  sehen", bis der Knopf erscheint, jeweils höchstens 10 Sekunden. Bisher fragte sie gleich nach dem
  Laden, und ein Bildschirm, dessen Datensätze erst danach auf das Gerät kamen, war noch leer oder
  ohne seinen Knopf. Die Prüfung wurde so an Seiten rot, die niemand geändert hatte, jedes Mal an
  einer anderen, auch auf `main`.
- Ein Befund der Prüfung "Breiten und Auflösungen" nennt, welche Anfragen seiner Seite beim Laden
  scheiterten, mit Status und Adresse (`opengewerk-haustechnik#231`). Ein Knopf, der mit einer
  Antwort des Servers kommt, etwa mit den Rechten, fehlt, wenn diese Antwort fehlt, und Warten
  bringt ihn nicht zurück; bisher stand im Bericht nur, dass er nicht zu sehen war. Zu einem solchen
  Befund liegt jetzt auch ein Foto der Seite im Bericht, wie zu einer zu breiten.
- Ein Befund der Prüfung "Breiten und Auflösungen" zählt erst, wenn er bei einer zweiten Messung
  derselben Seite wieder da ist (`opengewerk-haustechnik#231`). Eine zu breite Seite, ein Knopf
  außer Reichweite und eine verletzte Regel sind bei jedem Öffnen da; was nur einmal da ist, war
  bisher die Messung selbst, und trotz des Wartens oben wurde die Prüfung weiter an Seiten rot,
  die niemand geändert hatte, am 13.10.2026 in drei von vier Läufen. Was nur eine der beiden
  Messungen fand, steht im Bericht vor den Befunden, zählt nicht, und ein Lauf auf GitHub zeigt
  dazu eine Warnung neben dem Job; die Fotos dazu lädt der Job auch dann hoch, wenn er grün ist.
- Eine Seite, die nach zehn Sekunden nichts gezeichnet hat, ist in der Prüfung "Breiten und
  Auflösungen" ein eigener Befund (`opengewerk-haustechnik#231`). Bisher hieß das bei einer Seite
  mit Knopf "ist nicht zu sehen", und eine Seite ohne Knopf bestand, weil eine leere Seite nie
  breiter ist als ihr Fenster. Der Befund nennt, was die Seite dabei meldete: Fehler ihres Skripts
  und ihrer Konsole, auch abgebrochene Anfragen, und ihren Zustand (ob ihr Skript lief, ob ihre
  Zeitgeber laufen, ob ein Service Worker für sie antwortet, welche Skripte ankamen). Warum eine
  Seite manchmal nicht startet, ist damit nicht geklärt; ohne diese Angaben zeigte ein Vorkommen
  aber nichts, woran es sich klären ließe. Der Gang durch die Seiten öffnet eine leere Seite ein
  zweites Mal, statt die Seiten hinter ihr ungeprüft zu lassen, und eine leere erste Seite bricht
  die Prüfung nicht mehr mit der Meldung ab, der Durchgang laufe in der falschen Farbwahl.
- Eine Anfrage, die der Server abgelehnt hat, stellt der Abfrage-Client des Fundaments nicht ein
  zweites Mal (opengewerk/opengewerk-haustechnik#246). Bisher galt das nur für 401 und 403; ein
  404 ging noch einmal hinaus, und dieser zweite Versuch wartet auf ein Fenster, das jemand
  ansieht. Die Seite eines entfernten Datensatzes meldete deshalb in einem Reiter im Hintergrund
  eine fehlende Verbindung statt "nicht gefunden". Wiederholt wird jetzt nur, was sich durch
  erneutes Fragen ändern kann: keine Antwort, ein 5xx, 408 und 429 (`isRefusedForGood`)
- Die Wörter des Änderungsprotokolls schlagen einen Wert nur unter den eigenen Einträgen einer Liste nach (gefunden beim Review von `opengewerk-haustechnik#261`). Das Protokoll hält, was geschrieben wurde, auch einen Wert, der `constructor`, `toString` oder `__proto__` heißt; eine einfache Liste von Wörtern antwortete darauf mit dem, was jedes Objekt mitbringt, und statt des Werts stand etwas anderes da oder der Bildschirm brach ab. Das gilt für die Wörter eines Felds, die Rollen und Rechte, die Namen von Personen und Geräten und die Titel der Datensätze.
- Die Prüfung "Breiten und Auflösungen" fotografiert einen Befund bei der Breite, bei der er stand,
  und misst nach einem Wechsel der Breite erst, wenn die Seite ihm gefolgt ist
  (`opengewerk-haustechnik#280`). Jedes Foto war 1280 mal 720 Pixel groß, gleich bei welcher Breite
  der Befund stand: das Foto von Playwright stellt die Seite auf die Größe, die Playwright für sie
  führt, und lässt sie dort stehen, und dieselbe Breite noch einmal zu setzen, änderte daran nichts.
  Das Foto kommt jetzt über die Sitzung des DevTools-Protokolls, die auch die Breite setzt
  (`photograph`), und die Prüfung hält an, wenn das Bild oder das Fenster danach eine andere Breite
  hat. Nach einem Wechsel der Breite wartete sie 150 ms und maß; eine Seite, die bis dahin kein Bild
  gezeichnet hatte, stand noch im Zuschnitt der Breite davor und galt als "bei 320 px 150 px zu
  breit", mit dem Suchfeld der Kopfleiste eines Desktops. Jetzt wartet sie, bis die Seite bei der
  neuen Breite zwei Bilder gezeichnet hat (`drawnAt`, `followed`): im ersten erfährt die Seite von
  ihrer Breite, das zweite gilt dem, was sie daraufhin ändert. Eine Seite, die in zehn Sekunden
  nicht folgt, hält die Prüfung an, statt gemessen zu werden, wie sie dasteht
- Startet das Skript eines Einstiegs nicht, lädt sich die Seite einmal von selbst neu und sagt es
  danach, statt leer zu bleiben (`opengewerk-haustechnik#279`). Ein Modulskript, das selbst oder in
  einem seiner Teile nicht geladen werden kann, läuft nie, und das Dokument merkt sich den
  Fehlschlag: die Seite blieb in ihrer Grundfarbe stehen, ohne ein Wort, und `noscript` greift
  nicht, weil JavaScript ja an ist. Das geschieht, wenn die Verbindung reißt, wenn eine Seite aus
  einem Zwischenspeicher Teile nennt, die es nach einem Update nicht mehr gibt, und es wurde
  gesehen, wo der Browser die Anfrage nach einem Skript selbst abbrach
  (`opengewerk-haustechnik#275`). Der Bau setzt jetzt eine kleine eigene Datei vor das Skript des
  Einstiegs und einen Satz in die Seite (`entryGuard` aus
  `@opengewerk/platform-web/tools/entry-guard`): die Datei hört den Fehlschlag am Element des
  Skripts, lädt die Seite einmal neu, und zeigt beim nächsten Fehlschlag den Satz mit dem Knopf
  "Neu laden". Dass schon neu geladen wurde, hält der Reiter fest, damit ein Teil, der auf Dauer
  fehlt, die Seite nicht ohne Ende neu lädt; eine Seite, die gestartet ist, vergisst es wieder.
  Eine eigene Datei und kein Skript in der Seite, weil die Content-Security-Policy nichts anderes
  zulässt. `checkEntries` (`tools/entry-check`) fragt in der CI einen echten Browser danach, an
  beiden Einstiegen, mit einmal und mit auf Dauer abgeschnittenem Skript: ob ein Browser den
  Fehlschlag am Element meldet, weiß kein Test ohne einen
- Eine Instanz startet ohne die Warnung von better-auth, die Basis-Adresse fehle (#551). Die
  Anmeldung bekommt jetzt den ersten Eintrag von `TRUSTED_ORIGINS` als ihre Adresse, die auch das
  QR-Etikett druckt; Cookies, Passkeys und jede weitere vertraute Adresse bleiben, wie sie waren.
  Dabei fiel auf, dass better-auth seine Prüfung der Herkunft in Tests von selbst abschaltet; sie
  steht jetzt ausdrücklich an, und die Tests laufen mit derselben Prüfung wie eine Instanz.

### Sicherheit

- Jede Seite, die der Renderer druckt, trägt eine Content-Security-Policy, die nur Eingebettetes zulässt, und der
  Renderer hängt in einem eigenen, internen Netz nur mit der Anwendung (#686, gefunden in der Sicherheitsprüfung
  opengewerk-haustechnik#360). `renderPdf` setzt die Richtlinie (`printPolicy`, `withPrintPolicy`) als Erstes in den
  Kopf jeder Seite: Bilder und Schriften nur als `data:`, Stile inline, kein Skript, kein Abruf, kein Formular. In
  `docker/compose.yaml` hängt der Renderer nur im Netz `printing`; `test-stack.sh hardening` und `print-network`
  prüfen das. Warum: die Maskierung der Vorlagen war bisher die einzige Barriere, und der Renderer erreichte im
  Netz von Compose auch die Datenbank.

- Der Workflow "Release" behält den Token mit Schreibrecht nicht mehr in `.git/config` (`persist-credentials: false`,
  #644). Warum: kein Schritt danach spricht mit git, und der Token lag sonst während des ganzen Baus der Abbilder auf
  der Platte; die Haustechnik hält es schon so.

- Das Installationspaket nennt jedes Abbild der Anwendung mit Fassung und Digest, und `start.sh` prüft ihre Signatur
  mit `cosign`, bevor es sie holt (#687, gefunden in der Sicherheitsprüfung opengewerk-haustechnik#360). Ohne `cosign`
  sagt der Start, wie man von Hand prüft; ein Paket mit Digest startet immer seine eigene Fassung, eine Fassung in der
  `.env` gilt nur für einen Checkout. Die Basisabbilder im Bau (`node:24-alpine`, `postgres:18-alpine`) und die
  Datenbank in `compose.yaml` stehen auf einem Digest, den Dependabot nachzieht; `test-stack.sh base-images` prüft
  das und dass die Sicherung auf dem Abbild der Datenbank baut. `docker/kit-images.sh` schreibt Fassung und Digests
  in das Paket, für beide Anwendungen gleich. Warum: ein Tag nennt, was zuletzt darunter geschoben wurde, und die
  Signatur der Abbilder prüfte bisher niemand.

- Die Anwendung prüft beim Start, was ihre Datenbankrolle kann, nicht nur, wie sie heißt (#685, gefunden in der
  Sicherheitsprüfung opengewerk-haustechnik#360). Ist die Rolle Superuser, hat sie `BYPASSRLS`, besitzt sie Tabellen
  oder ist sie Mitglied von `opengewerk_owner`, startet die Instanz nicht und nennt den Grund
  (`Database.roleProblem` im Fundament). Warum: abgelehnt wurden bisher nur die Namen `postgres` und
  `opengewerk_owner`, eine Rolle mit anderem Namen und denselben Rechten startete, und die Mandantentrennung griff
  dann nicht.

- Wer die Instanz betreibt, sieht von den offenen Einladungen zur Leitung eines Betriebs nur noch die, die jemand
  aus dem Bereich der Instanz verschickt hat (#701, gefunden in der Sicherheitsprüfung opengewerk-haustechnik#360).
  `tenants_with_leads()` fragt dafür `instance_operators`, das die Policy `readable_by_the_owner` bekommt; die
  Migration `0085_instance_own_invitations` ersetzt die Funktion, der Baustein `sql/instance.sql` zieht nach. Warum:
  die Liste nannte auch die Adressen, die die Leitung eines Betriebs selbst zur Leitung eingeladen hatte, und was in
  einem Betrieb entsteht, liest der Bereich der Instanz nicht.

- Die Anmeldung liest den Körper einer Anfrage nur noch bis 64 kB, und `POST /sync` liest den
  Postausgang erst, nachdem die Sitzung geprüft ist (gefunden in der Sicherheitsprüfung,
  `opengewerk-haustechnik#360`). Bisher las der Handler von better-auth jeden Körper ohne eigene
  Grenze und der Parser vor `/sync` bis zu 8 MB, beides bevor feststand, wer die Anfrage schickt.
  Eine Länge über der Grenze der Anmeldung wird jetzt mit 413 abgewiesen, ohne dass gelesen wird,
  ein Körper ohne Länge beim Lesen gezählt und abgewiesen, sobald er darüber ist; was darunter
  bleibt, bekommt better-auth genau so, wie es gesendet wurde (`mountAuthentication`). Eine
  Anfrage an `/sync` ohne Sitzung bekommt 401, ohne dass ihr Körper gelesen wird. Das README
  empfiehlt dem Reverse Proxy dazu eine Grenze je Pfad, groß nur für `/files/` und `/sync`, mit
  Beispielen für nginx und Apache.
- Der zweite Faktor gehört zur Sitzung und nicht mehr zum Konto (gefunden in der
  Sicherheitsprüfung, `opengewerk-haustechnik#360`). Bisher lasen eine Rolle mit Pflicht zum
  zweiten Faktor und der Bereich der Instanz am Konto ab, ob die App eingerichtet ist, und so galt
  eine Sitzung, die nur mit dem Passwort begonnen hatte, als zweifach angemeldet, sobald das Konto
  die App bekam. Jetzt schreibt der Server beim Anlegen einer Sitzung `auth_sessions.second_factor`:
  wahr nach dem Code aus der App, einem Wiederherstellungscode oder einem Passkey, in der Sitzung,
  in der die App eingerichtet wurde, und in der neuen Sitzung nach einem neuen Passwort, wenn die
  alte ihn hatte; kein Client kann die Spalte setzen. `hasSecondFactor` fragt nur noch sie, das Tor
  im Web ebenso (`Account.secondFactor`). Entsteht eine Sitzung mit zweitem Faktor auf einem Konto
  mit App, enden dessen Sitzungen ohne, Sitzungen mit Passkey bleiben. Die Handwerkersoftware
  bekommt die Spalte mit der Migration `0081_session_second_factor`; Sitzungen mit Passkey behalten
  den zweiten Faktor, Sitzungen mit Passwort auf einem Konto mit App enden, weil sich bei ihnen
  nicht sagen lässt, ob sie mit dem Code begannen. Wer so angemeldet war, meldet sich nach dem
  Update einmal neu an.
- better-auth und `@better-auth/passkey` stehen auf 1.7.11, `@better-auth/utils` auf 0.5.0. Darin
  steckt die Korrektur aus better-auth 1.7.7, nach der gleichzeitige Anfragen die Ratengrenzen in
  PostgreSQL nicht mehr überschreiten; OpenGewerk hält diese Grenzen in der Datenbank und war
  davon betroffen.
- Keine Antwort der Anwendung bleibt mehr im HTTP-Cache des Browsers (gefunden in der
  Sicherheitsprüfung, `opengewerk-haustechnik#360`). Bisher trugen die Antworten der API kein
  `Cache-Control`, und das Abmelden löschte die Daten auf dem Gerät, diesen Cache aber nicht. Jetzt
  trägt jede Antwort `Cache-Control: no-store`; die gebauten Dateien der Oberfläche behalten ihre
  Regel, ebenso eine Route, die selbst eine nennt. Das Web fragt die API und Dateien zusätzlich mit
  `cache: 'no-store'`. `Clear-Site-Data` beim Abmelden kommt nicht dazu: ob es die Dateien
  verschont, die der Service Worker für einen Start ohne Netz hält, lässt die Spezifikation offen.
  Das README sagt, dass der Proxy keine Antwort zwischenspeichert, und wie man es prüft.
- Die Grenzen je Adresse zählen nach der Adresse, die die Anwendung selbst bestimmt, auch die der
  Anmeldung, und eine IPv6-Adresse mit ihrem /64 (gefunden in der Sicherheitsprüfung,
  `opengewerk-haustechnik#360`). Bisher las better-auth `X-Forwarded-For` selbst und nur mit genau
  einem Eintrag, jede andere Anfrage zählte es in einem gemeinsamen Zähler, und jede Grenze zählte
  eine IPv6-Adresse einzeln. Jetzt schreibt `nameTheClient` vor der Anmeldung die Adresse aus
  `clientAddress` in einen eigenen Header, ersetzt dabei, was ein Client dort mitschickt, und
  better-auth liest nur diesen. Anfragen, deren Adresse kein Proxy nennt, zählen zusammen in einem
  Zähler mit derselben Grenze wie eine Adresse, und das Log sagt einmal, was am Proxy fehlt. Zehn
  falsche Codes aus der App halten das Konto weiter eine Viertelstunde fest, von jeder Adresse aus;
  das steht jetzt ausdrücklich in der Konfiguration. Für Anwendungen: `clientAddress` gibt `null`,
  wo die Adresse fehlt, und eine Grenze je Adresse zählt nach `addressForLimits` (`limitKey`). Das
  README sagt, dass der Reverse Proxy `X-Forwarded-For` ergänzen muss, mit Beispielen für nginx und
  Apache und einer Prüfung.
- Ein Konflikt aus dem Abgleich gehört dem Gerät und der Person, deren Änderung es war (gefunden in
  der Sicherheitsprüfung, `opengewerk-haustechnik#360`). Bisher fragten Liste und Erledigen nur
  nach dem Gerät, und auf einem Gerät, das weitergegeben wird, sah die nächste Person die Konflikte
  der vorigen samt ihren Werten. Jetzt schreibt der Server die Person der Sitzung in jeden neuen Konflikt
  (`sync_conflicts.user_id`), und `GET /sync/conflicts` und das Erledigen gelten nur für Gerät und
  Person der Sitzung. Die Werte eines Datensatzes, den die Person nicht mehr sieht, bleiben aus der
  Liste; ein solcher Konflikt kommt ohne Felder und Werte und lässt sich erledigen. Eine Übertragung
  des Postausgangs, deren Gerät nicht das der Sitzung ist, wird mit 400 abgewiesen; eine Sitzung am
  Schreibtisch nennt kein Gerät und sendet wie bisher. Die Handwerkersoftware bekommt die Spalte mit
  der Migration `0082_conflict_person`, die einem Konflikt von vorher die eine Person gibt, die zu
  der Zeit mit diesem Gerät im Betrieb arbeitete; lässt sich keine eindeutig sagen, sieht ihn
  niemand.
- Wer Dateien ablegt, legt in einer Stunde höchstens eine feste Menge ab, und unter einem freien
  Rest auf dem Datenträger der Dateien wird nichts mehr abgelegt (gefunden in der
  Sicherheitsprüfung, `opengewerk-haustechnik#360`). Bisher war nur die einzelne Datei auf 25 MB
  begrenzt, weder ihre Zahl noch ihre Summe, und weil der Speicher nach dem Inhalt entdoppelt,
  zählte jede neue Datei voll. Jetzt fragt `PUT /files/:sha256` vor dem Speichern `UploadLimits`:
  ein Konto legt in der letzten Stunde bis 1 GB ab, alle eines Mandanten zusammen bis 5 GB, eine
  Datei zählt dabei mindestens 100 kB, und darüber kommt 429 mit einem Satz. Bleiben auf dem
  Datenträger weniger als 2 GB frei, kommt 507, damit Datenbank, Drucke und Sicherung weiterlaufen.
  Anwendungen bekommen `UploadLimits` aus `fileParts` und fragen es auf ihren eigenen Wegen zum
  Ablegen, die Handwerkersoftware beim Logo des Briefkopfs. Das Gerät behält eine Datei, die mit
  429, 507 oder einem Fehler des Servers zurückkommt, und schickt sie beim nächsten Abgleich;
  bisher ließ es sie bei jeder Antwort außer 401 und 403 fallen. HEIC und HEIF gelten nur noch,
  wenn die `ftyp`-Box der Datei sie zeigt; ein Inhalt, der nur als HEIC angegeben ist, wird als
  `application/octet-stream` abgelegt, und ein Weg, der nur ein Foto nimmt, weist ihn ab.
- Ein Datensatz nennt eine abgelegte Datei nur noch, wenn die Person sie selbst abgelegt hat oder
  eine Zeile in ihrer Reichweite sie schon nennt (gefunden in der Sicherheitsprüfung,
  `opengewerk-haustechnik#360`). Bisher gehörte die Zeile einer Datei dem ganzen Mandanten, und wer
  den Hash einer Datei kannte, die er nicht sehen durfte, hängte sie an einen eigenen Datensatz und
  bekam ihre Bytes. Jetzt schreibt `fileRowFor` die Person der Transaktion in die neue Tabelle
  `file_uploads`, in der jede Person nur ihre eigenen Zeilen sieht, und `mayNameFile` fragt sie
  zusammen mit den Orten, die eine Anwendung nennt. Der Abgleich der Fassungen fragt es für die Datei
  und die Vorschau (`attachmentVersionFiles`, mit `attachmentVersionPlace` für Fassungen in
  Reichweite, deren Ablage nicht entfernt ist); eine Datei, die nicht genannt werden darf, ist ein
  Konflikt wie eine, die nie ankam. In der Handwerkersoftware fragt es auch der Start eines Imports
  aus DATANORM, und die Migration `0083_file_uploads` gibt jeder Datei von vorher die Person, die sie
  laut Änderungsprotokoll zuerst abgelegt hat.
- Den Mailserver der Instanz ändert, wer die Instanz betreibt, nur noch nach der Bestätigung mit
  Passwort und Code, und jeder Betrieb erfährt davon und von jedem neuen Passwort (gefunden in der
  Sicherheitsprüfung, `opengewerk-haustechnik#360`). Über diesen Server geht der Link zu einem neuen
  Passwort; bisher genügte zum Ändern eine Sitzung, und weder die Änderung noch ein zurückgesetztes
  Passwort stand irgendwo, wo ein Betrieb es sah. Jetzt verlangen `PUT` und
  `DELETE /instance/mail-server` die Bestätigung aus `reconfirmation.ts` und verbrauchen sie; der
  Bereich der Instanz fragt sie vor dem Speichern und dem Entfernen. Jede Änderung steht vorher als
  Zeile von `account_mail_server_changes` im Änderungsprotokoll jedes Betriebs, mit Server und
  Absenderadresse vorher und nachher, und geht danach per E-Mail an die Inhaber aller Betriebe, über
  den Mailserver von vorher und nicht über den neuen (`AccountMessages.mailServerChanged`, für
  Anwendungen `authenticationParts({ accountMessages })`). Jedes neue Passwort, über den Link oder
  mit `reset-password`, steht als Zeile von `password_resets` im Protokoll jedes Betriebs des
  Zugangs, mit Zeitpunkt und ohne Link oder Token. Einen Tag nach einem neuen Passwort lassen sich
  keine App und kein Passkey einrichten, damit eine fremde Rücksetzung auffallen kann, bevor ein
  zweiter Faktor sie festigt. Die Handwerkersoftware bekommt beide Tabellen mit der Migration
  `0084_password_resets_and_mail_server_changes`.
- Zurückspielen und Prüfen nehmen nur noch ein Archiv, das diese Instanz geschrieben hat, und die
  Sicherung legt auf dem Ziel nur noch das fertige, verschlüsselte Archiv ab (gefunden in der
  Sicherheitsprüfung, `opengewerk-haustechnik#360`). Bisher prüfte `restore.sh` ein Archiv nur
  gegen das Manifest im Archiv selbst, und `backup.sh` legte die Sicherung unverschlüsselt auf das
  Ziel, bevor age lief, und ließ sie dort, wenn age scheiterte. Jetzt hält jede Sicherung Name und
  SHA-256 ihres Archivs in `archives.sha256` im Volume `backup-status` fest, auf der Instanz und
  nicht auf dem Ziel, dazu in `last.json`; die Prüfsumme kommt aus dem Strom im Container, nicht
  von der Datei auf dem Ziel. `restore.sh` und `verify.sh` lehnen ein Archiv ab, das
  dort nicht mit derselben Prüfsumme steht, und bei gesetztem `BACKUP_AGE_RECIPIENT` jedes
  unverschlüsselte, bevor sie etwas entschlüsseln. Geprüft und gelesen wird dabei eine Kopie im
  Container, nicht die Datei auf dem Ziel. Für eine neue Maschine ohne das Verzeichnis gibt es
  `--skip-origin-check`, das README sagt, wann. Dump und Dateispeicher entstehen im Container mit
  `umask 077`, gepackt und verschlüsselt wird in einem Strom in eine verborgene Datei, die erst am
  Ende ihren Namen bekommt, und bei einem Fehler bleibt auf dem Ziel nichts und im Verzeichnis kein
  Eintrag; das Verzeichnis wird unter einer Sperre geschrieben. Die Archive sind nur noch für ihren
  Besitzer lesbar. Den Dump spielt `opengewerk_owner`
  zurück statt des Superusers, der Dienst `backup` bekommt dafür `OPENGEWERK_OWNER_PASSWORD`, und
  die Köpfe der Audit-Ketten müssen eine UUID und eine Zahl sein, bevor sie in eine Abfrage gehen.
  Sicherungen von vor dem Update stehen nicht im Verzeichnis und spielt nur der Schalter zurück.

## [0.5.0] - 2026-10-04

Die fünfte Fassung bringt, was von Phase 2 gebaut ist, das Fundament in eigenen Paketen und die
Korrekturen aus einer Prüfung dieses Fundaments, darunter vier Sicherheitskorrekturen für 0.1.0 bis
0.4.0.

Aus Phase 2 kommen Fristen, die von selbst entstehen, mit der Wiedervorlage eines Angebots als
erster Art, Push-Nachrichten auf die Geräte, das Änderungsprotokoll im Büro, Passkeys, Tags an
Kunden und Objekten, der Zugang zum Objekt, die PV-Struktur mit dem Scanner für Seriennummern, das
QR-Etikett je Anlage und Artikel und Lieferanten mit der Preiseinheit des Großhandels. Eine Instanz
trägt jetzt mehrere Betriebe, mit einem Wechsel ohne neue Anmeldung und einem eigenen Bereich für
ihre Betreiber. Der Import aus DATANORM 4 ist auf dem Server gebaut und hat noch keinen Bildschirm
(#297).

Mandantentrennung, Anmeldung, Rechte, Abgleich, Änderungsprotokoll, Fristen, Formulare und der
Betrieb liegen jetzt unter `packages/platform/` in eigenen Paketen (ADR 0010), damit OpenGewerk
Haustechnik auf demselben Code steht und eine Korrektur dort jede Anwendung erreicht. Was eine Rolle
darf, steht seitdem in Zeilen des Betriebs und nicht mehr im Code; für Inhaber, Büro und Monteur
bleibt es dasselbe.

Die Sicherheitskorrekturen betreffen die Konfliktliste des Abgleichs, ein Gerät, an dem sich
nacheinander zwei Personen anmelden, das Hochladen einer Datei und das Passwort des Mailservers,
beschrieben unter "Sicherheit" mit ihren Advisories.

Wer 0.4.0 betreibt, aktualisiert mit dem Paket dieser Fassung: die Migrationen 0049 bis 0068 laufen
dabei von selbst, `docker/setup.sh` trägt den Schlüssel für Push in die `.env` ein, und wer die
Instanz eingerichtet hat, ist ihr Betreiber. Auf einem Gerät, das sich mehrere Personen teilen,
sendet vorher jede, was dort noch wartet: ein Vorgang von vor dem Update nennt niemanden und geht an
die erste Person, die sich danach anmeldet.

Phase 2 ist damit nicht abgeschlossen; was fehlt, steht in ihrem Meilenstein. Wie bei den Fassungen
davor fehlen vor dem produktiven Einsatz die fachliche Abnahme der Regelpakete und der Grenzwerte
des Prüfprotokolls (#31) und der Praxistest der E-Rechnung (#133).

### Hinzugefügt

- Die Fristen-Engine (#283), an der die meisten Issues von Phase 2 hängen: Eine Frist entsteht von
  selbst aus ihrer Quelle, erinnert zu ihrem Vorlauf und folgt der Quelle, wenn die sich ändert,
  damit niemand eine Wartung, eine Prüfung oder ein offenes Angebot im Kopf behalten muss. Die
  erste Art ist die Wiedervorlage eines Angebots, das festgeschrieben ist und auf das noch kein
  Beleg folgt: nach 14 Tagen bekommt, wer es festgeschrieben hat, die Aufgabe "Angebot …
  nachfassen", und folgt eine Auftragsbestätigung oder Rechnung, entfällt die Frist. Im Büro
  stehen unter "Fristen" alle nach Fälligkeit, mit eigenem Vorlauf und eigener Person je Frist;
  unter "Einstellungen", "Fristen" setzt der Betrieb Intervall, Vorlauf und Person je Art (Rechte
  `deadline.read` und `deadline.write`, Migration 0049). Die Arten sind Daten, damit die Pakete
  der Gewerke eigene mitbringen. Von ihren vier Aktionen, Aufgabe, E-Mail, Serviceauftrag und
  Statuswechsel, führt die Engine jede genau einmal aus, in derselben Transaktion wie die
  Markierung als erinnert, und erinnert ab sechs Uhr morgens, wie bei einer fälligen Aufgabe.
- Push-Nachrichten auf die Geräte der Leute im Betrieb (#284), damit eine fällige Aufgabe oder eine
  Frist auch dann ankommt, wenn OpenGewerk gerade nicht offen ist. Unter "Konto" im Büro und im Menü
  der Baustelle schaltet jede Person Push auf ihrem Gerät ein, wählt die Anlässe für alle ihre
  Geräte und schickt sich eine Probenachricht. Push ist ein zweiter Kanal im Weg der
  Benachrichtigungen: dieselben Anlässe, dieselbe Entscheidung, wem etwas gesagt wird, und eine
  Nachricht, die nur sagt, was ansteht, ohne Namen und Anschriften. Verschlüsselt nach RFC 8291 und
  signiert nach RFC 8292 ohne zusätzliches Paket, mit dem Schlüssel aus `VAPID_PRIVATE_KEY`, den
  `docker/setup.sh` beim nächsten Start selbst anlegt. Ein Abonnement hängt an der Sitzung des
  Geräts: abgemeldet, auch von einem anderen Gerät aus oder durch ein neues Passwort, bekommt es
  nichts mehr. Die Adresse des Push-Dienstes muss im Internet liegen. Die Aktion `mail` der
  Fristenarten heißt dafür `reminder`, Erinnerung per E-Mail und Push, wie im Konzept.
  Migration 0050, neues Recht `push.write` für alle Rollen.
- Das Änderungsprotokoll im Büro (#285), damit der Inhaber sieht, wer wann was geändert hat, ohne
  an die Datenbank zu gehen. Unter "Einstellungen", "Änderungsprotokoll" stehen die Änderungen des
  Betriebs, die neuesten zuerst und 50 je Abruf, mit Person, Gerät und Weg, gefiltert nach Zeitraum,
  Person und Art des Datensatzes; eine Änderung öffnet sich mit ihren Feldern vorher und nachher, in
  deutschen Namen und lesbaren Werten statt Spaltennamen und Schlüsseln. An Kunde, Objekt, Anlage,
  Auftrag und Beleg führt der Knopf "Änderungen" zum Protokoll dieses Datensatzes und seiner Teile,
  am Kunden also mit den Ansprechpartnern und am Beleg mit den Positionen. "Protokoll prüfen" rechnet
  die Hashkette nach und sagt in einem Satz, ob sie vollständig und unverändert ist oder ab welchem
  Eintrag nicht; die Prüfung vergleicht dafür auch den Kopf der Kette, damit am Ende entfernte
  Einträge auffallen. Neues Recht `audit.read`, nur für den Inhaber, weil das Protokoll alte Werte
  zeigt; das Lesen selbst wird nicht protokolliert. Keine Migration.
- Ein Bereich für die Betreiber der Instanz (#188), weil zwei Einstellungen keinem Betrieb gehören:
  auf einer Instanz mit mehreren Betrieben entschiede sonst jeder Inhaber über alle. Wer die Instanz
  betreibt, erreicht ihn unter dem Namen über "Instanz verwalten", nur mit zweitem Faktor, und findet
  dort die Betriebe der Instanz, die Mailserver im eigenen Netz, die ein Betrieb benutzen darf, die
  Uhrzeit der nächtlichen Sicherung, die Betreiber und ein eigenes Protokoll jeder Änderung. Aus
  einem Betrieb sieht der Bereich nur Namen, Tag der Anlage, Inhaber und die Zahl der Zugänge.
  Betreiber ist das Konto der Ersteinrichtung; auf einer Instanz, die schon läuft, findet Migration
  0051 dieses Konto im Protokoll des ersten Betriebs, und `appoint-operator` benennt einen weiteren
  von der Kommandozeile. Ein Inhaber erreicht den Bereich nicht, nur weil er Inhaber ist.
- Weitere Betriebe auf einer Instanz (#142): Ein Inhaber legt unter "Konto", "Betriebe" einen
  weiteren für sich an und ist dort sofort Inhaber, mit dem zweiten Faktor, den er schon hat (Recht
  `tenant.create`). Für jemand anderen legt ihn ein Betreiber im Bereich der Instanz an, mit einem
  Einladungslink, der die Person zum Inhaber macht, oder auf der Kommandozeile mit `add-tenant`.
  Ein neuer Betrieb startet leer wie nach der Ersteinrichtung und ist vom ersten getrennt wie zwei
  fremde. Für den Namen gilt dieselbe Regel wie bei der Ersteinrichtung und unter "Briefkopf".
- Der Wechsel des Betriebs ohne neue Anmeldung (#242), in der Kopfleiste, im Menü am Telefon und
  unter "Konto", sobald eine Person mehr als einen Betrieb hat. Was im Postausgang des ersten
  Betriebs liegt, geht vor dem Wechsel hinaus oder bleibt in dessen Ablage, und die Arbeit im ersten
  Betrieb endet in dessen Protokoll. Jede Anfrage einer Seite nennt seitdem den Betrieb, in dem sie
  arbeitet: Ein zweiter Tab, der nach einem Wechsel noch im alten Betrieb steht, schickt seinen
  Postausgang nicht in den neuen, sondern lädt neu.
- Passkeys sind zurück (#167, #248), damit sich jemand ohne Passwort anmeldet, mit Fingerabdruck,
  Gesicht oder PIN am Gerät, auf der Baustelle ohne das Telefon aus der Jacke. Unter "Konto" stehen
  die Passkeys des Kontos mit Name, Tag der Registrierung und letzter Benutzung; jeder lässt sich
  umbenennen und nach einer Rückfrage löschen, und das Passwort bleibt dabei. Hinzugefügt wird ein
  Passkey nur nach erneuter Bestätigung mit dem Passwort und, wo eingerichtet, dem Code aus der App,
  nicht allein mit einer bestehenden Sitzung; die Bestätigung gilt zehn Minuten und einen Passkey.
  Angelegt und angemeldet wird nur mit Bestätigung am Gerät, und eine solche Anmeldung zählt als
  zweiter Faktor, auch für den Inhaber und im Bereich der Instanz. Hinzufügen, Umbenennen und
  Löschen stehen im Änderungsprotokoll jedes Betriebs, in dem die Person arbeitet, eine Anmeldung
  mit Passkey an der Anmeldung im Betrieb, und ein neuer Passkey schickt eine E-Mail an das Konto.
  Die Anmeldung zeigt unter "oder" den Knopf "Mit Passkey anmelden". Seit dem 23.09.2026 waren
  Passkeys abgeschaltet (GHSA-jghx-6wmh-mpcj), weil jede Sitzung ohne Bestätigung einen
  registrieren konnte, eine Anmeldung damit keinen zweiten Faktor verlangte und niemand seine
  Passkeys sah. Migration 0052 löscht deshalb jeden Passkey, der noch aus dieser Zeit stammt: er
  wurde nie bestätigt, stand in keinem Protokoll und würde sonst wieder anmelden. Das Passwort
  meldet weiter an, und ein Passkey lässt sich neu hinzufügen.
- Tags an Kunden und Objekten (#314), damit der Betrieb seine Kunden nach dem ordnet, was er selbst
  unterscheidet, etwa Gewerk, Region oder Vertrag, und die Kundenliste danach filtert. Ein Tag
  entsteht unter "Einstellungen", "Tags" oder im Formular eines Kunden oder Objekts, wo ein Feld
  einen vorhandenen Tag findet oder einen neuen anlegt; unter "Einstellungen" wird er umbenannt und
  nach einer Rückfrage gelöscht, und dann verschwindet er von jedem Kunden und Objekt. Ein Name
  steht je Betrieb einmal, gleich in welcher Schreibung. Die Kundenliste zeigt die Tags neben dem
  Namen, findet einen Kunden auch über sie und filtert nach einem Tag zusammen mit den Chips; neben
  den Arten stehen die Chips Bestandskunde und Neukunde, die aus den Aufträgen folgen: Bestandskunde
  ist, wer einen abgeschlossenen Auftrag hat. Die Akte eines Kunden sagt das neben der Art; beides
  zeigt nur ein Gerät, das alle Aufträge des Betriebs hält. Tags pflegt, wer Kunden ändern darf, also
  auch das Büro; ein Gerät bekommt sie über den Abgleich und schreibt keine, und ein gelöschter
  Kunde oder ein gelöschtes Objekt nimmt seine Tags mit. Ein Name mit den erlaubten 40 Zeichen
  kürzt sich in seiner Pille, statt am Telefon über den Rand zu laufen, und die Beispieldaten der
  Vorschau tragen einen an jedem Kunden und Objekt, damit die Prüfung der Breiten ihn misst, auch in
  den Formularen. Migration 0053.
- Der Zugang zum Objekt (#286), damit der Code des Schlüsseltresors oder der Alarmanlage dort steht,
  wo er gebraucht wird, und nicht auf einem Zettel im Auto. Inhaber und Büro tragen unter einem
  Objekt jeden Zugang mit Bezeichnung, Wert und Hinweis ein (Recht `site.access`). Der Wert liegt
  versiegelt in `secrets`, gebunden an Betrieb und Eintrag, und steht nie im Änderungsprotokoll, das
  nur nennt, dass einer gesetzt wurde. Inhaber und Büro sehen ihn auf Klick über die Route und mit
  Verbindung, auch auf der Baustelle, und jedes Anzeigen wird festgehalten; auf ihrem Gerät liegt
  keiner, gleich was eine Anfrage verlangt. Auf dem Gerät eines Monteurs liegt der Wert, solange er
  einem offenen Auftrag am Objekt zugeordnet ist, damit er auch ohne Netz vor der Tür steht. Die
  Karte "Zugang zum Objekt" steht nur an einem offenen Auftrag, ein Anzeigen dort wird erst im
  Postausgang festgehalten und dann gezeigt, und zwei schnelle Klicks ergeben ein Anzeigen. Welchem
  Gerät ein Abruf welchen Stand eines Werts gab, steht einmal in `site_access_deliveries` und im
  Änderungsprotokoll; daran misst der Server ein Anzeigen vom Gerät, das den gezeigten Stand nennt,
  gleich ob der Auftrag inzwischen umgezogen, lange abgeschlossen oder der Zugang gelöscht ist. Das
  Gerät ist das der Sitzung, und eine Sitzung ohne Gerät bekommt keinen Wert. Nach dem Abschluss
  verschwindet der Zugang vom Gerät, ein gelöschtes Objekt nimmt seine Zugänge samt Wert mit, und
  ein gezeigter Wert, der sich inzwischen geändert hat, wird wieder verdeckt. Ändert sich
  `SESSION_SECRET`, sagt die Karte, dass ein Wert nicht mehr lesbar ist, statt zu scheitern.
  Migrationen 0054 und 0055.
- Die PV-Struktur unter einer PV-Anlage (#300), damit Stringplan, Komponentenliste und später das
  Protokoll nach VDE-AR-N 4105 aus dem entstehen, was erfasst ist, und nicht aus einer Tabelle
  daneben. Im Büro hat eine PV-Anlage ihre Wechselrichter, wo ein Zählerschrank seine Verteiler
  hat, mit ihrer Leistung in kWp und der Summe ihrer Wechselrichter, und "Anlagenstruktur öffnen"
  führt in einen Baum aus Wechselrichtern und Strings: Wechselrichter mit Hersteller, Modell,
  Seriennummer, Nennleistung und MPP-Eingängen, Strings mit MPP-Eingang, Ausrichtung und Neigung,
  und an jedem String seine Module mit Leistung und Seriennummer. Module entstehen bis zu hundert
  auf einmal, mit Hersteller, Modell und Leistung der Module, die schon am String stehen; die
  Seriennummer steht in der Liste, und wo sie fehlt, sagt die Liste es. Auf der Baustelle zeigt die
  Karte "Anlage" eines Auftrags an einer PV-Anlage ihre Leistung und ihre Wechselrichter, und ein
  Monteur trägt ohne Netz einen Wechselrichter, einen String oder eine Reihe Module nach. Speicher,
  Zähler und Wallbox bleiben eigene Anlagen am Objekt und sagen unter "Bearbeiten", zu welcher
  PV-Anlage sie gehören und an welchem Wechselrichter sie hängen; die PV-Anlage listet sie unter
  "Dazu gehören", ein Wechselrichter unter "Daran angeschlossen". Löschen nimmt mit, was darunter
  hängt, auch unter einer PV-Anlage und einem Wechselrichter, und eine PV-Anlage, die gelöscht, zu
  etwas anderem oder an ein anderes Objekt verlegt wird, lässt los, was zu ihr gehörte. Die
  Seriennummern der Module liest ein Monteur auf der Baustelle mit der Kamera vom Etikett, als
  Strichcode oder QR-Code und der Reihe nach für jedes Modul ohne Nummer, auch ohne Netz; wo kein
  Etikett zu lesen ist, tippt er sie ab. Leistungen stehen in ganzen Watt. Migration 0056.
- Das QR-Etikett je Anlage (#308), ein Aufkleber im Zählerschrank oder am Wechselrichter, dessen
  Scan die Anlage öffnet, statt dass jemand im Keller nach Kunde und Objekt sucht. Im Büro trägt
  jede Anlage unter ihren Angaben die Karte "QR-Etikett": anlegen, als PDF drucken, für einen
  Etikettendrucker mit 62 × 29 mm oder einen Bogen A4 mit 24 Feldern ab dem ersten freien, und
  sperren, wenn ein Etikett verloren geht oder an der falschen Anlage klebt. Das Etikett trägt die
  Adresse der Instanz mit einem zufälligen Code und nicht die Kennung der Anlage, damit niemand
  aus einer Adresse die nächste errät; je Anlage gilt höchstens eines, und ein gesperrtes öffnet
  nichts mehr. Auf der Baustelle liest der neue Reiter "Scannen" das Etikett und öffnet die
  Anlage mit ihren Verteilern, Wechselrichtern und Aufträgen, auch ohne Netz, wenn sie auf dem
  Gerät liegt, und sagt sonst, warum nicht. Die Kamera eines Telefons öffnet dieselbe Adresse im
  Browser: angemeldet die Anlage, sonst die Anmeldung mit einem Satz, was danach kommt. Den Code
  liest die App unabhängig vom Host, ein Umzug der Instanz lässt gedruckte Etiketten also in der
  App gelten. Migration 0057.
- Artikel und Lieferanten (#296, erster Teil), damit das Material nicht in jedem Beleg neu getippt
  wird und der DATANORM-Import, das Lager und der Lieferschein etwas haben, woran sie hängen. Im Büro
  stehen unter "Material" die Artikel, mit eigener Nummer, EAN mit geprüfter Prüfziffer, Einheit,
  Warengruppe und Beschreibung, und ihren Verkaufspreisen je ab einem Tag: ein neuer Preis löst den
  alten zum Tag ab und ändert keinen Beleg, der den Artikel schon hat. Die Liste sucht und blättert
  auf dem Server, weil ein Katalog aus DATANORM leicht hunderttausend Artikel hat. Lieferanten sind
  Stammdaten wie Kunden, mit Anschrift, der eigenen Kundennummer dort und Ansprechpartnern, und
  liegen auf jedem Gerät; am Artikel steht je Lieferant seine Artikelnummer und der Einkaufspreis ab
  einem Tag, den nur Inhaber und Büro sehen, so entschieden von Moritz am 27.09.2026. Auf den Geräten
  liegen die Artikel, die der Betrieb als häufig markiert, mit ihren Preisen. Die Übernahme eines
  Artikels in eine Position und in den Regiebericht kommt im zweiten Teil. Neue Rechte
  `article.read`, `supplier.read` für alle Rollen und `article.write`, `supplier.write`,
  `purchase.read`, `purchase.write` für Inhaber und Büro, Migration 0058.
- Artikel in Positionen und im Regiebericht (#296, zweiter Teil), damit Material nicht mehr getippt
  wird. Im Büro sucht "Position aus Artikel" neben dem Textbaustein im ganzen Katalog und
  übernimmt Bezeichnung, Beschreibung, Einheit und den Verkaufspreis am Belegdatum; danach gehört
  der Text der Position, und sie merkt sich nur, aus welchem Artikel sie kam. Auf der Baustelle
  sucht "Material eintragen" mit Netz im Katalog und ohne Netz in den Artikeln auf dem Gerät: den
  häufigen und denen, die eine Position in den letzten 90 Tagen genommen hat. Eine Rechnung aus
  einem Regiebericht gibt einer Position aus einem Artikel den Verkaufspreis ihres eigenen Datums,
  weil der Bericht keine Preise trägt. Migration 0059.
- Die Preiseinheit an Positionen (#456, erster Teil), damit Material zu Großhandelspreisen richtig
  rechnet: ein Einzelpreis gilt je 1, 10, 100 oder 1000 Einheiten, wie der Großhandel Kabel je
  100 m und Kabelbinder je 100 Stück auszeichnet. Bisher galt jeder Preis je Einheit und rundete
  auf den Cent, aus 3,50 € je 100 Stück wurden 0,04 € je Stück, 14 % zu viel. Im Büro steht
  "Preis je" neben dem Einzelpreis, außer bei einer Pauschale; gedruckt steht "je 100 Stk." unter
  dem Einzelpreis, in der E-Rechnung die Basismenge des Preises (BT-149). Folgebeleg, Storno und
  der Abgleich nehmen sie mit, ein Gerät einer älteren Fassung schickt keine und bekommt eins.
  Migration 0060, Fassung 13 des eingefrorenen Stands.
- Die Preiseinheit an Verkaufs- und Einkaufspreisen der Artikel (#456, zweiter Teil), damit ein
  Preis des Großhandels je 100 Stück ohne Rundung ankommt. Das Formular eines Preises fragt "Preis
  je" und beginnt bei der Preiseinheit des jüngsten Preises, damit aus einem Preis je 100 nicht aus
  Versehen einer je Stück wird. Die Listen nennen "je 100 Stk." unter einem solchen Preis, und eine
  Position aus einem Artikel übernimmt die Preiseinheit mit dem Preis, im Büro wie in der Rechnung
  aus einem Regiebericht. Dort nur, solange die Position noch in der Einheit des Artikels zählt:
  ein Preis je Meter sagt nichts über Stück, und das Büro preist die Position dann selbst. Der
  niedrigste Einkaufspreis an einem Artikel wird je Einheit verglichen, 2,10 € je 100 Stück ist
  billiger als 0,03 € je Stück. Eine Pauschale hat auch als Artikel keine Preiseinheit, und ein
  Artikel mit einem Preis je 100 wird erst eine Pauschale, wenn dieser Preis entfernt ist.
  Migration 0061.
- Der Import aus DATANORM 4 (#297), serverseitig, damit ein Betrieb den Katalog seines Großhändlers
  nicht Artikel für Artikel abtippen muss. Die Dateien einer Lieferung, einzeln oder als ZIP, gehen
  wie jede Datei hoch und werden unter `POST /suppliers/:id/imports` genannt; gelesen wird im
  Hintergrund, in CP850, Windows-1252 oder UTF-8, und heraus kommt eine Vorschau mit neuen, über die
  EAN verknüpften, geänderten und entfernten Artikeln, Beispielen und den Zeilen, die nicht zu lesen
  waren. Einen Artikel, den der Lieferant schon führt, findet der Import an dessen Nummer und ändert
  nur Preise und Rabattgruppe, nie die Texte des Betriebs; ist die Nummer eines neuen Artikels
  vergeben, hängt er das Kürzel des Lieferanten an. Der Listenpreis wird der Listenpreis des
  Lieferanten und auf Wunsch der Verkaufspreis, ein Nettopreis der Einkaufspreis, gültig ab dem Tag
  der Dateien und nie rückwirkend; ein Löschsatz nimmt dem Artikel nur den Lieferanten. Übernommen
  wird ganz oder gar nicht, im Hintergrund mit Fortschritt, und das Änderungsprotokoll hält einen
  Import als einen Eintrag fest, weil ein Katalog Feld für Feld Millionen Einträge wären
  (entschieden von Moritz am 28.09.2026); die Dateien bleiben gespeichert und belegen jeden Wert.
  Die Nummern des Abgleichs holt sich die Übernahme erst am Ende am Stück, damit Geräte und Büro
  während eines langen Imports nicht warten. Neu sind die Listenpreise je Lieferant, die Rabattgruppe
  an der Verknüpfung und das Kürzel des Lieferanten (Migration 0062). Die Oberfläche folgt in einem
  eigenen Pull Request.
- Die README verlinkt das Subreddit r/OpenGewerk neben dem Discord-Server. Es ist für den
  Austausch unter Betrieben gedacht, Erfahrungen und Vergleiche, die im Chat untergehen würden

### Geändert

- ADR 0010 legt fest, wie eine weitere Anwendung das Fundament bezieht: Mandantentrennung,
  Anmeldung, Rechte, Abgleich, Audit-Log und die Engines werden unter `packages/platform/` in
  eigene Pakete herausgelöst, Fachliches kommt über Register, und OpenGewerk Haustechnik bindet
  einen festen Stand davon als Git-Submodul ein, statt den Code abzuschreiben. So gibt es eine
  Fassung des Fundaments, und eine Sicherheitskorrektur erreicht jede Anwendung. Herausgelöst
  wird in Raten; die Handwerkersoftware bleibt dabei in jedem Schritt, wie sie ist. ADR 0001
  und ADR 0009 tragen den Zeiger `amended-by: 0010`.
- Inhaber und Büro haben auf der Baustelle die Werte der Zugänge von offenen Aufträgen, denen sie
  selbst zugeordnet sind, auch ohne Netz, wie ein Monteur (#447). Wer als Inhaber selbst
  hinausfährt, stand im Keller bisher ohne den Code da, denn Inhaber und Büro sahen einen Wert nur
  mit Verbindung. Jeden anderen Wert zeigt weiter die Route, die jedes Anzeigen festhält.
- Die Prüfung "Breiten und Auflösungen" drückt auf jeder Seite, die einen Knopf "Bearbeiten"
  hat, diesen Knopf und misst das Formular dahinter als eigene Art von Seite, in jeder Stufe der
  Breite neu geöffnet. Sie folgt nur Links, und die Formulare von Kunde und Objekt, in denen sich
  Tags entfernen lassen, erreicht kein Link. Ein Datum in einer Adresse zählt dabei wie eine
  Kennung als eine Art von Seite: bis dahin war jedes Datum der Zeiterfassung eine eigene, der
  Rundgang lief Tag für Tag zurück bis an seine Grenze von 120 Arten und maß rund neunzig Tage in
  jeder Breite.
- `MAIL_INTERNAL_HOSTS` in der `.env` wird beim nächsten Start einmal in die Einstellungen der
  Instanz übernommen, neben dem, was dort schon steht, damit ein Update keinen Mailserver abschaltet;
  danach entscheidet der Bereich der Instanz, und ein späterer Wert in der `.env` ändert nichts. Die
  nächtliche Sicherung liest ihre Uhrzeit aus den Einstellungen, 02:30 bleibt die Vorgabe, und
  "Sicherung" im Büro nennt die eingestellte Zeit.
- Im Änderungsprotokoll eines Betriebs stehen Abmeldung, abgemeldetes Gerät und Wechsel in einen
  anderen Betrieb in Worten statt als Schlüssel, und der Zeitpunkt einer geöffneten Änderung ist fett
  wie auf den Tafeln.

- Die Feature-Gliederung (v2.24) trägt die Entscheidungen vor dem Bau von Phase 2 ein, getroffen
  von Moritz am 27.09.2026 aus den Abschnitten "Zu klären vor dem Bau" der Issues #283 bis #319 und
  #433, damit gebaut wird, was im Konzept steht, und nicht, was ein Issue offen ließ. Zwei Punkte
  ändern den Umfang: Termine kommen über ein Kalender-Abo je Person statt über CalDAV in den
  eigenen Kalender, damit OpenGewerk keine Zugangsdaten fremder Kalender hält, und das
  E-Check-Protokoll heißt "Prüfung der Elektroinstallation", weil E-CHECK eine Marke des ZVEH ist.
- better-auth steht auf 1.7.6, der neuesten Fassung, vorher 1.7.5; die Pakete für Passkeys (#167)
  verlangen sie, und jede Abhängigkeit steht auf ihrer neuesten Fassung.
- `@better-auth/utils` steht auf 0.4.2 statt 0.5.0 und ist jetzt eine Abhängigkeit des Servers,
  keine der Tests mehr. `@better-auth/passkey` 1.7.6 verlangt genau diese Fassung, dieselbe, mit
  der better-auth die Codes aus der App prüft; mit 0.5.0 hätte pnpm eine zweite Kopie von
  better-auths Kern angelegt.
- Ein zweiter Faktor heißt überall "Authenticator-App oder Passkey": unter "Zugänge", in der Liste
  der Betreiber und auf der Kommandozeile zählt ein Konto mit Passkey als eingerichtet, und die
  Meldung zur Pflicht nennt beide Wege (#167).
- Zwei Routen von better-auth sind abgeschaltet, die niemand benutzt: die Liste der Sitzungen, die
  mit den Tokens aller Sitzungen des Kontos antwortete, und die eigenen Routen des Passkey-Plugins
  für Liste, Umbenennen und Löschen, die das Änderungsprotokoll der Betriebe übergangen hätten. Die
  Geräte eines Kontos stehen weiter unter "Konto". better-auths Prüfung, ob eine Sitzung jünger als
  ein Tag ist, fällt weg; wo sie galt, beim Hinzufügen eines Passkeys, steht die erneute
  Bestätigung.
- Die Web-Tests fragen kein echtes Netz mehr (#440). Eine Abfrage, die nach dem Ende ihres Tests
  noch lief, ging bisher an `http://localhost:3000`, und jeder Lauf schrieb Dutzende
  `ECONNREFUSED` ins Protokoll, zwischen denen ein echter Fehler leicht unterging. Seitdem lehnt
  `fetch` außerhalb eines Tests ab wie ein Netz, das nicht da ist.
- Das Fundament hat sein erstes eigenes Paket, `@opengewerk/platform-domain` unter
  `packages/platform/domain` (ADR 0010). Dorthin ziehen die Teile von `domain`, die keine
  Fachlichkeit kennen: die Kennungen mit ihrer Marke, die Spalten eines Datensatzes im Abgleich,
  der Eintrag des Audit-Logs, die gespeicherte Datei, die Angaben zu Passkey, Mailserver und
  Sicherung, die Regel-Engine und der Vorgang, den ein Gerät schickt. `@opengewerk/domain`
  exportiert sie weiter, Server und Oberfläche ändern sich nicht, und am Verhalten ändert sich
  nichts. Damit eine weitere Anwendung das Fundament einbinden kann, ohne die Handwerkersoftware
  mitzunehmen, hängt es von keinem ihrer Pakete ab; eine Lint-Regel sagt das im Editor, und ein
  Test liest dafür die `package.json` des Pakets.
- Die Regeln der Lint-Konfiguration stehen in `eslint.shared.js`, getrennt von der Angabe, wo
  die Pakete dieses Repositorys liegen. Eine weitere Anwendung, die das Fundament einbindet
  (ADR 0010), baut ihre Konfiguration aus denselben Bausteinen, statt die Regeln abzuschreiben;
  für die Handwerkersoftware ergibt sich für jede Datei dieselbe Konfiguration wie zuvor. Dazu
  nennt `turbo.json` die Konfigurationsdateien an der Wurzel als Abhängigkeit jeder Aufgabe:
  bisher blieb ein Lint-Ergebnis im lokalen Zwischenspeicher gültig, wenn sich nur die Regeln
  geändert hatten.
- Das Fundament hat sein zweites Paket, `@opengewerk/platform-server` unter
  `packages/platform/server` (ADR 0010). Dorthin ziehen der Datenbankzugriff unter einem
  Mandanten, der Migrationslauf mit seinen Prüfungen, das Lesen der Konfiguration beim Start,
  die Bausteine für Spalten und Policies, das Lesen der Verweise aus den Fremdschlüsseln, die
  Übersetzung von Datenbankfehlern in Antworten, der Einrichtungscode, die Prüfung von
  Mailadressen und Web-Push. Was nur eine Anwendung weiß, gibt sie hinein: ihren Namen, ihren
  Port und die Variable ihrer Fassung für die Sätze der Konfiguration, den Ordner ihrer
  Migrationen, die Namen ihrer Datensätze für den Satz über einen fehlenden Verweis, die
  Fehlerklassen ihrer eigenen Trigger. Die Handwerkersoftware bindet das an den Stellen, an
  denen die Dateien bisher lagen; am Verhalten ändert sich nichts, und `drizzle-kit` findet am
  Schema keine Änderung. Die Testhilfen für die Datenbank kommen als eigener Einstieg
  `@opengewerk/platform-server/testing`, damit eine weitere Anwendung ihre Migrationen auf
  demselben Weg prüft: als Eigentümer der Tabellen und nie als Superuser.
- Die Tests des Fundaments, die eine Datenbank brauchen, laufen vor denen des Servers und nie
  daneben, festgelegt in `turbo.json`: beide leeren dieselbe Testdatenbank. `pnpm run preview`
  und der CI-Job der E-Rechnung bauen vorher alles, wovon der Server abhängt, nicht mehr nur
  `domain`.
- Das Fundament bringt mit, woraus die erste Migration einer weiteren Anwendung entsteht
  (ADR 0010, Punkt 9), damit sie nicht aus 63 Migrationen abgeschrieben wird. Die Tabellen für
  Mandanten, Konten und Sitzungen, Zugehörigkeiten und Einladungen, Audit-Log und Abgleich liegen
  als Schema-Module in `@opengewerk/platform-server` (Einstieg `/schema`). Was `drizzle-kit`
  nicht schreibt, liegt als SQL-Dateien unter `packages/platform/server/sql`: die Rolle der
  Anwendung, die Funktionen und Trigger des Audit-Logs, des Abgleichs und der Ersteinrichtung.
  Der Einstieg `/migration` setzt sie um die erste Migration einer Anwendung, gibt jeder Tabelle
  `FORCE`, ihre Rechte und ihre Trigger und schreibt die Rücknahme dazu. Für die
  Handwerkersoftware ändert sich nichts: keine neue Migration, keine geänderte, und `drizzle-kit`
  findet an ihrem Schema keine Änderung. Dass die Bausteine sagen, was ihre Migrationen
  hinterlassen haben, hält ein neuer Test am Katalog der Datenbank fest: Spalten, Schlüssel,
  Policies, Rechte, Trigger, Enums und Funktionen samt der Frage, wer sie aufrufen darf. Weicht
  etwas ab, ist der Baustein falsch und nicht die Migration, denn die ist auf einer Installation
  gelaufen. Die Rollen einer Zugehörigkeit und einer Einladung sind im Fundament Zeichenketten;
  welche es gibt, bleibt die Liste der Anwendung.
- Die Testdatenbank aus `docker/compose.test.yaml` trägt einen eigenen Compose-Projektnamen,
  `opengewerk-test`. Ohne ihn heißt das Projekt nach seinem Ordner, also `docker`, wie bei jedem
  Repository, das seine Dateien so ablegt, und das Starten der Testdatenbank eines zweiten
  Repositorys ersetzte diesen Container kommentarlos; so geschehen mit der von OpenGewerk
  Haustechnik. Wer den Container schon unter dem alten Projekt laufen hat, entfernt ihn einmal
  mit `docker rm -f opengewerk-test-db`, sonst meldet der nächste Start, der Name sei vergeben.
- Die Katalogfragen zur Mandantentrennung sind Teil von `@opengewerk/platform-server/testing`,
  damit jede Anwendung sie über ihre eigene Datenbank stellt, statt sie abzuschreiben: jede
  Tabelle mit `FORCE`, Policy und Recht, jede Policy mit dem einen erlaubten Vergleich, jeder
  Schlüssel zwischen zwei Tabellen eines Mandanten über den Mandanten, der Audit-Trigger an jeder
  Tabelle eines Mandanten und die eingefrorenen Spalten eines Audit-Eintrags. Die Tests der
  Handwerkersoftware fragen seitdem dort. Dabei ist eine Ausnahme weggefallen, die nichts
  entschuldigte: die offene Policy der Ersteinrichtung an `tenants` stand auf der Liste der
  erlaubten Policies, obwohl die restriktive Policy daneben sie einzäunt. Auf der Liste wäre sie
  auch dann durchgegangen, wenn eine Migration den Zaun entfernt hätte; jetzt wird der Test dann
  rot.
- Was zwischen einer Anfrage und einer Route steht, gehört zum Fundament
  (`@opengewerk/platform-server`, ADR 0010), damit eine weitere Anwendung es nicht nachbaut: der
  Guard, der klärt, wer fragt und ob er darf, die Identität einer Anfrage, die Prüfung von
  Herkunft und Inhaltstyp, die Sicherheits-Header mit der Content-Security-Policy, die Adresse
  eines Clients hinter einem Proxy, die geschlossene Instanz und die Frage, ob eine Adresse im
  Internet liegt. Der Guard kennt den Mechanismus. Was ein Recht ist, wer es hat, wer die Instanz
  betreibt und was eine Ablehnung in den Worten der Anwendung sagt, gibt die Anwendung hinein; die
  Handwerkersoftware bindet das in `api/authorization.ts`, und an ihrem Verhalten ändert sich
  nichts. Im Fundament prüft ein Test den Guard an einer Anwendung, die niemandem gehört, mit zwei
  Rechten und einer Route jeder Art. Der Gang über alle Routen eines Moduls, der eine Route ohne
  Recht findet, und die Identität aus einem Kopf für Tests kommen aus
  `@opengewerk/platform-server/testing`.
- Die Anmeldung gehört zum Fundament (`@opengewerk/platform-server`, ADR 0010), wie sie ist: Konten
  mit Passwort, zweitem Faktor und Passkeys, die erneute Bestätigung vor einem neuen Passkey,
  Sitzungen je Gerät, die Wahl des Mandanten, die Ersteinrichtung mit Einrichtungscode, das
  Einlösen eines Einmal-Links und die Befehle `add-staff` und `reset-password`. In diesem Teil
  lagen alle fünf bisher veröffentlichten Advisories, und eine weitere Anwendung soll ihn nicht
  abschreiben. Was eine Anwendung nennt, kommt als Argument herein: ihr Name, wie er in der
  Authenticator-App und in der Abfrage eines Passkeys steht, ihre Rollen, die Rolle, die das erste
  Konto bekommt, welche Rollen einen zweiten Faktor brauchen, die Regel für den Namen eines
  Mandanten und die Sätze, die einen Mandanten oder eine Rolle beim Namen nennen. Wie eine Mail zum
  neuen Passwort oder zu einem neuen Passkey hinausgeht, bleibt bei der Anwendung; das Fundament
  sagt nur, wann sie fällig ist. Die Handwerkersoftware bindet das in `authentication/access.ts`,
  und an ihrem Verhalten ändert sich nichts, bis zum Wortlaut der Befehle. Die Variable, aus der ein
  Befehl im Skript ein Passwort liest, nennt die Anwendung; hier bleibt es `OPENGEWERK_PASSWORD`.
  Die Tests ziehen mit um und laufen im Fundament mit einer Anwendung, die niemandem gehört, über
  einer Datenbank, die nichts als das Fundament trägt: 116 Tests zu Anmeldung, Passkeys, Passwort,
  Ersteinrichtung, Einmal-Link und Befehlen. Bei der Handwerkersoftware bleibt, was ihre Kunden,
  ihre Mails und den Bereich der Instanz braucht. Ein Test im Fundament hält fest, dass dort weder
  ein Produktname noch eine Rolle als Literal steht. Der Authenticator für Passkeys, den die Tests
  benutzen, kommt aus `@opengewerk/platform-server/testing`.
- Wer in einem Mandanten arbeitet, gehört zum Fundament (`@opengewerk/platform-server`, ADR 0010):
  die Liste der Leute, die Einladung mit Einmal-Link, das Ändern der Rollen, das Sperren mit
  sofortiger Wirkung, die Geräte einer Person und die Weigerung, einem Mandanten die letzte Person
  zu nehmen, die ihn führt. Damit ist die Anmeldung dort vollständig, und eine weitere Anwendung
  bekommt die Verwaltung ihrer Zugänge, ohne sie abzuschreiben. Die Routen unter `/staff` fragen
  nach zwei Rechten, die das Fundament selbst nennt, `membership.read` und `membership.write`; eine
  Anwendung führt beide in ihrem Katalog und sagt, welche ihrer Rollen sie hält. Welche es gibt und
  welche einen Mandanten führt, kommt weiter aus den Regeln der Anwendung, und vier Sätze, die einen
  Mandanten oder diese Rolle nennen, bringt sie als ganze Sätze mit. Wie eine Einladung per E-Mail
  hinausgeht, bleibt bei der Anwendung: das Fundament fragt, ob der Mandant verschicken kann, bevor
  es die Einladung schreibt, übergibt sie danach und liest, wie die Nachricht steht. Die
  Handwerkersoftware bindet das an ihren Postausgang, und an ihrem Verhalten ändert sich nichts.
  Die Kennungen von Zugehörigkeit, Einladung und Sitzung im Mandanten und die Gültigkeit eines
  Links stehen in `@opengewerk/platform-domain`. Die Tests ziehen mit um und laufen im Fundament mit
  der Anwendung, die niemandem gehört; sie hat dafür eine dritte Rolle bekommen. Dazu kommt, was
  bisher nicht gemessen war: Wer gesperrt ist, zählt nicht als jemand, der führt. Eine Sitzung
  derselben Person im Mandanten nebenan ist weder zu sehen noch zu beenden, auch nicht beim Namen
  genannt. Eine Einladung sieht und widerruft nur der Mandant, der sie gemacht hat, und eine zweite
  an dieselbe Adresse zieht die erste zurück. Bei der Handwerkersoftware bleibt, was nur sie falsch
  machen kann: dass allein der Inhaber die Zugänge erreicht, dass ihre Rollen öffnen, was sie hier
  öffnen, und dass eine Ablehnung von Betrieb und Inhaber spricht.
- Was jemand in einem Betrieb darf, steht nicht mehr im Code, sondern in Zeilen des Betriebs (ADR
  0010, `opengewerk-haustechnik#8`). Die Tabelle `tenant_roles` führt je Rolle den Schlüssel, den
  eine Zugehörigkeit nennt, die Bezeichnung, die Rechte und zwei Angaben, die keine Rechte sind: ob
  die Rolle den Betrieb führt und ob sie einen zweiten Faktor verlangt. Eine weitere Anwendung hat
  andere Rechte und andere Rollen, und ein Mandant soll später eigene Rollen anlegen; beides geht
  nicht mit einer Liste im Code. Inhaber, Büro und Monteur sind die Zeilen, mit denen ein Betrieb
  beginnt. Migration 0063 legt sie für jeden bestehenden Betrieb an, Recht für Recht wie bisher,
  sodass jede Person nach dem Update darf, was sie davor durfte. Zwei Tests halten das fest: einer
  hält die Zeilen eines Betriebs von vor der Migration gegen die Rollen im Code, alle drei Rollen
  gegen alle Rechte, der andere fragt die Sitzung jeder Rolle nach jedem Recht und prüft, dass ein
  Betrieb seine Zeilen hat, gleich ob ihn die Ersteinrichtung, ein weiterer Betrieb des Inhabers,
  der Bereich der Instanz oder die Kommandozeile anlegt. Die Identität einer Anfrage trägt die
  Rechte, zu denen sich die Rollen ihrer Zugehörigkeit in diesem Moment addieren, und Guard,
  Abgleich und Routen fragen nur noch diese. Die letzte Leitung und die Pflicht zum zweiten Faktor
  hängen an den Angaben der Rolle und an keinem Recht, das eine Rolle verlieren könnte; wer führt,
  verwaltet die Zugänge, was immer die Zeile sagt. Eine Änderung an den Rechten einer Rolle steht
  damit im Änderungsprotokoll des Betriebs, auch wenn ein Update sie bringt: ein neues Recht für
  eine der drei Rollen ist von jetzt an eine Migration, die es in die Zeilen schreibt. Die Anwendung
  darf die Tabelle lesen und beim Anlegen eines Betriebs füllen; ändern und löschen darf sie nichts,
  solange es keine eigenen Rollen gibt. Im Fundament kommen dafür `rightsCatalogue` und
  `RoleDefinition` in `@opengewerk/platform-domain` dazu, `AccessRules` nennt den Katalog und die
  mitgelieferten Rollen statt einer Rollenliste, und `writeRoles` schreibt sie an jeder Stelle, an
  der ein Mandant entsteht. `add-staff` prüft gegen die Rollen, die der Betrieb hat, und sagt bei
  einer unbekannten Kennung, dass es den Betrieb nicht gibt, statt mit einem Fehler der Datenbank zu
  enden. Beim Start bekommt ein Betrieb ohne eine einzige Rolle die drei mitgelieferten
  (`completeRoles`): zwischen Migration und Start läuft bei einem Update die Fassung davor weiter,
  und ein Betrieb, den sie in diesem Moment anlegt, hätte sonst keine und niemanden, der in ihm
  etwas darf. Wer den Betrieb führt, wird überall an derselben Angabe erkannt (`leadsItsTenant`):
  beim Zählen der letzten Leitung und bei der Frist, für die sonst niemand einsteht und die bisher
  nach dem Namen der Rolle `owner` fragte.
- Die Oberfläche fragt die Rechte, die der Server aus den Zeilen des Betriebs auflöst, und nicht
  mehr die drei Rollen im Code (ADR 0010, `opengewerk-haustechnik#8`). Ein Bildschirm, der eine
  Liste im Code fragte, böte weiter an, was der Server ablehnt, sobald ein Betrieb ändert, was eine
  Rolle darf. `GET /auth/tenants` nennt deshalb je Betrieb neben den Schlüsseln der Rollen ihre
  Namen im Betrieb, die Rechte, zu denen sie sich dort addieren, und ob eine von ihnen einen zweiten
  Faktor verlangt, aufgelöst wie die Identität einer Anfrage. Danach richten sich die Navigation und
  jeder Knopf hinter einem Recht, das Tor vor der Wahl des Betriebs und die Namen der Rollen in
  Kopfzeile, Betriebswahl und Konto. Der Bildschirm "Zugänge" bietet die Rollen an, die der Betrieb
  hat (`GET /staff/roles`, nur für die Leitung), mit ihren Namen und dem Hinweis auf den zweiten
  Faktor aus der Zeile der Rolle; ein Schlüssel ohne Rolle wird gezeigt und bei der nächsten
  Änderung weggelassen, die der Server sonst ganz ablehnte. Ein Gerät, das diese Fassung ohne Netz
  übernimmt, hat noch die Liste der Fassung davor, ohne Rechte. Sie wird einmal über die drei
  mitgelieferten Rollen gelesen, bis der Server antwortet, sonst zeigte die Baustelle im Keller
  wieder keine Aufgabe und kein Foto (#184). Das Änderungsprotokoll schreibt die Rechte einer Rolle
  in Worten. `rolesAllow`, `requiresSecondFactor` und `secondFactorRoles` in `@opengewerk/domain`
  entfallen, `TenantChoice` in `@opengewerk/platform-domain` ist die eine Form der Antwort für
  Server und Oberfläche.
- Versiegelte Zugangsdaten, Einstellungen mit Gültigkeitszeitraum und Nummernkreise gehören zum
  Fundament (`@opengewerk/platform-server`, ADR 0010, `opengewerk-haustechnik#9`), damit eine
  weitere Anwendung sie nicht nachbaut. Alle drei sind Tabellen, deren Aufzählung in der Datenbank
  die Liste einer Anwendung ist: was versiegelt wird, welche Einstellungen ein Mandant hat und in
  welcher Einheit sie zählen, welche Kreise es gibt. Im Fundament sind sie deshalb Funktionen, die
  aus der Liste der Anwendung Tabelle und Aufzählung machen (`secretsSchema`,
  `tenantParametersSchema`, `numberRangesSchema`), dazu je ein Speicher über der Tabelle
  (`secretStore`, `tenantParameterStore`, `numberRangeStore`) und eine Beschreibung, was die
  Tabelle an Rechten und Triggern braucht. Die Handwerkersoftware nennt ihre Listen und behält ihre
  Aufzählungen, wie sie sind; `drizzle-kit` findet keinen Unterschied zum Stand davor, und der
  Vergleich am Katalog zwischen Bausteinen und Migrationen schließt die drei Tabellen ein. Der Test,
  dass außerhalb des Speichers niemand die Tabelle der Zugangsdaten anfasst, ist als Baukasten
  mitgezogen (`secretsTouchedIn`), und die Tests der drei Speicher laufen im Fundament mit Listen,
  die niemandem gehören, darunter Nummern aus Kreisen, die die Handwerkersoftware nicht kennt. Wie
  ein Muster geschrieben wird und was aus einem Zähler darin wird, steht jetzt in
  `@opengewerk/platform-domain` (`patternProblem`, und `numberFromPattern` statt
  `formatDocumentNumber`). Ein Vorgabemuster, das keines ist, hält den Start der Anwendung auf und
  nicht erst die erste Nummer. Der Satz zu einem Muster ohne `{number}` spricht nicht mehr vom
  Beleg, denn auch ein Auftrag bekommt seine Nummer aus einem Kreis. Neu ist ein Test, der eine
  Änderung am Zähler zwischen Lesen und Schreiben anhält: sie sperrt die Zeile, bevor sie liest, und
  eine Nummer, die in diesem Moment gezogen wird, wartet, statt ein zweites Mal vergeben zu werden.
  Was der Wert einer Einstellung sein darf, nennt die Anwendung dem Speicher, und er fragt, bevor
  etwas geschrieben wird, gleich auf welchem Weg der Wert kommt. Bei der Handwerkersoftware ist das
  `tenantParameterProblem` in `domain`: das Zahlungsziel wie bisher, und eine Einstellung mit Ja
  oder Nein nimmt nur noch 1 oder 0. Bisher nahm die Route dafür jede ganze Zahl an; kein Bildschirm
  schickt eine andere, aber sie stünde im Verlauf als ein Ja, das nie galt.
- Die Anwendungsrolle darf einen Nummernkreis nicht mehr löschen (Migration 0064). Migration 0002
  hatte das Recht mit allen anderen vergeben, und benutzt hat es nie etwas: ein Kreis, der weg ist,
  beginnt wieder bei eins, und die nächste Rechnung trüge eine Nummer, die es schon gibt. Anlass
  ist der Umzug ins Fundament, wo eine Tabelle einmal beschrieben ist und jede weitere Anwendung
  genau das bekommt; die Beschreibung soll sagen, was die Tabelle braucht, und nicht, was eine
  frühe Migration vergeben hat. Geschrieben wird dabei nichts.
- Der Bereich der Instanz gehört zum Fundament (`@opengewerk/platform-server`, ADR 0010,
  `opengewerk-haustechnik#9`): wer die Instanz betreibt, ihre Einstellungen, ihr Protokoll, die
  Liste der Betriebe, der Weg zu einem weiteren Betrieb und die Befehle `appoint-operator` und
  `add-tenant`. Er hat keine Liste einer Anwendung und zieht um, wie er ist, mit drei
  Unterschieden. Wer einen Betrieb führt, liest die Liste der Betriebe aus den Rollen des Betriebs
  und nicht mehr am Namen `owner` (`tenants_with_leads()` statt `instance_tenants()`, Migration
  0065): ein Betrieb, der seine führende Rolle anders nennt, stünde sonst ohne Inhaber da. Jeder
  Satz, der einen Betrieb, seinen Inhaber oder den Betreiber einer Instanz nennt, kommt ganz aus
  der Anwendung (`AccessRules.sentences.instance`), denn die nächste Anwendung nennt alle drei
  anders, und ein Test hält fest, dass im Fundament keines dieser Wörter in einem Satz steht. Und
  zwei Nähte fallen weg: wer die Instanz betreibt, fragt der Guard selbst, und die Ersteinrichtung
  benennt das erste Konto selbst. `GET /instance/tenants` nennt dafür `leads` und `invitedLeads`
  statt `owners` und `invitedOwners`, `POST /instance/tenants` nimmt `leadName` und `leadEmail`.
  Der Bereich ist in keiner Fassung erschienen, es gibt also keinen installierten Client und keine
  laufende ältere Anwendung, die das trifft; deshalb entfernt die Migration die alte Funktion im
  selben Schritt. `create_tenant` lehnt einen fehlenden Namen mit einem Satz ab, der keinen Betrieb
  nennt. Die Tests des Bereichs laufen im Fundament mit echter Anmeldung über eine Anwendung, die
  niemandem gehört. Bei der Handwerkersoftware bleibt, was nur sie falsch machen kann: dass Inhaber
  sein dort nichts öffnet, dass ihre Ablehnungen von Betreiber, Betrieb und Inhaber sprechen, dass
  ein Inhaber einen weiteren Betrieb für sich anlegt und das Büro nicht, und dass ein neuer Betrieb
  keinen Kunden des ersten hat. Der weitere Betrieb für einen selbst (`POST /tenants` hinter
  `tenant.create`) bleibt eine Route dieser Anwendung.
- Jede Funktion der Datenbank, die als ihr Eigentümer läuft, steht mit ihrem Grund auf einer Liste,
  und ein Test hält die Liste gegen den Katalog (`readDefinerFunctions` im Baukasten der Tests).
  Eine solche Funktion geht an jeder Policy vorbei, mit Absicht und für genau eine Frage. Eine
  weitere ist damit eine Entscheidung, und eine, die eine Migration zurücklässt, fällt auf. Anlass
  war eine Gegenprobe: blieb die alte Listenfunktion der Betriebe stehen, merkte es kein Test.
- Die Bausteine der Oberfläche gehören zum Fundament (`@opengewerk/platform-web`, ADR 0010,
  `opengewerk-haustechnik#12`, erster Teil), damit eine weitere Anwendung dieselben Knöpfe, Felder,
  Tabellen und Farben benutzt, statt sie abzuzeichnen: die Design-Tokens, das Stylesheet eines
  Einstiegs mit den Schriften und alles, was unter `components/` lag. An der Oberfläche der
  Handwerkersoftware ändert sich nichts, ihr Stylesheet ist nach dem Umzug Byte für Byte dasselbe.
  Das Paket wird als Quelltext übergeben und hat keinen eigenen Bau: die Anwendung übersetzt es mit
  ihren Bildschirmen. Sein Stylesheet nennt das Paket selbst als Ort, an dem Tailwind Klassen
  sucht; ohne die Zeile fehlte jede Klasse, die nur ein Baustein benutzt, und nichts meldete es.
  Der Status eines Belegs bleibt bei der Handwerkersoftware, weil seine Zustände ihre sind. Die
  Prüfung, ob eine Klasse einen Token nennt, den es gibt, ist ein Werkzeug des Fundaments
  (`tokenUsage` im Einstieg `@opengewerk/platform-web/testing`): das Paket fragt damit seine
  Bausteine und jede Anwendung ihre Bildschirme, und ob jede Farbe benutzt wird, fragt weiter die
  Anwendung. Ein Test im Paket hält fest, dass es von keiner Anwendung abhängt und außerhalb der
  Kommentare weder ihre Wörter für Mandant, Rolle und Datensatz kennt noch, auch im Kommentar
  nicht, einen Produktnamen. Abgleich-Client, Sitzung, Tor und Hülle folgen in eigenen Schritten.
- Der Abgleich auf dem Gerät gehört zum Fundament (`@opengewerk/platform-web/sync`, ADR 0010,
  `opengewerk-haustechnik#12`, zweiter Teil): der Client mit lokaler Ablage, Postausgang und
  Projektion, der Transport und die Leiste über jedem Bildschirm, damit eine weitere Anwendung
  ohne Netz arbeitet, ohne ihn nachzubauen. Dafür sind die Regeln des Abgleichs eine Fabrik in
  `@opengewerk/platform-domain`: `syncRules` macht aus den Richtlinien einer Anwendung, was Server
  und Gerät fragen, und der Client bekommt sie beim Start, statt eine globale Liste zu lesen. Die
  Handwerkersoftware bindet ihre Liste und exportiert `decideMerge`, `policyFor`, `isSetByServer`
  und `syncEntities` unter den bisherigen Namen; an ihrem Verhalten ändert sich nichts, ihre Tests
  des Abgleichs laufen unverändert. Eine Liste, die sich widerspricht, lehnt die Fabrik beim Laden
  ab, etwa eine Sperre auf einem Feld des Servers ohne Anfangswert: das hielt bisher ein Test an
  der Liste dieser Anwendung fest, jetzt gilt es für jede. Eine Entität wird nur in dem gesucht,
  was die Liste selbst hält; `constructor` galt bisher als bekannte Entität, die nur mit
  Verbindung zu ändern ist, statt als unbekannte. Was ein Gerät für sich behält, nennt die
  Anwendung beim Start (`keeps`, `keep`, `kept`): die laufende Stoppuhr ist kein Feld des Clients
  mehr, liegt aber unter demselben Schlüssel, und eine laufende Stoppuhr übersteht das Update. Die
  Tests des Clients und der Leiste laufen im Fundament mit Richtlinien, die keiner Anwendung
  gehören (`@opengewerk/platform-domain/testing`); hier bleibt ein Test der Bindung. Der Server
  des Abgleichs und der Konfliktbildschirm folgen.
- Die Sitzung der Oberfläche gehört zum Fundament (`@opengewerk/platform-web/session`, ADR 0010,
  `opengewerk-haustechnik#12`, dritter Teil): wer angemeldet ist, in welchen Mandanten und mit
  welchen Rechten, auf welchen Geräten, wer in einem Mandanten arbeitet, Passkeys, und was ein
  Gerät davon für den Start ohne Netz behält. Ein Recht ist dort ein Name (`useRight`); diese
  Anwendung bindet die Frage an ihren Katalog, `useMay` bleibt mit seinem Typ. Die Liste der
  Betriebe, die eine Fassung vor den Rollen als Zeilen auf einem Gerät behalten hat, schreibt die
  Handwerkersoftware beim Start einmal in die heutige Form um (`upgradeKeptTenants`), statt dass
  das Fundament ihre drei Rollen kennt; für ein Gerät, das ohne Netz aktualisiert, ändert sich
  nichts. Der Satz über einen unbekannten Passkey nennt die Anwendung mit dem Namen, den sie
  angibt, und lautet hier wie bisher. Was im Browser liegt, heißt wie bisher. An der Oberfläche
  ändert sich nichts.
- Das Tor vor der Anmeldung gehört zum Fundament (`@opengewerk/platform-web/gate`, ADR 0010,
  `opengewerk-haustechnik#12`, vierter Teil): der Rahmen, Anmelden mit Passwort oder Passkey, der
  zweite Faktor, die Wahl des Betriebs, die Ersteinrichtung, der Einladungslink, der Link zu einem
  neuen Passwort und das Abmelden, dazu der QR-Code als Baustein. Was das Tor über die Anwendung
  und über einen Betrieb sagt, steht nicht mehr in den Bildschirmen, sondern an einer Stelle
  (`app/application.tsx`): der Name, der Satz neben dem Tor, die Lizenz, jeder Satz, der einen
  Betrieb oder den Inhaber nennt, wie der Abgleich je Einstieg startet, die Notiz nach dem Scan
  eines Etiketts und das Abmelden von Push vor dem Ende der Sitzung. Das Fundament fragt diesen
  Wert, den `Root` über beide Einstiege legt, und nennt selbst kein Produkt und keinen Betrieb.
  Die Sätze lauten Wort für Wort wie bisher: 72 Zustände der Bildschirme sind vor und nach dem
  Umzug aufgenommen, und was ein Browser bekommt, ist Byte für Byte dasselbe, ebenso das
  Stylesheet. Die Tests des Tors laufen im Fundament mit einer Anwendung, die niemandem gehört;
  hier hält ein Test jeden Satz dieser Anwendung im Tor wörtlich fest.
- Die Bausteine der Bildschirme gehören zum Fundament (ADR 0010, `opengewerk-haustechnik#12`,
  fünfter Teil), damit eine weitere Anwendung ihre Bildschirme aus denselben Teilen baut: unter
  `@opengewerk/platform-web/office` der Rahmen eines Bildschirms, sein Kopf, die Angaben eines
  Datensatzes, die Liste mit Suche, Auswahl, Reihenfolge und Vorschau und der Rahmen der
  Einstellungen, unter `/site` die Teile eines Bildschirms der Baustelle mit der Aktionsleiste,
  unter `/shell` der Vorschlag des passenden Einstiegs und das Angebot einer neuen Fassung, unter
  `/format` Zahlen und Tage, unter `/sync` das Formular über einem Datensatz. Welche
  Einstellungen ein Betrieb hat, steht seitdem als Liste an einer Stelle
  (`office/application.tsx`), je Eintrag mit dem Recht, das ihn öffnet, statt in einer Funktion,
  die drei Rechte abfragt; Übersicht und Liste daneben zeichnet das Fundament daraus und lässt
  weg, was jemand nicht lesen darf. Nur das Büro übergibt sie: die Baustelle zeigt keine
  Einstellungen und lädt die Liste nicht. Wie die zwei Einstiege heißen, sagt die Anwendung in
  ganzen Sätzen, das Fundament nennt keine Baustelle. An der Oberfläche ändert sich nichts: 37
  Zustände der Bausteine sind vor und nach dem Umzug aufgenommen, und was ein Browser bekommt,
  ist Byte für Byte dasselbe, ebenso das Stylesheet. Die Liste, das Formular, die Teile der
  beiden Einstiege und der Rahmen der Einstellungen waren bisher nur über die Bildschirme
  geprüft und haben jetzt eigene Tests.
- Die Hülle der beiden Einstiege gehört zum Fundament (ADR 0010, `opengewerk-haustechnik#12`,
  sechster Teil), damit eine weitere Anwendung in demselben Rahmen steht: im Büro die Kopfleiste
  mit Betrieb und Person, die Navigation neben dem Bildschirm und hinter "Menü" am Telefon und der
  Wechsel des Betriebs (`OfficeFrame`), auf der Baustelle die Reiter, das Menü und der Kopf eines
  Bildschirms (`SiteFrame`, `SiteHeader`). Diese Anwendung übergibt, was ihr gehört: die Einträge
  ihrer Navigation, die Bildschirme, in denen gearbeitet wird, die Leiste der Sicherung, ihre
  Reiter, die Stoppuhr, Push im Menü und den Weg zurück von jedem Bildschirm. "Abgleich",
  "Einstellungen" und "Konflikte" trägt das Fundament selbst ein. An der Oberfläche ändert sich
  nichts: 38 Zustände der beiden Hüllen sind vor und nach dem Umzug aufgenommen, und was ein
  Browser bekommt, ist Byte für Byte dasselbe, ebenso das Stylesheet.
- `@opengewerk/platform-web` nennt seine Module frei von Seiteneffekten (`sideEffects`). Ohne die
  Angabe legte der Bundler jedes Modul, das beide Einstiege erreichen, in den gemeinsamen Teil,
  und das Büro lud den Rahmen der Baustelle mit: 329,8 statt 331,4 kB für das Büro.
- Der Bildschirm "Konto" gehört zum Fundament (ADR 0010, `opengewerk-haustechnik#12`, siebter
  Teil), damit eine weitere Anwendung ihn nicht nachbaut: Darstellung, zweiter Faktor,
  Wiederherstellungscodes, Passkeys, Passwort und angemeldete Geräte (`AccountScreen`,
  `PasskeysPanel`). Diese Anwendung reicht ihre zwei Karten herein, die Betriebe und die
  Benachrichtigungen, und sagt, wie ihre Einstiege heißen und für welche Rolle der zweite Faktor
  Pflicht ist. An der Oberfläche ändert sich nichts: 36 Zustände des Bildschirms sind vor und
  nach dem Umzug aufgenommen, und was ein Browser bekommt, ist Byte für Byte dasselbe. Die Karte
  "Passkeys" hat dabei Tests für das bekommen, was bisher keiner prüfte: eine Liste, die lädt,
  nicht ankommt oder leer ist, ein Name, den der Server ablehnt, ein Löschen, das scheitert, und
  eine Bestätigung, die abgelaufen ist, bis der Name steht.
- Der Renderer läuft auf `browserless/chromium` 2.57.0 statt 2.56.7, in `docker/compose.yaml`
  und im Job "E-Rechnung gegen KoSIT und Mustang" (#465, von Dependabot). Die neue Fassung
  bringt dasselbe Chromium 153 auf Ubuntu 26.04. Gedruckt ändert sich nichts: die acht
  Musterrechnungen der CI kommen mit beiden Fassungen mit demselben Text und Seite für Seite
  als dasselbe Bild heraus.
- "Zugänge" und der Bereich der Instanz gehören zum Fundament (ADR 0010,
  `opengewerk-haustechnik#12`, achter Teil), damit eine weitere Anwendung sie nicht nachbaut:
  die Konten eines Betriebs mit Rollen, Geräten und Einladungen (`StaffScreen`) und für den,
  der die Instanz betreibt, Rahmen, Betriebe, Einstellungen und Betreiber unter dem neuen
  Einstieg `@opengewerk/platform-web/instance`. Diese Anwendung reicht ihre Wörter herein, die
  Navigation des Bereichs, ob ein Betrieb E-Mails verschickt und dass ein neuer Zugang als
  Monteur beginnt. Das Protokoll der Instanz bleibt bei ihr, bis das Änderungsprotokoll
  umzieht, aus dessen Teilen es gebaut ist. An der Oberfläche ändert sich nichts: 76 Zustände
  sind vor und nach dem Umzug aufgenommen, und was ein Browser bekommt, ist Byte für Byte
  dasselbe. Ein Test des Tors, der beide Ablehnungen des Einrichtungscodes nacheinander
  durchspielte, ist in zwei geteilt: in einem vollen Lauf auf einer ausgelasteten Maschine
  brauchte er länger, als ein Test darf.
- Kamera, Scan und Unterschrift gehören zum Fundament (ADR 0010,
  `opengewerk-haustechnik#12`, neunter Teil), weil auch die Haustechnik unterwegs Codes liest
  und Nachweise unterschreiben lässt: die Kamera, die Seriennummern und Etiketten liest, samt
  dem Leser in JavaScript, der erst beim Öffnen der Kamera geladen wird, das Feld, auf dem
  jemand unterschreibt, das Bild einer Unterschrift und die Prüfung, welcher Pfad eine
  Unterschrift sein darf. Was eine Unterschrift bedeutet, wer sie gibt und über welche Seite,
  bleibt bei dieser Anwendung, ebenso was ihre Scanner sagen, wenn sie nicht lesen können. An
  der Oberfläche ändert sich nichts: 46 Zustände sind vor und nach dem Umzug aufgenommen und
  Byte für Byte dieselben. Der Scanner der Etiketten hat dabei Tests für seine Sätze ohne Leser
  und ohne Kamera bekommen, die bisher nur der Scanner der Seriennummern hatte.
- Der Konfliktbildschirm gehört zum Fundament (ADR 0010, `opengewerk-haustechnik#12`,
  zehnter Teil), weil jede Anwendung mit Abgleich dieselben Entscheidungen braucht: "Abgleich"
  im Büro und "Konflikte" auf der Baustelle, mit beiden Ständen eines Konflikts, der
  abgelehnten Änderung und dem Stand des Abgleichs. Was ein Datensatz und ein Feld heißen,
  wie ein Wert geschrieben wird, dass eine Unterschrift sich nicht durchsetzen lässt und dass
  Änderungen an einem festgeschriebenen Beleg ein neuer Entwurf werden, sagt diese Anwendung
  in ihrem Wert. An der Oberfläche ändert sich nichts: 54 Zustände sind vor und nach dem
  Umzug aufgenommen und Byte für Byte dieselben. Dass "Keine Verbindung" fehlt, solange
  etwas zu entscheiden ist, zieht unverändert mit und hat ein eigenes Issue (#494).
- Bündelbudget und Prüfung der Breiten sind Werkzeuge des Fundaments (ADR 0010,
  `opengewerk-haustechnik#12`, elfter Teil), damit jede Anwendung mit zwei Einstiegen ihre
  Oberfläche so prüft wie diese: `@opengewerk/platform-web/tools/budget` und
  `/tools/widths`. Diese Anwendung gibt ihre Einstiege mit Grenzen, die Seiten, an denen der
  Weg beginnt, die Seite, die nur ein Scan erreicht, und ihre Knöpfe mit. Die Ausgabe ist
  dieselbe wie vorher.
- Service Worker und Manifeste sind Teile des Fundaments (ADR 0010, `opengewerk-haustechnik#12`,
  zwölfter Teil), damit jede Anwendung mit zwei Einstiegen offline startet und sich installieren
  lässt wie diese: `@opengewerk/platform-web/worker` und `/tools/manifests`. Diese Anwendung gibt
  ihren Namen, ihr Symbol, die Worte ihrer zwei Einstiege und die Pfade ihres Servers mit; der
  Name steht dafür an einer Stelle, auch für den Titel beider Hüllen. Die Pfade, die der Server
  selbst beantwortet, stehen nicht mehr an drei Stellen, sondern in zwei Listen, denen des
  Fundaments und denen dieser Anwendung, und ein Test hält beide gegen die Routen. `domain` und
  `platform-domain` sagen jetzt, dass das Laden eines Moduls nichts tut: der Service Worker
  bleibt so klein, und die Baustelle lädt die Wortlaute der Belehrungen nicht mehr mit, die sie
  nie zeigt. Der Kopf, in dem eine Seite ihren Betrieb nennt, heißt jetzt
  `x-opengewerk-tenant`; auf der Leitung ist es derselbe Kopf.
- Der Einstieg des Servers ist ein Teil des Fundaments (ADR 0010, `opengewerk-haustechnik#14`,
  erster Teil), damit jede Anwendung so startet, ihre Gesundheit meldet und ihre Oberfläche
  ausliefert wie diese: die Gesundheitsprüfung, das Ausliefern der beiden Hüllen, der Server mit
  allem, was vor den Routen steht, das Herunterfahren in fester Reihenfolge und die Zeile beim
  Start. `main.ts` und die Vorschau dieser Anwendung nehmen sie von dort; was sie tun, bleibt
  gleich.
- Einrichten, Starten und Sichern sind Bausteine des Fundaments (ADR 0010,
  `opengewerk-haustechnik#14`, zweiter Teil), damit eine weitere Anwendung dieselben Skripte mit
  ihren eigenen Namen benutzt. `setup.sh` und `start.sh` lesen den Namen der Anwendung und den
  Anfang ihrer Variablen aus `docker/application.env` und lassen sich über
  `APPLICATION_DIRECTORY` gegen den Ordner einer anderen Anwendung starten; das Abbild der
  Sicherung bleibt für jede dasselbe. Eine vorhandene `.env` behält jeden Namen, ein Update
  braucht keinen Handgriff. Archive heißen weiter `opengewerk-<zeit>.tar.gz`, nach der
  Datenbank, und Aufbewahren, Prüfen und Rückspielen sehen nur noch Archive genau dieser Form:
  liegen die einer zweiten Anwendung im selben Ziel, löscht die Aufbewahrung sie nicht mehr mit.
- Die CI-Läufe "Betrieb über Docker Compose", "Sicherung und Rückspielen" und "Update einer
  laufenden Instanz" sind Bausteine des Fundaments (ADR 0010, `opengewerk-haustechnik#14`,
  dritter Teil), damit eine weitere Anwendung ihren Stapel genauso prüft. Ihre Schritte stehen
  in `docker/test-stack.sh`, was nur diese Anwendung weiß, in `docker/test-material.sh`; die
  Namen der Läufe und Schritte bleiben, wie sie waren. Nach dem Rückspielen vergleicht der Lauf
  jetzt jede Datei des Speichers mit ihrem Hash, statt sie nur zu zählen, und die Migration, die
  scheitern soll, legt ihre Probetabelle unter einem Namen an, den keine Anwendung je braucht.
  Die zwei Mandanten der Sicherung bekommen ihre Rollen jetzt vor der Sicherung, wie jeder
  Mandant der Anwendung: bisher ergänzte die Anwendung sie erst bei ihrem nächsten Start, und
  der Vergleich nach dem Rückspielen bestand nur, weil er schneller zählte, als sie startete.
- Der Abgleich auf dem Server ist ein Teil des Fundaments (ADR 0010,
  `opengewerk-haustechnik#21`, erster Teil), damit jede Anwendung die Vorgänge eines Geräts so
  anwendet wie diese: `serverSync` in `@opengewerk/platform-server` wendet an, hält fest, was
  aus einem Vorgang wurde, und liefert die Änderungen seitenweise nach der Änderungsnummer;
  dazu gehören die Konflikte und die Regel, wessen Fehler ein Verstoß ist. Diese Anwendung gibt
  ihre Regeln, ihre Tabellen, ihre vierzehn Prüfungen in der bisherigen Reihenfolge und die
  Werte mit, die der Server ergänzt. Was ein Gerät sendet und zurückbekommt, bleibt gleich.
- Die Routen des Abgleichs sind ein Teil des Fundaments (ADR 0010, `opengewerk-haustechnik#21`,
  zweiter Teil), damit jede Anwendung ihre Geräte über dieselben Routen abgleicht: `POST /sync`,
  `GET /sync` und die Konflikte liegen in `@opengewerk/platform-server`. Diese Anwendung gibt
  das Recht je Vorgang, ihre Worte für eine Ablehnung der Datenbank und die Auswahl je Gerät mit,
  samt dem, was eine Antwort als eingeschränkt nennt. Was ein Gerät sendet und zurückbekommt,
  bleibt gleich, auch der Fingerabdruck einer Auswahl, sodass kein Gerät deshalb neu abholt.
- `vite` 8.3.2 statt 8.3.0, `vitest` 5.0.3 statt 5.0.1, `@tanstack/react-router` 1.170.41,
  `@tanstack/react-query` 5.104.0 und `lucide-react` 1.49.0 (`opengewerk-haustechnik#13`), damit
  die Oberfläche der Haustechnik mit der neuesten Fassung beginnt: sie übersetzt die Pakete des
  Fundaments mit denselben Werkzeugen und lädt dieselben Bibliotheken. Am Bau ändert sich
  nichts, das Bündelbudget steht weiter bei 231,6 und 330,3 kB. Dazu wartet der Test des
  Wechsels zwischen zwei Mandanten im Fundament auf die Frage an den Server, bevor er sie
  beantwortet: kam sie auf einem langsamen Runner nach der Antwort, wartete sie für immer.
- Das Lesen des Änderungsprotokolls ist ein Teil des Fundaments (ADR 0010,
  `opengewerk-haustechnik#22`, erster Teil), damit jede Anwendung ihr Protokoll so liest und
  prüft wie diese: die Seiten mit ihren Namen, die Teile eines Datensatzes, die Prüfung der Kette
  und die Routen unter `/audit` liegen in `@opengewerk/platform-server`. Diese Anwendung gibt ihr
  Vokabular mit, die deutschen Namen ihrer Tabellen und Spalten, die Teile, Verweise und Gründe;
  die Tabellen des Fundaments, Zugänge, Anmeldungen, Rollen und die Instanz, benennt das Fundament
  selbst, mit "Betrieb" und "Betreiber" aus diesem Vokabular. Das Protokoll zeigt dieselben Namen
  wie vorher, verglichen über jede Tabelle und Spalte der Datenbank. Der Test, der eine Spalte ohne
  Namen meldet, prüft jetzt auch die Tabellen des Protokolls der Instanz und Namensregeln für
  Tabellen, die es nicht gibt.
- Der Bildschirm "Änderungsprotokoll", der Knopf "Änderungen" an einem Datensatz und das
  Protokoll der Instanz sind Teile des Fundaments (ADR 0010, `opengewerk-haustechnik#22`,
  zweiter Teil), damit die Haustechnik ihr Protokoll mit demselben Bildschirm zeigt. Diese
  Anwendung gibt im Wert des Büros die Wörter ihrer Werte, die Wege zu ihren Datensätzen und
  ihre Sätze mit, die mit "Betrieb", "Inhaber" und "Betreiber". Zu sehen ist dasselbe wie
  vorher, verglichen am HTML von 44 Zuständen vor und nach dem Umzug. Das Büro trägt dafür
  1,2 kB mehr (333,1 statt 331,2 kB gzip, Grenze 450), die Baustelle nichts. Der Baukasten des
  Vokabulars meldet Worte für eine Tabelle, die kein Trigger beobachtet, nur noch bei den Tabellen
  der Anwendung: eine Tabelle des Fundaments legt eine Anwendung erst an, wenn sie sie braucht,
  die Einstellungen eines Mandanten etwa, wie das Anheben in der Haustechnik zeigte.
- Die Regel-Engine kennt einen Geltungsbereich und sechs Einheiten mehr (ADR 0010,
  `opengewerk-haustechnik#16`), damit die Haustechnik Betreiberpflichten nach Landesrecht
  abbilden kann: Bauordnungsrecht ist Landesrecht, und eine Prüfung, die ein Land vorschreibt,
  gibt es im nächsten nicht. Eine Regel gilt bundesweit oder in einem Land, eine Abfrage nennt
  den Tag und auf Wunsch das Land; eine Regel für Baden-Württemberg ist für Bayern keine
  Antwort, eine bundesweite gilt in jedem Land, und ohne Land antwortet nur eine bundesweite.
  Gilt ein Schlüssel am selben Tag bundesweit und in einem Land, lehnt die Engine das beim
  Aufbau ab, weil jede Antwort darauf geraten wäre. Neu sind Monate, Zehntelgrad Celsius,
  Kilowatt, Kilogramm und Tonnen CO2-Äquivalent und eine Anzahl je 100 ml. Die Prüfung auf
  Lücken in einer Reihe gilt je Schlüssel und Geltungsbereich und steht als `ruleHoles` im
  Fundament. Die Regelpakete dieser Anwendung gelten bundesweit und bleiben, wie sie sind, ihre
  Antworten auch. Die Datenbank bekommt die neuen Einheiten in der Aufzählung `rule_unit`, in
  der eine Einstellung eines Betriebs ihre Einheit hat (Migration 0066), und ein Test hält
  Aufzählung und Liste seitdem zusammen.
- Der Dateispeicher und der Stand der Sicherung sind Teile des Fundaments (ADR 0010,
  `opengewerk-haustechnik#23`, erster Teil), damit jede Anwendung Dateien nach ihrem Hash ablegt
  und die letzte Sicherung zeigt wie diese: der Speicher, die Tabelle `files`, das Erkennen von
  Bild und PDF an den ersten Bytes, `PUT /files/:sha256` und `GET /settings/backup` liegen in
  `@opengewerk/platform-server`, die Regeln einer Datei für Typ, Größe und Prüfsumme in
  `@opengewerk/platform-domain`. Diese Anwendung nennt die beiden Rechte: eine Datei legt ab,
  wer an der Ablage schreibt, die letzte Sicherung sieht, wer die Einstellungen liest. Die
  Routen antworten wie vorher, und die Datenbank bekommt keine Migration: die Tabelle ist
  dieselbe, nur ihr Schema steht jetzt im Fundament, und der Vergleich der Bausteine mit den
  Migrationen hält sie seitdem mit. Der Pfad `settings` steht seitdem in der Liste des
  Fundaments und nicht mehr in der dieser Anwendung, weil jeder Pfad nur in einer der beiden
  Listen stehen darf.
- Der Renderer und was jede gedruckte Seite braucht, sind Teile des Fundaments (ADR 0010,
  `opengewerk-haustechnik#23`, zweiter Teil), damit jede Anwendung ihre PDFs über denselben
  Dienst druckt: `renderPdf`, `rendererFor`, `readRendererConfiguration` und das Token
  `RENDERER`, dazu das Entfernen der Zeichen, die kein Dokument trägt, das Maskieren für HTML,
  die eingebettete Schrift und die Anschrift in Zeilen, liegen in
  `@opengewerk/platform-server`. Was eine Seite sagt, schreibt weiter diese Anwendung: Belege,
  Etiketten, Prüfprotokoll und Stromkreisverzeichnis drucken wie vorher. Die Schrift Barlow ist
  dafür eine Abhängigkeit des Fundaments geworden.
- Der Mailserver eines Betriebs ist Teil des Fundaments (ADR 0010, `opengewerk-haustechnik#23`,
  dritter Teil), damit jede Anwendung auf demselben Weg verschickt: der Transport über
  nodemailer, die Regel, dass ein Mailserver im Internet liegt oder in den Einstellungen der
  Instanz freigegeben ist, die Prüfung der Verbindung, die Tabelle `mail_settings` mit dem
  versiegelten Passwort und die Routen unter `/settings/mail` liegen in
  `@opengewerk/platform-server`. Diese Anwendung nennt ihre Rechte (`settings.read`, `mail.read`,
  `mail.write`), prüft ihre Signatur mit `{benutzer}` und `{briefkopf}`, gibt beim Entfernen auf,
  was in ihrem Postausgang wartet, und spricht in ihren Sätzen vom Betrieb. Die Routen antworten
  wie vorher, nur drei Sätze lauten anders, weil das Fundament keinen Produktnamen sagt: der zu
  einem Mailserver im internen Netz nennt die Einstellungen der Instanz statt ihres Betreibers,
  der zu einem Passwort ohne Benutzernamen spricht von der Anmeldung, und der zu einer falschen
  Absenderadresse sagt in einem eigenen Satz, dass der Name aus dem Briefkopf kommt. Die
  Datenbank bekommt keine Migration: der Vergleich der Bausteine mit den Migrationen hält die
  Tabelle seitdem mit.
- Der Postausgang der E-Mail und der Job, der ihn verschickt, sind Teile des Fundaments (ADR 0010,
  `opengewerk-haustechnik#23`, vierter Teil), damit jede Anwendung ihre Nachrichten auf demselben
  Weg und mit denselben Wiederholungen verschickt: die Tabelle `mail_outbox` als Fabrik
  (`mailOutboxSchema`) mit den Arten der Anwendung, wann eine Nachricht fällig ist, wie oft sie
  versucht und wann sie aufgegeben wird, der Link einer Einladung, der erst beim Versand entsteht,
  und der Job, der je Mandant über dessen Mailserver verschickt, liegen in
  `@opengewerk/platform-server`. Welche Anlässe es gibt, was eine Nachricht sagt und welche Datei
  sie trägt, sagt die Anwendung: Diese behält am Postausgang ihre Spalten für Aufgabe, Beleg mit
  Anhang und Frist, eine weitere Anwendung hat sie nicht. Ein Test im Fundament verschickt eine
  Nachricht zu einem Anlass, den diese Anwendung nicht kennt. Mail, Push und Fristen laufen
  seitdem im selben Takt (`startRepeating`). Diese Anwendung verschickt wie vorher, und die
  Datenbank bekommt keine Migration: `drizzle-kit` meldet keine Änderung, und der Vergleich der
  Bausteine mit den Migrationen hält den Postausgang seitdem mit, die eigenen Spalten als
  ausdrücklich genannte Ausnahme. Die Wörter des Postausgangs im Änderungsprotokoll nennt jetzt
  das Fundament, die der eigenen Spalten diese Anwendung (`ownFields`).
- Push gehört zum Fundament (ADR 0010, `opengewerk-haustechnik#23`, fünfter Teil), damit jede
  Anwendung ihre Leute auf demselben Weg erreicht: die Tabellen der Geräte, der abgeschalteten
  Anlässe und des Postausgangs als Fabrik (`pushSchema`) mit den Einstiegen und Anlässen der
  Anwendung, das Schreiben je angemeldetem Gerät, Wiederholung und Aufgeben, die Regel für die
  Adresse eines Push-Dienstes, der Job und die Routen unter `/push` liegen in
  `@opengewerk/platform-server`. Diese Anwendung nennt ihre Einstiege Büro und Baustelle, ihre
  Anlässe fällige Aufgabe und Frist mit den Wörtern von "Konto", ihr Recht `push.write` und den
  Text der Probenachricht. Die Routen antworten wie vorher, und die Datenbank bekommt keine
  Migration: `drizzle-kit` meldet keine Änderung, und der Vergleich der Bausteine mit den
  Migrationen hält die drei Tabellen seitdem mit. Die Wörter der drei Tabellen und die Gründe
  `push` und `notification` im Änderungsprotokoll nennt jetzt das Fundament.
- Der Weg vom Anlass zur Nachricht gehört zum Fundament (ADR 0010, `opengewerk-haustechnik#23`,
  sechster Teil): eine Tabelle der Anlässe (`occasionsOf`), je Art einer Benachrichtigung ihre
  Ursache, was von selbst fällig wird, und wie daraus eine E-Mail und eine Push-Nachricht entstehen.
  Die Jobs von E-Mail und Push laufen beide über diese Tabelle, und eine Art ohne ihren Anlass lässt
  sich nicht übersetzen. Welche Anlässe es gibt, wer benachrichtigt wird und was eine Nachricht sagt,
  bleibt bei der Anwendung: hier die fällige Aufgabe und die Frist für E-Mail und Push, der Beleg,
  der unterschriebene Regiebericht und die Einladung für E-Mail. Verschickt wird wie vorher.
- Der Kern der Fristen gehört zum Fundament (ADR 0010, `opengewerk-haustechnik#24`, erster Teil),
  damit jede Anwendung Fristen aus ihren eigenen Quellen führt. In `platform-domain` stehen die
  Stände einer Frist, die Fristart über den Quellen und Aktionen einer Anwendung, Vorlauf und Frist
  mit ihren Prüfungen, was ein Betrieb für eine Art einstellt, und das Rechnen mit Tagen und Monaten:
  `addDays`, bisher in den Zahlungsregeln, und neu `addMonths`, das am Ende eines kürzeren Monats
  dessen letzten Tag nimmt. Eine Frist zählt damit auch in Monaten, wie die Prüffristen von
  Betreiberpflichten; die Fristarten hier zählen weiter in Tagen. Die Vorgabe der Person heißt `lead`
  statt `owner`, keine Fristart hat sie bisher benutzt. Quellen, Aktionen, das Gewerk einer Art, der
  Titel ihrer Aufgabe und die Wörter des Büros bleiben hier. Lauf, Tabellen und Routen folgen.
- Lauf und Tabellen der Fristen gehören zum Fundament (ADR 0010, `opengewerk-haustechnik#24`,
  zweiter Teil). Der Lauf, der die Fristen mit ihren Quellen abgleicht, je Fälligkeitstag genau
  einmal erinnert und die Aktionen einer Art ausführt, liegt in `@opengewerk/platform-server`,
  ebenso die Frage, wer für eine Frist verantwortlich ist, und die Uhr in Deutschland. Die Tabelle
  der Fristen entsteht dort mit den Spalten der Anwendung: hier behalten Beleg, Anlage, Kunde, Objekt,
  Auftrag und Aufgabe ihre Spalten, und die Aktionen Aufgabe, Serviceauftrag und neuer Stand an der
  Quelle bleiben hier. Neu hält jeder Lauf fest, wann er einen Betrieb zuletzt durchgegangen ist und
  wann er dabei scheiterte (`deadline_runs`, Migration 0067). Das Änderungsprotokoll sieht davon
  nichts, weil es sonst jede Minute einen Eintrag bekäme; die Anzeige im Büro folgt mit den Routen.
  Die Einstellung einer Fristart kann außerdem eine Frist in Monaten tragen. Die Wiedervorlage eines
  Angebots arbeitet wie bisher.
- Die Routen der Fristen gehören zum Fundament (ADR 0010, `opengewerk-haustechnik#24`, dritter Teil):
  die Liste, die Arten, ein eigener Vorlauf und eine eigene Person, erledigt und wieder offen und die
  Einstellungen je Art. Was eine Frist hier außerdem sagt, Gewerk, Beleg oder Anlage, Kunde mit Namen,
  Objekt, Auftrag und Aufgabe, gibt diese Anwendung dazu, ebenso was mit der Aufgabe einer Frist
  geschieht, wenn die Person wechselt oder die Frist erledigt oder wieder geöffnet wird; die Antworten
  bleiben, wie sie waren. Neu sagt `GET /deadlines/run`, wann der Lauf den Betrieb zuletzt
  durchgegangen ist, wann er dabei scheiterte und ob das zu lange her ist: ein Lauf, der nicht
  stattfand, ist damit über die Route zu sehen. Eine Einstellung nimmt ihre Frist in der Einheit der
  Art, Tagen oder Monaten. Dabei fiel auf, dass die Routen von Mailserver und Push seit ihrem Umzug
  nicht gegen die Pfade des Fundaments geprüft wurden und `/push` dort fehlte; `push` und
  `deadlines` stehen jetzt unter den Pfaden des Fundaments und nicht mehr hier.
- Die Bildschirme der Fristen gehören zum Fundament (ADR 0010, `opengewerk-haustechnik#24`, vierter
  Teil): die Liste "Fristen" und "Einstellungen", "Fristen" liegen in `@opengewerk/platform-web`, mit
  den Rechten, Sätzen und Spalten der Anwendung. Hier gibt sie den Kunden als eigene Spalte, Beleg
  oder Anlage als Quelle und die Wörter des Büros dazu; beide Bildschirme sehen aus wie vorher. Neu
  steht über der Liste ein Hinweis, sobald der Lauf den Betrieb zu lange nicht durchgegangen ist
  oder zuletzt scheiterte, denn eine Erinnerung, die nie kam, sieht sonst aus wie eine, die nicht
  fällig war. Eine Art, die in Monaten zählt, zeigt und nimmt ihre Frist in Monaten, auf der Karte
  einer Frist wie in den Einstellungen.
- Der Lauf der Fristen öffnet seine Transaktionen auf dem Weg, den die Anwendung ihm gibt (ADR 0010,
  `opengewerk-haustechnik#25`): `inTenant` an der `DeadlineEngine`, sonst wie bisher
  `database.forTenant`. Die Haustechnik trennt ihre Liegenschaften nach Bereichen, und ein Lauf, der
  für niemanden läuft, sähe ihre Fristen sonst nicht. Hier ändert sich nichts.
- Der Vergleich einer Datenbank mit den Bausteinen des Fundaments nimmt eine einschränkende Policy
  an einer Tabelle des Fundaments hin, wenn die Anwendung sie als ihre eigene nennt (ADR 0010,
  `opengewerk-haustechnik#25`). Eine solche Policy kann nur Zeilen wegnehmen, also nichts öffnen,
  was die Bausteine zusagen; die Haustechnik braucht sie, damit ihre Fristen den
  Zuständigkeitsbereichen folgen. Eine erlaubende Policy bleibt eine Abweichung, auch genannt. Hier
  ändert sich nichts.
- Eine Spalte mit JSON oder einer Liste reist im Abgleich als ihr Text (ADR 0005,
  `opengewerk-haustechnik#27`): der Abruf sendet sie in der Form, die `jsonText` schreibt, ein
  Gerät patcht sie so, und der Server liest jeden solchen Text in diese Form, bevor er vergleicht.
  Bis dahin brach jede Änderung an einem Datensatz mit einer solchen Spalte mit einem Fehler des
  Servers ab, auch wenn sie ein ganz anderes Feld betraf; die Haustechnik hat zum ersten Mal solche
  Spalten in Tabellen, die reisen. Ein Text, der kein JSON ist, lehnt die Übertragung ab. Die
  Handwerkersoftware hält ihre Werte aus JSON in Spalten mit Text, wie bisher; hier ändert sich
  nichts.
- Was einem Vorgang im Abgleich folgt, schreibt eine Anwendung in derselben Transaktion (ADR 0010,
  `opengewerk-haustechnik#27`): `serverSync` nimmt dafür den Haken `afterWrite`, gerufen nach dem
  Schreiben eines angewandten Vorgangs, und die Routen des Abgleichs lesen den Absender auf Wunsch
  vor der Transaktion (`senderOf`), etwa die Namen der Konten, die nur auf der Instanz lesbar sind.
  Die Haustechnik braucht beides für eine Unterschrift, die ein Gerät ohne Netz leistet und nach der
  die Nachweise entstehen. Hier ändert sich nichts.
- Die Formular-Engine gehört zum Fundament (ADR 0010, `opengewerk-haustechnik#28`, erster Teil),
  damit die Haustechnik ihre Prüf- und Wartungsprotokolle mit derselben Engine beschreibt, statt
  eine zweite zu schreiben. Definitionen, Werte, Prüfung, Unterschrift, Vorlage aus dem letzten
  Formular und Urteil über einen Grenzwert stehen in `platform-domain`; was die Engine nicht wissen
  kann, sagt ihr die Anwendung mit `formEngine`: ihre Einheiten, die Listen, über die eine Gruppe
  wiederholt, die Grenzwerte, die sie selbst ausrechnet, und unter welchen Schlüsseln ein Block den
  Eintrag hält, zu dem er gehört. Die Handwerkersoftware nennt dort ihre Stromkreise, die
  Schleifenimpedanz und den Auslösestrom; ihre Protokolle bleiben Zeichen für Zeichen, wie sie
  gespeichert sind, und eine Definition nennt weiter, woran ein Formular hängt. Die Engine prüft
  eine Definition jetzt strenger: ein Formular ohne Titel, ein Abschnitt zweimal oder mit Schlüssel
  der falschen Form, eine unbekannte Art von Feld, Einheit, Liste oder Grenzwert. Einen Wert in
  einem Feld, das erst eine spätere Fassung kennt, lehnt sie mit einem Satz ab, statt ihn
  durchzulassen. Die Regel für den Namen unter einer Unterschrift steht seitdem ebenfalls im
  Fundament. Sonst ändert sich hier nichts.
- Die Formular-Engine des Fundaments kennt Prüfpunkt und Zählerstand und ein Feld, das auf einen
  Datensatz zeigt (ADR 0010, `opengewerk-haustechnik#28`, zweiter Teil), weil die Rundgänge und
  Wartungsprotokolle der Haustechnik aus solchen Punkten bestehen. Ein Prüfpunkt hat die Antworten
  "in Ordnung", "nicht in Ordnung", "entfällt" und "nicht möglich", jede außer der ersten mit einer
  Bemerkung, dazu auf Wunsch ein Foto; unterschrieben wird erst, wenn jeder Prüfpunkt eine Antwort
  hat, und das lässt sich in keiner Definition abschalten. Gespeichert werden darf eine Antwort
  schon vor ihrer Bemerkung, weil jede Eingabe sofort auf dem Gerät gesichert wird. Ein Zählerstand
  ist ein Wert in Tausendsteln seiner Einheit. Ein Feld außerhalb einer Gruppe kann auf einen
  Datensatz zeigen, mit einer Art aus der Liste der Anwendung und der Kennung; was daraus folgt,
  etwa ein Mangel an genau dieser Anlage, entscheidet die Anwendung. Welche Arten von Feldern ihre
  Bildschirme zeigen, sagt jede Anwendung der Engine selbst, wie ihre Einheiten; die
  Handwerkersoftware nennt die sechs, die sie hat, und eine Definition mit einem Prüfpunkt lehnt sie
  ab, statt ihn nicht anzeigen zu können. Der Schlüssel eines Formulars darf neben Bindestrichen
  auch Unterstriche tragen, wie jeder Schlüssel in den Paketen der Haustechnik. Steht in einer
  Definition aus einer Datei an einer Stelle etwas anderes als erwartet, etwa eine Auswahl ohne
  Liste von Möglichkeiten, nennt die Engine das als Befund, statt daran abzubrechen. Hier ändert
  sich sonst nichts.
- Nach einem Wechsel der Seite steht der Fokus an ihrer Überschrift (`opengewerk-haustechnik#83`).
  Büro, Baustelle und der Bereich der Instanz tauschen die Seite, ohne ein Dokument zu laden, und
  der Fokus blieb auf dem Link der Navigation, der dorthin führte, oder auf nichts, wenn der Link
  mit der alten Seite verschwand: wer einen Bildschirmleser benutzt, hörte von der neuen Seite
  nichts, und mit der Tastatur ging es noch einmal durch die ganze Navigation. Die drei Rahmen
  setzen den Fokus jetzt auf die Überschrift der neuen Seite (`useHeadingFocus`): die erste, die
  vorher nicht da war oder jetzt etwas anderes sagt. Bleibt eine Liste neben dem stehen, was sie
  öffnet, wie die Aufträge der Baustelle auf einem Tablet, ist das die Überschrift des Geöffneten.
  Sie ist dafür für ein Skript erreichbar, steht nicht in der Reihenfolge der Tabulatortaste, und
  die Seite wird dabei nicht verschoben. Unberührt bleiben die Seite, auf der man ankommt, ein
  Wechsel nur im Abfrageteil der Adresse, also Suche und Filter, ein Fokus, den seit dem Aufbruch
  etwas anderes genommen hat, etwa ein Formular, das in seinem ersten Feld beginnt, oder die
  Person selbst, und eine Seite, die noch dieselbe ist, weil unter den Reitern eines Datensatzes
  nur ein Teil gewechselt hat. Zeichnet eine Seite ihre Überschrift erst, nachdem sie etwas gelesen
  hat, bekommt die den Fokus dann, außer jemand ist inzwischen weitergegangen.

### Behoben

- Eine Verbindung zur Datenbank, die der Datenbankserver beendet, beendet die Anwendung nicht mehr
  (`opengewerk-haustechnik#31`). `restore.sh` beendet vor dem Rückspielen jede Verbindung der
  Anwendung, ein Neustart von PostgreSQL ebenso. Der Pool meldete das als Ereignis, auf das niemand
  hörte, und Node beendete den Prozess mitten in dem, was er gerade beantwortete; wieder hoch kam
  die Anwendung nur über `restart: unless-stopped`. Jetzt steht es im Log, und die nächste Anfrage
  bekommt eine neue Verbindung. Eine Transaktion, deren Verbindung abbricht, scheitert mit ihrem
  eigenen Fehler und nicht mehr mit dem des Zurückrollens.
- Eine Erinnerung an eine Frist, deren Aktion scheitert, hält die übrigen Erinnerungen des Betriebs
  nicht mehr auf (`opengewerk-haustechnik#31`). Bisher endete der Durchgang beim ersten Fehler, und
  weil eine gescheiterte Erinnerung fällig bleibt, hielt sie dieselben anderen jede Minute auf,
  solange ihre Ursache bestand. Der Durchgang zählt weiter als gescheitert, damit es im Büro zu
  sehen ist, und nennt jede Erinnerung, die nicht ging.
- "Protokoll prüfen" meldet keinen entfernten Eintrag mehr, wenn während der Prüfung jemand im
  Betrieb etwas ändert (#530, `opengewerk-haustechnik#31`). Die Prüfung zählte erst die Einträge
  und las dann, wie viele der Kopf der Kette nennt; eine Änderung zwischen den beiden Fragen sah
  aus wie ein Eintrag, der am Ende fehlt, und der Bildschirm sprach von einem veränderten
  Protokoll. Jetzt liest die Prüfung den Betrieb, wie er in einem Moment stand.
- Der Migrationslauf prüft die Zeitstempel, bevor er etwas einspielt (`opengewerk-haustechnik#31`).
  Eine neue Migration mit einem Zeitstempel vor dem der zuletzt eingespielten übergeht drizzle
  stillschweigend und spielt die späteren desselben Laufs ein. Die Prüfung danach merkte das erst
  nach dem Commit, nannte eine geänderte Datei als Ursache, und jeder weitere Start scheiterte an
  derselben Stelle. Jetzt lehnt der Lauf ein Journal ab, dessen Zeitstempel nicht steigen, und eine
  ausstehende Migration, die nicht nach der neuesten eingespielten liegt, beides mit dem richtigen
  Grund und ohne etwas einzuspielen. Weil jeder Test, der migriert, über diesen Lauf geht, fällt
  ein solches Journal in jeder Anwendung schon in der CI auf.
- Eine Verbindungsadresse, die sich gar nicht lesen lässt, bekommt jetzt denselben Hinweis auf das
  Passwort wie eine ohne Benutzernamen (`opengewerk-haustechnik#31`). Ein Passwort aus
  `openssl rand -base64` mit einem "/" darin führt meistens in diesen Zweig, und der sagte nur, wie
  eine Adresse aussieht.
- Schickt ein Gerät seinen Postausgang ein zweites Mal, während die erste Übertragung noch läuft,
  wird jeder Vorgang einmal angewandt und beim zweiten Mal als schon gesehen quittiert (#532,
  `opengewerk-haustechnik#31`). Die Quittung, die eine Wiederholung harmlos macht, entsteht erst am
  Ende der ersten Übertragung: die zweite fand keine, wandte den Vorgang noch einmal an, scheiterte
  dann an der Quittung der ersten, und das Gerät bekam eine abgelehnte Übertragung für einen
  Vorgang, den der Server angenommen hatte. Jetzt wartet die zweite, bis die erste fertig ist.
- Der Test des Lesers für Codes in `platform-web` lief in sein Zeitlimit, sobald alle Pakete ihre
  Tests zugleich ausführten, und hielt damit den ganzen Lauf an, obwohl er allein in einer Sekunde
  grün war. Der Leser in JavaScript ist ein großes Modul, und der erste Test, der auf ihn
  zurückfällt, hatte für das erste Laden nur seine eigenen fünf Sekunden. Jetzt lädt der Test ihn
  vorher einmal, mit einer Minute Zeit.
- Wird eine Frist im Büro erledigt, wieder geöffnet oder jemand anderem gegeben, steht ihre Aufgabe
  sofort richtig da (`opengewerk-haustechnik#24`). Der Server schließt, öffnet oder übergibt die
  Aufgabe mit der Frist, Aufgaben kommen aber über den Abgleich auf das Gerät, und der Bildschirm
  fragte danach eine Abfrage neu an, die es nicht gab. Bis zur nächsten Änderung oder bis zum neuen
  Laden stand die Aufgabe deshalb weiter offen, seit der Fristen-Engine (#283). Jetzt gleicht die
  Liste nach jeder Änderung an einer Frist ab.
- Die Liste der Fristen fragt die Datenbank für viele Fristen so oft wie für eine (#534,
  `opengewerk-haustechnik#31`). Wer für eine Frist verantwortlich ist, wurde je Zeile einzeln
  gefragt, bis zu vier Abfragen je Frist; bei ein paar tausend Fristen eines Betreibers von
  Gebäuden wären das ein paar tausend Abfragen für einen Bildschirm gewesen. Jetzt werden alle
  Personen, die Fristen, Einstellungen und Quellen nennen, zusammen nachgesehen, und wer den
  Betrieb führt, einmal je Liste (`responsibleForAll`). Die Reihenfolge ist dieselbe geblieben:
  die eigene Person der Frist, dann die der Art, dann die der Quelle, zuletzt die Leitung.
- Der Hinweis über der Liste der Fristen sagt, was nach einem gescheiterten Lauf fehlen kann, und
  nicht mehr, dass nichts geschehen ist (#534, `opengewerk-haustechnik#31`): "Bis der Abgleich
  wieder durchläuft, können neue Fristen fehlen und Erinnerungen ausbleiben." Bisher hieß es, es
  entstehe keine neue Frist und an keine werde erinnert. Seit eine scheiternde Erinnerung die
  übrigen nicht mehr aufhält (#526), hat ein Lauf, der an einer Erinnerung scheitert, die Fristen
  davor geschrieben und jede andere Erinnerung gemacht; der Satz sagte also zu viel. So entschieden
  von Moritz am 04.10.2026. Dass die Liste auf dem Server blättert, kommt mit dem Bildschirm der
  Fristen von OpenGewerk Haustechnik (`opengewerk-haustechnik#104`).
- Eine E-Mail oder Push-Nachricht, die der Job in einem Lauf schreibt, geht im selben Lauf
  hinaus und nicht erst eine Minute später (`opengewerk-haustechnik#23`). Der Job las die Uhr,
  bevor er die fälligen Anlässe schrieb, und die Datenbank stempelte die neue Zeile einen Augenblick
  danach; für die Uhr des Laufs war sie damit noch nicht fällig. Die Tests liefen auf einer Uhr im
  Jahr 2037 und konnten es nicht sehen, ein Test im Fundament läuft jetzt auf der Uhr der Instanz.
- Am Telefon zeigt die Liste der Betriebe im Bereich der Instanz zu jedem Betrieb seinen Namen,
  den Tag der Anlage und die Zahl der Zugänge (#490). Jeder Kasten trug bisher nur die Inhaber:
  der Bildschirm gab der Kartenansicht seinen Inhalt an einer Stelle mit, die den ganzen Kasten
  ersetzt, und Name und Zeile darunter wurden nie gezeichnet.
- Der Service Worker beantwortet eine Navigation mit Abfrageteil wie der Server
  (`opengewerk-haustechnik#12`): `/m?...` öffnet ohne Netz die Baustelle statt des Büros, und ein
  Pfad des Servers mit Abfrageteil geht an den Server statt an die Hülle. Bisher endete ein
  Abschnitt für ihn nur an einem Schrägstrich.
- `restore.sh` und `verify.sh` nehmen ein Archiv, das mit seinem Namen genannt wird, nur noch,
  wenn es eines dieser Anwendung ist (#531, `opengewerk-haustechnik#31`). "Nur Archive genau
  dieser Form" galt bisher für `latest`; mit einem Namen ließ sich in einem Ziel, das zwei
  Anwendungen teilen, das Archiv der anderen zurückspielen, und weil beide ihre Mandanten in
  Tabellen desselben Namens halten, hätte es die Mandanten dieser Instanz ersetzt. Abgelehnt wird
  vor der ersten Frage an die Datenbank, mit dem Satz, wie die eigenen Archive heißen.
- Der Lauf "Sicherung und Rückspielen" prüft jetzt wirklich die Prüfsummen des Manifests (#531,
  `opengewerk-haustechnik#31`). Sein Schritt mit der beschädigten Sicherung blieb grün, wenn man
  sie aus `restore.sh` herausnahm: das Archiv ist dort verschlüsselt, und ein verändertes Byte
  fällt schon age auf, in einem unverschlüsselten Archiv gzip. Der Schritt nimmt jetzt zusätzlich
  eine unverschlüsselte Sicherung, packt sie mit einem veränderten Teil neu und erwartet den Satz
  des Manifests; `test-backup.sh` tut dasselbe für jeden Teil, für eine fehlende Prüfsumme und
  einen fehlenden Teil und hält fest, dass die Datenbank vorher nicht gefragt wird.
- Ein Tap auf eine Push-Nachricht führt nur noch auf diese Instanz, auch wenn ihr Pfad mit `/\`
  beginnt (`opengewerk-haustechnik#12`). Die Prüfung sah nur auf die ersten Zeichen, und ein
  Browser liest den Backslash als Schrägstrich. Ausnutzen ließ sich das nicht: die Pfade in
  Push-Nachrichten schreibt nur der eigene Server.
- "Keine Verbindung" steht im Stand des Abgleichs jetzt auch, solange ein Konflikt oder eine
  abgelehnte Änderung offen ist (#494). Die Zeile hing am Zustand des Abgleichs, und der nennt nur,
  was zuerst jemanden braucht: eine abgelehnte Änderung vor einem Konflikt vor der fehlenden
  Verbindung. Wer ohne Netz einen Konflikt entschied, erfuhr erst an der Karte, dass die
  Entscheidung nicht hinausgeht. Büro und Baustelle fragen jetzt beide, ob der letzte Versuch einen
  Grund hinterlassen hat; auf der Baustelle stand die Zeile bisher auch über jeder Änderung, die
  gerade erst unterwegs war.
- "Keine Verbindung" steht nur noch da, wenn niemand geantwortet hat (#545). Lehnt der Server den
  Abgleich ab, etwa weil der Rolle das Recht dazu fehlt oder die Instanz die Adresse nicht kennt,
  hat das Gerät eine Verbindung, und "sobald wieder Netz da ist" stimmte nicht: die Leiste oben
  nannte den Satz des Servers, die Navigation und der Stand des Abgleichs daneben eine fehlende
  Verbindung. Unter "Abgleich" steht in dem Fall jetzt "Abgleich abgelehnt" (so entschieden von
  Moritz am 04.10.2026), der Stand des Abgleichs nennt den Satz des Servers, im Büro wie auf der
  Baustelle, und "Offline" im Kopf einer Seite der Baustelle steht nur noch ohne Verbindung, dann
  aber auch neben einem Konflikt. Lehnt der Server eine Änderung ab, die mit Verbindung an ihre
  Route geht, bleibt die Zeile unter "Abgleich" ruhig: abgelehnt ist die Änderung, nicht der
  Abgleich, und ihr Satz steht am Formular. Der Stand des Abgleichs sagt dafür, welcher Art der
  Grund ist (`troubleKind`), statt dass die Bildschirme am Text raten.
- Der Vergleich einer Datenbank mit den Bausteinen des Fundaments (`foundationDeviations`) sieht
  einen Index jetzt auch dann, wenn ein Fremdschlüssel einer anderen Tabelle auf ihn zeigt
  (`opengewerk-haustechnik#23`). Bisher nahm er jeden Index aus, den irgendein Constraint nennt,
  und ein Fremdschlüssel nennt dort den Index der Tabelle, auf die er zeigt. So fiel
  `files_content` aus dem Vergleich, weil `attachment_versions` auf ihn zeigt, und eine
  Abweichung an einem solchen Index wäre niemandem aufgefallen.
- Derselbe Vergleich und die Katalogfragen sehen jetzt, ob ein Trigger feuert und wem ein Recht
  gegeben wurde (#529, `opengewerk-haustechnik#31`). Ein abgeschalteter Trigger steht weiter unter
  seinem Namen im Katalog: eine Tabelle, deren Änderungsprotokoll jemand abgeschaltet hatte, galt
  als überwacht, eine ohne laufenden Stempel als gestempelt. Und gelesen wurden nur die Rechte der
  Anwendungsrolle: ein Recht an PUBLIC, also an jede Rolle, die es gibt und je geben wird, stand
  in keinem Vergleich. Jetzt sagt der Vergleich bei jedem Trigger, ob er abgeschaltet ist oder nur
  auf einem Replikat feuert, nennt jedes Recht einer anderen Rolle mit ihrem Namen, und eine
  Tabelle mit einem Recht an PUBLIC gilt als ungeschützt, auch wenn es nur eine Spalte betrifft.
- Der Zähler des Abgleichs lässt sich nur noch von der Anwendungsrolle aufrufen (#471, Migration
  0068). `next_sync_sequence` läuft als Eigentümer der Tabellen und war ohne eigene Vergabe
  angelegt, also für jede Rolle der Datenbank offen, anders als jede andere solche Funktion. Lesen
  ließ sich darüber nichts. Die Katalogfragen melden künftig jede Funktion, die als ihr Eigentümer
  läuft und für jede Rolle offen ist; der Vergleich mit den Bausteinen konnte das nicht sehen, weil
  der Baustein dieselbe Lücke hatte. Eine Anwendung, die das Fundament trägt, braucht dieselbe
  Änderung als eigene Migration.
- Die Ersteinrichtung übernimmt das Passwort so, wie es eingegeben wurde
  (`opengewerk-haustechnik#31`). Sie kürzte es um Leerzeichen am Rand, die Anmeldung gleich danach
  und jede spätere nicht; wer ein Passwort mit einem Leerzeichen am Ende einfügte, kam an das
  einzige Konto der Instanz nur noch über `reset-password` auf dem Server.
- Zwei, die einen Betrieb führen, können sich nicht mehr im selben Moment gegenseitig die Rolle
  nehmen oder sperren (#478). Die Frage, ob außer der betroffenen Person noch jemand führt, las
  ohne Sperre: beide Anfragen sahen die jeweils andere noch als Leitung und kamen durch, danach
  führte niemand mehr den Betrieb, und der Rückweg war `add-staff` auf dem Server. Jetzt sperrt
  die Frage, was sie zählt, die zweite Anfrage wartet und wird abgelehnt.
- Wer einen Einmal-Link für ein neues Konto zweimal im selben Moment antippt, liest beim zweiten
  Mal "Dieser Link wurde gerade eben schon benutzt." (#474). Bisher kam ein Satz über Angaben,
  die nicht zum Datenmodell passen: die zweite Anfrage scheiterte am Konto, das die erste gerade
  angelegt hatte, bevor sie den Link als benutzt vorfinden konnte. Entstanden ist immer nur ein
  Konto.
- Eine Änderung an Stammdaten schickt der Route nur noch die Felder, die sich geändert haben
  (`opengewerk-haustechnik#31`). Ein Formular gibt alle Felder zurück, und die Route schreibt, was
  sie bekommt, ohne eine Fassung zu vergleichen: wer die Anschrift eines Kunden speicherte, setzte
  damit eine Telefonnummer zurück, die jemand anderes geändert hatte, seit das Formular offen war.
  Eine Änderung, die nichts ändert, schickt nichts.
- Die Karte einer Frist schickt nur, was geändert wurde, und "Speichern" bleibt aus, solange nichts
  geändert ist (`opengewerk-haustechnik#31`). Wer nur den Vorlauf änderte, setzte die
  verantwortliche Person zurück, die jemand anderes inzwischen gewählt hatte, und gab damit die
  Aufgabe des Tages weiter.
- Bekommt ein Gerät eine andere Auswahl, weil jemand anderes daran arbeitet, hält es die neue erst
  fest, wenn es alles weggeworfen hat, was nicht mehr dazugehört (`opengewerk-haustechnik#31`).
  Bisher stand sie zuerst fest; wurde die Seite dazwischen geschlossen, behielt das Gerät beim
  nächsten Start die Zeilen der Person davor und holte nie wieder, was es schon weggeworfen hatte.
- Ein Formular sagt, wenn das Gerät eine Eingabe nicht ablegen konnte, etwa weil sein Speicher voll
  ist, und lässt die Eingaben stehen (`opengewerk-haustechnik#31`). Bisher blieb es ohne ein Wort
  stehen, als wäre gespeichert.
- Eine Liste im Büro misst ihre Seitenlänge auch dann, wenn ihre Zeilen erst nach ihr kommen
  (#535, `opengewerk-haustechnik#31`). Der Rahmen der Tabelle ist nicht da, solange eine Liste leer
  ist, und die Liste maß nur den Rahmen, den sie beim Einhängen vorfand: kamen die Zeilen mit dem
  ersten Abgleich eines Geräts, blieb es bei zwanzig je Seite, gleich wie viele das Fenster hielt.
- Die Prüfung "Breiten und Auflösungen" bricht ab, wenn ihr Gang durch die Seiten seine Grenze von
  120 Arten erreicht und noch Adressen warten (#535, `opengewerk-haustechnik#31`). Bisher hörte er
  dort still auf, und die Prüfung meldete Erfolg mit Seiten, die sie nie geöffnet hatte. Eine
  Anwendung mit mehr Arten von Seiten nennt `checkWidths` ihre Grenze (`mostKinds`). Der dunkle
  Durchgang liest den Schlüssel der Farbwahl aus `components/theme.ts`, statt ihn ein zweites Mal
  zu schreiben, und hält die erste Seite jedes Durchgangs daran fest, dass sie zeigt, wofür der
  Durchgang läuft: ein dunkler Durchgang, der hell läuft, ist jetzt ein Fehler und kein Erfolg.
- Tests, die fehlten (#535, `opengewerk-haustechnik#31`): die Karten von "Zugänge" am Telefon, also
  Konten mit Rollen, Zustand und Sperren, offene Einladungen mit Zurückziehen und Geräte mit
  Abmelden; der Gang der Breitenprüfung ohne Browser; und die Reihenfolge, die der Start des
  Servers zusagt, also die Sicherheits-Header auch auf den Antworten der Anmeldung, nur JSON als
  Körper und die Grenze von 8 MB allein für `POST /sync`.
- Die Formular-Engine fragt beim Unterschreiben jeden Eintrag einer Liste, auch einen ohne Block
  (#533, `opengewerk-haustechnik#31`). Eine Gruppe über eine Liste galt als vollständig, soweit
  ihre Blöcke es waren: fehlte in den Werten der Block eines Eintrags, blieb sein Prüfpunkt ohne
  Antwort, und das Formular ließ sich trotzdem unterschreiben. Wer unterschreiben lässt, nennt der
  Engine jetzt die Einträge der Liste, und sie verlangt für jeden, was die Gruppe braucht. Die
  Handwerkersoftware nennt sie nicht, an ihrem Prüfprotokoll ändert sich nichts.
- Ein Feld eines Formulars kann nicht mehr `constructor` heißen (#533). Die Werte eines Formulars
  sind ein Objekt, und unter diesem Schlüssel antwortet jedes Objekt, bevor jemand etwas
  eingetragen hat: ein Pflichtfeld mit diesem Schlüssel galt als ausgefüllt, und das nächste
  Formular begann mit einem Wert, den niemand eingegeben hatte. Die Prüfung einer Definition lehnt
  den Schlüssel ab, und gelesen wird nur noch, was die Werte selbst halten.
- Unter "Zugänge" stehen die Knöpfe zum Anlegen, Sperren, Zurückziehen und Abmelden und die Haken
  der Rollen nur noch für den, der die Zugänge auch ändern darf (`opengewerk-haustechnik#31`). Seit
  die Rollen Zeilen eines Betriebs sind, kann eine Rolle die Liste lesen, ohne sie zu ändern; sie
  bekam bisher alles angeboten und danach nur "Das ließ sich nicht ändern".

### Sicherheit

- Die Konfliktliste des Abgleichs zeigt jedem Gerät nur noch seine eigenen Konflikte, und nur das
  Gerät, dessen Änderung es war, markiert einen als entschieden (GHSA-4jfj-cxqw-qgpj,
  `opengewerk-haustechnik#31`). Bisher bekam jeder im Betrieb mit dem Recht zum Abgleich, also
  auch ein Monteur, alle offenen Konflikte des Betriebs, und eine Konfliktzeile trägt die Werte,
  die ein Gerät schreiben wollte, gesehen hatte und vorfand. So ließen sich Werte aus Datensätzen
  lesen, die ein Gerät seit #140 nicht mehr bekommt, etwa aus dem Zeiteintrag einer anderen
  Person, und ein fremder Konflikt ließ sich schließen, bevor sein Gerät ihn gezeigt hatte.
  Betroffen sind 0.1.0 bis 0.4.0. Das Gerät ist das der Sitzung; eine Sitzung, die nicht als
  Gerät angemeldet ist, hat keine Konflikte.
- Ein Konto, das es auf der Instanz schon gibt, tritt einer Einladung nur noch angemeldet als
  dieses Konto bei (`opengewerk-haustechnik#31`). Bisher genügte der Link allein, und den hält bei
  einer Einladung ohne E-Mail die Leitung, die eingeladen hat: auf einer Instanz mit mehreren
  Betrieben konnte sie so ein Konto eines anderen Betriebs in ihren eigenen holen, ohne dass die
  Person etwas tat. Die Seite des Links fragt jetzt, wer angemeldet ist, und bietet die gewöhnliche
  Anmeldung mit der Adresse der Einladung an, dazu den zweiten Faktor, wo das Konto einen hat; erst
  danach steht der Knopf zum Beitreten da. Der Server nimmt den Beitritt nur mit der Sitzung genau
  dieses Kontos an, sonst antwortet er mit 401 oder 403 und lässt den Link gültig. Betroffen war
  nur der Stand auf `main`: in 0.4.0 hat eine Instanz genau einen Betrieb.
- Der Link zu einem neuen Passwort und der Hinweis auf einen neuen Passkey gehen nur noch hinaus,
  solange die Instanz genau einen Betrieb hat (`opengewerk-haustechnik#31`). Beide gingen über den
  Mailserver eines Betriebs, in dem das Konto arbeitet, und den trägt dessen Leitung selbst ein:
  auf einer Instanz mit mehreren Betrieben konnte die Leitung eines Betriebs ein Konto zu sich
  holen, einen eigenen Mailserver eintragen und den Link dort lesen. Mails an ein Konto kommen
  künftig über einen Mailserver der Instanz, den ihre Betreiber einrichten; bis dahin ist der Weg
  zurück in ein Konto auf einer solchen Instanz die Leitung oder `reset-password` auf dem Server.
  Betroffen war nur der Stand auf `main`: in 0.4.0 hat eine Instanz genau einen Betrieb.
- Ein Push-Dienst, der langsam antwortet, hält den Versand der Push-Nachrichten nicht mehr auf
  (`opengewerk-haustechnik#31`). Die zehn Sekunden galten für jede Pause und nicht für die ganze
  Anfrage, und gelesen wurde die Antwort bis zu ihrem Ende. Wer Push einschalten darf, also jeder
  im Betrieb, konnte ein Gerät mit der Adresse eines eigenen Servers anmelden, der ein Byte nach
  dem anderen schickt, und damit den Versand für alle Betriebe der Instanz bis zum nächsten
  Neustart anhalten. Jetzt gilt die Frist für die ganze Anfrage, und die Verbindung endet, sobald
  der Kopf der Antwort da ist. Betroffen war nur der Stand auf `main`, Push kam nach 0.4.0.
- Das Änderungsprotokoll gibt die Schlüssel eines Geräts mit Push und die Prüfsumme eines
  Einmal-Links nicht mehr heraus (#530, `opengewerk-haustechnik#31`). Die Seite zeigte an ihrer
  Stelle "gesetzt", die Antwort des Servers trug die Werte aber zu jedem, der das Protokoll lesen
  darf. Jetzt setzt der Server selbst das Wort an ihre Stelle, und welche Felder das sind, steht
  im Fundament und nicht mehr auf der Seite einer Anwendung. Betroffen war nur der Stand auf
  `main`: das Änderungsprotokoll im Büro kam nach 0.4.0.
- Das gespeicherte Passwort des Mailservers geht nur noch an den Server und den Benutzernamen, für
  die es eingegeben wurde (GHSA-h6mf-rmg6-7g8m, `opengewerk-haustechnik#31`). Wer die
  E-Mail-Einstellungen ändern darf, konnte einen anderen Server eintragen, das Passwort leer lassen
  und es mit "Verbindung prüfen" oder mit der nächsten Nachricht an diesen Server schicken lassen.
  Port und Verschlüsselung lassen sich weiter ohne neues Passwort ändern. Betroffen sind 0.1.0 bis
  0.4.0; ändern darf die Einstellungen dort nur der Inhaber.
- Der Server liest die Bytes einer Datei erst, wenn feststeht, wer sie schickt (GHSA-36h5-4qwr-j66f,
  #532, `opengewerk-haustechnik#31`). Bisher las ein Parser vor der Route den Körper, bis zu 50 MB,
  bevor die Anmeldung geprüft war: wer die Adresse einer Instanz kannte, konnte sie ohne Zugang
  Speicher belegen lassen. Jetzt liest die Route selbst, nach Anmeldung, Recht und Inhaltstyp, und
  behält höchstens die 25 MB, die eine Datei groß sein darf. Betroffen sind 0.1.0 bis 0.4.0.
- Was jemand auf einem Gerät erfasst hat und nicht mehr senden konnte, geht nicht mehr unter der
  nächsten Person hinaus, die sich dort anmeldet (GHSA-hh7x-xcvr-pqxp, `opengewerk-haustechnik#31`).
  Der Server nimmt die Person aus der Sitzung, die sendet, und ein Vorgang nennt nur sein Gerät.
  Lief eine Sitzung ab oder wurde sie beendet, ohne dass jemand "Abmelden" drückte, gingen Zeiten,
  Notizen oder Unterschriften der ersten Person unter dem Namen und mit den Rechten der zweiten
  hinaus. Jetzt hält die Ablage auf dem Gerät zu jedem Vorgang und jeder wartenden Datei fest, für
  wen sie erfasst wurden; sie warten auf diese Person, und das Abmelden zählt sie weiter mit.
  Betroffen sind 0.1.0 bis 0.4.0.

## [0.4.0] - 2026-09-27

Die vierte Fassung bringt die harmonisierte Mitteilung zur gesetzlichen Gewährleistung, die seit dem
27.09.2026 zu jedem Angebot an einen Verbraucher über eine Lieferung von Waren gehört. Dazu rechnet
der Verzugszins taggenau nach der Länge des Kalenderjahres, die Regelpakete nennen ihre Fundstellen
genauer, und die Abbilder erscheinen zusätzlich auf Docker Hub.

Wer 0.3.0 betreibt, aktualisiert mit dem Paket dieser Fassung; Migration 0048 läuft dabei von selbst.
Wie bei den Fassungen davor fehlen vor dem produktiven Einsatz die fachliche Abnahme der Regelpakete
und der Grenzwerte des Prüfprotokolls (#31) und der Praxistest der E-Rechnung (#133).

### Hinzugefügt

- Die Abbilder jeder Fassung erscheinen zusätzlich auf Docker Hub, als `opengewerk/opengewerk` und
  `opengewerk/backup` (#281), damit OpenGewerk dort gefunden wird, wo viele zuerst nach Software
  suchen. Docker Hub ist ein Spiegel von ghcr.io und kein zweiter Bau: Der neue Workflow "Docker
  Hub" kopiert Abbilder und Signaturen mit `crane`, prüft danach mit `cosign verify` gegen dieselbe
  Identität des Release-Workflows und pflegt die Seiten dort aus `.github/dockerhub/`. Der Workflow
  "Release" ruft ihn nach jeder Fassung auf, von Hand holt er eine ältere nach; ohne die Secrets
  `DOCKERHUB_USERNAME` und `DOCKERHUB_TOKEN` tut er nichts. `cosign copy` taugt dafür nicht, es
  schreibt in cosign 3.1.3 das Abbild unter den Signatur-Tag statt des Signatur-Index. Nur auf
  Docker Hub zeigt `latest` auf die neueste Fassung; das Paket holt weiter aus ghcr.io, weil Docker
  Hub anonyme Pulls begrenzt.
- Die harmonisierte Mitteilung zur gesetzlichen Gewährleistung nach Anhang I der
  Durchführungsverordnung (EU) 2025/1960 geht mit jedem Angebot an einen Verbraucher über eine
  Lieferung von Waren hinaus (#431), Pflicht seit dem 27.09.2026 nach Art. 246 Abs. 1 Nr. 5 und
  Art. 246a § 1 Abs. 1 Satz 1 Nr. 11 EGBGB. Sie ist eine mitgelieferte Belehrung, aber keine
  Worte, sondern die Seite der Kommission: unverändert und als letzte Seite im PDF, ohne
  Briefkopf und Fußzeile, weil die Verordnung keine Änderung und keinen Zusatz erlaubt und
  mindestens A4 verlangt. Die Vorlage lässt dafür eine leere letzte Seite, die nach dem Rendern
  mit pdf-lib gegen die amtliche getauscht wird; so zählt die Fußzeile der übrigen Seiten sie mit.
  Die Datei liegt mit Quelle, Nutzungsbedingungen und Prüfsumme unter
  `packages/server/assets/legal`, und der Server druckt sie nur, wenn die Prüfsumme stimmt.
  Pflicht ist sie, wenn am Beleg "Lieferung von Waren mit Montage" gewählt ist und das Angebot
  ab dem 27.09.2026 datiert; einem Kostenvoranschlag wird sie nicht vorgeschlagen. Ihren Wortlaut
  ändert niemand, auch nicht über die API, und unter "Einstellungen", "Belehrungen" zeigt die
  Karte die Seite als Bild. Eingefroren wird sie mit ihrem Namen in Fassung 12 von
  `DocumentContent`, Migration 0048 ergänzt den Schlüssel `guarantee_notice`.

### Geändert

- Der Verzugszins zählt jeden Tag gegen die Länge seines Kalenderjahres, 366 Tage im Schaltjahr und
  sonst 365 (act/act), statt jedes Jahr mit 365 Tagen (#31). Entschieden von Moritz am 26.09.2026
  nach einer Gegenprüfung der Rechtsquellen: so rechnen die üblichen Verfahren für Zinsen nach
  § 288 BGB, und ein volles Kalenderjahr trägt damit genau den Jahreszins. Mit 365 Tagen kam ein
  Schaltjahr auf einen Tageszins mehr, beim heutigen Satz 2,88 Euro auf 10.000 Euro. Ein Zeitraum
  über den Jahreswechsel wird dort geteilt, jeder Teil gegen sein Jahr. `daysInYear` ist dafür
  eine Funktion des Jahres geworden. Gebraucht wird der Zins erst mit dem Mahnwesen in Phase 3
  (#328), bis dahin rechnet damit nur die Prüfung der Regeln.
- Fundstellen nach derselben Gegenprüfung, ohne einen Wert zu ändern (#31). Die Notiz am
  Grenzwert der Schleifenimpedanz nennt den informativen Anhang D der DIN VDE 0100-600:2017-06
  mit seinen zwei Dritteln, als Beleg aus zweiter Hand, und dass offen ist, nach welchem Wert
  das Prüfprotokoll urteilt. Das Paket `invoice` und der Satz für § 19 UStG nennen Abschnitt
  14.7a UStAE aus dem BMF-Schreiben vom 18.03.2025, das auch eine umgangssprachliche Angabe
  genügen lässt. Das Paket `working-time` nennt den Referentenentwurf zum Arbeitszeitgesetz,
  der die Aufzeichnung am Tag der Arbeit verlangen würde; beschlossen ist er nicht. Kein
  eingetragener Wert weicht von seiner Fundstelle ab.
- Die Feature-Gliederung (v2.22) nimmt die vorvertraglichen Informationen an Verbraucher nach
  Art. 246 Abs. 1 und Art. 246a § 1 Abs. 1 EGBGB in Phase 1 auf (#431). Seit dem 27.09.2026
  verlangen sie für Waren die harmonisierte Mitteilung zur Gewährleistung nach der
  Durchführungsverordnung (EU) 2025/1960; gebaut mit #431, siehe unter "Hinzugefügt".
- Die Feature-Gliederung (v2.23) legt fest, wie die Mitteilung zur Gewährleistung gedruckt wird,
  als letzte Seite im PDF und nur bei "Lieferung von Waren mit Montage", und ordnet die
  Kennzeichnung einer Haltbarkeitsgarantie des Herstellers nach Anhang II der Phase 2 zu (#433),
  weil sie je Ware gilt und an den Artikelstamm gehört. Die übrigen neuen Angaben legt der
  Betrieb als eigene Belehrung an, wenn der Hersteller sie liefert; so entschieden von Moritz am
  26.09.2026.
- Die README zur Mitteilung zur Gewährleistung unter `packages/server/assets/legal` nennt die
  Grundlage für das Schild mit den Sternen der EU: nach der Vereinbarung zwischen EU und Europarat
  über die Verwendung des Emblems durch Dritte braucht es keine Erlaubnis, solange keine Verbindung
  zur EU vorgetäuscht wird. Eine Anfrage an die Kommission ist deshalb nicht gestellt worden,
  entschieden von Moritz am 27.09.2026.

## [0.3.0] - 2026-09-26

Die dritte Fassung, klein und aus der ersten Einrichtung einer echten Instanz mit 0.2.0 entstanden.
Der Name des Betriebs lässt sich jetzt unter "Einstellungen", "Briefkopf" ändern, und die Signatur
unter jeder E-Mail trägt, was ein eingetragener Betrieb auf Geschäftsbriefen angeben muss.

Wer 0.2.0 betreibt, aktualisiert mit dem Paket dieser Fassung; Migration 0047 läuft dabei von selbst.
Wie bei den Fassungen davor fehlen vor dem produktiven Einsatz die fachliche Abnahme der Regelpakete
und der Grenzwerte des Prüfprotokolls (#31) und der Praxistest der E-Rechnung (#133).

### Hinzugefügt

- Der Name des Betriebs lässt sich ändern, unter "Einstellungen", "Briefkopf" in der Karte
  "Betrieb", neben dem Namen auf den Belegen (#276). Bisher schrieb ihn nur die Ersteinrichtung, und
  ein falscher Name ließ sich nur in der Datenbank korrigieren; auf msk.opengewerk.de stand so ein
  Name in der Kopfleiste, den niemand getippt hatte. Ändern darf ihn, wer den Briefkopf ändern darf
  (`settings.write`). Er wird mit dem Briefkopf in derselben Transaktion gespeichert, und das
  Audit-Log hält fest, wer ihn geändert hat. Kopfleiste und "Betrieb wählen" zeigen danach den neuen
  Namen, ebenso ein Beleg, dessen Briefkopf keinen eigenen Namen trägt; ein festgeschriebener
  behält seinen. Die Anwendungsrolle darf dafür seit Migration 0047 an der Zeile ihres Betriebs in
  `tenants` genau `name` und `updated_at` ändern. Anlegen, Löschen und die Kennung bleiben gesperrt,
  wie seit 0007.

### Geändert

- Das Feld "Betrieb" der Ersteinrichtung bietet sich Browsern und Passwortmanagern nicht mehr als
  Firma zum Ausfüllen an (`autocomplete="off"` statt `organization`, #276), denn am
  wahrscheinlichsten kam der fremde Name auf msk.opengewerk.de genau so hinein. Ersteinrichtung und
  Einstellungen prüfen den Namen mit derselben Regel (`businessNameProblem` in `domain`): nicht leer
  und höchstens 120 Zeichen, weil er in der Kopfleiste steht. Der vollständige Name für die Belege
  hat sein eigenes Feld.

### Behoben

- Die Signatur unter jeder E-Mail trägt mit `{briefkopf}` jetzt auch, was der Briefkopf unter
  "Handelsregister und Vertretung" hält, und die USt-IdNr., wie die Fußzeile jedes Belegs (#278).
  Eine E-Mail an einen Kunden ist ein Geschäftsbrief, und ein eingetragener Betrieb nennt darauf je
  nach Rechtsform Registergericht, Registernummer und seine Geschäftsführer oder seinen Vorstand
  (§ 37a HGB, § 35a GmbHG und die Vorschriften der übrigen Rechtsformen); bisher ging jede Nachricht
  ohne diese Angaben hinaus. Sie stehen unter einer Leerzeile nach den Kontaktdaten, Steuernummer und
  Bankverbindung bleiben den Belegen vorbehalten. Eine Signatur ohne `{briefkopf}` trägt sie nicht,
  und als Sitz gilt der Ort der Anschrift, beides entschieden von Moritz am 26.09.2026. Die Vorschau
  unter "E-Mail-Einstellungen" zeigt die Angaben ebenso, und die Feature-Gliederung nennt die
  Pflichtangaben auf Geschäftsbriefen seit v2.21.

## [0.2.0] - 2026-09-25

Die zweite Fassung. Jeder Bildschirm folgt jetzt seiner Vorlage im Canvas, dazu kommen eigene
Listen für Objekte, Anlagen und Belege, Notizen von der Baustelle als eigene Einträge und zwei
Sicherheitskorrekturen.

Büro und Baustelle haben ihre Hülle aus den Vorlagen: im Büro die Kopfzeile mit Betrieb und
Person, die Navigation neben dem Bildschirm und am Telefon hinter "Menü", auf der Baustelle Reiter
unten, ein Menü von unten und auf dem Tablet eine Leiste links. Die Oberfläche ist auf jedem Gerät
zuerst hell, dunkel ist eine Wahl je Gerät, und Schrift und Abstände haben die Größe der Vorlagen.
Keine Seite ist breiter als ihr Fenster, von 320 bis 3840 Pixel, und die CI prüft das bei jedem
Pull Request. Die Bildschirme selbst folgen ihren Tafeln, von der Kundenliste in jeder Breite über
die Anlagenstruktur als Baum, das Prüfprotokoll Stromkreis für Stromkreis und die Belegseiten bis
zu den Bildschirmen vor der Anmeldung; auf dem Tablet quer stehen Aufträge und Auftrag
nebeneinander.

Neu sind außerdem Rückfragen vor Entfernen, Sperren und Abschließen und Meldungen, die keine
internen Namen mehr nennen. Ein festgeschriebener Beleg nennt, wer ihn festgeschrieben hat, der
Fuß der Anmeldung nennt die Fassung, und eine Bemerkung im Prüfprotokoll hat mehrere Zeilen. Der
Kopf einer Tabelle bleibt beim Rollen unter der Kopfleiste stehen, und ein 403 beim Abgleich meldet
ein Gerät nicht mehr ab.

Die Sicherheitskorrekturen betreffen die Ersteinrichtung und das Installationspaket, beschrieben
unter "Sicherheit". Wer 0.1.0 betreibt, aktualisiert mit dem Paket dieser Fassung; wer die
Ersteinrichtung noch nicht gemacht hat, am besten vor dem ersten Aufruf der Adresse.

Wie bei 0.1.0 fehlen vor dem produktiven Einsatz die fachliche Abnahme der Regelpakete und der
Grenzwerte des Prüfprotokolls (#31) und der Praxistest der E-Rechnung (#133).

### Hinzugefügt

- Eine Liste aller Belege im Büro, nach der Tafel "Belege" (#219), unter "Arbeit" in der
  Navigation, mit der Zahl der Entwürfe daneben. Bisher fand man einen Beleg nur über seinen
  Auftrag oder seinen Kunden. Nummer, Art, Betreff, Kunde, Datum, Zustand und Betrag, mit den
  Filtern "Entwürfe", "Angebote", "Rechnungen" und "Offen"; ein Entwurf steht als "ohne Nummer"
  da. "Offen" heißt festgeschrieben und noch nicht voll bezahlt und fragt dafür die neue Route
  `GET /payments/open`, weil Zahlungseingänge nicht auf ein Gerät gehen (#189); ohne Verbindung
  und ohne das Recht `payment.read` fehlt der Filter.
- Der CI-Job "Breiten und Auflösungen" öffnet jeden Bildschirm von Büro und Baustelle in einem
  echten Browser bei 14 Breiten von 320 bis 3840 Pixel, hell und dunkel, und scheitert, sobald eine
  Seite breiter ist als ihr Fenster (#218). Die Bildschirme findet er selbst, indem er den Links der
  Vorschau folgt, damit ein neuer Bildschirm geprüft wird, ohne dass ihn jemand einträgt. Der Browser
  ist das Abbild des Renderers aus `docker/compose.yaml`. Lokal prüft dasselbe
  `pnpm --filter @opengewerk/web run widths` gegen die laufende Vorschau.
- Ein festgeschriebener Beleg nennt, wer ihn festgeschrieben hat, wie auf der Tafel
  "Schlussrechnung, festgeschrieben": "Festgeschrieben 24.09.2026, 10:58 · Anna Weber" (#249).
  Bisher stand dort nur der Zeitpunkt, denn der Beleg hielt fest, wann, aber nicht, wer; das stand
  nur im Audit-Log, und das kommt auf kein Gerät. Die Route, die festschreibt, schreibt das Konto
  jetzt mit dem Zeitpunkt in `issued_by` (Migration 0046), auch an der Stornorechnung, und im
  Abgleich ist das Feld dem Server vorbehalten. Den Namen holt der Bildschirm wie die Aufgaben
  über `GET /tasks/assignees`. Belege von davor zeigen weiter nur den Zeitpunkt.
- Der Fuß der Anmeldung nennt die Fassung der Installation, "AGPL-3.0 · Version 0.2.0", wie auf
  den Tafeln der Seite "Vor der Anmeldung" (#259). Die Oberfläche kannte ihre Fassung bisher
  nicht, sie stand nur im Installationspaket. Jetzt gibt `docker/compose.yaml` den Wert
  `OPENGEWERK_VERSION` an die Anwendung weiter, den der Workflow "Release" im Paket schon an die
  Stelle von `source` schreibt, und `GET /health` nennt ihn; ein Checkout zeigt keine Fassung. Den
  Weg zur Hilfe, den die Tafeln daneben zeichneten, gibt es erst mit der Hilfe selbst in Phase 2
  (#269), entschieden von Moritz am 25.09.2026.

### Geändert

- Die Oberfläche ist auf jedem Gerät zuerst hell, und dunkel lässt sich unter "Konto" für dieses Gerät
  wählen (#216). Bisher folgte sie der Einstellung des Betriebssystems und war auf jedem Rechner mit
  dunkler Einstellung dunkel, ohne Umschalter. Die Wahl liegt im Browser dieses Geräts und nicht am
  Konto, denn das Tablet im Keller will oft etwas anderes als der Schreibtisch, und sie gilt schon vor
  der Anmeldung. Die dunklen Farben stehen nur noch einmal in `tokens.css`, und die Symbole im
  Umschalter kommen aus Lucide.
- Das Büro hat die Hülle aus dem Canvas (#217): oben die Kopfzeile in Schiefer mit Marke, Betrieb
  und der Person, darunter ab 1024 Pixel Breite die Navigation neben dem Bildschirm, in den Gruppen
  Stammdaten und Arbeit, und am Fuß Abgleich und Einstellungen. Schmaler steckt sie hinter "Menü"
  in der Kopfzeile und öffnet sich als Schublade mit großen Zeilen für den Daumen. Hinter der Person
  liegen hell oder dunkel, das Konto und das Abmelden. Die Leisten über dem Bildschirm erscheinen nur
  noch, wenn etwas zu tun ist; dass alles abgeglichen ist, steht leise unter "Abgleich", denn die
  grüne Leiste auf jedem Bildschirm sagte meistens nichts und nahm den Platz einer Tabellenzeile.
  Neben "Aufgaben" steht, wie viele offene Aufgaben auf die angemeldete Person warten.
- Die Leisten über dem Bildschirm folgen in Büro und Baustelle den Tafeln im Canvas (#217). Ein
  Baustein zeichnet sie alle, in drei Tönen: bernsteinfarben, wenn etwas wartet, rot bei einem
  Konflikt oder einer überfälligen Sicherung, und auf dem abgesenkten Grund für die neue Fassung
  und den Vorschlag des anderen Einstiegs. Im Büro ist eine Leiste eine Zeile, auf der Baustelle
  steht der zweite Satz klein darunter. Sie stapeln sich in der Reihenfolge der Tafel, erst was
  nicht warten kann. Der Zeitnehmer auf der Baustelle hat einen Punkt und zwei Zeilen, nennt nach
  Mitternacht auch den Tag des Starts und lässt seine Knöpfe unter den Text rutschen, statt ihn
  zusammenzudrücken; die Tafel im Canvas hatte genau das falsch gezeichnet und ist berichtigt.
  Im Dunkeln bleibt die wartende Leiste dunkel mit weißer Schrift, wie gezeichnet.
- Die Baustelle hat die Hülle aus dem Canvas (#217): unten vier Reiter, Aufträge, Zeiten,
  Konflikte mit der Zahl der wartenden und Menü; ab 1024 Pixel, auf dem Tablet quer, stehen sie als
  Leiste links, und nur der Bildschirm rollt. "Menü" öffnet eine Schublade von unten mit der Person,
  hell oder dunkel für dieses Gerät, dem Weg zur Büroansicht und dem Abmelden; Umschalter und
  Abmelden gab es auf der Baustelle bisher nicht. Die Seiten unter den Reitern, Auftrag,
  Regiebericht, Verteiler, Stromkreis und Prüfprotokoll, haben einen Kopf in Schiefer mit dem Weg
  zurück, ihrem Titel und einer Zeile darunter, und zeigen "Offline", solange nichts durchkommt.
  Das Prüfprotokoll hatte bisher als einzige keinen Weg zurück in der Hülle.
- Die Kunden folgen ihren Tafeln im Canvas (#219), bei jeder Breite der Tafel "Breiten und
  Auflösungen" (#218). Die Liste zeigt am Telefon eine Karte je Kunde, am Tablet die wichtigsten
  Spalten und ab 1024 Pixel jede Spalte, mit so vielen Zeilen, wie das Fenster fasst, und Seiten zum
  Blättern; ab 1600 Pixel steht rechts eine Vorschau des gewählten Kunden, ab 2400 Pixel die ganze
  Akte daneben, ab 3000 Pixel in drei Spalten. Filter nach Art, die Suche findet auch die
  USt-IdNr., und Strg K springt hinein. Die Kundenakte hat zwei Spalten, Objekte, Aufträge und
  Dateien links, Stammdaten, Ansprechpartner und Aufgaben rechts. "Neuer Kunde" und "Bearbeiten"
  sind eigene Bildschirme wie auf der Tafel "Neuer Kunde", statt eines Formulars über der Liste.
- Objekte und Anlagen haben eigene Listen, wie auf den Tafeln "Objekte" und "Anlagen" (#219):
  bisher fand man ein Objekt nur über seinen Kunden und eine Anlage nur über ihr Objekt. Beide
  stehen in der Navigation unter Stammdaten, mit Filtern, "Sortiert nach" und derselben Liste in
  jeder Breite wie die Kunden. Objekt und Anlagenakte folgen ihren Tafeln: Tabellen für Anlagen
  und Aufträge, die Verteiler mit Pfeilen zum Umsortieren, die Prüfprotokolle mit Datum und
  Zustand, im Kopf der Anlage das Stromkreisverzeichnis und "Anlagenstruktur öffnen".
- Die Anlagenstruktur ist ein Bildschirm, wie auf den Tafeln "Anlagenstruktur" (#219): links der
  Baum der Anlage mit Verteilern, Feldern und Stromkreisen, rechts, was darin gewählt ist, und im
  Kopf der Pfad zur Anlage statt der Navigation. Bisher waren Verteiler und Stromkreis zwei
  getrennte Seiten, und wer von F3 zu F4 wollte, ging über den Verteiler zurück. Die Karten eines
  Stromkreises schreiben ihn wie die Tafel ("LS-Schalter", "Typ A, 30 mA", Typ und Querschnitt
  der Leitung auf eigenen Zeilen), das Formular gruppiert Schutzeinrichtung, RCD und Leitung in
  Kästen, die Verlegeart steht über die ganze Breite darunter.
- Tabellen in einer Akte stehen am Telefon als ein Kasten je Zeile, wie es die Tafel "Breiten und
  Auflösungen" unter 600 Pixeln verlangt (#218): Objekte, Aufträge und Belege eines Kunden, die
  Anlagen und Aufträge eines Objekts, die Aufträge einer Anlage, Felder, Stromkreise und
  Betriebsmittel der Anlagenstruktur. Bisher rollten sie dort seitlich in ihrem Rahmen, und ein
  Betriebsmittel stand auf fünf Zeilen verteilt. Auf Telefon und Tablet springt die
  Anlagenstruktur nach einem Tipp in den Baum zu dem, was gewählt ist, denn es steht dort unter
  dem Baum.
- Das Prüfprotokoll im Büro folgt der Tafel "Prüfprotokoll im Büro" (#219): die Prüfung mit dem
  Tag und den Angaben zur Anlage in einer Karte, "Besichtigen" und "Erproben" nebeneinander als
  Prüfpunkte mit den Knöpfen "in Ordnung", "Mangel" und "entfällt", "Messen" als Tabelle mit
  einer Zeile je Stromkreis, einer Spalte je Messwert und dem Stand, darunter jeder Wert außerhalb
  seines Grenzwerts in einem Satz mit Quelle, zuletzt das Ergebnis mit der Unterschrift daneben.
  Bisher stand das Protokoll als eine Folge von Feldern untereinander, und ein Messwert war erst
  nach dem Aufklappen seines Stromkreises zu sehen. Die Anordnung folgt aus den Arten der Felder
  der Definition, nicht aus ihren Namen, so dass ein weiteres Formular eines Gewerks ohne neuen
  Bildschirm gezeichnet wird. Die Anlagenakte führt ihre Protokolle wie die Tafel in der Folge,
  in der geprüft wurde. Die Vorschau hat dafür an der Anlage der Familie Berg zwei Protokolle,
  eines unterschrieben und einen Entwurf mit einer Schleifenimpedanz außerhalb des Grenzwerts.
- Die Aufträge folgen ihren Tafeln (#219). Die Liste führt vorn die Nummer, dazu Art, Status,
  Kunde und die Monteure, mit Filtern nach Status und "Sortiert nach", in jeder Breite wie die
  anderen Listen. Der Auftrag zeigt über die ganze Breite seine Belegkette, jeden Beleg mit
  Zustand und Nummer, links die Belege als Tabelle, die Zeiten und die Dateien, rechts den Auftrag,
  die Monteure, die Aufgaben und die Folgeaufträge; "Angebot anlegen" und "Kostenvoranschlag
  anlegen" stehen im Kopf. Am Telefon liegen Übersicht, Belege, Zeiten und Dateien hinter Reitern,
  der Kopf führt "‹ Aufträge" zurück, und was nicht in zwei Knöpfe passt, steht hinter "Weitere
  Aktionen", wie auf der Tafel "Auftrag im Büro, Telefon". Angaben einer Akte stehen am Telefon
  in 15 Pixeln, wie die Tafel "Breiten und Auflösungen" Schrift dort verlangt.
- Ein Beleg folgt seinen Tafeln "Angebot, Entwurf", "Festschreiben einer Schlussrechnung",
  "Schlussrechnung, festgeschrieben" und "Regiebericht, unterschrieben" (#219). Ein Entwurf steht
  in einem gestrichelten Rahmen, der sagt, dass er noch keine Nummer hat, und sein Kopf ist gleich
  ein Formular mit "Abbrechen" und "Speichern", statt hinter "Bearbeiten" zu liegen; was jemand
  nicht geändert hat, zeigt immer den gespeicherten Stand. Ein festgeschriebener Beleg steht unter
  seiner Nummer in einem Rahmen mit der Marke "FEST", daneben E-Rechnung, Zahlungseingänge und
  Versand per E-Mail, und nennt im Kopf den Tag, an dem die Rechnung fällig ist. Die Positionen
  haben ihre Knöpfe im Kopf der Karte und die Spalte "Ändern", eine Position geht nur nach einer
  Rückfrage, und am Telefon ist jede Zeile ein Kasten. Festschreiben und Stornieren sind Karten
  mit kräftigem Rand, die fehlenden Pflichtangaben stehen unter den Knöpfen. Am unterschriebenen
  Regiebericht steht wie auf der Tafel "Rechnung erstellen": er wird dabei festgeschrieben, weil
  ein Folgebeleg nur aus einem festgeschriebenen Beleg entsteht, und die Rechnung öffnet sich
  danach. Je Bildschirm gibt es nur noch einen Knopf in Kupfer (#223), wo bisher jeder mögliche
  Folgebeleg einer war.
- Aufgaben, Zeiterfassung, Textbausteine und Abgleich folgen ihren Tafeln (#219). Die Aufgaben
  zeigen die eigenen und die der anderen nebeneinander, eine neue Aufgabe entsteht in einer Karte
  mit vier Feldern in einer Reihe, und "Aufgabe anlegen" im Kopf wartet, solange sie offen ist,
  wie "Textbaustein anlegen" bei den Textbausteinen (#223). Die Zeiterfassung heißt wie in der
  Navigation, die Woche lässt leere Tage leer statt dreimal "0:00 Std." zu zeigen, und die
  Hinweise nach dem Arbeitszeitgesetz stehen in der Farbe des Wartens. Die Textbausteine stehen in
  drei Karten, die Positionen über die ganze Breite, und ein Textbaustein geht erst nach einer
  Rückfrage. Der Abgleich im Büro zeigt links, was zu entscheiden ist, jeden Konflikt mit rotem
  Kopf, und rechts den Stand des Abgleichs mit "Jetzt abgleichen" im Kopf; unter "Abgleich" in der
  Navigation steht bei einem Konflikt nur noch die Zahl. Am Telefon werden alle vier Tabellen zu
  Kästen, und ein einzelner Knopf im Kopf nimmt dort die ganze Breite.
- Die Einstellungen und das Konto folgen ihren Tafeln (#219). Jeder Einstellungsbildschirm hat
  links die Liste "Dieser Betrieb" mit allen anderen, unter 1024 Pixel stattdessen den Weg zurück
  zu "Einstellungen", und die Übersicht zeigt jede Einstellung als Kachel mit Symbol. Bisher kam
  man von einer Einstellung zur nächsten nur über die Übersicht. Der Briefkopf stellt Straße und
  Hausnummer, Postleitzahl, Ort und Land in eine Reihe und Kontakt neben Steuer, Bankverbindung
  neben Handelsregister; das Logo wird in seiner Karte gewählt und geht erst nach einer Rückfrage.
  Die Nummernkreise sind eine Tabelle mit einer Zeile je Kreis, die mit einem kleinen Knopf
  speichert, sobald sie geändert ist, statt sechs Karten mit je einem Knopf in Kupfer. Die Felder
  des Regieberichts stehen in einem Kasten je Feld mit Pfeilen zum Umsortieren, die
  E-Mail-Einstellungen in den Reihen der Tafel mit der Signatur neben ihrer Vorschau, die Zugänge
  als Tabellen mit den Rollen in einer Zeile, und das Konto zeigt Darstellung und zweiten Faktor
  nebeneinander, das Passwort in einer Reihe und die Geräte als Tabelle. Je Bildschirm gibt es
  höchstens einen Knopf in Kupfer (#223), im Konto waren es bisher zwei; ein Knopf im Kopf wartet,
  solange sein Formular offen ist, und was gespeichert ist, sagt ein grüner Haken.
- Auftragsliste, Auftrag, Zeiten und Konflikte der Baustelle folgen ihren Tafeln (#219). Die Liste
  zeigt über den Aufträgen den Tag und wie viele offen sind; ein Auftrag steht als Karte mit
  Nummer, Zustand, Kunde, Anschrift, Art und Anlage, und der, an dem gerade gearbeitet wird, hat
  einen kupfernen Rand und "Arbeit läuft". Darunter stehen die Zeit des Tages und die eigenen
  Aufgaben. Am Auftrag trägt jede Karte ihre Überschrift in Kapitälchen, Verteiler,
  Prüfprotokolle und Regieberichte sind Zeilen mit Pfeil, die Ansprechpartner haben einen Knopf
  statt zwei, und "Auftrag abschließen" ist schieferfarben. Fotos und Dateien eines Auftrags haben
  einen eigenen Bildschirm mit Öffnen, neuer Fassung und Entfernen nach einer Rückfrage; am Auftrag
  stehen sie als Zeilen, die dorthin führen. "Zeit nachtragen" und "Korrigieren" sind eigene
  Bildschirme mit den Knöpfen unten, wo sonst die Reiter stehen, und die Pfeile im Kopf der Zeiten
  blättern zum Vortag und zum Folgetag. Die Konflikte zeigen den Stand des Abgleichs und jeden
  Konflikt in rotem Rahmen, die zwei Fassungen eines Felds untereinander. Knöpfe auf der Baustelle
  haben die Höhen der Tafeln, 44 bis 60 Pixel. Je Bildschirm ein Knopf in Kupfer (#223): am
  Auftrag ist es "Regiebericht schreiben", "Foto aufnehmen" ist dort ein normaler Knopf und nur auf
  dem Bildschirm der Dateien in Kupfer.
- Auf einem Tablet quer stehen die Aufträge und der gewählte Auftrag nebeneinander, wie auf der
  Tafel "Tablet quer" (#219): links die Liste, in der der offene Auftrag schieferfarben umrandet
  ist, rechts der Auftrag mit Art, Titel, Nummer und Zustand als Kopf statt der Schieferleiste und
  mit seinen Karten in zwei Spalten. Beide Seiten rollen für sich. Bisher stand die Liste ab 1024
  Pixeln über die ganze Breite, und ein Auftrag ersetzte sie. Die zwei Spalten brauchen 640 Pixel
  neben der Liste, schmaler stehen die Karten untereinander; was von einem Auftrag aus geöffnet
  wird, ein Bericht oder ein Verteiler, nimmt die ganze Breite. "Foto aufnehmen" und "Datei
  hinzufügen" stehen untereinander, wo die halbe Breite für ihre Beschriftung nicht reicht, statt
  über den Rand der Karte zu laufen.
- Der Regiebericht auf der Baustelle folgt seinen Tafeln (#219). Die Arbeitszeit hat einen Zähler
  mit Minus und Plus, eine Viertelstunde je Tipp, jede gleich auf dem Gerät gesichert; Material
  steht als Zeile mit Menge und Kreuz, das vor dem Entfernen fragt. Material und weitere
  Arbeitszeit werden in einer eigenen Karte über der Liste eingetragen, ein Foto aus dem Bericht
  landet bei den Dateien des Auftrags. "Vom Kunden unterschreiben lassen" steht unten, wo sonst die
  Reiter sind, mit dem Satz, dass alles ohne Netz gesichert wird, ebenso "Unterschreiben" und
  "Zurück zum Bericht" beim Unterschreiben. Der unterschriebene Bericht zeigt seinen Zustand, warum
  er sich nicht mehr ändert, den Bericht und die Unterschrift.
- Verteiler und Stromkreis auf der Baustelle folgen ihren Tafeln (#219): ein Stromkreis steht als
  Karte mit seiner Bezeichnung auf Schiefer, wie sie im Verteiler aufgedruckt ist, dem Verbraucher
  und Schutz und Leitung darunter; "Was bekannt ist" nennt die Verlegeart in Worten.
  "Angaben ergänzen" ist das Formular allein, mit Schutzeinrichtung, RCD und Leitung in Kästen,
  der Einheit hinter dem Feld und den Knöpfen unten. Felder auf der Baustelle sind 52 Pixel hoch
  wie auf jeder Tafel, bisher 60.
- Das Prüfprotokoll auf der Baustelle folgt seinen Tafeln (#219): statt eines langen Formulars mit
  einem aufklappbaren Block je Stromkreis gibt es eine Übersicht, die zu jedem Abschnitt sagt, wie
  weit er ist, darunter das Ergebnis und die Unterschrift. Jeder Abschnitt ist ein eigener Schritt,
  gemessen wird Stromkreis für Stromkreis mit "Weiter zu F2" und "Zu F1" unten, und "Messen"
  öffnet den ersten Stromkreis ohne Wert. Jeder Messwert steht in einer eigenen Karte mit dem
  Grenzwert in Kurzform neben der Beschriftung, der Einheit im Feld und einem roten Rand, wenn er
  außerhalb liegt, dann auch mit der Quelle. Was auf einem Schritt eingetragen ist, wird beim
  Verlassen gesichert, auch über den Pfeil im Kopf; bisher war es ohne "Speichern" verloren. Ein
  Foto zum Mangel landet bei den Dateien der Anlage, wo das Ergebnis es als Foto anbietet.
- Die Oberfläche zeichnet mit der Zeilenhöhe der Schrift, wie jede Tafel im Canvas; Fließtext
  setzt seine eigene. Bisher galt überall die Zeilenhöhe von Fließtext, und Zeilen in Karten und
  Listen waren um ein Drittel höher als gezeichnet (#219). Gesetzt hatte sie der äußerste Rahmen
  jeder Oberfläche zusammen mit der Schriftgröße, darum kam die Zeilenhöhe der Schrift zuerst gar
  nicht an.
- Die Bildschirme vor der Anmeldung folgen ihren Tafeln (#219). Am Schreibtisch steht links die
  Marke auf Schiefer mit zwei Sätzen dazu, was OpenGewerk ist und wo es läuft, rechts über der
  Karte die Adresse, an die das Passwort geht, mit Schloss nur bei verschlüsselter Verbindung; am
  Telefon ist die Marke ein Kopf in Schiefer. Bisher stand eine schlichte Karte mitten auf der
  Seite. Felder sind im Tor 42 Pixel hoch am Schreibtisch und 52 am Telefon, Knöpfe 46 und 56.
  "Passwort vergessen?" steht neben dem Passwort, unter "Anmelden" der Satz zum zweiten Faktor.
  Die Betriebe stehen als Kästen nebeneinander, der QR-Code neben dem Schlüssel zum Eintippen,
  "Einen Moment" hat einen Kreis, der sich dreht, und "Keine Verbindung" ein Symbol. Fassung und
  Hilfe, die die Tafeln im Fuß zeichnen, kommen mit #259.
- Eine Spaltenbreite meint wie im Canvas die Breite des Textes, der Innenabstand kommt dazu. Bisher
  schloss sie ihn ein, und jede Spalte mit einer Breite war um 16 bis 22 Pixel schmaler als
  gezeichnet (#219).
- Knöpfe, Felder, Karten, Tabellen und Zustände sind die Bausteine des Canvas (#219), im Büro wie
  auf der Baustelle: Karten mit einer Überschrift in Kapitälchen und kleinen Knöpfen im Kopf,
  Tabellen mit Zeilen von 30 Pixeln, in denen Namen in Schieferfarbe stehen und die ganze Zeile der
  Link ist, Auswahllisten mit dem Pfeil der Vorlage und der Zustand eines Auftrags oder Belegs im
  Büro als kleine Marke mit Symbol. Das Büro setzt diese Bausteine auf jedem Bildschirm schon ein;
  die Bildschirme selbst folgen ihren Tafeln nach und nach. Die Kundenart "Gewerblich" heißt wie im
  Canvas "Gewerbe".
- Ansprechpartner, Aufgaben und Dateien stehen an jedem Datensatz als Karten wie im Canvas. Einen
  Ansprechpartner ändert der Stift, und Entfernen liegt dahinter, mit Rückfrage; eine Datei
  entfernt das Kreuz, ebenfalls mit Rückfrage.
- Keine Seite ist mehr breiter als ihr Fenster (#218). Eine Tabelle, die nicht passt, rollt in
  ihrem Rahmen, und ihre erste Spalte bleibt dabei stehen, wie es die Tafel "Breiten und
  Auflösungen" verlangt; lange Wörter brechen um, Zahlen und Beträge nie. Zu breit waren am Telefon
  die Zugänge um bis zu 270 Pixel, die E-Mail-Einstellungen und die Startseite der Baustelle, deren
  Auftrag "Treppenhausbeleuchtung auf LED umrüsten" nicht umbrach.
- Das Büro richtet sich nach den Stufen der Tafel (#218): ab 1024 Pixel sind Knöpfe und Felder
  34 Pixel hoch und Tabellenzeilen 30, wie auf jeder Vorlage, darunter wird für den Finger
  gezeichnet, mit mindestens 44 Pixeln und auf dem Telefon mit größerer Schrift. Bisher waren die
  Knöpfe auch am Schreibtisch 44 Pixel hoch, weil die Mindesthöhe für Finger für jede Breite galt.
  Die Umbruchpunkte sind die der Tafel: 600, 1024, 1600 und 2400 Pixel.
- Die alte Tabelle der Listen (`app/data-table.tsx`) und mit ihr `@tanstack/react-table` sind
  entfernt (#246). Seit die Listen ihren Tafeln folgen, benutzte sie kein Bildschirm mehr; die
  Listen stehen auf einem eigenen Baustein, der jede Stufe der Tafel "Breiten und Auflösungen"
  anders zeigt. Nachtrag in ADR 0004.
- Die Bemerkung zu einem Stromkreis im Prüfprotokoll hat mehrere Zeilen, wie auf der Tafel
  "Prüfprotokoll, Messen je Stromkreis" (#256). Eine Bemerkung zu einem Mangel ist oft länger als
  eine Zeile, und in einem einzeiligen Feld sah man sie beim Tippen nicht ganz. Dafür bringt das
  Paket Elektro und PV die Fassung 2 der Definition `vde-0100-600` mit, die sich von Fassung 1 nur
  darin unterscheidet (Paketfassung 0.2.0). Neue Protokolle entstehen in Fassung 2, eine Vorlage
  aus Fassung 1 trägt ihre Werte hinüber, und jedes bestehende Protokoll bleibt in der Fassung
  lesbar, in der es ausgefüllt wurde; der Server nimmt beide an.

### Behoben

- Kleinere Befunde aus der Bestandsaufnahme der Oberfläche (#223): eine Liste mit einem Eintrag
  sagt "1 Eintrag"; findet ihre Suche nichts, sagt sie das, statt den Satz einer leeren Liste zu
  zeigen; auf der Baustelle steht ein auf dem Gerät unterschriebener, noch nicht übertragener
  Regiebericht auch in der Liste als unterschrieben; "Konto" zeigt beim Laden nicht mehr kurz
  "Noch nicht eingerichtet" und sagt ohne übrige Codes, was das heißt, statt "Noch 0 Codes übrig";
  die Gerätelisten nennen "Chrome auf Windows" statt des User-Agents; im Briefkopf ist "Land" die
  Auswahl wie am Kunden; und der Pfad am Stromkreis im Büro nennt Kunde und Objekt.
- Was sich nicht einfach zurücknehmen lässt, fragt vorher nach (#222): Logo entfernen, Mailserver
  entfernen, einen Zugang sperren, eine Einladung zurückziehen, ein Gerät abmelden, ein Feld des
  Regieberichts entfernen und auf der Baustelle einen Auftrag abschließen. Bisher wirkten diese
  Knöpfe sofort, auch der, nach dem wartende E-Mails nicht mehr hinausgehen. Die Rückfrage ist ein
  Dialog wie auf den Vorlagen im Canvas; sie beginnt auf "Abbrechen", damit Enter aus Gewohnheit
  nichts auslöst, und sagt in einem Satz, was danach gilt.
- Meldungen nennen, was auf dem Bildschirm steht, und keine internen Namen mehr (#221). Die Felder
  des Regieberichts nennen eine Auswahl mit der Beschriftung, die der Inhaber getippt hat, statt
  mit `field_1`; der Briefkopf nennt ein zu langes Feld so, wie es über dem Feld steht; eine
  abgelehnte Einstellung sagt "Für die Kleinunternehmerregelung gilt bereits ein Wert ab
  01.01.2026." statt `small_business.claimed` und ein ISO-Datum. Die Namen der Datensätze und
  Felder, die ein Konflikt zeigt, liegen jetzt in `domain`, und ein Test hält sie gegen das Schema:
  jede Entität des Abgleichs und jedes Feld, das ein Gerät schreiben darf, hat einen. Es fehlten
  34, darunter die Zeiteinträge und die Protokolle, und auf der Baustelle stand deshalb etwa
  `performedOn` in einem Konflikt. `deviceId` zählt jetzt wie `updatedBy` zu den Feldern des
  Servers, ein Trigger setzt es ohnehin.
- Während eine Änderung unterwegs ist, meldet die Leiste nicht mehr "Keine Verbindung." (#223). Der
  Abgleich zählt jede Änderung im Postausgang als noch nicht angekommen, und die Leiste las daraus
  eine fehlende Verbindung, auch in dem Moment, in dem die Änderung gerade hinausgeht. Sie erscheint
  jetzt nur, wenn ein Versuch wirklich gescheitert ist, und unter "Abgleich" steht bis dahin leise
  "Wird übertragen".
- Schrift und Abstände haben die Größe aus dem Canvas (#229). `html` bekam die Schriftgröße aus den
  Tokens, und weil die Tokens in rem geschrieben sind, rechnete jeder zweimal: im Büro war Fließtext
  12,25 statt 14 Pixel groß, ein Bedienelement 29,75 statt 34, und auf der Baustelle, deren Wurzel
  ebenfalls die Größe des Büros bekam, ein Bedienelement 52,5 statt 60 Pixel. Die Wurzel behält jetzt
  die Größe des Browsers, und ein Test hält das fest.
- Im Prüfprotokoll hat die Leiste mit "Speichern" wieder einen Hintergrund, und die Überschriften
  der Abschnitte nennen eine Größe, die es gibt. Die Klassen `bg-canvas` und `text-heading` nannten
  keine Farbe und keine Größe; gefunden hat sie die Prüfung der Klassen gegen die Tokens, die bisher
  nur die Bausteine las und jetzt jeden Bildschirm liest.
- Die Signaturprüfung aus den Hinweisen der Release-Seite geht auch in Git Bash durch (#212). Der
  Befehl nannte die Identität des Workflows als regulären Ausdruck, und Git Bash schreibt die
  Argumente eines Windows-Programms um, bevor sie ankommen: aus `github\.com` wurde `github/.com`,
  und cosign meldete bei einem richtig signierten Abbild, die Signatur passe nicht. Die Hinweise
  nennen jetzt die genaue Identität des Laufs für den Tag der Fassung; sie kommt ohne Backslash aus
  und ist strenger, denn sie nimmt nur die Signatur genau dieses Tags an. Die Seite von 0.1.0
  bleibt, wie sie ist; wer deren Abbilder in Git Bash prüft, setzt statt des Musters
  `--certificate-identity https://github.com/OpenGewerk/opengewerk/.github/workflows/release.yml@refs/tags/v0.1.0`
  ein.
- Die Protokolle der Container wachsen nicht mehr ohne Grenze (#211). `docker/compose.yaml` setzte
  für keinen Dienst eine, und ohne eigene Vorgabe in der Docker-Konfiguration der Maschine schrieb
  Docker jede Zeile von Anwendung, Datenbank, Renderer und Sicherung ohne Rotation weg, bis die
  Platte voll war; auf einem kleinen Gerät steht dann als Erstes die Datenbank. Jetzt schreibt
  jeder Dienst mit dem Treiber `local` und behält höchstens fünf Dateien zu 10 MB, etwa 50 MB je
  Container. Der Job "Betrieb über Docker Compose" prüft, dass kein Dienst ohne Grenze ist, auch
  keiner, der später dazukommt.
- Die installierte App hat wieder ein Symbol, und im Tab steht das Favicon (#213). `.dockerignore`
  nahm `assets/` aus dem Build-Kontext, und genau das ist der Ordner, aus dem der Build der
  Oberfläche `/brand` füllt; im Abbild von 0.1.0 fehlten deshalb Favicon, Apple-Touch-Icon und alle
  Icons der beiden Manifeste. Aufgefallen ist es nicht, weil der Server jede fehlende Datei mit der
  Hülle und 200 beantwortete. Jetzt kommt `assets/` mit ins Abbild, ohne die README daneben, eine
  Adresse mit Dateiendung, zu der es keine Datei gibt, bekommt 404 statt der Hülle, und der Job
  "Betrieb über Docker Compose" holt Favicon und jedes Icon, das Hüllen und Manifeste nennen, und
  verlangt ein Bild.
- Eine Adresse des Büros, die nur mit einem m beginnt, etwa `/material`, bekommt die Hülle des Büros
  und nicht die der Baustelle (aufgefallen bei #213). Der Server nahm dafür jeden Pfad, der mit
  `/m` anfing, der Service Worker zog die Grenze schon immer bei `/m` und dem, was darunter liegt.
  Mit dem Material aus Phase 2 hätte ein tiefer Link ins Büro sonst die Baustelle geöffnet.
- Eine Notiz auf der Baustelle überschreibt nicht mehr die Beschreibung des Auftrags (#220). Bisher
  war "Notiz schreiben" mit der Beschreibung vorbelegt und schrieb in genau dieses Feld zurück, und
  im Büro stand danach die Notiz dort, wo das Büro festgehalten hatte, was zu tun ist. Jetzt ist
  jede Notiz ein eigener Eintrag mit Person und Uhrzeit, auch ohne Netz geschrieben, auf einem
  eigenen Bildschirm "Notiz schreiben"; am Auftrag steht sie in der Karte "Notizen" unter "Was zu
  tun ist", im Büro unter "Notizen von der Baustelle". Eine Notiz lässt sich danach nicht ändern,
  und die Beschreibung ändert nur noch das Büro (Migration 0045, Feature-Gliederung v2.20,
  Nachtrag in ADR 0006).
- Ein Tag wie der Tag einer Prüfung oder das Datum eines Belegs steht auf jedem Gerät so da, wie
  er gespeichert ist. Bisher wurde "2026-09-25" als Mitternacht in UTC gelesen und in der Zeitzone
  des Geräts gezeigt, westlich von Greenwich also als der 24.; im Kopf des Prüfprotokolls stand
  dadurch ein anderer Tag als in seinem Feld (#219). Ein Zeitpunkt zeigt jetzt den Tag, der er in
  Deutschland war, wie `today()` ihn zählt.
- Der Server beantwortet `HEAD` auf eine Seite der Oberfläche wie `GET` (#218). Bisher kam 404
  zurück, und ein Monitor, der mit `HEAD` fragt, hätte eine laufende Installation als ausgefallen
  gemeldet. Aufgefallen ist es beim Bau der Prüfung der Breiten.
- Ein 403 beim Abgleich meldet das Gerät nicht mehr ab (#254). Bisher galt jede 403 als
  abgelaufene Anmeldung: das Gerät fragte die Anmeldung neu, bekam sie unverändert zurück und
  stand danach auf "Einen Moment", bis jemand die Seite neu lud. So ging es etwa jeder Instanz,
  die unter einer Adresse außerhalb von `TRUSTED_ORIGINS` geöffnet wird. Jetzt zeigt die Leiste den
  Satz des Servers, und die Daten auf dem Gerät bleiben offen. Nur eine 401 heißt abgemeldet;
  kommt die Anmeldung danach trotzdem unverändert zurück, sagt das Tor "Abgleich unterbrochen" und
  bietet "Erneut versuchen" an. Eine abgelehnte direkte Änderung an Stammdaten nennt den Grund des
  Servers statt "Das geht nur mit Verbindung", und eine Datei, deren Hochladen mit 403 abgelehnt
  wird, bleibt auf dem Gerät.
- Meldungen nennen keine internen Namen mehr (#271). Fehlte einem Zugang ein Recht, stand dort
  "Fehlendes Recht: customer.write", im Abgleich "Fehlendes Recht für document_lines:
  document.write", und ein Konflikt nannte das Gerät, auf dem er entstand, mit seiner Kennung, einer
  UUID. Seit #254 zeigt auch eine abgelehnte direkte Änderung den Satz des Servers. Jetzt sagt er,
  was dieser Zugang nicht darf, und wer das ändern kann: "Belege festschreiben darf dieser Zugang
  nicht. Der Inhaber vergibt die Rollen unter „Zugänge“." Die Beschriftungen der Rechte stehen in
  `domain` (`permissionLabel`), und der Konflikt sagt "auf diesem Gerät" oder "auf einem anderen
  Gerät".
- Der Kopf einer Tabelle bleibt unter der Kopfleiste stehen, während die Seite an ihren Zeilen
  vorbeirollt, wie es die Tafel "Breiten und Auflösungen" für Fenster unter 700 Pixel Höhe verlangt
  (#272). Bisher rollte er mit weg: der Rahmen jeder Tabelle rollte seitlich, auch wenn sie in ihn
  passte, und ein solcher Rahmen ist in beiden Richtungen ein eigener Rollbereich, an dem ein
  klebender Kopf hängen bleibt. Jetzt rollt der Rahmen nur, solange die Tabelle breiter ist als er,
  und Karten mit Tabellen schneiden ihre Ecken mit `overflow: clip` statt `hidden` ab. Der Kopf einer
  breiten Tabelle folgt der Seite über eine Animation, die das Rollen steuert; ein Browser ohne diese
  Technik, derzeit Firefox, lässt ihn dort wie bisher mitrollen.

### Sicherheit

- Die Ersteinrichtung verlangt einen Einrichtungscode (#215, GHSA-3rf5-5w7x-m9ff). Bis dahin nahm
  eine leere Instanz die Einrichtung von jedem an, der ihre Adresse erreichte, und zwischen dem
  ersten Start und der Einrichtung steht eine Instanz meist offen im Netz: wer zuerst kam, wurde
  Inhaber. `setup.sh` erzeugt den Code jetzt mit den übrigen Schlüsseln als `SETUP_CODE` in
  `docker/.env`, acht Zeichen ohne die verwechselbaren 0, O, 1, I und L, und gibt ihn nicht aus;
  `start.sh` sagt nach dem Start einer leeren Instanz nur, wo er steht. Der Bildschirm "Einrichten"
  fragt ihn als erstes Feld ab, der Server vergleicht ihn in konstanter Zeit und nimmt je Adresse
  fünf falsche Codes in der Viertelstunde an, über alle Adressen zusammen hundert. Eine laufende
  Instanz bekommt den Code beim nächsten `sh docker/start.sh`, braucht ihn aber nicht mehr: nach
  der Einrichtung öffnet er nichts. Fehlt er, startet die Instanz trotzdem und lehnt nur die
  Einrichtung ab.
- Im Installationspaket gehört jeder Eintrag root (#214, GHSA-4h36-cpv3-jf5q). Das Paket von 0.1.0
  trug an jeder Datei die Benutzerkennung des Rechners, auf dem es gebaut wurde, und tar übernimmt
  sie, wenn root entpackt: der Ordner `opengewerk` gehört danach dem lokalen Konto mit derselben
  Kennung, nach einem Update auch jeder Ordner darin, der schon da war. Der Workflow "Release" packt
  jetzt mit root als Eigentümer und bricht ab, wenn im Paket eine andere Kennung steht. Wer das
  Paket von 0.1.0 als root entpackt hat, macht zwei Dinge: gibt den Ordner einmal root zurück, mit
  `chown -R root:root opengewerk` im Verzeichnis darüber, und entpackt jedes weitere Paket mit
  `tar --no-same-owner -xzf`, wie es die README unter "Aktualisieren" jetzt sagt. Wer als eigener
  Benutzer entpackt hat, ist nicht betroffen.

## [0.1.0] - 2026-09-24

Die erste Fassung, gebaut für den Pilotbetrieb eines Elektro- und PV-Betriebs. Sie enthält, was
der Fahrplan für Phase 1 nennt: Kunden, Objekte und Anlagen bis zum Stromkreis, Aufträge im Büro
und auf der Baustelle, dort auch ohne Netz, Angebot, Kostenvoranschlag und Auftragsbestätigung mit
Belehrungen, den Regiebericht mit Unterschrift, Rechnungen mit Abschlägen und Storno, die
E-Rechnung als XRechnung und ZUGFeRD-PDF, Zeiterfassung, Dokumentenablage, Aufgaben, den Versand
per E-Mail und das Prüfprotokoll nach DIN VDE 0100-600. Installiert wird sie mit dem Paket von der
Release-Seite und `sh docker/start.sh`.

Vor dem produktiven Einsatz fehlen noch zwei Dinge: die Regelpakete und die Grenzwerte des
Prüfprotokolls sind nicht fachlich abgenommen (#31), und die E-Rechnung ist noch bei keinem echten
Empfänger geprüft (#133). Wer mit dieser Fassung Rechnungen stellt, prüft sie bis dahin selbst.

### Hinzugefügt

- Die Release-Seite einer Fassung mit Sicherheitskorrektur beginnt mit einem Hinweis darauf
  (opengewerk/.github#19). Erkannt wird sie am Unterabschnitt `### Sicherheit` in ihrem Abschnitt
  des CHANGELOG, auch wenn die Seite wegen der Länge nur auf den CHANGELOG verweist. So verspricht
  es die SECURITY.md der Organisation, die seitdem festlegt, dass nur die jeweils neueste Fassung
  eine Korrektur bekommt und diese sofort als neues Release von `main` erscheint. Die Zeilen des
  CHANGELOG fügt die Seite zu Absätzen zusammen, denn GitHub zeigt auf einer Release-Seite jeden
  Zeilenumbruch an, und der CHANGELOG ist für den Editor umbrochen.
- Releases mit fertigen, signierten Abbildern (#155). Ein Tag `v0.x.y` auf `main` baut Anwendung
  und Sicherung für x86_64 und ARM64, legt sie unter der Fassung in `ghcr.io/opengewerk` ab,
  signiert sie ohne Schlüssel über Sigstore und schreibt die Release-Seite aus dem CHANGELOG, mit
  einem Paket `opengewerk-<fassung>.tar.gz`, das den Ordner `docker` enthält und die Fassung in
  dessen `compose.yaml` nennt. Eine Installation aus dem Paket holt mit `sh docker/start.sh` die
  Abbilder statt zu bauen, jeder `docker compose`-Befehl in dem Ordner nimmt dieselbe Fassung, und
  ein Update ist das nächste Paket an derselben Stelle. Bis dahin verlangte jedes Update den
  Quelltext, Git und einen Build von Minuten, und es gab keinen Stand, zu dem man zurückkehren
  konnte. Ein Checkout baut weiter aus dem Quelltext, eine Fassung in `OPENGEWERK_VERSION` holt
  auch dort die veröffentlichten Abbilder; `latest`, die alte Vorgabe, stellt `setup.sh` auf leer.
- Felder, die der Betrieb seinen Regieberichten gibt (#78, zweiter Teil), etwa Wetter, Anfahrt oder
  Besonderheiten der Baustelle: unter "Einstellungen", "Felder des Regieberichts" bis zu zwölf als
  Text, Zahl mit Einheit, Auswahl oder Ja/Nein, jede Änderung als neue Fassung in
  `form_definitions`, die sich nie ändert (Migration 0044). Auf der Baustelle werden sie ohne Netz
  ausgefüllt, der Kunde liest sie vor dem Unterschreiben, und der Fingerabdruck der Unterschrift
  deckt sie ab; festgeschrieben stehen sie im eingefrorenen Stand (Fassung 11 von
  `DocumentContent`) und im PDF. Ein Bericht behält die Fassung, mit der er ausgefüllt wurde. So
  entschieden mit #137: der Regiebericht bleibt ein Beleg und bekommt nur die Felder aus der
  Formular-Engine.
- Das Prüfprotokoll der Erstprüfung nach DIN VDE 0100-600 (#79), gebaut auf der Formular-Engine aus
  #78. Auf der Baustelle entsteht es am Auftrag ohne Netz, mit einem Messblock je Stromkreis aus dem
  Stromkreisverzeichnis; jeder Messwert steht mit seinem Grenzwert und dessen Fundstelle da und wird
  auch außerhalb der Grenze aufgeschrieben. Der Prüfer unterschreibt auf dem Gerät, danach ist es
  festgeschrieben. Im Büro steht es an der Anlage und kommt als PDF heraus, und das letzte Protokoll
  ist die Vorlage des nächsten, ohne dessen Ergebnis. Die Definition liegt als JSON im ersten
  Gewerkepaket `packages/gewerke/elektro/`, die Grenzwerte als Regeln mit Fundstelle daneben; neu
  sind `form_records` (Migration 0043) und `GET /form-records/:id/pdf`. Bis dahin endete die Anlage
  bei ihrer Struktur, und gemessen wurde auf Papier.
- Monteure werden im Büro einem Auftrag zugeordnet, und das Gerät eines Monteurs hält nur noch seinen
  Teil des Betriebs (#140): die Aufträge, auf denen er ist, mit allem, was an ihnen hängt, dazu was er
  selbst angelegt hat; ein abgeschlossener Auftrag bleibt 30 Tage. Bis dahin lag auf jedem Telefon
  der ganze Kundenstamm, und die DSGVO verlangt Datenminimierung. Inhaber und Büro behalten mit dem
  neuen Recht `job.read.all` den ganzen Betrieb. Neu sind `job_assignments` und `jobs.closed_at`
  (Migration 0042); bestehende abgeschlossene Aufträge bekommen den Tag ihrer letzten Änderung.
- Eine Rechnung über alle offenen Regieberichte eines Auftrags (#135). Regiearbeit über mehrere
  Tage hat je Tag einen Bericht, und abgerechnet wird sie mit einer Rechnung; bis dahin entstand aus
  jedem Bericht eine eigene. Am Auftrag steht ab zwei offenen Berichten der Knopf dafür, die
  Positionen kommen unter einem Titel je Bericht, der Leistungszeitraum reicht vom ersten bis zum
  letzten Tag. Welche Berichte sie abrechnet, steht in der neuen Entität `document_sources`
  (Migration 0041), die Geräte lesen und nicht schreiben; jeder Bericht hat die Rechnung als seinen
  einen Folgebeleg, und storniert oder gelöscht gibt sie die Berichte wieder frei.
- Folgeaufträge (#170). Am abgeschlossenen Auftrag legt das Büro einen Folgeauftrag an, für denselben
  Kunden, mit Art, Objekt und Anlage vorbelegt; Vorgänger und Folgeaufträge sind im Büro und auf der
  Baustelle verlinkt, ein Auftrag kann mehrere haben. Ein Folgeauftrag ist ein Auftrag mit eigenem
  Status und eigenen Belegen und hängt deshalb an einem eigenen Verweis (`predecessor_job_id`,
  Migration 0040) und nicht an dem der Teilaufträge. Bis dahin ließ sich die Wallbox nach dem
  Zählerschrank nur als neuer Auftrag ohne Verbindung zum ersten anlegen.
- Kunde und Objekt haben ein Feld "Land", Vorgabe Deutschland (#144). Das Formular schrieb bis dahin
  fest `DE` in jeden Kunden, obwohl das Land mit entscheidet, ob ein Kunde eine E-Rechnung bekommt.
  Gewählt wird aus einer Liste, gespeichert der Ländercode, geprüft im Abgleich und in der Datenbank;
  in der Anschrift steht das Land, wenn es nicht Deutschland ist.
- Der Belegkopf weist bei einem Zahlungsziel von mehr als 60 Tagen gegenüber einem Unternehmen
  darauf hin, dass es ausdrücklich vereinbart sein sollte, damit es trägt (§ 271a Abs. 1 BGB, #149).
  Das Regelpaket führte die 60 Tage seit dem Fundament, gefragt hat den Wert nichts. Gesperrt wird
  nichts, und gegenüber Verbrauchern gilt der Paragraf nicht.
- Aufträge bekommen eine Nummer aus einem eigenen Nummernkreis (#145), Vorgabe `AU-{year}-{number:4}`,
  einstellbar unter "Einstellungen", "Nummernkreise". Vergeben wird sie beim Anlegen, über die Route
  wie aus dem Postausgang, und ein Gerät kann keine setzen; sie steht am Auftrag, an seinen Zeiten und
  auf seinen Belegen (Fassung 9 von `DocumentContent`). Die Spalte gab es seit dem Fundament, vergeben
  wurde nie eine, und über den Abgleich hätte ein Gerät eine beliebige hineinschreiben können.
- Die Zeiterfassung (#76). Bis dahin führte ein Betrieb seine Stunden neben der Software, und eine
  Tabelle erfüllt weder die Aufzeichnung nach § 17 MiLoG noch die Prüfung nach dem
  Arbeitszeitgesetz. Auf der Baustelle startet die Arbeit am Auftrag, eine Fahrt dorthin ebenso, und
  ein laufender Zeitnehmer steht über jedem Bildschirm mit Pause, Stopp und dem nächsten Schritt;
  alles ohne Netz, ein Eintrag entsteht beim Stopp und geht durch den Postausgang. Ein Eintrag wird
  nie geändert: korrigiert und gestrichen wird mit einem neuen Eintrag, der den alten nennt und einen
  Grund hat, und die Datenbank lehnt Ändern und Löschen bis zum Ende der zwei Jahre Aufbewahrung ab.
  Nachtragen geht, und nach sieben Tagen sagt das Formular, dass es spät ist. Das Arbeitszeitgesetz
  warnt, auf dem Gerät und im Büro, und sperrt nichts; die Werte stehen im neuen Regelpaket
  `working-time`. Im Büro zeigt "Zeiten" jede Person Woche für Woche mit den Hinweisen jedes Tages,
  der Auftrag die Summe je Person. Die Zeit der anderen sieht nur, wer `time.read` hat, und auf das
  Gerät eines Monteurs kommt nur seine eigene; ein Gerät, das die Person wechselt, holt neu ab. Einen
  Standort gibt es nur mit Einwilligung, die jede Person selbst gibt und widerruft, und nur bei Start
  und Stopp. Neu sind Migration 0036, die Rechte `time.read` und `time.write` und die Routen
  `/time/consent` und `/time/people`.
- Die Dokumentenablage (#77). Bis dahin gab es für Dateien ein Volume im Container und sonst
  nichts, und neben der Software lag weiter ein Ordner auf dem Dateiserver. Jetzt hängen Dateien
  an Kunde, Objekt, Anlage und Auftrag, im Büro unter "Dateien" und auf der Baustelle unter "Fotos
  und Dateien" mit "Foto aufnehmen"; eine neue Fassung legt sich über die alte, ohne sie zu
  verdrängen. Fotos werden auf dem Gerät auf 2048 Pixel verkleinert und bekommen eine Vorschau, das
  Original auf Wunsch; ohne Netz warten sie auf dem Gerät und gehen beim nächsten Abgleich hoch, die
  Datei vor der Fassung. Hochgeladen wird nach Hash (`PUT /files/:sha256`), ausgeliefert nur nach der
  Fassung und nur an den eigenen Betrieb, angezeigt nur, was an seinen ersten Bytes als Bild oder PDF
  erkannt ist. Neu sind Migration 0035, die Rechte `attachment.read` und `attachment.write` für alle
  Rollen, Version 2 der lokalen Ablage und `blob:` für Bilder in der Content-Security-Policy.
- Ansprechpartner an Kunde und Objekt (#121). Die Tabelle stand seit dem Datenmodell-Kern im
  Abgleich, eine Oberfläche dafür gab es nicht, und beim Schneiden von Phase 1 war für sie kein
  Issue entstanden. Im Büro stehen sie an der Kundenakte und am Objekt, lassen sich anlegen,
  ändern und entfernen; auf der Baustelle zeigt der Auftrag die des Kunden und die des Objekts
  getrennt, Telefon und E-Mail zum Antippen, und anlegen geht dort auch ohne Netz. Ändern und
  Entfernen laufen über die neue Route `/contacts`, die Verweise und die Regel "genau ein
  Elternteil" prüft wie der Abgleich. Auf dem Konfliktbildschirm heißt ein Ansprechpartner jetzt
  mit Vor- und Nachnamen statt "Ansprechpartner ohne Bezeichnung".
- Ein Konflikt an einem inzwischen festgeschriebenen Beleg lässt sich als neuer Entwurf anlegen
  (#139). Bis dahin blieben "Fassung vom Gerät übernehmen", was am festgeschriebenen Beleg ein
  zweites Mal scheitert, und "Stand im System behalten", und wer ohne Netz an einem Regiebericht
  weitergeschrieben hatte, den das Büro inzwischen festgeschrieben hatte, verlor seine Arbeit.
  Jetzt entsteht für denselben Kunden und Auftrag ein Entwurf, dessen Betreff den
  festgeschriebenen Beleg nennt: ein Nachtrag mit den neuen Positionen, wenn das Gerät nur
  welche angelegt hat, sonst der ganze Beleg, wie das Gerät ihn wollte. Alle Konflikte eines
  Belegs landen in einem Entwurf, so wie ADR 0005 es in Punkt 4 vorsieht.
- Die Instanz sichert sich jede Nacht selbst, und das Büro sieht, wann zuletzt (#130). Der neue
  Dienst `backup-schedule` startet mit ihr, sichert um 02:30 Uhr und holt eine versäumte Nacht
  nach, sobald der Rechner wieder läuft; eine Instanz ohne Betrieb sichert er nicht, damit sie
  nach einem Plattenverlust keine Sicherung mit Daten verdrängt. Jede Sicherung hält fest, wann
  sie fertig wurde, und die Anwendung liest nur diesen Eintrag: unter "Einstellungen",
  "Sicherung" und als Warnung oben im Büro, wenn die letzte älter als zwei Tage ist. Bis dahin
  lief eine Sicherung nur, wenn jemand daran dachte. Die README beschreibt `BACKUP_TARGET` auf
  einer anderen Maschine als Regelfall.
- Der Nullsteuersatz für Photovoltaik nach § 12 Abs. 3 UStG (#127). Seit dem 01.01.2023 gilt
  0 % auf Solarmodule, wesentliche Komponenten und Speicher samt Installation an den Betreiber
  einer Anlage auf oder bei Wohnungen; OpenGewerk kannte nur 19 und 7 %, und jede Rechnung über
  eine PV-Anlage an einen privaten Haushalt wäre mit 19 % entstanden. Der Satz steht als
  `vat.zero` ab 2023 im Regelpaket, ist je Position wählbar und nennt beim Wählen die
  Voraussetzungen, bildet eine eigene Steuergruppe mit der Fundstelle auf dem Beleg und geht als
  Kategorie `Z` in XRechnung und ZUGFeRD. Der neue Wert im Enum `vat_rate` kommt mit
  Migration 0034; ihre Rücknahme bricht ab, solange eine Position ihn trägt.
- Eine Erinnerung für Regelpakete, die ablaufen (#150). Der Basiszinssatz endet am
  31.12.2026, weil der nächste Wert erst zum Jahreswechsel feststeht, und danach rechnet die
  Engine keine Verzugszinsen mehr. Ein Paket, das so erneuert wird, sagt es jetzt selbst
  (`renewal`), und der Workflow "Regelpakete erneuern" öffnet jeden Montag, dreißig Tage vor
  einem solchen Ende, ein Issue mit dem, was zu tun ist; einmal, nicht jede Woche.
- Die Anlagenstruktur (#70): unter einer Anlage ihre Verteiler, darin Felder, Stromkreise
  und Betriebsmittel. Im Büro werden sie angelegt, geordnet, geändert und gelöscht, auf der
  Baustelle gelesen und ohne Netz ergänzt, etwa um den Stromkreis, der im Verteiler fehlt.
  Je Stromkreis stehen Verbraucher, Schutzeinrichtung mit Art, Charakteristik und
  Nennstrom, der RCD mit Typ und Bemessungsdifferenzstrom und die Leitung mit Typ,
  Aderzahl, Querschnitt, Länge und Verlegeart; `circuitProblems` aus `domain` prüft sie im
  Formular und im Abgleich mit denselben Sätzen. Die Tabellen gab es seit Phase 0, nur
  füllen ließen sie sich nicht. Sie sind das Gerüst, in dem das Prüfprotokoll nach
  VDE 0100-600 seine Messwerte je Stromkreis erfasst (Migration 0030)
- Das Stromkreisverzeichnis als PDF für die Verteilertür, im Querformat, ein Verteiler je
  Seite, mit dem Betrieb, der es führt, und dem Tag der letzten Änderung
  (`GET /installations/:id/circuit-chart`, mit `?board=` für einen Verteiler). Gedruckt wird
  bei jedem Abruf aus dem Stand des Servers, gespeichert wird es nicht, weil es anders als
  ein Beleg keinen Vorgang festhält

- Belehrungen an Belegen, zuerst die Widerrufsbelehrung nach § 312g BGB (#109). Mitgeliefert
  sind die Muster-Widerrufsbelehrung und das Muster-Widerrufsformular aus den Anlagen 1 und 2
  zu Art. 246a EGBGB, als Fassungen mit Gültigkeitszeitraum und Fundstelle wie ein
  Regelpaket, dazu ein Vordruck für den Beginn vor Ablauf der Widerrufsfrist. Der Inhaber
  pflegt sie unter "Einstellungen", "Belehrungen": eigene anlegen, die mitgelieferten ändern
  und das Original wiederherstellen; ein geändertes Muster ist gekennzeichnet, und der
  Bildschirm sagt, dass die Absicherung aus Art. 246a § 1 Abs. 2 Satz 2 EGBGB damit entfällt.
  Am Beleg werden sie nach Belegart und Kunde vorgeschlagen und je Beleg ein- und
  ausgeschaltet, mit der Wahl zwischen Arbeiten und einer Lieferung mit Montage. Was mit dem
  Beleg hinausgeht, steht im PDF nach dem Beleg und damit in der E-Mail, der Vordruck liegt
  als eigenes Blatt bereit. Eingefroren wird der Wortlaut mit dem Beleg, in Fassung 8 des
  eingefrorenen Stands, so wie das Kundenportal ihn später zeigt. Fehlt im Briefkopf eine
  Angabe, die eine Belehrung nennt, etwa die Telefonnummer, wird der Beleg nicht
  festgeschrieben: nur das zutreffend ausgefüllte Muster sichert die Widerrufsfrist
  (Migrationen 0027 und 0028)

- Das Zahlungsziel: der Inhaber stellt unter "Einstellungen" und dort "Zahlungsziel" ein,
  wie viele Tage ein Kunde zum Bezahlen hat, vorgegeben sind 14, gültig ab einem Tag wie
  die übrigen Einstellungen. Jeder Beleg kann in seinem Kopf ein eigenes haben, und ein
  Folgebeleg übernimmt es (Migration 0026). Angebot, Kostenvoranschlag und
  Auftragsbestätigung drucken die Tage, eine Rechnung den Tag, bis zu dem sie bezahlt sein
  soll; die E-Rechnung trägt beides (BT-20, BT-9). Eingefroren wird es mit dem Beleg, in
  Fassung 7 des eingefrorenen Stands, damit eine spätere Änderung keine Rechnung verschiebt,
  die schon draußen ist
- Die Nummernkreise im Büro: je Kreis das Muster und die nächste Nummer, mit einer Vorschau
  des nächsten Belegs beim Tippen. Ein neues Muster gilt ab dem nächsten Beleg, die nächste
  Nummer lässt sich nur erhöhen, etwa um die Zählung eines bisherigen Programms
  fortzusetzen. Ändern darf der Inhaber. Das Muster lag schon je Betrieb in der Datenbank,
  ließ sich aber nur per SQL ändern (`GET` und `PUT /settings/number-ranges`)
- Ein Eintrag "Einstellungen" im Büro, der Briefkopf, Steuern, Nummernkreise,
  E-Mail-Einstellungen und Zugänge an einer Stelle sammelt. Die Bildschirme liegen jetzt
  unter `/einstellungen/...`

- Ein Befehl zum Starten, beim ersten Mal wie bei jedem Update: `sh docker/start.sh`.
  Beim ersten Start legt er `docker/.env` an und erzeugt jedes Passwort und jeden
  Schlüssel darin selbst, in der Konsole stehen nur die Namen, nie die Werte; gefragt wird
  nur nach der Adresse der Instanz. Danach migriert er und startet in der Reihenfolge, die
  ein Update braucht. `docker/setup.sh` richtet nur die Datei ein
- Eine Instanz mit einem Platzhalter aus der Vorlage startet nicht mehr, sondern nennt die
  Variable und verweist auf das Skript. Vorher lief sie mit einem Datenbankpasswort, das
  jeder kennt, der die Vorlage gelesen hat

- E-Mail-Einstellungen im Büro: jeder Betrieb richtet seinen eigenen Mailserver ein, mit
  Server, Port, Verschlüsselung, Anmeldung und Absenderadresse, statt einen für die ganze
  Instanz in der `.env`. Sehen und ändern dürfen das nur die neuen Rechte `mail.read` und
  `mail.write`, anfangs nur der Inhaber. Speichern prüft die Verbindung und meldet, ob sie
  funktioniert; eine neue Verbindung, die der Server ablehnt, wird nicht gespeichert
  (Migration 0025)
- Das Passwort des Mailservers wird mit AES-256-GCM versiegelt, unter einem Schlüssel aus
  `SESSION_SECRET`, in der Tabelle `secrets`, die das Audit-Log nicht beobachtet. Keine
  Route gibt es zurück
- Eine eigene Signatur unter jeder E-Mail, mit den Platzhaltern `{benutzer}` für den
  Namen dessen, der verschickt, und `{briefkopf}` für den Briefkopf. Bei automatischen
  E-Mails fällt die Zeile mit `{benutzer}` weg

- Ein neuer Zugang lässt sich unter "Zugänge" per E-Mail einladen, statt den Link selbst
  weiterzugeben. Das Token entsteht erst beim Versand und steht nur in der Mail, weder im
  Postausgang noch im Audit-Log; scheitert ein Versuch, gilt nur der Link aus dem nächsten.
  Die offenen Einladungen zeigen, ob die E-Mail angekommen ist (Migration 0024)

- Ein Regiebericht, den der Kunde auf der Baustelle unterschreibt, geht auf Wunsch gleich
  danach per E-Mail an diesen Kunden, als PDF mit der Unterschrift. Ein- und ausgeschaltet
  wird das vom Inhaber auf dem neuen Bildschirm "E-Mail-Einstellungen", ab heute und nie
  rückwirkend (`report.mail_on_signature`, Migration 0023). Der Bildschirm sagt dem Büro
  auch, ob der Betrieb einen Mailserver hat und von welcher Adresse er verschickt
  (`GET /settings/mail`)
- Ein unterschriebener Regiebericht lässt sich über die Karte "Per E-Mail" auch vor seiner
  Nummer verschicken, etwa wenn beim Kunden erst später eine Adresse dazukommt

- Ein festgeschriebener Beleg geht aus dem Büro per E-Mail an den Kunden, mit der Datei, die
  zu ihm passt: ein Unternehmen im Inland bekommt das ZUGFeRD-PDF, alle anderen das PDF.
  Die Karte "Per E-Mail" am Beleg zeigt, was verschickt wurde und ob es ankam, und nimmt
  eine andere Adresse für eine einzelne Nachricht an. Verschicken darf, wer festschreiben
  darf. Fehlt einer E-Rechnung, die schon Pflicht ist, etwas, lehnt der Versand mit der
  Liste der Lücken ab (Migration 0022)
- Die Dateien eines festgeschriebenen Belegs, PDF, XRechnung und ZUGFeRD-PDF, entstehen für
  die Routen und für den Versand an einer Stelle (`DocumentFiles.issued`), damit Download
  und Mail dieselben Bytes tragen

- Versand von E-Mails über SMTP, über den Mailserver, den jeder Betrieb in seinen
  E-Mail-Einstellungen einrichtet. Ein Betrieb ohne Mailserver verschickt nichts, und für
  ihn wird auch nichts geschrieben
- Ein Postausgang für E-Mails (`mail_outbox`, Migration 0021): jede Nachricht wird erst
  geschrieben und dann von einem Job verschickt, der jede Minute läuft. Antwortet der
  Mailserver nicht, wartet sie und wird zwanzigmal über gut zwei Tage erneut versucht,
  denn ein Ausfall von zwei Stunden darf keine Nachricht kosten; gelöscht wird keine
- Eine fällige Aufgabe erreicht die verantwortliche Person am Morgen ihres Tages per
  E-Mail, einmal je Aufgabe und Tag, mit dem Betrieb als Absender
- Nachrichten entstehen nur über `notifications/` und werden nur aus `mail/` verschickt.
  Ein Test hält fest, dass kein anderes Modul selbst verschickt, damit es bei einem
  Absender und einer Stelle für die Vorlagen bleibt

- Auf dem Bildschirm "Steuern" erklärt der Inhaber jetzt auch die Kleinunternehmerregelung
  nach § 19 UStG und die Ist-Versteuerung nach § 20 UStG, jeweils ab einem Tag, den er
  selbst wählt, mit Verlauf und freiwilliger Grundlage. Die Kleinunternehmerregelung ließ
  sich bisher nur über die Schnittstelle setzen, die Ist-Versteuerung gar nicht. Grenzen
  und Fundstellen kommen aus den Regelpaketen
- Ab 2028 trägt eine Rechnung mit ausgewiesener Umsatzsteuer die Angabe „Versteuerung nach
  vereinnahmten Entgelten“, wenn der Betrieb an ihrem Datum die Ist-Versteuerung erklärt
  hat, im PDF und in der E-Rechnung. § 14 Abs. 4 Satz 1 Nr. 6a UStG verlangt sie von da
  an, weil der Kunde die Vorsteuer aus einer solchen Rechnung erst nach der Zahlung
  abziehen darf
- Das Regelpaket `cash-accounting` mit der Umsatzgrenze der Ist-Versteuerung seit 2012,
  im Paket `invoice` der Stichtag der neuen Angabe und die Einstellung
  `cash_accounting.permitted` (Migration 0020). Die Feature-Gliederung kennt die
  Ist-Versteuerung seit v2.7

- Aufgaben mit Fälligkeit, verantwortlicher Person und Status, auf Wunsch an einem Kunden,
  Objekt oder Auftrag. Sie stehen an dem Datensatz, an dem sie hängen, und in einer
  eigenen Liste unter "Aufgaben", weil eine Aufgabe nur am Kunden morgens niemand findet
  und eine nur in der Liste bei der Arbeit am Kunden übersehen wird
- Auf der Baustelle stehen die eigenen offenen Aufgaben über den Aufträgen, und an jedem
  Auftrag lässt sich eine notieren. Aufgaben gehen durch den Postausgang wie alles, was
  vor Ort entsteht, also auch ohne Netz
- Wer eine Aufgabe geschrieben hat, trägt ein Trigger aus der Anfrage ein, und eine
  Aufgabe ohne menschlichen Urheber lässt sich anlegen. Das ist der Weg, den die
  Fristen-Engine aus Phase 2 nehmen wird, damit sie keinen zweiten braucht
- Die verantwortliche Person muss im Betrieb arbeiten und darf nicht gesperrt sein. Der
  Abgleich lehnt sonst den einen Vorgang ab, ein Fremdschlüssel auf die Mitgliedschaft
  hält es zusätzlich in der Datenbank fest
- `GET /tasks/assignees` nennt die Namen der Belegschaft für die Auswahl, an jeden mit
  `task.read` und ohne Adressen oder Rollen, denn die Liste der Zugänge liest nur der
  Inhaber
- Die Vorschau bringt drei Aufgaben mit, eine davon überfällig und eine erledigt

- Der Bildschirm "Steuern" im Büro. Dort erklärt der Betrieb den Übergang von 2027 nach
  § 27 Abs. 38 Satz 1 Nr. 2 UStG und nimmt ihn wieder zurück, mit Verlauf und einer
  freiwilligen Grundlage; Jahr, Grenze und Frist kommen aus dem Regelpaket. Bisher ging
  das nur über die Schnittstelle, und ohne Erklärung hält die Pflicht jede Rechnung für
  Arbeit aus 2027 auf, der für die E-Rechnung eine Angabe fehlt
- Die Karte "E-Rechnung" einer Rechnung für Arbeit aus 2027 verweist auf diese
  Erklärung, weil die Pflicht dort an ihr hängt

- Das ZUGFeRD-PDF einer festgeschriebenen Rechnung über `GET /documents/:id/zugferd`: das
  PDF, das die Rechnung aufbewahrt, mit der E-Rechnung im Profil EN 16931 als
  `factur-x.xml`, umgebaut zu PDF/A-3b. Fehlt das PDF noch, wird es dabei gedruckt und
  mit aufbewahrt, damit ein Kunde, der beide bekommt, zweimal dieselbe Seite sieht
- Das ZUGFeRD-PDF verlangt nur, was die Norm verlangt, und nicht die Zusätze von
  XRechnung. Eine Rechnung ohne Käuferreferenz geht damit als ZUGFeRD-PDF hinaus, auch
  wenn es für sie keine XRechnung gibt
- Die Karte "E-Rechnung" im Büro bietet nach dem Festschreiben beide Dateien an und
  trennt die Lücken: was der Norm fehlt, hält beide auf, was nur XRechnung verlangt, nur
  sie. So ist an jeder Lücke zu sehen, welche Datei an ihr scheitert
- Der CI-Job "E-Rechnung gegen KoSIT und Mustang" druckt Musterrechnungen mit dem echten
  Renderer und prüft die ZUGFeRD-PDFs mit Mustang, als PDF/A-3 und gegen die Regeln von
  Factur-X. Ob ein PDF als PDF/A-3 durchgeht, hängt an dem, was Chromium schreibt, und
  das zeigt nur der echte Renderer

- Eine Rechnung an ein Unternehmen im Inland geht als E-Rechnung hinaus, eine an eine
  Privatperson oder ins Ausland als PDF. Das entscheiden die Stammdaten des Kunden, wie
  die Rechnung ihn festhält, und kein Schalter am Beleg, weil ein Schalter irgendwann
  falsch gesetzt würde. Rechnungen bis 250 Euro und jede Rechnung eines
  Kleinunternehmers gehen nach § 33 Satz 4 und § 34a Satz 4 UStDV weiter als PDF
- `GET /documents/:id/xrechnung` schreibt beim ersten Abruf aus dem eingefrorenen Stand
  eine XRechnung in UN/CEFACT CII nach XRechnung 3.0, hält sie vor dem Speichern gegen
  das XML-Schema und gibt danach nur noch diese Datei heraus. Die Schemadateien liegen im
  Repository, weil eine selbst betriebene Installation eine Rechnung auch ohne Netz
  schreiben können muss
- Das Regelpaket `e-invoice` sagt, ab wann die E-Rechnung Pflicht ist: seit 2025 nach
  § 14 Abs. 2 Satz 2 Nr. 1 UStG, mit den Übergängen nach § 27 Abs. 38 UStG. Den Übergang
  von 2027 erklärt der Betrieb als Einstellung, weil OpenGewerk den dafür maßgeblichen
  Vorjahresumsatz vor der Buchhaltung nicht kennt; ohne Erklärung gilt die Pflicht
- Ist die E-Rechnung Pflicht, wird eine Rechnung, der dafür eine Angabe fehlt, nicht
  festgeschrieben. Vorher wird sie festgeschrieben und die Karte "E-Rechnung" sagt, was
  fehlt, denn erst ab dann ist das PDF allein keine ordnungsgemäße Rechnung mehr
- Die Käuferreferenz, bei einer Behörde die Leitweg-ID, als Feld in den Stammdaten des
  Kunden. Sie steht beim Kunden und nicht an der Rechnung, weil eine Behörde eine
  Leitweg-ID hat und nicht eine je Rechnung
- Ein CI-Job hält neun Musterrechnungen gegen den Validator der KoSIT, in fester Fassung
  und mit SHA-256 geprüft. Die Geschäftsregeln von EN 16931 und XRechnung sind
  Schematron und brauchen Java, das in der Anwendung nicht läuft

- Eine festgeschriebene Rechnung lässt sich stornieren, im Büro über "Stornieren" und
  über `POST /documents/:id/cancellation`. Die Stornorechnung spiegelt den eingefrorenen
  Stand der Rechnung mit umgekehrtem Vorzeichen und bekommt die nächste Nummer aus dem
  Kreis der Rechnungen; neu gerechnet wird nichts, damit sie auf den Cent aufhebt, was
  verschickt wurde
- Die Stornorechnung nennt die aufgehobene Rechnung unter "Zur Rechnung" und in einem
  Satz über den Positionen, und ohne diesen Verweis wird sie nicht festgeschrieben. Er
  ist nach § 31 Abs. 5 UStDV Pflicht, der eingefrorene Stand trägt ihn dafür in Fassung 5
- Hat die Rechnung Abschlagsrechnungen abgezogen, gibt die Stornorechnung sie als
  zurückgenommenen Abzug zurück, damit beide Rechnungsbeträge zusammen null ergeben
- In einer Kette wird die spätere Rechnung zuerst storniert. Baut eine festgeschriebene
  Rechnung auf der zu stornierenden auf, antwortet die Route mit 409 und ihrer Nummer,
  denn die spätere hat die frühere schon abgezogen
- Eine Stornorechnung entsteht nur über ihre Route, Migration 0016 lehnt jeden anderen
  Weg ab, auch direkt an der Datenbank. Nur dort entsteht sie aus dem eingefrorenen Stand
  der Rechnung, die sie aufhebt

- Schlussrechnung und kumulierte Abschlagsrechnung als Glieder der Belegkette: aus
  Angebot, Kostenvoranschlag, Auftragsbestätigung und der vorigen Abschlagsrechnung, aus
  dem Regiebericht nur die Schlussrechnung, weil er fertige Arbeit festhält
- Jede Abschlagsrechnung und die Schlussrechnung ziehen ab, was die Abschlagsrechnungen
  davor in ihrer Kette gestellt haben, netto und Steuer je Satz, aus deren eingefrorenem
  Stand und nie neu gerechnet. So ergeben alle Rechnungen einer Kette zusammen genau die
  ganze Leistung, auch über einen Wechsel des Steuersatzes hinweg; einzeln besteuert tun
  sie das nicht
- Abgezogen wird, was gestellt wurde, und nicht, was gezahlt wurde. Zahlungen kennt die
  Anwendung erst mit Finance in Phase 3, und die Lesart gehört vor die fachkundige
  Abnahme in #31
- Fassung 4 des eingefrorenen Belegstands trägt die Abzüge und den Rechnungsbetrag. PDF
  und Büro zeigen Gesamtleistung, jeden Abzug mit Nummer und Datum und den
  Rechnungsbetrag mit Steuer je Satz, beide aus derselben Funktion, damit sie dieselben
  Zahlen zeigen
- Das Büro trägt den Leistungszeitraum einer Rechnung im Kopf ein, eine Schlussrechnung
  aus dem Regiebericht nimmt dessen Datum als Tag der Leistung. Ohne ihn wird eine
  Schlussrechnung nicht festgeschrieben, weil § 14 Abs. 4 Nr. 6 UStG ihn verlangt

- Der Regiebericht auf der Baustelle: was gemacht wurde, Arbeitszeit und Material, ohne
  Netz geschrieben. Alles geht durch den Postausgang, auch die Unterschrift, denn
  geschrieben wird im Keller
- Der Kunde unterschreibt auf dem Gerät genau die Seite, die er sieht: die Unterschrift
  trägt einen Fingerabdruck über Text und Zeilen, und der Server nimmt sie nur für
  diesen Stand an. Hat das Büro inzwischen etwas ergänzt, wird sie als Konflikt
  abgelehnt und muss neu geleistet werden, statt eine Seite zu bestätigen, die der Kunde
  nie gesehen hat
- Mit der Unterschrift ist der Bericht `signed` und ändert sich nicht mehr: Postausgang,
  Routen und Datenbank lehnen jede Änderung ab, jede mit ihrem Grund. Die Unterschrift
  soll zu dem passen, was unterschrieben wurde
- Ein Regiebericht zeigt keine Preise, im PDF wie im Büro. Er hält fest, was geleistet
  wurde, bepreist wird die Rechnung daraus
- Die Unterschrift ist ein Pfad aus ganzen Zahlen in einem Rahmen von 1000 mal 400, und
  Server wie Datenbank prüfen seine Form. So gelangt über diesen Weg kein Markup in SVG
  oder PDF

- `pnpm run preview` startet eine Vorschau ohne Anmeldung: ein Beispielbetrieb in einer
  eigenen Datenbank `opengewerk_preview`, angelegt über die echten Routen, jede Anfrage
  mit der Rolle Inhaber, der Server auf 127.0.0.1:23700. Damit lässt sich die Oberfläche
  ansehen und durchklicken, ohne ein Konto anzulegen
- Die Vorschau steht in keinem Abbild, startet nicht mit `NODE_ENV=production`, lauscht
  nur auf 127.0.0.1 und nimmt nur eine lokale Datenbank, deren Name auf `_preview`
  endet. Eine Instanz, in der jede Anfrage als Inhaber gilt, darf nirgends sonst laufen

- Angebot und Kostenvoranschlag am Auftrag, als zwei Belegarten über zwei Knöpfe und
  nicht als eine mit Schalter. Ein Kostenvoranschlag ist eine Schätzung ohne Gewähr
  (§ 649 BGB), ein Angebot sagt einen Preis zu, und ein Feld mit Vorgabe verschickt
  irgendwann das Falsche
- Titel als Zeile ohne Betrag, mit einer Summe unter jedem Titel. Die Gliederung rechnet
  `outlineRows` in `domain` für Bildschirm und PDF, damit Position 2.3 auf beiden
  dieselbe ist
- Texte über und unter den Positionen, dazu Textbausteine unter "Textbausteine" im
  Büro. Einsetzen kopiert den Text, eine spätere Änderung am Baustein ändert also keinen
  Beleg
- Die Auftragsbestätigung entsteht aus dem festgeschriebenen Angebot über
  `POST /documents/:id/successors`, mit allen Zeilen in einer Transaktion und dem Verweis
  auf den Vorgänger, und der Belegbildschirm zeigt die Kette in beide Richtungen. So
  beschreibt Abschnitt 1.4 der Feature-Gliederung die Belegkette

- Der Briefkopf im Büro: Anschrift, Kontakt, Steuernummer, USt-IdNr., Bankverbindung,
  Handelsregister, Vertretung und ein Logo als PNG oder JPEG bis 1 MB. Ändern darf ihn
  nur der Inhaber, das Büro liest mit. Aus ihm kommen die Angaben zum Betrieb, die
  § 14 UStG auf jeder Rechnung verlangt
- Vor dem Festschreiben prüft `domain` die Pflichtangaben nach der Liste, die der Beleg
  braucht: § 14 Abs. 4 UStG als Regel, § 33 UStDV für Kleinbeträge bis 250 Euro und
  § 34a UStDV für Kleinunternehmer seit 2025. Fehlt etwas, antwortet die Route mit 422
  und nennt jeden Punkt mit Paragraf, und der Zähler bleibt stehen, damit keine Nummer
  an eine Rechnung geht, die so nicht hinausgehen darf
- Grenze und Stichtag der vereinfachten Rechnungen stehen im Regelpaket `invoice`, und
  der Leistungszeitraum ist ein neues Feld am Beleg, weil § 14 Abs. 4 Nr. 6 UStG ihn
  verlangt und es ihn bisher nicht gab
- Beim Festschreiben hält `document_snapshots` fest, was der Beleg sagt, in derselben
  Transaktion wie die Nummer, und ein Trigger lehnt jede Änderung ab. Zieht der Kunde
  später um, bleibt die Rechnung, wie sie war
- `GET /documents/:id/pdf` druckt einen festgeschriebenen Beleg beim ersten Abruf aus
  diesem Stand, legt das PDF inhaltsadressiert im Dateispeicher ab und gibt danach nur
  noch diese Bytes zurück. Festschreiben braucht den Renderer damit nicht, und fehlt er,
  kommt 503 mit dem Befehl, der ihn startet
- Die Vorlage folgt DIN 5008 Form B, damit die Anschrift im Fenster landet, und bettet
  Barlow ein, damit ein Update des Renderer-Abbilds den Umbruch nicht ändert. Ein
  Entwurf trägt "Entwurf" quer über jeder Seite und wird nie gespeichert, damit ein
  ausgedruckter Entwurf nicht für den Beleg gehalten wird

- Unter "Zugänge" stehen im Büro die Konten des Betriebs mit Rollen, Zustand und letzter
  Anmeldung. Ein Zugang entstand bisher nur über `add-staff` auf der Kommandozeile, und
  ein Betrieb öffnet keine SSH-Sitzung, um jemanden in den Urlaub zu schicken
- Ein neuer Zugang entsteht als Einmal-Link, das Passwort wählt die eingeladene Person
  selbst. Ein Passwort, das ein Kollege kennt und das dann drei Jahre bleibt, ist
  schlechter als eines, das niemand kennt. Gespeichert wird vom Token nur sein SHA-256,
  der Link gilt sieben Tage und wirkt einmal
- Gesperrt wird statt gelöscht, und sofort: die Sitzungen im Betrieb enden gleich und
  nicht erst beim Ablauf, der auf einem registrierten Gerät dreißig Tage beträgt. Die
  Sperre hängt an der Zugehörigkeit, ein Betrieb kann also niemanden aus dem
  Nachbarbetrieb aussperren
- Der letzte Inhaber lässt sich weder sperren noch entmachten, sonst führte der Weg
  zurück nur über psql
- `membership.read` und `membership.write` gehören ausschließlich zur Rolle Inhaber und
  nicht zum Büro: wer Rollen vergeben kann, kann sich selbst die des Inhabers geben

- `add-staff` erzeugt ein Passwort, wenn `OPENGEWERK_PASSWORD` fehlt, und gibt es einmal
  auf der Standardausgabe aus. Bei einer unbeaufsichtigten Installation brach der Befehl
  bisher ab, und dann denkt sich jemand `Test1234!` aus
- Das Passwort besteht aus fünf Fünfergruppen aus 32 Zeichen ohne `i`, `l`, `o` und `u`,
  zusammen 125 Bit. Es wird von einem Terminal abgelesen und einmal von Hand getippt, und
  ein Zeichen, bei dem jemand raten muss, kostet mehr als das Bit, das es trägt
- Gab es das Konto schon, sagt der Befehl das und gibt kein Passwort aus. Ein Konto, das
  es schon gab, behält sein Passwort, und ein ausgegebenes neues funktionierte nicht

- Die Ersteinrichtung im Browser: solange es weder einen Betrieb noch ein Konto gibt,
  zeigt die Anwendung statt der Anmeldung ein Formular für Betrieb und Inhaber und legt
  Betrieb, Konto und Zugehörigkeit in einer Transaktion an. Vorher brauchte eine neue
  Instanz ein `INSERT` über psql und `add-staff`, und der so angelegte Inhaber kam nicht
  über die Betriebswahl hinaus
- Direkt danach wird der zweite Faktor eingerichtet, mit QR-Code und
  Wiederherstellungscodes. Er gilt erst, wenn ein Code aus der App gestimmt hat, sonst
  sperrt ein falsch abgetippter Schlüssel dieselbe Person aus
- Ob die Ersteinrichtung erscheint, entscheidet eine Abfrage an die Datenbank und kein
  Schalter in der `.env`. Einen Schalter stellt irgendwann jemand zurück, und dann legt
  der nächste Besucher einen zweiten Inhaber an; die Abfrage läuft unter einer
  Vorgangssperre, damit zwei gleichzeitig geöffnete Bildschirme einen Betrieb anlegen und
  nicht zwei
- Die schreibende Route der Ersteinrichtung prüft Herkunft und Inhaltstyp selbst und
  lässt nur einen Lauf gleichzeitig zu. Sonst könnte ein Formular auf einer fremden Seite
  eine frische Instanz übernehmen, und Argon2id wäre unangemeldet bestellbar

- Die erste Oberfläche, eine Codebasis mit zwei Einstiegen nach ADR 0004: `/` für das
  Büro mit Kundenliste, Kundenakte, Objekt, Anlage, Aufträgen und der Geräteliste, `/m`
  für die Baustelle mit den offenen Aufträgen und dem Konfliktbildschirm. Eine
  Installation zeigt damit nicht mehr nur eine API, sondern eine Anwendung, mit der sich
  arbeiten lässt
- Der Abgleich-Client im Browser: IndexedDB je Betrieb, Postausgang und Konflikte. Die
  Regeln bleiben in `domain`, so rechnet das Gerät dieselbe Antwort aus wie der Server,
  bevor es etwas schickt
- Der Postausgang wird über den Serverstand gelegt und nicht in die lokale Kopie
  geschrieben. Lehnt der Server einen Vorgang ab, stünde der abgelehnte Wert sonst für
  immer auf dem Bildschirm, ohne irgendwo sonst zu existieren
- Die Geräteerkennung schlägt den passenden Einstieg vor und leitet nicht um. Eine
  Weiterleitung vom Büro ließe ein Telefon erst das eine und dann das andere Bündel laden
- Die Liste auf der Baustelle heißt "Offene Aufträge" und nicht "Meine Aufträge". Eine
  Zuordnung von Personen zu Aufträgen gibt es im Modell noch nicht, und "Meine" wäre ein
  Versprechen, das die Daten nicht halten
- Das Bündelbudget aus ADR 0004 als Prüfung in der CI, gemessen an den gebauten
  HTML-Dateien und nicht an einer Liste, die jemand pflegen müsste

- Zwei Tests halten den Teiler der Verzugszinsrechnung fest: den Betrag selbst und dass
  ein volles Jahr genau den Jahreszins trägt. Die Prüfungen ringsum vergleichen nur
  Ergebnisse miteinander und wären mit jedem Teiler grün gewesen

- Belegpositionen mit Reihenfolge, Einheit, Menge in Tausendsteln, Einzelpreis in Cent
  und dem Steuersatz als Schlüssel in die Regel-Engine. Der Beleg war bis dahin ein Kopf
  ohne Inhalt, eine Rechnung ließ sich nicht stellen
- `GET /documents/:id/totals` rechnet die Summen jedes Mal aus den Zeilen, mit dem
  Belegdatum und nicht mit heute. Eine Summe am Beleg wäre dieselbe Zahl an einem
  zweiten Ort, und zwei Orte laufen auseinander
- Erst je Steuersatz summieren, dann einmal besteuern. Jede Zeile einzeln zu besteuern
  ergibt bei etwa jeder dritten Rechnung einen anderen Betrag, weil jede Zeile für sich
  rundet
- Die Nettosumme der Zeile wird gespeichert, weil die gerundete Zahl die ist, die der
  Kunde gesehen hat, und von einem Check gehalten, der über `numeric` rechnet: nur dort
  rundet PostgreSQL kaufmännisch
- Die Positionen frieren mit ihrem Beleg ein, durchgesetzt von einem eigenen Trigger. Im
  Abgleich hängt die Regel dafür am Status des Belegs (`gateFrom`), weil eine Kopie des
  Status an der Zeile genau dann veraltet wäre, wenn jemand festschreibt
- Ein Beleg nach § 19 oder § 13b UStG trägt den vorgeschriebenen Hinweis statt einer
  Steuer von null, denn "0,00 EUR Umsatzsteuer" sagt etwas anderes und Falsches. Die
  Behandlung wird beim Anlegen abgeleitet und mit dem Festschreiben eingefroren, sonst
  schriebe ein geändertes Kennzeichen am Kunden die Rechnung vom letzten Jahr um

- Der CI-Job "Schreibweise" prüft neben Gedankenstrichen auch umgeschriebene Umlaute,
  gegen eine Wortliste und nicht gegen ein Muster auf Buchstabenpaare, denn die stehen
  in sehr vielen englischen Wörtern. Pfade, Dateinamen, Adressen und Kürzel in
  Großbuchstaben bleiben ASCII

- Anmeldung und Sitzungen nach ADR 0006: better-auth im Kern, Sitzungen als
  HttpOnly-Cookies, Passkeys und TOTP, Argon2id, Ratenbegrenzung mit Zählern in der
  Datenbank und Herkunftsprüfung gegen `TRUSTED_ORIGINS`. Bis dahin lehnte eine Instanz
  jede Anfrage an die Daten mit 401 ab, weil es keine Anmeldung gab
- Die `auth_`-Tabellen tragen die übliche Richtlinie umgedreht: erreichbar nur, solange
  kein Mandant gesetzt ist. Ein Benutzer gehört zur Instanz und nicht zu einem Betrieb,
  und so kann eine Anfrage, die in einem Betrieb arbeitet, die Belegschaft des
  Nachbarbetriebs nicht lesen
- Was ein Betrieb von einer Anmeldung sieht, steht in `tenant_sessions` und damit im
  Audit-Log. Ein Eintrag dort braucht einen Mandanten, und zwischen Passwort und
  Betriebswahl gibt es keinen
- Eine dritte Art von Route, angemeldet und noch ohne Betrieb (`@RequiresSession`), für
  die Betriebswahl. Sie kann kein Recht verlangen, weil Rechte aus einer Mitgliedschaft
  je Betrieb kommen, und öffentlich darf sie nicht sein
- Konten entstehen über `add-staff` auf der Kommandozeile, das Passwort kommt aus einer
  Umgebungsvariablen. Ein Argument stünde in der Prozessliste und im Verlauf der Shell
- Neu in der `.env`: `SESSION_SECRET`, `TRUSTED_ORIGINS` und `CLOSED`. Die erlaubten
  Herkünfte haben keinen Vorgabewert, weil eine Vorgabe den Schutz genau dort abschalten
  würde, wo niemand darüber nachgedacht hat

- Die Bausteine der Oberfläche: Design-Tokens in `packages/web/src/styles/tokens.css`,
  heller und dunkler Grund und acht Komponenten. ADR 0004 verlangt eigene Komponenten
  ohne UI-Kit, damit das Branding trägt, und ließ offen, was das Branding dann ist
- Kupfer hat vier Werte statt einem. Weiße Schrift auf dem reinen Markenkupfer erreicht
  3,88:1 und fällt bei jedem Knopf unter 18,66 px durch, also auch bei "Festschreiben"
- Zwei Dichten für Büro und Baustelle über `data-entry` und nicht über einen
  Umbruchpunkt, weil die beiden Einstiege zwei Eingabegeräte sind und keine zwei
  Bildschirmbreiten
- Barlow kommt aus dem Bündel und nicht von einem Schriftdienst. Eine selbst betriebene
  Instanz darf für ihre eigene Darstellung nicht am offenen Netz hängen
- Ein Kontrasttest rechnet jede Kombination aus Vordergrund und Fläche aus der
  Token-Datei nach, in beiden Grundtönen, und fand beim ersten Lauf drei Werte, die
  durchfielen. Er rechnet nicht im Browser, weil `color-mix()` dort Artefakte liefert

- Alle 26 Datensätze der Regelpakete sind gegen ihre Fundstelle vorgeprüft, die
  Basiszinssätze gegen die Tabelle der Bundesbank, die übrigen gegen die datierten
  Gesetzesfassungen; kein Wert wich ab. Die Befunde stehen als Notizen an den
  Datensätzen, dort wo jemand den Wert prüft, und nicht nur in einem Issue
- Ein Test verlangt von jedem Paket ein Prüfdatum in seiner Notiz. Die Pakete sind die
  eine Stelle, an der ein Wert falsch sein kann, ohne dass Code falsch ist, und ohne
  Datum weiß bei der nächsten Prüfung niemand, wann die letzte war

- Ein eigenes Recht `customer.create` neben `customer.write`, für Monteur, Büro und
  Inhaber: der Monteur legt beim Störungseinsatz offline einen Kunden an, ändern darf er
  bestehende weiterhin nicht. ADR 0005 beschreibt genau diesen Einsatz, und ADR 0006 gab
  dem Monteur bis dahin nur `customer.read`

- Speicher und Zähler sind eigene Anlagenarten. Bis dahin landeten sie auf `other` und
  verloren damit die eine Angabe, die sagt, was sie sind
- Ein Test hält jedes Enum der Datenbank Wert für Wert gegen die Liste im Code. Einen
  Wert in die Liste schreiben und die Migration vergessen besteht sonst Typprüfung,
  Linter und jeden Test und fällt erst an einer laufenden Installation auf

- Die Basiszinssätze bis zum 31.12.2026 sind eingetragen: 2,27 Prozent ab 01.01.2025,
  1,27 ab 01.07.2025, 1,27 ab 01.01.2026 und 1,52 ab 01.07.2026. Vorher gab die Engine
  für jeden Tag ab dem 01.01.2025 einen Fehler statt eines Verzugszinses, was die
  gewollte Reaktion war und das Mahnwesen blockiert hätte

- Zwei Verhaltenstests für `tenants` mit zwei Mandanten in der Datenbank: die Tabelle
  zeigt jedem genau seine eigene Zeile, und Anlegen, Umbenennen und Löschen werden
  abgewiesen. Es ist die einzige Tabelle, auf der die Policy den Primärschlüssel
  vergleicht statt einen Fremdschlüssel, und sie war bis hierher nie durchgespielt
- Der Migrations-Rundlauf prüft auch die Funktionen. Sieben der neun `CREATE FUNCTION`
  kommen ohne `OR REPLACE`, eine vergessene Rücknahme lässt das nächste Vorwärtsspielen
  also mit "function already exists" scheitern, und genau dafür gibt es die down-Dateien.
  Gegengeprüft mit einer entfernten Rücknahme, der Test nennt die Funktion beim Namen

- Die Paketgrenze aus ADR 0002 ist jetzt eine ESLint-Regel. `packages/domain` darf
  weder `@opengewerk/server` noch `@opengewerk/web` importieren, auch nicht über einen
  relativen Pfad. Gescheitert wäre ein solcher Import schon vorher, nur als fehlendes
  Modul und erst im Bau; jetzt steht die Regel im Editor und sagt, dass sie eine ist
- Der Discord-Server ist in der README verlinkt. Er ist für kurze Fragen gedacht und
  nicht als Ersatz für die Discussions: ein Chatverlauf ist nicht durchsuchbar

- Ein Update ist zwei Aufrufe: erst `docker compose run --rm --build migrate`, dann
  `docker compose up -d`. Die Reihenfolge ist keine Vorliebe. `up` allein erzeugt jeden
  Container mit geändertem Abbild neu, bevor es irgendeinen startet, der laufende
  Anwendungscontainer ist also schon weg, wenn die Migration anfängt. Schlägt sie dann
  fehl, steht die Instanz still statt weiterzulaufen. Nachgemessen am 19.09.2026
- Alle ausstehenden Migrationen laufen in einer einzigen Transaktion. Scheitert die
  dritte von drei, steht die Datenbank auf dem Stand davor und nicht irgendwo dazwischen.
  Der Preis ist, dass eine Migration nichts enthalten darf, was außerhalb einer
  Transaktion laufen muss; ein Test hält das fest
- Der Migrationslauf prüft die Hashes der bereits eingespielten Migrationen gegen die
  Dateien im Abbild und lehnt ab, wenn eine geändert wurde. Ohne diese Prüfung passiert
  schlicht nichts: drizzle vergleicht nur Zeitstempel, überspringt die geänderte Datei
  und meldet Erfolg. Gegengeprüft, die Tabelle blieb ungebaut und der Lauf sagte kein Wort
- Nach dem Lauf wird nachgesehen, ob wirklich alles eingespielt wurde. Eine Migration mit
  einem Zeitstempel vor dem der zuletzt eingespielten wird sonst stillschweigend
  übergangen, und das ist genau das, was zwei in der falschen Reihenfolge gemergte
  Branches hinterlassen
- Ein Abbild, das älter ist als die Datenbank, wird abgelehnt statt ausgeführt. Es kennt
  die Spalten nicht, die der neuere Stand angelegt hat
- Acht Tests für den Update-Pfad, darunter der Sprung von einem älteren Stand mit Daten
  über zwei Migrationen hinweg: Bestand, Spaltenvorgaben und Audit-Kette müssen danach
  unverändert sein, und die Kette muss von ihrem alten Kopf aus weiterlaufen
- Ein CI-Job fährt dasselbe mit Containern: ältere Fassung starten, Daten anlegen,
  aktualisieren, vergleichen, danach eine fehlerhafte Migration einsetzen und prüfen, dass
  der Aufruf abbricht, die Instanz weiterläuft und die Datenbank unberührt bleibt

- Sicherung und Rückspielen als Skripte, nicht als Anleitung. Ein Lauf schreibt
  Datenbank, Dateispeicher und die Köpfe der Audit-Ketten in ein Archiv, ein zweiter
  spielt es zurück und prüft danach nach, ob alles zurückgekommen ist
- Die Reihenfolge im Sicherungslauf ist Datenbank zuerst, Dateien danach. Andersherum
  hätte alles, was zwischen beiden Schritten hochgeladen wird, eine Zeile im Dump und
  keine Datei im Archiv, also einen Beleg, der auf nichts zeigt
- Drei Prüfungen nach dem Rückspielen: das Manifest gegen eine beschädigte Sicherung,
  bevor die Datenbank angefasst wird; die Dateinamen gegen den Hash ihres Inhalts, was
  ein inhaltsadressierter Speicher allein beantworten kann; die Audit-Ketten gegen die
  Sicherung
- `verify.sh` hält das Audit-Log einer laufenden Instanz gegen die Köpfe aus einer
  Sicherung, ohne etwas zurückzuspielen. Das ist die eine Prüfung, die die Kette in der
  Datenbank nicht an sich selbst vornehmen kann: wer den Trigger abschalten kann,
  rechnet die Kette nach einer Fälschung neu, und sie geht wieder auf. Gegengeprüft, die
  Prüfung in der Datenbank meldet danach "gebrochen bei: nirgends" und die gegen die
  Sicherung nennt den Mandanten
- Verschlüsselung der Archive über age mit einem öffentlichen Schlüssel. Die Maschine,
  die sichert, kann damit ihre eigenen älteren Sicherungen nicht lesen
- Aufbewahrung über `BACKUP_KEEP`, Ziel über `BACKUP_TARGET`, beides in der `.env`
- Der Dateispeicher aus ADR 0007 als eigenes Volume, und die Anwendung startet nicht,
  wenn sie nicht hineinschreiben kann. Ein falscher Mount sieht sonst genauso aus wie
  eine laufende Instanz, bis das erste Foto verloren geht
- Ein CI-Job, der den ganzen Weg fährt: Daten anlegen, sichern, beide Datenvolumes
  löschen, in die leere Instanz zurückspielen, Bestand und Audit-Ketten vergleichen und
  zuletzt prüfen, dass eine beschädigte Sicherung abgelehnt wird

- Betrieb über Docker Compose: ein Aufruf auf einer leeren Maschine liefert eine
  erreichbare Instanz mit migrierter Datenbank. Drei Dienste, dazu ein Migrationslauf,
  der sich vor jedem Start als Eigentümer der Tabellen anmeldet und danach beendet
- Ein Einstiegspunkt, der den Server startet, mit einer Identitätsquelle, die niemanden
  erkennt. Jede Route hinter dem Guard antwortet damit mit 401, und eine Instanz lässt
  sich betreiben, migrieren und messen, bevor es eine Anmeldung gibt. Der Notbehelf, der
  beim Bau der Rechte verworfen wurde, hätte jeden hereingelassen; dieser lässt keinen
  herein
- Ein Health-Endpunkt, der die Datenbank einbezieht: 200, solange sie antwortet, sonst
  503. Ein Server, dessen Datenbank weg ist, nimmt weiter Verbindungen an und scheitert
  an jeder Anfrage, und das als gesund zu melden machte aus einem lauten Ausfall einen
  leisen
- Eine Prüfung der Verbindungsadresse beim Start, die zwei Fehler abfängt, bevor sie
  teuer werden: eine Anwendung, die sich als Eigentümer der Tabellen oder als Superuser
  anmeldet, bekäme eine Mandantentrennung, die aussieht wie eine und keine ist. Und ein
  Passwort mit `/` oder `@` darin teilt die Adresse an der falschen Stelle, was als
  Namensauflösung für einen Rechner scheitert, den niemand gemeint hat
- Die Anbindung an den Renderer nach ADR 0007, gekapselt als `renderPdf(html)`. Fehlt der
  Dienst oder antwortet er nicht, kommt eine Meldung mit dem Befehl, der ihn startet,
  statt eines Absturzes. Antwortet er mit einer Ablehnung, ist das ein anderer Fehler,
  weil dann das Dokument falsch ist und nicht die Installation
- Ein Build über alle Pakete, damit es etwas zum Ausliefern gibt, und ein Abbild in zwei
  Stufen: gebaut mit allen Werkzeugen, ausgeliefert ohne sie, ohne Zugangsdaten, unter
  einem Benutzer ohne Rechte und mit einer eigenen Gesundheitsprüfung
- Ein CI-Job, der den Stapel so startet, wie eine Installation es tut, und prüft, dass
  die Instanz antwortet, dass sie ohne Anmeldung jede Datenroute ablehnt und dass keine
  einzige Tabelle ohne Row-Level Security dasteht

- Regel-Engine: gesetzliche Parameter als Datensätze in Regelpaketen mit
  Gültigkeitszeitraum und Fundstelle, nicht im Quelltext. Umsatzsteuersätze,
  Kleinunternehmergrenzen, Verzugsregeln und der Basiszinssatz
- Jede Abfrage braucht einen Tag, und es gibt keinen Weg, ohne einen zu fragen. Das
  trägt die historische Anwendung: ein Beleg von 2027 wird auch 2030 nach den Regeln
  von 2027 beurteilt
- Gerechnet wird in Basispunkten und Cent, also in ganzen Zahlen, und gerundet an genau
  einer Stelle, kaufmännisch und von der Null weg
- Wo keine Regel hinterlegt ist, gibt es keine Antwort statt einer erfundenen. Die
  Pakete sagen in sich selbst, bis wann sie reichen
- Mandantenbezogene Parameter davon getrennt, in der Datenbank und ebenfalls mit
  Gültigkeitszeitraum. Sie werden nicht geändert, sondern ab einem Tag abgelöst, und
  kein Schlüssel darin kann eine gesetzliche Größe verschieben
- Eine Strukturprüfung, die die Sync-Spalten gegen die Abgleichregeln in `domain` hält:
  eine Tabelle, die in einem von beiden fehlt, macht sie rot
- Offline-Datenschicht: Vorgänge mit Feld, altem und neuem Wert, die ein Gerät sammelt und
  der Reihe nach schickt. Der Server vergleicht, was das Gerät gesehen hat, mit dem, was
  dasteht, und lässt durch, was niemand sonst angefasst hat
- Konflikte landen in einer Liste mit drei Bildern nebeneinander, statt still aufgelöst zu
  werden. Ein Vorgang wirkt ganz oder gar nicht
- Konfliktregeln je Entität in `domain`: Stammdaten dürfen offline angelegt, aber nicht
  geändert werden, ein Beleg nur solange er Entwurf ist, festgeschrieben wird nur online
- Dieselbe Übertragung zweimal erzeugt keinen zweiten Datensatz. Jeder Vorgang hat eine
  Kennung vom Gerät, und der Server quittiert jede, die er gesehen hat
- Soft-Delete auf allen abgeglichenen Tabellen. Eine entfernte Zeile wäre eine, von der
  ein Gerät, das offline war, nie wieder etwas hört
- Sync-Spalten auf jeder abgeglichenen Tabelle, gepflegt von einem Trigger: Version, wer
  zuletzt geschrieben hat, von welchem Gerät, und die Änderungsnummer, die den Stand für
  den nächsten Abgleich trägt
- Ein Stolperdraht auf die Spalten des Audit-Logs. Gemessen: eine einzige neue Spalte lässt
  die ganze Hashkette ab Eintrag 1 als manipuliert gelten, weil über die ganze Zeile
  gehasht wird
- Hashkette über dem Audit-Log: jeder Eintrag trägt den Hash seines Vorgängers, eine
  nachträgliche Änderung ist damit nicht nur verboten, sondern sichtbar. Eine Prüfung
  läuft die Kette eines Mandanten ab und nennt die erste Stelle, an der es nicht mehr
  aufgeht
- Gehasht wird die ganze Zeile ohne ihren eigenen Hash, eine später hinzugefügte Spalte
  ist damit automatisch abgedeckt. Die Zeitzone steht dabei fest auf UTC, sonst hashte
  derselbe Eintrag in Berlin anders als in Sydney und eine heile Kette sähe unterwegs
  kaputt aus
- Die Testdatenbank läuft unter einem Eigentümer ohne Superuser-Rechte. Vorher galt
  Row-Level Security für den Eigentümer der Tabellen nie, der Teil des Entwurfs, der nur
  für ihn gilt, war damit ungetestet
- Audit-Log auf Feldebene: eine Zeile je geändertem Feld mit altem Wert, neuem Wert,
  Zeitpunkt, Benutzer und Anlass. Geschrieben von einem Trigger an jeder Tabelle, damit
  auch eine Änderung im Log steht, die nicht über die Anwendung kommt. Der Benutzer bleibt
  dann leer, und die Datenbankrolle daneben sagt, woher die Änderung kam
- Das Log wird nur ergänzt. Ändern, Löschen und Leeren sind durch einen eigenen Trigger
  versperrt, auch für den Eigentümer der Tabelle, und die Anwendungsrolle hat darauf nur
  Leserecht
- Ein Test, der für jede Tabelle am Katalog prüft, dass der Trigger hängt. Eine Tabelle aus
  einer späteren Migration ohne Trigger macht ihn rot
- Nummernkreise je Mandant und Belegart, vergeben beim Festschreiben. Der Zähler steht in
  einer Tabellenzeile statt in einer Sequenz, damit ein Abbruch die Nummer wieder mitnimmt
  und keine Lücke bleibt. Alle Rechnungsarten teilen einen Kreis, Storno eingeschlossen
- Ein Trigger, der festgeschriebene Belege unveränderlich macht. Erlaubt bleibt nur der
  Wechsel auf storniert, und auch der nur, wenn sich sonst nichts ändert. Löschen gibt es
  nicht
- Vorschau der nächsten Belegnummer über dieselbe Funktion in `domain`, die auch die
  endgültige Nummer baut
- Rollen und Rechte: Inhaber, Büro und Monteur mit Rechten entlang der Aktion. Getrennt
  sind vor allem `document.write` und `document.issue`, weil ein Monteur den Regiebericht
  schreibt und das Büro ihn festschreibt
- Erste HTTP-Schicht auf NestJS mit den schreibenden Routen für Kunde, Objekt, Anlage,
  Auftrag und Beleg. Die Rechteprüfung läuft über einen global registrierten Guard, eine
  Route ohne Rechteangabe wird abgelehnt statt durchgewunken
- Ein Test, der alle registrierten Routen aufzählt und jede ohne Rechteangabe meldet. Die
  Controller kommen aus dem Modul selbst, ein neuer ist damit automatisch dabei
- Mandantentrennung: Row-Level Security auf allen 14 Tabellen, erzwungen auch gegenüber
  dem Tabelleneigentümer, dazu eine eigene Anwendungsrolle ohne Superuser-Rechte. Der
  Mandant wird an genau einer Stelle gesetzt, in `Database.forTenant()`, und gilt nur
  innerhalb der Transaktion
- Ein Test, der für jede Tabelle prüft, dass Row-Level Security aktiviert und erzwungen
  ist, eine Policy existiert und die Anwendungsrolle Rechte hat. Damit fällt eine Tabelle
  auf, die in einer späteren Migration eines davon vergisst
- Datenmodell-Kern: Mandant, Kunde, Ansprechpartner, Objekt, Anlage, Auftrag und Beleg,
  dazu die Elektro-Struktur unter der Anlage (Verteiler, Feld, Stromkreis, Betriebsmittel)
  und die PV-Struktur (Wechselrichter, String, Module). Schlüssel sind UUIDv7, erzeugt von
  PostgreSQL 18 oder vom Client, damit auf der Baustelle ohne Netz Datensätze entstehen
  können
- Erste Migration als SQL-Datei, dazu eine Rücknahme von Hand unter `migrations/down/`.
  Ein Test fährt beide Richtungen gegen eine echte PostgreSQL 18 und prüft, dass danach
  keine Tabelle und kein Typ übrig bleibt
- Die Typen des Datenmodells liegen in `domain`, die Ablage in `server`, und der Compiler
  hält beide Seiten deckungsgleich: eine Spalte, die nur auf einer Seite auftaucht, lässt
  die Typprüfung scheitern
- Monorepo-Gerüst nach ADR 0009: pnpm Workspaces mit Turborepo, die Pakete `domain`,
  `server` und `web`, ein gemeinsames `tsconfig.base.json`, ESLint mit Flat Config,
  Prettier und Vitest mit fast-check. `domain` ist ohne Node- und DOM-Typen
  konfiguriert, ein Zugriff auf `fs` oder das `document` ist dort ein Typfehler
- Vier CI-Schritte für den Code: installieren, Typprüfung, Lint, Test. Die Prüfungen
  auf Kodierung und Schreibweise laufen unverändert weiter
- Test, der die Dekorator-Metadaten absichert, an denen NestJS seine Abhängigkeiten
  erkennt. TypeScript 7 ist die native Neuimplementierung des Compilers, und ein
  Versionssprung, der die Metadaten verliert, soll die CI rot machen statt den
  Container beim Start
- ADR 0009 zu Werkzeugen und Repo-Struktur: pnpm Workspaces mit Turborepo, Node 24,
  TypeScript 7, Vitest mit fast-check für die Property-based Tests aus 4.8, ESLint mit
  Flat Config und Prettier, PostgreSQL 18. Schließt die drei offenen Enden aus ADR 0002
  (Paketmanager, Node-Version, endgültige Paketliste ohne `mobile-pwa`), ohne dessen
  Text umzuschreiben
- Initiales Repository-Gerüst
- Feature-Gliederung v2.3 mit Regel-Engine, Anlagenstruktur, Finance-Absicherung
  und einer auf ein MVP geschnittenen Roadmap
- ADR 0002 bis 0008 als Entscheidungsvorlagen für den Tech-Stack
- CI-Job "Schreibweise", der Gedankenstriche im gesamten Repository meldet

### Geändert

- Der Abschnitt "Status" der README sagt, was aus Phase 1 steht, nach Bereichen geordnet statt
  als Chronik, die beim 21.09.2026 stehen geblieben war; Aufgaben, E-Mail, Zeiterfassung,
  Dokumentenablage, Elektro-Struktur und Prüfprotokoll fehlten darin. Nachgezogen sind auch drei
  Stellen, die noch "noch nicht" oder "kommt mit" zu erledigten Issues sagten, und das
  Bündelbudget. Die README wird seitdem mit jedem größeren Schritt mitgezogen, gewünscht von
  Moritz am 24.09.2026.
- Die Schlussrechnung zieht ab, was auf die Abschlagsrechnungen eingegangen ist, und nicht mehr,
  was sie gestellt haben (#189). § 14 Abs. 5 UStG verlangt die vereinnahmten Teilentgelte, und war
  ein Abschlag offen, war die Schlussrechnung um genau diesen Betrag zu niedrig, der sich danach
  nicht mehr fordern lässt. Das Büro erfasst dafür an jeder festgeschriebenen Rechnung, was mit
  welchem Tag eingegangen ist (Tabelle `payments`, Rechte `payment.read` und `payment.write`), und
  bestätigt vor dem Festschreiben je Abschlagsrechnung, dass es stimmt. Abgezogen wird der Eingang
  nach den Steuergruppen der Abschlagsrechnung, im PDF mit dem, was sie gestellt hat, und in der
  E-Rechnung; eingefroren in Fassung 10 von `DocumentContent`. Eine Rechnung mit Eingängen wird
  erst storniert, wenn sie entfernt sind, weil eine stornierte Rechnung nirgends mehr mitzählt.
- Eine Rechnung heißt nur noch "Schlussrechnung", wenn sie Abschläge abzieht (#132), sonst
  "Rechnung": im PDF, auf dem Bildschirm, im Dateinamen, in der E-Mail und in der Stornorechnung.
  Bis dahin trug jede Rechnung die Überschrift "Schlussrechnung" und sah für den Kunden aus wie das
  Ende einer Reihe von Abschlägen, die es nie gab. Entschieden wird am eingefrorenen Stand, eine
  festgeschriebene Rechnung behält also ihre Überschrift, und dieselbe Frage wählt in der
  E-Rechnung zwischen den Typcodes 877 und 380.
- Feature-Gliederung v2.18 mit den Entscheidungen vom 24.09.2026 auf die offenen Fragen aus der
  Prüfung von Phase 0: der Regiebericht bleibt ein Beleg und bekommt über die Formular-Engine
  eigene Felder (#137), Elektro/PV bleibt im Kern und bringt Formulare und Grenzwerte im
  Paketformat mit (#136, Nachtrag in ADR 0008), und jeder Punkt aus den ADRs hat jetzt eine
  Phase (#141). Neu in Phase 1 sind Sammelrechnung, Abzug der eingegangenen Abschläge, Folgeauftrag,
  Auftragsnummer, Auswahl je Gerät, das Land an Kunde und Objekt und Releases; der Bereich für den
  Betreiber und ein weiterer Betrieb kommen in Phase 2 (Nachtrag in ADR 0006). Was nur in einem
  ADR stand, hatte keine Phase und wäre beim Schneiden der Issues übersehen worden.
- `add-staff` fragt das Passwort verdeckt ab, zweimal, wie `passwd`, und erzeugt keines mehr.
  Aus einem Skript heraus kommt es wie bisher aus `OPENGEWERK_PASSWORD`. Ein erzeugtes Passwort
  musste ausgegeben werden und stand danach im Verlauf des Terminals, bis es jemand ersetzte;
  das Code Scanning hat das zu Recht als Passwort im Klartext gemeldet. Für ein Konto, das es
  schon gibt, fragt der Befehl gar nicht erst.
- Die Vorlage für einen Fehlerbericht beginnt nicht mehr mit einem Projekt in der
  Planungsphase ohne lauffähigen Code, sondern fragt, was bei einer laufenden Anwendung
  hilft: Büro oder Baustelle, mit oder ohne Netz, und bei einer eigenen Installation den
  Stand. Die Prüfung "Schreibweise" kennt keine Ausnahme mehr für die zwei Schlüssel der
  Konventionen im API-Vertrag, der sie seit opengewerk-api-spec#19 englisch benennt.
- Ein Titel nimmt beim Verschieben seine Positionen mit und springt über den ganzen Abschnitt
  daneben (#152); eine Position springt weiter über eine Zeile und wechselt so den Abschnitt.
  Bisher wanderte der Titel allein und stand danach über fremden Positionen oder mitten in
  einem Abschnitt. Die Regel steht als `movedInOutline` in `domain` neben `outlineRows`, und
  die Pfeile fragen dieselbe Funktion, ob sie etwas tun können.
- Sechs Abweichungen zwischen Code und ADRs haben jetzt ihren Nachtrag (#138): Push vor Pull
  und IndexedDB ohne Dexie (ADR 0005), Abgleichspalten und markiertes Löschen nur an den
  Tabellen, die zum Gerät reisen (ADR 0005), keine OpenAPI-Datei aus dem Code und der
  Renderer, der dauerhaft läuft (ADR 0002), eigene Komponenten ohne Radix und ohne Icons
  (ADR 0004). Radix und Lucide standen seit #52 in `packages/web/package.json`, benutzt
  wurden sie nie; die beiden Pakete sind entfernt.
- Entschieden, wo Kennungen entstehen (#151): am Rand, im Server und im Abgleich-Client, mit
  derselben Bibliothek `uuidv7` in derselben Fassung, die ein Test zusammenhält; `domain`
  kennt nur den Typ, weil es frei von Zufall bleibt. Ein Kommentar hatte die Entscheidung
  seit Phase 0 angekündigt.
- Die Servertests haben 30 Sekunden je Test statt 5. Der Migrationstest, der alle Migrationen
  hoch und wieder zurück fährt, lief in der CI über die Grenze, obwohl er lokal in zweieinhalb
  Sekunden durch ist; ein Test gegen die echte Datenbank richtet sich nach dem langsamsten
  Rechner, auf dem er läuft.
- Der Katalogtest der Mandantentrennung prüft jetzt, was eine Policy sagt, nicht nur, dass es
  eine gibt (#148). Jede Policy, unter die die Anwendung fällt, muss den Mandanten der Zeile
  mit dem der Transaktion vergleichen, oder eine restriktive Policy deckt die Tabelle; drei
  Ausnahmen für die Auswahl nach der Anmeldung und die Ersteinrichtung stehen mit Grund im
  Test. Eine spätere Policy mit `using (true)` wäre bisher durchgegangen.
- Der Renderer läuft auf einer festen Fassung mit Digest statt auf `latest` (#153), in
  `docker/compose.yaml` und in der CI dieselbe, und ein Schritt in der CI prüft das. Mit
  `latest` zog jede Installation das Chromium des Tages, mit dem die CI nie gedruckt hatte.
  Ein Update kommt jetzt als Pull Request von Dependabot.
- Kommentare in Konfigurationsdateien und einigen Tests sind jetzt englisch (#154):
  `pnpm-workspace.yaml`, `.prettierignore`, `.gitignore`, drei Blöcke in der CI, dazu Tests
  der Rechnung, der Regelpakete, der Belegpositionen und des Abgleichs und die Steuerfälle
  in `document.ts`. Seit dem 18.09.2026 ist Code englisch, Kommentare eingeschlossen; was
  ein Mensch in einer Oberfläche liest, bleibt deutsch.
- Die CI prüft jetzt die Formatierung (#147), als Schritt "Formatierung" im Job
  "Typprüfung, Lint und Tests". ADR 0009 legt Prettier fest, geprüft wurde es bisher
  nirgends, und neun Dateien waren auseinandergelaufen; sie sind in diesem Pull Request
  formatiert, ohne andere Änderung an ihnen.
- Eine Anlage, ein Verteiler, ein Feld oder ein Stromkreis, die als gelöscht markiert
  werden, nehmen alles mit, was darunter hängt, in derselben Anweisung und mit Eintrag im
  Audit-Log. Vorher blieben Stromkreise und Betriebsmittel unter einem gelöschten
  Verteiler stehen, unsichtbar, und gingen weiter an jedes Gerät

- Die Widerrufsbelehrung gehört zu jedem Angebot an einen Verbraucher zwingend, zusammen
  mit dem Formular und den neuen Hinweisen zum Erlöschen des Widerrufsrechts
  (Feature-Gliederung v2.13). Am Angebot lassen sich die drei nicht abschalten, unter
  "Einstellungen" nicht vom Angebot lösen und nicht vom Versand trennen, denn nimmt der
  Kunde an, muss die Belehrung schon bei ihm sein (Art. 246a § 4 Abs. 1 EGBGB). Einem
  Kostenvoranschlag wird keine Belehrung mehr vorgeschlagen, von Hand dazunehmen lässt sie
  sich weiter. Die Hinweise sagen, wann kein Widerrufsrecht besteht und wann es vorzeitig
  erlischt (Art. 246a § 1 Abs. 3 EGBGB); sie und der Vordruck, der jetzt "Verlangen auf
  vorzeitigen Leistungsbeginn" heißt, tragen den Wortlaut aus der Widerrufsbelehrung eines
  Handwerksbetriebs. Berichtigt ist er dort, wo er vom Gesetz abwich: die Nummerierung von
  § 356 BGB, die Bestätigung, die der Kunde für das Erlöschen abgeben muss, und der Fall der
  Reparatur auf Anforderung des Kunden (§ 356 Abs. 5 Nr. 3 BGB), der fehlte. Beides geht wie
  die Muster in die Prüfung in #31 (Migration 0029)

- Aus der Widerrufsbelehrung als Angebotsanhang werden in der Feature-Gliederung
  Belehrungen, die der Betrieb pflegt (v2.11): mitgeliefert das Muster nach Art. 246a
  EGBGB, dazu eigene, vorhandene änderbar und erweiterbar, je Belehrung mit der E-Mail des
  Belegs versendbar, mit dem Beleg eingefroren und später im Kundenportal abrufbar. Neu
  im Kundenportal ist die Widerrufsfunktion nach §356a BGB, weil die Annahme eines
  Angebots dort ein Vertrag über eine Online-Oberfläche ist

- Der Fahrplan in Abschnitt 10 der Feature-Gliederung ordnet jetzt jeden Punkt der
  Abschnitte 1 bis 9 einer Phase zu (v2.10). Ein großer Teil stand in keiner Phase,
  darunter Widerrufsbelehrung, Abnahme und Gewährleistung, DSGVO-Funktionen,
  Verfahrensdokumentation und Datenzugriff für die Betriebsprüfung, und die Zeile von
  Phase 3 nannte Lohnexport und Verfahrensdokumentation nicht, obwohl die Issues der
  Zeiterfassung und der Dokumentenablage sie dorthin verwiesen. Neu in Phase 1 ist die
  Widerrufsbelehrung nach §312g BGB, weil der Pilotbetrieb Angebote an Verbraucher bei
  ihnen zu Hause schreibt

- Der Renderer startet von Haus aus mit der Instanz. Bisher lief er nur mit
  `--profile renderer`, und eine mit `sh docker/start.sh` eingerichtete Instanz gab kein
  einziges PDF heraus: kein Angebot, keine Rechnung, keine Mail mit Beleg. Die Vorlage der
  `.env` trägt dafür `COMPOSE_PROFILES=renderer`, und `setup.sh` ergänzt die Zeile bei
  bestehenden Installationen vor dem nächsten Start. Abgeschaltet wird er mit einem leeren
  Wert, `COMPOSE_PROFILES=`. Die Meldung bei fehlendem Renderer nennt jetzt
  `sh docker/start.sh` und diese Zeile, und die CI holt aus dem Standardstapel ein PDF

- Der Standardport ist 23700 statt 3000, für die Instanz, die Vorschau und den
  Entwicklungsproxy von Vite. Auf 3000 läuft auf den meisten Maschinen, an denen jemand
  entwickelt, schon etwas anderes, und 23700 liegt weit darüber und unter dem Bereich, den
  Linux für ausgehende Verbindungen vergibt

- Der Hinweis auf Belegen eines Kleinunternehmers lautet jetzt "Für diese Leistungen gilt
  die Steuerbefreiung für Kleinunternehmer nach § 19 UStG." Seit 2025 verlangt § 34a
  Satz 1 Nr. 5 UStDV einen Hinweis auf die Steuerbefreiung, der alte Satz nannte nur den
  Paragrafen. Festgeschriebene Belege behalten ihren Satz

- Die Pakete `invoice` und `e-invoice`, die Kommentare an `billedAfter` und
  `eInvoiceDuty` und die README geben das Gesetz genauer wieder: § 14 Abs. 5 UStG setzt
  in der Endrechnung die vereinnahmten Teilentgelte ab, nicht die gestellten, und ein
  Übergang nach § 27 Abs. 38 UStG hängt an der Übermittlung. Kein Rechenergebnis ändert
  sich; was eine Entscheidung braucht, steht im Protokoll der Vorprüfung in #31

- Die Workflows nehmen die neuesten Hauptversionen der Actions: `actions/checkout` und
  `actions/setup-node` in v7, CodeQL in v4. Die alten Fassungen liefen noch auf Node 20,
  dessen Pflege im April 2026 endete, und CodeQL v3 wird im Dezember 2026 abgekündigt

- Die Roadmap in der README sagt, dass an Phase 1 gearbeitet wird, und verweist für das
  Offene auf den Meilenstein. Dort stand noch, Phase 1 komme als Nächstes, ein Satz aus
  der Zeit vor der ersten Oberfläche
- Die Projektfamilie in der README nennt die Website unter opengewerk.de, die seit dem
  21.09.2026 live ist und bis dahin nirgends im Repository vorkam
- `docs/konzept/README.md` nennt die Konzepte nicht mehr nur verbindlich, solange es
  keinen Code gibt. Code gibt es inzwischen, und verbindlich bleiben sie trotzdem: was
  gebaut wird, steht zuerst dort

- Speichern, Verknüpfen und Lesen der Dateien eines Belegs stehen an einer Stelle,
  gemeinsam für PDF, XRechnung und ZUGFeRD-PDF. Die Reihenfolge, erst die Bytes und dann
  die Zeile, darf zwischen den drei Routen nicht auseinanderlaufen

- Fassung 6 des eingefrorenen Belegstands hält vom Kunden E-Mail, USt-IdNr. und
  Käuferreferenz fest. Die E-Rechnung entsteht aus diesem Stand, und was später am Kunden
  nachgetragen wird, erreicht eine festgeschriebene Rechnung nicht mehr

- Eine Änderung an einem festgeschriebenen Beleg bekommt 409 mit dem Grund statt 404,
  und der Satz hängt an der Belegart: eine Rechnung wird storniert, auf ein Angebot folgt
  ein neues. Wer es versucht, soll erfahren, warum es nicht geht und was stattdessen

- Der Bildschirm "Geräte" im Büro heißt "Konto" und trägt den zweiten Faktor mit, damit
  jedes Konto ihn auch nachträglich und freiwillig einrichten kann

- Verzugszinsen werden über 365 Tage gerechnet statt über 360, entschieden am 20.09.2026
  als Teil der Abnahme in #31. Der Teiler war die einzige Zahl der Rechnung ohne
  Fundstelle; auf 10.000 Euro über 90 Tage zum Satz des ersten Halbjahres 2024 sind es
  311,18 statt 315,50 Euro

- Der Kommentar am Teiler der Verzugszinsrechnung behauptet keine Quelle mehr, die sich
  nicht belegen ließ, und nennt stattdessen, was an der Frage hängt. Entschieden wurde
  sie danach mit 365 Tagen

- `POST /customers` verlangt `customer.create`, ändern und entfernen weiterhin
  `customer.write`, und der Abgleich prüft neben der Entität auch, was ein Vorgang mit
  ihr tut. Eine Warteschlange ist ein anderer Weg hinein und keine andere Sache; im
  Audit-Log steht ein neuer Kunde dadurch als Anlage und nicht als Änderung

- Der Zählerschrank ist nur noch eine Anlagenart und keine Art von Verteiler mehr,
  Migration 0008 nimmt den Wert aus dem Enum. Er stand auf zwei Ebenen, ohne dass
  irgendwo stand, welche gemeint ist; nach Abschnitt 3.2 des Konzepts sind die Verteiler
  NSHV und UV und der Schrank die Anlage, in der sie hängen

- Die Webhook-Liste in Abschnitt 4.13 führt "Vorschlag entschieden". Ohne dieses
  Ereignis erfährt die Kanzlei nur durch Nachfragen, ob der Mandant einen
  Buchungsvorschlag übernommen hat
- Die Feature-Gliederung sagt die Bindung des Tokens an die Hub-Instanz nicht mehr für
  die erste Fassung zu. ADR 0006 hat am 18.09.2026 anders entschieden, rotierende
  Bearer-Token in Phase 3 und die kryptografische Bindung danach, und der Vertrag sagt
  dasselbe. Die Zusage stand an einer Stelle mit dem Zeichen für berufsrechtliche
  Relevanz

- Die zehn deutschen Shell-Variablen in `ci.yml` heißen englisch, wie die Job-Kennungen
  und die Kommentare daneben schon. Die Meldungstexte bleiben deutsch, sie stehen in der
  Actions-Oberfläche. Stehengeblieben waren sie bei der Umbenennung von `betrieb` auf
  `operations`

- Die Roadmap steht nur noch in Abschnitt 10 der Feature-Gliederung. Die Abschrift in
  der README war die Fassung aus v2.2: der Umschnitt auf den MVP-Fahrplan in v2.3 kam
  dort nie an, die Zeilen für Phase 0, 1, 2 und 4 waren zeichengleich mit dem
  Archivstand, Phase 1b fehlte ganz. Für Phase 0 nannte sie eine Fristen- und eine
  Formular-Engine, die dort nicht hingehören, und ließ die Regel-Engine weg, die
  dazugehört. An ihrer Stelle steht jetzt ein Verweis, weil eine Kopie driftet

- Der Mountpunkt des Dateispeichers gehört im Abbild dem Benutzer `node`. Docker
  übernimmt Eigentümer und Rechte eines vorhandenen Verzeichnisses in ein neues Volume,
  und ein Volume, das aus dem Nichts entsteht, gehört `root`. Die Anwendung läuft nicht
  als `root`, konnte also nicht hineinschreiben

- Die beiden Compose-Dateien und das Dockerfile folgen der Regel "Code ist immer
  Englisch": Kommentare englisch, deutsch bleibt, was ein Mensch im Betrieb als Meldung
  liest. `compose.test.yaml` sagte außerdem noch, die Datei für den Betrieb komme mit
  einem eigenen Issue, und das stimmt seit diesem Stand nicht mehr
- `@opengewerk/domain` wird gebaut statt aus dem Quelltext geladen. Ein Container kann
  kein TypeScript ausführen, solange NestJS an den Dekorator-Metadaten hängt, und die
  bringt das eingebaute Ausführen von TypeScript in Node nicht mit

- Feature-Gliederung auf v2.5: Leitentscheidung 7 sagt jetzt, dass Fragen über
  Zusammenhänge zuerst als Abfrage über Datenmodell, Regel- und Fristen-Engine gebaut
  werden und KI nur den Rest übernimmt, ohne je direkt zu schreiben. Dazu die
  Klarstellung in Abschnitt 6, dass die REST-API für Drittanbieter ein eigener Vertrag
  wird und nicht der gedehnte Kanzlei-Vertrag
- Feature-Gliederung auf v2.4: neue Leitentscheidung 9 zur Positionierung. OpenGewerk
  ist nicht die kostenlose Alternative, sondern die Software ohne künstlich beschränkte
  Funktionen. Dazu drei Festlegungen, die das tragen müssen: Einnahmen aus
  Dienstleistungen neben der Software, keine proprietären Erweiterungen auch durch das
  Projekt selbst, kein Contributor License Agreement
- Die Workflow-Dateien folgen der Regel "Code ist immer Englisch": Job-Kennungen,
  Variablen und Kommentare in den eingebetteten Skripten sind englisch. Deutsch bleibt,
  was ein Mensch liest, also die Job- und Schrittnamen in der Actions-Oberfläche und die
  Meldungen, die eine Prüfung ausgibt
- CodeQL ermittelt die zu prüfenden Sprachen aus dem Dateibestand, statt sie in einer
  Liste zu führen. Dort stand bisher nur `actions`, mit einer Notiz, sie beim ersten
  Code zu ergänzen. Wer den ersten TypeScript-Code einspielt, denkt aber nicht an diese
  Datei und hätte danach ein Scanning, das nichts scannt
- ADR 0002 bis 0008 entschieden und auf `angenommen` gesetzt. Der Tech-Stack steht:
  TypeScript mit NestJS, PostgreSQL mit Row-Level Security und Drizzle, React mit Vite
  als eine PWA, eigene Outbox für den Offline-Sync, eingebaute Auth über better-auth,
  inhaltsadressierter Dateispeicher mit PDF-Erzeugung in einem eigenen Container,
  Gewerke als Datenpakete

### Behoben

- In einem Checkout baut `sh docker/start.sh` bei jedem Start auch das Abbild der Sicherung neu
  (#155). Bis dahin baute es nur das der Anwendung, und der Dienst, der jede Nacht sichert, lief
  nach einem Update mit den Skripten vom ersten Start weiter.
- Die Prüfung, dass nach der Einrichtung kein Platzhalter in der `.env` steht, kann scheitern
  (#155). Als `! grep` geschrieben, nimmt `set -e` sie aus, in `docker/test-setup.sh` wie im Job
  "Betrieb über Docker Compose"; wirksam gemacht, hätte sie am Kommentar oben in der Vorlage
  angeschlagen, der das Wort nennt. Sie fragt jetzt nach einem Wert.
- Die Tests der Dokumentenablage warten, bis eine Fassung eingereiht ist, bevor sie abgleichen
  (#206). Das Hochladen liest die Datei, verkleinert ein Foto und bildet den Hash, bevor die Fassung
  in den Postausgang kommt; unter Last ging der Abgleich ohne sie hinaus, und ein Test zählte eine
  Fassung zu wenig. Gefallen sind zwei verschiedene Tests derselben Datei, einer lokal, einer in
  der CI.
- Ein Postausgang über 100 kB geht hinaus, statt für immer hängen zu bleiben (#202). Der Client
  schickte ihn in einer Übertragung, und der Server las jede Route mit den 100 kB, die Express ohne
  Angabe zugesteht; darüber kam eine 413, die keinen Vorgang nannte, und damit gab es nichts zu
  verwerfen, nichts wurde mehr abgeholt, und beim nächsten Abgleich ging derselbe Stapel wieder
  hinaus. Zwei Unterschriften aus dem Keller reichten dafür. Jetzt schneidet der Client den
  Postausgang in Übertragungen von höchstens einer Million Zeichen, in unveränderter Reihenfolge,
  und `POST /sync` liest bis zu 8 MB; jede andere Route bleibt bei 100 kB.
- Der Monteur schließt auf der Baustelle einen Auftrag ab und schreibt eine Notiz dazu (#128). Beide
  Knöpfe gab es von Anfang an, und beides verlangte `job.write`, das der Monteur nicht hat: der Server
  lehnte die ganze Übertragung ab. Jetzt deckt das neue Recht `job.progress` genau Status und Notiz,
  der Abgleich fragt dafür die Felder eines Vorgangs ab, und die Baustellen-App zeigt die Knöpfe nur
  mit dem Recht. Aufträge anlegen, umbenennen und stornieren bleibt beim Büro.
- Die Tests des Mail-Jobs stellen ihre Uhr auf den 24.09.2037 statt auf den 24.09.2026 (#191). An
  genau diesem Morgen fiel die Uhr des Jobs hinter die der Datenbank zurück, aus der eine Nachricht
  ihr `next_attempt_at` bekommt, und neun Tests fanden nichts mehr zu verschicken, auf jedem Pull
  Request. Die Uhr eines Tests, der Zeilen der Datenbank für fällig halten soll, muss ihr sicher
  vorauslaufen; ein Datum, das beim Schreiben zwei Tage in der Zukunft lag, tut das nur zwei Tage.
  Im selben Zug wartet der Test der Pause auf die Zeile des Zeitnehmers statt auf das erste
  „Pause“ auf dem Bildschirm: bis die Pause begonnen hat, ist das der Knopf, und der Test scheiterte
  je nachdem, wie schnell die Oberfläche war.
- Abmelden löscht, was das Gerät vom Betrieb hält (#186). Bis dahin vergaß der Browser nur Konto und
  Rollen, die lokale Ablage mit Kunden, Belegen, Fotos und Arbeitszeiten blieb liegen, auch auf
  einem Gerät, das danach weitergegeben oder verloren wird. Jetzt sendet das Abmelden zuerst, was
  noch im Postausgang liegt, und löscht dann die Ablage jedes Betriebs auf dem Gerät; geht das
  Senden nicht, sagt der Bildschirm, wie viele Änderungen verloren gingen, und fragt.
- Ohne Netz geöffnet, zeigt die Baustelle wieder Aufgaben, Dateien und Ansprechpartner (#184). Seit
  #123 öffnete sie mit dem zuletzt angemeldeten Konto, die Rollen dazu kamen aber nur vom Server,
  und ohne Antwort war jedes Recht verneint; die Daten lagen auf dem Gerät, nur die Bildschirme
  blendeten sie aus. Die Rollen werden jetzt neben dem Konto gemerkt und beim Abmelden vergessen.
  Sie erlauben nichts, jede Anfrage entscheidet der Server. Aufgefallen beim Bau der Zeiterfassung,
  die sonst ohne Netz ebenso verschwunden wäre.
- Ein neuer oder geänderter Datensatz springt nach dem Senden nicht mehr kurz zurück (#181). Der
  Postausgang ließ einen Vorgang los, sobald der Server ihn beantwortet hatte, und den Stand des
  Servers brachte erst der Abruf danach: ein gerade angelegter Kunde verschwand für diese Zeit aus
  seiner Liste, ein geänderter Wert zeigte den alten, und ein Knopf, den jemand gerade drückte,
  ging ins Leere. Angewandte Vorgänge bleiben jetzt über dem Stand liegen, bis der Abruf fertig
  ist, und zählen dabei nicht mehr als wartend. Aufgefallen beim Test der Dokumentenablage; ein
  Test zu den Titeln eines Angebots bestand bis dahin nur wegen dieses Fehlers.
- Eine Rechnung an ein Unternehmen geht nach dem Ende eines Übergangs zur E-Rechnung nicht mehr
  ohne Hinweis als PDF hinaus (#134). Der Übergang nach § 27 Abs. 38 UStG gilt nur für eine
  Rechnung, die bis zum Ende seines Zeitraums übermittelt wird, und OpenGewerk nahm dafür das
  Belegdatum: eine Rechnung vom 30.12.2026, die am 04.01.2027 per E-Mail hinausging, fiel durch.
  Jetzt zählt der Tag, an dem der Versand angefordert wird; fehlt der E-Rechnung dann etwas, wird
  er mit dem Grund und der Liste der Lücken abgelehnt. Die Karte "E-Rechnung" und das
  Festschreiben urteilen nach demselben Tag.
- Eine Belegkette verzweigt sich nicht mehr (#129). Aus einem festgeschriebenen Beleg ließen
  sich beliebig viele Folgebelege anlegen, und eine Schlussrechnung aus dem Angebot neben einer
  Abschlagsrechnung aus demselben Angebot zog nichts von ihr ab und stellte den ganzen Betrag
  ein zweites Mal. Jetzt entsteht der nächste Folgebeleg aus dem letzten Glied: die Route lehnt
  einen zweiten ab und nennt den ersten, das Büro zeigt "Weiter bei …", und die Datenbank hält
  dieselbe Regel mit einem eindeutigen Index. Den Vorgänger setzt nur noch der Server. Die
  Vorschau legt ihre Kette entsprechend an: Angebot, Auftragsbestätigung, Abschlagsrechnung,
  Schlussrechnung.
- Die Anwendung setzt die Sicherheits-Header, die ADR 0006 verlangt (#131). Die beiden Hüllen
  tragen eine strikte Content-Security-Policy, nur eigene Herkunft und nichts inline, jede
  Antwort dazu `nosniff`, `no-referrer`, `X-Frame-Options`, HSTS und die beiden
  `Cross-Origin`-Header. Bis dahin setzte der Server außer `Cache-Control` keinen einzigen, und
  die CSP als zweite Linie gegen eingeschleustes Skript fehlte. Die README sagt, dass ein Proxy
  davor sie nicht ein zweites Mal setzt.
- Ein Passwort lässt sich ändern und zurückholen (#126). Unter "Konto" mit dem bisherigen als
  Bestätigung, danach sind die anderen Geräte abgemeldet; über "Passwort vergessen?" auf der
  Anmeldung mit einem Link per Mail, eine Stunde und einmal gültig, verschickt über den
  Mailserver eines Betriebs des Zugangs; und ohne Mail mit `reset-password` auf der
  Kommandozeile, wo der Befehl das neue Passwort verdeckt abfragt. Bisher blieb ein von
  `add-staff` erzeugtes Passwort für immer gültig, und ein vergessenes hieß SQL. better-auth
  verlangt jetzt dieselben zwölf Zeichen wie der Rest.
- Die Wiederherstellungscodes lassen sich einlösen (#125). Die Ersteinrichtung zeigte sie als
  den Weg hinein, wenn das Telefon weg ist, die Anmeldung kannte aber nur den Code aus der
  App; ein Inhaber ohne Telefon kam nur noch über SQL an seinen Betrieb. Der zweite Schritt
  der Anmeldung nimmt jetzt auch einen Wiederherstellungscode und sagt danach, wie viele noch
  übrig sind. Unter "Konto" steht die Zahl, und dort entstehen nach dem Passwort neue. Die
  Ratenbegrenzung gilt für das Einlösen wie für den Code aus der App, fünf Versuche in der
  Minute.
- Ein Gerät bleibt angemeldet, solange es benutzt wird (#124). Das Cookie galt nur zwölf
  Stunden, die Laufzeit des Büros, und so war auch jedes Gerät auf der Baustelle nach zwölf
  Stunden abgemeldet, obwohl seine Sitzung dreißig Tage galt; verlängert wurde keine. Das
  Cookie lebt jetzt dreißig Tage, die Sitzung in der Datenbank entscheidet, und eine
  benutzte Sitzung bekommt ihre volle Laufzeit ab der letzten Benutzung, zwölf Stunden im
  Büro, dreißig Tage auf einem Gerät.
- Die Baustelle öffnet ohne Netz den Betrieb, in dem zuletzt jemand angemeldet war, mit den
  Aufträgen auf dem Gerät (#123). Bisher blieb sie beim Start ohne Verbindung beim Warten
  stehen oder zeigte die Anmeldung. Das Gerät merkt sich dafür, wer zuletzt wo angemeldet war,
  keinen Schlüssel; der Server entscheidet wieder, sobald er antwortet.
- Passkeys sind vorerst abgeschaltet (GHSA-jghx-6wmh-mpcj). Das Plugin war eingeschaltet,
  ohne dass es eine Oberfläche dafür gab: jede Sitzung konnte ohne Bestätigung einen Passkey
  registrieren, die Anmeldung damit umging den zweiten Faktor, und niemand konnte die
  Passkeys eines Kontos sehen oder widerrufen. Das Paket ist entfernt, die Pflicht zum
  zweiten Faktor nennt nur noch die Authenticator-App. Wie sie zurückkommen, steht in #167.
- Der Mailserver eines Betriebs muss im Internet liegen und auf einem Port für E-Mail
  antworten (GHSA-5664-h6fc-v729). Bisher verband sich die Instanz mit jedem Ziel aus den
  E-Mail-Einstellungen, auch mit sich selbst und der eigenen Datenbank, und die Prüfung gab
  die Antwort des Gegenübers wörtlich zurück. Der Name wird einmal aufgelöst, die Verbindung
  geht an die geprüfte Adresse, beim Prüfen wie beim Versand. Ein Mailserver im eigenen Netz
  braucht die neue Variable `MAIL_INTERNAL_HOSTS`; die Prüfung nennt nur noch die Art des
  Fehlers und ist auf dreißig Versuche in zehn Minuten je Betrieb begrenzt.
- Jede Route, die etwas ändert, prüft jetzt die Herkunft der Anfrage und nimmt nur JSON an
  (GHSA-r7rq-234g-3jx8). Bisher taten das nur die Anmeldung, die Ersteinrichtung und die
  Einladung; der Rest verließ sich auf `SameSite=Lax`, und das hält eine Seite auf einer
  anderen Subdomain derselben Domain nicht ab. Der Parser für Formulare ist aus, das Logo
  nennt seine Bildtypen selbst. Wer die Oberfläche mit Vite gegen einen eigenen Server
  entwickelt, trägt die Adresse von Vite in `TRUSTED_ORIGINS` ein.
- Eine Rechnung, die am 1. Januar zwischen 0 und 1 Uhr festgeschrieben wurde, bekam das alte
  Jahr in die Nummer (#146). Das Jahr kam aus der Zeitzone des Prozesses, und ein Container
  läuft in UTC. Es kommt jetzt aus dem Tag in Deutschland, wie das Belegdatum; ebenso die
  Vorschau der nächsten Nummer unter "Nummernkreise".
- Ein Vorgang, den der Server ablehnte, hielt den Postausgang eines Geräts für immer fest
  (#120). Die 400 sagte nicht, welcher es war, das Gerät schickte bei jedem Abgleich
  denselben Stapel und bekam dieselbe Antwort, und weil es erst hochlädt und dann abholt,
  kamen auch keine neuen Aufträge mehr an. Die Antwort nennt den Vorgang jetzt, bei einem
  Fehler des Clients, bei einem fehlenden Recht und bei einer Prüfung der Datenbank, die
  vorher niemand gefragt hat. Das Gerät holt trotzdem ab, die Leiste sagt, dass eine
  Änderung nicht angenommen wird, und der Konfliktbildschirm zeigt sie mit dem Satz des
  Servers: verwerfen, dann geht der Rest hinaus, oder erneut senden, wenn der Grund
  inzwischen behoben ist. Ein verworfenes Anlegen nimmt die späteren Änderungen an
  demselben Eintrag mit, weil keine davon ohne es landen kann
- Ein Leistungszeitraum, dessen letzter Tag vor dem ersten lag, ließ im Büro die ganze
  Übertragung scheitern und mit ihr alles, was danach in den Postausgang kam (#118); ein
  Name über 200 Zeichen tat dasselbe mit einer Unterschrift auf der Baustelle. Beide
  Formulare fragen die Regel jetzt vor dem Einreihen, mit dem Satz, der sagt, was falsch
  ist. Der Abgleich fragt sie ebenfalls, zusammen mit den übrigen Checks an seinen Tabellen,
  die er bisher der Datenbank überließ: Position ab 1, ein Titel ohne Menge und Preis, die
  Angabe zum Gerät. Ändern zwei Leute je einen Tag des Leistungszeitraums so, dass jede
  Änderung für sich passt und beide zusammen nicht, wird die zweite ein Konflikt für diesen
  einen Vorgang, und der Rest der Übertragung landet
- Ein Kontakt, den ein Gerät ohne Kunde und ohne Objekt anlegte, ließ die ganze Übertragung
  scheitern (#116): die Datenbank lehnte ihn mit "Die Angaben passen nicht zum Datenmodell."
  ab und mit ihm alles, was im selben Stapel stand, und beim nächsten Abgleich kam derselbe
  Stapel wieder. Der Abgleich fragt die Regel jetzt vorher (`contactParentProblem` in
  `domain`). Ohne Kunde und Objekt ist es ein Konflikt für diesen einen Vorgang, wie bei
  jedem Datensatz ohne den Elternteil, den er haben muss; mit beidem lehnt er die Übertragung
  mit einem Satz ab, der sagt, was falsch ist, weil so etwas nur ein fehlerhafter Client
  schickt. Eine Oberfläche, die Kontakte anlegt, gibt es noch nicht
- Die Korrekturen aus Migration 0029 an den mitgelieferten Belehrungen sind auf keiner
  Installation angekommen, die ihre Belehrungen schon vorher hatte. Widerrufsbelehrung,
  Formular und Vordruck blieben dort auch dem Kostenvoranschlag vorgeschlagen, und das
  Formular stand vor den neuen Hinweisen zum Erlöschen statt dahinter. Migrationen laufen
  als Eigentümer der Tabellen und sehen unter `FORCE ROW LEVEL SECURITY` keine Zeile eines
  Betriebs, die vier `UPDATE`s liefen also ins Leere und meldeten trotzdem Erfolg.
  Migration 0032 wiederholt sie mit aufgehobenem `FORCE` und nennt im Audit-Log
  `migration` als Grund
- Auch außerhalb der Anlagenstruktur ließ sich ein Datensatz an den eines anderen Betriebs
  hängen, wenn dessen Kennung bekannt war: ein Objekt an einen fremden Kunden, ein Auftrag
  an eine fremde Anlage, eine Aufgabe an einen fremden Auftrag, insgesamt 29 Verweise
  (#113). Sie laufen jetzt alle über Betrieb und Kennung zusammen (Migration 0031). Die
  Routen lehnen so einen Verweis vorher mit 422 und dem Feld im Satz ab, der Abgleich als
  Konflikt für den einen Vorgang, und beide nehmen auch einen gelöschten Datensatz nicht
  mehr an, den der Schlüssel noch nähme. Zeigt auf einer Installation schon eine Zeile über
  die Grenze, bricht das Update mit Tabelle, Spalte und Anzahl ab, statt daran etwas
  umzubiegen, denn wem die Zeile gehört, kann keine Migration wissen
- Ein Betrieb konnte über den Abgleich einen Verteiler, ein Feld, einen Stromkreis oder ein
  Betriebsmittel an den Datensatz eines anderen Betriebs hängen, wenn er dessen Kennung
  kannte, denn PostgreSQL prüft einen Fremdschlüssel an der Row-Level Security vorbei. Die
  Schlüssel der Anlagenstruktur laufen jetzt über Betrieb und Kennung zusammen, und der
  Abgleich lehnt so einen Vorgang vorher als Konflikt ab, statt dass die Datenbank die ganze
  Übertragung scheitern lässt
- Ein Feld mit Stromkreisen ließ sich nicht endgültig entfernen, und damit auch kein
  Verteiler und keine Anlage darüber: der Schlüssel vom Stromkreis zum Feld leerte beim
  Entfernen beide Spalten, den Verteiler eingeschlossen, und der ist Pflicht. Die Anwendung
  entfernt nichts endgültig, darum fiel es nicht auf; jetzt wird nur das Feld geleert

- Die Karte "E-Rechnung" knüpft den Übergang nach § 27 Abs. 38 UStG an die Übermittlung
  der Rechnung, wie das Gesetz, und nicht an ihre Ausstellung. Bei Kleinbetrag und
  Kleinunternehmer sagt sie, dass ein PDF die Zustimmung des Kunden braucht; vorher hieß
  es, eine solche Rechnung dürfe immer als PDF gehen, und das stimmt nur für Papier

- Die PDF-Vorlage nimmt dieselben Zeichen heraus wie die E-Rechnung: Steuerzeichen außer
  Tabulator und Zeilenumbruch und was XML 1.0 sonst nicht tragen kann. Chromium zeichnete
  ein solches Zeichen als sichtbares Kästchen, das PDF und die E-Rechnung derselben
  Rechnung wichen darum um ein Zeichen voneinander ab. Beide lesen die Zeichenklasse
  jetzt an einer Stelle; ein schon gespeichertes PDF bleibt, wie es gedruckt wurde

- Ein Beleg aus dem Postausgang bekommt denselben Vorschlag zum Steuerfall wie einer
  über die Route. Bis dahin kam er mit der Vorgabe an, und ein Kleinunternehmer hätte
  später eine Rechnung mit Umsatzsteuer daraus gemacht
- Ein auf dem Gerät angelegter Beleg lehnte seine eigene erste Position als
  festgeschrieben ab, weil ihm der Status fehlte, den nur der Server setzt. Die
  Abgleichrichtlinie nennt jetzt unter `createdAs` den Startzustand solcher Felder, und
  ein Test verlangt ihn für jede Regel auf einem reservierten Feld
- Eine Fassung, die eine Entität nicht kannte, schob den Abgleich-Cursor über deren
  Zeilen hinweg, und unterschriebene Berichte blieben danach dauerhaft ohne Unterschrift.
  Das Gerät merkt sich jetzt die Entitäten neben dem Cursor und fängt von vorn an, sobald
  die laufende Fassung eine mehr kennt

- Der Abgleich-Client lehnte jede neue Position auf dem Gerät ab, weil er ihren Beleg nur
  am gespeicherten Datensatz suchte; eine neue Position gibt es aber nur in der
  Operation, die sie anlegt. Das lag seit der ersten Oberfläche im Code und fiel erst mit
  dem ersten Bildschirm auf, der Positionen anlegt
- Die Fundstelle des Kostenanschlags in der Feature-Gliederung ist § 649 BGB und nicht
  § 650, korrigiert in v2.6. Seit der Reform des Bauvertragsrechts zum 01.01.2018 regelt
  § 650 den Werklieferungsvertrag

- `add-staff` legt Konto und Zugehörigkeit wirklich in einer Transaktion an. Sein
  Kommentar behauptete "alle drei oder keines", umgesetzt waren es drei Commits mit zwei
  Lücken

- Umgeschriebene Umlaute in den Kommentaren von `pnpm-workspace.yaml` und
  `.prettierignore`, teils neben richtig gesetzten im selben Absatz, und ein deutscher
  Bezeichner in einem Test, der nach der Sprachregel englisch gehört. Die neue Prüfung
  fand drei Stellen mehr als der Blick von Hand

- Die Feature-Gliederung nannte in Abschnitt 1.1 den Wechselrichter als Anlage und
  widersprach damit ihrem eigenen Abschnitt 3.2, nach dem sich der Code richtet

- Der Basiszinssatz für das erste Halbjahr 2023 war falsch. Das Paket führte den Satz
  von minus 0,88 Prozent bis zum 30.06.2023, tatsächlich endete er am 31.12.2022; ab
  dem 01.01.2023 sind es 1,62 Prozent. Auf eine Forderung von 10.000 Euro, 90 Tage
  überfällig, gegenüber einem Unternehmen ergab das 203,00 Euro Verzugszins statt
  265,50 Euro. Gefunden beim Eintragen der neuen Werte, indem die vorhandenen gegen
  dieselbe Tabelle gehalten wurden

- Die Anwendungsrolle darf `tenants` nur noch lesen. Migration 0001 vergab pauschal auf
  alle damals vorhandenen Tabellen, jede spätere Tabelle bekam einen zugeschnittenen
  Grant, `tenants` behielt den weiten. Gelesen wurde nie etwas Fremdes, dafür sorgt die
  Policy, aber ein Mandant konnte sich umbenennen und seine eigene Zeile löschen, und
  die Fremdschlüssel wären mitgegangen

- Zwei Kommentare behaupteten weiterhin, die Nummernvergabe sei nicht durchgesetzt.
  Durchgesetzt ist sie seit dem Zähler unter Zeilensperre, dem Trigger und dem
  partiellen Unique-Index. Die Schema-Datei widersprach sich vierzig Zeilen tiefer sogar
  selbst
- Umschriebene Umlaute an vier Stellen: in den Kommentaren der Rücknahme zu `0000`, im
  Testpasswort und in einem Kundennamen im Test. Der CI-Job prüft nur UTF-8, BOM und
  Zeilenenden, ASCII-Umschreibungen sieht er nicht
- `resetSchema()` setzt das Passwort der Eigentümerrolle auch dann, wenn die Rolle schon
  da ist. Vorher wurde es nur beim Anlegen gesetzt: eine Änderung daran ging in der CI
  durch, weil dort jede Datenbank frisch ist, und riss lokal die gesamte Testsuite an
  der Anmeldung. Aufgefallen beim Umlaut im Testpasswort
- Der Delta-Pull überspringt keine Änderungen mehr. Die Obergrenze je Abruf wirkt je
  Entität, der Cursor war aber das Höchste, was im ganzen Abruf vorkam. Hatte eine
  Entität mehr ausstehende Änderungen als hineinpassen und eine andere eine einzige mit
  einer höheren Nummer, fiel alles dazwischen für immer aus dem Fenster, ohne Fehler und
  ohne Hinweis. Der Cursor bleibt jetzt bei der niedrigsten ausgeschöpften Entität
  stehen, und die Antwort trägt ein `hasMore`
- Ein Beleg, der gelöscht wurde, lässt sich nicht mehr festschreiben. Das Löschen setzt
  nur `deletedAt` und lässt den Status auf `draft`, es griff also weder die
  Statusprüfung noch der Trigger. Was herauskam, war eine verbrauchte Nummer, ein
  Eintrag in der Hashkette und ein unveränderlicher Beleg, den `GET /documents` nie
  wieder zeigt. Die Bedingung steht jetzt auch am Update, sonst bliebe der Wettlauf
  zwischen Löschen und Festschreiben bestehen
- Eine Änderung an einem gelöschten Datensatz wird im Abgleich zum Konflikt und nicht
  mehr angewendet. Weil nichts wirklich entfernt wird, findet der Abgleich die Zeile
  weiterhin, quittierte die Änderung mit "angewendet" und schrieb sie auf einen
  Datensatz, den keine Liste mehr zeigt. Ein wiederholtes Löschen zählt dabei als
  übersprungen: eine doppelt gesendete Warteschlange ist keine Meinungsverschiedenheit
- Ein Löschen über den Abgleich kollidiert mit einer Änderung, die inzwischen jemand
  anders gemacht hat. Es trägt keine Feld-Patches, der Feldvergleich lief also ins Leere
  und jedes Löschen ging durch. Maßgeblich ist jetzt die Basisversion
- `deletedAt` steht in der Liste der Spalten, die nur der Server schreibt. Als
  gewöhnliches Feld gesetzt wäre es ein Löschen an der Löschregel vorbei, auf null
  zurückgesetzt eine Wiederherstellung, die niemand veranlasst hat
- Belege können über den Abgleich nicht mehr festgeschrieben werden. `status`, `number`
  und `issuedAt` sind dem Server vorbehalten, die Prüfung sitzt in der
  Merge-Entscheidung und ein zweites Mal vor dem Schreiben. Über `POST /sync` genügte
  `document.write`, und der Trigger hält nur `UPDATE` und `DELETE` auf, beim Anlegen ist
  er nicht beteiligt
- Gedankenstriche in der Feature-Gliederung und in den ADRs durch Doppelpunkt,
  Komma, Semikolon oder Punkt ersetzt, Zahlenbereiche durch einfache Bindestriche
- Übrig gebliebene Kopie der alten Roadmap-Tabelle aus der Feature-Gliederung
  entfernt, sie stand ohne Überschrift und mit unvollständiger Kopfzeile unter
  der neuen Tabelle
