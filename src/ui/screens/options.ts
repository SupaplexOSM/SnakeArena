import { music } from '../../audio/music';
import { sfx } from '../../audio/sfx';
import { h } from '../dom';
import { enableKeyNav } from '../keyNav';
import type { Nav, Screen } from '../nav';
import { formRow, segmented } from '../settingsForm';
import { getPrefs, setPrefs, type ClientPrefs } from '../storage';
import { menuScreen } from './menu';

/** Persönliche Einstellungen: Ton, Darstellung. Gelten nur in diesem Browser. */
export const optionsScreen: Screen = (root: HTMLElement, nav: Nav) => {
  const toggle = (key: 'sound' | 'music' | 'glow' | 'crt' | 'showNames', onLabel = 'An', offLabel = 'Aus') =>
    segmented(
      [
        ['on', onLabel],
        ['off', offLabel],
      ] as const,
      () => (getPrefs()[key] ? 'on' : 'off'),
      (v) => {
        setPrefs({ [key]: v === 'on' } as Partial<ClientPrefs>);
        if (key === 'sound' && v === 'on') sfx.blip();
        if (key === 'music') music.refresh();
      },
    );

  const volLabel = h('span', { class: 'value' });
  const updateVol = () => (volLabel.textContent = `${Math.round(getPrefs().volume * 100)} %`);
  const vol: HTMLInputElement = h('input', {
    type: 'range',
    min: 0,
    max: 100,
    step: 5,
    value: Math.round(getPrefs().volume * 100),
    'aria-label': 'Lautstärke',
    oninput: () => {
      setPrefs({ volume: Number(vol.value) / 100 });
      updateVol();
    },
    onchange: () => sfx.shot(false),
  });
  updateVol();

  const musicVolLabel = h('span', { class: 'value' });
  const updateMusicVol = () => (musicVolLabel.textContent = `${Math.round(getPrefs().musicVolume * 100)} %`);
  const musicVol: HTMLInputElement = h('input', {
    type: 'range',
    min: 0,
    max: 100,
    step: 5,
    value: Math.round(getPrefs().musicVolume * 100),
    'aria-label': 'Musik-Lautstärke',
    oninput: () => {
      setPrefs({ musicVolume: Number(musicVol.value) / 100 });
      music.refresh();
      updateMusicVol();
    },
  });
  updateMusicVol();

  const back = h('button', { class: 'btn btn-primary', onclick: () => nav.go(menuScreen) }, 'Zurück');
  root.append(
    h(
      'div',
      { class: 'screen setup-screen' },
      h(
        'div',
        { class: 'panel' },
        h('h2', { class: 'panel-title' }, 'Optionen'),
        formRow('Effekte', toggle('sound'), h('small', { class: 'hint' }, 'M schaltet im Spiel allen Ton aus und an')),
        formRow('Lautstärke', vol, volLabel),
        formRow('Musik', toggle('music')),
        formRow('Musik-Lautst.', musicVol, musicVolLabel),
        formRow('Glow', toggle('glow'), h('small', { class: 'hint' }, 'Leuchteffekt (G) – aus, falls das Spiel ruckelt')),
        formRow('CRT-Filter', toggle('crt'), h('small', { class: 'hint' }, 'Scanlines und Vignette wie auf einem Röhrenmonitor (C)')),
        formRow('Namen', toggle('showNames', 'Anzeigen', 'Aus'), h('small', { class: 'hint' }, 'Namen über den Köpfen (N)')),
        h('p', { class: 'stats-note' }, 'Diese Einstellungen gelten nur in diesem Browser.'),
        h('div', { class: 'panel-actions' }, back),
      ),
    ),
  );
  back.focus({ preventScroll: true });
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
