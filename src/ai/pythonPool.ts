import type { RawActionResult } from './protocol';

/** Ein Worker mit eigener Pyodide-Instanz. */
class WorkerClient {
  private worker: Worker;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  readonly handles = new Set<number>();
  dead = false;
  /** Rechnet noch an einem Tick-Auftrag. */
  busy = false;
  ready: Promise<unknown>;

  constructor(indexURL: string) {
    this.worker = new Worker(new URL('./pyWorker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
      const p = this.pending.get(e.data.id);
      if (!p) return;
      this.pending.delete(e.data.id);
      if (e.data.ok) p.resolve(e.data.result);
      else p.reject(new Error(e.data.error));
    };
    this.worker.onerror = (e) => this.fail(new Error(e.message || 'Worker-Fehler'));
    this.ready = this.request({ type: 'init', indexURL }, 120_000);
  }

  request<T = unknown>(msg: Record<string, unknown>, timeoutMs = 10_000): Promise<T> {
    if (this.dead) return Promise.reject(new Error('Python-Worker wurde beendet'));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('timeout'));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v as T);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.worker.postMessage({ id, ...msg });
    });
  }

  /** Worker hart beenden (z. B. bei einer KI in einer Endlosschleife). */
  fail(err: Error): void {
    if (this.dead) return;
    this.dead = true;
    this.worker.terminate();
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }
}

export interface LoadResult {
  ok: boolean;
  name?: string;
  author?: string;
  error?: string;
}

/**
 * Pool aus Pyodide-Workern. KIs werden reihum verteilt; jeder Worker rechnet seine KIs
 * nacheinander, die Worker arbeiten parallel. Hängt ein Worker länger als `hangTimeoutMs`, wird er
 * beendet und seine KIs fahren ab dann geradeaus.
 */
export class PythonPool {
  private workers: WorkerClient[] = [];
  private readonly byHandle = new Map<number, WorkerClient>();
  private nextHandle = 1;
  private readonly indexURL = new URL(`${import.meta.env.BASE_URL}pyodide/`, location.href).href;
  hangTimeoutMs = 4000;
  /** Zähler für die Reihenfolge der KIs innerhalb eines Workers (rotiert jeden Tick). */
  private tickNo = 0;

  /** Stellt sicher, dass mindestens `n` funktionierende Worker bereitstehen. */
  async ensureWorkers(n: number): Promise<void> {
    this.workers = this.workers.filter((w) => !w.dead);
    while (this.workers.length < n) this.workers.push(new WorkerClient(this.indexURL));
    await Promise.all(this.workers.map((w) => w.ready));
  }

  get size(): number {
    return this.workers.length;
  }

  async load(source: string, name: string): Promise<{ handle: number; result: LoadResult }> {
    const alive = this.workers.filter((w) => !w.dead);
    if (alive.length === 0) throw new Error('Keine Python-Worker verfügbar');
    const worker = alive.reduce((a, b) => (b.handles.size < a.handles.size ? b : a));
    const handle = this.nextHandle++;
    // Sofort eintragen: Werden mehrere KIs gleichzeitig geladen, verteilen sie sich so auf die Worker
    worker.handles.add(handle);
    let result: LoadResult;
    try {
      result = await worker.request<LoadResult>({ type: 'load', handle, source, name });
    } catch (err) {
      worker.handles.delete(handle);
      throw err;
    }
    if (result.ok) this.byHandle.set(handle, worker);
    else worker.handles.delete(handle);
    return { handle, result };
  }

  async start(handle: number, me: number, infoJson: string): Promise<LoadResult> {
    const w = this.byHandle.get(handle);
    if (!w || w.dead) return { ok: false, error: 'Worker nicht verfügbar' };
    return w.request<LoadResult>({ type: 'start', handle, me, info: infoJson });
  }

  /** Größte Zahl der `handles` auf einem Worker – so viele KIs rechnen nacheinander. */
  maxPerWorker(handles: number[]): number {
    const count = new Map<WorkerClient, number>();
    for (const h of handles) {
      const w = this.byHandle.get(h);
      if (w && !w.dead) count.set(w, (count.get(w) ?? 0) + 1);
    }
    return Math.max(1, ...count.values());
  }

