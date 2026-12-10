import { AiDriver } from '../../ai/driver';
import { markTick } from '../../render/motion';
import { preloadPython } from '../../ai/pythonPool';
import { displayNames, selectableAis, type AiDef } from '../../ai/registry';
import {
  Rng,
  TOURNAMENT_CONFIG,
  computeResults,
  createGame,
  randomSeed,
  step,
  type Action,
  type GameState,
} from '../../engine';
import { TickClock } from '../../game/tickClock';
import { CameraController } from '../../render/cameraController';
import { playEventSounds } from '../../audio/eventSounds';
import { gameIntensity } from '../../audio/intensity';
import { music, toggleAllAudio } from '../../audio/music';
import { spawnEventEffects } from '../../render/fx';
import { Renderer } from '../../render/renderer';
import { loadGlobalData, loadReplayFile, recordLocalGame } from '../../stats/localStore';
import { buildRecord, gameId } from '../../stats/record';
import { openReplay } from '../../stats/replay';
import type { Replay, ReplayIndexEntry } from '../../stats/types';
import { SNAKE_COLORS } from '../colors';
import { formatTime, h } from '../dom';
import { enableKeyNav, radioGroup } from '../keyNav';
import type { Nav, Screen } from '../nav';
import { getPrefs, load, save, setPrefs } from '../storage';
import { menuScreen } from './menu';
import { statsScreen } from './stats';

type Mode = 'global' | 'local';

interface ArenaSettings {
  mode: Mode;
  speed: number;
  minPlayers: number;
  maxPlayers: number;
  distinct: boolean;
}

const SETTINGS_KEY = 'snakearena.arena.v1';
const DEFAULTS: ArenaSettings = { mode: 'global', speed: 1, minPlayers: 2, maxPlayers: 4, distinct: false };
const RESULT_PAUSE_MS = 4000;

/** Aktuell laufendes Spiel in der Arena. */
interface Current {
  state: GameState;
  kind: 'replay' | 'live';
  label: string;
  /** Replay: Aktionen pro Tick. */
  actionsAt?: (t: number) => (Action | undefined)[];
  driver?: AiDriver;
}

export interface ArenaOptions {
  /** Dieses Replay zuerst zeigen (z. B. aus der Statistik). */
  replayId?: string;
}

/**
 * KI-Arena: endlose Folge von KI-Spielen zum Zuschauen.
 * - GLOBAL: Replays der Turniere aus der GitHub Action
 * - LOKAL: live im Browser berechnete Spiele (fließen in die lokale Statistik)
 */
