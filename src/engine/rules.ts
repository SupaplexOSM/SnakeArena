import { RULES } from './config';
import {
  ITEM_TYPES,
  cellIndex,
  clearCell,
  linkBit,
  offsetPos,
  ringOf,
  stepPos,
  type ItemType,
  type GameState,
  type Projectile,
  type SnakeState,
} from './state';
import {
  CELL_EMPTY,
  CELL_TRAIL,
  CELL_WALL,
  IDLE_ACTION,
  opposite,
  turnDir,
  type Action,
  type DeathCause,
  type Dir,
} from './types';

export interface DeathEvent {
  id: number;
  cause: DeathCause;
  killerId: number | null;
  x: number;
  y: number;
}

export interface ShotEvent {
  owner: number;
  x: number;
  y: number;
  dir: Dir;
  heavy: boolean;
}

export interface CellEvent {
  x: number;
  y: number;
  /** Bisheriger Besitzer der Zelle (-1 = keiner). */
  owner: number;
}

export interface PickupEvent {
  id: number;
  type: ItemType;
  x: number;
  y: number;
}

/** Alles, was in einem Tick passiert ist (für Darstellung, Sound und Statistik). */
export interface TickEvents {
  tick: number;
  deaths: DeathEvent[];
  shots: ShotEvent[];
  /** Zerstörte Segmente (durch Projektile oder Schild-Durchfahrt). */
  destroyed: CellEvent[];
  /** Explosionen von Heavy Shots. */
  explosions: CellEvent[];
  /** Projektile, die wirkungslos abgeprallt sind (Kopf, festes Segment, Arena-Wand). */
  absorbed: CellEvent[];
  pickups: PickupEvent[];
  /** Schlangen, die in diesem Tick Nitro eingeschaltet haben. */
  nitroStarts: number[];
  /** Nummer des gerade geschlossenen Sudden-Death-Rings, sonst `null`. */
  suddenDeathRing: number | null;
  gameOver: boolean;
}

function emptyEvents(tick: number): TickEvents {
  return {
    tick,
    deaths: [],
    shots: [],
    destroyed: [],
    explosions: [],
    absorbed: [],
    pickups: [],
    nitroStarts: [],
    suddenDeathRing: null,
    gameOver: false,
  };
}

/**
 * Berechnet einen Tick. Reihenfolge:
 *
 * 1. Drehungen anwenden
 * 2. Schüsse abgeben (inkl. laufender Triple-Salven)
 * 3. Projektile fliegen (2 Felder) und treffen Wände/Köpfe – vor der Bewegung, damit ein Schuss
 *    auf eine Wand direkt vor dem Kopf noch rettet. Heavy-Projektile zünden zusätzlich, sobald sie
 *    neben einem ungeschützten Gegnerkopf sind; ihre Explosion (3×3) ist für Gegnerköpfe tödlich.
 * 4. Schlangen bewegen sich gleichzeitig, Kollisionen (mit Schild-Regeln); Items einsammeln.
 *    Fährt ein Kopf dabei in ein Feld, das ein Heavy-Projektil in diesem Tick durchflogen hat
 *    (gekreuzte Bahnen), zählt das als Treffer.
 * 4b. Schlangen mit Nitro machen einen zweiten Schritt (wieder mit Kollisionen und Items)
 * 5. Effekte laufen ab (Schuss-Items nur langsam, sie verbrauchen sich v. a. beim Einsatz),
 *    Nitro wird verbraucht bzw. lädt nach
 * 6. Items verfallen bzw. erscheinen neu
 * 7. Sudden Death schließt ggf. den nächsten Ring
 * 8. Spielende prüfen
 *
 * `actions` ist nach Schlangen-ID indiziert; fehlende Einträge bedeuten „geradeaus, nicht schießen“.
 */
