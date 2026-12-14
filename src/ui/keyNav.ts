import { nativeSelectOf } from './retroSelect';

/**
 * Tastatursteuerung der Menüs.
 *
 * - ↑/↓ wechseln streng zeilenweise: Alle Elemente, die auf derselben Bildschirmzeile liegen, bilden
 *   eine Zeile; es geht immer zur direkt darüber/darunter liegenden Zeile (dort zum Element, das
 *   waagerecht am nächsten liegt). Am Ende geht es oben wieder los. Buttons einer Button-Leiste
 *   (`.panel-actions`, `[data-nav-stack]`) zählen dabei als eigene Zeilen hintereinander.
 *   Neben­einanderstehende Panels (`.panel`) werden getrennt durchlaufen.
 * - ←/→ springen innerhalb der Zeile. In Textfeldern bewegen sie den Cursor, an Schiebereglern
 *   ändern sie den Wert; erst am Rand (Textanfang/-ende, Anschlag) geht es zum Nachbarelement.
 * - Auswahlgruppen (`radioGroup`, z. B. Farbfelder, Segment-Buttons): ←/→ wählen direkt den
 *   Nachbarn aus (am Ende der Reihe weiter zum Nachbarelement), ↑/↓ wechseln die Reihe.
 * - Dropdowns ändern sich nur nach Enter (Liste aufklappen); Pfeiltasten wechseln wie bei Buttons das Element.
 * - Enter betätigt Buttons. In Eingabefeldern, Reglern, Listen und Auswahlgruppen bestätigt es
 *   und springt zum nächsten Element.
 * - Die Leertaste löst keine Buttons aus (siehe `blockSpaceOnButtons`) – sie ist im Spiel die
 *   Schusstaste und soll ein plötzlich erscheinendes Menü nicht bedienen.
 */

const FOCUSABLE =
  'button, summary, a[href], input:not([type="hidden"]):not([type="file"]), select, textarea, [tabindex]:not([tabindex="-1"])';
const TEXT_TYPES = new Set(['text', 'number', 'search', 'email', 'password', 'url', 'tel']);

type Dir = 'up' | 'down' | 'left' | 'right';
const ARROWS: Record<string, Dir> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
const WASD: Record<string, Dir> = { KeyW: 'up', KeyS: 'down', KeyA: 'left', KeyD: 'right' };

export interface KeyNavOptions {
  /** Pfeiltasten so lange ignorieren (z. B. Game-Over-Menü: noch gedrückte Spieltasten). */
  armDelayMs?: number;
  /** Am oberen/unteren Ende umlaufen (Standard: ja). */
  wrap?: boolean;
  /** Auch W/A/S/D (außer in Textfeldern). */
  wasd?: boolean;
  /** Enter ohne Fokus im Bereich betätigt den Haupt-Button (`.btn-primary`). */
  enterPrimary?: boolean;
}

/** Markiert einen Container als Auswahlgruppe; das gewählte Element trägt die Klasse `selected`. */
export function radioGroup<T extends HTMLElement>(el: T): T {
  el.dataset.navGroup = 'radio';
  return el;
}

function usable(el: HTMLElement): boolean {
  if ((el as HTMLButtonElement).disabled) return false;
  // Inhalt eingeklappter <details> hat weiter Größe und Position, ist aber nicht zu sehen
  const closed = el.closest('details:not([open])');
  if (closed && el.closest('summary')?.parentElement !== closed) return false;
  if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ visibilityProperty: true })) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
}

function candidates(scope: HTMLElement): HTMLElement[] {
  return [...scope.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(usable);
}

function radioOf(el: Element, scope: HTMLElement): HTMLElement | null {
  const g = el.closest<HTMLElement>('[data-nav-group="radio"]');
  return g && scope.contains(g) ? g : null;
}

function isTextField(el: Element): boolean {
  return el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && TEXT_TYPES.has(el.type));
}

const centerX = (r: DOMRect) => r.left + r.width / 2;
const centerY = (r: DOMRect) => r.top + r.height / 2;

