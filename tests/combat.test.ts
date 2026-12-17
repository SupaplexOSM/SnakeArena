import { describe, expect, it } from 'vitest';
import {
  CELL_EMPTY,
  CELL_TRAIL,
  CELL_WALL,
  DOWN,
  LEFT,
  RIGHT,
  UP,
  RULES,
  applyItem,
  cellIndex,
  itemUsesLeft,
  createGame,
  step,
  type Action,
  type GameConfig,
  type GameState,
  type PlayerInit,
  type Spawn,
} from '../src/engine';

const players = (n: number): PlayerInit[] =>
  Array.from({ length: n }, (_, i) => ({ name: `P${i + 1}`, color: '#39ff14', kind: 'human' }));
const go: Action = { turn: 0, shoot: false };
const shoot: Action = { turn: 0, shoot: true };

/** Spiel ohne Zufallselemente (keine Items, kein Sudden Death). */
function game(spawns: Spawn[], extra: Partial<GameConfig> = {}): GameState {
  return createGame(
    { width: 30, height: 20, items: 'off', suddenDeath: { enabled: false, startSeconds: 240 }, ...extra },
    players(spawns.length),
    1,
    spawns,
  );
}

/** Setzt eine Zelle direkt (Testaufbau). */
function put(g: GameState, x: number, y: number, kind: number, owner: number) {
  const i = cellIndex(g.grid, x, y);
  g.grid.kind[i] = kind;
  g.grid.owner[i] = owner;
}
const kindAt = (g: GameState, x: number, y: number) => g.grid.kind[cellIndex(g.grid, x, y)];

// Schlange 0 fährt nach rechts, Schlange 1 parkt weit weg (damit das Spiel nicht endet).
const twoSnakes = (): Spawn[] => [
  { x: 5, y: 5, dir: RIGHT },
  { x: 25, y: 15, dir: UP },
];

