import { computeResults, suddenDeathInfo, type DeathCause, type GameState, type TickEvents } from '../engine';
import { markTick } from '../render/motion';
import { playEventSounds } from '../audio/eventSounds';
import { gameIntensity } from '../audio/intensity';
import { music, toggleAllAudio } from '../audio/music';
import { sfx } from '../audio/sfx';
import { fitCamera } from '../render/camera';
import { CameraController } from '../render/cameraController';
import { EXTRA_COLORS, EXTRA_LABELS, spawnEventEffects } from '../render/fx';
import { Renderer } from '../render/renderer';
import { formatTime, h } from './dom';
import { enableKeyNav } from './keyNav';
import { getPrefs, setPrefs } from './storage';

export const CAUSE_TEXT: Record<DeathCause, string> = {
  wall: 'Wand',
  trail: 'Spur',
  self: 'Eigene Spur',
  headon: 'Frontal',
  heavy: 'Heavy Shot',
  suddendeath: 'Sudden Death',
  left: 'Verlassen',
};

/** So lange nach Spielende ignoriert das Ergebnis-Menü die Pfeiltasten. */
export const RESULTS_ARM_MS = 500;

export interface ResultButton {
  label: string;
  onClick: () => void;
  primary?: boolean;
}

/**
 * Spielansicht: Spielfeld mit Kamera, HUD (Zeit, Spieler, Schuss, Nitro, Extras, Sudden Death),
 * Countdown, Hinweise, Pause- und Ergebnis-Overlay. Kennt keine Spiellogik – Einzelspiel, Host und
 * Client steuern sie von außen.
 */
export class GameView {
  readonly canvas = h('canvas', { class: 'play-canvas' });
  readonly renderer: Renderer;
  readonly camera: CameraController;
  state: GameState | null = null;
  humanId: number | null = null;
  /** Wird in jedem Frame vor dem Zeichnen aufgerufen. */
  onFrame: ((now: number, dt: number) => void) | null = null;

  private readonly timeEl = h('span', {}, '00:00');
  private readonly aliveEl = h('span', {});
  private readonly playersEl = h('div', { class: 'hud-players' });
  private readonly shotFill = h('i', { class: 'shotbar-fill' });
  private readonly shotBar = h('span', { class: 'shotbar', title: 'Schuss bereit' }, this.shotFill);
  private readonly nitroLabel = h('span', { class: 'hud-label' }, 'Nitro');
  private readonly nitroFill = h('i', { class: 'shotbar-fill' });
  private readonly nitroBar = h('span', { class: 'shotbar nitrobar', title: 'Nitro-Ladung' }, this.nitroFill);
  private readonly effectsEl = h('span', { class: 'hud-effects' });
  private readonly sdEl = h('span', { class: 'hud-sd' });
  private readonly countdownEl = h('div', { class: 'overlay countdown hidden' });
  private readonly toastEl = h('div', { class: 'toast hidden' });
  private readonly pauseEl = h('div', { class: 'overlay dim hidden' });
  private readonly overEl = h('div', { class: 'overlay dim hidden' });
  private readonly issuesEl = h('div', { class: 'issues' });
  readonly statsEl: HTMLElement;
  private raf = 0;
  private last = performance.now();
  private lastEffects = '';
  private lastSd = '';
  private stopResultsNav: (() => void) | null = null;

  constructor(container: HTMLElement, help: string) {
    this.statsEl = h(
      'div',
      { class: 'hud-stats' },
      h('span', { class: 'hud-label' }, 'Zeit'),
      this.timeEl,
      h('span', { class: 'hud-label' }, 'Aktiv'),
      this.aliveEl,
      h('span', { class: 'hud-label' }, 'Schuss'),
      this.shotBar,
      this.nitroLabel,
      this.nitroBar,
      this.effectsEl,
      this.sdEl,
    );
    container.append(
      h(
        'div',
        { class: 'screen play-screen' },
        h('header', { class: 'hud' }, this.statsEl, this.playersEl),
        h('div', { class: 'play-area' }, this.canvas, this.countdownEl, this.toastEl, this.issuesEl, this.pauseEl, this.overEl),
        h('footer', { class: 'help' }, help),
      ),
    );
    this.renderer = new Renderer(this.canvas);
    this.camera = new CameraController(this.canvas);
    this.raf = requestAnimationFrame(this.frame);
    music.play('game');
  }

  /** Neues Spiel anzeigen. Große Felder: Kamera folgt der eigenen Schlange. */
  setGame(state: GameState, humanId: number | null): void {
    this.state = state;
    this.humanId = humanId;
    this.renderer.particles.clear();
    this.camera.setState(state);
    const rect = this.canvas.getBoundingClientRect();
    const fit = fitCamera(state.grid.width, state.grid.height, rect.width, rect.height);
    if (humanId !== null && fit.scale < 12) this.camera.follow(humanId);
    else this.camera.fit();
    this.hideResults();
    this.setPause(false);
    this.setToast(null);
    this.renderPlayers();
  }

