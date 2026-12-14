import { computeResults, suddenDeathInfo, type DeathCause, type GameState, type SnakeState, type TickEvents } from '../engine';
import { markTick } from '../render/motion';
import { playEventSounds } from '../audio/eventSounds';
import { gameIntensity } from '../audio/intensity';
import { music, toggleAllAudio } from '../audio/music';
import { sfx } from '../audio/sfx';
import { fitCamera } from '../render/camera';
import { CameraController, NO_INSETS, type ViewInsets } from '../render/cameraController';
import { EXTRA_COLORS, EXTRA_LABELS, spawnEventEffects } from '../render/fx';
import { FOCUS_MS, Renderer } from '../render/renderer';
import { formatTime, h } from './dom';
import { enableKeyNav } from './keyNav';
import { getPrefs, setPrefs } from './storage';
import { createTouchControls, requestGameFullscreen, touchUiActive } from './touchControls';

/** Dauer des Wegfliegens einer Countdown-Zahl (passt zur CSS-Animation `cd-fly`). */
const COUNTDOWN_FLY_MS = 700;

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

/** Schuss, Nitro und laufende Extras einer Schlange (im HUD oder als Einblendung im Splitscreen). */
class PlayerHud {
  private readonly shotFill = h('i', { class: 'shotbar-fill' });
  private readonly shotLabel = h('span', { class: 'hud-label' }, 'Schuss');
  private readonly shotBar = h('span', { class: 'shotbar', title: 'Schuss bereit' }, this.shotFill);
  private readonly nitroLabel = h('span', { class: 'hud-label' }, 'Nitro');
  private readonly nitroFill = h('i', { class: 'shotbar-fill' });
  private readonly nitroBar = h('span', { class: 'shotbar nitrobar', title: 'Nitro-Ladung' }, this.nitroFill);
  private readonly effectsEl = h('span', { class: 'hud-effects' });
  private lastEffects = '';
  readonly nodes: HTMLElement[] = [this.shotLabel, this.shotBar, this.nitroLabel, this.nitroBar, this.effectsEl];

  update(state: GameState, me: SnakeState | undefined): void {
    const alive = !!me?.alive;
    this.shotLabel.classList.toggle('hidden', !me);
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
      if (fx.rapid > 0) parts.push([EXTRA_COLORS.rapid, `${EXTRA_LABELS.rapid} ${secs(fx.rapid)}`]);
    }
    const key = parts.map((p) => p[1]).join('|');
    if (key !== this.lastEffects) {
      this.lastEffects = key;
      this.effectsEl.replaceChildren(...parts.map(([color, text]) => h('span', { class: 'fx-chip', style: { color } }, text)));
    }
  }
}

/** Zweite Ansicht im Splitscreen: eigenes Canvas, eigene Kamera, eigene Partikel. */
interface Pane {
  canvas: HTMLCanvasElement;
  renderer: Renderer;
  camera: CameraController;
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
  /** Zweiter Mensch am selben Rechner (Splitscreen bzw. gemeinsame Ansicht) oder `null`. */
  secondId: number | null = null;
  /** Wird in jedem Frame vor dem Zeichnen aufgerufen. */
  onFrame: ((now: number, dt: number) => void) | null = null;

