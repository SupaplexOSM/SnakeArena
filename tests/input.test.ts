import { describe, expect, it } from 'vitest';
import { RIGHT } from '../src/engine';
import { KeyboardInput, SPLIT_KEYS } from '../src/game/input';

const key = (code: string) => ({ code, repeat: false }) as KeyboardEvent;

describe('Splitscreen-Tastenbelegung', () => {
  it('trennt WASD/linke Schusstasten von Pfeilen/rechten Schusstasten', () => {
    const p1 = new KeyboardInput(() => RIGHT, SPLIT_KEYS[0]);
    const p2 = new KeyboardInput(() => RIGHT, SPLIT_KEYS[1]);

    expect(p1.handleKey(key('KeyW'))).toBe(true);
    expect(p2.handleKey(key('KeyW'))).toBe(false);
    expect(p1.handleKey(key('ArrowUp'))).toBe(false);
    expect(p2.handleKey(key('ArrowUp'))).toBe(true);

    for (const code of ['ShiftLeft', 'Tab', 'IntlBackslash']) {
      expect(p1.handleKey(key(code))).toBe(true);
      expect(p2.handleKey(key(code))).toBe(false);
    }
    for (const code of ['Numpad0', 'NumpadEnter', 'ShiftRight']) {
      expect(p2.handleKey(key(code))).toBe(true);
      expect(p1.handleKey(key(code))).toBe(false);
    }
    expect(p1.handleKey(key('Space'))).toBe(false);

    const a1 = p1.nextAction(RIGHT);
    const a2 = p2.nextAction(RIGHT);
    expect(a1.shoot).toBe(true);
    expect(a2.shoot).toBe(true);
    expect(a1.turn).toBe(a2.turn);
    expect(a1.turn).not.toBe(0);
  });
});
