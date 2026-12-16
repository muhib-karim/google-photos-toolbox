import type { Filter, MediaItem, StorageAnalysis, StorageQuota } from '../types';
import {
  normalizeStringList, parseDateBound, parseDurationMs, parseFiniteNum,
  parseHumanSize, type CompileFilterOptions,
} from './filters';
import { normalizeGeoCoordinates } from './geo';
import { getEffectiveItemBytes } from './shared';
import { popcount32 } from './similarity';

const BLOCK_SHIFT = 8; // 256 items = 8 x 32-bit bitset words per zone-map block
const WORDS_PER_BLOCK = 8;
const MAX_EXT_BUCKETS = 128;
const MAX_PFX_BUCKETS = 256;

const isNonEmpty = (v: string | undefined): v is string => typeof v === 'string' && v.trim().length > 0;
const isTruthy = (v: string | undefined): boolean =>
  isNonEmpty(v) && !['false', '0', 'no'].includes(v.trim().toLowerCase());

interface NumericZone {
  min: Float64Array;
  max: Float64Array;
  validCount: Uint16Array;
}

function makeZone(blockCount: number): NumericZone {
  return {
    min: new Float64Array(blockCount).fill(Infinity),
    max: new Float64Array(blockCount).fill(-Infinity),
    validCount: new Uint16Array(blockCount),
  };
}

function recordZone(zone: NumericZone, blk: number, val: number): void {
  if (val < zone.min[blk]) zone.min[blk] = val;
  if (val > zone.max[blk]) zone.max[blk] = val;
  zone.validCount[blk]++;
}

function hasUnescapedPipe(pattern: string): boolean {
  let esc = false;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (esc) { esc = false; continue; }
    if (ch === '\\') { esc = true; continue; }
    if (ch === '|') return true;
  }
  return false;
}

const EXACT_PFX4_EXT_RE = /^\^([A-Za-z0-9_]{4})\.\*\\\.([A-Za-z0-9]{2,5})\$$/;