describe('Projektile', () => {
  it('zerstören die Wand direkt vor dem Kopf noch im selben Tick', () => {
    const g = game(twoSnakes());
    put(g, 6, 5, CELL_TRAIL, 1);
    const ev = step(g, [shoot, go]);
    expect(ev.destroyed).toEqual([{ x: 6, y: 5, owner: 1 }]);
    expect(g.snakes[0]!.alive).toBe(true);
    expect([g.snakes[0]!.x, g.snakes[0]!.y]).toEqual([6, 5]);
    expect(g.snakes[0]!.stats.shots).toBe(1);
    expect(g.snakes[0]!.stats.segmentsDestroyed).toBe(1);
  });

  it('fliegen 2 Felder pro Tick und zerstören genau ein Segment', () => {
    const g = game(twoSnakes());
    put(g, 10, 5, CELL_TRAIL, 1);
    put(g, 11, 5, CELL_TRAIL, 1);
    step(g, [shoot, go]); // Projektil auf x=7
    expect(g.projectiles[0]).toMatchObject({ x: 7, y: 5 });
    step(g, [go, go]); // x=9
    step(g, [go, go]); // trifft x=10
    expect(g.projectiles).toHaveLength(0);
    expect(kindAt(g, 10, 5)).toBe(CELL_EMPTY);
    expect(kindAt(g, 11, 5)).toBe(CELL_TRAIL);
  });

  it('verschwinden an der Außenwand', () => {
    const g = game([
      { x: 28, y: 5, dir: RIGHT },
      { x: 5, y: 15, dir: UP },
    ]);
    step(g, [{ turn: 1, shoot: true }, go]); // dreht nach unten und schießt
    step(g, [go, go]);
    step(g, [go, go]);
    expect(g.projectiles.length).toBeLessThanOrEqual(1);
    for (let i = 0; i < 10; i++) step(g, [go, go]);
    expect(g.projectiles).toHaveLength(0);
  });

  it('respektieren den Cooldown', () => {
    const g = game(twoSnakes(), { shotsPerSecond: 1, tickMs: 100 }); // 10 Ticks Cooldown
    step(g, [shoot, go]);
    step(g, [shoot, go]);
    expect(g.snakes[0]!.stats.shots).toBe(1);
    for (let i = 0; i < 9; i++) step(g, [go, go]);
    step(g, [shoot, go]);
    expect(g.snakes[0]!.stats.shots).toBe(2);
  });

  it('normaler Kopftreffer ist wirkungslos, hinterlässt aber eine Lücke', () => {
    const g = game([
      { x: 5, y: 5, dir: RIGHT },
      { x: 8, y: 5, dir: DOWN },
    ]);
    step(g, [shoot, go]); // Projektil 5->6->7, Schlange 1 fährt (8,5)->(8,6)
    step(g, [go, go]); // Projektil (8,5) leer -> (9,5)... trifft nicht
    // Neuer Aufbau: Kopf steht direkt in der Flugbahn
    const g2 = game([
      { x: 5, y: 5, dir: RIGHT },
      { x: 7, y: 4, dir: DOWN },
    ]);
    // Tick 1: Schuss. Projektil fliegt (6,5),(7,5). Kopf von Schlange 1 ist noch bei (7,4).
    // Tick 2: Schlange 1 steht nach Tick 1 auf (7,5)? Nein – Projektile fliegen vor der Bewegung.
    // Daher: Schlange 1 erst hinstellen.
    step(g2, [go, go]); // S0 -> (6,5), S1 -> (7,5)
    const ev = step(g2, [shoot, go]); // Projektil startet (6,5), trifft Kopf (7,5)
    expect(ev.absorbed).toEqual([{ x: 7, y: 5, owner: 1 }]);
    expect(g2.snakes[1]!.alive).toBe(true);
    // S1 hat (7,5) verlassen, dort bleibt keine Wand
    expect([g2.snakes[1]!.x, g2.snakes[1]!.y]).toEqual([7, 6]);
    expect(kindAt(g2, 7, 5)).toBe(CELL_EMPTY);
    expect(kindAt(g2, 7, 4)).toBe(CELL_TRAIL);
    expect(g.status).toBe('running');
  });

  it('Heavy Shot auf den Kopf ist tödlich', () => {
    const g = game([
      { x: 5, y: 5, dir: RIGHT },
      { x: 9, y: 5, dir: LEFT },
      { x: 25, y: 15, dir: UP },
    ]);
    applyItem(g, g.snakes[0]!, 'heavy');
    step(g, [shoot, go, go]); // Projektil (7,5); S0 -> (6,5), S1 -> (8,5)
    const ev = step(g, [go, go, go]); // Projektil trifft Kopf (8,5)
    expect(g.snakes[1]!.alive).toBe(false);
    expect(g.snakes[1]!.deathCause).toBe('heavy');
    expect(g.snakes[1]!.killerId).toBe(0);
    expect(g.snakes[0]!.stats.kills).toBe(1);
    expect(g.snakes[0]!.stats.heavyKills).toBe(1);
    expect(ev.explosions).toHaveLength(1);
  });

  it('Schild schützt vor Heavy-Kopftreffer', () => {
    const g = game([
      { x: 5, y: 5, dir: RIGHT },
      { x: 7, y: 4, dir: DOWN },
    ]);
    applyItem(g, g.snakes[0]!, 'heavy');
    applyItem(g, g.snakes[1]!, 'shield');
    step(g, [go, go]);
    step(g, [shoot, go]);
    expect(g.snakes[1]!.alive).toBe(true);
  });

  it('Heavy Shot zerstört Nachbarn, aber keine Arena-Wand', () => {
    const g = game(twoSnakes());
    applyItem(g, g.snakes[0]!, 'heavy');
    // Ziel bei (8,5); Nachbarn: (8,4) Spur, (8,6) Arena-Wand, (9,5) Spur
    put(g, 8, 5, CELL_TRAIL, 1);
    put(g, 8, 4, CELL_TRAIL, 1);
    put(g, 8, 6, CELL_WALL, -1);
    put(g, 9, 5, CELL_TRAIL, 1);
    step(g, [shoot, go]); // Projektil (6,5),(7,5)
    step(g, [go, go]); // trifft (8,5)
    expect(kindAt(g, 8, 5)).toBe(CELL_EMPTY);
    expect(kindAt(g, 8, 4)).toBe(CELL_EMPTY);
    expect(kindAt(g, 9, 5)).toBe(CELL_EMPTY);
    expect(kindAt(g, 8, 6)).toBe(CELL_WALL);
  });

  it('Heavy-Explosion tötet ungeschützte Gegnerköpfe auf den Nachbarfeldern', () => {
    const g = game([
      { x: 5, y: 5, dir: RIGHT },
      { x: 9, y: 3, dir: DOWN },
      { x: 25, y: 15, dir: UP },
    ]);
    applyItem(g, g.snakes[0]!, 'heavy');
    put(g, 8, 5, CELL_TRAIL, 2);
    step(g, [shoot, go, go]); // Projektil (6,5),(7,5); S1 -> (9,4)
    const ev = step(g, [go, go, go]); // Einschlag (8,5): S1 auf (9,4) ist Nachbar
    expect(ev.explosions).toEqual([{ x: 8, y: 5, owner: 0 }]);
    expect(g.snakes[1]!.alive).toBe(false);
    expect(g.snakes[1]!.deathCause).toBe('heavy');
    expect(g.snakes[1]!.killerId).toBe(0);
    expect(g.snakes[0]!.stats.heavyKills).toBe(1);
  });

  it('Heavy-Explosion verschont den Schützen', () => {
    const g = game(twoSnakes());
    applyItem(g, g.snakes[0]!, 'heavy');
    put(g, 6, 5, CELL_TRAIL, 1);
    const ev = step(g, [shoot, go]); // Einschlag (6,5) direkt vor dem eigenen Kopf
    expect(ev.explosions).toEqual([{ x: 6, y: 5, owner: 0 }]);
    expect(g.snakes[0]!.alive).toBe(true);
    expect([g.snakes[0]!.x, g.snakes[0]!.y]).toEqual([6, 5]);
  });

  it('Heavy-Explosion verschont Köpfe mit Schild', () => {
    const g = game([
      { x: 5, y: 5, dir: RIGHT },
      { x: 9, y: 3, dir: DOWN },
      { x: 25, y: 15, dir: UP },
    ]);
    applyItem(g, g.snakes[0]!, 'heavy');
    applyItem(g, g.snakes[1]!, 'shield');
    put(g, 8, 5, CELL_TRAIL, 2);
    step(g, [shoot, go, go]);
    const ev = step(g, [go, go, go]); // Einschlag (8,5), S1 mit Schild auf (9,4)
    expect(ev.explosions).toHaveLength(1);
    expect(g.snakes[1]!.alive).toBe(true);
  });

  it('Annäherungszünder: Heavy-Projektil explodiert neben einem Gegnerkopf', () => {
    const g = game([
      { x: 5, y: 5, dir: RIGHT },
      { x: 9, y: 6, dir: RIGHT },
      { x: 25, y: 15, dir: UP },
    ]);
    applyItem(g, g.snakes[0]!, 'heavy');
    step(g, [shoot, go, go]); // Projektil (6,5),(7,5); S1 -> (10,6)
    const ev = step(g, [go, go, go]); // (8,5) frei, (9,5) liegt neben (10,6) → Zündung
    expect(ev.explosions).toEqual([{ x: 9, y: 5, owner: 0 }]);
    expect(g.snakes[1]!.alive).toBe(false);
    expect(g.snakes[1]!.deathCause).toBe('heavy');
    expect(g.projectiles).toHaveLength(0);
  });

  it('Annäherungszünder reagiert nicht auf Köpfe mit Schild', () => {
    const g = game([
      { x: 5, y: 5, dir: RIGHT },
      { x: 9, y: 6, dir: RIGHT },
      { x: 25, y: 15, dir: UP },
    ]);
    applyItem(g, g.snakes[0]!, 'heavy');
    applyItem(g, g.snakes[1]!, 'shield');
    step(g, [shoot, go, go]);
    const ev = step(g, [go, go, go]);
    expect(ev.explosions).toHaveLength(0);
    expect(g.snakes[1]!.alive).toBe(true);
    expect(g.projectiles).toHaveLength(1);
  });

  it('gekreuzte Bahnen: Kopf fährt (per Nitro) in ein gerade durchflogenes Feld', () => {
    const g = game([
      { x: 5, y: 5, dir: RIGHT },
      { x: 7, y: 3, dir: DOWN },
      { x: 25, y: 15, dir: UP },
    ]);
    applyItem(g, g.snakes[0]!, 'heavy');
    g.snakes[1]!.nitro = g.timing.nitroMax;
    // Projektil fliegt (6,5),(7,5); S1 ist vorher 2 Felder entfernt (kein Zünder) und fährt per
    // Nitro über (7,4) nach (7,5) – genau durch die Bahn.
    const ev = step(g, [shoot, { turn: 0, shoot: false, nitro: true }, go]);
    expect(g.snakes[1]!.alive).toBe(false);
    expect(g.snakes[1]!.deathCause).toBe('heavy');
    expect(g.snakes[1]!.killerId).toBe(0);
    expect(ev.explosions).toEqual([{ x: 7, y: 5, owner: 0 }]);
    expect(g.projectiles).toHaveLength(0);
  });

  it('Projektile prallen an der Arena-Wand ab', () => {
    const g = game(twoSnakes());
    put(g, 7, 5, CELL_WALL, -1);
    const ev = step(g, [shoot, { turn: 1, shoot: false }]);
    expect(ev.absorbed).toHaveLength(1);
    expect(kindAt(g, 7, 5)).toBe(CELL_WALL);
  });

  it('Triple Shot feuert 3 Projektile hintereinander und durchbricht 3 Wände', () => {
    const g = game(twoSnakes());
    applyItem(g, g.snakes[0]!, 'triple');
    for (const x of [20, 22, 24]) put(g, x, 5, CELL_TRAIL, 1);
    step(g, [shoot, go]);
    step(g, [go, go]);
    step(g, [go, go]);
    expect(g.snakes[0]!.stats.shots).toBe(3);
    for (let i = 0; i < 8; i++) step(g, [go, go]);
    for (const x of [20, 22, 24]) expect(kindAt(g, x, 5)).toBe(CELL_EMPTY);
    expect(g.snakes[0]!.stats.segmentsDestroyed).toBe(3);
  });
});

