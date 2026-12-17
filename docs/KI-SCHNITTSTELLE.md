# KI-Schnittstelle

Eine Snake-Arena-KI ist eine einzelne Python-Datei. Sie läuft im Browser (über [Pyodide](https://pyodide.org)) und in den automatischen Turnieren (normales Python 3) mit identischem Verhalten.

## Schnellstart

```python
from snake_arena import Action, Bot, STRAIGHT, TURN_LEFT, TURN_RIGHT


class MeineKI(Bot):
    name = "MeineKI"      # Anzeigename im Spiel
    author = "Dein Name"

    def on_tick(self, state):
        me = state.me
        # Erste Richtung nehmen, in die man fahren kann
        for turn in (STRAIGHT, TURN_LEFT, TURN_RIGHT):
            if state.can_enter(*me.next_head(turn)):
                return Action(turn)
        return Action(STRAIGHT, shoot=True)  # eingesperrt: Wand wegschießen
```

**Ausprobieren:** Im Spiel unter *Lokales Spiel → Eigene KI → .py laden* die Datei auswählen und als Gegner einstellen. Hochgeladene KIs bleiben nur in deinem Browser gespeichert.

**Fest aufnehmen:** Die Datei per Pull Request in den Ordner [`ais/`](../ais) legen. Sie erscheint dann für alle in der Auswahl und nimmt an den globalen Turnieren teil.

## Ablauf

| Methode | Wann | Zweck |
|---|---|---|
| `on_start(self, game)` | einmal vor dem ersten Tick | Spielinfos lesen (`GameInfo`), Vorbereitungen |
| `on_tick(self, state)` | jeden Tick, solange die Schlange lebt | **Pflicht.** Gibt den nächsten Zug zurück |
| `on_end(self, result)` | nach Spielende | `result` enthält `rank`, `win_percent`, `survived_ticks` |

`on_tick` darf zurückgeben:

- `Action(turn, shoot, nitro)`, z. B. `Action(TURN_LEFT, shoot=True)` oder `Action(STRAIGHT, nitro=True)`
- `(turn, shoot)` bzw. `(turn, shoot, nitro)` als Tupel
- `-1`, `0` oder `1` (nur Drehung)
- `"left"`, `"right"` oder `"straight"`, optional mit `"+shoot"`, `"+nitro"` oder `"+nitro_off"`, z. B. `"left+shoot"`

Die Drehung ist **relativ zur Fahrtrichtung**: `TURN_LEFT = -1`, `STRAIGHT = 0`, `TURN_RIGHT = 1`.

`nitro`: `True` schaltet Nitro ein (wenn Ladung vorhanden ist), `False` schaltet es aus, `None` (Standard) lässt den Zustand, wie er ist.

Statt einer Klasse reicht auch eine Funktion `def on_tick(state): ...` auf oberster Ebene, plus optional `NAME = "..."`.

### Regeln für faire KIs

- **Zeitbudget:** Ein Zug sollte deutlich unter 20 ms brauchen (im Browser ist Python etwa 4-mal langsamer als lokal). In Turnieren gilt ein hartes Limit; im Browser wartet das Spiel höchstens 1 s. Wer zu spät antwortet, fährt in diesem Tick geradeaus (**Timeout**).
- **Fehler:** Eine Exception in `on_tick` bedeutet „geradeaus, nicht schießen“. Die Fehlermeldung samt Zeilennummer erscheint im Spiel.
- **Statistik:** Timeouts und Fehler werden pro Spiel gezählt und im Vergleich zu den anderen KIs angezeigt. Scheidet eine KI in einem Tick aus, in dem sie wegen Timeout oder Fehler geradeaus fuhr, erscheint das zusätzlich unter „Spielende durch“ als „davon nach Timeout“ bzw. „davon nach Fehler“ – die eigentliche Todesursache (z. B. Wand) bleibt erhalten.
- **Zufall:** `self.random` benutzen (nicht das Modul `random`). Er wird pro Spiel reproduzierbar initialisiert.
- Nur die Python-Standardbibliothek ist verfügbar. Es gibt keinen Netzwerk- und keinen Dateizugriff.

## Koordinaten und Richtungen

- `(x, y)` mit Ursprung oben links, `y` wächst nach unten.
- Richtungen: `UP = 0`, `RIGHT = 1`, `DOWN = 2`, `LEFT = 3` (Achtung: `RIGHT`/`LEFT` sind Himmelsrichtungen, Drehungen heißen `TURN_RIGHT`/`TURN_LEFT`).
- `DX[dir]`, `DY[dir]` geben den Schritt einer Richtung an.
- Hilfsfunktionen: `turn_dir(dir, turn)`, `opposite(dir)`, `step_pos(pos, dir, n=1)` (ohne Rand-Logik), `manhattan(a, b)`, `turn_towards(current, target)`.
- **Durchlässige Ränder** (Spieloption, `state.wrap`): Wer das Feld verlässt, erscheint auf der gegenüberliegenden Seite. Für Schritte deshalb `state.step(pos, dir)` bzw. `snake.next_head(turn)` verwenden – beide berücksichtigen das automatisch, ebenso alle Suchfunktionen.

## `GameState` – der Zustand in jedem Tick

| Attribut / Methode | Bedeutung |
|---|---|
| `tick`, `width`, `height` | Spielzeit in Ticks, Feldgröße |
| `me` | die eigene Schlange (`Snake`) |
| `snakes` | alle Schlangen (Index = ID), auch ausgeschiedene |
| `opponents` | lebende Gegner |
| `projectiles` | fliegende Projektile (`Projectile`) |
| `items` | einsammelbare Items (`Item`) |
| `sudden_death` | `enabled`, `active`, `closed_rings`, `next_ring_tick` |
| `timing` | Zeiten in Ticks (aus `GameInfo`), z. B. `timing["shootCooldown"]` |
| `wrap` | durchlässige Ränder an? |
| `step(pos, dir, n=1)` / `normalize(x, y)` | Schritt bzw. Koordinate unter Berücksichtigung durchlässiger Ränder |
| `cell(x, y)` | `EMPTY`, `WALL` oder `TRAIL`; außerhalb des Felds (ohne durchlässige Ränder) `WALL` |
| `owner(x, y)` | ID der Schlange, der das Segment gehört, sonst `None` |
| `is_free(x, y)` | Feld leer und im Spielfeld |
| `is_wall(x, y)` | Arena-Wand bzw. Rand – auch mit Schild tödlich |
| `can_enter(x, y, snake=None)` | Kann man dorthin fahren? Berücksichtigt den Schild |
| `snake_at(x, y)` / `heads()` | Kopf auf einem Feld / alle Köpfe `{pos: Snake}` |
| `segments_of(id)` | alle Segmente einer Schlange als `(x, y)` |
| `neighbors(x, y)` | Nachbarfelder (bei durchlässigen Rändern auch über den Rand) |
| `ring_of(x, y)` | Abstand zum Rand; Sudden Death schließt Ring 0, 1, 2, … |
| `closing_soon(x, y, within_ticks=3)` | Schließt Sudden Death das Feld gleich? |
| `danger_cells(nitro=True)` | Felder, die Gegnerköpfe im nächsten Tick erreichen können – standardmäßig inklusive der Zweitfelder per Nitro |
| `projectile_path(p, ticks=1)` | Felder, die ein Projektil in den nächsten Ticks überfliegt |
| `blast_zone(p, ticks=1)` | Felder, auf denen ein Heavy-Projektil in den nächsten Ticks Köpfe tötet (Bahn plus Nachbarfelder); für normale Projektile leer |
| `flood_fill(start, limit=None, passable=None)` | Größe des erreichbaren Raums |
| `distance_map(starts, passable=None, max_dist=None)` | Breitensuche → `DistanceMap` (`dm[(x, y)]`, `-1` = unerreichbar) |
| `territory(origins=None, max_dist=None)` | Voronoi: `{snake_id: Felder, die diese Schlange zuerst erreicht}` |
| `regions()` | Zusammenhängende Bereiche freier Felder → `Regions` (siehe unten), einmal pro Tick berechnet |
| `cells` | Rohdaten: Liste der Zellcodes, Index `y * width + x` |

**Zellcodes** (`cell_code(x, y)` bzw. `cells`): `0` = leer, `1` = Arena-Wand, `2 + id` = Segment von Schlange `id`.

`passable` ist eine Funktion `(x, y) -> bool`, mit der du selbst festlegst, welche Felder durchsucht werden (z. B. Spuren mitzählen, wenn du einen Schild hast).

### `Regions` – abgeschlossene Bereiche

`state.regions()` nummeriert alle freien Felder nach zusammenhängenden Bereichen. Das beantwortet schnell Fragen wie „Bin ich von allen Gegnern abgeschnitten?“ oder „Wie viel Platz liegt hinter dieser Wand?“.

| Attribut / Methode | Bedeutung |
|---|---|
| `id_at(x, y)` | Nummer des Bereichs (`-1` = Feld belegt) |
| `size_at(x, y)` | Größe des Bereichs, zu dem das Feld gehört |
| `around(x, y)` | Nummern der Bereiche, die an ein Feld angrenzen – für Köpfe: wohin kann die Schlange fahren? |
| `sizes`, `label`, `len(regions)` | Rohdaten: Größe pro Bereich, Nummer pro Feld (Index `y * width + x`), Anzahl Bereiche |

```python
reg = state.regions()
mine = reg.around(*state.me.head)
alone = all(not (mine & reg.around(*o.head)) for o in state.opponents)
```

## `Snake`

| Attribut | Bedeutung |
|---|---|
| `id`, `name`, `ai`, `is_me` | Kennung, Anzeigename, KI-Datei, eigene Schlange? |
| `alive`, `death_cause` | lebt noch? / Todesursache |
| `x`, `y`, `head`, `dir` | Kopfposition und Fahrtrichtung |
| `next_head(turn=STRAIGHT)` | Kopfposition nach einer Drehung |
| `length` | Anzahl gelegter Segmente |
| `shoot_cooldown`, `can_shoot` | Ticks bis zum nächsten Schuss / jetzt schießbereit? |
| `nitro`, `nitro_max` | Nitro-Ladung in Ticks Fahrzeit (mit Nachkommastellen) / voller Speicher |
| `nitro_active`, `can_nitro`, `speed` | Nitro gerade an? / einschaltbar (≥ 1 Tick Ladung)? / Felder pro Tick (1 oder 2) |
| `reach(turn, nitro=None)` | Felder, die der Kopf im nächsten Tick betritt (mit Nitro zwei) |
| `burst_left` | noch ausstehende Schüsse einer Triple-Salve |
| `effects` | `triple`, `shield`, `heavy`, `rapid` (Budget in Ticks, siehe Items unten), plus `has_shield` usw. |
| `item_uses(kind)` | verbleibende Einsätze von `"triple"`, `"heavy"` oder `"rapid"` |
| `segments` | alle eigenen Segmente |
| `stats` | `shots`, `kills`, `heavy_kills`, `segments_destroyed`, `items` – ein Kill zählt, wenn ein Gegner in deine höchstens 10 Ticks alte Spur fährt, frontal an dir scheitert oder von deinem Heavy Shot getroffen wird (und du den Tick überlebst) |

## `Projectile` und `Item`

- `Projectile(id, owner, x, y, dir, heavy)`: fliegt 2 Felder pro Tick, noch **vor** der Bewegung der Schlangen.
- `Item(id, type, x, y, ttl)`: `type` ist `"triple"`, `"shield"`, `"heavy"` oder `"rapid"` (Rapid Fire: Nachladezeit auf ein Drittel); `ttl` = Ticks bis zum Verschwinden.

## `GameInfo` (für `on_start`)

`width`, `height`, `seed`, `my_id`, `players` (Liste mit `id`, `name`, `ai`), `config` (alle Spielparameter, z. B. `tickMs`, `wrap`, `items`, `suddenDeath`), `timing` (in Ticks: `shootCooldown`, `rapidCooldown`, `triple`, `shield`, `heavy`, `rapid` (Budget je Item), `tripleCost`, `heavyCost`, `rapidCost` (Kosten je Einsatz), `itemLifetime`, `suddenDeathStart`, …) und `rules` (`projectileSpeed`, `tripleBurst`).

## Spielregeln, die für KIs wichtig sind

Reihenfolge innerhalb eines Ticks:

1. Alle Drehungen werden angewendet, Nitro wird ein- bzw. ausgeschaltet.
2. Schüsse starten am aktuellen Kopf in die **neue** Fahrtrichtung.
3. Projektile fliegen 2 Felder. Ein Schuss auf ein Segment direkt vor dem Kopf zerstört es also, bevor man hineinfährt. Heavy-Projektile zünden dabei, sobald sie neben einem ungeschützten Gegnerkopf sind (siehe unten).
4. Alle Schlangen bewegen sich gleichzeitig.
   - Wand oder Spur → Game Over (bei durchlässigen Rändern ist der Rand keine Wand).
   - Fährt ein Kopf in ein Feld, das ein Heavy-Projektil in diesem Tick durchflogen hat (gekreuzte Bahnen, z. B. per Nitro), zählt das als Treffer.
   - Wollen zwei Köpfe auf dasselbe Feld oder tauschen sie die Plätze → beide Game Over. Mit Schild fährt man hindurch.
5. Schlangen mit Nitro machen einen zweiten Schritt in dieselbe Richtung (wieder mit allen Kollisionsregeln; die anderen stehen dabei still).
6. Items werden eingesammelt (auch auf dem Zwischenfeld), Effekte laufen ab, Nitro wird verbraucht bzw. lädt nach.
7. Sudden Death schließt ggf. den nächsten Ring.

Weitere Regeln:

- **Normales Projektil:** zerstört ein Segment. An der Arena-Wand prallt es wirkungslos ab. Bei durchlässigen Rändern fliegt es über den Rand, höchstens eine Feldbreite weit. Ein Kopftreffer schadet nicht, die Kopfzelle wird aber beim Weiterfahren nicht zur Wand.
- **Heavy Shot:** explodiert beim Einschlag in ein Segment, bei einem Kopftreffer und – als Annäherungszünder – sobald es neben einem ungeschützten Gegnerkopf ist. Die Explosion zerstört das getroffene Segment und die Segmente auf den 8 Nachbarfeldern und ist für alle Gegnerköpfe im 3×3-Bereich tödlich. Gekreuzte Bahnen zählen als Treffer (siehe oben). Schutz bietet nur ein Schild; der Schütze selbst bleibt verschont. `state.blast_zone(p, ticks)` liefert die gefährdeten Felder.
- **Triple Shot:** jeder Schuss wird eine Salve aus 3 Projektilen in aufeinanderfolgenden Ticks.
- **Schild:** Man fährt durch Segmente und zerstört sie dabei. Die Arena-Wand bleibt tödlich.
- **Nitro:** Jede Schlange startet mit vollem Speicher (`timing["nitroMax"]` Ticks; Standard 2,5 s, im Spiel einstellbar über `config["nitro"]`; ist Nitro abgeschaltet, ist `nitroMax` 0). Mit Nitro fährt sie 2 Felder pro Tick und verbraucht 1 Tick Ladung pro Tick. Ohne Nitro lädt der Speicher kontinuierlich nach, von leer auf voll in `timing["nitroRecharge"]` Ticks (12 s). Ist er leer, schaltet sich Nitro ab. Gegner-Nitro siehst du über `snake.nitro` und `snake.nitro_active`.
- **Items verbrauchen sich:** Der Schild wirkt eine feste Zeit (`timing["shield"]` Ticks). Triple, Heavy und Rapid verbrauchen sich dagegen vor allem beim Einsatz: Ihr Budget (`effects.triple` usw., anfangs `timing["triple"]` usw. ≈ 45 s) sinkt um 1 pro Tick und zusätzlich um `timing["tripleCost"]` pro Salve, `timing["heavyCost"]` pro Heavy-Projektil (eine Triple-Salve mit Heavy kostet also dreimal) bzw. `timing["rapidCost"]` pro Schuss mit Rapid Fire. Ein Item reicht so für 8 Salven, 5 Heavy-Projektile bzw. 25 Rapid-Schüsse (abzüglich der dabei vergehenden Zeit) – oder läuft ungenutzt nach ≈ 45 s ab. `snake.item_uses(kind)` liefert die verbleibenden Einsätze.
- **Items stapeln sich:** Ein weiteres Item derselben Art erhöht das Budget (Schild: verlängert die Restzeit). Verschiedene Items wirken gleichzeitig.

## Lokal testen

```bash
npm install
npm run bench -- 20 meine_ki,claudopus,wanderer   # 20 Headless-Spiele, Ergebnis + Rechenzeit
python3 -m unittest discover -s python/tests     # Tests der Python-API
```

Dafür muss die Datei in `ais/` liegen (z. B. `ais/meine_ki.py`). Als Vorlage eignet sich [`ais/claudopus.py`](../ais/claudopus.py).
