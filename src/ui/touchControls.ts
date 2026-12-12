import { h } from './dom';

/**
 * Touch-Steuerung für Smartphones und Tablets (immer im Querformat).
 *
 * Die Buttons lösen dieselben Tastatur-Events aus wie eine echte Tastatur (Pfeile, Leertaste,
 * Umschalttaste für Nitro, ESC, K). Damit gelten Nitro (halten), Pause und Mehrspieler ohne
 * eigene Logik genauso wie am Rechner.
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
 * Ein Touch-Button: reagiert sofort beim Berühren (nicht erst beim Loslassen). `hold`: Die Taste
 * bleibt gedrückt, solange der Finger auf dem Button liegt (für Nitro).
 */
function touchButton(cls: string, label: string, code: string, key: string, content: Node | string, hold = false): HTMLElement {
  const el = h('div', { class: `touch-btn ${cls}`, role: 'button', 'aria-label': label }, content);
  let down = false;
  const release = () => {
    el.classList.remove('pressed');
    if (hold && down) sendKey('keyup', code, key);
    down = false;
  };
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    el.classList.add('pressed');
    if (down) return;
    down = true;
    sendKey('keydown', code, key);
    if (!hold) {
      sendKey('keyup', code, key);
      down = false;
    }
  });
  el.addEventListener('pointerup', release);
  el.addEventListener('pointercancel', release);
  el.addEventListener('pointerleave', release);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  return el;
}

const arrow = (code: string, label: string, side: string) =>
  touchButton(`touch-dir ${side}`, label, code, code, arrowIcon(code));

/**
 * Bedienfelder: links ▲ ◀ ▼, rechts ▲ ▶ ▼, unten zwischen Pause und Kamera gedrittelt:
 * Schuss | Nitro (halten) | Schuss – so kann jeweils die Hand schießen, die gerade nicht lenkt.
 * Alles so hoch wie die ▼-Buttons daneben. Die Elemente werden direkt in den Spielbildschirm gehängt und nur im Touch-Modus gezeigt.
 */
export function createTouchControls(): HTMLElement[] {
  const left = h(
    'div',
    { class: 'touch-col touch-left' },
    arrow('ArrowUp', 'Hoch', 'up'),
    arrow('ArrowLeft', 'Links', 'side'),
    arrow('ArrowDown', 'Runter', 'down'),
  );
  const right = h(
    'div',
    { class: 'touch-col touch-right' },
    arrow('ArrowUp', 'Hoch', 'up'),
    arrow('ArrowRight', 'Rechts', 'side'),
    arrow('ArrowDown', 'Runter', 'down'),
  );
  const bottom = h(
    'div',
    { class: 'touch-bottom' },
    touchButton('touch-small', 'Pause / Menü', 'Escape', 'Escape', 'II'),
    touchButton('touch-shoot', 'Schießen (links)', 'Space', ' ', 'Schuss'),
    touchButton('touch-nitro', 'Nitro (halten)', 'ShiftLeft', 'Shift', 'Nitro', true),
    touchButton('touch-shoot', 'Schießen (rechts)', 'Space', ' ', 'Schuss'),
    touchButton('touch-small', 'Kamera: eigene Schlange / Übersicht', 'KeyK', 'k', 'Cam'),
  );
  return [left, right, bottom];
}
