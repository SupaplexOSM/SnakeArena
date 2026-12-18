import type { DeathCause, ItemType, GameConfig } from '../engine';

/** Ergebnis einer Schlange in einem Spiel. */
export interface PlayerRecord {
  /**
   * KI-Kennung (Dateiname in ais/ bzw. `upload:…`), bei Menschen mit Profil `player:<NAME>`,
   * sonst `human`.
   */
  ai: string;
  /** Kurzer Hash des KI-Quelltexts (erkennt neue Versionen). */
  aiHash?: string;
  name: string;
  color: string;
  rank: number;
  winPercent: number;
  survivedTicks: number;
  deathTick: number | null;
  deathCause: DeathCause | null;
  /** KI des Verursachers (bei Kills durch andere). */
  killerAi: string | null;
  shots: number;
  kills: number;
  /** Kills durch Heavy-Shot-Kopftreffer (fehlt in älteren Daten). */
  heavyKills?: number;
  /** Ticks mit aktivem Nitro. */
  nitroTicks?: number;
  /** Wie oft Nitro eingeschaltet wurde. */
  nitroUses?: number;
  /** Theoretisch nutzbares Nitro in Ticks: voller Startspeicher + Nachladen während der Lebenszeit. */
  nitroPotential?: number;
  segmentsDestroyed: number;
  items: Record<ItemType, number>;
  /** Laufzeitfehler der KI (ältere Daten zählen Zeitüberschreitungen mit). */
  errors: number;
  /** Ticks ohne rechtzeitige Antwort der KI (Ersatz: geradeaus); fehlt in älteren Daten. */
  timeouts?: number;
  /**
   * Im Tick des Ausscheidens fuhr die KI ohne eigenen Steuerbefehl geradeaus: wegen
   * Zeitüberschreitung (`timeout`) oder Fehler (`error`). Die Todesursache bleibt `deathCause`.
   */
  fallbackDeath?: 'timeout' | 'error';
  /** Letzte Fehlermeldung der KI in diesem Spiel (gekürzt). */
  lastError?: string | null;
  /** Mittlere Rechenzeit pro Zug in ms. */
  avgMs: number;
  /** Berechnete Züge; fehlt in älteren Daten. */
  moves?: number;
  /** Mittleres Zeitbudget pro Zug in ms; fehlt in älteren Daten. */
  avgBudgetMs?: number;
  /** Lebte noch, als das Spiel abgebrochen wurde: Ergebnis nicht endgültig, wird nicht gewertet. */
  unfinished?: boolean;
}

/** Ein abgeschlossenes Spiel. Reihenfolge von `players` = Schlangen-ID. */
export interface GameRecord {
  id: string;
  /** ISO-Zeitstempel des Spielendes. */
  time: string;
  engineVersion: number;
  seed: number;
  ticks: number;
  config: GameConfig;
  players: PlayerRecord[];
  /** Vorzeitig beendet (z. B. Neustart nach dem eigenen Ausscheiden). */
  aborted?: boolean;
}

/**
 * Beitritte und Austritte vor einem Tick (Mehrspieler). `t` = Tick vor dem Schritt.
 * Beigetretene Schlangen bekommen die nächste freie ID.
 */
export interface ReplayEvent {
  t: number;
  leave?: number[];
  join?: { p: { name: string; color: string; ai: string }; s: { x: number; y: number; dir: number } }[];
}

/**
 * Aufgezeichnetes Spiel zum Abspielen. `actions` enthält pro Tick und Schlange ein Zeichen
 * (siehe `encodeAction` in replay.ts), `'-'` = ausgeschieden. Mit `events` kann sich die Zahl der
 * Schlangen ändern; jeder Tick hat dann so viele Zeichen, wie es in diesem Tick Schlangen gibt.
 */
export interface Replay {
  id: string;
  time: string;
  engineVersion: number;
  seed: number;
  ticks: number;
  config: GameConfig;
  players: { ai: string; name: string; color: string }[];
  actions: string;
  events?: ReplayEvent[];
}

export interface ReplayIndexEntry {
  id: string;
  time: string;
  ticks: number;
  players: { ai: string; name: string; winPercent: number }[];
}
