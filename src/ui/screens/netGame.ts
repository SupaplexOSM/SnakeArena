import { workerTimers } from '../../game/workerTimer';
import { leaveSession } from '../../net/active';
import type { NetSession } from '../../net/clientSession';
import { recordLocalGame } from '../../stats/localStore';
import { getActiveProfile, profileStatsId } from '../../stats/profiles';
import { buildRecord, gameId } from '../../stats/record';
import { ReplayRecorder } from '../../stats/replay';
import type { Replay } from '../../stats/types';
import { downloadReplay } from '../replayFiles';
import { CAUSE_TEXT, GameView } from '../gameView';
import type { Nav, Screen } from '../nav';
import { alertBanner, lobbyScreen } from './lobby';
import { multiplayerScreen } from './multiplayer';
import { COUNTDOWN_MS, PLAY_HELP } from './play';

/** Schon in die Statistik übernommene Spielstände (auch über Bildschirmwechsel hinweg). */
const recordedStates = new WeakSet<object>();

/**
 * Mehrspieler-Spiel. Der Host tickt das Spiel nach dem Countdown, Clients zeigen die empfangenen
 * Ticks an. Eingaben gehen über die Sitzung an den Host.
 */
export function netGameScreen(session: NetSession): Screen {
  return (root: HTMLElement, nav: Nav) => {
    const isHost = session.role === 'host';
    const view = new GameView(root, `${PLAY_HELP} · ESC Spiel verlassen`);
    const state = session.state;
    if (!state) {
      setTimeout(() => nav.go(lobbyScreen(session)), 0);
      return () => view.dispose();
    }
    view.setGame(state, session.mySnakeId);
    if (new URLSearchParams(location.search).has('debug')) {
      Object.defineProperty(window, '__netSession', { configurable: true, get: () => session });
    }

    // Countdown nur bei frischem Spielstart; spät Beigetretene steigen sofort ein
    let countdownUntil = state.tick === 0 ? performance.now() + COUNTDOWN_MS : 0;
    // Einstieg ins laufende Spiel: kein Countdown, eigene Schlange trotzdem hervorheben
    if (countdownUntil === 0) view.focusOwn();
    let goUntil = 0;
    let started = state.tick > 0;
    let deadShown = false;
    let confirmLeave = false;
    // Der Host startet per Timer, nicht über Animations-Frames: Die pausiert der Browser in
    // Hintergrund-Tabs, das Spiel würde dann für alle nicht beginnen.
    const timers = workerTimers();
    let runTimer: number | undefined;
    const scheduleRun = () => {
      timers.clear(runTimer);
      if (session.role === 'host') runTimer = timers.set(() => session.role === 'host' && session.run(), COUNTDOWN_MS);
    };
    if (!started) scheduleRun();

    if (isHost && session.role === 'host') {
      for (const issue of session.issues.splice(0)) view.showIssue(issue.message);
    }

    view.onFrame = (now) => {
      if (confirmLeave) return;
      if (!started && countdownUntil > 0) {
        const remaining = countdownUntil - now;
        if (remaining <= 0) {
          started = true;
          goUntil = now + 600;
          view.setCountdown('GO!');
        } else {
          view.setCountdown(String(Math.ceil(remaining / 1000)));
        }
      } else if (now > goUntil) {
        view.setCountdown(null);
      }
    };

    /** Jedes beendete Spiel einmal in die lokale Statistik (mit eigenem Profil). */
    // Replay-Aufnahme: nur wenn das Spiel ab Tick 0 mitverfolgt wird (nicht bei spätem Einstieg)
    let recorder: ReplayRecorder | null = new ReplayRecorder(state.tick);
    const recordOver = () => {
      const s = session.state;
      if (!s || s.status !== 'over' || recordedStates.has(s) || s.tick === 0) return;
      recordedStates.add(s);
      const profile = getActiveProfile();
      const humans = new Map<number, string>();
      const mine = session.mySnakeId !== null ? s.snakes[session.mySnakeId] : undefined;
      if (profile && mine && mine.name === profile.name) humans.set(mine.id, profileStatsId(profile.name));
      const id = gameId(s.seed);
      const time = new Date().toISOString();
      lastReplay = recorder?.build(id, time, s) ?? null;
      recordLocalGame(buildRecord(id, time, s, new Map(), new Map(), humans), lastReplay);
    };
    /** Replay des zuletzt beendeten Spiels (zum Speichern als Datei). */
    let lastReplay: Replay | null = null;
    const saveButton = () => {
      const replay = lastReplay;
      return replay ? [{ label: 'Replay speichern', onClick: () => downloadReplay(replay) }] : [];
    };

    const showOver = () => {
      recordOver();
      if (session.role === 'host') {
        view.showResults([
          ...saveButton(),
          { label: 'Spiel schließen', onClick: () => void leave() },
          { label: 'Zurück zur Lobby', onClick: () => session.backToLobby(), primary: true },
        ]);
      } else {
        view.showResults([...saveButton(), { label: 'Verlassen', onClick: () => void leave() }], 'Warte auf den Host …');
      }
    };

    const offs = [
      session.on('tick', (ev) => {
        if (session.lastTick) recorder?.record(session.lastTick);
        view.tickEvents(ev);
        const me = session.mySnakeId !== null ? session.state?.snakes[session.mySnakeId] : undefined;
        if (me && !me.alive && !deadShown && !ev.gameOver) {
          deadShown = true;
          view.setToast(`Game Over (${CAUSE_TEXT[me.deathCause!]}) · du schaust weiter zu`);
        }
        if (session.role === 'host') for (const issue of session.issues.splice(0)) view.showIssue(issue.message);
      }),
      session.on('snapshot', (s) => {
        recorder = null; // Neu synchronisiert: Aufnahme lückenhaft
        view.replaceState(s, session.mySnakeId);
      }),
      session.on('over', () => showOver()),
      session.on('info', (text) => view.showIssue(text, 4000)),
      session.on('back', () => nav.go(lobbyScreen(session))),
      session.on('start', (s) => {
        // Neues Spiel aus der Lobby, während dieser Bildschirm noch offen ist
        recorder = new ReplayRecorder(s.tick);
        view.setGame(s, session.mySnakeId);
        countdownUntil = performance.now() + COUNTDOWN_MS;
        started = false;
        deadShown = false;
        scheduleRun();
      }),
      session.on('closed', (reason) => {
        void leaveSession();
        nav.go(multiplayerScreen);
        setTimeout(() => alertBanner(reason), 0);
      }),
    ];

    async function leave() {
      await leaveSession();
      nav.go(multiplayerScreen);
    }

    const setConfirm = (on: boolean) => {
      confirmLeave = on;
      view.setPause(
        on,
        isHost
          ? 'Spiel für alle beenden? ENTER: Ja · ESC: Nein'
          : 'Spiel verlassen? ENTER: Ja · ESC: Nein',
        [
          { label: 'Nein', onClick: () => setConfirm(false) },
          { label: 'Ja', onClick: () => void leave(), primary: true },
        ],
      );
    };

    const onKey = (e: KeyboardEvent) => {
      if (confirmLeave) {
        // Per Pfeiltaste gewählter Button („Nein“) wird von Enter selbst ausgelöst
        if (e.code === 'Enter' && !(document.activeElement instanceof HTMLButtonElement)) void leave();
        else if (e.code === 'Escape') setConfirm(false);
        return;
      }
      if (e.code === 'Escape') {
        setConfirm(true);
        return;
      }
      if (e.repeat && !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) return;
      const me = session.mySnakeId !== null ? session.state?.snakes[session.mySnakeId] : undefined;
      if (me?.alive && session.state?.status === 'running' && session.localKey(e)) {
        e.preventDefault();
        return;
      }
      view.handleViewKey(e);
    };
    const onVisibility = () => {
      if (document.hidden && isHost) {
        view.showIssue('Hinweis: Im Hintergrund drosselt der Browser den Host – das Spiel läuft dann für alle langsamer.', 6000);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (session.localKey(e)) e.preventDefault();
    };
    // Fokus weg: keyup kommt nicht mehr an – alle Richtungen (und damit Nitro) und die Schusstaste loslassen
    const onBlur = () => {
      for (const code of ['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft', 'Space']) {
        session.localKey({ type: 'keyup', code, repeat: false } as KeyboardEvent);
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibility);

    if (state.status === 'over') showOver();

    return () => {
      timers.clear(runTimer);
      for (const off of offs) off();
      view.dispose();
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  };
}
