import { preloadPython } from '../../ai/pythonPool';
import { DEFAULT_AI_ID, findAi } from '../../ai/registry';
import { leaveSession } from '../../net/active';
import type { NetSession } from '../../net/clientSession';
import type { LobbyState } from '../../net/protocol';
import { h } from '../dom';
import { enableKeyNav, keepFocus } from '../keyNav';
import type { Nav, Screen } from '../nav';
import { cleanPlayerName, loadLocalSetup, playerRows, saveLocalSetup } from '../playerForm';
import { formRow, gameSettingsRows } from '../settingsForm';
import { multiplayerScreen } from './multiplayer';
import { netGameScreen } from './netGame';
import { aiSelect } from './setup';

/**
 * Lobby eines Mehrspieler-Spiels. Der Host stellt die Parameter ein, füllt freie Plätze mit KIs
 * und startet; alle anderen sehen Einstellungen und Spieler live und können Name/Farbe ändern.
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
    const settingsEl = h('div', { class: 'lobby-settings' });
    const statusEl = h('p', { class: 'stats-note' });
    const addAiEl = h('div', { class: 'lobby-add' });
    const startBtn = h('button', { class: 'btn btn-primary hidden', onclick: () => void start() }, 'Start');
    const leaveBtn = h('button', { class: 'btn', onclick: () => void leave() }, isHost ? 'Spiel schließen' : 'Verlassen');

    root.append(
      h(
        'div',
        { class: 'screen stats-screen lobby-screen' },
        h(
          'div',
          { class: 'stats-body' },
          h(
            'div',
            { class: 'stats-grid' },
            h(
              'section',
              { class: 'panel' },
              titleEl,
              ...player.rows,
              h('h3', { class: 'mp-heading' }, 'Spieler'),
              slotsEl,
              addAiEl,
              statusEl,
              h('div', { class: 'panel-actions' }, leaveBtn, startBtn),
            ),
            h('section', { class: 'panel' }, h('h2', { class: 'panel-title' }, 'Einstellungen'), settingsEl),
          ),
        ),
      ),
    );

    let settingsBuiltFor = '';
    /** Auswahl für „+ KI hinzufügen“ (bleibt beim Neuaufbau erhalten). */
    let chosenAi = DEFAULT_AI_ID;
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
      statusEl.textContent =
        lobby.status === 'running'
          ? 'Das Spiel läuft gerade.'
          : isHost
            ? `${lobby.slots.length}/${max} Plätze belegt. Freie Plätze bleiben leer oder werden mit KIs gefüllt.`
            : `${lobby.slots.length}/${max} Plätze belegt · warte auf den Start durch den Host …`;

      keepFocus(slotsEl, () => slotsEl.replaceChildren(
        ...lobby.slots.map((slot) => {
          const self = slot.peerId === session.room.selfId;
          const tag = slot.host ? 'Host' : slot.kind === 'ai' ? 'KI' : 'Mensch';
          const controls: (Node | null)[] = [];
          if (isHost && slot.kind === 'ai' && lobby.status === 'lobby') {
            controls.push(aiSelect(slot.aiId ?? DEFAULT_AI_ID, (id) => session.role === 'host' && session.setAi(slot.slotId, id)));
          }
          if (isHost && !slot.host && lobby.status === 'lobby') {
            controls.push(
              h(
                'button',
                {
                  class: 'chip-remove',
                  title: slot.kind === 'ai' ? 'KI entfernen' : 'Spieler entfernen',
                  'aria-label': `${slot.name} entfernen`,
                  onclick: () => session.role === 'host' && session.removeSlot(slot.slotId),
                },
                '×',
              ),
            );
          }
          return h(
            'div',
            { class: `lobby-slot${self ? ' own' : ''}` },
            h('i', { class: 'chip-color', style: { background: slot.color, color: slot.color } }),
            h('span', { class: 'lobby-name' }, slot.name + (self ? ' (du)' : '')),
            h('span', { class: 'lobby-tag' }, tag),
            ...controls,
          );
        }),
      ));

      // KI hinzufügen (nur Host, solange Platz ist)
      keepFocus(addAiEl, () => {
        addAiEl.replaceChildren();
        if (isHost && lobby.status === 'lobby' && lobby.slots.length < max) {
          addAiEl.append(
            formRow(
              'KI-Platz',
              aiSelect(chosenAi, (id) => (chosenAi = id)),
              h('button', { class: 'seg-btn', onclick: () => session.role === 'host' && session.addAi(chosenAi) }, '+ KI hinzufügen'),
            ),
          );
        }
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
        keepFocus(settingsEl, () =>
          settingsEl.replaceChildren(
            ...gameSettingsRows(config, (patch) => session.role === 'host' && session.setConfig(patch), {
              readOnly: !isHost || lobby.status !== 'lobby',
              multiplayer: true,
              minPlayers: lobby.slots.length,
            }),
          ),
        );
      }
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
