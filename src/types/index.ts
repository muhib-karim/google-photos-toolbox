export interface GeoLocation {
  coordinates?: number[];
  name?: string;
  mapThumb?: string;
}

export interface Actor {
  actorId?: string;
  gaiaId?: string;
  name?: string;
  gender?: string;
  profilePhotoUrl?: string;
}

export interface PartnerSharedItem {
  mediaKey: string;
  thumb?: string;
  resWidth?: number;
  resHeight?: number;
  timestamp: number;
  timezoneOffset?: number;
  creationTimestamp: number;
  dedupKey: string;
  saved?: boolean;
  isLivePhoto: boolean;
  livePhotoDuration?: number;
  duration?: number;
}

/**
 * Unified media item across all Google Photos sources, local IndexedDB index,
 * extended bulk info enrichment, and perceptual similarity clustering.
 */
export interface MediaItem {
  mediaKey: string;
  dedupKey: string;
  timestamp: number;
  creationTimestamp: number;
  timezoneOffset?: number;
  thumb?: string;
  resWidth?: number;
  resHeight?: number;
  isPartialUpload?: boolean;
  isArchived?: boolean;
  isFavorite?: boolean;
  duration?: number;
  descriptionShort?: string;
  isLivePhoto?: boolean;
  livePhotoDuration?: number;
  isOwned?: boolean;
  geoLocation?: GeoLocation;
  saved?: boolean;
  sourceAlbumMediaKey?: string;
  sourceAlbumTitle?: string;
  sourceAlbumIsShared?: boolean;
  // Extended fields from EWgK9e (getBatchMediaInfo)
  descriptionFull?: string;
  fileName?: string;
  size?: number;
  takesUpSpace?: boolean | null;
  spaceTaken?: number;
  isOriginalQuality?: boolean | null;
  /** Epoch ms when extended metadata (EWgK9e) was last enriched */
  enrichedAt?: number;
  /** Packed perceptual dHash hex string (64-bit or multi-word) */
  dHashHex?: string;
  /** Cluster ID assigned during similarity grouping */
  clusterId?: number;
  /** True if item is ranked as redundant duplicate in its cluster */
  isDuplicate?: boolean;
}

export interface Album {
  mediaKey: string;
  ownerActorId?: string;
  title?: string;
  thumb?: string;
  itemCount?: number;
  creationTimestamp?: number;
  modifiedTimestamp?: number;
  timestampRange?: [number?, number?];
  isShared?: boolean;
  authKey?: string;
}

export interface SharedLink {
  mediaKey: string;
  linkId: string;
  itemCount?: number;
}

export interface PaginatedPage<T = MediaItem> {
  items?: T[];
  nextPageId?: string;
  lastItemTimestamp?: number;
}

export interface LibraryTimelinePage extends PaginatedPage<MediaItem> {
  lastItemTimestamp: number;
}

export type LibraryGenericPage = PaginatedPage<MediaItem>;
export type LockedFolderPage = PaginatedPage<MediaItem>;
export type LinksPage = PaginatedPage<SharedLink>;
export type AlbumsPage = PaginatedPage<Album>;
export type TrashPage = PaginatedPage<MediaItem>;

export interface AlbumItemsPage extends PaginatedPage<MediaItem> {
  mediaKey?: string;
  title?: string;
  owner?: Actor;
  startTimestamp?: [number, number];
  endTimestamp?: [number, number];
  lastActivityTimestamp?: number;
  creationTimestamp?: number;
  newestOperationTimestamp?: number;
  itemCount?: number;
  authKey?: string;
  members?: Actor[];
}

export interface PartnerSharedItemsPage {
  nextPageId?: string;
  items?: PartnerSharedItem[];
  members?: Actor[];
  partnerActorId?: string;
  gaiaId?: string;
}

export interface BulkMediaInfo {
  mediaKey: string;
  descriptionFull?: string;
  fileName?: string;
  timestamp?: number;
  timezoneOffset?: number;
  creationTimestamp?: number;
  size?: number;
  takesUpSpace?: boolean | null;
  spaceTaken?: number;
  isOriginalQuality?: boolean | null;
}

