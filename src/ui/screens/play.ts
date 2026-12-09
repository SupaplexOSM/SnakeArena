import { AiDriver } from '../../ai/driver';
import {
  EXTRA_TYPES,
  applyExtra,
  createGame,
  randomSeed,
  step,
  type Action,
  type GameConfig,
  type GameState,
  type PlayerInit,
} from '../../engine';
import { KeyboardInput } from '../../game/input';
import { recordLocalGame } from '../../stats/localStore';
import { getActiveProfile, profileStatsId } from '../../stats/profiles';
import { buildRecord, gameId } from '../../stats/record';
import { TickClock } from '../../game/tickClock';
import { CAUSE_TEXT, GameView } from '../gameView';
import type { Nav, Screen } from '../nav';
import { menuScreen } from './menu';

export interface PlayOptions {
  config: GameConfig;
  players: PlayerInit[];
  humanId: number;
  onExit: () => void;
}

type Phase = 'loading' | 'countdown' | 'running' | 'paused' | 'over';

export const COUNTDOWN_MS = 3000;

export const PLAY_HELP =
  'Pfeile/WASD lenken · Fahrtrichtung erneut: Nitro an/aus, Gegenrichtung: aus · Leertaste schießen · Maus: Ansicht ziehen/zoomen, Klick auf Kopf folgt · K eigene Schlange/Übersicht · F Übersicht · N Namen · M Ton';

