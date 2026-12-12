import { describe, expect, it } from 'vitest';
import {
  CELL_TRAIL,
  CELL_WALL,
  DOWN,
  LEFT,
  RIGHT,
  UP,
  cellIndex,
  createGame,
  normalizeConfig,
  step,
  type Action,
  type GameConfig,
  type GameState,
  type Spawn,
} from '../src/engine';
import { KeyboardInput, SPLIT_KEYS, toKeyEvent } from '../src/game/input';
import { decodeAction, encodeAction } from '../src/stats/replay';

const go: Action = { turn: 0, shoot: false };
const nitroOn: Action = { turn: 0, shoot: false, nitro: true };
const nitroOff: Action = { turn: 0, shoot: false, nitro: false };

function game(spawns: Spawn[], extra: Partial<GameConfig> = {}): GameState {
  return createGame(
    { width: 40, height: 20, tickMs: 100, extras: 'off', suddenDeath: { enabled: false, startSeconds: 240 }, ...extra },
    spawns.map((_, i) => ({ name: `P${i}`, color: '#fff', kind: 'human' as const })),
    1,
    spawns,
  );
}
const two = (): Spawn[] => [
  { x: 2, y: 5, dir: RIGHT },
  { x: 20, y: 15, dir: UP },
];

describe('Nitro', () => {
  it('startet voll und fährt 2 Felder pro Tick', () => {
    const g = game(two());
    const s = g.snakes[0]!;
    expect(g.timing.nitroMax).toBe(25); // 2,5 s bei 100 ms
    expect(s.nitro).toBe(25);
    const ev = step(g, [nitroOn, go]);
    expect(ev.nitroStarts).toEqual([0]);
    expect([s.x, s.y]).toEqual([4, 5]);
    expect(g.grid.kind[cellIndex(g.grid, 3, 5)]).toBe(CELL_TRAIL);
    expect(s.nitro).toBe(24);
    expect(s.length).toBe(3);
    expect(s.stats.nitroUses).toBe(1);
    expect(s.stats.nitroTicks).toBe(1);
  });

  it('bleibt an, bis es ausgeschaltet wird oder leer ist', () => {
    const g = game(two());
    const s = g.snakes[0]!;
    step(g, [nitroOn, go]);
    step(g, [go, go]);
    expect(s.nitroActive).toBe(true);
    step(g, [nitroOff, go]);
    expect(s.nitroActive).toBe(false);
    const x = s.x;
    step(g, [go, go]);
    expect(s.x).toBe(x + 1);
    expect(s.stats.nitroTicks).toBe(2);
  });

  it('schaltet sich bei leerem Speicher ab und lädt dann langsam nach', () => {
    const g = game([
      { x: 1, y: 5, dir: RIGHT },
      { x: 5, y: 18, dir: RIGHT },
    ], { width: 60 });
    const s = g.snakes[0]!;
    step(g, [nitroOn, go]);
    for (let i = 0; i < 40 && s.nitroActive; i++) step(g, [go, go]);
    expect(s.nitroActive).toBe(false);
    expect(s.stats.nitroTicks).toBe(25);
    expect(s.nitro).toBe(0);
    // Mit weniger als einem Tick Ladung lässt sich Nitro nicht einschalten; es lädt nach
    step(g, [nitroOn, go]);
    expect(s.nitroActive).toBe(false);
    expect(s.stats.nitroUses).toBe(1);
    expect(s.nitro).toBeCloseTo(25 / g.timing.nitroRecharge, 5);
  });

  it('teilweise Nutzung lässt den Rest im Speicher', () => {
    const g = game(two());
    const s = g.snakes[0]!;
    step(g, [nitroOn, go]);
    step(g, [go, go]);
    step(g, [nitroOff, go]);
    expect(s.nitro).toBeCloseTo(23 + 25 / g.timing.nitroRecharge, 5);
  });

  it('prüft Kollisionen auch auf dem zweiten Feld', () => {
    const g = game(two());
    g.grid.kind[cellIndex(g.grid, 4, 5)] = CELL_WALL;
    step(g, [nitroOn, go]);
    expect(g.snakes[0]!.alive).toBe(false);
    expect(g.snakes[0]!.deathCause).toBe('wall');
    expect(g.snakes[0]!.nitroActive).toBe(false);
    expect([g.snakes[0]!.x, g.snakes[0]!.y]).toEqual([3, 5]);
  });

  it('sammelt Extras auch auf dem Zwischenfeld ein', () => {
    const g = game(two());
    g.extras.push({ id: 9, type: 'shield', x: 3, y: 5, spawnTick: 0, expireTick: 999 });
    const ev = step(g, [nitroOn, go]);
    expect(ev.pickups).toHaveLength(1);
    expect(g.snakes[0]!.effects.shield).toBeGreaterThan(0);
  });

  it('wer mit Nitro in einen stillstehenden Kopf fährt, scheidet aus', () => {
    const g = game([
      { x: 2, y: 5, dir: RIGHT },
      { x: 5, y: 5, dir: DOWN },
      { x: 30, y: 15, dir: UP },
    ]);
    step(g, [nitroOn, go, go]); // A: (3,5),(4,5); B: (5,6)
    step(g, [go, { turn: 1, shoot: false }, go]); // A: (5,5) = Bs alte Kopfzelle (Spur) -> tot
    expect(g.snakes[0]!.deathCause).toBe('trail');
  });
});

