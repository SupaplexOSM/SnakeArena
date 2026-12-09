# Snake Arena

Retro-Arcade-Spiel im Blockade-/Light-Cycle-Stil: Schlangen hinterlassen eine wachsende Wand, wer zuletzt überlebt, gewinnt. Läuft komplett im Browser auf GitHub Pages. Den vollständigen Plan findest du in [PLAN.md](PLAN.md).

## Stand

- Meilenstein 1: Engine-Kern (Bewegung, Kollisionen, Ergebnisse), lokales Spiel gegen vorläufige Trainings-Bots, Retro-Darstellung, Pages-Deployment.
- Meilenstein 2: Projektile, Extras (Triple Shot, Schild, Heavy Shot), Sudden Death, Effekte und HUD.
- Meilenstein 3: Python-KI-Schnittstelle (Pyodide im Browser, CPython für Turniere), Beispiel-KI **CursorShot** und Referenz-KIs, KI-Auswahl und Upload eigener KIs.
- Meilenstein 4: Headless-Turniere per GitHub Action, Statistik und Replays auf dem Branch `stats`.
- Nitro: kurzzeitig doppelte Geschwindigkeit mit nachladendem Speicher, für Menschen und KIs, inklusive Statistik.
- Meilenstein 7: Feinschliff – Retro-Soundeffekte (leiser, je weiter von der Kamera entfernt) und eigens komponierte Chiptune-Musik für Menü („Neon Lobby“) und Spiel („Grid Runner“), alles live per Web Audio erzeugt; Optionen, Anleitung, stärkere Beispiel-KI CursorShot.
- Meilenstein 6: Online-Multiplayer per WebRTC (Peer-to-Peer, ohne eigenen Server): Spiele eröffnen, offene Spiele finden, Lobby mit KI-Plätzen, Laufzeitbeitritt.
- Meilenstein 5: KI-Arena (Turnier-Replays oder Live-Spiele im Browser) mit freier Kamera, Statistik-Ansicht mit Rangliste und Details pro KI.

## Eigene KIs

Wie man eine KI schreibt, steht in [docs/KI-SCHNITTSTELLE.md](docs/KI-SCHNITTSTELLE.md). Mitgelieferte KIs liegen in [`ais/`](ais).

## Entwicklung

```bash
npm install
npm run dev      # Entwicklungsserver
npm test         # Tests (Engine, Python-API, Headless-Spiele mit allen KIs; benötigt python3)
npm run bench    # Headless-Benchmark der KIs
npm run build    # Produktions-Build nach dist/
```

## Steuerung

| Taste | Aktion |
|---|---|
| Pfeiltasten / WASD | Lenken (absolute Richtung, keine 180°-Wende) |
| Taste der aktuellen Fahrtrichtung | Nitro an/aus (doppelte Geschwindigkeit; Standard: bis zu 2,5 s, lädt in 12 s wieder auf – im Setup einstellbar) |
| Taste der Gegenrichtung | Nitro aus (Abbiegen lässt Nitro an) |
| Leertaste | Schießen |
| N | Namen über den Köpfen an/aus |
| M | Ton an/aus (Effekte und Musik) |
| G / C | Glow- bzw. CRT-Effekt an/aus |
| Maus | Ansicht ziehen und zoomen; Klick auf einen Kopf folgt dieser Schlange |
| K / F | eigener Schlange folgen / ganzes Feld zeigen |
| P | Pause |
| ESC | Pause / Menü |

## KI-Turniere

`.github/workflows/tournament.yml` spielt 30 Minuten lang Spiele aller KIs aus `ais/` gegeneinander, 4 parallel (ein GitHub-Runner hat 4 Kerne). Ein Lauf startet:

- **automatisch alle 6 Stunden**,
- **automatisch nach jedem Push auf `main`, der etwas in `ais/` ändert** (neue oder überarbeitete KI),
- **manuell** unter *Actions → KI-Turnier → Run workflow* (Dauer und Parallelität wählbar) oder per GitHub CLI:

  ```bash
  gh workflow run tournament.yml -f minutes=30 -f workers=4
  ```

