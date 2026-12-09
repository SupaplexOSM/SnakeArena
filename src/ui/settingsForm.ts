import { FIELD_PRESETS, LIMITS, type GameConfig } from '../engine';
import { h } from './dom';
import { radioGroup } from './keyNav';

export interface SettingsFormOptions {
  /** Nur anzeigen (Mehrspieler-Clients). */
  readOnly?: boolean;
  /** Zusätzliche Mehrspieler-Optionen: max. Spieler, Laufzeitbeitritt. */
  multiplayer?: boolean;
  /** Untergrenze für „max. Spieler“ (bereits besetzte Plätze). */
  minPlayers?: number;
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
 * Nitro und im Mehrspieler-Modus max. Spieler und Laufzeitbeitritt).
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
    const label = h('span', { class: 'value' });
    const update = () => (label.textContent = String(config.maxPlayers));
    const input = range(
      { min: Math.max(LIMITS.maxPlayers.min, opts.minPlayers ?? 1), max: LIMITS.maxPlayers.max, value: config.maxPlayers },
      (v) => {
        change({ maxPlayers: v });
        update();
      },
    );
    update();
    rows.push(formRow('Max. Spieler', input, label));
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

  // Spielfeld
  const widthInput: HTMLInputElement = h('input', {
    class: 'input input-num',
    type: 'number',
    disabled: ro,
    min: LIMITS.width.min,
    max: LIMITS.width.max,
    value: config.width,
    onchange: () => {
      change({ width: Math.round(Math.min(LIMITS.width.max, Math.max(LIMITS.width.min, Number(widthInput.value)))) });
      markPreset();
    },
  });
  const heightInput: HTMLInputElement = h('input', {
    class: 'input input-num',
    type: 'number',
    disabled: ro,
    min: LIMITS.height.min,
    max: LIMITS.height.max,
    value: config.height,
    onchange: () => {
      change({ height: Math.round(Math.min(LIMITS.height.max, Math.max(LIMITS.height.min, Number(heightInput.value)))) });
      markPreset();
    },
  });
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
          ['pattern', 'Muster'],
          ['random', 'Zufall'],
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
    { min: LIMITS.suddenDeathStart.min, max: LIMITS.suddenDeathStart.max, step: 30, value: config.suddenDeath.startSeconds },
    (v) => {
      change({ suddenDeath: { ...config.suddenDeath, startSeconds: v } });
      updateSd();
    },
  );
  const updateSd = () => {
    sdInput.disabled = ro || !config.suddenDeath.enabled;
    const s = config.suddenDeath.startSeconds;
    sdLabel.textContent = config.suddenDeath.enabled ? `ab ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} min` : '—';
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
    durLabel.textContent = config.nitro.enabled ? `${config.nitro.durationSeconds.toLocaleString('de-DE')} s Dauer` : '—';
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
  rows.push(formRow('Nitro', nitroButtons, durInput, durLabel, rechInput, rechLabel));

  return rows;
}