  /**
   * Aktionen für alle `handles` mit Zeitbudget `budgetMs` pro KI. Fehlende Antworten (Fehler,
   * hängender Worker) fehlen im Ergebnis. Ein Worker, der den vorigen Tick noch rechnet, bekommt
   * keinen neuen Auftrag – seine KIs fehlen in diesem Tick, statt dass sich Verspätungen aufstauen.
   * Die Reihenfolge der KIs eines Workers rotiert, damit keine dauerhaft hinten steht.
   * `onPart` erhält die Antworten jedes Workers, sobald sie da sind (vor dem Gesamtergebnis).
   */
  async tick(
    stateJson: string,
    handles: number[],
    budgetMs?: number,
    onPart?: (part: Record<string, RawActionResult>) => void,
  ): Promise<Record<string, RawActionResult>> {
    const groups = new Map<WorkerClient, number[]>();
    for (const h of handles) {
      const w = this.byHandle.get(h);
      if (!w || w.dead || w.busy) continue;
      const list = groups.get(w);
      if (list) list.push(h);
      else groups.set(w, [h]);
    }
    const shift = this.tickNo++;
    const parts = await Promise.all(
      [...groups].map(async ([w, list]) => {
        const r = shift % list.length;
        const hs = [...list.slice(r), ...list.slice(0, r)];
        let part: Record<string, RawActionResult>;
        w.busy = true;
        try {
          part = await w.request<Record<string, RawActionResult>>({ type: 'tick', state: stateJson, handles: hs, budgetMs }, this.hangTimeoutMs);
        } catch (err) {
          w.fail(err instanceof Error ? err : new Error(String(err)));
          part = Object.fromEntries(hs.map((h) => [String(h), { turn: 0, shoot: false, ms: 0, error: 'KI reagiert nicht (Worker beendet)' }]));
        } finally {
          w.busy = false;
        }
        onPart?.(part);
        return part;
      }),
    );
    return Object.assign({}, ...parts);
  }

  async end(handle: number, resultJson: string): Promise<{
    errors?: number;
    last_error?: string | null;
    avg_ms?: number;
    max_ms?: number;
    moves?: number;
    avg_budget_ms?: number | null;
  }> {
    const w = this.byHandle.get(handle);
    if (!w || w.dead) return {};
    try {
      return await w.request({ type: 'end', handle, result: resultJson });
    } catch {
      return {};
    }
  }

  async unload(handle: number): Promise<void> {
    const w = this.byHandle.get(handle);
    this.byHandle.delete(handle);
    if (!w) return;
    w.handles.delete(handle);
    if (!w.dead) await w.request({ type: 'unload', handle }).catch(() => undefined);
  }

  isAlive(handle: number): boolean {
    const w = this.byHandle.get(handle);
    return !!w && !w.dead;
  }
}

let shared: PythonPool | null = null;

/** Gemeinsamer Pool für die ganze Seite (Pyodide wird nur einmal pro Worker geladen). */
export function getPythonPool(): PythonPool {
  shared ??= new PythonPool();
  return shared;
}

/** Sinnvolle Worker-Anzahl für `bots` Python-KIs. */
export function workerCountFor(bots: number): number {
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
  return Math.max(1, Math.min(bots, 6, Math.max(1, cores - 1)));
}

/**
 * Lädt Pyodide schon im Hintergrund (z. B. im Setup oder in der Lobby), damit der Spielstart
 * nicht auf den Download warten muss. `aiIds` = gewählte KIs; ohne Python-KIs passiert nichts.
 * Spätere `ensureWorkers`-Aufrufe warten auf dieselben, bereits ladenden Worker.
 */
export function preloadPython(pythonBots: number): void {
  if (pythonBots <= 0) return;
  getPythonPool()
    .ensureWorkers(workerCountFor(pythonBots))
    .catch(() => undefined); // Fehler zeigt dann der eigentliche Spielstart an
}