export interface ItemInfoExt {
  mediaKey?: string;
  dedupKey?: string;
  descriptionFull?: string;
  fileName?: string;
  timestamp?: number;
  timezoneOffset?: number;
  size?: number;
  resWidth?: number;
  resHeight?: number;
  cameraInfo?: unknown;
  albums?: Album[];
  source: [string | null, string | null];
  takesUpSpace?: boolean | null;
  spaceTaken?: number;
  isOriginalQuality?: boolean | null;
  savedToYourPhotos?: boolean;
  owner?: Actor | null;
  geoLocation?: GeoLocation;
  other?: string;
}

export interface ItemInfo {
  mediaKey?: string;
  dedupKey?: string;
  resWidth?: number;
  resHeight?: number;
  isPartialUpload?: boolean;
  timestamp?: number;
  timezoneOffset?: number;
  creationTimestamp?: number;
  downloadUrl?: string;
  downloadOriginalUrl?: string;
  savedToYourPhotos?: boolean;
  isArchived?: boolean;
  takesUpSpace?: boolean | null;
  spaceTaken?: number;
  isOriginalQuality?: boolean | null;
  isFavorite?: boolean;
  duration?: number;
  isLivePhoto?: boolean;
  livePhotoDuration?: number;
  livePhotoVideoDownloadUrl?: string;
  trashTimestamp?: number;
  descriptionFull?: string;
  thumb?: string;
  cameraInfo?: unknown;
}

export interface DownloadTokenCheck {
  fileName?: string;
  downloadUrl?: string;
  downloadSize?: number;
  unzippedSize?: number;
}

export interface StorageQuota {
  totalUsed?: number;
  totalAvailable?: number;
  usedByGPhotos?: number;
}

export interface RemoteMatch {
  hash?: string;
  mediaKey?: string;
  thumb?: string;
  resWidth?: number;
  resHeight?: number;
  timestamp?: number;
  dedupKey?: string;
  timezoneOffset?: number;
  creationTimestamp?: number;
  duration?: number;
  cameraInfo?: unknown;
}

export type Source =
  | 'library'
  | 'search'
  | 'trash'
  | 'lockedFolder'
  | 'favorites'
  | 'sharedLinks'
  | 'albums';

export type SortMode =
  | 'date-desc'
  | 'date-asc'
  | 'size-desc'
  | 'size-asc'
  | 'quota-desc'
  | 'name-asc';

export interface Filter {
  dateType?: 'taken' | 'uploaded';
  intervalType?: 'include' | 'exclude';
  lowerBoundaryDate?: string;
  higherBoundaryDate?: string;
  lowerBoundarySize?: string;
  higherBoundarySize?: string;
  minWidth?: string;
  maxWidth?: string;
  minHeight?: string;
  maxHeight?: string;
  minDuration?: string;
  maxDuration?: string;
  type?: 'video' | 'image' | 'live';
  quality?: 'original' | 'storage-saver';
  space?: 'consuming' | 'non-consuming';
  owned?: 'true' | 'false';
  archived?: 'true' | 'false';
  favorite?: 'true' | 'false';
  excludeFavorites?: string;
  hasLocation?: 'true' | 'false';
  boundSouth?: string;
  boundWest?: string;
  boundNorth?: string;
  boundEast?: string;
  uploadStatus?: 'full' | 'partial';
  fileNameRegex?: string;
  fileNameMatchType?: 'include' | 'exclude';
  descriptionRegex?: string;
  descriptionMatchType?: 'include' | 'exclude';
  albumsInclude?: string | string[];
  albumsExclude?: string | string[];
  excludeShared?: string;
  searchQuery?: string;
  similarityThreshold?: string;
  imageHeight?: string;
  exactDuplicates?: boolean;
  sortBySize?: string;
  sortBy?: SortMode;
}

