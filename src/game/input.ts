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

/**
 * So lange muss eine Richtungstaste gehalten werden, bis Nitro zündet, wenn mit ihr abgebogen wurde.
 * Kurzes Antippen zum Lenken löst so nie Nitro aus.
 */
export const NITRO_HOLD_MS = 300;

/** Tastenbelegung eines Spielers (`KeyboardEvent.code`). */
export interface KeyMap {
  dirs: Readonly<Record<string, Dir>>;
  shoot: readonly string[];
}

const SOLO_SHOOT = ['Space'];

/** Einzelspiel und Mehrspieler: Pfeile oder WASD (halten = Nitro), Leertaste schießt. */
export const SOLO_KEYS: KeyMap = { dirs: KEY_DIRS, shoot: SOLO_SHOOT };

/**
 * Splitscreen: Spieler 1 lenkt mit WASD und schießt mit linker Umschalttaste, Tab oder `<`.
 * Spieler 2 lenkt mit den Pfeilen und schießt mit rechter Umschalttaste, Ziffernblock 0 oder
 * Ziffernblock-Enter. Nitro wie immer: Richtungstaste halten.
 */
export const SPLIT_KEYS: readonly [KeyMap, KeyMap] = [
  { dirs: WASD_DIRS, shoot: ['ShiftLeft', 'Tab', 'IntlBackslash'] },
  { dirs: ARROW_DIRS, shoot: ['ShiftRight', 'Numpad0', 'NumpadEnter'] },
];

/** Tastendruck, wie er im Mehrspieler-Modus an den Host geschickt wird (`up`: losgelassen). */
export type KeyEvent = { k: 'dir'; d: Dir; r?: boolean; up?: boolean } | { k: 'shoot'; up?: boolean };

/**
 * Übersetzt einen Tastatur-Event (keydown bzw. keyup) in ein `KeyEvent` (oder `null`, wenn es keine
 * Steuertaste ist bzw. nichts zu melden gibt).
 */
export function toKeyEvent(e: KeyboardEvent): KeyEvent | null {
  const up = e.type === 'keyup';
  const dir = KEY_DIRS[e.code];
  if (dir !== undefined) {
    if (up) return { k: 'dir', d: dir, up: true };
    return { k: 'dir', d: dir, r: e.repeat || undefined };
  }
  if (SOLO_SHOOT.includes(e.code)) {
    if (up) return { k: 'shoot', up: true };
    return e.repeat ? null : { k: 'shoot' };
  }
  return null;
}

/** Eine gehaltene Richtungstaste. */
interface HeldDir {
  dir: Dir;
  since: number;
  /** Beim Drücken war das schon die Fahrtrichtung: Nitro sofort. */
  straight: boolean;
}

/**
 * Wandelt absolute Richtungstasten in relative Drehungen um.
 * Puffert bis zu 2 Richtungswechsel, damit schnelle Doppeldrehungen (z. B. Wende in zwei Schritten)
 * nicht verloren gehen. 180°-Wenden werden ignoriert.
 *
 * Nitro: Solange die Taste der aktuellen Fahrtrichtung gehalten wird, läuft Nitro (und Ladung ist
 * da) – auch ein kurzer Druck zwischen zwei Ticks zündet für mindestens einen Tick. Wird mit einer
 * Taste abgebogen, zündet Nitro erst, wenn sie danach weiter gehalten wird ({@link NITRO_HOLD_MS}).
 *
 * Schießen: Jeder Druck gibt einen Schuss ab; eine gehaltene Schusstaste schießt automatisch weiter,
 * sobald die Kanone nachgeladen hat (Dauerfeuer).
 */
export class KeyboardInput {
  private queue: Dir[] = [];
  private shootQueued = false;
  /** Gehaltene Schusstasten (für Dauerfeuer). */
  private shootHeld = new Set<string>();
  /** Gehaltene Richtungstasten (nach `KeyboardEvent.code` bzw. `net<Richtung>`). */
  private held = new Map<string, HeldDir>();
  /** Nitro wurde seit dem letzten Tick in Fahrtrichtung gedrückt (auch wenn schon wieder losgelassen). */
  private nitroTapped = false;
  /** Nitro war im letzten Tick aktiv (erkennt leeren Speicher). */
  private wasActive = false;
  /** Speicher während des Haltens leer geworden: erst nach Loslassen wieder zünden (kein Stottern). */
  private nitroBlocked = false;

