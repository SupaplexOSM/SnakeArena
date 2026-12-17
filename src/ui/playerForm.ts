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
  /** Menschliche Spieler am Rechner: 0 (nur KIs), 1 oder 2 (Splitscreen). */
  humans: 0 | 1 | 2;
  /** Zweiter Spieler im Splitscreen: Profilname (`null` = Gast) und Farbe. */
  second: { profile: string | null; color: string };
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
    humans: 1,
    second: { profile: null, color: SNAKE_COLORS[8]! },
  };
  const current = load<LocalSetup | null>(SETUP_KEY, null as unknown as LocalSetup);
  if (current && (current as LocalSetup).config) {
    const c = current as LocalSetup;
    return {
      ...defaults,
      ...c,
      humans: c.humans === 0 || c.humans === 2 ? c.humans : 1,
      second: { ...defaults.second, ...c.second },
      config: normalizeConfig(c.config),
    };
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
        items: o.extras, // hieß früher „Extras“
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
/** Name des zweiten Spielers im Splitscreen, wenn er ohne Profil spielt. */
export const GUEST2_NAME = 'GAST 2';

/**
 * Formularzeilen für Spielerprofil und Farbe. `prefs.name` folgt dem gewählten Profil
 * („GAST“ ohne Profil). `taken` = Farben, die schon vergeben sind.
 */
/** Pixel-Symbole (12×12) für Icon-Buttons, in Textfarbe gezeichnet. */
const ICONS = {
  plus: '<rect x="5" y="1" width="2" height="10"/><rect x="1" y="5" width="10" height="2"/>',
  minus: '<rect x="1" y="5" width="10" height="2"/>',
  trash:
    '<rect x="4" y="0" width="4" height="1"/><rect x="1" y="2" width="10" height="1"/>' +
    '<rect x="2" y="4" width="1" height="7"/><rect x="9" y="4" width="1" height="7"/><rect x="2" y="10" width="8" height="1"/>' +
    '<rect x="4" y="5" width="1" height="4"/><rect x="7" y="5" width="1" height="4"/>',
} as const;

export function iconButton(icon: keyof typeof ICONS, title: string, onclick: () => void): HTMLButtonElement {
  const btn: HTMLButtonElement = h('button', { class: 'icon-btn', title, 'aria-label': title, onclick });
  btn.innerHTML = `<svg viewBox="0 0 12 12" width="12" height="12" fill="currentColor" shape-rendering="crispEdges" aria-hidden="true">${ICONS[icon]}</svg>`;
  return btn;
}

/**
 * Neues Profil direkt im Dropdown-Feld anlegen: „+“ ersetzt die Auswahl durch ein Eingabefeld
 * an derselben Stelle. Enter legt an, ESC (oder Verlassen des Feldes) bricht ab.
 * `create` legt das Profil an und wirft bei ungültigem Namen.
 */
function profileCreator(create: (name: string) => void, msg: HTMLElement, afterCreate: () => void) {
  const row = () => input.closest('.profile-row');
  const input: HTMLInputElement = h('input', {
    class: 'input select profile-name-input',
    type: 'text',
    maxLength: 12,
    placeholder: 'NAME',
    'aria-label': 'Name des neuen Profils (Enter: anlegen, ESC: abbrechen)',
    oninput: () => {
      input.value = input.value.toUpperCase();
    },
    onkeydown: (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === 'Escape') {
        // Nicht an Menü-Navigation oder Bildschirm weitergeben (ESC führt dort zurück ins Menü)
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Enter') submit();
        else toggle(false);
      }
    },
    onblur: () => {
      if (row()?.classList.contains('creating')) toggle(false, false);
    },
  });
  const button = iconButton('plus', 'Neues Profil anlegen', () => toggle(true));
  function toggle(open: boolean, refocus = true) {
    row()?.classList.toggle('creating', open);
    msg.textContent = open ? 'Enter: anlegen · ESC: abbrechen' : '';
    if (open) {
      input.value = '';
      input.focus();
    } else {
      afterCancel();
      if (refocus) row()?.querySelector<HTMLElement>('.rsel-btn')?.focus();
    }
  }
  let afterCancel = () => {};
  function submit() {
    try {
      create(input.value);
      row()?.classList.remove('creating');
      msg.textContent = '';
      afterCreate();
    } catch (err) {
      msg.textContent = err instanceof Error ? err.message : String(err);
    }
  }
  return { input, button, onCancel: (fn: () => void) => (afterCancel = fn) };
}

