import { ColumnarMediaIndex } from '../engine/columnar-index';
import type { Album, IndexStats, JobCheckpoint, MediaItem } from '../types';

const DEFAULT_DB_NAME = 'gptb_index_v1';
const DB_VERSION = 2;
const ACCOUNT_INDEX = 'by_account';
const MEDIA_CHUNK_SIZE = 2048;
const HASH_CHUNK_SIZE = 4096;
const ALL_STORES = ['media', 'media_chunks', 'albums', 'hashes', 'hash_chunks', 'checkpoints', 'meta'] as const;
type StoreName = (typeof ALL_STORES)[number];

interface StoredRecord<T = unknown> {
  pk: string; account: string; value?: T; item?: MediaItem; items?: MediaItem[];
  chunkId?: number; album?: Album; checkpoint?: JobCheckpoint;
  dedupKey?: string; hashHex?: string; entries?: Record<string, string>; key?: string;
}

export interface LibraryIndexStoreOptions { dbName?: string; forceMemory?: boolean; }

const reqP = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });

const txDone = (tx: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });

function cloneValue<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    try { return structuredClone(value); } catch { /* shallow fallback */ }
  }
  if (value !== null && typeof value === 'object') {
    return Array.isArray(value) ? ([...value] as unknown as T) : ({ ...value } as T);
  }
  return value;
}

/** Per-account page-packed IndexedDB v2 index with automatic memory fallback and columnar cache. */
export class LibraryIndexStore {
  private readonly account: string;
  private readonly dbName: string;
  private readonly forceMemory: boolean;
  private db: IDBDatabase | null = null;
  private activeBackend: 'indexeddb' | 'memory' = 'memory';
  private initialized = false;
  private initPromise: Promise<void> | null = null;

  private mediaMap: Map<string, MediaItem> | null = null;
  private mediaCacheGen = 0;
  private mediaLoadPromise: Promise<Map<string, MediaItem>> | null = null;
  private mediaChunks = new Map<number, MediaItem[]>();
  private mediaLoc = new Map<string, { cid: number; idx: number }>();
  private nextMediaChunkId = 0;
  private legacyMediaKeys = new Set<string>();
  private columnarCache: ColumnarMediaIndex | null = null;

  private hashMap: Map<string, string> | null = null;
  private hashCacheGen = 0;
  private hashLoadPromise: Promise<Map<string, string>> | null = null;
  private hashChunks = new Map<number, Record<string, string>>();
  private hashChunkSizes = new Map<number, number>();
  private hashLoc = new Map<string, number>();
  private nextHashChunkId = 0;
  private legacyHashKeys = new Set<string>();

  private readonly mem: Record<'media' | 'albums' | 'hashes' | 'checkpoints' | 'meta', Map<string, unknown>> = {
    media: new Map(), albums: new Map(), hashes: new Map(), checkpoints: new Map(), meta: new Map(),
  };

  constructor(account: string, options?: LibraryIndexStoreOptions) {
    this.account = account || 'default';
    this.dbName = options?.dbName ?? DEFAULT_DB_NAME;
    this.forceMemory = options?.forceMemory === true;
  }

  get backend(): 'indexeddb' | 'memory' { return this.activeBackend; }
  private pk(key: string): string { return `${this.account}::${key}`; }
  private get useIdb(): boolean { return this.db !== null && this.activeBackend === 'indexeddb'; }

  private resetCaches(): void {
    this.mediaCacheGen++;
    this.hashCacheGen++;
    this.mediaMap = null;
    this.mediaLoadPromise = null;
    this.mediaChunks.clear();
    this.mediaLoc.clear();
    this.legacyMediaKeys.clear();
    this.nextMediaChunkId = 0;
    this.columnarCache = null;
    this.hashMap = null;
    this.hashLoadPromise = null;
    this.hashChunks.clear();
    this.hashChunkSizes.clear();
    this.hashLoc.clear();
    this.legacyHashKeys.clear();
    this.nextHashChunkId = 0;
  }

  private async abortTx(tx: IDBTransaction, done: Promise<void>, fn: () => Promise<void> | void): Promise<void> {
    try { await fn(); } catch (err) { try { tx.abort(); } catch { /* ignore */ } done.catch(() => undefined); throw err; }
    await done;
  }

  private async idbWrite(stores: StoreName | StoreName[], fn: (tx: IDBTransaction) => void | Promise<void>): Promise<void> {
    const tx = this.db!.transaction(stores, 'readwrite');
    await this.abortTx(tx, txDone(tx), () => fn(tx));
  }

