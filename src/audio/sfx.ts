import type { ExtraType } from '../engine';
import { getPrefs } from '../ui/storage';

/**
 * Retro-Soundeffekte, zur Laufzeit per Web Audio erzeugt (keine Audiodateien).
 * Der AudioContext entsteht erst bei der ersten Benutzeraktion (Browser-Vorgabe).
 */
class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  /** Begrenzung gleichartiger Sounds pro Zeitfenster (z. B. viele Schüsse in der KI-Arena) */
  private readonly lastPlayed = new Map<string, number>();

  /** Muss aus einer Benutzeraktion heraus aufgerufen werden (Klick, Taste). */
  unlock(): void {
    if (!this.ctx) {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      this.ctx = new Ctx();
      this.master = this.ctx.createGain();
      this.master.connect(this.ctx.destination);
      // Weißes Rauschen für Explosionen und Nitro
      const len = this.ctx.sampleRate;
      this.noiseBuffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = this.noiseBuffer.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      // Sobald der Browser den Ton tatsächlich freigibt (evtl. erst bei einer späteren Aktion),
      // die Musik neu ansetzen – vorher geplante Noten wären sonst verloren.
      this.ctx.addEventListener('statechange', () => {
        if (this.ctx?.state === 'running') this.onUnlock?.();
      });
    }
    // Manche Browser zählen nur bestimmte Ereignisse als Benutzeraktion (Firefox z. B. eher
    // keyup/click, Safari touchend): daher bei jeder Aktion erneut versuchen.
    if (this.ctx.state !== 'running') void this.ctx.resume().catch(() => {});
    this.onUnlock?.();
  }

  /** Ist der Ton freigegeben? */
  get unlocked(): boolean {
    return this.ctx?.state === 'running';
  }

  /** Wird nach dem Entsperren aufgerufen (Musik kann dann starten). */
  onUnlock: (() => void) | null = null;

  private ready(key: string, minGapMs: number): AudioContext | null {
    const prefs = getPrefs();
    if (!prefs.sound || prefs.volume <= 0 || !this.ctx || !this.master || this.ctx.state !== 'running') return null;
    const now = performance.now();
    if (now - (this.lastPlayed.get(key) ?? -Infinity) < minGapMs) return null;
    this.lastPlayed.set(key, now);
    this.master.gain.value = prefs.volume * 0.5;
    return this.ctx;
  }

  /** Ton mit Tonhöhen- und Lautstärkeverlauf. */
  private tone(
    ctx: AudioContext,
    type: OscillatorType,
    from: number,
    to: number,
    duration: number,
    volume: number,
    delay = 0,
  ): void {
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(from, t0);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t0 + duration);
    gain.gain.setValueAtTime(volume, t0);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + duration);
    osc.connect(gain).connect(this.master!);
    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  }

  /** Gefiltertes Rauschen (Explosion, Zischen). */
  private noise(ctx: AudioContext, duration: number, volume: number, filterFrom: number, filterTo: number, type: BiquadFilterType = 'lowpass', delay = 0): void {
    const t0 = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.setValueAtTime(filterFrom, t0);
    filter.frequency.exponentialRampToValueAtTime(Math.max(30, filterTo), t0 + duration);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(volume, t0);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + duration);
    src.connect(filter).connect(gain).connect(this.master!);
    src.start(t0);
    src.stop(t0 + duration + 0.02);
  }

  /** `vol`: Lautstärkefaktor 0–1 (Entfernung zur Kamera, eigene Schlange). */
  shot(heavy: boolean, vol = 1): void {
    const ctx = this.ready(heavy ? 'heavy' : 'shot', vol > 0.5 ? 40 : 90);
    if (!ctx) return;
    if (heavy) {
      this.tone(ctx, 'sawtooth', 260, 60, 0.28, 0.35 * vol);
      this.noise(ctx, 0.2, 0.25 * vol, 1800, 200);
    } else {
      this.tone(ctx, 'square', 1100, 240, 0.09, 0.18 * vol);
    }
  }

  wallHit(vol = 1): void {
    const ctx = this.ready('wallhit', 50);
    if (!ctx) return;
    this.noise(ctx, 0.07, 0.25 * vol, 3000, 600, 'bandpass');
  }

  explosion(big = false, vol = 1): void {
    const ctx = this.ready(big ? 'boom-big' : 'boom', 70);
    if (!ctx) return;
    this.noise(ctx, big ? 0.7 : 0.45, 0.5 * vol, big ? 2500 : 1800, 60);
    this.tone(ctx, 'triangle', big ? 120 : 160, 40, big ? 0.5 : 0.35, 0.3 * vol);
  }

  /** `own`: eigene Schlange (mit kleiner Abschiedsmelodie). */
  death(own = false, vol = 1): void {
    const ctx = this.ready(own ? 'death-own' : 'death', 60);
    if (!ctx) return;
    this.noise(ctx, 0.5, 0.45 * vol, 2200, 80);
    if (own) {
      [523, 392, 311, 196].forEach((f, i) => this.tone(ctx, 'square', f, f * 0.97, 0.12, 0.16 * Math.max(vol, 0.5), i * 0.1));
    }
  }

  pickup(type: ExtraType, vol = 1): void {
    const ctx = this.ready(`pickup-${type}`, 60);
    if (!ctx) return;
    const base = type === 'shield' ? 523 : type === 'heavy' ? 392 : 659;
    [1, 1.26, 1.5, 2].forEach((m, i) => this.tone(ctx, 'triangle', base * m, base * m, 0.07, 0.18 * vol, i * 0.05));
  }

  nitro(vol = 1): void {
    const ctx = this.ready('nitro', 80);
    if (!ctx) return;
    this.noise(ctx, 0.45, 0.35 * vol, 400, 4000, 'bandpass');
    this.tone(ctx, 'sawtooth', 90, 300, 0.35, 0.14 * vol);
  }

  countdown(go: boolean): void {
    const ctx = this.ready(go ? 'go' : 'count', 150);
    if (!ctx) return;
    if (go) this.tone(ctx, 'square', 880, 880, 0.35, 0.2);
    else this.tone(ctx, 'square', 440, 440, 0.12, 0.18);
  }

  suddenDeath(): void {
    const ctx = this.ready('sd', 400);
    if (!ctx) return;
    this.tone(ctx, 'sawtooth', 110, 55, 0.6, 0.3);
    this.noise(ctx, 0.5, 0.2, 600, 80);
  }

  win(): void {
    const ctx = this.ready('jingle', 500);
    if (!ctx) return;
    [523, 659, 784, 1047, 784, 1047].forEach((f, i) => this.tone(ctx, 'square', f, f, 0.14, 0.16, i * 0.11));
  }

  lose(): void {
    const ctx = this.ready('jingle', 500);
    if (!ctx) return;
    [392, 330, 262, 196].forEach((f, i) => this.tone(ctx, 'triangle', f, f * 0.98, 0.2, 0.2, i * 0.16));
  }

  /** Gemeinsamer AudioContext und Rauschpuffer (für die Musik), sobald entsperrt. */
  audio(): { ctx: AudioContext; noise: AudioBuffer } | null {
    return this.ctx && this.noiseBuffer ? { ctx: this.ctx, noise: this.noiseBuffer } : null;
  }

  blip(): void {
    const ctx = this.ready('blip', 30);
    if (!ctx) return;
    this.tone(ctx, 'square', 660, 990, 0.05, 0.08);
  }
}

export const sfx = new Sfx();
