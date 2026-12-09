# Snake Arena – Umsetzungsplan

Retro-Arcade-Spiel im Blockade-/Light-Cycle-Stil. Läuft vollständig auf **GitHub Pages**, gebaut und betrieben über **GitHub Actions**. Kein eigener Server.

---

## 1. Plattform-Entscheidungen

| Thema | Lösung |
|---|---|
| Hosting | Statische Seite auf GitHub Pages, Deployment per Action |
| Multiplayer („Human allowed“) | WebRTC Peer-to-Peer. Der eröffnende Browser ist Host und berechnet das Spiel verbindlich. Signalisierung und Lobby-Liste über öffentliche Relays (Trystero/Nostr bzw. MQTT). |
| Python-KIs im Browser | Pyodide (WebAssembly) im Web Worker |
| Python-KIs in der Action | Natives CPython als Subprozess (schneller), gleiches Protokoll und gleiches `snake_arena`-Modul |
| Globale Turniere | Geplante GitHub Action spielt headless Spiele und veröffentlicht Statistik + Replays |
| Lokale Statistik | IndexedDB im Browser, Export/Import als JSON |

## 2. Technik-Stack

- TypeScript + Vite, Tests mit Vitest
- Canvas 2D (Kamera mit Pan/Zoom/Follow, Glow-, Schimmer-, Blink- und Countdown-Ring-Effekte)
- Schlanke UI (Preact oder Vanilla)
- Retro-Look: Schrift *Press Start 2P* (OFL, selbst gehostet), Neonfarben auf Schwarz, optionaler CRT-Scanline-Filter, Pixel-Rahmen, optional Chiptune-Sounds (WebAudio)
- Node-Runner für die Headless-Turniere (gleiche Engine)

## 3. Architektur

```
src/
  engine/          reine, deterministische Spiellogik (kein DOM, läuft in Browser + Node)
    state.ts         Datenmodell: Grid, Snakes, Projectiles, Extras
    rules.ts         Tick-Auflösung, Kollisionen, Projektile, Extras, Sudden Death
    rng.ts           Zufallsgenerator mit Seed
    spawn.ts         Startpositionen (zufällig / Muster)
    replay.ts        Aufzeichnung (Seed + Aktionen pro Tick) und Wiedergabe
  ai/
    protocol.ts      State → JSON/Python-Objekt, Antwort → Action
    pyodide-worker.ts
    api/snake_arena.py   Python-API (Typen, Hilfsfunktionen)
  net/              host.ts, client.ts, discovery.ts
  render/           renderer.ts, camera.ts, effects.ts
  ui/               menu, lobby, hud, arena, stats
  stats/            store.ts (IndexedDB), aggregate.ts, charts.ts
tools/
  tournament.ts     Headless-Turnier-Runner (Node + CPython-Subprozesse)
ais/
  cursorshot.py     Beispiel-KI
  wanderer.py, hugger.py   einfache Referenz-KIs
.github/workflows/
  deploy.yml        Build, Test, Deployment auf Pages
  tournament.yml    geplante Turniere, Statistik-Commit, Re-Deploy
```

Netzwerk-Modell: Clients senden nur Eingaben (Drehung, Schuss). Der Host berechnet jeden Tick und sendet Zustands-Updates. KI-Spieler in Mensch-Partien laufen beim Host.

## 4. Spielregeln

### Bewegung und Steuerung
- Pro Tick 1 Feld. Optionen: links, rechts, geradeaus. Die Spur bleibt als Wand stehen.
- Pfeiltasten/WASD wirken **absolut** (180°-Wende wird ignoriert), Eingabepuffer für 2 Drehungen pro Tick. Leertaste schießt.

### Kollisionen (alle Schlangen bewegen sich gleichzeitig)
- Außenwand, Wandsegment, eigene oder fremde Spur: Game Over.
- Zwei Köpfe auf dasselbe Feld oder Frontal-Tausch: beide Game Over.

