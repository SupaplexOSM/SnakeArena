import { computeTiming, normalizeConfig, type GameConfig, type Timing } from './config';
import { Rng } from './rng';
import { computeSpawns, type Spawn } from './spawn';
import {
  CELL_EMPTY,
  CELL_TRAIL,
  DX,
  DY,
  opposite,
  type DeathCause,
  type Dir,
  type PlayerKind,
} from './types';

export interface PlayerInit {
  name: string;
  color: string;
  kind: PlayerKind;
  /** Kennung der KI (Dateiname), nur bei `kind === 'ai'`. */
  aiId?: string;
}

export type ExtraType = 'triple' | 'shield' | 'heavy' | 'rapid';
export const EXTRA_TYPES: readonly ExtraType[] = ['triple', 'shield', 'heavy', 'rapid'];

export interface SnakeStats {
  shots: number;
  extras: Record<ExtraType, number>;
  segmentsDestroyed: number;
  kills: number;
  /** Davon Kopftreffer mit Heavy Shot. */
  heavyKills: number;
  /** Ticks, in denen Nitro aktiv war. */
  nitroTicks: number;
  /** Wie oft Nitro eingeschaltet wurde. */
  nitroUses: number;
  /** Ticks, in denen die KI nicht rechtzeitig geantwortet hat (Ersatz: geradeaus). */
  timeouts: number;
  /** Ticks, in denen die KI einen Fehler geworfen hat (Ersatz: geradeaus). */
  errorTicks: number;
}

/** Aktive Effekte: verbleibende Ticks. */
export interface SnakeEffects {
  triple: number;
  shield: number;
  heavy: number;
  /** Rapid Fire: kürzere Nachladezeit. */
  rapid: number;
}

export interface SnakeState {
  /** Index in `GameState.snakes`, zugleich Besitzer-ID im Raster. */
  id: number;
  name: string;
  color: string;
  kind: PlayerKind;
  aiId?: string;
  alive: boolean;
  /** Kopfposition. */
  x: number;
  y: number;
  dir: Dir;
  joinedTick: number;
  deathTick: number | null;
  deathCause: DeathCause | null;
  killerId: number | null;
  /**
   * Im Tick des Ausscheidens fuhr die KI ohne eigenen Steuerbefehl geradeaus – wegen
   * Zeitüberschreitung oder Fehler (siehe `Action.fallback`).
   */
  fallbackDeath?: 'timeout' | 'error';
  /** Anzahl gelegter Segmente (inkl. Kopf). */
  length: number;
  /** Verbleibende Ticks bis zum nächsten möglichen Schuss. */
  shootCooldown: number;
  /** Noch abzufeuernde Projektile der laufenden Triple-Salve. */
  burstLeft: number;
  /**
   * Ein normales Projektil hat den Kopf getroffen: Die aktuelle Kopfzelle wird beim
   * Weiterfahren nicht zur Wand (es entsteht eine Lücke).
   */
  gapPending: boolean;
  effects: SnakeEffects;
  /** Nitro-Ladung in Ticks Fahrzeit (0 … timing.nitroMax, mit Nachkommastellen). */
  nitro: number;
  nitroActive: boolean;
  stats: SnakeStats;
}

export interface Projectile {
  id: number;
  owner: number;
  x: number;
  y: number;
  dir: Dir;
  heavy: boolean;
  /** Zurückgelegte Felder (begrenzt die Reichweite bei durchlässigen Rändern). */
  traveled: number;
}

export interface ExtraItem {
  id: number;
  type: ExtraType;
  x: number;
  y: number;
  spawnTick: number;
  expireTick: number;
}

/** Spielfeld als flache Arrays (Index = y * width + x). */
export interface Grid {
  width: number;
  height: number;
  kind: Uint8Array;
  /** Besitzer-ID der Zelle, -1 = niemand. */
  owner: Int8Array;
  /** Durchlässige Ränder (siehe `GameConfig.wrap`). */
  wrap: boolean;
  /**
   * Verbindungen zu Nachbarzellen derselben Schlange als Bitmaske (1 = oben, 2 = rechts,
   * 4 = unten, 8 = links), d. h. die Reihenfolge der Segmente. Für Darstellung und KIs.
   */
  link: Uint8Array;
  /** Tick, in dem die Zelle zur Spur wurde (für die Kill-Wertung: nur frische Spuren zählen). */
  placed: Int32Array;
}

/** Bit in `Grid.link` für eine Richtung. */
export function linkBit(dir: Dir): number {
  return 1 << dir;
}

export type GameStatus = 'running' | 'over';

export interface GameState {
  config: GameConfig;
  timing: Timing;
  seed: number;
  rng: Rng;
  tick: number;
  grid: Grid;
  snakes: SnakeState[];
  projectiles: Projectile[];
  extras: ExtraItem[];
  /** Tick, an dem das nächste Extra erscheinen soll (-1 = keine Extras). */
  nextExtraTick: number;
  /** Anzahl bereits geschlossener Sudden-Death-Ringe. */
  suddenDeathRings: number;
  nextEntityId: number;
  status: GameStatus;
  endTick: number | null;
}

export function createGrid(width: number, height: number, wrap = false): Grid {
  const owner = new Int8Array(width * height);
  owner.fill(-1);
  return {
    width,
    height,
    kind: new Uint8Array(width * height),
    owner,
    wrap,
    link: new Uint8Array(width * height),
    placed: new Int32Array(width * height),
  };
}

export function cellIndex(grid: Grid, x: number, y: number): number {
  return y * grid.width + x;
}

export function inBounds(grid: Grid, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < grid.width && y < grid.height;
}