export function playerRows(
  prefs: { name: string; color: string },
  onChange: () => void,
  taken: () => string[] = () => [],
  label = 'Spieler',
): { rows: HTMLElement[]; block: HTMLElement; refresh: () => void; focusEl: HTMLElement } {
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
  const deleteBtn = iconButton('trash', 'Profil löschen (Statistik bleibt erhalten)', () => {
    const p = getActiveProfile();
    if (!p || !confirm(`Profil „${p.name}“ löschen? Die Statistik bleibt erhalten.`)) return;
    deleteProfile(p.name);
    applyActive();
  });
  const creator = profileCreator(
    (name) => createProfile(name, prefs.color),
    msg,
    () => {
      applyActive();
      select.focus();
    },
  );
  creator.onCancel(() => renderSelect());

  function renderSelect() {
    const current = getActiveProfile();
    select.replaceChildren(
      ...listProfiles().map((p) => h('option', { value: p.name, selected: p.name === current?.name }, p.name)),
      h('option', { value: '', selected: !current }, GUEST_NAME),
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
  // Profil und Farbe in einer Zeile: Auswahl oben, Farbfelder direkt darunter
  const block = h('div', { class: 'player-block' }, h('div', { class: 'profile-row' }, select, creator.input, creator.button, deleteBtn), swatches, msg);
  return {
    rows: [formRow(label, block)],
    block,
    // Auch die Profilliste neu aufbauen (Spieler 2 kann Profile anlegen oder löschen)
    refresh: () => {
      renderSelect();
      refresh();
    },
    focusEl: select,
  };
}

/**
 * Formularzeilen für den zweiten Spieler im Splitscreen: Profilauswahl (ohne das Profil von
 * Spieler 1, das aktive Profil bleibt unverändert) und Farbe. `taken` = Farbe von Spieler 1.
 */
export function secondPlayerRows(
  second: { profile: string | null; color: string },
  firstName: () => string,
  taken: () => string[],
  onChange: () => void,
): { block: HTMLElement; refresh: () => void } {
  const select: HTMLSelectElement = h('select', {
    class: 'input select profile-select',
    'aria-label': 'Spielerprofil Spieler 2',
    onchange: () => {
      second.profile = select.value || null;
      const p = listProfiles().find((x) => x.name === second.profile);
      if (p && !taken().includes(p.color)) second.color = p.color;
      refresh();
      onChange();
    },
  });
  const msg = h('small', { class: 'hint' });
  // Wie bei Spieler 1, nur ohne das aktive Profil (= Spieler 1) umzustellen
  const creator = profileCreator(
    (name) => {
      const first = getActiveProfile()?.name ?? null;
      second.profile = createProfile(name, second.color).name;
      setActiveProfile(first);
    },
    msg,
    () => {
      refresh();
      onChange();
      select.focus();
    },
  );
  creator.onCancel(() => refresh());
  const deleteBtn = iconButton('trash', 'Profil löschen (Statistik bleibt erhalten)', () => {
    const name = second.profile;
    if (!name || !confirm(`Profil „${name}“ löschen? Die Statistik bleibt erhalten.`)) return;
    deleteProfile(name);
    second.profile = null;
    refresh();
    onChange();
  });
  const buttons = SNAKE_COLORS.map((c) =>
    h('button', {
      class: 'swatch',
      style: { background: c, color: c },
      'aria-label': `Farbe ${c} für Spieler 2`,
      onclick: () => {
        second.color = c;
        if (second.profile) setProfileColor(second.profile, c);
        refresh();
        onChange();
      },
    }),
  );
  const swatches = radioGroup(h('div', { class: 'swatches' }, ...buttons));

  const refresh = () => {
    // Das Profil von Spieler 1 steht nicht zur Wahl; gelöschte Profile fallen auf „Gast“ zurück
    const profiles = listProfiles().filter((p) => p.name !== firstName());
    if (second.profile && !profiles.some((p) => p.name === second.profile)) second.profile = null;
    select.replaceChildren(
      ...profiles.map((p) => h('option', { value: p.name, selected: p.name === second.profile }, p.name)),
      h('option', { value: '', selected: !second.profile }, GUEST_NAME),
    );
    const used = new Set(taken());
    if (used.has(second.color)) second.color = SNAKE_COLORS.find((c) => !used.has(c)) ?? second.color;
    SNAKE_COLORS.forEach((c, i) => {
      const b = buttons[i]!;
      const isTaken = used.has(c);
      b.classList.toggle('selected', c === second.color);
      b.classList.toggle('taken', isTaken);
      b.disabled = isTaken;
      b.title = isTaken ? `${c} (vergeben)` : c;
    });
    deleteBtn.disabled = !second.profile;
    msg.textContent = second.profile ? '' : 'Als Gast wird keine Spielerstatistik geführt.';
  };
  refresh();
  return {
    block: h(
      'div',
      { class: 'player-block' },
      h('div', { class: 'profile-row' }, select, creator.input, creator.button, deleteBtn),
      swatches,
      msg,
    ),
    refresh,
  };
}
