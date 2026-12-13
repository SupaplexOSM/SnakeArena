import { FIELD_PRESETS, LIMITS, normalizeConfig, type GameConfig } from '../engine';
import { h } from './dom';
import { radioGroup } from './keyNav';

export interface SettingsFormOptions {
  /** Nur anzeigen (Mehrspieler-Clients). */
  readOnly?: boolean;
  /** Zusätzliche Mehrspieler-Option: Laufzeitbeitritt. */
  multiplayer?: boolean;
}

/** Segment-Auswahl (mehrere Buttons, einer aktiv). */
export function segmented<T extends string>(
  options: readonly (readonly [T, string])[],
  get: () => T,
  set: (v: T) => void,
  disabled = false,
): HTMLElement {
  const buttons = options.map(([value, label]) =>
    h(
      'button',
      {
        class: 'seg',
        disabled,
        onclick: () => {
          set(value);
          render();
        },
      },
      label,
    ),
  );
  const render = () => options.forEach(([value], i) => buttons[i]!.classList.toggle('selected', get() === value));
  render();
  return radioGroup(h('div', { class: 'segmented' }, ...buttons));
}

export function formRow(label: string, ...control: (Node | string | null)[]): HTMLElement {
  return h('div', { class: 'form-row' }, h('label', { class: 'form-label' }, label), h('div', { class: 'form-control' }, ...control));
}

/**
 * Zeilen für die Spielparameter (Spielfeld, Tempo, Start, Ränder, Schüsse, Extras, Sudden Death,
 * Nitro und im Mehrspieler-Modus der Laufzeitbeitritt).
 * `config` wird direkt verändert; `onChange` meldet jede Änderung.
 */
