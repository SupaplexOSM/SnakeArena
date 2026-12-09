import { getDirectory, hostGame, joinGame } from '../../net/active';
import type { DirectoryEntry } from '../../net/protocol';
import { h } from '../dom';
import type { Nav, Screen } from '../nav';
import { cleanPlayerName, loadLocalSetup, playerRows, saveLocalSetup } from '../playerForm';
import { lobbyScreen } from './lobby';
import { menuScreen } from './menu';

/** Mehrspieler-Menü: eigenes Spiel eröffnen oder einem offenen Spiel beitreten. */
export const multiplayerScreen: Screen = (root: HTMLElement, nav: Nav) => {
  const setup = loadLocalSetup();
  const player = playerRows(setup, () => saveLocalSetup(setup));
  const listEl = h('div', { class: 'mp-list' });
  const statusEl = h('p', { class: 'stats-note blink-slow' }, 'Verbinde mit den Relays …');
  const errorEl = h('p', { class: 'mp-error hidden' });
  let disposed = false;
  let unsubscribe: (() => void) | null = null;

  const prefs = () => {
    setup.name = cleanPlayerName(setup.name);
    saveLocalSetup(setup);
    return { name: setup.name, color: setup.color };
  };

  const showError = (err: unknown) => {
    errorEl.textContent = err instanceof Error ? err.message : String(err);
    errorEl.classList.remove('hidden');
  };

  const renderList = (games: DirectoryEntry[]) => {
    statusEl.classList.remove('blink-slow');
    statusEl.textContent = games.length
      ? `${games.length} offene${games.length === 1 ? 's Spiel' : ' Spiele'}`
      : 'Keine offenen Spiele gefunden – eröffne selbst eins!';
    listEl.replaceChildren(
      ...games.map((g) => {
        const full = g.players >= g.max;
        const joinable = !full && (g.status === 'lobby' || g.lateJoin);
        const status = g.status === 'lobby' ? 'Lobby' : g.lateJoin ? 'Läuft · Einstieg möglich' : 'Läuft';
        return h(
          'div',
          { class: 'mp-game' },
          h('span', { class: 'mp-title' }, g.title),
          h('span', { class: 'mp-meta' }, `${g.players}/${g.max} Spieler · ${g.width}×${g.height} · ${status}`),
          h(
            'button',
            {
              class: 'seg-btn',
              disabled: !joinable,
              onclick: async () => {
                try {
                  const client = await joinGame(g.id, prefs());
                  if (!disposed) nav.go(lobbyScreen(client));
                } catch (err) {
                  showError(err);
                }
              },
            },
            full ? 'Voll' : 'Beitreten',
          ),
        );
      }),
    );
  };

  const hostBtn = h(
    'button',
    {
      class: 'btn btn-primary',
      onclick: async () => {
        hostBtn.disabled = true;
        try {
          const host = await hostGame(prefs(), setup.config);
          if (!disposed) nav.go(lobbyScreen(host));
        } catch (err) {
          hostBtn.disabled = false;
          showError(err);
        }
      },
    },
    'Spiel eröffnen',
  );

  root.append(
    h(
      'div',
      { class: 'screen setup-screen' },
      h(
        'div',
        { class: 'panel mp-panel' },
        h('h2', { class: 'panel-title' }, 'Multiplayer'),
        ...player.rows,
        h('div', { class: 'panel-actions mp-host' }, hostBtn),
        h('h3', { class: 'mp-heading' }, 'Offene Spiele'),
        statusEl,
        listEl,
        errorEl,
        h(
          'p',
          { class: 'hint mp-hint' },
          'Spiele laufen direkt zwischen den Browsern (WebRTC). Für den Verbindungsaufbau werden öffentliche Relays genutzt; dabei werden Spielname und Spielernamen übertragen.',
        ),
        h('div', { class: 'panel-actions' }, h('button', { class: 'btn', onclick: () => nav.go(menuScreen) }, 'Zurück')),
      ),
    ),
  );
  player.nameInput.focus();

  void getDirectory()
    .then((dir) => {
      if (disposed) return;
      unsubscribe = dir.on('change', renderList);
      renderList(dir.list());
      // Ankündigungen kommen alle 2 s; bis dahin Hinweis stehen lassen
      if (dir.list().length === 0) {
        statusEl.textContent = 'Suche offene Spiele …';
        statusEl.classList.add('blink-slow');
        setTimeout(() => !disposed && renderList(dir.list()), 4000);
      }
    })
    .catch((err) => showError(`Verbindung fehlgeschlagen: ${err instanceof Error ? err.message : err}`));

  const onKey = (e: KeyboardEvent) => {
    if (e.code === 'Escape') nav.go(menuScreen);
  };
  window.addEventListener('keydown', onKey);
  return () => {
    disposed = true;
    unsubscribe?.();
    window.removeEventListener('keydown', onKey);
  };
};
