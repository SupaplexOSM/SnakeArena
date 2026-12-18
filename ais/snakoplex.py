"""
Snakoplex – KI für Snake Arena.

Grundidee: Snakoplex bewegt sich in den Bereichen mit der meisten Bewegungsfreiheit, nimmt Gegnern
Raum weg und nutzt Schüsse und Items, um sich neue Räume zu erschließen.

Prioritäten in jedem Tick:

1. Nicht sterben: Rand, Wände, Spuren und Sudden-Death-Ringe.
2. Heavy Shots ausweichen – auch solchen, die ein Gegner im nächsten Tick abfeuern könnte.
3. Kopf-an-Kopf-Duelle und Abschneideversuche vermeiden (2-Zug-Suche gegen den nächsten Gegner).
4. Raumstrategie: Gebiet (Felder, die ich vor allen Gegnern erreiche) maximieren, Items holen.

Technik:

- **Gebietssuche auf Bitboards:** Das Spielfeld ist eine große Ganzzahl (ein Bit pro Feld). Eine
  gleichzeitige Breitensuche aller Schlangen (Voronoi) kostet so nur Bruchteile einer Millisekunde.
- **2-Zug-Suche (Duell):** Für die zwei besten Züge wird jede Antwort des Gegners durchgerechnet;
  zählt, was im schlechtesten Fall bleibt.
- **Durchbrüche:** Ist Snakoplex abgetrennt, sucht es Wände, hinter denen mehr Platz liegt – auch
  mehrlagige, mit dem nötigen Anlauf (aus Nachladezeit, Triple, Rapid und Heavy berechnet). Ein
  Zielbereich zählt auch mit dem, was dahinter durch eine weitere dünne Wand erreichbar ist.
- **Vorausschau:** Eine Zeitachse über die nächsten Ticks enthält fliegende Heavy Shots
  (Zünder- und Explosionszonen), die möglichen Wege von Gegnern mit Schild und die
  Sudden-Death-Ringe. Züge, die diesen Gefahren nicht entkommen, fallen weg, notfalls mit Nitro.
- **Notausgang:** Wird das eigene Gebiet klein, achtet Snakoplex darauf, dass es sich durch
  höchstens drei Spurlagen freischießen kann, und meidet bei nahen Gegnern den Kartenrand.
- **Endspiel:** Ein Füll-Planer fährt einen möglichst langen Weg durch den eigenen Bereich
  (Felder an dünnen Grenzen zu Gegnern zuerst) und plant den besten Ausstiegspunkt.
- **Zeitbudget:** Nutzt das vom Spiel vorgegebene Budget (`state.time_left_ms()`), ohne Vorgabe bleibt jeder Tick unter 10 ms; alle Suchen brechen rechtzeitig ab.
- Alle Zeiten (Nachladen, Nitro, Sudden Death) und Feldgrößen werden aus den Spieldaten gelesen.
"""

import gc
import time

from snake_arena import Action, Bot

# Alle Gewichte an einer Stelle (das Testlabor überschreibt sie für Varianten).
PARAMS = {
    "bench_ref": 0.00017,  # Messzeit der Kalibrierung auf dem Referenzrechner (Sekunden, 96x72)
    "slow_ply2": 2.0,
    "haz_order": 1,  # Züge nach billiger Gefahrenschätzung sortiert bewerten (Zeitnot-Schutz)
    "haz_space": 12,  # erreichbarer Raum darunter gilt für die Reihenfolge als gefährlich  # ab diesem Faktor langsamer: keine 2-Zug-Suche
    "budget": 0.0060,  # Sekunden Rechenzeit pro Tick für Bewertungen (Grenze 10 ms)
    "hard": 0.0085,  # absolute Abbruchgrenze innerhalb einer Suche
    "cap": 4000,  # höchstens so viele Felder pro Gebietssuche (große Felder)
    "opp_weight": 0.25,  # Gewicht des gegnerischen Gebiets (abgezogen), mehrere Gegner
    "opp_weight_duel": 1.1,
    "hug": 1.2,  # Duell
    "hug_multi": 0.0,  # mehrere Gegner
    "gap_pen": 0.0,
    "contact_parity": 0,  # Kampfphase: eigenes Gebiet über die Paritätsschranke zählen  # Strafe pro einfeldigem Spalt zur Wand neben mir  # Bonus pro belegtem Nachbarfeld (platzsparend fahren)
    "headon": 4000.0,  # Strafe: Gegnerkopf kann auf dasselbe Feld
    "headon_shield": 20000.0,  # Schild-Gegner überlebt den Zusammenstoß: praktisch tödlich
    "heavy_threat": 600.0,  # Gegner mit Heavy könnte mich im nächsten Tick treffen
    "heavy_lane": 150.0,
    "heavy_esc": 50000.0,
    "sh_pen": 300.0,  # Strafe je Feld unter dem Sicherheitsabstand zu einem Gegner mit Schild
    "sh_r": 3,  # Sicherheitsabstand (+1, wenn der Gegner Nitro hat)  # kein Ausweichweg vor fliegendem Heavy-Projektil (Zeitachse)
    "heavy_horizon": 8,
    "tl_more": 1,
    "edge_pen": 30.0,  # Strafe am Kartenrand (voll direkt am Rand), wenn ein Gegner nahe ist
    "edge_d": 10,  # ... innerhalb dieser Entfernung
    "plan_reach": 1,
    "eg_cut": 0.9,  # Füll-Planer: nächster Schritt muss so viel des Bereichs erreichbar lassen (0 = aus)
    "eg_cut_slack": 8,  # ... solange der Plan mehr als so viele Felder kürzer als der Bereich ist  # Füll-Planer: Planende muss den Restbereich noch erreichen
    "exit_pen": 400.0,  # Strafe (voll bei Gebiet 0): kleines Gebiet ohne Notausgang per Schuss
    "exit_n": 60,  # eigenes Gebiet darunter gilt als klein
    "exit_k": 3,  # höchstens so viele Spurlagen
    "exit_rmax": 14,  # höchstens so viel Anlauf  # Gefahrenkarte: auch Gegner mit Schild und Sudden-Death-Ringe
    "sh_horizon": 6,  # Ticks Vorausschau für Gegner mit Schild  # Ticks Vorausschau für fliegende Heavy-Projektile
    "heavy_now": 3000.0,  # Gegner mit Heavy kann in diesem Tick feuern und mich sicher treffen  # in der Flugbahn eines Heavy-Projektils (weiter weg)
    "nitro_start": 20.0,  # Kosten Nitro einschalten
    "nitro_keep": 4.0,
    "shot_cost": 2.0,
    "scale_nitro": 1,  # Nitro-Kosten an die Spieleinstellung anpassen
    "scale_shots": 0,  # Schusskosten an die Nachladezeit anpassen  # Kosten eines Schusses
    "sep_win": 60.0,  # abgetrennt und mehr Platz als der Gegner
    "item_range": 30,
    "eg_item": 1,  # Endspiel: Items im eigenen Bereich einsammeln
    "eg_item_min": 40,  # nur ab dieser Bereichsgröße
    "eg_item_range": 30,  # höchstens so weit entfernt
    "eg_item_keep": 0.9,  # Anteil des Bereichs, der nach jedem Schritt zusammenhängend bleiben muss  # Items bis zu dieser Entfernung anpeilen
    "ex_shield": 40.0,
    "ex_heavy": 40.0,
    "ex_triple": 25.0,
    "ex_rapid": 22.0,
    "eg_budget": 0.006,  # Rechenzeit pro Tick für den Füll-Planer
    "small_space": 25,  # darunter: Raum ist kritisch
    "doom_n": 4,  # erreichbarer Raum darunter (ohne Schuss) gilt als sicherer Tod
    "doom": 3000.0,  # Strafe je fehlendem Feld (über der Frontal-Strafe)
    "doom_shot": 1,  # ein eigener Schuss startet die Nachladezeit neu (Schussreserve)
    "debug": 0,
    "tscale": 1.0,  # nur fürs Testlabor: Zeitbudget skalieren
    "tb_eval": 0.6,  # Anteil der Restzeit für Bewertungen (wenn das Spiel ein Budget vorgibt)
    "tb_hard": 0.8,  # Anteil der Restzeit als harte Abbruchgrenze
    "tb_eg": 0.6,  # Anteil der Restzeit für den Füll-Planer
    "tb_margin": 0.0015,  # Sicherheitsabstand zur Frist (Sekunden)
    "tb_max": 0.0,  # Obergrenze der genutzten Zeit (Sekunden, 0 = keine)
    "ply2_min": 0.003,  # 2-Zug-Suche nur, wenn das Budget umgerechnet auf den Referenzrechner reicht
    "prof": "",  # nur fürs Testlabor: Pfad für cProfile-Ausgabe
    "max_levels": 400,
    "porous": 0,
    "shield_drill": 1,  # mit Schild: Spuren in der Gebietssuche passierbar
    "heavy_aim": 60.0,  # Bonus: Gegnerkopf auf Nachbarbahn vor mir (Heavy bereit)
    "heavy_fire_p": 0.67,  # Heavy feuern, wenn so viele Gegnerzüge tödlich enden  # Spurwände nach so vielen Ebenen passierbar (0 = aus, None = Nachladezeit)
    "ply2_dist": 14,  # 2-Zug-Suche, wenn der nächste Gegner so nah ist
    "ply2_top": 2,
    "ply2_nitro": 1,
    "ply2_multi": 0,  # 2-Zug-Suche auch bei mehreren Gegnern
    "ply2_lambda": 1.0,
    "ply2_levels": 400,  # Suchtiefe der 2-Zug-Bewertung  # 1 = reiner Worst Case, 0 = nur 1-Zug-Wert
    "ply2_extra": 0.0,
    "trap_bonus": 300.0,
    "opp_nitro_turns": 0,
    "opp_nitro_reply": 1,
    "fast_k": 1,
    "regions_every": 6,
    "breach_factor": 1.1,  # Durchbruch, wenn Zielwert > eigener Bereich * Faktor + Zuschlag
    "breach_margin": 15,
    "breach_switch": 1.3,
    "breach_keep": 0,
    "breach_reval": 0,  # 1 = streng (schadet im 4er-Spiel), 2 = Ziel neu bewerten (ungetestet)
    "side_exit": 1,  # (4er: 76,1 % vs 75,2 % ohne) Durchbruch mit seitlichem Ausgang neben einer zerstörten Lage
    "pocket_alt": 1,  # Füll-Planer: kleine Sackgassen nicht vorzeitig befahren
    "plan_sort": 1,  # Füll-Planer: erste Schritte nach Raumgröße ordnen  # laufender Durchbruch bleibt, solange Zielwert > eigener Bereich + dies
    "exit_eff": 0.85,
    "rv_gamma": 0.7,
    "rv_need": 2,  # Zielbereich braucht mindestens Nachladezeit + so viele Felder für den Blick dahinter
    "occ_mult": 1.3,
    "opp_level": 0,  # Startebene der Gegner in der 1-Zug-Bewertung (0 = sie ziehen zuerst)
    "nitro_vor": 0,  # Gebietssuche: Gegner mit Nitro schaffen zwei Felder pro Ebene
    "nv_cap": 10,  # höchstens so viele Ebenen
    "nv_min": 5,  # erst ab so viel Ladung  # Anteil an einem Bereich, den sich Snakoplex mit Gegnern teilt (×1/(n+1))
    "border_bias": 1.5,  # Füll-Planer: Felder an dünnen Wänden zu Gegnerbereichen bevorzugen  # Abzinsung für Bereiche hinter dem Zielbereich  # erwartete Ausnutzung eines neuen Bereichs
    "exit_margin": 10,
    "exit_scan": 1500,
    "exit_every": 5,
    "exit_fresh": 60,  # Füllweg kürzer: Ausbruchsuche in jedem Tick
}

DX = (0, 1, 0, -1)
DY = (-1, 0, 1, 0)
DEAD = -1e9


class _Labels:
    """Bereichsnummer pro Feld, nur bei Bedarf per Bitboard-Flutfüllung berechnet."""

    __slots__ = ("r",)

    def __init__(self, r):
        self.r = r

    def __getitem__(self, i):
        return self.r.region_id(i)


class _Sizes:
    __slots__ = ("r",)

    def __init__(self, r):
        self.r = r

    def __getitem__(self, k):
        return self.r.masks[k].bit_count()

    def __len__(self):
        return len(self.r.masks)


class LiteRegions:
    """Ersatz für ``state.regions()``: Bereiche werden erst berechnet, wenn sie gefragt sind."""

    def __init__(self, bot, free):
        self.bot = bot
        self.free = free
        self.masks = []
        self.label = _Labels(self)
        self.sizes = _Sizes(self)

    def region_id(self, i):
        if not (self.free >> i) & 1:
            return -1
        for k, m in enumerate(self.masks):
            if (m >> i) & 1:
                return k
        self.masks.append(self.bot.flood(1 << i, self.free))
        return len(self.masks) - 1

    def mask(self, k):
        return self.masks[k]


