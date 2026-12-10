import '@fontsource/press-start-2p';
import './style.css';
import { blockSpaceOnButtons } from './ui/keyNav';
import { installRetroSelects } from './ui/retroSelect';
import { installTouchDetection } from './ui/touchControls';
import { createNav } from './ui/nav';
import { menuScreen } from './ui/screens/menu';
import { music } from './audio/music';
import { sfx } from './audio/sfx';
import { applyPrefs } from './ui/storage';

async function boot() {
  const app = document.getElementById('app')!;
  applyPrefs();
  installTouchDetection();
  blockSpaceOnButtons();
  installRetroSelects();
  // Schrift vor dem ersten Canvas-Text laden (Namen über den Köpfen).
  try {
    await document.fonts.load('8px "Press Start 2P"');
  } catch {
    // Fallback-Schrift reicht notfalls.
  }
  // Audio darf erst nach einer Benutzeraktion starten; Buttons bekommen einen kurzen Klick-Ton.
  const unlock = () => sfx.unlock();
  window.addEventListener('pointerdown', unlock, { capture: true });
  window.addEventListener('keydown', unlock, { capture: true });
  document.addEventListener('click', (e) => {
    const t = e.target as HTMLElement | null;
    if (t?.closest('button')) sfx.blip();
  });
  music.play('menu');
  createNav(app).go(menuScreen);
}

void boot();