Läuft bereits ein Turnier, wartet der neue Lauf, bis es fertig ist. Die Ergebnisse landen auf dem Branch `stats` (immer genau ein Commit, damit das Repo nicht wächst) und werden danach mit der Seite veröffentlicht:

| Datei | Inhalt |
|---|---|
| `aggregate.json` | Rangliste und Kennzahlen pro KI über alle Spiele |
| `recent.json` | die letzten 300 Spiele im Detail |
| `replays/` | die letzten 300 Spiele zum Abspielen (Seed + Aktionen) |
| `runs.json` | Übersicht der letzten Turnierläufe |

Lokal ausprobieren (schreibt nach `public/data/`, das der Dev-Server ausliefert):

```bash
npm run tournament -- --games 50
npm run tournament -- --minutes 5 --workers 4
```

## Deployment

Bei jedem Push auf `main` baut `.github/workflows/deploy.yml` das Spiel und veröffentlicht es auf GitHub Pages. Einmalig im Repo unter *Settings → Pages → Source* „GitHub Actions“ auswählen.

## Multiplayer

Unter *Multiplayer* eröffnet man ein Spiel oder tritt einem offenen Spiel bei. Der Host stellt in der Lobby die Spielparameter ein (inkl. maximaler Spielerzahl und ob man auch ins laufende Spiel einsteigen darf), füllt freie Plätze mit KIs und startet.

- **Verbindung:** direkt zwischen den Browsern per WebRTC ([Trystero](https://github.com/dmotz/trystero)). Für den Verbindungsaufbau und die Liste offener Spiele werden öffentliche Nostr-Relays genutzt; dabei werden Spielname und Spielernamen übertragen, die Spieldaten selbst laufen direkt zwischen den Teilnehmern.
- **Ablauf:** Der Host berechnet das Spiel (auch die KIs) und schickt pro Tick nur die Aktionen aller Schlangen. Alle anderen rechnen mit derselben Engine exakt mit; eine Prüfsumme deckt Abweichungen auf, dann gibt es einen vollständigen Zustand.
- Wer geht, scheidet aus. Verlässt der Host das Spiel, endet es für alle. Spät Beitretende bekommen 2 s Schutzschild.

## KI-Arena und Statistik

- **KI-Arena:** *Global* spielt die Replays der Turniere ab, *Lokal* berechnet Spiele live im Browser (Spielerzahl per Doppel-Regler, optional nur verschiedene KIs). Ziehen verschiebt die Ansicht, Mausrad oder +/− zoomt, ein Klick auf einen Kopf (oder ein Feld daneben) folgt der Schlange, Doppelklick oder F zeigt das ganze Feld. Tempo 1×–8×.
- **Statistik:** Rangliste nach Ø Sieg-%. Ein Klick auf eine KI zeigt Spiele, Siege, Platzierungen nach Spielerzahl, Ø Überlebensdauer (absolut und relativ zur Spiellänge), das Histogramm der Sieg-Prozentwerte, Todesursachen, Schüsse/Kills/Extras pro Spiel, die Bilanz gegen andere KIs, den Tagesverlauf und die letzten Spiele (mit „Ansehen“ für Replays). Lokale Statistiken lassen sich exportieren, importieren und zurücksetzen.

## Debug-Modus

Mit `?debug` an der URL zeigt die Spielansicht die Zeichenzeit pro Frame. Die Tasten 1–3 geben dem eigenen Spieler ein Extra (Triple, Schild, Heavy), und der Spielzustand ist in der Browser-Konsole als `window.__snakeArena` erreichbar.

## Lizenz

[MIT](LICENSE) – Copyright (c) 2026 SupaplexOSM.

Verwendete Bibliotheken behalten ihre eigenen Lizenzen, u. a. [Pyodide](https://github.com/pyodide/pyodide) (MPL-2.0), [Trystero](https://github.com/dmotz/trystero) (MIT) und die Schrift [Press Start 2P](https://fonts.google.com/specimen/Press+Start+2P) (SIL Open Font License 1.1). KIs, die per Pull Request in `ais/` aufgenommen werden, stehen ebenfalls unter der MIT-Lizenz.
