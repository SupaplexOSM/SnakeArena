import { DX, DY, type ExtraType, type GameState, type TickEvents } from '../engine';

/** Farbe der Nitro-Effekte. */
export const NITRO_COLOR = '#7fd8ff';
import type { Particles } from './particles';

export const EXTRA_COLORS: Record<ExtraType, string> = {
  triple: '#ffe600',
  shield: '#00e5ff',
  heavy: '#ff2a2a',
  // Violett: klar getrennt von Gelb, Cyan und Rot – auch bei Rot-Grün-Schwäche (Blau-Anteil)
  rapid: '#b36bff',
};

export const EXTRA_LABELS: Record<ExtraType, string> = {
  triple: 'Triple',
  shield: 'Schild',
  heavy: 'Heavy',
  rapid: 'Rapid',
};

/** Übersetzt Spielereignisse eines Ticks in Partikeleffekte. */
export function spawnEventEffects(particles: Particles, state: GameState, ev: TickEvents): void {
  const color = (owner: number) => state.snakes[owner]?.color ?? '#ff2bd6';
  for (const d of ev.deaths) {
    particles.burst(d.x, d.y, color(d.id), 32);
    particles.ring(d.x, d.y, color(d.id), 2.5, 0.5);
  }
  for (const c of ev.destroyed) particles.burst(c.x, c.y, c.owner >= 0 ? color(c.owner) : '#ff2bd6', 8, 7, 0.7);
  for (const e of ev.explosions) {
    particles.burst(e.x, e.y, '#ff2a2a', 26, 14);
    particles.burst(e.x, e.y, '#ffb84d', 14, 9);
    particles.ring(e.x, e.y, '#ff5a2a', 2.2, 0.45);
  }
  for (const a of ev.absorbed) particles.burst(a.x, a.y, '#ffffff', 5, 5, 0.5);
  // Nitro: Abgasstrahl hinter dem Kopf, Lichtblitz beim Zünden
  for (const s of state.snakes) {
    if (!s.alive || !s.nitroActive) continue;
    const bx = s.x - DX[s.dir]! * 1.2;
    const by = s.y - DY[s.dir]! * 1.2;
    particles.burst(bx, by, NITRO_COLOR, 6, 4, 0.6);
  }
  for (const id of ev.nitroStarts) {
    const s = state.snakes[id];
    if (s) particles.ring(s.x, s.y, NITRO_COLOR, 1.6, 0.3);
  }
  for (const p of ev.pickups) {
    particles.ring(p.x, p.y, EXTRA_COLORS[p.type], 2, 0.4);
    particles.burst(p.x, p.y, EXTRA_COLORS[p.type], 14, 8, 0.7);
  }
}
