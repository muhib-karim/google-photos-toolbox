import type {
  Album,
  ExifToolSidecarRecord,
  ImmichMigrationManifest,
  MediaItem,
  MigrationAlbumRecord,
  MigrationAssetRecord,
  MigrationExportOptions,
  MigrationExportResult,
  MigrationPreflightReport,
} from '../types';
import { normalizeGeoCoordinates } from './geo';

const MAX_VALID_DATE_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999);
const FORMULA_INJECTION_PREFIXES = new Set(['=', '+', '-', '@', '\t', '\r', '\n']);
const LEADING_WS_AND_ZW_RE = /^[\s\u200B-\u200D\uFEFF]+/;

export interface ImmichManifestOptions {
  account?: string;
  albumMembership?: ReadonlyMap<string, ReadonlySet<string>>;
  exportedAt?: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function pad4(n: number): string {
  return String(n).padStart(4, '0');
}

/**
 * Strips NUL and ASCII control characters (`\x00-\x08`, `\x0b`, `\x0c`, `\x0e-\x1f`)
 * while preserving `\t`, `\n`, and `\r`. Fast-paths clean strings with zero allocation.
 */
function stripControlChars(input: string, stripNewlines = false): string {
  let dirty = false;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (
      code <= 0x08 ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      (stripNewlines && (code === 0x0a || code === 0x0d))
    ) {
      dirty = true;
      break;
    }
  }
  if (!dirty) return input;

  let out = '';
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (
      code <= 0x08 ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      (stripNewlines && (code === 0x0a || code === 0x0d))
    ) {
      continue;
    }
    out += input[i];
  }
  return out;
}

function toValidTimestampMs(ms: number | undefined): number | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return null;
  if (ms <= 0 || ms > MAX_VALID_DATE_MS) return null;
  return Math.trunc(ms);
}

function safeIsoString(tsMs: number | null): string | null {
  if (tsMs === null) return null;
  try {
    return new Date(tsMs).toISOString();
  } catch {
    return null;
  }
}

/**
 * Normalizes Google Photos `timezoneOffset` (which may be milliseconds such as
 * `3_600_000` for +01:00, or seconds such as `3600`) into integer seconds.
 */
function normalizeTimezoneSeconds(rawOffset: number | undefined): number {
  if (typeof rawOffset !== 'number' || !Number.isFinite(rawOffset)) return 0;
  const sec =
    Math.abs(rawOffset) > 86_400 ? Math.round(rawOffset / 1000) : Math.round(rawOffset);
  if (Math.abs(sec) > 86_400) return 0;
  return sec === 0 ? 0 : sec;
}

function formatExifDateTime(tsMs: number, tzSec: number): string | undefined {
  const localWallMs = tsMs + tzSec * 1000;
  if (!Number.isFinite(localWallMs) || localWallMs <= 0 || localWallMs > MAX_VALID_DATE_MS) {
    return undefined;
  }
  const d = new Date(localWallMs);
  if (Number.isNaN(d.getTime())) return undefined;
  return (
    `${pad4(d.getUTCFullYear())}:${pad2(d.getUTCMonth() + 1)}:${pad2(d.getUTCDate())} ` +
    `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`
  );
}

function formatExifOffset(tzSec: number): string {
  const sign = tzSec < 0 ? '-' : '+';
  const absSec = Math.abs(Math.trunc(tzSec));
  const hours = Math.floor(absSec / 3600);
  const mins = Math.floor((absSec % 3600) / 60);
  return `${sign}${pad2(hours)}:${pad2(mins)}`;
}

function extractValidCoordinates(item: MediaItem): [number, number] | null {
  return normalizeGeoCoordinates(item.geoLocation?.coordinates);
}

function resolveFileName(item: MediaItem): string {
  const raw = typeof item.fileName === 'string' ? stripControlChars(item.fileName, true).trim() : '';
  if (raw.length > 0) return raw;
  const fallbackKey = stripControlChars(item.mediaKey || 'unknown', true).trim() || 'unknown';
  return `${fallbackKey}.bin`;
}