export type ActionId =
  | 'toExistingAlbum'
  | 'toNewAlbum'
  | 'removeFromAlbum'
  | 'toTrash'
  | 'restoreTrash'
  | 'toArchive'
  | 'unArchive'
  | 'toFavorite'
  | 'unFavorite'
  | 'lock'
  | 'unLock'
  | 'copyDescFromOther'
  | 'setDateFromFilename'
  | 'exportMetadata'
  | 'exportJson'
  | 'deleteGeoData'
  | 'setGeoData';

export interface GeoEditParams {
  center: [number, number];
  visible1: [number, number];
  visible2: [number, number];
  scale: number;
  gMapsPlaceId: string;
}

export interface EngineSettings {
  maxConcurrentBatchApiReq: number;
  operationSize: number;
  lockedFolderOpSize: number;
  infoSize: number;
  /** Number of RPCs packed into one batchexecute HTTP POST (1..25) */
  multiplexBatchSize: number;
  /** Parallel time-slice workers for cold full-library sync (1..6) */
  parallelTimeSlices: number;
  /** Whether to read/update the persistent IndexedDB local index */
  useLocalIndex: boolean;
  /** Acquire Screen Wake Lock during long mobile operations */
  keepScreenAwake: boolean;
  /** Similarity thumbnail fetch concurrency */
  similarityConcurrency: number;
}

export const DEFAULT_ENGINE_SETTINGS: EngineSettings = {
  maxConcurrentBatchApiReq: 4,
  operationSize: 250,
  lockedFolderOpSize: 100,
  infoSize: 5000,
  multiplexBatchSize: 20,
  parallelTimeSlices: 4,
  useLocalIndex: true,
  keepScreenAwake: true,
  similarityConcurrency: 32,
};

export interface SessionContext {
  account: string;
  at: string;
  'f.sid': string;
  bl: string;
  path: string;
  rapt?: string;
  pathname: string;
}

export type LogLevel = 'info' | 'success' | 'warn' | 'error' | 'debug';

export interface LogEntry {
  id: number;
  ts: number;
  level: LogLevel;
  message: string;
}

export interface ProgressEvent {
  phase: 'sync' | 'enrich' | 'filter' | 'similarity' | 'action' | 'restore' | 'idle';
  current: number;
  total: number;
  message: string;
  elapsedMs: number;
  itemsPerSec?: number;
}

export interface JobCheckpoint {
  id: string;
  account: string;
  actionId: string;
  source: Source;
  createdAt: number;
  updatedAt: number;
  totalKeys: number;
  completedKeys: string[];
  failedKeys: string[];
  cursorIndex: number;
  meta?: Record<string, unknown>;
}

export interface JobSummary {
  actionId: ActionId | 'dateRestore';
  source: Source;
  matchedCount: number;
  appliedCount: number;
  failedCount: number;
  notProcessedCount: number;
  stopped: boolean;
  canary: boolean;
  elapsedMs: number;
  failedKeys: string[];
  notProcessedKeys: string[];
}

export interface SimilarityCluster {
  clusterId: number;
  best: MediaItem;
  duplicates: MediaItem[];
  all: MediaItem[];
  reclaimableBytes: number;
}

export interface StorageAnalysis {
  totalItems: number;
  enrichedItems: number;
  totalSizeBytes: number;
  consumingCount: number;
  consumingBytes: number;
  nonConsumingCount: number;
  nonConsumingBytes: number;
  originalQualityCount: number;
  storageSaverCount: number;
  videoCount: number;
  videoBytes: number;
  imageCount: number;
  imageBytes: number;
  livePhotoCount: number;
  archivedCount: number;
  favoriteCount: number;
  topLargest: MediaItem[];
  quota?: StorageQuota;
}

export interface DryRunPreview {
  source: Source;
  filterDescription: string;
  items: MediaItem[];
  totalCount: number;
  totalBytes: number;
  consumingCount: number;
  consumingBytes: number;
  clusters?: SimilarityCluster[];
  elapsedMs: number;
  fromLocalIndex: boolean;
}

export interface SmartRecipe {
  id: string;
  title: string;
  description: string;
  source: Source;
  filter: Filter;
  suggestedAction: ActionId;
}

