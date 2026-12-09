import { suddenDeathInfo, type GameState } from '../engine';

/**
 * Spannung eines laufenden Spiels für die Musik, 0 (ruhig) … 1 (Finale):
 * steigt, je weniger Schlangen übrig sind, im Duell und rund um Sudden Death.
 */
export function gameIntensity(state: GameState): number {
  if (state.status === 'over') return 0.25;
  const total = state.snakes.length;
  const alive = state.snakes.filter((s) => s.alive).length;
  let x = 0.35;
  if (total > 1) {
    x += (1 - alive / total) * 0.3;
    if (alive === 2 && total > 2) x += 0.1;
  }
  const sd = suddenDeathInfo(state);
  if (sd.enabled) {
    if (sd.active) x += 0.4;
    else if ((state.timing.suddenDeathStart - state.tick) * state.config.tickMs <= 30000) x += 0.2;
  }
  return Math.max(0, Math.min(1, x));
}
