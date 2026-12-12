import { AiDriver } from '../../ai/driver';
import { markTick, settleMotion } from '../../render/motion';
import { preloadPython } from '../../ai/pythonPool';
import { displayNames, selectableAis, type AiDef } from '../../ai/registry';
import {
  ENGINE_VERSION,
  Rng,
  restoreSnapshot,
  takeSnapshot,
  type Snapshot,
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
import { loadLocalReplay, localReplayIds } from '../../stats/replayStore';
import { buildRecord, gameId } from '../../stats/record';
import { openReplay, ReplayRecorder, type OpenedReplay } from '../../stats/replay';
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
  /** Replay: Aktionen pro Tick, Beitritte/Austritte, Länge. */
  opened?: OpenedReplay;
  /** Das abgespielte Replay (für „Vorheriges Spiel“). */
  replay?: Replay;
  /** Live: Aufzeichnung fürs Replay. */
  recorder?: ReplayRecorder;
  /** Live: Spiel-ID (Statistik und Replay). */
  id?: string;
  driver?: AiDriver;
  /** Replay: Zwischenstände für das Zurückspulen (Tick -> Snapshot). */
  keyframes?: Map<number, Snapshot>;
}

/** Abstand der Zwischenstände fürs Zurückspulen in Replays (in Ticks). */
const KEYFRAME_EVERY = 100;

export interface ArenaOptions {
  /** Dieses Replay zuerst zeigen (z. B. aus der Statistik). */
  replay?: Replay;
  /** Herkunft des Replays: Von dort aus wird weitergeblättert. */
  source?: Mode;
}



/**
 * KI-Arena: endlose Folge von KI-Spielen zum Zuschauen.
 * - GLOBAL: Replays der Turniere aus der GitHub Action
 * - LOKAL: live im Browser berechnete Spiele (fließen in die lokale Statistik)
 */
