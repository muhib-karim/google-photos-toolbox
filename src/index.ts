// Public types and defaults
export * from './types';

// Runtime session resolution
export {
  getPageWindow,
  getSessionContext,
  isInLockedFolder,
  isPhotosSessionReady,
  setSessionOverride,
  waitForSessionReady,
} from './env/session';

// API transport, parser, AIMD, and client
export { RPC_IDS, type RpcId } from './api/rpc-ids';
export { AimdController, type AimdOptions } from './api/aimd';
export { parseRpcResponse, type ParsedRpcResult } from './api/parser';
export {
  ApiRequestError,
  BatchExecuteTransport,
  TaskStoppedError,
  extractWrbEnvelopes,
  isApiRejection,
  type BatchExecuteTransportOptions,
} from './api/batchexecute';
export {
  PhotosApiClient,
  type DescriptionBatchEntry,
  type ItemInfoExtBatchEntry,
  type PhotosApiClientOptions,
} from './api/client';

// Persistent IndexedDB index & delta sync
export { LibraryIndexStore, type LibraryIndexStoreOptions } from './storage/idb-index';
export {
  DeltaSyncEngine,
  type DeltaSyncApi,
  type DeltaSyncOptions,
  type SyncLibraryOptions,
  type SyncLibraryResult,
} from './storage/delta-sync';

// Engine: filters, date parser, similarity, recipes, executor, date restorer, core
export { normalizeGeoCoordinates } from './engine/geo';
export {
  clusterExactDuplicateIndicesWasm,
  clusterMihIndicesWasm,
  computeQuotaBurnFlat,
  computeSpatialBucketHistogram,
  filterGeoBoundingBoxBatch,
  getAccelBackendName,
  getWasmBackend,
  hashCanonicalKeysBatch,
  isWasmAccelActive,
  normalizeAndBucketGeoBatch,
  packUtf8Strings,
  reconcileTakeoutFilenameWasm,
  registerWasmBackend,
  unpackPackedClusters,
  type GptbWasmBackend,
  type PackedUtf8Buffer,
  type SpatialBucketEntry,
  type SpatialBucketHistogram,
} from './engine/wasm-accel';
export {
  compileFilterPredicate,
  filterMediaSinglePass,
  needsExtendedInfo,
  parseDurationMs,
  parseHumanSize,
  sortMediaItems,
  validateFilter,
  type CompileFilterOptions,
} from './engine/filters';
export {
  formatParsedDate,
  parseDateFromFilename,
  type ParsedDate,
} from './engine/date-parser';
export {
  calculateHashSize,
  clusterByMultiIndexHashing,
  compareItemQuality,
  computeDHashFromPixels,
  findExactDuplicates,
  findSimilarItems,
  hexToWords,
  maxSimilarDistance,
  parseSimilaritySettings,
  popcount32,
  wordsToHex,
  type ClusterMihOptions,
  type FindSimilarOptions,
} from './engine/similarity';
export {
  SMART_RECIPES,
  analyzeStorage,
  formatBytes,
  generateFilterDescription,
} from './engine/recipes';
export {
  ALBUM_MAX_ITEMS,
  ALBUM_ORDER_BATCH_SIZE,
  ActionExecutor,
  MAX_REJECTIONS_WITHOUT_SUCCESS,
  READ_ONLY_ACTIONS,
  acquireWakeLock,
  buildMetadataCsv,
  buildMetadataJson,
  getPrepAction,
  getSourceActionHint,
  releaseWakeLock,
  triggerBrowserDownload,
  type ActionExecutorDeps,
  type ActionExecutorRunParams,
  type OrderAlbumItemsOptions,
  type OrderAlbumItemsResult,
  type PrepAction,
  type WakeLockSentinelLike,
} from './engine/executor';
export {
  DEFAULT_DATE_RESTORE_CHECKPOINT_ID,
  DateRestorerEngine,
  type DateRestoreRunOptions,
  type DateRestoreTestResult,
  type DateRestoreTimestampRequest,
  type DateRestorerDeps,
} from './engine/date-restorer';
export {
  TOOLBOX_VERSION,
  ToolboxCore,
  allOrFirstError,
  type GlobalToolboxHandle,
  type ToolboxCoreOptions,
} from './engine/core';

// v2.0 Pro Toolbox Engines
export {
  buildImmichAlbumSyncScript,
  buildImmichManifest,
  buildMigrationPreflight,
  buildPhotoPrismExifToolSidecars,
  exportMigrationBundle,
} from './engine/migration-bridge';
export {
  applyTakeoutReconciliation,
  parseTakeoutInput,
  reconcileTakeoutAgainstCloud,
} from './engine/takeout-reconciler';
export {
  executeDuplicateMerge,
  planDuplicateMerge,
} from './engine/duplicate-merger';
export { forecastStorageQuota } from './engine/quota-forecast';
export {
  auditSharedLibraryQuota,
  buildSharedAuditCsv,
} from './engine/shared-audit';

// Shadow DOM UI & ring log
export { RingLog, type RingLogListener } from './ui/ring-log';
export { ToolboxApp, type TabId, type ToolboxAppOptions } from './ui/app';
