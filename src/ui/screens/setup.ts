import { preloadPython } from '../../ai/pythonPool';
import {
  addUploadedAi,
  DEFAULT_AI_ID,
  displayNames,
  findAi,
  isSelectableAi,
  listAis,
  removeUploadedAi,
  selectableAis,
} from '../../ai/registry';
import { LIMITS, normalizeConfig, type PlayerInit } from '../../engine';
import { SNAKE_COLORS } from '../colors';
import { h } from '../dom';
import { enableKeyNav } from '../keyNav';
import type { Nav, Screen } from '../nav';
import { cleanPlayerName, loadLocalSetup, playerRows, saveLocalSetup } from '../playerForm';
import { formRow, gameSettingsRows } from '../settingsForm';
import { menuScreen } from './menu';
import { playScreen } from './play';

/** Gegner-Auswahl: eine KI pro Platz. */
export function aiSelect(value: string, onChange: (id: string) => void, disabled = false): HTMLSelectElement {
  const select: HTMLSelectElement = h(
    'select',
    { class: 'input select', disabled, onchange: () => onChange(select.value) },
    ...selectableAis().map((ai) => h('option', { value: ai.id, selected: ai.id === value }, ai.origin === 'upload' ? `${ai.name} *` : ai.name)),
  );
  return select;
}

/** „.py laden“ plus Liste eigener KIs (nur in diesem Browser gespeichert). */
export function uploadControls(onChange: () => void): HTMLElement[] {
  const uploadsEl = h('div', { class: 'uploads' });
  const fileInput: HTMLInputElement = h('input', { type: 'file', accept: '.py,text/x-python', class: 'hidden' });
  const uploadMsg = h('small', { class: 'hint' });
  const render = () => {
    uploadsEl.replaceChildren(
      ...listAis()
        .filter((a) => a.origin === 'upload')
        .map((a) =>
          h(
            'span',
            { class: 'upload-chip' },
            a.name,
            h(
              'button',
              {
                class: 'chip-remove',
                title: 'Entfernen',
                'aria-label': `${a.name} entfernen`,
                onclick: () => {
                  removeUploadedAi(a.id);
                  render();
                  onChange();
                },
              },
              '×',
            ),
          ),
        ),
    );
  };
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    try {
      const ai = addUploadedAi(file.name, await file.text());
      uploadMsg.textContent = `„${ai.name}“ hinzugefügt (nur in diesem Browser gespeichert).`;
      render();
      onChange();
    } catch (err) {
      uploadMsg.textContent = err instanceof Error ? err.message : String(err);
    }
  });
  render();
  const btn = h('button', { class: 'seg', onclick: () => fileInput.click() }, '.py laden');
  return [h('div', { class: 'segmented' }, btn), fileInput, uploadsEl, uploadMsg];
}

/** Spielparameter für ein lokales Spiel. */
export const setupScreen: Screen = (root: HTMLElement, nav: Nav) => {
  const setup = loadLocalSetup();
  const config = setup.config;
  const player = playerRows(setup, () => {});

  const botsLabel = h('span', { class: 'value' });
  const botsInput: HTMLInputElement = h('input', {
    type: 'range',
    min: 0,
    max: LIMITS.maxPlayers.max - 1,
    value: setup.bots,
    oninput: () => {
      setup.bots = Number(botsInput.value);
      botsLabel.textContent = String(setup.bots);
      renderOpponents();
    },
  });
  botsLabel.textContent = String(setup.bots);

  const opponentsEl = h('div', { class: 'opponents' });
  // Python im Hintergrund vorladen, sobald Python-KIs gewählt sind
  const preload = () =>
    preloadPython(setup.opponents.slice(0, setup.bots).filter((id) => findAi(id)?.kind === 'python').length);
  const renderOpponents = () => {
    while (setup.opponents.length < setup.bots) {
      setup.opponents.push(setup.opponents[setup.opponents.length - 1] ?? DEFAULT_AI_ID);
    }
    // Nicht (mehr) auswählbare KIs, z. B. der frühere Trainingsbot, werden durch Claudopus ersetzt
    setup.opponents = setup.opponents.map((id) => (isSelectableAi(id) ? id : DEFAULT_AI_ID));
    opponentsEl.replaceChildren(
      ...Array.from({ length: setup.bots }, (_, i) =>
        h(
          'label',
          { class: 'opponent' },
          h('span', { class: 'opponent-no' }, `${i + 1}`),
          aiSelect(setup.opponents[i]!, (id) => {
            setup.opponents[i] = id;
            preload();
          }),
        ),
      ),
    );
    preload();
  };
  renderOpponents();

  const startGame = () => {
    const finalConfig = normalizeConfig({ ...config, maxPlayers: setup.bots + 1 });
    setup.name = cleanPlayerName(setup.name);
    setup.config = finalConfig;
    saveLocalSetup(setup);

    const otherColors = SNAKE_COLORS.filter((c) => c !== setup.color);
    const chosen = setup.opponents.slice(0, setup.bots).map((id) => findAi(id) ?? findAi(DEFAULT_AI_ID)!);
    const names = displayNames(chosen);
    const players: PlayerInit[] = [
      { name: setup.name, color: setup.color, kind: 'human' },
      ...chosen.map((ai, i) => ({
        name: names[i]!,
        color: otherColors[i % otherColors.length]!,
        kind: 'ai' as const,
        aiId: ai.id,
      })),
    ];
    nav.go(playScreen({ config: finalConfig, players, humanId: 0, onExit: () => nav.go(setupScreen) }));
  };

  const startBtn = h('button', { class: 'btn btn-primary', onclick: startGame }, 'Start');
  root.append(
    h(
      'div',
      { class: 'screen setup-screen' },
      h(
        'div',
        { class: 'panel' },
        h('h2', { class: 'panel-title' }, 'Neues Spiel'),
        ...player.rows,
        formRow('Gegner', botsInput, botsLabel, opponentsEl),
        formRow('Eigene KI', ...uploadControls(renderOpponents)),
        ...gameSettingsRows(config, () => {}),
        h(
          'div',
          { class: 'panel-actions' },
          h('button', { class: 'btn', onclick: () => nav.go(menuScreen) }, 'Zurück'),
          startBtn,
        ),
      ),
    ),
  );
  // Fokus auf „Start“ (Enter startet), ohne ans Ende zu scrollen
  startBtn.focus({ preventScroll: true });

  const onKey = (e: KeyboardEvent) => {
    if (e.code === 'Escape') nav.go(menuScreen);
  };
  window.addEventListener('keydown', onKey);
  const stopNav = enableKeyNav(root);
  return () => {
    stopNav();
    window.removeEventListener('keydown', onKey);
    // Änderungen auch ohne Start merken
    setup.name = cleanPlayerName(setup.name);
    saveLocalSetup(setup);
  };
};
