"""
Claudopus – Beispiel-KI für Snake Arena (Nachfolger von FirstShot).

Die KI unterscheidet zwei Lagen:

**1. Kampfphase – Gegner können meinen Bereich noch erreichen.**
   Jede Fahrtoption (links, geradeaus, rechts, jeweils mit und ohne Nitro) wird bewertet:

   - *Gebiet:* Wie viele Felder in der Nähe erreiche ich vor allen Gegnern (Voronoi)? Das ist mit
     Abstand das stärkste Kriterium – wer früh mehr Fläche absteckt, überlebt am Ende länger.
   - *Raum:* Wie viel Platz bleibt hinter dem Zug erreichbar (eine Bewegung kann den Raum teilen)?
   - *Gefahren:* Felder, auf die ein Gegnerkopf fahren kann, die Bahn von Heavy-Projektilen samt
     Nachbarfeldern und Felder, die Sudden Death gleich schließt, werden stark bestraft.
   - *Extras* ziehen an, wenn Claudopus sie vor allen anderen erreicht.

**2. Endspiel – kein Gegner erreicht meinen Bereich mehr.**
   Ein Füll-Planer berechnet einen möglichst langen Weg durch den eigenen Bereich (gieriger Start
   an den Wänden entlang, danach werden Umwege eingefügt: a→b wird zu a→c→d→b). Jeder Tick nutzt
   übrige Rechenzeit, um den Weg weiter zu verlängern. So wird der Bereich fast vollständig
   ausgefahren, statt sich vorzeitig selbst einzuschließen.

**Schießen als Werkzeug:** Spuren sind nur ein Feld dick. Liegt hinter einer Spur (direkt neben
dem Kopf oder zwei Felder voraus, auch nach dem Abbiegen) ein weiterer Bereich, schießt Claudopus
ein Loch und fährt hindurch, sobald sich das lohnt. Im Endspiel plant Claudopus zusätzlich, an
welcher Stelle des Füllwegs es den Bereich durch die Wand verlassen sollte: erst so viel wie
möglich vom eigenen Bereich ausfahren, dann ausbrechen. Umkämpfte Bereiche zählen dabei weniger,
weil Gegner sie währenddessen füllen.

**Heavy Shot:** Ist ein ungeschützter Gegnerkopf in der Schusslinie oder direkt daneben, wird
gefeuert – das Projektil zündet neben Köpfen, und seine 3×3-Explosion ist tödlich.

Die Gewichte wurden in vielen tausend Headless-Spielen (Duell, 4er-Spiele, gemischte Felder)
gegeneinander abgestimmt.
"""

import gc
import time

from snake_arena import (
    STRAIGHT,
    TURN_LEFT,
    TURN_RIGHT,
    Action,
    Bot,
    manhattan,
    turn_dir,
    turn_towards,
)

# --- Kampfphase -------------------------------------------------------------
SPACE_LIMIT = 600  # Obergrenze beim Zählen des erreichbaren Raums (Rechenzeit sparen)
TERRITORY_DEPTH = 14  # Suchtiefe der Gebietsbewertung
TERRITORY_WEIGHT = 5.5  # Gewicht eines Felds, das ich vor allen Gegnern erreiche
TOUCH_BONUS = 3  # an Wänden und Spuren entlangfahren spart Platz
EXTRA_VALUE = {"shield": 45, "heavy": 40, "triple": 30}
NITRO_START_COST = 30  # Nitro einschalten muss sich deutlich lohnen
NITRO_KEEP_COST = 5  # laufendes Nitro weiterzunutzen kostet weniger
HEAD_PENALTY = 500  # Feld, auf das ein Gegnerkopf fahren kann
HEAD_PENALTY_SHIELD = 900  # … wenn der Gegner einen Schild hat
HEAVY_PENALTY = 1200  # Bahn eines gegnerischen Heavy-Projektils samt Nachbarfeldern

# --- Ausbrechen per Schuss ---------------------------------------------------
BREAKOUT_FACTOR = 1.1  # Kampfphase: Platz hinter der Wand > aktueller Raum * Faktor + Zuschlag
BREAKOUT_OFFSET = 8
CONTESTED_SHARE = 0.5  # Bereiche, die auch Gegner erreichen, zählen halb

