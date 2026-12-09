import { describe, expect, it } from 'vitest';
import { distanceGain } from '../src/audio/eventSounds';
import { Arranger, type BarPlan } from '../src/audio/arranger';
import { BASS, DRUMS, FILLS, RHYTHMS, SUITES } from '../src/audio/composition';
import { gameIntensity } from '../src/audio/intensity';
import { noteFreq, parseLead } from '../src/audio/music';
import { SCALES, parseChord, pitchSet, voiceChord } from '../src/audio/theory';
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

  it('alle Stücke sind gültig: Akkorde, Themen, Übergänge und Muster', () => {
    for (const suite of Object.values(SUITES)) {
      for (const piece of suite) {
        expect(piece.sections[piece.start], piece.name).toBeDefined();
        for (const [id, sec] of Object.entries(piece.sections)) {
          const where = `${piece.name}/${id}`;
          for (const bar of sec.bars) for (const c of bar.split(' ')) expect(() => parseChord(c), `${where} ${c}`).not.toThrow();
          for (const next of Object.keys(sec.next)) expect(piece.sections[next], `${where} -> ${next}`).toBeDefined();
          for (const d of sec.drums) if (d !== 'off') expect(DRUMS[d], `${where} ${d}`).toBeDefined();
          if (sec.lead === 'theme') expect(sec.themes?.length, where).toBeGreaterThan(0);
          for (const theme of sec.themes ?? []) {
            expect(theme, where).toHaveLength(sec.bars.length);
            for (const line of theme) {
              expect(line.trim().split(/\s+/), line).toHaveLength(8);
              for (const n of parseLead(line)) expect(noteFreq(n.note)).toBeGreaterThan(100);
            }
          }
        }
      }
    }
    for (const line of Object.values(BASS)) expect(line.split(' ')).toHaveLength(16);
    for (const d of Object.values(DRUMS)) for (const l of [d.k, d.s, d.h]) expect(l).toHaveLength(16);
    for (const f of Object.values(FILLS)) for (const l of [f.k, f.s, f.t]) if (l) expect(l).toHaveLength(16);
    for (const r of Object.values(RHYTHMS).flat()) expect(r).toHaveLength(16);
  });

  it('Akkorde und Tonleitern', () => {
    expect(parseChord('F#m7')).toEqual({ root: 6, tones: [0, 3, 7, 10] });
    expect(voiceChord(parseChord('Bb'), 55)).toEqual([58, 62, 65]);
    // Über H-Dur in e-Moll: Dis statt D
    const pcs = pitchSet(4, SCALES.minor, parseChord('B'));
    expect(pcs).toContain(3);
    expect(pcs).not.toContain(2);
  });
});

describe('Arrangeur', () => {
  const bars = (seed: number, n: number, intensity = 0.4) => {
    const a = new Arranger(SUITES.game, seed);
    a.setIntensity(intensity);
    return Array.from({ length: n }, () => a.nextBar());
  };
  const fingerprint = (b: BarPlan) =>
    JSON.stringify([b.chords.map((c) => c.tones), b.bass, b.arp, b.drums, b.fill, b.lead.map((n) => [n.midi, n.start, n.len])]);

  it('ist deterministisch', () => {
    expect(bars(7, 50).map(fingerprint)).toEqual(bars(7, 50).map(fingerprint));
  });

  it('erzeugt nur spielbare Noten und Takte', () => {
    for (const b of bars(3, 600)) {
      expect(b.bpm).toBeGreaterThan(60);
      expect(b.chords[0]!.at).toBe(0);
      for (const c of b.chords) {
        expect(c.bass).toBeGreaterThanOrEqual(33);
        expect(c.bass).toBeLessThan(45);
      }
      for (const n of b.lead) {
        expect(n.start).toBeGreaterThanOrEqual(0);
        expect(n.start).toBeLessThan(16);
        expect(n.len).toBeGreaterThan(0);
        expect(n.midi).toBeGreaterThanOrEqual(55);
        expect(n.midi).toBeLessThanOrEqual(93);
      }
    }
  });

  it('wiederholt sich auch über lange Zeit kaum', () => {
    // 600 Takte ≈ 17–19 Minuten Spielmusik
    for (const seed of [1, 2, 3]) {
      const list = bars(seed, 600);
      const prints = list.map(fingerprint);
      const windows = new Set<string>();
      for (let i = 0; i + 8 <= prints.length; i++) windows.add(prints.slice(i, i + 8).join('|'));
      expect(windows.size / (prints.length - 7)).toBeGreaterThan(0.97);
      expect(new Set(list.map((b) => b.piece)).size).toBe(SUITES.game.length);
      expect(new Set(list.map((b) => b.transpose)).size).toBeGreaterThan(1);
      expect(new Set(list.map((b) => b.drums)).size).toBeGreaterThan(5);
      expect(new Set(list.map((b) => b.bass)).size).toBeGreaterThan(5);
    }
  });

  it('folgt der Spannung des Spiels', () => {
    const energy = (x: number) => bars(11, 800, x).reduce((s, b) => s + b.energy, 0) / 800;
    expect(energy(0.95)).toBeGreaterThan(energy(0.05) + 0.3);
  });
});

describe('Spannung', () => {
  it('steigt, wenn Schlangen ausscheiden', () => {
    const players = [0, 1, 2, 3].map((i) => ({ name: `P${i}`, color: '#fff', kind: 'human' as const }));
    const state = createGame({ width: 64, height: 48 }, players, 1);
    const start = gameIntensity(state);
    state.snakes[0]!.alive = false;
    state.snakes[1]!.alive = false;
    expect(gameIntensity(state)).toBeGreaterThan(start);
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
