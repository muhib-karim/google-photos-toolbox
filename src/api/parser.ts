import type {
  Actor,
  Album,
  AlbumItemsPage,
  AlbumsPage,
  BulkMediaInfo,
  DownloadTokenCheck,
  ItemInfo,
  ItemInfoExt,
  LibraryGenericPage,
  LibraryTimelinePage,
  LinksPage,
  LockedFolderPage,
  MediaItem,
  PartnerSharedItem,
  PartnerSharedItemsPage,
  RemoteMatch,
  SharedLink,
  StorageQuota,
  TrashPage,
} from '../types';
import { RPC_IDS } from './rpc-ids';

type JsonArray = readonly unknown[];
type JsonRecord = Record<string, unknown>;

const VRSE_UB_KNOWN_KEYS = new Set([
  '15',
  '76647426',
  '146008172',
  '163238866',
  '225032867',
  '318563170',
  '525000000',
]);

const PRIMARY_SOURCE_MAP: Readonly<Record<number, string>> = {
  1: 'mobile',
  2: 'web',
  3: 'shared',
  4: 'partnerShared',
  7: 'drive',
  8: 'pc',
  11: 'gmail',
};

const SECONDARY_SOURCE_MAP: Readonly<Record<number, string>> = {
  1: 'android',
  3: 'ios',
};

function isArray(value: unknown): value is JsonArray {
  return Array.isArray(value);
}

