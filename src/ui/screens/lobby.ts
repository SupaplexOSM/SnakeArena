import { preloadPython } from '../../ai/pythonPool';
import { DEFAULT_AI_ID, findAi, isSelectableAi } from '../../ai/registry';
import { leaveSession } from '../../net/active';
import type { NetSession } from '../../net/clientSession';
import { LIMITS, normalizeConfig } from '../../engine';
import type { LobbySlot, LobbyState } from '../../net/protocol';
import { SNAKE_COLORS } from '../colors';
import { h } from '../dom';
import { enableKeyNav, keepFocus, radioGroup } from '../keyNav';
import type { Nav, Screen } from '../nav';
import { cleanPlayerName, iconButton, loadLocalSetup, playerRows, saveLocalSetup } from '../playerForm';
import { formRow, gameSettingsRows, isDefaultRules, optionsSection } from '../settingsForm';
import { multiplayerScreen } from './multiplayer';
import { netGameScreen } from './netGame';
import { aiSelect, aiUploader } from './setup';

/**
 * Lobby eines Mehrspieler-Spiels, aufgebaut wie „Neues Spiel“: ein Panel mit eigenem Spieler,
 * allen Plätzen (auch freien) und darunter den einklappbaren Spieloptionen. Der Host legt die
 * Anzahl der Plätze fest (= max. Spielerzahl), setzt KIs ein, ändert die Optionen und startet.
 * Alle anderen sehen das live und können Name/Farbe ändern.
 */
