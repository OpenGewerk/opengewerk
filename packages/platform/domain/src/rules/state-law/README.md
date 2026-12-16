# Recht der Länder

Die Pakete in diesem Ordner liest `../state-law.ts` (ADR 0018). Jedes nennt in `note`, was es
enthält, und in `researched`, an welchem Tag es an seinen Quellen gelesen wurde.

## Postleitzahlen

`postal-codes.json` sagt, in welchem Land eine Postleitzahl liegt. Abgeleitet ist die Tabelle aus
den Postleitzahlen Deutschlands von GeoNames (https://download.geonames.org/export/zip/DE.zip),
geladen am 15.12.2026. Übernommen sind nur die dreistelligen Bereiche, die ganz in einem Land
liegen, und in den übrigen Bereichen die fünfstelligen Codes mit genau einem Land. Ein Code, der in
zwei Ländern liegt, fehlt.

Zwei Arten von Zeilen aus GeoNames zählen dabei nicht so, wie sie dort stehen. Die eigenen Codes
von Großempfängern (eine Firma oder ein Amt als Ort, ohne Angabe der Genauigkeit) bleiben weg: An
ihnen steht kein Gebäude, und GeoNames führt sie oft unter dem Land des Firmensitzes, 12678 etwa
unter Hessen. Und wo ein Ort eines Stadtstaats unter einem anderen Land steht, liegt der Code in
beiden; 22113 umfasst Billstedt und Oststeinbek, GeoNames führt ihn ganz unter Schleswig-Holstein.
Dazu kommen Codes, deren Teil in einem anderen Land GeoNames gar nicht führt, weil es je Code nur
die Hauptgemeinde nennt: 69412 (Eberbach, mit Igelsbach in Hessen) und 97896 (Freudenberg, mit
Kirschfurt in Bayern) bleiben offen. Einzeln genannt wird nur ein Code, den GeoNames irgendwo
verortet; einer ohne jede verortete Zeile gehört in der Regel einem Großempfänger oder einem
Postfach und bleibt in einem gemischten Bereich offen. Weitere solche Fälle sind möglich. Das Land aus der
Postleitzahl ist deshalb nur ein Vorschlag, und das Land, das jemand am Objekt wählt, geht ihm vor.

Daten: GeoNames (geonames.org), lizenziert unter CC BY 4.0
(https://creativecommons.org/licenses/by/4.0/). Die Tabelle ist gegenüber dem Original verkürzt und
umgeformt. Sie steht unter dieser Lizenz, nicht unter der AGPL-3.0 des übrigen Repositorys.
