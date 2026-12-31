# Import und Export

Wer von einem anderen Programm kommt, hat seine Kunden und Artikel meist schon als Liste. Hier kommen sie aus Excel oder CSV nach OpenGewerk, und genauso lassen sie sich wieder mitnehmen.

## Schritt für Schritt

1. Wählen, was in der Tabelle steht: Kunden, Objekte, Ansprechpartner, Anlagen oder Artikel. Bei einem Umzug in dieser Reihenfolge, denn ein Objekt braucht seinen Kunden und eine Anlage ihr Objekt.
2. Die Datei wählen. Die erste Zeile nennt die Spalten.
3. Prüfen, welche Spalte welches Feld ist. Bekannte Namen erkennt OpenGewerk selbst. Was nicht gebraucht wird, bleibt auf „Nicht übernehmen“.
4. Auf „Vorschau“ klicken. Sie zeigt, wie viele Zeilen neu sind, welche es wohl schon gibt und welche sich nicht übernehmen lassen, mit dem Grund.
5. Auf „übernehmen“ klicken. Es kommt alles hinein oder bei einem Fehler nichts.

## Gut zu wissen

- Einen Kunden gibt es wohl schon, wenn E-Mail-Adresse oder Telefonnummer gleich sind oder wenn ein ähnlicher Name an derselben Anschrift steht. Hat einer von beiden keine Anschrift, reicht der gleiche Name. Solche Zeilen bleiben außen vor, außer bei „Trotzdem übernehmen“ ist ein Haken.
- Auch doppelte Zeilen innerhalb der Datei fallen auf. Bei Artikeln zählt die Nummer, und die gibt es nur einmal.
- Nicht übernommene Zeilen in der Datei berichtigen und die Datei noch einmal einlesen. Was schon da ist, wird erkannt.
- Objekte, Ansprechpartner und Anlagen finden ihren Kunden über den Namen. Heißen zwei Kunden gleich, entscheidet die Spalte „Anschrift des Kunden“, bei zwei gleichnamigen Objekten „Anschrift des Objekts“. In den Listen aus OpenGewerk stehen beide schon drin. Passt keiner oder sagt die Zeile nicht, welcher gemeint ist, bleibt sie außen vor. Nennt die Zeile eines Ansprechpartners ein Objekt, gehört er zu diesem Objekt, sonst zum Kunden.
- Eine Anlage erkennt OpenGewerk an der Seriennummer. Fehlt sie in der Datei oder in OpenGewerk, zählen Art und Bezeichnung am selben Objekt. Gibt es dort schon eine „Wallbox“ ohne Nummer, bleibt jede weitere mit diesem Namen außen vor, bis jemand „Trotzdem übernehmen“ ankreuzt.
- Steht die Hausnummer mit in der Spalte der Straße, trennt OpenGewerk beides. Fehlt bei Kunden die Spalte „Art“, entscheidet die Rechtsform im Namen, ob es eine Firma ist.
- Umlaute stimmen, egal ob Excel die CSV als Windows-1252 oder als UTF-8 gespeichert hat. Eine Datei darf 10 MB, 2 Millionen Zeichen und 400.000 ausgefüllte Zellen haben, jedes Blatt darin 10.000 Zeilen mit der Kopfzeile. Hat sie mehrere Blätter, wird jedes für sich ausgewählt, geprüft und übernommen. Ausgeblendete Blätter bleiben außen vor; blende sie vorher in Excel ein. Mitnehmen lassen sich auch längere Listen; vor dem Einlesen müssen sie geteilt werden, auf mehrere Blätter oder, wenn sie für eine Datei zu groß sind, auf mehrere Dateien. Die Kopfzeile gehört auf jedes Blatt.
- Ein Feld fasst 200 Zeichen, Notizen und Beschreibungen 2.000. Eine Zeile mit längerem Text bleibt außen vor, auch wenn sie aus OpenGewerk selbst kommt. Aus Zeilenumbrüchen in Notizen werden Leerzeichen.
- Hat Excel die PLZ als Zahl gespeichert, fehlt bei „01067“ die Null. Steht in der Spalte „Land“ Deutschland, ergänzt OpenGewerk sie. Ohne Angabe zum Land bleibt die Zeile außen vor, denn vier Ziffern hat auch eine PLZ in Österreich.
- Bei Artikeln geht der Verkaufspreis mit hinaus, der heute gilt, mit Aufschlag, aber ohne den Metallzuschlag des Tages. Beim Einlesen wird er zum festen Preis. Frühere und künftige Preise stehen nicht in der Liste. Ansprechpartner von Lieferanten auch nicht, denn für Lieferanten gibt es hier keine Liste.
- Der Verkaufspreis eines Artikels gilt ab heute und ist netto. Gilt er für 10, 100 oder 1.000 Stück oder Meter, steht das in der Spalte „Preiseinheit“; fehlt sie, gilt er für eine Einheit. Cent trennt ein Komma: „1.250“ könnte auch 1,25 heißen und bleibt deshalb außen vor. Große Kataloge vom Großhandel kommen besser als DATANORM über den [Lieferanten](/lieferanten).
- In die Listen zum Mitnehmen kommen keine Kunden, die nach einer Löschanfrage gesperrt sind.
- Übernehmen dürfen Inhaber und Büro. Die Buchhaltung kann Kunden und deren Ansprechpartner mitnehmen; wer an einem Objekt steht, fehlt in ihrer Liste, weil sie Objekte nicht sieht. Ein Monteur sieht diese Seite nicht.
- Eine Excel-Datei zum Mitnehmen fasst 50.000 Zeilen. Bei einem größeren Artikelstamm nimmt man CSV.
