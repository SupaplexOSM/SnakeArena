"""
Snake Arena – Python-Schnittstelle für KIs.

Eine KI ist eine Python-Datei mit einer Klasse, die von ``Bot`` erbt::

    from snake_arena import Bot, Action, LEFT, RIGHT, STRAIGHT

    class MeineKI(Bot):
        name = "MeineKI"
        author = "Ich"

        def on_start(self, game):
            ...                      # einmalig vor dem Spiel

        def on_tick(self, state):
            return Action(turn=STRAIGHT, shoot=False)

``on_tick`` wird jeden Tick aufgerufen und bekommt ein ``GameState``. Die Rückgabe bestimmt
den nächsten Zug. Erlaubt sind ``Action``, ``(turn, shoot)``, ``"left"``/``"right"``/``"straight"``
oder einfach ``-1``/``0``/``1``.

Koordinaten: ``(x, y)``, Ursprung oben links, ``y`` wächst nach unten.
Bei durchlässigen Rändern (``state.wrap``) liegt hinter dem rechten Rand wieder Spalte 0 usw.
Richtungen: ``UP = 0``, ``RIGHT = 1``, ``DOWN = 2``, ``LEFT = 3``.
Drehungen (relativ zur Fahrtrichtung): ``TURN_LEFT = -1``, ``STRAIGHT = 0``, ``TURN_RIGHT = 1``.
"""

from __future__ import annotations

import random
import re
import time
from dataclasses import dataclass
from typing import Callable, Iterable, Optional, Union

__all__ = [
    "UP", "RIGHT", "DOWN", "LEFT", "DIRECTIONS", "DIR_NAMES", "DX", "DY",
    "TURN_LEFT", "STRAIGHT", "TURN_RIGHT", "LEFT_TURN", "RIGHT_TURN",
    "EMPTY", "WALL", "TRAIL",
    "Action", "Bot", "GameInfo", "GameState", "Snake", "Effects",
    "Projectile", "Item", "SuddenDeath", "DistanceMap", "Regions",
    "turn_dir", "opposite", "step_pos", "manhattan", "turn_towards", "normalize_action",
]

# ---------------------------------------------------------------------------
# Richtungen und Drehungen
# ---------------------------------------------------------------------------

UP, RIGHT, DOWN, LEFT = 0, 1, 2, 3
DIRECTIONS = (UP, RIGHT, DOWN, LEFT)
DIR_NAMES = ("up", "right", "down", "left")
DX = (0, 1, 0, -1)
DY = (-1, 0, 1, 0)

TURN_LEFT, STRAIGHT, TURN_RIGHT = -1, 0, 1
# Aliase, falls man LEFT/RIGHT nicht mit Himmelsrichtungen verwechseln möchte.
LEFT_TURN, RIGHT_TURN = TURN_LEFT, TURN_RIGHT

# Zellarten
EMPTY = "empty"
WALL = "wall"  # Arena-Wand (Sudden Death); ohne durchlässige Ränder auch alles außerhalb des Felds
TRAIL = "trail"  # Schlangensegment

Pos = tuple  # (x, y)


def turn_dir(direction: int, turn: int) -> int:
    """Neue Richtung nach einer relativen Drehung."""
    return (direction + turn) % 4


def opposite(direction: int) -> int:
    return (direction + 2) % 4


def step_pos(pos: Pos, direction: int, n: int = 1) -> Pos:
    """
    Position ``n`` Felder weiter in ``direction`` – ohne Rücksicht auf den Rand.
    Bei durchlässigen Rändern ``state.step(pos, direction)`` verwenden.
    """
    return (pos[0] + DX[direction] * n, pos[1] + DY[direction] * n)


def manhattan(a: Pos, b: Pos) -> int:
    return abs(a[0] - b[0]) + abs(a[1] - b[1])


def turn_towards(current: int, target: int) -> Optional[int]:
    """Drehung von ``current`` nach ``target`` oder ``None`` bei 180°."""
    if target == current:
        return STRAIGHT
    if target == (current + 1) % 4:
        return TURN_RIGHT
    if target == (current + 3) % 4:
        return TURN_LEFT
    return None


# ---------------------------------------------------------------------------
# Aktionen
# ---------------------------------------------------------------------------


