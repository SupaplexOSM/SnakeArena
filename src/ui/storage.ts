/** localStorage mit Fehlertoleranz (privater Modus, blockierter Speicher …). */
export function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return { ...fallback, ...(JSON.parse(raw) as Partial<T>) };
  } catch {
    return fallback;
  }
}

export function save(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Speicher nicht verfügbar – Einstellungen gelten dann nur für diese Sitzung.
  }
}

/** Client-Einstellungen, die jeder Spieler für sich festlegt. */
export interface ClientPrefs {
  showNames: boolean;
  glow: boolean;
  crt: boolean;
  sound: boolean;
  /** Lautstärke der Soundeffekte 0–1 */
  volume: number;
  music: boolean;
  /** Lautstärke der Musik 0–1 */
  musicVolume: number;
}

const PREFS_KEY = 'snakearena.prefs.v1';
let prefs: ClientPrefs = load<ClientPrefs>(PREFS_KEY, { showNames: true, glow: true, crt: true, sound: true, volume: 0.6, music: true, musicVolume: 0.5 });

export function getPrefs(): Readonly<ClientPrefs> {
  return prefs;
}

export function setPrefs(update: Partial<ClientPrefs>): ClientPrefs {
  prefs = { ...prefs, ...update };
  save(PREFS_KEY, prefs);
  applyPrefs();
  return prefs;
}

/** Wendet Einstellungen an, die global per CSS wirken. */
export function applyPrefs(): void {
  document.getElementById('app')?.classList.toggle('crt', prefs.crt);
}
