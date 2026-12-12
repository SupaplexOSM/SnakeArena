import { DOWN, LEFT, RIGHT, UP, type Dir } from '../engine';
import { h } from './dom';

/**
 * Touch-Steuerung für Smartphones und Tablets (immer im Querformat).
 *
 * Die Buttons lösen dieselben Tastatur-Events aus wie eine echte Tastatur (Pfeile, Leertaste,
 * Umschalttaste für Nitro, ESC, K, N, M). Damit funktionieren Pause und Mehrspieler ohne eigene
 * Logik genauso wie am Rechner.
 *
 * Nitro gibt es nur über die Richtungs-Buttons: Solange der Button der aktuellen Fahrtrichtung
 * gehalten wird, läuft Nitro (wie eine gehaltene Umschalttaste). Ein Button für eine andere Richtung
 * lenkt nur; erst wenn er nach dem Abbiegen weiter gehalten wird ({@link NITRO_HOLD_MS}), zündet
 * Nitro – kurzes Antippen zum Lenken löst also nie Nitro aus.
 */

const TOUCH_CLASS = 'touch';

/** Ist die Touch-Oberfläche aktiv (Touch-Gerät erkannt oder `?touch` in der URL)? */
export function touchUiActive(): boolean {
  return document.documentElement.classList.contains(TOUCH_CLASS);
}

/** Touch-Oberfläche aktiv, das Gerät aber im Hochformat: Das Spiel ist dann verdeckt. */
export function portraitBlocked(): boolean {
  return touchUiActive() && window.matchMedia('(orientation: portrait)').matches;
}

/**
 * Schaltet die Touch-Oberfläche ein, sobald ein Touch-Gerät erkannt wird (grober Zeiger beim Start
 * oder die erste Berührung). Einmal beim Start installieren.
 */
export function installTouchDetection(): void {
  const enable = () => document.documentElement.classList.add(TOUCH_CLASS);
  const params = new URLSearchParams(location.search);
  if (params.has('touch') || window.matchMedia('(hover: none) and (pointer: coarse)').matches) enable();
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType === 'touch') enable();
    },
    { capture: true, passive: true },
  );
}

/**
 * Auf Touch-Geräten Vollbild und Querformat anfordern (nur aus einer Benutzeraktion heraus möglich;
 * iPhones und manche Browser unterstützen das nicht – dann bleibt der Hinweis „Gerät drehen“).
 */
export function requestGameFullscreen(): void {
  if (!touchUiActive() || !window.matchMedia('(pointer: coarse)').matches) return;
  const root = document.documentElement;
  const lock = () => {
    const orientation = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
    orientation?.lock?.('landscape').catch(() => {});
  };
  try {
    if (!document.fullscreenElement && root.requestFullscreen) {
      root.requestFullscreen({ navigationUI: 'hide' }).then(lock, () => {});
    } else lock();
  } catch {
    // Kein Vollbild verfügbar – Hinweis zum Drehen reicht.
  }
}

/** So lange muss ein Lenk-Button nach dem Abbiegen gehalten werden, bis Nitro zündet. */
export const NITRO_HOLD_MS = 300;

/** Löst ein Tastatur-Event aus, als käme es von der Tastatur. */
function sendKey(type: 'keydown' | 'keyup', code: string, key: string): void {
  window.dispatchEvent(new KeyboardEvent(type, { code, key, bubbles: true, cancelable: true }));
}

const ARROW_PATH: Record<string, string> = {
  ArrowUp: 'M12 5 L21 18 L3 18 Z',
  ArrowDown: 'M12 19 L3 6 L21 6 Z',
  ArrowLeft: 'M5 12 L18 3 L18 21 Z',
  ArrowRight: 'M19 12 L6 3 L6 21 Z',
};
const ARROW_DIR: Record<string, Dir> = { ArrowUp: UP, ArrowRight: RIGHT, ArrowDown: DOWN, ArrowLeft: LEFT };

const SVG_NS = 'http://www.w3.org/2000/svg';
function arrowIcon(code: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', ARROW_PATH[code]!);
  svg.append(path);
  return svg;
}

/**
 * Ein Touch-Button: reagiert sofort beim Berühren (nicht erst beim Loslassen). `onDown` und
 * `onUp` laufen einmal je Berührung (Mehrfachberührung desselben Buttons zählt nicht doppelt).
 */
function touchButton(cls: string, label: string, content: Node | string, onDown: () => void, onUp: () => void = () => {}): HTMLElement {
  const el = h('div', { class: `touch-btn ${cls}`, role: 'button', 'aria-label': label }, content);
  let down = false;
  const release = () => {
    el.classList.remove('pressed');
    if (!down) return;
    down = false;
    onUp();
  };
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    el.classList.add('pressed');
    if (down) return;
    down = true;
    onDown();
  });
  el.addEventListener('pointerup', release);
  el.addEventListener('pointercancel', release);
  el.addEventListener('pointerleave', release);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  return el;
}

