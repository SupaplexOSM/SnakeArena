/** Himmelsrichtung auf dem Raster. y wächst nach unten (Bildschirmkoordinaten). */
export type Dir = 0 | 1 | 2 | 3;
export const UP: Dir = 0;
export const RIGHT: Dir = 1;
export const DOWN: Dir = 2;
export const LEFT: Dir = 3;

export const DX: readonly number[] = [0, 1, 0, -1];
export const DY: readonly number[] = [-1, 0, 1, 0];
export const DIR_NAMES: readonly string[] = ['up', 'right', 'down', 'left'];

/** Relative Drehung pro Tick: -1 = links, 0 = geradeaus, 1 = rechts. */
export type Turn = -1 | 0 | 1;
export const TURN_LEFT: Turn = -1;
export const STRAIGHT: Turn = 0;
export const TURN_RIGHT: Turn = 1;

/** Was ein Spieler (Mensch oder KI) in einem Tick tun will. */
export interface Action {
  turn: Turn;
  shoot: boolean;
  /**
   * Nitro: `true` = einschalten (falls Ladung vorhanden), `false` = ausschalten,
   * weggelassen = Zustand beibehalten.
   */
  nitro?: boolean;
  /**
   * Ersatzaktion („geradeaus“), weil die KI nicht rechtzeitig geantwortet (`timeout`) oder einen
   * Fehler geworfen hat (`error`). Ändert nichts am Spielablauf, wird nur für die Statistik gezählt.
   */
  fallback?: 'timeout' | 'error';
}

export const IDLE_ACTION: Readonly<Action> = Object.freeze({ turn: 0, shoot: false });

export function turnDir(dir: Dir, turn: Turn): Dir {
  return ((dir + turn + 4) % 4) as Dir;
}

export function opposite(dir: Dir): Dir {
  return ((dir + 2) % 4) as Dir;
}

/**
 * Welche relative Drehung führt von `current` nach `target`?
 * Gibt `null` zurück, wenn `target` die Gegenrichtung ist (180°-Wende nicht erlaubt).
 */
export function turnTowards(current: Dir, target: Dir): Turn | null {
  if (target === current) return 0;
  if (target === (current + 1) % 4) return 1;
  if (target === (current + 3) % 4) return -1;
  return null;
}

/** Inhalt einer Rasterzelle. */
export const CELL_EMPTY = 0;
/** Normales Schlangensegment (Spur). */
export const CELL_TRAIL = 1;
/** Arena-Wand (z. B. durch Sudden Death entstanden). */
export const CELL_WALL = 2;

export type CellKind = typeof CELL_EMPTY | typeof CELL_TRAIL | typeof CELL_WALL;

export type DeathCause =
  | 'wall' // Außenwand oder Arena-Wand
  | 'trail' // fremde Spur
  | 'self' // eigene Spur
  | 'headon' // Kopf-an-Kopf
  | 'heavy' // Kopftreffer durch Heavy Shot
  | 'suddendeath' // vom Sudden-Death-Ring erfasst
  | 'left'; // Spieler hat das Spiel verlassen

export type PlayerKind = 'human' | 'ai';