# --- Endspiel ----------------------------------------------------------------
PLAN_BUDGET = 0.004  # Sekunden pro Tick für den Füll-Planer
EXIT_MARGIN = 10  # Ausbruch muss mindestens so viele Felder mehr bringen als Ausfahren
EXIT_EFF = 0.9  # erwartete Ausnutzung eines neuen Bereichs
EXIT_SCAN = 1500  # so weit voraus im Füllweg nach Ausstiegen suchen (große Felder)
SUDDEN_DEATH_GUARD = 400  # so viele Ticks vor Sudden Death zurück in die Kampflogik


def _neighbor_tables(w, h, wrap):
    """``nb[richtung][i]``: Index des Nachbarfelds in Richtung UP/RIGHT/DOWN/LEFT oder -1."""
    n = w * h
    up = [-1] * n
    right = [-1] * n
    down = [-1] * n
    left = [-1] * n
    for i in range(n):
        x = i % w
        left[i] = i - 1 if x > 0 else (i + w - 1 if wrap else -1)
        right[i] = i + 1 if x < w - 1 else (i - w + 1 if wrap else -1)
        up[i] = i - w if i >= w else (i + n - w if wrap else -1)
        down[i] = i + w if i + w < n else (i + w - n if wrap else -1)
    return (up, right, down, left)


# ---------------------------------------------------------------------------
# Füll-Planer für das Endspiel
# ---------------------------------------------------------------------------


class FillPlanner:
    """Plant einen möglichst langen Weg (Liste von Feldindizes, beginnend beim Kopf)."""

    def __init__(self, nb):
        self.nb = nb
        self.path = None
        self.used = None

    def valid(self, cells, head):
        """Beginnt der Weg beim Kopf und sind alle weiteren Felder noch frei?"""
        p = self.path
        if not p or p[0] != head:
            return False
        for i in p[1:]:
            if cells[i] != 0:
                return False
        return True

    def advance(self, new_head):
        if self.path and len(self.path) > 1 and self.path[1] == new_head:
            self.path.pop(0)
        else:
            self.path = None

    def _extend(self, cells, out, deadline):
        """Weg am Ende verlängern (Warnsdorff: Feld mit den wenigsten freien Nachbarn, Sackgassen zuletzt)."""
        nb = self.nb
        used = self.used
        cur = out[-1]
        grew = False
        steps = 0
        while True:
            steps += 1
            if steps & 63 == 0 and time.perf_counter() > deadline:
                return grew
            best = -1
            best_deg = 99
            for d in range(4):
                j = nb[d][cur]
                if j < 0 or used[j] or cells[j] != 0:
                    continue
                deg = 0
                for e in range(4):
                    k = nb[e][j]
                    if k >= 0 and not used[k] and cells[k] == 0:
                        deg += 1
                if deg == 0:
                    deg = 9  # Sackgasse nur als letztes Feld
                if deg < best_deg:
                    best_deg = deg
                    best = j
            if best < 0:
                return grew
            used[best] = 1
            out.append(best)
            cur = best
            grew = True

    def build(self, cells, head, deadline):
        """Weg neu aufbauen: jede freie Startrichtung probieren, den längsten behalten."""
        nb = self.nb
        n = len(cells)
        firsts = [nb[d][head] for d in range(4) if nb[d][head] >= 0 and cells[nb[d][head]] == 0]
        best = None
        for f in firsts or [None]:
            if best is not None and time.perf_counter() > deadline:
                break
            self.used = bytearray(n)
            self.used[head] = 1
            path = [head]
            if f is not None:
                self.used[f] = 1
                path.append(f)
                self._extend(cells, path, deadline)
            self.path = path
            self.improve(cells, deadline, max_rounds=3)
            if best is None or len(self.path) > len(best[0]):
                best = (self.path, self.used)
        self.path, self.used = best

    def improve(self, cells, deadline, max_rounds=1000):
        """Umwege einfügen (a→b wird zu a→c→d→b, wenn c und d frei sind) und das Ende verlängern."""
        nb = self.nb
        used = self.used
        path = self.path
        changed = True
        while changed and max_rounds > 0 and time.perf_counter() < deadline:
            max_rounds -= 1
            changed = False
            out = [path[0]]
            for idx in range(1, len(path)):
                if idx & 255 == 0 and time.perf_counter() > deadline:
                    out.extend(path[idx:])  # Zeit um: Rest unverändert übernehmen
                    self.path = out
                    return
                a = out[-1]
                b = path[idx]
                d = 0
                while nb[d][a] != b:
                    d += 1
                for p in ((d + 1) % 4, (d + 3) % 4):
                    c = nb[p][a]
                    e = nb[p][b]
                    if c >= 0 and e >= 0 and not used[c] and not used[e] and cells[c] == 0 and cells[e] == 0:
                        used[c] = 1
                        used[e] = 1
                        out.append(c)
                        out.append(e)
                        changed = True
                        break
                out.append(b)
            if self._extend(cells, out, deadline):
                changed = True
            path = out
        self.path = path


