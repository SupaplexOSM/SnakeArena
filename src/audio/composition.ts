import type { ScaleName } from './theory';

/**
 * Kompositionen und Spielmuster für die Chiptune-Musik.
 *
 * Statt eines festen Loops besteht jedes Stück aus **Abschnitten** (Intro, Thema, Refrain, Break …),
 * die über gewichtete Übergänge zufällig, aber musikalisch sinnvoll aneinandergereiht werden.
 * Jeder Abschnitt nennt nur Akkorde und Kandidaten für Bass-, Arpeggio- und Schlagzeugmuster;
 * welche davon spielen, entscheidet der Arrangeur (`arranger.ts`) bei jedem Durchlauf neu. Dazu
 * kommen Tonartwechsel, Melodie-Varianten, generierte Melodien und Wechsel zwischen den Stücken.
 *
 * Alle Stücke und Muster sind eigene Kompositionen.
 */

// --- Muster -------------------------------------------------------------------

/**
 * Bassmuster, 16 Sechzehntel: R = Grundton, O = Oktave, 5 = Quinte, L = Quarte darunter,
 * 3 = Terz des Akkords, 7 = Septime, „-“ = halten, „.“ = Pause.
 */
export const BASS = {
  half: 'R - - - - - - - 5 - - - - - - -',
  pulse: 'R - - - 5 - - - R - - - 5 - - -',
  drive: 'R . R . O . R . R . O . R . 5 .',
  octave: 'R . O . R . O . R . O . R . O .',
  root8: 'R . R . R . R . R . R . R . R .',
  gallop: 'R . R R R . R R R . R R R . 5 5',
  syncop: 'R - - R - - R - . . R - 5 - O -',
  walk: 'R - - - 3 - - - 5 - - - O - 5 -',
  bounce: 'R . . R . . O . R . . R . . 5 .',
  lowfifth: 'R - - L - - R - R - - L - - 5 -',
} as const;
export type BassName = keyof typeof BASS;

/** Arpeggios: Indizes in [Akkordtöne …, Akkordtöne + Oktave …]; `rate` = Sechzehntel pro Ton. */
export const ARP = {
  up: { seq: [0, 1, 2, 3], rate: 1 },
  down: { seq: [3, 2, 1, 0], rate: 1 },
  updown: { seq: [0, 1, 2, 3, 2, 1], rate: 1 },
  broken: { seq: [0, 2, 1, 3], rate: 1 },
  pedal: { seq: [0, 3, 1, 3, 2, 3], rate: 1 },
  wide: { seq: [0, 2, 4, 5, 4, 2], rate: 1 },
  eighths: { seq: [0, 1, 2, 1], rate: 2 },
  climb: { seq: [0, 1, 2, 3, 4, 5, 4, 3], rate: 1 },
} as const;
export type ArpName = keyof typeof ARP;

export interface DrumPattern {
  /** Bassdrum: x = laut, o = leise */
  k: string;
  /** Snare: x = normal, g = Geisternote */
  s: string;
  /** Hi-Hat: x = geschlossen, o = offen */
  h: string;
  /** Lautstärkefaktor */
  vol: number;
}

export const DRUMS: Record<string, DrumPattern> = {
  soft: { k: 'x...............', s: '................', h: '..x...x...x...x.', vol: 0.6 },
  pulse: { k: 'x.......x.......', s: '................', h: '..x...x...x...x.', vol: 0.8 },
  half: { k: 'x.........x.....', s: '........x.......', h: 'x...x...x...x...', vol: 0.9 },
  beat: { k: 'x.......x.x.....', s: '....x.......x...', h: 'x.x.x.x.x.x.x.x.', vol: 1 },
  four: { k: 'x...x...x...x...', s: '....x.......x...', h: '..x...x...x...x.', vol: 1 },
  disco: { k: 'x...x...x...x...', s: '....x.......x...', h: 'x.o.x.o.x.o.x.o.', vol: 1 },
  break: { k: 'x.....x...x.....', s: '....x..g.g..x...', h: 'x.xxx.x.x.xxx.x.', vol: 1 },
  shuffle: { k: 'x..x..x...x..x..', s: '....x.......x..g', h: 'x.xx.xx.x.xx.xx.', vol: 1 },
  tribal: { k: 'x..x..x.x..x..x.', s: '....x.......x...', h: 'o.......o.......', vol: 1 },
  steps: { k: 'x...x...x...x...', s: '................', h: 'xxxxxxxxxxxxxxxx', vol: 0.9 },
};
export type DrumName = keyof typeof DRUMS;