function asArray(value: unknown): JsonArray | undefined {
  return Array.isArray(value) ? value : undefined;
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Safe array element access supporting negative indices (like Array.prototype.at). */
function at(value: unknown, index: number): unknown {
  if (!isArray(value)) return undefined;
  const resolved = index < 0 ? value.length + index : index;
  if (resolved < 0 || resolved >= value.length) return undefined;
  return value[resolved];
}

/** Safe object key lookup for Google Photos extension maps (keyed by numeric protobuf tag strings). */
function prop(value: unknown, key: string | number): unknown {
  if (isRecord(value)) return value[String(key)];
  if (isArray(value) && typeof key === 'number') return at(value, key);
  return undefined;
}

function parseTakesUpSpace(raw: unknown): boolean | null {
  return raw == null ? null : raw === 1;
}

function parseIsOriginalQuality(raw: unknown): boolean | null {
  return raw == null ? null : raw === 2;
}

function parseActor(data: unknown): Actor {
  return {
    actorId: at(data, 0) as string | undefined,
    gaiaId: at(data, 1) as string | undefined,
    name: at(at(data, 11), 0) as string | undefined,
    gender: at(at(data, 11), 2) as string | undefined,
    profilePhotoUrl: at(at(data, 12), 0) as string | undefined,
  };
}

function parseLibraryItem(itemData: unknown): MediaItem {
  const media = at(itemData, 1);
  const ext = at(itemData, -1);
  const perms = asArray(at(itemData, 7));
  const geoBlock = at(prop(ext, 129168200), 1);
  const livePhotoBlock = prop(ext, 146008172);

  return {
    mediaKey: at(itemData, 0) as string,
    timestamp: at(itemData, 2) as number,
    timezoneOffset: at(itemData, 4) as number | undefined,
    creationTimestamp: at(itemData, 5) as number,
    dedupKey: at(itemData, 3) as string,
    thumb: at(media, 0) as string | undefined,
    resWidth: at(media, 1) as number | undefined,
    resHeight: at(media, 2) as number | undefined,
    isPartialUpload: at(at(itemData, 12), 0) === 20,
    isArchived: at(itemData, 13) as boolean | undefined,
    isFavorite: at(prop(ext, 163238866), 0) as boolean | undefined,
    duration: at(prop(ext, 76647426), 0) as number | undefined,
    descriptionShort: at(prop(ext, 396644657), 0) as string | undefined,
    isLivePhoto: Boolean(livePhotoBlock),
    livePhotoDuration: at(livePhotoBlock, 1) as number | undefined,
    isOwned: perms ? perms.filter((sub) => isArray(sub) && sub.includes(27)).length === 0 : false,
    geoLocation: {
      coordinates: at(geoBlock, 0) as number[] | undefined,
      name: at(at(at(at(at(geoBlock, 4), 0), 1), 0), 0) as string | undefined,
    },
  };
}

function parseLibraryTimelinePage(data: JsonArray): LibraryTimelinePage {
  return {
    items: asArray(at(data, 0))?.map(parseLibraryItem),
    nextPageId: at(data, 1) as string | undefined,
    lastItemTimestamp: parseInt(String(at(data, 2)), 10),
  };
}

function parseLibraryGenericPage(data: JsonArray): LibraryGenericPage {
  return {
    items: asArray(at(data, 0))?.map(parseLibraryItem),
    nextPageId: at(data, 1) as string | undefined,
  };
}

function parseLockedFolderItem(itemData: unknown): MediaItem {
  return {
    mediaKey: at(itemData, 0) as string,
    timestamp: at(itemData, 2) as number,
    creationTimestamp: at(itemData, 5) as number,
    dedupKey: at(itemData, 3) as string,
    duration: at(prop(at(itemData, -1), 76647426), 0) as number | undefined,
  };
}

function parseLockedFolderPage(data: JsonArray): LockedFolderPage {
  return {
    nextPageId: at(data, 0) as string | undefined,
    items: asArray(at(data, 1))?.map(parseLockedFolderItem),
  };
}

function parseLink(itemData: unknown): SharedLink {
  return {
    mediaKey: at(itemData, 6) as string,
    linkId: at(itemData, 17) as string,
    itemCount: at(itemData, 3) as number | undefined,
  };
}

function parseLinksPage(data: JsonArray): LinksPage {
  return {
    items: asArray(at(data, 0))?.map(parseLink),
    nextPageId: at(data, 1) as string | undefined,
  };
}

function parseAlbum(itemData: unknown): Album {
  const meta = prop(at(itemData, -1), 72930366);
  const tsBlock = at(meta, 2);

  return {
    mediaKey: at(itemData, 0) as string,
    ownerActorId: at(at(itemData, 6), 0) as string | undefined,
    title: at(meta, 1) as string | undefined,
    thumb: at(at(itemData, 1), 0) as string | undefined,
    itemCount: at(meta, 3) as number | undefined,
    creationTimestamp: at(tsBlock, 4) as number | undefined,
    modifiedTimestamp: at(tsBlock, 9) as number | undefined,
    timestampRange: [
      at(tsBlock, 5) as number | undefined,
      at(tsBlock, 6) as number | undefined,
    ],
    isShared: Boolean(at(meta, 4) ?? false),
    authKey: (at(meta, 5) ?? undefined) as string | undefined,
  };
}

function parseAlbumsPage(data: JsonArray): AlbumsPage {
  return {
    items: asArray(at(data, 0))?.map(parseAlbum),
    nextPageId: at(data, 1) as string | undefined,
  };
}

function parsePartnerSharedItem(itemData: unknown): PartnerSharedItem {
  const media = at(itemData, 1);
  const ext = at(itemData, -1);
  const livePhotoBlock = prop(ext, 146008172);

  return {
    mediaKey: at(itemData, 0) as string,
    thumb: at(media, 0) as string | undefined,
    resWidth: at(media, 1) as number | undefined,
    resHeight: at(media, 2) as number | undefined,
    timestamp: at(itemData, 2) as number,
    timezoneOffset: at(itemData, 4) as number | undefined,
    creationTimestamp: at(itemData, 5) as number,
    dedupKey: at(itemData, 3) as string,
    saved: at(at(at(itemData, 7), 3), 0) !== 20,
    isLivePhoto: Boolean(livePhotoBlock),
    livePhotoDuration: at(livePhotoBlock, 1) as number | undefined,
    duration: at(prop(ext, 76647426), 0) as number | undefined,
  };
}

function parsePartnerSharedItemsPage(data: JsonArray): PartnerSharedItemsPage {
  return {
    nextPageId: at(data, 0) as string | undefined,
    items: asArray(at(data, 1))?.map(parsePartnerSharedItem),
    members: asArray(at(data, 2))?.map(parseActor),
    partnerActorId: at(data, 4) as string | undefined,
    gaiaId: at(data, 5) as string | undefined,
  };
}

function parseAlbumItem(itemData: unknown): MediaItem {
  const media = at(itemData, 1);
  const ext = at(itemData, -1);
  const livePhotoBlock = prop(ext, 146008172);

  return {
    mediaKey: at(itemData, 0) as string,
    thumb: at(media, 0) as string | undefined,
    resWidth: at(media, 1) as number | undefined,
    resHeight: at(media, 2) as number | undefined,
    timestamp: at(itemData, 2) as number,
    timezoneOffset: at(itemData, 4) as number | undefined,
    creationTimestamp: at(itemData, 5) as number,
    dedupKey: at(itemData, 3) as string,
    isLivePhoto: Boolean(livePhotoBlock),
    livePhotoDuration: at(livePhotoBlock, 1) as number | undefined,
    duration: at(prop(ext, 76647426), 0) as number | undefined,
  };
}

function parseAlbumItemsPage(data: JsonArray): AlbumItemsPage {
  const header = at(data, 3);
  const tsBlock = at(header, 2);

  return {
    items: asArray(at(data, 1))?.map(parseAlbumItem),
    nextPageId: at(data, 2) as string | undefined,
    mediaKey: at(header, 0) as string | undefined,
    title: at(header, 1) as string | undefined,
    owner: parseActor(at(header, 5)),
    startTimestamp: at(tsBlock, 5) as [number, number] | undefined,
    endTimestamp: at(tsBlock, 6) as [number, number] | undefined,
    lastActivityTimestamp: at(tsBlock, 7) as number | undefined,
    creationTimestamp: at(tsBlock, 8) as number | undefined,
    newestOperationTimestamp: at(tsBlock, 9) as number | undefined,
    itemCount: at(header, 21) as number | undefined,
    authKey: at(header, 19) as string | undefined,
    members: asArray(at(header, 9))?.map(parseActor),
  };
}

function parseTrashItem(itemData: unknown): MediaItem {
  const media = at(itemData, 1);

  return {
    mediaKey: at(itemData, 0) as string,
    thumb: at(media, 0) as string | undefined,
    resWidth: at(media, 1) as number | undefined,
    resHeight: at(media, 2) as number | undefined,
    timestamp: at(itemData, 2) as number,
    timezoneOffset: at(itemData, 4) as number | undefined,
    creationTimestamp: at(itemData, 5) as number,
    dedupKey: at(itemData, 3) as string,
    duration: at(prop(at(itemData, -1), 76647426), 0) as number | undefined,
  };
}

function parseTrashPage(data: JsonArray): TrashPage {
  return {
    items: asArray(at(data, 0))?.map(parseTrashItem),
    nextPageId: at(data, 1) as string | undefined,
  };
}

function parseBulkMediaInfoItem(itemData: unknown): BulkMediaInfo {
  const meta = at(itemData, 1);
  const storageBlock = at(meta, -1);

  return {
    mediaKey: at(itemData, 0) as string,
    descriptionFull: at(meta, 2) as string | undefined,
    fileName: at(meta, 3) as string | undefined,
    timestamp: at(meta, 6) as number | undefined,
    timezoneOffset: at(meta, 7) as number | undefined,
    creationTimestamp: at(meta, 8) as number | undefined,
    size: at(meta, 9) as number | undefined,
    takesUpSpace: parseTakesUpSpace(at(storageBlock, 0)),
    spaceTaken: at(storageBlock, 1) as number | undefined,
    isOriginalQuality: parseIsOriginalQuality(at(storageBlock, 2)),
  };
}

function parseBulkMediaInfo(data: JsonArray): BulkMediaInfo[] {
  return data.map(parseBulkMediaInfoItem);
}

function parseItemInfoExt(data: JsonArray): ItemInfoExt {
  const root = at(data, 0);
  const sourceBlock = at(root, 27);
  const primaryCode = at(sourceBlock, 0);
  const secondaryCode = at(at(sourceBlock, 1), 2);

  const source: [string | null, string | null] = [
    typeof primaryCode === 'number' ? (PRIMARY_SOURCE_MAP[primaryCode] ?? null) : null,
    typeof secondaryCode === 'number' ? (SECONDARY_SOURCE_MAP[secondaryCode] ?? null) : null,
  ];

  let owner: Actor | null = null;
  if (isArray(sourceBlock) && sourceBlock.length > 0) {
    owner = parseActor(at(at(sourceBlock, 3), 0) ?? at(at(sourceBlock, 4), 0));
  }
  if (!owner?.actorId) {
    owner = parseActor(at(root, 28));
  }

  const storageBlock = at(root, 30);
  const flags = asArray(at(root, 12));

  return {
    mediaKey: at(root, 0) as string | undefined,
    dedupKey: at(root, 11) as string | undefined,
    descriptionFull: at(root, 1) as string | undefined,
    fileName: at(root, 2) as string | undefined,
    timestamp: at(root, 3) as number | undefined,
    timezoneOffset: at(root, 4) as number | undefined,
    size: at(root, 5) as number | undefined,
    resWidth: at(root, 6) as number | undefined,
    resHeight: at(root, 7) as number | undefined,
    cameraInfo: at(root, 23),
    albums: asArray(at(root, 19))?.map(parseAlbum),
    source,
    takesUpSpace: parseTakesUpSpace(at(storageBlock, 0)),
    spaceTaken: at(storageBlock, 1) as number | undefined,
    isOriginalQuality: parseIsOriginalQuality(at(storageBlock, 2)),
    savedToYourPhotos: flags ? flags.filter((sub) => isArray(sub) && sub.includes(20)).length === 0 : false,
    owner,
    geoLocation: {
      coordinates: (at(at(root, 9), 0) ?? at(at(root, 13), 0)) as number[] | undefined,
      name: at(at(at(at(at(at(root, 13), 2), 0), 1), 0), 0) as string | undefined,
      mapThumb: at(data, 1) as string | undefined,
    },
    other: at(root, 31) as string | undefined,
  };
}

function parseItemInfo(data: JsonArray): ItemInfo {
  const root = asArray(at(data, 0));
  // Extension map sits at index 9 (album items) or index 15 (library items):
  // locate it dynamically by probing for known protobuf extension tag keys.
  const extObj = root?.find(
    (entry) => isRecord(entry) && Object.keys(entry).some((key) => VRSE_UB_KNOWN_KEYS.has(key))
  );

  const media = at(root, 1);
  const storageBlock = at(prop(extObj, 318563170), 0);
  const favBlock = asArray(prop(extObj, 163238866));
  const livePhotoBlock = prop(extObj, 146008172);

  return {
    mediaKey: at(root, 0) as string | undefined,
    dedupKey: at(root, 3) as string | undefined,
    resWidth: at(media, 1) as number | undefined,
    resHeight: at(media, 2) as number | undefined,
    isPartialUpload: at(at(root, 12), 0) === 20,
    timestamp: at(root, 2) as number | undefined,
    timezoneOffset: at(root, 4) as number | undefined,
    creationTimestamp: at(root, 5) as number | undefined,
    downloadUrl: at(data, 1) as string | undefined,
    downloadOriginalUrl: at(data, 7) as string | undefined,
    savedToYourPhotos: (favBlock?.length ?? 0) > 0,
    isArchived: at(root, 13) as boolean | undefined,
    takesUpSpace: parseTakesUpSpace(at(storageBlock, 0)),
    spaceTaken: at(storageBlock, 1) as number | undefined,
    isOriginalQuality: parseIsOriginalQuality(at(storageBlock, 2)),
    isFavorite: at(favBlock, 0) as boolean | undefined,
    duration: at(prop(extObj, 76647426), 0) as number | undefined,
    isLivePhoto: Boolean(livePhotoBlock),
    livePhotoDuration: at(livePhotoBlock, 1) as number | undefined,
    livePhotoVideoDownloadUrl: at(livePhotoBlock, 3) as string | undefined,
    trashTimestamp: at(prop(extObj, 225032867), 0) as number | undefined,
    descriptionFull: at(data, 10) as string | undefined,
    thumb: at(data, 12) as string | undefined,
    cameraInfo: at(at(media, 8), 4),
  };
}

function parseDownloadTokenCheck(data: JsonArray): DownloadTokenCheck {
  const entry = at(at(at(at(at(data, 0), 0), 0), 2), 0);
  return {
    fileName: at(entry, 0) as string | undefined,
    downloadUrl: at(entry, 1) as string | undefined,
    downloadSize: at(entry, 2) as number | undefined,
    unzippedSize: at(entry, 3) as number | undefined,
  };
}

function parseStorageQuota(data: JsonArray): StorageQuota {
  const quota = at(data, 6);
  return {
    totalUsed: at(quota, 0) as number | undefined,
    totalAvailable: at(quota, 1) as number | undefined,
    usedByGPhotos: at(quota, 3) as number | undefined,
  };
}

function parseRemoteMatch(itemData: unknown): RemoteMatch {
  const item = at(itemData, 1);
  const media = at(item, 1);

  return {
    hash: at(itemData, 0) as string | undefined,
    mediaKey: at(item, 0) as string | undefined,
    thumb: at(media, 0) as string | undefined,
    resWidth: at(media, 1) as number | undefined,
    resHeight: at(media, 2) as number | undefined,
    timestamp: at(item, 2) as number | undefined,
    dedupKey: at(item, 3) as string | undefined,
    timezoneOffset: at(item, 4) as number | undefined,
    creationTimestamp: at(item, 5) as number | undefined,
    duration: at(prop(at(item, -1), 76647426), 0) as number | undefined,
    cameraInfo: at(media, 8),
  };
}

function parseRemoteMatches(data: JsonArray): RemoteMatch[] {
  return asArray(at(data, 0))?.map(parseRemoteMatch) ?? [];
}

export type ParsedRpcResult =
  | LibraryTimelinePage
  | LibraryGenericPage
  | LockedFolderPage
  | LinksPage
  | AlbumsPage
  | AlbumItemsPage
  | PartnerSharedItemsPage
  | TrashPage
  | ItemInfo
  | ItemInfoExt
  | BulkMediaInfo[]
  | DownloadTokenCheck
  | StorageQuota
  | RemoteMatch[]
  | null;

const PARSER_REGISTRY: Readonly<Record<string, (data: JsonArray) => ParsedRpcResult>> = {
  [RPC_IDS.GET_ITEMS_BY_TAKEN_DATE]: parseLibraryTimelinePage,
  [RPC_IDS.GET_LOCKED_FOLDER_ITEMS]: parseLockedFolderPage,
  [RPC_IDS.SEARCH]: parseLibraryGenericPage,
  [RPC_IDS.GET_SHARED_LINKS]: parseLinksPage,
  [RPC_IDS.GET_ALBUMS]: parseAlbumsPage,
  [RPC_IDS.GET_ALBUM_PAGE]: parseAlbumItemsPage,
  [RPC_IDS.GET_PARTNER_SHARED_MEDIA]: parsePartnerSharedItemsPage,
  [RPC_IDS.GET_TRASH_ITEMS]: parseTrashPage,
  [RPC_IDS.GET_ITEM_INFO]: parseItemInfo,
  [RPC_IDS.GET_ITEM_INFO_EXT]: parseItemInfoExt,
  [RPC_IDS.GET_BATCH_MEDIA_INFO]: parseBulkMediaInfo,
  [RPC_IDS.CHECK_DOWNLOAD_TOKEN]: parseDownloadTokenCheck,
  [RPC_IDS.GET_STORAGE_QUOTA]: parseStorageQuota,
  [RPC_IDS.GET_REMOTE_MATCHES_BY_HASH]: parseRemoteMatches,
};

/**
 * Parses a decoded JSON array returned by a Google Photos `batchexecute` read RPC.
 * Returns `null` for nullish, non-array, empty, or unknown RPC payloads.
 */
export function parseRpcResponse(data: unknown, rpcid: string): unknown {
  if (!isArray(data) || data.length === 0) return null;
  const parserFn = PARSER_REGISTRY[rpcid];
  if (!parserFn) return null;
  return parserFn(data);
}

export default parseRpcResponse;
