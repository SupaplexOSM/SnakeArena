import { ClientSession, type NetSession } from './clientSession';
import { GameDirectory } from './directory';
import { HostSession } from './hostSession';
import { DIRECTORY_ROOM, gameRoom, type PlayerPrefs } from './protocol';
import type { RoomFactory } from './transport';
import { trysteroRoom } from './trysteroRoom';
import type { GameConfig } from '../engine';

/**
 * Hält Verzeichnis und aktive Mehrspieler-Sitzung über Bildschirmwechsel hinweg.
 * Im Browser über Trystero; die Fabrik lässt sich für Tests austauschen.
 */
let factory: RoomFactory = (roomId) => trysteroRoom(roomId, roomId === DIRECTORY_ROOM ? undefined : 17);
let directory: Promise<GameDirectory> | null = null;
let session: NetSession | null = null;

export function setRoomFactory(f: RoomFactory): void {
  factory = f;
}

/** Gemeinsames Verzeichnis offener Spiele (bleibt für die ganze Seite bestehen). */
export function getDirectory(): Promise<GameDirectory> {
  directory ??= factory(DIRECTORY_ROOM).then((room) => new GameDirectory(room));
  return directory;
}

export function activeSession(): NetSession | null {
  return session;
}

export async function hostGame(prefs: PlayerPrefs, config: GameConfig): Promise<HostSession> {
  await leaveSession();
  const dir = await getDirectory();
  const id = Math.random().toString(36).slice(2, 10);
  const room = await factory(gameRoom(id));
  const host = new HostSession(room, dir, prefs, config, id);
  session = host;
  return host;
}

export async function joinGame(gameId: string, prefs: PlayerPrefs): Promise<ClientSession> {
  await leaveSession();
  const dir = await getDirectory();
  const hostId = dir.hostOf(gameId);
  if (!hostId) throw new Error('Das Spiel ist nicht mehr verfügbar.');
  const room = await factory(gameRoom(gameId));
  const client = new ClientSession(room, hostId, prefs);
  session = client;
  return client;
}

/** Aktive Sitzung beenden (Host schließt das Spiel für alle). */
export async function leaveSession(): Promise<void> {
  const s = session;
  session = null;
  if (s) await s.close();
}
