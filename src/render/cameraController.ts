import type { GameState } from '../engine';
import { headMotion } from './motion';
import { fitCamera, type Camera } from './camera';

/**
 * Zoom beim Einrasten auf eine Schlange („Ego-Perspektive“), relativ zur Übersicht.
 * Vorher 2,2 – das war etwa zwei Mausrad-Stufen zu nah.
 */
const FOLLOW_ZOOM = 1.6;

/** Fangradius für Klicks auf einen Kopf in Bildschirmpixeln. */
const HEAD_PICK_PX = 48;

/**
 * Freie Kamera für Zuschauer:
 * - Ziehen mit Maus/Finger verschiebt die Ansicht
 * - Mausrad (bzw. +/−) zoomt zur Mausposition hin
 * - Klick auf oder nahe einen Kopf folgt dieser Schlange (Fangradius wächst beim Herauszoomen);
 *   Zoomen bleibt möglich, Ziehen löst die Verfolgung
 * - Doppelklick bzw. Taste F zeigt wieder das ganze Feld
 *
 * Eine verfolgte Schlange bleibt immer in der Mitte des freien Sichtbereichs, auch wenn dabei der
 * Spielfeldrand ins Bild kommt. Die freie Kamera federt dagegen an den Feldrand zurück.
 */

/** Von Bedienelementen verdeckte Ränder des Canvas in CSS-Pixeln (Touch-Steuerung). */
export interface ViewInsets {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export const NO_INSETS: ViewInsets = { left: 0, right: 0, top: 0, bottom: 0 };

export class CameraController {
  camera: Camera = { cx: 0, cy: 0, scale: 10 };
  /** ID der verfolgten Schlange oder `null`. */
  followId: number | null = null;
  /** Verdeckte Ränder: Übersicht und Verfolgung richten sich nach dem freien Bereich dazwischen. */
  insets: ViewInsets = NO_INSETS;
  /** Wird aufgerufen, wenn sich die Verfolgung ändert (für die Anzeige). */
  onFollowChange: (id: number | null) => void = () => {};

  private state: GameState | null = null;
  private fitted = true;
  private drag: { x: number; y: number; cx: number; cy: number; moved: boolean } | null = null;
  private readonly cleanup: (() => void)[] = [];

  constructor(private readonly canvas: HTMLCanvasElement) {
    const on = <K extends keyof HTMLElementEventMap>(
      el: HTMLElement | Window,
      type: K,
      fn: (e: HTMLElementEventMap[K]) => void,
      opts?: AddEventListenerOptions,
    ) => {
      el.addEventListener(type, fn as EventListener, opts);
      this.cleanup.push(() => el.removeEventListener(type, fn as EventListener));
    };
    on(canvas, 'pointerdown', (e) => this.onDown(e));
    on(canvas, 'pointermove', (e) => this.onMove(e));
    on(canvas, 'pointerup', (e) => this.onUp(e));
    on(canvas, 'pointercancel', () => (this.drag = null));
    on(canvas, 'wheel', (e) => this.onWheel(e), { passive: false });
    on(canvas, 'dblclick', () => this.fit());
    canvas.style.touchAction = 'none';
    canvas.style.cursor = 'grab';
  }

  dispose(): void {
    for (const c of this.cleanup) c();
  }

  /** Neues Spiel: ganze Arena zeigen, Verfolgung beenden. */
  setState(state: GameState): void {
    const sizeChanged = !this.state || this.state.grid.width !== state.grid.width || this.state.grid.height !== state.grid.height;
    this.state = state;
    if (this.followId !== null && !state.snakes[this.followId]) this.follow(null);
    if (sizeChanged) this.fit();
  }

  /** Zeigt die Kamera gerade das ganze Feld (keine Verfolgung, nicht gezoomt/verschoben)? */
  get isOverview(): boolean {
    return this.fitted;
  }

  fit(): void {
    this.follow(null);
    this.fitted = true;
  }

