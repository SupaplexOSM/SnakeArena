import { AiDriver } from '../../ai/driver';
import { markReverseTick, markTick, settleMotion } from '../../render/motion';
import { preloadPython } from '../../ai/pythonPool';
import { displayNames, selectableAis, type AiDef } from '../../ai/registry';
import {
  ENGINE_VERSION,
  Rng,
  cloneState,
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
import { downloadReplay, pickReplayFile } from '../replayFiles';
import { icon, type IconName } from '../icons';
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
  /** Replay: Zwischenstände für das Zurückspulen (Tick -> Zustand vor diesem Tick). */
  keyframes?: Map<number, GameState>;
  /** Replay: zuletzt nachgerechneter Abschnitt (Ticks `start` …) fürs Rückwärts-Abspielen. */
  segment?: { start: number; states: GameState[] };
  /**
   * Rückwärts: angezeigter Zustand (ein Tick nach `state`), dessen Schritt gerade rückwärts
   * abläuft. `null`/fehlt: `state` wird gezeigt.
   */
  display?: GameState | null;
}

/** Abstand der Zwischenstände fürs Zurückspulen in Replays (in Ticks). */
const KEYFRAME_EVERY = 100;

export interface ArenaOptions {
  /** Dieses Replay zuerst zeigen (z. B. aus der Statistik oder direkt nach einem Spiel). */
  replay?: Replay;
  /** Herkunft des Replays: Von dort aus wird weitergeblättert. */
  source?: Mode;
  /** Beschriftung des Replays (Standard: „Replay aus der Statistik“). */
  label?: string;
  /** Zusätzlicher Button in der Kopfzeile, z. B. „Nochmal spielen“ nach einem eigenen Spiel. */
  back?: { label: string; go: () => void };
}


