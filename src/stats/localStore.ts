import { addGame, emptyAggregate, normalizeAggregate, type AggregateFile } from './aggregate';
import { clearLocalReplays, saveLocalReplay } from './replayStore';
import type { GameRecord, Replay, ReplayIndexEntry } from './types';

/**
 * Statistik der lokal im Browser gespielten KI-Arena-Spiele (localStorage).
 * Gleiches Format wie die globale Statistik, damit dieselbe Ansicht beides zeigen kann.
 */
const KEY = 'snakearena.localStats.v1';
const KEEP_RECENT = 1000;

export interface LocalStats {
  aggregate: AggregateFile;
  recent: GameRecord[];
}

function read(): LocalStats {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as LocalStats;
      if (parsed.aggregate?.version === 1) {
        normalizeAggregate(parsed.aggregate);
        return parsed;
      }
    }
  } catch {
    // Speicher nicht verfügbar oder beschädigt
  }
  return { aggregate: emptyAggregate(), recent: [] };
}

function write(stats: LocalStats): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(stats));
    return true;
  } catch {
    // Speicher voll: ältere Spiele verwerfen und erneut versuchen
    try {
      stats.recent = stats.recent.slice(0, 20);
      localStorage.setItem(KEY, JSON.stringify(stats));
      return true;
    } catch {
      return false;
    }
  }
}

export function loadLocalStats(): LocalStats {
  return read();
}

/**
 * Spiel in die lokale Statistik übernehmen, optional mit Replay (wird in IndexedDB abgelegt,
 * damit es sich in der Statistik ansehen lässt).
 */
export function recordLocalGame(record: GameRecord, replay?: Replay | null): void {
  if (replay) void saveLocalReplay(replay);
  const stats = read();
  addGame(stats.aggregate, record);
  stats.recent.unshift(record);
  stats.recent = stats.recent.slice(0, KEEP_RECENT);
  write(stats);
}

export function resetLocalStats(): void {
  void clearLocalReplays();
  try {
    localStorage.removeItem(KEY);
  } catch {
    // ignorieren
  }
}

export function exportLocalStats(): string {
  return JSON.stringify(read(), null, 1);
}

export function importLocalStats(json: string): void {
  const parsed = JSON.parse(json) as LocalStats;
  if (parsed?.aggregate?.version !== 1 || !Array.isArray(parsed.recent)) {
    throw new Error('Keine gültige Snake-Arena-Statistik');
  }
  normalizeAggregate(parsed.aggregate);
  if (!write(parsed)) throw new Error('Speichern im Browser nicht möglich');
}

/** Globale Turnierdaten (vom Branch `stats`, beim Deploy unter `data/` abgelegt). */
export interface GlobalData {
  aggregate: AggregateFile;
  recent: GameRecord[];
  replays: ReplayIndexEntry[];
  runs: { start: string; end: string; games: number }[];
}

const dataUrl = (file: string) => new URL(`${import.meta.env.BASE_URL}data/${file}`, location.href).href;

async function fetchJson<T>(file: string): Promise<T | null> {
  try {
    const res = await fetch(dataUrl(file), { cache: 'no-cache' });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/** Lädt die globalen Turnierdaten; `null`, wenn (noch) keine vorhanden sind. */
export async function loadGlobalData(): Promise<GlobalData | null> {
  const [aggregate, recent, replays, runs] = await Promise.all([
    fetchJson<AggregateFile>('aggregate.json'),
    fetchJson<GameRecord[]>('recent.json'),
    fetchJson<ReplayIndexEntry[]>('replays/index.json'),
    fetchJson<GlobalData['runs']>('runs.json'),
  ]);
  if (!aggregate) return null;
  return { aggregate: normalizeAggregate(aggregate), recent: recent ?? [], replays: replays ?? [], runs: runs ?? [] };
}

export async function loadReplayFile<T>(id: string): Promise<T | null> {
  return fetchJson<T>(`replays/${encodeURIComponent(id)}.json`);
}
