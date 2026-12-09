interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  color: string;
  size: number;
}

interface Ring {
  x: number;
  y: number;
  color: string;
  life: number;
  maxLife: number;
  maxRadius: number;
}

/** Einfache Partikel und Schockwellen in Zellkoordinaten. Rein kosmetisch, nicht deterministisch. */
export class Particles {
  private items: Particle[] = [];
  private rings: Ring[] = [];

  burst(x: number, y: number, color: string, count = 28, speed = 12, sizeScale = 1): void {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const v = speed * (0.25 + Math.random() * 0.75);
      const life = 0.35 + Math.random() * 0.6;
      this.items.push({
        x: x + 0.5,
        y: y + 0.5,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v,
        life,
        maxLife: life,
        color: Math.random() < 0.3 ? '#ffffff' : color,
        size: (0.25 + Math.random() * 0.35) * sizeScale,
      });
    }
  }

  ring(x: number, y: number, color: string, maxRadius = 2, life = 0.4): void {
    this.rings.push({ x: x + 0.5, y: y + 0.5, color, life, maxLife: life, maxRadius });
  }

  update(dt: number): void {
    const drag = Math.pow(0.08, dt);
    for (const p of this.items) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= drag;
      p.vy *= drag;
      p.life -= dt;
    }
    this.items = this.items.filter((p) => p.life > 0);
    for (const r of this.rings) r.life -= dt;
    this.rings = this.rings.filter((r) => r.life > 0);
  }

  draw(ctx: CanvasRenderingContext2D, ox: number, oy: number, s: number, baseAlpha = 1): void {
    for (const r of this.rings) {
      const t = 1 - r.life / r.maxLife;
      ctx.globalAlpha = baseAlpha * Math.max(0, 1 - t);
      ctx.strokeStyle = r.color;
      ctx.lineWidth = Math.max(1, s * 0.25 * (1 - t));
      ctx.beginPath();
      ctx.arc(ox + r.x * s, oy + r.y * s, Math.max(1, r.maxRadius * s * t), 0, Math.PI * 2);
      ctx.stroke();
    }
    for (const p of this.items) {
      const size = Math.max(1, p.size * s);
      ctx.globalAlpha = baseAlpha * Math.max(0, p.life / p.maxLife);
      ctx.fillStyle = p.color;
      ctx.fillRect(Math.round(ox + p.x * s - size / 2), Math.round(oy + p.y * s - size / 2), size, size);
    }
    ctx.globalAlpha = baseAlpha;
  }

  clear(): void {
    this.items = [];
    this.rings = [];
  }
}
