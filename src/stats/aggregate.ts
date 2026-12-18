import { ITEM_TYPES, type ItemType } from '../engine';
import { isHumanId } from './profiles';
import type { GameRecord } from './types';

/** Kopf-an-Kopf-Bilanz gegen eine andere KI. */
export interface VersusStats {
  games: number;
  /** Spiele, in denen diese KI besser platziert war. */
  ahead: number;
  behind: number;
  tied: number;
}

/** Aufsummierte Statistik einer KI (Summen, damit neue Spiele einfach addiert werden können). */
export interface AiStats {
  id: string;
  name: string;
  games: number;
  winPercentSum: number;
  /** Platz 1 (auch geteilt). */
  wins: number;
  /** Platzierungen nach Spielerzahl: `placements["4"][0]` = Anzahl 1. Plätze in 4er-Spielen. */
  placements: Record<string, number[]>;
  survivedTicksSum: number;
  /** Summe aus (überlebte Ticks / Spiellänge). */
  survivedFractionSum: number;
  /** Häufigkeit der Sieg-Prozentwerte in 10 %-Schritten (11 Klassen: 0, 10, …, 100). */
  histogram: number[];
  deathCauses: Record<string, number>;
  /** Spiele, die bis zum Ende überlebt wurden. */
  survived: number;
  items: Record<ItemType, number>;
  shots: number;
  kills: number;
  /** Kills durch Heavy-Shot-Kopftreffer (fehlt in älteren Daten). */
  heavyKills?: number;
  /** Nitro: Ticks mit aktivem Nitro, Einsätze, theoretisch nutzbare Ticks (Summen). */
  nitroTicks?: number;
  nitroUses?: number;
  nitroPotential?: number;
  segmentsDestroyed: number;
  errors: number;
  /** Ticks ohne rechtzeitige Antwort (fehlt in älteren Daten). */
  timeouts?: number;
  /** Spiele, die direkt nach einer Zeitüberschreitung endeten (unabhängig von der Todesursache). */
  timeoutDeaths?: number;
  /** Spiele, die direkt nach einem KI-Fehler endeten (unabhängig von der Todesursache). */
  errorDeaths?: number;
  /** Summe der mittleren Rechenzeit pro Spiel (ältere Daten; jedes Spiel zählt gleich). */
  msSum: number;
  /** Berechnete Züge und deren Rechenzeit in ms (für den Mittelwert pro Zug; fehlt in älteren Daten). */
  moves?: number;
  msTotal?: number;
  /** Züge mit bekanntem Zeitbudget und Summe der Anteile „Rechenzeit / Budget“ über diese Züge. */
  budgetMoves?: number;
  budgetShareSum?: number;
  /** Spiele je KI-Version (Quelltext-Hash). */
  versions: Record<string, number>;
  versus: Record<string, VersusStats>;
  /** Tagesverlauf: Datum -> [Spiele, Summe Sieg-%]. Nur die letzten 90 Tage. */
  daily: Record<string, [number, number]>;
  lastPlayed: string;
}

export interface AggregateFile {
  version: 1;
  updated: string;
  totalGames: number;
  totalTicks: number;
  ais: Record<string, AiStats>;
}

export function emptyAggregate(): AggregateFile {
  return { version: 1, updated: new Date(0).toISOString(), totalGames: 0, totalTicks: 0, ais: {} };
}

/**
 * Bringt gespeicherte Statistik auf den aktuellen Stand (verändert `agg`): Ältere Daten nannten
 * Items noch „extras“ und kennen neuere Item-Typen nicht.
 */
export function normalizeAggregate(agg: AggregateFile): AggregateFile {
  for (const s of Object.values(agg.ais ?? {})) {
    const legacy = s as AiStats & { extras?: Partial<Record<ItemType, number>> };
    const old = legacy.items ?? legacy.extras ?? {};
    s.items = Object.fromEntries(ITEM_TYPES.map((t) => [t, old[t] ?? 0])) as Record<ItemType, number>;
    delete legacy.extras;
  }
  return agg;
}

