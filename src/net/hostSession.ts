import { AiDriver, type AiIssue } from '../ai/driver';
import { DEFAULT_AI_ID, displayNames, findAi } from '../ai/registry';
import {
  createGame,
  findJoinSpawn,
  joinSnake,
  LIMITS,
  normalizeConfig,
  randomSeed,
  retireSnake,
  stateHash,
  step,
  takeSnapshot,
  type Action,
  type GameConfig,
  type GameState,
  type PlayerInit,
  type TickEvents,
} from '../engine';
import { KeyboardInput, toKeyEvent } from '../game/input';
import { TickClock } from '../game/tickClock';
import { workerTimers } from '../game/workerTimer';
import { encodeAction } from '../stats/replay';
import { freeColor } from '../ui/colors';
import type { GameDirectory } from './directory';
import { Emitter } from './emitter';
import {
  CH,
  HASH_EVERY,
  type DirectoryEntry,
  type KeyMsg,
  type LobbySlot,
  type LobbyState,
  type PlayerPrefs,
  type SnapMsg,
  type StartMsg,
  type TickMsg,
} from './protocol';
import type { NetRoom } from './transport';

export type SessionEvents = {
  lobby: [LobbyState];
  start: [GameState];
  tick: [TickEvents];
  /** Neuer Zustand ohne Tick (Snapshot, z. B. nach Laufzeitbeitritt) */
  snapshot: [GameState];
  over: [GameState];
  back: [];
  info: [string];
  closed: [string];
};

const AI_WAIT_MS = 1000;
const MAX_SNAKES = 16;

let slotCounter = 0;
const newSlotId = () => `s${Date.now().toString(36)}${(slotCounter++).toString(36)}`;

/**
 * Host eines Mehrspieler-Spiels: verwaltet die Lobby, rechnet das Spiel (inkl. KIs) und
 * verteilt pro Tick die Aktionen aller Schlangen an die Clients.
 */
export class HostSession extends Emitter<SessionEvents> {
  readonly role = 'host' as const;
  lobby: LobbyState;
  state: GameState | null = null;
  /** Zuletzt angewendeter Tick (Aktionen, Beitritte, Austritte) – für Replays. */
  lastTick: TickMsg | null = null;
  mySnakeId: number | null = null;

  private readonly inputs = new Map<string, KeyboardInput>(); // Peer-ID -> Eingabe
  private readonly peerSnake = new Map<string, number>();
  private pendingJoins: { peerId: string; player: PlayerInit }[] = [];
  private pendingLeaves: number[] = [];
  private driver: AiDriver | null = null;
  private clock: TickClock | null = null;
  private closed = false;
  /** Für Tests: Ticks nur manuell über `tickNow()` */
  manualTicks = false;
  issues: AiIssue[] = [];

  constructor(
    readonly room: NetRoom,
    private readonly directory: GameDirectory | null,
    me: PlayerPrefs,
    config: Partial<GameConfig>,
    gameId: string,
  ) {
    super();
    const name = this.cleanName(me.name);
    this.lobby = {
      gameId,
      title: `${name}s Spiel`,
      config: normalizeConfig(config),
      status: 'lobby',
      slots: [{ slotId: newSlotId(), kind: 'human', peerId: room.selfId, host: true, name, color: me.color }],
    };

    room.on(CH.hello, (data, from) => this.onHello(data as PlayerPrefs, from));
    room.on(CH.prefs, (data, from) => this.onPrefs(data as PlayerPrefs, from));
    room.on(CH.key, (data, from) => this.inputs.get(from)?.apply(data as KeyMsg));
    room.on(CH.resync, (_d, from) => this.sendSnapshot(from));
    room.onPeerLeave((peerId) => this.onLeave(peerId));
    directory?.announce(() => this.entry());
  }

  get isHost(): boolean {
    return true;
  }

  // --- Lobby -------------------------------------------------------------------

  private entry(): DirectoryEntry {
    return {
      id: this.lobby.gameId,
      hostPeer: this.room.selfId,
      title: this.lobby.title,
      host: this.lobby.slots[0]!.name,
      players: this.lobby.slots.length,
      max: this.lobby.config.maxPlayers,
      status: this.lobby.status,
      lateJoin: this.lobby.config.lateJoin,
      width: this.lobby.config.width,
      height: this.lobby.config.height,
    };
  }

  private broadcastLobby(): void {
    this.room.send(CH.lobby, this.lobby);
    this.emit('lobby', this.lobby);
  }

  private usedColors(except?: string): string[] {
    return this.lobby.slots.filter((s) => s.slotId !== except).map((s) => s.color);
  }

