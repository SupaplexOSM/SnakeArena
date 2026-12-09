/**
 * Kleine Musiktheorie für den Sequenzer: Notennamen, Akkordsymbole, Tonleitern.
 * Alles in MIDI-Nummern (A4 = 69), damit Transponieren eine einfache Addition ist.
 */

const SEMI: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

export function noteMidi(name: string): number {
  const m = /^([A-G])(#|b)?(-?\d)$/.exec(name);
  if (!m) throw new Error(`Unbekannte Note: ${name}`);
  return (Number(m[3]) + 1) * 12 + SEMI[m[1]!]! + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
}

export function midiFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function noteFreq(name: string): number {
  return midiFreq(noteMidi(name));
}

/** Lead-Zeile („E5 - - D5 . B4 …“, 8 Achtel) in Noten mit Startachtel und Länge (in Achteln) zerlegen. */
export function parseLead(line: string): { note: string; start: number; length: number }[] {
  const tokens = line.trim().split(/\s+/);
  const out: { note: string; start: number; length: number }[] = [];
  tokens.forEach((t, i) => {
    if (t === '-' || t === '.') return;
    let length = 1;
    while (tokens[i + length] === '-') length++;
    out.push({ note: t, start: i, length });
  });
  return out;
}

/** Rhythmus-Zeile über 16 Sechzehntel: „x“ = Anschlag, „-“ = halten, „.“ = Pause. */
export function parseRhythm(line: string): { start: number; len: number }[] {
  const out: { start: number; len: number }[] = [];
  for (let i = 0; i < line.length; i++) {
    if (line[i] !== 'x') continue;
    let len = 1;
    while (line[i + len] === '-') len++;
    out.push({ start: i, len });
  }
  return out;
}

const QUALITIES: Record<string, number[]> = {
  '': [0, 4, 7],
  m: [0, 3, 7],
  '7': [0, 4, 7, 10],
  m7: [0, 3, 7, 10],
  maj7: [0, 4, 7, 11],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  dim: [0, 3, 6],
  add9: [0, 4, 7, 14],
};

export interface Chord {
  /** Tonklasse des Grundtons (0 = C … 11 = H) */
  root: number;
  /** Intervalle über dem Grundton */
  tones: number[];
}

/** Akkordsymbol wie „Em“, „F#m7“, „Bb“, „Esus4“ lesen. */
export function parseChord(symbol: string): Chord {
  const m = /^([A-G])(#|b)?(.*)$/.exec(symbol);
  const tones = m ? QUALITIES[m[3]!] : undefined;
  if (!m || !tones) throw new Error(`Unbekannter Akkord: ${symbol}`);
  const root = (SEMI[m[1]!]! + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + 12) % 12;
  return { root, tones };
}

export function transposeChord(chord: Chord, semis: number): Chord {
  return { root: (((chord.root + semis) % 12) + 12) % 12, tones: chord.tones };
}

/** Tonklassen des Akkords. */
export function chordPcs(chord: Chord): number[] {
  return chord.tones.map((i) => (chord.root + i) % 12);
}

/** Akkord eng gesetzt, Grundton im Bereich [lo, lo + 11]. */
export function voiceChord(chord: Chord, lo: number): number[] {
  const root = lo + ((((chord.root - lo) % 12) + 12) % 12);
  return chord.tones.map((i) => root + i);
}

export const SCALES = {
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  harmonic: [0, 2, 3, 5, 7, 8, 11],
  major: [0, 2, 4, 5, 7, 9, 11],
} as const;
export type ScaleName = keyof typeof SCALES;

/**
 * Erlaubte Tonklassen über einem Akkord: Tonleiter der Tonart, aber Akkordtöne gewinnen –
 * Leitertöne, die einen Halbton neben einem leiterfremden Akkordton liegen (z. B. D über H-Dur
 * in e-Moll), fallen weg.
 */
export function pitchSet(tonic: number, scale: readonly number[], chord: Chord): number[] {
  const chordSet = chordPcs(chord);
  const scaleSet = scale.map((s) => (tonic + s) % 12);
  const foreign = chordSet.filter((c) => !scaleSet.includes(c));
  const set = scaleSet.filter((s) => !foreign.some((f) => (s - f + 12) % 12 === 1 || (f - s + 12) % 12 === 1));
  for (const c of chordSet) if (!set.includes(c)) set.push(c);
  return set.sort((a, b) => a - b);
}

/** Vom Ton `midi` aus `steps` Leiterstufen (in der Menge `pcs`) nach oben/unten gehen. */
export function stepInSet(midi: number, steps: number, pcs: readonly number[]): number {
  let m = midi;
  const dir = Math.sign(steps);
  let left = Math.abs(steps);
  while (left > 0) {
    m += dir;
    if (pcs.includes(((m % 12) + 12) % 12)) left--;
  }
  return m;
}

/** Nächstgelegener Ton aus den Tonklassen `pcs` (bei Gleichstand der tiefere). */
export function nearestInSet(midi: number, pcs: readonly number[]): number {
  for (let d = 0; d < 12; d++) {
    if (pcs.includes((((midi - d) % 12) + 12) % 12)) return midi - d;
    if (pcs.includes((((midi + d) % 12) + 12) % 12)) return midi + d;
  }
  return midi;
}