  follow(id: number | null): void {
    if (this.followId === id) return;
    this.followId = id;
    if (id !== null) {
      this.fitted = false;
      // Beim Einrasten etwas heranzoomen, falls noch die Übersicht aktiv ist.
      const fitScale = this.fitScale();
      if (this.camera.scale < fitScale * FOLLOW_ZOOM * 0.8) this.camera.scale = fitScale * FOLLOW_ZOOM;
    }
    this.onFollowChange(id);
  }

  zoom(factor: number, sx?: number, sy?: number): void {
    const rect = this.canvas.getBoundingClientRect();
    const px = sx ?? rect.width / 2;
    const py = sy ?? rect.height / 2;
    const before = this.screenToCell(px, py);
    const min = this.fitScale() * 0.5;
    this.camera.scale = Math.min(80, Math.max(min, this.camera.scale * factor));
    this.fitted = false;
    if (this.followId === null) {
      // Punkt unter der Maus bleibt an seiner Stelle.
      const after = this.screenToCell(px, py);
      this.camera.cx += before.x - after.x;
      this.camera.cy += before.y - after.y;
    }
  }

  /** Pro Frame aufrufen: Kamera an Fenstergröße bzw. verfolgte Schlange anpassen. `dt` in ms. */
  update(viewW: number, viewH: number, dt = 16, now = performance.now()): Camera {
    if (!this.state) return this.camera;
    const { width: w, height: h, wrap } = this.state.grid;
    const ins = this.insets;
    if (this.fitted) {
      this.camera = fitCamera(w, h, Math.max(1, viewW - ins.left - ins.right), Math.max(1, viewH - ins.top - ins.bottom));
      this.shiftToFreeArea(this.camera);
      return this.camera;
    }
    if (this.followId !== null) {
      const s = this.state.snakes[this.followId];
      if (s) {
        // Weich nachführen – zeitbasiert, damit es auch bei wenigen Frames mitkommt.
        const k = 1 - Math.exp(-dt / 70);
        // Ziel ist der gleitende Kopf, nicht die springende Kopfzelle – sonst ruckelt das Bild.
        const m = headMotion(this.state, s.id, now);
        // Mitte des freien Bereichs (bei Touch-Steuerung etwas oberhalb der Canvas-Mitte)
        const target = { cx: m.x + 0.5, cy: m.y + 0.5, scale: this.camera.scale };
        this.shiftToFreeArea(target);
        let dx = target.cx - this.camera.cx;
        let dy = target.cy - this.camera.cy;
        if (wrap) {
          // Über den Rand hinweg den kürzeren Weg nehmen.
          dx -= Math.round(dx / w) * w;
          dy -= Math.round(dy / h) * h;
        }
        this.camera.cx += dx * k;
        this.camera.cy += dy * k;
      }
    }
    this.constrain(viewW, viewH, dt);
    return this.camera;
  }

  /** Verschiebt die Kamera so, dass ihr Ziel in der Mitte des nicht verdeckten Bereichs liegt. */
  private shiftToFreeArea(cam: Camera): void {
    const ins = this.insets;
    cam.cx += (ins.right - ins.left) / 2 / cam.scale;
    cam.cy += (ins.bottom - ins.top) / 2 / cam.scale;
  }