function sameRow(a: HTMLElement, b: HTMLElement): boolean {
  const ra = a.getBoundingClientRect();
  const rb = b.getBoundingClientRect();
  return ra.top < rb.bottom && rb.top < ra.bottom;
}

/** Nächstes Element links/rechts in derselben Bildschirmzeile. */
function findInDirection(cur: HTMLElement, list: HTMLElement[], dir: 'left' | 'right'): HTMLElement | null {
  const c = cur.getBoundingClientRect();
  let best: HTMLElement | null = null;
  let bestScore = Infinity;
  for (const el of list) {
    if (el === cur) continue;
    const r = el.getBoundingClientRect();
    if (!(r.top < c.bottom && c.top < r.bottom)) continue;
    const gap = dir === 'right' ? r.left - c.right : c.left - r.right;
    const moved = dir === 'right' ? centerX(r) > centerX(c) + 2 : centerX(r) < centerX(c) - 2;
    if (!moved) continue;
    const score = Math.max(0, gap) + Math.abs(centerY(r) - centerY(c)) * 2;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }
  return best;
}

/** Button-Leisten: ihre Buttons gelten bei ↑/↓ als hintereinanderliegende Zeilen. */
const STACK = '.panel-actions, [data-nav-stack]';

/**
 * Teilt die Elemente in Bildschirmzeilen auf (von oben nach unten). Ein Element gehört zur
 * aktuellen Zeile, wenn seine Mitte in der Höhe des ersten Elements dieser Zeile liegt.
 */
function buildLines(list: HTMLElement[], scope: HTMLElement): HTMLElement[][] {
  const items = list
    .map((el, i) => {
      const stack = el.closest(STACK);
      return { el, i, r: el.getBoundingClientRect(), stacked: !!stack && scope.contains(stack) };
    })
    .sort((a, b) => a.r.top - b.r.top || a.i - b.i);
  const lines: { anchor: DOMRect; stacked: boolean; els: HTMLElement[] }[] = [];
  for (const it of items) {
    const last = lines[lines.length - 1];
    const cy = centerY(it.r);
    if (last && !last.stacked && !it.stacked && cy >= last.anchor.top && cy <= last.anchor.bottom) last.els.push(it.el);
    else lines.push({ anchor: it.r, stacked: it.stacked, els: [it.el] });
  }
  // Gestapelte Buttons in Dokument-Reihenfolge (z. B. „Zurück“ vor „Start“)
  return lines.map((l) => l.els);
}

/** Element einer Zeile, das waagerecht am nächsten an `cur` liegt. */
function closestInLine(cur: HTMLElement, line: HTMLElement[]): HTMLElement {
  const c = cur.getBoundingClientRect();
  let best = line[0]!;
  let bestScore = Infinity;
  for (const el of line) {
    const r = el.getBoundingClientRect();
    const score = Math.max(0, r.left - c.right, c.left - r.right) + Math.abs(centerX(r) - centerX(c)) * 0.01;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }
  return best;
}

/** Ziel für ↑/↓: nächste Zeile im selben Panel (bzw. außerhalb von Panels), am Ende umlaufend. */
function findVertical(cur: HTMLElement, list: HTMLElement[], down: boolean, wrap: boolean, scope: HTMLElement): HTMLElement | null {
  const panelOf = (el: HTMLElement) => {
    const p = el.closest<HTMLElement>('.panel');
    return p && p !== scope && scope.contains(p) ? p : null;
  };
  const section = panelOf(cur);
  const inSection = section ? list.filter((el) => panelOf(el) === section || panelOf(el) === null) : list;
  const lines = buildLines(inSection, scope);
  const idx = lines.findIndex((l) => l.includes(cur));
  if (idx < 0 || lines.length < 2) return null;
  let next = idx + (down ? 1 : -1);
  if (next < 0 || next >= lines.length) {
    if (!wrap) return null;
    next = (next + lines.length) % lines.length;
    // Nach dem Umlauf am Zeilenanfang beginnen (z. B. Spielerauswahl statt „Löschen“)
    return lines[next]!.reduce((a, b) => (b.getBoundingClientRect().left < a.getBoundingClientRect().left ? b : a));
  }
  return closestInLine(cur, lines[next]!);
}

