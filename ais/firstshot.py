"""
FirstShot – Beispiel-KI für Snake Arena.

Strategie in Kürze:

1. **Raum bewerten:** Für jede der drei Fahrtoptionen wird gezählt, wie viel freier Raum dahinter
   erreichbar ist (Flood-Fill) und wie viel davon FirstShot vor den Gegnern erreicht
   (Voronoi-Territorium). Mehr eigenes Gebiet = besser.
2. **Gefahren meiden:** Felder, auf die ein Gegnerkopf im nächsten Tick fahren kann, die Flugbahn
   von Heavy-Projektilen samt Nachbarfeldern (Zünder und Explosion sind dort tödlich) und Felder,
   die Sudden Death gleich schließt, werden stark bestraft.
3. **Wie ein Cursor durch Wände:** Liegt direkt voraus ein normales Segment und dahinter deutlich
   mehr Platz als auf allen anderen Wegen, wird die Wand weggeschossen und durchgefahren
   (mit Triple Shot auch mehrere Wände hintereinander).
4. **Heavy Shot als Waffe:** Ist ein ungeschützter Gegnerkopf in der Schusslinie oder direkt daneben
   (das Projektil zündet neben Köpfen, die Explosion ist tödlich), wird gefeuert.
5. **Extras:** Erreichbare Extras, die FirstShot vor allen anderen erreicht, ziehen an.
6. **Nitro:** Jede Richtung wird auch mit Nitro (zwei Felder weit) bewertet. Weil Nitro knapp
   ist, lohnt es sich nur bei deutlichem Vorteil – etwa um einem Gegner zuvorzukommen und ihm
   den Weg abzuschneiden, ein Extra zuerst zu erreichen oder einer Falle zu entkommen.
"""

from snake_arena import (
    STRAIGHT,
    TRAIL,
    TURN_LEFT,
    TURN_RIGHT,
    Action,
    Bot,
    manhattan,
    turn_dir,
)

SPACE_LIMIT = 260  # Flood-Fill-Obergrenze (Rechenzeit sparen)
TERRITORY_DEPTH = 14  # Tiefe der Voronoi-Suche
EXTRA_VALUE = {"shield": 45, "heavy": 40, "triple": 30}
TOUCH_BONUS = 3  # Felder an Hindernissen bevorzugen – spart Platz (wie Hugger)
NITRO_START_COST = 30  # Nitro einschalten muss sich lohnen
NITRO_KEEP_COST = 5  # laufendes Nitro weiterzunutzen kostet weniger


