import { isRecord } from '../engine/shared';
import type {
  Actor, Album, AlbumItemsPage, AlbumsPage, BulkMediaInfo, DownloadTokenCheck,
  ItemInfo, ItemInfoExt, LibraryGenericPage, LibraryTimelinePage, LinksPage,
  LockedFolderPage, MediaItem, PaginatedPage, PartnerSharedItem,
  PartnerSharedItemsPage, RemoteMatch, SharedLink, StorageQuota, TrashPage,
} from '../types';
import { RPC_IDS } from './rpc-ids';

type JsonArray = readonly unknown[];
const VRSE_UB_KNOWN_KEYS = new Set(['15', '76647426', '146008172', '163238866', '225032867', '318563170', '525000000']);
const PRIMARY_SOURCE_MAP: Readonly<Record<number, string>> = {
  1: 'mobile', 2: 'web', 3: 'shared', 4: 'partnerShared', 7: 'drive', 8: 'pc', 11: 'gmail',
};
const SECONDARY_SOURCE_MAP: Readonly<Record<number, string>> = { 1: 'android', 3: 'ios' };

const asArray = (v: unknown): JsonArray | undefined => (Array.isArray(v) ? v : undefined);

/** Safe nested path accessor supporting negative array indices and protobuf tag keys. */
function dig(cur: unknown, ...path: Array<number | string>): unknown {
  for (let i = 0; i < path.length; i++) {
    const k = path[i];
    if (Array.isArray(cur) && typeof k === 'number') cur = cur.at(k);
    else if (isRecord(cur)) cur = cur[String(k)];
    else return undefined;
  }
  return cur;
}

const storageMeta = (block: unknown) => {
  const space = dig(block, 0);
  const qual = dig(block, 2);
  return {
    takesUpSpace: space == null ? null : space === 1,
    spaceTaken: dig(block, 1) as number | undefined,
    isOriginalQuality: qual == null ? null : qual === 2,
  };
};

const liveMeta = (ext: unknown) => {
  const block = dig(ext, '146008172');
  return { isLivePhoto: Boolean(block), livePhotoDuration: dig(block, 1) as number | undefined, block };
};

const parseActor = (d: unknown): Actor => ({
  actorId: dig(d, 0) as string | undefined,
  gaiaId: dig(d, 1) as string | undefined,
  name: dig(d, 11, 0) as string | undefined,
  gender: dig(d, 11, 2) as string | undefined,
  profilePhotoUrl: dig(d, 12, 0) as string | undefined,
});

const parseBaseMedia = (d: unknown) => ({
  mediaKey: dig(d, 0) as string,
  thumb: dig(d, 1, 0) as string | undefined,
  resWidth: dig(d, 1, 1) as number | undefined,
  resHeight: dig(d, 1, 2) as number | undefined,
  timestamp: dig(d, 2) as number,
  timezoneOffset: dig(d, 4) as number | undefined,
  creationTimestamp: dig(d, 5) as number,
  dedupKey: dig(d, 3) as string,
  duration: dig(d, -1, '76647426', 0) as number | undefined,
});

function parseLibraryItem(d: unknown): MediaItem {
  const ext = dig(d, -1);
  const perms = asArray(dig(d, 7));
  const geo = dig(ext, '129168200', 1);
  const { isLivePhoto, livePhotoDuration } = liveMeta(ext);
  return {
    ...parseBaseMedia(d),
    isPartialUpload: dig(d, 12, 0) === 20,
    isArchived: dig(d, 13) as boolean | undefined,
    isFavorite: dig(ext, '163238866', 0) as boolean | undefined,
    descriptionShort: dig(ext, '396644657', 0) as string | undefined,
    isLivePhoto,
    livePhotoDuration,
    isOwned: perms ? !perms.some((sub) => Array.isArray(sub) && sub.includes(27)) : false,
    geoLocation: {
      coordinates: dig(geo, 0) as number[] | undefined,
      name: dig(geo, 4, 0, 1, 0, 0) as string | undefined,
    },
  };
}

const parsePage = <T>(data: JsonArray, fn: (item: unknown) => T, itemsIdx = 0, nextIdx = 1): PaginatedPage<T> => ({
  items: asArray(dig(data, itemsIdx))?.map(fn),
  nextPageId: dig(data, nextIdx) as string | undefined,
});

const parseLockedItem = (d: unknown): MediaItem => ({
  mediaKey: dig(d, 0) as string,
  timestamp: dig(d, 2) as number,
  creationTimestamp: dig(d, 5) as number,
  dedupKey: dig(d, 3) as string,
  duration: dig(d, -1, '76647426', 0) as number | undefined,
});

const parseLink = (d: unknown): SharedLink => ({
  mediaKey: dig(d, 6) as string,
  linkId: dig(d, 17) as string,
  itemCount: dig(d, 3) as number | undefined,
});