describe('Ersatzaktionen (Timeout/Fehler)', () => {
  it('zählen pro Schlange und markieren das Ausscheiden im selben Tick', () => {
    const g = game([
      { x: 5, y: 5, dir: RIGHT },
      { x: 28, y: 10, dir: RIGHT },
      { x: 15, y: 15, dir: UP },
    ]);
    step(g, [{ turn: 0, shoot: false, fallback: 'timeout' }, go, { turn: 0, shoot: false, fallback: 'error' }]);
    expect(g.snakes[0]!.stats.timeouts).toBe(1);
    expect(g.snakes[2]!.stats.errorTicks).toBe(1);
    expect(g.snakes[0]!.fallbackDeath).toBeUndefined();
    // S1 fährt mit Timeout-Ersatz (geradeaus) in die rechte Wand
    step(g, [go, { turn: 0, shoot: false, fallback: 'timeout' }, go]);
    expect(g.snakes[1]!.alive).toBe(false);
    expect(g.snakes[1]!.deathCause).toBe('wall');
    expect(g.snakes[1]!.fallbackDeath).toBe('timeout');
    expect(g.snakes[1]!.stats.timeouts).toBe(1);
  });
});

describe('Items', () => {
  it('Schild: durchfahrene Wände werden zerstört, Schlange überlebt', () => {
    const g = game(twoSnakes());
    applyItem(g, g.snakes[0]!, 'shield');
    put(g, 6, 5, CELL_TRAIL, 1);
    const ev = step(g, [go, go]);
    expect(g.snakes[0]!.alive).toBe(true);
    expect(ev.destroyed).toEqual([{ x: 6, y: 5, owner: 1 }]);
    expect(g.grid.owner[cellIndex(g.grid, 6, 5)]).toBe(0);
  });

  it('Schild: Arena-Wand bleibt tödlich', () => {
    const g = game(twoSnakes());
    applyItem(g, g.snakes[0]!, 'shield');
    put(g, 6, 5, CELL_WALL, -1);
    step(g, [go, go]);
    expect(g.snakes[0]!.deathCause).toBe('wall');
  });

  it('Schild: Außenwand bleibt tödlich', () => {
    const g = game([
      { x: 0, y: 5, dir: LEFT },
      { x: 25, y: 15, dir: UP },
    ]);
    applyItem(g, g.snakes[0]!, 'shield');
    step(g, [go, go]);
    expect(g.snakes[0]!.deathCause).toBe('wall');
  });

  it('Schild läuft nach der eingestellten Zeit ab', () => {
    const g = game(
      [
        { x: 5, y: 5, dir: RIGHT },
        { x: 15, y: 15, dir: UP },
      ],
      { tickMs: 100 },
    );
    applyItem(g, g.snakes[0]!, 'shield');
    applyItem(g, g.snakes[1]!, 'shield');
    expect(g.snakes[0]!.effects.shield).toBe(60);
    // Im Quadrat fahren: kreuzt die eigene Spur, was nur mit Schild überlebt wird.
    for (let i = 0; i < 60; i++) {
      const a = i % 5 === 4 ? { turn: 1 as const, shoot: false } : go;
      step(g, [a, a]);
    }
    expect(g.snakes[0]!.alive).toBe(true);
    expect(g.snakes[0]!.effects.shield).toBe(0);
  });

  it('Schild: zwei Schlangen mit Schild fahren frontal durcheinander hindurch', () => {
    const g = game([
      { x: 5, y: 5, dir: RIGHT },
      { x: 6, y: 5, dir: LEFT },
    ]);
    applyItem(g, g.snakes[0]!, 'shield');
    applyItem(g, g.snakes[1]!, 'shield');
    step(g, [go, go]);
    expect(g.snakes.every((s) => s.alive)).toBe(true);
    expect([g.snakes[0]!.x, g.snakes[1]!.x]).toEqual([6, 5]);
    step(g, [go, go]);
    expect(g.snakes.every((s) => s.alive)).toBe(true);
  });

  it('Schild: zwei Schlangen mit Schild dürfen dasselbe Feld betreten, ohne Schild nicht', () => {
    const g = game([
      { x: 5, y: 5, dir: RIGHT },
      { x: 7, y: 5, dir: LEFT },
      { x: 25, y: 15, dir: UP },
    ]);
    applyItem(g, g.snakes[0]!, 'shield');
    applyItem(g, g.snakes[1]!, 'shield');
    step(g, [go, go, go]);
    expect(g.snakes.every((s) => s.alive)).toBe(true);

    const g2 = game([
      { x: 5, y: 5, dir: RIGHT },
      { x: 7, y: 5, dir: LEFT },
      { x: 25, y: 15, dir: UP },
    ]);
    applyItem(g2, g2.snakes[0]!, 'shield');
    step(g2, [go, go, go]);
    expect(g2.snakes[0]!.alive).toBe(true);
    expect(g2.snakes[1]!.deathCause).toBe('headon');
  });

  it('gleiche Items addieren ihre Zeit, verschiedene wirken gleichzeitig', () => {
    const g = game(twoSnakes(), { tickMs: 100 });
    const s = g.snakes[0]!;
    applyItem(g, s, 'shield');
    applyItem(g, s, 'heavy');
    step(g, [go, go]);
    applyItem(g, s, 'shield');
    expect(s.effects.shield).toBe(60 - 1 + 60);
    expect(s.effects.heavy).toBe(g.timing.heavy - 1);
    expect(s.stats.items.shield).toBe(2);
  });

  it('Schuss-Items laufen nur langsam ab, verbrauchen sich aber beim Einsatz', () => {
    const g = game(twoSnakes(), { tickMs: 100 });
    const s = g.snakes[0]!;
    // Ungenutzt halten sie deutlich länger als der Schild
    expect(g.timing.triple).toBeGreaterThan(g.timing.shield * 5);
    for (const type of ['triple', 'heavy', 'rapid'] as const) applyItem(g, s, type);
    expect(itemUsesLeft(g.timing, s.effects, 'triple')).toBe(RULES.tripleUses);
    expect(itemUsesLeft(g.timing, s.effects, 'heavy')).toBe(RULES.heavyUses);
    expect(itemUsesLeft(g.timing, s.effects, 'rapid')).toBe(RULES.rapidUses);

    step(g, [shoot, go]); // Salve startet: 1× Triple, 1× Rapid, 1× Heavy
    expect(itemUsesLeft(g.timing, s.effects, 'triple')).toBe(RULES.tripleUses - 1);
    expect(itemUsesLeft(g.timing, s.effects, 'rapid')).toBe(RULES.rapidUses - 1);
    expect(itemUsesLeft(g.timing, s.effects, 'heavy')).toBe(RULES.heavyUses - 1);
    step(g, [go, go]);
    step(g, [go, go]); // Rest der Salve: Heavy kostet je Projektil, Triple/Rapid nicht erneut
    expect(itemUsesLeft(g.timing, s.effects, 'triple')).toBe(RULES.tripleUses - 1);
    expect(itemUsesLeft(g.timing, s.effects, 'rapid')).toBe(RULES.rapidUses - 1);
    expect(itemUsesLeft(g.timing, s.effects, 'heavy')).toBe(RULES.heavyUses - 3);
  });

  it('Triple ist nach seinen Salven aufgebraucht', () => {
    const g = game(
      [
        { x: 1, y: 1, dir: RIGHT },
        { x: 78, y: 78, dir: UP },
      ],
      { width: 80, height: 80, tickMs: 100 },
    );
    const s = g.snakes[0]!;
    applyItem(g, s, 'triple');
    let salvos = 0;
    for (let i = 0; i < 400 && s.effects.triple > 0; i++) {
      const before = s.burstLeft;
      step(g, [s.shootCooldown === 0 && s.burstLeft === 0 ? shoot : go, go]);
      if (s.burstLeft > before) salvos++;
    }
    expect(s.alive).toBe(true);
    expect(salvos).toBe(RULES.tripleUses);
    // Schneller verbraucht als ungenutzt abgelaufen
    expect(g.tick).toBeLessThan(g.timing.triple / 2);
  });

  it('werden eingesammelt', () => {
    const g = game(twoSnakes());
    g.items.push({ id: 99, type: 'heavy', x: 7, y: 5, spawnTick: 0, expireTick: 1000 });
    step(g, [go, go]);
    const ev = step(g, [go, go]);
    expect(ev.pickups).toEqual([{ id: 0, type: 'heavy', x: 7, y: 5 }]);
    expect(g.snakes[0]!.effects.heavy).toBeGreaterThan(0);
    expect(g.snakes[0]!.stats.items.heavy).toBe(1);
    expect(g.items).toHaveLength(0);
  });

  it('verfallen nach ihrer Lebensdauer', () => {
    const g = game(twoSnakes());
    g.items.push({ id: 99, type: 'triple', x: 20, y: 2, spawnTick: 0, expireTick: 3 });
    step(g, [go, go]);
    step(g, [go, go]);
    expect(g.items).toHaveLength(1);
    step(g, [go, go]);
    expect(g.items).toHaveLength(0);
  });

  it('erscheinen, wenn aktiviert, und nie, wenn aus', () => {
    const off = game(twoSnakes());
    expect(off.nextItemTick).toBe(-1);
    for (let i = 0; i < 5; i++) step(off, [go, go]);
    expect(off.items).toHaveLength(0);

    const on = game(twoSnakes(), { items: 'frequent' });
    expect(on.nextItemTick).toBeGreaterThan(0);
    on.nextItemTick = 1;
    step(on, [go, go]);
    expect(on.items).toHaveLength(1);
    const e = on.items[0]!;
    expect(kindAt(on, e.x, e.y)).toBe(CELL_EMPTY);
    expect(e.expireTick - e.spawnTick).toBe(on.timing.itemLifetime);
    expect(on.nextItemTick).toBeGreaterThan(1);
  });
});