  private uniqueColor(wish: string, exceptSlot?: string): string {
    const used = this.usedColors(exceptSlot);
    return used.includes(wish) ? freeColor(used) : wish;
  }

  private cleanName(name: unknown): string {
    const n = String(name ?? '').toUpperCase().replace(/\s+/g, ' ').trim().slice(0, 12);
    return n || 'SPIELER';
  }

  private onHello(prefs: PlayerPrefs, peerId: string): void {
    if (this.closed) return;
    const existing = this.lobby.slots.find((s) => s.peerId === peerId);
    if (existing) {
      this.room.send(CH.lobby, this.lobby, peerId);
      return;
    }
    const name = this.cleanName(prefs?.name);
    const running = this.lobby.status === 'running';
    if (this.lobby.slots.length >= this.lobby.config.maxPlayers) {
      this.room.send(CH.reject, { reason: 'Das Spiel ist voll.' }, peerId);
      return;
    }
    if (running && !this.lobby.config.lateJoin) {
      this.room.send(CH.reject, { reason: 'Das Spiel läuft bereits (kein Laufzeitbeitritt).' }, peerId);
      return;
    }
    if (running && (this.state?.snakes.length ?? 0) + this.pendingJoins.length >= MAX_SNAKES) {
      this.room.send(CH.reject, { reason: 'Keine freien Plätze mehr.' }, peerId);
      return;
    }
    const slot: LobbySlot = {
      slotId: newSlotId(),
      kind: 'human',
      peerId,
      name,
      color: this.uniqueColor(String(prefs?.color ?? '#39ff14')),
    };
    this.lobby.slots.push(slot);
    this.inputs.set(peerId, new KeyboardInput(() => this.snakeOf(peerId)?.dir ?? 0));
    if (running) {
      this.pendingJoins.push({ peerId, player: { name: slot.name, color: slot.color, kind: 'human' } });
      this.emit('info', `${slot.name} steigt ins laufende Spiel ein`);
    } else {
      this.emit('info', `${slot.name} ist beigetreten`);
    }
    this.broadcastLobby();
  }

  private onPrefs(prefs: PlayerPrefs, peerId: string): void {
    const slot = this.lobby.slots.find((s) => s.peerId === peerId);
    if (!slot || this.lobby.status !== 'lobby') return;
    slot.name = this.cleanName(prefs?.name);
    slot.color = this.uniqueColor(String(prefs?.color ?? slot.color), slot.slotId);
    this.broadcastLobby();
  }

  private onLeave(peerId: string): void {
    const slot = this.lobby.slots.find((s) => s.peerId === peerId);
    if (!slot) return;
    this.lobby.slots = this.lobby.slots.filter((s) => s !== slot);
    this.inputs.delete(peerId);
    this.pendingJoins = this.pendingJoins.filter((j) => j.peerId !== peerId);
    const snakeId = this.peerSnake.get(peerId);
    if (snakeId !== undefined && this.state?.status === 'running') this.pendingLeaves.push(snakeId);
    this.peerSnake.delete(peerId);
    this.emit('info', `${slot.name} hat das Spiel verlassen`);
    this.broadcastLobby();
  }

  /** Eigene Anzeige-Einstellungen (Name, Farbe) ändern. */
  setPrefs(prefs: PlayerPrefs): void {
    const me = this.lobby.slots[0]!;
    me.name = this.cleanName(prefs.name);
    me.color = this.uniqueColor(prefs.color, me.slotId);
    this.lobby.title = `${me.name}s Spiel`;
    this.broadcastLobby();
  }

  setConfig(partial: Partial<GameConfig>): void {
    if (this.lobby.status !== 'lobby') return;
    const config = normalizeConfig({ ...this.lobby.config, ...partial });
    config.maxPlayers = Math.max(config.maxPlayers, this.lobby.slots.length);
    this.lobby.config = config;
    this.broadcastLobby();
  }

  /**
   * Anzahl der Plätze (= max. Spielerzahl) ändern. Fallen dabei besetzte Plätze weg, werden die
   * hintersten Spieler bzw. KIs aus dem Spiel genommen; der Host (Platz 1) bleibt immer.
   */
  setMaxPlayers(n: number): void {
    if (this.lobby.status !== 'lobby') return;
    const max = Math.round(Math.min(LIMITS.maxPlayers.max, Math.max(LIMITS.maxPlayers.min, n)));
    for (const slot of this.lobby.slots.slice(max)) {
      if (slot.host) continue;
      if (slot.kind === 'human' && slot.peerId) {
        this.room.send(CH.reject, { reason: 'Der Host hat die Spielerzahl verringert.' }, slot.peerId);
        this.inputs.delete(slot.peerId);
      }
    }
    this.lobby.slots = this.lobby.slots.filter((s, i) => i < max || s.host);
    this.lobby.config = { ...this.lobby.config, maxPlayers: Math.max(max, this.lobby.slots.length) };
    this.renameAis();
    this.broadcastLobby();
  }

