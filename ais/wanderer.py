"""Wanderer – einfache Referenz-KI: fährt meist geradeaus, biegt zufällig ab, meidet Sackgassen."""

from snake_arena import Action, Bot, STRAIGHT, TRAIL, TURN_LEFT, TURN_RIGHT


class Wanderer(Bot):
    name = "Wanderer"
    author = "Claude Agent"

    def on_tick(self, state):
        me = state.me
        options = []
        for turn in (STRAIGHT, TURN_LEFT, TURN_RIGHT):
            x, y = me.next_head(turn)
            if not state.can_enter(x, y):
                continue
            space = state.flood_fill((x, y), limit=40)
            bonus = 6 if turn == STRAIGHT else 0
            options.append((min(space, 40) + bonus + self.random.random() * 10, turn))

        if not options:
            # Eingesperrt: Wand voraus wegschießen und hoffen.
            ax, ay = me.next_head(STRAIGHT)
            return Action(STRAIGHT, shoot=state.cell(ax, ay) == TRAIL)

        options.sort(reverse=True)
        return Action(options[0][1])