export function gameSettingsRows(
  config: GameConfig,
  onChange: (patch: Partial<GameConfig>) => void,
  opts: SettingsFormOptions = {},
): HTMLElement[] {
  const ro = opts.readOnly === true;
  const change = (patch: Partial<GameConfig>) => {
    Object.assign(config, patch);
    onChange(patch);
  };
  const range = (attrs: Record<string, unknown>, onInput: (v: number) => void) => {
    const el: HTMLInputElement = h('input', {
      type: 'range',
      disabled: ro,
      ...attrs,
      oninput: () => onInput(Number(el.value)),
    });
    return el;
  };
  const rows: HTMLElement[] = [];

  if (opts.multiplayer) {
    // Die Spielerzahl stellt der Host links über die Plätze ein (siehe Lobby)
    rows.push(
      formRow(
        'Beitritt',
        segmented(
          [
            ['no', 'Nur Lobby'],
            ['yes', 'Auch laufend'],
          ] as const,
          () => (config.lateJoin ? 'yes' : 'no'),
          (v) => change({ lateJoin: v === 'yes' }),
          ro,
        ),
        h('small', { class: 'hint' }, 'Auch laufend: Neue können mitten im Spiel einsteigen (mit kurzem Schutzschild)'),
      ),
    );
  }

  // Spielfeld: Zahlenfeld mit Pfeilchen; Eingaben schon beim Tippen begrenzen (ganze Zahlen,
  // nie über dem Maximum). Das Minimum greift beim Verlassen des Feldes, damit man z. B.
  // „1“ → „128“ tippen kann.
  const sizeInput = (key: 'width' | 'height') => {
    const lim = LIMITS[key];
    const el: HTMLInputElement = h('input', {
      class: 'input input-num',
      type: 'number',
      min: lim.min,
      max: lim.max,
      step: 1,
      disabled: ro,
      value: config[key],
      title: `${lim.min} bis ${lim.max}`,
      'aria-label': `${key === 'width' ? 'Breite' : 'Höhe'} (${lim.min}–${lim.max})`,
      oninput: () => {
        if (el.value === '') return;
        const n = Math.trunc(Number(el.value));
        const clipped = String(Math.min(lim.max, n));
        if (clipped !== el.value) el.value = clipped;
      },
      onchange: () => {
        // Feld wurde inzwischen ersetzt (z. B. durch „Standardwerte“): nichts mehr übernehmen
        if (!el.isConnected) return;
        const v = Math.round(Math.min(lim.max, Math.max(lim.min, Number(el.value) || config[key])));
        el.value = String(v);
        change({ [key]: v } as Partial<GameConfig>);
        markPreset();
      },
    });
    // Mausrad über dem Feld: ±1 (mit Umschalttaste ±10). Browser handhaben das sonst
    // unterschiedlich (Firefox gar nicht, Chrome nur mit Fokus) – daher selbst umgesetzt.
    el.addEventListener(
      'wheel',
      (e) => {
        // Mit Umschalttaste melden manche Browser waagerechtes Scrollen (deltaX)
        const delta = e.deltaY || e.deltaX;
        if (el.disabled || delta === 0) return;
        e.preventDefault(); // Panel nicht scrollen
        const stepSize = e.shiftKey ? 10 : 1;
        const cur = Number(el.value) || config[key];
        const v = Math.min(lim.max, Math.max(lim.min, cur + (delta < 0 ? stepSize : -stepSize)));
        if (v === config[key] && String(v) === el.value) return;
        el.value = String(v);
        el.dispatchEvent(new Event('change', { bubbles: true }));
      },
      { passive: false },
    );
    return el;
  };
  const widthInput = sizeInput('width');
  const heightInput = sizeInput('height');
  const presets = radioGroup(h(
    'div',
    { class: 'segmented' },
    ...FIELD_PRESETS.map((p) =>
      h(
        'button',
        {
          class: `seg${p.width === config.width && p.height === config.height ? ' selected' : ''}`,
          disabled: ro,
          title: `${p.width} × ${p.height}`,
          onclick: () => {
            widthInput.value = String(p.width);
            heightInput.value = String(p.height);
            change({ width: p.width, height: p.height });
            markPreset();
          },
        },
        p.label,
      ),
    ),
  ));
  const markPreset = () =>
    FIELD_PRESETS.forEach((p, i) =>
      presets.children[i]!.classList.toggle('selected', p.width === config.width && p.height === config.height),
    );
  rows.push(formRow('Spielfeld', presets, widthInput, h('span', { class: 'times' }, '×'), heightInput));

  // Tempo (rechts = schneller)
  const speedLabel = h('span', { class: 'value' });
  const updateSpeed = () => (speedLabel.textContent = `${config.tickMs} ms · ${(1000 / config.tickMs).toFixed(1)} Felder/s`);
  const speed = range(
    { min: LIMITS.tickMs.min, max: LIMITS.tickMs.max, step: 5, value: LIMITS.tickMs.max + LIMITS.tickMs.min - config.tickMs },
    (v) => {
      change({ tickMs: LIMITS.tickMs.max + LIMITS.tickMs.min - v });
      updateSpeed();
    },
  );
  updateSpeed();
  rows.push(formRow('Tempo', speed, speedLabel));

  rows.push(
    formRow(
      'Start',
      segmented(
        [
          ['pattern', 'Gleichmäßig'],
          ['random', 'Zufällig'],
        ] as const,
        () => config.spawnMode,
        (v) => change({ spawnMode: v }),
        ro,
      ),
    ),
  );
  rows.push(
    formRow(
      'Ränder',
      segmented(
        [
          ['wall', 'Wand'],
          ['wrap', 'Durchlässig'],
        ] as const,
        () => (config.wrap ? 'wrap' : 'wall'),
        (v) => change({ wrap: v === 'wrap' }),
        ro,
      ),
    ),
  );

  const shotsLabel = h('span', { class: 'value' });
  const updateShots = () => (shotsLabel.textContent = `${config.shotsPerSecond.toFixed(1)}/s`);
  const shots = range(
    { min: LIMITS.shotsPerSecond.min, max: LIMITS.shotsPerSecond.max, step: 0.1, value: config.shotsPerSecond },
    (v) => {
      change({ shotsPerSecond: v });
      updateShots();
    },
  );
  updateShots();
  rows.push(formRow('Schüsse', shots, shotsLabel));

  rows.push(
    formRow(
      'Extras',
      segmented(
        [
          ['off', 'Aus'],
          ['rare', 'Selten'],
          ['normal', 'Normal'],
          ['frequent', 'Häufig'],
        ] as const,
        () => config.extras,
        (v) => change({ extras: v }),
        ro,
      ),
    ),
  );

  // Sudden Death
  const sdLabel = h('span', { class: 'value' });
  const sdInput = range(
    { min: LIMITS.suddenDeathStart.min, max: LIMITS.suddenDeathStart.max, step: 10, value: config.suddenDeath.startSeconds },
    (v) => {
      change({ suddenDeath: { ...config.suddenDeath, startSeconds: v } });
      updateSd();
    },
  );
  const updateSd = () => {
    sdInput.disabled = ro || !config.suddenDeath.enabled;
    const s = config.suddenDeath.startSeconds;
    sdLabel.textContent = !config.suddenDeath.enabled ? '—' : s === 0 ? 'ab Start' : `ab ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} min`;
  };
  const sdButtons = segmented(
    [
      ['on', 'An'],
      ['off', 'Aus'],
    ] as const,
    () => (config.suddenDeath.enabled ? 'on' : 'off'),
    (v) => {
      change({ suddenDeath: { ...config.suddenDeath, enabled: v === 'on' } });
      updateSd();
    },
    ro,
  );
  updateSd();
  rows.push(formRow('Sudden Death', sdButtons, sdInput, sdLabel));

  // Nitro
  const durLabel = h('span', { class: 'value' });
  const rechLabel = h('span', { class: 'value' });
  const durInput = range(
    { min: LIMITS.nitroDuration.min, max: LIMITS.nitroDuration.max, step: 0.5, value: config.nitro.durationSeconds, 'aria-label': 'Nitro-Dauer' },
    (v) => {
      change({ nitro: { ...config.nitro, durationSeconds: v } });
      updateNitro();
    },
  );
  const rechInput = range(
    { min: LIMITS.nitroRecharge.min, max: LIMITS.nitroRecharge.max, step: 1, value: config.nitro.rechargeSeconds, 'aria-label': 'Nitro-Ladezeit' },
    (v) => {
      change({ nitro: { ...config.nitro, rechargeSeconds: v } });
      updateNitro();
    },
  );
  const updateNitro = () => {
    durInput.disabled = rechInput.disabled = ro || !config.nitro.enabled;
    durLabel.textContent = config.nitro.enabled ? `${config.nitro.durationSeconds.toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s Dauer` : '—';
    rechLabel.textContent = config.nitro.enabled ? `${config.nitro.rechargeSeconds} s Ladezeit` : '';
  };
  const nitroButtons = segmented(
    [
      ['on', 'An'],
      ['off', 'Aus'],
    ] as const,
    () => (config.nitro.enabled ? 'on' : 'off'),
    (v) => {
      change({ nitro: { ...config.nitro, enabled: v === 'on' } });
      updateNitro();
    },
    ro,
  );
  updateNitro();
  // Beide Regler untereinander rechts neben dem An/Aus-Schalter
  rows.push(
    formRow(
      'Nitro',
      nitroButtons,
      h(
        'div',
        { class: 'slider-stack' },
        h('div', { class: 'slider-line' }, durInput, durLabel),
        h('div', { class: 'slider-line' }, rechInput, rechLabel),
      ),
    ),
  );

  return rows;
}

