import {
  CELL_EMPTY,
  CELL_TRAIL,
  Rng,
  stepPos,
  turnDir,
  type Action,
  type Dir,
  type GameState,
  type Grid,
  type Turn,
} from '../../engine';

/**
 * Vorläufiger Trainings-Bot in TypeScript, damit lokale Spiele schon vor der
 * Python-Schnittstelle Gegner haben (und fürs Attract-Mode-Menü).
 *
 * Strategie: von den drei Optionen die mit dem meisten erreichbaren Raum, leicht verrauscht.
 * Schießt sich frei, wenn hinter einer Wand deutlich mehr Platz ist, nutzt den Schild zum
 * Durchfahren und steuert erreichbare Extras an.
 */
export class TrainingBot {
  private readonly rng: Rng;

  constructor(seed: number, private readonly wobble = 0.08) {
    this.rng = new Rng(seed);
  }

  act(state: GameState, id: number): Action {
    const s = state.snakes[id]!;
    const { grid } = state;
    const heads = new Set(state.snakes.filter((o) => o.alive).map((o) => o.y * grid.width + o.x));
    const shielded = s.effects.shield > 1;
    const nearestExtra = (x: number, y: number) =>
      state.extras.reduce((m, e) => Math.min(m, Math.abs(e.x - x) + Math.abs(e.y - y)), Infinity);
    const extraDist = nearestExtra(s.x, s.y);

    let best: Turn = 0;
    let bestScore = -Infinity;
    for (const turn of [0, -1, 1] as Turn[]) {
      const d = turnDir(s.dir, turn);
      const next = stepPos(grid, s.x, s.y, d);
      let score: number;
      if (!next) score = -1000;
      else {
        const [nx, ny] = next;
        const i = ny * grid.width + nx;
        const kind = grid.kind[i];
        const passable = kind === CELL_EMPTY || (shielded && kind === CELL_TRAIL && !heads.has(i));
        if (!passable) score = -1000;
        else {
          score = floodFill(grid, nx, ny, 160);
          if (turn === 0) score += 4;
          score += this.rng.next() * 6;
          if (turn !== 0 && this.rng.chance(this.wobble)) score += 20;
          if (extraDist < 25 && nearestExtra(nx, ny) < extraDist) score += 12;
        }
      }
      if (score > bestScore) {
        bestScore = score;
        best = turn;
      }
    }

    // Freischießen: Wand direkt voraus (normales Segment, kein Kopf) und dahinter mehr Platz.
    if (s.shootCooldown === 0 && s.burstLeft === 0) {
      const ahead = stepPos(grid, s.x, s.y, s.dir);
      if (ahead) {
        const [ax, ay] = ahead;
        const ai = ay * grid.width + ax;
        if (grid.kind[ai] === CELL_TRAIL && !heads.has(ai)) {
          const behind = floodFill(grid, ax, ay, 160);
          if (behind > bestScore + 15 || bestScore < 0) return { turn: 0, shoot: true };
        }
      }
      // Gelegentlich auf Wände voraus feuern; mit Heavy auf Gegnerköpfe in Schusslinie.
      if (this.aimAtWallOrHead(state, id, heads) && this.rng.chance(s.effects.heavy > 0 ? 0.6 : 0.05)) {
        return { turn: best, shoot: best === 0 };
      }
    }
    return { turn: best, shoot: false };
  }

  private aimAtWallOrHead(state: GameState, id: number, heads: Set<number>): boolean {
    const s = state.snakes[id]!;
    const { grid } = state;
    let pos: [number, number] | null = [s.x, s.y];
    for (let k = 1; k <= 12; k++) {
      pos = stepPos(grid, pos[0], pos[1], s.dir);
      if (!pos) return false;
      if (k < 2) continue;
      const i = pos[1] * grid.width + pos[0];
      if (heads.has(i)) return s.effects.heavy > 0;
      if (grid.kind[i] !== CELL_EMPTY) return k <= 4;
    }
    return false;
  }
}

let visited = new Int32Array(0);
let stamp = 0;
const stack: number[] = [];

/** Größe des erreichbaren freien Raums ab (x, y), begrenzt auf `cap` Felder. */
export function floodFill(grid: Grid, x: number, y: number, cap: number): number {
  const size = grid.width * grid.height;
  if (visited.length !== size) {
    visited = new Int32Array(size);
    stamp = 0;
  }
  stamp++;
  stack.length = 0;
  stack.push(y * grid.width + x);
  visited[y * grid.width + x] = stamp;
  let count = 0;
  while (stack.length > 0 && count < cap) {
    const i = stack.pop()!;
    count++;
    const cx = i % grid.width;
    const cy = (i - cx) / grid.width;
    for (let d = 0; d < 4; d++) {
      const n = stepPos(grid, cx, cy, d as Dir);
      if (!n) continue;
      const ni = n[1] * grid.width + n[0];
      if (visited[ni] === stamp || grid.kind[ni] !== 0) continue;
      visited[ni] = stamp;
      stack.push(ni);
    }
  }
  return count;
}
