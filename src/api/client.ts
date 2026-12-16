import type {
  AlbumItemsPage, AlbumsPage, BatchRpcResult, BulkMediaInfo, DownloadTokenCheck,
  ItemInfo, ItemInfoExt, LibraryGenericPage, LibraryTimelinePage, LinksPage,
  LockedFolderPage, PartnerSharedItemsPage, RemoteMatch, StorageQuota, TrashPage,
} from '../types';
import { AimdController } from './aimd';
import { BatchExecuteTransport } from './batchexecute';
import { parseRpcResponse } from './parser';
import { RPC_IDS } from './rpc-ids';

export interface PhotosApiClientOptions {
  transport?: BatchExecuteTransport;
  isTaskActive?: () => boolean;
  aimd?: AimdController;
}

export interface ItemInfoExtBatchEntry extends BatchRpcResult<ItemInfoExt> { mediaKey: string; }
export interface DescriptionBatchEntry extends BatchRpcResult { dedupKey: string; }

const EWgK9e_FIELD_MASK = Array.from({ length: 36 }, (_, i) => (i === 24 || i === 35 ? [] : null));
const first = (v: unknown): unknown => (Array.isArray(v) ? v[0] : undefined);
const R = RPC_IDS;

/** Strongly-typed Google Photos RPC client backed by BatchExecuteTransport & AIMD. */
export class PhotosApiClient {
  readonly transport: BatchExecuteTransport;
  readonly aimd: AimdController;

  constructor(options: PhotosApiClientOptions = {}) {
    this.aimd = options.aimd ?? options.transport?.aimd ?? new AimdController();
    this.transport =
      options.transport ?? new BatchExecuteTransport({ isTaskActive: options.isTaskActive, aimd: this.aimd });
  }

  private async callParsed<T>(rpcid: string, payload: unknown, parseResponse: boolean): Promise<T> {
    const res = await this.transport.request(rpcid, payload);
    return (parseResponse ? parseRpcResponse(res, rpcid) : res) as T;
  }

