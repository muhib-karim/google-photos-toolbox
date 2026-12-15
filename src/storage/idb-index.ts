import type { Album, IndexStats, JobCheckpoint, MediaItem } from '../types';

const DEFAULT_DB_NAME = 'gptb_index_v1';
const DB_VERSION = 1;

const STORE_MEDIA = 'media';
const STORE_ALBUMS = 'albums';
const STORE_HASHES = 'hashes';
const STORE_CHECKPOINTS = 'checkpoints';
const STORE_META = 'meta';

const ALL_STORES = [
  STORE_MEDIA,
  STORE_ALBUMS,
  STORE_HASHES,
  STORE_CHECKPOINTS,
  STORE_META,
] as const;

type StoreName = (typeof ALL_STORES)[number];

const ACCOUNT_INDEX = 'by_account';

interface MediaRecord {
  pk: string;
  account: string;
  item: MediaItem;
}

interface AlbumRecord {
  pk: string;
  account: string;
  album: Album;
}

interface HashRecord {
  pk: string;
  account: string;
  dedupKey: string;
  hashHex: string;
}

interface CheckpointRecord {
  pk: string;
  account: string;
  checkpoint: JobCheckpoint;
}

interface MetaRecord {
  pk: string;
  account: string;
  key: string;
  value: unknown;
}

export interface LibraryIndexStoreOptions {
  dbName?: string;
  forceMemory?: boolean;
}

function idbRequestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

function cloneValue<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      // Fall through to shallow copy if non-cloneable value is passed in memory mode
    }
  }
  if (value !== null && typeof value === 'object') {
    return Array.isArray(value) ? ([...value] as unknown as T) : ({ ...value } as T);
  }
  return value;
}

/**
 * Per-account persistent IndexedDB index for Google Photos Toolbox.
 *
 * Stores media items, albums, perceptual dHashes, resumable job checkpoints,
 * and sync metadata keyed cleanly as `${account}::${key}` with an automatic
 * zero-crash fallback to in-memory Maps when IndexedDB is unavailable or blocked.
 */
export class LibraryIndexStore {
  private readonly account: string;
  private readonly dbName: string;
  private readonly forceMemory: boolean;

  private db: IDBDatabase | null = null;
  private activeBackend: 'indexeddb' | 'memory' = 'memory';
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private idbMediaCache: MediaItem[] | null = null;
  private mediaCacheGen = 0;

  // In-memory fallback stores (keyed by `${account}::${key}`)
  private readonly memMedia = new Map<string, MediaItem>();
  private readonly memAlbums = new Map<string, Album>();
  private readonly memHashes = new Map<string, string>();
  private readonly memCheckpoints = new Map<string, JobCheckpoint>();
  private readonly memMeta = new Map<string, unknown>();

  constructor(account: string, options?: LibraryIndexStoreOptions) {
    this.account = account || 'default';
    this.dbName = options?.dbName ?? DEFAULT_DB_NAME;
    this.forceMemory = options?.forceMemory === true;
  }

  get backend(): 'indexeddb' | 'memory' {
    return this.activeBackend;
  }

  private pk(key: string): string {
    return `${this.account}::${key}`;
  }

  private get useIdb(): boolean {
    return this.db !== null && this.activeBackend === 'indexeddb';
  }

  private async idbWrite(
    storeName: StoreName,
    fn: (store: IDBObjectStore) => void | Promise<void>
  ): Promise<void> {
    const tx = this.db!.transaction(storeName, 'readwrite');
    const done = txDone(tx);
    try {
      await fn(tx.objectStore(storeName));
    } catch (err) {
      try {
        tx.abort();
      } catch {
        // Ignore abort error if transaction already inactive
      }
      done.catch(() => undefined);
      throw err;
    }
    await done;
  }

  private idbGetAllByAccount<R>(storeName: StoreName): Promise<R[]> {
    const tx = this.db!.transaction(storeName, 'readonly');
    return idbRequestToPromise(
      tx.objectStore(storeName).index(ACCOUNT_INDEX).getAll(IDBKeyRange.only(this.account))
    ) as Promise<R[]>;
  }

  private idbGet<R>(storeName: StoreName, key: string): Promise<R | undefined> {
    const tx = this.db!.transaction(storeName, 'readonly');
    return idbRequestToPromise(tx.objectStore(storeName).get(this.pk(key))) as Promise<R | undefined>;
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = this.openDatabase().finally(() => {
      this.initPromise = null;
    });
    return this.initPromise;
  }

  private async ensureInit(): Promise<void> {
    if (!this.initialized) {
      await this.init();
    }
  }