/** Button, der einen einzelnen Tastendruck auslöst. */
const keyButton = (cls: string, label: string, code: string, key: string, content: Node | string) =>
  touchButton(cls, label, content, () => {
    sendKey('keydown', code, key);
    sendKey('keyup', code, key);
  });

/** Gehaltenes Nitro über mehrere Buttons hinweg (eine virtuelle Umschalttaste). */
class NitroHold {
  private holders = 0;
  on(): void {
    if (this.holders++ === 0) sendKey('keydown', 'ShiftLeft', 'Shift');
  }
  off(): void {
    if (this.holders > 0 && --this.holders === 0) sendKey('keyup', 'ShiftLeft', 'Shift');
  }
}

/**
 * Lenk-Button mit Nitro beim Halten. `currentDir` liefert die Fahrtrichtung der eigenen Schlange
 * (oder `null`, wenn es keine gibt).
 */
function arrowButton(code: string, label: string, side: string, nitro: NitroHold, currentDir: () => Dir | null): HTMLElement {
  const dir = ARROW_DIR[code]!;
  let timer = 0;
  let nitroOn = false;
  const engage = () => {
    if (!nitroOn) {
      nitroOn = true;
      nitro.on();
    }
  };
  return touchButton(
    `touch-dir ${side}`,
    label,
    arrowIcon(code),
    () => {
      const straight = currentDir() === dir;
      sendKey('keydown', code, code);
      sendKey('keyup', code, code);
      if (straight) {
        engage();
        return;
      }
      // Erst lenken; wird der Button nach dem Abbiegen weiter gehalten, zündet Nitro.
      const pressedAt = performance.now();
      timer = window.setInterval(() => {
        if (performance.now() - pressedAt >= NITRO_HOLD_MS && currentDir() === dir) {
          clearInterval(timer);
          timer = 0;
          engage();
        }
      }, 30);
    },
    () => {
      if (timer) clearInterval(timer);
      timer = 0;
      if (nitroOn) {
        nitroOn = false;
        nitro.off();
      }
    },
  );
}

export interface TouchControls {
  /** Alle Elemente; werden direkt in den Spielbildschirm gehängt und nur im Touch-Modus gezeigt. */
  elements: HTMLElement[];
  /** Begrenzen den freien Sichtbereich: ◀-Button, ▶-Button und die Schusstaste. */
  left: HTMLElement;
  right: HTMLElement;
  bottom: HTMLElement;
}

/**
 * Bedienfelder: links ▲ ◀ ▼, rechts ▲ ▶ ▼ (alle gleich hoch), unten dazwischen eine breite
 * Schusstaste. Oben neben den ▲-Buttons kleine Knöpfe: Kamera und Pause (links) sowie Ton und Namen
 * (rechts).
 */
export function createTouchControls(currentDir: () => Dir | null): TouchControls {
  const nitro = new NitroHold();
  const arrow = (code: string, label: string, side: string) => arrowButton(code, label, side, nitro, currentDir);
  const leftSide = arrow('ArrowLeft', 'Links', 'side');
  const rightSide = arrow('ArrowRight', 'Rechts', 'side');
  const shoot = keyButton('touch-shoot', 'Schießen', 'Space', ' ', 'Schuss');
  const left = h('div', { class: 'touch-col touch-left' }, arrow('ArrowUp', 'Hoch', 'up'), leftSide, arrow('ArrowDown', 'Runter', 'down'));
  const right = h('div', { class: 'touch-col touch-right' }, arrow('ArrowUp', 'Hoch', 'up'), rightSide, arrow('ArrowDown', 'Runter', 'down'));
  const top = h(
    'div',
    { class: 'touch-top' },
    h(
      'div',
      { class: 'touch-top-group' },
      keyButton('touch-small', 'Kamera: eigene Schlange / Übersicht', 'KeyK', 'k', 'Cam'),
      keyButton('touch-small', 'Pause / Menü', 'Escape', 'Escape', 'Pause'),
    ),
    h(
      'div',
      { class: 'touch-top-group' },
      keyButton('touch-small', 'Ton an/aus', 'KeyM', 'm', 'Ton'),
      keyButton('touch-small', 'Namen an/aus', 'KeyN', 'n', 'Namen'),
    ),
  );
  const bottom = h('div', { class: 'touch-bottom' }, shoot);
  return { elements: [left, right, top, bottom], left: leftSide, right: rightSide, bottom: shoot };
}
