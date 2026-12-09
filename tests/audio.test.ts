import { describe, expect, it } from 'vitest';
import { distanceGain } from '../src/audio/eventSounds';
import { TRACKS, noteFreq, parseLead } from '../src/audio/music';
import { createGame } from '../src/engine';

describe('Musik', () => {
  it('rechnet Notennamen in Frequenzen um', () => {
    expect(noteFreq('A4')).toBeCloseTo(440, 5);
    expect(noteFreq('A5')).toBeCloseTo(880, 5);
    expect(noteFreq('C4')).toBeCloseTo(261.63, 1);
    expect(noteFreq('F#4')).toBeCloseTo(369.99, 1);
    expect(noteFreq('Bb3')).toBeCloseTo(233.08, 1);
  });

  it('zerlegt Melodiezeilen in Noten mit Länge', () => {
    expect(parseLead('E5 - - D5 C5 - . B4')).toEqual([
      { note: 'E5', start: 0, length: 3 },
      { note: 'D5', start: 3, length: 1 },
      { note: 'C5', start: 4, length: 2 },
      { note: 'B4', start: 7, length: 1 },
    ]);
  });

  it('alle Stücke sind gültig: 8 Achtel pro Takt, nur bekannte Noten', () => {
    for (const [name, track] of Object.entries(TRACKS)) {
      expect(track.bars.length, name).toBe(16);
      for (const bar of track.bars) {
        for (const n of [...bar.chord, bar.bass]) expect(noteFreq(n)).toBeGreaterThan(20);
        if (bar.lead) {
          expect(bar.lead.trim().split(/\s+/), bar.lead).toHaveLength(8);
          for (const n of parseLead(bar.lead)) expect(noteFreq(n.note)).toBeGreaterThan(100);
        }
      }
    }
  });
});

describe('Lautstärke nach Entfernung', () => {
  const state = createGame({ width: 64, height: 48 }, [{ name: 'A', color: '#fff', kind: 'human' }], 1);
  const listener = { camera: { cx: 32, cy: 24, scale: 10 }, viewWidth: 640, viewHeight: 480 };

  it('ist in der Bildmitte voll und wird zum Rand hin leiser', () => {
    const center = distanceGain(state, listener, 31.5, 23.5);
    const edge = distanceGain(state, listener, 63, 24);
    const far = distanceGain(state, { ...listener, camera: { cx: 5, cy: 5, scale: 20 } }, 60, 45);
    expect(center).toBeCloseTo(1, 2);
    expect(edge).toBeGreaterThan(0.3);
    expect(edge).toBeLessThan(0.7);
    expect(far).toBeLessThan(edge);
    expect(far).toBeGreaterThanOrEqual(0.06);
  });

  it('nimmt bei durchlässigen Rändern den kürzeren Weg', () => {
    const wrapped = createGame({ width: 64, height: 48, wrap: true }, [{ name: 'A', color: '#fff', kind: 'human' }], 1);
    const cam = { camera: { cx: 2, cy: 24, scale: 20 }, viewWidth: 640, viewHeight: 480 };
    expect(distanceGain(wrapped, cam, 62, 24)).toBeGreaterThan(distanceGain(state, cam, 62, 24));
  });
});