  private async openDatabase(): Promise<void> {
    if (this.forceMemory) {
      this.activeBackend = 'memory';
      this.db = null;
      this.initialized = true;
      return;
    }

    const idbFactory =
      typeof globalThis !== 'undefined'
        ? (globalThis as unknown as { indexedDB?: IDBFactory }).indexedDB
        : undefined;

    if (!idbFactory || typeof idbFactory.open !== 'function') {
      this.activeBackend = 'memory';
      this.db = null;
      this.initialized = true;
      return;
    }

    try {
      const db = await new Promise<IDBDatabase | null>((resolve) => {
        let settled = false;
        const finish = (result: IDBDatabase | null): void => {
          if (settled) return;
          settled = true;
          resolve(result);
        };

        let req: IDBOpenDBRequest;
        try {
          req = idbFactory.open(this.dbName, DB_VERSION);
        } catch {
          finish(null);
          return;
        }

        req.onupgradeneeded = () => {
          const upgradeDb = req.result;
          for (const storeName of ALL_STORES) {
            let store: IDBObjectStore;
            if (!upgradeDb.objectStoreNames.contains(storeName)) {
              store = upgradeDb.createObjectStore(storeName, { keyPath: 'pk' });
            } else {
              store = req.transaction!.objectStore(storeName);
            }
            if (!store.indexNames.contains(ACCOUNT_INDEX)) {
              store.createIndex(ACCOUNT_INDEX, 'account', { unique: false });
            }
          }
        };

        req.onsuccess = () => {
          const opened = req.result;
          if (settled) {
            try {
              opened.close();
            } catch {
              // Ignore late close failure
            }
            return;
          }
          const invalidateConnection = (): void => {
            if (this.db === opened) {
              this.db = null;
              this.activeBackend = 'memory';
              this.idbMediaCache = null;
              this.mediaCacheGen++;
            }
          };
          opened.onversionchange = () => {
            try {
              opened.close();
            } catch {
              // Ignore close failure
            }
            invalidateConnection();
          };
          opened.onclose = () => {
            invalidateConnection();
          };
          finish(opened);
        };

        req.onerror = () => {
          finish(null);
        };

        req.onblocked = () => {
          finish(null);
        };
      });

      if (db) {
        this.db = db;
        this.activeBackend = 'indexeddb';
      } else {
        this.db = null;
        this.activeBackend = 'memory';
      }
    } catch {
      this.db = null;
      this.activeBackend = 'memory';
    }

    this.initialized = true;
  }

  async putMediaBatch(items: MediaItem[]): Promise<void> {
    if (items.length === 0) return;
    await this.ensureInit();
    this.mediaCacheGen++;
    this.idbMediaCache = null;

    if (this.useIdb) {
      return this.idbWrite(STORE_MEDIA, (store) => {
        for (const item of items) {
          store.put({ pk: this.pk(item.mediaKey), account: this.account, item } satisfies MediaRecord);
        }
      });
    }

    for (const item of items) {
      this.memMedia.set(this.pk(item.mediaKey), { ...item });
    }
  }

  async getAllMedia(): Promise<MediaItem[]> {
    await this.ensureInit();
    if (this.useIdb) {
      if (this.idbMediaCache === null) {
        const gen = this.mediaCacheGen;
        const records = await this.idbGetAllByAccount<MediaRecord>(STORE_MEDIA);
        const items = records.map((r) => r.item);
        if (gen === this.mediaCacheGen && this.useIdb) {
          this.idbMediaCache = items;
        }
        return [...items];
      }
      return [...this.idbMediaCache];
    }
    return [...this.memMedia.values()];
  }

  async deleteMediaKeys(mediaKeys: string[]): Promise<void> {
    if (mediaKeys.length === 0) return;
    await this.ensureInit();
    this.mediaCacheGen++;
    this.idbMediaCache = null;

    if (this.useIdb) {
      return this.idbWrite(STORE_MEDIA, (store) => {
        for (const key of mediaKeys) store.delete(this.pk(key));
      });
    }

    for (const key of mediaKeys) {
      this.memMedia.delete(this.pk(key));
    }
  }

  async putAlbums(albums: Album[], options?: { replace?: boolean }): Promise<void> {
    await this.ensureInit();
    const replace = options?.replace === true;

    if (this.useIdb) {
      return this.idbWrite(STORE_ALBUMS, async (store) => {
        if (replace) {
          const existingKeys = await idbRequestToPromise(
            store.index(ACCOUNT_INDEX).getAllKeys(IDBKeyRange.only(this.account))
          );
          for (const key of existingKeys) store.delete(key);
        }
        for (const album of albums) {
          store.put({ pk: this.pk(album.mediaKey), account: this.account, album } satisfies AlbumRecord);
        }
      });
    }

    if (replace) this.memAlbums.clear();
    for (const album of albums) {
      this.memAlbums.set(this.pk(album.mediaKey), cloneValue(album));
    }
  }