export function step(state: GameState, actions: ReadonlyArray<Action | undefined>): TickEvents {
  if (state.status !== 'running') return { ...emptyEvents(state.tick), gameOver: true };

  state.tick++;
  const ev = emptyEvents(state.tick);
  const pendingKills: DeathEvent[] = [];
  // KIs, die in diesem Tick ohne eigenen Steuerbefehl geradeaus fahren (nur Statistik)
  const fallbacks = new Map<number, 'timeout' | 'error'>();
  for (const s of state.snakes) {
    const fb = s.alive ? actions[s.id]?.fallback : undefined;
    if (!fb) continue;
    fallbacks.set(s.id, fb);
    if (fb === 'timeout') s.stats.timeouts++;
    else s.stats.errorTicks++;
  }

  const kill = (s: SnakeState, cause: DeathCause, killerId: number | null) => {
    if (!s.alive) return;
    const fb = fallbacks.get(s.id);
    if (fb) s.fallbackDeath = fb;
    s.alive = false;
    s.nitroActive = false;
    s.deathTick = state.tick;
    s.deathCause = cause;
    s.killerId = killerId;
    const d = { id: s.id, cause, killerId, x: s.x, y: s.y };
    ev.deaths.push(d);
    pendingKills.push(d);
  };

  // 1. Drehungen und Nitro schalten
  for (const s of state.snakes) {
    if (!s.alive) continue;
    const action = actions[s.id] ?? IDLE_ACTION;
    s.dir = turnDir(s.dir, action.turn);
    if (action.nitro === true && !s.nitroActive && s.nitro >= 1) {
      s.nitroActive = true;
      s.stats.nitroUses++;
      ev.nitroStarts.push(s.id);
    } else if (action.nitro === false) {
      s.nitroActive = false;
    }
  }

  // 2. Schüsse
  for (const s of state.snakes) {
    if (!s.alive) continue;
    if (s.shootCooldown > 0) s.shootCooldown--;
    const wantsShot = (actions[s.id] ?? IDLE_ACTION).shoot;
    if (s.burstLeft > 0) {
      fire(state, s, ev);
      s.burstLeft--;
    } else if (wantsShot && s.shootCooldown === 0) {
      const t = state.timing;
      const rapid = s.effects.rapid > 0;
      fire(state, s, ev);
      s.shootCooldown = rapid ? t.rapidCooldown : t.shootCooldown;
      // Schuss-Items verbrauchen sich beim Einsatz (Heavy je Projektil, siehe `fire`)
      if (rapid) s.effects.rapid = Math.max(0, s.effects.rapid - t.rapidCost);
      if (s.effects.triple > 0) {
        s.burstLeft = RULES.tripleBurst - 1;
        s.effects.triple = Math.max(0, s.effects.triple - t.tripleCost);
      }
    }
  }

  // 3. Projektile
  const heavyTrail = moveProjectiles(state, ev, kill);

  // 4. Bewegung
  const boosting = state.snakes.filter((s) => s.alive && s.nitroActive);
  moveSnakes(state, ev, kill, state.snakes.filter((s) => s.alive));
  heavyCrossings(state, heavyTrail, ev, kill);
  collectItems(state, ev);
  // 4b. Nitro: zusätzliche Schritte in derselben Richtung
  for (let sub = 1; sub < RULES.nitroSpeed; sub++) {
    const movers = boosting.filter((s) => s.alive);
    if (movers.length === 0) break;
    moveSnakes(state, ev, kill, movers);
    heavyCrossings(state, heavyTrail, ev, kill);
    collectItems(state, ev);
  }

  // 5. Effekte laufen ab, Nitro verbrauchen bzw. aufladen
  const recharge = state.timing.nitroMax / Math.max(1, state.timing.nitroRecharge);
  for (const s of state.snakes) {
    if (!s.alive) continue;
    if (s.effects.triple > 0) s.effects.triple--;
    if (s.effects.shield > 0) s.effects.shield--;
    if (s.effects.heavy > 0) s.effects.heavy--;
    if (s.effects.rapid > 0) s.effects.rapid--;
    if (s.nitroActive) {
      s.nitro = Math.max(0, s.nitro - 1);
      s.stats.nitroTicks++;
      if (s.nitro < 1) s.nitroActive = false;
    } else {
      s.nitro = Math.min(state.timing.nitroMax, s.nitro + recharge);
    }
  }

  // 6. Items verfallen / erscheinen
  state.items = state.items.filter((e) => e.expireTick > state.tick);
  if (state.nextItemTick >= 0 && state.tick >= state.nextItemTick) {
    spawnItem(state);
    const interval = state.timing.itemInterval;
    state.nextItemTick = state.tick + Math.max(1, Math.round(interval * (0.5 + state.rng.next())));
  }

  // 7. Sudden Death
  const sdStart = state.timing.suddenDeathStart;
  if (sdStart >= 0) {
    const nextRingTick = sdStart + state.suddenDeathRings * state.timing.suddenDeathInterval;
    const maxRing = Math.floor((Math.min(state.grid.width, state.grid.height) - 1) / 2);
    if (state.tick >= nextRingTick && state.suddenDeathRings <= maxRing) {
      closeRing(state, state.suddenDeathRings, ev, kill);
      state.suddenDeathRings++;
    }
  }

  // Kills nur zählen, wenn der „Täter“ selbst überlebt hat.
  for (const d of pendingKills) {
    if (d.killerId !== null && d.killerId !== d.id) {
      const killer = state.snakes[d.killerId];
      if (killer?.alive) {
        killer.stats.kills++;
        if (d.cause === 'heavy') killer.stats.heavyKills++;
      }
    }
  }

  // 8. Spielende
  ev.gameOver = checkGameOver(state);
  return ev;
}

