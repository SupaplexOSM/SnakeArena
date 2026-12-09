import { describe, expect, it } from 'vitest';
import {
  CELL_TRAIL,
  DOWN,
  LEFT,
  RIGHT,
  Rng,
  UP,
  cellIndex,
  computeResults,
  computeSpawns,
  createGame,
  normalizeConfig,
  shootCooldownTicks,
  step,
  turnTowards,
  type Action,
  type PlayerInit,
  type Spawn,
} from '../src/engine';

const player = (name: string): PlayerInit => ({ name, color: '#39ff14', kind: 'human' });
const players = (n: number) => Array.from({ length: n }, (_, i) => player(`P${i + 1}`));
const straight: Action = { turn: 0, shoot: false };
const left: Action = { turn: -1, shoot: false };
const right: Action = { turn: 1, shoot: false };

function game(spawns: Spawn[], width = 20, height = 15) {
  return createGame({ width, height }, players(spawns.length), 1, spawns);
}

describe('Rng', () => {
  it('ist deterministisch', () => {
    const a = new Rng(42);
    const b = new Rng(42);
    const seqA = Array.from({ length: 10 }, () => a.next());
    const seqB = Array.from({ length: 10 }, () => b.next());
    expect(seqA).toEqual(seqB);
    expect(seqA.every((v) => v >= 0 && v < 1)).toBe(true);
  });

  it('liefert andere Folgen für andere Seeds', () => {
    expect(new Rng(1).next()).not.toBe(new Rng(2).next());
  });
});

describe('Konfiguration', () => {
  it('begrenzt Werte auf gültige Bereiche', () => {
    const c = normalizeConfig({ width: 5, height: 9999, maxPlayers: 99, tickMs: 1 });
    expect(c.width).toBe(20);
    expect(c.height).toBe(150);
    expect(c.maxPlayers).toBe(16);
    expect(c.tickMs).toBe(40);
  });

  it('rechnet Schüsse pro Sekunde in Ticks um', () => {
    expect(shootCooldownTicks({ tickMs: 85, shotsPerSecond: 1.7 })).toBe(7);
  });
});

describe('turnTowards', () => {
  it('erkennt Drehungen und verbietet 180°', () => {
    expect(turnTowards(UP, UP)).toBe(0);
    expect(turnTowards(UP, RIGHT)).toBe(1);
    expect(turnTowards(UP, LEFT)).toBe(-1);
    expect(turnTowards(UP, DOWN)).toBeNull();
  });
});

describe('Spawns', () => {
  it('verteilt 4 Spieler im Muster Richtung Ecken, auf halbem Weg zum Rand', () => {
    const spawns = computeSpawns({ width: 64, height: 48, spawnMode: 'pattern' }, 4, new Rng(1));
    expect(spawns).toHaveLength(4);
    const quadrants = spawns.map((s) => `${s.x < 32 ? 'L' : 'R'}${s.y < 24 ? 'T' : 'B'}`);
    expect(new Set(quadrants)).toEqual(new Set(['LT', 'RT', 'LB', 'RB']));
    for (const s of spawns) {
      expect(Math.abs(s.x - 31.5)).toBeGreaterThan(12);
      expect(Math.abs(s.x - 31.5)).toBeLessThan(20);
    }
  });

  it('erzeugt bei 16 Spielern lauter verschiedene Felder', () => {
    for (const mode of ['pattern', 'random'] as const) {
      const spawns = computeSpawns({ width: 64, height: 48, spawnMode: mode }, 16, new Rng(7));
      const keys = new Set(spawns.map((s) => `${s.x},${s.y}`));
      expect(keys.size).toBe(16);
      for (const s of spawns) {
        expect(s.x).toBeGreaterThanOrEqual(0);
        expect(s.x).toBeLessThan(64);
        expect(s.y).toBeGreaterThanOrEqual(0);
        expect(s.y).toBeLessThan(48);
      }
    }
  });

  it('ist bei gleichem Seed reproduzierbar', () => {
    const a = computeSpawns({ width: 64, height: 48, spawnMode: 'random' }, 6, new Rng(99));
    const b = computeSpawns({ width: 64, height: 48, spawnMode: 'random' }, 6, new Rng(99));
    expect(a).toEqual(b);
  });
});