/**
 * Tuple format compatible with gptk-date-restorer JSON fix files:
 * [dedupKey, mediaKey, fileName, timestampSec, timezoneSec, sourceTag?, targetLabel?]
 */
export type DateRestoreRow = [
  dedupKey: string,
  mediaKey: string,
  fileName: string,
  timestampSec: number,
  timezoneSec: number,
  sourceTag?: string,
  targetLabel?: string,
];

export interface DateRestorePayload {
  targetAccount?: string;
  generatedAt?: string;
  items: DateRestoreRow[];
}

export interface DateRestoreResult {
  total: number;
  applied: number;
  failed: number;
  skipped: number;
  stopped: boolean;
  elapsedMs: number;
  cursorIndex: number;
}

export interface IndexStats {
  account: string;
  mediaCount: number;
  enrichedCount: number;
  albumCount: number;
  hashCount: number;
  lastFullSyncAt: number | null;
  lastDeltaSyncAt: number | null;
  newestTimestamp: number | null;
  oldestTimestamp: number | null;
  storageBackend: 'indexeddb' | 'memory';
}

export interface BatchRpcCall {
  rpcid: string;
  payload: unknown;
}

export interface BatchRpcResult<T = unknown> {
  rpcid: string;
  ok: boolean;
  data?: T;
  error?: Error;
}

export interface ActionExecutionOptions {
  source: Source;
  filter: Filter;
  actionId: ActionId;
  targetAlbum?: Album;
  newTargetAlbumName?: string;
  geoParams?: GeoEditParams;
  selectedMediaKeys?: Set<string>;
  /** When true, only applies the action to the first matched item as a safety canary */
  canaryOnly?: boolean;
  /** Override engine settings for this run */
  settings?: Partial<EngineSettings>;
  /** Pre-fetched items from a Dry-Run preview to skip re-reading */
  preloadedItems?: MediaItem[];
}

// ===========================================================================
// v2.0 Pro Toolbox Expansion Types
// ===========================================================================

export type MigrationFormat = 'immich' | 'photoprism-exiftool' | 'portable-json' | 'portable-csv';

export interface MigrationAssetRecord {
  mediaKey: string;
  dedupKey: string;
  fileName: string;
  originalTakenAt: string | null;
  timestampMs: number | null;
  timezoneOffsetSec: number;
  creationTime: string | null;
  description: string;
  isFavorite: boolean;
  isArchived: boolean;
  latitude: number | null;
  longitude: number | null;
  locationName: string | null;
  durationMs: number | null;
  resWidth: number | null;
  resHeight: number | null;
  sizeBytes: number | null;
  isOriginalQuality: boolean | null;
  takesUpSpace: boolean | null;
  albums: string[];
}

export interface MigrationAlbumRecord {
  id: string;
  albumName: string;
  isShared: boolean;
  itemCount: number;
  assetMediaKeys: string[];
  assetFilenames: string[];
}

export interface MigrationPreflightReport {
  totalItems: number;
  enrichedCount: number;
  enrichedPercent: number;
  withFileNameCount: number;
  withDescriptionCount: number;
  withGpsCount: number;
  withAlbumLinkCount: number;
  albumCount: number;
  warnings: string[];
}

export interface ImmichMigrationManifest {
  schemaVersion: 'gptb-immich-manifest/1.0';
  generator: string;
  exportedAt: string;
  account: string;
  stats: MigrationPreflightReport;
  albums: MigrationAlbumRecord[];
  assets: MigrationAssetRecord[];
}

export interface ExifToolSidecarRecord {
  SourceFile: string;
  DateTimeOriginal?: string;
  CreateDate?: string;
  OffsetTimeOriginal?: string;
  Description?: string;
  ImageDescription?: string;
  'XMP-dc:Description'?: string;
  GPSLatitude?: number;
  GPSLatitudeRef?: 'N' | 'S';
  GPSLongitude?: number;
  GPSLongitudeRef?: 'E' | 'W';
  Keywords?: string[];
  Rating?: number;
  'XMP:Label'?: string;
}

