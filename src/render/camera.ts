/** Kamera in Zellkoordinaten: (cx, cy) ist der Bildmittelpunkt, `scale` = CSS-Pixel pro Zelle. */
export interface Camera {
  cx: number;
  cy: number;
  scale: number;
}

/** Kamera, die das ganze Spielfeld mit Rand in den Sichtbereich einpasst. */
export function fitCamera(
  gridW: number,
  gridH: number,
  viewW: number,
  viewH: number,
  padding = 24,
): Camera {
  const raw = Math.min((viewW - 2 * padding) / gridW, (viewH - 2 * padding) / gridH);
  // Ganzzahlige Pixel pro Zelle sehen schärfer aus; bei sehr großen Feldern auch Bruchteile.
  const scale = raw >= 3 ? Math.floor(raw) : Math.max(0.5, raw);
  return { cx: gridW / 2, cy: gridH / 2, scale };
}