describe('Bewegung', () => {
  it('fährt geradeaus und hinterlässt eine Spur', () => {
    const g = game([{ x: 5, y: 5, dir: RIGHT }]);
    step(g, [straight]);
    step(g, [straight]);
    const s = g.snakes[0]!;
    expect([s.x, s.y]).toEqual([7, 5]);
    expect(s.length).toBe(3);
    for (const x of [5, 6, 7]) {
      expect(g.grid.kind[cellIndex(g.grid, x, 5)]).toBe(CELL_TRAIL);
      expect(g.grid.owner[cellIndex(g.grid, x, 5)]).toBe(0);
    }
  });

  it('dreht relativ zur Fahrtrichtung', () => {
    const g = game([{ x: 5, y: 5, dir: RIGHT }]);
    step(g, [left]);
    expect(g.snakes[0]!.dir).toBe(UP);
    expect([g.snakes[0]!.x, g.snakes[0]!.y]).toEqual([5, 4]);
    step(g, [right]);
    expect(g.snakes[0]!.dir).toBe(RIGHT);
  });
});

describe('Kollisionen', () => {
  it('Außenwand beendet das Spiel', () => {
    const g = game([{ x: 0, y: 5, dir: LEFT }]);
    const ev = step(g, [straight]);
    expect(ev.deaths).toEqual([{ id: 0, cause: 'wall', killerId: null, x: 0, y: 5 }]);
    expect(g.snakes[0]!.alive).toBe(false);
    expect(ev.gameOver).toBe(true);
  });

  it('eigene Spur ist tödlich', () => {
    const g = game([{ x: 5, y: 5, dir: RIGHT }]);
    step(g, [straight]);
    step(g, [right]); // nach unten
    step(g, [right]); // nach links
    const ev = step(g, [right]); // nach oben in die eigene Spur
    expect(ev.deaths[0]!.cause).toBe('self');
  });

  it('fremde Spur ist tödlich und zählt als Kill', () => {
    const g = game([
      { x: 5, y: 5, dir: RIGHT },
      { x: 7, y: 3, dir: DOWN },
      { x: 15, y: 12, dir: UP },
    ]);
    step(g, [straight, straight, straight]); // A -> (6,5), B -> (7,4)
    step(g, [straight, straight, straight]); // A -> (7,5), B will (7,5): Kopf-an-Kopf
    expect(g.snakes[0]!.alive).toBe(false);
    expect(g.snakes[1]!.alive).toBe(false);
    expect(g.snakes[0]!.deathCause).toBe('headon');

    const g2 = game([
      { x: 5, y: 5, dir: RIGHT },
      { x: 7, y: 7, dir: UP },
      { x: 15, y: 12, dir: UP },
    ]);
    step(g2, [straight, straight, straight]); // A (6,5), B (7,6)
    step(g2, [straight, straight, straight]); // A (7,5), B will (7,5) => beide wollen dasselbe Feld
    expect(g2.snakes[0]!.deathCause).toBe('headon');
    expect(g2.snakes[1]!.deathCause).toBe('headon');

    const g3 = game([
      { x: 5, y: 5, dir: RIGHT },
      { x: 8, y: 7, dir: UP },
      { x: 15, y: 12, dir: UP },
    ]);
    step(g3, [straight, straight, straight]); // A (6,5), B (8,6)
    step(g3, [straight, straight, straight]); // A (7,5), B (8,5)
    step(g3, [straight, right, straight]); // A will (8,5) = Kopf von B? B dreht nach rechts -> (9,5)
    // A fährt in Bs alte Kopfzelle (jetzt Spur) => trail, Kill für B
    expect(g3.snakes[0]!.deathCause).toBe('trail');
    expect(g3.snakes[0]!.killerId).toBe(1);
    expect(g3.snakes[1]!.stats.kills).toBe(1);
    expect(g3.snakes[1]!.stats.heavyKills).toBe(0);
  });

  it('Frontal-Tausch tötet beide', () => {
    const g = game([
      { x: 5, y: 5, dir: RIGHT },
      { x: 6, y: 5, dir: LEFT },
      { x: 15, y: 12, dir: UP },
    ]);
    const ev = step(g, [straight, straight, straight]);
    expect(ev.deaths.map((d) => d.cause)).toEqual(['headon', 'headon']);
  });

  it('Spiel endet, wenn nur noch eine Schlange lebt', () => {
    const g = game([
      { x: 0, y: 5, dir: LEFT },
      { x: 10, y: 10, dir: UP },
    ]);
    const ev = step(g, [straight, straight]);
    expect(ev.gameOver).toBe(true);
    expect(g.status).toBe('over');
    expect(step(g, [straight, straight]).deaths).toEqual([]);
  });

  it('respektiert das Tick-Limit', () => {
    const g = createGame({ width: 40, height: 30, maxTicks: 3 }, players(2), 1, [
      { x: 10, y: 10, dir: UP },
      { x: 30, y: 20, dir: DOWN },
    ]);
    step(g, []);
    step(g, []);
    expect(step(g, []).gameOver).toBe(true);
    expect(g.snakes.every((s) => s.alive)).toBe(true);
  });
});

