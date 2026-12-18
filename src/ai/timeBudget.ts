/**
 * Zeitbudget pro KI-Zug.
 *
 * Jede Python-KI bekommt pro Tick ein festes Budget in Millisekunden Wanduhrzeit, gemessen ab dem
 * Beginn ihres eigenen Zugs (inklusive Aufbau ihres `GameState`). Wer das Budget plus Toleranz
 * überschreitet, fährt in diesem Tick geradeaus (Timeout).
 *
 * Formel: `clamp(⌊(tickMs · share − overheadMs) / k⌋, minMs, maxMs)`, wobei `k` die Zahl der
 * Python-KIs ist, die sich einen Rechenstrang teilen (Browser: größte Zahl lebender KIs auf einem
 * Worker, headless: alle KIs, da ein Prozess sie nacheinander rechnet). Menschen und eingebaute
 * Bots kosten keine Rechenzeit und zählen nicht mit.
 */

export interface BudgetParams {
  /** Anteil des Ticks, der für KIs reserviert ist. */
  share: number;
  /** Fester Abzug für Kodieren, Nachrichten und Einlesen des Zustands. */
  overheadMs: number;
  minMs: number;
  maxMs: number;
}

/** Browser (Pyodide, Web Worker). */
export const BROWSER_BUDGET: Readonly<BudgetParams> = Object.freeze({ share: 0.75, overheadMs: 6, minMs: 15, maxMs: 60 });

/** Headless und Turnier (natives CPython, ein Prozess pro Spiel). */
export const NATIVE_BUDGET: Readonly<BudgetParams> = Object.freeze({ share: 0.75, overheadMs: 6, minMs: 10, maxMs: 50 });

/** Zuschlag für Transport (postMessage) auf die Wartegrenze des Spiels. */
export const TRANSPORT_MS = 8;

/** Budget in ms für `k` KIs, die sich einen Rechenstrang teilen. */
export function timeBudgetMs(tickMs: number, k: number, params: Readonly<BudgetParams>): number {
  const raw = Math.floor((tickMs * params.share - params.overheadMs) / Math.max(1, k));
  return Math.min(params.maxMs, Math.max(params.minMs, raw));
}

/** Toleranz für Messrauschen: 10 %, mindestens 2 ms (wie `python/runner.py`). */
export function toleranceMs(budgetMs: number): number {
  return Math.max(2, budgetMs * 0.1);
}

/** Wie lange das Spiel höchstens auf `k` KIs eines Workers wartet (ab Anfrage). */
export function waitLimitMs(budgetMs: number, k: number): number {
  return Math.max(1, k) * (budgetMs + toleranceMs(budgetMs)) + TRANSPORT_MS;
}

/**
 * Budget, das innerhalb eines Spiels nur steigt (scheiden KIs aus, wird es größer) – bei
 * geändertem Takt (Arena: Abspielgeschwindigkeit) wird neu begonnen.
 */
export class RisingBudget {
  private tickMs = 0;
  private value = 0;

  constructor(private readonly params: Readonly<BudgetParams>) {}

  next(tickMs: number, k: number): number {
    const b = timeBudgetMs(tickMs, k, this.params);
    if (tickMs !== this.tickMs) {
      this.tickMs = tickMs;
      this.value = b;
    } else {
      this.value = Math.max(this.value, b);
    }
    return this.value;
  }
}
