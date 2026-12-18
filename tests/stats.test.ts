import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Rng, cloneState, createGame, findJoinSpawn, joinSnake, restoreSnapshot, retireSnake, stateHash, step, takeSnapshot, type PlayerInit } from '../src/engine';
import { addGame, emptyAggregate, ranking, summarize, type AggregateFile } from '../src/stats/aggregate';
import { emptyFilter, matchesFilter, winnersOf } from '../src/stats/gameFilter';
import { decodeAction, encodeAction, openReplay, parseReplay, replayFileName, ReplayRecorder, serializeReplay } from '../src/stats/replay';
import type { GameRecord, PlayerRecord, Replay } from '../src/stats/types';
import { pickPlayers, runTournament } from '../tools/lib/tournament';
import { TrainingBot } from '../src/ai/builtin/trainingBot';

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
    items: { triple: 1, shield: 0, heavy: 0, rapid: 0 },
    errors: 0,
    avgMs: 2,
    ...extra,
  };
}

function game(players: PlayerRecord[], ticks = 100, time = '2026-12-09T10:00:00.000Z'): GameRecord {
  return { id: time, time, engineVersion: 1, seed: 1, ticks, config: {} as GameRecord['config'], players };
}

describe('Statistik-Aggregat', () => {
  it('mittelt die Rechenzeit pro Zug und die Nutzung des Zeitbudgets', () => {
    const agg = emptyAggregate();
    // ältere Daten ohne Züge: Mittel der Spiel-Mittelwerte
    addGame(agg, game([player('a', 1, 100, 100, { avgMs: 4 })]));
    expect(summarize(agg.ais.a!).avgMs).toBe(4);
    expect(summarize(agg.ais.a!).budgetShare).toBeNull();
    // neue Daten: nach Zügen gewichtet (100 Züge à 2 ms, 300 Züge à 6 ms => 5 ms)
    addGame(agg, game([player('a', 1, 100, 100, { avgMs: 2, moves: 100, avgBudgetMs: 20 })]));
    addGame(agg, game([player('a', 1, 100, 100, { avgMs: 6, moves: 300, avgBudgetMs: 12 })]));
    const m = summarize(agg.ais.a!);
    expect(m.avgMs).toBe(5);
    // (0,1 · 100 + 0,5 · 300) / 400
    expect(m.budgetShare).toBeCloseTo(0.4);
  });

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
    expect(a.items.triple).toBe(2);
    expect(a.kills).toBe(2);
    expect(a.heavyKills).toBe(1);
    expect(summarize(a).heavyKillsPerGame).toBe(0.5);
    expect(a.versus.b).toEqual({ games: 2, ahead: 1, behind: 1, tied: 0 });
    expect(a.versus.c).toEqual({ games: 1, ahead: 1, behind: 0, tied: 0 });
    expect(Object.keys(a.daily)).toEqual(['2026-12-09', '2026-12-10']);
    expect(ranking(agg).map((s) => s.id)).toEqual(['b', 'a', 'c']);
  });

  it('zählt Timeouts, Fehler und das Ausscheiden danach', () => {
    const agg = emptyAggregate();
    addGame(agg, game([player('a', 1, 100, 100, { timeouts: 3, errors: 1 }), player('b', 2, 0, 40, { timeouts: 1, fallbackDeath: 'timeout' })]));
    addGame(agg, game([player('a', 2, 0, 30, { errors: 2, fallbackDeath: 'error' }), player('b', 1, 100, 100)]));
    const a = agg.ais.a!;
    const b = agg.ais.b!;
    expect(a.timeouts).toBe(3);
    expect(a.errors).toBe(3);
    expect(a.timeoutDeaths).toBe(0);
    expect(a.errorDeaths).toBe(1);
    expect(a.deathCauses.trail).toBe(1); // Ursache bleibt erhalten
    expect(summarize(a).timeoutsPerGame).toBe(1.5);
    expect(summarize(a).errorsPerGame).toBe(1.5);
    expect(b.timeouts).toBe(1);
    expect(b.timeoutDeaths).toBe(1);
  });

  it('wertet Menschen nicht und zählt gleiche KIs nicht gegeneinander', () => {
    const agg = emptyAggregate();
    addGame(agg, game([player('human', 1, 100, 100), player('a', 2, 50, 50), player('a', 3, 0, 10)]));
    expect(agg.ais.human).toBeUndefined();
    expect(agg.ais.a!.games).toBe(2);
    expect(agg.ais.a!.versus).toEqual({});
  });
});

