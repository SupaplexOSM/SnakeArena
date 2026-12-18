import { ENGINE_VERSION, computeResults, type GameState } from '../engine';
import type { GameRecord } from './types';

export interface BotRunInfo {
  errors: number;
  avgMs: number;
  lastError?: string | null;
  /** Berechnete Züge (für den Mittelwert pro Zug). */
  moves?: number;
  /** Mittleres Zeitbudget dieser Züge in ms. */
  avgBudgetMs?: number;
}

/** Eindeutige Spiel-ID: Zeitstempel + Seed, sortierbar. */
export function gameId(seed: number, date = new Date()): string {
  return `${date.toISOString().replace(/[-:.]/g, '').slice(0, 15)}-${(seed >>> 0).toString(36)}`;
}

/** Baut das Spielprotokoll eines beendeten Spiels. */
export function buildRecord(
  id: string,
  time: string,
  state: GameState,
  bots: Map<number, BotRunInfo>,
  hashes: Map<string, string> = new Map(),
  /** Statistik-Kennung menschlicher Spieler je Schlangen-ID (z. B. `player:ALEX`). */
  humans: Map<number, string> = new Map(),
): GameRecord {
  const placements = computeResults(state);
  const aborted = state.status !== 'over';
  return {
    id,
    time,
    engineVersion: ENGINE_VERSION,
    seed: state.seed,
    ticks: state.tick,
    config: state.config,
    ...(aborted ? { aborted: true } : {}),
    players: state.snakes.map((s) => {
      const p = placements.find((pl) => pl.id === s.id)!;
      const bot = bots.get(s.id);
      return {
        ai: s.kind === 'human' ? (humans.get(s.id) ?? 'human') : (s.aiId ?? 'unknown'),
        aiHash: s.aiId ? hashes.get(s.aiId) : undefined,
        name: s.name,
        color: s.color,
        rank: p.rank,
        winPercent: Math.round(p.winPercent * 100) / 100,
        survivedTicks: p.survivedTicks,
        deathTick: s.deathTick,
        deathCause: s.deathCause,
        killerAi:
          s.killerId !== null && s.killerId !== s.id ? (state.snakes[s.killerId]?.aiId ?? null) : null,
        shots: s.stats.shots,
        kills: s.stats.kills,
        heavyKills: s.stats.heavyKills,
        nitroTicks: s.stats.nitroTicks,
        nitroUses: s.stats.nitroUses,
        nitroPotential:
          Math.round(
            (state.timing.nitroMax +
              (p.survivedTicks * state.timing.nitroMax) / Math.max(1, state.timing.nitroRecharge)) *
              10,
          ) / 10,
        segmentsDestroyed: s.stats.segmentsDestroyed,
        items: { ...s.stats.items },
        // Fehler zählt die KI-Laufzeit; ohne deren Bericht die im Spiel erkannten Fehler-Ticks
        errors: bot?.errors ?? s.stats.errorTicks,
        timeouts: s.stats.timeouts,
        ...(s.fallbackDeath ? { fallbackDeath: s.fallbackDeath } : {}),
        lastError: bot?.lastError ? bot.lastError.slice(0, 200) : null,
        avgMs: bot?.avgMs ?? 0,
        ...(bot?.moves ? { moves: bot.moves } : {}),
        ...(bot?.moves && bot.avgBudgetMs ? { avgBudgetMs: bot.avgBudgetMs } : {}),
        ...(aborted && s.alive ? { unfinished: true } : {}),
      };
    }),
  };
}
