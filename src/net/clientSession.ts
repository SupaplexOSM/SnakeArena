import {
  joinSnake,
  restoreSnapshot,
  retireSnake,
  stateHash,
  step,
  type GameState,
} from '../engine';
import { toKeyEvent } from '../game/input';
import { decodeAction } from '../stats/replay';
import { Emitter } from './emitter';
import type { SessionEvents } from './hostSession';
import {
  CH,
  type LobbyState,
  type PlayerPrefs,
  type RejectMsg,
  type SnapMsg,
  type StartMsg,
  type TickMsg,
} from './protocol';
import type { NetRoom } from './transport';

/**
 * Teilnehmer eines Mehrspieler-Spiels: schickt Tastendrücke an den Host und rechnet das Spiel
 * anhand der empfangenen Ticks mit derselben Engine exakt nach.
 */
export class ClientSession extends Emitter<SessionEvents> {
  readonly role = 'client' as const;
  lobby: LobbyState | null = null;
  state: GameState | null = null;
  /** Zuletzt angewendeter Tick (Aktionen, Beitritte, Austritte) – für Replays. */
  lastTick: TickMsg | null = null;
  mySnakeId: number | null = null;
  /** Anzahl erkannter Abweichungen (für Tests und Diagnose) */
  resyncs = 0;
  /** Grund, falls die Verbindung beendet wurde (Ablehnung, Host weg …) */
  closedReason: string | null = null;

  private buffer: TickMsg[] = [];
  private awaitingSnap = false;
  private closed = false;
  private helloSent = false;

  constructor(
    readonly room: NetRoom,
    readonly hostId: string,
    private prefs: PlayerPrefs,
  ) {
    super();
    const fromHost = <T>(fn: (data: T) => void) => (data: unknown, from: string) => {
      if (from === this.hostId && !this.closed) fn(data as T);
    };
    room.on(CH.lobby, fromHost<LobbyState>((l) => this.onLobby(l)));
    room.on(CH.start, fromHost<StartMsg>((m) => this.onStart(m)));
    room.on(CH.snap, fromHost<SnapMsg>((m) => this.onSnap(m)));
    room.on(CH.tick, fromHost<TickMsg>((m) => this.onTick(m)));
    room.on(CH.reject, fromHost<RejectMsg>((m) => this.fail(m.reason)));
    room.on(CH.bye, fromHost(() => this.fail('Der Host hat das Spiel beendet.')));
    room.onPeerJoin((peerId) => {
      if (peerId === this.hostId) this.sendHello();
    });
    room.onPeerLeave((peerId) => {
      if (peerId === this.hostId) this.fail('Die Verbindung zum Host ist abgebrochen.');
    });
    if (room.peers().includes(hostId)) this.sendHello();
  }

  get isHost(): boolean {
    return false;
  }

  private sendHello(): void {
    if (this.helloSent) return;
    this.helloSent = true;
    this.room.send(CH.hello, this.prefs, this.hostId);
  }

  setPrefs(prefs: PlayerPrefs): void {
    this.prefs = prefs;
    this.room.send(CH.prefs, prefs, this.hostId);
  }

  /** Eigene Eingabe an den Host. Gibt `true` zurück, wenn es eine Steuertaste war. */
  localKey(e: KeyboardEvent): boolean {
    const ev = toKeyEvent(e);
    if (!ev) return false;
    if (this.state?.status === 'running') this.room.send(CH.key, ev, this.hostId);
    return true;
  }

  private onLobby(lobby: LobbyState): void {
    const wasRunning = this.lobby?.status === 'running';
    this.lobby = lobby;
    this.emit('lobby', lobby);
    if (wasRunning && lobby.status === 'lobby') {
      this.state = null;
      this.mySnakeId = null;
      this.buffer = [];
      this.emit('back');
    }
  }

  private onStart(msg: StartMsg): void {
    this.state = restoreSnapshot(msg.snap);
    this.mySnakeId = msg.map[this.room.selfId] ?? null;
    this.buffer = [];
    this.awaitingSnap = false;
    this.emit('start', this.state);
  }

  private onSnap(msg: SnapMsg): void {
    const firstState = this.state === null;
    this.state = restoreSnapshot(msg.snap);
    if (msg.me !== undefined) this.mySnakeId = msg.me;
    this.awaitingSnap = false;
    const pending = this.buffer.filter((t) => t.t > this.state!.tick).sort((a, b) => a.t - b.t);
    this.buffer = [];
    if (firstState) this.emit('start', this.state);
    else this.emit('snapshot', this.state);
    for (const t of pending) this.onTick(t);
  }

  private requestResync(): void {
    if (this.awaitingSnap) return;
    this.awaitingSnap = true;
    this.resyncs++;
    this.room.send(CH.resync, {}, this.hostId);
  }

  private onTick(msg: TickMsg): void {
    const state = this.state;
    if (!state || this.awaitingSnap) {
      this.buffer.push(msg);
      return;
    }
    if (msg.t <= state.tick) return; // schon bekannt
    if (msg.t !== state.tick + 1) {
      // Lücke – sollte bei geordneten Kanälen nicht vorkommen; sicherheitshalber neu synchronisieren
      this.buffer.push(msg);
      this.requestResync();
      return;
    }
    for (const id of msg.l ?? []) retireSnake(state, id);
    for (const j of msg.j ?? []) joinSnake(state, j.p, j.s);
    const actions = state.snakes.map((_, i) => decodeAction(msg.a[i] ?? '-'));
    const ev = step(state, actions);
    this.lastTick = msg;
    this.emit('tick', ev);
    if (msg.h !== undefined && stateHash(state) !== msg.h) {
      this.requestResync();
      return;
    }
    if (ev.gameOver) this.emit('over', state);
  }

  private fail(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.closedReason = reason;
    void this.room.leave();
    this.emit('closed', reason);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.room.leave();
  }
}

export type NetSession = import('./hostSession').HostSession | ClientSession;
