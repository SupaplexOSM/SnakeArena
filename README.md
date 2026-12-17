# Snake Arena

Retro-Arcade-Spiel im Light-Cycle-Stil: Jede Schlange fährt ununterbrochen und hinterlässt eine Wand. Wer in eine Wand oder den Rand fährt, ist raus – wer am längsten überlebt, gewinnt. Dazu kommen Schüsse, Nitro, Items und eine Arena, in der selbst geschriebene **Python-KIs** gegeneinander antreten.

Das Spiel läuft komplett im Browser und wird als statische Seite über GitHub Pages ausgeliefert – ohne eigenen Server.

**▶ Spielen:** <https://supaplexosm.github.io/SnakeArena/>

## Spielmodi

- **Lokales Spiel:** du gegen KIs – oder zu zweit im Splitscreen am selben Rechner, auf Wunsch mit KIs. Spielfeldgröße, Spielerzahl, Items, Nitro, Sudden Death, durchlässige Ränder u. v. m. sind im Setup einstellbar.
- **Multiplayer:** online mit anderen, direkt zwischen den Browsern per WebRTC. Freie Plätze lassen sich mit KIs füllen.
- **KI-Arena:** Python-KIs spielen gegeneinander – entweder als Wiedergabe der globalen Turniere oder live im Browser berechnet. Tempo von ¼× bis 8×, Pause, Einzelschritte (Punkt; bei Replays mit Komma auch zurück) und „◀ Vorheriges / Nächstes ▶“ zum chronologischen Blättern durch alle gespeicherten Spiele (global: alle Turnier-Replays, lokal: alle im Browser gespeicherten Spiele). Jedes Spiel aus der Statistik lässt sich hier als Replay ansehen – auch lokale Spiele mit Menschen.
- **Replays:** über die Statistik, den Replay-Button nach jedem lokalen Spiel oder eine Replay-Datei („Laden“). Replays laufen auch rückwärts (◀ bzw. R, mit allen Tempostufen und weicher Bewegung), lassen sich über den Fortschrittsbalken unter dem Spielfeld an jede Stelle spulen (auch per Ziehen, Pos1/Ende springen an Anfang/Ende), tragen eine eindeutige ID (z. B. `#20261217T214411-1hs1w2p`, oben links im Spielfeld; Klick darauf oder auf `#` kopiert sie) und lassen sich als JSON-Datei speichern („Speichern“; im selben Format wie die Turnier-Replays unter `replays/<id>.json`). Nach Mehrspieler-Spielen gibt es „Replay speichern“.
- **Statistik:** Ranglisten und Detailauswertungen pro KI bzw. Spieler, mit Replays der letzten Spiele.

## Spielregeln in Kürze

- **Schießen** zerstört das erste Wandstück vor dir – auch noch im letzten Moment vor dem Aufprall. Danach muss die Kanone kurz nachladen; mit gehaltener Taste feuert sie automatisch weiter (Dauerfeuer).
- **Nitro** verdoppelt kurz die Geschwindigkeit; der Speicher lädt sich langsam wieder auf.
- **Items** liegen eine Weile auf dem Feld. Triple, Rapid und Heavy verbrauchen sich beim Schießen und laufen sonst nur langsam ab – man kann sie also für eine gute Gelegenheit aufsparen.
  - *Triple Shot* – jeder Schuss wird zur Salve aus drei Projektilen (8 Salven).
  - *Rapid Fire* – die Kanone lädt dreimal so schnell nach (25 Schüsse, kombinierbar mit Triple und Heavy).
  - *Schild* – 6 Sekunden lang durch Spuren hindurchfahren und sie dabei zerstören (Arena-Wände bleiben tödlich).
  - *Heavy Shot* – 5 stärkere Projektile, die in einem 3x3-Bereich explodieren und dabei auch Nachbarfelder und sogar Gegner wegsprengen. Nur ein Schild schützt.
- **Sudden Death** (optional) schließt die Arena ab einer einstellbaren Zeit Ring für Ring.

## Steuerung

