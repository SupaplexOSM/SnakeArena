import { AiDriver } from '../../ai/driver';
import {
  ITEM_TYPES,
  applyItem,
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
import { ReplayRecorder } from '../../stats/replay';
import type { Replay } from '../../stats/types';
import { TickClock } from '../../game/tickClock';
import { CAUSE_TEXT, GameView } from '../gameView';
import type { Nav, Screen } from '../nav';
import { portraitBlocked } from '../touchControls';
import { arenaScreen } from './arena';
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
  'Pfeile/WASD lenken · Fahrtrichtung halten: Nitro · Leertaste schießen · Maus: Ansicht ziehen/zoomen, Klick auf Kopf folgt · K eigene Schlange/Übersicht · F Übersicht · N Namen · M Ton';

export const SPLIT_HELP =
  'Spieler 1: WASD lenken, linke Umschalttaste schießen · Spieler 2: Pfeile lenken, rechte Umschalttaste schießen · Fahrtrichtung halten: Nitro · K Verfolgen/Übersicht · N Namen · M Ton';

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
    /** Aufzeichnung fürs Replay in der Statistik. */
    let recorder: ReplayRecorder | null = null;
    /** Replay des zuletzt beendeten Spiels (für den Replay-Button im Ergebnis). */
    let lastReplay: Replay | null = null;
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
      const id = gameId(snapshot.seed);
      const replay = recorder?.build(id, time, snapshot) ?? null;
      lastReplay = replay;
      void done.then((bots) => recordLocalGame(buildRecord(id, time, snapshot, bots, new Map(), humans), replay));
    }

    async function newGame() {
      const token = ++gameToken;
      clock?.stop();
      finishAndRecord();
      state = createGame(opts.config, opts.players, randomSeed());
      recorder = new ReplayRecorder(state.tick);
      inputs = opts.humanIds.map((id, i) => new KeyboardInput(() => state.snakes[id]!.dir, split ? SPLIT_KEYS[i] : SOLO_KEYS));
      phase = 'loading';
      countdownLeft = null;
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
      recorder?.record(actions);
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
      lastReplay = null;
      finishAndRecord();
      const replay = lastReplay;
      view.showResults([
        { label: 'Einstellungen', onClick: () => opts.onExit() },
        { label: 'Menü', onClick: () => nav.go(menuScreen) },
        ...(replay
          ? [
              {
                label: 'Replay',
                onClick: () =>
                  nav.go(
                    arenaScreen({
                      replay,
                      source: 'local',
                      label: 'Letztes Spiel',
                      back: { label: 'Nochmal spielen', go: () => nav.go(playScreen(opts)) },
                    }),
                  ),
              },
            ]
          : []),
        { label: 'Nochmal', onClick: () => void newGame(), primary: true },
      ]);
    }

    /** Restzeit des Countdowns, wenn während des Countdowns pausiert wurde. */
    let countdownLeft: number | null = null;

    /** Pause – auch während des Countdowns (der danach an derselben Stelle weiterläuft). */
    function setPaused(paused: boolean) {
      if (phase === 'over' || phase === 'loading') return;
      if (paused) {
        if (phase === 'countdown') countdownLeft = Math.max(0, COUNTDOWN_MS - (performance.now() - phaseStart));
        else if (phase !== 'running') return;
        phase = 'paused';
        clock?.stop();
        inputs.forEach((input) => input.releaseKeys());
      } else {
        if (phase !== 'paused') return;
        if (countdownLeft !== null) {
          phase = 'countdown';
          phaseStart = performance.now() - (COUNTDOWN_MS - countdownLeft);
          countdownLeft = null;
        } else {
          phase = 'running';
          clock?.start();
        }
      }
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
        // Nur lebende Menschen steuern – sonst bliebe z. B. Ziffernblock-Enter (Schuss von Spieler 2) für „neu“ blockiert
        if (inputs.some((input, i) => state.snakes[opts.humanIds[i]!]!.alive && input.handleKey(e))) {
          e.preventDefault();
          return;
        }
      }
      // Tab ist im Splitscreen eine Schusstaste und darf auch sonst nicht den Fokus wandern lassen
      if (split && e.code === 'Tab' && phase !== 'over') e.preventDefault();
      if (debug && humanId !== null && /^Digit[1-9]$/.test(e.code) && Number(e.code.slice(5)) <= ITEM_TYPES.length && state.snakes[humanId]!.alive) {
        recorder = null; // Eingriff von außen: Replay wäre nicht mehr reproduzierbar
        applyItem(state, state.snakes[humanId]!, ITEM_TYPES[Number(e.code.slice(5)) - 1]!);
        return;
      }
      if (view.handleViewKey(e)) return;
      switch (e.code) {
        case 'KeyP':
          setPaused(phase === 'running' || phase === 'countdown');
          break;
        case 'Escape':
          if (phase === 'running' || phase === 'countdown') setPaused(true);
          else if (phase === 'paused' || phase === 'over' || phase === 'loading' || (!spectate && !humansAlive()))
            nav.go(menuScreen);
          break;
        case 'Enter':
          if (!spectate && phase !== 'over' && phase !== 'loading' && !humansAlive() && !(document.activeElement instanceof HTMLButtonElement)) void newGame();
          break;
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (inputs.some((input) => input.handleKeyUp(e))) e.preventDefault();
    };
    // Fenster verliert den Fokus: keyup kommt dann nicht mehr an – alle Tasten (und Nitro) loslassen
    const onBlur = () => inputs.forEach((input) => input.releaseKeys());
    const onVisibility = () => {
      if (document.hidden && (phase === 'running' || phase === 'countdown')) setPaused(true);
    };
    const portrait = window.matchMedia('(orientation: portrait)');
    const onOrientation = () => {
      if (portraitBlocked() && phase === 'running') setPaused(true);
    };

    void newGame();
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibility);
    portrait.addEventListener('change', onOrientation);

    return () => {
      closed = true;
      gameToken++;
      clock?.stop();
      finishAndRecord();
      view.dispose();
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibility);
      portrait.removeEventListener('change', onOrientation);
    };
  };
}
