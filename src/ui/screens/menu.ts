import { TrainingBot } from '../../ai/builtin/trainingBot';
import { createGame, randomSeed, step, type GameState } from '../../engine';
import { fitCamera } from '../../render/camera';
import { spawnEventEffects } from '../../render/fx';
import { Renderer } from '../../render/renderer';
import { SNAKE_COLORS } from '../colors';
import { enableArrowNav, h } from '../dom';
import type { Nav, Screen } from '../nav';
import { getPrefs } from '../storage';
import { arenaScreen } from './arena';
import { helpScreen } from './help';
import { multiplayerScreen } from './multiplayer';
import { optionsScreen } from './options';
import { setupScreen } from './setup';
import { statsScreen } from './stats';

/** Titelbildschirm mit „Attract Mode“: im Hintergrund spielen Bots gegeneinander. */
export const menuScreen: Screen = (root: HTMLElement, nav: Nav) => {
  const canvas = h('canvas', { class: 'attract-canvas' });
  const start = h('button', { class: 'btn btn-primary', onclick: () => nav.go(setupScreen) }, 'Lokales Spiel');

  const menu = h(
    'nav',
    { class: 'menu' },
    start,
    h('button', { class: 'btn', onclick: () => nav.go(multiplayerScreen) }, 'Multiplayer'),
    h('button', { class: 'btn', onclick: () => nav.go(arenaScreen()) }, 'KI-Arena'),
    h('button', { class: 'btn', onclick: () => nav.go(statsScreen()) }, 'Statistik'),
    h('button', { class: 'btn', onclick: () => nav.go(helpScreen) }, 'Anleitung'),
    h('button', { class: 'btn', onclick: () => nav.go(optionsScreen) }, 'Optionen'),
  );

  root.append(
    h(
      'div',
      { class: 'screen menu-screen' },
      canvas,
      h(
        'div',
        { class: 'menu-content' },
        h('h1', { class: 'title' }, h('span', { class: 'title-snake' }, 'SNAKE'), h('span', { class: 'title-arena' }, 'ARENA')),
        h('p', { class: 'blink press-start' }, 'PRESS ENTER'),
        menu,
        h('p', { class: 'footer' }, 'v0.1 · Pfeiltasten / WASD · Enter'),
      ),
    ),
  );
  start.focus();
  const stopNav = enableArrowNav(menu);

  // Attract Mode
  const renderer = new Renderer(canvas);
  let bots: TrainingBot[] = [];
  let game: GameState = newDemo();
  let acc = 0;
  let last = performance.now();
  let raf = 0;
  let restartAt = 0;

  function newDemo(): GameState {
    const seed = randomSeed();
    const n = 4 + Math.floor(Math.random() * 4);
    const g = createGame(
      { width: 72, height: 44, spawnMode: 'random', extras: 'frequent', tickMs: 70, suddenDeath: { enabled: true, startSeconds: 60 } },
      Array.from({ length: n }, (_, i) => ({ name: `BOT${i + 1}`, color: SNAKE_COLORS[(i * 3) % 16]!, kind: 'ai' as const })),
      seed,
    );
    bots = g.snakes.map((_, i) => new TrainingBot(seed + i, 0.12));
    return g;
  }

  const frame = (now: number) => {
    const dt = Math.min(100, now - last);
    last = now;
    acc += dt;
    while (acc >= 70) {
      acc -= 70;
      if (game.status === 'running') {
        const ev = step(game, game.snakes.map((s) => (s.alive ? bots[s.id]!.act(game, s.id) : undefined)));
        spawnEventEffects(renderer.particles, game, ev);
        if (ev.gameOver) restartAt = now + 1500;
      } else if (now >= restartAt) {
        game = newDemo();
        renderer.particles.clear();
      }
    }
    renderer.particles.update(dt / 1000);
    renderer.resize();
    const cam = fitCamera(game.grid.width, game.grid.height, renderer.cssWidth, renderer.cssHeight, 0);
    cam.scale = Math.max(renderer.cssWidth / game.grid.width, renderer.cssHeight / game.grid.height);
    renderer.render(game, { camera: cam, showNames: false, glow: getPrefs().glow, time: now, alpha: 0.22 });
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);

  return () => {
    cancelAnimationFrame(raf);
    stopNav();
  };
};