### Projektile
- Fliegen 2 Felder pro Tick in Fahrtrichtung und zerstören das erste getroffene (normale) Wandsegment.
- **Kopftreffer mit normalem Projektil:** wirkungslos für die Schlange. Das Projektil wird absorbiert und das Feld, auf dem der Kopf gerade steht, wird markiert. Verlässt der Kopf das Feld, entsteht dort kein Wandsegment (Lücke).
- **Schussfrequenz:** in der UI als „Schüsse pro Sekunde“ eingestellt, Standard ≈ 1,7/s. Intern sind das Ticks, bei 85 ms/Tick also ein Cooldown von 7 Ticks. Einstellbar 0,5–3/s.

### Nitro
- Standardfunktion für alle (kein Extra, aber als Spieloption abschaltbar): 2 Felder pro Tick, voller Speicher reicht standardmäßig 2,5 s, von leer auf voll lädt er in 12 s kontinuierlich nach. Kurze Nutzung verbraucht nur anteilig.
- Steuerung: Taste der aktuellen Fahrtrichtung schaltet Nitro ein bzw. aus, die Gegenrichtung schaltet es aus; Abbiegen lässt Nitro an. KIs sehen Ladung und Zustand aller Schlangen.
- Statistik: Gesamt-Nitro, Einsätze, Ø Dauer pro Einsatz, Anteil am theoretisch verfügbaren Nitro.

### Extras
Alle Zeitangaben werden in Sekunden konfiguriert und in Ticks umgerechnet.

| Extra | Wirkung | Darstellung |
|---|---|---|
| **Triple Shot** | Für eine gewisse Zeit (Standard 10 s) feuert jeder Schuss eine **Salve von 3 Projektilen hintereinander in dieselbe Richtung** (je 1 Tick Abstand). Damit lassen sich 3 hintereinanderliegende Wände durchbrechen. | Gelber/cyanfarbener Ablauf-Ring am Kopf |
| **Schild** | Für eine gewisse Zeit (Standard 6 s) Durchfahren normaler Wände (eigene und fremde). **Durchfahrene Wände werden zerstört.** Die Außenwand bleibt tödlich. | Schimmernder Kopf + ablaufender Kreis |
| **Heavy Shot** | Für eine gewisse Zeit (Standard 10 s) zerstören Projektile das getroffene Segment plus die 8 Nachbarfelder. Direkter Kopftreffer: Game Over für den Getroffenen. | Roter Ablauf-Ring am Kopf. **Das Projektil selbst ist deutlich als tödlich erkennbar:** größer, rot pulsierend, mit glühender Schweif-Spur |

- Extras erscheinen mit einstellbarer Häufigkeit (aus / selten / normal / häufig) auf freien Feldern.
- Lebensdauer eines nicht eingesammelten Extras: Standard 15 s. In den **letzten 4,5 s blinkt es** gleichmäßig, in der zweiten Hälfte davon doppelt so schnell.

### Spielende und Sudden Death
- Das Spiel endet, wenn höchstens eine Schlange übrig ist.
- **Sudden Death** ist eine Spielfeldoption: an/aus plus Startzeitpunkt (Standard: an, ab 4 Minuten Spielzeit). Die Einstellung steht in der Lobby bei den übrigen Spielparametern und im lokalen KI-Modus. Ab dem Startzeitpunkt wächst die Außenwand alle paar Sekunden um einen Ring nach innen (vorher als Warnung blinkend). Wer im neuen Wandring steht, scheidet aus. So endet jedes Spiel garantiert.
- Ist Sudden Death aus, kann ein Spiel theoretisch endlos laufen. Das ist in Mensch-Partien okay (der Host kann abbrechen). Für KI-Spiele gibt es zusätzlich ein hartes Tick-Limit; bei Erreichen teilen sich die Überlebenden die oberen Plätze.
- Die globalen Turniere nutzen immer die Standardkonfiguration mit Sudden Death.

### Standardwerte