function emptyAi(id: string, name: string): AiStats {
  return {
    id,
    name,
    games: 0,
    winPercentSum: 0,
    wins: 0,
    placements: {},
    survivedTicksSum: 0,
    survivedFractionSum: 0,
    histogram: new Array(11).fill(0),
    deathCauses: {},
    survived: 0,
    items: Object.fromEntries(ITEM_TYPES.map((t) => [t, 0])) as Record<ItemType, number>,
    shots: 0,
    kills: 0,
    heavyKills: 0,
    nitroTicks: 0,
    nitroUses: 0,
    nitroPotential: 0,
    segmentsDestroyed: 0,
    errors: 0,
    timeouts: 0,
    timeoutDeaths: 0,
    errorDeaths: 0,
    msSum: 0,
    moves: 0,
    msTotal: 0,
    budgetMoves: 0,
    budgetShareSum: 0,
    versions: {},
    versus: {},
    daily: {},
    lastPlayed: '',
  };
}

const DAILY_KEEP = 90;

/**
 * Addiert ein Spiel zur Statistik (verändert `agg`). Menschen ohne Profil (`human`) und Spieler mit
 * nicht endgültigem Ergebnis (abgebrochene Spiele) werden nicht gewertet.
 */
export function addGame(agg: AggregateFile, game: GameRecord): void {
  agg.totalGames++;
  agg.totalTicks += game.ticks;
  if (game.time > agg.updated) agg.updated = game.time;
  const n = game.players.length;
  const day = game.time.slice(0, 10);

  game.players.forEach((p, i) => {
    if (p.ai === 'human' || p.unfinished) return;
    const s = (agg.ais[p.ai] ??= emptyAi(p.ai, p.name));
    s.name = (isHumanId(p.ai) ? p.name : p.name.replace(/\s+\d+$/, '')) || s.name;
    s.games++;
    s.winPercentSum += p.winPercent;
    if (p.rank === 1 && n > 1) s.wins++; // allein gibt es keinen Sieg
    const pl = (s.placements[String(n)] ??= new Array(n).fill(0));
    pl[p.rank - 1] = (pl[p.rank - 1] ?? 0) + 1;
    s.survivedTicksSum += p.survivedTicks;
    s.survivedFractionSum += game.ticks > 0 ? p.survivedTicks / game.ticks : 1;
    s.histogram[Math.round(p.winPercent / 10)]!++;
    if (p.deathCause) s.deathCauses[p.deathCause] = (s.deathCauses[p.deathCause] ?? 0) + 1;
    else s.survived++;
    // ältere Daten kennen neuere Items noch nicht (und nannten sie „extras“)
    for (const t of ITEM_TYPES) s.items[t] = (s.items[t] ?? 0) + ((p.items ?? (p as { extras?: Partial<Record<ItemType, number>> }).extras)?.[t] ?? 0);
    s.shots += p.shots;
    s.kills += p.kills;
    s.heavyKills = (s.heavyKills ?? 0) + (p.heavyKills ?? 0);
    s.nitroTicks = (s.nitroTicks ?? 0) + (p.nitroTicks ?? 0);
    s.nitroUses = (s.nitroUses ?? 0) + (p.nitroUses ?? 0);
    s.nitroPotential = (s.nitroPotential ?? 0) + (p.nitroPotential ?? 0);
    s.segmentsDestroyed += p.segmentsDestroyed;
    s.errors += p.errors;
    s.timeouts = (s.timeouts ?? 0) + (p.timeouts ?? 0);
    if (p.fallbackDeath === 'timeout') s.timeoutDeaths = (s.timeoutDeaths ?? 0) + 1;
    if (p.fallbackDeath === 'error') s.errorDeaths = (s.errorDeaths ?? 0) + 1;
    s.msSum += p.avgMs;
    if (p.moves) {
      s.moves = (s.moves ?? 0) + p.moves;
      s.msTotal = (s.msTotal ?? 0) + p.avgMs * p.moves;
      if (p.avgBudgetMs) {
        s.budgetMoves = (s.budgetMoves ?? 0) + p.moves;
        s.budgetShareSum = (s.budgetShareSum ?? 0) + (p.avgMs / p.avgBudgetMs) * p.moves;
      }
    }
    if (p.aiHash) s.versions[p.aiHash] = (s.versions[p.aiHash] ?? 0) + 1;
    const d = (s.daily[day] ??= [0, 0]);
    d[0]++;
    d[1] += p.winPercent;
    if (game.time > s.lastPlayed) s.lastPlayed = game.time;

    game.players.forEach((o, j) => {
      if (j === i || o.ai === 'human' || o.ai === p.ai) return;
      const v = (s.versus[o.ai] ??= { games: 0, ahead: 0, behind: 0, tied: 0 });
      v.games++;
      if (p.rank < o.rank) v.ahead++;
      else if (p.rank > o.rank) v.behind++;
      else v.tied++;
    });
  });

  // Tagesverlauf begrenzen
  for (const s of Object.values(agg.ais)) {
    const days = Object.keys(s.daily).sort();
    for (const old of days.slice(0, Math.max(0, days.length - DAILY_KEEP))) delete s.daily[old];
  }
}