describe('Nitro-Steuerung per Tastatur', () => {
  // Node hat kein KeyboardEvent – die Eingabe nutzt nur type, code und repeat
  const key = (type: 'keydown' | 'keyup', code: string, repeat = false) => ({ type, code, repeat }) as KeyboardEvent;

  it('Nitro läuft, solange die Taste gehalten wird', () => {
    const dir = RIGHT;
    const input = new KeyboardInput(() => dir);
    expect(input.nextAction(dir, false).nitro).toBeUndefined();
    expect(input.handleKey(key('keydown', 'ShiftLeft'))).toBe(true);
    expect(input.nextAction(dir, false).nitro).toBe(true);
    input.handleKey(key('keydown', 'ShiftLeft', true)); // Wiederholung ändert nichts
    expect(input.nextAction(dir, true).nitro).toBe(true);
    expect(input.handleKeyUp(key('keyup', 'ShiftLeft'))).toBe(true);
    expect(input.nextAction(dir, true).nitro).toBe(false);
    expect(input.nextAction(dir, false).nitro).toBeUndefined();
  });

  it('kurzer Druck zwischen zwei Ticks zündet trotzdem', () => {
    const input = new KeyboardInput(() => RIGHT);
    input.handleKey(key('keydown', 'ShiftRight'));
    input.handleKeyUp(key('keyup', 'ShiftRight'));
    expect(input.nextAction(RIGHT, false).nitro).toBe(true);
    expect(input.nextAction(RIGHT, true).nitro).toBe(false);
  });

  it('leerer Speicher: erst nach Loslassen wieder zünden', () => {
    const input = new KeyboardInput(() => RIGHT);
    input.handleKey(key('keydown', 'ShiftLeft'));
    expect(input.nextAction(RIGHT, false).nitro).toBe(true);
    expect(input.nextAction(RIGHT, true).nitro).toBe(true);
    // Speicher leer: Engine hat Nitro abgeschaltet, Taste noch gehalten
    expect(input.nextAction(RIGHT, false).nitro).toBeUndefined();
    expect(input.nextAction(RIGHT, false).nitro).toBeUndefined();
    input.handleKeyUp(key('keyup', 'ShiftLeft'));
    input.handleKey(key('keydown', 'ShiftLeft'));
    expect(input.nextAction(RIGHT, false).nitro).toBe(true);
  });

  it('Richtungstasten schalten kein Nitro mehr', () => {
    const input = new KeyboardInput(() => RIGHT);
    input.pressDir(RIGHT);
    expect(input.nextAction(RIGHT, false)).toEqual({ turn: 0, shoot: false, nitro: undefined });
    input.pressDir(LEFT);
    expect(input.nextAction(RIGHT, false)).toEqual({ turn: 0, shoot: false, nitro: undefined });
    input.pressDir(UP);
    expect(input.nextAction(RIGHT, false).turn).toBe(-1);
  });

  it('Splitscreen: Schuss und Nitro je Spieler getrennt', () => {
    const p1 = new KeyboardInput(() => RIGHT, SPLIT_KEYS[0]);
    const p2 = new KeyboardInput(() => RIGHT, SPLIT_KEYS[1]);
    expect(p1.handleKey(key('keydown', 'Tab'))).toBe(true);
    expect(p2.handleKey(key('keydown', 'Tab'))).toBe(false);
    expect(p2.handleKey(key('keydown', 'Enter'))).toBe(true);
    expect(p2.handleKey(key('keydown', 'ShiftRight'))).toBe(true);
    expect(p1.nextAction(RIGHT, false)).toEqual({ turn: 0, shoot: false, nitro: true });
    expect(p2.nextAction(RIGHT, false)).toEqual({ turn: 0, shoot: true, nitro: true });
  });

  it('übersetzt Tasten fürs Netz inkl. Loslassen', () => {
    expect(toKeyEvent(key('keydown', 'ShiftLeft'))).toEqual({ k: 'nitro', on: true });
    expect(toKeyEvent(key('keyup', 'ShiftLeft'))).toEqual({ k: 'nitro', on: false });
    expect(toKeyEvent(key('keyup', 'Space'))).toBeNull();
    const input = new KeyboardInput(() => RIGHT);
    input.apply({ k: 'nitro', on: true });
    expect(input.nextAction(RIGHT, false).nitro).toBe(true);
    input.apply({ k: 'nitro', on: false });
    expect(input.nextAction(RIGHT, true).nitro).toBe(false);
  });
});

