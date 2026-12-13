export type SpawnMode = 'pattern' | 'random';
export type ExtrasFrequency = 'off' | 'rare' | 'normal' | 'frequent';

export interface NitroConfig {
  enabled: boolean;
  /** So lange reicht ein voller Speicher (Sekunden Fahrzeit). */
  durationSeconds: number;
  /** So lange dauert das Aufladen von leer auf voll (Sekunden). */
  rechargeSeconds: number;
}

export interface SuddenDeathConfig {
  enabled: boolean;
  /** Spielzeit in Sekunden, ab der die Arena schrumpft. */
  startSeconds: number;
}

/** Alle Spielparameter, die beim Eröffnen eines Spiels eingestellt werden. */
export interface GameConfig {
  width: number;
  height: number;
  /** Dauer eines Ticks in Millisekunden. */
  tickMs: number;
  maxPlayers: number;
  shotsPerSecond: number;
  lateJoin: boolean;
  spawnMode: SpawnMode;
  /** Durchlässige Ränder: wer das Feld verlässt, erscheint auf der gegenüberliegenden Seite. */
  wrap: boolean;
  extras: ExtrasFrequency;
  suddenDeath: SuddenDeathConfig;
  nitro: NitroConfig;
  /** Hartes Tick-Limit (0 = unbegrenzt). Sicherung für KI-Spiele. */
  maxTicks: number;
}

export const LIMITS = {
  width: { min: 20, max: 200 },
  height: { min: 15, max: 150 },
  tickMs: { min: 40, max: 250 },
  maxPlayers: { min: 1, max: 16 },
  shotsPerSecond: { min: 0.5, max: 3 },
  suddenDeathStart: { min: 0, max: 900 },
  nitroDuration: { min: 0.5, max: 5 },
  nitroRecharge: { min: 3, max: 30 },
} as const;

export const DEFAULT_CONFIG: Readonly<GameConfig> = Object.freeze({
  width: 64,
  height: 48,
  tickMs: 85,
  maxPlayers: 4,
  shotsPerSecond: 1.7,
  lateJoin: false,
  spawnMode: 'pattern',
  wrap: false,
  extras: 'normal',
  suddenDeath: Object.freeze({ enabled: true, startSeconds: 240 }),
  nitro: Object.freeze({ enabled: true, durationSeconds: 2.5, rechargeSeconds: 12 }),
  maxTicks: 0,
});

export const FIELD_PRESETS: readonly { label: string; width: number; height: number }[] = [
  { label: 'S', width: 48, height: 36 },
  { label: 'M', width: 64, height: 48 },
  { label: 'L', width: 96, height: 72 },
  { label: 'XL', width: 128, height: 96 },
];

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/** Ergänzt fehlende Werte und begrenzt alles auf gültige Bereiche. */
export function normalizeConfig(partial: Partial<GameConfig> = {}): GameConfig {
  const d = DEFAULT_CONFIG;
  const sd = partial.suddenDeath ?? d.suddenDeath;
  const nitro = partial.nitro ?? d.nitro;
  return {
    width: Math.round(clamp(num(partial.width, d.width), LIMITS.width.min, LIMITS.width.max)),
    height: Math.round(clamp(num(partial.height, d.height), LIMITS.height.min, LIMITS.height.max)),
    tickMs: Math.round(clamp(num(partial.tickMs, d.tickMs), LIMITS.tickMs.min, LIMITS.tickMs.max)),
    maxPlayers: Math.round(
      clamp(num(partial.maxPlayers, d.maxPlayers), LIMITS.maxPlayers.min, LIMITS.maxPlayers.max),
    ),
    shotsPerSecond: clamp(
      num(partial.shotsPerSecond, d.shotsPerSecond),
      LIMITS.shotsPerSecond.min,
      LIMITS.shotsPerSecond.max,
    ),
    lateJoin: partial.lateJoin ?? d.lateJoin,
    spawnMode: partial.spawnMode === 'random' ? 'random' : 'pattern',
    wrap: partial.wrap === true,
    extras: (['off', 'rare', 'normal', 'frequent'] as const).includes(partial.extras as ExtrasFrequency)
      ? (partial.extras as ExtrasFrequency)
      : d.extras,
    suddenDeath: {
      enabled: sd.enabled ?? d.suddenDeath.enabled,
      startSeconds: Math.round(
        clamp(
          num(sd.startSeconds, d.suddenDeath.startSeconds),
          LIMITS.suddenDeathStart.min,
          LIMITS.suddenDeathStart.max,
        ),
      ),
    },
    nitro: {
      enabled: nitro.enabled ?? d.nitro.enabled,
      durationSeconds:
        Math.round(
          clamp(num(nitro.durationSeconds, d.nitro.durationSeconds), LIMITS.nitroDuration.min, LIMITS.nitroDuration.max) * 10,
        ) / 10,
      rechargeSeconds: Math.round(
        clamp(num(nitro.rechargeSeconds, d.nitro.rechargeSeconds), LIMITS.nitroRecharge.min, LIMITS.nitroRecharge.max),
      ),
    },
    maxTicks: Math.max(0, Math.round(num(partial.maxTicks, d.maxTicks))),
  };
}

