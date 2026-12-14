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
import {
  cleanPlayerName,
  GUEST2_NAME,
  GUEST_NAME,
  loadLocalSetup,
  playerRows,
  saveLocalSetup,
  secondPlayerRows,
} from '../playerForm';
import { formRow, gameSettingsRows, isDefaultRules, optionsSection, segmented } from '../settingsForm';
import { menuScreen } from './menu';
import { playScreen } from './play';

/** Wert des Dropdown-Eintrags „Eigene KI laden …“. */
const UPLOAD_OPTION = '__upload__';

/**
 * Gegner-Auswahl: eine KI pro Platz. Mit `onUpload` gibt es zusätzlich den Eintrag
 * „Eigene KI laden …“; die Auswahl bleibt dann unverändert, bis die Datei geladen ist.
 */
export function aiSelect(
  value: string,
  onChange: (id: string) => void,
  disabled = false,
  onUpload?: () => void,
): HTMLSelectElement {
  const select: HTMLSelectElement = h(
    'select',
    {
      class: 'input select',
      disabled,
      onchange: () => {
        if (select.value === UPLOAD_OPTION) {
          select.value = value;
          onUpload?.();
          return;
        }
        value = select.value;
        onChange(value);
      },
    },
    ...selectableAis().map((ai) => h('option', { value: ai.id, selected: ai.id === value }, ai.origin === 'upload' ? `${ai.name} *` : ai.name)),
    onUpload ? h('option', { value: UPLOAD_OPTION, class: 'option-action' }, '+ Eigene KI laden (.py) …') : null,
  );
  return select;
}

/**
 * Laden eigener KIs (.py) über einen versteckten Dateidialog plus Liste der geladenen KIs zum
 * Entfernen (nur in diesem Browser gespeichert). `onAdded` erhält die neue KI-Kennung.
 */
export function aiUploader(onAdded: (id: string) => void, onRemoved: () => void) {
  const listEl = h('div', { class: 'uploads' });
  const fileInput: HTMLInputElement = h('input', { type: 'file', accept: '.py,text/x-python', class: 'hidden' });
  const msg = h('small', { class: 'hint' });
  const render = () => {
    const uploads = listAis().filter((a) => a.origin === 'upload');
    listEl.classList.toggle('hidden', uploads.length === 0);
    listEl.replaceChildren(
      h('small', { class: 'uploads-label' }, 'Eigene KIs:'),
      ...uploads.map((a) =>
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
                msg.textContent = '';
                render();
                onRemoved();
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
      msg.textContent = `„${ai.name}“ hinzugefügt (nur in diesem Browser gespeichert).`;
      render();
      onAdded(ai.id);
    } catch (err) {
      msg.textContent = err instanceof Error ? err.message : String(err);
    }
  });
  render();
  return { elements: [listEl, msg, fileInput], open: () => fileInput.click() };
}