/** Abgeleitete Kennzahlen für die Anzeige. */
export function summarize(s: AiStats) {
  const g = Math.max(1, s.games);
  return {
    avgWinPercent: s.winPercentSum / g,
    winRate: s.wins / g,
    avgSurvivedTicks: s.survivedTicksSum / g,
    avgSurvivedFraction: s.survivedFractionSum / g,
    /** Mittlere Rechenzeit pro Zug in ms (ältere Daten: Mittel der Spiel-Mittelwerte). */
    avgMs: (s.moves ?? 0) > 0 ? s.msTotal! / s.moves! : s.msSum / g,
    /** Anteil des Zeitbudgets, den die KI im Mittel nutzt (0–1), oder `null` ohne Daten. */
    budgetShare: (s.budgetMoves ?? 0) > 0 ? s.budgetShareSum! / s.budgetMoves! : null,
    shotsPerGame: s.shots / g,
    killsPerGame: s.kills / g,
    heavyKillsPerGame: (s.heavyKills ?? 0) / g,
    nitroUsesPerGame: (s.nitroUses ?? 0) / g,
    nitroTicksPerGame: (s.nitroTicks ?? 0) / g,
    /** Durchschnittliche Dauer eines Nitro-Einsatzes in Ticks. */
    nitroTicksPerUse: (s.nitroUses ?? 0) > 0 ? (s.nitroTicks ?? 0) / s.nitroUses! : 0,
    /** Anteil des theoretisch nutzbaren Nitros, der tatsächlich genutzt wurde (0–1). */
    nitroShare: (s.nitroPotential ?? 0) > 0 ? (s.nitroTicks ?? 0) / s.nitroPotential! : 0,
    segmentsPerGame: s.segmentsDestroyed / g,
    timeoutsPerGame: (s.timeouts ?? 0) / g,
    errorsPerGame: s.errors / g,
    itemsPerGame: Object.values(s.items).reduce((a, b) => a + b, 0) / g,
  };
}

export type RankingFilter = 'all' | 'ai' | 'human';

/** Rangliste nach durchschnittlichem Sieg-Prozentwert, optional nur KIs oder nur Menschen. */
export function ranking(agg: AggregateFile, minGames = 1, filter: RankingFilter = 'all'): AiStats[] {
  return Object.values(agg.ais)
    .filter((s) => s.games >= minGames)
    .filter((s) => filter === 'all' || (filter === 'human') === isHumanId(s.id))
    .sort((a, b) => b.winPercentSum / b.games - a.winPercentSum / a.games);
}