@dataclass
class Action:
    """
    Zug für den nächsten Tick: Drehung (-1, 0, 1), ob geschossen wird und Nitro
    (``True`` = einschalten, ``False`` = ausschalten, ``None`` = Zustand beibehalten).
    """

    turn: int = STRAIGHT
    shoot: bool = False
    nitro: Optional[bool] = None


_TURN_WORDS = {
    "left": TURN_LEFT, "l": TURN_LEFT, "links": TURN_LEFT,
    "right": TURN_RIGHT, "r": TURN_RIGHT, "rechts": TURN_RIGHT,
    "straight": STRAIGHT, "s": STRAIGHT, "forward": STRAIGHT, "geradeaus": STRAIGHT, "": STRAIGHT,
}


def normalize_action(value) -> Action:
    """Wandelt die Rückgabe von ``on_tick`` in eine ``Action`` um."""
    nitro = None
    if value is None:
        return Action()
    if isinstance(value, Action):
        turn, shoot, nitro = value.turn, value.shoot, value.nitro
    elif isinstance(value, bool):
        turn, shoot = STRAIGHT, value
    elif isinstance(value, int):
        turn, shoot = value, False
    elif isinstance(value, str):
        word = value.strip().lower()
        parts = [p for p in word.split("+")]
        shoot = "shoot" in parts
        if "nitro" in parts:
            nitro = True
        elif "nitro_off" in parts:
            nitro = False
        rest = [p for p in parts if p not in ("shoot", "nitro", "nitro_off")]
        word = rest[0] if rest else ""
        if word not in _TURN_WORDS:
            raise ValueError(f"Unbekannte Aktion: {value!r}")
        turn = _TURN_WORDS[word]
    elif isinstance(value, dict):
        turn = value.get("turn", STRAIGHT)
        if isinstance(turn, str):
            turn = _TURN_WORDS[turn.lower()]
        shoot = bool(value.get("shoot", False))
        nitro = value.get("nitro")
    elif isinstance(value, (tuple, list)) and len(value) in (2, 3):
        turn = value[0]
        if isinstance(turn, str):
            turn = _TURN_WORDS[turn.lower()]
        shoot = bool(value[1])
        nitro = value[2] if len(value) == 3 else None
    else:
        raise ValueError(f"Unbekannte Aktion: {value!r}")
    turn = int(turn)
    if turn not in (TURN_LEFT, STRAIGHT, TURN_RIGHT):
        raise ValueError(f"Drehung muss -1, 0 oder 1 sein, nicht {turn}")
    if nitro is not None:
        nitro = bool(nitro)
    return Action(turn=turn, shoot=bool(shoot), nitro=nitro)


# ---------------------------------------------------------------------------
# Spielobjekte
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Effects:
    """
    Aktive Items: verbleibendes Budget in Ticks (0 = inaktiv). Es sinkt um 1 pro Tick; Triple,
    Heavy und Rapid sinken zusätzlich bei jedem Einsatz um ``timing["tripleCost"]`` usw. –
    ``Snake.item_uses()`` rechnet das in verbleibende Einsätze um.
    """

    triple: int = 0
    shield: int = 0
    heavy: int = 0
    #: Rapid Fire: Nachladezeit auf ein Drittel (``timing["rapidCooldown"]``).
    rapid: int = 0

    @property
    def has_triple(self) -> bool:
        return self.triple > 0

    @property
    def has_shield(self) -> bool:
        return self.shield > 0

    @property
    def has_heavy(self) -> bool:
        return self.heavy > 0

    @property
    def has_rapid(self) -> bool:
        return self.rapid > 0


@dataclass(frozen=True)
class Projectile:
    id: int
    owner: int
    x: int
    y: int
    dir: int
    heavy: bool

    @property
    def pos(self) -> Pos:
        return (self.x, self.y)


@dataclass(frozen=True)
class Item:
    id: int
    type: str  # "triple" | "shield" | "heavy" | "rapid"
    x: int
    y: int
    ttl: int  # Ticks bis zum Verschwinden

    @property
    def pos(self) -> Pos:
        return (self.x, self.y)


#: Veralteter Name von ``Item`` (Items hießen früher „Extras“).
Extra = Item


@dataclass(frozen=True)
class SuddenDeath:
    enabled: bool
    active: bool
    closed_rings: int  # bereits geschlossene Ringe (0 = noch keiner)
    next_ring_tick: int  # Tick, an dem der nächste Ring schließt (-1 = aus)


