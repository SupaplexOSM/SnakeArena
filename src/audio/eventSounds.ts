import type { ExtraType, GameState, TickEvents } from '../engine';
import type { Camera } from '../render/camera';
import { sfx } from './sfx';

/** Wo „zugehört“ wird: Kameramitte und sichtbarer Ausschnitt (in Zellen). */
export interface Listener {
  camera: Camera;
  viewWidth: number;
  viewHeight: number;
}

/** Mindestlautstärke weit entfernter Ereignisse (ganz stumm wäre irritierend). */
const MIN_GAIN = 0.06;

/**
 * Lautstärkefaktor 0–1 für ein Ereignis auf Zelle (x, y): voll in der Bildmitte, leiser zum Rand
 * des sichtbaren Ausschnitts hin, außerhalb weiter abfallend. Bei durchlässigen Rändern zählt der
 * kürzere Weg über den Rand.
 */
export function distanceGain(state: GameState, listener: Listener | null, x: number, y: number): number {
  if (!listener) return 1;
  const { camera } = listener;
  let dx = Math.abs(x + 0.5 - camera.cx);
  let dy = Math.abs(y + 0.5 - camera.cy);
  if (state.grid.wrap) {
    dx = Math.min(dx, state.grid.width - dx);
    dy = Math.min(dy, state.grid.height - dy);
  }
  // Halbe Bildbreite/-höhe in Zellen; Ereignisse am Bildrand haben etwa halbe Lautstärke.
  const halfW = Math.max(4, listener.viewWidth / 2 / camera.scale);
  const halfH = Math.max(4, listener.viewHeight / 2 / camera.scale);
  const d = Math.hypot(dx / halfW, dy / halfH);
  return Math.max(MIN_GAIN, 1 / (1 + d * d));
}

/**
 * Spielt die Sounds zu den Ereignissen eines Ticks. Lautstärke nach Entfernung zur Kamera;
 * Ereignisse der eigenen Schlange (`humanId`) etwas lauter. Je Soundart wird pro Tick nur das
 * lauteste Ereignis gespielt.
 */
export function playEventSounds(ev: TickEvents, state: GameState, humanId: number | null, listener: Listener | null): void {
  const own = (id: number) => humanId !== null && id === humanId;
  const g = (x: number, y: number) => distanceGain(state, listener, x, y);
  const boost = (id: number) => (own(id) ? 1 : humanId === null ? 0.6 : 0.5);

  let shot = 0;
  let heavy = 0;
  for (const s of ev.shots) {
    const v = g(s.x, s.y) * boost(s.owner);
    if (s.heavy) heavy = Math.max(heavy, v);
    else shot = Math.max(shot, v);
  }
  if (shot > 0) sfx.shot(false, shot);
  if (heavy > 0) sfx.shot(true, heavy);

  let wall = 0;
  for (const c of [...ev.destroyed, ...ev.absorbed]) wall = Math.max(wall, g(c.x, c.y) * 0.6);
  if (wall > 0) sfx.wallHit(wall);

  let boom = 0;
  for (const e of ev.explosions) boom = Math.max(boom, g(e.x, e.y) * boost(e.owner));
  if (boom > 0) sfx.explosion(true, boom);

  for (const d of ev.deaths) {
    const v = g(d.x, d.y) * boost(d.id);
    sfx.death(own(d.id), v);
    sfx.explosion(false, v);
  }

  const pickups = new Map<ExtraType, number>();
  for (const p of ev.pickups) pickups.set(p.type, Math.max(pickups.get(p.type) ?? 0, g(p.x, p.y) * boost(p.id)));
  for (const [type, v] of pickups) sfx.pickup(type, v);

  let nitro = 0;
  for (const id of ev.nitroStarts) {
    const s = state.snakes[id];
    if (s) nitro = Math.max(nitro, g(s.x, s.y) * boost(id));
  }
  if (nitro > 0) sfx.nitro(nitro);

  if (ev.suddenDeathRing !== null) sfx.suddenDeath();
}