export interface MigrationExportOptions {
  format: MigrationFormat;
  account?: string;
  /** Optional map of albumKey -> Set of mediaKey or dedupKey */
  albumMembership?: ReadonlyMap<string, ReadonlySet<string>>;
  exportedAt?: string;
}

export interface MigrationExportResult {
  format: MigrationFormat;
  fileName: string;
  mimeType: string;
  content: string;
  assetCount: number;
  albumCount: number;
  preflight: MigrationPreflightReport;
}

export type TakeoutSourceFormat =
  | 'exiftool-json'
  | 'takeout-sidecars'
  | 'fixer-json'
  | 'fixer-csv'
  | 'date-restorer-tuples';

export interface TakeoutEntry {
  fileName: string;
  sourcePath?: string;
  mediaKey?: string;
  dedupKey?: string;
  timestampMs: number;
  timezoneOffsetSec?: number;
  description?: string;
  latitude?: number;
  longitude?: number;
  people?: string[];
  sourceFormat: TakeoutSourceFormat;
}

export type ReconciliationStatus = 'mismatch' | 'matched' | 'ambiguous' | 'unmatched';
export type MatchConfidence = 'exact-key' | 'exact-filename' | 'disambiguated' | 'none';

export interface ReconciliationDiffItem {
  entry: TakeoutEntry;
  cloudItem?: MediaItem;
  matchConfidence: MatchConfidence;
  status: ReconciliationStatus;
  deltaSec?: number;
  timezoneOnlyDrift?: boolean;
  descriptionMissingInCloud?: boolean;
  gpsMissingInCloud?: boolean;
  reason?: string;
}

export interface TakeoutReconcileOptions {
  /** Minimum timestamp delta in seconds to classify as mismatch (default: 60) */
  toleranceSec?: number;
  /** Include items where UTC instant matches within tolerance but timezone offset differs */
  includeTimezoneOnly?: boolean;
  /** Target Google account email stamped on generated DateRestorePayload */
  account?: string;
}

export interface TakeoutReconciliationReport {
  format: TakeoutSourceFormat;
  totalInputEntries: number;
  mismatches: ReconciliationDiffItem[];
  matched: ReconciliationDiffItem[];
  ambiguous: ReconciliationDiffItem[];
  unmatched: ReconciliationDiffItem[];
  descriptionBackfillCandidates: ReconciliationDiffItem[];
  gpsGapCount: number;
  dateRestorePayload: DateRestorePayload;
}

export interface TakeoutApplyOptions {
  canaryOnly?: boolean;
  flipTimezone?: boolean;
  alsoBackfillDescriptions?: boolean;
  keepScreenAwake?: boolean;
  account?: string;
  onProgress?: (event: ProgressEvent) => void;
  onLog?: (level: LogLevel, message: string) => void;
}

export interface TakeoutApplyResult {
  datesApplied: number;
  datesFailed: number;
  datesSkipped: number;
  descriptionsApplied: number;
  descriptionsFailed: number;
  stopped: boolean;
  canary: boolean;
  elapsedMs: number;
}

export type DuplicateMergeStrategy = 'fill-missing' | 'concat-unique';

export interface DuplicateClusterMergePlan {
  clusterId: number;
  winner: MediaItem;
  losers: MediaItem[];
  reclaimableBytes: number;
  plannedDescription?: string;
  promoteFavorite: boolean;
  missingAlbumKeys: string[];
  missingAlbumTitles: string[];
  missingAlbumIsShared?: boolean[];
  inheritedGeo?: GeoLocation;
  inheritedTimestampMs?: number;
  inheritedTimezoneOffsetSec?: number;
  notes: string[];
}

export interface DuplicateMergePlan {
  clusters: DuplicateClusterMergePlan[];
  totalClusters: number;
  totalLosers: number;
  reclaimableBytes: number;
  descriptionsToMerge: number;
  favoritesToPromote: number;
  albumLinksToAdd: number;
  geoNotesCount: number;
  datesToInherit: number;
}

