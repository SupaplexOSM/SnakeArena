import { SNAKE_COLORS } from '../src/ui/colors';
import { describe, expect, it } from 'vitest';
import { stateHash, type GameConfig } from '../src/engine';
import { ClientSession } from '../src/net/clientSession';
import { GameDirectory } from '../src/net/directory';
import { HostSession } from '../src/net/hostSession';
import { DIRECTORY_ROOM, gameRoom, type DirectoryEntry } from '../src/net/protocol';
import { MemoryHub } from '../src/net/transport';

const flush = () => new Promise((r) => setTimeout(r, 0));
const key = (code: string, repeat = false) => ({ code, repeat }) as KeyboardEvent;

const CONFIG: Partial<GameConfig> = {
  width: 40,
  height: 30,
  extras: 'frequent',
  maxPlayers: 6,
  suddenDeath: { enabled: true, startSeconds: 60 },
};

async function setup(opts: { clients?: number; config?: Partial<GameConfig> } = {}) {
  const hub = new MemoryHub();
  const hostRoom = await hub.factory()(gameRoom('g1'));
  const host = new HostSession(hostRoom, null, { name: 'Host', color: '#39ff14' }, { ...CONFIG, ...opts.config }, 'g1');
  host.manualTicks = true;
  const clients: ClientSession[] = [];
  for (let i = 0; i < (opts.clients ?? 2); i++) {
    const room = await hub.factory()(gameRoom('g1'));
    clients.push(new ClientSession(room, hostRoom.selfId, { name: `Gast${i}`, color: '#39ff14' }));
  }
  await flush();
  await flush();
  return { hub, host, clients };
}

describe('Spielverzeichnis', () => {
  it('zeigt angekündigte Spiele und vergisst geschlossene', async () => {
    const hub = new MemoryHub();
    const hostDir = new GameDirectory(await hub.factory()(DIRECTORY_ROOM));
    const visitor = new GameDirectory(await hub.factory()(DIRECTORY_ROOM));
    const seen: DirectoryEntry[][] = [];
    visitor.on('change', (l) => seen.push(l));
    await flush();
    hostDir.announce(() => ({ id: 'abc', hostPeer: 'host-in-game-room', title: 'Test', host: 'H', players: 1, max: 4, status: 'lobby', lateJoin: false, width: 64, height: 48 }));
    await flush();
    expect(visitor.list().map((e) => e.id)).toEqual(['abc']);
    expect(visitor.hostOf('abc')).toBe('host-in-game-room');
    hostDir.stopAnnouncing();
    await flush();
    expect(visitor.list()).toEqual([]);
    await hostDir.dispose();
    await visitor.dispose();
  });
});

describe('Lobby', () => {
  it('nimmt Spieler auf, vergibt eindeutige Farben und verwaltet KI-Plätze', async () => {
    const { host, clients } = await setup();
    expect(host.lobby.slots.map((s) => s.name)).toEqual(['HOST', 'GAST0', 'GAST1']);
    const colors = host.lobby.slots.map((s) => s.color);
    expect(new Set(colors).size).toBe(3);
    expect(clients[0]!.lobby?.slots).toHaveLength(3);

    clients[0]!.setPrefs({ name: 'neo', color: '#ff2bd6' });
    await flush();
    expect(host.lobby.slots[1]!.name).toBe('NEO');
    expect(clients[1]!.lobby?.slots[1]!.name).toBe('NEO');

    host.addAi('training-bot');
    host.addAi('training-bot');
    host.setConfig({ width: 50 });
    await flush();
    expect(clients[0]!.lobby?.slots.filter((s) => s.kind === 'ai').map((s) => s.name)).toEqual(['TRAININGSBOT 1', 'TRAININGSBOT 2']);
    expect(clients[0]!.lobby?.config.width).toBe(50);
    host.removeSlot(host.lobby.slots[4]!.slotId);
    await flush();
    expect(clients[1]!.lobby?.slots).toHaveLength(4);
  });

  it('Plätze verkleinern nimmt die hintersten Spieler heraus, KIs bekommen gewählte Farben', async () => {
    const { host, clients } = await setup({ config: { maxPlayers: 6 } });
    const used = host.lobby.slots.map((s) => s.color);
    const wish = SNAKE_COLORS.find((c) => !used.includes(c))!;
    host.addAi('training-bot', wish);
    await flush();
    const ai = host.lobby.slots[3]!;
    expect(ai.color).toBe(wish);
    host.setSlotColor(ai.slotId, host.lobby.slots[0]!.color); // vergeben: weicht auf freie Farbe aus
    expect(host.lobby.slots[3]!.color).not.toBe(host.lobby.slots[0]!.color);

    host.setMaxPlayers(2);
    await flush();
    expect(host.lobby.config.maxPlayers).toBe(2);
    expect(host.lobby.slots.map((s) => s.name)).toEqual(['HOST', 'GAST0']);
    expect(clients[1]!.closedReason).toBe('Der Host hat die Spielerzahl verringert.');
    expect(clients[0]!.closedReason).toBeNull();

    host.setMaxPlayers(0); // der Host bleibt immer
    expect(host.lobby.slots).toHaveLength(1);
    expect(host.lobby.config.maxPlayers).toBe(1);
  });

  it('lehnt Spieler ab, wenn das Spiel voll ist', async () => {
    const { host, clients } = await setup({ clients: 3, config: { maxPlayers: 3 } });
    await flush();
    expect(host.lobby.slots).toHaveLength(3);
    expect(clients[2]!.closedReason).toBe('Das Spiel ist voll.');
    expect(clients[1]!.closedReason).toBeNull();
  });
});

