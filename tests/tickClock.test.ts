import { afterEach, describe, expect, it, vi } from 'vitest';
import { TickClock } from '../src/game/tickClock';

describe('TickClock', () => {
  afterEach(() => vi.useRealTimers());

  it('tickt im eingestellten Takt', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    let ticks = 0;
    const clock = new TickClock(100, () => true, () => ticks++);
    clock.start();
    vi.advanceTimersByTime(1000);
    expect(ticks).toBe(10);
    clock.stop();
    vi.advanceTimersByTime(1000);
    expect(ticks).toBe(10);
  });

  it('wartet, solange canTick falsch ist, und läuft nach poke sofort weiter', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    let ticks = 0;
    let ready = false;
    const clock = new TickClock(100, () => ready, () => {
      ticks++;
      ready = false;
    });
    clock.start();
    vi.advanceTimersByTime(300);
    expect(ticks).toBe(0);
    ready = true;
    clock.poke();
    expect(ticks).toBe(1);
    clock.stop();
  });

  it('löst bei poke aus einem Tick heraus keinen zweiten Tick aus', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    let ticks = 0;
    const clock: TickClock = new TickClock(100, () => true, () => {
      ticks++;
      clock.poke();
    });
    clock.start();
    vi.advanceTimersByTime(100);
    expect(ticks).toBe(1);
    clock.stop();
  });
});
