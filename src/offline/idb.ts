import { CURRENT } from "../hop/events";
// Durable browser storage for working offline (IndexedDB).
//  - "ops": the offline queue. One record per operation, so two open tabs can
//    never overwrite each other's orders.
//  - "kv": the last menu/orders read from the server and small per-device state.
// If IndexedDB is unavailable, data is kept in memory for this tab only and
// `isDurable()` returns false so the UI can warn that offline orders won't
// survive a reload.

// One database per event, so a queued order can never sync into another event.
// HOP keeps its original name so orders already saved on devices still sync.
const SUFFIX = CURRENT.id === "hop" ? "" : `-${CURRENT.id}`;
const NAME = `busy-brewing-offline${SUFFIX}`;
const VERSION = 1;
const CHANNEL = `busy-brewing-offline${SUFFIX}`;
type StoreName = "ops" | "kv";

let opening: Promise<IDBDatabase | null> | undefined;
let durable = true;
const memory: Record<StoreName, Map<IDBValidKey, unknown>> = {
  ops: new Map(),
  kv: new Map(),
};

function open(): Promise<IDBDatabase | null> {
  opening ??= new Promise((resolve) => {
    const fallback = () => {
      durable = false;
      resolve(null);
    };
    try {
      if (typeof indexedDB === "undefined") return fallback();
      const req = indexedDB.open(NAME, VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("ops"))
          db.createObjectStore("ops", { keyPath: "id" });
        if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
      };
      req.onsuccess = () => {
        const db = req.result;
        // A newer version of the app wants to upgrade: let it, reopen next time.
        db.onversionchange = () => {
          db.close();
          opening = undefined;
        };
        resolve(db);
      };
      req.onerror = fallback;
    } catch {
      fallback();
    }
  });
  return opening;
}

export const isDurable = () => durable;

function done(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("Storage write aborted"));
  });
}

function read<T>(store: StoreName, get: (s: IDBObjectStore) => IDBRequest) {
  return open().then(async (db) => {
    if (!db) return undefined;
    const tx = db.transaction(store, "readonly");
    const req = get(tx.objectStore(store));
    await done(tx);
    return req.result as T;
  });
}

export async function listOps<T extends { id: string }>(): Promise<T[]> {
  const db = await open();
  if (!db) return [...memory.ops.values()] as T[];
  return (await read<T[]>("ops", (s) => s.getAll())) ?? [];
}

/** Atomically add/replace and delete queue records. Resolves once stored. */
export async function writeOps<T extends { id: string }>(
  put: T[],
  del: string[] = [],
) {
  if (!put.length && !del.length) return;
  const db = await open();
  if (!db) {
    for (const id of del) memory.ops.delete(id);
    for (const op of put) memory.ops.set(op.id, structuredClone(op));
  } else {
    const tx = db.transaction("ops", "readwrite");
    const s = tx.objectStore("ops");
    for (const id of del) s.delete(id);
    for (const op of put) s.put(op);
    await done(tx);
  }
  announce();
}

export async function getKv<T>(key: string): Promise<T | undefined> {
  const db = await open();
  if (!db) return memory.kv.get(key) as T | undefined;
  return read<T>("kv", (s) => s.get(key));
}

export async function setKv(key: string, value: unknown) {
  const db = await open();
  if (!db) {
    memory.kv.set(key, structuredClone(value));
    return;
  }
  const tx = db.transaction("kv", "readwrite");
  tx.objectStore("kv").put(value, key);
  await done(tx);
}

export async function delKv(key: string) {
  const db = await open();
  if (!db) {
    memory.kv.delete(key);
    return;
  }
  const tx = db.transaction("kv", "readwrite");
  tx.objectStore("kv").delete(key);
  await done(tx);
}

// Tell other open tabs that the queue changed, so they show the same thing.
function announce() {
  if (typeof BroadcastChannel === "undefined") return;
  const c = new BroadcastChannel(CHANNEL);
  c.postMessage("ops");
  c.close();
}

export function onOpsChanged(cb: () => void) {
  if (typeof BroadcastChannel === "undefined") return () => {};
  const c = new BroadcastChannel(CHANNEL);
  c.onmessage = () => cb();
  return () => c.close();
}

/** Ask the browser not to evict our data under storage pressure. */
export function requestPersistence() {
  try {
    void navigator.storage?.persist?.().catch(() => {});
  } catch {
    /* unsupported: best effort only */
  }
}
