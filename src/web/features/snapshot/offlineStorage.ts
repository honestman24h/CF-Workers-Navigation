import type { SnapshotPayload } from '@shared/api/types';

export type SnapshotScope = 'public' | 'private';

export type SavedSnapshot = {
  scope: SnapshotScope;
  payload: SnapshotPayload;
  savedAt: number;
};

const DB_NAME = 'navigation-snapshot-cache';
const STORE_NAME = 'snapshots';
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

let cachedDb: { factory: IDBFactory; promise: Promise<IDBDatabase | null> } | null = null;
let publicGeneration = 0;
let privateGeneration = 0;

function currentGeneration(scope: SnapshotScope): number {
  return scope === 'private' ? privateGeneration : publicGeneration;
}

function openDatabase(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  const factory = indexedDB;
  if (cachedDb && cachedDb.factory === factory) return cachedDb.promise;
  const promise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = factory.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE_NAME)) {
          request.result.createObjectStore(STORE_NAME, { keyPath: 'scope' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  cachedDb = { factory, promise };
  return promise;
}

function canPersist(scope: SnapshotScope, payload: SnapshotPayload): boolean {
  if (scope === 'public') return payload.authed === false;
  return payload.authed === true && payload.persistent === true;
}

/**
 * 单一 IndexedDB 整站快照存储适配器：
 * - 仅保存 `public` 与受信任管理员 `private` 两个作用域记录；
 * - 写前纵深门控：非信任会话绝不落盘，公开与私有作用域严格隔离；
 * - `clearPrivate` 立即递增代数并删除私有记录，防止在途写入复活旧数据；
 * - 存储不可用或异常时静默降级，绝不阻断主流程。
 */
export const snapshotOfflineStorage = {
  async read(scope: SnapshotScope): Promise<SavedSnapshot | null> {
    try {
      const database = await openDatabase();
      if (!database) return null;
      const record = await new Promise<SavedSnapshot | undefined>((resolve) => {
        try {
          const request = database
            .transaction(STORE_NAME, 'readonly')
            .objectStore(STORE_NAME)
            .get(scope);
          request.onsuccess = () => resolve(request.result as SavedSnapshot | undefined);
          request.onerror = () => resolve(undefined);
        } catch {
          resolve(undefined);
        }
      });
      if (!record) return null;
      if (Date.now() - record.savedAt > MAX_AGE_MS) {
        await new Promise<void>((resolve) => {
          try {
            const tx = database.transaction(STORE_NAME, 'readwrite');
            tx.objectStore(STORE_NAME).delete(scope);
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
            tx.onabort = () => resolve();
          } catch {
            resolve();
          }
        });
        return null;
      }
      return record;
    } catch {
      return null;
    }
  },

  async write(scope: SnapshotScope, payload: SnapshotPayload): Promise<void> {
    if (!canPersist(scope, payload)) return;
    const generation = currentGeneration(scope);
    try {
      const database = await openDatabase();
      if (!database || currentGeneration(scope) !== generation) return;
      const record: SavedSnapshot = { scope, payload, savedAt: Date.now() };
      await new Promise<void>((resolve) => {
        try {
          const tx = database.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).put(record);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        } catch {
          resolve();
        }
      });
    } catch {
      /* optional offline cache */
    }
  },

  async clearPrivate(): Promise<void> {
    privateGeneration += 1;
    try {
      const database = await openDatabase();
      if (!database) return;
      await new Promise<void>((resolve) => {
        try {
          const tx = database.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).delete('private');
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        } catch {
          resolve();
        }
      });
    } catch {
      /* optional offline cache */
    }
  },

  async clearAll(): Promise<void> {
    publicGeneration += 1;
    privateGeneration += 1;
    try {
      const database = await openDatabase();
      if (!database) return;
      await new Promise<void>((resolve) => {
        try {
          const tx = database.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).clear();
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        } catch {
          resolve();
        }
      });
    } catch {
      /* optional offline cache */
    }
  },
};
