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
  /** Nitro, solange gehalten. */
  nitro: readonly string[];
}

const SOLO_SHOOT = ['Space'];
const SOLO_NITRO = ['ShiftLeft', 'ShiftRight'];

/** Einzelspiel und Mehrspieler: Pfeile oder WASD, Leertaste schießt, Umschalttaste (halten) = Nitro. */
export const SOLO_KEYS: KeyMap = { dirs: KEY_DIRS, shoot: SOLO_SHOOT, nitro: SOLO_NITRO };

/**
 * Splitscreen: Schuss und Nitro liegen je Spieler direkt nebeneinander (eine Hand).
 * Spieler 1 lenkt mit WASD, schießt mit linker Umschalttaste oder `<`, Nitro mit Tab.
 * Spieler 2 lenkt mit den Pfeilen, schießt mit rechter Umschalttaste oder Ziffernblock 0,
 * Nitro mit Enter, Ziffernblock-Enter oder Ziffernblock-Komma.
 */
export const SPLIT_KEYS: readonly [KeyMap, KeyMap] = [
  { dirs: WASD_DIRS, shoot: ['ShiftLeft', 'IntlBackslash'], nitro: ['Tab'] },
  { dirs: ARROW_DIRS, shoot: ['ShiftRight', 'Numpad0'], nitro: ['Enter', 'NumpadEnter', 'NumpadDecimal'] },
];

/** Tastendruck, wie er im Mehrspieler-Modus an den Host geschickt wird. */
export type KeyEvent = { k: 'dir'; d: Dir; r?: boolean } | { k: 'shoot' } | { k: 'nitro'; on: boolean };

/**
 * Übersetzt einen Tastatur-Event (keydown bzw. keyup) in ein `KeyEvent` (oder `null`, wenn es keine
 * Steuertaste ist bzw. nichts zu melden gibt).
 */
export function toKeyEvent(e: KeyboardEvent): KeyEvent | null {
  const up = e.type === 'keyup';
  if (SOLO_NITRO.includes(e.code)) return e.repeat ? null : { k: 'nitro', on: !up };
  if (up) return null;
  const dir = KEY_DIRS[e.code];
  if (dir !== undefined) return { k: 'dir', d: dir, r: e.repeat || undefined };
  if (SOLO_SHOOT.includes(e.code)) return { k: 'shoot' };
  return null;
}

/**
 * Wandelt absolute Richtungstasten in relative Drehungen um.
 * Puffert bis zu 2 Richtungswechsel, damit schnelle Doppeldrehungen (z. B. Wende in zwei Schritten)
 * nicht verloren gehen. 180°-Wenden werden ignoriert.
 *
 * Nitro läuft, solange die Nitro-Taste gehalten wird (und Ladung da ist). Auch ein kurzer Druck
 * zwischen zwei Ticks zündet Nitro für mindestens einen Tick.
 */
export class KeyboardInput {
  private queue: Dir[] = [];
  private shootQueued = false;
  /** Gedrückte Nitro-Tasten (mehrere Tasten je Spieler möglich). */
  private nitroKeys = new Set<string>();
  /** Nitro wurde seit dem letzten Tick gedrückt (auch wenn schon wieder losgelassen). */
  private nitroTapped = false;
  /** Nitro war im letzten Tick aktiv (erkennt leeren Speicher). */
  private wasActive = false;
  /** Speicher während des Haltens leer geworden: erst nach Loslassen wieder zünden (kein Stottern). */
  private nitroBlocked = false;

  constructor(
    private readonly currentDir: () => Dir,
    private readonly keys: KeyMap = SOLO_KEYS,
  ) {}

  /** Gibt `true` zurück, wenn die Taste zur Steuerung gehört. */
  handleKey(e: KeyboardEvent): boolean {
    if (this.keys.nitro.includes(e.code)) {
      if (!e.repeat) this.setNitro(e.code, true);
      return true;
    }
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

  /** Losgelassene Taste; gibt `true` zurück, wenn sie zur Steuerung gehört. */
  handleKeyUp(e: KeyboardEvent): boolean {
    if (!this.keys.nitro.includes(e.code)) return false;
    this.setNitro(e.code, false);
    return true;
  }

  pressShoot(): void {
    this.shootQueued = true;
  }

  /** Nitro-Taste `key` gedrückt bzw. losgelassen. */
  setNitro(key: string, down: boolean): void {
    if (down) {
      this.nitroKeys.add(key);
      this.nitroTapped = true;
    } else {
      this.nitroKeys.delete(key);
      if (this.nitroKeys.size === 0) this.nitroBlocked = false;
    }
  }

  /** Alle Nitro-Tasten loslassen (z. B. wenn das Fenster den Fokus verliert). */
  releaseNitro(): void {
    this.nitroKeys.clear();
    this.nitroBlocked = false;
  }

  pressDir(dir: Dir, _repeat = false): void {
    const ref = this.queue.length > 0 ? this.queue[this.queue.length - 1]! : this.currentDir();
    if (dir === ref || dir === opposite(ref)) return;
    if (this.queue.length < 2) this.queue.push(dir);
  }

  /** Aktion für den nächsten Tick (verbraucht gepufferte Eingaben). */
  nextAction(dir: Dir, nitroActive = false): Action {
    const shoot = this.shootQueued;
    this.shootQueued = false;
    const held = this.nitroKeys.size > 0;
    if (held && this.wasActive && !nitroActive) this.nitroBlocked = true;
    const want = !this.nitroBlocked && (held || this.nitroTapped);
    this.nitroTapped = false;
    this.wasActive = nitroActive || want;
    const nitro = want ? true : nitroActive ? false : undefined;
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
    else if (ev.k === 'nitro') this.setNitro('net', ev.on === true);
    else if (ev.k === 'dir' && ev.d >= 0 && ev.d <= 3) this.pressDir(ev.d, ev.r === true);
  }

  reset(): void {
    this.queue = [];
    this.shootQueued = false;
    this.nitroKeys.clear();
    this.nitroTapped = false;
    this.wasActive = false;
    this.nitroBlocked = false;
  }
}
