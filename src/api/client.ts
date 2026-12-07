import type {
  AlbumItemsPage,
  AlbumsPage,
  BatchRpcCall,
  BatchRpcResult,
  BulkMediaInfo,
  DownloadTokenCheck,
  ItemInfo,
  ItemInfoExt,
  LibraryGenericPage,
  LibraryTimelinePage,
  LinksPage,
  LockedFolderPage,
  PartnerSharedItemsPage,
  RemoteMatch,
  StorageQuota,
  TrashPage,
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

export interface ItemInfoExtBatchEntry extends BatchRpcResult<ItemInfoExt> {
  mediaKey: string;
}

export interface DescriptionBatchEntry extends BatchRpcResult {
  dedupKey: string;
}

const EWgK9e_FIELD_MASK: readonly unknown[] = Array.from(
  { length: 36 },
  (_, i) => (i === 24 || i === 35 ? [] : null)
);

function firstElement(value: unknown): unknown {
  return Array.isArray(value) ? value[0] : undefined;
}

/**
 * Strongly-typed Google Photos RPC client backed by {@link BatchExecuteTransport}
 * and adaptive {@link AimdController} concurrency control.
 */
export class PhotosApiClient {
  readonly transport: BatchExecuteTransport;
  readonly aimd: AimdController;

  constructor(options: PhotosApiClientOptions = {}) {
    if (options.transport) {
      this.transport = options.transport;
      this.aimd = options.aimd ?? options.transport.aimd;
    } else {
      this.aimd = options.aimd ?? new AimdController();
      this.transport = new BatchExecuteTransport({
        isTaskActive: options.isTaskActive,
        aimd: this.aimd,
      });
    }
  }

  private async callParsed<T>(rpcid: string, payload: unknown, parseResponse: boolean): Promise<T> {
    const response = await this.transport.request(rpcid, payload);
    return (parseResponse ? parseRpcResponse(response, rpcid) : response) as T;
  }

  async getItemsByTakenDate(
    timestamp: number | null = null,
    source: string | null = null,
    pageId: string | null = null,
    pageSize = 500,
    parseResponse = true
  ): Promise<LibraryTimelinePage> {
    const sourceCode = source === 'library' ? 1 : source === 'archive' ? 2 : 3;
    return this.callParsed(RPC_IDS.GET_ITEMS_BY_TAKEN_DATE, [pageId, timestamp, pageSize, null, 1, sourceCode], parseResponse);
  }

  async getItemsByUploadedDate(
    pageId: string | null = null,
    parseResponse = true
  ): Promise<LibraryGenericPage> {
    return this.callParsed(RPC_IDS.SEARCH, ['', [[4, 'ra', 0, 0]], pageId], parseResponse);
  }

  async search(
    searchQuery: string,
    pageId: string | null = null,
    parseResponse = true
  ): Promise<LibraryGenericPage> {
    return this.callParsed(RPC_IDS.SEARCH, [searchQuery, null, pageId], parseResponse);
  }

  async getRemoteMatchesByHash(
    hashArray: string[],
    parseResponse = true
  ): Promise<RemoteMatch[]> {
    return this.callParsed(RPC_IDS.GET_REMOTE_MATCHES_BY_HASH, [hashArray, null, 3, 0], parseResponse);
  }

  async getFavoriteItems(
    pageId: string | null = null,
    parseResponse = true
  ): Promise<LibraryGenericPage> {
    return this.callParsed(RPC_IDS.SEARCH, ['Favorites', [[5, '8', 0, 9]], pageId], parseResponse);
  }

  async getTrashItems(
    pageId: string | null = null,
    parseResponse = true
  ): Promise<TrashPage> {
    return this.callParsed(RPC_IDS.GET_TRASH_ITEMS, [pageId], parseResponse);
  }

  async getLockedFolderItems(
    pageId: string | null = null,
    parseResponse = true
  ): Promise<LockedFolderPage> {
    return this.callParsed(RPC_IDS.GET_LOCKED_FOLDER_ITEMS, [pageId], parseResponse);
  }

  async moveItemsToTrash(dedupKeyArray: string[]): Promise<unknown> {
    const response = await this.transport.request(RPC_IDS.TRASH_OR_RESTORE_ITEMS, [null, 1, dedupKeyArray, 3]);
    return firstElement(response);
  }

  async restoreFromTrash(dedupKeyArray: string[]): Promise<unknown> {
    const response = await this.transport.request(RPC_IDS.TRASH_OR_RESTORE_ITEMS, [null, 3, dedupKeyArray, 2]);
    return firstElement(response);
  }

  async getSharedLinks(
    pageId: string | null = null,
    parseResponse = true
  ): Promise<LinksPage> {
    return this.callParsed(RPC_IDS.GET_SHARED_LINKS, [pageId, null, 2, null, 3], parseResponse);
  }

  async getAlbums(
    pageId: string | null = null,
    pageSize = 100,
    parseResponse = true
  ): Promise<AlbumsPage> {
    return this.callParsed(RPC_IDS.GET_ALBUMS, [pageId, null, null, null, 1, null, null, pageSize, [2], 5], parseResponse);
  }

  async getAlbumPage(
    albumMediaKey: string,
    pageId: string | null = null,
    authKey: string | null = null,
    parseResponse = true
  ): Promise<AlbumItemsPage> {
    return this.callParsed(RPC_IDS.GET_ALBUM_PAGE, [albumMediaKey, pageId, null, authKey], parseResponse);
  }

  async removeItemsFromAlbum(itemAlbumMediaKeyArray: string[]): Promise<unknown> {
    return this.transport.request(RPC_IDS.REMOVE_ITEMS_FROM_ALBUM, [itemAlbumMediaKeyArray]);
  }

  async createAlbum(albumName: string): Promise<string> {
    const response = await this.transport.request(RPC_IDS.CREATE_ALBUM, [albumName, null, 2]);
    const albumMediaKey = firstElement(firstElement(response));
    if (typeof albumMediaKey !== 'string' || !albumMediaKey) {
      throw new Error(`Album "${albumName}" was not created: no album key in the response`);
    }
    return albumMediaKey;
  }

  async addItemsToAlbum(
    mediaKeyArray: string[],
    albumMediaKey: string | null = null,
    albumName: string | null = null
  ): Promise<unknown> {
    let requestData: unknown[] | null = null;
    if (albumName) {
      requestData = [mediaKeyArray, null, albumName];
    } else if (albumMediaKey) {
      requestData = [mediaKeyArray, albumMediaKey];
    }
    return this.transport.request(RPC_IDS.ADD_ITEMS_TO_ALBUM, requestData);
  }

  async addItemsToSharedAlbum(
    mediaKeyArray: string[],
    albumMediaKey: string | null = null,
    albumName: string | null = null
  ): Promise<unknown> {
    let requestData: unknown[] | null = null;
    if (albumName) {
      requestData = [mediaKeyArray, null, albumName];
    } else if (albumMediaKey) {
      requestData = [
        albumMediaKey,
        [2, null, mediaKeyArray.map((id) => [[id]]), null, null, null, [1]],
      ];
    }
    return this.transport.request(RPC_IDS.ADD_ITEMS_TO_SHARED_ALBUM, requestData);
  }

  async setAlbumItemOrder(
    albumMediaKey: string,
    albumItemKeys: string[],
    insertAfter: string | null = null
  ): Promise<unknown> {
    const albumItemKeysArray = albumItemKeys.map((item) => [[item]]);
    const requestData = insertAfter
      ? [albumMediaKey, null, 3, null, albumItemKeysArray, [[insertAfter]]]
      : [albumMediaKey, null, 1, null, albumItemKeysArray];
    return this.transport.request(RPC_IDS.SET_ALBUM_ITEM_ORDER, requestData);
  }

  async setFavorite(dedupKeyArray: string[], action = true): Promise<unknown> {
    const actionCode = action ? 1 : 2;
    const mappedKeys = dedupKeyArray.map((item) => [null, item]);
    return this.transport.request(RPC_IDS.SET_FAVORITE, [mappedKeys, [actionCode]]);
  }

  async setArchive(dedupKeyArray: string[], action = true): Promise<unknown> {
    const actionCode = action ? 1 : 2;
    const mappedKeys = dedupKeyArray.map((item) => [null, [actionCode], [null, item]]);
    return this.transport.request(RPC_IDS.SET_ARCHIVE, [mappedKeys, null, 1]);
  }

  async moveToLockedFolder(dedupKeyArray: string[]): Promise<unknown> {
    return this.transport.request(RPC_IDS.MOVE_TO_LOCKED_FOLDER, [dedupKeyArray, []]);
  }

  async removeFromLockedFolder(dedupKeyArray: string[]): Promise<unknown> {
    return this.transport.request(RPC_IDS.REMOVE_FROM_LOCKED_FOLDER, [dedupKeyArray]);
  }

  async getStorageQuota(parseResponse = true): Promise<StorageQuota> {
    return this.callParsed(RPC_IDS.GET_STORAGE_QUOTA, [], parseResponse);
  }

  async getDownloadUrl(mediaKeyArray: string[], authKey: string | null = null): Promise<unknown> {
    const response = await this.transport.request(RPC_IDS.GET_DOWNLOAD_URL, [mediaKeyArray, null, authKey]);
    return firstElement(response);
  }

  async getDownloadToken(mediaKeyArray: string[]): Promise<unknown> {
    const mappedKeys = mediaKeyArray.map((id) => [id]);
    const response = await this.transport.request(RPC_IDS.GET_DOWNLOAD_TOKEN, [mappedKeys]);
    return firstElement(response);
  }

  async checkDownloadToken(dlToken: string, parseResponse = true): Promise<DownloadTokenCheck> {
    return this.callParsed(RPC_IDS.CHECK_DOWNLOAD_TOKEN, [[dlToken]], parseResponse);
  }

  async removeItemsFromSharedAlbum(albumMediaKey: string, mediaKeyArray: string[]): Promise<unknown> {
    const requestData = [
      [albumMediaKey],
      [mediaKeyArray],
      [[null, null, null, [null, [], []], null, null, null, null, null, null, null, null, null, []]],
    ];
    return this.transport.request(RPC_IDS.REMOVE_ITEMS_FROM_SHARED_ALBUM, requestData);
  }

  async saveSharedMediaToLibrary(albumMediaKey: string, mediaKeyArray: string[]): Promise<unknown> {
    return this.transport.request(RPC_IDS.SAVE_SHARED_MEDIA_TO_LIBRARY, [mediaKeyArray, null, albumMediaKey]);
  }

  async savePartnerSharedMediaToLibrary(mediaKeyArray: string[]): Promise<unknown> {
    const mappedKeys = mediaKeyArray.map((id) => [id]);
    return this.transport.request(RPC_IDS.SAVE_PARTNER_SHARED_MEDIA_TO_LIBRARY, [mappedKeys]);
  }

  async getPartnerSharedMedia(
    partnerActorId: string,
    gaiaId: string,
    pageId: string | null = null,
    parseResponse = true
  ): Promise<PartnerSharedItemsPage> {
    const requestData = [pageId, null, [null, [[[2, 1]]], [partnerActorId], [null, gaiaId], 1]];
    return this.callParsed(RPC_IDS.GET_PARTNER_SHARED_MEDIA, requestData, parseResponse);
  }

  async setItemGeoData(
    dedupKeyArray: string[],
    center: number[],
    visible1: number[],
    visible2: number[],
    scale: number,
    gMapsPlaceId: string
  ): Promise<unknown> {
    const mappedKeys = dedupKeyArray.map((dedupKey) => [null, dedupKey]);
    const requestData = [mappedKeys, [2, center, [visible1, visible2], [null, null, scale], gMapsPlaceId]];
    return this.transport.request(RPC_IDS.SET_OR_DELETE_GEO_DATA, requestData);
  }

  async deleteItemGeoData(dedupKeyArray: string[]): Promise<unknown> {
    const mappedKeys = dedupKeyArray.map((dedupKey) => [null, dedupKey]);
    return this.transport.request(RPC_IDS.SET_OR_DELETE_GEO_DATA, [mappedKeys, [1]]);
  }

  async setItemsTimestamp(
    items: Array<{ dedupKey: string; timestampSec: number; timezoneSec: number }>
  ): Promise<unknown> {
    const requestData = [items.map((item) => [item.dedupKey, item.timestampSec, item.timezoneSec])];
    return this.transport.request(RPC_IDS.SET_ITEMS_TIMESTAMP, requestData);
  }

  async setItemDescription(dedupKey: string, description: string): Promise<unknown> {
    return this.transport.request(RPC_IDS.SET_ITEM_DESCRIPTION, [null, description, dedupKey]);
  }

  async getItemInfo(
    mediaKey: string,
    albumMediaKey: string | null = null,
    authKey: string | null = null,
    parseResponse = true
  ): Promise<ItemInfo> {
    return this.callParsed(RPC_IDS.GET_ITEM_INFO, [mediaKey, null, authKey, null, albumMediaKey], parseResponse);
  }

  async getItemInfoExt(
    mediaKey: string,
    authKey: string | null = null,
    parseResponse = true
  ): Promise<ItemInfoExt> {
    return this.callParsed(RPC_IDS.GET_ITEM_INFO_EXT, [mediaKey, 1, authKey, null, 1], parseResponse);
  }

  async getBatchMediaInfo(
    mediaKeyArray: string[],
    parseResponse = true
  ): Promise<BulkMediaInfo[]> {
    const rpcid = RPC_IDS.GET_BATCH_MEDIA_INFO;
    const mappedKeys = mediaKeyArray.map((id) => [id]);
    const requestData = [[[mappedKeys], [EWgK9e_FIELD_MASK]]];
    const response = await this.transport.request(rpcid, requestData);
    const outer = firstElement(response);
    const unwrapped = Array.isArray(outer) ? outer[1] : undefined;
    return (parseResponse ? parseRpcResponse(unwrapped, rpcid) : unwrapped) as BulkMediaInfo[];
  }

  /**
   * Multiplexes `fDcn4b` (`getItemInfoExt`) calls over `batchexecute`, returning
   * one parsed result entry per input mediaKey in the same order.
   */
  async getItemInfoExtBatch(
    mediaKeys: string[],
    authKey: string | null = null
  ): Promise<ItemInfoExtBatchEntry[]> {
    if (mediaKeys.length === 0) return [];
    const calls: BatchRpcCall[] = mediaKeys.map((mediaKey) => ({
      rpcid: RPC_IDS.GET_ITEM_INFO_EXT,
      payload: [mediaKey, 1, authKey, null, 1],
    }));

    const rawResults = await this.transport.requestBatch(calls);
    return rawResults.map((result, idx) => {
      const mediaKey = mediaKeys[idx]!;
      if (!result.ok) {
        return {
          mediaKey,
          rpcid: result.rpcid,
          ok: false,
          error: result.error,
        };
      }
      const parsed = parseRpcResponse(result.data, RPC_IDS.GET_ITEM_INFO_EXT) as ItemInfoExt | null;
      return {
        mediaKey,
        rpcid: result.rpcid,
        ok: true,
        data: parsed ?? undefined,
      };
    });
  }

  /**
   * Multiplexes `AQNOFd` (`setItemDescription`) updates over `batchexecute`,
   * returning one result entry per input `{ dedupKey, description }` in the same order.
   */
  async setItemsDescriptionBatch(
    entries: Array<{ dedupKey: string; description: string }>
  ): Promise<DescriptionBatchEntry[]> {
    if (entries.length === 0) return [];
    const calls: BatchRpcCall[] = entries.map((entry) => ({
      rpcid: RPC_IDS.SET_ITEM_DESCRIPTION,
      payload: [null, entry.description, entry.dedupKey],
    }));

    const rawResults = await this.transport.requestBatch(calls);
    return rawResults.map((result, idx) => ({
      dedupKey: entries[idx]!.dedupKey,
      rpcid: result.rpcid,
      ok: result.ok,
      data: result.data,
      error: result.error,
    }));
  }
}