function parseAlbum(d: unknown): Album {
  const meta = dig(d, -1, '72930366');
  const ts = dig(meta, 2);
  return {
    mediaKey: dig(d, 0) as string,
    ownerActorId: dig(d, 6, 0) as string | undefined,
    title: dig(meta, 1) as string | undefined,
    thumb: dig(d, 1, 0) as string | undefined,
    itemCount: dig(meta, 3) as number | undefined,
    creationTimestamp: dig(ts, 4) as number | undefined,
    modifiedTimestamp: dig(ts, 9) as number | undefined,
    timestampRange: [dig(ts, 5) as number | undefined, dig(ts, 6) as number | undefined],
    isShared: Boolean(dig(meta, 4) ?? false),
    authKey: (dig(meta, 5) ?? undefined) as string | undefined,
  };
}

function parsePartnerItem(d: unknown): PartnerSharedItem {
  const { isLivePhoto, livePhotoDuration } = liveMeta(dig(d, -1));
  return { ...parseBaseMedia(d), saved: dig(d, 7, 3, 0) !== 20, isLivePhoto, livePhotoDuration };
}

function parseAlbumItem(d: unknown): MediaItem {
  const { isLivePhoto, livePhotoDuration } = liveMeta(dig(d, -1));
  return { ...parseBaseMedia(d), isLivePhoto, livePhotoDuration };
}

function parseAlbumItemsPage(data: JsonArray): AlbumItemsPage {
  const hdr = dig(data, 3);
  const ts = dig(hdr, 2);
  return {
    ...parsePage(data, parseAlbumItem, 1, 2),
    mediaKey: dig(hdr, 0) as string | undefined,
    title: dig(hdr, 1) as string | undefined,
    owner: parseActor(dig(hdr, 5)),
    startTimestamp: dig(ts, 5) as [number, number] | undefined,
    endTimestamp: dig(ts, 6) as [number, number] | undefined,
    lastActivityTimestamp: dig(ts, 7) as number | undefined,
    creationTimestamp: dig(ts, 8) as number | undefined,
    newestOperationTimestamp: dig(ts, 9) as number | undefined,
    itemCount: dig(hdr, 21) as number | undefined,
    authKey: dig(hdr, 19) as string | undefined,
    members: asArray(dig(hdr, 9))?.map(parseActor),
  };
}

function parseBulkMediaInfoItem(d: unknown): BulkMediaInfo {
  const meta = dig(d, 1);
  return {
    mediaKey: dig(d, 0) as string,
    descriptionFull: dig(meta, 2) as string | undefined,
    fileName: dig(meta, 3) as string | undefined,
    timestamp: dig(meta, 6) as number | undefined,
    timezoneOffset: dig(meta, 7) as number | undefined,
    creationTimestamp: dig(meta, 8) as number | undefined,
    size: dig(meta, 9) as number | undefined,
    ...storageMeta(dig(meta, -1)),
  };
}

function parseItemInfoExt(data: JsonArray): ItemInfoExt {
  const root = dig(data, 0);
  const src = dig(root, 27);
  const pCode = dig(src, 0);
  const sCode = dig(src, 1, 2);
  let owner: Actor | null =
    Array.isArray(src) && src.length > 0 ? parseActor(dig(src, 3, 0) ?? dig(src, 4, 0)) : null;
  if (!owner?.actorId) owner = parseActor(dig(root, 28));
  const flags = asArray(dig(root, 12));
  return {
    mediaKey: dig(root, 0) as string | undefined,
    dedupKey: dig(root, 11) as string | undefined,
    descriptionFull: dig(root, 1) as string | undefined,
    fileName: dig(root, 2) as string | undefined,
    timestamp: dig(root, 3) as number | undefined,
    timezoneOffset: dig(root, 4) as number | undefined,
    size: dig(root, 5) as number | undefined,
    resWidth: dig(root, 6) as number | undefined,
    resHeight: dig(root, 7) as number | undefined,
    cameraInfo: dig(root, 23),
    albums: asArray(dig(root, 19))?.map(parseAlbum),
    source: [
      typeof pCode === 'number' ? (PRIMARY_SOURCE_MAP[pCode] ?? null) : null,
      typeof sCode === 'number' ? (SECONDARY_SOURCE_MAP[sCode] ?? null) : null,
    ],
    ...storageMeta(dig(root, 30)),
    savedToYourPhotos: flags ? !flags.some((sub) => Array.isArray(sub) && sub.includes(20)) : false,
    owner,
    geoLocation: {
      coordinates: (dig(root, 9, 0) ?? dig(root, 13, 0)) as number[] | undefined,
      name: dig(root, 13, 2, 0, 1, 0, 0) as string | undefined,
      mapThumb: dig(data, 1) as string | undefined,
    },
    other: dig(root, 31) as string | undefined,
  };
}

