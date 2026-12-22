# Lohnabrechnung

Hier steht, wie das Lohnprogramm den Betrieb und seine Mitarbeiter kennt. Die Nummern nennt die Steuerkanzlei oder das Lohnbüro, einmal eingetragen gelten sie für jeden Monat.

- **Programm:** DATEV LODAS, DATEV Lohn und Gehalt oder eine Tabelle (CSV) für alles andere. Für DATEV braucht es Beraternummer und Mandantennummer.
- **Lohnarten:** die Nummer, unter der das Lohnprogramm Arbeitszeit, Urlaub, Zuschläge und so weiter führt. Einzutragen ist nur, was im Betrieb vorkommt. In Lohn und Gehalt steht eine Lohnart für Stunden oder für einen Betrag. Die Auslöse braucht dort deshalb eine andere als Arbeitszeit und Zuschläge, sonst lässt sich der Monat nicht übergeben. LODAS führt die steuerfreie Auslöse als Netto-Bezug 9979 („Verpflegungszuschuss“), der auch auf der Lohnsteuerbescheinigung steht. Einen Betrag unter einer Nummer ab 9000 übergibt die Datei als Netto-Bezug, unter jeder anderen als Lohnart. Stunden nimmt ein Netto-Bezug nicht: Steht etwa die Arbeitszeit unter so einer Nummer, lässt sich der Monat nicht übergeben. Wie viel Prozent ein Zuschlag bringt und was davon steuerfrei ist, stellt die Kanzlei an der Lohnart ein.
- **Personalnummer:** die Nummer aus dem Lohnprogramm, je Mitarbeiter eine.
- **Gehalt statt Stundenlohn:** Für jemanden mit Gehalt gehen keine Arbeitsstunden und keine Feiertage hinaus, denn die stecken im Gehalt; nur ein Feiertag in einer Krankheit geht mit, damit sie keine Lücke hat. Urlaubstage, Krankheitstage, Zuschläge, Auslöse und ausgezahlte Überstunden gehen mit, Bildungsurlaub nicht.
- **Erste Tätigkeitsstätte ist der Betrieb:** vorbelegt. Dann zählt die Zeit im Betrieb nicht als Abwesenheit für die Verpflegungspauschale, auch nicht das Laden vor dem ersten Auftrag. Abwählen, wenn der Betrieb die Person keiner Tätigkeitsstätte zugeordnet hat und sie auch nicht dauerhaft im Betrieb arbeitet (§ 9 Abs. 4 EStG); im Zweifel mit der Kanzlei klären.

Die Seite sieht, wer Abwesenheiten pflegt, und trägt dort die Angaben je Mitarbeiter ein. Das Programm und die Lohnarten ändert nur, wer außerdem Einstellungen ändern darf.

Übergeben wird ein Monat unter [Lohnvorbereitung](/lohn).
