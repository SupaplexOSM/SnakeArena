/**
 * Taktgeber für Spielticks, unabhängig von der Bildwiederholrate.
 *
 * Ticks laufen über Timer statt über requestAnimationFrame. So bleibt das Spieltempo auch dann
 * korrekt, wenn der Browser das Zeichnen drosselt. Ist `canTick()` falsch (KI-Antworten fehlen
 * noch), wartet die Uhr und läuft weiter, sobald `poke()` aufgerufen wird.
 */
import { defaultTimers, type TimerFns } from './workerTimer';

export class TickClock {
  private timer: number | undefined;
  private nextAt = 0;
  private running = false;
  private inPump = false;

  constructor(
    private readonly tickMs: number,
    private readonly canTick: () => boolean,
    private readonly onTick: () => void,
    private readonly timers: TimerFns = defaultTimers,
  ) {}

  start(): void {
    this.running = true;
    this.nextAt = performance.now() + this.tickMs;
    this.schedule(this.tickMs);
  }

  stop(): void {
    this.running = false;
    this.timers.clear(this.timer);
  }

  /** Neue Informationen (z. B. KI-Antworten) – sofort prüfen, ob ein Tick fällig ist. */
  poke(): void {
    // Aufrufe aus einem laufenden Tick heraus ignorieren (sonst doppelte Ticks).
    if (this.running && !this.inPump) this.pump();
  }

  private schedule(delay: number): void {
    this.timers.clear(this.timer);
    this.timer = this.timers.set(() => this.pump(), Math.max(0, delay));
  }

  private pump(): void {
    if (!this.running || this.inPump) return;
    this.inPump = true;
    try {
      this.pumpInner();
    } finally {
      this.inPump = false;
    }
  }

  private pumpInner(): void {
    let now = performance.now();
    // Nach langen Unterbrechungen (z. B. Tab im Hintergrund) nicht „nachrennen“.
    if (now - this.nextAt > 500) this.nextAt = now;
    let done = 0;
    while (this.running && now >= this.nextAt && done < 5) {
      if (!this.canTick()) {
        // Gleich noch einmal prüfen; `poke()` weckt die Uhr früher.
        this.schedule(15);
        return;
      }
      this.onTick();
      this.nextAt += this.tickMs;
      done++;
      now = performance.now();
    }
    if (this.running) this.schedule(this.nextAt - performance.now());
  }
}
