import { h } from './dom';

/**
 * Eigene Dropdowns im Retro-Stil, die in allen Browsern gleich aussehen.
 *
 * Jedes `<select class="select">` bekommt automatisch einen Button mit aufklappbarer Liste. Das
 * native `<select>` bleibt (unsichtbar) die Quelle für Werte, Einträge und `change`-Events – der
 * übrige Code arbeitet also weiter mit ganz normalen `<select>`-Elementen.
 *
 * Bedienung: Klick oder Enter öffnet die Liste; erst darin wählen ↑/↓ (Pos1/Ende) oder Buchstaben
 * einen Eintrag, Enter bzw. Klick übernimmt, ESC/Tab/Klick daneben schließt. Geschlossen ändern
 * Pfeiltasten den Wert nicht – sie wechseln wie bei Buttons zum nächsten Element.
 */

interface Enhanced {
  select: HTMLSelectElement;
  button: HTMLButtonElement;
  valueEl: HTMLElement;
}

const byButton = new WeakMap<HTMLElement, HTMLSelectElement>();
const bySelect = new WeakMap<HTMLSelectElement, Enhanced>();

/** Zum Dropdown-Button das zugehörige native `<select>` (für die Menü-Navigation). */
export function nativeSelectOf(el: Element | null): HTMLSelectElement | null {
  if (el instanceof HTMLSelectElement) return el;
  return el instanceof HTMLElement ? (byButton.get(el) ?? null) : null;
}