| Parameter | Standard | Bereich |
|---|---|---|
| Spielfeld | 64 × 48 | 20 × 15 bis 200 × 150 |
| Spieler | 4 | 1–16 |
| Tick-Dauer | 85 ms | 40–250 ms |
| Schüsse pro Sekunde | 1,7 | 0,5–3 |
| Laufzeitbeitritt | aus | an/aus (Neue spawnen mit 2 s Spawn-Schild) |
| Nitro | an, 2,5 s Dauer, 12 s Ladezeit | an/aus, Dauer 0,5–5 s, Ladezeit 3–30 s |
| Ränder | Wand | Wand / durchlässig (wer das Feld verlässt, erscheint gegenüber) |
| Startpositionen | Muster | zufällig / Muster (Ecken-Richtung, halber Weg Mitte–Rand) |
| Extras | normal | aus / selten / normal / häufig |
| Sudden Death | an, ab 4 min | an/aus, Startzeit 1–15 min |

## 5. Python-KI-Schnittstelle

```python
from snake_arena import Bot, Action, LEFT, RIGHT, STRAIGHT

class CursorShot(Bot):
    name = "CursorShot"
    author = "..."

    def on_start(self, game):      # einmalig: Spielfeld, Regeln, eigene ID
        ...

    def on_tick(self, state):      # jeden Tick
        return Action(turn=LEFT, shoot=False)
```

**`state`:**
- `width`, `height`, `tick`, `config` (Cooldowns, Extra-Dauern, Sudden-Death-Zeitpunkt, aktueller Sudden-Death-Ring)
- `me`, `snakes[]`: `id`, `name`, `alive`, `head`, `direction`, `segments[]` mit `(x, y)`, `effects` (z. B. `{"shield": 37, "heavy": 0, "triple": 0}`, Restticks bzw. Restsegmente), `shoot_cooldown`
- `projectiles[]`: Position, Richtung, Typ (`normal`/`heavy`), Besitzer
- `extras[]`: Typ, Position, `ttl`
- Schneller Grid-Zugriff: `state.cell(x, y)`, `state.is_free(x, y)`, `state.next_pos(pos, dir)`
- Hilfsfunktionen: `flood_fill`, `distance_map`, `voronoi`

**Fairness:** Zeitbudget pro Tick (Browser ca. 30 ms, Action ebenso begrenzt). Bei Überschreitung oder Exception: geradeaus, kein Schuss. Fehler und Timeouts werden geloggt.

**KI-Verwaltung:** Alle Dateien in `ais/` landen automatisch in einem Manifest. Neue KIs kommen per Pull Request in dieses Verzeichnis und nehmen dann an den globalen Turnieren teil. Zusätzlich lassen sich `.py`-Dateien im Browser hochladen. Diese spielen nur lokal (lokale Statistik).

## 6. Beispiel-KI „CursorShot“

1. Raumbewertung je Richtung per Flood-Fill + Voronoi (welche Felder erreiche ich zuerst?)
2. Gefahrenvermeidung: Felder meiden, die Gegnerköpfe im nächsten Tick erreichen können. Heavy-Projektilen ausweichen. Sudden-Death-Ring einplanen.
3. Schießen: wenn eine Wand vor mir einen deutlich größeren Raum abschirmt (mit Triple Shot auch mehrere Wände tief). Mit Heavy Shot gezielt auf Gegnerköpfe in Schusslinie.
4. Extras ansteuern, wenn ich sie laut Distanzkarte zuerst erreiche und der Weg den eigenen Raum nicht gefährdet
5. Mit Schild aggressiv durch Wände in größere Räume abkürzen

## 7. Modus „Human allowed“

- Hauptmenü: Neues Spiel / Spiel beitreten (Lobby-Liste) / KI Arena / Statistik
- Lobby: Der Host stellt die Parameter ein, alle sehen sie live. Jeder wählt Name und Farbe (Kollisionen werden verhindert). Freie Slots lassen sich mit KIs füllen. Start mit Countdown 3-2-1.
- HUD: Spielerliste, Cooldown, aktive Extras. Namen über Köpfen pro Client umschaltbar (Taste `N`).

