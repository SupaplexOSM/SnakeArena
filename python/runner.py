"""
Lädt KI-Skripte und ruft sie pro Tick auf.

Zwei Betriebsarten mit identischem Verhalten:

* **Pyodide (Browser):** ``load``/``start``/``tick``/``end`` werden direkt aus JavaScript
  aufgerufen; Argumente und Rückgaben sind JSON-Strings.
* **CPython (Turniere):** ``python runner.py`` liest pro Zeile ein JSON-Kommando von stdin
  und schreibt pro Zeile eine JSON-Antwort nach stdout::

      {"cmd": "load", "handle": 0, "source": "...", "name": "claudopus"}
      {"cmd": "start", "handle": 0, "me": 2, "info": {...}}
      {"cmd": "tick", "state": {...}, "handles": [0, 1], "time_limit_ms": 50}
      {"cmd": "end", "handle": 0, "result": {...}}
      {"cmd": "unload", "handle": 0}
"""

from __future__ import annotations

import json
import sys
import time
import traceback
import types

import snake_arena as sa

MAX_ERROR_LEN = 400


class _FunctionBot(sa.Bot):
    """Erlaubt KIs ohne Klasse: eine Moduldatei mit ``def on_tick(state): ...``."""

    def __init__(self, module):
        super().__init__()
        self._module = module
        self.name = getattr(module, "NAME", getattr(module, "name", "Unbenannt"))
        self.author = getattr(module, "AUTHOR", getattr(module, "author", ""))

    def on_start(self, game):
        fn = getattr(self._module, "on_start", None)
        if fn:
            fn(game)

    def on_tick(self, state):
        return self._module.on_tick(state)


class _Slot:
    __slots__ = ("bot", "me", "info", "errors", "last_error", "total_ms", "ticks", "slow_ticks", "timeouts")

    def __init__(self, bot):
        self.bot = bot
        self.me = 0
        self.info = None
        self.errors = 0
        self.last_error = None
        self.total_ms = 0.0
        self.ticks = 0
        self.slow_ticks = 0
        # Zeitüberschreitungen (Ersatz: geradeaus) – getrennt von echten Fehlern gezählt
        self.timeouts = 0


_slots: dict = {}


def _short_error(exc: BaseException) -> str:
    tb = traceback.extract_tb(exc.__traceback__)
    where = ""
    for frame in reversed(tb):
        if frame.filename.startswith("<ai:"):
            where = f" (Zeile {frame.lineno})"
            break
    return f"{type(exc).__name__}: {exc}{where}"[:MAX_ERROR_LEN]


def load_bot(handle: int, source: str, name: str) -> dict:
    """Führt ``source`` als eigenes Modul aus und instanziiert die Bot-Klasse."""
    module = types.ModuleType(f"ai_{handle}_{name}")
    module.__dict__["__file__"] = f"<ai:{name}>"
    try:
        code = compile(source, f"<ai:{name}>", "exec")
        exec(code, module.__dict__)
        candidates = [
            obj
            for obj in module.__dict__.values()
            if isinstance(obj, type) and issubclass(obj, sa.Bot) and obj is not sa.Bot
            and obj.__module__ == module.__name__
        ]
        if candidates:
            bot = candidates[0]()
        elif callable(module.__dict__.get("on_tick")):
            bot = _FunctionBot(module)
        else:
            return {"ok": False, "error": "Keine Bot-Klasse und keine Funktion on_tick gefunden"}
    except BaseException as exc:  # noqa: BLE001 – KI-Code darf beliebig scheitern
        return {"ok": False, "error": _short_error(exc)}
    _slots[handle] = _Slot(bot)
    return {"ok": True, "name": str(getattr(bot, "name", name)), "author": str(getattr(bot, "author", ""))}


def start(handle: int, me: int, info: dict) -> dict:
    slot = _slots.get(handle)
    if slot is None:
        return {"ok": False, "error": "unbekannter Bot"}
    slot.me = me
    slot.info = sa.GameInfo(info, me)
    slot.bot.random.seed((int(info.get("seed", 0)) * 1000003 + me) & 0xFFFFFFFF)
    try:
        slot.bot.on_start(slot.info)
    except BaseException as exc:  # noqa: BLE001
        slot.errors += 1
        slot.last_error = _short_error(exc)
        return {"ok": False, "error": slot.last_error}
    return {"ok": True}


class _TimeLimit(Exception):
    pass


