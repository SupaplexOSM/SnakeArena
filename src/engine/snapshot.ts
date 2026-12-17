import { normalizeConfig, secondsToTicks, type GameConfig, type Timing } from './config';
import { Rng } from './rng';
import { computeSpawns, type Spawn } from './spawn';
import {
  addSnake,
  cellIndex,
  type Item,
  type GameState,
  type GameStatus,
  type PlayerInit,
  type Projectile,
  type SnakeState,
} from './state';
import { CELL_EMPTY, CELL_TRAIL, type DeathCause } from './types';

/**
 * Vollständiger, JSON-fähiger Spielzustand – für Mehrspieler (Spielstart, Laufzeitbeitritt,
 * Neusynchronisation) und Tests.
 */
export interface Snapshot {
  v: 1;
  config: GameConfig;
  timing: Timing;
  seed: number;
  rng: number;
  tick: number;
  width: number;
  height: number;
  wrap: boolean;
  /** Raster als Base64 (kind, owner, link). */
  kind: string;
  owner: string;
  link: string;
  /** Alter der Spurzellen (fehlt in älteren Snapshots). */
  placed?: string;
  snakes: SnakeState[];
  projectiles: Projectile[];
  items: Item[];
  nextItemTick: number;
  suddenDeathRings: number;
  nextEntityId: number;
  status: GameStatus;
  endTick: number | null;
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

function fromBase64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** Bytes (z. B. aus Base64) als Int32Array, unabhängig von der Ausrichtung des Puffers. */
function int32From(bytes: Uint8Array): Int32Array {
  const out = new Int32Array(bytes.byteLength / 4);
  new Uint8Array(out.buffer).set(bytes);
  return out;
}

export function takeSnapshot(state: GameState): Snapshot {
  const { grid } = state;
  return {
    v: 1,
    config: state.config,
    timing: state.timing,
    seed: state.seed,
    rng: state.rng.state,
    tick: state.tick,
    width: grid.width,
    height: grid.height,
    wrap: grid.wrap,
    kind: toBase64(grid.kind),
    owner: toBase64(new Uint8Array(grid.owner.buffer, grid.owner.byteOffset, grid.owner.length)),
    link: toBase64(grid.link),
    placed: toBase64(new Uint8Array(grid.placed.buffer, grid.placed.byteOffset, grid.placed.byteLength)),
    snakes: structuredClone(state.snakes),
    projectiles: structuredClone(state.projectiles),
    items: structuredClone(state.items),
    nextItemTick: state.nextItemTick,
    suddenDeathRings: state.suddenDeathRings,
    nextEntityId: state.nextEntityId,
    status: state.status,
    endTick: state.endTick,
  };
}

export function restoreSnapshot(snap: Snapshot): GameState {
  const rng = new Rng(0);
  rng.state = snap.rng;
  const owner = fromBase64(snap.owner);
  return {
    config: normalizeConfig(snap.config),
    timing: snap.timing,
    seed: snap.seed,
    rng,
    tick: snap.tick,
    grid: {
      width: snap.width,
      height: snap.height,
      wrap: snap.wrap,
      kind: fromBase64(snap.kind),
      owner: new Int8Array(owner.buffer, owner.byteOffset, owner.length),
      link: fromBase64(snap.link),
      placed: snap.placed ? int32From(fromBase64(snap.placed)) : new Int32Array(snap.width * snap.height),
    },
    snakes: structuredClone(snap.snakes),
    projectiles: structuredClone(snap.projectiles),
    items: structuredClone(snap.items),
    nextItemTick: snap.nextItemTick,
    suddenDeathRings: snap.suddenDeathRings,
    nextEntityId: snap.nextEntityId,
    status: snap.status,
    endTick: snap.endTick,
  };
}

/**
 * Schnelle, tiefe Kopie eines Spielzustands (ohne Umweg über Base64) – z. B. für Zwischenstände
 * beim Rückwärts-Abspielen von Replays. Die Konfiguration wird geteilt (sie ändert sich nie).
 */
export function cloneState(state: GameState): GameState {
  const rng = new Rng(0);
  rng.state = state.rng.state;
  const { grid } = state;
  return {
    config: state.config,
    timing: state.timing,
    seed: state.seed,
    rng,
    tick: state.tick,
    grid: {
      width: grid.width,
      height: grid.height,
      wrap: grid.wrap,
      kind: grid.kind.slice(),
      owner: grid.owner.slice(),
      link: grid.link.slice(),
      placed: grid.placed.slice(),
    },
    snakes: structuredClone(state.snakes),
    projectiles: structuredClone(state.projectiles),
    items: structuredClone(state.items),
    nextItemTick: state.nextItemTick,
    suddenDeathRings: state.suddenDeathRings,
    nextEntityId: state.nextEntityId,
    status: state.status,
    endTick: state.endTick,
  };
}

/**
 * Kompakte Prüfsumme (FNV-1a) über alles, was das Spiel bestimmt. Weichen Host und Client
 * voneinander ab, unterscheiden sich die Prüfsummen.
 */
export function stateHash(state: GameState): number {
  let h = 0x811c9dc5;
  const mix = (v: number) => {
    h ^= v & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= (v >>> 8) & 0xff;
    h = Math.imul(h, 0x01000193);
  };
  mix(state.tick);
  mix(state.rng.state);
  mix(state.rng.state >>> 16);
  const { kind, owner } = state.grid;
  for (let i = 0; i < kind.length; i++) {
    if (kind[i] !== CELL_EMPTY) {
      mix(i);
      mix(kind[i]! * 31 + owner[i]!);
    }
  }
  for (const s of state.snakes) {
    mix(s.x);
    mix(s.y);
    mix(s.dir + (s.alive ? 8 : 0) + (s.nitroActive ? 16 : 0));
    mix(Math.round(s.nitro * 100));
    mix(s.shootCooldown);
  }
  for (const p of state.projectiles) {
    mix(p.x);
    mix(p.y);
  }
  for (const e of state.items) mix(e.x * 1000 + e.y);
  return h >>> 0;
}

/** Ein Spieler verlässt ein laufendes Spiel: seine Schlange scheidet sofort aus. */
export function retireSnake(state: GameState, id: number, cause: DeathCause = 'left'): void {
  const s = state.snakes[id];
  if (!s || !s.alive) return;
  s.alive = false;
  s.nitroActive = false;
  s.deathTick = state.tick;
  s.deathCause = cause;
  s.killerId = null;
}

/** Kurzer Schild für Spieler, die mitten im Spiel beitreten. */
export const JOIN_SHIELD_SECONDS = 2;

/** Fügt eine Schlange mitten im Spiel hinzu (Laufzeitbeitritt), mit kurzem Schutzschild. */
export function joinSnake(state: GameState, player: PlayerInit, spawn: Spawn): SnakeState {
  const s = addSnake(state, player, spawn);
  s.effects.shield = secondsToTicks(state.config, JOIN_SHIELD_SECONDS);
  return s;
}

/**
 * Sucht ein freies Startfeld für einen Laufzeitbeitritt – mit Abstand zu Spuren und Köpfen.
 * Nutzt einen eigenen Zufallsgenerator, damit der Spielzustand unberührt bleibt; der Host
 * schickt das Ergebnis an alle.
 */
export function findJoinSpawn(state: GameState, seed: number): Spawn {
  const { grid } = state;
  const blocked = (x: number, y: number) => {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= grid.width || ny >= grid.height) continue;
        if (grid.kind[cellIndex(grid, nx, ny)] !== CELL_EMPTY) return true;
      }
    }
    return state.snakes.some((s) => s.alive && Math.abs(s.x - x) + Math.abs(s.y - y) < 6);
  };
  const [spawn] = computeSpawns({ width: grid.width, height: grid.height, spawnMode: 'random' }, 1, new Rng(seed), blocked);
  return spawn!;
}

/** Wie viele Zellen gehören (noch) einer Schlange? Für Tests und Anzeigen. */
export function trailCells(state: GameState, id: number): number {
  let n = 0;
  for (let i = 0; i < state.grid.kind.length; i++) {
    if (state.grid.kind[i] === CELL_TRAIL && state.grid.owner[i] === id) n++;
  }
  return n;
}
