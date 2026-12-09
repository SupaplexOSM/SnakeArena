import { joinRoom } from 'trystero';
import { ENGINE_VERSION } from '../engine';
import type { NetRoom } from './transport';

/**
 * Eindeutige App-Kennung für die Signalisierung über öffentliche Relays. Die Regel-Version
 * gehört dazu, damit sich nur Spieler mit kompatiblen Spielständen finden.
 */
export const APP_ID = `snake-arena-p2p/v${ENGINE_VERSION}`;

type MessageAction = {
  send: (data: never, options?: { target?: string | string[] }) => Promise<unknown>;
  onMessage: (handler: (data: unknown, ctx: { peerId: string }) => void) => unknown;
};

/**
 * Raum über Trystero (WebRTC, Signalisierung über öffentliche Nostr-Relays). Spieldaten fließen
 * direkt zwischen den Browsern. `identity: 'none'`: jeder Tab ist ein eigener Teilnehmer.
 */
export async function trysteroRoom(roomId: string, maxUsers?: number): Promise<NetRoom> {
  const room = joinRoom({ appId: APP_ID, identity: 'none', ...(maxUsers ? { maxUsers } : {}) }, roomId);
  const self = await room.getSelf();
  const actions = new Map<string, MessageAction>();
  const action = (channel: string): MessageAction => {
    let a = actions.get(channel);
    if (!a) {
      a = room.makeAction(channel) as unknown as MessageAction;
      actions.set(channel, a);
    }
    return a;
  };

  return {
    selfId: self.peerId,
    send(channel, data, target) {
      action(channel)
        .send(data as never, target ? { target } : undefined)
        .catch(() => undefined);
    },
    on(channel, handler) {
      action(channel).onMessage((data, ctx) => handler(data, ctx.peerId));
    },
    onPeerJoin(handler) {
      room.onPeerJoin((ctx) => handler(ctx.peerId));
    },
    onPeerLeave(handler) {
      room.onPeerLeave((ctx) => handler(ctx.peerId));
    },
    peers() {
      return Object.keys(room.getPeers());
    },
    leave() {
      return room.leave();
    },
  };
}