  addAi(aiId = DEFAULT_AI_ID, color?: string): void {
    if (this.lobby.status !== 'lobby' || this.lobby.slots.length >= this.lobby.config.maxPlayers) return;
    const def = findAi(aiId) ?? findAi(DEFAULT_AI_ID);
    if (!def) return;
    const slotColor = color ? this.uniqueColor(color) : freeColor(this.usedColors());
    this.lobby.slots.push({ slotId: newSlotId(), kind: 'ai', aiId: def.id, name: def.name, color: slotColor });
    this.renameAis();
    this.broadcastLobby();
  }

  setAi(slotId: string, aiId: string): void {
    const slot = this.lobby.slots.find((s) => s.slotId === slotId && s.kind === 'ai');
    const def = findAi(aiId);
    if (!slot || !def || this.lobby.status !== 'lobby') return;
    slot.aiId = def.id;
    this.renameAis();
    this.broadcastLobby();
  }

  /** Farbe eines KI-Platzes ändern (Menschen wählen ihre Farbe selbst). */
  setSlotColor(slotId: string, color: string): void {
    const slot = this.lobby.slots.find((s) => s.slotId === slotId && s.kind === 'ai');
    if (!slot || this.lobby.status !== 'lobby') return;
    slot.color = this.uniqueColor(color, slot.slotId);
    this.broadcastLobby();
  }

  removeSlot(slotId: string): void {
    if (this.lobby.status !== 'lobby') return;
    const slot = this.lobby.slots.find((s) => s.slotId === slotId);
    if (!slot || slot.host) return;
    if (slot.kind === 'human' && slot.peerId) {
      this.room.send(CH.reject, { reason: 'Der Host hat dich aus dem Spiel entfernt.' }, slot.peerId);
      this.inputs.delete(slot.peerId);
    }
    this.lobby.slots = this.lobby.slots.filter((s) => s !== slot);
    this.renameAis();
    this.broadcastLobby();
  }

  private renameAis(): void {
    const ais = this.lobby.slots.filter((s) => s.kind === 'ai');
    const names = displayNames(ais.map((s) => findAi(s.aiId!) ?? { id: s.aiId!, name: s.name, author: '', kind: 'builtin', origin: 'builtin' }));
    ais.forEach((s, i) => (s.name = names[i]!));
  }

  // --- Spiel -----------------------------------------------------------------

  private snakeOf(peerId: string) {
    const id = this.peerSnake.get(peerId);
    return id === undefined ? undefined : this.state?.snakes[id];
  }

  /**
   * Startet das Spiel: lädt die KIs, verteilt den Startzustand. Danach läuft auf allen Geräten
   * der Countdown; anschließend `run()` aufrufen.
   */
  async start(onStatus: (text: string) => void = () => {}): Promise<void> {
    if (this.lobby.status !== 'lobby') return;
    const slots = this.lobby.slots;
    const players: PlayerInit[] = slots.map((s) => ({
      name: s.name,
      color: s.color,
      kind: s.kind,
      aiId: s.kind === 'ai' ? s.aiId : undefined,
    }));
    const state = createGame(this.lobby.config, players, randomSeed());
    this.peerSnake.clear();
    this.inputs.clear();
    slots.forEach((s, i) => {
      if (s.peerId) {
        this.peerSnake.set(s.peerId, i);
        this.inputs.set(s.peerId, new KeyboardInput(() => this.state?.snakes[i]?.dir ?? 0));
      }
    });
    this.pendingJoins = [];
    this.pendingLeaves = [];
    this.lobby.status = 'running';
    this.state = state;
    this.mySnakeId = this.peerSnake.get(this.room.selfId) ?? null;

    try {
      this.driver = await AiDriver.create(state, onStatus);
    } catch (err) {
      this.emit('info', `KIs konnten nicht geladen werden: ${err instanceof Error ? err.message : err}`);
      this.driver = AiDriver.builtinOnly(state);
    }
    this.issues.push(...this.driver.issues);
    this.driver.issues = [];
    if (this.closed || this.state !== state) return;
    this.driver.request(state);

    const map: Record<string, number> = {};
    for (const [peer, id] of this.peerSnake) map[peer] = id;
    this.room.send(CH.start, { snap: takeSnapshot(state), map } satisfies StartMsg);
    this.broadcastLobby();
    this.emit('start', state);
  }