function extractSoundFileHints(pattern: string): { prefix4?: string; ext?: string; exactPfx4Ext: boolean } {
  if (hasUnescapedPipe(pattern)) return { exactPfx4Ext: false };
  const exact = EXACT_PFX4_EXT_RE.exec(pattern);
  if (exact) {
    return { prefix4: exact[1].toLowerCase(), ext: `.${exact[2].toLowerCase()}`, exactPfx4Ext: true };
  }
  const pm = /^\^([A-Za-z0-9_]{4,})(?![?*+{])/.exec(pattern);
  const em = /(\\*)\.([A-Za-z0-9]{2,5})\$$/.exec(pattern);
  return {
    ...(pm ? { prefix4: pm[1].slice(0, 4).toLowerCase() } : {}),
    ...(em && em[1].length % 2 === 1 ? { ext: `.${em[2].toLowerCase()}` } : {}),
    exactPfx4Ext: false,
  };
}

/**
 * Columnar Structure-of-Arrays (SoA) bitset + 256-item zone-map index over MediaItem[].
 * Preserves 100% mathematical parity with `filterMediaSinglePass` and `analyzeStorage`.
 */
export class ColumnarMediaIndex {
  public readonly length: number;
  public readonly items: readonly MediaItem[];
  private readonly wordCount: number;
  private readonly tailMask: number;

  private readonly bFav: Uint32Array;
  private readonly bArch: Uint32Array;
  private readonly bOwned: Uint32Array;
  private readonly bPartial: Uint32Array;
  private readonly bShared: Uint32Array;
  private readonly bVideo: Uint32Array;
  private readonly bLive: Uint32Array;
  private readonly bQualOrig: Uint32Array;
  private readonly bQualSaver: Uint32Array;
  private readonly bSpaceConsuming: Uint32Array;
  private readonly bSpaceFree: Uint32Array;
  private readonly bCountedConsuming: Uint32Array;
  private readonly bHasGeo: Uint32Array;
  private readonly bEnriched: Uint32Array;

  private readonly colTakenTs: Float64Array;
  private readonly colCreatedTs: Float64Array;
  private readonly colSize: Float64Array;
  private readonly colWidth: Float64Array;
  private readonly colHeight: Float64Array;
  private readonly colDuration: Float64Array;
  private readonly colLat: Float64Array;
  private readonly colLng: Float64Array;
  private readonly colEffBytes: Float64Array;
  private readonly colConsBytes: Float64Array;

  private readonly zTakenTs: NumericZone;
  private readonly zCreatedTs: NumericZone;
  private readonly zSize: NumericZone;
  private readonly zWidth: NumericZone;
  private readonly zHeight: NumericZone;
  private readonly zDuration: NumericZone;

  private readonly extBitsets = new Map<string, Uint32Array>();
  private readonly prefixBitsets = new Map<string, Uint32Array>();
  private extCapped = false;
  private pfxCapped = false;
  private hasSpecialFileChars = false;
  private idxScratch: Int32Array | null = null;

  private constructor(items: readonly MediaItem[]) {
    const n = items.length;
    this.length = n;
    this.items = items;
    const wc = (n + 31) >>> 5;
    this.wordCount = wc;
    this.tailMask = n === 0 ? 0 : (n & 31) === 0 ? 0xffffffff : ((1 << (n & 31)) - 1) >>> 0;
    const bc = (n + 255) >>> BLOCK_SHIFT;

    this.bFav = new Uint32Array(wc);
    this.bArch = new Uint32Array(wc);
    this.bOwned = new Uint32Array(wc);
    this.bPartial = new Uint32Array(wc);
    this.bShared = new Uint32Array(wc);
    this.bVideo = new Uint32Array(wc);
    this.bLive = new Uint32Array(wc);
    this.bQualOrig = new Uint32Array(wc);
    this.bQualSaver = new Uint32Array(wc);
    this.bSpaceConsuming = new Uint32Array(wc);
    this.bSpaceFree = new Uint32Array(wc);
    this.bCountedConsuming = new Uint32Array(wc);
    this.bHasGeo = new Uint32Array(wc);
    this.bEnriched = new Uint32Array(wc);

    this.colTakenTs = new Float64Array(n);
    this.colCreatedTs = new Float64Array(n);
    this.colSize = new Float64Array(n);
    this.colWidth = new Float64Array(n);
    this.colHeight = new Float64Array(n);
    this.colDuration = new Float64Array(n);
    this.colLat = new Float64Array(n);
    this.colLng = new Float64Array(n);
    this.colEffBytes = new Float64Array(n);
    this.colConsBytes = new Float64Array(n);

    this.zTakenTs = makeZone(bc);
    this.zCreatedTs = makeZone(bc);
    this.zSize = makeZone(bc);
    this.zWidth = makeZone(bc);
    this.zHeight = makeZone(bc);
    this.zDuration = makeZone(bc);

    for (let i = 0; i < n; i++) {
      const it = items[i];
      const w = i >>> 5;
      const bit = 1 << (i & 31);
      const blk = i >>> BLOCK_SHIFT;

      if (it.isFavorite) this.bFav[w] |= bit;
      if (it.isArchived) this.bArch[w] |= bit;
      if (it.isOwned) this.bOwned[w] |= bit;
      if (it.isPartialUpload) this.bPartial[w] |= bit;
      if (it.sourceAlbumIsShared === true) this.bShared[w] |= bit;

      const dur = typeof it.duration === 'number' && Number.isFinite(it.duration) ? it.duration : NaN;
      if (typeof it.duration === 'number' && it.duration > 0) this.bVideo[w] |= bit;
      if (it.isLivePhoto) this.bLive[w] |= bit;

      if (it.isOriginalQuality === true) this.bQualOrig[w] |= bit;
      else if (it.isOriginalQuality === false) this.bQualSaver[w] |= bit;

      if (it.takesUpSpace === true) this.bSpaceConsuming[w] |= bit;
      else if (it.takesUpSpace === false) this.bSpaceFree[w] |= bit;

      const eff = getEffectiveItemBytes(it);
      this.colEffBytes[i] = eff;
      const hasSpTaken = typeof it.spaceTaken === 'number' && it.spaceTaken > 0;
      if (it.takesUpSpace === true) {
        this.bCountedConsuming[w] |= bit;
        this.colConsBytes[i] = hasSpTaken ? it.spaceTaken! : eff;
      } else if (it.takesUpSpace == null && hasSpTaken) {
        this.bCountedConsuming[w] |= bit;
        this.colConsBytes[i] = it.spaceTaken!;
      }

      if (
        it.enrichedAt != null || it.size != null || it.spaceTaken != null ||
        it.takesUpSpace != null || it.isOriginalQuality != null || it.fileName != null
      ) this.bEnriched[w] |= bit;

      const ts = typeof it.timestamp === 'number' && Number.isFinite(it.timestamp) ? it.timestamp : NaN;
      this.colTakenTs[i] = ts;
      if (ts === ts) recordZone(this.zTakenTs, blk, ts);

      const cts = typeof it.creationTimestamp === 'number' && Number.isFinite(it.creationTimestamp) ? it.creationTimestamp : NaN;
      this.colCreatedTs[i] = cts;
      if (cts === cts) recordZone(this.zCreatedTs, blk, cts);

      const sz = typeof it.size === 'number' && Number.isFinite(it.size) ? it.size : NaN;
      this.colSize[i] = sz;
      if (sz === sz) recordZone(this.zSize, blk, sz);

      const rw = typeof it.resWidth === 'number' && Number.isFinite(it.resWidth) ? it.resWidth : NaN;
      this.colWidth[i] = rw;
      if (rw === rw) recordZone(this.zWidth, blk, rw);

      const rh = typeof it.resHeight === 'number' && Number.isFinite(it.resHeight) ? it.resHeight : NaN;
      this.colHeight[i] = rh;
      if (rh === rh) recordZone(this.zHeight, blk, rh);

      this.colDuration[i] = dur;
      if (dur === dur) recordZone(this.zDuration, blk, dur);

      const coords = normalizeGeoCoordinates(it.geoLocation?.coordinates);
      if (coords) {
        this.bHasGeo[w] |= bit;
        this.colLat[i] = coords[0];
        this.colLng[i] = coords[1];
      } else {
        this.colLat[i] = NaN;
        this.colLng[i] = NaN;
      }

      const fn = it.fileName;
      if (typeof fn === 'string' && fn.length > 0) {
        if (!this.hasSpecialFileChars && (fn.includes('\n') || fn.includes('\r') || fn.includes('\u2028') || fn.includes('\u2029'))) {
          this.hasSpecialFileChars = true;
        }
        if (!this.extCapped) {
          const dot = fn.lastIndexOf('.');
          if (dot >= 0 && fn.length - dot <= 8) {
            const ext = fn.slice(dot).toLowerCase();
            if (!this.hasSpecialFileChars) {
              for (let c = dot + 1; c < fn.length; c++) if (fn.charCodeAt(c) > 127) { this.hasSpecialFileChars = true; break; }
            }
            let bs = this.extBitsets.get(ext);
            if (!bs) {
              if (this.extBitsets.size >= MAX_EXT_BUCKETS) this.extCapped = true;
              else { bs = new Uint32Array(wc); this.extBitsets.set(ext, bs); }
            }
            if (bs) bs[w] |= bit;
          }
        }
        if (!this.pfxCapped && fn.length >= 4) {
          if (!this.hasSpecialFileChars && (fn.charCodeAt(0) | fn.charCodeAt(1) | fn.charCodeAt(2) | fn.charCodeAt(3)) > 127) {
            this.hasSpecialFileChars = true;
          }
          const pfx = fn.slice(0, 4).toLowerCase();
          let bs = this.prefixBitsets.get(pfx);
          if (!bs) {
            if (this.prefixBitsets.size >= MAX_PFX_BUCKETS) this.pfxCapped = true;
            else { bs = new Uint32Array(wc); this.prefixBitsets.set(pfx, bs); }
          }
          if (bs) bs[w] |= bit;
        }
      }
    }
  }

  public static build(items: readonly MediaItem[]): ColumnarMediaIndex {
    return new ColumnarMediaIndex(items);
  }

  private scanIntoScratch(filter: Filter, options?: CompileFilterOptions): number {
    const n = this.length;
    if (n === 0) return 0;

    const pos: Uint32Array[] = [];
    const neg: Uint32Array[] = [];
    const addBool = (val: string | undefined, truthy: string, bitset: Uint32Array): void => {
      if (val !== undefined) (val === truthy ? pos : neg).push(bitset);
    };

    const filePat = isNonEmpty(filter.fileNameRegex) ? filter.fileNameRegex : undefined;
    const fileExcl = filter.fileNameMatchType === 'exclude';
    let fileRe: RegExp | null = filePat ? new RegExp(filePat, 'i') : null;
    if (filePat && !fileExcl) {
      const hints = extractSoundFileHints(filePat);
      let usedPfx = false, usedExt = false;
      if (hints.prefix4 && !this.pfxCapped) {
        const pb = this.prefixBitsets.get(hints.prefix4);
        if (!pb) return 0;
        pos.push(pb);
        usedPfx = true;
      }
      if (hints.ext && !this.extCapped) {
        const eb = this.extBitsets.get(hints.ext);
        if (!eb) return 0;
        pos.push(eb);
        usedExt = true;
      }
      if (hints.exactPfx4Ext && usedPfx && usedExt && !this.hasSpecialFileChars) fileRe = null;
    }

    if (isTruthy(filter.excludeFavorites)) neg.push(this.bFav);
    if (isTruthy(filter.excludeShared)) neg.push(this.bShared);
    addBool(filter.favorite, 'true', this.bFav);
    addBool(filter.archived, 'true', this.bArch);
    addBool(filter.owned, 'true', this.bOwned);
    addBool(filter.uploadStatus, 'partial', this.bPartial);

    if (filter.type !== undefined) {
      if (filter.type === 'video') pos.push(this.bVideo);
      else if (filter.type === 'live') pos.push(this.bLive);
      else { neg.push(this.bVideo); neg.push(this.bLive); }
    }
    if (filter.quality !== undefined) pos.push(filter.quality === 'original' ? this.bQualOrig : this.bQualSaver);
    if (filter.space !== undefined) pos.push(filter.space === 'consuming' ? this.bSpaceConsuming : this.bSpaceFree);

    const south = parseFiniteNum(filter.boundSouth), west = parseFiniteNum(filter.boundWest);
    const north = parseFiniteNum(filter.boundNorth), east = parseFiniteNum(filter.boundEast);
    const hasGpsBox = Number.isFinite(south) && Number.isFinite(west) && Number.isFinite(north) && Number.isFinite(east);
    const crossesAnti = hasGpsBox && west > east;
    if (filter.hasLocation === 'true') pos.push(this.bHasGeo);
    else if (filter.hasLocation !== undefined) {
      if (hasGpsBox) return 0;
      neg.push(this.bHasGeo);
    } else if (hasGpsBox) pos.push(this.bHasGeo);

    const descRe = isNonEmpty(filter.descriptionRegex) ? new RegExp(filter.descriptionRegex, 'i') : null;
    const descExcl = filter.descriptionMatchType === 'exclude';

    const applyDate = options?.applyDateFilter !== false;
    const loDateRaw = applyDate ? parseDateBound(filter.lowerBoundaryDate, false) : NaN;
    const hiDateRaw = applyDate ? parseDateBound(filter.higherBoundaryDate, true) : NaN;
    const hasDate = Number.isFinite(loDateRaw) || Number.isFinite(hiDateRaw);
    const loDate = Number.isFinite(loDateRaw) ? loDateRaw : -Infinity;
    const hiDate = Number.isFinite(hiDateRaw) ? hiDateRaw : Infinity;
    const useUploaded = filter.dateType === 'uploaded';
    const excludeDate = filter.intervalType === 'exclude';

    const loSzRaw = parseHumanSize(filter.lowerBoundarySize), hiSzRaw = parseHumanSize(filter.higherBoundarySize);
    const hasSize = Number.isFinite(loSzRaw) || Number.isFinite(hiSzRaw);
    const minSz = Number.isFinite(loSzRaw) ? loSzRaw : -Infinity, maxSz = Number.isFinite(hiSzRaw) ? hiSzRaw : Infinity;

    const loWRaw = parseFiniteNum(filter.minWidth, true), hiWRaw = parseFiniteNum(filter.maxWidth, true);
    const hasW = Number.isFinite(loWRaw) || Number.isFinite(hiWRaw);
    const minW = Number.isFinite(loWRaw) ? loWRaw : -Infinity, maxW = Number.isFinite(hiWRaw) ? hiWRaw : Infinity;

    const loHRaw = parseFiniteNum(filter.minHeight, true), hiHRaw = parseFiniteNum(filter.maxHeight, true);
    const hasH = Number.isFinite(loHRaw) || Number.isFinite(hiHRaw);
    const minH = Number.isFinite(loHRaw) ? loHRaw : -Infinity, maxH = Number.isFinite(hiHRaw) ? hiHRaw : Infinity;

    const loDRaw = parseDurationMs(filter.minDuration), hiDRaw = parseDurationMs(filter.maxDuration);
    const hasDur = Number.isFinite(loDRaw) || Number.isFinite(hiDRaw);
    const minDur = Number.isFinite(loDRaw) ? loDRaw : -Infinity, maxDur = Number.isFinite(hiDRaw) ? hiDRaw : Infinity;

    const albIncList = normalizeStringList(filter.albumsInclude);
    const albExcList = normalizeStringList(filter.albumsExclude);
    const albInc = albIncList.length > 0 ? new Set(albIncList) : null;
    const albExc = albExcList.length > 0 ? new Set(albExcList) : null;
    const hasAlb = albInc !== null || albExc !== null;
    const excludedDedup = options?.excludedDedupKeys?.size ? options.excludedDedupKeys : null;
    const hasNumeric = hasDate || hasSize || hasW || hasH || hasDur;

    const out = this.idxScratch ?? (this.idxScratch = new Int32Array(n));
    if (
      pos.length === 0 && neg.length === 0 && !excludedDedup && !hasNumeric &&
      !hasGpsBox && !fileRe && !descRe && !hasAlb
    ) {
      for (let i = 0; i < n; i++) out[i] = i;
      return n;
    }

    const colTs = useUploaded ? this.colCreatedTs : this.colTakenTs;
    const zTs = useUploaded ? this.zCreatedTs : this.zTakenTs;
    const {
      wordCount, tailMask, items,
      colSize, colWidth, colHeight, colDuration, colLat, colLng,
      zSize, zWidth, zHeight, zDuration,
    } = this;
    const posLen = pos.length, negLen = neg.length;
    const p0 = pos[0], p1 = pos[1], p2 = pos[2], p3 = pos[3];
    const n0 = neg[0], n1 = neg[1];
    const lastWord = wordCount - 1;
    let outLen = 0;

    let chkDate = hasDate, chkSz = hasSize, chkW = hasW, chkH = hasH, chkDur = hasDur;
    const evalInc = (z: NumericZone, blk: number, blkLen: number, lo: number, hi: number): -1 | 0 | 1 => {
      const vc = z.validCount[blk];
      if (vc === 0 || z.max[blk] < lo || z.min[blk] > hi) return -1;
      return vc === blkLen && z.min[blk] >= lo && z.max[blk] <= hi ? 0 : 1;
    };

    for (let w = 0; w < wordCount; w++) {
      if (hasNumeric && (w & 7) === 0) {
        const blk = w >>> 3;
        const blkLen = Math.min(256, n - (blk << BLOCK_SHIFT));
        let skipBlock = false;
        if (hasDate) {
          const vc = zTs.validCount[blk];
          if (vc === 0) skipBlock = true;
          else if (!excludeDate) {
            if (zTs.max[blk] < loDate || zTs.min[blk] > hiDate) skipBlock = true;
            else chkDate = !(vc === blkLen && zTs.min[blk] >= loDate && zTs.max[blk] <= hiDate);
          } else {
            if (vc === blkLen && zTs.min[blk] >= loDate && zTs.max[blk] <= hiDate) skipBlock = true;
            else chkDate = !(vc === blkLen && (zTs.max[blk] < loDate || zTs.min[blk] > hiDate));
          }
        }
        if (!skipBlock && hasSize) { const r = evalInc(zSize, blk, blkLen, minSz, maxSz); if (r < 0) skipBlock = true; else chkSz = r === 1; }
        if (!skipBlock && hasW) { const r = evalInc(zWidth, blk, blkLen, minW, maxW); if (r < 0) skipBlock = true; else chkW = r === 1; }
        if (!skipBlock && hasH) { const r = evalInc(zHeight, blk, blkLen, minH, maxH); if (r < 0) skipBlock = true; else chkH = r === 1; }
        if (!skipBlock && hasDur) { const r = evalInc(zDuration, blk, blkLen, minDur, maxDur); if (r < 0) skipBlock = true; else chkDur = r === 1; }
        if (skipBlock) { w += WORDS_PER_BLOCK - 1; continue; }
      }

      let word = w === lastWord ? tailMask : 0xffffffff;
      if (p0) {
        word &= p0[w];
        if (word === 0) continue;
        if (p1) word &= p1[w];
        if (p2) word &= p2[w];
        if (p3) word &= p3[w];
        for (let k = 4; k < posLen; k++) word &= pos[k][w];
        if (word === 0) continue;
      }
      if (n0) {
        word &= ~n0[w];
        if (n1) word &= ~n1[w];
        for (let k = 2; k < negLen; k++) word &= ~neg[k][w];
        if (word === 0) continue;
      }

      const base = w << 5;
      while (word !== 0) {
        const lsb = word & -word;
        const idx = base + 31 - Math.clz32(lsb);
        word ^= lsb;

        if (chkSz) { const v = colSize[idx]; if (!(v >= minSz && v <= maxSz)) continue; }
        if (chkW) { const v = colWidth[idx]; if (!(v >= minW && v <= maxW)) continue; }
        if (chkH) { const v = colHeight[idx]; if (!(v >= minH && v <= maxH)) continue; }
        if (chkDur) { const v = colDuration[idx]; if (!(v >= minDur && v <= maxDur)) continue; }
        if (chkDate) {
          const ts = colTs[idx];
          if (!(ts === ts)) continue;
          const inside = ts >= loDate && ts <= hiDate;
          if (excludeDate ? inside : !inside) continue;
        }
        if (hasGpsBox) {
          const lat = colLat[idx], lng = colLng[idx];
          if (lat < south || lat > north) continue;
          if (crossesAnti ? lng < west && lng > east : lng < west || lng > east) continue;
        }
        if (excludedDedup || fileRe || descRe || hasAlb) {
          const item = items[idx];
          if (excludedDedup && item.dedupKey && excludedDedup.has(item.dedupKey)) continue;
          if (fileRe && fileRe.test(item.fileName ?? '') === fileExcl) continue;
          if (descRe && descRe.test(item.descriptionFull ?? item.descriptionShort ?? '') === descExcl) continue;
          if (hasAlb && item.sourceAlbumMediaKey !== undefined) {
            if (albInc && !albInc.has(item.sourceAlbumMediaKey)) continue;
            if (albExc && albExc.has(item.sourceAlbumMediaKey)) continue;
          }
        }
        out[outLen++] = idx;
      }
    }

    return outLen;
  }

  public queryIndices(filter: Filter, options?: CompileFilterOptions): Int32Array {
    const len = this.scanIntoScratch(filter, options);
    return len === 0 ? new Int32Array(0) : this.idxScratch!.slice(0, len);
  }

  public queryCount(filter: Filter, options?: CompileFilterOptions): number {
    return this.scanIntoScratch(filter, options);
  }

  public queryItems(filter: Filter, options?: CompileFilterOptions): MediaItem[] {
    const len = this.scanIntoScratch(filter, options);
    const out = new Array<MediaItem>(len);
    const scratch = this.idxScratch;
    if (scratch) {
      for (let i = 0; i < len; i++) out[i] = this.items[scratch[i]];
    }
    return out;
  }

  public analyzeStorageFast(quota?: StorageQuota): StorageAnalysis {
    const n = this.length;
    let enrichedItems = 0, consumingCount = 0, nonConsumingCount = 0;
    let originalQualityCount = 0, storageSaverCount = 0, videoCount = 0, livePhotoCount = 0;
    let archivedCount = 0, favoriteCount = 0;

    for (let w = 0; w < this.wordCount; w++) {
      enrichedItems += popcount32(this.bEnriched[w]);
      consumingCount += popcount32(this.bCountedConsuming[w]);
      nonConsumingCount += popcount32(this.bSpaceFree[w]);
      originalQualityCount += popcount32(this.bQualOrig[w]);
      storageSaverCount += popcount32(this.bQualSaver[w]);
      videoCount += popcount32(this.bVideo[w] & ~this.bLive[w]);
      livePhotoCount += popcount32(this.bLive[w]);
      archivedCount += popcount32(this.bArch[w]);
      favoriteCount += popcount32(this.bFav[w]);
    }

    let totalSizeBytes = 0, consumingBytes = 0, nonConsumingBytes = 0, videoBytes = 0, imageBytes = 0;
    const topLargest: MediaItem[] = [];
    const topSizes: number[] = [];
    let minTop = 0;

    for (let i = 0; i < n; i++) {
      const eff = this.colEffBytes[i];
      totalSizeBytes += eff;
      consumingBytes += this.colConsBytes[i];
      const w = i >>> 5, bit = 1 << (i & 31);
      if ((this.bSpaceFree[w] & bit) !== 0) nonConsumingBytes += eff;
      if ((this.bVideo[w] & bit) !== 0 && (this.bLive[w] & bit) === 0) videoBytes += eff;
      else imageBytes += eff;

      if (eff > minTop) {
        let pos = topSizes.length;
        while (pos > 0 && eff > topSizes[pos - 1]) pos--;
        topLargest.splice(pos, 0, this.items[i]);
        topSizes.splice(pos, 0, eff);
        if (topLargest.length > 20) { topLargest.pop(); topSizes.pop(); }
        minTop = topSizes.length < 20 ? 0 : topSizes[19];
      }
    }

    return {
      totalItems: n, enrichedItems, totalSizeBytes, consumingCount, consumingBytes,
      nonConsumingCount, nonConsumingBytes, originalQualityCount, storageSaverCount,
      videoCount, videoBytes, imageCount: n - videoCount, imageBytes, livePhotoCount,
      archivedCount, favoriteCount, topLargest, ...(quota ? { quota } : {}),
    };
  }
}

export const filterMediaIndexed = (items: MediaItem[], filter: Filter, options?: CompileFilterOptions): MediaItem[] =>
  ColumnarMediaIndex.build(items).queryItems(filter, options);
