import {
  CELL_EMPTY,
  CELL_TRAIL,
  CELL_WALL,
  RULES,
  suddenDeathInfo,
  type Action,
  type GameState,
  type Turn,
} from '../engine';

/**
 * Datenformat zwischen Spiel und Python-KIs (siehe python/snake_arena.py und docs/KI-SCHNITTSTELLE.md).
 * Wird im Browser (Pyodide) und in den Turnieren (CPython) identisch verwendet.
 */

export interface RawSnake {
  id: number;
  name: string;
  ai: string | null;
  alive: boolean;
  x: number;
  y: number;
  dir: number;
  length: number;
  shoot_cooldown: number;
  burst_left: number;
  effects: { triple: number; shield: number; heavy: number; rapid: number };
  /** Nitro-Ladung in Ticks Fahrzeit. */
  nitro: number;
  nitro_active: boolean;
  stats: { shots: number; kills: number; heavy_kills: number; segments_destroyed: number; items: Record<string, number> };
  death_cause: string | null;
}

export interface RawState {
  tick: number;
  width: number;
  height: number;
  /** Durchlässige Ränder: Felder jenseits des Rands liegen auf der gegenüberliegenden Seite. */
  wrap: boolean;
  /** 0 = leer, 1 = Arena-Wand, 2 + id = Spur der Schlange `id`. */
  cells: number[];
  snakes: RawSnake[];
  projectiles: { id: number; owner: number; x: number; y: number; dir: number; heavy: boolean }[];
  items: { id: number; type: string; x: number; y: number; ttl: number }[];
  sudden_death: { enabled: boolean; active: boolean; closed_rings: number; next_ring_tick: number };
}

export interface RawGameInfo {
  width: number;
  height: number;
  seed: number;
  players: { id: number; name: string; ai: string | null }[];
  config: Record<string, unknown>;
  timing: Record<string, number>;
  rules: Record<string, unknown>;
  /** Zeitbudget pro Zug in ms zu Spielbeginn (siehe `timeBudget.ts`); fehlt = nicht festgelegt. */
  time_budget_ms?: number;
}

export function encodeCells(state: GameState): number[] {
  const { kind, owner } = state.grid;
  const out = new Array<number>(kind.length);
  for (let i = 0; i < kind.length; i++) {
    const k = kind[i];
    if (k === CELL_EMPTY) out[i] = 0;
    else if (k === CELL_WALL) out[i] = 1;
    else if (k === CELL_TRAIL) out[i] = 2 + owner[i]!;
    else out[i] = 1;
  }
  return out;
}

export function encodeState(state: GameState): RawState {
  const sd = suddenDeathInfo(state);
  return {
    tick: state.tick,
    width: state.grid.width,
    height: state.grid.height,
    wrap: state.grid.wrap,
    cells: encodeCells(state),
    snakes: state.snakes.map((s) => ({
      id: s.id,
      name: s.name,
      ai: s.aiId ?? null,
      alive: s.alive,
      x: s.x,
      y: s.y,
      dir: s.dir,
      length: s.length,
      shoot_cooldown: s.shootCooldown,
      burst_left: s.burstLeft,
      effects: { ...s.effects },
      nitro: Math.round(s.nitro * 100) / 100,
      nitro_active: s.nitroActive,
      stats: {
        shots: s.stats.shots,
        kills: s.stats.kills,
        heavy_kills: s.stats.heavyKills,
        segments_destroyed: s.stats.segmentsDestroyed,
        items: { ...s.stats.items },
      },
      death_cause: s.deathCause,
    })),
    projectiles: state.projectiles.map((p) => ({ id: p.id, owner: p.owner, x: p.x, y: p.y, dir: p.dir, heavy: p.heavy })),
    items: state.items.map((e) => ({ id: e.id, type: e.type, x: e.x, y: e.y, ttl: e.expireTick - state.tick })),
    sudden_death: {
      enabled: sd.enabled,
      active: sd.active,
      closed_rings: sd.closedRings,
      next_ring_tick: sd.nextRingTick,
    },
  };
}

export function encodeGameInfo(state: GameState, timeBudgetMs?: number): RawGameInfo {
  return {
    ...(timeBudgetMs ? { time_budget_ms: timeBudgetMs } : {}),
    width: state.grid.width,
    height: state.grid.height,
    seed: state.seed,
    players: state.snakes.map((s) => ({ id: s.id, name: s.name, ai: s.aiId ?? null })),
    config: { ...state.config, suddenDeath: { ...state.config.suddenDeath } },
    timing: { ...state.timing },
    rules: {
      projectileSpeed: RULES.projectileSpeed,
      tripleBurst: RULES.tripleBurst,
      nitroSpeed: RULES.nitroSpeed,
    },
  };
}

export interface RawActionResult {
  turn: number;
  shoot: boolean;
  nitro?: boolean | null;
  ms: number;
  error?: string;
  /** Zeitlimit überschritten: Ersatzaktion „geradeaus“. */
  timeout?: boolean;
}

export function decodeAction(raw: RawActionResult | undefined): Action {
  if (!raw) return { turn: 0, shoot: false };
  if (raw.timeout) return TIMEOUT_ACTION;
  if (raw.error) return { turn: 0, shoot: false, fallback: 'error' };
  const turn = raw.turn === -1 || raw.turn === 1 ? (raw.turn as Turn) : 0;
  const action: Action = { turn, shoot: raw.shoot === true };
  if (raw.nitro === true || raw.nitro === false) action.nitro = raw.nitro;
  return action;
}

/** Ersatzaktion, wenn eine KI nicht rechtzeitig geantwortet hat. */
export const TIMEOUT_ACTION: Action = { turn: 0, shoot: false, fallback: 'timeout' };