export function arenaScreen(opts: ArenaOptions = {}): Screen {
  return (root: HTMLElement, nav: Nav) => {
    const settings: ArenaSettings = load(SETTINGS_KEY, DEFAULTS);
    // Aus der Statistik: in deren Bestand (global/lokal) weiterblättern
    if (opts.source) settings.mode = opts.source;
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
        browsing = false;
        localControls.classList.toggle('hidden', m !== 'local');
        void startNext(true);
      },
    );
    const speedSeg = seg<number>(
      [
        [0.25, '¼×'],
        [0.5, '½×'],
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

    // Vorheriges Spiel erneut ansehen, laufendes Spiel (oder Ergebnis-Pause) überspringen
    const prevBtn = h(
      'button',
      { class: 'seg-btn', title: 'Älteres Spiel ansehen (alle gespeicherten Spiele nach Zeit)', disabled: true, onclick: () => showPrevious() },
      '◀ Vorheriges',
    );
    const nextBtn = h(
      'button',
      { class: 'seg-btn', title: 'Neueres Spiel ansehen bzw. zum nächsten Spiel springen', onclick: () => showNext(true) },
      'Nächstes ▶',
    );
    // Pause und Einzelschritt (Tick für Tick)
    const pauseBtn = h('button', { class: 'seg-btn', title: 'Pause / weiter (P oder Leertaste)', onclick: () => setPaused(!paused) }, '❚❚');
    const backBtn = h(
      'button',
      { class: 'seg-btn', title: 'Einen Tick zurück (Komma-Taste, nur bei Replays); pausiert das Spiel', disabled: true, onclick: () => stepBack() },
      '‹ Tick',
    );
    const stepBtn = h(
      'button',
      { class: 'seg-btn', title: 'Einen Tick weiter (Punkt-Taste); pausiert das Spiel', onclick: () => void stepOnce() },
      'Tick ›',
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
          h('div', { class: 'hud-stats' }, h('span', { class: 'hud-title' }, 'KI-Arena'), modeSeg, speedSeg, pauseBtn, backBtn, stepBtn, prevBtn, nextBtn, localControls),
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
          'Ziehen: verschieben · Mausrad/+/-: zoomen · Klick auf Kopf: folgen · Doppelklick/F: Übersicht · P/Leertaste: Pause · Komma/Punkt: Tick zurück/vor (Replays) · N Namen · M Ton · ESC Menü',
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
    /** Aus der Statistik gewähltes Replay: wird zuerst gezeigt. */
    let pendingReplay: Replay | null = opts.replay ?? null;
    let paused = false;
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
      if (!current || current.state.status !== 'running' || paused) return;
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
      if (cur.kind === 'replay') {
        // Aufzeichnung zu Ende, ohne dass das Spiel vorbei war (abgebrochenes Spiel)
        if (state.tick >= cur.opened!.ticks) {
          void finishGame(cur, true);
          return;
        }
        if (state.tick % KEYFRAME_EVERY === 0 && !cur.keyframes!.has(state.tick)) cur.keyframes!.set(state.tick, takeSnapshot(state));
        cur.opened!.prepare(state);
        actions = cur.opened!.actionsAt(state.tick);
      } else {
        const ai = cur.driver!.actions(state);
        actions = state.snakes.map((s) => (s.alive ? ai.get(s.id) : undefined));
        cur.recorder?.record(actions);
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

    async function finishGame(cur: Current, aborted = false) {
      clock?.stop();
      const results = computeResults(cur.state);
      if (cur.kind === 'live' && cur.driver) {
        const bots = await cur.driver.finish(cur.state);
        const time = new Date().toISOString();
        const id = cur.id ?? gameId(cur.state.seed);
        const replay = cur.recorder?.build(id, time, cur.state) ?? null;
        if (replay) cur.replay = replay;
        recordLocalGame(buildRecord(id, time, cur.state, bots), replay);
      }
      if (cur !== current || closed) return;
      remember(cur);
      void updateNavButtons();
      resultsEl.replaceChildren(
        h(
          'div',
          { class: 'panel arena-results' },
          h('h2', { class: 'panel-title' }, aborted ? 'Ergebnis (abgebrochen)' : 'Ergebnis'),
          h(
            'table',
            { class: 'results' },
            h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'Name'), h('th', {}, 'Ticks'), h('th', {}, 'Sieg'))),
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
      scheduleNext();
    }

    /** Nach der Ergebnis-Pause weiter (nicht, solange pausiert ist). */
    function scheduleNext() {
      clearTimeout(nextTimer);
      if (paused) return;
      nextTimer = setTimeout(() => showNext(false), RESULT_PAUSE_MS / Math.sqrt(settings.speed));
    }

    /** Live-Spiele dieser Sitzung als Replay (auch übersprungene, die nicht gespeichert werden). */
    const sessionReplays = new Map<string, Replay>();
    /**
     * Man blättert gerade durch die gespeicherten Spiele: Dann geht es nach einem Spiel auch
     * automatisch chronologisch weiter; nach dem neuesten wieder wie gewohnt.
     */
    let browsing = false;

    /** Live-Spiel als Replay merken (einmal; auch unvollständig). */
    function remember(cur: Current) {
      if (cur.kind !== 'live' || !cur.recorder || cur.recorder.length === 0) return;
      const id = cur.id ?? gameId(cur.state.seed);
      if (sessionReplays.has(id)) return;
      const replay = cur.replay ?? cur.recorder.build(id, new Date().toISOString(), cur.state);
      if (replay) sessionReplays.set(id, replay);
    }

    interface TimelineEntry {
      id: string;
      load: () => Promise<Replay | null>;
    }

    /** Alle abspielbaren Spiele des aktuellen Modus, nach Zeit sortiert (IDs beginnen mit dem Zeitstempel). */
    async function timeline(): Promise<TimelineEntry[]> {
      const entries = new Map<string, TimelineEntry>();
      if (settings.mode === 'global') {
        await ensureIndex();
        for (const r of replayIndex ?? []) entries.set(r.id, { id: r.id, load: () => loadReplayFile<Replay>(r.id) });
      } else {
        for (const id of await localReplayIds()) entries.set(id, { id, load: () => loadLocalReplay(id) });
        for (const [id, r] of sessionReplays) entries.set(id, { id, load: async () => r });
      }
      return [...entries.values()].sort((a, b) => a.id.localeCompare(b.id));
    }

    const currentId = () => current?.replay?.id ?? current?.id ?? null;

    /** Im Verlauf ein Spiel älter (-1) oder neuer (+1) als das aktuelle zeigen. `false`: keins mehr. */
    async function browse(dir: -1 | 1): Promise<boolean> {
      const my = ++browseToken;
      const list = await timeline();
      const id = currentId();
      let idx = dir < 0 ? list.length - 1 : 0;
      if (id !== null) {
        idx = -1;
        if (dir < 0) for (let i = list.length - 1; i >= 0; i--) if (list[i]!.id < id) { idx = i; break; }
        if (dir > 0) idx = list.findIndex((e) => e.id > id);
      }
      // Nicht ladbare Spiele oder ältere Regel-Versionen überspringen
      while (idx >= 0 && idx < list.length) {
        const replay = await list[idx]!.load();
        if (my !== browseToken || closed) return true;
        if (replay && replay.engineVersion === ENGINE_VERSION) {
          browsing = true;
          void startNext(true, replay);
          return true;
        }
        idx += dir;
      }
      return false;
    }
    let browseToken = 0;

    /** Position im Verlauf anzeigen und „Vorheriges“ nur anbieten, wenn es ein älteres Spiel gibt. */
    async function updateNavButtons() {
      const cur = current;
      const list = await timeline();
      if (cur !== current || !cur) return;
      const id = currentId();
      prevBtn.disabled = !list.some((e) => id === null || e.id < id);
      const pos = list.findIndex((e) => e.id === id);
      infoEl.textContent = pos >= 0 ? `${cur.label} · ${pos + 1}/${list.length}` : cur.label;
    }

    function showPrevious() {
      if (current) remember(current);
      void browse(-1).then((ok) => {
        if (!ok) prevBtn.disabled = true;
      });
    }

    /** Weiter: beim Blättern das nächstneuere Spiel, sonst (oder nach dem neuesten) ein neues. */
    function showNext(force: boolean) {
      if (current) remember(current);
      if (!browsing) {
        void startNext(force);
        return;
      }
      void browse(1).then((ok) => {
        if (!ok) {
          browsing = false;
          void startNext(force);
        }
      });
    }

    function setPaused(on: boolean) {
      paused = on;
      pauseBtn.textContent = on ? '▶' : '❚❚';
      pauseBtn.classList.toggle('active', on);
      if (on) {
        clock?.stop();
        clearTimeout(nextTimer);
      } else if (current?.state.status === 'over') scheduleNext();
      else restartClock();
    }

    /**
     * Einen Tick zurück (nur Replays): vom letzten Zwischenstand davor bis zum Ziel neu rechnen –
     * die Regeln sind deterministisch, das Ergebnis ist also exakt der frühere Zustand.
     */
    function stepBack() {
      const cur = current;
      if (!cur || cur.kind !== 'replay') return;
      if (!paused) setPaused(true);
      if (cur.state.tick === 0) return;
      const target = cur.state.tick - 1;
      let from = -1;
      for (const t of cur.keyframes!.keys()) if (t <= target && t > from) from = t;
      const state = restoreSnapshot(cur.keyframes!.get(from)!);
      while (state.tick < target) {
        cur.opened!.prepare(state);
        step(state, cur.opened!.actionsAt(state.tick));
      }
      cur.state = state;
      clearTimeout(nextTimer);
      resultsEl.classList.add('hidden');
      renderer.particles.clear();
      camera.setState(state);
      markTick(state, state.config.tickMs);
      renderPlayers();
      updateStepButtons();
    }

    /** „‹ Tick“ gibt es bei allen Replays (auch während sie laufen); Live-Spiele lassen sich nicht zurückdrehen. */
    function updateStepButtons() {
      const replay = current?.kind === 'replay';
      backBtn.disabled = !replay;
      backBtn.title = replay
        ? 'Einen Tick zurück (Komma-Taste); pausiert das Spiel'
        : 'Nur bei Replays – Live-Spiele lassen sich nicht zurückdrehen (über „◀ Vorheriges“ als Replay ansehen)';
    }

    /** Genau einen Tick weiter (pausiert dabei). Wartet kurz auf die KIs, damit sie wie im Spiel ziehen. */
    async function stepOnce() {
      if (!paused) setPaused(true);
      const cur = current;
      if (!cur || cur.state.status !== 'running') return;
      const started = performance.now();
      while (cur.driver && !cur.driver.ready && performance.now() - started < 1000) {
        await new Promise((r) => setTimeout(r, 15));
      }
      if (cur === current && paused) {
        doTick(cur);
        // Neuen Zustand sofort zeigen statt hinzugleiten (wie beim Tick zurück)
        settleMotion(cur.state);
      }
      updateStepButtons();
    }

    /** Startet das nächste Spiel im aktuellen Modus. `force`: laufendes Spiel abbrechen. */
    async function startNext(force: boolean, replay?: Replay) {
      const my = ++token;
      clearTimeout(nextTimer);
      clock?.stop();
      if (current?.driver && (force || current.state.status === 'running')) void current.driver.finish(current.state);
      resultsEl.classList.add('hidden');
      let next: Current | null = null;
      try {
        if (replay) next = replayCurrent(replay, settings.mode === 'global' ? 'Turnier-Replay' : 'Gespeichertes Spiel');
        else if (pendingReplay) {
          const r = pendingReplay;
          pendingReplay = null;
          browsing = true;
          next = replayCurrent(r, 'Replay aus der Statistik');
        } else next = settings.mode === 'global' ? await nextReplay() : await nextLive();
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
      void updateNavButtons();
      updateStepButtons();
      next.driver?.request(next.state);
      restartClock();
    }

    /** Ein Replay als laufendes Spiel vorbereiten (wirft bei falscher Regel-Version nicht). */
    function replayCurrent(replay: Replay, what: string): Current | null {
      try {
        const opened = openReplay(replay);
        const date = new Date(replay.time).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
        return {
          state: opened.state,
          kind: 'replay',
          opened,
          replay,
          label: `${what} · ${date}`,
          keyframes: new Map([[0, takeSnapshot(opened.state)]]),
        };
      } catch (err) {
        showMessage(err instanceof Error ? err.message : String(err));
        return null;
      }
    }

    /** Turnier-Index einmal laden. */
    async function ensureIndex() {
      if (replayIndex) return;
      const data = await loadGlobalData();
      replayIndex = data?.replays ?? [];
    }

    async function nextReplay(): Promise<Current | null> {
      if (!replayIndex) {
        showMessage('Lade Turnierdaten …');
        await ensureIndex();
      }
      const index = replayIndex ?? [];
      if (index.length === 0) {
        showMessage('Noch keine Turnierdaten vorhanden – wechsle zu „Lokal“ für Live-Spiele im Browser.');
        return null;
      }
      for (let attempt = 0; attempt < 6; attempt++) {
        const fresh = index.filter((r) => !recentlyShown.includes(r.id));
        const entry = rng.pick(fresh.length ? fresh : index);
        recentlyShown.push(entry.id);
        if (recentlyShown.length > Math.min(50, index.length - 1)) recentlyShown.shift();
        const replay = await loadReplayFile<Replay>(entry.id);
        if (!replay) continue;
        if (replay.engineVersion !== ENGINE_VERSION) continue; // alte Regel-Version
        const cur = replayCurrent(replay, 'Turnier-Replay');
        if (cur) return cur;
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
      return {
        state,
        kind: 'live',
        driver,
        recorder: new ReplayRecorder(state.tick),
        id: gameId(state.seed),
        label: `Live im Browser · Spiel ${gameNo + 1}`,
      };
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
        case 'KeyP':
        case 'Space':
          e.preventDefault();
          setPaused(!paused);
          break;
        case 'Period':
        case 'NumpadDecimal':
          void stepOnce();
          break;
        case 'Comma':
          stepBack();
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
