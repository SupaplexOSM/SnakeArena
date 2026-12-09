import type { ExtraType } from '../../engine';
import { EXTRA_COLORS } from '../../render/fx';
import { drawExtraIcon } from '../../render/renderer';
import { h } from '../dom';
import type { Nav, Screen } from '../nav';
import { menuScreen } from './menu';

function icon(type: ExtraType): HTMLCanvasElement {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const size = 32;
  const canvas: HTMLCanvasElement = h('canvas', { class: 'help-icon', width: size * dpr, height: size * dpr });
  canvas.style.width = canvas.style.height = `${size}px`;
  const c = canvas.getContext('2d');
  if (c) drawExtraIcon(c, type, 0, 0, size * dpr);
  return canvas;
}

const keyRow = (keys: string, what: string) => h('tr', {}, h('td', { class: 'help-key' }, keys), h('td', {}, what));

/** Anleitung: Ziel, Steuerung, Schießen, Nitro, Extras, Sudden Death, Modi. */
export const helpScreen: Screen = (root: HTMLElement, nav: Nav) => {
  const extra = (type: ExtraType, name: string, text: string) =>
    h('div', { class: 'help-extra' }, icon(type), h('div', {}, h('strong', { style: { color: EXTRA_COLORS[type] } }, name), h('p', {}, text)));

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
                keyRow('Fahrtrichtung erneut', 'Nitro an / aus'),
                keyRow('Gegenrichtung', 'Nitro aus'),
                keyRow('Leertaste', 'Schießen'),
                keyRow('Maus ziehen / Rad', 'Ansicht verschieben / zoomen'),
                keyRow('Klick auf einen Kopf', 'Kamera folgt dieser Schlange'),
                keyRow('K / F', 'Eigener Schlange folgen / ganzes Feld'),
                keyRow('N · G · C · M', 'Namen · Glow · CRT-Filter · Ton'),
                keyRow('P / ESC', 'Pause / Menü (Einzelspiel)'),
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
              'Ein Schuss zerstört das erste Wandstück vor dir – auch noch im letzten Moment vor dem Aufprall. Nach jedem Schuss braucht die Kanone kurz zum Nachladen (Balken „Schuss“).',
            ),
            h(
              'p',
              {},
              'Nitro verdoppelt kurz die Geschwindigkeit. Der Speicher (Balken „Nitro“) lädt sich langsam wieder auf; kurz genutztes Nitro bleibt zum Teil übrig. Ideal zum Überholen und Abschneiden.',
            ),
          ),
          h(
            'section',
            {},
            h('h3', { class: 'mp-heading' }, 'Extras'),
            h('p', {}, 'Extras liegen eine Weile auf dem Feld und blinken, bevor sie verschwinden. Ein Ring um den Kopf zeigt die Restzeit. Gleiche Extras verlängern sich, verschiedene wirken zusammen.'),
            extra('triple', 'Triple Shot', 'Jeder Schuss wird zur Salve aus drei Projektilen – damit brichst du durch mehrere Wände hintereinander.'),
            extra('shield', 'Schild', 'Fahre durch Spuren hindurch und zerstöre sie dabei. Arena-Wände bleiben tödlich.'),
            extra('heavy', 'Heavy Shot', 'Rote, glühende Projektile sprengen auch die Nachbarfelder weg. Ein Treffer direkt auf einen Kopf ist tödlich.'),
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
            h('p', {}, 'Lokales Spiel: du gegen KIs. Multiplayer: mit anderen online, freie Plätze mit KIs. KI-Arena: Python-KIs spielen gegeneinander – eigene KIs kannst du hochladen (siehe docs/KI-SCHNITTSTELLE.md im Repository).'),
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
  return () => window.removeEventListener('keydown', onKey);
};
