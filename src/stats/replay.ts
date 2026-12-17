import {
  ENGINE_VERSION,
  createGame,
  joinSnake,
  retireSnake,
  type Action,
  type Dir,
  type GameState,
  type PlayerInit,
  type Spawn,
  type Turn,
} from '../engine';
import type { Replay, ReplayEvent } from './types';

/**
 * Kodiert eine Aktion als ein Zeichen (Basis 36, '0'–'h'):
 * (Drehung + 1) + 3 * Schuss + 6 * Nitro (0 = beibehalten, 1 = ein, 2 = aus).
 */
export function encodeAction(a: Action | undefined): string {
  if (!a) return '-';
  const nitro = a.nitro === undefined ? 0 : a.nitro ? 1 : 2;
  return (a.turn + 1 + (a.shoot ? 3 : 0) + 6 * nitro).toString(36);
}

export function decodeAction(ch: string): Action | undefined {
  if (ch === '-' || ch === undefined) return undefined;
  const v = parseInt(ch, 36);
  const nitroCode = Math.floor(v / 6);
  const rest = v % 6;
  const action: Action = { turn: ((rest % 3) - 1) as Turn, shoot: rest >= 3 };
  if (nitroCode === 1) action.nitro = true;
  else if (nitroCode === 2) action.nitro = false;
  return action;
}

/** Erstellt ein Replay aus einem beendeten Spiel und den Aktionen aller Ticks (feste Spielerzahl). */
export function createReplay(id: string, time: string, state: GameState, actions: (Action | undefined)[][]): Replay {
  const rec = new ReplayRecorder(0);
  for (const tick of actions) rec.record(tick.map(encodeAction).join(''));
  return rec.build(id, time, state)!;
}

/** Ein Tick, wie ihn auch das Netzwerk überträgt: Aktionen plus Austritte/Beitritte davor. */
export interface RecordedTick {
  /** Ein Zeichen je Schlange (siehe `encodeAction`). */
  a: string;
  l?: number[];
  j?: { p: PlayerInit; s: Spawn }[];
}

/**
 * Zeichnet ein laufendes Spiel Tick für Tick auf. Nur gültig, wenn die Aufnahme bei Tick 0 begann
 * (z. B. nicht bei spätem Einstieg in ein Mehrspieler-Spiel).
 */
export class ReplayRecorder {
  private actions = '';
  private ticks = 0;
  private readonly events: ReplayEvent[] = [];
  private joined = 0;
  readonly valid: boolean;

  /** `startTick`: Tick des Spiels beim Beginn der Aufnahme. */
  constructor(startTick: number) {
    this.valid = startTick === 0;
  }

  /** Einen Tick aufzeichnen (Aktionen als Zeichenkette oder Liste). */
  record(tick: RecordedTick | string | (Action | undefined)[]): void {
    const t: RecordedTick = typeof tick === 'string' ? { a: tick } : Array.isArray(tick) ? { a: tick.map(encodeAction).join('') } : tick;
    if (t.l?.length || t.j?.length) {
      const ev: ReplayEvent = { t: this.ticks };
      if (t.l?.length) ev.leave = [...t.l];
      if (t.j?.length) {
        ev.join = t.j.map((j) => ({ p: { name: j.p.name, color: j.p.color, ai: j.p.aiId ?? 'human' }, s: { ...j.s } }));
        this.joined += t.j.length;
      }
      this.events.push(ev);
    }
    this.actions += t.a;
    this.ticks++;
  }

  get length(): number {
    return this.ticks;
  }

  /** Replay des (beendeten oder abgebrochenen) Spiels; `null`, wenn die Aufnahme unvollständig ist. */
  build(id: string, time: string, state: GameState): Replay | null {
    if (!this.valid || this.ticks === 0) return null;
    const initial = state.snakes.slice(0, state.snakes.length - this.joined);
    const replay: Replay = {
      id,
      time,
      engineVersion: ENGINE_VERSION,
      seed: state.seed,
      ticks: this.ticks,
      config: state.config,
      players: initial.map((s) => ({ ai: s.aiId ?? 'human', name: s.name, color: s.color })),
      actions: this.actions,
    };
    if (this.events.length) replay.events = this.events;
    return replay;
  }
}

