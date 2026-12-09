"""Hugger – Referenz-KI, die sich an Wänden entlangschlängelt und so Platz spart. Schießt nie."""

from snake_arena import Action, Bot, STRAIGHT, TURN_LEFT, TURN_RIGHT


class Hugger(Bot):
    name = "Hugger"
    author = "Claude Agent"

    def on_tick(self, state):
        me = state.me
        best = None
        for turn in (TURN_LEFT, STRAIGHT, TURN_RIGHT):
            x, y = me.next_head(turn)
            if not state.can_enter(x, y):
                continue
            space = state.flood_fill((x, y), limit=150)
            # Angrenzende Hindernisse (Wände, Spuren, Rand) – je mehr, desto „enger am Rand“.
            touching = sum(1 for d in range(4) if not state.is_free(*state.step((x, y), d)))
            score = space * 10 + touching * 4 + (1 if turn == STRAIGHT else 0)
            if best is None or score > best[0]:
                best = (score, turn)
        return Action(best[1] if best else STRAIGHT)