class Snake:
    """Eine Schlange. ``segments`` enthält alle Felder, die ihr gehören (inkl. Kopf)."""

    __slots__ = (
        "id", "name", "ai", "alive", "x", "y", "dir", "length", "shoot_cooldown",
        "burst_left", "effects", "nitro", "nitro_active", "stats", "death_cause", "is_me", "_state",
    )

    def __init__(self, raw: dict, state: "GameState", me_id: int):
        self.id: int = raw["id"]
        self.name: str = raw["name"]
        self.ai: Optional[str] = raw.get("ai")
        self.alive: bool = raw["alive"]
        self.x: int = raw["x"]
        self.y: int = raw["y"]
        self.dir: int = raw["dir"]
        self.length: int = raw["length"]
        self.shoot_cooldown: int = raw["shoot_cooldown"]
        self.burst_left: int = raw.get("burst_left", 0)
        fx = raw["effects"]
        self.effects = Effects(fx.get("triple", 0), fx.get("shield", 0), fx.get("heavy", 0), fx.get("rapid", 0))
        #: Nitro-Ladung in Ticks Fahrzeit (0 … ``nitro_max``, mit Nachkommastellen).
        self.nitro: float = raw.get("nitro", 0.0)
        self.nitro_active: bool = raw.get("nitro_active", False)
        self.stats: dict = raw.get("stats", {})
        self.death_cause: Optional[str] = raw.get("death_cause")
        self.is_me: bool = self.id == me_id
        self._state = state

    @property
    def head(self) -> Pos:
        return (self.x, self.y)

    @property
    def can_shoot(self) -> bool:
        return self.alive and self.shoot_cooldown == 0 and self.burst_left == 0

    @property
    def nitro_max(self) -> float:
        """Voller Nitro-Speicher in Ticks."""
        return float(self._state.timing.get("nitroMax", 0)) if self._state.timing else 0.0

    def item_uses(self, kind: str) -> int:
        """Verbleibende Einsätze eines Schuss-Items: Salven (``"triple"``), Heavy-Projektile
        (``"heavy"``) bzw. Schüsse mit kurzer Nachladezeit (``"rapid"``)."""
        left = getattr(self.effects, kind)
        cost = int(self._state.timing.get(kind + "Cost", 1)) if self._state.timing else 1
        return -(-left // max(1, cost))

    @property
    def can_nitro(self) -> bool:
        """Kann Nitro jetzt eingeschaltet werden (mindestens ein Tick Ladung)?"""
        return self.alive and (self.nitro_active or self.nitro >= 1)

    @property
    def speed(self) -> int:
        """Felder pro Tick im Moment (2 mit aktivem Nitro)."""
        return 2 if self.nitro_active else 1

    def reach(self, turn: int = STRAIGHT, nitro: Optional[bool] = None) -> list:
        """
        Felder, die der Kopf im nächsten Tick nacheinander betritt – mit Nitro zwei.
        ``nitro=None`` nimmt den aktuellen Zustand an.
        """
        boosting = self.nitro_active if nitro is None else (nitro and self.can_nitro)
        d = turn_dir(self.dir, turn)
        first = self._state.step(self.head, d)
        return [first, self._state.step(first, d)] if boosting else [first]

    def next_head(self, turn: int = STRAIGHT) -> Pos:
        """Kopfposition nach der Drehung ``turn`` (berücksichtigt durchlässige Ränder)."""
        return self._state.step(self.head, turn_dir(self.dir, turn))

    @property
    def segments(self) -> list:
        """Positionen ``(x, y)`` aller Segmente dieser Schlange."""
        return self._state.segments_of(self.id)

    def __repr__(self) -> str:
        return f"Snake(id={self.id}, name={self.name!r}, head={self.head}, dir={DIR_NAMES[self.dir]}, alive={self.alive})"


class GameInfo:
    """Einmalige Spielinformationen für ``Bot.on_start``."""

    def __init__(self, raw: dict, me_id: int):
        self.raw = raw
        self.my_id: int = me_id
        self.width: int = raw["width"]
        self.height: int = raw["height"]
        self.seed: int = raw["seed"]
        self.players: list = raw["players"]  # [{id, name, ai}]
        self.config: dict = raw["config"]
        self.timing: dict = raw["timing"]  # alle Zeiten in Ticks
        self.rules: dict = raw["rules"]
        #: Zeitbudget pro Zug in ms (Wanduhrzeit) zu Spielbeginn; ``None`` = nicht festgelegt.
        #: Kann im Spiel steigen, wenn KIs ausscheiden – maßgeblich ist ``state.time_budget_ms``.
        budget = raw.get("time_budget_ms")
        self.time_budget_ms: Optional[float] = float(budget) if budget else None

    @property
    def tick_ms(self) -> int:
        return self.config["tickMs"]

    @property
    def wrap(self) -> bool:
        """Durchlässige Ränder?"""
        return bool(self.config.get("wrap", False))


class DistanceMap:
    """Ergebnis einer Breitensuche: ``get(x, y)`` liefert die Entfernung oder -1 (unerreichbar)."""

    __slots__ = ("width", "height", "dist", "visited")

    def __init__(self, width: int, height: int, dist: list, visited: Optional[list] = None):
        self.width = width
        self.height = height
        self.dist = dist
        #: Indizes (y * width + x) aller erreichten Felder in Reihenfolge der Entfernung.
        self.visited = visited if visited is not None else [i for i, d in enumerate(dist) if d >= 0]

    def get(self, x: int, y: int) -> int:
        if 0 <= x < self.width and 0 <= y < self.height:
            return self.dist[y * self.width + x]
        return -1

    def __getitem__(self, pos: Pos) -> int:
        return self.get(pos[0], pos[1])

    def reachable(self) -> int:
        return len(self.visited)


class Regions:
    """
    Zusammenhängende Bereiche freier Felder (Ergebnis von ``GameState.regions()``).

    Jedes freie Feld gehört zu genau einem Bereich mit einer Nummer ``0 … len(regions) - 1``;
    belegte Felder haben die Nummer ``-1``.
    """

    __slots__ = ("width", "height", "wrap", "label", "sizes")

    def __init__(self, width: int, height: int, wrap: bool, label: list, sizes: list):
        self.width = width
        self.height = height
        self.wrap = wrap
        #: Bereichsnummer pro Feld (Index ``y * width + x``), -1 = belegt.
        self.label = label
        #: Anzahl Felder pro Bereich.
        self.sizes = sizes

    def __len__(self) -> int:
        return len(self.sizes)

    def id_at(self, x: int, y: int) -> int:
        """Nummer des Bereichs, zu dem (x, y) gehört, oder -1 (belegt bzw. außerhalb)."""
        if self.wrap:
            x %= self.width
            y %= self.height
        elif not (0 <= x < self.width and 0 <= y < self.height):
            return -1
        return self.label[y * self.width + x]

    def size_at(self, x: int, y: int) -> int:
        """Größe des Bereichs, zu dem (x, y) gehört (0 für belegte Felder)."""
        r = self.id_at(x, y)
        return self.sizes[r] if r >= 0 else 0

    def around(self, x: int, y: int) -> set:
        """
        Nummern aller Bereiche, die an (x, y) angrenzen – praktisch für Köpfe: Welche Bereiche
        kann eine Schlange im nächsten Zug betreten? Zwei Köpfe teilen sich einen Bereich, wenn
        sich die Mengen überschneiden.
        """
        result = set()
        for d in DIRECTIONS:
            r = self.id_at(x + DX[d], y + DY[d])
            if r >= 0:
                result.add(r)
        return result


Passable = Callable[[int, int], bool]

_FREE_RUN = re.compile(b"\\x00+")

# Nachbartabellen pro (Breite, Höhe, durchlässig): vier Listen links/rechts/oben/unten mit dem
# Index des Nachbarfelds oder -1, wenn es keinen gibt (Rand ohne Durchlass).
_NEIGHBOR_CACHE: dict = {}


def _neighbor_table(w: int, h: int, wrap: bool) -> tuple:
    key = (w, h, wrap)
    table = _NEIGHBOR_CACHE.get(key)
    if table is None:
        n = w * h
        left = [-1] * n
        right = [-1] * n
        up = [-1] * n
        down = [-1] * n
        for i in range(n):
            x = i % w
            left[i] = i - 1 if x > 0 else (i + w - 1 if wrap else -1)
            right[i] = i + 1 if x < w - 1 else (i - w + 1 if wrap else -1)
            up[i] = i - w if i >= w else (i + n - w if wrap else -1)
            down[i] = i + w if i + w < n else (i + w - n if wrap else -1)
        table = (left, right, up, down)
        _NEIGHBOR_CACHE[key] = table
    return table


class GameState:
    """
    Zustand des Spiels aus Sicht einer Schlange (``me``).

    Zellcodes im Raster (``cell_code``, ``cells``): 0 = leer, 1 = Arena-Wand,
    ``2 + id`` = Segment von Schlange ``id``.
    """

    def __init__(self, raw: dict, me_id: int, info: Optional[GameInfo] = None):
        self.raw = raw
        self.info = info
        self.tick: int = raw["tick"]
        self.width: int = raw["width"]
        self.height: int = raw["height"]
        #: Durchlässige Ränder: wer das Feld verlässt, erscheint auf der anderen Seite.
        self.wrap: bool = bool(raw.get("wrap", False))
        self.cells: list = raw["cells"]
        self.my_id = me_id
        self.snakes: list = [Snake(s, self, me_id) for s in raw["snakes"]]
        self.projectiles: list = [Projectile(**p) for p in raw["projectiles"]]
        self.items: list = [Item(**e) for e in raw["items"]]
        self.sudden_death = SuddenDeath(**raw["sudden_death"])
        self._heads: Optional[dict] = None
        self._segments: Optional[dict] = None
        self._regions: Optional[Regions] = None
        self._nb = _neighbor_table(self.width, self.height, self.wrap)
        #: Zeitbudget für diesen Zug in ms (Wanduhrzeit ab Zugbeginn); ``None`` = unbegrenzt.
        self.time_budget_ms: Optional[float] = None
        #: Spätester Antwortzeitpunkt als Wert von ``time.perf_counter()``; ``None`` = unbegrenzt.
        self.deadline: Optional[float] = None

    def time_left_ms(self) -> float:
        """Verbleibende Zeit dieses Zugs in ms (``inf`` ohne Budget, kann negativ werden)."""
        if self.deadline is None:
            return float("inf")
        return (self.deadline - time.perf_counter()) * 1000.0

    @property
    def extras(self) -> list:
        """Veralteter Name von ``items`` (Items hießen früher „Extras“)."""
        return self.items

    # --- Schlangen ---------------------------------------------------------

    @property
    def me(self) -> Snake:
        return self.snakes[self.my_id]

    @property
    def opponents(self) -> list:
        """Alle anderen Schlangen, die noch leben."""
        return [s for s in self.snakes if s.alive and s.id != self.my_id]

    @property
    def alive_snakes(self) -> list:
        return [s for s in self.snakes if s.alive]

    @property
    def timing(self) -> dict:
        return self.info.timing if self.info else {}

    def heads(self) -> dict:
        """Position -> Schlange, für alle lebenden Köpfe."""
        if self._heads is None:
            self._heads = {s.head: s for s in self.snakes if s.alive}
        return self._heads

    def snake_at(self, x: int, y: int) -> Optional[Snake]:
        """Lebende Schlange, deren Kopf auf (x, y) ist."""
        return self.heads().get(self.normalize(x, y))

    def segments_of(self, snake_id: int) -> list:
        if self._segments is None:
            segs: dict = {}
            w = self.width
            for i, code in enumerate(self.cells):
                if code >= 2:
                    segs.setdefault(code - 2, []).append((i % w, i // w))
            self._segments = segs
        return self._segments.get(snake_id, [])

    # --- Raster ------------------------------------------------------------

    def in_bounds(self, x: int, y: int) -> bool:
        return 0 <= x < self.width and 0 <= y < self.height

    def normalize(self, x: int, y: int) -> Pos:
        """Bei durchlässigen Rändern die Koordinate ins Feld zurückholen, sonst unverändert."""
        if self.wrap:
            return (x % self.width, y % self.height)
        return (x, y)

    def step(self, pos: Pos, direction: int, n: int = 1) -> Pos:
        """
        Position ``n`` Felder weiter in ``direction``. Bei durchlässigen Rändern geht es auf der
        anderen Seite weiter; sonst kann das Ergebnis außerhalb des Felds liegen (= Wand).
        """
        return self.normalize(pos[0] + DX[direction] * n, pos[1] + DY[direction] * n)

    def cell_code(self, x: int, y: int) -> int:
        """Rohwert der Zelle; außerhalb des Felds (ohne durchlässige Ränder) 1 = Wand."""
        if self.wrap:
            x %= self.width
            y %= self.height
        elif not (0 <= x < self.width and 0 <= y < self.height):
            return 1
        return self.cells[y * self.width + x]

    def cell(self, x: int, y: int) -> str:
        """``EMPTY``, ``WALL`` oder ``TRAIL``."""
        code = self.cell_code(x, y)
        if code == 0:
            return EMPTY
        return WALL if code == 1 else TRAIL

    def owner(self, x: int, y: int) -> Optional[int]:
        """ID der Schlange, der das Segment gehört, sonst ``None``."""
        code = self.cell_code(x, y)
        return code - 2 if code >= 2 else None

    def is_free(self, x: int, y: int) -> bool:
        return self.cell_code(x, y) == 0

    def is_wall(self, x: int, y: int) -> bool:
        """Arena-Wand oder (ohne durchlässige Ränder) außerhalb des Felds – auch mit Schild tödlich."""
        return self.cell_code(x, y) == 1

    def can_enter(self, x: int, y: int, snake: Optional[Snake] = None) -> bool:
        """
        Kann ``snake`` (Standard: ``me``) im nächsten Tick auf (x, y) fahren, ohne an einer
        Wand zu sterben? Mit Schild sind Segmente passierbar. Kopf-an-Kopf-Risiken werden hier
        nicht berücksichtigt (siehe ``danger_cells``).
        """
        snake = snake or self.me
        code = self.cell_code(x, y)
        if code == 0:
            return True
        if code == 1:
            return False
        return snake.effects.shield > 1

    def neighbors(self, x: int, y: int) -> list:
        """Die (bis zu) vier Nachbarfelder im Spielfeld."""
        result = []
        for d in DIRECTIONS:
            nx, ny = self.step((x, y), d)
            if self.in_bounds(nx, ny):
                result.append((nx, ny))
        return result

    def ring_of(self, x: int, y: int) -> int:
        """Abstand zum Rand – Sudden Death schließt Ring 0, dann 1, …"""
        return min(x, y, self.width - 1 - x, self.height - 1 - y)

    def closing_soon(self, x: int, y: int, within_ticks: int = 3) -> bool:
        """Wird (x, y) innerhalb der nächsten Ticks von Sudden Death geschlossen?"""
        sd = self.sudden_death
        if not sd.enabled or sd.next_ring_tick < 0:
            return False
        x, y = self.normalize(x, y)
        return self.ring_of(x, y) <= sd.closed_rings and sd.next_ring_tick - self.tick <= within_ticks

    # --- Suchen ------------------------------------------------------------

    def _passable_fn(self, passable: Optional[Passable]):
        if passable is None:
            return None
        w = self.width
        return lambda i: passable(i % w, i // w)

    def flood_fill(self, start: Pos, limit: Optional[int] = None, passable: Optional[Passable] = None) -> int:
        """
        Anzahl erreichbarer Felder ab ``start`` (``start`` selbst zählt mit, auch wenn es belegt
        ist). ``limit`` bricht früh ab (schneller), ``passable(x, y)`` ersetzt „Feld ist leer“.
        """
        x0, y0 = self.normalize(*start)
        if not self.in_bounds(x0, y0):
            return 0
        w, h = self.width, self.height
        n = w * h
        cells = self.cells
        custom = self._passable_fn(passable)
        left, right, up, down = self._nb
        seen = bytearray(n)
        s = y0 * w + x0
        seen[s] = 1
        stack = [s]
        pop, push = stack.pop, stack.append
        count = 0
        cap = limit if limit is not None else n + 1
        while stack:
            i = pop()
            count += 1
            if count >= cap:
                return count
            for j in (left[i], right[i], up[i], down[i]):
                if j >= 0 and not seen[j] and (cells[j] == 0 if custom is None else custom(j)):
                    seen[j] = 1
                    push(j)
        return count

    def distance_map(
        self,
        starts: Union[Pos, Iterable[Pos]],
        passable: Optional[Passable] = None,
        max_dist: Optional[int] = None,
    ) -> DistanceMap:
        """Breitensuche ab einer oder mehreren Startpositionen (Startfelder haben Entfernung 0)."""
        if isinstance(starts, tuple) and len(starts) == 2 and isinstance(starts[0], int):
            starts = [starts]
        w, h = self.width, self.height
        n = w * h
        cells = self.cells
        custom = self._passable_fn(passable)
        left, right, up, down = self._nb
        dist = [-1] * n
        queue = []
        for x, y in starts:
            x, y = self.normalize(x, y)
            if self.in_bounds(x, y):
                i = y * w + x
                if dist[i] < 0:
                    dist[i] = 0
                    queue.append(i)
        limit = max_dist if max_dist is not None else n
        # Die Liste wächst während der Iteration – in Python erlaubt und schneller als deque.
        for i in queue:
            d = dist[i] + 1
            if d > limit:
                break
            for j in (left[i], right[i], up[i], down[i]):
                if j >= 0 and dist[j] < 0 and (cells[j] == 0 if custom is None else custom(j)):
                    dist[j] = d
                    queue.append(j)
        return DistanceMap(w, h, dist, queue)

    def regions(self) -> Regions:
        """
        Teilt alle freien Felder in zusammenhängende Bereiche auf (einmal pro Tick berechnet).
        Damit lässt sich schnell prüfen, ob man von Gegnern abgeschnitten ist
        (``regions.around(*me.head) & regions.around(*opp.head)``) und wie groß ein Bereich ist.
        """
        if self._regions is None:
            self._regions = self._compute_regions()
        return self._regions

    def _compute_regions(self) -> Regions:
        # Zeilenweise: freie Läufe per Regex finden (schnell), überlappende Läufe benachbarter
        # Zeilen per Union-Find verbinden. Nummern in Lesereihenfolge des ersten Felds.
        w, h = self.width, self.height
        cells = self.cells
        try:
            buf = bytes(cells)
        except ValueError:  # Zellcodes >= 256 (mehr als 254 Schlangen)
            buf = bytes(0 if c == 0 else 1 for c in cells)
        parent: list = []

        def find(a: int) -> int:
            while parent[a] != a:
                parent[a] = parent[parent[a]]
                a = parent[a]
            return a

        def union(a: int, b: int) -> None:
            ra, rb = find(a), find(b)
            if ra != rb:
                if ra < rb:
                    parent[rb] = ra
                else:
                    parent[ra] = rb

        def link(prev: list, cur: list) -> None:
            i = j = 0
            while i < len(prev) and j < len(cur):
                pa, pb, pid = prev[i]
                ca, cb, cid = cur[j]
                if pa < cb and ca < pb:
                    union(pid, cid)
                if pb < cb:
                    i += 1
                else:
                    j += 1

        rows = []
        prev: list = []
        finditer = _FREE_RUN.finditer
        for y in range(h):
            base = y * w
            cur = []
            for m in finditer(buf, base, base + w):
                rid = len(parent)
                parent.append(rid)
                cur.append((m.start() - base, m.end() - base, rid))
            if self.wrap and len(cur) > 1 and cur[0][0] == 0 and cur[-1][1] == w:
                union(cur[0][2], cur[-1][2])
            link(prev, cur)
            rows.append(cur)
            prev = cur
        if self.wrap and h > 1:
            link(rows[-1], rows[0])

        label = [-1] * (w * h)
        sizes: list = []
        number: dict = {}
        for y, cur in enumerate(rows):
            base = y * w
            for a, b, rid in cur:
                root = find(rid)
                r = number.get(root)
                if r is None:
                    r = number[root] = len(sizes)
                    sizes.append(0)
                label[base + a:base + b] = [r] * (b - a)
                sizes[r] += b - a
        return Regions(w, h, self.wrap, label, sizes)

    def territory(self, origins: Optional[dict] = None, max_dist: Optional[int] = None) -> dict:
        """
        Voronoi-Aufteilung: wie viele freie Felder erreicht jede Schlange als Erste?
        ``origins`` (ID -> Position) ersetzt die aktuellen Köpfe, z. B. um einen eigenen Zug
        zu bewerten. ``max_dist`` begrenzt die Suchtiefe (schneller). Ergebnis: ``{snake_id: anzahl}``.
        """
        if origins is None:
            origins = {s.id: s.head for s in self.alive_snakes}
        w, h = self.width, self.height
        n = w * h
        cells = self.cells
        left, right, up, down = self._nb
        owner = [-1] * n
        dist = [-1] * n
        counts = {sid: 0 for sid in origins}
        queue = []
        for sid, pos in origins.items():
            x, y = self.normalize(*pos)
            if not (0 <= x < w and 0 <= y < h):
                continue
            i = y * w + x
            if dist[i] == 0:
                owner[i] = -2  # gleichzeitig erreicht: niemandes Gebiet
            else:
                dist[i] = 0
                owner[i] = sid
                queue.append(i)
        limit = max_dist if max_dist is not None else n
        for i in queue:
            d = dist[i] + 1
            if d > limit:
                break
            o = owner[i]
            for j in (left[i], right[i], up[i], down[i]):
                if j < 0 or cells[j] != 0:
                    continue
                dj = dist[j]
                if dj < 0:
                    dist[j] = d
                    owner[j] = o
                    queue.append(j)
                    if o >= 0:
                        counts[o] += 1
                elif dj == d:
                    oj = owner[j]
                    if oj != o and oj != -2:
                        if oj >= 0:
                            counts[oj] -= 1
                        owner[j] = -2
        return counts

    def danger_cells(self, include_me: bool = False, nitro: bool = True) -> set:
        """
        Felder, die gegnerische Köpfe im nächsten Tick erreichen können (Kopf-an-Kopf-Gefahr).
        Mit ``nitro=True`` (Standard) werden auch die Zweitfelder von Schlangen mitgezählt, die
        Nitro aktiv haben oder einschalten könnten.
        """
        result = set()
        for s in self.alive_snakes:
            if s.is_me and not include_me:
                continue
            for turn in (TURN_LEFT, STRAIGHT, TURN_RIGHT):
                result.update(s.reach(turn, nitro=(True if nitro and s.can_nitro else False)))
        return result

    def projectile_path(self, projectile: Projectile, ticks: int = 1) -> list:
        """Felder, die ein Projektil in den nächsten ``ticks`` Ticks überfliegt (bis zur ersten Wand)."""
        speed = self.info.rules.get("projectileSpeed", 2) if self.info else 2
        path = []
        pos = projectile.pos
        for _ in range(ticks * speed):
            pos = self.step(pos, projectile.dir)
            if not self.in_bounds(*pos):
                break
            path.append(pos)
            if self.cell_code(*pos) != 0 or pos in self.heads():
                break
        return path

    def blast_zone(self, projectile: Projectile, ticks: int = 1) -> set:
        """
        Felder, auf denen ein Heavy-Projektil in den nächsten ``ticks`` Ticks einen ungeschützten Kopf
        tötet: seine Bahn (``projectile_path``) plus alle 8 Nachbarfelder davon. Heavy-Projektile
        zünden neben Gegnerköpfen und ihre 3×3-Explosion ist tödlich. Für normale Projektile leer.
        """
        if not projectile.heavy:
            return set()
        zone = set()
        for x, y in self.projectile_path(projectile, ticks):
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    nx, ny = self.normalize(x + dx, y + dy)
                    if self.in_bounds(nx, ny):
                        zone.add((nx, ny))
        return zone

    def __repr__(self) -> str:
        return f"GameState(tick={self.tick}, size={self.width}x{self.height}, wrap={self.wrap}, snakes={len(self.snakes)})"


# ---------------------------------------------------------------------------
# Basisklasse für KIs
# ---------------------------------------------------------------------------


class Bot:
    """
    Basisklasse für KIs. Überschreibe ``on_tick`` (Pflicht) und optional ``on_start``/``on_end``.

    ``self.random`` ist ein pro Spiel reproduzierbar initialisierter Zufallsgenerator –
    nutze ihn statt des Moduls ``random``, damit Spiele nachvollziehbar bleiben.
    """

    name: str = "Unbenannt"
    author: str = ""

    def __init__(self) -> None:
        self.random = random.Random()

    def on_start(self, game: GameInfo) -> None:
        """Wird einmal vor dem ersten Tick aufgerufen."""

    def on_tick(self, state: GameState):
        """Liefert den Zug für den nächsten Tick."""
        return Action()

    def on_end(self, result: dict) -> None:
        """Wird nach Spielende aufgerufen (``result`` enthält Platzierung und Sieg-Prozent)."""