function fallbackMediaFileName(item: MediaItem): string {
  const rawKey = stripControlChars(item.mediaKey || 'unknown', true).trim();
  const safeParts = rawKey
    .split(/[/\\]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && part !== '.' && part !== '..');
  const safeKey = safeParts.length > 0 ? safeParts[safeParts.length - 1] : 'unknown';
  return `${safeKey}.bin`;
}

function sanitizeExifSourceFile(item: MediaItem): string {
  const raw = resolveFileName(item);
  // Reduce untrusted filenames to a safe basename (strip path separators and traversal segments)
  const parts = raw
    .split(/[/\\]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const lastPart = parts.length > 0 ? parts[parts.length - 1] : '';
  const baseName =
    !lastPart || lastPart === '.' || lastPart === '..'
      ? fallbackMediaFileName(item)
      : lastPart;
  // Prevent ExifTool CLI option injection when filenames start with '-'
  if (baseName.startsWith('-')) {
    return `./${baseName}`;
  }
  return baseName;
}

function sanitizeJsCommentLine(raw: string | undefined, fallback = ''): string {
  const cleaned = stripControlChars(raw ?? '', true)
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .replace(/\*\//g, '')
    .trim();
  return cleaned.length > 0 ? cleaned : fallback;
}

function resolveDescription(item: MediaItem): string {
  const raw = item.descriptionFull ?? item.descriptionShort ?? '';
  const cleaned = stripControlChars(raw);
  return cleaned.trim().length > 0 ? cleaned : '';
}

interface AlbumIndex {
  albumTitleByKey: Map<string, string>;
  itemKeyToAlbumKeys: Map<string, Set<string>>;
}

function buildAlbumIndex(
  albums: readonly Album[],
  albumMembership?: ReadonlyMap<string, ReadonlySet<string>>
): AlbumIndex {
  const albumTitleByKey = new Map<string, string>();
  for (let i = 0; i < albums.length; i++) {
    const alb = albums[i];
    const cleanTitle = stripControlChars(alb.title ?? '', true).trim() || 'Untitled Album';
    albumTitleByKey.set(alb.mediaKey, cleanTitle);
  }

  const itemKeyToAlbumKeys = new Map<string, Set<string>>();
  if (albumMembership) {
    for (const [albumKey, memberKeys] of albumMembership) {
      for (const memberKey of memberKeys) {
        let bucket = itemKeyToAlbumKeys.get(memberKey);
        if (!bucket) {
          bucket = new Set<string>();
          itemKeyToAlbumKeys.set(memberKey, bucket);
        }
        bucket.add(albumKey);
      }
    }
  }

  return { albumTitleByKey, itemKeyToAlbumKeys };
}

function collectItemAlbumKeys(item: MediaItem, albumIndex: AlbumIndex): Set<string> {
  const keys = new Set<string>();
  const byMedia = albumIndex.itemKeyToAlbumKeys.get(item.mediaKey);
  if (byMedia) {
    for (const k of byMedia) keys.add(k);
  }
  if (item.dedupKey) {
    const byDedup = albumIndex.itemKeyToAlbumKeys.get(item.dedupKey);
    if (byDedup) {
      for (const k of byDedup) keys.add(k);
    }
  }
  if (item.sourceAlbumMediaKey) {
    keys.add(item.sourceAlbumMediaKey);
  }
  return keys;
}

function resolveItemAlbumTitlesFromKeys(
  item: MediaItem,
  albumKeys: ReadonlySet<string>,
  albumIndex: AlbumIndex
): string[] {
  const titles = new Set<string>();

  for (const key of albumKeys) {
    const title = albumIndex.albumTitleByKey.get(key);
    if (title) {
      titles.add(title);
    } else if (key === item.sourceAlbumMediaKey && item.sourceAlbumTitle?.trim()) {
      titles.add(stripControlChars(item.sourceAlbumTitle, true).trim());
    } else {
      titles.add(stripControlChars(key, true).trim() || 'Untitled Album');
    }
  }

  if (albumKeys.size === 0 && item.sourceAlbumTitle?.trim()) {
    titles.add(stripControlChars(item.sourceAlbumTitle, true).trim());
  }

  return Array.from(titles).sort();
}

function resolveItemAlbumTitles(item: MediaItem, albumIndex: AlbumIndex): string[] {
  return resolveItemAlbumTitlesFromKeys(item, collectItemAlbumKeys(item, albumIndex), albumIndex);
}

function hasItemAlbumLink(item: MediaItem, albumIndex: AlbumIndex): boolean {
  if (albumIndex.itemKeyToAlbumKeys.has(item.mediaKey)) return true;
  if (item.dedupKey && albumIndex.itemKeyToAlbumKeys.has(item.dedupKey)) return true;
  if (item.sourceAlbumMediaKey && item.sourceAlbumMediaKey.trim().length > 0) return true;
  if (item.sourceAlbumTitle && item.sourceAlbumTitle.trim().length > 0) return true;
  return false;
}

function formatStampForFilename(exportedAt: string): string {
  const parsed = Date.parse(exportedAt);
  const d = Number.isFinite(parsed) ? new Date(parsed) : new Date();
  return (
    `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}-` +
    `${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}`
  );
}

function guardCsvFormula(value: string): string {
  if (value.length === 0) return value;
  if (FORMULA_INJECTION_PREFIXES.has(value[0])) {
    return `'${value}`;
  }
  const trimmedStart = value.replace(LEADING_WS_AND_ZW_RE, '');
  if (trimmedStart.length > 0 && FORMULA_INJECTION_PREFIXES.has(trimmedStart[0])) {
    return `'${value}`;
  }
  return value;
}

function finalizePreflightReport(
  totalItems: number,
  enrichedCount: number,
  withFileNameCount: number,
  withDescriptionCount: number,
  withGpsCount: number,
  withAlbumLinkCount: number,
  albumCount: number
): MigrationPreflightReport {
  const enrichedPercent =
    totalItems === 0 ? 0 : Math.round((enrichedCount / totalItems) * 1000) / 10;

  const warnings: string[] = [];
  if (totalItems === 0) {
    warnings.push('No media items available to export. Sync your library first.');
  } else {
    if (enrichedPercent < 50) {
      warnings.push(
        `Only ${enrichedPercent}% of items (${enrichedCount}/${totalItems}) are enriched. ` +
          'Run EWgK9e Metadata Enrichment before exporting to include original filenames, file sizes, and full descriptions.'
      );
    }
    const missingNames = totalItems - withFileNameCount;
    if (missingNames > 0) {
      warnings.push(
        `${missingNames} item${missingNames === 1 ? '' : 's'} lack original filenames and will fall back to "<mediaKey>.bin".`
      );
    }
  }

  if (albumCount > 0 && withAlbumLinkCount === 0) {
    warnings.push(
      `Found ${albumCount} album${albumCount === 1 ? '' : 's'}, but 0 items have album links. ` +
        'Include an album membership scan before exporting to preserve album assignments.'
    );
  }

  return {
    totalItems,
    enrichedCount,
    enrichedPercent,
    withFileNameCount,
    withDescriptionCount,
    withGpsCount,
    withAlbumLinkCount,
    albumCount,
    warnings,
  };
}

function escapeCsvCell(value: unknown, isUntrustedText = false): string {
  if (value === undefined || value === null) return '';
  const raw = String(value);
  const safe = isUntrustedText ? guardCsvFormula(raw) : raw;
  if (
    safe.includes(',') ||
    safe.includes('"') ||
    safe.includes('\n') ||
    safe.includes('\r')
  ) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Single-pass O(n) preflight readiness report for migration exports.
 */
export function buildMigrationPreflight(
  items: readonly MediaItem[],
  albums: readonly Album[],
  albumMembership?: ReadonlyMap<string, ReadonlySet<string>>
): MigrationPreflightReport {
  const albumIndex = buildAlbumIndex(albums, albumMembership);

  const totalItems = items.length;
  let enrichedCount = 0;
  let withFileNameCount = 0;
  let withDescriptionCount = 0;
  let withGpsCount = 0;
  let withAlbumLinkCount = 0;

  for (let i = 0; i < totalItems; i++) {
    const item = items[i];
    const hasFileName = typeof item.fileName === 'string' && item.fileName.trim().length > 0;
    const isEnriched =
      (typeof item.enrichedAt === 'number' && item.enrichedAt > 0) ||
      hasFileName ||
      item.size != null;

    if (isEnriched) enrichedCount++;
    if (hasFileName) withFileNameCount++;
    if (resolveDescription(item).length > 0) withDescriptionCount++;
    if (extractValidCoordinates(item) !== null) withGpsCount++;
    if (hasItemAlbumLink(item, albumIndex)) withAlbumLinkCount++;
  }

  return finalizePreflightReport(
    totalItems,
    enrichedCount,
    withFileNameCount,
    withDescriptionCount,
    withGpsCount,
    withAlbumLinkCount,
    albums.length
  );
}

/**
 * Builds a deterministic Immich migration manifest (`gptb-immich-manifest/1.0`)
 * with safe timestamp handling, deterministic filename fallbacks, and dual-key
 * (`mediaKey` or `dedupKey`) album linkage.
 */
export function buildImmichManifest(
  items: readonly MediaItem[],
  albums: readonly Album[],
  options: ImmichManifestOptions = {}
): ImmichMigrationManifest {
  const exportedAt = options.exportedAt ?? new Date().toISOString();
  const account = stripControlChars(options.account ?? '', true).trim() || 'unknown';
  // Build album index & preflight stats in a SINGLE O(n) pass (zero duplicate library scan).
  const albumIndex = buildAlbumIndex(albums, options.albumMembership);

  const albumMediaKeysMap = new Map<string, string[]>();
  const albumFilenamesMap = new Map<string, Set<string>>();
  for (let i = 0; i < albums.length; i++) {
    albumMediaKeysMap.set(albums[i].mediaKey, []);
    albumFilenamesMap.set(albums[i].mediaKey, new Set<string>());
  }

  let enrichedCount = 0;
  let withFileNameCount = 0;
  let withDescriptionCount = 0;
  let withGpsCount = 0;
  let withAlbumLinkCount = 0;

  const assets: MigrationAssetRecord[] = new Array(items.length);

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const hasFileName = typeof item.fileName === 'string' && item.fileName.trim().length > 0;
    const isEnriched =
      (typeof item.enrichedAt === 'number' && item.enrichedAt > 0) ||
      hasFileName ||
      item.size != null;
    if (isEnriched) enrichedCount++;
    if (hasFileName) withFileNameCount++;

    const fileName = resolveFileName(item);
    const description = resolveDescription(item);
    if (description.length > 0) withDescriptionCount++;

    const timestampMs = toValidTimestampMs(item.timestamp);
    const creationMs = toValidTimestampMs(item.creationTimestamp);
    const coords = extractValidCoordinates(item);
    if (coords !== null) withGpsCount++;

    const itemAlbumKeys = collectItemAlbumKeys(item, albumIndex);
    if (
      itemAlbumKeys.size > 0 ||
      (item.sourceAlbumTitle && item.sourceAlbumTitle.trim().length > 0)
    ) {
      withAlbumLinkCount++;
    }
    const albumTitles = resolveItemAlbumTitlesFromKeys(item, itemAlbumKeys, albumIndex);

    for (const albumKey of itemAlbumKeys) {
      const keyList = albumMediaKeysMap.get(albumKey);
      const nameSet = albumFilenamesMap.get(albumKey);
      if (keyList && nameSet) {
        keyList.push(item.mediaKey);
        nameSet.add(fileName);
      }
    }

    const rawLocName = item.geoLocation?.name ? stripControlChars(item.geoLocation.name) : '';

    assets[i] = {
      mediaKey: item.mediaKey,
      dedupKey: item.dedupKey,
      fileName,
      originalTakenAt: safeIsoString(timestampMs),
      timestampMs,
      timezoneOffsetSec: normalizeTimezoneSeconds(item.timezoneOffset),
      creationTime: safeIsoString(creationMs),
      description,
      isFavorite: Boolean(item.isFavorite),
      isArchived: Boolean(item.isArchived),
      latitude: coords ? coords[0] : null,
      longitude: coords ? coords[1] : null,
      locationName: rawLocName.trim().length > 0 ? rawLocName : null,
      durationMs:
        typeof item.duration === 'number' && Number.isFinite(item.duration) && item.duration >= 0
          ? item.duration
          : null,
      resWidth:
        typeof item.resWidth === 'number' && Number.isFinite(item.resWidth) && item.resWidth > 0
          ? item.resWidth
          : null,
      resHeight:
        typeof item.resHeight === 'number' && Number.isFinite(item.resHeight) && item.resHeight > 0
          ? item.resHeight
          : null,
      sizeBytes:
        typeof item.size === 'number' && Number.isFinite(item.size) && item.size >= 0
          ? item.size
          : null,
      isOriginalQuality: item.isOriginalQuality ?? null,
      takesUpSpace: item.takesUpSpace ?? null,
      albums: albumTitles,
    };
  }

  const stats = finalizePreflightReport(
    items.length,
    enrichedCount,
    withFileNameCount,
    withDescriptionCount,
    withGpsCount,
    withAlbumLinkCount,
    albums.length
  );

  const albumRecords: MigrationAlbumRecord[] = albums.map((album) => {
    const mediaKeys = albumMediaKeysMap.get(album.mediaKey) ?? [];
    const filenames = Array.from(albumFilenamesMap.get(album.mediaKey) ?? []);
    return {
      id: album.mediaKey,
      albumName: albumIndex.albumTitleByKey.get(album.mediaKey) ?? 'Untitled Album',
      isShared: Boolean(album.isShared),
      itemCount: mediaKeys.length > 0 ? mediaKeys.length : (album.itemCount ?? 0),
      assetMediaKeys: mediaKeys,
      assetFilenames: filenames,
    };
  });

  return {
    schemaVersion: 'gptb-immich-manifest/1.0',
    generator: 'Google Photos Toolbox',
    exportedAt,
    account,
    stats,
    albums: albumRecords,
    assets,
  };
}

/**
 * Builds an ExifTool `-json=` sidecar import array suitable for PhotoPrism,
 * DigiKam, Lightroom, or direct `exiftool -json=sidecars.json .` execution.
 *
 * Sanitizes control characters and prevents leading-`-` CLI flag injection on
 * `SourceFile`.
 */
export function buildPhotoPrismExifToolSidecars(
  items: readonly MediaItem[],
  albums: readonly Album[],
  albumMembership?: ReadonlyMap<string, ReadonlySet<string>>
): ExifToolSidecarRecord[] {
  const albumIndex = buildAlbumIndex(albums, albumMembership);
  const records: ExifToolSidecarRecord[] = new Array(items.length);

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const record: ExifToolSidecarRecord = {
      SourceFile: sanitizeExifSourceFile(item),
    };

    const tzSec = normalizeTimezoneSeconds(item.timezoneOffset);
    const tsMs = toValidTimestampMs(item.timestamp);
    if (tsMs !== null) {
      const dto = formatExifDateTime(tsMs, tzSec);
      if (dto) {
        record.DateTimeOriginal = dto;
        record.OffsetTimeOriginal = formatExifOffset(tzSec);
      }
    }

    const creationMs = toValidTimestampMs(item.creationTimestamp);
    if (creationMs !== null) {
      const cd = formatExifDateTime(creationMs, tzSec);
      if (cd) {
        record.CreateDate = cd;
      }
    }

    const description = resolveDescription(item);
    if (description.length > 0) {
      record.Description = description;
      record.ImageDescription = description;
      record['XMP-dc:Description'] = description;
    }

    const coords = extractValidCoordinates(item);
    if (coords !== null) {
      const [lat, lng] = coords;
      record.GPSLatitude = Math.abs(lat);
      record.GPSLatitudeRef = lat < 0 ? 'S' : 'N';
      record.GPSLongitude = Math.abs(lng);
      record.GPSLongitudeRef = lng < 0 ? 'W' : 'E';
    }

    const keywords = resolveItemAlbumTitles(item, albumIndex);
    if (keywords.length > 0) {
      record.Keywords = keywords;
    }

    if (item.isFavorite === true) {
      record.Rating = 5;
    }

    if (item.isArchived === true) {
      record['XMP:Label'] = 'Archived';
    }

    records[i] = record;
  }

  return records;
}

/**
 * Generates a self-contained, zero-dependency Node 22+ `.mjs` companion script
 * (`immich-sync-albums.mjs`) that reads `IMMICH_URL` and `IMMICH_API_KEY` from
 * environment variables, resolves uploaded assets via `/api/search/metadata`,
 * and creates/populates albums via `/api/albums` with `--dry-run` support.
 */
export function buildImmichAlbumSyncScript(manifest: ImmichMigrationManifest): string {
  const albumMap = manifest.albums.map((album) => ({
    id: album.id,
    albumName: album.albumName,
    assetFilenames: album.assetFilenames,
  }));

  const safeSchema = sanitizeJsCommentLine(manifest.schemaVersion, 'gptb-immich-manifest/1.0');
  const safeAccount = sanitizeJsCommentLine(manifest.account, 'unknown');
  const safeExportedAt = sanitizeJsCommentLine(manifest.exportedAt, '');
  const embeddedAlbumsJson = JSON.stringify(albumMap, null, 2)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

  return `#!/usr/bin/env node
// Google Photos Toolbox — Immich Album Sync Companion Script (Node 22+)
//
// Schema: ${safeSchema}
// Account: ${safeAccount}
// Exported: ${safeExportedAt}
//
// Usage:
//   IMMICH_URL="https://immich.example.com" IMMICH_API_KEY="your-key" node immich-sync-albums.mjs --dry-run
//   IMMICH_URL="https://immich.example.com" IMMICH_API_KEY="your-key" node immich-sync-albums.mjs

const DRY_RUN = process.argv.includes('--dry-run');
const RAW_URL = (process.env.IMMICH_URL ?? '').trim();
const API_KEY = (process.env.IMMICH_API_KEY ?? '').trim();

const ALBUMS = ${embeddedAlbumsJson};

if (!RAW_URL || !API_KEY) {
  console.error('Error: IMMICH_URL and IMMICH_API_KEY environment variables are required.');
  console.error('Example: IMMICH_URL="https://photos.local" IMMICH_API_KEY="secret" node immich-sync-albums.mjs --dry-run');
  process.exit(1);
}

const BASE_URL = RAW_URL.replace(/\\/+$/, '');

async function immichFetch(path, options = {}) {
  const res = await fetch(\`\${BASE_URL}\${path}\`, {
    ...options,
    headers: {
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      'x-api-key': API_KEY,
      ...(options.headers ?? {}),
    },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(\`Immich API \${options.method ?? 'GET'} \${path} failed (\${res.status}): \${body.slice(0, 300)}\`);
  }
  if (res.status === 204) return null;
  return res.json();
}

async function findAssetIdsByFilename(originalFileName) {
  const data = await immichFetch('/api/search/metadata', {
    method: 'POST',
    body: JSON.stringify({ originalFileName }),
  });
  const items = Array.isArray(data?.assets?.items)
    ? data.assets.items
    : Array.isArray(data)
      ? data
      : [];
  return items
    .filter((asset) => asset && typeof asset.id === 'string' && asset.originalFileName === originalFileName)
    .map((asset) => asset.id);
}

async function main() {
  console.log(\`[immich-sync] Starting album sync for \${ALBUMS.length} album(s) (dryRun=\${DRY_RUN})...\`);

  const existingAlbums = await immichFetch('/api/albums', { method: 'GET' });
  const existingByName = new Map();
  if (Array.isArray(existingAlbums)) {
    for (const alb of existingAlbums) {
      if (alb && typeof alb.albumName === 'string' && typeof alb.id === 'string') {
        existingByName.set(alb.albumName, alb.id);
      }
    }
  }

  const filenameCache = new Map();
  let createdCount = 0;
  let updatedCount = 0;
  let linkedAssets = 0;
  let missingFiles = 0;

  for (const album of ALBUMS) {
    const resolvedIds = new Set();
    for (const fileName of album.assetFilenames) {
      let ids = filenameCache.get(fileName);
      if (!ids) {
        ids = await findAssetIdsByFilename(fileName);
        filenameCache.set(fileName, ids);
      }
      if (ids.length === 0) {
        missingFiles++;
      } else {
        for (const id of ids) resolvedIds.add(id);
      }
    }

    const assetIds = Array.from(resolvedIds);
    const existingId = existingByName.get(album.albumName);

    if (DRY_RUN) {
      const action = existingId ? \`UPDATE existing album (\${existingId})\` : 'CREATE album';
      console.log(\`[dry-run] \${action} "\${album.albumName}" with \${assetIds.length}/\${album.assetFilenames.length} matched asset(s)\`);
      continue;
    }

    if (existingId) {
      if (assetIds.length > 0) {
        await immichFetch(\`/api/albums/\${encodeURIComponent(existingId)}/assets\`, {
          method: 'PUT',
          body: JSON.stringify({ ids: assetIds }),
        });
      }
      updatedCount++;
      linkedAssets += assetIds.length;
      console.log(\`[immich-sync] Updated "\${album.albumName}": linked \${assetIds.length} asset(s).\`);
    } else {
      const created = await immichFetch('/api/albums', {
        method: 'POST',
        body: JSON.stringify({
          albumName: album.albumName,
          assetIds,
        }),
      });
      if (created && typeof created.id === 'string') {
        existingByName.set(album.albumName, created.id);
      }
      createdCount++;
      linkedAssets += assetIds.length;
      console.log(\`[immich-sync] Created "\${album.albumName}": linked \${assetIds.length} asset(s).\`);
    }
  }

  console.log(
    \`[immich-sync] Done. created=\${createdCount}, updated=\${updatedCount}, linkedAssets=\${linkedAssets}, missingFiles=\${missingFiles}, dryRun=\${DRY_RUN}\`
  );
}

main().catch((err) => {
  console.error('[immich-sync] Fatal error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
`;
}

const PORTABLE_CSV_HEADERS = [
  'mediaKey',
  'dedupKey',
  'fileName',
  'originalTakenAt',
  'timestampMs',
  'timezoneOffsetSec',
  'creationTime',
  'description',
  'isFavorite',
  'isArchived',
  'latitude',
  'longitude',
  'locationName',
  'durationMs',
  'resWidth',
  'resHeight',
  'sizeBytes',
  'isOriginalQuality',
  'takesUpSpace',
  'albums',
] as const;

function buildPortableCsv(assets: readonly MigrationAssetRecord[]): string {
  const lines: string[] = [PORTABLE_CSV_HEADERS.join(',')];

  for (let i = 0; i < assets.length; i++) {
    const a = assets[i];
    const row = [
      escapeCsvCell(a.mediaKey, true),
      escapeCsvCell(a.dedupKey, true),
      escapeCsvCell(a.fileName, true),
      escapeCsvCell(a.originalTakenAt ?? '', false),
      escapeCsvCell(a.timestampMs ?? '', false),
      escapeCsvCell(a.timezoneOffsetSec, false),
      escapeCsvCell(a.creationTime ?? '', false),
      escapeCsvCell(a.description, true),
      escapeCsvCell(a.isFavorite, false),
      escapeCsvCell(a.isArchived, false),
      escapeCsvCell(a.latitude ?? '', false),
      escapeCsvCell(a.longitude ?? '', false),
      escapeCsvCell(a.locationName ?? '', true),
      escapeCsvCell(a.durationMs ?? '', false),
      escapeCsvCell(a.resWidth ?? '', false),
      escapeCsvCell(a.resHeight ?? '', false),
      escapeCsvCell(a.sizeBytes ?? '', false),
      escapeCsvCell(a.isOriginalQuality ?? '', false),
      escapeCsvCell(a.takesUpSpace ?? '', false),
      escapeCsvCell(a.albums.join('; '), true),
    ];
    lines.push(row.join(','));
  }

  return lines.join('\r\n');
}

/**
 * Exports a migration bundle in any of the 4 supported formats:
 * `'immich'`, `'photoprism-exiftool'`, `'portable-json'`, or `'portable-csv'`.
 */
export function exportMigrationBundle(
  items: readonly MediaItem[],
  albums: readonly Album[],
  options: MigrationExportOptions
): MigrationExportResult {
  const exportedAt = options.exportedAt ?? new Date().toISOString();
  const stamp = formatStampForFilename(exportedAt);
  const manifestOptions: ImmichManifestOptions = {
    account: options.account,
    albumMembership: options.albumMembership,
    exportedAt,
  };

  switch (options.format) {
    case 'immich': {
      const manifest = buildImmichManifest(items, albums, manifestOptions);
      return {
        format: 'immich',
        fileName: `google-photos-immich-manifest-${stamp}.json`,
        mimeType: 'application/json;charset=utf-8',
        content: JSON.stringify(manifest, null, 2),
        assetCount: manifest.assets.length,
        albumCount: manifest.albums.length,
        preflight: manifest.stats,
      };
    }

    case 'photoprism-exiftool': {
      const preflight = buildMigrationPreflight(items, albums, options.albumMembership);
      const sidecars = buildPhotoPrismExifToolSidecars(items, albums, options.albumMembership);
      return {
        format: 'photoprism-exiftool',
        fileName: `google-photos-exiftool-sidecars-${stamp}.json`,
        mimeType: 'application/json;charset=utf-8',
        content: JSON.stringify(sidecars, null, 2),
        assetCount: sidecars.length,
        albumCount: albums.length,
        preflight,
      };
    }

    case 'portable-json': {
      const manifest = buildImmichManifest(items, albums, manifestOptions);
      const portable = {
        schemaVersion: 'gptb-portable-json/1.0',
        generator: manifest.generator,
        exportedAt: manifest.exportedAt,
        account: manifest.account,
        stats: manifest.stats,
        albums: manifest.albums,
        assets: manifest.assets,
      };
      return {
        format: 'portable-json',
        fileName: `google-photos-portable-${stamp}.json`,
        mimeType: 'application/json;charset=utf-8',
        content: JSON.stringify(portable, null, 2),
        assetCount: manifest.assets.length,
        albumCount: manifest.albums.length,
        preflight: manifest.stats,
      };
    }

    case 'portable-csv': {
      const manifest = buildImmichManifest(items, albums, manifestOptions);
      return {
        format: 'portable-csv',
        fileName: `google-photos-portable-${stamp}.csv`,
        mimeType: 'text/csv;charset=utf-8',
        content: buildPortableCsv(manifest.assets),
        assetCount: manifest.assets.length,
        albumCount: manifest.albums.length,
        preflight: manifest.stats,
      };
    }

    default: {
      const exhaustive: never = options.format;
      throw new Error(`Unsupported migration export format: ${String(exhaustive)}`);
    }
  }
}