  async getAlbums(): Promise<Album[]> {
    await this.ensureInit();
    if (this.useIdb) {
      const records = await this.idbGetAllByAccount<AlbumRecord>(STORE_ALBUMS);
      return records.map((r) => r.album);
    }
    return [...this.memAlbums.values()].map(cloneValue);
  }

  async getHashBatch(dedupKeys: string[]): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    if (dedupKeys.length === 0) return result;
    await this.ensureInit();

    const uniqueKeys = new Set<string>();
    for (const key of dedupKeys) {
      if (key) uniqueKeys.add(key);
    }
    if (uniqueKeys.size === 0) return result;

    if (this.useIdb) {
      // For very large lookups, a single account-indexed scan avoids creating
      // tens of thousands of individual IDBRequest wrappers.
      if (uniqueKeys.size > 1000) {
        const records = await this.idbGetAllByAccount<HashRecord>(STORE_HASHES);
        for (const rec of records) {
          if (uniqueKeys.has(rec.dedupKey)) {
            result.set(rec.dedupKey, rec.hashHex);
          }
        }
        return result;
      }

      const tx = this.db!.transaction(STORE_HASHES, 'readonly');
      const store = tx.objectStore(STORE_HASHES);
      await Promise.all(
        [...uniqueKeys].map(async (dedupKey) => {
          const rec = (await idbRequestToPromise(store.get(this.pk(dedupKey)))) as
            | HashRecord
            | undefined;
          if (rec && typeof rec.hashHex === 'string') {
            result.set(dedupKey, rec.hashHex);
          }
        })
      );
      return result;
    }

