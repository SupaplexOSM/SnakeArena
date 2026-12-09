/**
 * Timer über einen Web Worker. Browser drosseln normale Timer in Hintergrund-Tabs stark
 * (≈ 1 Aufruf pro Sekunde); Worker-Timer sind davon weitgehend ausgenommen. Wichtig für den
 * Mehrspieler-Host, dessen Takt alle Mitspieler betrifft.
 */
export type TimerFns = {
  set: (fn: () => void, ms: number) => number;
  clear: (id: number | undefined) => void;
};

const WORKER_SOURCE = `
const timers = new Map();
onmessage = (e) => {
  const { op, id, ms } = e.data;
  if (op === 'set') timers.set(id, setTimeout(() => { timers.delete(id); postMessage(id); }, ms));
  else if (op === 'clear') { clearTimeout(timers.get(id)); timers.delete(id); }
};`;

let shared: TimerFns | null = null;

/** Worker-basierte Timer, falls verfügbar; sonst die normalen. */
export function workerTimers(): TimerFns {
  if (shared) return shared;
  try {
    const url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
    const worker = new Worker(url);
    const callbacks = new Map<number, () => void>();
    let next = 1;
    worker.onmessage = (e: MessageEvent<number>) => {
      const fn = callbacks.get(e.data);
      callbacks.delete(e.data);
      fn?.();
    };
    shared = {
      set(fn, ms) {
        const id = next++;
        callbacks.set(id, fn);
        worker.postMessage({ op: 'set', id, ms });
        return id;
      },
      clear(id) {
        if (id === undefined) return;
        callbacks.delete(id);
        worker.postMessage({ op: 'clear', id });
      },
    };
  } catch {
    shared = defaultTimers;
  }
  return shared;
}

export const defaultTimers: TimerFns = {
  set: (fn, ms) => setTimeout(fn, ms) as unknown as number,
  clear: (id) => clearTimeout(id),
};
