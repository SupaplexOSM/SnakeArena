import type { GameState } from './state';
import type { DeathCause } from './types';

export interface Placement {
  id: number;
  name: string;
  /** 1 = bester Platz. Gleichzeitig Ausgeschiedene teilen sich den Rang. */
  rank: number;
  /** Normierter Sieg-Prozentwert, 0–100. */
  winPercent: number;
  survivedTicks: number;
  deathTick: number | null;
  deathCause: DeathCause | null;
}

/**
 * Platzierungen und Sieg-Prozentwerte.
 *
 * Die zuerst ausgeschiedene Schlange bekommt 0 %, die letzte Überlebende 100 %,
 * dazwischen linear (Position i von n => i/(n-1)). Scheiden mehrere im selben Tick aus,
 * erhalten sie den Mittelwert ihrer Positionen. Wer allein spielt, kann nicht gewinnen: 0 %.
 * Sortierung: beste zuerst.
 */
export function computeResults(state: GameState): Placement[] {
  const n = state.snakes.length;
  const endTick = state.endTick ?? state.tick;
  const order = [...state.snakes].sort(
    (a, b) => (a.deathTick ?? Infinity) - (b.deathTick ?? Infinity),
  );

  const placements: Placement[] = [];
  let pos = 0;
  while (pos < n) {
    const key = order[pos]!.deathTick;
    let end = pos;
    while (end + 1 < n && order[end + 1]!.deathTick === key) end++;
    const avgPos = (pos + end) / 2;
    const winPercent = n > 1 ? (avgPos / (n - 1)) * 100 : 0;
    const rank = n - end; // Anzahl Schlangen, die mindestens so gut sind
    for (let i = pos; i <= end; i++) {
      const s = order[i]!;
      placements.push({
        id: s.id,
        name: s.name,
        rank,
        winPercent,
        survivedTicks: (s.deathTick ?? endTick) - s.joinedTick,
        deathTick: s.deathTick,
        deathCause: s.deathCause,
      });
    }
    pos = end + 1;
  }
  return placements.sort((a, b) => a.rank - b.rank || a.id - b.id);
}
