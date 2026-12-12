/**
 * Kleine SVG-Diagramme im Retro-Stil: Säulen (Histogramm), Balken (Anteile) und Linie (Verlauf).
 * Je Diagramm eine Datenreihe in einer Farbe; Texte in Textfarben; Hover zeigt genaue Werte.
 */
import { h } from './dom';

const SVG = 'http://www.w3.org/2000/svg';
const BAR = '#00e5ff';
const GRID = 'rgba(138,127,181,0.25)';
const MUTED = '#8a7fb5';
const TEXT = '#e8e2ff';

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

let tooltip: HTMLDivElement | null = null;
function showTip(e: MouseEvent, text: string) {
  tooltip ??= document.body.appendChild(h('div', { class: 'chart-tip' }));
  tooltip.textContent = text;
  tooltip.style.display = 'block';
  const x = Math.min(window.innerWidth - tooltip.offsetWidth - 8, e.clientX + 12);
  tooltip.style.left = `${x}px`;
  tooltip.style.top = `${e.clientY - tooltip.offsetHeight - 10}px`;
}
function hideTip() {
  if (tooltip) tooltip.style.display = 'none';
}

/** Unsichtbare, große Trefferfläche mit Tooltip. */
function hit(el: SVGElement, text: string) {
  el.addEventListener('mousemove', (e) => showTip(e as MouseEvent, text));
  el.addEventListener('mouseleave', hideTip);
}

export interface ColumnDatum {
  label: string;
  value: number;
  tip: string;
}

/** Senkrechte Säulen, z. B. Histogramm der Sieg-Prozentwerte. */
export function columnChart(data: ColumnDatum[], opts: { height?: number; title: string }): HTMLElement {
  const W = 440;
  const H = opts.height ?? 150;
  const padL = 30;
  const padB = 20;
  const padT = 8;
  const max = Math.max(1, ...data.map((d) => d.value));
  const plotW = W - padL - 4;
  const plotH = H - padB - padT;
  const slot = plotW / data.length;
  const barW = Math.max(3, slot - 4); // 4px Abstand zwischen Säulen
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': opts.title });

  // Rasterlinien: 0, Hälfte, Maximum
  for (const f of [0, 0.5, 1]) {
    const y = padT + plotH * (1 - f);
    root.append(svg('line', { x1: padL, x2: W - 4, y1: y, y2: y, stroke: GRID, 'stroke-width': 1 }));
    const t = svg('text', { x: padL - 6, y: y + 3, fill: MUTED, 'font-size': 7, 'text-anchor': 'end' });
    t.textContent = String(Math.round(max * f));
    root.append(t);
  }
  data.forEach((d, i) => {
    const x = padL + i * slot + (slot - barW) / 2;
    const bh = (d.value / max) * plotH;
    if (bh > 0) root.append(svg('rect', { x, y: padT + plotH - bh, width: barW, height: bh, fill: BAR }));
    const label = svg('text', { x: x + barW / 2, y: H - 6, fill: MUTED, 'font-size': 7, 'text-anchor': 'middle' });
    label.textContent = d.label;
    root.append(label);
    const area = svg('rect', { x: padL + i * slot, y: padT, width: slot, height: plotH, fill: 'transparent' });
    hit(area, d.tip);
    root.append(area);
  });
  return h('figure', { class: 'chart-wrap' }, h('figcaption', {}, opts.title), root as unknown as Node);
}

export interface BarDatum {
  label: string;
  value: number;
  /** Anzeige rechts neben dem Balken. */
  display: string;
  tip?: string;
}

/**
 * Waagerechte Balken mit Beschriftung, z. B. Todesursachen. `extra` erscheint optisch abgetrennt
 * darunter (gleicher Maßstab), z. B. eine Zusatzzählung quer zu den Kategorien.
 */
export function barList(data: BarDatum[], title: string, extra: BarDatum[] = []): HTMLElement {
  const max = Math.max(1e-9, ...data.map((d) => d.value), ...extra.map((d) => d.value));
  const row = (d: BarDatum) => {
    const el = h(
      'div',
      { class: 'bar-row' },
      h('span', { class: 'bar-label' }, d.label),
      h('span', { class: 'bar-track' }, h('i', { class: 'bar-fill', style: { width: `${(d.value / max) * 100}%` } })),
      h('span', { class: 'bar-value' }, d.display),
    );
    if (d.tip) {
      el.addEventListener('mousemove', (e) => showTip(e, d.tip!));
      el.addEventListener('mouseleave', hideTip);
    }
    return el;
  };
  return h(
    'figure',
    { class: 'chart-wrap' },
    h('figcaption', {}, title),
    h('div', { class: 'bar-list' }, ...data.map(row)),
    extra.length ? h('div', { class: 'bar-list bar-list-extra' }, ...extra.map(row)) : null,
  );
}

export interface LinePoint {
  label: string;
  value: number;
  tip: string;
}