def _set_alarm(ms):
    """Zeitlimit per Signal (nur CPython unter Unix). Gibt eine Aufräumfunktion zurück."""
    try:
        import signal

        if not ms or not hasattr(signal, "setitimer"):
            return lambda: None

        def handler(_sig, _frame):
            raise _TimeLimit()

        old = signal.signal(signal.SIGALRM, handler)
        signal.setitimer(signal.ITIMER_REAL, ms / 1000.0)

        def clear():
            signal.setitimer(signal.ITIMER_REAL, 0)
            signal.signal(signal.SIGALRM, old)

        return clear
    except (ImportError, ValueError, OSError):
        return lambda: None


def tick(raw_state: dict, handles: list, time_limit_ms=None, slow_ms: float = 50.0) -> dict:
    """Ruft ``on_tick`` für alle ``handles`` auf. Fehler und Zeitüberschreitung => geradeaus."""
    results = {}
    for handle in handles:
        slot = _slots.get(handle)
        if slot is None:
            continue
        state = sa.GameState(raw_state, slot.me, slot.info)
        if not state.me.alive:
            continue
        t0 = time.perf_counter()
        clear = _set_alarm(time_limit_ms)
        error = None
        timed_out = False
        try:
            action = sa.normalize_action(slot.bot.on_tick(state))
        except _TimeLimit:
            action = sa.Action()
            timed_out = True
        except BaseException as exc:  # noqa: BLE001
            action = sa.Action()
            error = _short_error(exc)
        finally:
            clear()
        ms = (time.perf_counter() - t0) * 1000.0
        slot.ticks += 1
        slot.total_ms += ms
        if ms > slow_ms:
            slot.slow_ticks += 1
        if error:
            slot.errors += 1
            slot.last_error = error
        if timed_out:
            slot.timeouts += 1
        entry = {"turn": action.turn, "shoot": action.shoot, "nitro": action.nitro, "ms": round(ms, 2)}
        if error:
            entry["error"] = error
        if timed_out:
            entry["timeout"] = True
        results[str(handle)] = entry
    return results


def end(handle: int, result: dict) -> dict:
    slot = _slots.get(handle)
    if slot is None:
        return {"ok": False}
    try:
        slot.bot.on_end(result)
    except BaseException:  # noqa: BLE001
        pass
    return {
        "ok": True,
        "errors": slot.errors,
        "last_error": slot.last_error,
        "avg_ms": round(slot.total_ms / slot.ticks, 3) if slot.ticks else 0,
        "slow_ticks": slot.slow_ticks,
        "timeouts": slot.timeouts,
    }


def unload(handle: int) -> dict:
    _slots.pop(handle, None)
    return {"ok": True}


# --- JSON-String-Varianten für Pyodide ------------------------------------------------


def js_load(handle, source, name):
    return json.dumps(load_bot(int(handle), str(source), str(name)))


def js_start(handle, me, info_json):
    return json.dumps(start(int(handle), int(me), json.loads(info_json)))


def js_tick(state_json, handles_json):
    return json.dumps(tick(json.loads(state_json), json.loads(handles_json)))


def js_end(handle, result_json):
    return json.dumps(end(int(handle), json.loads(result_json)))


def js_unload(handle):
    return json.dumps(unload(int(handle)))


# --- CPython: JSON-Zeilen über stdin/stdout ------------------------------------------


def _serve() -> None:
    # Ausgaben der KIs (print) dürfen das Protokoll nicht stören.
    protocol_out = sys.stdout
    sys.stdout = sys.stderr
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
            cmd = msg.get("cmd")
            if cmd == "load":
                reply = load_bot(msg["handle"], msg["source"], msg.get("name", "ai"))
            elif cmd == "start":
                reply = start(msg["handle"], msg["me"], msg["info"])
            elif cmd == "tick":
                reply = {"actions": tick(msg["state"], msg["handles"], msg.get("time_limit_ms"))}
            elif cmd == "end":
                reply = end(msg["handle"], msg.get("result", {}))
            elif cmd == "unload":
                reply = unload(msg["handle"])
            elif cmd == "ping":
                reply = {"ok": True}
            elif cmd == "quit":
                break
            else:
                reply = {"ok": False, "error": f"unbekanntes Kommando {cmd!r}"}
        except Exception as exc:  # noqa: BLE001
            reply = {"ok": False, "error": f"Protokollfehler: {exc}"}
        protocol_out.write(json.dumps(reply) + "\n")
        protocol_out.flush()


if __name__ == "__main__":
    _serve()
