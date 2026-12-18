import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import path from 'node:path';
import { ENGINE_VERSION, Rng, TOURNAMENT_CONFIG, randomSeed, type GameConfig } from '../../src/engine';
import { addGame, emptyAggregate, normalizeAggregate, ranking, summarize, type AggregateFile } from '../../src/stats/aggregate';
import { buildRecord, gameId } from '../../src/stats/record';
import { createReplay } from '../../src/stats/replay';
import type { GameRecord, ReplayIndexEntry } from '../../src/stats/types';
import { SNAKE_COLORS } from '../../src/ui/colors';
import { playHeadless, type HeadlessResult } from './headless';
import { AIS_DIR, PythonProcess } from './pythonHost';

export interface TournamentOptions {
  /** Ausgabeverzeichnis (wird gelesen und fortgeschrieben). */
  dataDir: string;
  /** Zeitbudget in Minuten. */
  minutes?: number;
  /** Höchstzahl an Spielen (für Tests). */
  maxGames?: number;
  /** Parallele Spiele (je ein Python-Prozess). */
  workers?: number;
  minPlayers?: number;
  maxPlayers?: number;
  /** Nur diese KIs (Standard: alle in ais/). */
  ais?: string[];
  config?: Partial<GameConfig>;
  /** Festes Zeitbudget pro KI-Zug in ms (Standard: nach Formel, siehe `src/ai/timeBudget.ts`). */
  timeLimitMs?: number;
  keepReplays?: number;
  keepRecent?: number;
  log?: (msg: string) => void;
}

export interface RunSummary {
  start: string;
  end: string;
  games: number;
  seconds: number;
  workers: number;
  engineVersion: number;
}

interface AiInfo {
  id: string;
  hash: string;
}

export function discoverAis(): AiInfo[] {
  return readdirSync(AIS_DIR)
    .filter((f) => f.endsWith('.py') && !f.startsWith('_'))
    .sort()
    .map((f) => ({
      id: f.replace(/\.py$/, ''),
      hash: createHash('sha1').update(readFileSync(path.join(AIS_DIR, f))).digest('hex').slice(0, 10),
    }));
}

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

/**
 * Wählt Teilnehmer: Spielerzahl zufällig in [min, max]; KIs mit wenigen Spielen werden bevorzugt
 * (Gewicht 1/√(Spiele+1)), damit neue KIs schnell aussagekräftige Werte bekommen. Solange genug
 * KIs vorhanden sind, tritt jede KI nur einmal pro Spiel an.
 */
export function pickPlayers(rng: Rng, ais: string[], agg: AggregateFile, min: number, max: number): string[] {
  const count = rng.range(min, max);
  const weight = (id: string) => 1 / Math.sqrt((agg.ais[id]?.games ?? 0) + 1);
  const chosen: string[] = [];
  let pool = [...ais];
  while (chosen.length < count) {
    if (pool.length === 0) pool = [...ais];
    const total = pool.reduce((s, id) => s + weight(id), 0);
    let r = rng.next() * total;
    let idx = 0;
    for (; idx < pool.length - 1; idx++) {
      r -= weight(pool[idx]!);
      if (r <= 0) break;
    }
    chosen.push(pool[idx]!);
    pool.splice(idx, 1);
  }
  return rng.shuffle(chosen);
}

export function toRecord(id: string, time: string, res: HeadlessResult, hashes: Map<string, string>): GameRecord {
  const bots = new Map(
    res.bots.map((b) => [
      b.id,
      { errors: b.errors, avgMs: b.avgMs, lastError: b.lastError, moves: b.moves, avgBudgetMs: b.avgBudgetMs ?? undefined },
    ]),
  );
  return buildRecord(id, time, res.state, bots, hashes);
}

/**
 * Spielt so lange Spiele, bis Zeitbudget oder Spielanzahl erreicht ist, und schreibt die
 * Ergebnisse in `dataDir`:
 *
 * - `aggregate.json`  Rangliste und Kennzahlen aller bisherigen Spiele
 * - `recent.json`     die letzten Spiele im Detail
 * - `replays/index.json` + `replays/<id>.json`  die letzten Spiele zum Abspielen
 * - `runs.json`       Übersicht der letzten Turnierläufe
 */
