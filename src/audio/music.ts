import { workerTimers } from '../game/workerTimer';
import { getPrefs, setPrefs } from '../ui/storage';
import { sfx } from './sfx';

/**
 * Chiptune-Musik, live per Web Audio gespielt. Ein kleiner Sequenzer plant die Noten etwas im
 * Voraus auf der Audio-Uhr (stabiles Timing, auch wenn der Browser ruckelt).
 *
 * Zwei eigene Kompositionen:
 * - „Neon Lobby“ (Menü): a-Moll, 96 BPM, ruhige Arpeggien und Melodie
 * - „Grid Runner“ (Spiel): e-Moll, 138 BPM, treibender Bass, Schlagzeug, Lead
 */

type DrumStyle = 'none' | 'soft' | 'full' | 'fill';

interface Bar {
  /** Akkordtöne (für Arpeggio) */
  chord: string[];
  /** Grundton für den Bass */
  bass: string;
  bassStyle: 'half' | 'pulse' | 'drive';
  arp: 'up' | 'updown' | 'none';
  drums: DrumStyle;
  /** 8 Achtel: Note, „-“ = halten, „.“ = Pause */
  lead?: string;
}

interface Track {
  bpm: number;
  bars: Bar[];
  /** Grundlautstärke des Stücks */
  level: number;
}

// --- Komposition -----------------------------------------------------------

const AM = ['A3', 'C4', 'E4'];
const F = ['F3', 'A3', 'C4'];
const C = ['C4', 'E4', 'G4'];
const G = ['G3', 'B3', 'D4'];
const E = ['E3', 'G#3', 'B3'];

const menuLead = [
  'E5 - - D5 C5 - B4 -',
  'A4 - C5 - F5 - E5 -',
  'G4 - C5 - E5 - D5 C5',
  'D5 - - - B4 - - -',
  'E5 - A5 - G5 - E5 -',
  'F5 - E5 - C5 - A4 -',
  'B4 - D5 - G5 - F5 -',
  'E5 - - - G#4 - - -',
];
const menuChords: [string[], string][] = [
  [AM, 'A2'],
  [F, 'F2'],
  [C, 'C3'],
  [G, 'G2'],
  [AM, 'A2'],
  [F, 'F2'],
  [G, 'G2'],
  [E, 'E2'],
];

const MENU: Track = {
  bpm: 96,
  level: 0.8,
  bars: [
    ...menuChords.map(([chord, bass], i) => ({ chord, bass, bassStyle: 'half' as const, arp: 'updown' as const, drums: 'soft' as DrumStyle, lead: menuLead[i] })),
    ...menuChords.map(([chord, bass]) => ({ chord, bass, bassStyle: 'pulse' as const, arp: 'up' as const, drums: 'soft' as DrumStyle })),
  ],
};

const EM = ['E4', 'G4', 'B4'];
const CG = ['C4', 'E4', 'G4'];
const D = ['D4', 'F#4', 'A4'];
const B = ['B3', 'D#4', 'F#4'];
const AMG = ['A3', 'C4', 'E4'];

const gameLead = [
  'E5 . E5 G5 B5 - A5 G5',
  'E5 - - . C5 D5 E5 G5',
  'F#5 - D5 . A4 - D5 F#5',
  'D#5 - - - B4 - D#5 -',
  'E5 . E5 G5 B5 - E6 -',
  'D6 - C6 B5 G5 - E5 -',
  'A5 - G5 - E5 - C5 E5',
  'D#5 - F#5 - B5 - - -',
];
const gameChords: [string[], string][] = [
  [EM, 'E2'],
  [CG, 'C2'],
  [D, 'D2'],
  [B, 'B1'],
  [EM, 'E2'],
  [CG, 'C2'],
  [AMG, 'A1'],
  [B, 'B1'],
];

const GAME: Track = {
  bpm: 138,
  level: 0.7,
  bars: [
    ...gameChords.map(([chord, bass], i) => ({ chord, bass, bassStyle: 'drive' as const, arp: 'none' as const, drums: 'full' as DrumStyle, lead: gameLead[i] })),
    ...gameChords.map(([chord, bass], i) => ({
      chord,
      bass,
      bassStyle: 'drive' as const,
      arp: 'updown' as const,
      drums: (i === 7 ? 'fill' : 'full') as DrumStyle,
    })),
  ],
};

export type TrackName = 'menu' | 'game';
export const TRACKS: Record<TrackName, Track> = { menu: MENU, game: GAME };

// --- Hilfsfunktionen -------------------------------------------------------

const SEMI: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

