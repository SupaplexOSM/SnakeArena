/**
 * Spielerprofile (localStorage). Ein Profil ist ein fester Spielername samt Lieblingsfarbe;
 * Spiele mit Profil erscheinen in der lokalen Statistik unter `player:<NAME>`.
 * Der Name ist zugleich die Kennung: Wird ein gelöschtes Profil mit gleichem Namen neu angelegt,
 * gehört die bisherige Statistik wieder dazu.
 */
export interface Profile {
  name: string;
  color: string;
  created: string;
}

interface ProfileStore {
  profiles: Profile[];
  /** Name des aktiven Profils, `null` = Gast. */
  active: string | null;
}

const KEY = 'snakearena.profiles.v1';
const PREFIX = 'player:';

/** Statistik-Kennung eines Profils. */
export const profileStatsId = (name: string) => `${PREFIX}${name}`;
/** Gehört die Statistik-Kennung einem Menschen (Profil oder Gast)? */
export const isHumanId = (id: string) => id === 'human' || id.startsWith(PREFIX);
/** Profilname aus der Statistik-Kennung, sonst `null`. */
export const profileNameOf = (id: string) => (id.startsWith(PREFIX) ? id.slice(PREFIX.length) : null);

export function normalizeProfileName(name: string): string {
  return name.toUpperCase().replace(/\s+/g, ' ').trim().slice(0, 12);
}

function read(): ProfileStore | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ProfileStore;
    if (Array.isArray(parsed.profiles)) return { profiles: parsed.profiles, active: parsed.active ?? null };
  } catch {
    // Speicher nicht verfügbar oder beschädigt
  }
  return null;
}

let memory: ProfileStore | null = null;

function store(): ProfileStore {
  return read() ?? memory ?? { profiles: [], active: null };
}

function write(s: ProfileStore): void {
  memory = s;
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // gilt dann nur für diese Sitzung
  }
}

/** Legt beim ersten Aufruf ein Profil aus dem bisher genutzten Spielernamen an. */
export function migrateProfiles(name: string, color: string): void {
  if (read() || memory) return;
  const n = normalizeProfileName(name);
  if (!n || n === 'PLAYER 1') {
    write({ profiles: [], active: null });
    return;
  }
  write({ profiles: [{ name: n, color, created: new Date().toISOString() }], active: n });
}

export function listProfiles(): Profile[] {
  return [...store().profiles].sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

export function getActiveProfile(): Profile | null {
  const s = store();
  return s.profiles.find((p) => p.name === s.active) ?? null;
}

export function setActiveProfile(name: string | null): void {
  const s = store();
  s.active = name && s.profiles.some((p) => p.name === name) ? name : null;
  write(s);
}

/** Neues Profil anlegen und aktivieren. Wirft bei leerem oder schon vergebenem Namen. */
export function createProfile(rawName: string, color: string): Profile {
  const name = normalizeProfileName(rawName);
  if (!name) throw new Error('Bitte einen Namen eingeben.');
  if (name === 'GAST') throw new Error('„GAST“ ist reserviert.');
  const s = store();
  if (s.profiles.some((p) => p.name === name)) throw new Error(`Profil „${name}“ gibt es schon.`);
  const profile = { name, color, created: new Date().toISOString() };
  s.profiles.push(profile);
  s.active = name;
  write(s);
  return profile;
}

/** Löscht nur das Profil; die Statistik bleibt erhalten. */
export function deleteProfile(name: string): void {
  const s = store();
  s.profiles = s.profiles.filter((p) => p.name !== name);
  if (s.active === name) s.active = null;
  write(s);
}

export function setProfileColor(name: string, color: string): void {
  const s = store();
  const p = s.profiles.find((x) => x.name === name);
  if (!p) return;
  p.color = color;
  write(s);
}
