import { Rng } from '../engine/rng';
import {
  RHYTHMS,
  type ArpName,
  type BassName,
  type DrumName,
  type FillName,
  type LeadWave,
  type PieceDef,
  type SectionDef,
} from './composition';
import {
  SCALES,
  chordPcs,
  nearestInSet,
  noteMidi,
  parseChord,
  parseLead,
  parseRhythm,
  pitchSet,
  stepInSet,
  transposeChord,
  voiceChord,
  type Chord,
} from './theory';

/**
 * Der Arrangeur entscheidet Takt für Takt, was gespielt wird – ohne Audio, rein deterministisch
 * aus einem Seed (testbar). Gegen Wiederholung arbeiten mehrere Ebenen zusammen:
 *
 * 1. **Form:** Abschnitte werden über gewichtete Übergänge verkettet; kürzlich gespielte werden
 *    abgewertet, die gewünschte Energie (Spielspannung) aufgewertet.
 * 2. **Stücke:** Nach einigen Abschnitten wechselt die Musik mit Fill zum nächsten Stück
 *    (andere Tonart, anderes Tempo, anderer Groove).
 * 3. **Tonart:** Beim Wiedereinstieg ins Thema wird gelegentlich transponiert.
 * 4. **Instrumentierung:** Jeder Durchlauf eines Abschnitts wählt Bass-, Arpeggio- und
 *    Schlagzeugmuster, Lead-Klangfarbe, Echo und Flächen neu.
 * 5. **Melodie:** Komponierte Themen werden variiert (Verzierungen, Oktave, ausgedünnt, erfundene
 *    Antwort) oder durch motivisch gebaute, neu erfundene Melodien ersetzt.
 * 6. **Übergänge:** Fills, Breaks und Crash-Becken markieren Abschnittswechsel.
 */

export interface NoteEvent {
  midi: number;
  /** Start in Sechzehnteln innerhalb des Takts */
  start: number;
  /** Länge in Sechzehnteln (darf über den Takt hinausklingen) */
  len: number;
}

export interface BarChord {
  /** Sechzehntel, ab dem der Akkord gilt */
  at: number;
  /** Eng gesetzte Akkordtöne (MIDI) */
  tones: number[];
  /** Grundton im Bassregister */
  bass: number;
  /** Intervalle des Akkords (für Terz/Septime im Bass) */
  intervals: number[];
}

export interface BarPlan {
  piece: string;
  section: string;
  /** Takt innerhalb des Abschnitts */
  bar: number;
  bpm: number;
  level: number;
  energy: number;
  transpose: number;
  chords: BarChord[];
  bass: BassName;
  /** Quadrat-Verdopplung des Basses (mehr Druck) */
  bassGrit: boolean;
  arp: ArpName | null;
  arpOctave: number;
  drums: DrumName | null;
  fill: FillName | null;
  crash: boolean;
  lead: NoteEvent[];
  leadWave: LeadWave;
  echo: boolean;
  pad: boolean;
}

interface SectionRun {
  id: string;
  def: SectionDef;
  bar: number;
  length: number;
  drums: DrumName | null;
  bass: BassName;
  arp: ArpName | null;
  arpOctave: number;
  lead: NoteEvent[][];
  leadWave: LeadWave;
  echo: boolean;
  pad: boolean;
  /** Letzter Abschnitt vor einem Stückwechsel */
  final: boolean;
  chords: Chord[][];
}

const BASS_LO = 33; // A1
const CHORD_LO = 55; // G3
const LEAD_MAX = 93; // A6
const LEAD_MIN = 57; // A3

export class Arranger {
  private readonly rng: Rng;
  private pieceIndex: number;
  private transpose = 0;
  private sectionsLeft = 0;
  private run: SectionRun | null = null;
  private history: string[] = [];
  private lastTheme = new Map<string, number>();
  private intensity = 0.4;
  private sectionIntensity = 0.4;
  private pendingCrash = false;

  constructor(
    private readonly suite: PieceDef[],
    seed: number,
  ) {
    this.rng = new Rng(seed);
    this.pieceIndex = this.rng.int(suite.length);
  }

  /** Spannung des Spiels, 0 (ruhig) … 1 (Finale). Wirkt beim nächsten Abschnitt bzw. sofort bei großen Sprüngen. */
  setIntensity(x: number): void {
    this.intensity = Math.max(0, Math.min(1, x));
  }

  get piece(): PieceDef {
    return this.suite[this.pieceIndex]!;
  }