export async function runTournament(opts: TournamentOptions): Promise<RunSummary> {
  const log = opts.log ?? (() => {});
  const startedAt = Date.now();
  const deadline = opts.minutes !== undefined ? startedAt + opts.minutes * 60_000 : Infinity;
  const maxGames = opts.maxGames ?? Infinity;
  const workers = Math.max(1, opts.workers ?? cpus().length);
  const keepReplays = opts.keepReplays ?? 1000;
  const keepRecent = opts.keepRecent ?? 1000;
  const config = { ...TOURNAMENT_CONFIG, ...opts.config };
  const minPlayers = opts.minPlayers ?? 2;
  const maxPlayers = opts.maxPlayers ?? 4;

  const dataDir = opts.dataDir;
  const replayDir = path.join(dataDir, 'replays');
  mkdirSync(replayDir, { recursive: true });

  const agg = normalizeAggregate(readJson<AggregateFile>(path.join(dataDir, 'aggregate.json'), emptyAggregate()));
  let recent = readJson<GameRecord[]>(path.join(dataDir, 'recent.json'), []);
  let replayIndex = readJson<ReplayIndexEntry[]>(path.join(replayDir, 'index.json'), []);
  const runs = readJson<RunSummary[]>(path.join(dataDir, 'runs.json'), []);

  const available = discoverAis();
  const hashes = new Map(available.map((a) => [a.id, a.hash]));
  const aiIds = (opts.ais ?? available.map((a) => a.id)).filter((id) => hashes.has(id));
  if (aiIds.length === 0) throw new Error('Keine KIs gefunden');
  log(`KIs: ${aiIds.join(', ')} · ${workers} parallele Spiele`);

  const rng = new Rng(randomSeed());
  let started = 0;
  let finished = 0;
  // Spiele, deren Start kurz vor Ablauf des Budgets läge, werden nicht mehr begonnen.
  const reserveMs = 30_000;

  const worker = async (w: number) => {
    const py = new PythonProcess();
    try {
      while (started < maxGames && Date.now() < deadline - reserveMs) {
        started++;
        const players = pickPlayers(rng, aiIds, agg, minPlayers, maxPlayers);
        const seed = rng.int(0x7fffffff);
        let res: HeadlessResult;
        try {
          res = await playHeadless(
            py,
            config,
            players.map((aiId, i) => ({ aiId, color: SNAKE_COLORS[(i * 5) % SNAKE_COLORS.length] })),
            seed,
            { timeLimitMs: opts.timeLimitMs, handleBase: w * 1000 },
          );
        } catch (err) {
          log(`Spiel abgebrochen (${players.join(', ')}): ${err instanceof Error ? err.message : err}`);
          continue;
        }
        const id = gameId(seed);
        const time = new Date().toISOString();
        const record = toRecord(id, time, res, hashes);
        addGame(agg, record);
        recent.unshift(record);
        const replay = createReplay(id, time, res.state, res.actions);
        writeFileSync(path.join(replayDir, `${id}.json`), JSON.stringify(replay));
        replayIndex.unshift({
          id,
          time,
          ticks: record.ticks,
          players: record.players.map((p) => ({ ai: p.ai, name: p.name, winPercent: p.winPercent })),
        });
        finished++;
        if (finished % 25 === 0) log(`${finished} Spiele …`);
      }
    } finally {
      await py.close();
    }
  };
  await Promise.all(Array.from({ length: workers }, (_, i) => worker(i)));

  // Aufräumen und schreiben
  recent = recent.slice(0, keepRecent);
  replayIndex = replayIndex.slice(0, keepReplays);
  const keep = new Set(replayIndex.map((r) => `${r.id}.json`));
  for (const f of readdirSync(replayDir)) {
    if (f !== 'index.json' && !keep.has(f)) rmSync(path.join(replayDir, f));
  }
  const summary: RunSummary = {
    start: new Date(startedAt).toISOString(),
    end: new Date().toISOString(),
    games: finished,
    seconds: Math.round((Date.now() - startedAt) / 1000),
    workers,
    engineVersion: ENGINE_VERSION,
  };
  runs.unshift(summary);

  writeFileSync(path.join(dataDir, 'aggregate.json'), JSON.stringify(agg));
  writeFileSync(path.join(dataDir, 'recent.json'), JSON.stringify(recent));
  writeFileSync(path.join(replayDir, 'index.json'), JSON.stringify(replayIndex));
  writeFileSync(path.join(dataDir, 'runs.json'), JSON.stringify(runs.slice(0, 100), null, 1));

  log(`${finished} Spiele in ${summary.seconds} s`);
  for (const s of ranking(agg)) {
    const m = summarize(s);
    log(`  ${s.name.padEnd(14)} ${m.avgWinPercent.toFixed(1).padStart(5)} %  (${s.games} Spiele, Ø ${m.avgMs.toFixed(1)} ms/Zug, ${s.errors} Fehler)`);
  }
  return summary;
}

export function ensureDir(dir: string): void {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}