/**
 * Wendet ein eingesammeltes Item an. Verschiedene Items wirken gleichzeitig; ein weiteres
 * Item derselben Art erhöht das Budget (Schild: verlängert die Restzeit).
 */
export function applyItem(state: GameState, s: SnakeState, type: ItemType): void {
  s.stats.items[type]++;
  switch (type) {
    case 'triple':
      s.effects.triple += state.timing.triple;
      break;
    case 'shield':
      s.effects.shield += state.timing.shield;
      break;
    case 'heavy':
      s.effects.heavy += state.timing.heavy;
      break;
    case 'rapid':
      s.effects.rapid += state.timing.rapid;
      // Laufende Nachladezeit sofort auf das kürzere Maß kürzen
      s.shootCooldown = Math.min(s.shootCooldown, state.timing.rapidCooldown);
      break;
  }
}

function fire(state: GameState, s: SnakeState, ev: TickEvents): void {
  const heavy = s.effects.heavy > 0;
  if (heavy) s.effects.heavy = Math.max(0, s.effects.heavy - state.timing.heavyCost);
  state.projectiles.push({ id: state.nextEntityId++, owner: s.id, x: s.x, y: s.y, dir: s.dir, heavy, traveled: 0 });
  s.stats.shots++;
  ev.shots.push({ owner: s.id, x: s.x, y: s.y, dir: s.dir, heavy });
}

type KillFn = (s: SnakeState, cause: DeathCause, killerId: number | null) => void;

function headMap(state: GameState): Map<number, number> {
  const m = new Map<number, number>();
  for (const s of state.snakes) if (s.alive) m.set(cellIndex(state.grid, s.x, s.y), s.id);
  return m;
}

/** Ungeschützter, lebender Gegnerkopf (aus Sicht von `shooter`)? */
function vulnerableEnemy(s: SnakeState | undefined, shooter: number): s is SnakeState {
  return !!s && s.alive && s.id !== shooter && s.effects.shield === 0;
}

/** Steht ein ungeschützter Gegnerkopf auf einem der 8 Nachbarfelder? (Annäherungszünder) */
function enemyHeadNearby(state: GameState, x: number, y: number, shooter: number, heads: Map<number, number>): boolean {
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      const pos = offsetPos(state.grid, x, y, dx, dy);
      if (!pos) continue;
      const id = heads.get(cellIndex(state.grid, pos[0], pos[1]));
      if (id !== undefined && vulnerableEnemy(state.snakes[id], shooter)) return true;
    }
  }
  return false;
}

/** Felder, die noch fliegende Heavy-Projektile in diesem Tick durchquert haben → Projektil. */
type HeavyTrail = Map<number, Projectile>;

/**
 * Projektile fliegen. Gibt die Felder zurück, die noch fliegende Heavy-Projektile in diesem Tick
 * durchquert haben (für gekreuzte Bahnen, siehe `heavyCrossings`).
 */