  nextBar(): BarPlan {
    const run0 = this.run;
    // Plötzlich viel mehr Spannung (z. B. Sudden Death): ruhigen Abschnitt an der nächsten 4er-Grenze beenden
    if (run0 && this.intensity - this.sectionIntensity > 0.3 && run0.def.energy < 2 && run0.bar % 4 === 3 && run0.bar + 1 < run0.length) {
      run0.length = run0.bar + 1;
    }
    if (!this.run || this.run.bar >= this.run.length) this.enterNext();
    const run = this.run!;
    const b = run.bar++;
    const last = run.bar === run.length;
    const piece = this.piece;

    const chords = run.chords[b]!;
    const barChords: BarChord[] = chords.map((c, i) => ({
      at: (i * 16) / chords.length,
      tones: voiceChord(c, CHORD_LO),
      bass: voiceChord(c, BASS_LO)[0]!,
      intervals: c.tones,
    }));

    let fill: FillName | null = null;
    if (run.drums) {
      if (last) {
        fill = run.final ? this.rng.pick<FillName>(['toms', 'roll8', 'gap']) : this.rng.pick<FillName>(['roll', 'roll8', 'toms', 'tomroll', 'stutter', 'gap', 'roll']);
      } else if (run.length >= 8 && b === 3 && this.rng.chance(0.3)) {
        fill = this.rng.pick<FillName>(['stutter', 'roll', 'tomroll']);
      }
    } else if (last && run.def.energy >= 1) fill = 'roll';

    const crash = b === 0 && this.pendingCrash;
    if (b === 0) this.pendingCrash = false;
    if (last) this.pendingCrash = fill !== null && fill !== 'gap' ? true : this.rng.chance(0.5);

    return {
      piece: piece.name,
      section: run.id,
      bar: b,
      bpm: piece.bpm,
      level: piece.level,
      energy: run.def.energy,
      transpose: this.transpose,
      chords: barChords,
      bass: run.bass,
      bassGrit: run.def.energy >= 2,
      arp: run.arp,
      arpOctave: run.arpOctave,
      drums: run.drums,
      fill,
      crash,
      lead: run.lead[b] ?? [],
      leadWave: run.leadWave,
      echo: run.echo,
      pad: run.pad,
    };
  }

  private enterNext(): void {
    const prev = this.run;
    let id: string;
    if (!prev) {
      this.startPiece(this.pieceIndex);
      id = this.piece.start;
    } else if (prev.final) {
      let next = this.pieceIndex;
      if (this.suite.length > 1) while (next === this.pieceIndex) next = this.rng.int(this.suite.length);
      this.startPiece(next);
      // Manchmal ohne Intro direkt einsteigen, damit Stückwechsel nicht immer gleich klingen
      const intro = this.piece.sections[this.piece.start]!;
      id = intro.lead === 'none' && this.rng.chance(0.4) ? this.chooseNext(this.piece.start) : this.piece.start;
    } else {
      id = this.chooseNext(prev.id);
      // Wiedereinstieg ins Thema: ab und zu die Tonart wechseln
      if (id === 'A' && prev.id !== this.piece.start && this.rng.chance(0.35)) {
        const keys = this.piece.keys.filter((k) => k !== this.transpose);
        if (keys.length) this.transpose = this.rng.pick(keys);
      }
    }
    this.sectionsLeft--;
    this.run = this.buildRun(id, this.sectionsLeft <= 0);
    this.history.push(id);
    if (this.history.length > 4) this.history.shift();
    this.sectionIntensity = this.intensity;
  }

  private startPiece(index: number): void {
    this.pieceIndex = index;
    const p = this.piece;
    this.sectionsLeft = this.rng.range(p.length[0], p.length[1]);
    this.transpose = this.rng.chance(0.3) ? this.rng.pick(p.keys) : 0;
    this.history = [];
    this.pendingCrash = true;
  }

  private chooseNext(from: string): string {
    const def = this.piece.sections[from]!;
    const target = this.intensity * 3;
    const options = Object.entries(def.next).map(([id, w]) => {
      const sec = this.piece.sections[id]!;
      let weight = w * Math.exp(-Math.abs(sec.energy - target) * 0.9);
      const seen = this.history.lastIndexOf(id);
      if (seen >= 0) weight *= seen === this.history.length - 1 ? 0.15 : 0.45;
      return { id, weight };
    });
    const total = options.reduce((s, o) => s + o.weight, 0);
    let r = this.rng.next() * total;
    for (const o of options) {
      r -= o.weight;
      if (r <= 0) return o.id;
    }
    return options[options.length - 1]!.id;
  }

