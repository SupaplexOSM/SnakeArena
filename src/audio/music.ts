import { workerTimers } from '../game/workerTimer';
import { getPrefs, setPrefs } from '../ui/storage';
import { Arranger, type BarPlan } from './arranger';
import { ARP, BASS, DRUMS, FILLS, SUITES, type LeadWave, type SuiteName } from './composition';
import { sfx } from './sfx';
import { midiFreq } from './theory';

/**
 * Chiptune-Musik, live per Web Audio gespielt. Ein kleiner Sequenzer plant die Noten etwas im
 * Voraus auf der Audio-Uhr (stabiles Timing, auch wenn der Browser ruckelt).
 *
 * Was gespielt wird, entscheidet Takt für Takt der Arrangeur (`arranger.ts`): Abschnitte, Stücke,
 * Tonarten, Muster und Melodien wechseln laufend, damit die Musik nicht als Schleife wirkt. Im
 * Spiel steuert die Spannung (`setIntensity`) mit, welche Abschnitte gewählt werden.
 *
 * - Menü: „Neon Lobby“ (a-Moll, 96 BPM)
 * - Spiel: „Grid Runner“ (e-Moll, 138 BPM), „Neon Pursuit“ (a-Dorisch, 128 BPM),
 *   „Overclock“ (d-Moll, 146 BPM)
 */

export { noteFreq, parseLead } from './theory';
export type TrackName = SuiteName;

// --- Sequenzer ---------------------------------------------------------------

class Music {
  private desired: TrackName | null = null;
  private current: TrackName | null = null;
  private out: GainNode | null = null;
  private bus: GainNode | null = null;
  private nextTime = 0;
  private step = 0;
  private plan: BarPlan | null = null;
  private arranger: Arranger | null = null;
  private intensity = 0.4;
  private timer: number | undefined;
  private switchTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly timers = workerTimers();
  private waves: { ctx: AudioContext; pulse25: PeriodicWave; pulse12: PeriodicWave } | null = null;

  constructor() {
    sfx.onUnlock = () => this.apply();
  }

  /** Gewünschte Musik (wechselt kurz verzögert, damit Bildschirmwechsel nicht stottern). */
  play(name: TrackName | null): void {
    this.desired = name;
    clearTimeout(this.switchTimer);
    this.switchTimer = setTimeout(() => this.apply(), 80);
  }

  /** Spannung im Spiel, 0 … 1 (siehe `gameIntensity`). */
  setIntensity(x: number): void {
    this.intensity = x;
    this.arranger?.setIntensity(x);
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
    this.out.gain.linearRampToValueAtTime(1, ctx.currentTime + 0.8);
    this.out.connect(this.bus);
    // Jedes Mal ein neuer Seed: jedes Spiel beginnt mit einem anderen Stück und Verlauf
    this.arranger = new Arranger(SUITES[target], (Math.random() * 2 ** 31) | 0);
    if (target === 'game') this.arranger.setIntensity(this.intensity);
    else this.arranger.setIntensity(0.2);
    this.plan = null;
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
    if (!audio || !this.out || !this.arranger) return;
    const { ctx } = audio;
    // Nach langer Pause (Tab im Hintergrund) nicht nachholen
    if (this.nextTime < ctx.currentTime - 0.5) this.nextTime = ctx.currentTime + 0.05;
    while (this.nextTime < ctx.currentTime + 0.25) {
      if (this.step === 0 || !this.plan) this.plan = this.arranger.nextBar();
      const stepDur = 60 / this.plan.bpm / 4;
      this.scheduleStep(ctx, audio.noise, this.plan, this.step, this.nextTime, stepDur);
      this.step = (this.step + 1) % 16;
      this.nextTime += stepDur;
    }
    this.timer = this.timers.set(this.loop, 30);
  };

  private wave(ctx: AudioContext, name: LeadWave): OscillatorType | PeriodicWave {
    if (name === 'square' || name === 'triangle') return name;
    if (!this.waves || this.waves.ctx !== ctx) {
      this.waves = { ctx, pulse25: pulseWave(ctx, 0.25), pulse12: pulseWave(ctx, 0.125) };
    }
    return this.waves[name];
  }

