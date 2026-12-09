type AnyFn = (...args: unknown[]) => void;

/** Winziger typisierter Event-Emitter. */
export class Emitter<Events extends Record<string, unknown[]>> {
  private readonly handlers = new Map<keyof Events, Set<AnyFn>>();

  on<K extends keyof Events>(event: K, fn: (...args: Events[K]) => void): () => void {
    let set = this.handlers.get(event);
    if (!set) {
      set = new Set();
      this.handlers.set(event, set);
    }
    const f = fn as unknown as AnyFn;
    set.add(f);
    return () => set!.delete(f);
  }

  protected emit<K extends keyof Events>(event: K, ...args: Events[K]): void {
    for (const fn of this.handlers.get(event) ?? []) fn(...args);
  }
}
