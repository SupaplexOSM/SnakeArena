import { DX, DY, type GameState, type Projectile } from '../engine';

/**
 * Weiche Kopfbewegung zwischen zwei Ticks.
 *
 * Die Simulation springt pro Tick um ganze Felder. Für die Anzeige gleitet der Kopf
 * stattdessen innerhalb der Tick-Dauer gleichmäßig von der Kopfposition des vorigen Ticks
 * zur aktuellen (eine Tick-Dauer „nachlaufend“, dafür ohne Raten der nächsten Richtung).
 * Damit das gleichmäßig wirkt, merken sich die Spielschleifen per `markTick` den genauen
 * Zeitpunkt jedes Ticks; ohne Markierung gilt der Frame, in dem der Tick bemerkt wurde.
 */

interface Head {
  x: number;
  y: number;
}

interface Tracker {
  tick: number;
  at: number;
  interval: number;
  prev: Head[];
  cur: Head[];
  /** Zurückgelegte Felder je Projektil (id) beim vorigen bzw. aktuellen Tick. */
  prevTraveled: Map<number, number>;
  curTraveled: Map<number, number>;
  /** Rückwärts abspielen: der Schritt prev → cur läuft rückwärts ab (Kopf zieht sich zurück). */
  reverse?: boolean;
}

export interface HeadMotion {
  /** Angezeigte Kopfposition (linke obere Ecke, in Feldern, mit Nachkommastellen). */
  x: number;
  y: number;
  /** Bewegungsrichtung (Einheitsvektor). */
  dx: number;
  dy: number;
  /** Ausgangsfeld des laufenden Schritts. */
  fromX: number;
  fromY: number;
  /** Felder, die in diesem Tick zurückgelegt werden (0 = steht). */
  steps: number;
  /** Bereits zurückgelegte Strecke (0 … steps). */
  travelled: number;
}

const trackers = new WeakMap<GameState, Tracker>();
/** Größte Strecke pro Tick, die noch als Bewegung gilt (sonst: Sprung, z. B. Neustart). */
const MAX_STEPS = 4;

const heads = (state: GameState): Head[] => state.snakes.map((s) => ({ x: s.x, y: s.y }));
const traveled = (state: GameState): Map<number, number> => new Map(state.projectiles.map((p) => [p.id, p.traveled]));

function observe(state: GameState, at: number, interval?: number): Tracker {
  let t = trackers.get(state);
  if (!t) {
    const h = heads(state);
    const tr = traveled(state);
    t = { tick: state.tick, at, interval: interval ?? state.config.tickMs, prev: h, cur: h, prevTraveled: tr, curTraveled: tr };
    trackers.set(state, t);
    return t;
  }
  if (state.tick !== t.tick) {
    const next = heads(state);
    // Nur bei genau einem Tick Abstand gleiten; sonst (verpasste Ticks, Rücksprung) springen.
    const single = state.tick === t.tick + 1;
    t.prev = single ? t.cur : next;
    t.cur = next;
    const tr = traveled(state);
    t.prevTraveled = single ? t.curTraveled : tr;
    t.curTraveled = tr;
    t.tick = state.tick;
    t.reverse = false;
    if (interval !== undefined) t.interval = interval;
    // Timer- und Frame-Schwankungen ausgleichen: Der Tick „gilt“ zum erwarteten Zeitpunkt,
    // der nur langsam zum gemessenen nachgeführt wird. Bei größeren Abweichungen (Pause,
    // wartende KI) wird neu synchronisiert.
    const expected = t.at + t.interval;
    t.at = single && Math.abs(at - expected) < t.interval * 0.5 ? expected + (at - expected) * 0.15 : at;
  }
  if (interval !== undefined) t.interval = interval;
  return t;
}

/** Direkt nach jedem `step()` aufrufen: Zeitpunkt und Tick-Abstand (ms) für die Animation. */
export function markTick(state: GameState, intervalMs: number): void {
  observe(state, performance.now(), intervalMs);
}

/**
 * Rückwärts abspielen: `state` (Tick n) wird gezeigt, während der Schritt von `before` (Tick n-1)
 * nach n innerhalb von `intervalMs` rückwärts abläuft – Köpfe und Projektile gleiten zurück, die
 * Spur schrumpft mit. Am Ende sieht es aus wie Tick n-1 (dann folgt der nächste Rückschritt).
 */
export function markReverseTick(state: GameState, before: GameState, intervalMs: number): void {
  trackers.set(state, {
    tick: state.tick,
    at: performance.now(),
    interval: intervalMs,
    prev: heads(before),
    cur: heads(state),
    prevTraveled: traveled(before),
    curTraveled: traveled(state),
    reverse: true,
  });
}

/**
 * Aktuellen Tick sofort als abgeschlossen zeigen (kein Hingleiten), z. B. nach einem
 * Einzelschritt. Der nächste normale Tick synchronisiert die Zeitachse neu.
 */
export function settleMotion(state: GameState): void {
  const t = observe(state, performance.now());
  t.at = -1e9;
  t.reverse = false;
}

/** Anteil (0 … 1) der laufenden Tick-Dauer, der zum Zeitpunkt `now` vergangen ist. */
function progress(t: Tracker, now: number): number {
  const p = Math.min(1, Math.max(0, (now - t.at) / Math.max(1, t.interval)));
  return t.reverse ? 1 - p : p;
}

/**
 * Angezeigte Position eines Projektils (linke obere Ecke, in Feldern). Es fliegt innerhalb
 * der Tick-Dauer gleichmäßig die in diesem Tick zurückgelegten Felder ab – neue Projektile
 * ab ihrem Startfeld. Bei durchlässigen Rändern kann die Position außerhalb des Felds liegen;
 * die Feldkopien zeigen es dann auf der anderen Seite.
 */
export function projectileMotion(state: GameState, p: Projectile, now: number): Head {
  const t = observe(state, now);
  const steps = Math.min(MAX_STEPS * 2, Math.max(0, p.traveled - (t.prevTraveled.get(p.id) ?? 0)));
  const back = steps * (1 - progress(t, now));
  return { x: p.x - DX[p.dir]! * back, y: p.y - DY[p.dir]! * back };
}

/** Angezeigte Kopfposition einer Schlange zum Zeitpunkt `now` (performance.now()-Zeitbasis). */
export function headMotion(state: GameState, id: number, now: number): HeadMotion {
  const t = observe(state, now);
  const s = state.snakes[id]!;
  const still: HeadMotion = {
    x: s.x,
    y: s.y,
    dx: DX[s.dir]!,
    dy: DY[s.dir]!,
    fromX: s.x,
    fromY: s.y,
    steps: 0,
    travelled: 0,
  };
  const p = t.prev[id];
  if (!p || !s.alive) return still;
  let dx = s.x - p.x;
  let dy = s.y - p.y;
  if (state.grid.wrap) {
    dx -= Math.round(dx / state.grid.width) * state.grid.width;
    dy -= Math.round(dy / state.grid.height) * state.grid.height;
  }
  if ((dx !== 0 && dy !== 0) || (dx === 0 && dy === 0)) return still;
  const steps = Math.abs(dx) + Math.abs(dy);
  if (steps > MAX_STEPS) return still;
  const ux = Math.sign(dx);
  const uy = Math.sign(dy);
  const travelled = progress(t, now) * steps;
  return { x: p.x + ux * travelled, y: p.y + uy * travelled, dx: ux, dy: uy, fromX: p.x, fromY: p.y, steps, travelled };
}
