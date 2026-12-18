"""Tests für die Python-API. Aufruf: python3 -m unittest discover -s python/tests"""

import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import runner  # noqa: E402
import snake_arena as sa  # noqa: E402


#: Minimale Spielinfo für ``runner.start``/``GameInfo``.
INFO = {"width": 5, "height": 1, "seed": 1, "players": [], "config": {"tickMs": 85}, "timing": {}, "rules": {}}


def make_state(rows, snakes, me=0, items=(), projectiles=(), wrap=False):
    """Baut einen Zustand aus ASCII: ``.`` leer, ``#`` Arena-Wand, Ziffer = Segment der Schlange."""
    height = len(rows)
    width = len(rows[0])
    cells = []
    for row in rows:
        for ch in row:
            if ch == ".":
                cells.append(0)
            elif ch == "#":
                cells.append(1)
            else:
                cells.append(2 + int(ch))
    raw = {
        "tick": 10,
        "width": width,
        "height": height,
        "wrap": wrap,
        "cells": cells,
        "snakes": [
            {
                "id": i,
                "name": f"S{i}",
                "alive": True,
                "x": x,
                "y": y,
                "dir": d,
                "length": 1,
                "shoot_cooldown": 0,
                "effects": {"triple": 0, "shield": 0, "heavy": 0, **(fx or {})},
            }
            for i, (x, y, d, fx) in enumerate(snakes)
        ],
        "projectiles": list(projectiles),
        "items": list(items),
        "sudden_death": {"enabled": False, "active": False, "closed_rings": 0, "next_ring_tick": -1},
    }
    return sa.GameState(raw, me)