class FirstShot(Bot):
    name = "FirstShot"
    author = "Claude Agent"

    def on_start(self, game):
        self.speed = game.rules.get("projectileSpeed", 2)

    # ------------------------------------------------------------------

    def on_tick(self, state):
        me = state.me
        heads = state.heads()
        threats = self._threat_cells(state)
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
                score, space = self._evaluate(state, pos, turn, threats)
                # Gefahren auf dem Zwischenfeld zählen mit
                score -= sum(threats.get(c, 0) for c in path[:-1])
                if use_nitro:
                    score -= NITRO_KEEP_COST if me.nitro_active else NITRO_START_COST
                options.append((score, turn, pos, space, use_nitro))

        options.sort(key=lambda o: o[0], reverse=True)
        best = options[0] if options else None

        # 3. Durch die Wand voraus schießen, wenn dahinter viel mehr Platz ist.
        breakthrough = self._breakthrough(state, best)
        if breakthrough is not None:
            return breakthrough

        if best is None:
            return Action(STRAIGHT)

        # 4. Heavy Shot auf Gegnerköpfe in der neuen Fahrtrichtung.
        shoot = self._heavy_attack(state, turn_dir(me.dir, best[1]))
        return Action(best[1], shoot=shoot, nitro=best[4])

    # ------------------------------------------------------------------

    def _evaluate(self, state, pos, turn, threats):
        me = state.me
        x, y = pos
        shielded = me.effects.shield > 3

        if shielded:
            # Mit Schild sind Segmente passierbar, Arena-Wände nicht.
            passable = lambda cx, cy: state.cell_code(cx, cy) != 1
            space = state.flood_fill(pos, limit=SPACE_LIMIT, passable=passable) * 0.8
        else:
            space = state.flood_fill(pos, limit=SPACE_LIMIT)
            if space < SPACE_LIMIT:
                # Begrenzter Raum: nur die größte Teilfläche zählt, in die man nach dem Zug
                # noch weiterfahren kann (ein Zug kann den Raum zerschneiden).
                space = self._space_after(state, pos)

        score = float(space)
        if space < 12:
            score -= 400 - space * 20  # Sackgasse

        # Platzsparend fahren: an Wänden und Spuren entlang statt mitten durch freie Flächen
        touching = sum(1 for d in range(4) if not state.is_free(*state.step(pos, d)))
        score += touching * TOUCH_BONUS
        # Füllmodus: allein in einem abgeschlossenen Bereich zählt nur noch, ihn möglichst
        # vollständig auszufahren (größter Restraum, dicht an den Wänden).
        if not shielded and space < SPACE_LIMIT and self._alone(state, pos):
            score += space * 9 + touching * 4

        # Gebiet, das ich vor den Gegnern erreiche
        # Gebiet in der Nähe, das ich vor allen Gegnern erreiche (Voronoi-Näherung)
        mine_map = state.distance_map(pos, max_dist=TERRITORY_DEPTH)
        opp = self._opp_dist
        if opp is None:
            mine = len(mine_map.visited)
        else:
            dist = mine_map.dist
            # Ich stehe nach dem Zug auf pos (1 Schritt weiter) – Gegner ziehen gleichzeitig.
            mine = sum(1 for i in mine_map.visited if opp[i] < 0 or dist[i] < opp[i])
        score += mine * 0.8

        # Gefahren
        risk = threats.get(pos, 0)
        score -= risk
        if state.closing_soon(x, y, within_ticks=3):
            score -= 3000
        sd = state.sudden_death
        if sd.enabled and sd.next_ring_tick - state.tick < 150:
            score += state.ring_of(x, y) * 3  # rechtzeitig zur Mitte

        # Extras
        if state.extras:
            score += self._extra_bonus(state, pos)

        if turn == STRAIGHT:
            score += 2
        return score, space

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

    def _alone(self, state, pos):
        """Kann kein Gegner den Bereich erreichen, in dem ``pos`` liegt?"""
        region = state.distance_map(pos)
        for opp in state.opponents:
            for n in [opp.head] + state.neighbors(*opp.head):
                if region[n] >= 0:
                    return False
        return True

    def _threat_cells(self, state):
        """Feld -> Strafpunkte für das nächste Feld des Kopfes."""
        me = state.me
        threats = {}
        my_shield = me.effects.shield > 1
        for opp in state.opponents:
            opp_shield = opp.effects.shield > 1
            if my_shield and not opp_shield:
                continue  # Kopf-an-Kopf würde nur der Gegner verlieren
            penalty = 900 if opp_shield and not my_shield else 500
            for turn in (STRAIGHT, TURN_LEFT, TURN_RIGHT):
                path = opp.reach(turn, nitro=opp.can_nitro)
                threats[path[0]] = threats.get(path[0], 0) + penalty
                # Zweitfeld per Nitro: möglich, aber weniger wahrscheinlich
                for p in path[1:]:
                    threats[p] = threats.get(p, 0) + (penalty if opp.nitro_active else penalty // 3)
        if me.effects.shield == 0 or me.effects.shield <= 2:
            for proj in state.projectiles:
                if not proj.heavy or proj.owner == me.id:
                    continue
                # Bahn plus Nachbarfelder: Zünder und Explosion sind dort tödlich
                for p in state.blast_zone(proj, ticks=2):
                    threats[p] = threats.get(p, 0) + 1200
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
            value = EXTRA_VALUE.get(extra.type, 20) * (1 - d / 26)
            best = max(best, value)
        if best > 0:
            # Prüfen, ob die Richtung tatsächlich näher heranführt
            dm = state.distance_map(pos, max_dist=25)
            for extra in state.extras:
                if dm[extra.pos] < 0 and manhattan(pos, extra.pos) > 1:
                    best *= 0.6
        return best

    def _breakthrough(self, state, best):
        me = state.me
        if not me.can_shoot:
            return None
        ahead = me.next_head(STRAIGHT)
        if state.cell(*ahead) != TRAIL or ahead in state.heads():
            return None
        # Mit Triple Shot können bis zu drei Segmente hintereinander fallen.
        depth = 3 if me.effects.triple > 0 else 1
        cells = []
        p = ahead
        for _ in range(depth):
            if state.cell(*p) != TRAIL or p in state.heads():
                break
            cells.append(p)
            p = state.step(p, me.dir)
        # Hinter den wegschießbaren Segmenten muss freier Raum liegen.
        if not state.is_free(*p):
            return None
        blocked = set(cells)
        passable = lambda x, y: state.is_free(x, y) or (x, y) in blocked
        behind = state.flood_fill(ahead, limit=SPACE_LIMIT, passable=passable) - len(cells)
        current = best[3] if best else 0
        best_score = best[0] if best else -10_000
        if best is None or best_score < 0 or behind > current * 1.6 + 25:
            if state.closing_soon(*ahead, within_ticks=3):
                return None
            # Ohne Nitro, sonst fährt man im selben Tick ins Feld hinter der Lücke.
            return Action(STRAIGHT, shoot=True, nitro=False)
        return None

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