  constructor(
    private readonly currentDir: () => Dir,
    private readonly keys: KeyMap = SOLO_KEYS,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** Gibt `true` zurück, wenn die Taste zur Steuerung gehört. */
  handleKey(e: KeyboardEvent): boolean {
    const dir = this.keys.dirs[e.code];
    if (dir !== undefined) {
      if (!e.repeat) this.holdDir(e.code, dir);
      return true;
    }
    if (this.keys.shoot.includes(e.code)) {
      if (!e.repeat) this.pressShoot(e.code);
      return true;
    }
    return false;
  }

  /** Losgelassene Taste; gibt `true` zurück, wenn sie zur Steuerung gehört. */
  handleKeyUp(e: KeyboardEvent): boolean {
    if (this.keys.shoot.includes(e.code)) {
      this.releaseShoot(e.code);
      return true;
    }
    if (this.keys.dirs[e.code] === undefined) return false;
    this.releaseDir(e.code);
    return true;
  }

  /** Schusstaste `key` gedrückt: ein Schuss, weitere, solange sie gehalten wird. */
  pressShoot(key = 'shoot'): void {
    this.shootQueued = true;
    this.shootHeld.add(key);
  }

  releaseShoot(key = 'shoot'): void {
    this.shootHeld.delete(key);
  }

  /** Richtungstaste `key` gedrückt: lenkt und merkt sie sich fürs Nitro. */
  holdDir(key: string, dir: Dir): void {
    if (this.held.has(key)) return;
    const straight = this.queue.length === 0 && dir === this.currentDir();
    this.held.set(key, { dir, since: this.now(), straight });
    if (straight) {
      // Neuer Druck in Fahrtrichtung zündet wieder (auch nach leerem Speicher)
      this.nitroTapped = true;
      this.nitroBlocked = false;
    }
    this.pressDir(dir);
  }

  /** Richtungstaste `key` losgelassen. */
  releaseDir(key: string): void {
    this.held.delete(key);
  }

  /** Alle Tasten loslassen (z. B. wenn das Fenster den Fokus verliert oder pausiert wird). */
  releaseKeys(): void {
    this.held.clear();
    this.shootHeld.clear();
    this.nitroBlocked = false;
  }

  pressDir(dir: Dir, _repeat = false): void {
    const ref = this.queue.length > 0 ? this.queue[this.queue.length - 1]! : this.currentDir();
    if (dir === ref || dir === opposite(ref)) return;
    if (this.queue.length < 2) this.queue.push(dir);
  }

  /** Wird gerade Nitro für Fahrtrichtung `dir` gehalten? */
  private nitroHeld(dir: Dir): boolean {
    const t = this.now();
    for (const h of this.held.values()) {
      if (h.dir === dir && (h.straight || t - h.since >= NITRO_HOLD_MS)) return true;
    }
    return false;
  }

  /** Aktion für den nächsten Tick (verbraucht gepufferte Eingaben). */
  nextAction(dir: Dir, nitroActive = false): Action {
    const shoot = this.shootQueued || this.shootHeld.size > 0;
    this.shootQueued = false;
    const held = this.nitroHeld(dir);
    if (!held) this.nitroBlocked = false;
    else if (this.wasActive && !nitroActive) this.nitroBlocked = true;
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
    if (ev.k === 'shoot') {
      if (ev.up === true) this.releaseShoot('net');
      else this.pressShoot('net');
    }
    else if (ev.k === 'dir' && ev.d >= 0 && ev.d <= 3) {
      if (ev.up === true) this.releaseDir(`net${ev.d}`);
      else if (ev.r !== true) this.holdDir(`net${ev.d}`, ev.d);
    }
  }

  reset(): void {
    this.queue = [];
    this.shootQueued = false;
    this.shootHeld.clear();
    this.held.clear();
    this.nitroTapped = false;
    this.wasActive = false;
    this.nitroBlocked = false;
  }
}