export function lobbyScreen(session: NetSession): Screen {
  return (root: HTMLElement, nav: Nav) => {
    const isHost = session.role === 'host';
    const setup = loadLocalSetup();
    const me = { name: setup.name, color: setup.color };
    let prefsTimer: ReturnType<typeof setTimeout> | undefined;
    const prefsChanged = () => {
      clearTimeout(prefsTimer);
      prefsTimer = setTimeout(() => {
        const prefs = { name: cleanPlayerName(me.name), color: me.color };
        setup.name = prefs.name;
        setup.color = prefs.color;
        saveLocalSetup(setup);
        session.setPrefs(prefs);
      }, 300);
    };
    const takenColors = () => (session.lobby?.slots ?? []).filter((s) => s.peerId !== session.room.selfId).map((s) => s.color);
    const player = playerRows(me, prefsChanged, takenColors);

    const titleEl = h('h2', { class: 'panel-title' }, 'Lobby');
    const slotsEl = h('div', { class: 'lobby-slots' });
    const countEl = h('div', { class: 'lobby-count' });
    let settingsBuiltFor = '';
    // Spieloptionen; „Standardwerte“ nur beim Host (Spielerzahl bleibt, Beitritt wird zurückgesetzt)
    const options = optionsSection(
      isHost
        ? () => {
            if (session.role !== 'host') return;
            settingsBuiltFor = ''; // Regler mit den neuen Werten neu aufbauen
            session.setConfig(normalizeConfig({ maxPlayers: session.lobby.config.maxPlayers }));
          }
        : undefined,
    );
    const statusEl = h('p', { class: 'stats-note' });
    /** KI-Platz, für den gerade eine eigene KI geladen wird. */
    let uploadSlot: string | null = null;
    // Eigene KIs (.py) laden – nur beim Host, der die KIs berechnet
    const uploader = aiUploader(
      (id) => {
        if (uploadSlot && session.role === 'host') session.setAi(uploadSlot, id);
        uploadSlot = null;
      },
      () => {
        // Entfernte eigene KI: betroffene Plätze bekommen die Standard-KI
        if (session.role !== 'host') return;
        for (const s of session.lobby.slots) {
          if (s.kind === 'ai' && !isSelectableAi(s.aiId ?? '')) session.setAi(s.slotId, DEFAULT_AI_ID);
        }
        render(session.lobby);
      },
    );
    const uploadEl = h('div', { class: isHost ? '' : 'hidden' }, ...uploader.elements);
    const startBtn = h('button', { class: 'btn btn-primary hidden', onclick: () => void start() }, 'Start');
    const leaveBtn = h('button', { class: 'btn', onclick: () => void leave() }, isHost ? 'Spiel schließen' : 'Verlassen');

    root.append(
      h(
        'div',
        { class: 'screen setup-screen lobby-screen' },
        h(
          'div',
          { class: 'panel setup-panel' },
          titleEl,
          ...player.rows,
          formRow('Plätze', h('div', { class: 'lobby-slots-wrap' }, countEl, slotsEl, uploadEl, statusEl)),
          options.el,
          h('div', { class: 'panel-actions' }, leaveBtn, startBtn),
        ),
      ),
    );

    /** KI-Platz, dessen Farbauswahl gerade offen ist. */
    let paletteFor: string | null = null;

    /** Farbfelder für einen KI-Platz; vergebene Farben sind gesperrt. */
    const palette = (lobby: LobbyState, current: string, exceptSlot: string | null, onPick: (c: string) => void) => {
      const used = new Set(lobby.slots.filter((s) => s.slotId !== exceptSlot).map((s) => s.color));
      return h(
        'div',
        { class: 'lobby-palette' },
        radioGroup(
          h(
            'div',
            { class: 'swatches' },
            ...SNAKE_COLORS.map((c) =>
              h('button', {
                class: `swatch${c === current ? ' selected' : ''}${used.has(c) ? ' taken' : ''}`,
                style: { background: c, color: c },
                disabled: used.has(c),
                title: used.has(c) ? `${c} (vergeben)` : c,
                'aria-label': `Farbe ${c}`,
                onclick: () => {
                  paletteFor = null;
                  onPick(c);
                  render(session.lobby);
                },
              }),
            ),
          ),
        ),
      );
    };

    /** Farbfeld, das bei Klick die Farbauswahl auf- bzw. zuklappt. */
    const colorButton = (key: string, color: string, editable: boolean) =>
      editable
        ? h(
            'button',
            {
              class: `lobby-color${paletteFor === key ? ' open' : ''}`,
              style: { background: color, color },
              title: 'Farbe wählen',
              'aria-label': 'Farbe wählen',
              'aria-expanded': paletteFor === key ? 'true' : 'false',
              onclick: () => {
                paletteFor = paletteFor === key ? null : key;
                render(session.lobby);
              },
            },
          )
        : h('i', { class: 'chip-color', style: { background: color, color } });

    const slotRow = (lobby: LobbyState, slot: LobbySlot, no: number, editable: boolean): HTMLElement[] => {
      const self = slot.peerId === session.room.selfId;
      const isAi = slot.kind === 'ai';
      const tag = slot.host ? 'Host' : isAi ? 'KI' : 'Mensch';
      const row = h(
        'div',
        { class: `lobby-slot${self ? ' own' : ''}` },
        h('span', { class: 'lobby-no' }, no),
        colorButton(slot.slotId, slot.color, editable && isAi),
        editable && isAi
          ? aiSelect(
              slot.aiId ?? DEFAULT_AI_ID,
              (id) => session.role === 'host' && session.setAi(slot.slotId, id),
              false,
              () => {
                uploadSlot = slot.slotId;
                uploader.open();
              },
            )
          : h('span', { class: 'lobby-name' }, slot.name + (self ? ' (du)' : '')),
        h('span', { class: 'lobby-tag' }, tag),
        editable && !slot.host
          ? h(
              'button',
              {
                class: 'chip-remove',
                title: isAi ? 'KI entfernen' : 'Spieler entfernen',
                'aria-label': `${slot.name} entfernen`,
                onclick: () => session.role === 'host' && session.removeSlot(slot.slotId),
              },
              '×',
            )
          : h('span', {}),
      );
      return paletteFor === slot.slotId && editable && isAi
        ? [row, palette(lobby, slot.color, slot.slotId, (c) => session.role === 'host' && session.setSlotColor(slot.slotId, c))]
        : [row];
    };

    /**
     * Freier Platz. Beim Host steht am Ende dezent „+ KI“: setzt eine KI (Standard-KI, freie Farbe)
     * ein; Typ und Farbe lassen sich danach am belegten Platz ändern. Plätze sind lückenlos
     * belegt – die KI landet also im ersten freien Platz.
     */
    const freeRow = (no: number, editable: boolean) =>
      h(
        'div',
        { class: 'lobby-slot free' },
        h('span', { class: 'lobby-no' }, no),
        h('i', { class: 'chip-color empty' }),
        h('span', { class: 'lobby-name' }, '— frei —'),
        h('span', { class: 'lobby-tag' }, ''),
        editable
          ? h(
              'button',
              {
                class: 'lobby-add-ai',
                title: 'KI-Gegner hinzufügen',
                onclick: () => session.role === 'host' && session.addAi(DEFAULT_AI_ID),
              },
              '+ KI',
            )
          : h('span', {}),
      );

    const render = (lobby: LobbyState | null) => {
      if (!lobby) {
        titleEl.textContent = 'Verbinde …';
        statusEl.textContent = 'Warte auf Antwort des Hosts …';
        statusEl.classList.add('blink-slow');
        return;
      }
      statusEl.classList.remove('blink-slow');
      titleEl.textContent = lobby.title;
      player.refresh();
      const max = lobby.config.maxPlayers;
      const editable = isHost && lobby.status === 'lobby';
      // Belegung ist an den Plätzen zu sehen; hier nur noch Hinweise, die sonst fehlen würden
      statusEl.textContent =
        lobby.status === 'running' ? 'Das Spiel läuft gerade.' : isHost ? '' : 'Warte auf den Start durch den Host …';
      statusEl.classList.toggle('hidden', statusEl.textContent === '');

      // Anzahl der Plätze (= max. Spielerzahl)
      keepFocus(countEl, () => {
        const minus = iconButton('minus', 'Einen Platz weniger', () => session.role === 'host' && session.setMaxPlayers(max - 1));
        const plus = iconButton('plus', 'Einen Platz mehr', () => session.role === 'host' && session.setMaxPlayers(max + 1));
        minus.disabled = !editable || max <= Math.max(LIMITS.maxPlayers.min, 1);
        plus.disabled = !editable || max >= LIMITS.maxPlayers.max;
        countEl.replaceChildren(
          h('span', { class: 'hud-label' }, 'Max. Spieler'),
          ...(editable ? [minus, h('span', { class: 'lobby-count-value' }, max), plus] : [h('span', { class: 'lobby-count-value' }, max)]),
        );
      });

      keepFocus(slotsEl, () => {
        const rows: HTMLElement[] = [];
        for (let i = 0; i < Math.max(max, lobby.slots.length); i++) {
          const slot = lobby.slots[i];
          rows.push(...(slot ? slotRow(lobby, slot, i + 1, editable) : [freeRow(i + 1, editable)]));
        }
        slotsEl.replaceChildren(...rows);
      });

      // Host: Python für die KI-Plätze schon jetzt im Hintergrund laden
      if (isHost && lobby.status === 'lobby') {
        preloadPython(lobby.slots.filter((s) => s.kind === 'ai' && findAi(s.aiId ?? '')?.kind === 'python').length);
      }
      startBtn.classList.toggle('hidden', !isHost);
      startBtn.disabled = lobby.status !== 'lobby';

      // Einstellungen neu aufbauen: beim Host nur, wenn sich Status oder Spielerzahl ändern
      // (sonst stört es beim Ziehen der Regler); bei Clients bei jeder Änderung (nur Anzeige).
      const key = isHost ? `${lobby.status}|${lobby.slots.length}` : `${lobby.status}|${JSON.stringify(lobby.config)}`;
      if (key !== settingsBuiltFor) {
        settingsBuiltFor = key;
        const config = structuredClone(lobby.config);
        keepFocus(options.body, () =>
          options.setRows(
            gameSettingsRows(config, (patch) => session.role === 'host' && session.setConfig(patch), {
              readOnly: !isHost || lobby.status !== 'lobby',
              multiplayer: true,
            }),
          ),
        );
      }
      options.setCustom(!isDefaultRules(lobby.config, true));
    };

    async function start() {
      if (session.role !== 'host') return;
      startBtn.disabled = true;
      // Einstellungen als Vorlage für das nächste eröffnete Spiel merken
      setup.config = structuredClone(session.lobby.config);
      saveLocalSetup(setup);
      await session.start((text) => (statusEl.textContent = text));
    }

    async function leave() {
      await leaveSession();
      nav.go(multiplayerScreen);
    }

    const offs = [
      session.on('lobby', (l) => render(l)),
      session.on('start', () => nav.go(netGameScreen(session))),
      session.on('closed', (reason) => {
        void leaveSession();
        nav.go(multiplayerScreen);
        setTimeout(() => alertBanner(reason), 0);
      }),
    ];
    render(session.lobby);
    // Tastatur: Host landet auf „Start“ (Enter startet), alle anderen beim eigenen Spieler
    (isHost ? startBtn : player.focusEl).focus({ preventScroll: true });
    // Spät Beigetretene, deren Spiel schon läuft, landen direkt im Spiel
    if (session.state) setTimeout(() => nav.go(netGameScreen(session)), 0);

    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Escape' && !(e.target instanceof HTMLInputElement)) void leave();
    };
    window.addEventListener('keydown', onKey);
    const stopNav = enableKeyNav(root);
    return () => {
      stopNav();
      clearTimeout(prefsTimer);
      for (const off of offs) off();
      window.removeEventListener('keydown', onKey);
    };
  };
}

/** Kurzer Hinweis am oberen Bildschirmrand (z. B. „Host hat das Spiel beendet“). */
export function alertBanner(text: string): void {
  const el = h('div', { class: 'alert-banner' }, text);
  document.body.append(el);
  setTimeout(() => el.remove(), 6000);
}