function parseItemInfo(data: JsonArray): ItemInfo {
  const root = asArray(dig(data, 0));
  const ext = root?.find((e) => isRecord(e) && Object.keys(e).some((k) => VRSE_UB_KNOWN_KEYS.has(k)));
  const fav = asArray(dig(ext, '163238866'));
  const { isLivePhoto, livePhotoDuration, block: liveBlock } = liveMeta(ext);
  return {
    mediaKey: dig(root, 0) as string | undefined,
    dedupKey: dig(root, 3) as string | undefined,
    resWidth: dig(root, 1, 1) as number | undefined,
    resHeight: dig(root, 1, 2) as number | undefined,
    isPartialUpload: dig(root, 12, 0) === 20,
    timestamp: dig(root, 2) as number | undefined,
    timezoneOffset: dig(root, 4) as number | undefined,
    creationTimestamp: dig(root, 5) as number | undefined,
    downloadUrl: dig(data, 1) as string | undefined,
    downloadOriginalUrl: dig(data, 7) as string | undefined,
    savedToYourPhotos: (fav?.length ?? 0) > 0,
    isArchived: dig(root, 13) as boolean | undefined,
    ...storageMeta(dig(ext, '318563170', 0)),
    isFavorite: dig(fav, 0) as boolean | undefined,
    duration: dig(ext, '76647426', 0) as number | undefined,
    isLivePhoto,
    livePhotoDuration,
    livePhotoVideoDownloadUrl: dig(liveBlock, 3) as string | undefined,
    trashTimestamp: dig(ext, '225032867', 0) as number | undefined,
    descriptionFull: dig(data, 10) as string | undefined,
    thumb: dig(data, 12) as string | undefined,
    cameraInfo: dig(root, 1, 8, 4),
  };
}

export type ParsedRpcResult =
  | LibraryTimelinePage | LibraryGenericPage | LockedFolderPage | LinksPage
  | AlbumsPage | AlbumItemsPage | PartnerSharedItemsPage | TrashPage
  | ItemInfo | ItemInfoExt | BulkMediaInfo[] | DownloadTokenCheck | StorageQuota | RemoteMatch[] | null;

const PARSER_REGISTRY: Readonly<Record<string, (data: JsonArray) => ParsedRpcResult>> = {
  [RPC_IDS.GET_ITEMS_BY_TAKEN_DATE]: (d): LibraryTimelinePage => ({
    ...parsePage(d, parseLibraryItem),
    lastItemTimestamp: parseInt(String(dig(d, 2)), 10),
  }),
  [RPC_IDS.GET_LOCKED_FOLDER_ITEMS]: (d): LockedFolderPage => parsePage(d, parseLockedItem, 1, 0),
  [RPC_IDS.SEARCH]: (d): LibraryGenericPage => parsePage(d, parseLibraryItem),
  [RPC_IDS.GET_SHARED_LINKS]: (d): LinksPage => parsePage(d, parseLink),
  [RPC_IDS.GET_ALBUMS]: (d): AlbumsPage => parsePage(d, parseAlbum),
  [RPC_IDS.GET_ALBUM_PAGE]: parseAlbumItemsPage,
  [RPC_IDS.GET_PARTNER_SHARED_MEDIA]: (d): PartnerSharedItemsPage => ({
    ...parsePage(d, parsePartnerItem, 1, 0),
    members: asArray(dig(d, 2))?.map(parseActor),
    partnerActorId: dig(d, 4) as string | undefined,
    gaiaId: dig(d, 5) as string | undefined,
  }),
  [RPC_IDS.GET_TRASH_ITEMS]: (d): TrashPage => parsePage(d, parseBaseMedia),
  [RPC_IDS.GET_ITEM_INFO]: parseItemInfo,
  [RPC_IDS.GET_ITEM_INFO_EXT]: parseItemInfoExt,
  [RPC_IDS.GET_BATCH_MEDIA_INFO]: (d) => d.map(parseBulkMediaInfoItem),
  [RPC_IDS.CHECK_DOWNLOAD_TOKEN]: (d): DownloadTokenCheck => {
    const e = dig(d, 0, 0, 0, 2, 0);
    return {
      fileName: dig(e, 0) as string | undefined,
      downloadUrl: dig(e, 1) as string | undefined,
      downloadSize: dig(e, 2) as number | undefined,
      unzippedSize: dig(e, 3) as number | undefined,
    };
  },
  [RPC_IDS.GET_STORAGE_QUOTA]: (d): StorageQuota => ({
    totalUsed: dig(d, 6, 0) as number | undefined,
    totalAvailable: dig(d, 6, 1) as number | undefined,
    usedByGPhotos: dig(d, 6, 3) as number | undefined,
  }),
  [RPC_IDS.GET_REMOTE_MATCHES_BY_HASH]: (d): RemoteMatch[] =>
    asArray(dig(d, 0))?.map((entry) => ({
      hash: dig(entry, 0) as string | undefined,
      ...parseBaseMedia(dig(entry, 1)),
      cameraInfo: dig(entry, 1, 1, 8),
    })) ?? [],
};

export function parseRpcResponse(data: unknown, rpcid: string): unknown {
  if (!Array.isArray(data) || data.length === 0) return null;
  return PARSER_REGISTRY[rpcid]?.(data) ?? null;
}

export default parseRpcResponse;