  getItemsByTakenDate(ts: number | null = null, src: string | null = null, pageId: string | null = null, pageSize = 500, parse = true): Promise<LibraryTimelinePage> {
    return this.callParsed(R.GET_ITEMS_BY_TAKEN_DATE, [pageId, ts, pageSize, null, 1, src === 'library' ? 1 : src === 'archive' ? 2 : 3], parse);
  }
  getItemsByUploadedDate(pageId: string | null = null, parse = true): Promise<LibraryGenericPage> {
    return this.callParsed(R.SEARCH, ['', [[4, 'ra', 0, 0]], pageId], parse);
  }
  search(query: string, pageId: string | null = null, parse = true): Promise<LibraryGenericPage> {
    return this.callParsed(R.SEARCH, [query, null, pageId], parse);
  }
  getRemoteMatchesByHash(hashes: string[], parse = true): Promise<RemoteMatch[]> {
    return this.callParsed(R.GET_REMOTE_MATCHES_BY_HASH, [hashes, null, 3, 0], parse);
  }
  getFavoriteItems(pageId: string | null = null, parse = true): Promise<LibraryGenericPage> {
    return this.callParsed(R.SEARCH, ['Favorites', [[5, '8', 0, 9]], pageId], parse);
  }
  getTrashItems(pageId: string | null = null, parse = true): Promise<TrashPage> {
    return this.callParsed(R.GET_TRASH_ITEMS, [pageId], parse);
  }
  getLockedFolderItems(pageId: string | null = null, parse = true): Promise<LockedFolderPage> {
    return this.callParsed(R.GET_LOCKED_FOLDER_ITEMS, [pageId], parse);
  }
  async moveItemsToTrash(dedupKeys: string[]): Promise<unknown> {
    return first(await this.transport.request(R.TRASH_OR_RESTORE_ITEMS, [null, 1, dedupKeys, 3]));
  }
  async restoreFromTrash(dedupKeys: string[]): Promise<unknown> {
    return first(await this.transport.request(R.TRASH_OR_RESTORE_ITEMS, [null, 3, dedupKeys, 2]));
  }
  getSharedLinks(pageId: string | null = null, parse = true): Promise<LinksPage> {
    return this.callParsed(R.GET_SHARED_LINKS, [pageId, null, 2, null, 3], parse);
  }
  getAlbums(pageId: string | null = null, pageSize = 100, parse = true): Promise<AlbumsPage> {
    return this.callParsed(R.GET_ALBUMS, [pageId, null, null, null, 1, null, null, pageSize, [2], 5], parse);
  }
  getAlbumPage(albumKey: string, pageId: string | null = null, authKey: string | null = null, parse = true): Promise<AlbumItemsPage> {
    return this.callParsed(R.GET_ALBUM_PAGE, [albumKey, pageId, null, authKey], parse);
  }
  removeItemsFromAlbum(keys: string[]): Promise<unknown> {
    return this.transport.request(R.REMOVE_ITEMS_FROM_ALBUM, [keys]);
  }
  async createAlbum(albumName: string): Promise<string> {
    const key = first(first(await this.transport.request(R.CREATE_ALBUM, [albumName, null, 2])));
    if (typeof key !== 'string' || !key) {
      throw new Error(`Album "${albumName}" was not created: no album key in the response`);
    }
    return key;
  }
  addItemsToAlbum(mediaKeys: string[], albumKey: string | null = null, albumName: string | null = null): Promise<unknown> {
    const data = albumName ? [mediaKeys, null, albumName] : albumKey ? [mediaKeys, albumKey] : null;
    return this.transport.request(R.ADD_ITEMS_TO_ALBUM, data);
  }
  addItemsToSharedAlbum(mediaKeys: string[], albumKey: string | null = null, albumName: string | null = null): Promise<unknown> {
    const data = albumName
      ? [mediaKeys, null, albumName]
      : albumKey
        ? [albumKey, [2, null, mediaKeys.map((id) => [[id]]), null, null, null, [1]]]
        : null;
    return this.transport.request(R.ADD_ITEMS_TO_SHARED_ALBUM, data);
  }
  setAlbumItemOrder(albumKey: string, itemKeys: string[], insertAfter: string | null = null): Promise<unknown> {
    const wrapped = itemKeys.map((k) => [[k]]);
    const data = insertAfter ? [albumKey, null, 3, null, wrapped, [[insertAfter]]] : [albumKey, null, 1, null, wrapped];
    return this.transport.request(R.SET_ALBUM_ITEM_ORDER, data);
  }
  setFavorite(dedupKeys: string[], action = true): Promise<unknown> {
    return this.transport.request(R.SET_FAVORITE, [dedupKeys.map((k) => [null, k]), [action ? 1 : 2]]);
  }
  setArchive(dedupKeys: string[], action = true): Promise<unknown> {
    return this.transport.request(R.SET_ARCHIVE, [dedupKeys.map((k) => [null, [action ? 1 : 2], [null, k]]), null, 1]);
  }
  moveToLockedFolder(dedupKeys: string[]): Promise<unknown> {
    return this.transport.request(R.MOVE_TO_LOCKED_FOLDER, [dedupKeys, []]);
  }
  removeFromLockedFolder(dedupKeys: string[]): Promise<unknown> {
    return this.transport.request(R.REMOVE_FROM_LOCKED_FOLDER, [dedupKeys]);
  }
  getStorageQuota(parse = true): Promise<StorageQuota> {
    return this.callParsed(R.GET_STORAGE_QUOTA, [], parse);
  }
  async getDownloadUrl(mediaKeys: string[], authKey: string | null = null): Promise<unknown> {
    return first(await this.transport.request(R.GET_DOWNLOAD_URL, [mediaKeys, null, authKey]));
  }
  async getDownloadToken(mediaKeys: string[]): Promise<unknown> {
    return first(await this.transport.request(R.GET_DOWNLOAD_TOKEN, [mediaKeys.map((id) => [id])]));
  }
  checkDownloadToken(dlToken: string, parse = true): Promise<DownloadTokenCheck> {
    return this.callParsed(R.CHECK_DOWNLOAD_TOKEN, [[dlToken]], parse);
  }
  removeItemsFromSharedAlbum(albumKey: string, mediaKeys: string[]): Promise<unknown> {
    return this.transport.request(R.REMOVE_ITEMS_FROM_SHARED_ALBUM, [
      [albumKey], [mediaKeys],
      [[null, null, null, [null, [], []], null, null, null, null, null, null, null, null, null, []]],
    ]);
  }
  saveSharedMediaToLibrary(albumKey: string, mediaKeys: string[]): Promise<unknown> {
    return this.transport.request(R.SAVE_SHARED_MEDIA_TO_LIBRARY, [mediaKeys, null, albumKey]);
  }
  savePartnerSharedMediaToLibrary(mediaKeys: string[]): Promise<unknown> {
    return this.transport.request(R.SAVE_PARTNER_SHARED_MEDIA_TO_LIBRARY, [mediaKeys.map((id) => [id])]);
  }
  getPartnerSharedMedia(partnerActorId: string, gaiaId: string, pageId: string | null = null, parse = true): Promise<PartnerSharedItemsPage> {
    return this.callParsed(R.GET_PARTNER_SHARED_MEDIA, [pageId, null, [null, [[[2, 1]]], [partnerActorId], [null, gaiaId], 1]], parse);
  }
  setItemGeoData(dedupKeys: string[], center: number[], v1: number[], v2: number[], scale: number, placeId: string): Promise<unknown> {
    return this.transport.request(R.SET_OR_DELETE_GEO_DATA, [
      dedupKeys.map((k) => [null, k]), [2, center, [v1, v2], [null, null, scale], placeId],
    ]);
  }
  deleteItemGeoData(dedupKeys: string[]): Promise<unknown> {
    return this.transport.request(R.SET_OR_DELETE_GEO_DATA, [dedupKeys.map((k) => [null, k]), [1]]);
  }
  setItemsTimestamp(items: Array<{ dedupKey: string; timestampSec: number; timezoneSec: number }>): Promise<unknown> {
    return this.transport.request(R.SET_ITEMS_TIMESTAMP, [items.map((i) => [i.dedupKey, i.timestampSec, i.timezoneSec])]);
  }
  setItemDescription(dedupKey: string, description: string): Promise<unknown> {
    return this.transport.request(R.SET_ITEM_DESCRIPTION, [null, description, dedupKey]);
  }
  getItemInfo(mediaKey: string, albumKey: string | null = null, authKey: string | null = null, parse = true): Promise<ItemInfo> {
    return this.callParsed(R.GET_ITEM_INFO, [mediaKey, null, authKey, null, albumKey], parse);
  }
  getItemInfoExt(mediaKey: string, authKey: string | null = null, parse = true): Promise<ItemInfoExt> {
    return this.callParsed(R.GET_ITEM_INFO_EXT, [mediaKey, 1, authKey, null, 1], parse);
  }
  async getBatchMediaInfo(mediaKeys: string[], parse = true): Promise<BulkMediaInfo[]> {
    const outer = first(await this.transport.request(R.GET_BATCH_MEDIA_INFO, [[[mediaKeys.map((id) => [id])], [EWgK9e_FIELD_MASK]]]));
    const unwrapped = Array.isArray(outer) ? outer[1] : undefined;
    return (parse ? parseRpcResponse(unwrapped, R.GET_BATCH_MEDIA_INFO) : unwrapped) as BulkMediaInfo[];
  }
  async getItemInfoExtBatch(mediaKeys: string[], authKey: string | null = null): Promise<ItemInfoExtBatchEntry[]> {
    if (mediaKeys.length === 0) return [];
    const res = await this.transport.requestBatch(
      mediaKeys.map((k) => ({ rpcid: R.GET_ITEM_INFO_EXT, payload: [k, 1, authKey, null, 1] }))
    );
    return res.map((r, i) =>
      r.ok
        ? { mediaKey: mediaKeys[i]!, rpcid: r.rpcid, ok: true, data: (parseRpcResponse(r.data, R.GET_ITEM_INFO_EXT) as ItemInfoExt | null) ?? undefined }
        : { mediaKey: mediaKeys[i]!, rpcid: r.rpcid, ok: false, error: r.error }
    );
  }
  async setItemsDescriptionBatch(entries: Array<{ dedupKey: string; description: string }>): Promise<DescriptionBatchEntry[]> {
    if (entries.length === 0) return [];
    const res = await this.transport.requestBatch(
      entries.map((e) => ({ rpcid: R.SET_ITEM_DESCRIPTION, payload: [null, e.description, e.dedupKey] }))
    );
    return res.map((r, i) => ({ dedupKey: entries[i]!.dedupKey, rpcid: r.rpcid, ok: r.ok, data: r.data, error: r.error }));
  }
}