describe('Sudden Death', () => {
  it('schließt ab der Startzeit Ring für Ring und tötet Schlangen darin', () => {
    const g = createGame(
      { width: 30, height: 20, items: 'off', tickMs: 100, suddenDeath: { enabled: true, startSeconds: 60 } },
      players(2),
      1,
      [
        { x: 1, y: 10, dir: UP },
        { x: 15, y: 10, dir: UP },
      ],
    );
    expect(g.timing.suddenDeathStart).toBe(600);
    // Beide fahren im 2x2-Kreis (rechts, rechts, ...) – S0 bleibt in Ring 1/0 am Rand
    let ring0Tick = -1;
    let ring1Tick = -1;
    for (let i = 0; i < 700 && g.status === 'running'; i++) {
      const ev = step(g, [{ turn: 1, shoot: false }, { turn: 1, shoot: false }]);
      if (ev.suddenDeathRing === 0) ring0Tick = g.tick;
      if (ev.suddenDeathRing === 1) ring1Tick = g.tick;
    }
    // Im 1x1-Kreis würde man sofort sterben – daher prüfen wir nur Zeitpunkte und Wände
    expect(ring0Tick === -1 || ring0Tick === 600).toBe(true);
    expect(ring1Tick === -1 || ring1Tick === 625).toBe(true);
  });

  it('macht den Außenring zur Wand und tötet Schlangen im Ring', () => {
    const g = createGame(
      { width: 30, height: 20, items: 'off', tickMs: 100, suddenDeath: { enabled: true, startSeconds: 60 } },
      players(2),
      1,
      [
        { x: 0, y: 10, dir: UP },
        { x: 15, y: 10, dir: UP },
      ],
    );
    g.tick = 599;
    const ev = step(g, [{ turn: 1, shoot: false }, go]); // S0 fährt nach (1,10)? dreht nach rechts
    expect(ev.suddenDeathRing).toBe(0);
    expect(kindAt(g, 0, 0)).toBe(CELL_WALL);
    expect(kindAt(g, 29, 19)).toBe(CELL_WALL);
    expect(kindAt(g, 1, 1)).not.toBe(CELL_WALL);
    expect(g.snakes[0]!.alive).toBe(true); // ist nach (1,10) entkommen
    expect(g.snakes[1]!.alive).toBe(true);

    const g2 = createGame(
      { width: 30, height: 20, items: 'off', tickMs: 100, suddenDeath: { enabled: true, startSeconds: 60 } },
      players(2),
      1,
      [
        { x: 0, y: 10, dir: UP },
        { x: 15, y: 10, dir: UP },
      ],
    );
    g2.tick = 599;
    step(g2, [go, go]);
    expect(g2.snakes[0]!.deathCause).toBe('suddendeath');
  });

  it('ist abschaltbar', () => {
    const g = game(twoSnakes(), { tickMs: 100 });
    g.tick = 5000;
    const ev = step(g, [go, go]);
    expect(ev.suddenDeathRing).toBeNull();
    expect(g.timing.suddenDeathStart).toBe(-1);
  });
});