/**
 * Sind die Spielregeln auf Standardwerten? Die Spielerzahl zählt nicht dazu; der Laufzeitbeitritt
 * nur im Mehrspieler-Modus (`withLateJoin`).
 */
export function isDefaultRules(config: GameConfig, withLateJoin = false): boolean {
  const key = (c: GameConfig) =>
    JSON.stringify(normalizeConfig({ ...c, maxPlayers: 4, lateJoin: withLateJoin ? c.lateJoin : false }));
  return key(config) === key(normalizeConfig());
}

/**
 * Einklappbarer Bereich „Spieloptionen“ (standardmäßig zu) mit Hinweis „Standard“/„angepasst“
 * im Titel und – wenn `onReset` angegeben ist – einem Button „Standardwerte“ am Ende.
 */
export function optionsSection(onReset?: () => void) {
  const body = h('div', { class: 'more-settings-body' });
  const stateEl = h('span', { class: 'more-settings-state' });
  const resetBtn: HTMLButtonElement | null = onReset
    ? h(
        'button',
        {
          class: 'seg-btn',
          onclick: () => {
            onReset();
            resetBtn?.focus();
          },
        },
        'Standardwerte',
      )
    : null;
  const el = h(
    'details',
    { class: 'more-settings' },
    h('summary', {}, h('span', { class: 'more-settings-title' }, 'Spieloptionen'), stateEl),
    body,
  );
  return {
    el,
    body,
    /** Inhalt neu setzen (Einstellungszeilen; der Reset-Button kommt automatisch ans Ende). */
    setRows(rows: HTMLElement[]): void {
      body.replaceChildren(...rows, ...(resetBtn ? [h('div', { class: 'more-settings-actions' }, resetBtn)] : []));
    },
    setCustom(custom: boolean): void {
      stateEl.textContent = custom ? 'angepasst' : 'Standard';
      stateEl.classList.toggle('custom', custom);
      if (resetBtn) resetBtn.disabled = !custom;
    },
  };
}