  private buildRun(id: string, final: boolean): SectionRun {
    const piece = this.piece;
    const def = piece.sections[id]!;
    const rng = this.rng;
    const chords = def.bars.map((bar) => bar.split(' ').map((s) => transposeChord(parseChord(s), this.transpose)));
    const drums = rng.pick(def.drums);
    let arp = rng.pick(def.arp);
    if (arp === 'off' && def.lead === 'none') arp = def.arp.find((a) => a !== 'off') ?? 'up';

    let lead: NoteEvent[][] = [];
    if (def.lead === 'theme' || def.lead === 'mix') lead = this.themeLead(id, def, chords);
    else if (def.lead === 'gen') lead = this.genMelody(chords, def.energy);

    return {
      id,
      def,
      bar: 0,
      length: def.bars.length,
      drums: drums === 'off' ? null : drums,
      bass: rng.pick(def.bass),
      arp: arp === 'off' ? null : arp,
      arpOctave: def.energy >= 2 && rng.chance(0.3) ? 12 : 0,
      lead,
      leadWave: rng.pick(piece.waves),
      echo: def.lead !== 'none' && (def.energy >= 2 ? rng.chance(0.5) : rng.chance(0.25)),
      pad: !!def.pad || (def.energy <= 1 && rng.chance(0.3)),
      final,
      chords,
    };
  }

  private tonicPc(): number {
    return (noteMidi(`${this.piece.tonic}4`) + this.transpose) % 12;
  }

  private barPcs(chords: Chord[], step = 0): number[] {
    const chord = chords[Math.min(chords.length - 1, Math.floor((step * chords.length) / 16))]!;
    return pitchSet(this.tonicPc(), SCALES[this.piece.scale], chord);
  }

  /** Komponiertes Thema, transponiert und variiert. */
  private themeLead(id: string, def: SectionDef, chords: Chord[][]): NoteEvent[][] {
    const rng = this.rng;
    const themes = def.themes ?? [];
    if (themes.length === 0) return this.genMelody(chords, def.energy);
    let idx = rng.int(themes.length);
    const before = this.lastTheme.get(id);
    if (themes.length > 1 && idx === before && rng.chance(0.75)) idx = (idx + 1) % themes.length;
    this.lastTheme.set(id, idx);

    let bars: NoteEvent[][] = themes[idx]!.map((line) =>
      parseLead(line).map((n) => ({ midi: noteMidi(n.note) + this.transpose, start: n.start * 2, len: n.length * 2 })),
    );
    bars = fitRange(bars);

    // Ganze Oktave höher (nur bei Energie und wenn es passt)
    const max = Math.max(...bars.flat().map((n) => n.midi));
    if (def.energy >= 2 && max + 12 <= LEAD_MAX && rng.chance(0.15)) bars = bars.map((bar) => bar.map((n) => ({ ...n, midi: n.midi + 12 })));

    // Mix: zweite Hälfte als erfundene Antwort, sonst gelegentlich
    const half = Math.floor(bars.length / 2);
    if (bars.length >= 8 && (def.lead === 'mix' ? rng.chance(0.6) : rng.chance(0.2))) {
      const answer = this.genMelody(chords.slice(half), def.energy, bars[half - 1]?.at(-1)?.midi);
      for (let i = 0; i < answer.length; i++) bars[half + i] = answer[i]!;
    }

    // Verzierungen und Ausdünnen pro Takt
    return bars.map((bar, i) => {
      const pcs = this.barPcs(chords[i]!);
      let out = bar;
      if (rng.chance(def.energy >= 2 ? 0.3 : 0.15)) out = ornament(out, pcs, rng);
      if (def.energy <= 1 && rng.chance(0.15)) out = out.filter((n, j) => j === 0 || n.len > 2 || n.start % 4 === 0);
      return out;
    });
  }

