# Recht der Länder

Die Pakete in diesem Ordner liest `../state-law.ts` (ADR 0018). Jedes nennt in `note`, was es
enthält, und in `researched`, an welchem Tag es an seinen Quellen gelesen wurde.

## Postleitzahlen

`postal-codes.json` sagt, in welchem Land eine Postleitzahl liegt. Abgeleitet ist die Tabelle aus
den Postleitzahlen Deutschlands von GeoNames (https://download.geonames.org/export/zip/DE.zip),
geladen am 15.12.2026. Übernommen sind nur die dreistelligen Bereiche, die ganz in einem Land
liegen, und in den übrigen Bereichen die fünfstelligen Codes mit genau einem Land. Ein Code, der in
zwei Ländern liegt, fehlt.

Daten: GeoNames (geonames.org), lizenziert unter CC BY 4.0
(https://creativecommons.org/licenses/by/4.0/). Die Tabelle ist gegenüber dem Original verkürzt und
umgeformt. Sie steht unter dieser Lizenz, nicht unter der AGPL-3.0 des übrigen Repositorys.