/**
 * KI-Arena: endlose Folge von KI-Spielen zum Zuschauen.
 * - GLOBAL: Replays der Turniere aus der GitHub Action
 * - LOKAL: live im Browser berechnete Spiele (fließen in die lokale Statistik)
 *
 * Zugleich die Replay-Ansicht: Wird ein Replay bewusst geöffnet (Statistik, nach dem Spiel, Datei,
 * „Replay ansehen“), heißt sie „Replay“ und jedes Replay bleibt am Ende stehen (kein Autoplay).
 * In der KI-Arena geht es dagegen immer automatisch weiter, auch beim Blättern.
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
    const toastEl = h('div', { class: 'arena-toast hidden' });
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
        replaySession = false;
        updateHud();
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

    /** Symbol-Knopf (Beschriftung als Tooltip). */
    const iconBtn = (name: IconName, title: string, onclick: () => void, disabled = false) => {
      const b = h('button', { class: 'seg-btn icon-btn', title, 'aria-label': title, disabled, onclick });
      b.append(icon(name));
      return b;
    };

    // Laufwerk: rückwärts/vorwärts abspielen, Pause, Tick-Schritte, Spiele blättern
    const prevBtn = iconBtn('previous', 'Vorheriges (älteres) Spiel', () => showPrevious(), true);
    const backBtn = iconBtn('stepBack', 'Einen Tick zurück (Komma)', () => stepBack(), true);
    const reverseBtn = iconBtn('reverse', 'Rückwärts abspielen (R)', () => play(true), true);
    const pauseBtn = iconBtn('pause', 'Pause (P oder Leertaste)', () => setPaused(!paused));
    const playBtn = iconBtn('play', 'Vorwärts abspielen', () => play(false));
    const stepBtn = iconBtn('stepForward', 'Einen Tick weiter (Punkt)', () => void stepOnce());
    const nextBtn = iconBtn('next', 'Nächstes (neueres) Spiel', () => showNext(true));
    // Drei Gruppen: abspielen (◀ ❚❚ ▶), Tick für Tick (|◀ ▶|), Spiel wechseln (⏮ ⏭)
    const transport = h('div', { class: 'transport' }, reverseBtn, pauseBtn, playBtn);
    const tickGroup = h('div', { class: 'transport' }, backBtn, stepBtn);
    const gameGroup = h('div', { class: 'transport' }, prevBtn, nextBtn);

    // Datei und Kennung
    const saveBtn = iconBtn('save', 'Als Replay-Datei speichern', () => saveCurrent(), true);
    const loadBtn = iconBtn('load', 'Replay-Datei laden', () => void loadFile());
    // Eindeutige Kennung: vollständig oben links im Spielfeld, hier nur zum Kopieren
    const idBtn = h('button', { class: 'seg-btn icon-btn id-btn', disabled: true, onclick: () => copyId() }, '#');
    const fileGroup = h('div', { class: 'transport' }, saveBtn, loadBtn, idBtn);

    const titleEl = h('span', { class: 'hud-title' }, 'KI-Arena');
    // Nur aktiv, wenn die Ansicht gezoomt, verschoben oder einer Schlange gefolgt ist
    const overviewBtn = iconBtn('overview', 'Ganzes Spielfeld zeigen (F oder Doppelklick)', () => camera.fit(), true);

    // Spielerzahl der Live-Spiele: ein Regler mit zwei Knöpfen. Welcher Knopf vorn liegt, ist
    // das Minimum – zieht man einen am anderen vorbei, tauschen sie einfach die Rollen.
    const rangeLabel = h('span', { class: 'value' });
    const thumbA = h('input', { type: 'range', min: 2, max: 16, value: settings.minPlayers, 'aria-label': 'Spielerzahl (Knopf 1)' });
    const thumbB = h('input', { type: 'range', min: 2, max: 16, value: settings.maxPlayers, 'aria-label': 'Spielerzahl (Knopf 2)' });
    const rangeFill = h('i', { class: 'dual-fill' });
    const updateRange = () => {
      const a = Number(thumbA.value);
      const b = Number(thumbB.value);
      const min = Math.min(a, b);
      const max = Math.max(a, b);
      settings.minPlayers = min;
      settings.maxPlayers = max;
      rangeLabel.textContent = min === max ? `${min}` : `${min}–${max}`;
      rangeFill.style.setProperty('--lo', String((min - 2) / 14));
      rangeFill.style.setProperty('--hi', String((max - 2) / 14));
      persist();
    };
    thumbA.addEventListener('input', updateRange);
    thumbB.addEventListener('input', updateRange);
    updateRange();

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
      { class: 'arena-local', title: 'Spielerzahl der Live-Spiele (zufällig zwischen Minimum und Maximum)' },
      h('span', { class: 'hud-label' }, 'Spieler'),
      h('div', { class: 'dual-range' }, rangeFill, thumbA, thumbB),
      rangeLabel,
      h(
        'label',
        { class: 'check', title: 'Jede KI höchstens einmal pro Spiel (nur verschiedene KIs)' },
        distinctInput,
        h('span', { class: 'check-lines' }, h('span', {}, 'Jede KI'), h('span', {}, 'nur einmal')),
      ),
    );

    // Fortschritt: Klicken/Ziehen springt im Replay an jede Stelle
    const progress = h('input', { type: 'range', class: 'progress', min: 0, max: 1, value: 0, step: 1, disabled: true, 'aria-label': 'Position im Replay' });
    const totalEl = h('span', { class: 'progress-time' }, '--:--');
    timeEl.classList.add('progress-time');
    /** Aktueller Tick und Gesamtzahl der Ticks */
    const tickEl = h('span', { class: 'progress-ticks', title: 'Aktueller Tick / Ticks gesamt' }, '');
    /** Laufendes Ziehen am Fortschrittsbalken: Soll es danach weiterlaufen? */
    let seeking: { resume: boolean } | null = null;
    progress.addEventListener('pointerdown', () => {
      if (progress.disabled) return;
      seeking = { resume: !paused };
      if (!paused) setPaused(true);
    });
    progress.addEventListener('input', () => seekTo(Number(progress.value)));
    /** Ziehen beendet (Maus losgelassen – auch außerhalb des Balkens) oder Taste am Balken. */
    const endSeek = () => {
      const resume = seeking?.resume ?? false;
      seeking = null;
      seekDone(resume);
    };
    progress.addEventListener('change', () => {
      if (!seeking) endSeek();
    });
    const onPointerUp = () => {
      if (seeking) endSeek();
    };
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);

    root.append(
      h(
        'div',
        { class: 'screen play-screen arena-screen' },
        h(
          'header',
          { class: 'hud arena-hud' },
          h('div', { class: 'hud-stats' }, titleEl, modeSeg, speedSeg, transport, tickGroup, gameGroup, fileGroup),
          h(
            'div',
            { class: 'hud-stats hud-right' },
            localControls,
            opts.back ? h('button', { class: 'seg-btn', onclick: () => opts.back!.go() }, opts.back.label) : null,
            h('button', { class: 'seg-btn', onclick: () => nav.go(statsScreen()) }, 'Statistik'),
            h('button', { class: 'seg-btn', onclick: () => nav.go(menuScreen) }, 'Menü'),
          ),
        ),
        h('div', { class: 'play-area' }, canvas, infoEl, playersEl, messageEl, resultsEl, toastEl),
        h('div', { class: 'arena-progress' }, timeEl, progress, totalEl, tickEl, overviewBtn),
        h(
          'footer',
          { class: 'help' },
          'Ziehen: verschieben · Mausrad/+/-: zoomen · Klick auf Kopf: folgen · Doppelklick/F: Übersicht · P/Leertaste: Pause · R: Richtung · Komma/Punkt: Tick zurück/vor · Pos1/Ende: Anfang/Ende · N Namen · M Ton · ESC Menü',
        ),
      ),
    );

    const renderer = new Renderer(canvas);
    const camera = new CameraController(canvas);
    camera.onFollowChange = () => renderPlayers();
    if (new URLSearchParams(location.search).has('debug')) {
      Object.defineProperty(window, '__snakeArena', { configurable: true, get: () => current?.state });
      Object.defineProperty(window, '__arenaReplay', { configurable: true, get: () => current?.replay });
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
    /** Replay rückwärts abspielen. */
    let reverse = false;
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
      if (!current || paused) return;
      const cur = current;
      if (reverse) {
        if (cur.kind !== 'replay' || cur.state.tick === 0) return;
        clock = new TickClock(
          cur.state.config.tickMs / settings.speed,
          () => true,
          () => doBackTick(cur),
        );
        clock.start();
        return;
      }
      if (cur.state.status !== 'running') return;
      // KI-Zeitbudget nach dem tatsächlichen Takt (ab dem nächsten Zug)
      if (cur.driver) cur.driver.tickMs = cur.state.config.tickMs / settings.speed;
      clock = new TickClock(
        cur.state.config.tickMs / settings.speed,
        () => !cur.driver || cur.driver.canTick,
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
        if (state.tick % KEYFRAME_EVERY === 0 && !cur.keyframes!.has(state.tick)) cur.keyframes!.set(state.tick, cloneState(state));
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
        const time = new Date().toISOString();
        const id = cur.id ?? gameId(cur.state.seed);
        const state = cur.state;
        const replay = cur.recorder?.build(id, time, state) ?? null;
        if (replay) cur.replay = replay;
        // KIs im Hintergrund abmelden und dann in die Statistik übernehmen – die Auswertung
        // erscheint sofort (das Abmelden kann bei einem hängenden Python-Worker Sekunden dauern)
        void cur.driver.finish(state).then(
          (bots) => recordLocalGame(buildRecord(id, time, state, bots), replay),
          () => recordLocalGame(buildRecord(id, time, state, new Map()), replay),
        );
      }
      if (cur !== current || closed) return;
      remember(cur);
      void updateNavButtons();
      updateHud();
      const replayView = stopsAtEnd(cur);
      const watchable = cur.replay ?? null;
      nextEl = null;
      const resultButtons = replayView
        ? [
            h('button', { class: 'btn', onclick: () => restartReplay() }, 'Nochmal'),
            h('button', { class: 'btn btn-primary', onclick: () => showNext(true) }, 'Nächstes ▶'),
          ]
        : watchable
          ? [h('button', { class: 'btn', onclick: () => watchReplay(watchable) }, 'Replay ansehen')]
          : [];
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
          replayView ? null : (nextEl = h('p', { class: 'arena-next' }, 'Nächstes Spiel gleich …')),
          resultButtons.length ? h('div', { class: 'panel-actions' }, ...resultButtons) : null,
        ),
      );
      resultsEl.classList.remove('hidden');
      scheduleNext();
    }

    /** Countdown bis zum nächsten Spiel im Ergebnis-Overlay. */
    let nextEl: HTMLElement | null = null;
    /** Zeitpunkt (performance.now()), zu dem das nächste Spiel startet; `null`: keins geplant. */
    let nextAt: number | null = null;

    function cancelNext() {
      clearTimeout(nextTimer);
      nextAt = null;
      updateCountdown();
    }

    function updateCountdown() {
      if (!nextEl) return;
      const text =
        nextAt !== null
          ? `Nächstes Spiel in ${Math.max(1, Math.ceil((nextAt - performance.now()) / 1000))} s`
          : paused
            ? 'Pausiert – weiter mit ▶ oder P'
            : 'Nächstes Spiel gleich …';
      if (nextEl.textContent !== text) nextEl.textContent = text;
    }

    /** Nach der Ergebnis-Pause weiter (nicht, solange pausiert ist). */
    function scheduleNext() {
      cancelNext();
      // Bewusst geöffnete Replays bleiben am Ende stehen (nochmal, weiterblättern)
      if (paused || (current && stopsAtEnd(current))) return;
      const delay = RESULT_PAUSE_MS / Math.sqrt(settings.speed);
      nextAt = performance.now() + delay;
      nextTimer = setTimeout(() => {
        nextAt = null;
        showNext(false);
      }, delay);
      updateCountdown();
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
      infoEl.replaceChildren(
        pos >= 0 ? `${cur.label} · ${pos + 1}/${list.length}` : cur.label,
        id ? ' · ' : '',
        id ? h('span', { class: 'info-id', title: 'Replay-ID – klicken zum Kopieren', onclick: () => copyId() }, `#${id}`) : '',
      );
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
      updateTransport();
      if (on) {
        clock?.stop();
        cancelNext();
        settleDisplay();
        return;
      }
      // Am Anfang angekommen: „weiter“ spielt wieder vorwärts
      if (reverse && current?.state.tick === 0) setReverse(false);
      else if (!reverse && current?.state.status === 'over') scheduleNext();
      else restartClock();
    }

    /** Abspielrichtung wechseln (nur Replays). */
    function setReverse(on: boolean) {
      const cur = current;
      if (on && cur?.kind !== 'replay') return;
      reverse = on;
      settleDisplay();
      if (on) {
        cancelNext();
        resultsEl.classList.add('hidden');
        renderer.particles.clear();
        if (paused) setPaused(false);
      }
      updateStepButtons();
      restartClock();
    }

    /** Ist das Replay am Ende angekommen? */
    const atEnd = (cur: Current) => cur.state.status === 'over' || cur.state.tick >= cur.opened!.ticks;

    /**
     * Abspielknöpfe wie am Kassettenrekorder: ▶ vorwärts, ◀ rückwärts; ein zweiter Druck auf die
     * gerade laufende Richtung pausiert. ▶ am Ende eines Replays spielt es nochmal ab.
     */
    function play(rev: boolean) {
      const cur = current;
      if (!cur) return;
      if (!paused && reverse === rev) {
        setPaused(true);
        return;
      }
      if (rev && (cur.kind !== 'replay' || cur.state.tick === 0)) return;
      if (!rev && cur.kind === 'replay' && atEnd(cur)) {
        restartReplay();
        return;
      }
      if (rev) setReverse(true);
      else {
        reverse = false;
        settleDisplay();
        if (paused) setPaused(false);
        else restartClock();
        updateStepButtons();
      }
    }

    /** Hervorhebung der Abspielknöpfe (läuft vorwärts, rückwärts oder pausiert). */
    function updateTransport() {
      pauseBtn.classList.toggle('active', paused);
      playBtn.classList.toggle('active', !paused && !reverse);
      reverseBtn.classList.toggle('active', !paused && reverse);
    }

    /** Sprung an Tick `t` (Fortschrittsbalken, Pos1/Ende): zeigt den Zustand sofort an. */
    function seekTo(t: number) {
      const cur = current;
      if (!cur || cur.kind !== 'replay') return;
      const target = Math.max(0, Math.min(cur.opened!.ticks, Math.round(t)));
      settleDisplay();
      if (target === cur.state.tick) return;
      clock?.stop();
      cancelNext();
      resultsEl.classList.add('hidden');
      renderer.particles.clear();
      cur.state = stateAt(cur, target);
      settleMotion(cur.state);
      camera.setState(cur.state);
      renderPlayers();
    }

    /** Nach dem Springen: am Ende das Ergebnis zeigen, sonst ggf. weiterlaufen lassen. */
    function seekDone(resume: boolean) {
      const cur = current;
      if (!cur || cur.kind !== 'replay') return;
      if (atEnd(cur)) {
        // Ergebnis zeigen; lief es vor dem Ziehen, geht es danach wie gewohnt weiter
        if (resume && paused) {
          paused = false;
          updateTransport();
        }
        void finishGame(cur, cur.state.status !== 'over');
      } else if (resume) setPaused(false);
      else if (!paused) restartClock();
    }

    /** Laufende Rückwärts-Animation beenden: den logischen Zustand ruhend zeigen. */
    function settleDisplay() {
      const cur = current;
      if (!cur?.display) return;
      cur.display = null;
      settleMotion(cur.state);
      camera.setState(cur.state);
    }

    /**
     * Zustand vor Tick `t` (Kopie). Rechnet den Abschnitt (`KEYFRAME_EVERY` Ticks) um `t` vom
     * letzten Zwischenstand aus nach und merkt ihn sich – beim Rückwärts-Abspielen und beim Ziehen
     * am Fortschrittsbalken kostet so jeder Tick nur etwa einen Schritt. Unterwegs entstehen neue
     * Zwischenstände, spätere Sprünge sind also schnell. Die Regeln sind deterministisch, das
     * Ergebnis ist exakt der frühere Zustand.
     */
    function stateAt(cur: Current, t: number): GameState {
      const opened = cur.opened!;
      const keyframes = cur.keyframes!;
      const seg = cur.segment;
      if (!seg || t < seg.start || t >= seg.start + seg.states.length) {
        const block = Math.floor(t / KEYFRAME_EVERY) * KEYFRAME_EVERY;
        let from = -1;
        for (const k of keyframes.keys()) if (k <= block && k > from) from = k;
        const state = cloneState(keyframes.get(from)!);
        const advance = () => {
          opened.prepare(state);
          step(state, opened.actionsAt(state.tick));
          if (state.tick % KEYFRAME_EVERY === 0 && !keyframes.has(state.tick)) keyframes.set(state.tick, cloneState(state));
        };
        while (state.tick < block) advance();
        const last = Math.min(block + KEYFRAME_EVERY - 1, opened.ticks);
        const states: GameState[] = [];
        for (;;) {
          states.push(cloneState(state));
          if (state.tick >= last) break;
          advance();
        }
        cur.segment = { start: block, states };
      }
      return cloneState(cur.segment!.states[t - cur.segment!.start]!);
    }

    /** Einen Tick rückwärts – der Schritt läuft dabei sichtbar rückwärts ab. */
    function doBackTick(cur: Current) {
      if (cur !== current || cur.kind !== 'replay') return;
      if (cur.state.tick === 0) {
        clock?.stop();
        if (!paused) setPaused(true);
        return;
      }
      const shown = cur.state;
      const before = stateAt(cur, shown.tick - 1);
      const aliveBefore = shown.snakes.map((s) => s.alive).join();
      markReverseTick(shown, before, shown.config.tickMs / settings.speed);
      cur.display = shown;
      cur.state = before;
      camera.setState(shown);
      cancelNext();
      resultsEl.classList.add('hidden');
      if (before.snakes.map((s) => s.alive).join() !== aliveBefore || before.snakes.length !== shown.snakes.length) renderPlayers();
    }

    /** Replay von Anfang an abspielen. */
    function restartReplay() {
      const cur = current;
      if (!cur || cur.kind !== 'replay') return;
      clock?.stop();
      cancelNext();
      cur.display = null;
      cur.state = cloneState(cur.keyframes!.get(0)!);
      resultsEl.classList.add('hidden');
      renderer.particles.clear();
      camera.setState(cur.state);
      settleMotion(cur.state);
      reverse = false;
      updateTransport();
      renderPlayers();
      updateStepButtons();
      if (paused) setPaused(false);
      else restartClock();
    }

    /** Bewusst ein Replay ansehen (Titel „Replay“, kein automatisches Weiter am Ende). */
    function watchReplay(replay: Replay, what?: string) {
      browsing = true;
      replaySession = true;
      void startNext(true, replay, what);
    }

    /**
     * Replay-Ansicht (aus Statistik, nach dem Spiel, Datei, „Replay ansehen“): Titel „Replay“,
     * kein Autoplay – jedes Replay bleibt am Ende stehen. Sonst KI-Arena: auch beim Blättern
     * durch gespeicherte Spiele geht es automatisch weiter.
     */
    let replaySession = !!opts.replay;
    const stopsAtEnd = (cur: Current) => replaySession && cur.kind === 'replay';

    /** Wird gerade bewusst ein Replay angesehen (und nicht die laufende KI-Arena)? */
    function inReplayMode(): boolean {
      return replaySession && current?.kind === 'replay';
    }

    /** „Tick 345 / 1200“ (im Live-Spiel ohne Gesamtzahl). */
    function updateTickLabel() {
      const cur = current;
      if (!cur) return;
      const tick = seeking ? Number(progress.value) : cur.state.tick;
      tickEl.textContent = cur.kind === 'replay' ? `Tick ${tick} / ${cur.opened!.ticks}` : `Tick ${tick}`;
    }

    /** Titel, Replay-ID, Spielerzahl, Fortschritt und Speichern-Button passend zum aktuellen Spiel. */
    function updateHud() {
      const replayMode = inReplayMode();
      titleEl.textContent = replayMode ? 'Replay' : 'KI-Arena';
      const id = currentId();
      idBtn.disabled = !id;
      idBtn.title = id ? `Replay-ID ${id} – klicken zum Kopieren` : 'Keine Replay-ID';
      // Spielerzahl gilt nur für die Live-Spiele der KI-Arena
      localControls.classList.toggle('hidden', settings.mode !== 'local' || replayMode);
      saveBtn.disabled = !(current?.replay || (current?.kind === 'live' && current.recorder?.valid));
      const cur = current;
      const seekable = cur?.kind === 'replay';
      progress.disabled = !seekable;
      progress.max = String(seekable ? cur.opened!.ticks : Math.max(1, cur?.state.tick ?? 1));
      totalEl.textContent = seekable ? formatTime(cur.opened!.ticks * cur.state.config.tickMs) : 'live';
      // Platz für die längste Angabe reservieren, damit nichts springt
      const digits = String(seekable ? cur.opened!.ticks : 99999).length;
      tickEl.style.minWidth = `${8 + 2 * digits}ch`; // „Tick “ + „ / “ + Ziffern
      updateTickLabel();
      void updateNavButtons();
    }

    /** Replay des aktuellen Spiels (bei Live-Spielen der bisherige Verlauf). */
    function currentReplay(): Replay | null {
      const cur = current;
      if (!cur) return null;
      if (cur.replay) return cur.replay;
      if (cur.kind !== 'live' || !cur.recorder || cur.recorder.length === 0) return null;
      return cur.recorder.build(cur.id ?? gameId(cur.state.seed), new Date().toISOString(), cur.state);
    }

    function saveCurrent() {
      const replay = currentReplay();
      if (replay) downloadReplay(replay);
    }

    async function loadFile() {
      try {
        const replay = await pickReplayFile();
        if (replay && !closed) watchReplay(replay, 'Replay-Datei');
      } catch (err) {
        showMessage(err instanceof Error ? err.message : String(err));
        setTimeout(() => showMessage(null), 5000);
      }
    }

    function copyId() {
      const id = currentId();
      if (!id) return;
      void navigator.clipboard?.writeText(id).then(
        () => {
          showToast(`ID ${id} kopiert`);
        },
        () => {},
      );
    }

    let toastTimer: ReturnType<typeof setTimeout> | undefined;
    /** Kurze Meldung oben im Spielfeld (z. B. „kopiert“). */
    function showToast(text: string) {
      clearTimeout(toastTimer);
      toastEl.textContent = text;
      toastEl.classList.remove('hidden');
      toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 1800);
    }

    /** Einen Tick zurück (nur Replays, pausiert); der Schritt läuft dabei sichtbar rückwärts ab. */
    function stepBack() {
      const cur = current;
      if (!cur || cur.kind !== 'replay') return;
      if (!paused) setPaused(true);
      settleDisplay();
      doBackTick(cur);
      updateStepButtons();
    }

    /** „‹ Tick“ gibt es bei allen Replays (auch während sie laufen); Live-Spiele lassen sich nicht zurückdrehen. */
    function updateStepButtons() {
      const replay = current?.kind === 'replay';
      backBtn.disabled = !replay;
      reverseBtn.disabled = !replay;
      reverseBtn.title = replay ? 'Rückwärts abspielen (R)' : 'Nur bei Replays – Live-Spiele lassen sich nicht rückwärts abspielen';
      backBtn.title = replay
        ? 'Einen Tick zurück (Komma)'
        : 'Nur bei Replays – Live-Spiele lassen sich nicht zurückdrehen (über „Vorheriges Spiel“ als Replay ansehen)';
      updateTransport();
    }

    /** Genau einen Tick weiter (pausiert dabei). Wartet kurz auf die KIs, damit sie wie im Spiel ziehen. */
    async function stepOnce() {
      if (!paused) setPaused(true);
      reverse = false;
      settleDisplay();
      const cur = current;
      if (!cur || cur.state.status !== 'running') {
        updateStepButtons();
        return;
      }
      const started = performance.now();
      while (cur.driver && !cur.driver.ready && performance.now() - started < 1000) {
        await new Promise((r) => setTimeout(r, 15));
      }
      if (cur === current && paused) {
        // Ausgangszustand für die Animation festhalten, dann wie im Spiel hingleiten
        settleMotion(cur.state);
        doTick(cur);
      }
      updateStepButtons();
    }

    /** Startet das nächste Spiel im aktuellen Modus. `force`: laufendes Spiel abbrechen. */
    async function startNext(force: boolean, replay?: Replay, what?: string) {
      const my = ++token;
      cancelNext();
      clock?.stop();
      if (current?.driver && (force || current.state.status === 'running')) void current.driver.finish(current.state);
      resultsEl.classList.add('hidden');
      let next: Current | null = null;
      try {
        if (replay) next = replayCurrent(replay, what ?? (settings.mode === 'global' ? 'Turnier-Replay' : 'Gespeichertes Spiel'));
        else if (pendingReplay) {
          const r = pendingReplay;
          pendingReplay = null;
          browsing = true;
          next = replayCurrent(r, opts.label ?? 'Replay aus der Statistik');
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
      reverse = false;
      gameNo++;
      renderer.particles.clear();
      camera.setState(next.state);
      infoEl.textContent = next.label;
      renderPlayers();
      void updateNavButtons();
      updateStepButtons();
      updateHud();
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
          keyframes: new Map([[0, cloneState(opened.state)]]),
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
        case 'KeyR':
          setReverse(!reverse);
          break;
        case 'Home':
          seekTo(0);
          seekDone(false);
          break;
        case 'End':
          if (current?.kind === 'replay') {
            seekTo(current.opened!.ticks);
            seekDone(false);
          }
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
        updateTickLabel();
        if (!seeking) {
          if (current.kind === 'live') progress.max = String(Math.max(1, current.state.tick));
          progress.value = String(current.state.tick);
        }
        music.setIntensity(gameIntensity(current.state));
        // Nitro-Anzeigen der Spielerliste
        const nitroMax = Math.max(1, current.state.timing.nitroMax);
        for (const el of playersEl.querySelectorAll<HTMLElement>('.arena-nitro-fill')) {
          const s = current.state.snakes[Number(el.dataset.id)];
          if (!s) continue;
          el.style.width = `${Math.round((s.alive ? s.nitro / nitroMax : 0) * 100)}%`;
          el.classList.toggle('active', s.alive && s.nitroActive);
        }
        renderer.render(current.display ?? current.state, {
          camera: camera.update(renderer.cssWidth, renderer.cssHeight, dt, now),
          showNames: prefs.showNames,
          glow: prefs.glow,
          time: now,
        });
      }
      if (nextAt !== null) updateCountdown();
      if (overviewBtn.disabled !== camera.isOverview) overviewBtn.disabled = camera.isOverview;
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    music.play('game');
    if (settings.mode === 'local') preloadPython(settings.maxPlayers);
    void startNext(true);

    return () => {
      closed = true;
      token++;
      cancelNext();
      clock?.stop();
      if (current?.driver) void current.driver.finish(current.state);
      cancelAnimationFrame(raf);
      music.play('menu');
      camera.dispose();
      stopNav();
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  };
}
