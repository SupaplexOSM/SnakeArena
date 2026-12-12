import {
  CELL_EMPTY,
  CELL_TRAIL,
  CELL_WALL,
  DX,
  DY,
  suddenDeathInfo,
  type ExtraItem,
  type GameState,
  type Projectile,
  type SnakeState,
} from '../engine';
import { mix, rgba } from '../ui/colors';
import type { Camera } from './camera';
import { EXTRA_COLORS } from './fx';
import { headMotion, projectileMotion, type HeadMotion } from './motion';
import { Particles } from './particles';

export interface RenderOptions {
  camera: Camera;
  showNames: boolean;
  glow: boolean;
  /** Laufzeit in ms (für Animationen). */
  time: number;
  /** Deckkraft des Spielfelds (z. B. gedimmt im Attract-Mode). */
  alpha?: number;
  /**
   * Fokus-Effekt auf eine oder mehrere Schlangen zu Spielbeginn (siehe `FOCUS_MS`). `showName`:
   * Namen unter dem Kopf einblenden (sinnvoll, wenn die Namensschilder aus sind).
   */
  focus?: { ids: number[]; elapsed: number; showName: boolean };
  /**
   * Richtungspfeile vor allen Köpfen während des Countdowns (gleiche Zeitachse wie `focus`);
   * die Schlangen in `own` deutlich, alle anderen transparenter.
   */
  startArrows?: { own: number[]; elapsed: number };
}

/** Dauer des Fokus-Effekts zu Spielbeginn (ms): genau der Countdown – bei „GO!“ ist alles weg. */
export const FOCUS_MS = 3000;
const FOCUS_FADE_MS = 500; // Ausblenden am Ende des Countdowns
const FOCUS_SPAWN_MS = 380; // mittlerer Abstand zwischen zwei Blasen (mit Zufallsanteil)
const FOCUS_BUBBLE_MS = 1300; // mittlere Flugzeit einer Blase bis zum Kopf
const FOCUS_ALPHA = 0.38; // höchste Deckkraft einer Blase

