import type { Replay } from './types';

/**
 * Replays der lokal gespielten Spiele (IndexedDB, nur in diesem Browser). Es bleiben so viele
 * erhalten, wie die lokale Statistik Spiele auflistet; ältere werden automatisch gelöscht.
 * Ohne IndexedDB (z. B. manche private Fenster) gelten sie nur für diese Sitzung.
 */
const DB_NAME = 'snakearena';
const STORE = 'replays';
export const KEEP_LOCAL_REPLAYS = 1000;

let dbPromise: Promise<IDBDatabase | null> | null = null;
const memory = new Map<string, Replay>();

function openDb(): Promise<IDBDatabase | null> {
  dbPromise ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function run<T>(db: IDBDatabase, mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  return new Promise((resolve) => {
    try {
      const req = fn(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** Speichert ein Replay und löscht die ältesten über `KEEP_LOCAL_REPLAYS`. */
export async function saveLocalReplay(replay: Replay): Promise<void> {
  memory.set(replay.id, replay);
  const db = await openDb();
  if (!db) return;
  await run(db, 'readwrite', (s) => s.put(replay));
  const keys = ((await run(db, 'readonly', (s) => s.getAllKeys())) ?? []).map(String).sort();
  // IDs beginnen mit dem Zeitstempel: alphabetisch = zeitlich
  for (const old of keys.slice(0, Math.max(0, keys.length - KEEP_LOCAL_REPLAYS))) {
    memory.delete(old);
    await run(db, 'readwrite', (s) => s.delete(old));
  }
}

export async function loadLocalReplay(id: string): Promise<Replay | null> {
  const db = await openDb();
  if (db) {
    const r = await run<Replay>(db, 'readonly', (s) => s.get(id));
    if (r) return r;
  }
  return memory.get(id) ?? null;
}

/** IDs aller lokal gespeicherten Replays. */
export async function localReplayIds(): Promise<Set<string>> {
  const db = await openDb();
  const ids = new Set(memory.keys());
  if (db) for (const k of (await run(db, 'readonly', (s) => s.getAllKeys())) ?? []) ids.add(String(k));
  return ids;
}

export async function clearLocalReplays(): Promise<void> {
  memory.clear();
  const db = await openDb();
  if (db) await run(db, 'readwrite', (s) => s.clear());
}