  /** Zustand austauschen (z. B. Snapshot), Kamera bleibt. */
  replaceState(state: GameState, humanId: number | null = this.humanId): void {
    this.state = state;
    this.humanId = humanId;
    this.camera.setState(state);
    this.renderPlayers();
  }

  /** Effekte und Anzeigen für die Ereignisse eines Ticks. */
  tickEvents(ev: TickEvents): void {
    if (!this.state) return;
    markTick(this.state, this.state.config.tickMs);
    spawnEventEffects(this.renderer.particles, this.state, ev);
    playEventSounds(ev, this.state, this.humanId, {
      camera: this.camera.camera,
      viewWidth: this.renderer.cssWidth,
      viewHeight: this.renderer.cssHeight,
    });
    if (ev.deaths.length > 0 || ev.tick % 20 === 0) this.renderPlayers();
  }

  renderPlayers(): void {
    const state = this.state;
    if (!state) return;
    const alive = state.snakes.filter((s) => s.alive).length;
    this.aliveEl.textContent = `${alive}/${state.snakes.length}`;
    this.playersEl.replaceChildren(
      ...state.snakes.map((s) =>
        h(
          'span',
          { class: `chip${s.alive ? '' : ' dead'}${s.id === this.humanId ? ' own' : ''}` },
          h('i', { class: 'chip-color', style: { background: s.color, color: s.color } }),
          s.name,
        ),
      ),
    );
  }

  private lastCountdown: string | null = null;

  setCountdown(text: string | null, small = false): void {
    if (text !== this.lastCountdown && !small) {
      if (text === 'GO!') sfx.countdown(true);
      else if (text !== null && /^\d$/.test(text)) sfx.countdown(false);
    }
    this.lastCountdown = text;
    this.countdownEl.classList.toggle('hidden', text === null);
    this.countdownEl.classList.toggle('small', small);
    if (text !== null) this.countdownEl.textContent = text;
  }

  setToast(text: string | null): void {
    this.toastEl.classList.toggle('hidden', text === null);
    if (text !== null) this.toastEl.textContent = text;
  }

  showIssue(text: string, ms = 8000): void {
    const el = h('div', { class: 'issue' }, text);
    this.issuesEl.append(el);
    setTimeout(() => el.remove(), ms);
  }

  setPause(visible: boolean, text = 'P: weiter · ESC: Menü'): void {
    this.pauseEl.classList.toggle('hidden', !visible);
    if (visible) {
      this.pauseEl.replaceChildren(h('div', { class: 'panel' }, h('h2', { class: 'panel-title blink' }, 'Pause'), h('p', {}, text)));
    }
  }

