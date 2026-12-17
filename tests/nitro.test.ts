import { describe, expect, it } from 'vitest';
import {
  CELL_TRAIL,
  CELL_WALL,
  DOWN,
  RIGHT,
  UP,
  cellIndex,
  createGame,
  normalizeConfig,
  step,
  type Action,
  type Dir,
  type GameConfig,
  type GameState,
  type Spawn,
} from '../src/engine';
import { KeyboardInput, NITRO_HOLD_MS, SPLIT_KEYS, toKeyEvent } from '../src/game/input';
import { decodeAction, encodeAction } from '../src/stats/replay';

const go: Action = { turn: 0, shoot: false };
const nitroOn: Action = { turn: 0, shoot: false, nitro: true };
const nitroOff: Action = { turn: 0, shoot: false, nitro: false };

function game(spawns: Spawn[], extra: Partial<GameConfig> = {}): GameState {
  return createGame(
    { width: 40, height: 20, tickMs: 100, items: 'off', suddenDeath: { enabled: false, startSeconds: 240 }, ...extra },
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

  it('sammelt Items auch auf dem Zwischenfeld ein', () => {
    const g = game(two());
    g.items.push({ id: 9, type: 'shield', x: 3, y: 5, spawnTick: 0, expireTick: 999 });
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

describe('Nitro-Steuerung per Tastatur (Fahrtrichtung halten)', () => {
  // Node hat kein KeyboardEvent – die Eingabe nutzt nur type, code und repeat
  const key = (type: 'keydown' | 'keyup', code: string, repeat = false) => ({ type, code, repeat }) as KeyboardEvent;
  /** Eingabe mit steuerbarer Uhr und Fahrtrichtung. */
  function setup(start: Dir = RIGHT) {
    const env = { t: 0, dir: start };
    const input = new KeyboardInput(() => env.dir, undefined, () => env.t);
    return { env, input };
  }

  it('Nitro läuft, solange die Taste der Fahrtrichtung gehalten wird', () => {
    const { input } = setup();
    expect(input.nextAction(RIGHT, false).nitro).toBeUndefined();
    expect(input.handleKey(key('keydown', 'ArrowRight'))).toBe(true);
    expect(input.nextAction(RIGHT, false)).toEqual({ turn: 0, shoot: false, nitro: true });
    input.handleKey(key('keydown', 'ArrowRight', true)); // Wiederholung ändert nichts
    expect(input.nextAction(RIGHT, true).nitro).toBe(true);
    expect(input.handleKeyUp(key('keyup', 'ArrowRight'))).toBe(true);
    expect(input.nextAction(RIGHT, true).nitro).toBe(false);
    expect(input.nextAction(RIGHT, false).nitro).toBeUndefined();
  });

  it('kurzer Druck in Fahrtrichtung zwischen zwei Ticks zündet trotzdem', () => {
    const { input } = setup();
    input.handleKey(key('keydown', 'KeyD'));
    input.handleKeyUp(key('keyup', 'KeyD'));
    expect(input.nextAction(RIGHT, false).nitro).toBe(true);
    expect(input.nextAction(RIGHT, true).nitro).toBe(false);
  });

  it('kurzes Lenken zündet nie Nitro', () => {
    const { env, input } = setup();
    input.handleKey(key('keydown', 'ArrowUp'));
    expect(input.nextAction(RIGHT, false)).toEqual({ turn: -1, shoot: false, nitro: undefined });
    env.dir = UP;
    env.t = NITRO_HOLD_MS - 50;
    expect(input.nextAction(UP, false).nitro).toBeUndefined();
    input.handleKeyUp(key('keyup', 'ArrowUp'));
    env.t = NITRO_HOLD_MS + 100;
    expect(input.nextAction(UP, false).nitro).toBeUndefined();
  });

  it('nach dem Abbiegen weiter gehalten: Nitro nach NITRO_HOLD_MS', () => {
    const { env, input } = setup();
    input.handleKey(key('keydown', 'ArrowUp'));
    expect(input.nextAction(RIGHT, false).turn).toBe(-1);
    env.dir = UP;
    env.t = NITRO_HOLD_MS;
    expect(input.nextAction(UP, false).nitro).toBe(true);
    input.handleKeyUp(key('keyup', 'ArrowUp'));
    expect(input.nextAction(UP, true).nitro).toBe(false);
  });

  it('Gegenrichtung halten bewirkt nichts', () => {
    const { env, input } = setup();
    input.handleKey(key('keydown', 'ArrowLeft'));
    env.t = 2000;
    expect(input.nextAction(RIGHT, false)).toEqual({ turn: 0, shoot: false, nitro: undefined });
  });

  it('leerer Speicher: erst nach Loslassen wieder zünden', () => {
    const { input } = setup();
    input.handleKey(key('keydown', 'ArrowRight'));
    expect(input.nextAction(RIGHT, false).nitro).toBe(true);
    expect(input.nextAction(RIGHT, true).nitro).toBe(true);
    // Speicher leer: Engine hat Nitro abgeschaltet, Taste noch gehalten
    expect(input.nextAction(RIGHT, false).nitro).toBeUndefined();
    expect(input.nextAction(RIGHT, false).nitro).toBeUndefined();
    input.handleKeyUp(key('keyup', 'ArrowRight'));
    input.handleKey(key('keydown', 'ArrowRight'));
    expect(input.nextAction(RIGHT, false).nitro).toBe(true);
  });

  it('Umschalttaste ist keine Nitro-Taste mehr', () => {
    const { input } = setup();
    expect(input.handleKey(key('keydown', 'ShiftLeft'))).toBe(false);
    expect(input.nextAction(RIGHT, false).nitro).toBeUndefined();
  });

  it('Splitscreen: Nitro je Spieler über die eigenen Richtungstasten', () => {
    const p1 = new KeyboardInput(() => RIGHT, SPLIT_KEYS[0]);
    const p2 = new KeyboardInput(() => RIGHT, SPLIT_KEYS[1]);
    expect(p1.handleKey(key('keydown', 'KeyD'))).toBe(true);
    expect(p2.handleKey(key('keydown', 'KeyD'))).toBe(false);
    expect(p1.nextAction(RIGHT, false).nitro).toBe(true);
    expect(p2.nextAction(RIGHT, false).nitro).toBeUndefined();
  });

  it('übersetzt Tasten fürs Netz inkl. Loslassen', () => {
    expect(toKeyEvent(key('keydown', 'ArrowRight'))).toEqual({ k: 'dir', d: RIGHT, r: undefined });
    expect(toKeyEvent(key('keyup', 'ArrowRight'))).toEqual({ k: 'dir', d: RIGHT, up: true });
    expect(toKeyEvent(key('keydown', 'Space'))).toEqual({ k: 'shoot' });
    expect(toKeyEvent(key('keyup', 'Space'))).toEqual({ k: 'shoot', up: true });
    expect(toKeyEvent(key('keydown', 'ShiftLeft'))).toBeNull();
    const input = new KeyboardInput(() => RIGHT);
    input.apply({ k: 'dir', d: RIGHT });
    expect(input.nextAction(RIGHT, false).nitro).toBe(true);
    input.apply({ k: 'dir', d: RIGHT, up: true });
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
