import type {
  Album, ExifToolSidecarRecord, ImmichMigrationManifest, MediaItem,
  MigrationAlbumRecord, MigrationAssetRecord, MigrationExportOptions,
  MigrationExportResult, MigrationPreflightReport,
} from '../types';
import { normalizeGeoCoordinates } from './geo';
import { MAX_VALID_DATE_MS, escapeCsvCell, isValidDateMs, normalizeTimezoneSeconds, pad2, pad4, stripControlChars } from './shared';

export interface ImmichManifestOptions {
  account?: string;
  albumMembership?: ReadonlyMap<string, ReadonlySet<string>>;
  exportedAt?: string;
}

const toValidTs = (ms: number | undefined): number | null => (isValidDateMs(ms, MAX_VALID_DATE_MS) ? Math.trunc(ms) : null);
const safeIso = (ts: number | null): string | null => { if (ts === null) return null; try { return new Date(ts).toISOString(); } catch { return null; } };

function formatExifDate(tsMs: number, tzSec: number): string | undefined {
  const wall = tsMs + tzSec * 1000;
  if (!isValidDateMs(wall, MAX_VALID_DATE_MS)) return undefined;
  const d = new Date(wall);
  return Number.isNaN(d.getTime()) ? undefined : `${pad4(d.getUTCFullYear())}:${pad2(d.getUTCMonth() + 1)}:${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}

function formatExifOffset(tzSec: number): string {
  const abs = Math.abs(Math.trunc(tzSec));
  return `${tzSec < 0 ? '-' : '+'}${pad2(Math.floor(abs / 3600))}:${pad2(Math.floor((abs % 3600) / 60))}`;
}

const resolveFileName = (item: MediaItem): string =>
  (typeof item.fileName === 'string' ? stripControlChars(item.fileName, true).trim() : '') ||
  `${stripControlChars(item.mediaKey || 'unknown', true).trim() || 'unknown'}.bin`;

function sanitizeExifSourceFile(item: MediaItem): string {
  const cleanPart = (s: string) => s.split(/[/\\]+/).map((p) => p.trim()).filter((p) => p && p !== '.' && p !== '..');
  const rawParts = resolveFileName(item).split(/[/\\]+/).map((p) => p.trim()).filter(Boolean);
  const last = rawParts[rawParts.length - 1] ?? '';
  const base = !last || last === '.' || last === '..'
    ? `${cleanPart(stripControlChars(item.mediaKey || 'unknown', true).trim()).pop() || 'unknown'}.bin`
    : last;
  return base.startsWith('-') ? `./${base}` : base;
}

const sanitizeJsComment = (raw: string | undefined, fallback = ''): string =>
  stripControlChars(raw ?? '', true).replace(/[\r\n\u2028\u2029]+/g, ' ').replace(/\*\//g, '').trim() || fallback;

const resolveDesc = (item: MediaItem): string => {
  const cleaned = stripControlChars(item.descriptionFull ?? item.descriptionShort ?? '');
  return cleaned.trim() ? cleaned : '';
};

interface AlbumIndex { titleByKey: Map<string, string>; itemToAlbums: Map<string, Set<string>>; }

function buildAlbumIndex(albums: readonly Album[], membership?: ReadonlyMap<string, ReadonlySet<string>>): AlbumIndex {
  const titleByKey = new Map(albums.map((a) => [a.mediaKey, stripControlChars(a.title ?? '', true).trim() || 'Untitled Album']));
  const itemToAlbums = new Map<string, Set<string>>();
  if (membership) {
    for (const [albumKey, members] of membership) {
      for (const mk of members) {
        let s = itemToAlbums.get(mk);
        if (!s) itemToAlbums.set(mk, (s = new Set()));
        s.add(albumKey);
      }
    }
  }
  return { titleByKey, itemToAlbums };
}

function itemAlbumKeys(item: MediaItem, idx: AlbumIndex): Set<string> {
  const keys = new Set<string>();
  for (const k of idx.itemToAlbums.get(item.mediaKey) ?? []) keys.add(k);
  if (item.dedupKey) for (const k of idx.itemToAlbums.get(item.dedupKey) ?? []) keys.add(k);
  if (item.sourceAlbumMediaKey?.trim()) keys.add(item.sourceAlbumMediaKey);
  return keys;
}

function itemAlbumTitlesFromKeys(item: MediaItem, keys: ReadonlySet<string>, idx: AlbumIndex): string[] {
  const titles = new Set<string>();
  for (const k of keys) {
    const t = idx.titleByKey.get(k);
    if (t) titles.add(t);
    else if (k === item.sourceAlbumMediaKey && item.sourceAlbumTitle?.trim()) titles.add(stripControlChars(item.sourceAlbumTitle, true).trim());
    else titles.add(stripControlChars(k, true).trim() || 'Untitled Album');
  }
  if (keys.size === 0 && item.sourceAlbumTitle?.trim()) titles.add(stripControlChars(item.sourceAlbumTitle, true).trim());
  return Array.from(titles).sort();
}

function itemAlbumTitles(item: MediaItem, idx: AlbumIndex): string[] {
  return itemAlbumTitlesFromKeys(item, itemAlbumKeys(item, idx), idx);
}

const hasAlbumLink = (item: MediaItem, idx: AlbumIndex): boolean =>
  idx.itemToAlbums.has(item.mediaKey) ||
  Boolean(item.dedupKey && idx.itemToAlbums.has(item.dedupKey)) ||
  Boolean(item.sourceAlbumMediaKey?.trim() || item.sourceAlbumTitle?.trim());

function finalizePreflight(
  totalItems: number, enrichedCount: number, withFileNameCount: number,
  withDescriptionCount: number, withGpsCount: number, withAlbumLinkCount: number, albumCount: number
): MigrationPreflightReport {
  const enrichedPercent = totalItems === 0 ? 0 : Math.round((enrichedCount / totalItems) * 1000) / 10;
  const warnings: string[] = [];
  if (totalItems === 0) {
    warnings.push('No media items available to export. Sync your library first.');
  } else {
    if (enrichedPercent < 50) {
      warnings.push(`Only ${enrichedPercent}% of items (${enrichedCount}/${totalItems}) are enriched. Run EWgK9e Metadata Enrichment before exporting to include original filenames, file sizes, and full descriptions.`);
    }
    const missing = totalItems - withFileNameCount;
    if (missing > 0) warnings.push(`${missing} item${missing === 1 ? '' : 's'} lack original filenames and will fall back to "<mediaKey>.bin".`);
  }
  if (albumCount > 0 && withAlbumLinkCount === 0) {
    warnings.push(`Found ${albumCount} album${albumCount === 1 ? '' : 's'}, but 0 items have album links. Include an album membership scan before exporting to preserve album assignments.`);
  }
  return { totalItems, enrichedCount, enrichedPercent, withFileNameCount, withDescriptionCount, withGpsCount, withAlbumLinkCount, albumCount, warnings };
}

/** Single-pass O(n) preflight readiness report for migration exports. */
export function buildMigrationPreflight(
  items: readonly MediaItem[], albums: readonly Album[], albumMembership?: ReadonlyMap<string, ReadonlySet<string>>
): MigrationPreflightReport {
  const idx = buildAlbumIndex(albums, albumMembership);
  let enrichedCount = 0, withFileNameCount = 0, withDescriptionCount = 0, withGpsCount = 0, withAlbumLinkCount = 0;

  for (const item of items) {
    const hasName = typeof item.fileName === 'string' && item.fileName.trim().length > 0;
    if ((typeof item.enrichedAt === 'number' && item.enrichedAt > 0) || hasName || item.size != null) enrichedCount++;
    if (hasName) withFileNameCount++;
    if (resolveDesc(item)) withDescriptionCount++;
    if (normalizeGeoCoordinates(item.geoLocation?.coordinates)) withGpsCount++;
    if (hasAlbumLink(item, idx)) withAlbumLinkCount++;
  }

  return finalizePreflight(items.length, enrichedCount, withFileNameCount, withDescriptionCount, withGpsCount, withAlbumLinkCount, albums.length);
}

/** Builds a deterministic Immich migration manifest (gptb-immich-manifest/1.0) in a single O(n) pass. */
export function buildImmichManifest(
  items: readonly MediaItem[], albums: readonly Album[], options: ImmichManifestOptions = {}
): ImmichMigrationManifest {
  const exportedAt = options.exportedAt ?? new Date().toISOString();
  const account = stripControlChars(options.account ?? '', true).trim() || 'unknown';
  const idx = buildAlbumIndex(albums, options.albumMembership);

  const albumKeys = new Map<string, string[]>(albums.map((a) => [a.mediaKey, []]));
  const albumNames = new Map<string, Set<string>>(albums.map((a) => [a.mediaKey, new Set()]));
  const num = (v: number | undefined, min: number): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= min ? v : null);

  let enrichedCount = 0, withFileNameCount = 0, withDescriptionCount = 0, withGpsCount = 0, withAlbumLinkCount = 0;
  const assets: MigrationAssetRecord[] = new Array(items.length);

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const hasName = typeof item.fileName === 'string' && item.fileName.trim().length > 0;
    if ((typeof item.enrichedAt === 'number' && item.enrichedAt > 0) || hasName || item.size != null) enrichedCount++;
    if (hasName) withFileNameCount++;

    const fileName = resolveFileName(item);
    const description = resolveDesc(item);
    if (description) withDescriptionCount++;
    const tsMs = toValidTs(item.timestamp);
    const creationMs = toValidTs(item.creationTimestamp);
    const coords = normalizeGeoCoordinates(item.geoLocation?.coordinates);
    if (coords) withGpsCount++;

    const itemAlbums = itemAlbumKeys(item, idx);
    if (itemAlbums.size > 0 || Boolean(item.sourceAlbumTitle?.trim())) withAlbumLinkCount++;
    for (const ak of itemAlbums) {
      albumKeys.get(ak)?.push(item.mediaKey);
      albumNames.get(ak)?.add(fileName);
    }
    const loc = item.geoLocation?.name ? stripControlChars(item.geoLocation.name) : '';
    assets[i] = {
      mediaKey: item.mediaKey, dedupKey: item.dedupKey, fileName,
      originalTakenAt: safeIso(tsMs), timestampMs: tsMs,
      timezoneOffsetSec: normalizeTimezoneSeconds(item.timezoneOffset, false),
      creationTime: safeIso(creationMs), description,
      isFavorite: Boolean(item.isFavorite), isArchived: Boolean(item.isArchived),
      latitude: coords ? coords[0] : null, longitude: coords ? coords[1] : null,
      locationName: loc.trim() ? loc : null,
      durationMs: num(item.duration, 0), resWidth: num(item.resWidth, 1), resHeight: num(item.resHeight, 1),
      sizeBytes: num(item.size, 0), isOriginalQuality: item.isOriginalQuality ?? null, takesUpSpace: item.takesUpSpace ?? null,
      albums: itemAlbumTitlesFromKeys(item, itemAlbums, idx),
    };
  }

  const stats = finalizePreflight(items.length, enrichedCount, withFileNameCount, withDescriptionCount, withGpsCount, withAlbumLinkCount, albums.length);

  const albumRecords: MigrationAlbumRecord[] = albums.map((a) => {
    const keys = albumKeys.get(a.mediaKey) ?? [];
    return {
      id: a.mediaKey, albumName: idx.titleByKey.get(a.mediaKey) ?? 'Untitled Album',
      isShared: Boolean(a.isShared), itemCount: keys.length > 0 ? keys.length : (a.itemCount ?? 0),
      assetMediaKeys: keys, assetFilenames: Array.from(albumNames.get(a.mediaKey) ?? []),
    };
  });

  return { schemaVersion: 'gptb-immich-manifest/1.0', generator: 'Google Photos Toolbox', exportedAt, account, stats, albums: albumRecords, assets };
}

/** Builds an ExifTool -json= sidecar array for PhotoPrism / DigiKam / Lightroom. */
export function buildPhotoPrismExifToolSidecars(
  items: readonly MediaItem[], albums: readonly Album[], albumMembership?: ReadonlyMap<string, ReadonlySet<string>>
): ExifToolSidecarRecord[] {
  const idx = buildAlbumIndex(albums, albumMembership);
  return items.map((item) => {
    const rec: ExifToolSidecarRecord = { SourceFile: sanitizeExifSourceFile(item) };
    const tzSec = normalizeTimezoneSeconds(item.timezoneOffset, false);
    const tsMs = toValidTs(item.timestamp);
    if (tsMs !== null) {
      const dto = formatExifDate(tsMs, tzSec);
      if (dto) { rec.DateTimeOriginal = dto; rec.OffsetTimeOriginal = formatExifOffset(tzSec); }
    }
    const cMs = toValidTs(item.creationTimestamp);
    const cd = cMs !== null ? formatExifDate(cMs, tzSec) : undefined;
    if (cd) rec.CreateDate = cd;
    const desc = resolveDesc(item);
    if (desc) { rec.Description = desc; rec.ImageDescription = desc; rec['XMP-dc:Description'] = desc; }
    const coords = normalizeGeoCoordinates(item.geoLocation?.coordinates);
    if (coords) {
      rec.GPSLatitude = Math.abs(coords[0]); rec.GPSLatitudeRef = coords[0] < 0 ? 'S' : 'N';
      rec.GPSLongitude = Math.abs(coords[1]); rec.GPSLongitudeRef = coords[1] < 0 ? 'W' : 'E';
    }
    const keywords = itemAlbumTitles(item, idx);
    if (keywords.length > 0) rec.Keywords = keywords;
    if (item.isFavorite === true) rec.Rating = 5;
    if (item.isArchived === true) rec['XMP:Label'] = 'Archived';
    return rec;
  });
}

/** Generates a zero-dep Node 22+ companion script to sync albums into Immich. */
export function buildImmichAlbumSyncScript(manifest: ImmichMigrationManifest): string {
  const albumMap = manifest.albums.map(({ id, albumName, assetFilenames }) => ({ id, albumName, assetFilenames }));
  const json = JSON.stringify(albumMap, null, 2).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return `#!/usr/bin/env node
// Google Photos Toolbox — Immich Album Sync Companion Script
// Schema:   ${sanitizeJsComment(manifest.schemaVersion, 'gptb-immich-manifest/1.0')}
// Account:  ${sanitizeJsComment(manifest.account, 'unknown')}
// Exported: ${sanitizeJsComment(manifest.exportedAt)}
// Requires: Node.js 22+ (zero external dependencies)
// Security: Reads IMMICH_URL and IMMICH_API_KEY exclusively from env vars.
// Usage:
//   IMMICH_URL="https://immich.example.com" IMMICH_API_KEY="your-key" node immich-sync-albums.mjs --dry-run
//   IMMICH_URL="https://immich.example.com" IMMICH_API_KEY="your-key" node immich-sync-albums.mjs

const DRY_RUN = process.argv.includes('--dry-run');
const RAW_URL = (process.env.IMMICH_URL ?? '').trim();
const API_KEY = (process.env.IMMICH_API_KEY ?? '').trim();
const ALBUMS = ${json};

if (!RAW_URL || !API_KEY) {
  console.error('Error: IMMICH_URL and IMMICH_API_KEY environment variables are required.');
  process.exit(1);
}
const BASE_URL = RAW_URL.replace(/\\/+$/, '');

async function immichFetch(path, options = {}) {
  const res = await fetch(\`\${BASE_URL}\${path}\`, {
    ...options,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-api-key': API_KEY, ...(options.headers ?? {}) },
  });
  if (!res.ok) throw new Error(\`Immich API \${options.method ?? 'GET'} \${path} failed (\${res.status}): \${(await res.text().catch(() => '')).slice(0, 300)}\`);
  return res.status === 204 ? null : res.json();
}

async function findAssetIdsByFilename(originalFileName) {
  const data = await immichFetch('/api/search/metadata', { method: 'POST', body: JSON.stringify({ originalFileName }) });
  const items = Array.isArray(data?.assets?.items) ? data.assets.items : Array.isArray(data) ? data : [];
  return items.filter((a) => a && typeof a.id === 'string' && a.originalFileName === originalFileName).map((a) => a.id);
}

async function main() {
  console.log(\`[immich-sync] Starting album sync for \${ALBUMS.length} album(s) (dryRun=\${DRY_RUN})...\`);
  const existing = await immichFetch('/api/albums', { method: 'GET' });
  const byName = new Map((Array.isArray(existing) ? existing : []).filter((a) => a?.albumName && a?.id).map((a) => [a.albumName, a.id]));
  const cache = new Map();
  let created = 0, updated = 0, linked = 0, missing = 0;

  for (const album of ALBUMS) {
    const idsSet = new Set();
    for (const fileName of album.assetFilenames) {
      let ids = cache.get(fileName);
      if (!ids) { ids = await findAssetIdsByFilename(fileName); cache.set(fileName, ids); }
      if (ids.length === 0) missing++; else for (const id of ids) idsSet.add(id);
    }
    const assetIds = Array.from(idsSet);
    const existingId = byName.get(album.albumName);
    if (DRY_RUN) {
      console.log(\`[dry-run] \${existingId ? \`UPDATE existing album (\${existingId})\` : 'CREATE album'} "\${album.albumName}" with \${assetIds.length}/\${album.assetFilenames.length} matched asset(s)\`);
      continue;
    }
    if (existingId) {
      if (assetIds.length > 0) await immichFetch(\`/api/albums/\${encodeURIComponent(existingId)}/assets\`, { method: 'PUT', body: JSON.stringify({ ids: assetIds }) });
      updated++; linked += assetIds.length;
    } else {
      const res = await immichFetch('/api/albums', { method: 'POST', body: JSON.stringify({ albumName: album.albumName, assetIds }) });
      if (res?.id) byName.set(album.albumName, res.id);
      created++; linked += assetIds.length;
    }
  }
  console.log(\`[immich-sync] Done. created=\${created}, updated=\${updated}, linkedAssets=\${linked}, missingFiles=\${missing}, dryRun=\${DRY_RUN}\`);
}

main().catch((err) => { console.error('[immich-sync] Fatal error:', err instanceof Error ? err.message : String(err)); process.exit(1); });
`;
}

const PORTABLE_CSV_HEADERS = [
  'mediaKey', 'dedupKey', 'fileName', 'originalTakenAt', 'timestampMs', 'timezoneOffsetSec',
  'creationTime', 'description', 'isFavorite', 'isArchived', 'latitude', 'longitude',
  'locationName', 'durationMs', 'resWidth', 'resHeight', 'sizeBytes', 'isOriginalQuality', 'takesUpSpace', 'albums',
] as const;

function buildPortableCsv(assets: readonly MigrationAssetRecord[]): string {
  const lines = [PORTABLE_CSV_HEADERS.join(',')];
  for (const a of assets) {
    lines.push([
      escapeCsvCell(a.mediaKey, true), escapeCsvCell(a.dedupKey, true), escapeCsvCell(a.fileName, true),
      escapeCsvCell(a.originalTakenAt ?? ''), escapeCsvCell(a.timestampMs ?? ''), escapeCsvCell(a.timezoneOffsetSec),
      escapeCsvCell(a.creationTime ?? ''), escapeCsvCell(a.description, true), escapeCsvCell(a.isFavorite),
      escapeCsvCell(a.isArchived), escapeCsvCell(a.latitude ?? ''), escapeCsvCell(a.longitude ?? ''),
      escapeCsvCell(a.locationName ?? '', true), escapeCsvCell(a.durationMs ?? ''), escapeCsvCell(a.resWidth ?? ''),
      escapeCsvCell(a.resHeight ?? ''), escapeCsvCell(a.sizeBytes ?? ''), escapeCsvCell(a.isOriginalQuality ?? ''),
      escapeCsvCell(a.takesUpSpace ?? ''), escapeCsvCell(a.albums.join('; '), true),
    ].join(','));
  }
  return lines.join('\r\n');
}

export function exportMigrationBundle(
  items: readonly MediaItem[], albums: readonly Album[], options: MigrationExportOptions
): MigrationExportResult {
  const exportedAt = options.exportedAt ?? new Date().toISOString();
  const parsed = Date.parse(exportedAt);
  const d = Number.isFinite(parsed) ? new Date(parsed) : new Date();
  const stamp = `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}-${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}`;
  const mOpts: ImmichManifestOptions = { account: options.account, albumMembership: options.albumMembership, exportedAt };

  if (options.format === 'photoprism-exiftool') {
    const preflight = buildMigrationPreflight(items, albums, options.albumMembership);
    const sidecars = buildPhotoPrismExifToolSidecars(items, albums, options.albumMembership);
    return { format: options.format, fileName: `google-photos-exiftool-sidecars-${stamp}.json`, mimeType: 'application/json;charset=utf-8', content: JSON.stringify(sidecars, null, 2), assetCount: sidecars.length, albumCount: albums.length, preflight };
  }

  const manifest = buildImmichManifest(items, albums, mOpts);
  if (options.format === 'immich') {
    return { format: 'immich', fileName: `google-photos-immich-manifest-${stamp}.json`, mimeType: 'application/json;charset=utf-8', content: JSON.stringify(manifest, null, 2), assetCount: manifest.assets.length, albumCount: manifest.albums.length, preflight: manifest.stats };
  }
  if (options.format === 'portable-json') {
    return { format: 'portable-json', fileName: `google-photos-portable-${stamp}.json`, mimeType: 'application/json;charset=utf-8', content: JSON.stringify({ ...manifest, schemaVersion: 'gptb-portable-json/1.0' }, null, 2), assetCount: manifest.assets.length, albumCount: manifest.albums.length, preflight: manifest.stats };
  }
  if (options.format === 'portable-csv') {
    return { format: 'portable-csv', fileName: `google-photos-portable-${stamp}.csv`, mimeType: 'text/csv;charset=utf-8', content: buildPortableCsv(manifest.assets), assetCount: manifest.assets.length, albumCount: manifest.albums.length, preflight: manifest.stats };
  }
  const exhaustive: never = options.format;
  throw new Error(`Unsupported migration export format: ${String(exhaustive)}`);
}
