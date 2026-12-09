import { computeResults, type Action, type GameState } from '../engine';
import { TrainingBot } from './builtin/trainingBot';
import type { BotRunInfo } from '../stats/record';
import { decodeAction, encodeGameInfo, encodeState, type RawActionResult } from './protocol';
import { getPythonPool, workerCountFor, type PythonPool } from './pythonPool';
import { findAi, TRAINING_BOT_ID } from './registry';

export interface AiIssue {
  snakeId: number;
  message: string;
}

/**
 * Steuert alle KI-Schlangen eines Spiels.
 *
 * Python-KIs rechnen asynchron in Web Workern: Nach jedem Tick wird `request()` aufgerufen,
 * die Antworten liegen meist lange vor dem nächsten Tick vor. `ready` sagt, ob alles da ist;
 * die Spielschleife wartet kurz und nimmt sonst „geradeaus“.
 */
export class AiDriver {
  private readonly handles = new Map<number, number>(); // Schlangen-ID -> Python-Handle
  private readonly builtins = new Map<number, TrainingBot>();
  private pending: Promise<void> | null = null;
  private results: Record<string, RawActionResult> | null = null;
  private readonly reported = new Set<number>();
  requestedAt = 0;
  /** Wird aufgerufen, sobald die Antworten für den nächsten Tick vorliegen. */
  onReady: (() => void) | null = null;
  /** Neue Probleme (Ladefehler, Laufzeitfehler) zur Anzeige; wird von außen geleert. */
  issues: AiIssue[] = [];

  private constructor(private readonly pool: PythonPool | null) {}

  get hasPython(): boolean {
    return this.handles.size > 0;
  }

  /** Notlösung ohne Python: alle KI-Schlangen werden vom Trainings-Bot gesteuert. */
  static builtinOnly(state: GameState): AiDriver {
    const driver = new AiDriver(null);
    for (const s of state.snakes) {
      if (s.kind === 'ai') driver.builtins.set(s.id, new TrainingBot(state.seed + s.id * 7919));
    }
    return driver;
  }

  /** Lädt alle KIs eines Spiels. `onStatus` meldet Fortschritt für die Ladeanzeige. */
  static async create(state: GameState, onStatus: (text: string) => void = () => {}): Promise<AiDriver> {
    const pythonSnakes = state.snakes.filter((s) => s.kind === 'ai' && s.aiId && findAi(s.aiId)?.kind === 'python');
    const pool = pythonSnakes.length > 0 ? getPythonPool() : null;
    const driver = new AiDriver(pool);

    for (const s of state.snakes) {
      if (s.kind === 'ai' && (!s.aiId || s.aiId === TRAINING_BOT_ID || !pythonSnakes.includes(s))) {
        driver.builtins.set(s.id, new TrainingBot(state.seed + s.id * 7919));
      }
    }
    if (!pool) return driver;

    onStatus('Lade Python …');
    await pool.ensureWorkers(workerCountFor(pythonSnakes.length));
    onStatus('Starte KIs …');
    const info = JSON.stringify(encodeGameInfo(state));
    await Promise.all(
      pythonSnakes.map(async (s) => {
        const def = findAi(s.aiId!)!;
        const { handle, result } = await pool.load(def.source!, def.id.replace(/^upload:/, ''));
        if (!result.ok) {
          driver.issues.push({ snakeId: s.id, message: `${def.name}: ${result.error}` });
          return;
        }
        driver.handles.set(s.id, handle);
        const started = await pool.start(handle, s.id, info);
        if (!started.ok) driver.issues.push({ snakeId: s.id, message: `${def.name}: ${started.error}` });
      }),
    );
    return driver;
  }

  /** Startet die Berechnung der Aktionen für den nächsten Tick. */
  request(state: GameState): void {
    this.results = null;
    this.requestedAt = performance.now();
    if (!this.pool || this.handles.size === 0) {
      this.pending = null;
      this.results = {};
      this.onReady?.();
      return;
    }
    const alive = [...this.handles].filter(([id]) => state.snakes[id]!.alive).map(([, h]) => h);
    const json = JSON.stringify(encodeState(state));
    const p = this.pool.tick(json, alive).then((r) => {
      if (this.pending === p) {
        this.results = r;
        this.onReady?.();
      }
    });
    this.pending = p;
  }

  /** Liegen die Python-Antworten für den nächsten Tick vor? */
  get ready(): boolean {
    return this.results !== null;
  }

  /** Aktionen aller KI-Schlangen. Fehlende Python-Antworten => geradeaus. */
  actions(state: GameState): Map<number, Action> {
    const out = new Map<number, Action>();
    for (const [id, bot] of this.builtins) {
      if (state.snakes[id]!.alive) out.set(id, bot.act(state, id));
    }
    const results = this.results ?? {};
    for (const [id, handle] of this.handles) {
      const raw = results[String(handle)];
      if (raw?.error && !this.reported.has(id)) {
        this.reported.add(id);
        this.issues.push({ snakeId: id, message: `${state.snakes[id]!.name}: ${raw.error}` });
      }
      out.set(id, decodeAction(raw));
    }
    this.results = null;
    this.pending = null;
    return out;
  }

  /**
   * Meldet das Spielende an die KIs, gibt die Python-Handles frei und liefert Fehler- und
   * Laufzeitinfos pro Schlange (für die Statistik).
   */
  async finish(state: GameState): Promise<Map<number, BotRunInfo>> {
    const info = new Map<number, BotRunInfo>();
    if (!this.pool) return info;
    const placements = computeResults(state);
    const handles = [...this.handles];
    this.handles.clear();
    await Promise.all(
      handles.map(async ([id, handle]) => {
        const p = placements.find((pl) => pl.id === id);
        const r = await this.pool!.end(
          handle,
          JSON.stringify({ rank: p?.rank, win_percent: p?.winPercent, survived_ticks: p?.survivedTicks }),
        );
        info.set(id, { errors: r.errors ?? 0, avgMs: r.avg_ms ?? 0, lastError: r.last_error ?? null });
        await this.pool!.unload(handle);
      }),
    );
    return info;
  }
}