  /** Ergebnis-Overlay mit Platzierungen und frei wählbaren Buttons. */
  showResults(buttons: ResultButton[], note?: string): void {
    const state = this.state;
    if (!state) return;
    const results = computeResults(state);
    const me = this.humanId !== null ? results.find((r) => r.id === this.humanId) : undefined;
    const won = !!me && state.snakes.length > 1 && me.rank === 1 && me.winPercent === 100;
    const title = me ? (won ? 'Sieg!' : 'Game Over') : 'Ergebnis';
    if (won) sfx.win();
    else if (me) sfx.lose();
    const table = h(
      'table',
      { class: 'results' },
      h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'Name'), h('th', {}, 'Ticks'), h('th', {}, 'Sieg'), h('th', {}, 'Aus durch'))),
      h(
        'tbody',
        {},
        ...results.map((r) => {
          const s = state.snakes[r.id]!;
          return h(
            'tr',
            { class: r.id === this.humanId ? 'own' : '' },
            h('td', {}, r.rank),
            h('td', { style: { color: s.color } }, r.name),
            h('td', {}, r.survivedTicks),
            h('td', {}, `${Math.round(r.winPercent)}%`),
            h('td', {}, r.deathCause ? CAUSE_TEXT[r.deathCause] : '—'),
          );
        }),
      ),
    );
    const btns = buttons.map((b) => h('button', { class: `btn${b.primary ? ' btn-primary' : ''}`, onclick: b.onClick }, b.label));
    this.setToast(null);
    this.overEl.replaceChildren(
      h(
        'div',
        { class: 'panel' },
        h('h2', { class: `panel-title ${won ? 'win' : 'lose'}` }, title),
        h('p', { class: 'panel-sub' }, `Spieldauer ${formatTime(state.tick * state.config.tickMs)} · ${state.tick} Ticks`),
        table,
        note ? h('p', { class: 'panel-sub' }, note) : null,
        btns.length ? h('div', { class: 'panel-actions' }, ...btns) : null,
      ),
    );
    this.overEl.classList.remove('hidden');
    (btns.find((_, i) => buttons[i]!.primary) ?? btns[0])?.focus();
    // Pfeiltasten erst nach einer kurzen Sperre: sie gehören evtl. noch zum gerade beendeten Spiel
    this.stopResultsNav?.();
    this.stopResultsNav = enableKeyNav(this.overEl, { armDelayMs: RESULTS_ARM_MS });
  }

  hideResults(): void {
    this.overEl.classList.add('hidden');
    this.stopResultsNav?.();
    this.stopResultsNav = null;
  }

  /** Ansichts-Tasten (Namen, Glow, CRT, Kamera). Gibt `true` zurück, wenn behandelt. */
  handleViewKey(e: KeyboardEvent): boolean {
    switch (e.code) {
      case 'KeyN':
        setPrefs({ showNames: !getPrefs().showNames });
        return true;
      case 'KeyG':
        setPrefs({ glow: !getPrefs().glow });
        return true;
      case 'KeyC':
        setPrefs({ crt: !getPrefs().crt });
        return true;
      case 'KeyM':
        this.showIssue(toggleAllAudio() ? 'Ton an' : 'Ton aus', 1500);
        return true;
      case 'KeyF':
        this.camera.fit();
        return true;
      case 'KeyK':
        // Wechselt zwischen eigener Schlange und Übersicht
        if (this.humanId !== null) {
          if (this.camera.followId === this.humanId) this.camera.fit();
          else this.camera.follow(this.humanId);
        }
        return true;
      case 'Equal':
      case 'NumpadAdd':
        this.camera.zoom(1.25);
        return true;
      case 'Minus':
      case 'NumpadSubtract':
        this.camera.zoom(0.8);
        return true;
    }
    return false;
  }

  private updateHud(): void {
    const state = this.state!;
    music.setIntensity(gameIntensity(state));
    this.timeEl.textContent = formatTime(state.tick * state.config.tickMs);
    const me = this.humanId !== null ? state.snakes[this.humanId] : undefined;
    const alive = !!me?.alive;
    this.shotBar.classList.toggle('hidden', !me);
    const cd = Math.max(1, state.timing.shootCooldown);
    this.shotFill.style.width = `${Math.round((alive ? 1 - me!.shootCooldown / cd : 0) * 100)}%`;
    this.shotBar.classList.toggle('ready', alive && me!.shootCooldown === 0);

    const noNitro = state.timing.nitroMax === 0 || !me;
    this.nitroLabel.classList.toggle('hidden', noNitro);
    this.nitroBar.classList.toggle('hidden', noNitro);
    const nitroMax = Math.max(1, state.timing.nitroMax);
    this.nitroFill.style.width = `${Math.round((alive ? me!.nitro / nitroMax : 0) * 100)}%`;
    this.nitroBar.classList.toggle('ready', alive && me!.nitro >= nitroMax);
    this.nitroBar.classList.toggle('active', alive && me!.nitroActive);

    const secs = (ticks: number) => ((ticks * state.config.tickMs) / 1000).toFixed(1);
    const parts: [string, string][] = [];
    if (alive) {
      const fx = me!.effects;
      if (fx.shield > 0) parts.push([EXTRA_COLORS.shield, `${EXTRA_LABELS.shield} ${secs(fx.shield)}`]);
      if (fx.heavy > 0) parts.push([EXTRA_COLORS.heavy, `${EXTRA_LABELS.heavy} ${secs(fx.heavy)}`]);
      if (fx.triple > 0) parts.push([EXTRA_COLORS.triple, `${EXTRA_LABELS.triple} ${secs(fx.triple)}`]);
    }
    const key = parts.map((p) => p[1]).join('|');
    if (key !== this.lastEffects) {
      this.lastEffects = key;
      this.effectsEl.replaceChildren(...parts.map(([color, text]) => h('span', { class: 'fx-chip', style: { color } }, text)));
    }

    const sd = suddenDeathInfo(state);
    let sdText = '';
    if (sd.enabled) {
      if (sd.active) sdText = 'SUDDEN DEATH!';
      else {
        const left = (state.timing.suddenDeathStart - state.tick) * state.config.tickMs;
        if (left <= 30000) sdText = `SUDDEN DEATH ${formatTime(left + 999)}`;
      }
    }
    if (sdText !== this.lastSd) {
      this.lastSd = sdText;
      this.sdEl.textContent = sdText;
      this.sdEl.classList.toggle('blink', sdText !== '' && !sd.active);
    }
  }

  private readonly frame = (now: number) => {
    const dt = now - this.last;
    this.last = now;
    this.onFrame?.(now, dt);
    this.renderer.particles.update(Math.min(dt, 100) / 1000);
    this.renderer.resize();
    if (this.state) {
      this.updateHud();
      const prefs = getPrefs();
      this.renderer.render(this.state, {
        camera: this.camera.update(this.renderer.cssWidth, this.renderer.cssHeight, dt, now),
        showNames: prefs.showNames,
        glow: prefs.glow,
        time: now,
      });
    }
    this.raf = requestAnimationFrame(this.frame);
  };

  dispose(): void {
    this.stopResultsNav?.();
    music.play('menu');
    cancelAnimationFrame(this.raf);
    this.camera.dispose();
  }
}
