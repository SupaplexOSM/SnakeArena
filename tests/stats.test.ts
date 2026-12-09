import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Rng, step } from '../src/engine';
import { addGame, emptyAggregate, ranking, summarize, type AggregateFile } from '../src/stats/aggregate';
import { decodeAction, encodeAction, openReplay } from '../src/stats/replay';
import type { GameRecord, PlayerRecord, Replay } from '../src/stats/types';
import { pickPlayers, runTournament } from '../tools/lib/tournament';

function player(ai: string, rank: number, winPercent: number, survivedTicks: number, extra: Partial<PlayerRecord> = {}): PlayerRecord {
  return {
    ai,
    name: ai.toUpperCase(),
    color: '#fff',
    rank,
    winPercent,
    survivedTicks,
    deathTick: winPercent === 100 ? null : survivedTicks,
    deathCause: winPercent === 100 ? null : 'trail',
    killerAi: null,
    shots: 2,
    kills: 0,
    segmentsDestroyed: 1,
    extras: { triple: 1, shield: 0, heavy: 0 },
    errors: 0,
    avgMs: 2,
    ...extra,
  };
}

function game(players: PlayerRecord[], ticks = 100, time = '2026-12-09T10:00:00.000Z'): GameRecord {
  return { id: time, time, engineVersion: 1, seed: 1, ticks, config: {} as GameRecord['config'], players };
}

describe('Statistik-Aggregat', () => {
  it('summiert Spiele pro KI', () => {
    const agg = emptyAggregate();
    addGame(agg, game([player('a', 1, 100, 100, { kills: 2, heavyKills: 1 }), player('b', 2, 50, 80), player('c', 3, 0, 20)]));
    addGame(agg, game([player('a', 2, 0, 50), player('b', 1, 100, 100)], 100, '2026-12-10T10:00:00.000Z'));

    expect(agg.totalGames).toBe(2);
    const a = agg.ais.a!;
    expect(a.games).toBe(2);
    expect(a.wins).toBe(1);
    expect(summarize(a).avgWinPercent).toBe(50);
    expect(summarize(a).avgSurvivedFraction).toBeCloseTo(0.75);
    expect(a.placements['3']).toEqual([1, 0, 0]);
    expect(a.placements['2']).toEqual([0, 1]);
    expect(a.histogram[10]).toBe(1);
    expect(a.histogram[0]).toBe(1);
    expect(a.survived).toBe(1);
    expect(a.deathCauses.trail).toBe(1);
    expect(a.extras.triple).toBe(2);
    expect(a.kills).toBe(2);
    expect(a.heavyKills).toBe(1);
    expect(summarize(a).heavyKillsPerGame).toBe(0.5);
    expect(a.versus.b).toEqual({ games: 2, ahead: 1, behind: 1, tied: 0 });
    expect(a.versus.c).toEqual({ games: 1, ahead: 1, behind: 0, tied: 0 });
    expect(Object.keys(a.daily)).toEqual(['2026-12-09', '2026-12-10']);
    expect(ranking(agg).map((s) => s.id)).toEqual(['b', 'a', 'c']);
  });

  it('wertet Menschen nicht und zählt gleiche KIs nicht gegeneinander', () => {
    const agg = emptyAggregate();
    addGame(agg, game([player('human', 1, 100, 100), player('a', 2, 50, 50), player('a', 3, 0, 10)]));
    expect(agg.ais.human).toBeUndefined();
    expect(agg.ais.a!.games).toBe(2);
    expect(agg.ais.a!.versus).toEqual({});
  });
});

describe('Matchmaking', () => {
  it('wählt 2–4 Spieler, ohne Doppelte, solange genug KIs da sind', () => {
    const rng = new Rng(1);
    const agg = emptyAggregate();
    for (let i = 0; i < 200; i++) {
      const p = pickPlayers(rng, ['a', 'b', 'c', 'd', 'e'], agg, 2, 4);
      expect(p.length).toBeGreaterThanOrEqual(2);
      expect(p.length).toBeLessThanOrEqual(4);
      expect(new Set(p).size).toBe(p.length);
    }
  });

  it('füllt mit Doppelten auf, wenn es weniger KIs als Plätze gibt', () => {
    const p = pickPlayers(new Rng(2), ['a', 'b'], emptyAggregate(), 4, 4);
    expect(p).toHaveLength(4);
  });

  it('bevorzugt KIs mit wenigen Spielen', () => {
    const agg: AggregateFile = emptyAggregate();
    addGame(agg, game(Array.from({ length: 1 }, () => player('alt', 1, 100, 10))));
    agg.ais.alt!.games = 10_000;
    const rng = new Rng(3);
    let neu = 0;
    for (let i = 0; i < 500; i++) if (pickPlayers(rng, ['alt', 'neu', 'x'], agg, 2, 2).includes('neu')) neu++;
    expect(neu).toBeGreaterThan(450);
  });
});

describe('Replays', () => {
  it('kodiert Aktionen in einem Zeichen', () => {
    for (const turn of [-1, 0, 1] as const) {
      for (const shoot of [false, true]) {
        expect(decodeAction(encodeAction({ turn, shoot }))).toEqual({ turn, shoot });
      }
    }
    expect(encodeAction(undefined)).toBe('-');
    expect(decodeAction('-')).toBeUndefined();
  });
});

describe('Turnier-Runner', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'snake-arena-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('spielt Spiele, schreibt Statistik und abspielbare Replays und schreibt fort', async () => {
    const first = await runTournament({ dataDir: dir, maxGames: 4, workers: 2, keepReplays: 3 });
    expect(first.games).toBe(4);
    const agg = JSON.parse(readFileSync(path.join(dir, 'aggregate.json'), 'utf8')) as AggregateFile;
    expect(agg.totalGames).toBe(4);
    const index = JSON.parse(readFileSync(path.join(dir, 'replays', 'index.json'), 'utf8')) as { id: string }[];
    expect(index).toHaveLength(3);
    expect(readdirSync(path.join(dir, 'replays')).sort()).toEqual(
      [...index.map((r) => `${r.id}.json`), 'index.json'].sort(),
    );

    // Replay nachspielen und mit dem Protokoll vergleichen
    const recent = JSON.parse(readFileSync(path.join(dir, 'recent.json'), 'utf8')) as GameRecord[];
    const replay = JSON.parse(readFileSync(path.join(dir, 'replays', `${index[0]!.id}.json`), 'utf8')) as Replay;
    const record = recent.find((r) => r.id === replay.id)!;
    const { state, actionsAt } = openReplay(replay);
    for (let t = 0; t < replay.ticks; t++) step(state, actionsAt(t));
    expect(state.status).toBe('over');
    expect(state.tick).toBe(record.ticks);
    expect(state.snakes.map((s) => s.deathTick)).toEqual(record.players.map((p) => p.deathTick));

    await runTournament({ dataDir: dir, maxGames: 2, workers: 1 });
    const agg2 = JSON.parse(readFileSync(path.join(dir, 'aggregate.json'), 'utf8')) as AggregateFile;
    expect(agg2.totalGames).toBe(6);
    const runs = JSON.parse(readFileSync(path.join(dir, 'runs.json'), 'utf8')) as unknown[];
    expect(runs).toHaveLength(2);
  }, 120_000);
});