  private readonly timeEl = h('span', {}, '00:00');
  private readonly aliveEl = h('span', {});
  private readonly playersEl = h('div', { class: 'hud-players' });
  private readonly hud = new PlayerHud();
  /** Einblendungen je Spieler, wenn zwei Menschen spielen. */
  private readonly sideHuds = [new PlayerHud(), new PlayerHud()];
  private readonly sideHudEls = this.sideHuds.map((hud, i) =>
    h('div', { class: `side-hud hidden ${i === 0 ? 'left' : 'right'}` }, h('span', { class: 'side-hud-name' }), ...hud.nodes),
  );
  private readonly playArea: HTMLElement;
  private readonly screenEl: HTMLElement;
  private readonly touch = createTouchControls();
  /** Rechte Hälfte im Splitscreen (wird beim ersten Bedarf angelegt). */
  private pane2: Pane | null = null;
  private splitActive = false;
  private readonly sdEl = h('span', { class: 'hud-sd' });
  private readonly countdownEl = h('div', { class: 'overlay countdown hidden' });
  private readonly toastEl = h('div', { class: 'toast hidden' });
  private readonly pauseEl = h('div', { class: 'overlay dim hidden' });
  private stopPauseNav: (() => void) | null = null;
  private readonly overEl = h('div', { class: 'overlay dim hidden' });
  private readonly issuesEl = h('div', { class: 'issues' });
  readonly statsEl: HTMLElement;
  private raf = 0;
  private last = performance.now();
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
      ...this.hud.nodes,
      this.sdEl,
    );
    this.playArea = h(
      'div',
      { class: 'play-area' },
      this.canvas,
      ...this.sideHudEls,
      this.countdownEl,
      this.toastEl,
      this.issuesEl,
      this.pauseEl,
      this.overEl,
    );
    this.screenEl = h(
      'div',
      { class: 'screen play-screen' },
      h('header', { class: 'hud' }, this.statsEl, this.playersEl),
      this.playArea,
      h('footer', { class: 'help' }, help),
      ...this.touch.elements,
      h('div', { class: 'rotate-hint' }, h('div', { class: 'rotate-icon' }), 'Bitte ins Querformat drehen'),
    );
    container.append(this.screenEl);
    requestGameFullscreen();
    this.renderer = new Renderer(this.canvas);
    this.camera = new CameraController(this.canvas);
    this.raf = requestAnimationFrame(this.frame);
    music.play('game');
  }

  /**
   * Neues Spiel anzeigen. Große Felder: Kamera folgt der eigenen Schlange. Mit zweitem Menschen
   * (`secondId`) wird der Bildschirm geteilt, wenn das ganze Feld nicht gut lesbar hineinpasst;
   * sonst teilen sich beide die Übersicht.
   */
  setGame(state: GameState, humanId: number | null, secondId: number | null = null): void {
    this.state = state;
    this.humanId = humanId;
    this.secondId = secondId;
    this.renderer.particles.clear();
    const rect = this.playArea.getBoundingClientRect();
    const ins = this.touchInsets();
    const fit = fitCamera(state.grid.width, state.grid.height, rect.width - ins.left - ins.right, rect.height - ins.top - ins.bottom);
    this.setSplit(secondId !== null && fit.scale < 12);
    this.camera.setState(state);
    if (this.splitActive) {
      const pane = this.pane2!;
      pane.renderer.particles.clear();
      pane.camera.setState(state);
      this.camera.follow(humanId);
      pane.camera.follow(secondId);
    } else if (humanId !== null && secondId === null && fit.scale < 12) this.camera.follow(humanId);
    else this.camera.fit();
    // Zwei Menschen: Schuss/Nitro je Spieler als Einblendung statt im HUD
    const two = secondId !== null && humanId !== null;
    this.playArea.classList.toggle('two-humans', two);
    // Touch-Steuerung gibt es nur für einen Menschen am Gerät
    this.screenEl.classList.toggle('two-humans', two);
    this.hud.nodes.forEach((n) => n.classList.toggle('hud-off', two));
    this.sideHudEls.forEach((el, i) => {
      el.classList.toggle('hidden', !two);
      const s = two ? state.snakes[i === 0 ? humanId! : secondId!] : undefined;
      if (s) {
        const name = el.firstElementChild as HTMLElement;
        name.textContent = s.name;
        name.style.color = s.color;
      }
    });
    // Fokus-Effekt zu Spielbeginn: auf die eigene Schlange, im Splitscreen je Hälfte auf eine,
    // zu zweit in einer gemeinsamen Ansicht auf beide (jeweils in der Farbe ihrer Schlange).
    this.focusStart = null;
    this.focusTargets =
      humanId === null
        ? []
        : this.splitActive
          ? [[humanId], [secondId!]]
          : secondId === null
            ? [[humanId]]
            : [[humanId, secondId]];
    // Deutliche Richtungspfeile für alle Menschen am Gerät – auch zu zweit ohne Splitscreen
    this.ownIds = [humanId, secondId].filter((id): id is number => id !== null);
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

  /** Geteilte Ansicht ein- oder ausschalten. */
  private setSplit(on: boolean): void {
    if (on && !this.pane2) {
      const canvas: HTMLCanvasElement = h('canvas', { class: 'play-canvas pane-right' });
      this.canvas.after(canvas);
      this.pane2 = { canvas, renderer: new Renderer(canvas), camera: new CameraController(canvas) };
    }
    this.splitActive = on;
    this.playArea.classList.toggle('split', on);
    this.canvas.classList.toggle('pane-left', on);
    this.pane2?.canvas.classList.toggle('hidden', !on);
  }

  /** Effekte und Anzeigen für die Ereignisse eines Ticks. */
  tickEvents(ev: TickEvents): void {
    if (!this.state) return;
    markTick(this.state, this.state.config.tickMs);
    spawnEventEffects(this.renderer.particles, this.state, ev);
    if (this.splitActive) {
      const pane = this.pane2!;
      spawnEventEffects(pane.renderer.particles, this.state, ev);
      // Ausgeschiedene Spieler bekommen in ihrer Hälfte die Übersicht
      for (const d of ev.deaths) {
        if (d.id === this.humanId) this.camera.fit();
        if (d.id === this.secondId) pane.camera.fit();
      }
    }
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
          { class: `chip${s.alive ? '' : ' dead'}${this.isOwn(s.id) ? ' own' : ''}` },
          h('i', { class: 'chip-color', style: { background: s.color, color: s.color } }),
          s.name,
        ),
      ),
    );
  }

  private isOwn(id: number): boolean {
    return id === this.humanId || id === this.secondId;
  }

  private lastCountdown: string | null = null;
  private lastCountdownSmall = false;
  /** Aktuell angezeigter Countdown-Text (ältere fliegen gerade weg). */
  private countdownSpan: HTMLElement | null = null;
  private countdownHideTimer: ReturnType<typeof setTimeout> | undefined;
  /** Fokus-Effekt je Ansicht (0 = links/einzige, 1 = rechte Hälfte): IDs der Schlangen. */
  private focusTargets: number[][] = [];
  /** Schlangen der Menschen an diesem Gerät: Ihr Richtungspfeil vor dem Start ist deutlicher. */
  private ownIds: number[] = [];
  /** Startzeit des Fokus-Effekts; `null` = noch nicht gestartet. */
  private focusStart: number | null = null;

  /**
   * Startet den Fokus-Effekt auf die eigene(n) Schlange(n) – passiert automatisch mit der ersten
   * Countdown-Ziffer; ohne Countdown (z. B. Einstieg ins laufende Spiel) von außen aufrufen.
   */
  focusOwn(): void {
    // Richtungspfeile gibt es immer (auch beim Zuschauen), daher startet die Zeitachse stets
    if (this.focusStart === null && this.state) this.focusStart = performance.now();
  }

  setCountdown(text: string | null, small = false): void {
    if (text !== null && !small && /^\d$/.test(text)) this.focusOwn();
    if (text !== this.lastCountdown && !small) {
      if (text === 'GO!') sfx.countdown(true);
      else if (text !== null && /^\d$/.test(text)) sfx.countdown(false);
    }
    const changed = text !== this.lastCountdown || small !== this.lastCountdownSmall;
    const wasSmall = this.lastCountdownSmall;
    this.lastCountdown = text;
    this.lastCountdownSmall = small;
    if (!changed) return;
    clearTimeout(this.countdownHideTimer);
    // Bisherige Zahl fliegt nach oben weg und blendet aus (Ladehinweise verschwinden sofort)
    const old = this.countdownSpan;
    if (old) {
      if (wasSmall || small) old.remove();
      else {
        old.classList.remove('pop');
        old.classList.add('fly');
        setTimeout(() => old.remove(), COUNTDOWN_FLY_MS);
      }
    }
    this.countdownSpan = null;
    if (text === null) {
      this.countdownHideTimer = setTimeout(() => this.countdownEl.classList.add('hidden'), old && !wasSmall ? COUNTDOWN_FLY_MS : 0);
      return;
    }
    this.countdownEl.classList.remove('hidden');
    this.countdownEl.classList.toggle('small', small);
    const span = h('span', { class: `countdown-text${small ? '' : ' pop'}` }, text);
    this.countdownEl.append(span);
    this.countdownSpan = span;
  }

  /** Hinweis am unteren Rand, optional mit Buttons (für Touch-Geräte ohne Tastatur). */
  setToast(text: string | null, buttons: ResultButton[] = []): void {
    this.toastEl.classList.toggle('hidden', text === null);
    if (text !== null) {
      this.toastEl.replaceChildren(h('span', {}, text), ...buttons.map((b) => this.button(b, 'btn-small')));
    }
  }

  private button(b: ResultButton, extra = ''): HTMLButtonElement {
    return h('button', { class: `btn${b.primary ? ' btn-primary' : ''} ${extra}`, onclick: b.onClick }, b.label);
  }

  showIssue(text: string, ms = 8000): void {
    const el = h('div', { class: 'issue' }, text);
    this.issuesEl.append(el);
    setTimeout(() => el.remove(), ms);
  }

  setPause(visible: boolean, text = 'P: weiter · ESC: Menü', buttons: ResultButton[] = []): void {
    this.pauseEl.classList.toggle('hidden', !visible);
    this.stopPauseNav?.();
    this.stopPauseNav = null;
    // Darunterliegendes Ergebnis-Overlay solange nicht per Tastatur bedienen
    this.stopResultsNav?.();
    this.stopResultsNav = null;
    if (!visible && !this.overEl.classList.contains('hidden')) {
      this.stopResultsNav = enableKeyNav(this.overEl, { enterPrimary: true });
      this.overEl.querySelector<HTMLElement>('.btn-primary')?.focus({ preventScroll: true });
    }
    // Fokus darf nicht auf einem verdeckten Button bleiben (Enter würde ihn auslösen)
    if (visible && document.activeElement instanceof HTMLElement && this.overEl.contains(document.activeElement)) {
      document.activeElement.blur();
    }
    if (visible) {
      this.pauseEl.replaceChildren(
        h(
          'div',
          { class: 'panel' },
          h('h2', { class: 'panel-title blink' }, 'Pause'),
          h('p', {}, text),
          buttons.length ? h('div', { class: 'panel-actions' }, ...buttons.map((b) => this.button(b))) : null,
        ),
      );
      if (buttons.length) this.stopPauseNav = enableKeyNav(this.pauseEl);
    }
  }

  /** Ergebnis-Overlay mit Platzierungen und frei wählbaren Buttons. */
  showResults(buttons: ResultButton[], note?: string): void {
    const state = this.state;
    if (!state) return;
    const results = computeResults(state);
    const mine = results.filter((r) => this.isOwn(r.id));
    const me = mine[0];
    const winner = mine.find((r) => state.snakes.length > 1 && r.rank === 1 && r.winPercent === 100);
    const won = !!winner;
    const title = me ? (won ? (mine.length > 1 ? `${winner.name} gewinnt!` : 'Sieg!') : 'Game Over') : 'Ergebnis';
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
            { class: this.isOwn(r.id) ? 'own' : '' },
            h('td', {}, r.rank),
            h('td', { style: { color: s.color } }, r.name),
            h('td', {}, r.survivedTicks),
            h('td', {}, `${Math.round(r.winPercent)}%`),
            h('td', {}, r.deathCause ? CAUSE_TEXT[r.deathCause] : '—'),
          );
        }),
      ),
    );
    const btns = buttons.map((b) => this.button(b));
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
    this.stopResultsNav = enableKeyNav(this.overEl, { armDelayMs: RESULTS_ARM_MS, enterPrimary: true });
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
        if (this.splitActive) this.pane2!.camera.fit();
        return true;
      case 'KeyK': {
        // Wechselt zwischen eigener Schlange und Übersicht (im Splitscreen in beiden Hälften)
        const targets: [CameraController, number | null][] = [[this.camera, this.humanId]];
        if (this.splitActive) targets.push([this.pane2!.camera, this.secondId]);
        const following = targets.some(([cam, id]) => id !== null && cam.followId === id);
        for (const [cam, id] of targets) {
          if (id === null) continue;
          if (following || !this.state?.snakes[id]?.alive) cam.fit();
          else cam.follow(id);
        }
        return true;
      }
      case 'Equal':
      case 'NumpadAdd':
        this.camera.zoom(1.25);
        if (this.splitActive) this.pane2!.camera.zoom(1.25);
        return true;
      case 'Minus':
      case 'NumpadSubtract':
        this.camera.zoom(0.8);
        if (this.splitActive) this.pane2!.camera.zoom(0.8);
        return true;
    }
    return false;
  }

  /** Von der Touch-Steuerung verdeckte Ränder der Spielfläche (sonst keine). */
  private touchInsets(): ViewInsets {
    if (!touchUiActive() || this.splitActive || this.secondId !== null) return NO_INSETS;
    const [left, right, bottom] = [this.touch.left, this.touch.right, this.touch.bottom].map((el) => el.getBoundingClientRect());
    if (!left!.width) return NO_INSETS;
    const area = this.canvas.getBoundingClientRect();
    return {
      left: Math.max(0, left!.right - area.left),
      right: Math.max(0, area.right - right!.left),
      top: 0,
      bottom: Math.max(0, area.bottom - bottom!.top),
    };
  }

  private updateHud(): void {
    const state = this.state!;
    music.setIntensity(gameIntensity(state));
    this.timeEl.textContent = formatTime(state.tick * state.config.tickMs);
    const snake = (id: number | null) => (id !== null ? state.snakes[id] : undefined);
    if (this.secondId !== null) {
      this.sideHuds[0]!.update(state, snake(this.humanId));
      this.sideHuds[1]!.update(state, snake(this.secondId));
    } else {
      this.hud.update(state, snake(this.humanId));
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
      this.camera.insets = this.touchInsets();
      this.updateHud();
      const prefs = getPrefs();
      const panes: Pane[] = [this];
      if (this.splitActive) panes.push(this.pane2!);
      const focusElapsed = this.focusStart === null ? -1 : now - this.focusStart;
      if (focusElapsed >= FOCUS_MS) this.focusStart = null;
      for (const [index, pane] of panes.entries()) {
        const target = focusElapsed >= 0 && focusElapsed < FOCUS_MS ? this.focusTargets[index] : undefined;
        if (pane !== this) {
          pane.renderer.particles.update(Math.min(dt, 100) / 1000);
          pane.renderer.resize();
        }
        pane.renderer.render(this.state, {
          camera: pane.camera.update(pane.renderer.cssWidth, pane.renderer.cssHeight, dt, now),
          showNames: prefs.showNames,
          glow: prefs.glow,
          time: now,
          focus: target?.length ? { ids: target, elapsed: focusElapsed, showName: !prefs.showNames } : undefined,
          startArrows:
            focusElapsed >= 0 && focusElapsed < FOCUS_MS ? { own: this.ownIds, elapsed: focusElapsed } : undefined,
        });
      }
    }
    this.raf = requestAnimationFrame(this.frame);
  };

  dispose(): void {
    this.stopResultsNav?.();
    this.stopPauseNav?.();
    music.play('menu');
    cancelAnimationFrame(this.raf);
    this.camera.dispose();
    this.pane2?.camera.dispose();
  }
}
