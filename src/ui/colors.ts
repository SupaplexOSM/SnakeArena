/**
 * Neon-Palette für Schlangen. Bewusst ohne Weiß/Grau, damit sich Schlangen klar von Köpfen,
 * Projektilen und der Arena-Wand abheben.
 */
export const SNAKE_COLORS: readonly string[] = [
  '#39ff14', // Neongrün
  '#ff2bd6', // Magenta
  '#00e5ff', // Cyan
  '#ffe600', // Gelb
  '#ff7b00', // Orange
  '#b026ff', // Violett
  '#4d7cff', // Blau
  '#00ff9c', // Mint
  '#ff9ecd', // Rosa
  '#c6ff00', // Limette
  '#ff5e7a', // Koralle
  '#00b3b3', // Petrol
  '#ffb84d', // Bernstein
  '#8a7dff', // Lavendel
  '#6bffea', // Aqua
  '#ff3b3b', // Rot
];

export function hexToRgb(hex: string): [number, number, number] {
  const v = hex.replace('#', '');
  const n = parseInt(v.length === 3 ? v.replace(/./g, (c) => c + c) : v, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgba(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${alpha})`;
}

/** Lineare Mischung zweier Farben, t = 0 => a, t = 1 => b. */
export function mix(a: string, b: string, t: number): string {
  const ca = hexToRgb(a);
  const cb = hexToRgb(b);
  const c = ca.map((v, i) => Math.round(v + (cb[i]! - v) * t));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

/** Erste Farbe der Palette, die noch nicht vergeben ist. */
export function freeColor(used: Iterable<string>): string {
  const taken = new Set([...used].map((c) => c.toLowerCase()));
  return SNAKE_COLORS.find((c) => !taken.has(c)) ?? SNAKE_COLORS[0]!;
}