/** Fills für den letzten Takt eines Abschnitts; gelten ab Sechzehntel `from`. t = Tom. */
export const FILLS: Record<string, { from: number; k?: string; s?: string; t?: string; silent?: boolean }> = {
  roll: { from: 12, s: '............xxxx' },
  roll8: { from: 8, k: '........x.......', s: '........x.x.xxxx' },
  toms: { from: 8, k: '........x.......', t: '........x.x.x.x.' },
  tomroll: { from: 12, t: '............xxxx', k: '............x...' },
  stutter: { from: 12, k: '............xxxx', s: '...............x' },
  gap: { from: 12, silent: true },
};
export type FillName = keyof typeof FILLS;

/** Rhythmen für generierte Melodien, nach Energie. */
export const RHYTHMS = {
  low: ['x-------x-------', 'x---x-------x---', 'x-----x-x-------', 'x-------x---x---', '....x---x-------', 'x-----x---x-----'],
  mid: ['x-x-x---x---x-x-', 'x---x-x-x-------', 'x--x--x-x---x---', 'x-x---x-x-x-x---', '..x-x-x-x---x---', 'x---x---x-x-x-x-', 'x--x--x---x-x---'],
  high: ['x-xxx-x-x-xxx-x-', 'xx-x-x-xx-x-x---', 'x-x-x-x-xxxxx---', 'x-xx-xx-x-x-x-x-', 'xxx-x-x-xxx-x-x-', 'x-x-xx-xx-x-x-x-'],
  cadence: ['x---x-------....', 'x-------x-------', 'x-x-x-------....', 'x---x---x-------', 'x-----------....'],
} as const;

// --- Stücke -------------------------------------------------------------------

export type LeadMode = 'theme' | 'gen' | 'mix' | 'none';
export type LeadWave = 'square' | 'pulse25' | 'pulse12' | 'triangle';

export interface SectionDef {
  /** Akkorde pro Takt, zwei Akkorde pro Takt mit Leerzeichen („Em C“) */
  bars: string[];
  /** 0 = ruhig … 3 = Höhepunkt */
  energy: number;
  drums: (DrumName | 'off')[];
  bass: BassName[];
  arp: (ArpName | 'off')[];
  /** theme = eine der komponierten Melodien, gen = neu erfundene, mix = Thema mit erfundener Antwort */
  lead: LeadMode;
  /** Komponierte Melodien (je eine Zeile pro Takt, 8 Achtel) */
  themes?: string[][];
  pad?: boolean;
  /** Mögliche Folgeabschnitte mit Gewicht */
  next: Record<string, number>;
}

export interface PieceDef {
  name: string;
  bpm: number;
  /** Grundton der Tonart, z. B. „E“ */
  tonic: string;
  scale: ScaleName;
  /** Erlaubte Transpositionen (Halbtöne) für Tonartwechsel */
  keys: number[];
  start: string;
  /** Wie viele Abschnitte das Stück spielt, bevor zum nächsten gewechselt wird */
  length: [number, number];
  level: number;
  waves: LeadWave[];
  sections: Record<string, SectionDef>;
}