## 8. Modus „KI only“

- **Global (Standard):** Die Ansicht spielt die aufgezeichneten Spiele der globalen Turnier-Action als Replay ab, endlos in zufälliger Reihenfolge. Man sieht also genau die Spiele, aus denen die globale Rangliste entsteht. Die Replays sind deterministisch aus Seed + aufgezeichneten Aktionen pro Tick.
- **Lokal live:** Spiele werden im Browser mit Pyodide berechnet. Hier gelten die Einstellungen: Doppel-Slider für die Spielerzahl (2–16, Standard 2–4), Checkbox „nur verschiedene KIs“, Sudden Death an/aus mit Startzeit, Geschwindigkeit inkl. Turbo. Diese Spiele fließen in die lokale Statistik.
- **Kamera:** Ziehen verschiebt, das Mausrad zoomt zum Cursor. Ein Klick auf einen Kopf oder ein Nachbarfeld rastet auf die Schlange ein. Zoom bleibt dabei möglich, Ziehen löst die Einrastung.
- **Sieg-Prozentwert:** Platz *i* (0 = zuerst ausgeschieden) von *n* Schlangen bekommt *i/(n−1)* · 100 %. Bei gleichzeitigem Ausscheiden: Mittelwert der betroffenen Plätze.

## 9. Globale Turniere per GitHub Action

### Prinzip: ein Lauf = viele Spiele
Ein Action-Lauf startet **nicht ein Spiel, sondern eine ganze Serie**. Der Runner spielt Spiel um Spiel, bis sein Zeitbudget aufgebraucht ist, und committet die Ergebnisse am Ende gesammelt.

### Durchsatz pro Lauf
- **Keine Echtzeit:** Headless gibt es keine 85-ms-Pause pro Tick. Ein Tick dauert nur so lange, wie Engine und KIs rechnen. Ein Spiel, das am Bildschirm 3 Minuten dauert, ist so in Sekunden fertig.
- **Parallel auf allen Kernen:** GitHub-Runner für öffentliche Repos haben 4 vCPUs. Der Runner spielt 4 Spiele gleichzeitig (Worker-Pool).
- **Wiederverwendete KI-Prozesse:** Jede KI läuft als dauerhafter Python-Prozess, der viele Spiele nacheinander bedient. Kein Interpreter-Neustart pro Spiel.
- **Kein Leerlauf:** Ein Setup-Schritt pro Lauf (Checkout, Node, Python), danach nur noch Spiele.
- **Gemessen (Meilenstein 4):** mit 4 parallelen Spielen etwa 2–3,5 Spiele pro Sekunde auf einem Entwicklerrechner; ein GitHub-Runner ist vermutlich etwas langsamer. Ein 30-Minuten-Lauf schafft damit grob 2000–6000 Spiele.

### Zeitplan
- `tournament.yml` läuft per `schedule` (Cron) und zusätzlich manuell (`workflow_dispatch`). Eine `concurrency`-Gruppe verhindert überlappende Läufe.
- **Festgelegt: alle 6 Stunden ein Lauf mit 30 Minuten Zeitbudget** (2 Stunden Rechenzeit pro Tag), zusätzlich ein Lauf nach jedem Push, der `ais/` ändert, und manuell per *Run workflow*. Parallelität (4 Spiele) kostet keine zusätzliche Actions-Zeit, da nach Laufzeit des Runners gezählt wird.
- Zeitplan und Zeitbudget stehen als Variablen im Workflow und lassen sich jederzeit anpassen.
- Die Spielerzahl wird zufällig im Standardbereich 2–4 gewählt. Feld, Tick-Regeln und Extras folgen der standardisierten Konfiguration.
- **Matchmaking:** KIs mit wenigen Spielen (z. B. neu hinzugekommene) werden bevorzugt gezogen, damit ihre Werte schnell aussagekräftig werden.
- Ergebnisse werden auf einen eigenen Branch `stats` committet (hält `main` sauber):
  - `games/YYYY-MM.jsonl` mit einem Eintrag pro Spiel
  - `aggregate.json`: vorberechnete Rangliste und Kennzahlen für schnelles Laden
  - `replays/`: die letzten N Replays, komprimiert. Ältere werden rotiert, damit das Repo nicht unbegrenzt wächst.
