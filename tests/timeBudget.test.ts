import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  BROWSER_BUDGET,
  NATIVE_BUDGET,
  RisingBudget,
  timeBudgetMs,
  toleranceMs,
  waitLimitMs,
} from '../src/ai/timeBudget';

describe('Zeitbudget', () => {
  it('Browser: Werte aus dem Plan (85 ms Takt)', () => {
    expect(timeBudgetMs(85, 1, BROWSER_BUDGET)).toBe(57);
    expect(timeBudgetMs(85, 2, BROWSER_BUDGET)).toBe(28);
    expect(timeBudgetMs(85, 3, BROWSER_BUDGET)).toBe(19);
    expect(timeBudgetMs(85, 4, BROWSER_BUDGET)).toBe(15); // Minimum
    expect(timeBudgetMs(250, 1, BROWSER_BUDGET)).toBe(60); // Maximum
    expect(timeBudgetMs(40, 2, BROWSER_BUDGET)).toBe(15);
  });

  it('Turnier/headless: alle KIs nacheinander in einem Prozess', () => {
    expect(timeBudgetMs(85, 2, NATIVE_BUDGET)).toBe(28);
    expect(timeBudgetMs(85, 3, NATIVE_BUDGET)).toBe(19);
    expect(timeBudgetMs(85, 4, NATIVE_BUDGET)).toBe(14);
    expect(timeBudgetMs(85, 16, NATIVE_BUDGET)).toBe(10);
    expect(timeBudgetMs(250, 1, NATIVE_BUDGET)).toBe(50);
  });

  it('mehr KIs oder kürzerer Takt bedeuten nie mehr Budget', () => {
    for (const p of [BROWSER_BUDGET, NATIVE_BUDGET]) {
      for (let k = 1; k < 16; k++) {
        for (let t = 40; t < 250; t += 10) {
          expect(timeBudgetMs(t, k + 1, p)).toBeLessThanOrEqual(timeBudgetMs(t, k, p));
          expect(timeBudgetMs(t, k, p)).toBeLessThanOrEqual(timeBudgetMs(t + 10, k, p));
        }
      }
    }
  });

  it('Wartegrenze bleibt im Takt, solange das Minimum nicht greift', () => {
    for (let k = 1; k <= 3; k++) {
      const b = timeBudgetMs(85, k, BROWSER_BUDGET);
      expect(waitLimitMs(b, k)).toBeLessThan(85);
    }
    expect(toleranceMs(10)).toBe(2);
    expect(toleranceMs(50)).toBe(5);
  });

  it('steigt im Spiel nur (KIs scheiden aus), bei neuem Takt neu', () => {
    const r = new RisingBudget(BROWSER_BUDGET);
    expect(r.next(85, 3)).toBe(19);
    expect(r.next(85, 2)).toBe(28);
    expect(r.next(85, 3)).toBe(28);
    expect(r.next(42.5, 3)).toBe(15);
  });
});

// --- PythonPool mit nachgebildetem Worker ---------------------------------------------

interface Msg {
  id: number;
  type: string;
  handles?: number[];
  budgetMs?: number;
  handle?: number;
}

class FakeWorker {
  static all: FakeWorker[] = [];
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  readonly inbox: Msg[] = [];
  constructor() {
    FakeWorker.all.push(this);
  }
  postMessage(msg: Msg): void {
    if (msg.type === 'tick') this.inbox.push(msg);
    else queueMicrotask(() => this.reply(msg.id, msg.type === 'load' ? { ok: true } : {}));
  }
  reply(id: number, result: unknown): void {
    this.onmessage?.({ data: { id, ok: true, result } });
  }
  /** Beantwortet den ältesten offenen Tick: jede KI fährt links. */
  answerTick(): Msg {
    const m = this.inbox.shift()!;
    this.reply(m.id, Object.fromEntries(m.handles!.map((h) => [String(h), { turn: -1, shoot: false, ms: 1 }])));
    return m;
  }
  terminate(): void {}
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('PythonPool', () => {
  beforeAll(() => {
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('location', { href: 'http://localhost/' });
  });
  afterAll(() => vi.unstubAllGlobals());

  async function makePool(workers: number, ais: number) {
    FakeWorker.all = [];
    const { PythonPool } = await import('../src/ai/pythonPool');
    const pool = new PythonPool();
    const ready = pool.ensureWorkers(workers);
    // init beantworten
    await ready;
    const handles: number[] = [];
    // gleichzeitig laden, wie AiDriver.create
    const loaded = await Promise.all(Array.from({ length: ais }, (_, i) => pool.load('', `ki${i}`)));
    for (const l of loaded) handles.push(l.handle);
    return { pool, handles };
  }

  it('verteilt gleichzeitig geladene KIs auf alle Worker', async () => {
    const { pool, handles } = await makePool(3, 3);
    expect(pool.maxPerWorker(handles)).toBe(1);
  });

  it('übergibt das Budget, zählt KIs pro Worker und rotiert die Reihenfolge', async () => {
    const { pool, handles } = await makePool(2, 4);
    expect(pool.maxPerWorker(handles)).toBe(2);
    expect(pool.maxPerWorker(handles.slice(0, 1))).toBe(1);

    const p1 = pool.tick('{}', handles, 28);
    const first = FakeWorker.all.map((w) => w.answerTick());
    const r1 = await p1;
    expect(Object.keys(r1).sort()).toEqual(handles.map(String).sort());
    expect(first.every((m) => m.budgetMs === 28)).toBe(true);

    const p2 = pool.tick('{}', handles, 28);
    const second = FakeWorker.all.map((w) => w.answerTick());
    await p2;
    // jede KI kommt einmal zuerst dran
    expect(second[0]!.handles).toEqual([...first[0]!.handles!].reverse());
  });

  it('gibt einem noch rechnenden Worker keinen neuen Auftrag', async () => {
    const { pool, handles } = await makePool(2, 2);
    const [w0, w1] = FakeWorker.all;
    const p1 = pool.tick('{}', handles, 20);
    w1!.answerTick(); // w0 hängt noch
    await flush();
    const p2 = pool.tick('{}', handles, 20);
    expect(w0!.inbox).toHaveLength(1); // kein zweiter Auftrag
    w1!.answerTick();
    const r2 = await p2;
    // KI auf dem belegten Worker fehlt => Timeout im Driver
    expect(Object.keys(r2)).toHaveLength(1);
    w0!.answerTick();
    await p1;
    await flush();
    const p3 = pool.tick('{}', handles, 20);
    FakeWorker.all.forEach((w) => w.answerTick());
    expect(Object.keys(await p3)).toHaveLength(2);
  });
});