function moveProjectiles(state: GameState, ev: TickEvents, kill: KillFn): HeavyTrail {
  const { grid } = state;
  const heads = headMap(state);
  const survivors: Projectile[] = [];
  const trail: HeavyTrail = new Map();
  // Bei durchlässigen Rändern fliegen Projektile höchstens einmal über das ganze Feld.
  const maxRange = Math.max(grid.width, grid.height);

  for (const p of state.projectiles) {
    let alive = true;
    const passed: number[] = [];
    for (let sub = 0; sub < state.timing.projectileSpeed && alive; sub++) {
      const next = stepPos(grid, p.x, p.y, p.dir);
      if (!next || p.traveled >= maxRange) {
        if (!next) ev.absorbed.push({ x: p.x, y: p.y, owner: -1 });
        alive = false;
        break;
      }
      const [nx, ny] = next;
      p.x = nx;
      p.y = ny;
      p.traveled++;
      const i = cellIndex(grid, nx, ny);
      const headId = heads.get(i);
      if (headId !== undefined && headId !== p.owner && state.snakes[headId]!.alive) {
        hitHead(state, p, state.snakes[headId]!, heads, ev, kill);
        alive = false;
        break;
      }
      const kind = grid.kind[i];
      if (kind === CELL_WALL) {
        ev.absorbed.push({ x: nx, y: ny, owner: grid.owner[i]! });
        alive = false;
        break;
      }
      if (kind === CELL_EMPTY) {
        // Annäherungszünder: Heavy-Projektil explodiert neben einem ungeschützten Gegnerkopf
        if (p.heavy && enemyHeadNearby(state, nx, ny, p.owner, heads)) {
          blast(state, nx, ny, p.owner, heads, ev, kill);
          alive = false;
          break;
        }
        passed.push(i);
        continue;
      }
      // Spurstück: wird zerstört, Heavy explodiert zusätzlich
      alive = false;
      destroyCell(state, i, p.owner, ev);
      if (p.heavy) blast(state, nx, ny, p.owner, heads, ev, kill);
    }
    if (alive) {
      survivors.push(p);
      if (p.heavy) for (const i of passed) trail.set(i, p);
    }
  }
  state.projectiles = survivors;
  return trail;
}

/**
 * Gekreuzte Bahnen: Ist ein Kopf nach der Bewegung auf einem Feld, das ein noch fliegendes
 * Heavy-Projektil in diesem Tick durchquert hat, gilt das als Treffer (Explosion dort).
 */
function heavyCrossings(state: GameState, trail: HeavyTrail, ev: TickEvents, kill: KillFn): void {
  if (trail.size === 0) return;
  for (const s of state.snakes) {
    if (!s.alive) continue;
    const i = cellIndex(state.grid, s.x, s.y);
    const p = trail.get(i);
    if (!p || p.owner === s.id || !state.projectiles.includes(p)) continue;
    // Das Projektil ist verbraucht – auch an einem Schild prallt es ab
    state.projectiles = state.projectiles.filter((q) => q !== p);
    for (const [cell, q] of trail) if (q === p) trail.delete(cell);
    if (s.effects.shield > 0) {
      ev.absorbed.push({ x: s.x, y: s.y, owner: s.id });
      continue;
    }
    blast(state, s.x, s.y, p.owner, headMap(state), ev, kill);
  }
}

function hitHead(
  state: GameState,
  p: Projectile,
  victim: SnakeState,
  heads: Map<number, number>,
  ev: TickEvents,
  kill: KillFn,
): void {
  if (p.heavy && victim.effects.shield === 0) {
    blast(state, p.x, p.y, p.owner, heads, ev, kill);
    return;
  }
  // Normales Projektil (oder Schild): wirkungslos, aber die aktuelle Kopfzelle wird keine Wand.
  if (state.grid.kind[cellIndex(state.grid, victim.x, victim.y)] === CELL_TRAIL) victim.gapPending = true;
  ev.absorbed.push({ x: p.x, y: p.y, owner: victim.id });
}

/**
 * Heavy-Explosion um (cx, cy): Ungeschützte Gegnerköpfe im 3×3-Bereich (auch in der Mitte) sterben,
 * Spurstücke auf den 8 Nachbarfeldern werden zerstört (nicht unter überlebenden Köpfen, nie die
 * Arena-Wand). Der Schütze selbst bleibt verschont.
 */