class StateTests(unittest.TestCase):
    def test_cells_and_owners(self):
        st = make_state(["0..", ".#.", "..1"], [(0, 0, sa.RIGHT, None), (2, 2, sa.UP, None)])
        self.assertEqual(st.cell(0, 0), sa.TRAIL)
        self.assertEqual(st.owner(0, 0), 0)
        self.assertEqual(st.cell(1, 1), sa.WALL)
        self.assertTrue(st.is_wall(1, 1))
        self.assertEqual(st.owner(2, 2), 1)
        self.assertEqual(st.cell(-1, 0), sa.WALL)
        self.assertTrue(st.is_free(1, 0))
        self.assertEqual(st.snakes[1].segments, [(2, 2)])

    def test_flood_fill_and_distance(self):
        st = make_state(["0.1..", "..1..", "..1.."], [(0, 0, sa.RIGHT, None), (2, 0, sa.DOWN, None)])
        self.assertEqual(st.flood_fill((1, 0)), 5)
        self.assertEqual(st.flood_fill((1, 0), limit=3), 3)
        dm = st.distance_map((1, 0))
        self.assertEqual(dm.get(1, 2), 2)
        self.assertEqual(dm.get(3, 0), -1)

    def test_regions(self):
        st = make_state(["0.1..", "..1..", "..1.."], [(0, 0, sa.RIGHT, None), (2, 0, sa.DOWN, None)])
        reg = st.regions()
        self.assertEqual(len(reg), 2)
        self.assertEqual(sorted(reg.sizes), [5, 6])
        self.assertEqual(reg.id_at(2, 1), -1)
        self.assertEqual(reg.size_at(1, 0), 5)
        self.assertEqual(reg.size_at(4, 2), 6)
        self.assertEqual(reg.id_at(-1, 0), -1)
        # Kopf 0 grenzt nur an den linken Bereich, Kopf 1 an beide
        self.assertEqual(len(reg.around(0, 0)), 1)
        self.assertEqual(len(reg.around(2, 0)), 2)
        self.assertIs(st.regions(), reg)
        wrapped = make_state(["0.1..", "..1..", "..1.."], [(0, 0, sa.RIGHT, None), (2, 0, sa.DOWN, None)], wrap=True)
        self.assertEqual(len(wrapped.regions()), 1)

    def test_territory(self):
        st = make_state(["0.....1"], [(0, 0, sa.RIGHT, None), (6, 0, sa.LEFT, None)])
        t = st.territory()
        # 5 freie Felder: je 2 pro Seite, das mittlere ist umkämpft
        self.assertEqual(t, {0: 2, 1: 2})

    def test_can_enter_with_shield(self):
        st = make_state(["01#"], [(0, 0, sa.RIGHT, {"shield": 10}), (1, 0, sa.LEFT, None)])
        self.assertTrue(st.can_enter(1, 0))
        self.assertFalse(st.can_enter(2, 0))  # Arena-Wand
        self.assertFalse(st.can_enter(3, 0))  # außerhalb

    def test_wrap(self):
        rows = ["0...", "....", "...1"]
        st = make_state(rows, [(0, 0, sa.LEFT, None), (3, 2, sa.DOWN, None)], wrap=True)
        self.assertTrue(st.wrap)
        self.assertEqual(st.me.next_head(), (3, 0))
        self.assertEqual(st.snakes[1].next_head(), (3, 0))
        self.assertTrue(st.can_enter(-1, 0))
        self.assertEqual(st.cell(-1, 2), sa.TRAIL)  # links über den Rand = (3, 2)
        self.assertEqual(st.neighbors(0, 0), [(0, 2), (1, 0), (0, 1), (3, 0)])
        # Distanz über den Rand ist kürzer
        self.assertEqual(st.distance_map((1, 1)).get(3, 1), 2)
        nowrap = make_state(rows, [(0, 0, sa.LEFT, None), (3, 2, sa.DOWN, None)])
        self.assertFalse(nowrap.can_enter(-1, 0))
        self.assertEqual(nowrap.distance_map((1, 1)).get(3, 1), 2)
        self.assertEqual(nowrap.distance_map((0, 1)).get(3, 1), 3)
        self.assertEqual(st.distance_map((0, 1)).get(3, 1), 1)

    def test_danger_and_projectiles(self):
        st = make_state(
            [".....", ".....", "....."],
            [(0, 1, sa.RIGHT, None), (4, 1, sa.LEFT, None)],
            projectiles=[{"id": 1, "owner": 1, "x": 4, "y": 0, "dir": sa.LEFT, "heavy": True}],
        )
        self.assertEqual(st.danger_cells(), {(3, 1), (4, 2), (4, 0)})
        self.assertEqual(st.projectile_path(st.projectiles[0], ticks=1), [(3, 0), (2, 0)])
        # Heavy: Bahn plus Nachbarfelder (Annäherungszünder, tödliche 3×3-Explosion)
        self.assertEqual(st.blast_zone(st.projectiles[0], ticks=1), {(1, 0), (2, 0), (3, 0), (4, 0), (1, 1), (2, 1), (3, 1), (4, 1)})

    def test_nitro(self):
        st = make_state(["......", "......", "......"], [(0, 1, sa.RIGHT, None), (5, 2, sa.LEFT, None)])
        st.snakes[1].nitro = 5.0
        me = st.me
        self.assertFalse(me.can_nitro)  # keine Ladung im Testzustand
        self.assertEqual(me.reach(sa.STRAIGHT), [(1, 1)])
        self.assertEqual(st.snakes[1].reach(sa.STRAIGHT, nitro=True), [(4, 2), (3, 2)])
        self.assertIn((3, 2), st.danger_cells())
        self.assertNotIn((3, 2), st.danger_cells(nitro=False))

    def test_normalize_action(self):
        n = sa.normalize_action
        self.assertEqual(n(None), sa.Action(0, False))
        self.assertEqual(n(-1), sa.Action(-1, False))
        self.assertEqual(n("left"), sa.Action(-1, False))
        self.assertEqual(n("right+shoot"), sa.Action(1, True))
        self.assertEqual(n((1, True)), sa.Action(1, True))
        self.assertEqual(n({"turn": "left", "shoot": 1}), sa.Action(-1, True))
        self.assertEqual(n("left+nitro"), sa.Action(-1, False, True))
        self.assertEqual(n("straight+nitro_off"), sa.Action(0, False, False))
        self.assertEqual(n((1, False, True)), sa.Action(1, False, True))
        self.assertEqual(n({"turn": 0, "nitro": False}), sa.Action(0, False, False))
        with self.assertRaises(ValueError):
            n(5)