export interface DuplicateMergeOptions {
  mergeStrategy?: DuplicateMergeStrategy;
  promoteFavorite?: boolean;
  unionAlbums?: boolean;
  inheritEarliestDate?: boolean;
  /** When true, moves losers to trash ONLY after 100% of winner metadata upgrades succeed */
  trashLosers?: boolean;
  /** When true, only executes the first cluster as a safety canary */
  canaryOnly?: boolean;
  albumMembership?: ReadonlyMap<string, ReadonlySet<string>>;
  albums?: readonly Album[];
}

export interface DuplicateMergeClusterOutcome {
  clusterId: number;
  winnerKey: string;
  metadataOk: boolean;
  metadataErrors: string[];
  trashedLoserKeys: string[];
  sparedLoserKeys: string[];
}

export interface DuplicateMergeResult {
  plannedClusters: number;
  processedClusters: number;
  metadataUpgradedWinners: number;
  albumLinksAdded: number;
  favoritesPromoted: number;
  descriptionsUpdated: number;
  datesInherited: number;
  trashedLosers: number;
  sparedLosers: number;
  failedClusters: number;
  stopped: boolean;
  canary: boolean;
  elapsedMs: number;
  outcomes: DuplicateMergeClusterOutcome[];
}

export interface MonthlyBurnPoint {
  month: string;
  bytes: number;
  itemCount: number;
  videoBytes: number;
  photoBytes: number;
}

export interface RecipeImpactRecommendation {
  recipeId: string;
  title: string;
  description: string;
  matchedCount: number;
  reclaimableBytes: number;
  extraRunwayMonths: number | null;
  priority: 'high' | 'medium' | 'low';
  suggestedAction: ActionId;
}

export interface LibraryHealthDimension {
  id: 'quota-runway' | 'duplicate-waste' | 'metadata-gps' | 'upload-integrity' | 'shared-hygiene';
  label: string;
  score: number;
  maxScore: number;
  status: 'good' | 'warn' | 'critical';
  detail: string;
}

export interface LibraryHealthScore {
  totalScore: number;
  grade: 'A' | 'B' | 'C' | 'D' | 'F';
  dimensions: LibraryHealthDimension[];
}

export interface QuotaForecastReport {
  status: 'full' | 'critical' | 'warning' | 'healthy' | 'no-data';
  totalUsedBytes: number;
  totalAvailableBytes: number;
  remainingBytes: number;
  usedPercent: number;
  monthlyBurnBytes: number;
  allTimeMonthlyBytes: number;
  trendDirection: 'accelerating' | 'steady' | 'decelerating' | 'insufficient-data';
  daysUntilFull: number | null;
  projectedFillDate: string | null;
  monthlySeries: MonthlyBurnPoint[];
  recommendations: RecipeImpactRecommendation[];
  healthScore: LibraryHealthScore;
}

export interface SharedAlbumQuotaRow {
  albumKey: string;
  title: string;
  isShared: boolean;
  totalItems: number;
  consumingCount: number;
  consumingBytes: number;
  nonOwnedConsumingCount: number;
  nonOwnedConsumingBytes: number;
  originalQualityConsumingBytes: number;
  topOffenders: MediaItem[];
}

export interface SharedQuotaAuditReport {
  totalLibraryConsumingBytes: number;
  sharedAlbumConsumingCount: number;
  sharedAlbumConsumingBytes: number;
  nonOwnedConsumingCount: number;
  nonOwnedConsumingBytes: number;
  partnerSharedConsumingCount: number;
  partnerSharedConsumingBytes: number;
  estimatedStorageSaverReclaimBytes: number;
  percentOfQuotaInShared: number;
  albums: SharedAlbumQuotaRow[];
  invisibleHogItems: MediaItem[];
}

declare global {
  interface Window {
    WIZ_global_data?: Record<string, unknown>;
    unsafeWindow?: Window;
    GM_registerMenuCommand?: (caption: string, onClick: () => void) => void;
    gptb?: unknown;
    gptkApi?: unknown;
    gptkCore?: unknown;
  }
}