/** „Grid Runner“ – e-Moll, 138 BPM, treibend. */
const GRID_RUNNER: PieceDef = {
  name: 'Grid Runner',
  bpm: 138,
  tonic: 'E',
  scale: 'minor',
  keys: [0, 0, 2, -2, 3],
  start: 'intro',
  length: [6, 9],
  level: 0.7,
  waves: ['square', 'square', 'pulse25'],
  sections: {
    intro: {
      bars: ['Em', 'Em', 'C', 'B'],
      energy: 1,
      drums: ['pulse', 'steps'],
      bass: ['pulse', 'root8'],
      arp: ['up', 'broken'],
      lead: 'none',
      next: { A: 3, A2: 1 },
    },
    A: {
      bars: ['Em', 'C', 'D', 'B', 'Em', 'C', 'Am', 'B'],
      energy: 2,
      drums: ['beat', 'four', 'break'],
      bass: ['drive', 'octave', 'bounce'],
      arp: ['off', 'off', 'updown', 'eighths'],
      lead: 'theme',
      themes: [
        ['E5 . E5 G5 B5 - A5 G5', 'E5 - - . C5 D5 E5 G5', 'F#5 - D5 . A4 - D5 F#5', 'D#5 - - - B4 - D#5 -', 'E5 . E5 G5 B5 - E6 -', 'D6 - C6 B5 G5 - E5 -', 'A5 - G5 - E5 - C5 E5', 'D#5 - F#5 - B5 - - -'],
        ['B4 - E5 - G5 F#5 E5 -', 'G5 - - E5 C5 - - .', 'A5 - F#5 - D5 - A4 -', 'B4 - D#5 F#5 B5 - - .', 'B4 - E5 - G5 F#5 E5 -', 'C6 - B5 - G5 - E5 C5', 'E5 - A5 - C6 - B5 A5', 'F#5 - D#5 - B4 - - -'],
      ],
      next: { B: 3, A2: 2, C: 1, break: 1 },
    },
    A2: {
      bars: ['Em', 'C', 'D', 'B', 'Em', 'C', 'Am', 'B'],
      energy: 2,
      drums: ['beat', 'break', 'shuffle'],
      bass: ['drive', 'gallop', 'syncop'],
      arp: ['updown', 'climb', 'pedal'],
      lead: 'gen',
      next: { B: 2, C: 2, break: 1 },
    },
    B: {
      bars: ['Am', 'Em', 'C', 'D', 'Am', 'Em', 'B', 'B7'],
      energy: 2,
      drums: ['beat', 'shuffle', 'break'],
      bass: ['syncop', 'drive', 'walk'],
      arp: ['broken', 'off', 'eighths'],
      lead: 'mix',
      themes: [
        ['C5 - - B4 A4 - E5 -', 'G5 - - F#5 E5 - B4 -', 'C5 - E5 - G5 - E5 -', 'F#5 - - E5 D5 - A4 -', 'C5 - - B4 A4 - C6 -', 'B5 - - A5 G5 - E5 -', 'F#5 - D#5 - B4 - D#5 F#5', 'B5 - - - A5 - F#5 -'],
      ],
      next: { C: 3, build: 2, A: 1 },
    },
    C: {
      bars: ['C', 'D', 'Bm', 'Em', 'C', 'D', 'B', 'B'],
      energy: 3,
      drums: ['disco', 'four', 'beat'],
      bass: ['octave', 'gallop', 'drive'],
      arp: ['updown', 'wide', 'climb'],
      lead: 'theme',
      themes: [
        ['G5 - E5 G5 C6 - B5 -', 'A5 - F#5 A5 D6 - C6 -', 'B5 - F#5 - D6 - B5 -', 'G5 - - - E5 - - -', 'G5 - E5 G5 C6 - E6 -', 'D6 - A5 - F#5 - D6 -', 'D#6 - B5 - F#5 - D#5 -', 'B5 - - - - - . .'],
        ['E6 - D6 C6 - G5 - .', 'D6 - C6 A5 - F#5 - .', 'D6 - - F#5 B5 - A5 -', 'G5 - F#5 - E5 - B4 -', 'E6 - D6 C6 - G5 E6 -', 'F#6 - E6 D6 - A5 - .', 'F#6 - D#6 - B5 - A5 -', 'F#5 - - - B5 - - -'],
      ],
      next: { A: 2, break: 2, C2: 1, B: 1 },
    },
    C2: {
      bars: ['C', 'D', 'Bm', 'Em', 'C', 'D', 'B', 'B'],
      energy: 3,
      drums: ['disco', 'four', 'tribal'],
      bass: ['gallop', 'octave'],
      arp: ['wide', 'climb', 'updown'],
      lead: 'gen',
      next: { break: 2, A: 1, A2: 1 },
    },
    break: {
      bars: ['Em', 'C', 'Am', 'B'],
      energy: 0,
      drums: ['half', 'off', 'soft'],
      bass: ['half', 'lowfifth'],
      arp: ['broken', 'pedal', 'eighths'],
      lead: 'gen',
      pad: true,
      next: { build: 3, A: 1, A2: 1 },
    },
    build: {
      bars: ['Am', 'Am', 'B', 'B7'],
      energy: 1,
      drums: ['steps', 'pulse', 'four'],
      bass: ['root8', 'octave'],
      arp: ['climb', 'up'],
      lead: 'none',
      next: { C: 3, C2: 1, A: 1 },
    },
  },
};

