/**
 * Device token storage in the extension origin's IndexedDB. Content scripts run in the page's origin and cannot read
 * it (unlike chrome.storage.local, which content scripts can access). Survives service-worker restarts and browser
 * restarts; cleared on unpair.
 */
const DB = "prorez-autofill";
const STORE = "kv";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const r = fn(db.transaction(STORE, mode).objectStore(STORE));
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  } finally { db.close(); }
}

export const getToken = () => tx<string | undefined>("readonly", (s) => s.get("deviceToken") as IDBRequest<string | undefined>);
export const setToken = (token: string) => tx("readwrite", (s) => s.put(token, "deviceToken"));
export const clearToken = () => tx("readwrite", (s) => s.delete("deviceToken"));
