import type { SpawnMode } from './config';
import type { Rng } from './rng';
import { DOWN, LEFT, RIGHT, UP, type Dir } from './types';

export interface Spawn {
  x: number;
  y: number;
  dir: Dir;
}

interface SpawnArea {
  width: number;
  height: number;
  spawnMode: SpawnMode;
}

/**
 * Startpositionen für `count` Schlangen.
 *
 * - `pattern`: gleichmäßig verteilt auf einem „Ring“ auf halbem Weg zwischen Mitte und Rand,
 *   beginnend in Richtung der linken oberen Ecke. Bei 4 Spielern zeigt jede Position zu einer Ecke.
 *   Die Startrichtung zeigt nach außen, damit sich niemand sofort in die Quere kommt.
 * - `random`: zufällige Felder mit Mindestabstand zu Rand und zueinander.
 *
 * `isBlocked` erlaubt Spawns in ein laufendes Spiel (Laufzeitbeitritt).
 */
export function computeSpawns(
  area: SpawnArea,
  count: number,
  rng: Rng,
  isBlocked: (x: number, y: number) => boolean = () => false,
): Spawn[] {
  const spawns: Spawn[] = [];
  const taken = (x: number, y: number) =>
    isBlocked(x, y) || spawns.some((s) => Math.abs(s.x - x) <= 1 && Math.abs(s.y - y) <= 1);

  if (area.spawnMode === 'pattern') {
    for (const s of patternSpawns(area, count)) {
      if (!taken(s.x, s.y)) spawns.push(s);
      else spawns.push(randomSpawn(area, rng, spawns, isBlocked));
    }
    return spawns;
  }
  for (let i = 0; i < count; i++) spawns.push(randomSpawn(area, rng, spawns, isBlocked));
  return spawns;
}

function patternSpawns(area: SpawnArea, count: number): Spawn[] {
  const { width: w, height: h } = area;
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  if (count === 1) return [{ x: Math.round(cx), y: Math.round(cy), dir: UP }];

  const hw = (w - 1) / 2;
  const hh = (h - 1) / 2;
  const result: Spawn[] = [];
  for (let k = 0; k < count; k++) {
    const a = (-3 * Math.PI) / 4 + (k * 2 * Math.PI) / count;
    const c = Math.cos(a);
    const s = Math.sin(a);
    // Auf den Rand des Einheitsquadrats projizieren (so zeigt 45° genau in die Ecke).
    const m = Math.max(Math.abs(c), Math.abs(s));
    const ux = c / m;
    const uy = s / m;
    const x = Math.round(cx + 0.5 * hw * ux);
    const y = Math.round(cy + 0.5 * hh * uy);
    const dir: Dir =
      Math.abs(ux) * hw >= Math.abs(uy) * hh ? (ux >= 0 ? RIGHT : LEFT) : uy >= 0 ? DOWN : UP;
    result.push({ x, y, dir });
  }
  return result;
}

function randomSpawn(
  area: SpawnArea,
  rng: Rng,
  existing: readonly Spawn[],
  isBlocked: (x: number, y: number) => boolean,
): Spawn {
  const { width: w, height: h } = area;
  const margin = Math.max(2, Math.floor(Math.min(w, h) * 0.12));
  let minDist = Math.max(3, Math.floor(Math.min(w, h) / 4));

  for (let attempt = 0; attempt < 2000; attempt++) {
    if (attempt > 0 && attempt % 100 === 0 && minDist > 1) minDist--;
    const x = rng.range(margin, w - 1 - margin);
    const y = rng.range(margin, h - 1 - margin);
    if (isBlocked(x, y)) continue;
    if (existing.some((s) => Math.max(Math.abs(s.x - x), Math.abs(s.y - y)) < minDist)) continue;
    return { x, y, dir: directionAwayFromWalls(w, h, x, y, rng) };
  }
  // Notfall: erstes freies Feld (sehr volles oder winziges Spielfeld).
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!isBlocked(x, y) && !existing.some((s) => s.x === x && s.y === y)) {
        return { x, y, dir: directionAwayFromWalls(w, h, x, y, rng) };
      }
    }
  }
  throw new Error('Kein freies Feld für einen Spawn');
}

/** Richtung mit dem größten Abstand zur Wand (bei Gleichstand zufällig). */
function directionAwayFromWalls(w: number, h: number, x: number, y: number, rng: Rng): Dir {
  const dist = [y, w - 1 - x, h - 1 - y, x];
  const best = Math.max(...dist);
  const candidates = ([UP, RIGHT, DOWN, LEFT] as Dir[]).filter((d) => dist[d] === best);
  return rng.pick(candidates);
}