| Taste | Aktion |
|---|---|
| Pfeiltasten / WASD | Lenken (absolute Richtung, keine 180°-Wende) |
| Leertaste | Schießen (antippen = Einzelschuss, halten = Dauerfeuer) |
| Fahrtrichtung halten | Nitro, solange gedrückt (und Ladung da ist); nach dem Abbiegen die Taste einfach weiter halten – kurzes Antippen lenkt nur |
| Maus | Ansicht ziehen und zoomen; Klick auf einen Kopf folgt dieser Schlange |
| K | eigener Schlange folgen / zurück zum ganzen Feld |
| F / Doppelklick | ganzes Feld zeigen |
| N · G · C · M | Namen · Glow · CRT-Filter · Ton an/aus |
| P / ESC | Pause / Menü (auch während des Countdowns) |

**Splitscreen:** Spieler 1 lenkt mit WASD und schießt mit der linken Umschalttaste (oder Tab, `<`). Spieler 2 lenkt mit den Pfeiltasten und schießt mit der rechten Umschalttaste (oder Ziffernblock 0/Enter). Nitro wie immer: Fahrtrichtung halten.

**Touch:** Auf Smartphones und Tablets erscheinen halbtransparente Bildschirm-Buttons: links ▲ ◀ ▼, rechts ▲ ▶ ▼, unten eine breite Schusstaste, oben kleine Knöpfe für Pause, Kamera, Namen und Ton. Nitro funktioniert wie auf der Tastatur. Gespielt wird im Querformat.

Die Menüs lassen sich vollständig per Tastatur bedienen.

## Eigene KI schreiben

Eine KI ist eine einzelne Python-Datei, die in jedem Tick den Spielzustand bekommt und mit Lenken, Schießen und Nitro antwortet:

```python
from snake_arena import Action, Bot, STRAIGHT, TURN_LEFT, TURN_RIGHT

class MeineKI(Bot):
    name = "MeineKI"

    def on_tick(self, state):
        for turn in (STRAIGHT, TURN_LEFT, TURN_RIGHT):
            if state.can_enter(*state.me.next_head(turn)):
                return Action(turn)
        return Action(STRAIGHT, shoot=True)
```

- **Ausprobieren:** im Spiel unter *Lokales Spiel → Eigene KI → .py laden*. Die Datei bleibt nur in deinem Browser.
- **Am Turnier teilnehmen:** die Datei per Pull Request in den Ordner [`ais/`](ais) legen.

Die vollständige API-Beschreibung steht in [docs/KI-SCHNITTSTELLE.md](docs/KI-SCHNITTSTELLE.md).

### Mitgelieferte KIs

| KI | Kurz |
|---|---|
| [**Claudopus**](ais/claudopus.py) | Die starke Referenz-KI – der Maßstab für eigene KIs. |
| [**FirstShot**](ais/firstshot.py) | Die erste Beispiel-KI: Raum- und Gebietsbewertung, schießt sich durch Wände. |
| [**Hugger**](ais/hugger.py) | Fährt platzsparend an Wänden entlang, schießt nie. |
| [**Wanderer**](ais/wanderer.py) | Fährt meist geradeaus, biegt zufällig ab, meidet Sackgassen. |

**So spielt Claudopus:**

- **Kampfphase:** Solange Gegner den eigenen Bereich erreichen können, bewertet Claudopus jede Option (links, geradeaus, rechts, jeweils mit und ohne Nitro) vor allem danach, wie viele Felder es vor allen Gegnern erreicht (Voronoi-Gebiet). Dazu kommen der verbleibende Raum, Kopf-an-Kopf-Gefahren, Heavy-Projektile, Sudden Death und erreichbare Items.
- **Endspiel:** Ist Claudopus von allen abgeschnitten, plant es einen möglichst langen Weg durch den eigenen Bereich: zuerst gierig an den Wänden entlang, dann werden Schritt für Schritt Umwege eingefügt. So füllt es den Bereich fast vollständig aus.
- **Schießen als Werkzeug:** Spuren sind nur ein Feld dick. Liegt dahinter mehr Platz, biegt Claudopus ab, schießt ein Loch und fährt hindurch. Im Endspiel plant es den besten Ausstiegspunkt: erst den eigenen Bereich ausfahren, dann ausbrechen.