/** Verlaufslinie (Werte 0–100), z. B. Ø Sieg-% pro Tag. */
export function lineChart(points: LinePoint[], title: string): HTMLElement {
  const W = 440;
  const H = 140;
  const padL = 30;
  const padB = 20;
  const padT = 8;
  const plotW = W - padL - 8;
  const plotH = H - padB - padT;
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': title });
  for (const v of [0, 50, 100]) {
    const y = padT + plotH * (1 - v / 100);
    root.append(svg('line', { x1: padL, x2: W - 8, y1: y, y2: y, stroke: GRID, 'stroke-width': 1 }));
    const t = svg('text', { x: padL - 6, y: y + 3, fill: MUTED, 'font-size': 7, 'text-anchor': 'end' });
    t.textContent = `${v}%`;
    root.append(t);
  }
  const xs = (i: number) => padL + (points.length === 1 ? plotW / 2 : (i / (points.length - 1)) * plotW);
  const ys = (v: number) => padT + plotH * (1 - v / 100);
  root.append(
    svg('polyline', {
      points: points.map((p, i) => `${xs(i)},${ys(p.value)}`).join(' '),
      fill: 'none',
      stroke: BAR,
      'stroke-width': 2,
      'stroke-linejoin': 'round',
    }),
  );
  const marker = svg('circle', { r: 4, fill: BAR, stroke: '#05010d', 'stroke-width': 2, visibility: 'hidden' });
  root.append(marker);
  for (const i of [0, points.length - 1]) {
    if (!points[i]) continue;
    const t = svg('text', { x: xs(i), y: H - 6, fill: MUTED, 'font-size': 7, 'text-anchor': i === 0 ? 'start' : 'end' });
    t.textContent = points[i]!.label;
    root.append(t);
  }
  // Fadenkreuz-Hover: nächstgelegener Punkt
  const area = svg('rect', { x: padL, y: padT, width: plotW, height: plotH, fill: 'transparent' });
  area.addEventListener('mousemove', (e) => {
    const rect = (root as SVGSVGElement).getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * W;
    let best = 0;
    points.forEach((_, i) => {
      if (Math.abs(xs(i) - x) < Math.abs(xs(best) - x)) best = i;
    });
    marker.setAttribute('cx', String(xs(best)));
    marker.setAttribute('cy', String(ys(points[best]!.value)));
    marker.setAttribute('visibility', 'visible');
    showTip(e, points[best]!.tip);
  });
  area.addEventListener('mouseleave', () => {
    marker.setAttribute('visibility', 'hidden');
    hideTip();
  });
  root.append(area);
  return h('figure', { class: 'chart-wrap' }, h('figcaption', {}, title), root as unknown as Node);
}

/** Kennzahl-Kachel. */
export function statTile(label: string, value: string, sub?: string): HTMLElement {
  return h('div', { class: 'stat-tile' }, h('div', { class: 'stat-label' }, label), h('div', { class: 'stat-value' }, value), sub ? h('div', { class: 'stat-sub' }, sub) : null);
}

export const TEXT_COLOR = TEXT;

export interface DivergingDatum {
  label: string;
  /** Wert dieser KI. */
  value: number;
  /** Vergleichswert (Mitte), z. B. Durchschnitt aller KIs. */
  mean: number;
  /** Anzeige des eigenen Werts. */
  display: string;
  /** Anzeige des Vergleichswerts für den Tooltip. */
  meanDisplay: string;
  /** Weniger ist besser (z. B. Timeouts): Farben von „mehr“/„weniger“ tauschen. */
  lowerIsBetter?: boolean;
  /** Absoluter Wert über alle Spiele für den Tooltip, z. B. „12 in 40 Spielen“. */
  totalDisplay?: string;
}

/**
 * Abweichungs-Balken: Die Mitte ist der Vergleichswert. Nach rechts (grün) = mehr, nach links
 * (rot) = weniger, gemessen relativ zum Vergleichswert (doppelt so viel = ganz rechts, null =
 * ganz links). So sind seltene und häufige Kennzahlen gleich gut lesbar.
 */
export function divergingBarList(data: DivergingDatum[], title: string, note?: string): HTMLElement {
  return h(
    'figure',
    { class: 'chart-wrap' },
    h('figcaption', {}, title),
    h(
      'div',
      { class: 'bar-list' },
      ...data.map((d) => {
        let rel: number;
        if (d.mean > 0) rel = (d.value - d.mean) / d.mean;
        else rel = d.value > 0 ? 1 : 0;
        const clamped = Math.max(-1, Math.min(1, rel));
        const pctText = d.mean > 0 ? `${rel >= 0 ? '+' : '-'}${Math.round(Math.abs(rel) * 100)} %` : d.value > 0 ? 'neu' : '±0 %';
        const width = `${Math.abs(clamped) * 50}%`;
        // Farbe: „more“ = gut (grün), „less“ = schlecht (rot) – bei lowerIsBetter umgekehrt
        const tone = (above: boolean) => (above !== (d.lowerIsBetter === true) ? 'more' : 'less');
        const fill = h('i', {
          class: `div-fill ${tone(clamped >= 0)}`,
          style: clamped >= 0 ? { left: '50%', width } : { right: '50%', width },
        });
        const row = h(
          'div',
          { class: 'bar-row diverging' },
          h('span', { class: 'bar-label' }, d.label),
          h('span', { class: 'div-track' }, h('i', { class: 'div-mid' }), fill),
          h('span', { class: `bar-value ${Math.abs(rel) < 0.005 ? '' : tone(rel > 0)}` }, pctText),
        );
        const tip =
          `${d.label}: ${d.display} pro Spiel · Ø aller KIs ${d.meanDisplay} (${pctText})` +
          (d.totalDisplay ? ` · insgesamt ${d.totalDisplay}` : '');
        row.addEventListener('mousemove', (e) => showTip(e, tip));
        row.addEventListener('mouseleave', hideTip);
        return row;
      }),
    ),
    note ? h('p', { class: 'chart-note' }, note) : null,
  );
}