export function arenaScreen(opts: ArenaOptions = {}): Screen {
  return (root: HTMLElement, nav: Nav) => {
    const settings: ArenaSettings = load(SETTINGS_KEY, DEFAULTS);
    // Ein bestimmtes Replay gibt es nur im globalen Modus.
    if (opts.replayId) settings.mode = 'global';
    const persist = () => save(SETTINGS_KEY, settings);

    const canvas = h('canvas', { class: 'play-canvas' });
    const infoEl = h('div', { class: 'arena-info' });
    const playersEl = h('div', { class: 'arena-players' });
    const messageEl = h('div', { class: 'overlay hidden' });
    const resultsEl = h('div', { class: 'overlay dim hidden' });
    const timeEl = h('span', {}, '00:00');

    // --- Bedienleiste ---------------------------------------------------------
    const seg = <T extends string | number>(options: [T, string][], get: () => T, set: (v: T) => void) => {
      const el = radioGroup(h('div', { class: 'segmented' }));
      const render = () =>
        el.replaceChildren(
          ...options.map(([v, label]) =>
            h('button', { class: `seg${get() === v ? ' selected' : ''}`, onclick: () => (set(v), render()) }, label),
          ),
        );
      render();
      return el;
    };

    const modeSeg = seg<Mode>(
      [
        ['global', 'Global'],
        ['local', 'Lokal'],
      ],
      () => settings.mode,
      (m) => {
        settings.mode = m;
        persist();
        gameNo = 0;
        localControls.classList.toggle('hidden', m !== 'local');
        void startNext(true);
      },
    );
    const speedSeg = seg<number>(
      [
        [1, '1×'],
        [2, '2×'],
        [4, '4×'],
        [8, '8×'],
      ],
      () => settings.speed,
      (v) => {
        settings.speed = v;
        persist();
        restartClock();
      },
    );

    // Laufendes Spiel (oder Ergebnis-Pause) überspringen
    const nextBtn = h(
      'button',
      { class: 'seg-btn', title: 'Zum nächsten Spiel springen', onclick: () => void startNext(true) },
      'Nächstes Spiel ▶',
    );
    // Nur sichtbar, wenn die Ansicht gezoomt, verschoben oder einer Schlange gefolgt ist
    const overviewBtn = h(
      'button',
      { class: 'seg-btn hidden', title: 'Ganzes Spielfeld zeigen (auch Doppelklick oder F)', onclick: () => camera.fit() },
      'Übersicht',
    );

    const rangeLabel = h('span', { class: 'value' });
    const minInput = h('input', { type: 'range', min: 2, max: 16, value: settings.minPlayers, 'aria-label': 'Mindestens' });
    const maxInput = h('input', { type: 'range', min: 2, max: 16, value: settings.maxPlayers, 'aria-label': 'Höchstens' });
    const updateRange = (changed: 'min' | 'max') => {
      let min = Number(minInput.value);
      let max = Number(maxInput.value);
      if (min > max) {
        if (changed === 'min') max = min;
        else min = max;
      }
      minInput.value = String(min);
      maxInput.value = String(max);
      settings.minPlayers = min;
      settings.maxPlayers = max;
      rangeLabel.textContent = min === max ? `${min}` : `${min}–${max}`;
      persist();
    };
    minInput.addEventListener('input', () => updateRange('min'));
    maxInput.addEventListener('input', () => updateRange('max'));
    updateRange('min');

    const distinctInput = h('input', {
      type: 'checkbox',
      checked: settings.distinct,
      onchange: () => {
        settings.distinct = distinctInput.checked;
        persist();
      },
    });
    const localControls = h(
      'div',
      { class: `arena-local${settings.mode === 'local' ? '' : ' hidden'}` },
      h('span', { class: 'hud-label' }, 'Spieler'),
      h('div', { class: 'dual-range' }, minInput, maxInput),
      rangeLabel,
      h('label', { class: 'check' }, distinctInput, 'nur verschiedene KIs'),
    );

    root.append(
      h(
        'div',
        { class: 'screen play-screen arena-screen' },
        h(
          'header',
          { class: 'hud arena-hud' },
          h('div', { class: 'hud-stats' }, h('span', { class: 'hud-title' }, 'KI-Arena'), modeSeg, speedSeg, nextBtn, localControls),
          h(
            'div',
            { class: 'hud-stats' },
            h('span', { class: 'hud-label' }, 'Zeit'),
            timeEl,
            overviewBtn,
            h('button', { class: 'seg-btn', onclick: () => nav.go(statsScreen()) }, 'Statistik'),
            h('button', { class: 'seg-btn', onclick: () => nav.go(menuScreen) }, 'Menü'),
          ),
        ),
        h('div', { class: 'play-area' }, canvas, infoEl, playersEl, messageEl, resultsEl),
        h(
          'footer',
          { class: 'help' },
          'Ziehen: verschieben · Mausrad/+/-: zoomen · Klick auf Kopf: folgen · Doppelklick/F: Übersicht · N Namen · M Ton · ESC Menü',
        ),
      ),
    );

    const renderer = new Renderer(canvas);
    const camera = new CameraController(canvas);
    camera.onFollowChange = () => renderPlayers();
    if (new URLSearchParams(location.search).has('debug')) {
      Object.defineProperty(window, '__snakeArena', { configurable: true, get: () => current?.state });
      Object.defineProperty(window, '__arenaCamera', { configurable: true, get: () => camera });
    }

    // --- Spielablauf -------------------------------------------------------------
    let current: Current | null = null;
    let clock: TickClock | null = null;
    let token = 0;
    let closed = false;
    let replayIndex: ReplayIndexEntry[] | null = null;
    let pendingReplayId = opts.replayId ?? null;
    const recentlyShown: string[] = [];
    let gameNo = 0;
    let nextTimer: ReturnType<typeof setTimeout> | undefined;
    const rng = new Rng(randomSeed());

    function showMessage(text: string | null) {
      messageEl.classList.toggle('hidden', !text);
      messageEl.replaceChildren(text ? h('div', { class: 'arena-message blink-slow' }, text) : '');
    }

    function restartClock() {
      clock?.stop();
      if (!current || current.state.status !== 'running') return;
      const cur = current;
      clock = new TickClock(
        cur.state.config.tickMs / settings.speed,
        () => !cur.driver || cur.driver.ready || performance.now() - cur.driver.requestedAt >= 1000,
        () => doTick(cur),
      );
      if (cur.driver) cur.driver.onReady = () => clock?.poke();
      clock.start();
    }

    function doTick(cur: Current) {
      if (cur !== current || cur.state.status !== 'running') return;
      const state = cur.state;
      let actions: (Action | undefined)[];
      if (cur.kind === 'replay') actions = cur.actionsAt!(state.tick);
      else {
        const ai = cur.driver!.actions(state);
        actions = state.snakes.map((s) => (s.alive ? ai.get(s.id) : undefined));
      }
      const ev = step(state, actions);
      markTick(state, state.config.tickMs / settings.speed);
      spawnEventEffects(renderer.particles, state, ev);
      playEventSounds(ev, state, null, {
        camera: camera.camera,
        viewWidth: renderer.cssWidth,
        viewHeight: renderer.cssHeight,
      });
      if (ev.deaths.length) renderPlayers();
      if (ev.gameOver) void finishGame(cur);
      else cur.driver?.request(state);
    }

    async function finishGame(cur: Current) {
      clock?.stop();
      const results = computeResults(cur.state);
      if (cur.kind === 'live' && cur.driver) {
        const bots = await cur.driver.finish(cur.state);
        const time = new Date().toISOString();
        recordLocalGame(buildRecord(gameId(cur.state.seed), time, cur.state, bots));
      }
      if (cur !== current || closed) return;
      resultsEl.replaceChildren(
        h(
          'div',
          { class: 'panel arena-results' },
          h('h2', { class: 'panel-title' }, 'Ergebnis'),
          h(
            'table',
            { class: 'results' },
            h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'KI'), h('th', {}, 'Ticks'), h('th', {}, 'Sieg'))),
            h(
              'tbody',
              {},
              ...results.map((r) =>
                h(
                  'tr',
                  {},
                  h('td', {}, r.rank),
                  h('td', { style: { color: cur.state.snakes[r.id]!.color } }, r.name),
                  h('td', {}, r.survivedTicks),
                  h('td', {}, `${Math.round(r.winPercent)}%`),
                ),
              ),
            ),
          ),
          h('p', { class: 'panel-sub' }, 'Nächstes Spiel gleich …'),
        ),
      );
      resultsEl.classList.remove('hidden');
      nextTimer = setTimeout(() => void startNext(false), RESULT_PAUSE_MS / Math.sqrt(settings.speed));
    }

    /** Startet das nächste Spiel im aktuellen Modus. `force`: laufendes Spiel abbrechen. */
    async function startNext(force: boolean) {
      const my = ++token;
      clearTimeout(nextTimer);
      clock?.stop();
      if (current?.driver && (force || current.state.status === 'running')) void current.driver.finish(current.state);
      resultsEl.classList.add('hidden');
      let next: Current | null = null;
      try {
        next = settings.mode === 'global' ? await nextReplay() : await nextLive();
      } catch (err) {
        showMessage(`Fehler: ${err instanceof Error ? err.message : err}`);
        return;
      }
      if (my !== token || closed) {
        if (next?.driver) void next.driver.finish(next.state);
        return;
      }
      if (!next) return;
      showMessage(null);
      current = next;
      gameNo++;
      renderer.particles.clear();
      camera.setState(next.state);
      infoEl.textContent = next.label;
      renderPlayers();
      next.driver?.request(next.state);
      restartClock();
    }

    async function nextReplay(): Promise<Current | null> {
      if (!replayIndex) {
        showMessage('Lade Turnierdaten …');
        const data = await loadGlobalData();
        replayIndex = data?.replays ?? [];
      }
      if (replayIndex.length === 0) {
        showMessage('Noch keine Turnierdaten vorhanden – wechsle zu „Lokal“ für Live-Spiele im Browser.');
        return null;
      }
      for (let attempt = 0; attempt < 6; attempt++) {
        let entry: ReplayIndexEntry | undefined;
        if (pendingReplayId) {
          entry = replayIndex.find((r) => r.id === pendingReplayId);
          pendingReplayId = null;
        }
        if (!entry) {
          const fresh = replayIndex.filter((r) => !recentlyShown.includes(r.id));
          entry = rng.pick(fresh.length ? fresh : replayIndex);
        }
        recentlyShown.push(entry.id);
        if (recentlyShown.length > Math.min(50, replayIndex.length - 1)) recentlyShown.shift();
        const replay = await loadReplayFile<Replay>(entry.id);
        if (!replay) continue;
        try {
          const { state, actionsAt } = openReplay(replay);
          const date = new Date(replay.time).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
          return { state, kind: 'replay', actionsAt, label: `Turnier-Replay · ${date}` };
        } catch {
          continue; // alte Regel-Version
        }
      }
      showMessage('Die vorhandenen Replays passen nicht zur aktuellen Spielversion – wechsle zu „Lokal“.');
      return null;
    }

    async function nextLive(): Promise<Current | null> {
      const ais = selectableAis();
      if (ais.length === 0) throw new Error('Keine Python-KIs verfügbar');
      let count = rng.range(settings.minPlayers, settings.maxPlayers);
      let chosen: AiDef[];
      if (settings.distinct) {
        count = Math.max(2, Math.min(count, ais.length));
        chosen = rng.shuffle([...ais]).slice(0, count);
      } else {
        chosen = Array.from({ length: count }, () => rng.pick(ais));
      }
      const names = displayNames(chosen);
      const state = createGame(
        TOURNAMENT_CONFIG,
        chosen.map((ai, i) => ({
          name: names[i]!,
          color: SNAKE_COLORS[(i * 5) % SNAKE_COLORS.length]!,
          kind: 'ai' as const,
          aiId: ai.id,
        })),
        randomSeed(),
      );
      camera.setState(state);
      current = null;
      showMessage('Lade KIs …');
      const driver = await AiDriver.create(state, (t) => showMessage(t));
      for (const issue of driver.issues) console.warn(issue.message);
      driver.issues = [];
      return { state, kind: 'live', driver, label: `Live im Browser · Spiel ${gameNo + 1}` };
    }

    function renderPlayers() {
      const cur = current;
      if (!cur) {
        playersEl.replaceChildren();
        return;
      }
      const results = cur.state.status === 'over' || cur.state.snakes.some((s) => !s.alive) ? computeResults(cur.state) : [];
      playersEl.replaceChildren(
        ...cur.state.snakes.map((s) => {
          const r = results.find((p) => p.id === s.id);
          const status = s.alive ? 'aktiv' : `${Math.round(r?.winPercent ?? 0)}%`;
          return h(
            'button',
            {
              class: `arena-player${s.alive ? '' : ' dead'}${camera.followId === s.id ? ' followed' : ''}`,
              title: s.alive ? 'Klicken: dieser Schlange folgen' : '',
              onclick: () => {
                if (s.alive) camera.follow(camera.followId === s.id ? null : s.id);
              },
            },
            h('i', { class: 'chip-color', style: { background: s.color, color: s.color } }),
            h('span', { class: 'arena-player-name' }, s.name),
            h('span', { class: 'arena-player-status' }, status),
            h(
              'span',
              { class: 'arena-nitro', title: 'Nitro-Ladung' },
              h('i', { class: `arena-nitro-fill${s.nitroActive ? ' active' : ''}`, dataset: { id: String(s.id) } }),
            ),
          );
        }),
      );
    }

    // --- Tastatur und Zeichnen ------------------------------------------------------
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      switch (e.code) {
        case 'Escape':
          nav.go(menuScreen);
          break;
        case 'KeyF':
          camera.fit();
          break;
        case 'KeyN':
          setPrefs({ showNames: !getPrefs().showNames });
          break;
        case 'KeyG':
          setPrefs({ glow: !getPrefs().glow });
          break;
        case 'KeyC':
          setPrefs({ crt: !getPrefs().crt });
          break;
        case 'KeyM':
          toggleAllAudio();
          break;
        case 'Equal':
        case 'NumpadAdd':
          camera.zoom(1.25);
          break;
        case 'Minus':
        case 'NumpadSubtract':
          camera.zoom(0.8);
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    const stopNav = enableKeyNav(root.querySelector<HTMLElement>('.arena-hud')!);

    let raf = 0;
    let last = performance.now();
    const frame = (now: number) => {
      const dt = Math.min(100, now - last);
      last = now;
      renderer.particles.update(dt / 1000);
      renderer.resize();
      if (current) {
        const prefs = getPrefs();
        timeEl.textContent = formatTime(current.state.tick * current.state.config.tickMs);
        music.setIntensity(gameIntensity(current.state));
        // Nitro-Anzeigen der Spielerliste
        const nitroMax = Math.max(1, current.state.timing.nitroMax);
        for (const el of playersEl.querySelectorAll<HTMLElement>('.arena-nitro-fill')) {
          const s = current.state.snakes[Number(el.dataset.id)];
          if (!s) continue;
          el.style.width = `${Math.round((s.alive ? s.nitro / nitroMax : 0) * 100)}%`;
          el.classList.toggle('active', s.alive && s.nitroActive);
        }
        renderer.render(current.state, {
          camera: camera.update(renderer.cssWidth, renderer.cssHeight, dt, now),
          showNames: prefs.showNames,
          glow: prefs.glow,
          time: now,
        });
      }
      const showOverview = !camera.isOverview;
      if (overviewBtn.classList.contains('hidden') === showOverview) overviewBtn.classList.toggle('hidden', !showOverview);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    music.play('game');
    if (settings.mode === 'local') preloadPython(settings.maxPlayers);
    void startNext(true);

    return () => {
      closed = true;
      token++;
      clearTimeout(nextTimer);
      clock?.stop();
      if (current?.driver) void current.driver.finish(current.state);
      cancelAnimationFrame(raf);
      music.play('menu');
      camera.dispose();
      stopNav();
      window.removeEventListener('keydown', onKey);
    };
  };
}