  private scheduleStep(ctx: AudioContext, noise: AudioBuffer, plan: BarPlan, s: number, t: number, sd: number): void {
    const out = this.out!;
    const lvl = plan.level;
    let chordIdx = 0;
    plan.chords.forEach((c, i) => {
      if (c.at <= s) chordIdx = i;
    });
    const chord = plan.chords[chordIdx]!;
    const fill = plan.fill ? FILLS[plan.fill]! : null;
    const inFill = !!fill && s >= fill.from;
    const silent = inFill && !!fill!.silent;

    if (s === 0 && plan.crash) this.crash(ctx, out, noise, t, 0.09 * lvl);

    // Flächen (gefilterter Sägezahn, weich ein- und ausgeblendet)
    if (plan.pad && chord.at === s) {
      const end = plan.chords[chordIdx + 1]?.at ?? 16;
      this.pad(ctx, out, chord.tones, t, (end - s) * sd, 0.022 * lvl);
    }

    // Arpeggio (16tel bzw. Achtel)
    if (plan.arp && !silent) {
      const pattern = ARP[plan.arp];
      if (s % pattern.rate === 0) {
        const tones = [...chord.tones, ...chord.tones.map((m) => m + 12)];
        const idx = pattern.seq[(s / pattern.rate) % pattern.seq.length]!;
        const midi = tones[idx % tones.length]! + 12 + plan.arpOctave;
        const vol = (plan.lead.length > 0 ? 0.03 : 0.04) * lvl;
        this.voice(ctx, out, 'square', midiFreq(midi), t, sd * pattern.rate * 0.8, vol);
      }
    }

    // Bass
    if (!silent) {
      const tokens = BASS[plan.bass].split(' ');
      const tok = tokens[s]!;
      if (tok !== '-' && tok !== '.') {
        let len = 1;
        while (tokens[s + len] === '-') len++;
        const iv = chord.intervals;
        const offset = tok === 'R' ? 0 : tok === 'O' ? 12 : tok === '5' ? 7 : tok === 'L' ? -5 : tok === '3' ? iv[1]! : (iv[3] ?? 10);
        const f = midiFreq(chord.bass + offset);
        this.voice(ctx, out, 'triangle', f, t, sd * len * 0.85, (len >= 4 ? 0.22 : 0.25) * lvl);
        if (plan.bassGrit) this.voice(ctx, out, 'square', f, t, sd * Math.min(len, 2) * 0.5, 0.028 * lvl);
      }
    }

    // Schlagzeug
    if (plan.drums && !silent) {
      const kit = DRUMS[plan.drums]!;
      const v = kit.vol * lvl;
      const k = (inFill && fill!.k ? fill!.k : kit.k)[s];
      const sn = (inFill && fill!.s ? fill!.s : kit.s)[s];
      const hh = inFill && (fill!.s || fill!.t) ? '.' : kit.h[s];
      if (k === 'x' || k === 'o') this.kick(ctx, out, t, (k === 'x' ? 0.5 : 0.3) * v);
      if (sn === 'x') this.snare(ctx, out, noise, t, (inFill ? 0.12 + (s - fill!.from) * 0.025 : 0.22) * v);
      if (sn === 'g') this.snare(ctx, out, noise, t, 0.07 * v);
      if (hh === 'x') this.hat(ctx, out, noise, t, 0.055 * v, 0.035);
      if (hh === 'o') this.hat(ctx, out, noise, t, 0.05 * v, 0.14);
      if (inFill && fill!.t?.[s] === 'x') this.tom(ctx, out, t, 230 - (s - fill!.from) * 14, 0.32 * v);
    } else if (!plan.drums && inFill && fill!.s?.[s] === 'x') {
      this.snare(ctx, out, noise, t, (0.08 + (s - fill!.from) * 0.03) * lvl);
    }

    // Melodie (+ Echo drei Sechzehntel später)
    const wave = this.wave(ctx, plan.leadWave);
    const leadVol = (plan.leadWave === 'triangle' ? 0.12 : plan.leadWave === 'square' ? 0.075 : 0.065) * lvl;
    for (const n of plan.lead) {
      if (n.start !== s) continue;
      const dur = n.len * sd;
      this.voice(ctx, out, wave, midiFreq(n.midi), t, dur * 0.92, leadVol, true);
      if (plan.echo) this.voice(ctx, out, wave, midiFreq(n.midi), t + 3 * sd, Math.min(dur, 4 * sd) * 0.8, leadVol * 0.35);
    }
  }

  /** Ein Ton mit kurzem Anschlag und Ausklang; `vibrato` für die Melodie. */
  private voice(ctx: AudioContext, out: AudioNode, type: OscillatorType | PeriodicWave, freq: number, t: number, dur: number, vol: number, vibrato = false): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    if (typeof type === 'string') osc.type = type as OscillatorType;
    else osc.setPeriodicWave(type);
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

  private hat(ctx: AudioContext, out: AudioNode, noise: AudioBuffer, t: number, vol: number, dur: number): void {
    this.noiseHit(ctx, out, noise, t, dur, vol, 'highpass', 7500);
  }

  private crash(ctx: AudioContext, out: AudioNode, noise: AudioBuffer, t: number, vol: number): void {
    this.noiseHit(ctx, out, noise, t, 1.1, vol, 'highpass', 5000);
  }

  private tom(ctx: AudioContext, out: AudioNode, t: number, freq: number, vol: number): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, t);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.55, t + 0.16);
    gain.gain.setValueAtTime(vol, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
    osc.connect(gain).connect(out);
    osc.start(t);
    osc.stop(t + 0.22);
  }

  private pad(ctx: AudioContext, out: AudioNode, tones: number[], t: number, dur: number, vol: number): void {
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 1100;
    const gain = ctx.createGain();
    const attack = Math.min(0.25, dur * 0.3);
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(vol, t + attack);
    gain.gain.setValueAtTime(vol, t + dur * 0.75);
    gain.gain.linearRampToValueAtTime(0.0001, t + dur);
    filter.connect(gain).connect(out);
    for (const [i, m] of tones.entries()) {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(midiFreq(m), t);
      osc.detune.value = (i % 2 ? 1 : -1) * 6;
      osc.connect(filter);
      osc.start(t);
      osc.stop(t + dur + 0.05);
    }
  }
}

/** Pulswelle mit Tastverhältnis `duty` (klassischer Chiptune-Klang, dünner als Rechteck). */
function pulseWave(ctx: AudioContext, duty: number): PeriodicWave {
  const n = 32;
  const real = new Float32Array(n);
  const imag = new Float32Array(n);
  for (let k = 1; k < n; k++) real[k] = (2 / (k * Math.PI)) * Math.sin(k * Math.PI * duty);
  return ctx.createPeriodicWave(real, imag);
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