/** Feste Pseudo-Zufallszahl in [0, 1) für Blase `i` und Merkmal `k` (jedes Mal gleich). */
function bubbleRand(i: number, k: number): number {
  const x = Math.sin(i * 127.1 + k * 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/** Zeitkonstante, mit der der Namensabstand Effekt-Ringen folgt (ms). */
const LABEL_LIFT_MS = 120;

interface SnakePalette {
  tubeOuter: string;
  tubeInner: string;
  deadOuter: string;
  deadInner: string;
  head: string;
}

const ARENA_BG = '#07021a';
const OUTSIDE_BG = '#020006';
const GRID_LINE = 'rgba(120,70,255,0.10)';
const BORDER = '#00e5ff';
/** Deckkraft der Feldkopien bei durchlässigen Rändern. */
const COPY_ALPHA = 0.6;

/**
 * Zeichnet das Spielfeld auf ein Canvas. Arbeitet in Gerätepixeln (devicePixelRatio)
 * und legt optional einen Bloom-Glow-Effekt darüber.
 */
export class Renderer {
  readonly particles = new Particles();
  private readonly ctx: CanvasRenderingContext2D;
  private readonly scene = document.createElement('canvas');
  private readonly sctx: CanvasRenderingContext2D;
  private readonly bloom = document.createElement('canvas');
  private readonly bctx: CanvasRenderingContext2D;
  private readonly filterSupported: boolean;
  private readonly palettes = new Map<string, SnakePalette>();
  private readonly labelLift = new Map<number, { lift: number; at: number }>();
  /** Pro Frame: angezeigte Kopfpositionen und noch nicht erreichte Spurfelder. */
  private motions: HeadMotion[] = [];
  private readonly hidden = new Set<number>();
  private dpr = 1;
  cssWidth = 0;
  cssHeight = 0;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    this.sctx = this.scene.getContext('2d')!;
    this.bctx = this.bloom.getContext('2d')!;
    this.filterSupported = typeof this.bctx.filter === 'string';
    this.resize();
  }

  /** An die aktuelle Canvas-Größe anpassen. Gibt `true` zurück, wenn sich etwas geändert hat. */
  resize(): boolean {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (w === this.canvas.width && h === this.canvas.height && dpr === this.dpr) return false;
    this.dpr = dpr;
    this.cssWidth = rect.width;
    this.cssHeight = rect.height;
    this.canvas.width = this.scene.width = w;
    this.canvas.height = this.scene.height = h;
    this.bloom.width = Math.max(1, Math.round(w / 2));
    this.bloom.height = Math.max(1, Math.round(h / 2));
    return true;
  }

  render(state: GameState, opts: RenderOptions): void {
    const { ctx, sctx: c } = this;
    const W = this.scene.width;
    const H = this.scene.height;
    const { grid } = state;
    const s = opts.camera.scale * this.dpr;
    const ox = W / 2 - opts.camera.cx * s;
    const oy = H / 2 - opts.camera.cy * s;
    const px = (x: number) => Math.round(ox + x * s);
    const py = (y: number) => Math.round(oy + y * s);

    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalAlpha = 1;
    c.fillStyle = OUTSIDE_BG;
    c.fillRect(0, 0, W, H);
    const baseAlpha = opts.alpha ?? 1;
    this.prepareMotion(state, opts.time);

    if (!grid.wrap) {
      this.drawWorld(state, opts, ox, oy, s, baseAlpha);
      // Außenwand
      const bw = Math.max(2, Math.round(s * 0.3));
      c.globalAlpha = baseAlpha;
      c.strokeStyle = BORDER;
      c.lineWidth = bw;
      c.strokeRect(px(0) - bw / 2, py(0) - bw / 2, px(grid.width) - px(0) + bw, py(grid.height) - py(0) + bw);
    } else {
      // Durchlässige Ränder: das Feld wird rundherum wiederholt, Kopien leicht gedimmt.
      const fw = grid.width * s;
      const fh = grid.height * s;
      const kx0 = Math.max(-3, Math.floor(-ox / fw));
      const kx1 = Math.min(3, Math.floor((W - ox) / fw));
      const ky0 = Math.max(-3, Math.floor(-oy / fh));
      const ky1 = Math.min(3, Math.floor((H - oy) / fh));
      for (let ky = ky0; ky <= ky1; ky++) {
        for (let kx = kx0; kx <= kx1; kx++) {
          const main = kx === 0 && ky === 0;
          this.drawWorld(state, opts, ox + kx * fw, oy + ky * fh, s, baseAlpha * (main ? 1 : COPY_ALPHA));
        }
      }
      // Dezente, gestrichelte Feldgrenzen
      c.globalAlpha = baseAlpha * 0.28;
      c.strokeStyle = BORDER;
      c.lineWidth = 1;
      const dash = Math.max(2, s * 0.5);
      c.setLineDash([dash, dash]);
      c.beginPath();
      for (let kx = kx0; kx <= kx1 + 1; kx++) {
        const x = Math.round(ox + kx * fw) + 0.5;
        c.moveTo(x, 0);
        c.lineTo(x, H);
      }
      for (let ky = ky0; ky <= ky1 + 1; ky++) {
        const y = Math.round(oy + ky * fh) + 0.5;
        c.moveTo(0, y);
        c.lineTo(W, y);
      }
      c.stroke();
      c.setLineDash([]);
    }
    c.globalAlpha = 1;

    // Auf das sichtbare Canvas übertragen, optional mit Bloom.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.drawImage(this.scene, 0, 0);
    if (opts.glow && this.filterSupported) {
      const bctx = this.bctx;
      bctx.clearRect(0, 0, this.bloom.width, this.bloom.height);
      bctx.filter = `blur(${Math.max(2, Math.round(s * 0.35))}px)`;
      bctx.drawImage(this.scene, 0, 0, this.bloom.width, this.bloom.height);
      bctx.filter = 'none';
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.75;
      ctx.drawImage(this.bloom, 0, 0, W, H);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
    }
    if (opts.startArrows) this.drawStartArrows(state, opts.startArrows, ox, oy, s);
    if (opts.focus) {
      const { ids, ...rest } = opts.focus;
      for (const id of ids) this.drawFocus(state, { id, ...rest }, ox, oy, s, W, H);
    }
  }

  /**
   * Fokus auf die eigene Schlange: halbtransparente Blasen-Kreise erscheinen groß und ziehen sich
   * in unregelmäßigem Takt auf den Kopf zusammen; darunter steht – ohne Namensschilder – der
   * Spielername und blendet langsam aus. Alles endet mit dem Countdown. Zeichnet direkt aufs
   * sichtbare Canvas, in Gerätepixeln.
   */
  private drawFocus(
    state: GameState,
    focus: { id: number; elapsed: number; showName: boolean },
    ox: number,
    oy: number,
    s: number,
    W: number,
    H: number,
  ): void {
    const snake = state.snakes[focus.id];
    if (!snake || focus.elapsed < 0 || focus.elapsed >= FOCUS_MS) return;
    const ctx = this.ctx;
    const e = focus.elapsed;
    const dpr = this.dpr;
    const cx = ox + (snake.x + 0.5) * s;
    const cy = oy + (snake.y + 0.5) * s;
    const fade = Math.min(1, (FOCUS_MS - e) / FOCUS_FADE_MS);
    const baseR = Math.max(60 * dpr, Math.min(W, H) * 0.4);
    const minR = Math.max(1.2 * s, 12 * dpr);

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    // Blasen mit leicht zufälligem Startzeitpunkt, Größe, Tempo, Dicke und Deckkraft. Neue Blasen
    // nur so lange, dass auch die letzte den Kopf vor Spielstart erreicht.
    for (let i = 0; ; i++) {
      const born = i * FOCUS_SPAWN_MS + (bubbleRand(i, 1) - 0.5) * FOCUS_SPAWN_MS * 0.9;
      const life = FOCUS_BUBBLE_MS * (0.8 + 0.4 * bubbleRand(i, 2));
      if (born + life > FOCUS_MS) break;
      const t = (e - Math.max(0, born)) / life;
      if (t < 0 || t >= 1) continue;
      const maxR = baseR * (0.7 + 0.45 * bubbleRand(i, 3));
      const rad = maxR - (maxR - minR) * t * t;
      const a = FOCUS_ALPHA * (0.55 + 0.45 * bubbleRand(i, 4)) * Math.min(1, t / 0.2) * Math.min(1, (1 - t) / 0.3) * fade;
      const width = (1.5 + 3 * bubbleRand(i, 5)) * (1.2 - 0.5 * t) * dpr;
      ctx.globalAlpha = a;
      ctx.strokeStyle = snake.color;
      ctx.lineWidth = width;
      ctx.shadowColor = snake.color;
      ctx.shadowBlur = 6 * dpr;
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.stroke();
      // Glanzlicht wie bei einer Seifenblase (Lage variiert)
      ctx.shadowBlur = 0;
      ctx.globalAlpha = a * 0.6;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = Math.max(1, width * 0.35);
      const shine = Math.PI * (0.95 + 0.3 * bubbleRand(i, 6));
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(1, rad - width * 0.25), shine, shine + Math.PI * 0.35);
      ctx.stroke();
    }
    ctx.shadowBlur = 0;

    // Spielername unter dem Kopf (nur ohne Namensschilder): kurz voll, dann langsam ausblenden
    if (focus.showName) {
      const size = Math.round(10 * dpr);
      ctx.font = `${size}px "Press Start 2P", monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.globalAlpha = Math.min(1, (FOCUS_MS - e) / (FOCUS_MS - 600));
      ctx.fillStyle = '#ffe600';
      ctx.shadowColor = OUTSIDE_BG;
      ctx.shadowBlur = 4 * dpr;
      ctx.fillText(snake.name, cx, cy + Math.max(s, 10 * dpr) + 6 * dpr);
    }
    ctx.restore();
  }

  /**
   * Kleine Pfeile im Feld vor jedem Kopf, solange der Countdown läuft: zeigen, wohin die Schlangen
   * beim Start fahren. Eigene Schlangen (`own`) deutlich, alle anderen stärker transparent.
   * Bei „GO!“ ausgeblendet.
   */
  private drawStartArrows(state: GameState, arrows: { own: number[]; elapsed: number }, ox: number, oy: number, s: number): void {
    const e = arrows.elapsed;
    if (e < 0 || e >= FOCUS_MS) return;
    const ctx = this.ctx;
    const dpr = this.dpr;
    const alpha = Math.min(1, e / 250) * Math.min(1, (FOCUS_MS - e) / FOCUS_FADE_MS);
    // Pfeil passt ins Nachbarfeld; bei sehr kleinen Feldern mindestens ein paar Pixel groß
    const len = Math.max(0.7 * s, 5 * dpr);
    const half = len * 0.45;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    for (const snake of state.snakes) {
      if (!snake.alive) continue;
      const own = arrows.own.includes(snake.id);
      const dx = DX[snake.dir]!;
      const dy = DY[snake.dir]!;
      // Mitte des Felds vor dem Kopf
      const mx = ox + (snake.x + dx + 0.5) * s;
      const my = oy + (snake.y + dy + 0.5) * s;
      const tipX = mx + (dx * len) / 2;
      const tipY = my + (dy * len) / 2;
      const baseX = mx - (dx * len) / 2;
      const baseY = my - (dy * len) / 2;
      ctx.globalAlpha = alpha * (own ? 1 : 0.4);
      ctx.fillStyle = snake.color;
      ctx.beginPath();
      ctx.moveTo(tipX, tipY);
      ctx.lineTo(baseX - dy * half, baseY + dx * half);
      ctx.lineTo(baseX + dy * half, baseY - dx * half);
      ctx.closePath();
      ctx.fill();
      if (own) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = Math.max(1, dpr);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  /** Zeichnet den Spielinhalt mit dem Ursprung (ox, oy) – bei durchlässigen Rändern mehrfach. */
  private drawWorld(state: GameState, opts: RenderOptions, ox: number, oy: number, s: number, alpha: number): void {
    const c = this.sctx;
    const { grid } = state;
    const W = this.scene.width;
    const H = this.scene.height;
    const px = (x: number) => Math.round(ox + x * s);
    const py = (y: number) => Math.round(oy + y * s);
    // Liegt diese Kachel überhaupt im Bild?
    if (px(grid.width) < 0 || py(grid.height) < 0 || px(0) > W || py(0) > H) return;
    c.globalAlpha = alpha;

    // Arena-Boden
    c.fillStyle = ARENA_BG;
    c.fillRect(px(0), py(0), px(grid.width) - px(0), py(grid.height) - py(0));

    // Sichtbarer Zellbereich
    const x0 = Math.max(0, Math.floor(-ox / s));
    const x1 = Math.min(grid.width - 1, Math.ceil((W - ox) / s));
    const y0 = Math.max(0, Math.floor(-oy / s));
    const y1 = Math.min(grid.height - 1, Math.ceil((H - oy) / s));

    // Rasterlinien
    if (s >= 7) {
      c.strokeStyle = GRID_LINE;
      c.lineWidth = 1;
      c.beginPath();
      for (let x = x0; x <= x1 + 1; x++) {
        c.moveTo(px(x) + 0.5, py(y0));
        c.lineTo(px(x) + 0.5, py(y1 + 1));
      }
      for (let y = y0; y <= y1 + 1; y++) {
        c.moveTo(px(x0), py(y) + 0.5);
        c.lineTo(px(x1 + 1), py(y) + 0.5);
      }
      c.stroke();
    }

    // Spur-Segmente und Arena-Wände
    const inset = Math.max(1, Math.round(s * 0.24));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = y * grid.width + x;
        const kind = grid.kind[i];
        if (kind === CELL_EMPTY || this.hidden.has(i)) continue;
        const X = px(x);
        const Y = py(y);
        const cw = px(x + 1) - X;
        const ch = py(y + 1) - Y;
        if (kind === CELL_TRAIL) {
          const owner = state.snakes[grid.owner[i]!];
          if (!owner) continue;
          const pal = this.palette(owner.color);
          const alive = owner.alive;
          c.fillStyle = alive ? pal.tubeOuter : pal.deadOuter;
          c.fillRect(X, Y, cw, ch);
          if (cw >= 3) {
            const link = grid.link[i]!;
            const l = link & 8 ? X : X + inset;
            const r = link & 2 ? X + cw : X + cw - inset;
            const t = link & 1 ? Y : Y + inset;
            const b = link & 4 ? Y + ch : Y + ch - inset;
            c.fillStyle = alive ? pal.tubeInner : pal.deadInner;
            c.fillRect(X + inset, Y + inset, cw - 2 * inset, ch - 2 * inset);
            if (l < X + inset || r > X + cw - inset) c.fillRect(l, Y + inset, r - l, ch - 2 * inset);
            if (t < Y + inset || b > Y + ch - inset) c.fillRect(X + inset, t, cw - 2 * inset, b - t);
          }
        } else if (kind === CELL_WALL) {
          c.fillStyle = '#3a1450';
          c.fillRect(X, Y, cw, ch);
          c.fillStyle = '#ff2bd6';
          c.fillRect(X, Y, cw, Math.max(1, Math.round(ch * 0.15)));
        }
      }
    }

    this.drawSuddenDeathWarning(state, px, py, opts.time);
    for (const extra of state.extras) this.drawExtra(state, extra, px, py, s, opts.time);
    for (const p of state.projectiles) this.drawProjectile(state, p, ox, oy, s, opts.time);

    // Köpfe und Effekte
    for (const snake of state.snakes) this.drawHead(snake, this.motions[snake.id]!, px, py, ox, oy, s);
    for (const snake of state.snakes) if (snake.alive) this.drawEffects(state, snake, this.motions[snake.id]!, ox, oy, s, opts.time);

    this.particles.draw(c, ox, oy, s, alpha);
    c.globalAlpha = alpha;

    // Namen
    if (opts.showNames) {
      const fontPx = Math.max(10, Math.round(10 * this.dpr));
      c.font = `${fontPx}px "Press Start 2P", monospace`;
      c.textAlign = 'center';
      c.textBaseline = 'bottom';
      const shadow = Math.max(1, Math.round(this.dpr));
      for (const snake of state.snakes) {
        if (!snake.alive) continue;
        const fx = snake.effects;
        const rings = (fx.shield > 0 ? 1 : 0) + (fx.heavy > 0 ? 1 : 0) + (fx.triple > 0 ? 1 : 0);
        const lift = this.smoothLift(snake.id, rings > 0 ? s * (0.95 + (rings - 1) * 0.32) - s / 2 + Math.max(3, s * 0.3) : Math.max(3, s * 0.35), opts.time);
        const m = this.motions[snake.id]!;
        const tx = ox + (m.x + 0.5) * s;
        const ty = oy + m.y * s - lift;
        c.fillStyle = 'rgba(0,0,0,0.65)';
        c.fillText(snake.name, tx + shadow, ty + shadow);
        c.fillStyle = snake.color;
        c.fillText(snake.name, tx, ty);
      }
    }
  }

  /**
   * Kopfpositionen für diesen Frame bestimmen. Spurfelder, die der gleitende Kopf noch nicht
   * erreicht hat, werden ausgeblendet – die Spur wächst so stetig mit dem Kopf mit.
   */
  private prepareMotion(state: GameState, time: number): void {
    const { grid } = state;
    this.hidden.clear();
    this.motions = state.snakes.map((snake) => headMotion(state, snake.id, time));
    for (const m of this.motions) {
      for (let k = Math.floor(m.travelled) + 1; k <= m.steps; k++) {
        let x = m.fromX + m.dx * k;
        let y = m.fromY + m.dy * k;
        if (grid.wrap) {
          x = ((x % grid.width) + grid.width) % grid.width;
          y = ((y % grid.height) + grid.height) % grid.height;
        }
        if (x >= 0 && y >= 0 && x < grid.width && y < grid.height) this.hidden.add(y * grid.width + x);
      }
    }
  }

  /** Abstand des Namens über dem Kopf weich nachführen (Effekt-Ringe kommen und gehen). */
  private smoothLift(id: number, target: number, time: number): number {
    const l = this.labelLift.get(id);
    if (!l || time < l.at) {
      this.labelLift.set(id, { lift: target, at: time });
      return target;
    }
    l.lift += (target - l.lift) * Math.min(1, (time - l.at) / LABEL_LIFT_MS);
    l.at = time;
    return l.lift;
  }

  private drawHead(
    snake: SnakeState,
    m: HeadMotion,
    px: (x: number) => number,
    py: (y: number) => number,
    ox: number,
    oy: number,
    s: number,
  ): void {
    const c = this.sctx;
    const pal = this.palette(snake.color);

    if (!snake.alive) {
      const X = px(snake.x);
      const Y = py(snake.y);
      const cw = px(snake.x + 1) - X;
      const ch = py(snake.y + 1) - Y;
      // Ausgeschieden: ein X im Kopf
      c.strokeStyle = pal.deadInner;
      c.lineWidth = Math.max(1, s * 0.15);
      c.beginPath();
      c.moveTo(X, Y);
      c.lineTo(X + cw, Y + ch);
      c.moveTo(X + cw, Y);
      c.lineTo(X, Y + ch);
      c.stroke();
      return;
    }

    // Gleitende Kopfposition (zwischen zwei Ticks)
    const X = Math.round(ox + m.x * s);
    const Y = Math.round(oy + m.y * s);
    const cw = Math.round(ox + (m.x + 1) * s) - X;
    const ch = Math.round(oy + (m.y + 1) * s) - Y;
    // Röhrenmantel unter dem Kopf: deckt das Feld ab, in das der Kopf gerade hineinwächst.
    c.fillStyle = pal.tubeOuter;
    c.fillRect(X, Y, cw, ch);

    // Kopf: etwas hellere, breitere Röhre mit kleinem Leuchtpunkt vorn – bewusst dezent.
    const inset = cw >= 4 ? Math.max(1, Math.round(s * 0.14)) : 0;
    let l = X + inset;
    let r = X + cw - inset;
    let t = Y + inset;
    let b = Y + ch - inset;
    // Zur Spur hin verbinden (Gegenrichtung der Fahrt)
    if (m.dy < 0) b = Y + ch;
    else if (m.dx < 0) r = X + cw;
    else if (m.dy > 0) t = Y;
    else l = X;
    c.fillStyle = pal.head;
    c.fillRect(l, t, r - l, b - t);
    if (s >= 6) {
      const dot = Math.max(1, Math.round(s * 0.2));
      const fx = m.dx;
      const fy = m.dy;
      c.fillStyle = '#ffffff';
      c.fillRect(
        Math.round(X + cw / 2 + fx * cw * 0.18 - dot / 2),
        Math.round(Y + ch / 2 + fy * ch * 0.18 - dot / 2),
        dot,
        dot,
      );
    }
    // Nitro: helle Geschwindigkeitslinien hinter dem Kopf
    if (snake.nitroActive && s >= 4) {
      const fx = m.dx;
      const fy = m.dy;
      const len = s * 2.4;
      const cxp = X + cw / 2;
      const cyp = Y + ch / 2;
      const off = s * 0.32;
      c.strokeStyle = 'rgba(127,216,255,0.75)';
      c.lineWidth = Math.max(1, s * 0.1);
      c.beginPath();
      for (const side of [-1, 1]) {
        const sx = -fy * off * side;
        const sy = fx * off * side;
        c.moveTo(cxp + sx - fx * s * 0.6, cyp + sy - fy * s * 0.6);
        c.lineTo(cxp + sx - fx * len, cyp + sy - fy * len);
      }
      c.stroke();
    }
  }

  /** Blinkender Rahmen für den Ring, den Sudden Death als Nächstes schließt. */
  private drawSuddenDeathWarning(
    state: GameState,
    px: (x: number) => number,
    py: (y: number) => number,
    time: number,
  ): void {
    const info = suddenDeathInfo(state);
    if (!info.enabled) return;
    const warnFrom = info.nextRingTick - state.timing.suddenDeathWarn;
    if (state.tick < warnFrom) return;
    if (Math.floor(time / 150) % 2 === 1) return;
    const k = info.closedRings;
    const { width: w, height: h } = state.grid;
    if (k * 2 >= Math.min(w, h)) return;
    const c = this.sctx;
    c.fillStyle = 'rgba(255,43,214,0.45)';
    const rect = (x0: number, y0: number, x1: number, y1: number) =>
      c.fillRect(px(x0), py(y0), px(x1 + 1) - px(x0), py(y1 + 1) - py(y0));
    rect(k, k, w - 1 - k, k);
    rect(k, h - 1 - k, w - 1 - k, h - 1 - k);
    rect(k, k, k, h - 1 - k);
    rect(w - 1 - k, k, w - 1 - k, h - 1 - k);
  }

  private drawExtra(
    state: GameState,
    extra: ExtraItem,
    px: (x: number) => number,
    py: (y: number) => number,
    s: number,
    time: number,
  ): void {
    const remaining = extra.expireTick - state.tick;
    const blink = state.timing.extraBlink;
    if (remaining <= blink) {
      // Gleichmäßiges Blinken; in der zweiten Hälfte der Blinkzeit doppelt so schnell.
      const period = remaining > blink / 2 ? 500 : 250;
      if (time % period >= period / 2) return;
    }
    const c = this.sctx;
    const pulse = 0.5 + 0.5 * Math.sin(time / 180 + extra.id);
    const size = s * (1.15 + 0.1 * pulse);
    const cx = (px(extra.x) + px(extra.x + 1)) / 2;
    const cy = (py(extra.y) + py(extra.y + 1)) / 2;
    const x0 = Math.round(cx - size / 2);
    const y0 = Math.round(cy - size / 2);
    const sz = Math.round(size);
    drawExtraIcon(c, extra.type, x0, y0, sz);
  }

  private drawProjectile(state: GameState, p: Projectile, ox: number, oy: number, s: number, time: number): void {
    const c = this.sctx;
    const color = state.snakes[p.owner]?.color ?? '#ffffff';
    const pos = projectileMotion(state, p, time);
    const cx = ox + (pos.x + 0.5) * s;
    const cy = oy + (pos.y + 0.5) * s;
    const bx = -DX[p.dir]!;
    const by = -DY[p.dir]!;
    if (!p.heavy) {
      // Schweif
      c.strokeStyle = rgba(color, 0.5);
      c.lineWidth = Math.max(1, s * 0.25);
      c.beginPath();
      c.moveTo(cx, cy);
      c.lineTo(cx + bx * s * 1.6, cy + by * s * 1.6);
      c.stroke();
      const r = Math.max(2, s * 0.45);
      c.fillStyle = color;
      c.fillRect(Math.round(cx - r / 2), Math.round(cy - r / 2), Math.round(r), Math.round(r));
      const core = Math.max(1, r * 0.5);
      c.fillStyle = '#ffffff';
      c.fillRect(Math.round(cx - core / 2), Math.round(cy - core / 2), Math.round(core), Math.round(core));
      return;
    }
    // Heavy: groß, rot pulsierend, glühender Schweif – sofort als tödlich erkennbar.
    const pulse = 0.5 + 0.5 * Math.sin(time / 50);
    for (let k = 3; k >= 1; k--) {
      const tr = Math.max(1, s * (0.55 - k * 0.1));
      c.fillStyle = rgba(k === 1 ? '#ff7b00' : '#ff2a2a', 0.65 - k * 0.15);
      c.fillRect(
        Math.round(cx + bx * s * k * 0.7 - tr / 2),
        Math.round(cy + by * s * k * 0.7 - tr / 2),
        Math.round(tr),
        Math.round(tr),
      );
    }
    const halo = s * (0.9 + 0.3 * pulse);
    const g = c.createRadialGradient(cx, cy, 0, cx, cy, halo);
    g.addColorStop(0, 'rgba(255,60,40,0.85)');
    g.addColorStop(1, 'rgba(255,0,0,0)');
    c.fillStyle = g;
    c.fillRect(cx - halo, cy - halo, halo * 2, halo * 2);
    const r = Math.max(3, s * 0.75);
    c.fillStyle = '#ff2a2a';
    c.fillRect(Math.round(cx - r / 2), Math.round(cy - r / 2), Math.round(r), Math.round(r));
    const core = Math.max(1, r * (0.35 + 0.2 * pulse));
    c.fillStyle = pulse > 0.5 ? '#ffffff' : '#ffe600';
    c.fillRect(Math.round(cx - core / 2), Math.round(cy - core / 2), Math.round(core), Math.round(core));
  }

  /** Ablauf-Kreise um den Kopf (Schild, Heavy, Triple, Rapid) und Schild-Schimmer. */
  private drawEffects(state: GameState, snake: SnakeState, m: HeadMotion, ox: number, oy: number, s: number, time: number): void {
    const c = this.sctx;
    const cx = ox + (m.x + 0.5) * s;
    const cy = oy + (m.y + 0.5) * s;
    const t = state.timing;
    const fx = snake.effects;

    if (fx.shield > 0) {
      // Schimmer über dem Kopf
      const shimmer = 0.35 + 0.35 * Math.sin(time / 55);
      c.fillStyle = `rgba(170,255,255,${shimmer.toFixed(3)})`;
      const hs = s * 1.3;
      c.fillRect(Math.round(cx - hs / 2), Math.round(cy - hs / 2), Math.round(hs), Math.round(hs));
      const sweep = ((time / 400) % 1) * hs;
      c.fillStyle = 'rgba(255,255,255,0.7)';
      c.fillRect(Math.round(cx - hs / 2 + sweep), Math.round(cy - hs / 2), Math.max(1, Math.round(s * 0.15)), Math.round(hs));
    }

    const rings: [number, number, string][] = [];
    if (fx.shield > 0) rings.push([fx.shield, t.shield, EXTRA_COLORS.shield]);
    if (fx.heavy > 0) rings.push([fx.heavy, t.heavy, EXTRA_COLORS.heavy]);
    if (fx.triple > 0) rings.push([fx.triple, t.triple, EXTRA_COLORS.triple]);
    if (fx.rapid > 0) rings.push([fx.rapid, t.rapid, EXTRA_COLORS.rapid]);
    const lw = Math.max(1.5, s * 0.16);
    rings.forEach(([left, total, color], k) => {
      // In den letzten 2 Sekunden blinkt der Ring.
      const ending = left * state.config.tickMs < 2000;
      if (ending && Math.floor(time / 120) % 2 === 1) return;
      const r = s * (0.95 + k * 0.32);
      c.lineWidth = lw;
      c.strokeStyle = rgba(color, 0.2);
      c.beginPath();
      c.arc(cx, cy, r, 0, Math.PI * 2);
      c.stroke();
      c.strokeStyle = color;
      c.beginPath();
      // Bei gestapelten Extras kann die Restzeit länger als eine Einzeldauer sein.
      c.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, left / total));
      c.stroke();
    });

  }

  private palette(color: string): SnakePalette {
    let p = this.palettes.get(color);
    if (!p) {
      p = {
        tubeOuter: rgba(color, 0.28),
        tubeInner: color,
        deadOuter: 'rgba(90,80,110,0.25)',
        deadInner: mix(color, '#3a3350', 0.7),
        head: mix(color, '#ffffff', 0.35),
      };
      this.palettes.set(color, p);
    }
    return p;
  }
}

/** Pixel-Symbol eines Extras (8×8-Raster) in ein Quadrat der Größe `sz` zeichnen. */
export function drawExtraIcon(c: CanvasRenderingContext2D, type: ExtraItem['type'], x0: number, y0: number, sz: number): void {
  const color = EXTRA_COLORS[type];
  const u = sz / 8;
  c.fillStyle = '#05010d';
  c.fillRect(x0, y0, sz, sz);
  c.strokeStyle = color;
  c.lineWidth = Math.max(1, u * 0.8);
  c.strokeRect(x0 + c.lineWidth / 2, y0 + c.lineWidth / 2, sz - c.lineWidth, sz - c.lineWidth);
  const px8 = (gx: number, gy: number, gw: number, gh: number, fill: string) => {
    c.fillStyle = fill;
    c.fillRect(Math.round(x0 + gx * u), Math.round(y0 + gy * u), Math.max(1, Math.round(gw * u)), Math.max(1, Math.round(gh * u)));
  };
  switch (type) {
    case 'triple': // drei Projektile hintereinander
      px8(2, 3, 1, 2, color);
      px8(4, 3, 1, 2, color);
      px8(6, 3, 1, 2, '#ffffff');
      break;
    case 'shield': // Schildring
      px8(2, 2, 4, 1, color);
      px8(2, 5, 4, 1, color);
      px8(2, 2, 1, 4, color);
      px8(5, 2, 1, 4, color);
      px8(3, 3, 2, 2, '#ffffff');
      break;
    case 'heavy': // Bombe
      px8(2, 3, 4, 3, color);
      px8(3, 2, 2, 5, color);
      px8(3, 3, 1, 1, '#ffffff');
      px8(5, 1, 1, 1, '#ffe600');
      break;
    case 'rapid': // Blitz (schnelles Feuer)
      px8(4, 1, 2, 1, color);
      px8(3, 2, 2, 1, color);
      px8(2, 3, 4, 1, '#ffffff');
      px8(4, 4, 2, 1, color);
      px8(3, 5, 2, 1, color);
      px8(2, 6, 2, 1, color);
      break;
  }
}