# ---------------------------------------------------------------------------
# Die KI
# ---------------------------------------------------------------------------


class Claudopus(Bot):
    name = "Claudopus"
    author = "Claude Agent"

    def on_start(self, game):
        self.speed = game.rules.get("projectileSpeed", 2)
        self.nb = _neighbor_tables(game.width, game.height, game.wrap)
        self.planner = FillPlanner(self.nb)
        # Die großen, unveränderlichen Nachbartabellen von der Speicherbereinigung ausnehmen –
        # sonst durchläuft jede volle GC sie (unter Pyodide kostet das bis zu 100 ms in einem Tick).
        # Vorher aufräumen, damit kein liegengebliebener Müll dauerhaft eingefroren wird.
        if hasattr(gc, "freeze"):
            gc.collect()
            gc.freeze()

    # --- Hilfen ----------------------------------------------------------------

    def _regions_around(self, i):
        """Nummern der freien Bereiche, die an Feld ``i`` grenzen."""
        lab = self.lab
        out = set()
        for t in self.nb:
            j = t[i]
            if j >= 0 and lab[j] >= 0:
                out.add(lab[j])
        return out

    def _separated(self, state):
        """Kann kein Gegner den Bereich um meinen Kopf erreichen?"""
        w = state.width
        me = state.me
        mine = self._regions_around(me.y * w + me.x)
        for opp in state.opponents:
            if opp.effects.shield > 0:
                return False
            if mine & self._regions_around(opp.y * w + opp.x):
                return False
        return True

    # --- Hauptlogik ------------------------------------------------------------

    def on_tick(self, state):
        me = state.me
        regions = state.regions()
        self.lab = regions.label
        self.sizes = regions.sizes
        self.threats = self._threat_cells(state)

        sd = state.sudden_death
        near_sudden_death = sd.enabled and sd.next_ring_tick - state.tick < SUDDEN_DEATH_GUARD
        if state.opponents and not near_sudden_death and self._separated(state):
            action = self._fill_move(state)
            if action is not None:
                return action
        else:
            self.planner.path = None
        return self._contest_move(state)

    def _contest_move(self, state):
        me = state.me
        heads = state.heads()
        threats = self.threats
        shielded = me.effects.shield > 1

        # Entfernungen der Gegner einmal pro Tick (für die Gebietsbewertung aller Optionen).
        opp_heads = [s.head for s in state.opponents]
        self._opp_dist = (
            state.distance_map(opp_heads, max_dist=TERRITORY_DEPTH + 1).dist if opp_heads else None
        )

        options = []  # (score, turn, pos, space, nitro)
        nitro_choices = (False, True) if me.can_nitro else (False,)
        for turn in (STRAIGHT, TURN_LEFT, TURN_RIGHT):
            for use_nitro in nitro_choices:
                path = me.reach(turn, nitro=use_nitro)
                if not all(state.can_enter(*c) for c in path):
                    continue
                if not shielded and any((o := heads.get(c)) is not None and not o.is_me for c in path):
                    continue
                pos = path[-1]
                score, space = self._evaluate(state, pos, turn)
                score -= sum(threats.get(c, 0) for c in path[:-1])  # Zwischenfeld bei Nitro
                if use_nitro:
                    score -= NITRO_KEEP_COST if me.nitro_active else NITRO_START_COST
                options.append((score, turn, pos, space, use_nitro))

        options.sort(key=lambda o: o[0], reverse=True)
        best = options[0] if options else None

        # Durch eine Wand in einen größeren Bereich schießen?
        current = best[3] if best and best[0] >= 0 else 0
        breakout = self._breakout(state, current, BREAKOUT_FACTOR, BREAKOUT_OFFSET)
        if breakout is not None:
            return breakout

        if best is None:
            return Action(STRAIGHT)
        shoot = self._heavy_attack(state, turn_dir(me.dir, best[1]))
        return Action(best[1], shoot=shoot, nitro=best[4])

    def _evaluate(self, state, pos, turn):
        me = state.me
        x, y = pos

        if me.effects.shield > 3:
            # Mit Schild sind Segmente passierbar, Arena-Wände nicht.
            passable = lambda cx, cy: state.cell_code(cx, cy) != 1
            space = state.flood_fill(pos, limit=SPACE_LIMIT, passable=passable) * 0.8
        else:
            i = y * state.width + x
            region = self.lab[i]
            space = min(self.sizes[region], SPACE_LIMIT) if region >= 0 else state.flood_fill(pos, limit=SPACE_LIMIT)
            if space < SPACE_LIMIT and self._may_cut(state.cells, i):
                # Ein Zug kann den Raum zerschneiden: nur die größte Teilfläche danach zählt.
                space = self._space_after(state, pos)

        score = float(space)
        if space < 12:
            score -= 400 - space * 20  # Sackgasse

        touching = sum(1 for d in range(4) if not state.is_free(*state.step(pos, d)))
        score += touching * TOUCH_BONUS

        # Gebiet in der Nähe, das ich vor allen Gegnern erreiche (Voronoi-Näherung).
        mine_map = state.distance_map(pos, max_dist=TERRITORY_DEPTH)
        opp = self._opp_dist
        if opp is None:
            mine = len(mine_map.visited)
        else:
            dist = mine_map.dist
            mine = sum(1 for i in mine_map.visited if opp[i] < 0 or dist[i] < opp[i])
        score += mine * TERRITORY_WEIGHT

        score -= self.threats.get(pos, 0)
        if state.closing_soon(x, y, within_ticks=3):
            score -= 3000
        sd = state.sudden_death
        if sd.enabled and sd.next_ring_tick - state.tick < 150:
            score += state.ring_of(x, y) * 3  # rechtzeitig zur Mitte

        if state.extras:
            score += self._extra_bonus(state, pos)
        if turn == STRAIGHT:
            score += 2
        return score, space

    def _may_cut(self, cells, i):
        """
        Könnte ein Kopf auf Feld ``i`` den freien Raum zerschneiden? Nein, wenn alle freien
        Nachbarn auf dem Ring der 8 umliegenden Felder zusammenhängen.
        """
        up, right, down, left = self.nb
        u, r, d, l = up[i], right[i], down[i], left[i]
        ring = (
            u,
            right[u] if u >= 0 else (up[r] if r >= 0 else -1),
            r,
            down[r] if r >= 0 else (right[d] if d >= 0 else -1),
            d,
            left[d] if d >= 0 else (down[l] if l >= 0 else -1),
            l,
            up[l] if l >= 0 else (left[u] if u >= 0 else -1),
        )
        free = [j >= 0 and cells[j] == 0 for j in ring]
        # Zusammenhängende Läufe freier Felder auf dem Ring zählen (zyklisch).
        runs = sum(1 for k in range(8) if free[k] and not free[k - 1])
        if runs <= 1:
            return False
        if all(free):
            return False
        # Mehrere Läufe: nur kritisch, wenn mindestens zwei davon einen direkten Nachbarn enthalten.
        with_orth = 0
        k0 = next(k for k in range(8) if free[k] and not free[k - 1])
        k = k0
        for _ in range(8):
            if free[k] and not free[k - 1]:
                j = k
                has = False
                while free[j % 8]:
                    if j % 2 == 0:
                        has = True
                    j += 1
                    if j - k >= 8:
                        break
                with_orth += has
            k = (k + 1) % 8
        return with_orth > 1

    def _space_after(self, state, pos):
        """Größte freie Fläche, die von ``pos`` aus nach dem Zug noch erreichbar ist."""
        cells = state.cells
        i = pos[1] * state.width + pos[0]
        old = cells[i]
        cells[i] = 1  # Feld kurz als belegt markieren (wird sofort zurückgesetzt)
        try:
            best = 0
            for n in state.neighbors(*pos):
                if state.is_free(*n):
                    best = max(best, state.flood_fill(n, limit=SPACE_LIMIT))
            return best + 1
        finally:
            cells[i] = old

    def _threat_cells(self, state):
        """Feld -> Strafpunkte für das nächste Feld des Kopfes."""
        me = state.me
        threats = {}
        my_shield = me.effects.shield > 1
        for opp in state.opponents:
            opp_shield = opp.effects.shield > 1
            if my_shield and not opp_shield:
                continue  # Kopf-an-Kopf würde nur der Gegner verlieren
            penalty = HEAD_PENALTY_SHIELD if opp_shield and not my_shield else HEAD_PENALTY
            for turn in (STRAIGHT, TURN_LEFT, TURN_RIGHT):
                path = opp.reach(turn, nitro=opp.can_nitro)
                threats[path[0]] = threats.get(path[0], 0) + penalty
                # Zweitfeld per Nitro: möglich, aber weniger wahrscheinlich
                for p in path[1:]:
                    threats[p] = threats.get(p, 0) + (penalty if opp.nitro_active else penalty // 3)
        if me.effects.shield <= 2:
            for proj in state.projectiles:
                if not proj.heavy or proj.owner == me.id:
                    continue
                # Bahn plus Nachbarfelder: Zünder und Explosion sind dort tödlich
                for p in state.blast_zone(proj, ticks=2):
                    threats[p] = threats.get(p, 0) + HEAVY_PENALTY
        return threats

    def _extra_bonus(self, state, pos):
        best = 0.0
        opponents = state.opponents
        for extra in state.extras:
            d = manhattan(pos, extra.pos)
            if d > 25 or d >= extra.ttl:
                continue
            if any(manhattan(o.head, extra.pos) < d for o in opponents):
                continue
            best = max(best, EXTRA_VALUE.get(extra.type, 20) * (1 - d / 26))
        if best > 0:
            # Prüfen, ob die Richtung tatsächlich näher heranführt
            dm = state.distance_map(pos, max_dist=25)
            for extra in state.extras:
                if dm[extra.pos] < 0 and manhattan(pos, extra.pos) > 1:
                    best *= 0.6
        return best

    # --- Schießen ----------------------------------------------------------------

    def _breakout(self, state, current, factor, offset):
        """
        Abbiegen und schießen: ein Segment 1–2 Felder vor dem Kopf öffnen, wenn dahinter ein
        anderer Bereich liegt, der mehr bringt als ``current * factor + offset``.
        """
        me = state.me
        if not me.can_shoot:
            return None
        w = state.width
        cells = state.cells
        heads = state.heads()
        head = me.y * w + me.x
        mine = self._regions_around(head)
        opp_regions = set()
        for o in state.opponents:
            opp_regions |= self._regions_around(o.y * w + o.x)
        best = None
        for turn in (STRAIGHT, TURN_LEFT, TURN_RIGHT):
            d = turn_dir(me.dir, turn)
            step = self.nb[d]
            c = head
            for k in (1, 2):
                c = step[c]
                if c < 0 or cells[c] == 1:
                    break
                if cells[c] == 0:
                    continue
                pos = (c % w, c // w)
                if pos in heads:
                    break
                value = 0.0
                for g in self._regions_around(c) - mine:
                    value += self.sizes[g] * (CONTESTED_SHARE if g in opp_regions else 1.0)
                if value <= 0 or state.closing_soon(*pos, within_ticks=3 + k):
                    break
                if k == 2:
                    first = step[head]
                    if self.threats.get((first % w, first // w), 0) > 0:
                        break
                if best is None or value > best[0]:
                    best = (value, turn)
                break
        if best is not None and best[0] > current * factor + offset:
            return Action(best[1], shoot=True, nitro=False)
        return None

    def _exit_plan(self, state, path):
        """
        Lohnt es sich, den eigenen Bereich unterwegs durch eine Wand zu verlassen?
        Ergebnis: ``(Index im Füllweg, Richtung)`` des besten Ausstiegs oder ``None``.
        """
        me = state.me
        w = state.width
        cells = state.cells
        nb = self.nb
        lab = self.lab
        sizes = self.sizes
        head_cells = {s.y * w + s.x for s in state.snakes if s.alive}
        my_region = lab[path[1]] if len(path) > 1 else -1
        opp_count = {}
        for o in state.opponents:
            for g in self._regions_around(o.y * w + o.x):
                opp_count[g] = opp_count.get(g, 0) + 1
        cache = {}
        best_score = len(path) + EXIT_MARGIN
        best = None
        back = (me.dir + 2) % 4
        cooldown = me.shoot_cooldown + me.burst_left
        for i, x in enumerate(path[:EXIT_SCAN]):
            if i < cooldown:
                continue
            for d in range(4):
                t = nb[d][x]
                if t < 0 or cells[t] < 2 or t in head_cells:
                    continue
                if i == 0 and d == back:
                    continue
                behind = cache.get(t)
                if behind is None:
                    behind = set()
                    for tab in nb:
                        j = tab[t]
                        if j >= 0 and lab[j] >= 0 and lab[j] != my_region:
                            behind.add(lab[j])
                    cache[t] = behind
                if not behind:
                    continue
                value = 0.0
                for g in behind:
                    k = opp_count.get(g, 0)
                    # Gegner füllen ihren Bereich, während ich noch unterwegs bin, und teilen ihn.
                    value += max(0.0, sizes[g] - k * i) / (k + 1) if k else sizes[g]
                if value <= 0:
                    continue
                score = i + EXIT_EFF * value
                if score > best_score:
                    best_score = score
                    best = (i, d)
        return best

    def _fill_move(self, state):
        t0 = time.perf_counter()
        me = state.me
        w = state.width
        head = me.y * w + me.x
        cells = state.cells
        planner = self.planner
        if not planner.valid(cells, head):
            planner.build(cells, head, t0 + PLAN_BUDGET * 2)
        planner.improve(cells, t0 + PLAN_BUDGET)

        # Angrenzenden Bereich anschließen, wenn er mehr bringt als der Rest des Füllwegs.
        breakout = self._breakout(state, len(planner.path), 1.0, 0)
        if breakout is not None:
            planner.path = None
            return breakout
        exit_ = self._exit_plan(state, planner.path)
        if exit_ is not None and exit_[0] == 0:
            planner.path = None
            turn = turn_towards(me.dir, exit_[1])
            if turn is not None:
                return Action(turn, shoot=True, nitro=False)

        if len(planner.path) < 2:
            return None
        nxt = planner.path[1]
        d = 0
        while self.nb[d][head] != nxt:
            d += 1
        turn = turn_towards(me.dir, d)
        if turn is None:
            return None
        planner.advance(nxt)
        return Action(turn, nitro=False)

    def _heavy_attack(self, state, direction):
        """
        Heavy Shot lohnt sich, wenn das Projektil in Richtung ``direction`` einen ungeschützten
        Gegnerkopf trifft oder neben ihm explodiert: Es zündet neben Köpfen (Annäherungszünder),
        und die 3×3-Explosion ist tödlich – auch beim Einschlag in eine Spur.
        """
        me = state.me
        if me.effects.heavy <= 0 or not me.can_shoot:
            return False

        def enemy_near(p, radius):
            for dy in range(-radius, radius + 1):
                for dx in range(-radius, radius + 1):
                    t = state.snake_at(p[0] + dx, p[1] + dy)
                    if t is not None and not t.is_me and t.effects.shield <= 1:
                        return t
            return None

        pos = me.head
        for k in range(1, min(16, max(state.width, state.height))):
            pos = state.step(pos, direction)
            if not state.in_bounds(*pos):
                return False
            # Diesen Tick erreicht das Projektil das Feld, bevor sich jemand bewegt: Treffer sicher
            if k <= self.speed and enemy_near(pos, 1) is not None:
                return True
            if state.cell_code(*pos) != 0:
                return False  # Einschlag in eine Spur ohne Gegner in der Nähe
            # Weiter weg: Gegner nahe der Bahn, der kaum noch ausweichen kann
            target = enemy_near(pos, 1)
            if target is not None and k <= 10:
                return True
        return False