describe('Mehrspieler-Spiel', () => {
  it('Clients rechnen jeden Tick exakt wie der Host – inklusive Eingaben der Clients', async () => {
    const { host, clients } = await setup();
    host.addAi('training-bot');
    await host.start();
    await flush();
    expect(clients.every((c) => c.state !== null)).toBe(true);
    expect(clients[0]!.mySnakeId).toBe(1);
    expect(clients[1]!.mySnakeId).toBe(2);

    const keys = ['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight', 'Space'];
    for (let i = 0; i < 400 && host.state!.status === 'running'; i++) {
      if (i % 7 === 0) clients[0]!.localKey(key(keys[(i / 7) % keys.length]!));
      if (i % 11 === 0) clients[1]!.localKey(key(keys[(i / 11 + 2) % keys.length]!));
      if (i % 13 === 0) host.localKey(key(keys[(i / 13 + 1) % keys.length]!));
      await flush();
      host.tickNow();
      await flush();
      for (const c of clients) expect(stateHash(c.state!)).toBe(stateHash(host.state!));
    }
    expect(clients.every((c) => c.resyncs === 0)).toBe(true);
    // Eingaben der Clients sind beim Host angekommen (Schlangen haben gedreht)
    expect(host.state!.snakes[1]!.length).toBeGreaterThan(1);
  });

  it('Laufzeitbeitritt: Neue bekommen den Zustand und spielen synchron mit', async () => {
    const { hub, host, clients } = await setup({ clients: 1, config: { lateJoin: true } });
    await host.start();
    await flush();
    for (let i = 0; i < 5; i++) {
      host.tickNow();
      await flush();
    }
    const late = new ClientSession(await hub.factory()(gameRoom('g1')), host.room.selfId, { name: 'Spät', color: '#00e5ff' });
    await flush();
    await flush();
    host.tickNow(); // Beitritt wird im nächsten Tick angewendet
    await flush();
    await flush();
    expect(late.state).not.toBeNull();
    expect(late.mySnakeId).toBe(2);
    expect(host.state!.snakes[2]!.name).toBe('SPÄT');
    expect(host.state!.snakes[2]!.effects.shield).toBeGreaterThan(0);
    for (let i = 0; i < 30 && host.state!.status === 'running'; i++) {
      late.localKey(key(i % 2 ? 'ArrowUp' : 'ArrowRight'));
      await flush();
      host.tickNow();
      await flush();
      expect(stateHash(late.state!)).toBe(stateHash(host.state!));
      expect(stateHash(clients[0]!.state!)).toBe(stateHash(host.state!));
    }
  });

  it('wer geht, scheidet aus; alle bleiben synchron', async () => {
    const { host, clients } = await setup({ clients: 2 });
    await host.start();
    await flush();
    host.tickNow();
    await flush();
    await clients[0]!.close();
    await flush();
    host.tickNow();
    await flush();
    expect(host.state!.snakes[1]!.deathCause).toBe('left');
    expect(clients[1]!.state!.snakes[1]!.deathCause).toBe('left');
    expect(stateHash(clients[1]!.state!)).toBe(stateHash(host.state!));
    expect(host.lobby.slots).toHaveLength(2);
  });

  it('erkennt Abweichungen und synchronisiert per Snapshot neu', async () => {
    const { host, clients } = await setup({ clients: 1 });
    await host.start();
    await flush();
    const c = clients[0]!;
    c.state!.snakes[0]!.x += 1; // absichtliche Abweichung
    for (let i = 0; i < 12; i++) {
      host.tickNow();
      await flush();
      await flush();
    }
    expect(c.resyncs).toBe(1);
    expect(stateHash(c.state!)).toBe(stateHash(host.state!));
  });

  it('nach Spielende geht es zurück in die Lobby', async () => {
    const { host, clients } = await setup({ clients: 1 });
    const backs: number[] = [];
    clients[0]!.on('back', () => backs.push(1));
    await host.start();
    await flush();
    host.backToLobby();
    await flush();
    expect(clients[0]!.state).toBeNull();
    expect(clients[0]!.lobby?.status).toBe('lobby');
    expect(backs).toEqual([1]);
  });

  it('beendet der Host das Spiel, erfahren es die Clients', async () => {
    const { host, clients } = await setup({ clients: 1 });
    const reasons: string[] = [];
    clients[0]!.on('closed', (r) => reasons.push(r));
    await host.close();
    await flush();
    expect(reasons).toHaveLength(1);
  });
});
