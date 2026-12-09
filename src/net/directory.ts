import { Emitter } from './emitter';
import { CH, type DirectoryEntry } from './protocol';
import type { NetRoom } from './transport';

const ANNOUNCE_MS = 2000;
const EXPIRE_MS = 7000;

interface Known {
  entry: DirectoryEntry;
  peerId: string;
  seen: number;
}

/**
 * Verzeichnis offener Spiele: Hosts kündigen ihr Spiel regelmäßig in einem gemeinsamen Raum an,
 * alle anderen sammeln die Ankündigungen. Einträge ohne neue Ankündigung verfallen.
 */
export class GameDirectory extends Emitter<{ change: [DirectoryEntry[]] }> {
  private readonly known = new Map<string, Known>();
  private announceTimer: ReturnType<typeof setInterval> | undefined;
  private readonly pruneTimer: ReturnType<typeof setInterval>;
  private current: (() => DirectoryEntry) | null = null;

  constructor(readonly room: NetRoom) {
    super();
    room.on(CH.announce, (data, from) => {
      const entry = data as DirectoryEntry;
      if (!entry || typeof entry.id !== 'string') return;
      this.known.set(entry.id, { entry, peerId: from, seen: Date.now() });
      this.emit('change', this.list());
    });
    room.on(CH.gone, (data) => {
      const id = (data as { id?: string })?.id;
      if (id && this.known.delete(id)) this.emit('change', this.list());
    });
    room.onPeerLeave((peerId) => {
      let changed = false;
      for (const [id, k] of this.known) {
        if (k.peerId === peerId) {
          this.known.delete(id);
          changed = true;
        }
      }
      if (changed) this.emit('change', this.list());
    });
    room.onPeerJoin((peerId) => {
      // Neue Besucher sollen das eigene Spiel sofort sehen
      if (this.current) room.send(CH.announce, this.current(), peerId);
    });
    this.pruneTimer = setInterval(() => this.prune(), 1000);
  }

  list(): DirectoryEntry[] {
    return [...this.known.values()].map((k) => k.entry).sort((a, b) => a.title.localeCompare(b.title));
  }

  /** Peer-ID des Hosts im Spielraum (für den Beitritt). */
  hostOf(gameId: string): string | undefined {
    return this.known.get(gameId)?.entry.hostPeer;
  }

  get(gameId: string): DirectoryEntry | undefined {
    return this.known.get(gameId)?.entry;
  }

  /** Das eigene Spiel regelmäßig ankündigen. */
  announce(get: () => DirectoryEntry): void {
    this.current = get;
    clearInterval(this.announceTimer);
    const send = () => this.room.send(CH.announce, get());
    send();
    this.announceTimer = setInterval(send, ANNOUNCE_MS);
  }

  stopAnnouncing(): void {
    if (this.current) this.room.send(CH.gone, { id: this.current().id });
    this.current = null;
    clearInterval(this.announceTimer);
  }

  private prune(): void {
    const now = Date.now();
    let changed = false;
    for (const [id, k] of this.known) {
      if (now - k.seen > EXPIRE_MS) {
        this.known.delete(id);
        changed = true;
      }
    }
    if (changed) this.emit('change', this.list());
  }

  async dispose(): Promise<void> {
    this.stopAnnouncing();
    clearInterval(this.pruneTimer);
    await this.room.leave();
  }
}
