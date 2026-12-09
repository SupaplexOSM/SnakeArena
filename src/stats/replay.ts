import { ENGINE_VERSION, createGame, type Action, type GameState, type Turn } from '../engine';
import type { Replay } from './types';

/**
 * Kodiert eine Aktion als ein Zeichen (Basis 36, '0'–'h'):
 * (Drehung + 1) + 3 * Schuss + 6 * Nitro (0 = beibehalten, 1 = ein, 2 = aus).
 */
export function encodeAction(a: Action | undefined): string {
  if (!a) return '-';
  const nitro = a.nitro === undefined ? 0 : a.nitro ? 1 : 2;
  return (a.turn + 1 + (a.shoot ? 3 : 0) + 6 * nitro).toString(36);
}

export function decodeAction(ch: string): Action | undefined {
  if (ch === '-' || ch === undefined) return undefined;
  const v = parseInt(ch, 36);
  const nitroCode = Math.floor(v / 6);
  const rest = v % 6;
  const action: Action = { turn: ((rest % 3) - 1) as Turn, shoot: rest >= 3 };
  if (nitroCode === 1) action.nitro = true;
  else if (nitroCode === 2) action.nitro = false;
  return action;
}

/** Erstellt ein Replay aus einem beendeten Spiel und den Aktionen aller Ticks. */
export function createReplay(id: string, time: string, state: GameState, actions: (Action | undefined)[][]): Replay {
  const n = state.snakes.length;
  let encoded = '';
  for (const tick of actions) {
    for (let i = 0; i < n; i++) encoded += encodeAction(tick[i]);
  }
  return {
    id,
    time,
    engineVersion: ENGINE_VERSION,
    seed: state.seed,
    ticks: actions.length,
    config: state.config,
    players: state.snakes.map((s) => ({ ai: s.aiId ?? 'human', name: s.name, color: s.color })),
    actions: encoded,
  };
}

/**
 * Spielt ein Replay ab: liefert den Startzustand und eine Funktion, die die Aktionen eines
 * Ticks liefert. Wirft, wenn die Regel-Version nicht passt.
 */
export function openReplay(replay: Replay): { state: GameState; actionsAt: (tickIndex: number) => (Action | undefined)[] } {
  if (replay.engineVersion !== ENGINE_VERSION) {
    throw new Error(`Replay ${replay.id} stammt von Regel-Version ${replay.engineVersion}, aktuell ist ${ENGINE_VERSION}`);
  }
  const state = createGame(
    replay.config,
    replay.players.map((p) => ({ name: p.name, color: p.color, kind: 'ai' as const, aiId: p.ai })),
    replay.seed,
  );
  const n = replay.players.length;
  return {
    state,
    actionsAt: (t) => Array.from({ length: n }, (_, i) => decodeAction(replay.actions[t * n + i]!)),
  };
}
