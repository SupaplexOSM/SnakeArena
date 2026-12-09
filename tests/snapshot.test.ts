import { describe, expect, it } from 'vitest';
import {
  Rng,
  createGame,
  findJoinSpawn,
  joinSnake,
  restoreSnapshot,
  retireSnake,
  stateHash,
  step,
  takeSnapshot,
  type Action,
  type Turn,
} from '../src/engine';

const players = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ name: `P${i}`, color: '#fff', kind: 'human' as const }));

function randomActions(rng: Rng, n: number): Action[] {
  return Array.from({ length: n }, () => ({
    turn: (rng.int(5) === 0 ? rng.int(3) - 1 : 0) as Turn,
    shoot: rng.chance(0.05),
    nitro: rng.chance(0.03) ? true : undefined,
  }));
}

describe('Snapshot', () => {
  it('ein wiederhergestellter Zustand läuft identisch weiter (auch nach JSON)', () => {
    const a = createGame({ width: 50, height: 40, extras: 'frequent', wrap: true }, players(4), 77);
    const rng = new Rng(3);
    for (let i = 0; i < 40; i++) step(a, randomActions(rng, 4));
    const b = restoreSnapshot(JSON.parse(JSON.stringify(takeSnapshot(a))));
    expect(stateHash(b)).toBe(stateHash(a));
    const rngA = new Rng(9);
    const rngB = new Rng(9);
    for (let i = 0; i < 200 && a.status === 'running'; i++) {
      step(a, randomActions(rngA, 4));
      step(b, randomActions(rngB, 4));
      expect(stateHash(b)).toBe(stateHash(a));
    }
    expect(b.snakes.map((s) => [s.x, s.y, s.alive])).toEqual(a.snakes.map((s) => [s.x, s.y, s.alive]));
  });

  it('die Prüfsumme erkennt Abweichungen', () => {
    const a = createGame({ width: 30, height: 20 }, players(2), 1);
    const before = stateHash(a);
    a.snakes[0]!.x++;
    expect(stateHash(a)).not.toBe(before);
  });
});

describe('Beitreten und Verlassen im laufenden Spiel', () => {
  it('Verlassen lässt die Schlange mit Ursache „left“ ausscheiden', () => {
    const g = createGame({ width: 30, height: 20 }, players(3), 1);
    step(g, []);
    retireSnake(g, 1);
    expect(g.snakes[1]!.alive).toBe(false);
    expect(g.snakes[1]!.deathCause).toBe('left');
    step(g, []);
    expect(g.status).toBe('running');
  });

  it('Beitretende bekommen ein freies Feld und einen kurzen Schild', () => {
    const g = createGame({ width: 40, height: 30, tickMs: 100 }, players(2), 1);
    for (let i = 0; i < 5; i++) step(g, []);
    const spawn = findJoinSpawn(g, 12345);
    const s = joinSnake(g, { name: 'NEU', color: '#0f0', kind: 'human' }, spawn);
    expect(s.id).toBe(2);
    expect(s.joinedTick).toBe(g.tick);
    expect(s.effects.shield).toBe(20);
    for (const other of g.snakes.slice(0, 2)) {
      expect(Math.abs(other.x - s.x) + Math.abs(other.y - s.y)).toBeGreaterThanOrEqual(6);
    }
    step(g, []);
    expect(s.alive).toBe(true);
  });
});