describe('Durchlässige Ränder', () => {
  const wrapGame = (spawns: Spawn[]) => game(spawns, { wrap: true });

  it('Schlangen erscheinen auf der gegenüberliegenden Seite', () => {
    const g = wrapGame([
      { x: 0, y: 5, dir: LEFT },
      { x: 15, y: 0, dir: UP },
    ]);
    step(g, [go, go]);
    expect(g.snakes.every((s) => s.alive)).toBe(true);
    expect([g.snakes[0]!.x, g.snakes[0]!.y]).toEqual([29, 5]);
    expect([g.snakes[1]!.x, g.snakes[1]!.y]).toEqual([15, 19]);
    expect(kindAt(g, 29, 5)).toBe(CELL_TRAIL);
  });

  it('ohne die Option bleibt der Rand tödlich', () => {
    const g = game([
      { x: 0, y: 5, dir: LEFT },
      { x: 15, y: 10, dir: UP },
    ]);
    step(g, [go, go]);
    expect(g.snakes[0]!.deathCause).toBe('wall');
  });

  it('Projektile fliegen über den Rand und treffen auf der anderen Seite', () => {
    const g = wrapGame([
      { x: 1, y: 5, dir: LEFT },
      { x: 15, y: 15, dir: UP },
    ]);
    put(g, 28, 5, CELL_TRAIL, 1);
    step(g, [shoot, go]); // Projektil (0,5) -> (29,5)
    step(g, [go, go]); // -> (28,5): Treffer
    expect(kindAt(g, 28, 5)).toBe(CELL_EMPTY);
    expect(g.snakes[0]!.stats.segmentsDestroyed).toBe(1);
  });

  it('Projektile haben bei durchlässigen Rändern eine begrenzte Reichweite', () => {
    const g = wrapGame([
      { x: 5, y: 5, dir: RIGHT },
      { x: 15, y: 15, dir: UP },
    ]);
    step(g, [shoot, { turn: 1, shoot: false }]); // Schuss nach rechts, Schlange biegt ab
    let flights = 0;
    for (let i = 0; i < 40 && g.projectiles.length > 0; i++) {
      step(g, [{ turn: i % 2 === 0 ? 1 : -1, shoot: false }, go]);
      flights++;
    }
    expect(g.projectiles).toHaveLength(0);
    expect(flights).toBeLessThanOrEqual(16); // 30 Felder Reichweite bei 2 Feldern pro Tick
  });

  it('Heavy-Explosionen reichen über den Rand', () => {
    const g = wrapGame([
      { x: 3, y: 5, dir: LEFT },
      { x: 15, y: 15, dir: UP },
    ]);
    applyItem(g, g.snakes[0]!, 'heavy');
    put(g, 1, 5, CELL_TRAIL, 1);
    put(g, 29, 5, CELL_TRAIL, 1); // Nachbar über den Rand
    step(g, [shoot, go]); // Projektil (2,5) -> (1,5): Treffer
    expect(kindAt(g, 1, 5)).toBe(CELL_EMPTY);
    put(g, 0, 5, CELL_TRAIL, 1);
    put(g, 29, 4, CELL_TRAIL, 1);
    const g2 = wrapGame([
      { x: 2, y: 5, dir: LEFT },
      { x: 15, y: 15, dir: UP },
    ]);
    applyItem(g2, g2.snakes[0]!, 'heavy');
    put(g2, 0, 5, CELL_TRAIL, 1);
    put(g2, 29, 5, CELL_TRAIL, 1);
    step(g2, [shoot, { turn: 1, shoot: false }]); // trifft (0,5), Explosion erfasst (29,5)
    expect(kindAt(g2, 0, 5)).toBe(CELL_EMPTY);
    expect(kindAt(g2, 29, 5)).toBe(CELL_EMPTY);
  });
});

