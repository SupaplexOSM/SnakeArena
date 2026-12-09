import { isHumanId } from './profiles';
import type { GameRecord } from './types';

/** Besondere Ereignisse, nach denen sich Spiele filtern lassen. */
export const GAME_EVENTS = {
  heavykill: 'Heavy-Shot-Kill',
  kill: 'Mit Kill',
  suddendeath: 'Aus im Sudden Death',
  humans: 'Mit Menschen',
  aisonly: 'Nur KIs',
  error: 'KI-Fehler',
  aborted: 'Abgebrochen',
} as const;
export type GameEvent = keyof typeof GAME_EVENTS;

export interface GameFilter {
  /** Alle diese Teilnehmer müssen mitgespielt haben (UND). */
  with: string[];
  /** Kennung des Siegers, leer = egal. */
  winner: string;
  event: GameEvent | '';
  /** Spielerzahl, 0 = egal. */
  players: number;
}

export const emptyFilter = (): GameFilter => ({ with: [], winner: '', event: '', players: 0 });

export const isFilterActive = (f: GameFilter) => f.with.length > 0 || !!f.winner || !!f.event || f.players > 0;

/** Sieger eines Spiels (Platz 1, auch geteilt). Allein- und abgebrochene Spiele haben keinen. */
export function winnersOf(g: GameRecord): string[] {
  if (g.players.length < 2 || g.aborted) return [];
  return g.players.filter((p) => p.rank === 1 && !p.unfinished).map((p) => p.ai);
}

export function hasEvent(g: GameRecord, e: GameEvent): boolean {
  switch (e) {
    case 'heavykill':
      return g.players.some((p) => (p.heavyKills ?? 0) > 0);
    case 'kill':
      return g.players.some((p) => p.kills > 0);
    case 'suddendeath':
      return g.players.some((p) => p.deathCause === 'suddendeath');
    case 'humans':
      return g.players.some((p) => isHumanId(p.ai));
    case 'aisonly':
      return g.players.every((p) => !isHumanId(p.ai));
    case 'error':
      return g.players.some((p) => p.errors > 0 || !!p.lastError);
    case 'aborted':
      return !!g.aborted;
  }
}

export function matchesFilter(g: GameRecord, f: GameFilter): boolean {
  if (f.players > 0 && g.players.length !== f.players) return false;
  if (f.with.some((id) => !g.players.some((p) => p.ai === id))) return false;
  if (f.winner && !winnersOf(g).includes(f.winner)) return false;
  if (f.event && !hasEvent(g, f.event)) return false;
  return true;
}

/** Alle Teilnehmer (Kennung -> zuletzt genutzter Name) der Spiele. */
export function participantsOf(games: GameRecord[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const g of games) for (const p of g.players) if (!out.has(p.ai)) out.set(p.ai, p.name);
  return out;
}
