# Mit Handys spielen – Plan und Aufbau

Ziel aus [Issue #1](https://github.com/IlianP/cabo-cardgame/issues/1): Das Tablet liegt in der
Mitte und zeigt den Tisch. Jeder scannt **einmal** einen Code und hat danach die eigene Hand auf
dem eigenen Handy. Keine Übergabe, kein Weiterreichen, kein Konto, keine App.

## Entscheidung

Der Handschlag war die letzte offene Frage. Gewählt ist ein **kleiner Raum-Dienst**, über den
alle Nachrichten laufen (cotrack GAM:D1, Weg 4):

| Weg | Warum (nicht) |
|---|---|
| WebRTC, Handschlag per QR | zwei Scans je Gerät, das Tablet braucht dafür die Kamera |
| WebRTC, Handschlag über einen Dienst | ein Scan, aber direkte Verbindungen scheitern in manchen WLANs (Gästenetz, Repeater) |
| Rechner im eigenen WLAN | muss laufen, und jeder tippt eine IP-Adresse ein |
| **Raum-Dienst für alles** | **ein Scan, Wiederverbinden ist einfach, jedes Netz geht – auch Mobilfunk** |

Der Preis dafür: Während der Partie braucht es Internet. Der Ein-Gerät-Modus läuft weiter ganz
ohne Netz, und `js/webrtc.js` bleibt für einen späteren Offline-Weg liegen.

## Aufbau

```
   Handy (Hand)  ─┐                      ┌─ hält die Partie, prüft die Regeln
   Handy (Hand)  ─┼─ Raum (Cloudflare) ─ Tablet (Tisch und Gastgeber)
   Handy (Hand)  ─┘                      └─ schickt jedem Gerät nur seine Sicht
```

**Der Raum ist ein Briefkasten, kein Mitspieler.** Er reicht Nachrichten weiter und versteht sie
nicht. Karten, Regeln und Sichten bleiben auf dem Tablet. Gespeichert wird im Raum nur, dass es ihn
gibt und wer der Gastgeber ist – keine Namen, keine Karten.

| Datei | Aufgabe |
|---|---|
| `worker/index.js` | Räume eröffnen, Geräte einlassen, die Seiten ausliefern |
| `worker/room.js` | ein Raum als Durable Object: Leitungen halten, sich selbst aufräumen |
| `worker/relay.js` | wer mit wem reden darf – ohne Cloudflare prüfbar |
| `js/room-protocol.js` | was beide Seiten gleich wissen müssen: Codes, Grenzen, Schlussgründe |
| `js/room.js` | die Leitung vom Browser zum Raum, hält sich selbst am Leben |
| `js/qr.js` | der Code auf dem Tablet |
| `js/table.js`, `js/hand.js` | die beiden Oberflächen |

Der Transport passt hinter dieselbe Schnittstelle wie die übrigen (`js/transport.js`). Engine,
Regeln und Sichtfilter bleiben, wie sie sind.

## Was am Tisch wirklich passiert

- **Handy gesperrt, Tab gewechselt, WLAN weg.** Der Normalfall. Die Leitung baut sich von selbst
  wieder auf, das Handy meldet sich an seinem Platz zurück und bekommt den vollen Stand. Am Tisch
  steht so lange „schläft“ am Namen; die Partie wartet, statt in den Warteraum zurückzufallen.
- **Tablet neu geladen.** Partie, Raum und Schlüssel liegen auf dem Tablet. „Fortsetzen“ macht im
  selben Raum weiter, die Handys merken es nur an einer kurzen Pause. Gibt es den Raum nicht mehr,
  eröffnet das Tablet einen neuen – dann muss jeder noch einmal scannen.
- **Anderes Handy.** Neu scannen, denselben Namen antippen. Das alte Gerät erfährt, dass sein Platz
  übernommen wurde.
- **Kein Raum-Dienst erreichbar.** Dann geht wie bisher nur „Tisch und Hände in Fenstern desselben
  Browsers“, und das steht auch so da.

## Schutz

- Ein Raum heißt zufällig (sechs Zeichen, rund 480 Millionen Möglichkeiten). Wer Codes rät, wird
  gebremst.
- Nur wer den Raum eröffnet hat, kann Gastgeber sein: Der Schlüssel liegt auf dem Tablet und steht
  nie in einer Adresse.
- Geräte reden nur mit dem Tisch, nie untereinander. Den Absender trägt der Raum ein, nicht das
  Gerät.
- Größe und Zahl der Nachrichten sind begrenzt, ebenso die Zahl der Geräte. Ein leerer Raum
  verschwindet nach sechs Stunden, jeder Raum nach einem Tag.

## Schritte

- [x] Raum-Dienst mit Tests ohne Netz
- [x] Leitung im Browser mit Wiederverbinden
- [x] QR-Code
- [x] Hand: fremde Karten für Spy und Swap antippen, Ablage und Stapel sehen
- [x] Tisch: Warteraum mit Code, letzter Zug sichtbar, Abrechnung, Fortsetzen
- [x] Durchlauf mit echten Browsern (`node tools/room-check.mjs`)
- [ ] Veröffentlichen (siehe README, „Mit Handys spielen“)

Später, bewusst nicht dabei: alle sehen ihre Startkarten gleichzeitig an, fliegende Karten am
Tisch, Sitzordnung rund ums Tablet (Issue #8, Stufen 5 und 6), Einwerfen (Issue #7).