/** Lokales Spiel: ein Mensch (Tastatur) plus KIs. */
export function playScreen(opts: PlayOptions): Screen {
  return (root: HTMLElement, nav: Nav) => {
    const view = new GameView(root, `${PLAY_HELP} · P Pause · ESC Menü`);
    const debug = new URLSearchParams(location.search).has('debug');
    let state: GameState;
    let input: KeyboardInput;
    let driver: AiDriver | null = null;
    let clock: TickClock | null = null;
    /** Längstes Warten auf KI-Antworten, bevor ein Tick ohne sie läuft. */
    const AI_WAIT_MS = 1000;
    let gameToken = 0;
    let closed = false;
    let phase: Phase = 'loading';
    let phaseStart = 0;
    let humanDeadShown = false;
    /** Ist das aktuelle Spiel schon in der Statistik? */
    let recorded = true;
    if (debug) {
      // Spielzustand für die Browser-Konsole
      Object.defineProperty(window, '__snakeArena', { configurable: true, get: () => state });
      Object.defineProperty(window, '__snakeArenaDriver', { configurable: true, get: () => driver });
      Object.defineProperty(window, '__arenaCamera', { configurable: true, get: () => view.camera });
    }

    /**
     * Spiel in die lokale Statistik übernehmen: am Spielende oder beim Abbruch nach dem eigenen
     * Ausscheiden (dann ist das eigene Ergebnis schon endgültig; Überlebende werden nicht gewertet).
     */
    function finishAndRecord() {
      const d = driver;
      driver = null;
      const done = d ? d.finish(state) : Promise.resolve(new Map());
      if (recorded || !state || state.tick === 0) return;
      if (state.status !== 'over' && state.snakes[opts.humanId]!.alive) return;
      recorded = true;
      const profile = getActiveProfile();
      const humans = new Map<number, string>();
      if (profile && state.snakes[opts.humanId]!.name === profile.name) humans.set(opts.humanId, profileStatsId(profile.name));
      const snapshot = state;
      const time = new Date().toISOString();
      void done.then((bots) => recordLocalGame(buildRecord(gameId(snapshot.seed), time, snapshot, bots, new Map(), humans)));
    }

    async function newGame() {
      const token = ++gameToken;
      clock?.stop();
      finishAndRecord();
      state = createGame(opts.config, opts.players, randomSeed());
      input = new KeyboardInput(() => state.snakes[opts.humanId]!.dir);
      phase = 'loading';
      humanDeadShown = false;
      recorded = false;
      view.setGame(state, opts.humanId);
      view.setCountdown('Lade KIs …', true);

      let created: AiDriver;
      try {
        created = await AiDriver.create(state, (text) => {
          if (token === gameToken) view.setCountdown(text, true);
        });
      } catch (err) {
        if (token !== gameToken || closed) return;
        view.showIssue(`KIs konnten nicht geladen werden: ${err instanceof Error ? err.message : err}`);
        created = AiDriver.builtinOnly(state);
      }
      if (token !== gameToken || closed) {
        void created.finish(state);
        return;
      }
      driver = created;
      flushIssues();
      driver.onReady = () => clock?.poke();
      driver.request(state);
      clock = new TickClock(
        state.config.tickMs,
        () => !driver || driver.ready || performance.now() - driver.requestedAt >= AI_WAIT_MS,
        () => {
          if (phase === 'running') doTick();
        },
      );
      phase = 'countdown';
      phaseStart = performance.now();
    }

    function flushIssues() {
      if (!driver) return;
      for (const issue of driver.issues) view.showIssue(issue.message);
      driver.issues = [];
    }

    function doTick() {
      const aiActions = driver ? driver.actions(state) : new Map<number, Action>();
      const actions: (Action | undefined)[] = state.snakes.map((s) => {
        if (!s.alive) return undefined;
        if (s.id === opts.humanId) return input.nextAction(s.dir, s.nitroActive);
        return aiActions.get(s.id);
      });
      const ev = step(state, actions);
      if (!ev.gameOver) driver?.request(state);
      flushIssues();
      view.tickEvents(ev);
      const me = state.snakes[opts.humanId]!;
      if (!me.alive && !humanDeadShown && !ev.gameOver) {
        humanDeadShown = true;
        view.setToast(`Game Over (${CAUSE_TEXT[me.deathCause!]}) · ENTER: neu · ESC: Menü`);
      }
      if (ev.gameOver) showGameOver();
    }

    function showGameOver() {
      phase = 'over';
      clock?.stop();
      finishAndRecord();
      view.showResults([
        { label: 'Einstellungen', onClick: () => opts.onExit() },
        { label: 'Menü', onClick: () => nav.go(menuScreen) },
        { label: 'Nochmal', onClick: () => void newGame(), primary: true },
      ]);
    }

    function setPaused(paused: boolean) {
      if (phase === 'over' || phase === 'countdown' || phase === 'loading') return;
      phase = paused ? 'paused' : 'running';
      if (paused) clock?.stop();
      else clock?.start();
      view.setPause(paused);
    }

    view.onFrame = (now) => {
      if (phase === 'countdown') {
        const remaining = COUNTDOWN_MS - (now - phaseStart);
        if (remaining <= 0) {
          phase = 'running';
          phaseStart = now;
          clock?.start();
          view.setCountdown('GO!');
        } else {
          view.setCountdown(String(Math.ceil(remaining / 1000)));
        }
      } else if (phase !== 'loading' && (phase !== 'running' || now - phaseStart > 600)) {
        view.setCountdown(null);
      }
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.repeat && !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) return;
      if (phase === 'running' || phase === 'countdown') {
        if (input.handleKey(e)) {
          e.preventDefault();
          return;
        }
      }
      if (debug && /^Digit[1-3]$/.test(e.code) && state.snakes[opts.humanId]!.alive) {
        applyExtra(state, state.snakes[opts.humanId]!, EXTRA_TYPES[Number(e.code.slice(5)) - 1]!);
        return;
      }
      if (view.handleViewKey(e)) return;
      switch (e.code) {
        case 'KeyP':
          setPaused(phase === 'running');
          break;
        case 'Escape':
          if (phase === 'running') setPaused(true);
          else if (phase === 'paused' || phase === 'over' || phase === 'loading' || !state.snakes[opts.humanId]!.alive)
            nav.go(menuScreen);
          break;
        case 'Enter':
          if (phase !== 'over' && phase !== 'loading' && !state.snakes[opts.humanId]!.alive) void newGame();
          break;
      }
    };
    const onVisibility = () => {
      if (document.hidden && phase === 'running') setPaused(true);
    };

    void newGame();
    window.addEventListener('keydown', onKey);
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      closed = true;
      gameToken++;
      clock?.stop();
      finishAndRecord();
      view.dispose();
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  };
}