describe('Ergebnisse', () => {
  function finish(deathTicks: (number | null)[]) {
    const g = createGame({ width: 64, height: 48 }, players(deathTicks.length), 1);
    deathTicks.forEach((t, i) => {
      const s = g.snakes[i]!;
      s.alive = t === null;
      s.deathTick = t;
    });
    g.status = 'over';
    g.endTick = 100;
    g.tick = 100;
    return computeResults(g);
  }

  it('verteilt 0–50–100 % bei 3 Spielern', () => {
    const r = finish([10, null, 50]);
    expect(r.map((p) => [p.name, p.rank, p.winPercent])).toEqual([
      ['P2', 1, 100],
      ['P3', 2, 50],
      ['P1', 3, 0],
    ]);
    expect(r[0]!.survivedTicks).toBe(100);
  });

  it('gibt Solo-Spielern 0 %', () => {
    const r = finish([30]);
    expect(r.map((p) => [p.rank, p.winPercent])).toEqual([[1, 0]]);
  });

  it('verteilt 0–33–67–100 % bei 4 Spielern', () => {
    const r = finish([5, 20, 30, null]);
    expect(r.map((p) => Math.round(p.winPercent))).toEqual([100, 67, 33, 0]);
  });

  it('mittelt bei gleichzeitigem Ausscheiden', () => {
    const r = finish([5, 20, 20, null]);
    expect(r.map((p) => [p.name, p.rank, p.winPercent])).toEqual([
      ['P4', 1, 100],
      ['P2', 2, 50],
      ['P3', 2, 50],
      ['P1', 4, 0],
    ]);
  });

  it('gibt allen 50 %, wenn zwei gleichzeitig ausscheiden', () => {
    const r = finish([7, 7]);
    expect(r.map((p) => p.winPercent)).toEqual([50, 50]);
    expect(r.map((p) => p.rank)).toEqual([1, 1]);
  });
});

describe('Determinismus', () => {
  it('gleicher Seed und gleiche Eingaben ergeben dasselbe Spiel', () => {
    const run = () => {
      const g = createGame({ width: 40, height: 30, spawnMode: 'random' }, players(4), 1234);
      const rng = new Rng(5);
      while (g.status === 'running' && g.tick < 500) {
        step(
          g,
          g.snakes.map(() => ({ turn: (rng.int(3) - 1) as -1 | 0 | 1, shoot: false })),
        );
      }
      return { tick: g.tick, snakes: g.snakes.map((s) => [s.x, s.y, s.deathTick, s.deathCause]) };
    };
    expect(run()).toEqual(run());
  });
});