function blast(
  state: GameState,
  cx: number,
  cy: number,
  shooter: number,
  heads: Map<number, number>,
  ev: TickEvents,
  kill: KillFn,
): void {
  const { grid } = state;
  ev.explosions.push({ x: cx, y: cy, owner: shooter });
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const pos = offsetPos(grid, cx, cy, dx, dy);
      if (!pos) continue;
      const head = heads.get(cellIndex(grid, pos[0], pos[1]));
      if (head !== undefined) {
        const victim = state.snakes[head];
        if (vulnerableEnemy(victim, shooter)) kill(victim, 'heavy', shooter);
      }
    }
  }
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      const pos = offsetPos(grid, cx, cy, dx, dy);
      if (!pos) continue;
      const i = cellIndex(grid, pos[0], pos[1]);
      if (grid.kind[i] !== CELL_TRAIL) continue;
      const head = heads.get(i);
      if (head !== undefined && state.snakes[head]!.alive) continue;
      destroyCell(state, i, shooter, ev);
    }
  }
}

function destroyCell(state: GameState, i: number, by: number, ev: TickEvents): void {
  const { grid } = state;
  const x = i % grid.width;
  const y = (i - x) / grid.width;
  ev.destroyed.push({ x, y, owner: grid.owner[i]! });
  clearCell(grid, i);
  if (by >= 0) state.snakes[by]!.stats.segmentsDestroyed++;
}

/** Sammelt Items unter den Köpfen ein. */
function collectItems(state: GameState, ev: TickEvents): void {
  for (const s of state.snakes) {
    if (!s.alive) continue;
    const idx = state.items.findIndex((e) => e.x === s.x && e.y === s.y);
    if (idx < 0) continue;
    const item = state.items[idx]!;
    state.items.splice(idx, 1);
    applyItem(state, s, item.type);
    ev.pickups.push({ id: s.id, type: item.type, x: item.x, y: item.y });
  }
}

/**
 * Bewegt `movers` gleichzeitig um ein Feld. Alle anderen Schlangen stehen still (ihr Kopffeld
 * ist belegt); das wird für den Nitro-Zusatzschritt genutzt.
 */
function moveSnakes(state: GameState, ev: TickEvents, kill: KillFn, movers: SnakeState[]): void {
  const { grid } = state;
  const heads = headMap(state);

  const target = new Map<number, number>(); // Schlangen-ID -> Zellindex (-1 = außerhalb)
  const claims = new Map<number, SnakeState[]>();
  for (const s of movers) {
    const next = stepPos(grid, s.x, s.y, s.dir);
    if (!next) {
      target.set(s.id, -1);
      continue;
    }
    const t = cellIndex(grid, next[0], next[1]);
    target.set(s.id, t);
    const list = claims.get(t);
    if (list) list.push(s);
    else claims.set(t, [s]);
  }

  // Kollisionen werden alle auf Basis des Zustands vor der Bewegung entschieden.
  const deaths: [SnakeState, DeathCause, number | null][] = [];
  const passThrough = new Set<number>();
  for (const s of movers) {
    const t = target.get(s.id)!;
    const shielded = s.effects.shield > 0;
    if (t < 0) {
      deaths.push([s, 'wall', null]);
      continue;
    }
    const kind = grid.kind[t];
    const owner = grid.owner[t]!;
    const otherHead = heads.get(t);

    if (kind === CELL_WALL) {
      deaths.push([s, 'wall', null]);
      continue;
    }
    // Frontal-Tausch: ohne Schild tödlich, mit Schild fährt man durch den anderen hindurch.
    if (otherHead !== undefined && otherHead !== s.id && !shielded) {
      const swap = target.get(otherHead) === cellIndex(grid, s.x, s.y);
      if (swap) {
        deaths.push([s, 'headon', otherHead]);
        continue;
      }
    }
    if (kind === CELL_TRAIL) {
      if (shielded) passThrough.add(s.id);
      else {
        // Kill nur für frische Spuren: Wer gerade jemandem den Weg abschneidet, war es; bei einer
        // alten Wand hat der Besitzer mit dem Unfall nichts zu tun.
        const fresh = state.tick - grid.placed[t]! <= RULES.trailKillTicks;
        deaths.push([s, owner === s.id ? 'self' : 'trail', owner >= 0 && owner !== s.id && fresh ? owner : null]);
        continue;
      }
    }
    // Mehrere wollen auf dasselbe Feld: wer keinen Schild hat, scheidet aus.
    const contenders = claims.get(t)!;
    if (contenders.length > 1 && !shielded) {
      const other = contenders.find((c) => c.id !== s.id && c.effects.shield > 0) ?? contenders.find((c) => c.id !== s.id);
      deaths.push([s, 'headon', other?.id ?? null]);
    }
  }
  for (const [s, cause, killer] of deaths) kill(s, cause, killer);

  // Lücken von Kopftreffern: alte Kopfzelle wird beim Weiterfahren geleert.
  for (const s of movers) {
    if (s.alive && s.gapPending) {
      const from = cellIndex(grid, s.x, s.y);
      if (grid.kind[from] === CELL_TRAIL && grid.owner[from] === s.id) clearCell(grid, from);
    }
    s.gapPending = false;
  }

  for (const s of movers) {
    if (!s.alive) continue;
    const t = target.get(s.id)!;
    const from = cellIndex(grid, s.x, s.y);
    if (passThrough.has(s.id) && grid.kind[t] !== CELL_EMPTY) destroyCell(state, t, s.id, ev);
    s.x = t % grid.width;
    s.y = (t - s.x) / grid.width;
    grid.kind[t] = CELL_TRAIL;
    grid.owner[t] = s.id;
    grid.placed[t] = state.tick;
    grid.link[t] = linkBit(opposite(s.dir));
    if (grid.owner[from] === s.id && grid.kind[from] !== CELL_EMPTY) grid.link[from]! |= linkBit(s.dir);
    else grid.link[t] = 0;
    s.length++;
  }
}

