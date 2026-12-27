import type {
  ActionExecutionOptions, ActionId, AutomationPlaybook, JobSummary, MediaItem,
  PlaybookExecutionResult, PlaybookSimulationReport, PlaybookStep, PlaybookStepRunOutcome,
  PlaybookStepSimulation, Source,
} from '../types';
import { ColumnarMediaIndex } from './columnar-index';
import { validateFilter } from './filters';
import { generateFilterDescription } from './recipes';
import { getConsumingBytes, getEffectiveItemBytes, isRecord } from './shared';
import { findExactDuplicates } from './similarity';

const VALID_SOURCES = new Set<Source>(['library', 'search', 'trash', 'lockedFolder', 'favorites', 'sharedLinks', 'albums']);
const VALID_ACTIONS = new Set<ActionId>([
  'toExistingAlbum', 'toNewAlbum', 'removeFromAlbum', 'toTrash', 'restoreTrash', 'toArchive', 'unArchive',
  'toFavorite', 'unFavorite', 'lock', 'unLock', 'copyDescFromOther', 'setDateFromFilename',
  'exportMetadata', 'exportJson', 'deleteGeoData', 'setGeoData',
]);
const DESTRUCTIVE_ACTIONS = new Set<ActionId>(['toTrash', 'lock', 'deleteGeoData']);

export const BUILTIN_PLAYBOOKS: readonly AutomationPlaybook[] = [
  {
    schemaVersion: 'gptb-playbook/1.0', id: 'monthly-storage-rescue', name: 'Monthly Storage Rescue',
    description: 'Stage >50 MB consuming videos, archive consuming screenshots, and stage exact duplicates for review.',
    steps: [
      { id: 'heavy-videos', label: 'Stage Heavy Videos (>50 MB)', source: 'library', filter: { type: 'video', space: 'consuming', lowerBoundarySize: '50MB', sortBy: 'quota-desc' }, actionId: 'toNewAlbum', newTargetAlbumName: 'Monthly Review: Heavy Videos', enabled: true },
      { id: 'archive-shots', label: 'Archive Consuming Screenshots', source: 'library', filter: { type: 'image', space: 'consuming', fileNameRegex: '(screenshot|screen[_\\s-]?shot|\\.png$)', fileNameMatchType: 'include' }, actionId: 'toArchive', enabled: true },
      { id: 'stage-dups', label: 'Stage Exact Duplicates', source: 'library', filter: { exactDuplicates: true, sortBy: 'size-desc' }, actionId: 'toNewAlbum', newTargetAlbumName: 'Review: Exact Duplicates', enabled: true },
    ],
  },
  {
    schemaVersion: 'gptb-playbook/1.0', id: 'screenshot-hygiene', name: 'Screenshot & Receipt Hygiene',
    description: 'Collect screenshots & PNGs into a dedicated album, archive them from feed, and export a CSV backup.',
    steps: [
      { id: 'collect-shots', label: 'Collect into Screenshots Album', source: 'library', filter: { type: 'image', fileNameRegex: '(screenshot|screen[_\\s-]?shot|\\.png$)', fileNameMatchType: 'include' }, actionId: 'toNewAlbum', newTargetAlbumName: 'Screenshots Archive', enabled: true },
      { id: 'archive-main', label: 'Archive from Main Timeline', source: 'library', filter: { type: 'image', fileNameRegex: '(screenshot|screen[_\\s-]?shot|\\.png$)', fileNameMatchType: 'include', archived: 'false' }, actionId: 'toArchive', enabled: true },
      { id: 'export-csv', label: 'Export Metadata CSV', source: 'library', filter: { type: 'image', fileNameRegex: '(screenshot|screen[_\\s-]?shot|\\.png$)', fileNameMatchType: 'include' }, actionId: 'exportMetadata', enabled: true },
    ],
  },
  {
    schemaVersion: 'gptb-playbook/1.0', id: 'pre-migration-cleanup', name: 'Pre-Migration Hygiene',
    description: 'Isolate partial uploads & missing-GPS photos before exporting an Immich or PhotoPrism migration bundle.',
    steps: [
      { id: 'partial-up', label: 'Stage Partial Uploads', source: 'library', filter: { uploadStatus: 'partial', sortBy: 'date-desc' }, actionId: 'toNewAlbum', newTargetAlbumName: 'Fix: Partial Uploads', enabled: true },
      { id: 'missing-gps', label: 'Stage Missing GPS Photos', source: 'library', filter: { hasLocation: 'false', type: 'image', sortBy: 'date-desc' }, actionId: 'toNewAlbum', newTargetAlbumName: 'Fix: Missing GPS', enabled: true },
      { id: 'export-json', label: 'Export Portable JSON Audit', source: 'library', filter: { hasLocation: 'false' }, actionId: 'exportJson', enabled: true },
    ],
  },
  {
    schemaVersion: 'gptb-playbook/1.0', id: 'shared-quota-diet', name: 'Shared & Original Quota Diet',
    description: 'Surface non-owned shared saves & >15 MB Original-quality items silently burning storage.',
    steps: [
      { id: 'shared-saves', label: 'Stage Non-Owned Consuming Media', source: 'library', filter: { owned: 'false', space: 'consuming', sortBy: 'quota-desc' }, actionId: 'toNewAlbum', newTargetAlbumName: 'Review: Shared Quota Hogs', enabled: true },
      { id: 'heavy-orig', label: 'Stage >15 MB Original Photos', source: 'library', filter: { type: 'image', quality: 'original', space: 'consuming', lowerBoundarySize: '15MB', sortBy: 'quota-desc' }, actionId: 'toNewAlbum', newTargetAlbumName: 'Review: Heavy Originals', enabled: true },
      { id: 'audit-csv', label: 'Export Quota Diet CSV', source: 'library', filter: { space: 'consuming', lowerBoundarySize: '15MB' }, actionId: 'exportMetadata', enabled: true },
    ],
  },
];

