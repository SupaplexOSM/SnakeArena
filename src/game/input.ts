import { DOWN, LEFT, RIGHT, UP, opposite, turnTowards, type Action, type Dir } from '../engine';

const ARROW_DIRS: Record<string, Dir> = {
  ArrowUp: UP,
  ArrowRight: RIGHT,
  ArrowDown: DOWN,
  ArrowLeft: LEFT,
};
const WASD_DIRS: Record<string, Dir> = {
  KeyW: UP,
  KeyD: RIGHT,
  KeyS: DOWN,
  KeyA: LEFT,
};
const KEY_DIRS: Record<string, Dir> = { ...ARROW_DIRS, ...WASD_DIRS };

/** Tastenbelegung eines Spielers (`KeyboardEvent.code`). */
export interface KeyMap {
  dirs: Readonly<Record<string, Dir>>;
  shoot: readonly string[];
}

/** Einzelspiel und Mehrspieler: Pfeile oder WASD, Leertaste schießt. */
export const SOLO_KEYS: KeyMap = { dirs: KEY_DIRS, shoot: ['Space'] };

/**
 * Splitscreen: Spieler 1 lenkt mit WASD (rechte Hand) und schießt mit der linken Hand
 * (linke Umschalttaste, Tab oder `<`), Spieler 2 lenkt mit den Pfeilen und schießt mit Ziffernblock 0,
 * Ziffernblock-Enter oder der rechten Umschalttaste.
 */
export const SPLIT_KEYS: readonly [KeyMap, KeyMap] = [
  { dirs: WASD_DIRS, shoot: ['ShiftLeft', 'Tab', 'IntlBackslash'] },
  { dirs: ARROW_DIRS, shoot: ['Numpad0', 'NumpadEnter', 'ShiftRight'] },
];

/**
 * Wandelt absolute Richtungstasten in relative Drehungen um.
 * Puffert bis zu 2 Richtungswechsel, damit schnelle Doppeldrehungen (z. B. Wende in zwei Schritten)
 * nicht verloren gehen. 180°-Wenden werden ignoriert.
 *
 * Die Taste der aktuellen Fahrtrichtung schaltet Nitro ein bzw. aus (gehaltene Tasten mit
 * automatischer Wiederholung schalten nicht erneut). Die Taste der Gegenrichtung schaltet Nitro
 * aus; Abbiegen lässt Nitro an.
 */
/** Tastendruck, wie er im Mehrspieler-Modus an den Host geschickt wird. */
export type KeyEvent = { k: 'dir'; d: Dir; r?: boolean } | { k: 'shoot' };

/** Übersetzt einen Tastatur-Event in ein `KeyEvent` (oder `null`, wenn es keine Steuertaste ist). */
export function toKeyEvent(e: KeyboardEvent): KeyEvent | null {
  const dir = KEY_DIRS[e.code];
  if (dir !== undefined) return { k: 'dir', d: dir, r: e.repeat || undefined };
  if (e.code === 'Space') return { k: 'shoot' };
  return null;
}

export class KeyboardInput {
  private queue: Dir[] = [];
  private shootQueued = false;
  private nitroToggle = false;
  private nitroOff = false;

  constructor(
    private readonly currentDir: () => Dir,
    private readonly keys: KeyMap = SOLO_KEYS,
  ) {}

  /** Gibt `true` zurück, wenn die Taste zur Steuerung gehört. */
  handleKey(e: KeyboardEvent): boolean {
    const dir = this.keys.dirs[e.code];
    if (dir !== undefined) {
      this.pressDir(dir, e.repeat);
      return true;
    }
    if (this.keys.shoot.includes(e.code)) {
      this.pressShoot();
      return true;
    }
    return false;
  }

  pressShoot(): void {
    this.shootQueued = true;
  }

  pressDir(dir: Dir, repeat = false): void {
    const ref = this.queue.length > 0 ? this.queue[this.queue.length - 1]! : this.currentDir();
    if (dir === ref) {
      // Aktuelle Fahrtrichtung erneut gedrückt: Nitro umschalten
      if (!repeat && this.queue.length === 0) this.nitroToggle = !this.nitroToggle;
      return;
    }
    if (dir === opposite(ref)) {
      // Gegenrichtung („bremsen“): Nitro aus
      if (this.queue.length === 0) this.nitroOff = true;
      return;
    }
    if (this.queue.length < 2) this.queue.push(dir);
  }

  /** Aktion für den nächsten Tick (verbraucht gepufferte Eingaben). */
  nextAction(dir: Dir, nitroActive = false): Action {
    const shoot = this.shootQueued;
    this.shootQueued = false;
    const nitro = this.nitroOff ? false : this.nitroToggle ? !nitroActive : undefined;
    this.nitroToggle = false;
    this.nitroOff = false;
    while (this.queue.length > 0) {
      const target = this.queue.shift()!;
      const turn = turnTowards(dir, target);
      if (turn !== null && turn !== 0) return { turn, shoot, nitro };
    }
    return { turn: 0, shoot, nitro };
  }

  /** Wendet ein (z. B. über das Netz empfangenes) `KeyEvent` an. */
  apply(ev: KeyEvent): void {
    if (ev.k === 'shoot') this.pressShoot();
    else if (ev.k === 'dir' && ev.d >= 0 && ev.d <= 3) this.pressDir(ev.d, ev.r === true);
  }

  reset(): void {
    this.queue = [];
    this.shootQueued = false;
    this.nitroToggle = false;
    this.nitroOff = false;
  }
}