function spawnItem(state: GameState): void {
  const { grid, rng } = state;
  const alive = state.snakes.filter((s) => s.alive);
  const maxItems = 2 + Math.floor(state.snakes.length / 2);
  if (state.items.length >= maxItems) return;
  // Nicht in geschlossenen oder demnächst schließenden Ringen.
  const minRing = state.timing.suddenDeathStart >= 0 ? state.suddenDeathRings + 1 : 0;
  for (let attempt = 0; attempt < 60; attempt++) {
    const x = rng.int(grid.width);
    const y = rng.int(grid.height);
    if (grid.kind[cellIndex(grid, x, y)] !== CELL_EMPTY) continue;
    if (ringOf(grid, x, y) < minRing) continue;
    if (state.items.some((e) => e.x === x && e.y === y)) continue;
    if (alive.some((s) => Math.max(Math.abs(s.x - x), Math.abs(s.y - y)) < RULES.itemSafeDistance)) continue;
    state.items.push({
      id: state.nextEntityId++,
      type: rng.pick(ITEM_TYPES),
      x,
      y,
      spawnTick: state.tick,
      expireTick: state.tick + state.timing.itemLifetime,
    });
    return;
  }
}

function closeRing(state: GameState, ring: number, ev: TickEvents, kill: KillFn): void {
  const { grid } = state;
  for (let y = 0; y < grid.height; y++) {
    for (let x = 0; x < grid.width; x++) {
      if (ringOf(grid, x, y) !== ring) continue;
      const i = cellIndex(grid, x, y);
      clearCell(grid, i);
      grid.kind[i] = CELL_WALL;
    }
  }
  for (const s of state.snakes) {
    if (s.alive && ringOf(grid, s.x, s.y) <= ring) kill(s, 'suddendeath', null);
  }
  state.projectiles = state.projectiles.filter((p) => ringOf(grid, p.x, p.y) > ring);
  state.items = state.items.filter((e) => ringOf(grid, e.x, e.y) > ring);
  ev.suddenDeathRing = ring;
}

function checkGameOver(state: GameState): boolean {
  const alive = state.snakes.reduce((n, s) => n + (s.alive ? 1 : 0), 0);
  const multiplayer = state.snakes.length > 1;
  const limitReached = state.config.maxTicks > 0 && state.tick >= state.config.maxTicks;
  if (alive === 0 || (multiplayer && alive <= 1) || limitReached) {
    state.status = 'over';
    state.endTick = state.tick;
    return true;
  }
  return false;
}