  private readChunkAndLegacy(chunkStore: StoreName, legacyStore: StoreName): Promise<[StoredRecord[], StoredRecord[]]> {
    const tx = this.db!.transaction([chunkStore, legacyStore], 'readonly');
    const range = IDBKeyRange.only(this.account);
    return Promise.all([
      reqP(tx.objectStore(chunkStore).index(ACCOUNT_INDEX).getAll(range)) as Promise<StoredRecord[]>,
      reqP(tx.objectStore(legacyStore).index(ACCOUNT_INDEX).getAll(range)) as Promise<StoredRecord[]>,
    ]).then(([c, l]) => [c.sort((a, b) => (a.chunkId ?? 0) - (b.chunkId ?? 0)), l]);
  }

  private idbAll<R>(storeName: StoreName): Promise<R[]> {
    return reqP(
      this.db!.transaction(storeName, 'readonly').objectStore(storeName).index(ACCOUNT_INDEX).getAll(IDBKeyRange.only(this.account))
    ) as Promise<R[]>;
  }

  private idbGet<R>(storeName: StoreName, key: string): Promise<R | undefined> {
    return reqP(this.db!.transaction(storeName, 'readonly').objectStore(storeName).get(this.pk(key))) as Promise<R | undefined>;
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;
    this.initPromise = this.openDatabase().finally(() => { this.initPromise = null; });
    return this.initPromise;
  }

  private async ensureInit(): Promise<void> { if (!this.initialized) await this.init(); }

  private async openDatabase(): Promise<void> {
    const idbFactory = !this.forceMemory && typeof globalThis !== 'undefined'
      ? (globalThis as unknown as { indexedDB?: IDBFactory }).indexedDB
      : undefined;

    if (!idbFactory || typeof idbFactory.open !== 'function') {
      this.db = null; this.activeBackend = 'memory'; this.initialized = true;
      return;
    }

    try {
      const db = await new Promise<IDBDatabase | null>((resolve) => {
        let settled = false;
        const finish = (res: IDBDatabase | null): void => { if (!settled) { settled = true; resolve(res); } };
        let req: IDBOpenDBRequest;
        try { req = idbFactory.open(this.dbName, DB_VERSION); } catch { finish(null); return; }

        req.onupgradeneeded = () => {
          for (const name of ALL_STORES) {
            const store = req.result.objectStoreNames.contains(name)
              ? req.transaction!.objectStore(name)
              : req.result.createObjectStore(name, { keyPath: 'pk' });
            if (!store.indexNames.contains(ACCOUNT_INDEX)) store.createIndex(ACCOUNT_INDEX, 'account', { unique: false });
          }
        };
        req.onsuccess = () => {
          const opened = req.result;
          if (settled) { try { opened.close(); } catch { /* ignore */ } return; }
          const invalidateConnection = (): void => {
            if (this.db === opened) { this.db = null; this.activeBackend = 'memory'; this.resetCaches(); }
          };
          opened.onversionchange = () => {
            try { opened.close(); } catch { /* ignore */ }
            invalidateConnection();
          };
          opened.onclose = invalidateConnection;
          finish(opened);
        };
        req.onerror = () => finish(null);
        req.onblocked = () => finish(null);
      });
      this.db = db;
      this.activeBackend = db ? 'indexeddb' : 'memory';
    } catch {
      this.db = null;
      this.activeBackend = 'memory';
    }
    this.initialized = true;
  }

  private async loadCached<T>(
    getMap: () => T | null, getPromise: () => Promise<T> | null, setPromise: (p: Promise<T> | null) => void, load: () => Promise<T>
  ): Promise<T> {
    while (true) {
      const cached = getMap();
      if (cached) return cached;
      const inflight = getPromise();
      if (inflight) {
        const res = await inflight;
        const after = getMap();
        if (after) return after;
        if (!this.useIdb) return res;
        continue;
      }
      const p = load().finally(() => { if (getPromise() === p) setPromise(null); });
      setPromise(p);
      return p;
    }
  }