/** „Neon Pursuit“ – a-Dorisch, 128 BPM, groovig und synkopiert. */
const NEON_PURSUIT: PieceDef = {
  name: 'Neon Pursuit',
  bpm: 128,
  tonic: 'A',
  scale: 'dorian',
  keys: [0, 0, 2, -3, 5],
  start: 'intro',
  length: [5, 8],
  level: 0.72,
  waves: ['pulse25', 'pulse12', 'square'],
  sections: {
    intro: {
      bars: ['Am7', 'Am7', 'D', 'D'],
      energy: 1,
      drums: ['pulse', 'soft'],
      bass: ['syncop', 'lowfifth'],
      arp: ['pedal', 'eighths'],
      lead: 'none',
      pad: true,
      next: { A: 3, A2: 1 },
    },
    A: {
      bars: ['Am7', 'D', 'Am7', 'D', 'F', 'G', 'Am', 'Am'],
      energy: 2,
      drums: ['break', 'shuffle', 'beat'],
      bass: ['syncop', 'walk', 'bounce'],
      arp: ['off', 'eighths', 'broken'],
      lead: 'theme',
      themes: [
        ['A4 - C5 E5 - D5 C5 -', 'F#5 - - E5 D5 - A4 -', 'A4 - C5 E5 - G5 E5 -', 'F#5 - A5 - F#5 E5 D5 -', 'C5 - F5 - A5 - G5 F5', 'D5 - G5 - B5 - A5 G5', 'E5 - - - C5 - A4 -', 'B4 - C5 - E5 - . .'],
        ['E5 . E5 . G5 - E5 C5', 'D5 - F#5 - A5 - . .', 'E5 . E5 . G5 - A5 C6', 'B5 - A5 - F#5 - D5 -', 'A5 - - G5 F5 - C5 -', 'B5 - - A5 G5 - D5 -', 'C6 - B5 - A5 - E5 -', 'A5 - - - - - . .'],
      ],
      next: { B: 3, A2: 2, break: 1 },
    },
    A2: {
      bars: ['Am7', 'D', 'Am7', 'D', 'F', 'G', 'Am', 'Am'],
      energy: 2,
      drums: ['shuffle', 'break', 'tribal'],
      bass: ['syncop', 'bounce', 'drive'],
      arp: ['broken', 'pedal', 'updown'],
      lead: 'gen',
      next: { B: 2, C: 2, break: 1 },
    },
    B: {
      bars: ['Dm7', 'G', 'C', 'Am', 'Dm7', 'G', 'E', 'E7'],
      energy: 2,
      drums: ['beat', 'break'],
      bass: ['walk', 'syncop', 'pulse'],
      arp: ['broken', 'off', 'eighths'],
      lead: 'mix',
      themes: [
        ['F5 - A5 - C6 - A5 -', 'B5 - - G5 D5 - G5 -', 'E5 - G5 - C6 - B5 -', 'A5 - - - E5 - C5 -', 'F5 - A5 - C6 - D6 -', 'B5 - D6 - G5 - B5 -', 'G#5 - B5 - E6 - D6 -', 'B5 - G#5 - E5 - - -'],
      ],
      next: { C: 3, build: 1, A: 1 },
    },
    C: {
      bars: ['F', 'G', 'Em', 'Am', 'F', 'G', 'Esus4', 'E'],
      energy: 3,
      drums: ['disco', 'four', 'break'],
      bass: ['octave', 'bounce', 'gallop'],
      arp: ['updown', 'wide', 'climb'],
      lead: 'theme',
      themes: [
        ['A5 - C6 - F6 - E6 -', 'D6 - B5 - G5 - D6 -', 'E6 - - B5 G5 - E5 -', 'A5 - C6 - E6 - - -', 'F6 - E6 - C6 - A5 -', 'G5 - B5 - D6 - B5 -', 'A5 - - - B5 - - -', 'G#5 - - - E5 - - -'],
      ],
      next: { A: 2, A2: 1, break: 2, C2: 1 },
    },
    C2: {
      bars: ['F', 'G', 'Em', 'Am', 'F', 'G', 'Esus4', 'E'],
      energy: 3,
      drums: ['disco', 'tribal', 'four'],
      bass: ['octave', 'gallop'],
      arp: ['wide', 'climb'],
      lead: 'gen',
      next: { break: 2, A: 1, B: 1 },
    },
    break: {
      bars: ['Am7', 'G', 'F', 'E'],
      energy: 0,
      drums: ['off', 'half', 'soft'],
      bass: ['half', 'lowfifth'],
      arp: ['eighths', 'pedal', 'broken'],
      lead: 'gen',
      pad: true,
      next: { build: 2, A: 1, A2: 1 },
    },
    build: {
      bars: ['Dm', 'Dm', 'E', 'E7'],
      energy: 1,
      drums: ['steps', 'pulse'],
      bass: ['root8', 'octave'],
      arp: ['climb', 'up'],
      lead: 'none',
      next: { C: 3, C2: 1 },
    },
  },
};