class Snakoplex(Bot):
    name = "Snakoplex"
    author = "SupaplexOSM"

    # ------------------------------------------------------------------ Start

    def on_start(self, game):
        P = dict(PARAMS)
        self.P = P
        w, h = game.width, game.height
        self.w, self.h = w, h
        n = w * h
        self.n = n
        wrap = game.wrap
        self.wrap = wrap
        t = game.timing
        self.cooldown = max(1, int(t.get("shootCooldown", 7)))
        self.rapid_cd = max(1, int(t.get("rapidCooldown", 2)))
        self.pspeed = int(game.rules.get("projectileSpeed", 2))
        self.burst = int(game.rules.get("tripleBurst", 3))
        self.nitro_max = float(t.get("nitroMax", 0))
        # Knappheit von Nitro und Schüssen relativ zur Turnier-Einstellung (Kosten danach skalieren)
        ratio = float(t.get("nitroRecharge", 141)) / max(1.0, self.nitro_max) if self.nitro_max else 4.86
        self.nitro_scale = min(2.0, max(0.2, ratio / 4.86)) if PARAMS["scale_nitro"] else 1.0
        self.shot_scale = min(3.0, max(0.3, self.cooldown / 7.0)) if PARAMS["scale_shots"] else 1.0
        self.sd_interval = max(1, int(t.get("suddenDeathInterval", 30)))
        self.max_ring = (min(w, h) - 1) // 2

        nb = [[-1] * n for _ in range(4)]
        for i in range(n):
            x, y = i % w, i // w
            for d in range(4):
                nx, ny = x + DX[d], y + DY[d]
                if wrap:
                    nx %= w
                    ny %= h
                elif not (0 <= nx < w and 0 <= ny < h):
                    continue
                nb[d][i] = ny * w + nx
        self.nb = nb
        self.nbrs = [tuple(nb[d][i] for d in range(4) if nb[d][i] >= 0) for i in range(n)]
        nb8 = []
        for i in range(n):
            x, y = i % w, i // w
            out = []
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    if dx == 0 and dy == 0:
                        continue
                    nx, ny = x + dx, y + dy
                    if wrap:
                        nx %= w
                        ny %= h
                    elif not (0 <= nx < w and 0 <= ny < h):
                        continue
                    out.append(ny * w + nx)
            nb8.append(tuple(out))
        self.nb8 = nb8
        self.ring = [min(i % w, i // w, w - 1 - i % w, h - 1 - i // w) for i in range(n)]
        # Schachbrettfarbe für die Paritätsschranke (bei ungeraden durchlässigen Rändern ungültig)
        self.parity_ok = not wrap or (w % 2 == 0 and h % 2 == 0)
        self.color = bytearray(((i % w) + (i // w)) & 1 for i in range(n))
        full = (1 << n) - 1
        self.full = full
        colfirst = int(("0" * (w - 1) + "1") * h, 2)
        self.colfirst = colfirst
        self.collast = colfirst << (w - 1)
        self.notfirst = full ^ colfirst
        self.notlast = full ^ self.collast
        self.row0 = (1 << w) - 1
        self.xlat = bytes([49 if c == 0 else 48 for c in range(256)])
        self.xlat_trail = bytes([49 if c >= 2 else 48 for c in range(256)])
        self.xlat_nowall = bytes([48 if c == 1 else 49 for c in range(256)])

        def mask(pred):
            return int("".join("1" if pred(i) else "0" for i in range(n - 1, -1, -1)), 2)

        self.colormask = mask(lambda i: self.color[i] == 1)
        self.ringge = [mask(lambda i, k=k: self.ring[i] >= k) for k in range(self.max_ring + 2)]
        self.plan = None  # Füllweg im Endspiel
        self.boost = None
        self.threat = bytearray(n)
        self.exit = None
        self.exit_tick = -99
        self.exit_base = 0
        self.exit_tick_plan_len = 0
        self.prev_contact = False
        self.last_regions = -99
        self.breach = None  # laufender Durchbruch (a, d, k, ziel)
        self.breach_scan = -99
        self.breach_list = []
        self._bok = {}
        self._rmin = {}
        self.last_tick = -1
        self.calibrate()
        if hasattr(gc, "freeze"):
            gc.collect()
            gc.freeze()

    def calibrate(self):
        """
        Rechentempo messen (im Browser läuft Python deutlich langsamer). Auf langsamen Rechnern
        teure Zusatzsuchen abschalten, damit die Zeit für die Bewertung aller Züge reicht.
        """
        P = self.P
        f = self.full
        expand = self.expand
        best = 1e9
        for _ in range(3):
            t = time.perf_counter()
            r = 1 << (self.n // 2 + self.w // 2)
            for _ in range(60):
                r = expand(r) & f
            r.bit_count()
            best = min(best, time.perf_counter() - t)
        # auf ein 96x72-Feld umgerechnet, relativ zum Referenzrechner
        self.slow = best * (6912.0 / max(1, self.n)) / P["bench_ref"]
        self.ply2_base = P["ply2_top"]
        if self.slow > P["slow_ply2"]:
            P["ply2_top"] = 0
        if P["debug"]:
            import sys
            print("CALIB %.2fms slow=%.2f" % (best * 1000, self.slow), file=sys.stderr)

    # --------------------------------------------------------------- Hilfen

    def closed_by(self, tick):
        """Anzahl der Ringe, die am Ende von ``tick`` geschlossen sind."""
        sd = self.sd
        if not sd.enabled or sd.next_ring_tick < 0:
            return 0
        c = sd.closed_rings
        if tick >= sd.next_ring_tick:
            c += (tick - sd.next_ring_tick) // self.sd_interval + 1
        return min(c, self.max_ring + 1)

    def can_fire(self, s):
        """Kann die Schlange in diesem Tick schießen? (Nachladezeit wird vor dem Schuss heruntergezählt.)"""
        return s.burst_left == 0 and s.shoot_cooldown <= 1

    def shot_effect(self, cells, start, d, heavy, heads_enemy, shielded_heads):
        """
        Wirkung eines Schusses ab ``start`` in Richtung ``d`` im ersten Tick (``pspeed`` Felder).
        Gibt (zerstörte Felder, Explosionszentrum oder -1, Endfeld/-1 wenn weiterfliegend, Flugfelder) zurück.
        """
        nb = self.nb[d]
        nb8 = self.nb8
        cur = start
        passed = []
        for _ in range(self.pspeed):
            j = nb[cur]
            if j < 0:
                return (), -1, cur, passed
            if j in heads_enemy:
                if heavy and j not in shielded_heads:
                    return self._blast(cells, j, heads_enemy), j, j, passed
                return (), -1, j, passed
            c = cells[j]
            if c == 1:
                return (), -1, j, passed
            if c == 0:
                if heavy:
                    for k in nb8[j]:
                        if k in heads_enemy and k not in shielded_heads:
                            return self._blast(cells, j, heads_enemy), j, j, passed
                passed.append(j)
                cur = j
                continue
            destroyed = [j]
            if heavy:
                destroyed += self._blast(cells, j, heads_enemy)
                return destroyed, j, j, passed
            return destroyed, -1, j, passed
        return (), -1, -1, passed

    def _blast(self, cells, c, heads_enemy):
        return [k for k in self.nb8[c] if cells[k] >= 2 and k not in heads_enemy]

    # ------------------------------------------------------------ Gebietssuche

    def fill_estimate(self, par, start):
        """Obergrenze für einen Weg durch den Bereich (Schachbrett-Parität)."""
        if not self.parity_ok:
            return par[0] + par[1]
        c = self.color[start]
        a = par[1 - c]  # Felder der anderen Farbe kommen zuerst
        b = par[c]
        return 2 * b + 1 if a > b else 2 * a

    # --------------------------------------------------------------- Zug

    def on_tick(self, state):
        t0 = time.perf_counter()
        self.t0 = t0
        P = self.P
        ts = P.get("tscale", 1.0)
        left = None
        tl = getattr(state, "time_left_ms", None)
        if tl is not None and getattr(state, "deadline", None) is not None:
            left = tl() / 1000.0 - P["tb_margin"]
            if P["tb_max"] > 0:
                left = min(left, P["tb_max"])
            left = max(left, 0.0005)
        if left is None:  # kein Budget vom Spiel: feste Grenzen wie bisher
            ev, hd, eg = P["budget"], P["hard"], P["eg_budget"]
            if self.slow > P["slow_ply2"]:
                P["ply2_top"] = 0
        else:
            ev, hd, eg = left * P["tb_eval"], left * P["tb_hard"], left * P["tb_eg"]
            # 2-Zug-Suche nur, wenn das Budget auf diesem Rechner dafür reicht
            P["ply2_top"] = self.ply2_base if ev * ts / max(self.slow, 0.05) >= P["ply2_min"] else 0
        self.deadline = t0 + ev * ts
        self.hard = t0 + hd * ts
        self.eg_deadline = t0 + eg * ts
        self.marks = []
        prof = self.P.get("prof")
        if prof:
            if not hasattr(self, "_prof"):
                import cProfile
                self._prof = cProfile.Profile()
            self._prof.enable()
        try:
            return self.decide(state)
        except Exception:  # Sicherheitsnetz: niemals wegen eines Fehlers geradeaus in die Wand
            if self.P["debug"]:
                import sys
                import traceback
                traceback.print_exc(file=sys.stderr)
            return self.panic(state)
        finally:
            if prof:
                self._prof.disable()
            if self.P["debug"]:
                el = time.perf_counter() - t0
                if el > 0.008:
                    import sys
                    print("SLOW %.1fms T%d %s" % (el * 1000, state.tick, " ".join("%s=%.1f" % (k, (v - t0) * 1000) for k, v in self.marks)), file=sys.stderr)

    def on_end(self, result):
        if self.P["debug"]:
            import sys
            print("END rank %s ticks %s sep %s duel %s" % (result.get("rank"), result.get("survived_ticks"), getattr(self, "_sep_info", None), getattr(self, "_duel_info", None)), file=sys.stderr)
        prof = self.P.get("prof")
        if prof and hasattr(self, "_prof"):
            import pstats
            self._prof.dump_stats(prof + ".%d" % id(self))

    def mark(self, name):
        if self.P["debug"]:
            self.marks.append((name, time.perf_counter()))

    def panic(self, state):
        """
        Notfall (keine Kandidaten oder Fehler): befahrbares Feld mit dem meisten Platz; ein Feld, auf das
        auch ein ungeschützter Gegnerkopf kann, ist besser als Wand/Spur. Sonst geradeaus schießen.
        """
        me = state.me
        best = None
        best_v = -1
        heads = {(o.x, o.y) for o in state.opponents}
        for turn in (0, -1, 1):
            p = me.next_head(turn)
            if p in heads or not state.can_enter(*p):
                continue
            try:
                v = state.flood_fill(p, limit=40)
            except Exception:
                v = 0
            if v > best_v:
                best_v = v
                best = turn
        if best is not None:
            return Action(best)
        return Action(0, shoot=True)

    def decide(self, state):
        P = self.P
        if P["debug"] >= 2:
            import sys
            print(f"#TICK {state.tick}#", file=sys.stderr)
        w = self.w
        me = state.me
        self.tick = state.tick
        self.sd = state.sudden_death
        cells = state.cells
        nb = self.nb
        h = me.y * w + me.x
        self.head = h
        opps = state.opponents
        self.free_now = None
        self._rv = {}
        self.cur_opps = opps
        self.cur_me = me
        self.cur_cells = cells
        opp_heads = [o.y * w + o.x for o in opps]
        heads_enemy = set(opp_heads)
        shielded_heads = {o.y * w + o.x for o in opps if o.effects.shield > 0}
        # Sudden Death nur prüfen, wenn er in Reichweite der Suche liegt
        sd = self.sd
        self.sd_relevant = sd.enabled and sd.next_ring_tick >= 0 and sd.next_ring_tick - state.tick < 400


        # ---- Gefahrenfelder der Gegner für den nächsten Tick
        head1 = {}  # Feld -> Strafe (Gegnerkopf kann dort im ersten Schritt sein)
        head2 = {}  # zweiter Schritt (Nitro)
        for o in opps:
            oi = o.y * w + o.x
            pen = P["headon_shield"] if o.effects.shield > 0 else P["headon"]
            nitro_ok = o.nitro_active or o.nitro >= 1
            for t in (-1, 0, 1):
                d = (o.dir + t) % 4
                j = nb[d][oi]
                if j < 0 or (cells[j] == 1):
                    continue
                if cells[j] >= 2 and o.effects.shield <= 0:
                    continue
                head1[j] = max(head1.get(j, 0), pen)
                if nitro_ok:
                    k = nb[d][j]
                    if k >= 0 and (cells[k] == 0 or o.effects.shield > 0):
                        head2[k] = max(head2.get(k, 0), pen * 0.6)

        self.mark("pre")
        heavy_cross1, heavy_zone2, heavy_lane = self.heavy_threats(state, cells, opps, heads_enemy)
        if P["tl_more"]:
            self.timeline_more(state, cells, opps)

        # ---- Kandidaten
        my_shield = me.effects.shield > 0
        my_heavy = me.effects.heavy > 0
        fire_ok = self.can_fire(me)
        forced = me.burst_left > 0
        nitro_ok = me.nitro_active or me.nitro >= 1
        speeds = (1, 2) if nitro_ok else (1,)
        cands = []
        closed_next = self.closed_by(state.tick + 1)
        for t in (0, -1, 1):
            d = (me.dir + t) % 4
            for shoot in ((False, True) if fire_ok and not forced else (forced,)):
                destroyed = ()
                center = -1
                if shoot:
                    destroyed, center, _, _ = self.shot_effect(cells, h, d, my_heavy, heads_enemy, shielded_heads)
                    if not destroyed and not forced and center < 0:
                        continue  # trifft im ersten Tick nichts: wie ohne Schuss
                for sp in speeds:
                    path = []
                    cur = h
                    ok = True
                    for _ in range(sp):
                        j = nb[d][cur]
                        if j < 0:
                            ok = False
                            break
                        c = cells[j]
                        if c == 1:
                            ok = False
                            break
                        if c >= 2 and not my_shield and j not in destroyed:
                            ok = False
                            break
                        if j in heads_enemy and not my_shield:
                            ok = False
                            break
                        path.append(j)
                        cur = j
                    if not ok:
                        continue
                    # Nicht ins Kreuzfeuer eines Heavy-Projektils fahren
                    if any(j in heavy_cross1 for j in path) and not my_shield:
                        continue
                    pend = path[-1]
                    if self.ring[pend] < closed_next:
                        continue
                    cands.append([t, sp, shoot, path, destroyed, center])
        if not cands:
            return self.panic(state)
        if self.heavy_tl is not None and not my_shield and P["heavy_esc"]:
            # Fliegenden Heavy-Projektilen unbedingt ausweichen: nur Züge mit Ausweichweg (falls es welche gibt)
            fm = self.free_mask(cells)
            self.free_now = fm
            surv = []
            for c in cands:
                fc = fm
                for j in c[4]:
                    fc |= 1 << j
                for j in c[3]:
                    fc &= ~(1 << j)
                surv.append(self.heavy_escape(c[3][-1], fc, self.nit_left(me, c)))
            # nur die Züge mit der längsten sicheren Überlebenszeit
            top = max(surv)
            cands = [c for c, v in zip(cands, surv) if v >= top]

        if P["haz_order"]:
            # Zeitnot-Schutz: die Bewertung läuft in dieser Reihenfolge und bricht bei knapper Zeit ab.
            # Deshalb zuerst die ungefährlichsten Züge (billige Gefahrenprüfung für alle Züge).
            if self.free_now is None:
                self.free_now = self.free_mask(cells)
            fm = self.free_now
            for c in cands:
                c.append(self.hazard(c, fm, head1, head2, heavy_zone2, heavy_lane, my_shield))
            cands.sort(key=lambda c: (c[6] // 100, c[1], c[2]))
            for c in cands:
                c.pop()

        self.mark("cands")
        # ---- Endspiel? (kein Gegner erreicht meinen Bereich)
        # Die Bereichsaufteilung ist teuer; im Kampf reicht sie alle paar Ticks.
        separated = False
        reg = None
        mine = set()
        if (not self.prev_contact or self.breach is not None or self.plan is not None
                or state.tick - self.last_regions >= P["regions_every"]):
            self.last_regions = state.tick
            if self.free_now is None:
                self.free_now = self.free_mask(cells)
            reg = LiteRegions(self, self.free_now)
            lab = reg.label
            mine = {lab[j] for j in self.nbrs[h] if lab[j] >= 0}
            separated = bool(mine)
            for oi in opp_heads:
                for j in self.nbrs[oi]:
                    if lab[j] >= 0 and lab[j] in mine:
                        separated = False
                        break
                if not separated:
                    break
            self.mark("regions")
        if P["debug"] and len(opp_heads) == 1 and not getattr(self, "_duel_logged", False) and reg is not None:
            self._duel_logged = True
            myr = sum(reg.sizes[r] for r in mine)
            oppr = sum(reg.sizes[r] for r in {lab[j] for j in self.nbrs[opp_heads[0]] if lab[j] >= 0})
            self._duel_info = (state.tick, separated, myr, oppr)
        if separated and P["debug"] and not getattr(self, "_sep_logged", False):
            self._sep_logged = True
            myr = sum(reg.sizes[r] for r in mine)
            oppr = [sum(reg.sizes[r] for r in {lab[j] for j in self.nbrs[oi] if lab[j] >= 0}) for oi in opp_heads]
            self._sep_info = (state.tick, myr, oppr)
        if self.breach is not None:
            mv = self.continue_breach(state, cells, cands)
            if mv is not None:
                return mv
        if separated:
            mv = self.breach_move(state, cells, cands, reg, mine, opp_heads)
            self.mark("breach")
            if P["debug"] >= 2:
                import sys
                print(f"T{state.tick} BREACH {self.breach} -> {mv}", file=sys.stderr)
            if mv is not None:
                self.plan = None
                return mv
        else:
            self.breach = None
        if separated and not self.sd_relevant and not my_shield:
            mv = self.endgame(state, cells, cands, reg)
            self.mark("endgame")
            if mv is not None:
                return mv
        else:
            self.plan = None

        # ---- Bewertung (Bitboard-Voronoi, 1 Zug; danach 2 Züge gegen den nächsten Gegner)
        n_opp = len(opp_heads)
        free = self.free_now if self.free_now is not None else self.free_mask(cells)
        self.free = free
        my_drill = me.effects.shield > 2 and P["shield_drill"]
        if P["porous"] or my_drill:
            tm = int(bytes(cells).translate(self.xlat_trail)[::-1], 2)
            for oi in opp_heads:
                tm &= ~(1 << oi)
            self.trail = tm & ~(1 << h)
        opp_bits = [1 << oi for oi in opp_heads]
        if P["nitro_vor"]:
            self.boost = [0] + [int(min(o.nitro, P["nv_cap"])) if (o.nitro_active or o.nitro >= P["nv_min"]) else 0
                                for o in opps]
        else:
            self.boost = None
        item_bits = [(1 << (e.y * w + e.x), e) for e in state.items]
        cands.sort(key=lambda c: (c[1], c[2]))
        est = 0.0
        scored = []
        for c in cands:
            now = time.perf_counter()
            if scored and now + est > self.deadline:
                break
            t, sp, shoot, path, destroyed, center = c
            f = free
            for j in destroyed:
                f |= 1 << j
            for j in path:
                f &= ~(1 << j)
            pend = path[-1]
            srcs = [(0, 1, 1 << pend)] + [(k + 1, P["opp_level"], b) for k, b in enumerate(opp_bits)]
            res = self.vor(f, srcs, item_bits, None, 1 if my_drill else 0, me.effects.shield - 1)
            if res[3] == 2 and scored:
                break
            terr = self.terr_score(res, pend, n_opp)
            doom = 0.0
            dn = P["doom_n"]
            if res[0][0] < dn:
                # Tasche, die ich verlassen muss, bevor ein Schuss bereit ist = sicherer Tod: schlechter
                # als jedes (nur mögliche) Frontalrisiko mit einem ungeschützten Gegner.
                reach = self.flood_cap(self.expand(1 << pend) & f, f, dn)
                if reach < dn:
                    if shoot and not forced and P["doom_shot"]:
                        # nach diesem Schuss beginnt die Nachladezeit von vorn (Schussreserve)
                        ready = self.rapid_cd if me.effects.rapid > 1 else self.cooldown
                    elif me.burst_left == 0:
                        ready = me.shoot_cooldown - 1
                    else:
                        ready = 99
                    if ready > reach:
                        doom = P["doom"] * (dn - reach)
            if P["exit_pen"] and res[0][0] < P["exit_n"] and n_opp and not my_shield:
                # Notausgang: kleines eigenes Gebiet ohne Durchbruchslinie (Anlauf + Nachladezeit) = Falle
                if not self.has_exit(self.last_mine, f, cells, shoot and not forced, me):
                    doom += P["exit_pen"] * (P["exit_n"] - res[0][0]) / P["exit_n"]
            if self.heavy_tl is not None and not my_shield and P["heavy_esc"]:
                hz = P["heavy_horizon"]
                sv = self.heavy_escape(pend, f, self.nit_left(me, c))
                if sv < hz:
                    doom += P["heavy_esc"] * (hz - sv) / hz
            # (als Teil von ``extra``, damit die 2-Zug-Suche die Strafe behält)
            extra = self.side_score(c, f, res, head1, head2, heavy_zone2, heavy_lane, my_shield, forced, me, item_bits) - doom
            c.append(terr + extra)
            c.append(res[2] or res[3])
            c.append(f)
            c.append(extra)
            scored.append(c)
            self.mark("c%d%d%d" % (t, sp, shoot))
            est = max(est, time.perf_counter() - now)
        scored.sort(key=lambda c: -c[6])
        best = scored[0] if scored else cands[0]
        # 2 Züge: der nächste Gegner antwortet bestmöglich (für ihn) auf meinen Zug
        tgt = None
        if n_opp and scored and best[7] and (n_opp == 1 or P["ply2_multi"]):
            dmin = 10 ** 9
            for o in opps:
                dd = self.dist(h, o.y * w + o.x)
                if dd < dmin:
                    dmin = dd
                    tgt = o
            if dmin > P["ply2_dist"]:
                tgt = None
        if tgt is not None:
            replies = self.opp_moves(tgt, cells)
            ti = opps.index(tgt) + 1
            others = [(k + 1, 0, b) for k, b in enumerate(opp_bits) if k + 1 != ti]
            best2 = None
            best2_score = DEAD
            est = 0.0
            per = (time.perf_counter() - self.t0) / max(1, len(scored) + 1)
            guess = per * len(replies)
            pool = scored if P["ply2_nitro"] else [c for c in scored if c[1] == 1 or c is scored[0]]
            for c in pool[: P["ply2_top"]]:
                now = time.perf_counter()
                if best2 is not None:
                    if now + est > self.deadline + P["ply2_extra"]:
                        break
                elif now + guess > self.hard - 0.001:
                    break
                t, sp, shoot, path, destroyed, center = c[:6]
                f = c[8]
                pend = path[-1]
                pset = set(path)
                worst = None
                bad = False
                for rp in replies:
                    if rp[-1] == path[0] or (sp == 2 and rp[0] == path[1]) or any(j in pset for j in rp):
                        continue  # Zusammenstoß: über die Kopf-Strafen bewertet
                    f2 = f
                    for j in rp:
                        f2 &= ~(1 << j)
                    srcs = [(0, 1, 1 << pend), (ti, 1, 1 << rp[-1])] + others
                    res = self.vor(f2, srcs, item_bits, None, 1 if my_drill else 0, me.effects.shield - 1, P["ply2_levels"])
                    if res[3] == 2:
                        bad = True
                        break
                    sc = self.terr_score(res, pend, n_opp)
                    if worst is None or sc < worst:
                        worst = sc
                if bad:
                    break
                if worst is None:
                    worst = c[6] - c[9] + P["trap_bonus"]  # Gegner hat keinen freien Zug
                s1 = c[6] - c[9]
                total = s1 + P["ply2_lambda"] * (worst - s1) + c[9]
                c.append(total)
                if P["debug"] >= 2:
                    import sys
                    print(f"   ply2 {t},{sp},{shoot}: s1 {s1:.0f} worst {worst:.0f} total {total:.0f}", file=sys.stderr)
                est = max(est, time.perf_counter() - now)
                if total > best2_score:
                    best2_score = total
                    best2 = c
            if best2 is not None:
                best = best2
            self.mark("ply2")
        self.prev_contact = best[7] if len(best) > 7 else True
        if P["debug"] >= 2:
            import sys
            print(f"T{state.tick} sep={separated} breach={self.breach}", file=sys.stderr)
            for c in cands:
                print(f"  turn {c[0]} sp {c[1]} shoot {c[2]} path {c[3]} score {c[6] if len(c) > 6 else None}", file=sys.stderr)
        t, sp, shoot, path, destroyed, center = best[:6]
        if not shoot and fire_ok and my_heavy:
            shoot = self.heavy_attack(state, cells, (me.dir + t) % 4, heads_enemy, shielded_heads, opps)
        nitro = None
        if sp == 2 and not me.nitro_active:
            nitro = True
        elif sp == 1 and me.nitro_active:
            nitro = False
        return Action(t, shoot=bool(shoot), nitro=nitro)

    # ------------------------------------------------------------ Bitboards

    def expand(self, f):
        w = self.w
        if self.wrap:
            sh = self.n - w
            return (((f & self.notlast) << 1) | ((f & self.collast) >> (w - 1)) | ((f & self.notfirst) >> 1)
                    | ((f & self.colfirst) << (w - 1)) | ((f << w) & self.full) | (f >> sh) | (f >> w)
                    | ((f & self.row0) << sh))
        return ((f & self.notlast) << 1) | ((f & self.notfirst) >> 1) | ((f << w) & self.full) | (f >> w)

    def flood(self, start, free):
        """Zusammenhängender Bereich freier Felder ab ``start`` (Bitboard)."""
        r = start & free
        expand = self.expand
        while True:
            nr = (r | expand(r)) & free
            if nr == r:
                return r
            r = nr

    def flood_cap(self, start, free, cap):
        """Größe des Bereichs ab ``start``, höchstens bis ``cap`` gezählt."""
        r = start & free
        expand = self.expand
        while True:
            n = r.bit_count()
            if n >= cap:
                return n
            nr = (r | expand(r)) & free
            if nr == r:
                return n
            r = nr

    def free_mask(self, cells):
        """Bitmaske der freien Felder (Bit i = Feld i)."""
        return int(bytes(cells).translate(self.xlat)[::-1], 2)

    def vor(self, free, srcs, item_bits, porous=None, my_porous=0, my_cap=0, maxl=None):
        if (len(srcs) == 2 and not my_porous and not (self.P["porous"] if porous is None else porous)
                and not self.wrap and srcs[0][0] == 0):
            return self.vor2(free, srcs, item_bits, maxl)
        if (not my_porous and not (self.P["porous"] if porous is None else porous) and not self.wrap
                and srcs[0][0] == 0 and self.P["fast_k"]):
            return self.vor_k(free, srcs, item_bits, maxl)
        return self.vor_n(free, srcs, item_bits, porous, my_porous, my_cap, maxl)

    def vor2(self, free, srcs, item_bits, maxl=None):
        """Schnelle Voronoi-Variante für genau zwei Schlangen (ich + ein Gegner), ohne durchlässige Ränder."""
        full = self.full
        nf, nl = self.notfirst, self.notlast
        w = self.w
        ma, la = srcs[0][2], srcs[0][1]
        mb, lb = srcs[1][2], srcs[1][1]
        boost_b = self.boost[srcs[1][0]] if self.boost else 0
        if boost_b:
            boost_b += lb
        fa = fb = 0
        ca = cb = occb = 0
        un = free
        contact = False
        trunc = False
        sd = self.sd_relevant
        tick = self.tick
        ringge = self.ringge
        closed_by = self.closed_by
        if maxl is None:
            maxl = self.P["max_levels"]
        hard = self.hard
        perf = time.perf_counter
        my_levels = []
        level = 0
        while True:
            if level == la:
                fa |= ma
            if level == lb:
                fb |= mb
            if level >= maxl:
                trunc = True
                break
            l1 = level + 1
            unl = un & ringge[closed_by(tick + l1)] if sd else un
            if fa:
                ea = ((fa & nl) << 1) | ((fa & nf) >> 1) | ((fa << w) & full) | (fa >> w)
                if not contact and ea & occb:
                    contact = True
                na = ea & unl
            else:
                na = 0
            if fb:
                nb_ = (((fb & nl) << 1) | ((fb & nf) >> 1) | ((fb << w) & full) | (fb >> w)) & unl
                if level < boost_b and nb_:
                    # Gegner mit Nitro: zweiter Schritt in derselben Ebene
                    nb_ |= (((nb_ & nl) << 1) | ((nb_ & nf) >> 1) | ((nb_ << w) & full) | (nb_ >> w)) & unl & ~na
            else:
                nb_ = 0
            if not (na | nb_) and level >= la and level >= lb:
                break
            dup = na & nb_
            un &= ~(na | nb_)
            if dup:
                contact = True
                na &= ~dup
                nb_ &= ~dup
            fa = na
            fb = nb_
            ca |= na
            cb |= nb_
            occb |= nb_ | dup
            my_levels.append(na)
            level = l1
            if level & 7 == 0 and perf() > hard:
                trunc = 2
                break
        na_cnt = ca.bit_count()
        c1 = (ca & self.colormask).bit_count()
        exl = {}
        for b, e in item_bits:
            if ca & b:
                for lv, m in enumerate(my_levels):
                    if m & b:
                        exl[e.id] = lv + 1
                        break
        self.last_mine = ca
        return [na_cnt, cb.bit_count()], [na_cnt - c1, c1], contact, trunc, exl

    def vor_k(self, free, srcs, item_bits, maxl=None):
        """Schnelle Voronoi-Variante für beliebig viele Schlangen (ohne durchlässige Ränder)."""
        full = self.full
        nf, nl = self.notfirst, self.notlast
        w = self.w
        k = 1 + max(s[0] for s in srcs)
        starts = {}
        for slot, lv, m in srcs:
            starts.setdefault(lv, []).append((slot, m))
        last_start = max(starts)
        fr = [0] * k
        claim = [0] * k
        un = free
        contact = False
        trunc = False
        occ_o = 0
        sd = self.sd_relevant
        tick = self.tick
        ringge = self.ringge
        closed_by = self.closed_by
        if maxl is None:
            maxl = self.P["max_levels"]
        hard = self.hard
        perf = time.perf_counter
        my_levels = []
        rng = range(1, k)
        level = 0
        while True:
            st = starts.get(level)
            if st:
                for slot, m in st:
                    fr[slot] |= m
            if level >= maxl:
                trunc = True
                break
            l1 = level + 1
            unl = un & ringge[closed_by(tick + l1)] if sd else un
            f = fr[0]
            if f:
                e = ((f & nl) << 1) | ((f & nf) >> 1) | ((f << w) & full) | (f >> w)
                if not contact and e & occ_o:
                    contact = True
                n0 = e & unl
            else:
                n0 = 0
            seen = n0
            dup = 0
            news = [n0]
            for o in rng:
                f = fr[o]
                if f:
                    n = (((f & nl) << 1) | ((f & nf) >> 1) | ((f << w) & full) | (f >> w)) & unl
                    dup |= seen & n
                    seen |= n
                else:
                    n = 0
                news.append(n)
            if not seen and level >= last_start:
                break
            un &= ~seen
            if dup:
                if n0 & dup:
                    contact = True
                nd = ~dup
                for o in range(k):
                    n = news[o]
                    if o:
                        occ_o |= n
                    n &= nd
                    fr[o] = n
                    claim[o] |= n
            else:
                for o in range(k):
                    n = news[o]
                    if o:
                        occ_o |= n
                    fr[o] = n
                    claim[o] |= n
            my_levels.append(fr[0])
            level = l1
            if level & 7 == 0 and perf() > hard:
                trunc = 2
                break
        cnt = [c.bit_count() for c in claim]
        mine = claim[0]
        c1 = (mine & self.colormask).bit_count()
        exl = {}
        for b, e in item_bits:
            if mine & b:
                for lv, m in enumerate(my_levels):
                    if m & b:
                        exl[e.id] = lv + 1
                        break
        self.last_mine = mine
        return cnt, [cnt[0] - c1, c1], contact, trunc, exl

    def vor_n(self, free, srcs, item_bits, porous=None, my_porous=0, my_cap=0, maxl=None):
        """
        Voronoi auf Bitboards. ``srcs``: (slot, startebene, bits); Slot 0 bin ich.

        Poröse Wände: Spurfelder sind (für alle) nach ``porous`` Ebenen Verzögerung passierbar –
        man kann sie durchschießen. Felder, die ich nur durch Wände erreiche, zählen zum Gebiet,
        aber nicht zum direkt nutzbaren Platz (``par``) und nicht als Kontakt.

        Gibt (counts, parität[2] direkt, kontakt, abgeschnitten, extra_ebenen) zurück.
        """
        full = self.full
        nf, nl = self.notfirst, self.notlast
        w = self.w
        wrap = self.wrap
        if wrap:
            cf, cl, r0, sh = self.colfirst, self.collast, self.row0, self.n - w
        D = self.P["porous"] if porous is None else porous
        Dm = my_porous or D
        tr_all = self.trail if (D or Dm) else 0
        k = 1 + max(s[0] for s in srcs)
        fr = [0] * k  # Front (für mich: Teil hinter Wänden)
        frd = 0  # meine direkte Front
        claim = [0] * k
        claimd = 0
        tseen = [0] * k
        sched = [dict() for _ in range(k)] if (D or Dm) else None
        un = free
        contact = False
        occ_o = 0
        level = 0
        pending = len(srcs)
        trunc = False
        sd = self.sd_relevant
        tick = self.tick
        ringge = self.ringge
        if maxl is None:
            maxl = self.P["max_levels"]
        hard = self.hard
        my_levels = []
        nsched = 0

        def expand(f):
            if wrap:
                return (((f & nl) << 1) | ((f & cl) >> (w - 1)) | ((f & nf) >> 1) | ((f & cf) << (w - 1))
                        | ((f << w) & full) | (f >> sh) | (f >> w) | ((f & r0) << sh))
            return ((f & nl) << 1) | ((f & nf) >> 1) | ((f << w) & full) | (f >> w)

        while True:
            for s in srcs:
                if s[1] == level:
                    if s[0] == 0:
                        frd |= s[2]
                    else:
                        fr[s[0]] |= s[2]
                    pending -= 1
            if nsched:
                for o in range(k):
                    m = sched[o].pop(level, 0)
                    if m:
                        fr[o] |= m
                        nsched -= 1
            if level >= maxl:
                trunc = True
                break
            l1 = level + 1
            unl = un & ringge[self.closed_by(tick + l1)] if sd else un
            seen = 0
            dup = 0
            new = [0] * k
            nd = 0
            for o in range(k):
                f = fr[o]
                if o == 0:
                    if not frd:
                        ed = 0
                    elif wrap:
                        ed = expand(frd)
                    else:
                        ed = ((frd & nl) << 1) | ((frd & nf) >> 1) | ((frd << w) & full) | (frd >> w)
                    if not contact and ed & occ_o:
                        contact = True
                    nd = ed & unl
                    if not f:
                        e = 0
                    elif wrap:
                        e = expand(f)
                    else:
                        e = ((f & nl) << 1) | ((f & nf) >> 1) | ((f << w) & full) | (f >> w)
                    n = (e & unl) | nd
                    if Dm and (not my_cap or level < my_cap):
                        t = (ed | e) & tr_all & ~tseen[0]
                        if t:
                            tseen[0] |= t
                            sched[0][level + Dm] = sched[0].get(level + Dm, 0) | t
                            nsched += 1
                else:
                    if not f:
                        continue
                    if wrap:
                        e = expand(f)
                    else:
                        e = ((f & nl) << 1) | ((f & nf) >> 1) | ((f << w) & full) | (f >> w)
                    n = e & unl
                    if D:
                        t = e & tr_all & ~tseen[o]
                        if t:
                            tseen[o] |= t
                            sched[o][level + D] = sched[o].get(level + D, 0) | t
                            nsched += 1
                dup |= seen & n
                seen |= n
                new[o] = n
            if not seen and pending <= 0 and not nsched:
                break
            un &= ~seen
            if dup:
                if nd & dup:
                    contact = True
                nd &= ~dup
            frd = nd
            claimd |= nd
            for o in range(k):
                n = new[o]
                if dup:
                    n &= ~dup
                if o == 0:
                    n &= ~nd
                fr[o] = n
                claim[o] |= n
                if o:
                    occ_o |= new[o]
            my_levels.append(nd | fr[0])
            level = l1
            if level & 7 == 0 and time.perf_counter() > hard:
                trunc = 2  # Zeit abgelaufen: Ergebnis unbrauchbar
                break
        claim[0] |= claimd
        cnt = [c.bit_count() for c in claim]
        nd_cnt = claimd.bit_count()
        c1 = (claimd & self.colormask).bit_count()
        par = [nd_cnt - c1, c1]
        mine = claim[0]
        self.last_mine = mine
        exl = {}
        for b, e in item_bits:
            if claimd & b:
                for lv, m in enumerate(my_levels):
                    if m & b:
                        exl[e.id] = lv + 1
                        break
        return cnt, par, contact, trunc, exl

    def terr_score(self, res, pend, n_opp):
        """Raumwert eines Zugs aus dem Voronoi-Ergebnis."""
        P = self.P
        cnt, par, contact, trunc, _ = res
        mine_t = cnt[0]
        opp_t = cnt[1:]
        if n_opp:
            ow = P["opp_weight"] if n_opp > 1 else P["opp_weight_duel"]
            opp_val = sum(opp_t) / n_opp if n_opp > 1 else opp_t[0]
        else:
            ow = 0.0
            opp_val = 0
        if not contact and not trunc:
            space = self.fill_estimate(par, pend)
            score = space - ow * opp_val
            if n_opp == 1:
                score += P["sep_win"] if space > opp_val + 5 else -P["sep_win"]
        else:
            space = mine_t
            if P["contact_parity"]:
                space = min(mine_t, self.fill_estimate(par, pend))
            score = space - ow * opp_val
        if space < P["small_space"]:
            score -= (P["small_space"] - space) * 20
        if space == 0:
            score -= 1e6
        return score

    def hazard(self, c, fm, head1, head2, heavy_zone2, heavy_lane, my_shield):
        """Billige Gefahrenschätzung eines Zugs (nur für die Reihenfolge der Bewertung)."""
        P = self.P
        t, sp, shoot, path, destroyed, center = c[:6]
        pend = path[-1]
        z = 0.0
        for j in path:
            z += head1.get(j, 0)
        if sp == 2:
            z += head2.get(path[1], 0)
        if not my_shield:
            pot1 = self.heavy_pot1
            if pot1:
                for j in path:
                    if j in pot1:
                        z += pot1[j]
                        break
            z += heavy_zone2.get(pend, 0) + heavy_lane.get(pend, 0)
            for o in self.cur_opps:
                if o.effects.shield > 1:
                    dd = self.dist(pend, o.y * self.w + o.x)
                    rr = P["sh_r"] + (1 if (o.nitro_active or o.nitro >= 1) else 0)
                    if dd <= rr and o.effects.shield * 2 >= dd:
                        z += P["sh_pen"] * (rr + 1 - dd)
        f = fm
        for j in destroyed:
            f |= 1 << j
        for j in path:
            f &= ~(1 << j)
        cap = P["haz_space"]
        n = self.flood_cap(self.expand(1 << pend) & f, f, cap)
        if n < cap:
            z += 100.0 * (cap - n)
            dn = P["doom_n"]
            if n < dn:
                # wie die doom-Strafe: winzige Tasche, aus der kein Schuss rechtzeitig herausführt
                me = self.cur_me
                if shoot and me.burst_left == 0:
                    ready = self.rapid_cd if me.effects.rapid > 1 else self.cooldown
                elif me.burst_left == 0:
                    ready = me.shoot_cooldown - 1
                else:
                    ready = 99
                if ready > n:
                    z += P["doom"] * (dn - n)
        return z

    def side_score(self, c, f, res, head1, head2, heavy_zone2, heavy_lane, my_shield, forced, me, item_bits):
        """Gefahren, Wandkontakt, Items, Nitro- und Schusskosten eines Zugs."""
        P = self.P
        t, sp, shoot, path, destroyed, center = c[:6]
        pend = path[-1]
        score = 0.0
        for j in path:
            if j in head1:
                score -= head1[j]
        if sp == 2 and path[1] in head2:
            score -= head2[path[1]]
        if not my_shield:
            pot1 = self.heavy_pot1
            if pot1:
                for j in path:
                    if j in pot1:
                        score -= pot1[j]
                        break
            if pend in heavy_zone2:
                score -= heavy_zone2[pend]
            if pend in heavy_lane:
                score -= heavy_lane[pend]
        if P["sh_pen"] and not my_shield:
            # Gegnern mit Schild (fahren durch Spuren, überleben den Frontalzusammenstoß) Abstand halten
            for o in self.cur_opps:
                if o.effects.shield <= 1:
                    continue
                dd = self.dist(pend, o.y * self.w + o.x)
                rr = P["sh_r"] + (1 if (o.nitro_active or o.nitro >= 1) else 0)
                if dd <= rr and o.effects.shield * 2 >= dd:
                    score -= P["sh_pen"] * (rr + 1 - dd)
        if P["edge_pen"] and not self.wrap and self.cur_opps and res[2]:
            # Kartenrand bei Gegner in der Nähe: nur eine Ausweichrichtung, leicht einzuklemmen
            rg = self.ring[pend]
            if rg <= 1:
                dmin = min(self.dist(pend, o.y * self.w + o.x) for o in self.cur_opps)
                ed = P["edge_d"]
                if dmin <= ed:
                    score -= P["edge_pen"] * (ed + 1 - dmin) / ed * (1.0 if rg == 0 else 0.5)
        hug = 0
        for j in self.nbrs[pend]:
            if not (f >> j) & 1:
                hug += 1
        score += (P["hug"] if len(self.cur_opps) == 1 else P["hug_multi"]) * (hug - 1)
        if P["gap_pen"]:
            # Ein Feld Abstand zu einer Wand lässt einen schmalen Korridor zurück, der kaum nutzbar ist.
            d = (me.dir + t) % 4
            nb = self.nb
            gaps = 0
            for side in ((d + 1) % 4, (d + 3) % 4):
                a = nb[side][pend]
                if a >= 0 and (f >> a) & 1:
                    b = nb[side][a]
                    if b < 0 or not (f >> b) & 1:
                        gaps += 1
            score -= P["gap_pen"] * gaps
        exl = res[4]
        if exl:
            rng = P["item_range"]
            best = 0.0
            for _, e in item_bits:
                lv = exl.get(e.id)
                if lv is not None and lv <= rng and lv <= e.ttl:
                    val = P.get("ex_" + e.type, 20.0) * (1.0 - lv / (rng + 1.0))
                    if val > best:
                        best = val
            score += best
        if me.effects.heavy > 3 and me.shoot_cooldown <= 3 and me.burst_left == 0 and self.cur_opps:
            d = (me.dir + t) % 4
            score += P["heavy_aim"] * self.heavy_aim(pend, d, self.cur_opps, self.cur_cells)
        if sp == 2:
            score -= (P["nitro_keep"] if me.nitro_active else P["nitro_start"]) * self.nitro_scale
        if shoot and not forced:
            score -= P["shot_cost"] * self.shot_scale
        return score

    def dist(self, a, b):
        w, hh = self.w, self.h
        dx = abs(a % w - b % w)
        dy = abs(a // w - b // w)
        if self.wrap:
            dx = min(dx, w - dx)
            dy = min(dy, hh - dy)
        return dx + dy

    def opp_moves(self, o, cells):
        """Mögliche Züge eines Gegners: Liste der betretenen Felder (mit Nitro zwei)."""
        nb = self.nb
        oi = o.y * self.w + o.x
        shield = o.effects.shield > 0
        out = []
        nitro = o.nitro_active or o.nitro >= 1
        for t in (-1, 0, 1):
            d = (o.dir + t) % 4
            j = nb[d][oi]
            if j < 0 or cells[j] == 1 or (cells[j] >= 2 and not shield):
                continue
            out.append([j])
            if nitro and self.P["opp_nitro_reply"] and (t == 0 or self.P["opp_nitro_turns"]):
                k = nb[d][j]
                if k >= 0 and (cells[k] == 0 or (shield and cells[k] != 1)):
                    out.append([j, k])
        return out

    # ------------------------------------------------------------ Heavy

    def heavy_threats(self, state, cells, opps, heads_enemy):
        """
        - ``cross1``: Felder, die gegnerische Heavy-Projektile im nächsten Tick durchfliegen
          (hineinfahren = Treffer).
        - ``zone2``: Feld -> Strafe, wenn mein Kopf nach dem Zug dort steht und im übernächsten
          Tick ein Heavy-Projektil daneben vorbeifliegt (vorhandene oder neu abgefeuerte).
        - ``lane``: Felder weiter vorn in der Flugbahn (3 Felder breit).
        """
        w = self.w
        me = state.me
        my_id = me.id
        nb = self.nb
        nb8 = self.nb8
        cross1 = set()
        zone2 = {}
        lane = {}
        pot1 = {}  # Feld -> Strafe: ein jetzt abgefeuerter Heavy durchfliegt es im 1. Tick
        self.heavy_pot1 = pot1
        P = self.P
        sure = 1e6
        # Zeitachse fliegender Heavy-Projektile (Ausweichprüfung über mehrere Ticks):
        # pre[s]  = Kopffelder (nach s-1 eigenen Zügen), die in Tick s tödlich sind (Annäherungszünder,
        #           Explosion an einer Spur), cross[s] = Felder, die das Projektil in Tick s durchfliegt
        #           (Kopf nach s Zügen dort = Treffer).
        hz = P["heavy_horizon"]
        pre = [0] * (hz + 2)
        crs = [0] * (hz + 2)
        self.heavy_tl = None
        for p in state.projectiles:
            if not p.heavy or p.owner == my_id:
                continue
            cur = p.y * w + p.x
            d = p.dir
            alive = True
            for step in range(1, 12):
                passed = []
                for _ in range(self.pspeed):
                    j = nb[d][cur]
                    if j < 0 or cells[j] == 1:
                        alive = False
                        break
                    cur = j
                    passed.append(j)
                    if cells[j] >= 2:
                        alive = False
                        break
                if step <= hz:
                    zb = 0
                    for j in passed:
                        zb |= 1 << j
                        for k in nb8[j]:
                            zb |= 1 << k
                    if not alive and cells[cur] >= 2:
                        zb |= 1 << cur
                        for k in nb8[cur]:
                            zb |= 1 << k
                    pre[step] |= zb
                    if alive:
                        for j in passed:
                            crs[step] |= 1 << j
                    self.heavy_tl = (pre, crs)
                if step == 1:
                    cross1.update(passed)
                elif step == 2:
                    for j in passed:
                        zone2[j] = sure
                        for k in nb8[j]:
                            zone2[k] = sure
                else:
                    for j in passed:
                        for k in nb8[j]:
                            if k not in lane:
                                lane[k] = P["heavy_lane"]
                        lane[j] = P["heavy_lane"]
                if not alive:
                    # Explosion an einer Spur: 3×3 tödlich
                    if step == 1:
                        for k in nb8[cur]:
                            zone2[k] = max(zone2.get(k, 0), P["heavy_threat"])
                    break
        # Gegner, die im nächsten oder übernächsten Tick Heavy-Schüsse abfeuern können
        for o in opps:
            if o.effects.heavy <= 1:
                continue
            oi = o.y * w + o.x
            now = o.burst_left > 0 or o.shoot_cooldown <= 1
            soon = o.burst_left > 0 or o.shoot_cooldown <= 2
            if now:
                # Schuss in diesem Tick (nach einer Drehung des Gegners): Flugfelder im 1. Tick sind beim
                # Hineinfahren tödlich, im 2. Tick ist alles daneben tödlich (Annäherungszünder).
                pen = P["heavy_now"]
                for t in (-1, 0, 1):
                    d = (o.dir + t) % 4
                    cur = oi
                    for tk in (1, 2):
                        hit = False
                        for _ in range(self.pspeed):
                            j = nb[d][cur]
                            if j < 0 or cells[j] == 1:
                                hit = True
                                break
                            if cells[j] >= 2:
                                if tk == 2:
                                    for k in nb8[j]:
                                        zone2[k] = max(zone2.get(k, 0), pen)
                                hit = True
                                break
                            cur = j
                            if tk == 1:
                                pot1[j] = max(pot1.get(j, 0), pen)
                            else:
                                zone2[j] = max(zone2.get(j, 0), pen)
                                for k in nb8[j]:
                                    zone2[k] = max(zone2.get(k, 0), pen)
                        if hit:
                            break
            if soon:
                # mögliche nächste Kopfpositionen
                starts = []
                for t in (-1, 0, 1):
                    d = (o.dir + t) % 4
                    j = nb[d][oi]
                    if j >= 0 and cells[j] == 0:
                        starts.append((j, d))
                        if o.nitro_active or o.nitro >= 1:
                            k = nb[d][j]
                            if k >= 0 and cells[k] == 0:
                                starts.append((k, d))
                for s, sd_ in starts:
                    for t in (-1, 0, 1):
                        d = (sd_ + t) % 4
                        cur = s
                        for _ in range(self.pspeed):
                            j = nb[d][cur]
                            if j < 0 or cells[j] == 1:
                                break
                            for k in nb8[j]:
                                zone2[k] = max(zone2.get(k, 0), P["heavy_threat"])
                            zone2[j] = max(zone2.get(j, 0), P["heavy_threat"])
                            if cells[j] >= 2:
                                break
                            cur = j
        return cross1, zone2, lane

    def timeline_more(self, state, cells, opps):
        """Gefahrenkarte ergänzen: mögliche Positionen von Gegnern mit Schild, Sudden-Death-Ringe."""
        P = self.P
        hz = P["heavy_horizon"]
        me = state.me
        tl = self.heavy_tl
        sh_opps = [o for o in opps if o.effects.shield > 1] if me.effects.shield <= 0 else []
        sd_on = self.sd_relevant and self.sd.next_ring_tick - state.tick <= hz + 1
        if not sh_opps and not sd_on:
            return
        if tl is None:
            tl = ([0] * (hz + 2), [0] * (hz + 2))
            self.heavy_tl = tl
        pre, crs = tl
        full = self.full
        if sd_on:
            for t in range(1, hz + 1):
                k = self.closed_by(state.tick + t)
                if k > 0:
                    crs[t] |= full & ~self.ringge[min(k, len(self.ringge) - 1)]
        if sh_opps:
            nowall = int(bytes(cells).translate(self.xlat_nowall)[::-1], 2)
            nb = self.nb
            w = self.w
            expand = self.expand
            hzs = min(hz, P["sh_horizon"])
            for o in sh_opps:
                oi = o.y * w + o.x
                left = o.effects.shield
                nit = int(o.nitro) + 1 if (o.nitro_active or o.nitro >= 1) else 0
                # erster Schritt: geradeaus/links/rechts (keine Wende)
                r = 0
                for tt in (-1, 0, 1):
                    j = nb[(o.dir + tt) % 4][oi]
                    if j >= 0 and (nowall >> j) & 1:
                        r |= 1 << j
                r2 = 0
                if nit >= 1:
                    for tt in (-1, 0, 1):
                        d = (o.dir + tt) % 4
                        j = nb[d][oi]
                        if j >= 0 and (nowall >> j) & 1:
                            k = nb[d][j]
                            if k >= 0 and (nowall >> k) & 1:
                                r2 |= 1 << k
                for t in range(1, hzs + 1):
                    if t > left:
                        break
                    if t > 1:
                        r = expand(r) & nowall
                        if nit >= t:
                            r |= expand(r) & nowall
                    elif nit >= 1:
                        r |= r2
                    crs[t] |= r

    def shift(self, f, d):
        """Bitboard um ein Feld in Richtung ``d`` verschieben (0 hoch, 1 rechts, 2 runter, 3 links)."""
        w = self.w
        if self.wrap:
            sh = self.n - w
            if d == 0:
                return (f >> w) | ((f & self.row0) << sh)
            if d == 1:
                return ((f & self.notlast) << 1) | ((f & self.collast) >> (w - 1))
            if d == 2:
                return ((f << w) & self.full) | (f >> sh)
            return ((f & self.notfirst) >> 1) | ((f & self.colfirst) << (w - 1))
        if d == 0:
            return f >> w
        if d == 1:
            return (f & self.notlast) << 1
        if d == 2:
            return (f << w) & self.full
        return (f & self.notfirst) >> 1

    def has_exit(self, M, f, cells, shot_now, me):
        """
        Gibt es aus meinem Gebiet ``M`` eine gerade Durchbruchslinie: Anlauf in M, dann k Spurlagen
        (k <= exit_k), dahinter freies Feld außerhalb von M – mit genug Anlauf für Schüsse und Nachladezeit?
        """
        P = self.P
        if not M:
            return False
        if me.burst_left > 0:
            ready = 3
        elif shot_now:
            ready = self.rapid_cd if me.effects.rapid > 1 else self.cooldown
        else:
            ready = max(1, me.shoot_cooldown - 1)
        if M.bit_count() >= 2 * self.cooldown:
            ready = 1  # genug Platz, um bis zum Anlauf nachzuladen
        fx = me.effects
        triple, rapid, heavy = fx.triple > 2, fx.rapid > 2, fx.heavy > 2
        T = int(bytes(cells).translate(self.xlat_trail)[::-1], 2) & ~f
        O = f & ~M
        if not O:
            return False
        shift = self.shift
        rmax = P["exit_rmax"]
        for d in range(4):
            back = (d + 2) % 4
            Z = O
            G = None
            for k in range(1, P["exit_k"] + 1):
                Z = T & shift(Z, back)
                if not Z:
                    break
                S = M & shift(Z, back)
                if not S:
                    continue
                rmin = self.rmin_for(k, ready, triple, rapid, heavy, rmax)
                if rmin < 0:
                    continue
                if G is None:
                    G = [M]
                while len(G) <= rmin:
                    G.append(M & shift(G[-1], d))
                if S & G[rmin]:
                    return True
        return False

    def nit_left(self, me, c):
        """Ticks Nitro, die nach Zug ``c`` noch für Ausweichwege bleiben."""
        if not (me.nitro_active or me.nitro >= 1):
            return 0
        return int(me.nitro) - (1 if c[1] == 2 else 0) + 1

    def heavy_escape(self, pend, f, nit=0):
        """
        Gefahrenkarte über die Zeit: Wie viele Ticks kann ich nach diesem Zug (Kopf auf ``pend``)
        sicher weiterfahren? (Bitboard-Suche; mit ``nit`` Ticks Nitro auch 2 Felder pro Tick.)
        Kopf nach t Ticks ist tödlich auf pre[t+1] (Zünder/Explosion im nächsten Tick) oder crs[t]
        (von einem Heavy durchflogen, mögliche Position eines Schild-Gegners, Sudden-Death-Ring).
        Rückgabe: erreichte Ticks (hz = ganz sicher).
        """
        pre, crs = self.heavy_tl
        hz = len(pre) - 2
        r = (1 << pend) & ~crs[1]
        if not r or r & pre[2]:
            return 0
        expand = self.expand
        t = 1
        while t < hz:
            t += 1
            bad = crs[t]
            r1 = expand(r) & f & ~bad
            if nit >= t:
                r1 |= expand(r1) & f & ~bad
            r = r1 & ~pre[t + 1]
            if not r:
                return t - 1
        return hz

    def heavy_attack(self, state, cells, d, heads_enemy, shielded_heads, opps):
        """
        Feuern, wenn der Heavy Shot (Flug über mehrere Ticks simuliert) einen Gegner bei den
        meisten seiner möglichen Zugfolgen trifft – Annäherungszünder, Einschlag und gekreuzte Bahnen.
        """
        w = self.w
        nb = self.nb
        nb8 = self.nb8
        me = state.me
        cur = me.y * w + me.x
        steps = []
        alive = True
        for _ in range(4):
            passed = []
            impact = -1
            for _ in range(self.pspeed):
                j = nb[d][cur]
                if j < 0 or cells[j] == 1:
                    alive = False
                    break
                if cells[j] >= 2:
                    impact = j
                    alive = False
                    break
                passed.append(j)
                cur = j
            zone = set()
            for j in passed:
                zone.add(j)
                zone.update(nb8[j])
            if impact >= 0:
                zone.add(impact)
                zone.update(nb8[impact])
            steps.append((set(passed), zone))
            if not alive:
                break
        if not steps:
            return False
        ns = len(steps)
        best = 0.0
        for o in opps:
            if o.effects.shield > 0:
                continue
            oi = o.y * w + o.x
            if oi in steps[0][1]:
                return True
            # Zugfolgen des Gegners aufzählen (ohne Nitro)
            total = 0
            dead = 0
            stack = [(oi, o.dir, 0)]
            while stack:
                pos, dr, s = stack.pop()
                if s + 1 >= ns:
                    total += 1
                    continue
                moved = False
                for t in (-1, 0, 1):
                    dd = (dr + t) % 4
                    j = nb[dd][pos]
                    if j < 0 or cells[j] != 0:
                        continue
                    moved = True
                    if j in steps[s][0] or j in steps[s + 1][1]:
                        total += 1
                        dead += 1
                        continue
                    stack.append((j, dd, s + 1))
                if not moved:
                    total += 1
                    dead += 1  # stirbt ohnehin
            if total:
                pk = dead / total
                if pk > best:
                    best = pk
        return best >= self.P["heavy_fire_p"]

    def heavy_aim(self, pend, d, opps, cells):
        """Bonus, wenn ein Gegnerkopf auf einer Nachbarbahn vor mir liegt (Heavy-Schuss möglich)."""
        nb = self.nb[d]
        w = self.w
        targets = {}
        for o in opps:
            if o.effects.shield <= 0:
                targets[o.y * w + o.x] = o
        if not targets:
            return 0.0
        nb8 = self.nb8
        cur = pend
        best = 0.0
        for dist in range(1, 15):
            cur = nb[cur]
            if cur < 0 or cells[cur] != 0:
                if cur >= 0 and cur in targets:
                    best = max(best, 0.5 * (1 - dist / 16.0))
                break
            for k in nb8[cur]:
                if k in targets:
                    best = max(best, 1 - dist / 16.0)
        return best

    # ------------------------------------------------------------ Items

    # ------------------------------------------------------------ Durchbruch

    def breach_ok(self, k, r, ready, triple, rapid, heavy):
        """
        Komme ich durch ``k`` Wandlagen, wenn ich ``r`` freie Felder Anlauf habe (Kopf davor,
        Fahrt in Wandrichtung) und frühestens im Tick ``ready`` schießen kann?
        """
        key = (k, r, ready, triple, rapid, heavy)
        v = self._bok.get(key)
        if v is not None:
            return v
        destroyed = 0
        burst = 0
        nxt = ready
        cd = self.rapid_cd if rapid else self.cooldown
        per = 2 if heavy else 1
        ok = True
        for tau in range(1, r + k + 1):
            if burst > 0:
                destroyed += per
                burst -= 1
            elif tau >= nxt:
                destroyed += per
                nxt = tau + cd
                if triple:
                    burst = self.burst - 1
            if tau > r and destroyed < tau - r:
                ok = False
                break
        self._bok[key] = ok
        return ok

    def fire_ready(self, me):
        if me.burst_left > 0:
            return 99
        return max(1, me.shoot_cooldown)

    def wall_exit(self, cells, a, d, kmax, notmine, heads):
        """
        Durchbruch ab Feld ``a`` in Richtung ``d``: Anzahl Wandlagen ``k`` und Zielfeld. Ein Ausgang ist
        ein freies fremdes Feld geradeaus hinter der Wand oder seitlich neben einer zerstörten Lage
        (dann nach dem Durchschießen abbiegen). Gibt (k, ziel) oder None.
        """
        nbd = self.nb[d]
        s1 = self.nb[(d + 1) % 4]
        s2 = self.nb[(d + 3) % 4]
        cur = nbd[a]
        k = 0
        side = self.P["side_exit"]
        while cur >= 0 and cells[cur] >= 2 and cur not in heads and k < kmax:
            k += 1
            nxt = nbd[cur]
            if nxt >= 0 and cells[nxt] == 0:
                return (k, nxt) if notmine(nxt) else None
            if side:
                for x in (s1[cur], s2[cur]):
                    if x >= 0 and cells[x] == 0 and notmine(x):
                        return k, x
            cur = nxt
        return None

    def scan_breaches(self, cells, lab, mine, kmax, mymask):
        """Alle geraden Durchbrüche: freies Feld a in meinem Bereich, dahinter k Spurfelder, dann fremder Bereich."""
        nb = self.nb
        out = []
        heads = self.heads_all
        border = mymask & self.expand(self.occ_mask)

        def notmine(x):
            return not (mymask >> x) & 1

        while border:
            low = border & -border
            a = low.bit_length() - 1
            border ^= low
            for d in range(4):
                b = nb[d][a]
                if b < 0 or cells[b] < 2:
                    continue
                ex = self.wall_exit(cells, a, d, kmax, notmine, heads)
                if ex is None:
                    continue
                k, cur = ex
                back = nb[(d + 2) % 4]
                r = 0
                c = back[a]
                while c >= 0 and r < 40 and (mymask >> c) & 1:
                    r += 1
                    c = back[c]
                out.append((a, d, k, cur, r))
        return out

    def region_value(self, reg, t, mine, occ):
        """
        Wert eines Zielbereichs: eigene Größe (geteilt durch Bewohner + 1) plus – abgezinst –
        der beste Bereich, der von dort durch eine weitere dünne Wand erreichbar ist.
        """
        key = (id(reg), t)
        v = self._rv.get(key)
        if v is not None:
            return v
        P = self.P

        def base(k):
            sz = reg.masks[k].bit_count()
            n = len(occ.get(k, ()))
            return min(sz, sz * P["occ_mult"] / (n + 1.0)) if n else sz

        v = base(t)
        gamma = P["rv_gamma"]
        # Der Bereich dahinter zählt nur, wenn ich im Zielbereich lange genug überlebe, um nachzuladen
        # (sonst sitze ich nach dem Durchbruch in einer winzigen Tasche vor der nächsten Wand).
        me = self.cur_me
        if gamma > 0 and me.effects.triple <= 2:
            need = (self.rapid_cd if me.effects.rapid > 2 else self.cooldown) + P["rv_need"]
            if reg.masks[t].bit_count() < need:
                gamma = 0
        if gamma > 0:
            m = reg.masks[t]
            ring = self.expand(self.expand(m)) & reg.free & ~m
            for k in mine:
                if 0 <= k < len(reg.masks):
                    ring &= ~reg.masks[k]
            best = 0.0
            guard = 0
            while ring and guard < 8:
                guard += 1
                low = ring & -ring
                u = reg.region_id(low.bit_length() - 1)
                mu = reg.masks[u]
                ring &= ~mu
                if u == t or u in mine:
                    continue
                bu = base(u)
                if bu > best:
                    best = bu
            v += gamma * best
        self._rv[key] = v
        return v

    def mymask_for(self, lab, mine):
        r = lab.r if hasattr(lab, "r") else None
        if r is None:
            return 0
        m = 0
        for k in mine:
            if 0 <= k < len(r.masks):
                m |= r.masks[k]
        return m

    def rmin_for(self, k, ready, triple, rapid, heavy, rmax):
        """Kleinster ausreichender Anlauf (oder -1)."""
        key = (k, ready, triple, rapid, heavy)
        v = self._rmin.get(key)
        if v is None:
            v = -1
            for rr in range(0, 41):
                if self.breach_ok(k, rr, ready, triple, rapid, heavy):
                    v = rr
                    break
            self._rmin[key] = v
        return v if v <= rmax else -1

    def breach_move(self, state, cells, cands, reg, mine, opp_heads):
        P = self.P
        me = state.me
        h = self.head
        lab = reg.label
        sizes = reg.sizes
        nb = self.nb
        fx = me.effects
        triple, rapid, heavy = fx.triple > 2, fx.rapid > 2, fx.heavy > 2
        ready = self.fire_ready(me)
        self.heads_all = {s.y * self.w + s.x for s in state.snakes if s.alive}
        # Wert des eigenen Bereichs
        mymask = 0
        for r_ in mine:
            mymask |= reg.mask(r_)
        self.occ_mask = self.full & ~reg.free
        tot = mymask.bit_count()
        c1 = (mymask & self.colormask).bit_count()
        own_val = self.fill_estimate([tot - c1, c1], h)
        occ = {}
        for oi in opp_heads:
            for j in self.nbrs[oi]:
                if lab[j] >= 0:
                    occ.setdefault(lab[j], set()).add(oi)
        if state.tick - self.breach_scan >= 4:
            self.breach_scan = state.tick
            self.breach_list = self.scan_breaches(cells, lab, mine, 6, mymask)
        best = None
        best_val = own_val * P["breach_factor"] + P["breach_margin"]
        self.mymask = mymask
        valid = {}  # (a, d) -> Wert aller aktuell gültigen Durchbrüche
        lim = self.hard - 0.0025
        for a, d, k, tc, r in self.breach_list:
            if time.perf_counter() > lim:
                break  # Zeitgrenze: lieber unvollständig als zu spät
            if not (mymask >> a) & 1:
                continue
            t = lab[tc]
            if t < 0 or t in mine:
                continue
            rmin = self.rmin_for(k, 1, triple, rapid, heavy, r)
            if rmin < 0:
                continue
            v = self.region_value(reg, t, mine, occ) - 2 * k
            valid[(a, d)] = v
            if P["debug"] >= 2:
                import sys
                print("  breach cand a=%d d=%d k=%d t=%d size=%d v=%.0f own=%.0f need>%.0f" % (a, d, k, t, reg.masks[t].bit_count(), v, own_val, best_val), file=sys.stderr)
            if v > best_val:
                best_val = v
                best = (a, d, k, t, rmin, r)
        cur = self.breach
        if cur is not None:
            # laufenden Durchbruch beibehalten, wenn noch gültig (Hysterese)
            # nur solange er gültig ist und noch mehr Platz verspricht als der eigene Bereich
            a, d, k, t, rmin, r = cur
            v = valid.get((a, d))
            if P["breach_reval"] == 1:
                if v is None or v < own_val + P["breach_keep"]:
                    cur = None
            elif not [b for b in self.breach_list if b[0] == a and b[1] == d]:
                cur = None
            elif P["breach_reval"] == 2:
                # Ziel neu bewerten (Kopf darf schon auf a stehen): lohnt er sich nicht mehr, abbrechen
                ex = self.wall_exit(cells, a, d, 6, lambda x: lab[x] >= 0 and lab[x] not in mine, self.heads_all)
                if ex is not None:
                    v2 = self.region_value(reg, lab[ex[1]], mine, occ) - 2 * ex[0]
                    if v2 < own_val + P["breach_keep"]:
                        cur = None
        if best is not None and (cur is None or best_val > P["breach_switch"] * self._breach_val):
            cur = best
            self._breach_val = best_val
        self.breach = cur
        if cur is None:
            return None
        return self.execute_breach(state, cells, cands, lab, mine, cur, ready, triple, rapid, heavy)

    def continue_breach(self, state, cells, cands):
        """Steckt der Kopf schon in der Wand (Lagen zerstört)? Dann geradeaus weiter und weiterschießen."""
        a, d, k, t, rmin, rmax = self.breach
        me = state.me
        h = self.head
        c = self.nb[d][a]
        inside = False
        depth = 0
        for _ in range(k + 1):
            if c < 0:
                break
            depth += 1
            if c == h:
                inside = True
                break
            c = self.nb[d][c]
        if not inside:
            return None
        if depth >= k:
            self.breach = None  # alle Lagen durchschossen: Ausgang (geradeaus oder seitlich) ist frei
            return None
        if me.dir != d:
            self.breach = None
            return None
        nxt = self.nb[d][h]
        if nxt < 0 or cells[nxt] == 0:
            self.breach = None  # durch
            return None
        for c_ in cands:
            if c_[0] == 0 and c_[1] == 1:
                return Action(0, shoot=bool(c_[2]) or self.can_fire(me), nitro=False if me.nitro_active else None)
        self.breach = None
        return None

    def execute_breach(self, state, cells, cands, lab, mine, br, ready, triple, rapid, heavy):
        me = state.me
        h = self.head
        nb = self.nb
        a, d, k, t, rmin, rmax = br
        # Wand neu vermessen (sie kann sich verändert haben)
        heads = {s_.y * self.w + s_.x for s_ in state.snakes if s_.alive}
        ex = self.wall_exit(cells, a, d, 6, lambda x: lab[x] < 0 or lab[x] not in mine, heads)
        if ex is None:
            self.breach = None
            return None
        kk = ex[0]
        if kk != k:
            k = kk
            self.breach = br = (a, d, k, t, rmin, rmax)
        back = nb[(d + 2) % 4]
        # Bin ich auf der Anlauflinie?
        r = 0
        c = a
        on_line = -1
        while c >= 0 and r <= rmax + 1:
            if c == h:
                on_line = r
                break
            if cells[c] != 0:
                break
            c = back[c]
            r += 1
        # (r Felder Anlauf, wenn der Kopf r Felder vor a steht: Kopf auf a - r*d bedeutet r freie Felder bis a)
        if on_line >= 0 and me.dir != (d + 2) % 4:
            r_have = on_line
            if self.breach_ok(k, r_have, ready, triple, rapid, heavy):
                turn = (d - me.dir) % 4
                turn = {0: 0, 1: 1, 3: -1}[turn]
                for c_ in cands:
                    if c_[0] == turn and c_[1] == 1:
                        # schießen, solange vor mir noch Spur liegt
                        shoot = False
                        if self.can_fire(me):
                            j = nb[d][h]
                            steps = 0
                            while j >= 0 and cells[j] == 0 and steps < r_have + 2:
                                j = nb[d][j]
                                steps += 1
                            if j >= 0 and cells[j] >= 2:
                                shoot = True
                        return Action(turn, shoot=shoot, nitro=False if me.nitro_active else None)
        # Kopf ist schon in der Wand (Lage zerstört) -> geradeaus weiter
        if lab[h] if False else False:
            pass
        # Zur Anlauflinie navigieren: Ziele a - r*d mit r in [rmin, rmax]
        targets = []
        c = a
        for r in range(0, rmax + 1):
            if r >= rmin and c >= 0 and cells[c] == 0:
                targets.append(c)
            c = back[c]
            if c < 0 or cells[c] != 0:
                break
        if not targets:
            self.breach = None
            return None
        mym = self.mymask_for(lab, mine)
        dist = [-1] * self.n
        q = []
        for c in targets:
            dist[c] = 0
            q.append(c)
        fwd = nb[d]
        nbrs = self.nbrs
        for i in q:
            di = dist[i] + 1
            for j in nbrs[i]:
                if dist[j] < 0 and (mym >> j) & 1:
                    # nicht von der Wandseite her auf die Linie fahren
                    if fwd[i] == j and i in targets:
                        continue
                    dist[j] = di
                    q.append(j)
        best = None
        best_d = 10 ** 9
        for c_ in cands:
            if c_[1] != 1 or c_[2]:
                continue
            j = c_[3][0]
            dj = dist[j]
            if dj >= 0 and dj < best_d:
                best_d = dj
                best = c_
        if best is None:
            self.breach = None
            return None
        return Action(best[0], nitro=False if me.nitro_active else None)

    # ------------------------------------------------------------ Endspiel

    def endgame(self, state, cells, cands, reg):
        """Allein im Bereich: möglichst langen Weg fahren (Füll-Planer)."""
        h = self.head
        deadline = self.eg_deadline
        plan = self.plan
        if plan is not None:
            if len(plan) > 1 and plan[0] != h and plan[1] == h:
                plan.pop(0)
            if not plan or plan[0] != h:
                plan = None
            else:
                full_check = state.tick % 16 == 0
                for j in (plan[1:] if full_check else plan[1:40]):
                    if cells[j] != 0:
                        plan = None
                        break
        mv = self.eg_item(state, cells, cands, reg) if self.P["eg_item"] else None
        if mv is not None:
            self.plan = None
            return mv
        self.threat = self.border_threat(state, reg)
        if self.P["debug"] >= 2:
            import sys
            print("THREAT %d plan %s" % (sum(self.threat), None if plan is None else len(plan)), file=sys.stderr)
        if plan is None:
            plan = self.build_plan(cells, h, deadline)
        else:
            plan = self.improve_plan(cells, plan, deadline)
        self.plan = plan
        ex = self.exit_scan(state, cells, plan, reg)
        if ex is not None and ex[0] == 0:
            _, d, k, t, r = ex
            self.breach = (h, d, k, t, 0, r)
            self.plan = None
            ready = self.fire_ready(state.me)
            fx = state.me.effects
            return self.execute_breach(state, cells, cands, reg.label, {reg.label[j] for j in self.nbrs[h] if reg.label[j] >= 0} | {-5}, self.breach, ready, fx.triple > 2, fx.rapid > 2, fx.heavy > 2)
        if len(plan) < 2:
            return None
        nxt = plan[1]
        me = state.me
        cutp = self.P["eg_cut"]
        if cutp:
            # Zeitbedingt kurzer Plan: nicht vom größten Teil des Bereichs abschneiden (z. B. einen
            # schmalen Streifen im Zickzack füllen, statt hinunter und auf der anderen Seite zurück)
            fr = (self.free_now if self.free_now is not None else self.free_mask(cells)) & ~(1 << h)
            tot = self.flood(self.expand(1 << h) & fr, fr).bit_count()
            if len(plan) - 1 < tot - self.P["eg_cut_slack"]:
                need = int(cutp * (tot - 1))
                def reach(j):
                    f2 = fr & ~(1 << j)
                    return self.flood_cap(self.expand(1 << j) & f2, f2, need)
                if reach(nxt) < need:
                    alt = None
                    for c in cands:
                        if c[1] != 1 or c[2] or c[3][0] == nxt:
                            continue
                        if reach(c[3][0]) >= need:
                            alt = c
                            break
                    if alt is not None:
                        self.plan = None
                        return Action(alt[0], nitro=False if me.nitro_active else None)
        for t in (0, -1, 1):
            d = (me.dir + t) % 4
            if self.nb[d][h] == nxt:
                nitro = False if me.nitro_active else None
                return Action(t, nitro=nitro)
        return None

    def eg_item(self, state, cells, cands, reg):
        """Allein im Bereich: nahes Item im eigenen Bereich einsammeln, wenn das kaum Platz kostet."""
        P = self.P
        if not state.items:
            return None
        h = self.head
        lab = reg.label
        mine = {lab[j] for j in self.nbrs[h] if lab[j] >= 0}
        mym = 0
        for r_ in mine:
            mym |= reg.mask(r_)
        tot = mym.bit_count()
        if tot < P["eg_item_min"]:
            return None
        w = self.w
        goals = {}
        for e in state.items:
            i = e.y * w + e.x
            if (mym >> i) & 1:
                goals[i] = e
        if not goals:
            return None
        # Breitensuche vom Item aus (Entfernungen zu allen Feldern meines Bereichs)
        dist = {}
        q = []
        for i in goals:
            dist[i] = 0
            q.append(i)
        rng = P["eg_item_range"]
        nbrs = self.nbrs
        for i in q:
            di = dist[i] + 1
            if di > rng:
                continue
            for j in nbrs[i]:
                if j not in dist and (mym >> j) & 1:
                    dist[j] = di
                    q.append(j)
        best = None
        bd = 10 ** 9
        for c in cands:
            if c[1] != 1 or c[2]:
                continue
            j = c[3][0]
            dj = dist.get(j)
            if dj is None or dj >= bd:
                continue
            # der Weg darf meinen Bereich kaum zerschneiden
            fc = mym & ~(1 << j)
            if self.flood_cap(self.expand(1 << j) & fc, fc, tot) < P["eg_item_keep"] * (tot - 1) - 2:
                continue
            bd = dj
            best = c
        if best is None:
            return None
        nitro = False if state.me.nitro_active else None
        return Action(best[0], nitro=nitro)

    def exit_scan(self, state, cells, plan, reg):
        """
        Wo auf dem Füllweg lohnt sich der Ausbruch durch eine Wand? Wert = bis dahin gefahrene
        Felder + nutzbarer Platz im Zielbereich. Gibt (index, richtung, lagen, ziel, anlauf) oder None.
        """
        P = self.P
        # Zwischenspeicher nur bei langen Füllwegen (kurzer Weg = Notlage: jedes Mal neu suchen)
        if state.tick - self.exit_tick < P["exit_every"] and len(plan) > P["exit_fresh"]:
            ex = self.exit
            if ex is None:
                return None
            cell = ex[0]
            lim = min(len(plan), P["exit_scan"])
            for idx in range(lim):
                if plan[idx] == cell:
                    return (idx,) + ex[1:]
        self.exit_tick = state.tick
        lab = reg.label
        sizes = reg.sizes
        nb = self.nb
        me = state.me
        mine = {lab[j] for j in plan[1:3] if lab[j] >= 0}
        if not mine:
            return None
        heads = {s.y * self.w + s.x for s in state.snakes if s.alive}
        occ = {}
        for o in state.opponents:
            oi = o.y * self.w + o.x
            for j in self.nbrs[oi]:
                if lab[j] >= 0:
                    occ.setdefault(lab[j], set()).add(o.id)
        fx = me.effects
        triple, rapid, heavy = fx.triple > 2, fx.rapid > 2, fx.heavy > 2
        eff = P["exit_eff"]

        def notmine(x):
            return lab[x] >= 0 and lab[x] not in mine

        best_val = len(plan) + P["exit_margin"]
        best = None
        L = min(len(plan), P["exit_scan"])
        deadline = self.hard - 0.001
        arrive = me.dir
        run = 0
        for i in range(L):
            p = plan[i]
            if i > 0:
                q = plan[i - 1]
                dd = 0
                while dd < 4 and nb[dd][q] != p:
                    dd += 1
                if dd == arrive:
                    run += 1
                else:
                    run = 0
                arrive = dd
                if i & 63 == 0 and time.perf_counter() > deadline:
                    break
            ready = max(1, me.shoot_cooldown - i) if me.burst_left == 0 else 3
            for d in range(4):
                if d == (arrive + 2) % 4:
                    continue
                b = nb[d][p]
                if b < 0 or cells[b] < 2:
                    continue
                ex = self.wall_exit(cells, p, d, 4, notmine, heads)
                if ex is None:
                    continue
                k, cur = ex
                t = lab[cur]
                if t < 0 or t in mine:
                    continue
                r = run if d == arrive else 0
                if not self.breach_ok(k, r, ready, triple and i < fx.triple, rapid and i < fx.rapid, heavy and i < fx.heavy):
                    continue
                v = self.region_value(reg, t, mine, occ)
                val = i + v * eff - 2 * k
                if val > best_val:
                    best_val = val
                    best = (i, d, k, t, r)
        self.exit = (plan[best[0]],) + best[1:] if best is not None else None
        return best

    def border_threat(self, state, reg):
        """Felder meines Bereichs, die nur eine dünne Wand von einem Gegnerbereich trennt (zuerst füllen)."""
        th = bytearray(self.n)
        if not self.P["border_bias"]:
            return th
        occ = 0
        lab = reg.label
        w = self.w
        for o in state.opponents:
            oi = o.y * w + o.x
            for j in self.nbrs[oi]:
                k = lab[j]
                if k >= 0:
                    occ |= reg.masks[k]
        if not occ:
            return th
        m = self.expand(self.expand(occ)) & reg.free & ~occ
        while m:
            low = m & -m
            th[low.bit_length() - 1] = 1
            m ^= low
        return th

    def build_plan(self, cells, h, deadline):
        if self.P["debug"] >= 2:
            import sys
            print("  build_plan h=%d nbrs %s" % (h, [(f, cells[f]) for f in self.nbrs[h]]), file=sys.stderr)
        best = [h]
        best_val = 1
        P = self.P
        free0 = (self.free_now if self.free_now is not None else self.free_mask(cells)) & ~(1 << h)
        used0 = bytearray(self.n)
        # Erste Schritte nach Größe ihres Raums ordnen: läuft die Zeit ab, ist der beste schon geprüft
        firsts = [f for f in self.nbrs[h] if cells[f] == 0]
        if len(firsts) > 1 and self.P["plan_sort"]:
            free = (self.free_now if self.free_now is not None else self.free_mask(cells)) & ~(1 << h)
            firsts.sort(key=lambda f: -self.flood(1 << f, free).bit_count())
        for f in firsts:
            used = bytearray(used0)
            used[h] = 1
            used[f] = 1
            path = [h, f]
            self._extend(cells, path, used, deadline)
            path = self._improve(cells, path, used, deadline, 3)
            if self.P["debug"] >= 2:
                import sys
                print("  plan f=%d len %d t=%.2fms" % (f, len(path), (time.perf_counter() - self.t0) * 1000), file=sys.stderr)
            if P["plan_reach"]:
                # Ein (zeitbedingt) kurzer Plan darf den Rest des Bereichs nicht abschneiden:
                # Wert = Planlänge + vom Planende noch erreichbarer Restbereich
                rest = free0
                for j in path:
                    rest &= ~(1 << j)
                val = len(path) + self.flood(self.expand(1 << path[-1]) & rest, rest).bit_count()
            else:
                val = len(path)
            if val > best_val:
                best_val = val
                best = path
                self.plan_used = used
            if time.perf_counter() > deadline:
                break
        if len(best) == 1:
            self.plan_used = bytearray(self.n)
        return best

    def improve_plan(self, cells, plan, deadline):
        used = bytearray(self.n)
        for j in plan:
            used[j] = 1
        self.plan_used = used
        return self._improve(cells, plan, used, deadline, 1000)

    def _extend(self, cells, path, used, deadline):
        nbrs = self.nbrs
        threat = self.threat
        bias = self.P["border_bias"]
        cur = path[-1]
        grew = False
        steps = 0
        while True:
            steps += 1
            if steps & 63 == 0 and time.perf_counter() > deadline:
                return grew
            best = -1
            best_deg = 99
            for j in nbrs[cur]:
                if used[j] or cells[j] != 0:
                    continue
                deg = 0
                for k in nbrs[j]:
                    if not used[k] and cells[k] == 0:
                        deg += 1
                raw = deg
                if deg == 0:
                    deg = 9
                elif threat[j]:
                    deg -= bias
                if deg < best_deg:
                    best_deg = deg
                    best = j
                    best_raw = raw
            if best < 0:
                return grew
            if best_raw == 1 and self.P["pocket_alt"]:
                # Einfahrt in einen Korridor: führt er in eine kleine Sackgasse, während es
                # anderswo weitergeht? Dann zuerst den größeren Teil nehmen (Sackgasse nie vorzeitig).
                alt = self._pocket_alt(cells, cur, best, used)
                if alt >= 0:
                    best = alt
            used[best] = 1
            path.append(best)
            cur = best
            grew = True

    def _pocket_alt(self, cells, cur, best, used, cap=64):
        """
        Ist ``best`` der Eingang zu einer abgeschlossenen Tasche (< cap Felder), die die anderen freien
        Nachbarn von ``cur`` nicht erreicht? Dann den Nachbarn mit dem größeren Raum zurückgeben, sonst -1.
        """
        nbrs = self.nbrs
        others = [j for j in nbrs[cur] if j != best and not used[j] and cells[j] == 0]
        if not others:
            return -1
        seen = {best}
        stack = [best]
        while stack:
            c = stack.pop()
            for k in nbrs[c]:
                if k not in seen and not used[k] and cells[k] == 0 and k != cur:
                    if k in others:
                        return -1  # gleicher Raum, keine Tasche
                    seen.add(k)
                    if len(seen) >= cap:
                        return -1
                    stack.append(k)
        size = len(seen)
        alt = -1
        alt_size = size
        for o in others:
            s2 = {o}
            st = [o]
            while st and len(s2) <= alt_size:
                c = st.pop()
                for k in nbrs[c]:
                    if k not in s2 and not used[k] and cells[k] == 0 and k != cur:
                        s2.add(k)
                        st.append(k)
            if len(s2) > alt_size:
                alt = o
                alt_size = len(s2)
        return alt

    def _improve(self, cells, path, used, deadline, rounds):
        nb = self.nb
        changed = True
        while changed and rounds > 0 and time.perf_counter() < deadline:
            rounds -= 1
            changed = False
            out = [path[0]]
            for idx in range(1, len(path)):
                if idx & 127 == 0 and time.perf_counter() > deadline:
                    out.extend(path[idx:])
                    return out
                a = out[-1]
                b = path[idx]
                d = 0
                while d < 4 and nb[d][a] != b:
                    d += 1
                if d < 4:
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
            if self._extend(cells, out, used, deadline):
                changed = True
            path = out
        return path

# ---------------------------------------------------------------- Changelog sx_safe (Sicherheit/Selbstrettung)
# - heavy_threats: gegnerischer Heavy, der in DIESEM Tick abgefeuert werden kann (inkl. Drehung), markiert
#   Flugfelder Tick 1 (heavy_pot1, Strafe pro Pfadfeld) und 3x3-Zone Tick 2 (zone2), Gewicht "heavy_now".
# - _extend/_pocket_alt: Füll-Planer fährt nicht vorzeitig in kleine Sackgassen (Warnsdorff-Fehler).
# - build_plan: erste Schritte nach Raumgröße sortiert (bei Zeitnot wurde sonst ein beliebiger genommen).
# - region_value: Blick hinter den Zielbereich nur, wenn dieser >= Nachladezeit + rv_need Felder hat.
# - exit_scan: Zwischenspeicher nur bei langen Füllwegen (exit_fresh), sonst jeden Tick neu suchen.
# - wall_exit: gemeinsamer Durchbruch-Test inkl. seitlicher Ausgänge (side_exit, Standard an).
# - breach_move: Neubewertung laufender Durchbrüche (breach_reval; Modus 1 schadete 4er, Standard aus).
# - decide: "doom"-Strafe für winzige Taschen ohne Schuss (im extra-Teil, bleibt in der 2-Zug-Suche);
#   Frontalrisiko mit ungeschütztem Gegner wird so einem sicheren Tod vorgezogen.
# - headon_shield 5000 -> 20000 (Schild-Gegner = praktisch tödlich).
# - panic: befahrbares Feld mit dem meisten Platz statt erstes befahrbares.
# - breach_move: Zeitgrenze für die Zielbewertung (keine Züge über 10 ms durch viele Flutfüllungen).
# - opp_weight_duel 0.8 -> 1.1: im Duell zählt der Raumverlust des Gegners stärker (offensiver);
#   1.5 war bei festen Startpositionen deutlich schwächer.
# - decide/doom: ein Schuss in eine Tasche zählt die neu beginnende Nachladezeit (Schussreserve):
#   kein Schuss, nach dem ich vor dem nächsten Schuss in der Tasche sterbe; begrenzte Flutfüllung.
#   Verworfen: Blick hinter kleine Zwischenräume mit Warten im eigenen Bereich (mehr Eigentode,
#   Rechenzeitspitzen), Todesfallen-Prüfung bis 20 Felder (neutral).
