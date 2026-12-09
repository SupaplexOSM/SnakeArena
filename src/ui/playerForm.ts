import { normalizeConfig, type GameConfig } from '../engine';
import { SNAKE_COLORS } from './colors';
import { h } from './dom';
import { formRow } from './settingsForm';
import { load, save } from './storage';

/**
 * Gespeicherte Einstellungen des Spielers: Name, Farbe, Gegner fürs Einzelspiel und die zuletzt
 * genutzten Spielparameter (auch als Vorlage für eröffnete Mehrspieler-Spiele).
 */
export interface LocalSetup {
  name: string;
  color: string;
  bots: number;
  /** KI-Kennung pro Gegner (siehe ai/registry). */
  opponents: string[];
  config: GameConfig;
}

const SETUP_KEY = 'snakearena.localSetup.v2';
const OLD_SETUP_KEY = 'snakearena.localSetup.v1';

export function loadLocalSetup(): LocalSetup {
  const defaults: LocalSetup = {
    name: 'PLAYER 1',
    color: SNAKE_COLORS[0]!,
    bots: 3,
    opponents: [],
    config: normalizeConfig({ maxPlayers: 4 }),
  };
  const current = load<LocalSetup | null>(SETUP_KEY, null as unknown as LocalSetup);
  if (current && (current as LocalSetup).config) {
    const c = current as LocalSetup;
    return { ...defaults, ...c, config: normalizeConfig(c.config) };
  }
  // Übernahme der Einstellungen aus älteren Versionen
  const old = load<Record<string, unknown> | null>(OLD_SETUP_KEY, null as unknown as Record<string, unknown>);
  if (old && typeof old === 'object' && 'width' in old) {
    const o = old as Record<string, never>;
    return {
      ...defaults,
      name: o.name ?? defaults.name,
      color: o.color ?? defaults.color,
      bots: o.bots ?? defaults.bots,
      opponents: o.opponents ?? [],
      config: normalizeConfig({
        width: o.width,
        height: o.height,
        tickMs: o.tickMs,
        spawnMode: o.spawnMode,
        wrap: o.wrap,
        shotsPerSecond: o.shotsPerSecond,
        extras: o.extras,
        suddenDeath: { enabled: o.suddenDeath ?? true, startSeconds: o.suddenDeathStart ?? 240 },
        nitro: { enabled: o.nitro ?? true, durationSeconds: o.nitroDuration ?? 2.5, rechargeSeconds: o.nitroRecharge ?? 12 },
      }),
    };
  }
  return defaults;
}

export function saveLocalSetup(setup: LocalSetup): void {
  save(SETUP_KEY, setup);
}

export function cleanPlayerName(name: string): string {
  return name.toUpperCase().replace(/\s+/g, ' ').trim().slice(0, 12) || 'PLAYER 1';
}

/** Formularzeilen für Name und Farbe. `taken` = Farben, die schon vergeben sind. */
export function playerRows(
  prefs: { name: string; color: string },
  onChange: () => void,
  taken: () => string[] = () => [],
): { rows: HTMLElement[]; refresh: () => void; nameInput: HTMLInputElement } {
  const nameInput: HTMLInputElement = h('input', {
    class: 'input',
    type: 'text',
    maxLength: 12,
    value: prefs.name,
    oninput: () => {
      prefs.name = nameInput.value.toUpperCase();
      onChange();
    },
  });
  const swatches = h('div', { class: 'swatches' });
  const refresh = () => {
    const used = new Set(taken());
    swatches.replaceChildren(
      ...SNAKE_COLORS.map((c) =>
        h('button', {
          class: `swatch${c === prefs.color ? ' selected' : ''}${used.has(c) && c !== prefs.color ? ' taken' : ''}`,
          style: { background: c, color: c },
          title: used.has(c) && c !== prefs.color ? `${c} (vergeben)` : c,
          disabled: used.has(c) && c !== prefs.color,
          'aria-label': `Farbe ${c}`,
          onclick: () => {
            prefs.color = c;
            refresh();
            onChange();
          },
        }),
      ),
    );
  };
  refresh();
  return { rows: [formRow('Name', nameInput), formRow('Farbe', swatches)], refresh, nameInput };
}
