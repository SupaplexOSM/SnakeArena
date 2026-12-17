import { RULES, type ItemType } from '../../engine';
import { ITEM_COLORS } from '../../render/fx';
import { drawItemIcon } from '../../render/renderer';
import { h } from '../dom';
import { enableKeyNav } from '../keyNav';
import type { Nav, Screen } from '../nav';
import { menuScreen } from './menu';

function icon(type: ItemType): HTMLCanvasElement {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const size = 32;
  const canvas: HTMLCanvasElement = h('canvas', { class: 'help-icon', width: size * dpr, height: size * dpr });
  canvas.style.width = canvas.style.height = `${size}px`;
  const c = canvas.getContext('2d');
  if (c) drawItemIcon(c, type, 0, 0, size * dpr);
  return canvas;
}

/** Doku zur KI-Schnittstelle (im Repository auf GitHub). */
const KI_DOCS_URL = 'https://github.com/SupaplexOSM/SnakeArena/blob/main/docs/KI-SCHNITTSTELLE.md';

const keyRow = (keys: string, what: string) => h('tr', {}, h('td', { class: 'help-key' }, keys), h('td', {}, what));

/** Anleitung: Ziel, Steuerung, Schießen, Nitro, Items, Sudden Death, Modi, eigene KI. */
export const helpScreen: Screen = (root: HTMLElement, nav: Nav) => {
  const item = (type: ItemType, name: string, text: string) =>
    h('div', { class: 'help-item' }, icon(type), h('div', {}, h('strong', { style: { color: ITEM_COLORS[type] } }, name), h('p', {}, text)));

  const back = h('button', { class: 'btn btn-primary', onclick: () => nav.go(menuScreen) }, 'Zurück');
  root.append(
    h(
      'div',
      { class: 'screen stats-screen' },
      h(
        'div',
        { class: 'stats-body' },
        h(
          'div',
          { class: 'panel help-panel' },
          h('h2', { class: 'panel-title' }, 'Anleitung'),
          h(
            'section',
            {},
            h('h3', { class: 'mp-heading' }, 'Ziel'),
            h(
              'p',
              {},
              'Deine Schlange fährt ununterbrochen und hinterlässt eine Wand. Wer in eine Wand, eine Spur oder den Rand fährt, ist raus. Wer am längsten überlebt, gewinnt.',
            ),
          ),
          h(
            'section',
            {},
            h('h3', { class: 'mp-heading' }, 'Steuerung'),
            h(
              'table',
              { class: 'results compact help-keys' },
              h(
                'tbody',
                {},
                keyRow('Pfeile / WASD', 'Richtung wählen (keine Wende um 180°)'),
                keyRow('Leertaste', 'Schießen (antippen = Einzelschuss, halten = Dauerfeuer)'),
                keyRow('Fahrtrichtung halten', 'Nitro, solange gedrückt und Ladung da ist (nach dem Abbiegen: Taste kurz weiter halten)'),
                keyRow('Maus ziehen / Rad', 'Ansicht verschieben / zoomen'),
                keyRow('Klick auf einen Kopf', 'Kamera folgt dieser Schlange'),
                keyRow('K', 'Eigener Schlange folgen / zurück zum ganzen Feld'),
                keyRow('F / Doppelklick', 'Ganzes Feld zeigen'),
                keyRow('N · G · C · M', 'Namen · Glow · CRT-Filter · Ton'),
                keyRow('P / ESC', 'Pause / Menü (Einzelspiel, auch im Countdown)'),
                keyRow('Splitscreen · Spieler 1', 'WASD lenken · linke Umschalttaste (oder Tab, <) schießen'),
                keyRow('Splitscreen · Spieler 2', 'Pfeile lenken · rechte Umschalttaste (oder Ziffernblock 0/Enter) schießen'),
                keyRow('Menüs: Pfeile / Enter', 'Element wählen / bestätigen (Leertaste löst keine Buttons aus)'),
              ),
            ),
          ),
          h(
            'section',
            {},
            h('h3', { class: 'mp-heading' }, 'Schießen & Nitro'),
            h(
              'p',
              {},
              'Ein Schuss zerstört das erste Wandstück vor dir – auch noch im letzten Moment vor dem Aufprall. Nach jedem Schuss braucht die Kanone kurz zum Nachladen (Balken „Schuss“). Hältst du die Schusstaste gedrückt, feuert sie automatisch weiter, sobald sie nachgeladen hat.',
            ),
            h(
              'p',
              {},
              'Nitro verdoppelt die Geschwindigkeit, solange du die Richtungstaste deiner Fahrtrichtung gedrückt hältst – auch direkt nach dem Abbiegen, wenn du die Taste einfach weiter hältst. Kurzes Antippen zum Lenken löst kein Nitro aus. Der Speicher (Balken „Nitro“) lädt sich langsam wieder auf; kurz genutztes Nitro bleibt zum Teil übrig. Ideal zum Überholen und Abschneiden.',
            ),
          ),
          h(
            'section',
            {},
            h('h3', { class: 'mp-heading' }, 'Items'),
            h('p', {}, 'Items liegen eine Weile auf dem Feld und blinken, bevor sie verschwinden. Triple, Rapid und Heavy verbrauchen sich mit jedem Schuss und laufen sonst nur langsam ab – spar sie dir für eine gute Gelegenheit auf. Ein Ring um den Kopf zeigt, wie viel noch übrig ist. Gleiche Items addieren sich, verschiedene wirken zusammen.'),
            item('triple', 'Triple Shot', `Jeder Schuss wird zur Salve aus drei Projektilen – damit brichst du durch mehrere Wände hintereinander. Reicht für ${RULES.tripleUses} Salven.`),
            item('rapid', 'Rapid Fire', `Die Kanone lädt dreimal so schnell nach – schnelles Dauerfeuer auf Wände und Gegner. Reicht für ${RULES.rapidUses} Schüsse und wirkt auch zusammen mit Triple und Heavy.`),
            item('shield', 'Schild', `Fahre ${RULES.shieldSec} Sekunden lang durch Spuren hindurch und zerstöre sie dabei. Arena-Wände bleiben tödlich.`),
            item(
              'heavy',
              'Heavy Shot',
              `Rote, glühende Projektile explodieren und sprengen auch die Nachbarfelder weg. Die Explosion ist für Gegnerköpfe im 3×3-Bereich tödlich – und das Projektil zündet von selbst, sobald es neben einem Gegnerkopf vorbeifliegt. Nur ein Schild schützt. Reicht für ${RULES.heavyUses} Projektile.`,
            ),
          ),
          h(
            'section',
            {},
            h('h3', { class: 'mp-heading' }, 'Sudden Death & Ränder'),
            h('p', {}, 'Ist Sudden Death an, schließt sich ab der eingestellten Zeit Ring für Ring die Arena – der Ring blinkt kurz vorher magenta.'),
            h('p', {}, 'Mit durchlässigen Rändern fährst du am Rand hinaus und kommst gegenüber wieder herein.'),
          ),
          h(
            'section',
            {},
            h('h3', { class: 'mp-heading' }, 'Spielmodi'),
            h('p', {}, 'Lokales Spiel: du gegen KIs – oder zu zweit am selben Rechner (Spieler: 2 · Splitscreen), auf Wunsch mit KIs. Multiplayer: mit anderen online, freie Plätze mit KIs. KI-Arena: Python-KIs spielen gegeneinander.'),
          ),
          h(
            'section',
            {},
            h('h3', { class: 'mp-heading' }, 'Eigene KI'),
            h(
              'p',
              {},
              'Jede KI ist eine einzelne Python-Datei. Sie bekommt in jedem Tick den Spielzustand und antwortet mit Lenken, Schießen und Nitro. Zum Ausprobieren lädst du sie in der KI-Auswahl über „+ Eigene KI laden (.py)“, im lokalen Spiel wie in der Multiplayer-Lobby (bleibt nur in deinem Browser). Per Pull Request in den Ordner ais/ nimmt sie an den globalen KI-Turnieren teil.',
            ),
            h(
              'p',
              {},
              h('a', { class: 'help-link', href: KI_DOCS_URL, target: '_blank', rel: 'noopener noreferrer' }, 'Anleitung: eigene KI entwickeln ↗'),
            ),
          ),
          h('div', { class: 'panel-actions' }, back),
        ),
      ),
    ),
  );
  // Fokus auf „Zurück“ (Enter/ESC), aber oben anfangen zu lesen
  back.focus({ preventScroll: true });
  root.querySelector('.stats-body')?.scrollTo(0, 0);
  const onKey = (e: KeyboardEvent) => {
    if (e.code === 'Escape') nav.go(menuScreen);
  };
  window.addEventListener('keydown', onKey);
  const stopNav = enableKeyNav(root);
  return () => {
    stopNav();
    window.removeEventListener('keydown', onKey);
  };
};