    for (const dedupKey of uniqueKeys) {
      const hashHex = this.memHashes.get(this.pk(dedupKey));
      if (hashHex !== undefined) {
        result.set(dedupKey, hashHex);
      }
    }
    return result;
  }

  async putHashBatch(entries: Array<{ dedupKey: string; hashHex: string }>): Promise<void> {
    if (entries.length === 0) return;
    await this.ensureInit();

    if (this.useIdb) {
      return this.idbWrite(STORE_HASHES, (store) => {
        for (const entry of entries) {
          if (!entry.dedupKey) continue;
          store.put({
            pk: this.pk(entry.dedupKey),
            account: this.account,
            dedupKey: entry.dedupKey,
            hashHex: entry.hashHex,
          } satisfies HashRecord);
        }
      });
    }

    for (const entry of entries) {
      if (!entry.dedupKey) continue;
      this.memHashes.set(this.pk(entry.dedupKey), entry.hashHex);
    }
  }

  async saveCheckpoint(cp: JobCheckpoint): Promise<void> {
    await this.ensureInit();
    if (this.useIdb) {
      return this.idbWrite(STORE_CHECKPOINTS, (store) => {
        store.put({ pk: this.pk(cp.id), account: this.account, checkpoint: cp } satisfies CheckpointRecord);
      });
    }
    this.memCheckpoints.set(this.pk(cp.id), cloneValue(cp));
  }

  async getCheckpoint(id: string): Promise<JobCheckpoint | null> {
    await this.ensureInit();
    if (this.useIdb) {
      const rec = await this.idbGet<CheckpointRecord>(STORE_CHECKPOINTS, id);
      return rec ? rec.checkpoint : null;
    }
    const cp = this.memCheckpoints.get(this.pk(id));
    return cp ? cloneValue(cp) : null;
  }

  async listCheckpoints(): Promise<JobCheckpoint[]> {
    await this.ensureInit();
    const checkpoints = this.useIdb
      ? (await this.idbGetAllByAccount<CheckpointRecord>(STORE_CHECKPOINTS)).map((r) => r.checkpoint)
      : [...this.memCheckpoints.values()].map(cloneValue);
    checkpoints.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    return checkpoints;
  }

  async deleteCheckpoint(id: string): Promise<void> {
    await this.ensureInit();
    if (this.useIdb) {
      return this.idbWrite(STORE_CHECKPOINTS, (store) => {
        store.delete(this.pk(id));
      });
    }
    this.memCheckpoints.delete(this.pk(id));
  }

  async setMeta(key: string, value: unknown): Promise<void> {
    await this.ensureInit();
    if (this.useIdb) {
      return this.idbWrite(STORE_META, (store) => {
        store.put({ pk: this.pk(key), account: this.account, key, value } satisfies MetaRecord);
      });
    }
    this.memMeta.set(this.pk(key), cloneValue(value));
  }

  async getMeta<T>(key: string): Promise<T | null> {
    await this.ensureInit();
    if (this.useIdb) {
      const rec = await this.idbGet<MetaRecord>(STORE_META, key);
      return rec === undefined || rec.value === undefined ? null : (rec.value as T);
    }
    const val = this.memMeta.get(this.pk(key));
    return val === undefined ? null : (cloneValue(val) as T);
  }

  async getStats(): Promise<IndexStats> {
    await this.ensureInit();

    let mediaItems: MediaItem[];
    let albumCount: number;
    let hashCount: number;
    let lastFullSyncAt: number | null = null;
    let lastDeltaSyncAt: number | null = null;

    if (this.useIdb) {
      const gen = this.mediaCacheGen;
      const tx = this.db!.transaction(
        [STORE_MEDIA, STORE_ALBUMS, STORE_HASHES, STORE_META],
        'readonly'
      );
      const accountRange = IDBKeyRange.only(this.account);
      const [mediaRecords, albumsCnt, hashesCnt, fullSyncRec, deltaSyncRec] = await Promise.all([
        idbRequestToPromise(
          tx.objectStore(STORE_MEDIA).index(ACCOUNT_INDEX).getAll(accountRange)
        ) as Promise<MediaRecord[]>,
        idbRequestToPromise(
          tx.objectStore(STORE_ALBUMS).index(ACCOUNT_INDEX).count(accountRange)
        ),
        idbRequestToPromise(
          tx.objectStore(STORE_HASHES).index(ACCOUNT_INDEX).count(accountRange)
        ),
        idbRequestToPromise(
          tx.objectStore(STORE_META).get(this.pk('lastFullSyncAt'))
        ) as Promise<MetaRecord | undefined>,
        idbRequestToPromise(
          tx.objectStore(STORE_META).get(this.pk('lastDeltaSyncAt'))
        ) as Promise<MetaRecord | undefined>,
      ]);

      mediaItems = mediaRecords.map((r) => r.item);
      if (gen === this.mediaCacheGen && this.useIdb) {
        this.idbMediaCache = mediaItems;
      }
      albumCount = albumsCnt;
      hashCount = hashesCnt;
      lastFullSyncAt = typeof fullSyncRec?.value === 'number' ? fullSyncRec.value : null;
      lastDeltaSyncAt = typeof deltaSyncRec?.value === 'number' ? deltaSyncRec.value : null;
    } else {
      mediaItems = [...this.memMedia.values()];
      albumCount = this.memAlbums.size;
      hashCount = this.memHashes.size;
      const fullVal = this.memMeta.get(this.pk('lastFullSyncAt'));
      const deltaVal = this.memMeta.get(this.pk('lastDeltaSyncAt'));
      lastFullSyncAt = typeof fullVal === 'number' ? fullVal : null;
      lastDeltaSyncAt = typeof deltaVal === 'number' ? deltaVal : null;
    }

    let enrichedCount = 0;
    let newestTimestamp: number | null = null;
    let oldestTimestamp: number | null = null;

    for (const item of mediaItems) {
      if (typeof item.enrichedAt === 'number' && item.enrichedAt > 0) {
        enrichedCount++;
      }
      if (typeof item.timestamp === 'number' && Number.isFinite(item.timestamp)) {
        if (newestTimestamp === null || item.timestamp > newestTimestamp) {
          newestTimestamp = item.timestamp;
        }
        if (oldestTimestamp === null || item.timestamp < oldestTimestamp) {
          oldestTimestamp = item.timestamp;
        }
      }
    }

    return {
      account: this.account,
      mediaCount: mediaItems.length,
      enrichedCount,
      albumCount,
      hashCount,
      lastFullSyncAt,
      lastDeltaSyncAt,
      newestTimestamp,
      oldestTimestamp,
      storageBackend: this.activeBackend,
    };
  }

  async clearAccount(): Promise<void> {
    await this.ensureInit();
    this.mediaCacheGen++;
    this.idbMediaCache = null;

    if (this.useIdb) {
      const tx = this.db!.transaction([...ALL_STORES], 'readwrite');
      // Register transaction listeners BEFORE awaiting requests to prevent completion/abort hang races.
      const done = txDone(tx);
      const accountRange = IDBKeyRange.only(this.account);

      try {
        await Promise.all(
          ALL_STORES.map(async (storeName) => {
            const store = tx.objectStore(storeName);
            const keys = await idbRequestToPromise(store.index(ACCOUNT_INDEX).getAllKeys(accountRange));
            for (const key of keys) store.delete(key);
          })
        );
      } catch (err) {
        try {
          tx.abort();
        } catch {
          // Ignore abort error if transaction already inactive
        }
        done.catch(() => undefined);
        throw err;
      }

      await done;
      return;
    }

    this.memMedia.clear();
    this.memAlbums.clear();
    this.memHashes.clear();
    this.memCheckpoints.clear();
    this.memMeta.clear();
  }

  close(): void {
    if (this.db) {
      try {
        this.db.close();
      } catch {
        // Ignore close failure
      }
      this.db = null;
    }
    this.initialized = false;
    this.initPromise = null;
    this.mediaCacheGen++;
    this.idbMediaCache = null;
  }
}