/** Rechnet Sekunden in Ticks um (mindestens 1). */
export function secondsToTicks(config: Pick<GameConfig, 'tickMs'>, seconds: number): number {
  return Math.max(1, Math.round((seconds * 1000) / config.tickMs));
}

/** Schuss-Cooldown in Ticks aus „Schüsse pro Sekunde“. */
export function shootCooldownTicks(config: Pick<GameConfig, 'tickMs' | 'shotsPerSecond'>): number {
  return secondsToTicks(config, 1 / config.shotsPerSecond);
}

/**
 * Version der Spielregeln. Bei jeder Regeländerung erhöhen: Replays älterer Versionen lassen
 * sich dann nicht mehr korrekt abspielen und werden übersprungen.
 */
export const ENGINE_VERSION = 6;

/** Standardkonfiguration der globalen KI-Turniere. */
export const TOURNAMENT_CONFIG: Readonly<Partial<GameConfig>> = Object.freeze({
  width: 64,
  height: 48,
  tickMs: 85,
  shotsPerSecond: 1.7,
  // Symmetrische Startpositionen: keine KI hat durch Zufall einen besseren Start.
  spawnMode: 'pattern',
  wrap: false,
  extras: 'normal',
  suddenDeath: Object.freeze({ enabled: true, startSeconds: 180 }),
  nitro: Object.freeze({ enabled: true, durationSeconds: 2.5, rechargeSeconds: 12 }),
  // Sicherheitsnetz, falls Sudden Death nicht zum Ende führt
  maxTicks: 6000,
});

/** Feste Spielregeln (nicht pro Spiel einstellbar). Zeiten in Sekunden. */
export const RULES = {
  /** Felder pro Tick, die ein Projektil fliegt. */
  projectileSpeed: 2,
  /** Projektile pro Salve mit Triple Shot. */
  tripleBurst: 3,
  extraLifetimeSec: 15,
  /** So lange vor dem Verschwinden blinkt ein Extra. */
  extraBlinkSec: 4.5,
  tripleSec: 10,
  shieldSec: 6,
  heavySec: 10,
  rapidSec: 10,
  /** Rapid Fire teilt die Nachladezeit durch diesen Faktor. */
  rapidFactor: 3,
  /** Mittlerer Abstand zwischen zwei Extras je Häufigkeit. */
  extraIntervalSec: { off: 0, rare: 20, normal: 10, frequent: 5 } as Record<ExtrasFrequency, number>,
  /** Extras erscheinen nicht näher als so viele Felder an einem Kopf. */
  extraSafeDistance: 3,
  suddenDeathRingSec: 2.5,
  /** Felder pro Tick mit Nitro. */
  nitroSpeed: 2,
  /** Fahrt in eine fremde Spur zählt nur als Kill, wenn die Spur höchstens so viele Ticks alt ist. */
  trailKillTicks: 10,
  suddenDeathWarnSec: 1.5,
} as const;

/** Aus der Konfiguration abgeleitete Zeiten in Ticks. */
export interface Timing {
  shootCooldown: number;
  projectileSpeed: number;
  extraLifetime: number;
  extraBlink: number;
  /** Mittlerer Abstand zwischen Extras in Ticks, 0 = keine Extras. */
  extraInterval: number;
  triple: number;
  shield: number;
  heavy: number;
  rapid: number;
  /** Nachladezeit in Ticks mit Rapid Fire (mindestens 1). */
  rapidCooldown: number;
  /** Tick, ab dem die Arena schrumpft, -1 = aus. */
  suddenDeathStart: number;
  suddenDeathInterval: number;
  suddenDeathWarn: number;
  /** Voller Nitro-Speicher in Ticks Fahrzeit (0 = Nitro ausgeschaltet). */
  nitroMax: number;
  /** Ticks, um den Nitro-Speicher von leer auf voll aufzuladen. */
  nitroRecharge: number;
}

export function computeTiming(config: GameConfig): Timing {
  const t = (s: number) => secondsToTicks(config, s);
  const interval = RULES.extraIntervalSec[config.extras];
  const shootCooldown = shootCooldownTicks(config);
  return {
    shootCooldown,
    projectileSpeed: RULES.projectileSpeed,
    extraLifetime: t(RULES.extraLifetimeSec),
    extraBlink: t(RULES.extraBlinkSec),
    extraInterval: interval > 0 ? t(interval) : 0,
    triple: t(RULES.tripleSec),
    shield: t(RULES.shieldSec),
    heavy: t(RULES.heavySec),
    rapid: t(RULES.rapidSec),
    rapidCooldown: Math.max(1, Math.round(shootCooldown / RULES.rapidFactor)),
    suddenDeathStart: config.suddenDeath.enabled ? t(config.suddenDeath.startSeconds) : -1,
    suddenDeathInterval: t(RULES.suddenDeathRingSec),
    suddenDeathWarn: t(RULES.suddenDeathWarnSec),
    nitroMax: config.nitro.enabled ? t(config.nitro.durationSeconds) : 0,
    nitroRecharge: t(config.nitro.rechargeSeconds),
  };
}