/** Wert setzen wie per Benutzerauswahl (mit `input`/`change`). */
export function chooseIndex(select: HTMLSelectElement, index: number): void {
  if (index === select.selectedIndex) return;
  select.selectedIndex = index;
  select.dispatchEvent(new Event('input', { bubbles: true }));
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

// ---------- Aufgeklappte Liste (es ist immer höchstens eine offen) ----------

let open: { e: Enhanced; list: HTMLElement; active: number; cleanup: () => void } | null = null;
let typed = '';
let typedAt = 0;

function optionEls(): HTMLElement[] {
  return open ? [...open.list.querySelectorAll<HTMLElement>('.rsel-option')] : [];
}

function setActive(i: number, scroll = true): void {
  if (!open) return;
  const opts = optionEls();
  if (!opts.length) return;
  open.active = Math.max(0, Math.min(opts.length - 1, i));
  opts.forEach((o, j) => o.classList.toggle('active', j === open!.active));
  const el = opts[open.active]!;
  open.e.button.setAttribute('aria-activedescendant', el.id);
  if (scroll) el.scrollIntoView({ block: 'nearest' });
}

function position(e: Enhanced, list: HTMLElement): void {
  const r = e.button.getBoundingClientRect();
  list.style.minWidth = `${Math.round(r.width)}px`;
  list.style.left = `${Math.round(r.left)}px`;
  // Unten aufklappen, wenn Platz ist, sonst nach oben
  const below = window.innerHeight - r.bottom - 8;
  const above = r.top - 8;
  const height = Math.min(list.scrollHeight, 320);
  if (height <= below || below >= above) {
    list.style.top = `${Math.round(r.bottom + 4)}px`;
    list.style.bottom = '';
    list.style.maxHeight = `${Math.max(80, Math.min(320, below))}px`;
  } else {
    list.style.top = '';
    list.style.bottom = `${Math.round(window.innerHeight - r.top + 4)}px`;
    list.style.maxHeight = `${Math.max(80, Math.min(320, above))}px`;
  }
  // Nicht über den rechten Rand hinaus
  const lr = list.getBoundingClientRect();
  if (lr.right > window.innerWidth - 8) list.style.left = `${Math.max(8, window.innerWidth - 8 - lr.width)}px`;
}

let idSeq = 0;

function openList(e: Enhanced): void {
  closeList();
  const { select, button } = e;
  const list = h('div', { class: 'rsel-list', role: 'listbox', id: `rsel-${++idSeq}` });
  [...select.options].forEach((o, i) => {
    const item = h(
      'div',
      {
        class: `rsel-option${o.selected ? ' selected' : ''}${o.className ? ` ${o.className}` : ''}${o.disabled ? ' disabled' : ''}`,
        role: 'option',
        id: `${list.id}-${i}`,
        'aria-selected': o.selected ? 'true' : 'false',
      },
      h('span', { class: 'rsel-mark', 'aria-hidden': 'true' }, '▶'),
      h('span', { class: 'rsel-text' }, o.text),
    );
    item.addEventListener('pointermove', () => open && open.active !== i && setActive(i, false));
    // pointerdown statt click: Der Button verliert so den Fokus nicht
    item.addEventListener('pointerdown', (ev) => ev.preventDefault());
    item.addEventListener('click', () => !o.disabled && pick(i));
    list.append(item);
  });
  document.body.append(list);
  button.setAttribute('aria-expanded', 'true');
  button.setAttribute('aria-controls', list.id);
  button.classList.add('open');

  const onOutside = (ev: PointerEvent) => {
    if (!list.contains(ev.target as Node) && !button.contains(ev.target as Node)) closeList();
  };
  // Scrollen der Seite (nicht der Liste) oder Größenänderung schließt die Liste
  const onScroll = (ev: Event) => {
    if (ev.target !== list && !list.contains(ev.target as Node)) closeList();
  };
  const onResize = () => closeList();
  window.addEventListener('pointerdown', onOutside, true);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', onResize);
  open = {
    e,
    list,
    active: Math.max(0, select.selectedIndex),
    cleanup: () => {
      window.removeEventListener('pointerdown', onOutside, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    },
  };
  position(e, list);
  setActive(open.active);
}

export function closeList(): void {
  if (!open) return;
  const { e, list, cleanup } = open;
  open = null;
  cleanup();
  list.remove();
  e.button.setAttribute('aria-expanded', 'false');
  e.button.removeAttribute('aria-activedescendant');
  e.button.classList.remove('open');
}

function pick(i: number): void {
  if (!open) return;
  const { select, button } = open.e;
  closeList();
  button.focus({ preventScroll: true });
  chooseIndex(select, i);
}

/** Buchstaben: zum nächsten Eintrag springen, der mit den getippten Zeichen beginnt. */
function typeahead(select: HTMLSelectElement, key: string, from: number): number {
  const now = performance.now();
  typed = now - typedAt > 700 ? key : typed + key;
  typedAt = now;
  const texts = [...select.options].map((o) => o.text.toLowerCase());
  const n = texts.length;
  const start = typed.length > 1 ? from : from + 1;
  for (let k = 0; k < n; k++) {
    const i = (start + k) % n;
    if (texts[i]!.startsWith(typed.toLowerCase()) && !select.options[i]!.disabled) return i;
  }
  return -1;
}

function onKey(e: Enhanced, ev: KeyboardEvent): void {
  if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
  const isOpen = open?.e === e;
  // Geschlossen: Pfeiltasten gehören der Menü-Navigation, Enter klickt den Button (öffnet die Liste)
  if (!isOpen) return;
  const consume = () => {
    ev.preventDefault();
    ev.stopPropagation();
  };
  switch (ev.key) {
    case 'ArrowDown':
      consume();
      setActive(open!.active + 1);
      return;
    case 'ArrowUp':
      consume();
      setActive(open!.active - 1);
      return;
    case 'Home':
    case 'PageUp':
      consume();
      setActive(0);
      return;
    case 'End':
    case 'PageDown':
      consume();
      setActive(e.select.options.length - 1);
      return;
    case 'Enter':
    case ' ':
      consume();
      pick(open!.active);
      return;
    case 'Escape':
      consume();
      closeList();
      return;
    case 'Tab':
      closeList();
      return;
    case 'ArrowLeft':
    case 'ArrowRight':
      consume();
      return;
  }
  if (ev.key.length === 1) {
    consume();
    const i = typeahead(e.select, ev.key, open!.active);
    if (i >= 0) setActive(i);
  }
}

// ---------- Anbinden an native <select>-Elemente ----------

function sync(e: Enhanced): void {
  const { select, button, valueEl } = e;
  const o = select.options[select.selectedIndex];
  valueEl.textContent = o ? o.text : '';
  button.disabled = select.disabled;
  // Klassen des Selects übernehmen, damit vorhandene Styles (Breite, Höhe) weiter greifen
  const classes = [...select.classList].filter((c) => c !== 'rsel-native').join(' ');
  button.className = `${classes} rsel-btn${open?.e === e ? ' open' : ''}`;
  const label = select.getAttribute('aria-label');
  if (label) button.setAttribute('aria-label', label);
  if (open?.e === e) closeList();
}

function enhance(select: HTMLSelectElement): void {
  if (bySelect.has(select) || !select.classList.contains('select')) return;
  const hadFocus = document.activeElement === select;
  const valueEl = h('span', { class: 'rsel-value' });
  const button: HTMLButtonElement = h(
    'button',
    { type: 'button', role: 'combobox', 'aria-haspopup': 'listbox', 'aria-expanded': 'false' },
    valueEl,
    h('span', { class: 'rsel-arrow', 'aria-hidden': 'true' }, '▼'),
  );
  const e: Enhanced = { select, button, valueEl };
  bySelect.set(select, e);
  byButton.set(button, select);

  const wrapper = h('span', { class: 'rsel' });
  select.replaceWith(wrapper);
  select.classList.add('rsel-native');
  select.tabIndex = -1;
  select.setAttribute('aria-hidden', 'true');
  wrapper.append(button, select);

  button.addEventListener('click', () => (open?.e === e ? closeList() : openList(e)));
  button.addEventListener('keydown', (ev) => onKey(e, ev));
  button.addEventListener('blur', () => {
    // Fokus wandert weg (nicht in die eigene Liste): schließen
    setTimeout(() => open?.e === e && document.activeElement !== button && closeList(), 0);
  });

  // Programmatische Änderungen (`select.value = …`) auf den Button übertragen
  for (const prop of ['value', 'selectedIndex'] as const) {
    const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, prop)!;
    Object.defineProperty(select, prop, {
      configurable: true,
      get() {
        return desc.get!.call(this);
      },
      set(v) {
        desc.set!.call(this, v);
        sync(e);
      },
    });
  }
  // `select.focus()` landet beim Button
  select.focus = (opts?: FocusOptions) => button.focus(opts);
  select.addEventListener('change', () => sync(e));
  new MutationObserver(() => sync(e)).observe(select, { childList: true, subtree: true, attributes: true, characterData: true });

  sync(e);
  if (hadFocus) button.focus({ preventScroll: true });
}

function enhanceWithin(node: Node): void {
  if (node instanceof HTMLSelectElement) enhance(node);
  else if (node instanceof Element) node.querySelectorAll<HTMLSelectElement>('select.select').forEach(enhance);
}

/** Einmal beim Start: alle vorhandenen und künftig eingefügten Dropdowns umstellen. */
export function installRetroSelects(root: HTMLElement = document.body): void {
  enhanceWithin(root);
  new MutationObserver((records) => {
    for (const r of records) r.addedNodes.forEach(enhanceWithin);
    // Liste schließen, wenn ihr Dropdown aus der Seite verschwindet (z. B. Bildschirmwechsel)
    if (open && !open.e.button.isConnected) closeList();
  }).observe(root, { childList: true, subtree: true });
}