describe('Spielerprofile in der Statistik', () => {
  it('wertet Profile wie KIs, Gäste und Unfertige nicht', () => {
    const agg = emptyAggregate();
    addGame(agg, game([player('player:ALEX 2', 2, 0, 50, { name: 'ALEX 2' }), player('a', 1, 100, 100), player('human', 3, 0, 10)]));
    addGame(
      agg,
      { ...game([player('player:ALEX 2', 3, 0, 20, { name: 'ALEX 2' }), player('a', 1, 0, 30, { unfinished: true }), player('b', 1, 0, 30, { unfinished: true })]), aborted: true },
    );
    const alex = agg.ais['player:ALEX 2']!;
    expect(alex.name).toBe('ALEX 2'); // Ziffern bleiben bei Menschen erhalten
    expect(alex.games).toBe(2);
    expect(alex.versus.a).toEqual({ games: 2, ahead: 0, behind: 2, tied: 0 });
    expect(agg.ais.a!.games).toBe(1);
    expect(agg.ais.b).toBeUndefined();
    expect(agg.ais.human).toBeUndefined();
    addGame(agg, game([player('player:ALEX 2', 1, 0, 20, { name: 'ALEX 2' })]));
    expect(agg.ais['player:ALEX 2']!.wins).toBe(0);
    expect(ranking(agg, 1, 'human').map((s) => s.id)).toEqual(['player:ALEX 2']);
    expect(ranking(agg, 1, 'ai').map((s) => s.id)).toEqual(['a']);
  });
});