export interface OpenedReplay {
  state: GameState;
  /** Aktionen für den Tick mit Index `tickIndex` (= `state.tick` vor dem Schritt). */
  actionsAt: (tickIndex: number) => (Action | undefined)[];
  /** Vor jedem Schritt genau einmal aufrufen: wendet Austritte/Beitritte dieses Ticks an. */
  prepare: (state: GameState) => void;
  /** Anzahl aufgezeichneter Ticks; danach endet das Replay (ggf. vorzeitig). */
  ticks: number;
}

/**
 * Spielt ein Replay ab: liefert den Startzustand, die Aktionen je Tick und die Austritte/Beitritte.
 * Wirft, wenn die Regel-Version nicht passt.
 */
export function openReplay(replay: Replay): OpenedReplay {
  if (replay.engineVersion !== ENGINE_VERSION) {
    throw new Error(`Replay ${replay.id} stammt von Regel-Version ${replay.engineVersion}, aktuell ist ${ENGINE_VERSION}`);
  }
  const toInit = (p: { ai: string; name: string; color: string }) => ({ name: p.name, color: p.color, kind: 'ai' as const, aiId: p.ai });
  const state = createGame(replay.config, replay.players.map(toInit), replay.seed);
  const byTick = new Map((replay.events ?? []).map((e) => [e.t, e]));
  // Startposition jedes Ticks in `actions` (die Spielerzahl kann sich durch Beitritte ändern)
  const offsets = new Int32Array(replay.ticks + 1);
  let width = replay.players.length;
  for (let t = 0; t < replay.ticks; t++) {
    width += byTick.get(t)?.join?.length ?? 0;
    offsets[t + 1] = offsets[t]! + width;
  }
  return {
    state,
    ticks: replay.ticks,
    actionsAt: (t) => {
      const from = offsets[t] ?? replay.actions.length;
      const to = offsets[t + 1] ?? from;
      return Array.from({ length: to - from }, (_, i) => decodeAction(replay.actions[from + i]!));
    },
    prepare: (st) => {
      const ev = byTick.get(st.tick);
      if (!ev) return;
      for (const id of ev.leave ?? []) retireSnake(st, id);
      for (const j of ev.join ?? []) joinSnake(st, toInit(j.p), { x: j.s.x, y: j.s.y, dir: j.s.dir as Dir });
    },
  };
}

/** Dateiname für ein gespeichertes Replay. */
export function replayFileName(replay: Replay): string {
  return `snake-arena-replay-${replay.id.replace(/[^\w-]/g, '_')}.json`;
}

/** Replay als Datei-Inhalt (dasselbe Format wie die Turnier-Replays unter `replays/<id>.json`). */
export function serializeReplay(replay: Replay): string {
  return JSON.stringify(replay);
}

/**
 * Liest eine Replay-Datei und prüft ihren Aufbau. Wirft mit verständlicher Meldung, wenn es kein
 * Replay ist oder es von einer anderen Regel-Version stammt.
 */
export function parseReplay(text: string): Replay {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('Die Datei ist kein gültiges JSON.');
  }
  const r = data as Partial<Replay> | null;
  const ok =
    !!r &&
    typeof r === 'object' &&
    typeof r.id === 'string' &&
    typeof r.time === 'string' &&
    typeof r.engineVersion === 'number' &&
    typeof r.seed === 'number' &&
    typeof r.ticks === 'number' &&
    r.ticks > 0 &&
    !!r.config &&
    typeof r.config === 'object' &&
    Array.isArray(r.players) &&
    r.players.every((p) => p && typeof p.name === 'string' && typeof p.color === 'string' && typeof p.ai === 'string') &&
    typeof r.actions === 'string' &&
    (r.events === undefined || Array.isArray(r.events));
  if (!ok) throw new Error('Die Datei enthält kein Snake-Arena-Replay.');
  const replay = r as Replay;
  if (replay.engineVersion !== ENGINE_VERSION) {
    throw new Error(`Replay ${replay.id} stammt von Regel-Version ${replay.engineVersion}, aktuell ist ${ENGINE_VERSION} – es lässt sich nicht mehr abspielen.`);
  }
  return replay;
}