export function noteFreq(name: string): number {
  const m = /^([A-G])(#|b)?(-?\d)$/.exec(name);
  if (!m) throw new Error(`Unbekannte Note: ${name}`);
  const midi = (Number(m[3]) + 1) * 12 + SEMI[m[1]!]! + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/** Lead-Zeile in Noten mit Startachtel und Länge (in Achteln) zerlegen. */
export function parseLead(line: string): { note: string; start: number; length: number }[] {
  const tokens = line.trim().split(/\s+/);
  const out: { note: string; start: number; length: number }[] = [];
  tokens.forEach((t, i) => {
    if (t === '-' || t === '.') return;
    let length = 1;
    while (tokens[i + length] === '-') length++;
    out.push({ note: t, start: i, length });
  });
  return out;
}

// --- Sequenzer ---------------------------------------------------------------

class Music {
  private desired: TrackName | null = null;
  private current: TrackName | null = null;
  private out: GainNode | null = null;
  private bus: GainNode | null = null;
  private nextTime = 0;
  private step = 0;
  private timer: number | undefined;
  private switchTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly timers = workerTimers();

  constructor() {
    sfx.onUnlock = () => this.apply();
  }

  /** Gewünschtes Stück (wechselt kurz verzögert, damit Bildschirmwechsel nicht stottern). */
  play(name: TrackName | null): void {
    this.desired = name;
    clearTimeout(this.switchTimer);
    this.switchTimer = setTimeout(() => this.apply(), 80);
  }

  /** Nach Änderungen der Einstellungen aufrufen. */
  refresh(): void {
    this.apply(true);
  }

  private enabled(): boolean {
    const p = getPrefs();
    return p.music && p.musicVolume > 0;
  }

  private apply(force = false): void {
    const audio = sfx.audio();
    if (!audio) return;
    const target = this.enabled() ? this.desired : null;
    if (this.bus) this.bus.gain.value = getPrefs().musicVolume * 0.45;
    if (target === this.current && !force) return;
    if (target === this.current && this.current !== null) return;
    this.stopCurrent(audio.ctx);
    this.current = target;
    if (!target) return;
    const { ctx } = audio;
    if (!this.bus) {
      this.bus = ctx.createGain();
      this.bus.connect(ctx.destination);
    }
    this.bus.gain.value = getPrefs().musicVolume * 0.45;
    this.out = ctx.createGain();
    this.out.gain.setValueAtTime(0, ctx.currentTime);
    this.out.gain.linearRampToValueAtTime(TRACKS[target].level, ctx.currentTime + 0.8);
    this.out.connect(this.bus);
    this.step = 0;
    this.nextTime = ctx.currentTime + 0.15;
    this.loop();
  }

  private stopCurrent(ctx: AudioContext): void {
    this.timers.clear(this.timer);
    this.timer = undefined;
    const out = this.out;
    this.out = null;
    if (out) {
      out.gain.cancelScheduledValues(ctx.currentTime);
      out.gain.setValueAtTime(out.gain.value, ctx.currentTime);
      out.gain.linearRampToValueAtTime(0, ctx.currentTime + 0.4);
      setTimeout(() => out.disconnect(), 600);
    }
  }

  private loop = (): void => {
    const audio = sfx.audio();
    if (!audio || !this.out || !this.current) return;
    const { ctx } = audio;
    const track = TRACKS[this.current];
    const stepDur = 60 / track.bpm / 4;
    // Nach langer Pause (Tab im Hintergrund) nicht nachholen
    if (this.nextTime < ctx.currentTime - 0.5) this.nextTime = ctx.currentTime + 0.05;
    while (this.nextTime < ctx.currentTime + 0.25) {
      this.scheduleStep(ctx, audio.noise, track, this.step, this.nextTime, stepDur);
      this.step = (this.step + 1) % (track.bars.length * 16);
      this.nextTime += stepDur;
    }
    this.timer = this.timers.set(this.loop, 30);
  };

  private scheduleStep(ctx: AudioContext, noise: AudioBuffer, track: Track, step: number, t: number, sd: number): void {
    const bar = track.bars[Math.floor(step / 16)]!;
    const s = step % 16;
    const out = this.out!;

    // Arpeggio (16tel)
    if (bar.arp !== 'none') {
      const tones = [...bar.chord.map(noteFreq), noteFreq(bar.chord[0]!) * 2];
      const pattern = bar.arp === 'up' ? [0, 1, 2, 3] : [0, 1, 2, 3, 2, 1];
      const f = tones[pattern[s % pattern.length]!]!;
      this.voice(ctx, out, 'square', f * 2, t, sd * 0.8, 0.035);
    }

    // Bass
    const root = noteFreq(bar.bass);
    if (bar.bassStyle === 'half' && s % 8 === 0) this.voice(ctx, out, 'triangle', root, t, sd * 7.5, 0.22);
    if (bar.bassStyle === 'pulse' && s % 4 === 0) this.voice(ctx, out, 'triangle', s % 8 === 0 ? root : root * 1.5, t, sd * 3, 0.18);
    if (bar.bassStyle === 'drive' && s % 2 === 0) {
      const mult = [1, 1, 2, 1, 1, 2, 1, 1.5][(s / 2) % 8]!;
      this.voice(ctx, out, 'triangle', root * mult, t, sd * 1.6, 0.26);
      this.voice(ctx, out, 'square', root * mult, t, sd * 0.9, 0.03);
    }

    // Schlagzeug
    if (bar.drums !== 'none') {
      const full = bar.drums === 'full' || bar.drums === 'fill';
      if (s === 0 || (full && s === 8) || (full && s === 10 && step % 32 >= 16)) this.kick(ctx, out, t, full ? 0.5 : 0.3);
      if (full && (s === 4 || s === 12)) this.snare(ctx, out, noise, t, 0.22);
      if (bar.drums === 'fill' && s >= 12) this.snare(ctx, out, noise, t, 0.12 + (s - 12) * 0.04);
      if (full ? s % 2 === 0 : s % 4 === 2) this.hat(ctx, out, noise, t, full ? 0.06 : 0.035);
    }

    // Melodie (Achtel)
    if (bar.lead && s % 2 === 0) {
      const eighth = s / 2;
      for (const n of parseLead(bar.lead)) {
        if (n.start !== eighth) continue;
        const dur = n.length * 2 * sd;
        this.voice(ctx, out, 'square', noteFreq(n.note), t, dur * 0.92, 0.075, true);
      }
    }
  }

  /** Ein Ton mit kurzem Anschlag und Ausklang; `vibrato` für die Melodie. */
  private voice(ctx: AudioContext, out: AudioNode, type: OscillatorType, freq: number, t: number, dur: number, vol: number, vibrato = false): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (vibrato && dur > 0.25) {
      const lfo = ctx.createOscillator();
      const depth = ctx.createGain();
      lfo.frequency.value = 5.5;
      depth.gain.setValueAtTime(0, t);
      depth.gain.linearRampToValueAtTime(freq * 0.006, t + dur);
      lfo.connect(depth).connect(osc.frequency);
      lfo.start(t);
      lfo.stop(t + dur + 0.05);
    }
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(vol, t + 0.008);
    gain.gain.setValueAtTime(vol * 0.8, t + Math.max(0.01, dur * 0.6));
    gain.gain.linearRampToValueAtTime(0.0001, t + dur);
    osc.connect(gain).connect(out);
    osc.start(t);
    osc.stop(t + dur + 0.05);
  }

  private kick(ctx: AudioContext, out: AudioNode, t: number, vol: number): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(150, t);
    osc.frequency.exponentialRampToValueAtTime(40, t + 0.14);
    gain.gain.setValueAtTime(vol, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
    osc.connect(gain).connect(out);
    osc.start(t);
    osc.stop(t + 0.2);
  }

  private noiseHit(ctx: AudioContext, out: AudioNode, noise: AudioBuffer, t: number, dur: number, vol: number, type: BiquadFilterType, freq: number): void {
    const src = ctx.createBufferSource();
    src.buffer = noise;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(vol, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(filter).connect(gain).connect(out);
    src.start(t, Math.random() * 0.5);
    src.stop(t + dur + 0.02);
  }

  private snare(ctx: AudioContext, out: AudioNode, noise: AudioBuffer, t: number, vol: number): void {
    this.noiseHit(ctx, out, noise, t, 0.13, vol, 'bandpass', 1900);
    this.voice(ctx, out, 'triangle', 190, t, 0.07, vol * 0.5);
  }

  private hat(ctx: AudioContext, out: AudioNode, noise: AudioBuffer, t: number, vol: number): void {
    this.noiseHit(ctx, out, noise, t, 0.035, vol, 'highpass', 7500);
  }
}

export const music = new Music();

/** M-Taste: allen Ton (Effekte und Musik) gemeinsam aus- bzw. einschalten. Gibt den neuen Zustand zurück. */
export function toggleAllAudio(): boolean {
  const p = getPrefs();
  const on = !(p.sound || p.music);
  setPrefs({ sound: on, music: on });
  music.refresh();
  return on;
}