  private ensureMediaLoaded(): Promise<Map<string, MediaItem>> {
    return this.loadCached(() => this.mediaMap, () => this.mediaLoadPromise, (p) => { this.mediaLoadPromise = p; }, async () => {
      const gen = this.mediaCacheGen;
      const map = new Map<string, MediaItem>(), chunks = new Map<number, MediaItem[]>(), loc = new Map<string, { cid: number; idx: number }>(), legacy = new Set<string>();
      let nextCid = 0;
      if (this.useIdb) {
        const [chunkRecs, legacyRecs] = await this.readChunkAndLegacy('media_chunks', 'media');
        for (const rec of chunkRecs) {
          const cid = rec.chunkId ?? nextCid, arr = rec.items ?? [];
          chunks.set(cid, arr);
          if (cid >= nextCid) nextCid = cid + 1;
          for (let idx = 0; idx < arr.length; idx++) { const it = arr[idx]; map.set(it.mediaKey, it); loc.set(it.mediaKey, { cid, idx }); }
        }
        for (const rec of legacyRecs) if (rec.item) { legacy.add(rec.item.mediaKey); if (!map.has(rec.item.mediaKey)) map.set(rec.item.mediaKey, rec.item); }
      } else {
        for (const it of this.mem.media.values() as IterableIterator<MediaItem>) map.set(it.mediaKey, it);
      }
      if (gen === this.mediaCacheGen && this.useIdb) {
        this.mediaChunks = chunks; this.mediaLoc = loc; this.legacyMediaKeys = legacy; this.nextMediaChunkId = nextCid; this.mediaMap = map;
      }
      return map;
    });
  }

  private ensureHashesLoaded(): Promise<Map<string, string>> {
    return this.loadCached(() => this.hashMap, () => this.hashLoadPromise, (p) => { this.hashLoadPromise = p; }, async () => {
      const gen = this.hashCacheGen;
      const map = new Map<string, string>(), chunks = new Map<number, Record<string, string>>(), sizes = new Map<number, number>(), loc = new Map<string, number>(), legacy = new Set<string>();
      let nextCid = 0;
      if (this.useIdb) {
        const [chunkRecs, legacyRecs] = await this.readChunkAndLegacy('hash_chunks', 'hashes');
        for (const rec of chunkRecs) {
          const cid = rec.chunkId ?? nextCid, entries = rec.entries ? { ...rec.entries } : {}, keys = Object.keys(entries);
          chunks.set(cid, entries); sizes.set(cid, keys.length);
          if (cid >= nextCid) nextCid = cid + 1;
          for (const k of keys) { map.set(k, entries[k]); loc.set(k, cid); }
        }
        for (const rec of legacyRecs) if (rec.dedupKey && rec.hashHex) { legacy.add(rec.dedupKey); if (!map.has(rec.dedupKey)) map.set(rec.dedupKey, rec.hashHex); }
      } else {
        for (const [pk, hex] of this.mem.hashes) map.set(pk.slice(this.account.length + 2), hex as string);
      }
      if (gen === this.hashCacheGen && this.useIdb) {
        this.hashChunks = chunks; this.hashChunkSizes = sizes; this.hashLoc = loc; this.legacyHashKeys = legacy; this.nextHashChunkId = nextCid; this.hashMap = map;
      }
      return map;
    });
  }

  async putMediaBatch(items: MediaItem[]): Promise<void> {
    if (items.length === 0) return;
    await this.ensureInit();
    this.columnarCache = null;

    if (!this.useIdb) {
      this.mediaCacheGen++;
      this.mediaMap = null;
      for (const item of items) this.mem.media.set(this.pk(item.mediaKey), { ...item });
      return;
    }

    const map = await this.ensureMediaLoaded();
    this.mediaCacheGen++;
    const dirtyCids = new Set<number>();
    let tailCid = -1;
    for (const [cid, arr] of this.mediaChunks) {
      if (arr.length < MEDIA_CHUNK_SIZE) { tailCid = cid; break; }
    }

    for (const item of items) {
      const copy = { ...item };
      map.set(copy.mediaKey, copy);
      const loc = this.mediaLoc.get(copy.mediaKey);
      if (loc) {
        this.mediaChunks.get(loc.cid)![loc.idx] = copy;
        dirtyCids.add(loc.cid);
      } else {
        if (tailCid === -1 || this.mediaChunks.get(tailCid)!.length >= MEDIA_CHUNK_SIZE) {
          tailCid = this.nextMediaChunkId++;
          this.mediaChunks.set(tailCid, []);
        }
        const arr = this.mediaChunks.get(tailCid)!;
        this.mediaLoc.set(copy.mediaKey, { cid: tailCid, idx: arr.length });
        arr.push(copy);
        dirtyCids.add(tailCid);
      }
    }

    await this.idbWrite('media_chunks', (tx) => {
      const s = tx.objectStore('media_chunks');
      for (const cid of dirtyCids) {
        s.put({ pk: this.pk(`c_${cid}`), account: this.account, chunkId: cid, items: this.mediaChunks.get(cid)! });
      }
    });
  }