/**
 * Ein Schritt von (x, y) in Richtung `dir`. Bei durchlässigen Rändern geht es auf der
 * gegenüberliegenden Seite weiter, sonst ist das Ergebnis `null`, wenn das Feld verlassen wird.
 */
export function stepPos(grid: Grid, x: number, y: number, dir: Dir): [number, number] | null {
  let nx = x + DX[dir]!;
  let ny = y + DY[dir]!;
  if (inBounds(grid, nx, ny)) return [nx, ny];
  if (!grid.wrap) return null;
  nx = (nx + grid.width) % grid.width;
  ny = (ny + grid.height) % grid.height;
  return [nx, ny];
}

/** Nachbarfeld (8er-Nachbarschaft möglich) unter Berücksichtigung durchlässiger Ränder. */
export function offsetPos(grid: Grid, x: number, y: number, dx: number, dy: number): [number, number] | null {
  let nx = x + dx;
  let ny = y + dy;
  if (inBounds(grid, nx, ny)) return [nx, ny];
  if (!grid.wrap) return null;
  nx = (nx + grid.width) % grid.width;
  ny = (ny + grid.height) % grid.height;
  return [nx, ny];
}

export function isFree(grid: Grid, x: number, y: number): boolean {
  return inBounds(grid, x, y) && grid.kind[y * grid.width + x] === CELL_EMPTY;
}

/** Leert eine Zelle und entfernt Verbindungen der Nachbarn zu ihr. */
export function clearCell(grid: Grid, i: number): void {
  grid.kind[i] = CELL_EMPTY;
  grid.owner[i] = -1;
  grid.link[i] = 0;
  const x = i % grid.width;
  const y = (i - x) / grid.width;
  for (let d = 0 as Dir; d < 4; d = (d + 1) as Dir) {
    const n = stepPos(grid, x, y, d);
    if (!n) continue;
    grid.link[n[1] * grid.width + n[0]]! &= ~linkBit(opposite(d));
  }
}

/**
 * Erstellt ein neues Spiel. Ohne `spawns` werden die Startpositionen aus der Konfiguration berechnet.
 */
export function createGame(
  configInput: Partial<GameConfig>,
  players: readonly PlayerInit[],
  seed: number,
  spawns?: readonly Spawn[],
): GameState {
  if (players.length === 0) throw new Error('Mindestens ein Spieler nötig');
  if (players.length > 16) throw new Error('Höchstens 16 Spieler');
  const config = normalizeConfig(configInput);
  const timing = computeTiming(config);
  const rng = new Rng(seed);
  const grid = createGrid(config.width, config.height, config.wrap);
  const starts = spawns ?? computeSpawns(config, players.length, rng);

  const state: GameState = {
    config,
    timing,
    seed,
    rng,
    tick: 0,
    grid,
    snakes: [],
    projectiles: [],
    extras: [],
    nextExtraTick: -1,
    suddenDeathRings: 0,
    nextEntityId: 1,
    status: 'running',
    endTick: null,
  };
  if (timing.extraInterval > 0) {
    state.nextExtraTick = Math.round(timing.extraInterval * (0.5 + rng.next() * 0.5));
  }
  players.forEach((p, i) => addSnake(state, p, starts[i]!));
  return state;
}

/** Fügt eine Schlange an einer Startposition hinzu (auch für Laufzeitbeitritt). */
export function addSnake(state: GameState, player: PlayerInit, spawn: Spawn): SnakeState {
  const id = state.snakes.length;
  const snake: SnakeState = {
    id,
    name: player.name,
    color: player.color,
    kind: player.kind,
    aiId: player.aiId,
    alive: true,
    x: spawn.x,
    y: spawn.y,
    dir: spawn.dir,
    joinedTick: state.tick,
    deathTick: null,
    deathCause: null,
    killerId: null,
    length: 1,
    shootCooldown: 0,
    burstLeft: 0,
    gapPending: false,
    effects: { triple: 0, shield: 0, heavy: 0, rapid: 0 },
    nitro: state.timing.nitroMax,
    nitroActive: false,
    stats: {
      shots: 0,
      extras: { triple: 0, shield: 0, heavy: 0, rapid: 0 },
      segmentsDestroyed: 0,
      kills: 0,
      heavyKills: 0,
      nitroTicks: 0,
      nitroUses: 0,
      timeouts: 0,
      errorTicks: 0,
    },
  };
  const i = cellIndex(state.grid, spawn.x, spawn.y);
  state.grid.kind[i] = CELL_TRAIL;
  state.grid.owner[i] = id;
  state.grid.placed[i] = state.tick;
  state.snakes.push(snake);
  return snake;
}

export function aliveSnakes(state: GameState): SnakeState[] {
  return state.snakes.filter((s) => s.alive);
}

/** Ring-Nummer einer Zelle (Abstand zum Rand); Sudden Death schließt Ring für Ring. */
export function ringOf(grid: Grid, x: number, y: number): number {
  return Math.min(x, y, grid.width - 1 - x, grid.height - 1 - y);
}

/** Informationen zum Sudden Death für Anzeige und KIs. */
export function suddenDeathInfo(state: GameState): {
  enabled: boolean;
  active: boolean;
  closedRings: number;
  nextRingTick: number;
} {
  const t = state.timing;
  if (t.suddenDeathStart < 0) {
    return { enabled: false, active: false, closedRings: 0, nextRingTick: -1 };
  }
  return {
    enabled: true,
    active: state.tick >= t.suddenDeathStart,
    closedRings: state.suddenDeathRings,
    nextRingTick: t.suddenDeathStart + state.suddenDeathRings * t.suddenDeathInterval,
  };
}