- Danach wird Pages neu gebaut, und die Seite lädt die Daten.
- **Grenzen von GitHub:**
  - Ein einzelner Job darf maximal 6 Stunden laufen. Das Zeitbudget bleibt deutlich darunter.
  - Bei privaten Repos verbrauchen Läufe Actions-Minuten, bei öffentlichen sind Standard-Runner kostenlos.
  - In Repos ohne Aktivität pausiert GitHub geplante Workflows nach 60 Tagen. Ob die Statistik-Commits des Bots dafür zählen, prüfe ich beim Einrichten; sonst braucht es eine kleine Keepalive-Lösung.
  - Laut den Nutzungsbedingungen müssen Actions zum Softwareprojekt gehören. KI-Turniere zum Testen und Bewerten der Projekt-KIs passen dazu. Entscheidend ist die **gesamte Rechenzeit**, nicht die Zahl der Spiele. Deshalb begrenzte Turnierblöcke statt Dauerbetrieb, und möglichst viele Spiele pro Rechenminute durch die Optimierungen oben.
- Der Replay-Modus der Arena spielt die gesammelten Spiele endlos ab. Für Zuschauer wirkt die Arena dadurch durchgehend aktiv, auch zwischen den Läufen.

## 10. Statistik

- **Pro Spiel geloggt:**
  - Seed, Konfiguration, Teilnehmer und KI-Version (Datei-Hash)
  - Ausscheide-Reihenfolge, Todesursache (Wand, Spur, Kopf-an-Kopf, Heavy Shot, Sudden Death), Sieg-%
  - Überlebte Ticks, Spiellänge
  - Eingesammelte Extras nach Typ, Schüsse, zerstörte Segmente, Kills, Timeouts/Fehler
- **Ranking:** Ø Sieg-% pro KI, sortierbar
- **Detailansicht je KI:**
  - Spiele, Siege, Verteilung der Platzierungen
  - Ø Überlebensdauer absolut und relativ („im Mittel 72 % der Spielzeit überlebt“)
  - Histogramm der Sieg-%-Werte, Todesursachen
  - Extras pro Spiel, Schusseffizienz
  - Direktvergleich gegen jede andere KI, Verlauf über die Zeit
- Umschaltbar zwischen globaler und lokaler Statistik

## 11. Meilensteine

| # | Meilenstein | Ergebnis |
|---|---|---|
| 1 | Projektgerüst, Engine-Kern (Bewegung, Kollisionen), Tests, Pages-Deployment | Lokales Ein-Spieler-Spiel online |
| 2 | Projektile, alle 4 Extras, Sudden Death, Effekte, Retro-Rendering, HUD | Vollständige Spielmechanik |
| 3 | KI-Protokoll, Python-API, Pyodide-Worker, Referenz-KIs, CursorShot | KIs spielen gegen Menschen |
| 4 | Headless-Runner (Node + CPython), Replay-Format, `tournament.yml`, `stats`-Branch | Globale Turniere laufen |
| 5 | KI-Arena (Replay + lokal live), Kamera, Statistik-UI | Zuschauen und Auswerten |
| 6 | P2P-Lobby, Spielsuche, Synchronisation, Laufzeitbeitritt | Online-Multiplayer (umgesetzt: Trystero/Nostr, deterministische Tick-Übertragung mit Prüfsumme und Snapshot) |
| 7 | Feinschliff: Sound, CRT-Filter, Balancing | Release (umgesetzt: Soundeffekte, Optionen, Anleitung, CursorShot mit Endspiel-Raumbewertung) |
