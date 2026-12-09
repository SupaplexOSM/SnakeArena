/** Ein Bildschirm baut sich in `root` auf und gibt optional eine Aufräumfunktion zurück. */
export type Screen = (root: HTMLElement, nav: Nav) => (() => void) | void;

export interface Nav {
  go(screen: Screen): void;
}

export function createNav(root: HTMLElement): Nav {
  let cleanup: (() => void) | void;
  const nav: Nav = {
    go(screen) {
      cleanup?.();
      root.replaceChildren();
      cleanup = screen(root, nav);
    },
  };
  return nav;
}