  /** Tickt das Spiel im eingestellten Takt (nach dem Countdown aufrufen). */
  run(): void {
    const state = this.state;
    if (!state || this.manualTicks) return;
    const driver = this.driver;
    this.clock?.stop();
    this.clock = new TickClock(
      state.config.tickMs,
      () => !driver || driver.ready || performance.now() - driver.requestedAt >= AI_WAIT_MS,
      () => this.tickNow(),
      typeof Worker !== 'undefined' ? workerTimers() : undefined,
    );
    if (driver) driver.onReady = () => this.clock?.poke();
    this.clock.start();
  }

  /** Eingabe des Hosts selbst. Gibt `true` zurück, wenn es eine Steuertaste war. */
  localKey(e: KeyboardEvent): boolean {
    const ev = toKeyEvent(e);
    if (!ev) return false;
    this.inputs.get(this.room.selfId)?.apply(ev);
    return true;
  }

  /** Ein Spieltick (wird von der Uhr aufgerufen; in Tests auch direkt). */
  tickNow(): TickEvents | null {
    const state = this.state;
    if (!state || state.status !== 'running') return null;
    const msg: TickMsg = { t: 0, a: '' };

    // Gegangene Spieler und Laufzeitbeitritte – vor dem Schritt, bei allen in gleicher Reihenfolge
    if (this.pendingLeaves.length) {
      for (const id of this.pendingLeaves) retireSnake(state, id);
      msg.l = this.pendingLeaves;
      this.pendingLeaves = [];
    }
    const newPeers: string[] = [];
    if (this.pendingJoins.length) {
      msg.j = [];
      for (const join of this.pendingJoins) {
        if (state.snakes.length >= MAX_SNAKES) continue;
        const spawn = findJoinSpawn(state, randomSeed());
        const snake = joinSnake(state, join.player, spawn);
        this.peerSnake.set(join.peerId, snake.id);
        msg.j.push({ p: join.player, s: spawn });
        newPeers.push(join.peerId);
      }
      this.pendingJoins = [];
    }

    const ai = this.driver ? this.driver.actions(state) : new Map<number, Action>();
    const peerOf = new Map<number, string>();
    for (const [peer, id] of this.peerSnake) peerOf.set(id, peer);
    const actions: (Action | undefined)[] = state.snakes.map((s) => {
      if (!s.alive) return undefined;
      if (s.kind === 'ai') return ai.get(s.id);
      const peer = peerOf.get(s.id);
      return peer ? this.inputs.get(peer)?.nextAction(s.dir, s.nitroActive) : undefined;
    });
    const ev = step(state, actions);
    this.issues.push(...(this.driver?.issues ?? []));
    if (this.driver) this.driver.issues = [];

    msg.t = state.tick;
    msg.a = actions.map(encodeAction).join('');
    if (state.tick % HASH_EVERY === 0) msg.h = stateHash(state);
    this.room.send(CH.tick, msg);
    for (const peer of newPeers) this.sendSnapshot(peer);

    if (ev.gameOver) {
      this.clock?.stop();
      if (this.driver) void this.driver.finish(state);
    } else {
      this.driver?.request(state);
    }
    this.lastTick = msg;
    this.emit('tick', ev);
    if (ev.gameOver) this.emit('over', state);
    return ev;
  }

  private sendSnapshot(peerId: string): void {
    if (!this.state) return;
    this.room.send(CH.snap, { snap: takeSnapshot(this.state), me: this.peerSnake.get(peerId) ?? null } satisfies SnapMsg, peerId);
  }

  /** Nach Spielende (oder Abbruch) alle zurück in die Lobby. */
  backToLobby(): void {
    this.clock?.stop();
    if (this.driver && this.state) void this.driver.finish(this.state);
    this.driver = null;
    this.state = null;
    this.mySnakeId = null;
    this.lobby.status = 'lobby';
    this.broadcastLobby();
    this.emit('back');
  }

  /** Spiel schließen: alle Clients werden informiert. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.clock?.stop();
    if (this.driver && this.state) void this.driver.finish(this.state);
    this.room.send(CH.bye, {});
    this.directory?.stopAnnouncing();
    await new Promise((r) => setTimeout(r, 50));
    await this.room.leave();
    // Kein 'closed' an sich selbst: Der Host hat das Spiel ja gerade bewusst verlassen; sonst
    // würde die noch offene Ansicht einen überflüssigen Hinweis „Spiel beendet“ einblenden.
  }
}
