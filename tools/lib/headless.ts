import { readFileSync } from 'node:fs';
import path from 'node:path';
import { decodeAction, encodeGameInfo, encodeState, type RawActionResult } from '../../src/ai/protocol';
import {
  computeResults,
  createGame,
  step,
  type Action,
  type GameConfig,
  type GameState,
  type Placement,
} from '../../src/engine';
import { AIS_DIR, PythonProcess } from './pythonHost';

export interface HeadlessPlayer {
  /** Dateiname ohne `.py` in `ais/`. */
  aiId: string;
  name?: string;
  color?: string;
}

export interface BotReport {
  id: number;
  aiId: string;
  name: string;
  errors: number;
  lastError: string | null;
  avgMs: number;
  slowTicks: number;
}

export interface HeadlessResult {
  state: GameState;
  placements: Placement[];
  bots: BotReport[];
  /** Aufgezeichnete Aktionen pro Tick (Index = Tick - 1), für Replays. */
  actions: Action[][];
}

export function loadAiSource(aiId: string): string {
  return readFileSync(path.join(AIS_DIR, `${aiId}.py`), 'utf8');
}

/**
 * Spielt ein komplettes Spiel ohne Darstellung mit Python-KIs (CPython).
 * Läuft so schnell, wie die KIs rechnen.
 */
export async function playHeadless(
  py: PythonProcess,
  config: Partial<GameConfig>,
  players: HeadlessPlayer[],
  seed: number,
  opts: { timeLimitMs?: number; handleBase?: number } = {},
): Promise<HeadlessResult> {
  const state = createGame(
    config,
    players.map((p) => ({
      name: p.name ?? p.aiId.toUpperCase(),
      color: p.color ?? '#39ff14',
      kind: 'ai',
      aiId: p.aiId,
    })),
    seed,
  );
  const base = opts.handleBase ?? 0;
  const info = encodeGameInfo(state);
  const handles = players.map((_, i) => base + i);

  for (let i = 0; i < players.length; i++) {
    const loaded = await py.request<{ ok: boolean; name?: string; error?: string }>({
      cmd: 'load',
      handle: handles[i],
      source: loadAiSource(players[i]!.aiId),
      name: players[i]!.aiId,
    });
    if (!loaded.ok) throw new Error(`KI ${players[i]!.aiId} konnte nicht geladen werden: ${loaded.error}`);
    if (!players[i]!.name && loaded.name) state.snakes[i]!.name = loaded.name;
    await py.request({ cmd: 'start', handle: handles[i], me: i, info });
  }

  const actions: Action[][] = [];
  while (state.status === 'running') {
    const alive = handles.filter((_, i) => state.snakes[i]!.alive);
    const reply = await py.request<{ actions: Record<string, RawActionResult> }>({
      cmd: 'tick',
      state: encodeState(state),
      handles: alive,
      time_limit_ms: opts.timeLimitMs ?? 200,
    });
    const tickActions = state.snakes.map((_, i) => decodeAction(reply.actions[String(handles[i])]));
    actions.push(tickActions);
    step(state, tickActions);
  }

  const placements = computeResults(state);
  const bots: BotReport[] = [];
  for (let i = 0; i < players.length; i++) {
    const p = placements.find((pl) => pl.id === i)!;
    const r = await py.request<{ errors: number; last_error: string | null; avg_ms: number; slow_ticks: number }>({
      cmd: 'end',
      handle: handles[i],
      result: { rank: p.rank, win_percent: p.winPercent, survived_ticks: p.survivedTicks },
    });
    await py.request({ cmd: 'unload', handle: handles[i] });
    bots.push({
      id: i,
      aiId: players[i]!.aiId,
      name: state.snakes[i]!.name,
      errors: r.errors,
      lastError: r.last_error,
      avgMs: r.avg_ms,
      slowTicks: r.slow_ticks,
    });
  }
  return { state, placements, bots, actions };
}