describe('Spiele-Filter', () => {
  const g1 = game([player('wanderer', 1, 100, 100), player('claudopus', 2, 0, 50, { heavyKills: 0 })]);
  const g2 = game([player('wanderer', 2, 0, 40), player('claudopus', 1, 100, 100, { heavyKills: 1 }), player('x', 2, 0, 40)]);
  const g3 = game([player('player:ALEX', 1, 0, 40)]);

  it('verknüpft Teilnehmer, Sieger, Ereignis und Spielerzahl mit UND', () => {
    const f = { ...emptyFilter(), with: ['wanderer', 'claudopus'] };
    expect([g1, g2, g3].filter((g) => matchesFilter(g, f))).toEqual([g1, g2]);
    expect([g1, g2, g3].filter((g) => matchesFilter(g, { ...f, winner: 'wanderer' }))).toEqual([g1]);
    expect([g1, g2, g3].filter((g) => matchesFilter(g, { ...emptyFilter(), event: 'heavykill' }))).toEqual([g2]);
    expect([g1, g2, g3].filter((g) => matchesFilter(g, { ...emptyFilter(), event: 'humans' }))).toEqual([g3]);
    expect([g1, g2, g3].filter((g) => matchesFilter(g, { ...emptyFilter(), players: 3 }))).toEqual([g2]);
  });

  it('kennt keinen Sieger in Solo-Spielen', () => {
    expect(winnersOf(g3)).toEqual([]);
    expect(winnersOf(g1)).toEqual(['wanderer']);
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

describe('Replay-Aufnahme', () => {
  const pl = (name: string): PlayerInit => ({ name, color: '#fff', kind: 'human' });
  it('spielt Spiele mit Austritt und Beitritt exakt nach', () => {
    // Startpositionen aus Seed und Konfiguration (wie im echten Spiel; Replays speichern keine Spawns)
    const live = createGame({ width: 120, height: 90, items: 'frequent', spawnMode: 'pattern' }, [pl('A'), pl('B'), pl('C')], 42);
    const rec = new ReplayRecorder(live.tick);
    // Deterministische Bots, damit das Spiel lange genug läuft
    const bots: TrainingBot[] = [];
    for (let t = 0; t < 40 && live.status === 'running'; t++) {
      const tick: { a: string; l?: number[]; j?: { p: PlayerInit; s: ReturnType<typeof findJoinSpawn> }[] } = { a: '' };
      if (t === 10) {
        retireSnake(live, 1);
        tick.l = [1];
      }
      if (t === 20) {
        const spawn = findJoinSpawn(live, 7);
        joinSnake(live, pl('D'), spawn);
        tick.j = [{ p: pl('D'), s: spawn }];
      }
      const actions = live.snakes.map((s) => (s.alive ? (bots[s.id] ??= new TrainingBot(s.id + 1)).act(live, s.id) : undefined));
      tick.a = actions.map(encodeAction).join('');
      rec.record(tick);
      step(live, actions);
    }
    expect(live.tick).toBe(40);
    const replay = rec.build('x', 't', live)!;
    expect(replay.players).toHaveLength(3);
    expect(replay.events?.map((e) => e.t)).toEqual([10, 20]);
    const { state, actionsAt, prepare, ticks } = openReplay(replay);
    for (let t = 0; t < ticks; t++) {
      prepare(state);
      step(state, actionsAt(t));
    }
    expect(state.snakes).toHaveLength(4);
    expect(state.tick).toBe(live.tick);
    expect(stateHash(state)).toBe(stateHash(live));
  });

  it('Zurückspulen über Zwischenstände ergibt exakt den früheren Zustand', () => {
    const live = createGame({ width: 64, height: 48, items: 'frequent' }, [pl('A'), pl('B')], 7);
    const rec = new ReplayRecorder(0);
    const bots = [new TrainingBot(1), new TrainingBot(2)];
    const hashes: number[] = [stateHash(live)];
    for (let t = 0; t < 60 && live.status === 'running'; t++) {
      const actions = live.snakes.map((s) => (s.alive ? bots[s.id]!.act(live, s.id) : undefined));
      rec.record(actions);
      step(live, actions);
      hashes.push(stateHash(live));
    }
    const o = openReplay(rec.build('x', 't', live)!);
    const key = takeSnapshot(o.state);
    for (let t = 0; t < 25; t++) {
      o.prepare(o.state);
      step(o.state, o.actionsAt(t));
    }
    // von Tick 0 aus neu bis Tick 24 rechnen
    const back = restoreSnapshot(key);
    while (back.tick < 24) {
      o.prepare(back);
      step(back, o.actionsAt(back.tick));
    }
    expect(stateHash(back)).toBe(hashes[24]);
    expect(stateHash(o.state)).toBe(hashes[25]);
  });

  it('Kopien (cloneState) laufen unabhängig und identisch weiter', () => {
    const a = createGame({ width: 50, height: 40, items: 'frequent', wrap: true }, [pl('A'), pl('B'), pl('C')], 11);
    const bots = [new TrainingBot(1), new TrainingBot(2), new TrainingBot(3)];
    const act = (st: typeof a) => st.snakes.map((s) => (s.alive ? bots[s.id]!.act(st, s.id) : undefined));
    for (let t = 0; t < 30; t++) step(a, act(a));
    const b = cloneState(a);
    const before = stateHash(a);
    expect(stateHash(b)).toBe(before);
    // Original weiterlaufen lassen: die Kopie bleibt unverändert
    for (let t = 0; t < 10 && a.status === 'running'; t++) step(a, act(a));
    expect(stateHash(b)).toBe(before);
    expect(b.grid.kind).not.toBe(a.grid.kind);
  });

  it('Replay-Dateien: speichern und laden ergibt dasselbe Replay, Fremdes wird abgelehnt', () => {
    const live = createGame({ width: 40, height: 30 }, [pl('A'), pl('B')], 5);
    const rec = new ReplayRecorder(0);
    for (let t = 0; t < 20 && live.status === 'running'; t++) {
      const actions = live.snakes.map(() => ({ turn: 0 as const, shoot: false }));
      rec.record(actions);
      step(live, actions);
    }
    const replay = rec.build('20261217T120000-abc', '2026-12-17T12:00:00Z', live)!;
    expect(parseReplay(serializeReplay(replay))).toEqual(replay);
    expect(replayFileName(replay)).toBe('snake-arena-replay-20261217T120000-abc.json');
    expect(() => parseReplay('nicht json')).toThrow(/JSON/);
    expect(() => parseReplay('{"foo":1}')).toThrow(/kein Snake-Arena-Replay/);
    expect(() => parseReplay(serializeReplay({ ...replay, engineVersion: -1 }))).toThrow(/Regel-Version/);
  });

  it('ist ungültig, wenn die Aufnahme nicht bei Tick 0 beginnt', () => {
    expect(new ReplayRecorder(5).build('x', 't', createGame({}, [pl('A')], 1))).toBeNull();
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
