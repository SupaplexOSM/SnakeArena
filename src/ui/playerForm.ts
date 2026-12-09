import { normalizeConfig, type GameConfig } from '../engine';
import { SNAKE_COLORS } from './colors';
import { h } from './dom';
import { radioGroup } from './keyNav';
import { formRow } from './settingsForm';
import { load, save } from './storage';
import {
  createProfile,
  deleteProfile,
  getActiveProfile,
  listProfiles,
  migrateProfiles,
  setActiveProfile,
  setProfileColor,
} from '../stats/profiles';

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
  return name.toUpperCase().replace(/\s+/g, ' ').trim().slice(0, 12) || GUEST_NAME;
}

export const GUEST_NAME = 'GAST';

/**
 * Formularzeilen für Spielerprofil und Farbe. `prefs.name` folgt dem gewählten Profil
 * („GAST“ ohne Profil). `taken` = Farben, die schon vergeben sind.
 */
export function playerRows(
  prefs: { name: string; color: string },
  onChange: () => void,
  taken: () => string[] = () => [],
): { rows: HTMLElement[]; refresh: () => void; focusEl: HTMLElement } {
  migrateProfiles(prefs.name, prefs.color);
  const active = getActiveProfile();
  prefs.name = active?.name ?? GUEST_NAME;
  if (active) prefs.color = active.color;

  const msg = h('small', { class: 'hint' });
  const select: HTMLSelectElement = h('select', {
    class: 'input select profile-select',
    'aria-label': 'Spielerprofil',
    onchange: () => {
      const name = select.value || null;
      setActiveProfile(name);
      applyActive();
    },
  });
  const deleteBtn = h('button', {
    class: 'seg',
    title: 'Profil löschen (Statistik bleibt erhalten)',
    onclick: () => {
      const p = getActiveProfile();
      if (!p || !confirm(`Profil „${p.name}“ löschen? Die Statistik bleibt erhalten.`)) return;
      deleteProfile(p.name);
      applyActive();
    },
  }, 'Löschen');
  const newInput: HTMLInputElement = h('input', {
    class: 'input',
    type: 'text',
    maxLength: 12,
    placeholder: 'NAME',
    oninput: () => {
      newInput.value = newInput.value.toUpperCase();
    },
    onkeydown: (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        create();
      }
    },
  });
  const newForm = h(
    'div',
    { class: 'profile-new hidden' },
    newInput,
    h('div', { class: 'segmented' },
      h('button', { class: 'seg', onclick: () => create() }, 'Anlegen'),
      h('button', { class: 'seg', onclick: () => toggleNew(false) }, 'Abbrechen'),
    ),
  );
  const newBtn = h('button', { class: 'seg', onclick: () => toggleNew(true) }, 'Neu');

  function toggleNew(open: boolean) {
    newForm.classList.toggle('hidden', !open);
    msg.textContent = '';
    if (open) {
      newInput.value = '';
      newInput.focus();
    } else newBtn.focus();
  }

  function create() {
    try {
      createProfile(newInput.value, prefs.color);
      newForm.classList.add('hidden');
      applyActive();
      select.focus();
    } catch (err) {
      msg.textContent = err instanceof Error ? err.message : String(err);
    }
  }

  function renderSelect() {
    const current = getActiveProfile();
    select.replaceChildren(
      ...listProfiles().map((p) => h('option', { value: p.name, selected: p.name === current?.name }, p.name)),
      h('option', { value: '', selected: !current }, 'Gast (ohne Statistik)'),
    );
    deleteBtn.disabled = !current;
    msg.textContent = current ? '' : 'Als Gast wird keine Spielerstatistik geführt.';
  }

  function applyActive() {
    const p = getActiveProfile();
    prefs.name = p?.name ?? GUEST_NAME;
    if (p && !taken().includes(p.color)) prefs.color = p.color;
    renderSelect();
    refresh();
    onChange();
  }

  // Buttons bleiben bestehen (nur Klassen ändern sich), damit der Tastaturfokus nicht verloren geht
  const buttons = SNAKE_COLORS.map((c) =>
    h('button', {
      class: 'swatch',
      style: { background: c, color: c },
      'aria-label': `Farbe ${c}`,
      onclick: () => {
        prefs.color = c;
        const p = getActiveProfile();
        if (p) setProfileColor(p.name, c);
        refresh();
        onChange();
      },
    }),
  );
  const swatches = radioGroup(h('div', { class: 'swatches' }, ...buttons));
  const refresh = () => {
    const used = new Set(taken());
    SNAKE_COLORS.forEach((c, i) => {
      const b = buttons[i]!;
      const isTaken = used.has(c) && c !== prefs.color;
      b.classList.toggle('selected', c === prefs.color);
      b.classList.toggle('taken', isTaken);
      b.disabled = isTaken;
      b.title = isTaken ? `${c} (vergeben)` : c;
    });
  };
  renderSelect();
  refresh();
  return {
    rows: [
      formRow('Profil', h('div', { class: 'profile-row' }, select, h('div', { class: 'segmented' }, newBtn, deleteBtn)), newForm, msg),
      formRow('Farbe', swatches),
    ],
    refresh,
    focusEl: select,
  };
}
