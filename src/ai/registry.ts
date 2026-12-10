import { load, save } from '../ui/storage';

export interface AiDef {
  /** Eindeutige Kennung: Dateiname (ohne .py) für mitgelieferte KIs, `upload:<name>` für eigene. */
  id: string;
  name: string;
  author: string;
  kind: 'python' | 'builtin';
  /** Herkunft: im Repo (`ais/`) oder vom Spieler hochgeladen. */
  origin: 'repo' | 'upload' | 'builtin';
  source?: string;
}

/** Nicht-Python-Bot (TypeScript), u. a. für das Attract-Mode-Menü. */
export const TRAINING_BOT_ID = 'training-bot';
export const DEFAULT_AI_ID = 'claudopus';

const repoFiles = import.meta.glob('../../ais/*.py', { query: '?raw', import: 'default', eager: true }) as Record<
  string,
  string
>;

/**
 * Liest `name = "..."` bzw. `author = "..."` aus dem Quelltext (ohne Python auszuführen).
 * Namen werden wie Spielernamen einheitlich in Großbuchstaben angezeigt.
 */
export function readMeta(source: string, fallbackName: string): { name: string; author: string } {
  const name = (/^\s*(?:name|NAME)\s*=\s*["']([^"'\n]+)["']/m.exec(source)?.[1] ?? fallbackName).toUpperCase();
  const author = /^\s*(?:author|AUTHOR)\s*=\s*["']([^"'\n]*)["']/m.exec(source)?.[1] ?? '';
  return { name, author };
}

const repoAis: AiDef[] = Object.entries(repoFiles)
  .map(([path, source]) => {
    const id = path.split('/').pop()!.replace(/\.py$/, '');
    return { id, ...readMeta(source, id), kind: 'python' as const, origin: 'repo' as const, source };
  })
  .sort((a, b) => (a.id === DEFAULT_AI_ID ? -1 : b.id === DEFAULT_AI_ID ? 1 : a.name.localeCompare(b.name)));

const UPLOAD_KEY = 'snakearena.uploads.v1';

interface StoredUpload {
  id: string;
  filename: string;
  source: string;
}

function uploads(): StoredUpload[] {
  return load<{ items: StoredUpload[] }>(UPLOAD_KEY, { items: [] }).items;
}

/** Alle verfügbaren KIs: mitgelieferte, hochgeladene und der Trainings-Bot. */
export function listAis(): AiDef[] {
  const uploaded = uploads().map<AiDef>((u) => ({
    id: u.id,
    ...readMeta(u.source, u.filename.replace(/\.py$/, '')),
    kind: 'python',
    origin: 'upload',
    source: u.source,
  }));
  return [
    ...repoAis,
    ...uploaded,
    { id: TRAINING_BOT_ID, name: 'TRAININGSBOT', author: 'Snake Arena', kind: 'builtin', origin: 'builtin' },
  ];
}

export function findAi(id: string): AiDef | undefined {
  return listAis().find((a) => a.id === id);
}

/** Speichert eine hochgeladene KI lokal im Browser. Gleichnamige Dateien werden ersetzt. */
export function addUploadedAi(filename: string, source: string): AiDef {
  if (!/on_tick/.test(source)) throw new Error('Die Datei enthält keine Funktion on_tick – ist das eine Snake-Arena-KI?');
  if (source.length > 200_000) throw new Error('Die Datei ist zu groß (max. 200 KB).');
  const slug = filename.replace(/\.py$/i, '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
  const id = `upload:${slug}`;
  const items = uploads().filter((u) => u.id !== id);
  items.push({ id, filename, source });
  save(UPLOAD_KEY, { items });
  return findAi(id)!;
}

export function removeUploadedAi(id: string): void {
  save(UPLOAD_KEY, { items: uploads().filter((u) => u.id !== id) });
}

/** Anzeigenamen für eine Liste von KIs; mehrfach vorkommende werden durchnummeriert. */
export function displayNames(defs: readonly AiDef[]): string[] {
  const base = defs.map((d) => d.name.toUpperCase().slice(0, 12));
  const seen = new Map<string, number>();
  return base.map((b) => {
    const total = base.filter((x) => x === b).length;
    const n = (seen.get(b) ?? 0) + 1;
    seen.set(b, n);
    return total > 1 ? `${b} ${n}` : b;
  });
}

/**
 * KIs, die man als Gegner auswählen kann: nur Python-KIs. Der Trainingsbot bleibt intern
 * (Menü-Hintergrund, Notlösung ohne Python, Tests), taucht aber nicht in der Auswahl auf.
 */
export function selectableAis(): AiDef[] {
  return listAis().filter((a) => a.kind === 'python');
}

/** Ist `id` als Gegner auswählbar? */
export function isSelectableAi(id: string): boolean {
  return selectableAis().some((a) => a.id === id);
}
