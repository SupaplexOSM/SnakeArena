/**
 * Kleine Pixel-Symbole (16×16, Farbe = Textfarbe) für Bedienknöpfe – im Stil von
 * Kassettenrekorder-Tasten.
 */
const PATHS = {
  play: 'M4 2h2v1h2v1h2v1h2v1h2v4h-2v1h-2v1h-2v1H6v1H4z',
  reverse: 'M12 2h-2v1H8v1H6v1H4v1H2v4h2v1h2v1h2v1h2v1h2z',
  pause: 'M3 2h4v12H3zM9 2h4v12H9z',
  stepForward: 'M2 2h2v1h2v1h2v1h2v6H8v1H6v1H4v1H2zM11 2h3v12h-3z',
  stepBack: 'M14 2h-2v1h-2v1H8v1H6v6h2v1h2v1h2v1h2zM2 2h3v12H2z',
  previous: 'M1 2h2v12H1zM9 2H7v1H5v1H4v1H3v6h1v1h1v1h2v1h2zM15 2h-2v1h-2v1h-1v1H9v6h1v1h1v1h2v1h2z',
  next: 'M15 2h-2v12h2zM7 2h2v1h2v1h1v1h1v6h-1v1h-1v1H9v1H7zM1 2h2v1h2v1h1v1h1v6H6v1H5v1H3v1H1z',
  // Diskette: Gehäuse mit abgeschrägter Ecke, Schieber oben, Etikett unten
  save: 'M1 1h11l3 3v11H1zM4 2v4h7V2zM3 9v5h10V9z',
  // Ordner
  load: 'M1 3h5l2 2h7v9H1z',
  // Kreispfeil (nochmal)
  again: 'M3 3h7v2H5v6h6V8h2v5H3zM10 1l4 3-4 3z',
  // Ecken (ganzes Feld zeigen)
  overview: 'M1 1h5v2H3v3H1zM10 1h5v5h-2V3h-3zM1 10h2v3h3v2H1zM13 10h2v5h-5v-2h3z',
} as const;

export type IconName = keyof typeof PATHS;

export function icon(name: IconName): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('icon');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', PATHS[name]);
  path.setAttribute('fill-rule', 'evenodd');
  svg.append(path);
  return svg;
}
