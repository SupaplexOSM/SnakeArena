import type { GameConfig, PlayerInit, Snapshot, Spawn } from '../engine';
import type { KeyEvent } from '../game/input';

/**
 * Nachrichten im Mehrspieler-Modus.
 *
 * Der Host berechnet das Spiel und schickt pro Tick nur die Aktionen aller Schlangen (`tick`).
 * Clients rechnen mit derselben Engine exakt mit; eine Prüfsumme deckt Abweichungen auf, dann
 * schickt der Host einen vollständigen Zustand (`snap`).
 */

/** Kanalnamen (kurz halten). */
export const CH = {
  announce: 'announce',
  gone: 'gone',
  hello: 'hello',
  prefs: 'prefs',
  lobby: 'lobby',
  start: 'start',
  tick: 'tick',
  key: 'key',
  snap: 'snap',
  resync: 'resync',
  reject: 'reject',
  bye: 'bye',
} as const;

export interface PlayerPrefs {
  name: string;
  color: string;
}

export interface LobbySlot {
  slotId: string;
  kind: 'human' | 'ai';
  /** Peer-ID des Menschen. */
  peerId?: string;
  host?: boolean;
  name: string;
  color: string;
  aiId?: string;
}

export type LobbyStatus = 'lobby' | 'running';

export interface LobbyState {
  gameId: string;
  title: string;
  config: GameConfig;
  status: LobbyStatus;
  slots: LobbySlot[];
}

/** Eintrag im Spielverzeichnis (offene Spiele). */
export interface DirectoryEntry {
  id: string;
  /** Peer-ID des Hosts im Spielraum (kann sich von der im Verzeichnisraum unterscheiden). */
  hostPeer: string;
  title: string;
  host: string;
  players: number;
  max: number;
  status: LobbyStatus;
  lateJoin: boolean;
  width: number;
  height: number;
}

export interface StartMsg {
  snap: Snapshot;
  /** Peer-ID -> Schlangen-ID */
  map: Record<string, number>;
}

export interface SnapMsg {
  snap: Snapshot;
  /** Eigene Schlangen-ID des Empfängers (bei Laufzeitbeitritt) */
  me?: number | null;
}

export interface TickMsg {
  /** Tick nach diesem Schritt */
  t: number;
  /** Aktionen aller Schlangen (ein Zeichen je Schlange, siehe stats/replay.ts) */
  a: string;
  /** Neue Schlangen (Laufzeitbeitritt), vor dem Schritt anzuwenden */
  j?: { p: PlayerInit; s: Spawn }[];
  /** Schlangen, deren Spieler gegangen sind, vor dem Schritt */
  l?: number[];
  /** Prüfsumme nach dem Schritt (nicht in jedem Tick) */
  h?: number;
}

export type KeyMsg = KeyEvent;

export interface RejectMsg {
  reason: string;
}

/** Alle wie vielen Ticks der Host eine Prüfsumme mitschickt. */
export const HASH_EVERY = 10;

/** Raum-Namen */
export const DIRECTORY_ROOM = 'directory';
export const gameRoom = (id: string) => `game-${id}`;