  /**
   * Feste Wände: Die freie Kamera federt zurück, bis der Spielfeldrand höchstens am Bildschirmrand
   * liegt (ist das Feld kleiner als der Bildschirm, bleibt es ganz sichtbar). Beim Verfolgen und
   * während des Ziehens gibt es keine Grenze – die verfolgte Schlange bleibt so immer mittig.
   * Durchlässige Ränder: Das Feld wiederholt sich – die Position wird nur ins Feld zurückgerechnet.
   */
  private constrain(viewW: number, viewH: number, dt: number): void {
    if (!this.state) return;
    const { width: w, height: h, wrap } = this.state.grid;
    const cam = this.camera;
    if (wrap) {
      cam.cx = ((cam.cx % w) + w) % w;
      cam.cy = ((cam.cy % h) + h) % h;
      return;
    }
    // Kleiner Abstand, damit der (außen gezeichnete) Rahmen noch ganz zu sehen ist.
    const margin = 0.3 + 6 / cam.scale;
    const halfW = viewW / 2 / cam.scale - margin;
    const halfH = viewH / 2 / cam.scale - margin;
    const clamp = (v: number, a: number, b: number) => Math.min(Math.max(a, b), Math.max(Math.min(a, b), v));
    if (this.followId !== null || this.drag?.moved) return;
    // Weich zurückfedern statt springen (z. B. nach dem Lösen einer Verfolgung am Rand)
    const k = 1 - Math.exp(-dt / 90);
    cam.cx += (clamp(cam.cx, halfW, w - halfW) - cam.cx) * k;
    cam.cy += (clamp(cam.cy, halfH, h - halfH) - cam.cy) * k;
  }

  screenToCell(sx: number, sy: number): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: (sx - rect.width / 2) / this.camera.scale + this.camera.cx,
      y: (sy - rect.height / 2) / this.camera.scale + this.camera.cy,
    };
  }

  private fitScale(): number {
    const rect = this.canvas.getBoundingClientRect();
    if (!this.state) return 10;
    return fitCamera(this.state.grid.width, this.state.grid.height, rect.width, rect.height).scale;
  }

  private local(e: PointerEvent | WheelEvent): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private onDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    const p = this.local(e);
    this.drag = { x: p.x, y: p.y, cx: this.camera.cx, cy: this.camera.cy, moved: false };
    this.canvas.setPointerCapture(e.pointerId);
  }

  private onMove(e: PointerEvent): void {
    if (!this.drag) return;
    const p = this.local(e);
    const dx = p.x - this.drag.x;
    const dy = p.y - this.drag.y;
    if (!this.drag.moved && Math.hypot(dx, dy) < 4) return;
    if (!this.drag.moved) {
      this.drag.moved = true;
      this.fitted = false;
      this.follow(null); // eigene Bewegung löst die Verfolgung
      this.canvas.style.cursor = 'grabbing';
    }
    this.camera.cx = this.drag.cx - dx / this.camera.scale;
    this.camera.cy = this.drag.cy - dy / this.camera.scale;
  }

  private onUp(e: PointerEvent): void {
    const drag = this.drag;
    this.drag = null;
    this.canvas.style.cursor = 'grab';
    if (!drag || drag.moved || !this.state) return;
    // Klick: nächster Kopf innerhalb des Fangradius. Der Radius ist in Bildschirmpixeln fest
    // (weit herausgezoomt also mehrere Felder), nah herangezoomt mindestens 1,5 Felder.
    const p = this.local(e);
    const cell = this.screenToCell(p.x, p.y);
    const { width: w, height: h, wrap } = this.state.grid;
    const radius = Math.max(HEAD_PICK_PX / this.camera.scale, 1.5);
    const now = performance.now();
    let best: { id: number; d: number } | null = null;
    for (const s of this.state.snakes) {
      if (!s.alive) continue;
      // Gezeichnete (gleitende) Kopfposition, Mitte des Feldes
      const m = headMotion(this.state, s.id, now);
      let ddx = Math.abs(m.x + 0.5 - cell.x);
      let ddy = Math.abs(m.y + 0.5 - cell.y);
      if (wrap) {
        // Klick in eine Feldkopie zählt wie im Originalfeld
        ddx %= w;
        ddy %= h;
        ddx = Math.min(ddx, w - ddx);
        ddy = Math.min(ddy, h - ddy);
      }
      const d = Math.hypot(ddx, ddy);
      if (d <= radius && (!best || d < best.d)) best = { id: s.id, d };
    }
    if (best) this.follow(best.id);
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const p = this.local(e);
    this.zoom(Math.exp(-e.deltaY * 0.0015), p.x, p.y);
  }
}
