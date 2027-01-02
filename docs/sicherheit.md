# Sicherheitsmodell

Was OpenGewerk schützen soll, vor wem, wie es das tut und wo der Schutz aufhört. Gedacht für alle, die eine Instanz betreiben, prüfen oder daran bauen. Eine Sicherheitslücke bitte nicht öffentlich melden, der Weg steht in der [SECURITY.md](https://github.com/OpenGewerk/.github/blob/main/SECURITY.md).

## Was gelten muss

1. Ein Betrieb sieht und ändert nur seine eigenen Daten, auch wenn mehrere auf einer Instanz liegen.
2. Wer angemeldet ist, kann nur, was seine Rolle erlaubt. Das gilt für die Oberfläche, die API und den Abgleich der Geräte gleichermaßen.
3. Ein festgeschriebener Beleg lässt sich nicht mehr ändern, und Änderungen an den Daten eines Betriebs stehen im Änderungsprotokoll.
4. Passwörter und hinterlegte Zugangsdaten sind aus einer Kopie der Datenbank allein nicht lesbar.
5. Ohne den privaten Schlüssel des Betreibers kann niemand eine verschlüsselte Sicherung lesen.
6. Bei einem Start aus dem Paket einer Fassung läuft nur, was der Release-Workflow dieses Repositorys gebaut und signiert hat.

## Wo Vertrauen aufhört

| Von | Nach | Was hinübergeht | Was es prüft |
| --- | --- | --- | --- |
| Browser und Geräte | Anwendung | Anmeldung, Anfragen, Dateien | TLS am Reverse Proxy, Sitzung, Prüfung der Herkunft, ein Recht je Route, Prüfung jedes Felds, Grenzen für Größe und Zahl der Anfragen |
| Geräte ohne Netz | Abgleich | Änderungen aus Stunden oder Tagen | Dieselben Rechte und Regeln wie an den Routen, noch einmal auf dem Server geprüft. Was nicht gilt, kommt als Konflikt zurück |
| Anwendung | Datenbank | Abfragen im Namen eines Betriebs | Eine Datenbankrolle ohne Eigentum an den Tabellen, Row-Level Security je Betrieb, Trigger für festgeschriebene Belege und das Protokoll |
| Hochgeladene Dateien | Dateispeicher | Fotos, Belege, Kontoauszüge, Kataloge | Größe und Art, der Virenscanner ClamAV, solange er nicht abgeschaltet ist |
| Anwendung | Renderer | HTML für ein PDF | Ein Netz ohne Internet und ohne Datenbank, ein Token, eine Policy, die dem Dokument jedes Nachladen verbietet |
| Anwendung | Mailserver, Push-Dienste | Nachrichten | Geprüfte Zertifikate bei TLS. Mailserver im eigenen Netz nur, wenn der Betreiber sie freigibt |
| Anwendung | Bank | Anmeldename und PIN, zurück kommen Umsätze | Bisher nur in der Vorschau und nur zur Übungsbank, eine Installation hat den Weg nicht. Vorgesehen sind nur HTTPS mit geprüftem Zertifikat und keine Adresse im eigenen Netz. Die PIN liegt verschlüsselt und steht in keinem Protokoll, und nach einer Ablehnung fragt OpenGewerk die Bank mit derselben PIN nicht noch einmal. Eine Ausnahme bleibt: Lehnt die Bank erst bei der Umsatzabfrage ab, nimmt die Datenbank das nicht an und stürzt der Server dann ab, folgt noch ein Abruf mit dieser PIN. Bleibt nach dem Senden eine klare Antwort aus, endet der Abruf, und keine weitere Nachricht mit PIN geht hinaus. Lehnt die Bank nur die Frage nach den Konten ab, ohne einen Code zur PIN, läuft er weiter (ADR 0019). Danach gibt es höchstens einen weiteren Abruf, und davor fragt OpenGewerk ohne PIN und Kennung, ob die Bank da ist; bleibt auch er ohne klare Antwort, ist gesperrt, bis eine neue PIN gespeichert ist. Das gilt auch, wenn der Server abstürzt oder die Datenbank ausfällt, je Betrieb und gespeicherter PIN. Der Abruf geht nie über einen Proxy aus der Umgebung und folgt keiner Umleitung. Solange niemand in OpenGewerk eine PIN eingeben kann, käme ein gesperrter Betrieb nicht mehr frei; bis dahin lehnt der Server jede Adresse außer 127.0.0.1 ab (ADR 0019). Was die Bank schickt, geht durch dieselben Prüfungen wie ein eingelesener Kontoauszug. Vorher liest es schon die Bibliothek für FinTS, ohne diese Grenzen; bevor OpenGewerk echte Banken fragt, bekommt auch das eine Grenze |
| GitHub | Instanz | Neue Fassungen | Signatur über Sigstore, geprüft gegen den Release-Workflow und den Tag, dazu der Digest jedes Abbilds |

## An wen wir denken

- jemanden im Internet, der die Adresse einer Instanz kennt
- einen Beschäftigten, der mehr sehen oder ändern will, als seine Rolle erlaubt
- einen anderen Betrieb auf derselben Instanz
- jemanden, der eine präparierte Datei schickt, etwa eine E-Rechnung oder einen Katalog
- jemanden, der eine Sicherung oder eine Kopie der Datenbank in die Hände bekommt
- jemanden, der ein Abbild oder ein Paket auf dem Weg zur Instanz austauscht

Nicht abgewehrt wird, wer schon Zugang zum Server, zur `.env` oder zu Docker hat. Diese Person kann alles, was der Betreiber kann.

## Grundsätze im Entwurf

| Grundsatz | In OpenGewerk |
| --- | --- |
| Im Zweifel nein | Eine Route ohne Angabe eines Rechts wird abgelehnt. Eine Abfrage ohne Betrieb liefert nichts. Selbst registrieren kann sich niemand |
| Jeder Zugriff wird geprüft | Ein Guard steht vor jeder Route, und ein Test zählt alle Routen auf und meldet jede ohne Recht |
| So wenig Rechte wie möglich | Die Anwendung kann das Schema nicht ändern. Jeder Container gibt alle Sonderrechte von root ab (`cap_drop: ALL`, `no-new-privileges`); braucht ein Dienst einzelne davon, stehen sie mit Grund in `docker/compose.yaml` |
| Mehr als eine Hürde | Rechte prüft der Server, die Trennung der Betriebe zusätzlich die Datenbank. Für Inhaber, Buchhaltung, Steuerberater, Betriebsprüfung und den Bereich der Instanz ist ein zweiter Faktor Pflicht |
| Sichere Voreinstellung | Die Anwendung lauscht nur auf `127.0.0.1`. Der erste Start erzeugt jedes Passwort und jeden Schlüssel selbst |
| Wenig gemeinsam | Renderer und Virenscanner haben eigene Netze. Zugangsdaten sind je Betrieb versiegelt |
| Offener Entwurf | Code, Konzept und diese Seite sind öffentlich. Geheim sind nur Passwörter und Schlüssel |

## Häufige Fehler und was dagegen getan ist

| Fehler | Maßnahme |
| --- | --- |
| Zugriff auf fremde Datensätze | Row-Level Security, erzwungen auch für den Eigentümer der Tabellen. Jeder Verweis läuft über Betrieb und Kennung zusammen. Tests versuchen für jeden Fremdschlüssel, einen fremden Datensatz unterzuschieben |
| SQL-Injection | Abfragen entstehen über Drizzle, und Werte aus einer Anfrage gehen als gebundene Parameter hinein |
| Eingeschleuster Code im Browser (XSS) | React maskiert Ausgaben, und die Content-Security-Policy erlaubt nur Skripte und Stile der eigenen Adresse |
| Anfragen von fremden Seiten (CSRF, Clickjacking) | Prüfung der Herkunft, kein Einbetten in Rahmen |
| Erratene oder gestohlene Passwörter | Argon2id, mindestens zwölf Zeichen, begrenzte Versuche, zweiter Faktor oder Passkey, eine Geräteliste mit Widerruf |
| Schwache oder selbst gebaute Verschlüsselung | Veröffentlichte Verfahren aus Node.js, `@node-rs/argon2`, age und Sigstore: AES-256-GCM für gespeicherte Zugangsdaten, SHA-256 für Prüfsummen, Zufall aus dem Betriebssystem. Die Stellen im Einzelnen nennt [Welche Verschlüsselung wo](verschluesselung.md) |
| Server fragt fremde Adressen ab (SSRF) | Ein Mailserver im eigenen Netz braucht die Freigabe des Betreibers, und der Renderer erreicht kein Netz außer dem zur Anwendung |
| Überlastung durch große oder viele Anfragen | Grenzen je Pfad am Proxy und in der Anwendung, Grenzen für gleichzeitige Uploads |
| Bekannte Lücken in fremdem Code | Dependabot meldet sie für Pakete, Abbilder und Actions. Pakete sind über `pnpm-lock.yaml` festgelegt, Abbilder über ihren Digest |
| Fehler, die keiner gesehen hat | Tests zu jeder Funktion und Korrektur, CodeQL und ein Security-Review an jedem Pull Request |

## Was bleibt

- **Eine Prüfung von außen gab es noch nicht.** Vorgesehen ist sie vor der ersten Fassung mit Kanzlei-Anbindung oder Kundenportal.
- Die Baustellen-App hält Daten ohne Netz im Browser des Geräts, und OpenGewerk verschlüsselt sie dort nicht. Vor dem Zugriff schützen die Bildschirmsperre und die Verschlüsselung des Geräts. Abmelden löscht sie.
- Der Dienst für Aktualisierungen braucht den Socket von Docker und damit weitreichende Rechte auf dem Server. Er hat deshalb keinen Port und ein eigenes Netz, siehe [Betrieb](betrieb.md#aktualisieren).
- Wer Rechte des Eigentümers in der Datenbank hat, kann das Änderungsprotokoll neu schreiben. Auffallen kann das nur im Vergleich mit einer älteren Sicherung, siehe [Die Sicherung als Zeuge](betrieb.md#die-sicherung-als-zeuge-für-das-audit-log).
- Die nächtliche Sicherung ist erst verschlüsselt, wenn der Betreiber einen Schlüssel einträgt, siehe [Verschlüsselung und Aufbewahrung](betrieb.md#verschlüsselung-und-aufbewahrung).
- Die Verschlüsselung zum Mailserver stellt der Betrieb ein. Sie lässt sich abschalten, gedacht für einen Mailserver im eigenen Netz.
- Wer aus dem Quelltext statt aus dem Paket einer Fassung startet, baut selbst. Eine Signatur gibt es dann nicht zu prüfen.

Wer etwas baut, das fremde Daten liest, mit einem weiteren Server spricht oder mehr Rechte braucht, ergänzt diese Seite im selben Pull Request.