/** „Overclock“ – d-Moll (harmonisch), 146 BPM, schnell und dicht. */
const OVERCLOCK: PieceDef = {
  name: 'Overclock',
  bpm: 146,
  tonic: 'D',
  scale: 'harmonic',
  keys: [0, 0, 2, -2, 1],
  start: 'intro',
  length: [5, 8],
  level: 0.66,
  waves: ['square', 'pulse12', 'pulse25'],
  sections: {
    intro: {
      bars: ['Dm', 'Dm', 'Bb', 'A'],
      energy: 1,
      drums: ['steps', 'pulse'],
      bass: ['root8', 'gallop'],
      arp: ['up', 'climb'],
      lead: 'none',
      next: { A: 3, A2: 1 },
    },
    A: {
      bars: ['Dm', 'Bb', 'C', 'A', 'Dm', 'Bb', 'Gm', 'A'],
      energy: 2,
      drums: ['four', 'beat', 'tribal'],
      bass: ['gallop', 'drive', 'octave'],
      arp: ['off', 'updown', 'off'],
      lead: 'theme',
      themes: [
        ['D5 . D5 F5 A5 . F5 D5', 'D5 - F5 - Bb5 - A5 F5', 'E5 - G5 - C6 - Bb5 G5', 'C#6 - - - A5 - E5 -', 'D5 . D5 F5 A5 . D6 -', 'Bb5 - A5 - F5 - D5 -', 'G5 - Bb5 - D6 - Bb5 G5', 'A5 - C#6 - E6 - - -'],
        ['A5 - - F5 D5 - F5 A5', 'Bb5 - - F5 D5 - F5 Bb5', 'C6 - - G5 E5 - G5 C6', 'C#6 - E6 - A5 - - .', 'D6 - C6 A5 F5 - A5 D6', 'D6 - Bb5 F5 D5 - F5 Bb5', 'D6 - Bb5 G5 D5 - G5 Bb5', 'C#6 - - E5 A5 - - -'],
      ],
      next: { B: 3, A2: 1, C: 1, break: 1 },
    },
    A2: {
      bars: ['Dm', 'Bb', 'C', 'A', 'Dm', 'Bb', 'Gm', 'A'],
      energy: 2,
      drums: ['four', 'break'],
      bass: ['gallop', 'octave', 'drive'],
      arp: ['climb', 'updown', 'wide'],
      lead: 'gen',
      next: { B: 2, C: 2, break: 1 },
    },
    B: {
      bars: ['Gm', 'Dm', 'Eb', 'A', 'Gm', 'Dm', 'A', 'A7'],
      energy: 2,
      drums: ['beat', 'break', 'four'],
      bass: ['drive', 'syncop', 'pulse'],
      arp: ['broken', 'eighths', 'off'],
      lead: 'mix',
      themes: [
        ['G5 - - Bb5 D6 - C6 Bb5', 'A5 - - F5 D5 - - .', 'Eb5 - G5 - Bb5 - G5 -', 'E5 - - C#5 A4 - - .', 'G5 - Bb5 - D6 - F6 -', 'F6 - E6 D6 A5 - F5 -', 'E6 - C#6 - A5 - G5 -', 'E5 - C#5 - A4 - - -'],
      ],
      next: { C: 3, build: 2, A: 1 },
    },
    C: {
      bars: ['F', 'C', 'Dm', 'Bb', 'Gm', 'A', 'Dm', 'A'],
      energy: 3,
      drums: ['disco', 'four', 'tribal'],
      bass: ['octave', 'gallop'],
      arp: ['wide', 'updown', 'climb'],
      lead: 'theme',
      themes: [
        ['C6 - A5 - F5 - A5 C6', 'E6 - - C6 G5 - - .', 'F6 - E6 D6 A5 - D6 -', 'D6 - - - Bb5 - F5 -', 'G5 - Bb5 D6 G6 - F6 -', 'E6 - - C#6 A5 - E6 -', 'F6 - D6 - A5 - F5 -', 'E5 - A5 - C#6 - E6 -'],
      ],
      next: { A: 2, break: 2, C2: 1 },
    },
    C2: {
      bars: ['F', 'C', 'Dm', 'Bb', 'Gm', 'A', 'Dm', 'A'],
      energy: 3,
      drums: ['disco', 'four'],
      bass: ['gallop', 'octave'],
      arp: ['climb', 'wide'],
      lead: 'gen',
      next: { break: 2, A: 1, B: 1 },
    },
    break: {
      bars: ['Dm', 'Gm', 'Bb', 'A'],
      energy: 0,
      drums: ['half', 'off'],
      bass: ['half', 'lowfifth'],
      arp: ['broken', 'eighths', 'pedal'],
      lead: 'gen',
      pad: true,
      next: { build: 3, A2: 1 },
    },
    build: {
      bars: ['Gm', 'Gm', 'A', 'A7'],
      energy: 1,
      drums: ['steps', 'four'],
      bass: ['root8', 'gallop'],
      arp: ['climb', 'up'],
      lead: 'none',
      next: { C: 3, C2: 1, A: 1 },
    },
  },
};

