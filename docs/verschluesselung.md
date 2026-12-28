# Welche Verschlüsselung wo

OpenGewerk benutzt je Stelle ein anderes Verfahren. Diese Übersicht sagt, welches das ist und ob es auch einem
Quantencomputer standhält, der groß genug ist, um die heute üblichen Verfahren mit öffentlichem Schlüssel zu brechen.
Einen solchen gibt es noch nicht. Mitlesen und aufheben lässt sich aber schon heute, was später geöffnet werden soll,
und deshalb zählt es bei der Verbindung und bei den Sicherungen am meisten.

Wo ein Verfahren hier „ja“ trägt, gibt es keinen bekannten Angriff, der es praktisch bricht. Bei ML-KEM-768, dem neuen
Verfahren mit öffentlichem Schlüssel, läuft immer ein altes mit (X25519 oder P-256): Beide müssten fallen.

## Was gelesen werden könnte

| Stelle | Verfahren | Hält es stand? |
| --- | --- | --- |
| Verbindung vom Browser zur Instanz | TLS am Reverse Proxy. Mit TLS 1.3 und OpenSSL ab 3.5 ist der Schlüsselaustausch `X25519MLKEM768`, sonst X25519 oder P-256 | Ja, wenn Proxy und Browser `X25519MLKEM768` können. Wie man nachsieht, steht unter [Reverse Proxy](betrieb.md#reverse-proxy) |
| Verbindungen, die die Instanz selbst aufbaut, etwa zum Mailserver oder für ein Update zu GitHub | TLS von Node.js, beim Update auch von curl und cosign; alle drei bieten `X25519MLKEM768` an | Ja, wenn die andere Seite es auch kann. Ist die Verschlüsselung zum Mailserver abgeschaltet, gedacht für einen im eigenen Netz, geht die Mail lesbar über die Leitung |
| Sicherung | [age](https://github.com/FiloSottile/age): ML-KEM-768 mit X25519, bei einem Schlüssel auf einem Hardware-Token (`age1tagpq1…`) mit P-256; der Inhalt mit ChaCha20-Poly1305 | Ja mit einem neuen Schlüssel (rund 2.000 Zeichen). Nein mit einem alten (rund 60 Zeichen). Ohne Schlüssel liegt die Sicherung unverschlüsselt, und jeder mit Zugriff auf das Archiv kann sie heute schon lesen, siehe [Verschlüsselung und Aufbewahrung](betrieb.md#verschlüsselung-und-aufbewahrung) |
| Passwörter der Konten | Argon2id | Ja. Gespeichert ist nur der Hash, ein kurzes Passwort bleibt trotzdem erratbar |
| Hinterlegte Zugangsdaten, etwa das Passwort des Mailservers | AES-256-GCM, der Schlüssel kommt mit HKDF aus `SESSION_SECRET` | Ja |
| Zweiter Faktor (App) und Wiederherstellungscodes | XChaCha20-Poly1305, der Schlüssel kommt ebenfalls aus `SESSION_SECRET` | Ja |
| Links zum Einladen, zum Bestätigen einer E-Mail-Adresse und zum Kalender | 256 Bit Zufall, gespeichert ist nur ihr Hash mit SHA-256 | Ja |
| Links zu einem neuen Passwort | 24 zufällige Zeichen (rund 142 Bit), gespeichert ist nur ihr Hash mit SHA-256; sie gelten eine Stunde | Ja |
| Push-Nachrichten | ECDH auf P-256 mit AES-128-GCM, so schreibt es [RFC 8291](https://www.rfc-editor.org/rfc/rfc8291) vor | Nein. In einer Nachricht steht weder ein Name noch ein Ort |
| Datenbank und Dateispeicher auf der Platte | keines von OpenGewerk | Das ist Sache des Servers, siehe unten |
| Was Browser und Telefon für die Arbeit ohne Netz speichern | keines von OpenGewerk | Das ist Sache des Geräts, siehe unten |

Zwischen den Containern einer Instanz läuft der Verkehr unverschlüsselt. Er verlässt die Maschine nicht.

## Was gefälscht werden könnte

Eine Signatur lässt sich nachträglich nicht „entschlüsseln“. Wer sie fälschen will, braucht den Quantencomputer in dem
Moment, in dem die Signatur geprüft wird.

| Stelle | Verfahren | Hält es stand? |
| --- | --- | --- |
| Anmeldung mit Passkey | ES256, EdDSA oder RS256, je nach Gerät | Nein. Geräte und Browser bieten noch nichts anderes an |
| Absender der Push-Nachrichten (VAPID) | ES256 | Nein, vom Standard festgelegt |
| Zertifikat des Reverse Proxys | was die Zertifizierungsstelle ausstellt, heute RSA oder ECDSA | Nein |
| Signatur der Abbilder im Release | [Sigstore](https://www.sigstore.dev/) mit ECDSA auf P-256 | Nein |
| Cookies der Anmeldung | HMAC mit SHA-256 | Ja |
| Kette im Änderungsprotokoll, Prüfsummen von Dateien und Sicherungen | SHA-256 | Ja |

## Server und Geräte

OpenGewerk verschlüsselt Datenbank und Dateispeicher nicht selbst. Wer die Platte in die Hand bekommt, liest beides, und
die `docker/.env` mit `SESSION_SECRET` dazu. Dagegen hilft eine verschlüsselte Platte, unter Linux mit LUKS. Das
übliche Verfahren dort, AES-256 im Modus XTS, hält auch einem Quantencomputer stand. Dafür braucht der Server
nach jedem Neustart das Passwort der Platte, bevor er hochfährt; bei einem gemieteten Server heißt das meist, es über die
Konsole des Anbieters einzugeben.

Auch was ein Telefon oder ein Rechner für die Arbeit ohne Netz bereithält, liegt dort unverschlüsselt im Speicher des
Browsers, bis sich jemand abmeldet. Vor einem Verlust schützen die Bildschirmsperre und die Verschlüsselung des Geräts.
Telefone verschlüsseln ihren Speicher heute von sich aus, sobald ein Code gesetzt ist, unter Windows tut es BitLocker.
