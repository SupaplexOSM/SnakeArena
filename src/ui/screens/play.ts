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
import { KeyboardInput, SOLO_KEYS, SPLIT_KEYS } from '../../game/input';
import { recordLocalGame } from '../../stats/localStore';
import { profileStatsId } from '../../stats/profiles';
import { buildRecord, gameId } from '../../stats/record';
import { TickClock } from '../../game/tickClock';
import { CAUSE_TEXT, GameView } from '../gameView';
import type { Nav, Screen } from '../nav';
import { portraitBlocked } from '../touchControls';
import { menuScreen } from './menu';

export interface PlayOptions {
  config: GameConfig;
  players: PlayerInit[];
  /** Menschliche Spieler am Rechner (1, oder 2 im Splitscreen). */
  humanIds: number[];
  /** Profilname je menschlichem Spieler (`null` = Gast, ohne Statistik). */
  profiles: (string | null)[];
  onExit: () => void;
}

type Phase = 'loading' | 'countdown' | 'running' | 'paused' | 'over';

export const COUNTDOWN_MS = 3000;

export const PLAY_HELP =
  'Pfeile/WASD lenken · Fahrtrichtung erneut: Nitro an/aus, Gegenrichtung: aus · Leertaste schießen · Maus: Ansicht ziehen/zoomen, Klick auf Kopf folgt · K eigene Schlange/Übersicht · F Übersicht · N Namen · M Ton';

export const SPLIT_HELP =
  'Spieler 1: WASD lenken, linke Umschalttaste/Tab schießen · Spieler 2: Pfeile lenken, Ziffernblock 0/rechte Umschalttaste schießen · Fahrtrichtung erneut: Nitro · K Verfolgen/Übersicht · N Namen · M Ton';

export const SPECTATE_HELP =
  'Nur KIs · Maus: Ansicht ziehen/zoomen, Klick auf Kopf folgt · F Übersicht · N Namen · M Ton';