Claudopus wurde von Claude (Modell Opus 5.5) entwickelt. Die Gewichte wurden in vielen tausend Headless-Spielen abgestimmt. Gegen FirstShot gewinnt Claudopus rund 80 % der Duelle und erreicht in gemischten Turnieren eine Platzquote von etwa 90 %. Dabei braucht es im Schnitt nur wenige Millisekunden pro Zug.

## KI-Turniere

Eine GitHub Action ([`tournament.yml`](.github/workflows/tournament.yml)) lässt alle KIs aus `ais/` regelmäßig automatisiert gegeneinander antreten. Auch jede Änderung in `ais/` auf `main` (oder ein manueller Trigger) starten einen neuen 30-minütigen Turnier-Durchlauf:

```bash
gh workflow run tournament.yml -f minutes=30 -f workers=4
```

Die Ergebnisse (Rangliste, letzte Spiele, Replays) landen auf dem Branch `stats` und werden anschließend mit der Seite veröffentlicht.

## Entwicklung

Voraussetzungen: Node.js 22 und Python 3 (für Tests und Turniere).

```bash
npm install
npm run dev          # Entwicklungsserver
npm test             # Tests (Engine, Python-API, Headless-Spiele mit allen KIs)
npm run build        # Produktions-Build nach dist/
npm run bench        # kurzer Headless-Benchmark der KIs
npm run tournament -- --games 50   # lokales Turnier, schreibt nach public/data/
```

Mit `?debug` an der URL zeigt das Spiel die Zeichenzeit pro Frame, die Tasten 1–3 geben dem eigenen Spieler ein Item, und der Spielzustand ist in der Konsole als `window.__snakeArena` erreichbar.

### Technik

- **TypeScript + Vite**, Darstellung mit Canvas 2D, Tests mit Vitest.
- **Deterministische Engine** (`src/engine/`), die identisch im Browser und in Node läuft – Grundlage für Replays, Multiplayer und Turniere.
- **Python-KIs** laufen im Browser über [Pyodide](https://pyodide.org) in einem Web Worker, in den Turnieren als normale CPython-Prozesse – mit demselben `snake_arena`-Modul ([`python/`](python)).
- **Multiplayer** über [Trystero](https://github.com/dmotz/trystero): Der Host berechnet das Spiel und verschickt pro Tick nur die Aktionen; alle anderen rechnen mit derselben Engine mit, eine Prüfsumme deckt Abweichungen auf. Für Verbindungsaufbau und Spieleliste werden öffentliche Nostr-Relays genutzt (dabei werden Spiel- und Spielernamen übertragen).
- **Sound und Musik** werden live per Web Audio erzeugt – Chiptune-Stücke, die generativ arrangiert werden und der Spannung des Spiels folgen.
- **Lokale Statistik** und Spielerprofile bleiben im Browser und lassen sich exportieren und importieren.

### Deployment

Jeder Push auf `main` baut das Spiel über [`deploy.yml`](.github/workflows/deploy.yml), führt die Tests aus und veröffentlicht es auf GitHub Pages (einmalig unter *Settings → Pages → Source* „GitHub Actions“ wählen).

## Lizenz

[MIT](LICENSE) – Copyright (c) 2026 SupaplexOSM.

Verwendete Bibliotheken behalten ihre eigenen Lizenzen, u. a. [Pyodide](https://github.com/pyodide/pyodide) (MPL-2.0), [Trystero](https://github.com/dmotz/trystero) (MIT) und die Schrift [Press Start 2P](https://fonts.google.com/specimen/Press+Start+2P) (SIL Open Font License 1.1). KIs, die per Pull Request in `ais/` aufgenommen werden, stehen ebenfalls unter der MIT-Lizenz.