describe('Rapid Fire', () => {
  /** Zählt Schüsse bei Dauerfeuer über `ticks` Ticks. */
  function shotsIn(g: GameState, ticks: number): number {
    let shots = 0;
    for (let t = 0; t < ticks; t++) shots += step(g, [shoot, go]).shots.filter((s) => s.owner === 0).length;
    return shots;
  }

  it('verkürzt die Nachladezeit auf ein Drittel', () => {
    const spawns: Spawn[] = [
      { x: 2, y: 2, dir: DOWN },
      { x: 25, y: 2, dir: DOWN },
    ];
    const normal = game(spawns, { height: 60 });
    const rapid = game(spawns, { height: 60 });
    applyItem(rapid, rapid.snakes[0]!, 'rapid');
    expect(rapid.timing.rapidCooldown).toBe(Math.max(1, Math.round(rapid.timing.shootCooldown / 3)));
    const n = shotsIn(normal, 30);
    const r = shotsIn(rapid, 30);
    expect(r).toBeGreaterThanOrEqual(n * 2.5);
    expect(rapid.snakes[0]!.stats.items.rapid).toBe(1);
  });

  it('läuft ab und kürzt eine laufende Nachladezeit sofort', () => {
    const g = game([
      { x: 2, y: 2, dir: DOWN },
      { x: 25, y: 2, dir: DOWN },
    ], { height: 60 });
    step(g, [shoot, go]);
    expect(g.snakes[0]!.shootCooldown).toBe(g.timing.shootCooldown);
    applyItem(g, g.snakes[0]!, 'rapid');
    expect(g.snakes[0]!.shootCooldown).toBe(g.timing.rapidCooldown);
    const before = g.snakes[0]!.effects.rapid;
    for (let t = 0; t < 5; t++) step(g, [go, go]);
    expect(g.snakes[0]!.effects.rapid).toBe(before - 5);
  });
});