/** Lokales Spiel: ein Mensch (oder zwei im Splitscreen) per Tastatur plus KIs – oder nur KIs. */
export function playScreen(opts: PlayOptions): Screen {
  return (root: HTMLElement, nav: Nav) => {
    const split = opts.humanIds.length > 1;
    /** Keine Menschen: nur KIs spielen, man schaut zu. */
    const spectate = opts.humanIds.length === 0;
    const humanId = opts.humanIds[0] ?? null;
    const help = spectate ? SPECTATE_HELP : split ? SPLIT_HELP : PLAY_HELP;
    const view = new GameView(root, `${help} · P Pause · ESC Menü`);
    const debug = new URLSearchParams(location.search).has('debug');
    let state: GameState;
    let inputs: KeyboardInput[] = [];
    let driver: AiDriver | null = null;
    let clock: TickClock | null = null;
    /** Längstes Warten auf KI-Antworten, bevor ein Tick ohne sie läuft. */
    const AI_WAIT_MS = 1000;
    let gameToken = 0;
    let closed = false;
    let phase: Phase = 'loading';
    let phaseStart = 0;
    let humanDeadShown = false;
    /** Menschen, deren Ausscheiden schon gemeldet wurde (Splitscreen). */
    let deadReported = new Set<number>();
    const humansAlive = () => opts.humanIds.some((id) => state.snakes[id]!.alive);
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
      // Zuschauen: nur vollständige Spiele zählen; sonst erst, wenn das eigene Ergebnis feststeht
      if (state.status !== 'over' && (spectate || humansAlive())) return;
      recorded = true;
      const humans = new Map<number, string>();
      opts.humanIds.forEach((id, i) => {
        const profile = opts.profiles[i];
        if (profile) humans.set(id, profileStatsId(profile));
      });
      const snapshot = state;
      const time = new Date().toISOString();
      void done.then((bots) => recordLocalGame(buildRecord(gameId(snapshot.seed), time, snapshot, bots, new Map(), humans)));
    }

    async function newGame() {
      const token = ++gameToken;
      clock?.stop();
      finishAndRecord();
      state = createGame(opts.config, opts.players, randomSeed());
      inputs = opts.humanIds.map((id, i) => new KeyboardInput(() => state.snakes[id]!.dir, split ? SPLIT_KEYS[i] : SOLO_KEYS));
      phase = 'loading';
      humanDeadShown = false;
      deadReported = new Set();
      recorded = false;
      view.setGame(state, humanId, split ? opts.humanIds[1]! : null);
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
        const human = opts.humanIds.indexOf(s.id);
        if (human >= 0) return inputs[human]!.nextAction(s.dir, s.nitroActive);
        return aiActions.get(s.id);
      });
      const ev = step(state, actions);
      if (!ev.gameOver) driver?.request(state);
      flushIssues();
      view.tickEvents(ev);
      if (split) {
        for (const d of ev.deaths) {
          if (!opts.humanIds.includes(d.id) || deadReported.has(d.id)) continue;
          deadReported.add(d.id);
          if (!ev.gameOver) view.showIssue(`${state.snakes[d.id]!.name} ist raus (${CAUSE_TEXT[d.cause]})`, 4000);
        }
      }
      if (!spectate && !humansAlive() && !humanDeadShown && !ev.gameOver) {
        humanDeadShown = true;
        const me = state.snakes[humanId!]!;
        view.setToast(`${split ? 'Game Over' : `Game Over (${CAUSE_TEXT[me.deathCause!]})`} · ENTER: neu · ESC: Menü`, [
          { label: 'Menü', onClick: () => nav.go(menuScreen) },
          { label: 'Neu', onClick: () => void newGame(), primary: true },
        ]);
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
      view.setPause(paused, undefined, [
        { label: 'Menü', onClick: () => nav.go(menuScreen) },
        { label: 'Weiter', onClick: () => setPaused(false), primary: true },
      ]);
    }

    view.onFrame = (now) => {
      if (phase === 'countdown') {
        // Touch-Gerät im Hochformat: Countdown anhalten, bis es gedreht ist
        if (portraitBlocked()) phaseStart = now;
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
        if (inputs.some((input) => input.handleKey(e))) {
          e.preventDefault();
          return;
        }
      }
      // Tab ist im Splitscreen eine Schusstaste und darf auch sonst nicht den Fokus wandern lassen
      if (split && e.code === 'Tab' && phase !== 'over') e.preventDefault();
      if (debug && humanId !== null && /^Digit[1-3]$/.test(e.code) && state.snakes[humanId]!.alive) {
        applyExtra(state, state.snakes[humanId]!, EXTRA_TYPES[Number(e.code.slice(5)) - 1]!);
        return;
      }
      if (view.handleViewKey(e)) return;
      switch (e.code) {
        case 'KeyP':
          setPaused(phase === 'running');
          break;
        case 'Escape':
          if (phase === 'running') setPaused(true);
          else if (phase === 'paused' || phase === 'over' || phase === 'loading' || (!spectate && !humansAlive()))
            nav.go(menuScreen);
          break;
        case 'Enter':
          if (!spectate && phase !== 'over' && phase !== 'loading' && !humansAlive()) void newGame();
          break;
      }
    };
    const onVisibility = () => {
      if (document.hidden && phase === 'running') setPaused(true);
    };
    const portrait = window.matchMedia('(orientation: portrait)');
    const onOrientation = () => {
      if (portraitBlocked() && phase === 'running') setPaused(true);
    };

    void newGame();
    window.addEventListener('keydown', onKey);
    document.addEventListener('visibilitychange', onVisibility);
    portrait.addEventListener('change', onOrientation);

    return () => {
      closed = true;
      gameToken++;
      clock?.stop();
      finishAndRecord();
      view.dispose();
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', onVisibility);
      portrait.removeEventListener('change', onOrientation);
    };
  };
}