function focusEl(el: HTMLElement): void {
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/** Beim Betreten einer Auswahlgruppe auf dem gewählten Element landen (sofern in derselben Reihe). */
function entryPoint(target: HTMLElement, from: HTMLElement | null, scope: HTMLElement): HTMLElement {
  const g = radioOf(target, scope);
  if (!g) return target;
  const sel = g.querySelector<HTMLElement>('.selected');
  if (!sel || sel === target || !usable(sel)) return target;
  if (from && radioOf(from, scope) === g && sameRow(from, target)) return target;
  return sameRow(sel, target) ? sel : target;
}

/** Element einer Auswahlgruppe wählen; baut die Gruppe dabei neu auf, Fokus per Position halten. */
function choose(el: HTMLElement, group: HTMLElement): void {
  const idx = [...group.querySelectorAll(FOCUSABLE)].indexOf(el);
  el.click();
  if (!el.isConnected || document.activeElement !== el) {
    const again = [...group.querySelectorAll<HTMLElement>(FOCUSABLE)][idx];
    if (again && usable(again)) again.focus({ preventScroll: true });
  }
}

/**
 * Aktiviert die Tastatursteuerung für alles innerhalb von `scope`. Gibt eine Aufräumfunktion zurück.
 */
export function enableKeyNav(scope: HTMLElement, opts: KeyNavOptions = {}): () => void {
  const armedAt = performance.now() + (opts.armDelayMs ?? 0);
  // Tasten, die erst nach dem Scharfschalten frisch gedrückt wurden (gehaltene Spieltasten nicht)
  const fresh = new Set<string>();

  const defaultTarget = () => {
    const list = candidates(scope);
    return list.find((el) => el.classList.contains('btn-primary')) ?? list[0] ?? null;
  };

  const advance = (from: HTMLElement) => {
    const group = radioOf(from, scope);
    const list = [...scope.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const idx = list.indexOf(from);
    const next = list.slice(idx + 1).find((el) => usable(el) && !(group && group.contains(el)));
    if (next) focusEl(radioEntry(next));
  };

  /** Per Enter in eine Auswahlgruppe springen: direkt aufs gewählte Element. */
  const radioEntry = (el: HTMLElement) => {
    const g = radioOf(el, scope);
    const sel = g?.querySelector<HTMLElement>('.selected');
    return sel && usable(sel) ? sel : el;
  };

  const onArrow = (e: KeyboardEvent, dir: Dir) => {
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!active || !scope.contains(active) || active === scope) {
      const t = defaultTarget();
      if (t) {
        e.preventDefault();
        focusEl(t);
      }
      return;
    }
    const horizontal = dir === 'left' || dir === 'right';
    const forward = dir === 'right';
    const group = radioOf(active, scope);
    if (horizontal) {
      // Am Rand (Cursor am Anfang/Ende, Regler am Anschlag, erster/letzter Eintrag, Ende der
      // Gruppe) geht es zum Nachbarelement in der Zeile, sonst wird der Wert verändert.
      if (active instanceof HTMLTextAreaElement) return;
      if (active instanceof HTMLInputElement && active.type === 'text') {
        const len = active.value.length;
        const atEdge = active.selectionStart === active.selectionEnd && active.selectionStart === (forward ? len : 0);
        if (!atEdge || e.shiftKey) return; // Cursor bewegen
      } else if (active instanceof HTMLInputElement && active.type === 'range') {
        const v = Number(active.value);
        if (forward ? v < Number(active.max || 100) : v > Number(active.min || 0)) return; // Wert ändern
      } else if (group) {
        const target = findInDirection(active, candidates(group), dir as 'left' | 'right');
        if (target) {
          e.preventDefault();
          target.focus({ preventScroll: true });
          choose(target, group);
          return;
        }
      }
    } else if (isTextField(active) && (e.shiftKey || active instanceof HTMLTextAreaElement)) {
      return;
    }

    let list = candidates(scope);
    // Waagerecht eine Auswahlgruppe verlassen: nicht in derselben Gruppe landen
    if (horizontal && group) list = list.filter((el) => !group.contains(el));
    const target = horizontal
      ? findInDirection(active, list, dir)
      : findVertical(active, list, dir === 'down', opts.wrap ?? true, scope);
    // Regler und Listen sollen ↑/↓ nicht selbst verarbeiten (Wert ändern) – Seite nicht scrollen lassen
    const formControl = active instanceof HTMLInputElement || nativeSelectOf(active) !== null;
    if (target) {
      e.preventDefault();
      focusEl(entryPoint(target, active, scope));
    } else if (formControl || radioOf(active, scope)) {
      e.preventDefault();
    }
  };

  const onEnter = (e: KeyboardEvent) => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !scope.contains(active)) {
      const primary = opts.enterPrimary ? candidates(scope).find((el) => el.classList.contains('btn-primary')) : null;
      if (primary) {
        e.preventDefault();
        focusEl(primary);
        primary.click();
      }
      return;
    }
    const group = radioOf(active, scope);
    if (group) {
      e.preventDefault();
      if (!active.classList.contains('selected')) choose(active, group);
      const cur = document.activeElement instanceof HTMLElement && group.contains(document.activeElement) ? document.activeElement : active;
      advance(cur);
      return;
    }
    if (active instanceof HTMLInputElement && active.type === 'checkbox') {
      e.preventDefault();
      active.click();
      return;
    }
    if (isTextField(active) || active instanceof HTMLSelectElement || (active instanceof HTMLInputElement && active.type === 'range')) {
      if (active instanceof HTMLTextAreaElement) return;
      e.preventDefault();
      active.dispatchEvent(new Event('change', { bubbles: true }));
      advance(active);
    }
    // Buttons: Enter löst sie wie gewohnt aus
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'Enter') {
      onEnter(e);
      return;
    }
    let dir = ARROWS[e.code];
    if (!dir && opts.wasd && !isTextField(document.activeElement ?? document.body)) dir = WASD[e.code];
    if (!dir) return;
    if (performance.now() < armedAt) {
      e.preventDefault();
      return;
    }
    if (!e.repeat) fresh.add(e.code);
    else if (!fresh.has(e.code)) {
      e.preventDefault();
      return;
    }
    onArrow(e, dir);
  };

  window.addEventListener('keydown', onKey);
  return () => window.removeEventListener('keydown', onKey);
}

/**
 * Baut `container` neu auf und hält dabei den Fokus an derselben Position (z. B. Spielerliste,
 * die sich laufend aktualisiert).
 */
export function keepFocus(container: HTMLElement, render: () => void): void {
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const idx = active && container.contains(active) ? [...container.querySelectorAll(FOCUSABLE)].indexOf(active) : -1;
  render();
  if (idx < 0 || !active || (active.isConnected && document.activeElement === active)) return;
  const list = [...container.querySelectorAll<HTMLElement>(FOCUSABLE)];
  const el = list[Math.min(idx, list.length - 1)];
  if (el) el.focus({ preventScroll: true });
}

/** Die Leertaste betätigt keine Buttons (nur Enter). Einmal beim Start installieren. */
export function blockSpaceOnButtons(): void {
  const block = (e: KeyboardEvent) => {
    if (e.code !== 'Space') return;
    const t = e.target;
    if (t instanceof HTMLButtonElement || (t instanceof HTMLInputElement && ['button', 'submit', 'reset'].includes(t.type))) {
      e.preventDefault();
    }
  };
  window.addEventListener('keydown', block, { capture: true });
  window.addEventListener('keyup', block, { capture: true });
}