export function validatePlaybook(pb: AutomationPlaybook): string | null {
  if (!pb || pb.schemaVersion !== 'gptb-playbook/1.0') return 'Playbook schemaVersion must be "gptb-playbook/1.0".';
  if (!pb.id?.trim()) return 'Playbook requires a non-empty id.';
  if (!pb.name?.trim()) return 'Playbook requires a non-empty name.';
  if (!Array.isArray(pb.steps) || pb.steps.length === 0) return 'Playbook requires at least one step.';

  for (let i = 0; i < pb.steps.length; i++) {
    const s: PlaybookStep = pb.steps[i];
    const prefix = `Step #${i + 1} (${s?.label || s?.id || 'unnamed'})`;
    if (!s?.id?.trim() || !s?.label?.trim()) return `${prefix}: requires non-empty id and label.`;
    if (!VALID_SOURCES.has(s.source)) return `${prefix}: unsupported source "${String(s.source)}".`;
    if (!VALID_ACTIONS.has(s.actionId)) return `${prefix}: unsupported action "${String(s.actionId)}".`;
    const fErr = validateFilter(s.filter ?? {});
    if (fErr) return `${prefix}: ${fErr}`;
    if (s.actionId === 'toNewAlbum' && !s.newTargetAlbumName?.trim()) return `${prefix}: toNewAlbum requires newTargetAlbumName.`;
    if (s.actionId === 'toExistingAlbum' && !s.targetAlbumKey?.trim()) return `${prefix}: toExistingAlbum requires targetAlbumKey.`;
  }
  return null;
}

export function parsePlaybookJson(rawText: string): AutomationPlaybook {
  let parsed: unknown;
  try { parsed = JSON.parse(rawText.trim()); } catch (err) { throw new Error(`Invalid playbook JSON: ${err instanceof Error ? err.message : String(err)}`, { cause: err }); }
  if (!isRecord(parsed)) throw new Error('Playbook JSON must be an object.');
  const pb = parsed as unknown as AutomationPlaybook;
  const err = validatePlaybook(pb);
  if (err) throw new Error(err);
  return pb;
}

export const serializePlaybook = (pb: AutomationPlaybook): string => JSON.stringify(pb, null, 2);