  async getAllMedia(): Promise<MediaItem[]> {
    await this.ensureInit();
    if (this.useIdb) return Array.from((await this.ensureMediaLoaded()).values());
    return [...(this.mem.media.values() as IterableIterator<MediaItem>)];
  }

  async getColumnarIndex(): Promise<ColumnarMediaIndex> {
    await this.ensureInit();
    if (!this.columnarCache) this.columnarCache = ColumnarMediaIndex.build(await this.getAllMedia());
    return this.columnarCache;
  }

  async deleteMediaKeys(mediaKeys: string[]): Promise<void> {
    if (mediaKeys.length === 0) return;
    await this.ensureInit();
    this.columnarCache = null;

    if (!this.useIdb) {
      this.mediaCacheGen++;
      this.mediaMap = null;
      for (const k of mediaKeys) this.mem.media.delete(this.pk(k));
      return;
    }

    const map = await this.ensureMediaLoaded();
    this.mediaCacheGen++;
    const dirtyCids = new Set<number>();
    const legacyDeletes: string[] = [];

    for (const k of mediaKeys) {
      map.delete(k);
      const loc = this.mediaLoc.get(k);
      if (loc) {
        const arr = this.mediaChunks.get(loc.cid)!;
        const lastIdx = arr.length - 1;
        if (loc.idx !== lastIdx) {
          const moved = arr[lastIdx];
          arr[loc.idx] = moved;
          this.mediaLoc.set(moved.mediaKey, { cid: loc.cid, idx: loc.idx });
        }
        arr.pop();
        this.mediaLoc.delete(k);
        dirtyCids.add(loc.cid);
      }
      if (this.legacyMediaKeys.delete(k)) legacyDeletes.push(this.pk(k));
    }

    if (dirtyCids.size === 0 && legacyDeletes.length === 0) return;
    const stores: StoreName[] = dirtyCids.size > 0
      ? (legacyDeletes.length > 0 ? ['media_chunks', 'media'] : ['media_chunks'])
      : ['media'];

    await this.idbWrite(stores, (tx) => {
      if (dirtyCids.size > 0) {
        const cs = tx.objectStore('media_chunks');
        for (const cid of dirtyCids) {
          const arr = this.mediaChunks.get(cid)!;
          if (arr.length === 0) { this.mediaChunks.delete(cid); cs.delete(this.pk(`c_${cid}`)); }
          else cs.put({ pk: this.pk(`c_${cid}`), account: this.account, chunkId: cid, items: arr });
        }
      }
      if (legacyDeletes.length > 0) {
        const ms = tx.objectStore('media');
        for (const lpk of legacyDeletes) ms.delete(lpk);
      }
    });
  }

  async putAlbums(albums: Album[], options?: { replace?: boolean }): Promise<void> {
    await this.ensureInit();
    const replace = options?.replace === true;
    if (this.useIdb) {
      return this.idbWrite('albums', async (tx) => {
        const s = tx.objectStore('albums');
        if (replace) {
          for (const key of await reqP(s.index(ACCOUNT_INDEX).getAllKeys(IDBKeyRange.only(this.account)))) s.delete(key);
        }
        for (const album of albums) s.put({ pk: this.pk(album.mediaKey), account: this.account, album });
      });
    }
    if (replace) this.mem.albums.clear();
    for (const album of albums) this.mem.albums.set(this.pk(album.mediaKey), cloneValue(album));
  }

  async getAlbums(): Promise<Album[]> {
    await this.ensureInit();
    if (this.useIdb) return (await this.idbAll<StoredRecord>('albums')).map((r) => r.album!);
    return [...(this.mem.albums.values() as IterableIterator<Album>)].map(cloneValue);
  }

  async getHashBatch(dedupKeys: string[]): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    const uniqueKeys = new Set(dedupKeys.filter(Boolean));
    if (uniqueKeys.size === 0) return result;
    await this.ensureInit();

    if (this.useIdb) {
      const map = await this.ensureHashesLoaded();
      for (const k of uniqueKeys) {
        const hex = map.get(k);
        if (hex !== undefined) result.set(k, hex);
      }
      return result;
    }