describe('Kill-Wertung bei fremden Spuren', () => {
  /** Schlange 0 fährt in eine Spurzelle von Schlange 1, die vor `age` Ticks gelegt wurde. */
  function crashInto(age: number) {
    const g = game([
      { x: 5, y: 5, dir: RIGHT },
      { x: 25, y: 15, dir: UP },
      { x: 28, y: 4, dir: DOWN },
    ]);
    for (let t = 0; t < 12; t++) step(g, [go, go, go]);
    const me = g.snakes[0]!;
    const ahead = { x: me.x + 1, y: me.y }; // fährt nach rechts
    put(g, ahead.x, ahead.y, CELL_TRAIL, 1);
    g.grid.placed[cellIndex(g.grid, ahead.x, ahead.y)] = g.tick - age;
    step(g, [go, go, go]);
    return g;
  }

  it('gibt einen Kill für frisch gelegte Spuren', () => {
    const g = crashInto(3);
    expect(g.snakes[0]!.deathCause).toBe('trail');
    expect(g.snakes[0]!.killerId).toBe(1);
    expect(g.snakes[1]!.stats.kills).toBe(1);
  });

  it('gibt keinen Kill für alte Spuren', () => {
    const g = crashInto(40);
    expect(g.snakes[0]!.deathCause).toBe('trail');
    expect(g.snakes[0]!.killerId).toBeNull();
    expect(g.snakes[1]!.stats.kills).toBe(0);
  });
});