/** Spielparameter für ein lokales Spiel. */
export const setupScreen: Screen = (root: HTMLElement, nav: Nav) => {
  const setup = loadLocalSetup();
  const config = setup.config;
  const split = () => setup.humans === 2;
  // Spieler 1 und 2 dürfen nicht dieselbe Farbe bzw. dasselbe Profil haben
  const player = playerRows(setup, () => second.refresh(), () => (split() ? [setup.second.color] : []));
  const second = secondPlayerRows(setup.second, () => setup.name, () => [setup.color], () => player.refresh());
  // Splitscreen: beide Spieler nebeneinander, darunter die Tastenbelegung
  const secondEl = h('div', { class: 'player-col' }, second.block);
  const keyLine = (who: string, text: string) => h('span', { class: 'keys-line' }, h('strong', {}, who), h('span', {}, text));
  const keysHint = h(
    'div',
    { class: 'keys-hint' },
    keyLine('Spieler 1:', 'lenken mit WASD, schießen mit linker Umschalttaste (oder Tab, <).'),
    keyLine('Spieler 2:', 'lenken mit Pfeiltasten, schießen mit Ziffernblock 0 (oder Ziffernblock-Enter, rechter Umschalttaste).'),
  );
  const playersRow = formRow(
    '',
    h('div', { class: 'players' }, h('div', { class: 'player-col' }, player.block), secondEl),
    keysHint,
  );
  const humansToggle = segmented(
    [['0', '0'], ['1', '1'], ['2', '2 (Splitscreen)']] as const,
    () => String(setup.humans) as '0' | '1' | '2',
    (v) => {
      setup.humans = v === '0' ? 0 : v === '2' ? 2 : 1;
      applyHumans();
    },
  );
  // Genau so breit wie das Spieler-Dropdown darunter
  humansToggle.classList.add('humans-toggle');
  const humansRow = formRow('Spieler', humansToggle);

  const botsLabel = h('span', { class: 'value' });
  const botsInput: HTMLInputElement = h('input', {
    type: 'range',
    min: 0,
    max: LIMITS.maxPlayers.max - setup.humans,
    value: setup.bots,
    oninput: () => {
      setup.bots = Number(botsInput.value);
      botsLabel.textContent = String(setup.bots);
      renderOpponents();
    },
  });
  botsLabel.textContent = String(setup.bots);

  const opponentsEl = h('div', { class: 'opponents' });
  /** Platz, für den gerade eine eigene KI geladen wird. */
  let uploadSlot = 0;
  const uploader = aiUploader(
    (id) => {
      setup.opponents[uploadSlot] = id;
      renderOpponents();
    },
    () => renderOpponents(),
  );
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
        // Nummer als festes Feld im Rahmen der Auswahl (Klick darauf setzt nur den Fokus)
        h(
          'div',
          { class: 'ai-pick' },
          h(
            'span',
            {
              class: 'ai-pick-no',
              'aria-hidden': 'true',
              onclick: (e: MouseEvent) => (e.currentTarget as HTMLElement).parentElement?.querySelector<HTMLElement>('.rsel-btn')?.focus(),
            },
            `${i + 1}`,
          ),
          aiSelect(
            setup.opponents[i]!,
            (id) => {
              setup.opponents[i] = id;
              preload();
            },
            false,
            () => {
              uploadSlot = i;
              uploader.open();
            },
          ),
        ),
      ),
    );
    preload();
  };
  renderOpponents();
  const botsRow = formRow('KI-Gegner', botsInput, botsLabel, opponentsEl, ...uploader.elements);
  const botsRowLabel = botsRow.querySelector('.form-label')!;

  /**
   * Spielerzeilen ein-/ausblenden und die Zahl der KIs anpassen. Ohne Menschen (0) spielen nur
   * KIs gegeneinander – dafür braucht es mindestens zwei.
   */
  const applyHumans = () => {
    playersRow.classList.toggle('hidden', setup.humans === 0);
    secondEl.classList.toggle('hidden', !split());
    keysHint.classList.toggle('hidden', !split());
    botsRowLabel.textContent = setup.humans === 0 ? 'KIs' : 'KI-Gegner';
    botsInput.min = String(setup.humans === 0 ? 2 : 0);
    botsInput.max = String(LIMITS.maxPlayers.max - setup.humans);
    const bots = Math.min(Number(botsInput.max), Math.max(Number(botsInput.min), setup.bots));
    if (bots !== setup.bots) {
      setup.bots = bots;
      botsInput.value = String(setup.bots);
      botsLabel.textContent = String(setup.bots);
      renderOpponents();
    }
    player.refresh();
    second.refresh();
  };
  applyHumans();

  const startGame = () => {
    const finalConfig = normalizeConfig({ ...config, maxPlayers: setup.bots + setup.humans });
    setup.name = cleanPlayerName(setup.name);
    setup.config = finalConfig;
    saveLocalSetup(setup);

    const humans: PlayerInit[] = [];
    const profiles: (string | null)[] = [];
    if (setup.humans >= 1) {
      humans.push({ name: setup.name, color: setup.color, kind: 'human' });
      profiles.push(setup.name === GUEST_NAME ? null : setup.name);
    }
    if (split()) {
      humans.push({ name: setup.second.profile ?? GUEST2_NAME, color: setup.second.color, kind: 'human' });
      profiles.push(setup.second.profile);
    }
    const otherColors = SNAKE_COLORS.filter((c) => !humans.some((p) => p.color === c));
    const chosen = setup.opponents.slice(0, setup.bots).map((id) => findAi(id) ?? findAi(DEFAULT_AI_ID)!);
    const names = displayNames(chosen);
    const players: PlayerInit[] = [
      ...humans,
      ...chosen.map((ai, i) => ({
        name: names[i]!,
        color: otherColors[i % otherColors.length]!,
        kind: 'ai' as const,
        aiId: ai.id,
      })),
    ];
    nav.go(
      playScreen({
        config: finalConfig,
        players,
        humanIds: humans.map((_, i) => i),
        profiles,
        onExit: () => nav.go(setupScreen),
      }),
    );
  };

  // Spieloptionen: standardmäßig eingeklappt, mit Hinweis auf geänderte Werte
  const options = optionsSection(() => {
    Object.assign(config, normalizeConfig({ maxPlayers: config.maxPlayers, lateJoin: config.lateJoin }));
    renderSettings();
  });
  const updateChanged = () => options.setCustom(!isDefaultRules(config));
  const renderSettings = () => {
    options.setRows(gameSettingsRows(config, updateChanged));
    updateChanged();
  };
  renderSettings();
  const moreSettings = options.el;

  const startBtn = h('button', { class: 'btn btn-primary', onclick: startGame }, 'Start');
  root.append(
    h(
      'div',
      { class: 'screen setup-screen' },
      h(
        'div',
        { class: 'panel setup-panel' },
        h('h2', { class: 'panel-title' }, 'Neues Spiel'),
        humansRow,
        playersRow,
        botsRow,
        moreSettings,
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