    for (const k of uniqueKeys) {
      const hex = this.mem.hashes.get(this.pk(k)) as string | undefined;
      if (hex !== undefined) result.set(k, hex);
    }
    return result;
  }

  async putHashBatch(entries: Array<{ dedupKey: string; hashHex: string }>): Promise<void> {
    if (entries.length === 0) return;
    await this.ensureInit();

    if (!this.useIdb) {
      this.hashCacheGen++;
      this.hashMap = null;
      for (const e of entries) if (e.dedupKey) this.mem.hashes.set(this.pk(e.dedupKey), e.hashHex);
      return;
    }

    const map = await this.ensureHashesLoaded();
    this.hashCacheGen++;
    const dirtyCids = new Set<number>();
    let tailCid = -1;
    for (const [cid, cnt] of this.hashChunkSizes) {
      if (cnt < HASH_CHUNK_SIZE) { tailCid = cid; break; }
    }

    for (const e of entries) {
      if (!e.dedupKey) continue;
      map.set(e.dedupKey, e.hashHex);
      const existingCid = this.hashLoc.get(e.dedupKey);
      if (existingCid !== undefined) {
        this.hashChunks.get(existingCid)![e.dedupKey] = e.hashHex;
        dirtyCids.add(existingCid);
      } else {
        if (tailCid === -1 || (this.hashChunkSizes.get(tailCid) ?? 0) >= HASH_CHUNK_SIZE) {
          tailCid = this.nextHashChunkId++;
          this.hashChunks.set(tailCid, {});
          this.hashChunkSizes.set(tailCid, 0);
        }
        this.hashChunks.get(tailCid)![e.dedupKey] = e.hashHex;
        this.hashChunkSizes.set(tailCid, (this.hashChunkSizes.get(tailCid) ?? 0) + 1);
        this.hashLoc.set(e.dedupKey, tailCid);
        dirtyCids.add(tailCid);
      }
    }

    if (dirtyCids.size === 0) return;
    await this.idbWrite('hash_chunks', (tx) => {
      const s = tx.objectStore('hash_chunks');
      for (const cid of dirtyCids) {
        s.put({ pk: this.pk(`h_${cid}`), account: this.account, chunkId: cid, entries: this.hashChunks.get(cid)! });
      }
    });
  }

  async saveCheckpoint(cp: JobCheckpoint): Promise<void> {
    await this.ensureInit();
    if (this.useIdb) {
      return this.idbWrite('checkpoints', (tx) => { tx.objectStore('checkpoints').put({ pk: this.pk(cp.id), account: this.account, checkpoint: cp }); });
    }
    this.mem.checkpoints.set(this.pk(cp.id), cloneValue(cp));
  }

  async getCheckpoint(id: string): Promise<JobCheckpoint | null> {
    await this.ensureInit();
    if (this.useIdb) return (await this.idbGet<StoredRecord>('checkpoints', id))?.checkpoint ?? null;
    const cp = this.mem.checkpoints.get(this.pk(id)) as JobCheckpoint | undefined;
    return cp ? cloneValue(cp) : null;
  }

  async listCheckpoints(): Promise<JobCheckpoint[]> {
    await this.ensureInit();
    const list = this.useIdb
      ? (await this.idbAll<StoredRecord>('checkpoints')).map((r) => r.checkpoint!)
      : [...(this.mem.checkpoints.values() as IterableIterator<JobCheckpoint>)].map(cloneValue);
    return list.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  }

  async deleteCheckpoint(id: string): Promise<void> {
    await this.ensureInit();
    if (this.useIdb) return this.idbWrite('checkpoints', (tx) => { tx.objectStore('checkpoints').delete(this.pk(id)); });
    this.mem.checkpoints.delete(this.pk(id));
  }

  async setMeta(key: string, value: unknown): Promise<void> {
    await this.ensureInit();
    if (this.useIdb) {
      return this.idbWrite('meta', (tx) => { tx.objectStore('meta').put({ pk: this.pk(key), account: this.account, key, value }); });
    }
    this.mem.meta.set(this.pk(key), cloneValue(value));
  }

  async getMeta<T>(key: string): Promise<T | null> {
    await this.ensureInit();
    if (this.useIdb) {
      const rec = await this.idbGet<StoredRecord<T>>('meta', key);
      return rec === undefined || rec.value === undefined ? null : rec.value;
    }
    const val = this.mem.meta.get(this.pk(key));
    return val === undefined ? null : (cloneValue(val) as T);
  }

  async listIndexedAccounts(): Promise<string[]> {
    await this.ensureInit();
    if (!this.useIdb) return this.mem.media.size > 0 ? [this.account] : [];
    const accounts = new Set<string>();
    const scanIndex = (store: IDBObjectStore): Promise<void> =>
      new Promise((resolve, reject) => {
        const req = store.index(ACCOUNT_INDEX).openKeyCursor();
        req.onsuccess = () => {
          const cur = req.result;
          if (!cur) { resolve(); return; }
          if (typeof cur.key === 'string' && cur.key) accounts.add(cur.key);
          cur.continue();
        };
        req.onerror = () => reject(req.error ?? new Error('Failed scanning indexed accounts'));
      });
    const tx = this.db!.transaction(['media_chunks', 'media'], 'readonly');
    await Promise.all([scanIndex(tx.objectStore('media_chunks')), scanIndex(tx.objectStore('media'))]);
    return Array.from(accounts).sort();
  }

  async getStats(): Promise<IndexStats> {
    await this.ensureInit();
    let mediaItems: MediaItem[], albumCount: number, hashCount: number;
    let lastFullSyncAt: number | null = null, lastDeltaSyncAt: number | null = null;

    if (this.useIdb) {
      const [mediaMap, hashMap] = await Promise.all([this.ensureMediaLoaded(), this.ensureHashesLoaded()]);
      const tx = this.db!.transaction(['albums', 'meta'], 'readonly');
      const range = IDBKeyRange.only(this.account);
      const [aCnt, fullRec, deltaRec] = await Promise.all([
        reqP(tx.objectStore('albums').index(ACCOUNT_INDEX).count(range)),
        reqP(tx.objectStore('meta').get(this.pk('lastFullSyncAt'))) as Promise<StoredRecord | undefined>,
        reqP(tx.objectStore('meta').get(this.pk('lastDeltaSyncAt'))) as Promise<StoredRecord | undefined>,
      ]);
      mediaItems = Array.from(mediaMap.values());
      albumCount = aCnt;
      hashCount = hashMap.size;
      lastFullSyncAt = typeof fullRec?.value === 'number' ? fullRec.value : null;
      lastDeltaSyncAt = typeof deltaRec?.value === 'number' ? deltaRec.value : null;
    } else {
      mediaItems = [...(this.mem.media.values() as IterableIterator<MediaItem>)];
      albumCount = this.mem.albums.size;
      hashCount = this.mem.hashes.size;
      const fv = this.mem.meta.get(this.pk('lastFullSyncAt'));
      const dv = this.mem.meta.get(this.pk('lastDeltaSyncAt'));
      lastFullSyncAt = typeof fv === 'number' ? fv : null;
      lastDeltaSyncAt = typeof dv === 'number' ? dv : null;
    }

    let enrichedCount = 0;
    let newestTimestamp: number | null = null;
    let oldestTimestamp: number | null = null;
    for (const item of mediaItems) {
      if (typeof item.enrichedAt === 'number' && item.enrichedAt > 0) enrichedCount++;
      if (typeof item.timestamp === 'number' && Number.isFinite(item.timestamp)) {
        if (newestTimestamp === null || item.timestamp > newestTimestamp) newestTimestamp = item.timestamp;
        if (oldestTimestamp === null || item.timestamp < oldestTimestamp) oldestTimestamp = item.timestamp;
      }
    }

    return {
      account: this.account, mediaCount: mediaItems.length, enrichedCount, albumCount, hashCount,
      lastFullSyncAt, lastDeltaSyncAt, newestTimestamp, oldestTimestamp, storageBackend: this.activeBackend,
    };
  }

  async clearAccount(): Promise<void> {
    await this.ensureInit();
    this.resetCaches();

    if (this.useIdb) {
      const tx = this.db!.transaction([...ALL_STORES], 'readwrite');
      const range = IDBKeyRange.only(this.account);
      await this.abortTx(tx, txDone(tx), async () => {
        await Promise.all(ALL_STORES.map(async (name) => {
          const s = tx.objectStore(name);
          for (const key of await reqP(s.index(ACCOUNT_INDEX).getAllKeys(range))) s.delete(key);
        }));
      });
      return;
    }
    for (const k of Object.keys(this.mem) as Array<keyof typeof this.mem>) this.mem[k].clear();
  }

  close(): void {
    if (this.db) { try { this.db.close(); } catch { /* ignore */ } this.db = null; }
    this.initialized = false;
    this.initPromise = null;
    this.resetCaches();
  }
}
