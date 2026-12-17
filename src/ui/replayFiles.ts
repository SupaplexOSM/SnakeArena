import { parseReplay, replayFileName, serializeReplay } from '../stats/replay';
import type { Replay } from '../stats/types';
import { h } from './dom';

/** Replay als JSON-Datei herunterladen. */
export function downloadReplay(replay: Replay): void {
  const blob = new Blob([serializeReplay(replay)], { type: 'application/json' });
  const a = h('a', { href: URL.createObjectURL(blob), download: replayFileName(replay) });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/**
 * Replay-Datei auswählen lassen und einlesen. `null`, wenn nichts gewählt wurde; wirft bei
 * ungültigen Dateien (Meldung für die Anzeige).
 */
export function pickReplayFile(): Promise<Replay | null> {
  return new Promise((resolve, reject) => {
    const input = h('input', { type: 'file', accept: '.json,application/json' });
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      if (!file) return resolve(null);
      try {
        resolve(parseReplay(await file.text()));
      } catch (err) {
        reject(err);
      }
    });
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
}