  /**
   * Neue Melodie über den Akkorden: Rhythmusmotive in einer Phrasenform (A B A Schluss …),
   * gleiche Rhythmen tragen dieselbe Kontur (Sequenz), schwere Zählzeiten landen auf Akkordtönen.
   */
  genMelody(chords: Chord[][], energy: number, startNear?: number): NoteEvent[][] {
    const rng = this.rng;
    const pool: string[] =
      energy <= 0 ? [...RHYTHMS.low] : energy === 1 ? [...RHYTHMS.low, ...RHYTHMS.mid] : energy === 2 ? [...RHYTHMS.mid, ...RHYTHMS.mid, ...RHYTHMS.high] : [...RHYTHMS.high, ...RHYTHMS.mid];
    const lo = 62 + energy * 2;
    const hi = 81 + energy * 3;
    const rhythm: Record<string, string> = { A: rng.pick(pool), B: rng.pick(pool), C: rng.pick(pool), E: rng.pick([...RHYTHMS.cadence]) };
    const forms4 = [['A', 'B', 'A', 'E'], ['A', 'A', 'B', 'E'], ['A', 'B', 'C', 'E'], ['A', 'B', 'A', 'B']];
    const n = chords.length;
    let form: string[];
    if (n <= 4) form = rng.pick(forms4).slice(0, n);
    else {
      const f = rng.pick(forms4);
      form = [...f.slice(0, 3), rng.pick(['B', 'C']), ...rng.pick(forms4).slice(0, 3), 'E'].slice(0, n);
    }
    const contours = new Map<string, number[]>();
    const steps = [-2, -1, -1, -1, 1, 1, 1, 2, 0, 3, -3];
    let p = startNear ?? Math.round((lo + hi) / 2);

    return form.map((label, i) => {
      const barChords = chords[i]!;
      const onsets = parseRhythm(rhythm[label]!);
      let contour = contours.get(label);
      if (!contour) {
        contour = onsets.map(() => rng.pick(steps));
        contours.set(label, contour);
      }
      const notes: NoteEvent[] = [];
      onsets.forEach((o, j) => {
        const chord = barChords[Math.min(barChords.length - 1, Math.floor((o.start * barChords.length) / 16))]!;
        const pcs = pitchSet(this.tonicPc(), SCALES[this.piece.scale], chord);
        const ct = chordPcs(chord);
        if (j === 0) p = nearestInSet(p + rng.range(-2, 2), ct);
        else p = stepInSet(p, contour![j] ?? 1, pcs);
        if (o.start % 8 === 0 && !ct.includes(p % 12)) p = nearestInSet(p, ct);
        if (label === 'E' && j === onsets.length - 1) p = nearestInSet(p, [chord.root, (chord.root + chord.tones[2]!) % 12]);
        while (p > hi) p -= 12;
        while (p < lo) p += 12;
        notes.push({ midi: p, start: o.start, len: o.len });
      });
      return notes;
    });
  }
}

/** Thema in den spielbaren Bereich schieben. */
function fitRange(bars: NoteEvent[][]): NoteEvent[][] {
  const all = bars.flat().map((n) => n.midi);
  if (all.length === 0) return bars;
  let shift = 0;
  if (Math.max(...all) > LEAD_MAX) shift = -12;
  else if (Math.min(...all) < LEAD_MIN) shift = 12;
  return shift ? bars.map((bar) => bar.map((n) => ({ ...n, midi: n.midi + shift }))) : bars;
}

/** Eine lange Note verzieren: Vorschlag von oben, Wiederanschlag oder Durchgang zur nächsten Note. */
function ornament(bar: NoteEvent[], pcs: number[], rng: Rng): NoteEvent[] {
  const candidates = bar.map((n, i) => ({ n, i })).filter(({ n }) => n.len >= 4);
  if (candidates.length === 0) return bar;
  const { n, i } = rng.pick(candidates);
  const out = bar.slice();
  const kind = rng.int(3);
  if (kind === 0) {
    out.splice(i, 1, { midi: stepInSet(n.midi, 1, pcs), start: n.start, len: 1 }, { midi: n.midi, start: n.start + 1, len: n.len - 1 });
  } else if (kind === 1) {
    const h = Math.floor(n.len / 2);
    out.splice(i, 1, { midi: n.midi, start: n.start, len: h }, { midi: n.midi + (n.midi + 12 <= LEAD_MAX && rng.chance(0.5) ? 12 : 0), start: n.start + h, len: n.len - h });
  } else {
    const target = bar[i + 1]?.midi ?? n.midi;
    const dir = target >= n.midi ? 1 : -1;
    const h = n.len - 2;
    out.splice(i, 1, { midi: n.midi, start: n.start, len: h }, { midi: stepInSet(n.midi, dir, pcs), start: n.start + h, len: 2 });
  }
  return out;
}