describe('Replay-Kodierung mit Nitro', () => {
  it('kodiert alle Kombinationen in einem Zeichen', () => {
    for (const turn of [-1, 0, 1] as const) {
      for (const shoot of [false, true]) {
        for (const nitro of [undefined, true, false]) {
          const a: Action = nitro === undefined ? { turn, shoot } : { turn, shoot, nitro };
          const ch = encodeAction(a);
          expect(ch).toHaveLength(1);
          expect(decodeAction(ch)).toEqual(a);
        }
      }
    }
  });
});

describe('Nitro-Einstellungen', () => {
  it('lässt sich abschalten', () => {
    const g = game(two(), { nitro: { enabled: false, durationSeconds: 2.5, rechargeSeconds: 12 } });
    const s = g.snakes[0]!;
    expect(g.timing.nitroMax).toBe(0);
    expect(s.nitro).toBe(0);
    step(g, [nitroOn, go]);
    expect(s.nitroActive).toBe(false);
    expect(s.x).toBe(3);
    for (let i = 0; i < 5; i++) step(g, [go, go]);
    expect(s.nitro).toBe(0);
  });

  it('Dauer und Ladezeit sind einstellbar', () => {
    const g = game(two(), { nitro: { enabled: true, durationSeconds: 1, rechargeSeconds: 5 } });
    expect(g.timing.nitroMax).toBe(10);
    expect(g.timing.nitroRecharge).toBe(50);
    const s = g.snakes[0]!;
    step(g, [nitroOn, go]);
    step(g, [nitroOff, go]);
    expect(s.nitro).toBeCloseTo(9 + 10 / 50, 5);
  });

  it('begrenzt die Werte auf gültige Bereiche', () => {
    const c = normalizeConfig({ nitro: { enabled: true, durationSeconds: 99, rechargeSeconds: 0 } });
    expect(c.nitro).toEqual({ enabled: true, durationSeconds: 5, rechargeSeconds: 3 });
    expect(normalizeConfig({}).nitro).toEqual({ enabled: true, durationSeconds: 2.5, rechargeSeconds: 12 });
  });
});
