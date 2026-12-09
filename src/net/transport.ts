/**
 * Minimale Transport-Schnittstelle für den Mehrspieler-Modus. Im Browser steckt Trystero
 * (WebRTC) dahinter, in Tests ein Speicher-Netz (`MemoryHub`).
 */
export interface NetRoom {
  readonly selfId: string;
  /** Nachricht senden – an alle oder an bestimmte Peers. */
  send(channel: string, data: unknown, target?: string | string[]): void;
  on(channel: string, handler: (data: unknown, from: string) => void): void;
  onPeerJoin(handler: (peerId: string) => void): void;
  onPeerLeave(handler: (peerId: string) => void): void;
  peers(): string[];
  leave(): Promise<void>;
}

export type RoomFactory = (roomId: string) => Promise<NetRoom>;

/**
 * Speicher-Netz für Tests: Peers im selben Raum erhalten Nachrichten asynchron und in
 * Sendereihenfolge (wie bei zuverlässigen, geordneten WebRTC-Datenkanälen).
 */
export class MemoryHub {
  private readonly rooms = new Map<string, Set<MemoryRoom>>();
  private nextId = 1;

  /** Liefert eine Raum-Fabrik für einen neuen Teilnehmer. */
  factory(): RoomFactory {
    const selfId = `peer${this.nextId++}`;
    return async (roomId) => {
      const room = new MemoryRoom(this, roomId, selfId);
      const members = this.rooms.get(roomId) ?? new Set();
      this.rooms.set(roomId, members);
      const existing = [...members];
      members.add(room);
      queueMicrotask(() => {
        for (const other of existing) {
          other.emitJoin(selfId);
          room.emitJoin(other.selfId);
        }
      });
      return room;
    };
  }

  members(roomId: string): Set<MemoryRoom> {
    return this.rooms.get(roomId) ?? new Set();
  }

  remove(room: MemoryRoom): void {
    const members = this.rooms.get(room.roomId);
    if (!members?.delete(room)) return;
    queueMicrotask(() => {
      for (const other of members) other.emitLeave(room.selfId);
    });
  }
}

class MemoryRoom implements NetRoom {
  private readonly handlers = new Map<string, ((data: unknown, from: string) => void)[]>();
  private readonly joinHandlers: ((id: string) => void)[] = [];
  private readonly leaveHandlers: ((id: string) => void)[] = [];
  private readonly known = new Set<string>();
  private left = false;

  constructor(
    private readonly hub: MemoryHub,
    readonly roomId: string,
    readonly selfId: string,
  ) {}

  send(channel: string, data: unknown, target?: string | string[]): void {
    if (this.left) return;
    const targets = target === undefined ? null : new Set(Array.isArray(target) ? target : [target]);
    const payload = JSON.parse(JSON.stringify(data)) as unknown; // wie über das Netz: nur JSON
    for (const other of this.hub.members(this.roomId)) {
      if (other === this || (targets && !targets.has(other.selfId))) continue;
      queueMicrotask(() => other.deliver(channel, payload, this.selfId));
    }
  }

  on(channel: string, handler: (data: unknown, from: string) => void): void {
    const list = this.handlers.get(channel) ?? [];
    list.push(handler);
    this.handlers.set(channel, list);
  }

  onPeerJoin(handler: (peerId: string) => void): void {
    this.joinHandlers.push(handler);
  }

  onPeerLeave(handler: (peerId: string) => void): void {
    this.leaveHandlers.push(handler);
  }

  peers(): string[] {
    return [...this.known];
  }

  async leave(): Promise<void> {
    this.left = true;
    this.hub.remove(this);
  }

  deliver(channel: string, data: unknown, from: string): void {
    if (this.left) return;
    for (const h of this.handlers.get(channel) ?? []) h(data, from);
  }

  emitJoin(id: string): void {
    if (this.left || this.known.has(id)) return;
    this.known.add(id);
    for (const h of this.joinHandlers) h(id);
  }

  emitLeave(id: string): void {
    if (this.left || !this.known.delete(id)) return;
    for (const h of this.leaveHandlers) h(id);
  }
}