/** „Neon Lobby“ – a-Moll, 96 BPM, ruhig (Menü). */
const NEON_LOBBY: PieceDef = {
  name: 'Neon Lobby',
  bpm: 96,
  tonic: 'A',
  scale: 'minor',
  keys: [0, 0, 0, 2, -2],
  start: 'A',
  length: [6, 9],
  level: 0.8,
  waves: ['square', 'triangle', 'pulse25'],
  sections: {
    A: {
      bars: ['Am', 'F', 'C', 'G', 'Am', 'F', 'G', 'E'],
      energy: 1,
      drums: ['soft'],
      bass: ['half'],
      arp: ['updown', 'up'],
      lead: 'theme',
      themes: [['E5 - - D5 C5 - B4 -', 'A4 - C5 - F5 - E5 -', 'G4 - C5 - E5 - D5 C5', 'D5 - - - B4 - - -', 'E5 - A5 - G5 - E5 -', 'F5 - E5 - C5 - A4 -', 'B4 - D5 - G5 - F5 -', 'E5 - - - G#4 - - -']],
      next: { A2: 2, B: 2, drift: 1 },
    },
    A2: {
      bars: ['Am', 'F', 'C', 'G', 'Am', 'F', 'G', 'E'],
      energy: 1,
      drums: ['soft', 'off'],
      bass: ['pulse', 'half'],
      arp: ['up', 'broken', 'pedal'],
      lead: 'gen',
      next: { B: 2, A: 1, drift: 1 },
    },
    B: {
      bars: ['Dm7', 'G', 'Cmaj7', 'Fmaj7', 'Dm7', 'E', 'Am', 'Am'],
      energy: 1,
      drums: ['soft', 'pulse'],
      bass: ['half', 'walk'],
      arp: ['eighths', 'updown'],
      lead: 'mix',
      themes: [['F5 - - E5 D5 - A4 -', 'B4 - D5 - G5 - F5 -', 'E5 - - - B4 - C5 -', 'A4 - - - C5 - E5 -', 'F5 - - E5 D5 - C5 -', 'B4 - - G#4 E5 - D5 -', 'C5 - - - A4 - - -', '. . E5 - C5 - A4 -']],
      next: { A: 2, drift: 1, A2: 1 },
    },
    drift: {
      bars: ['Fmaj7', 'Em', 'Dm7', 'Esus4 E'],
      energy: 0,
      drums: ['off'],
      bass: ['half'],
      arp: ['broken', 'eighths', 'pedal'],
      lead: 'none',
      pad: true,
      next: { A: 2, B: 1, A2: 1 },
    },
  },
};

export type SuiteName = 'menu' | 'game';
export const SUITES: Record<SuiteName, PieceDef[]> = {
  menu: [NEON_LOBBY],
  game: [GRID_RUNNER, NEON_PURSUIT, OVERCLOCK],
};
