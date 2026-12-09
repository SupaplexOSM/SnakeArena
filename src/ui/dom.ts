type Child = Node | string | number | null | undefined | false;
type Props = Record<string, unknown>;

/** Kleiner Helfer zum Erzeugen von DOM-Elementen. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = String(value);
    else if (key === 'style' && typeof value === 'object') Object.assign(el.style, value);
    else if (key === 'dataset' && typeof value === 'object') Object.assign(el.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
    } else if (key in el) (el as unknown as Record<string, unknown>)[key] = value;
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'number' ? String(c) : c);
  }
  return el;
}

/**
 * Pfeiltasten-Navigation zwischen Buttons (Arcade-Menü-Gefühl).
 * Gibt eine Aufräumfunktion zurück.
 */
export function enableArrowNav(container: HTMLElement, selector = 'button:not(:disabled)'): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (!['ArrowUp', 'ArrowDown', 'KeyW', 'KeyS'].includes(e.code)) return;
    const active = document.activeElement;
    if (active instanceof HTMLInputElement && active.type !== 'range') return;
    const items = [...container.querySelectorAll<HTMLElement>(selector)];
    if (items.length === 0) return;
    e.preventDefault();
    const idx = items.indexOf(active as HTMLElement);
    const delta = e.code === 'ArrowUp' || e.code === 'KeyW' ? -1 : 1;
    const next = idx < 0 ? 0 : (idx + delta + items.length) % items.length;
    items[next]!.focus();
  };
  window.addEventListener('keydown', onKey);
  return () => window.removeEventListener('keydown', onKey);
}

export function formatTime(ms: number): string {
  const total = Math.floor(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
