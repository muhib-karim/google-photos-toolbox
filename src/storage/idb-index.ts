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

  private isOwnPk(pk: string): boolean {
    return pk.startsWith(`${this.account}::`);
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
          opened.onversionchange = () => {
            try {
              opened.close();
            } catch {
              // Ignore close failure
            }
            if (this.db === opened) {
              this.db = null;
              this.activeBackend = 'memory';
            }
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

    if (this.db && this.activeBackend === 'indexeddb') {
      const tx = this.db.transaction(STORE_MEDIA, 'readwrite');
      const store = tx.objectStore(STORE_MEDIA);
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const record: MediaRecord = {
          pk: this.pk(item.mediaKey),
          account: this.account,
          item,
        };
        store.put(record);
      }
      await txDone(tx);
      return;
    }

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      this.memMedia.set(this.pk(item.mediaKey), cloneValue(item));
    }
  }

  async getAllMedia(): Promise<MediaItem[]> {
    await this.ensureInit();

    if (this.db && this.activeBackend === 'indexeddb') {
      const tx = this.db.transaction(STORE_MEDIA, 'readonly');
      const index = tx.objectStore(STORE_MEDIA).index(ACCOUNT_INDEX);
      const records = (await idbRequestToPromise(
        index.getAll(IDBKeyRange.only(this.account))
      )) as MediaRecord[];
      const result: MediaItem[] = new Array(records.length);
      for (let i = 0; i < records.length; i++) {
        result[i] = records[i].item;
      }
      return result;
    }

    const result: MediaItem[] = [];
    for (const [key, item] of this.memMedia) {
      if (this.isOwnPk(key)) {
        result.push(cloneValue(item));
      }
    }
    return result;
  }

  async deleteMediaKeys(mediaKeys: string[]): Promise<void> {
    if (mediaKeys.length === 0) return;
    await this.ensureInit();

    if (this.db && this.activeBackend === 'indexeddb') {
      const tx = this.db.transaction(STORE_MEDIA, 'readwrite');
      const store = tx.objectStore(STORE_MEDIA);
      for (let i = 0; i < mediaKeys.length; i++) {
        store.delete(this.pk(mediaKeys[i]));
      }
      await txDone(tx);
      return;
    }

    for (let i = 0; i < mediaKeys.length; i++) {
      this.memMedia.delete(this.pk(mediaKeys[i]));
    }
  }

  async putAlbums(albums: Album[], options?: { replace?: boolean }): Promise<void> {
    await this.ensureInit();
    const replace = options?.replace === true;

    if (this.db && this.activeBackend === 'indexeddb') {
      const tx = this.db.transaction(STORE_ALBUMS, 'readwrite');
      const store = tx.objectStore(STORE_ALBUMS);

      if (replace) {
        const index = store.index(ACCOUNT_INDEX);
        const existingKeys = await idbRequestToPromise(
          index.getAllKeys(IDBKeyRange.only(this.account))
        );
        for (let i = 0; i < existingKeys.length; i++) {
          store.delete(existingKeys[i]);
        }
      }

      for (let i = 0; i < albums.length; i++) {
        const album = albums[i];
        const record: AlbumRecord = {
          pk: this.pk(album.mediaKey),
          account: this.account,
          album,
        };
        store.put(record);
      }
      await txDone(tx);
      return;
    }

    if (replace) {
      for (const key of this.memAlbums.keys()) {
        if (this.isOwnPk(key)) {
          this.memAlbums.delete(key);
        }
      }
    }
    for (let i = 0; i < albums.length; i++) {
      const album = albums[i];
      this.memAlbums.set(this.pk(album.mediaKey), cloneValue(album));
    }
  }

  async getAlbums(): Promise<Album[]> {
    await this.ensureInit();

    if (this.db && this.activeBackend === 'indexeddb') {
      const tx = this.db.transaction(STORE_ALBUMS, 'readonly');
      const index = tx.objectStore(STORE_ALBUMS).index(ACCOUNT_INDEX);
      const records = (await idbRequestToPromise(
        index.getAll(IDBKeyRange.only(this.account))
      )) as AlbumRecord[];
      const result: Album[] = new Array(records.length);
      for (let i = 0; i < records.length; i++) {
        result[i] = records[i].album;
      }
      return result;
    }

    const result: Album[] = [];
    for (const [key, album] of this.memAlbums) {
      if (this.isOwnPk(key)) {
        result.push(cloneValue(album));
      }
    }
    return result;
  }

  async getHashBatch(dedupKeys: string[]): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    if (dedupKeys.length === 0) return result;
    await this.ensureInit();

    const uniqueKeys = new Set<string>();
    for (let i = 0; i < dedupKeys.length; i++) {
      const key = dedupKeys[i];
      if (key) uniqueKeys.add(key);
    }
    if (uniqueKeys.size === 0) return result;

    if (this.db && this.activeBackend === 'indexeddb') {
      const tx = this.db.transaction(STORE_HASHES, 'readonly');
      const store = tx.objectStore(STORE_HASHES);

      // For very large lookups, a single account-indexed scan avoids creating
      // tens of thousands of individual IDBRequest wrappers.
      if (uniqueKeys.size > 1000) {
        const index = store.index(ACCOUNT_INDEX);
        const records = (await idbRequestToPromise(
          index.getAll(IDBKeyRange.only(this.account))
        )) as HashRecord[];
        for (let i = 0; i < records.length; i++) {
          const rec = records[i];
          if (uniqueKeys.has(rec.dedupKey)) {
            result.set(rec.dedupKey, rec.hashHex);
          }
        }
        return result;
      }

      const promises: Array<Promise<void>> = [];
      for (const dedupKey of uniqueKeys) {
        const req = store.get(this.pk(dedupKey)) as IDBRequest<HashRecord | undefined>;
        promises.push(
          idbRequestToPromise(req).then((rec) => {
            if (rec && typeof rec.hashHex === 'string') {
              result.set(dedupKey, rec.hashHex);
            }
          })
        );
      }
      await Promise.all(promises);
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

    if (this.db && this.activeBackend === 'indexeddb') {
      const tx = this.db.transaction(STORE_HASHES, 'readwrite');
      const store = tx.objectStore(STORE_HASHES);
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        if (!entry.dedupKey) continue;
        const record: HashRecord = {
          pk: this.pk(entry.dedupKey),
          account: this.account,
          dedupKey: entry.dedupKey,
          hashHex: entry.hashHex,
        };
        store.put(record);
      }
      await txDone(tx);
      return;
    }

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!entry.dedupKey) continue;
      this.memHashes.set(this.pk(entry.dedupKey), entry.hashHex);
    }
  }

  async saveCheckpoint(cp: JobCheckpoint): Promise<void> {
    await this.ensureInit();

    if (this.db && this.activeBackend === 'indexeddb') {
      const tx = this.db.transaction(STORE_CHECKPOINTS, 'readwrite');
      const record: CheckpointRecord = {
        pk: this.pk(cp.id),
        account: this.account,
        checkpoint: cp,
      };
      tx.objectStore(STORE_CHECKPOINTS).put(record);
      await txDone(tx);
      return;
    }

    this.memCheckpoints.set(this.pk(cp.id), cloneValue(cp));
  }

  async getCheckpoint(id: string): Promise<JobCheckpoint | null> {
    await this.ensureInit();

    if (this.db && this.activeBackend === 'indexeddb') {
      const tx = this.db.transaction(STORE_CHECKPOINTS, 'readonly');
      const rec = (await idbRequestToPromise(
        tx.objectStore(STORE_CHECKPOINTS).get(this.pk(id))
      )) as CheckpointRecord | undefined;
      return rec ? rec.checkpoint : null;
    }

    const cp = this.memCheckpoints.get(this.pk(id));
    return cp ? cloneValue(cp) : null;
  }

  async listCheckpoints(): Promise<JobCheckpoint[]> {
    await this.ensureInit();

    let checkpoints: JobCheckpoint[];
    if (this.db && this.activeBackend === 'indexeddb') {
      const tx = this.db.transaction(STORE_CHECKPOINTS, 'readonly');
      const index = tx.objectStore(STORE_CHECKPOINTS).index(ACCOUNT_INDEX);
      const records = (await idbRequestToPromise(
        index.getAll(IDBKeyRange.only(this.account))
      )) as CheckpointRecord[];
      checkpoints = records.map((r) => r.checkpoint);
    } else {
      checkpoints = [];
      for (const [key, cp] of this.memCheckpoints) {
        if (this.isOwnPk(key)) {
          checkpoints.push(cloneValue(cp));
        }
      }
    }

    checkpoints.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    return checkpoints;
  }

  async deleteCheckpoint(id: string): Promise<void> {
    await this.ensureInit();

    if (this.db && this.activeBackend === 'indexeddb') {
      const tx = this.db.transaction(STORE_CHECKPOINTS, 'readwrite');
      tx.objectStore(STORE_CHECKPOINTS).delete(this.pk(id));
      await txDone(tx);
      return;
    }

    this.memCheckpoints.delete(this.pk(id));
  }

  async setMeta(key: string, value: unknown): Promise<void> {
    await this.ensureInit();

    if (this.db && this.activeBackend === 'indexeddb') {
      const tx = this.db.transaction(STORE_META, 'readwrite');
      const record: MetaRecord = {
        pk: this.pk(key),
        account: this.account,
        key,
        value,
      };
      tx.objectStore(STORE_META).put(record);
      await txDone(tx);
      return;
    }

    this.memMeta.set(this.pk(key), cloneValue(value));
  }

  async getMeta<T>(key: string): Promise<T | null> {
    await this.ensureInit();

    if (this.db && this.activeBackend === 'indexeddb') {
      const tx = this.db.transaction(STORE_META, 'readonly');
      const rec = (await idbRequestToPromise(
        tx.objectStore(STORE_META).get(this.pk(key))
      )) as MetaRecord | undefined;
      if (!rec || rec.value === undefined) return null;
      return rec.value as T;
    }

    const fullKey = this.pk(key);
    if (!this.memMeta.has(fullKey)) return null;
    const val = this.memMeta.get(fullKey);
    return val === undefined ? null : (cloneValue(val) as T);
  }

  async getStats(): Promise<IndexStats> {
    await this.ensureInit();

    let mediaItems: MediaItem[];
    let albumCount: number;
    let hashCount: number;
    let lastFullSyncAt: number | null = null;
    let lastDeltaSyncAt: number | null = null;

    if (this.db && this.activeBackend === 'indexeddb') {
      const tx = this.db.transaction(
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

      mediaItems = new Array(mediaRecords.length);
      for (let i = 0; i < mediaRecords.length; i++) {
        mediaItems[i] = mediaRecords[i].item;
      }
      albumCount = albumsCnt;
      hashCount = hashesCnt;
      lastFullSyncAt = typeof fullSyncRec?.value === 'number' ? fullSyncRec.value : null;
      lastDeltaSyncAt = typeof deltaSyncRec?.value === 'number' ? deltaSyncRec.value : null;
    } else {
      mediaItems = [];
      for (const [key, item] of this.memMedia) {
        if (this.isOwnPk(key)) mediaItems.push(item);
      }
      albumCount = 0;
      for (const key of this.memAlbums.keys()) {
        if (this.isOwnPk(key)) albumCount++;
      }
      hashCount = 0;
      for (const key of this.memHashes.keys()) {
        if (this.isOwnPk(key)) hashCount++;
      }
      const fullVal = this.memMeta.get(this.pk('lastFullSyncAt'));
      const deltaVal = this.memMeta.get(this.pk('lastDeltaSyncAt'));
      lastFullSyncAt = typeof fullVal === 'number' ? fullVal : null;
      lastDeltaSyncAt = typeof deltaVal === 'number' ? deltaVal : null;
    }

    let enrichedCount = 0;
    let newestTimestamp: number | null = null;
    let oldestTimestamp: number | null = null;

    for (let i = 0; i < mediaItems.length; i++) {
      const item = mediaItems[i];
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

    if (this.db && this.activeBackend === 'indexeddb') {
      const tx = this.db.transaction([...ALL_STORES], 'readwrite');
      const accountRange = IDBKeyRange.only(this.account);

      await Promise.all(
        ALL_STORES.map(async (storeName) => {
          const store = tx.objectStore(storeName);
          const keys = await idbRequestToPromise(store.index(ACCOUNT_INDEX).getAllKeys(accountRange));
          for (let i = 0; i < keys.length; i++) {
            store.delete(keys[i]);
          }
        })
      );

      await txDone(tx);
      return;
    }

    for (const key of this.memMedia.keys()) {
      if (this.isOwnPk(key)) this.memMedia.delete(key);
    }
    for (const key of this.memAlbums.keys()) {
      if (this.isOwnPk(key)) this.memAlbums.delete(key);
    }
    for (const key of this.memHashes.keys()) {
      if (this.isOwnPk(key)) this.memHashes.delete(key);
    }
    for (const key of this.memCheckpoints.keys()) {
      if (this.isOwnPk(key)) this.memCheckpoints.delete(key);
    }
    for (const key of this.memMeta.keys()) {
      if (this.isOwnPk(key)) this.memMeta.delete(key);
    }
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
  }
}