/** Sub-millisecond columnar simulation across all playbook steps in one pass over a shared ColumnarMediaIndex. */
export function simulatePlaybook(
  pb: AutomationPlaybook, items: readonly MediaItem[], options?: { columnarIndex?: ColumnarMediaIndex }
): PlaybookSimulationReport {
  const err = validatePlaybook(pb);
  if (err) throw new Error(err);
  const startMs = Date.now();
  const idx = options?.columnarIndex ?? ColumnarMediaIndex.build(items);

  const steps: PlaybookStepSimulation[] = [];
  const uniqueKeys = new Set<string>();
  let totalMatchedAcrossSteps = 0, totalAffectedBytes = 0, destructiveSteps = 0;

  for (const step of pb.steps) {
    const t0 = Date.now();
    const destructive = DESTRUCTIVE_ACTIONS.has(step.actionId);
    let matched: MediaItem[] = [];
    if (step.enabled) {
      matched = idx.queryItems(step.filter);
      if (step.filter.exactDuplicates) matched = findExactDuplicates(matched).flatMap((c) => c.all);
      if (destructive) destructiveSteps++;
    }
    let affectedBytes = 0, consumingBytes = 0;
    for (const m of matched) {
      const eff = getEffectiveItemBytes(m), cons = getConsumingBytes(m);
      affectedBytes += eff; consumingBytes += cons;
      if (!uniqueKeys.has(m.mediaKey)) { uniqueKeys.add(m.mediaKey); totalAffectedBytes += eff; }
    }
    totalMatchedAcrossSteps += matched.length;
    steps.push({
      stepId: step.id, label: step.label, actionId: step.actionId, enabled: step.enabled, destructive,
      matchedCount: matched.length, affectedBytes, consumingBytes,
      filterDescription: generateFilterDescription(step.filter), elapsedMs: Math.max(0, Date.now() - t0),
    });
  }

  return {
    playbookId: pb.id, playbookName: pb.name, steps, totalMatchedAcrossSteps,
    uniqueAffectedItems: uniqueKeys.size, totalAffectedBytes, destructiveSteps,
    elapsedMs: Math.max(0, Date.now() - startMs),
  };
}

export interface PlaybookExecutorTarget {
  execute(options: ActionExecutionOptions): Promise<JobSummary>;
  getAlbums?(forceRefresh?: boolean): Promise<Array<{ mediaKey: string; title?: string }>>;
}

export interface PlaybookExecuteOptions { canaryOnly?: boolean; isStopped?: () => boolean; }

export async function executePlaybook(
  pb: AutomationPlaybook, target: PlaybookExecutorTarget, options?: PlaybookExecuteOptions
): Promise<PlaybookExecutionResult> {
  const err = validatePlaybook(pb);
  if (err) throw new Error(err);
  const startMs = Date.now(), canary = options?.canaryOnly === true;
  const enabledSteps = pb.steps.filter((s) => s.enabled);
  const albums = enabledSteps.some((s) => s.targetAlbumKey) && target.getAlbums ? await target.getAlbums().catch(() => []) : [];
  const albumMap = new Map(albums.map((a) => [a.mediaKey, a]));

  const outcomes: PlaybookStepRunOutcome[] = [];
  let totalApplied = 0, totalFailed = 0, stopped = false;

  for (const step of enabledSteps) {
    if (options?.isStopped?.()) { stopped = true; break; }
    const summary = await target.execute({
      source: step.source, filter: step.filter, actionId: step.actionId, canaryOnly: canary,
      ...(step.newTargetAlbumName ? { newTargetAlbumName: step.newTargetAlbumName } : {}),
      ...(step.targetAlbumKey ? { targetAlbum: albumMap.get(step.targetAlbumKey) ?? { mediaKey: step.targetAlbumKey } } : {}),
    });
    outcomes.push({ stepId: step.id, label: step.label, actionId: step.actionId, summary });
    totalApplied += summary.appliedCount;
    totalFailed += summary.failedCount;
    if (summary.stopped) { stopped = true; break; }
  }

  return {
    playbookId: pb.id, playbookName: pb.name, canary, stopped,
    stepsExecuted: outcomes.length, totalApplied, totalFailed, elapsedMs: Math.max(0, Date.now() - startMs), outcomes,
  };
}