class RunnerTests(unittest.TestCase):
    def test_errors_fall_back_to_straight(self):
        source = "from snake_arena import Bot\nclass Boom(Bot):\n    name='Boom'\n    def on_tick(self, s):\n        raise RuntimeError('kaputt')\n"
        self.assertTrue(runner.load_bot(7, source, "boom")["ok"])
        st = make_state(["....."], [(0, 0, sa.RIGHT, None)])
        out = runner.tick(st.raw, [7])
        self.assertEqual(out["7"]["turn"], 0)
        self.assertIn("kaputt", out["7"]["error"])
        self.assertIn("Zeile 5", out["7"]["error"])
        runner.unload(7)

    def test_syntax_error_reported(self):
        res = runner.load_bot(8, "def kaputt(:\n", "bad")
        self.assertFalse(res["ok"])
        self.assertIn("SyntaxError", res["error"])

    def test_function_style_bot(self):
        source = "NAME = 'Funktion'\ndef on_tick(state):\n    return 'right'\n"
        res = runner.load_bot(9, source, "fn")
        self.assertEqual(res["name"], "Funktion")
        st = make_state([".....", "....."], [(0, 0, sa.RIGHT, None)])
        self.assertEqual(runner.tick(st.raw, [9])["9"]["turn"], 1)
        runner.unload(9)

    def test_time_limit(self):
        source = "import time\nfrom snake_arena import Bot\nclass Slow(Bot):\n    def on_tick(self, s):\n        time.sleep(1)\n"
        runner.load_bot(10, source, "slow")
        st = make_state(["....."], [(0, 0, sa.RIGHT, None)])
        out = runner.tick(st.raw, [10], time_budget_ms=30)
        # Zeitüberschreitung: Ersatz geradeaus, als Timeout markiert – kein Fehler
        self.assertTrue(out["10"]["timeout"])
        self.assertEqual(out["10"]["turn"], 0)
        self.assertNotIn("error", out["10"])
        self.assertLess(out["10"]["ms"], 500)
        report = runner.end(10, {})
        self.assertEqual(report["timeouts"], 1)
        self.assertEqual(report["errors"], 0)
        runner.unload(10)

    def test_time_limit_alter_name(self):
        source = "import time\nfrom snake_arena import Bot\nclass Slow(Bot):\n    def on_tick(self, s):\n        time.sleep(1)\n"
        runner.load_bot(11, source, "slow")
        st = make_state(["....."], [(0, 0, sa.RIGHT, None)])
        self.assertTrue(runner.tick(st.raw, [11], time_limit_ms=30)["11"]["timeout"])
        runner.unload(11)

    def test_budget_sichtbar(self):
        source = (
            "from snake_arena import Bot\n"
            "class B(Bot):\n"
            "    def on_start(self, game):\n"
            "        self.start_budget = game.time_budget_ms\n"
            "    def on_tick(self, s):\n"
            "        self.seen = (s.time_budget_ms, s.time_left_ms(), self.start_budget)\n"
            "        return 'right'\n"
        )
        runner.load_bot(12, source, "budget")
        st = make_state(["....."], [(0, 0, sa.RIGHT, None)])
        info = dict(INFO, time_budget_ms=25)
        runner.start(12, 0, info)
        out = runner.tick(st.raw, [12], time_budget_ms=40)
        self.assertEqual(out["12"]["turn"], 1)
        budget, left, start_budget = runner._slots[12].bot.seen
        self.assertEqual(budget, 40)
        self.assertTrue(0 < left <= 40)
        self.assertEqual(start_budget, 25)
        report = runner.end(12, {})
        self.assertEqual(report["moves"], 1)
        self.assertEqual(report["avg_budget_ms"], 40)
        self.assertGreaterEqual(report["max_ms"], 0)
        runner.unload(12)

    def test_ohne_budget_unbegrenzt(self):
        st = make_state(["....."], [(0, 0, sa.RIGHT, None)])
        self.assertIsNone(st.time_budget_ms)
        self.assertEqual(st.time_left_ms(), float("inf"))
        self.assertIsNone(sa.GameInfo(INFO, 0).time_budget_ms)

    def test_ohne_alarm_wird_spaete_antwort_verworfen(self):
        # Wie in Pyodide: kein Abbruch möglich, die zu späte Antwort zählt trotzdem als Timeout
        source = "import time\nfrom snake_arena import Bot\nclass Late(Bot):\n    def on_tick(self, s):\n        time.sleep(0.05)\n        return 'left+shoot'\n"
        runner.load_bot(13, source, "late")
        st = make_state(["....."], [(0, 0, sa.RIGHT, None)])
        out = runner.tick(st.raw, [13], time_budget_ms=20, use_alarm=False)
        self.assertTrue(out["13"]["timeout"])
        self.assertEqual(out["13"]["turn"], 0)
        self.assertFalse(out["13"]["shoot"])
        self.assertGreaterEqual(out["13"]["ms"], 45)
        # Mit genug Budget gilt dieselbe Antwort
        out = runner.tick(st.raw, [13], time_budget_ms=200, use_alarm=False)
        self.assertNotIn("timeout", out["13"])
        self.assertEqual(out["13"]["turn"], -1)
        self.assertEqual(runner.end(13, {})["timeouts"], 1)
        runner.unload(13)

    def test_js_tick_mit_budget(self):
        import json
        source = "import time\nfrom snake_arena import Bot\nclass Late(Bot):\n    def on_tick(self, s):\n        time.sleep(0.05)\n        return 'left'\n"
        runner.load_bot(14, source, "late")
        st = make_state(["....."], [(0, 0, sa.RIGHT, None)])
        out = json.loads(runner.js_tick(json.dumps(st.raw), "[14]", 15))
        self.assertTrue(out["14"]["timeout"])
        out = json.loads(runner.js_tick(json.dumps(st.raw), "[14]"))
        self.assertEqual(out["14"]["turn"], -1)
        runner.unload(14)


if __name__ == "__main__":
    unittest.main()
