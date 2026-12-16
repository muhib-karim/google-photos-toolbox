import type { ComputeWorkerStats } from '../types';
import { errorMessage } from './shared';

/** Self-contained, zero-DOM math Worker kernel (64-bit MIH clustering + RGBA->dHash). */
const WORKER_SOURCE = `'use strict';
function dsuFind(p,x){var r=x;while(p[r]!==r)r=p[r];while(p[x]!==r){var n=p[x];p[x]=r;x=n;}return r;}
function dsuUnion(p,rk,a,b){var ra=dsuFind(p,a),rb=dsuFind(p,b);if(ra===rb)return;if(rk[ra]<rk[rb])p[ra]=rb;else{p[rb]=ra;if(rk[ra]===rk[rb])rk[ra]++;}}
function pop32(v){v=v>>>0;v-=(v>>>1)&0x55555555;v=(v&0x33333333)+((v>>>2)&0x33333333);return Math.imul((v+(v>>>4))&0x0f0f0f0f,0x01010101)>>>24;}
function runMih64(n,u0,u1,maxDist){
  var p=new Int32Array(n),rk=new Uint8Array(n);
  for(var i=0;i<n;i++)p[i]=i;
  if(n<2||maxDist<=0)return p;
  if(maxDist===3){
    var h0=new Int32Array(65536).fill(-1),h1=new Int32Array(65536).fill(-1),h2=new Int32Array(65536).fill(-1),h3=new Int32Array(65536).fill(-1);
    var c0=new Int32Array(65536),c1=new Int32Array(65536),c2=new Int32Array(65536),c3=new Int32Array(65536);
    var n0=new Int32Array(n),n1=new Int32Array(n),n2=new Int32Array(n),n3=new Int32Array(n),seen=new Int32Array(n).fill(-1);
    for(var u=0;u<n;u++){
      var a0=u0[u],a1=u1[u],k0=a0&0xffff,k1=a0>>>16,k2=a1&0xffff,k3=a1>>>16;
      if(c0[k0]+c1[k1]+c2[k2]+c3[k3]>(u>>>1)&&u>128){
        for(var j=0;j<u;j++){var d0=pop32(a0^u0[j]);if(d0<=3&&d0+pop32(a1^u1[j])<=3)dsuUnion(p,rk,u,j);}
      }else{
        var j;
        for(j=h0[k0];j!==-1;j=n0[j])if(seen[j]!==u){seen[j]=u;var d=pop32(a0^u0[j]);if(d<=3&&d+pop32(a1^u1[j])<=3)dsuUnion(p,rk,u,j);}
        for(j=h1[k1];j!==-1;j=n1[j])if(seen[j]!==u){seen[j]=u;var d=pop32(a0^u0[j]);if(d<=3&&d+pop32(a1^u1[j])<=3)dsuUnion(p,rk,u,j);}
        for(j=h2[k2];j!==-1;j=n2[j])if(seen[j]!==u){seen[j]=u;var d=pop32(a0^u0[j]);if(d<=3&&d+pop32(a1^u1[j])<=3)dsuUnion(p,rk,u,j);}
        for(j=h3[k3];j!==-1;j=n3[j])if(seen[j]!==u){seen[j]=u;var d=pop32(a0^u0[j]);if(d<=3&&d+pop32(a1^u1[j])<=3)dsuUnion(p,rk,u,j);}
      }
      n0[u]=h0[k0];h0[k0]=u;c0[k0]++;n1[u]=h1[k1];h1[k1]=u;c1[k1]++;
      n2[u]=h2[k2];h2[k2]=u;c2[k2]++;n3[u]=h3[k3];h3[k3]=u;c3[k3]++;
    }
    return p;
  }
  var cap=16;while(cap<n*2)cap<<=1;var mask=cap-1;
  var tCount=maxDist===1?2:3;
  var th=[],tk=[],tn=new Int32Array(n*tCount),seen2=new Int32Array(n).fill(-1);
  for(var t=0;t<tCount;t++){th.push(new Int32Array(cap).fill(-1));tk.push(new Uint32Array(cap));}
  for(var u=0;u<n;u++){
    var a0=u0[u],a1=u1[u];
    var keys=maxDist===1?[a0>>>0,a1>>>0]:[a0&0x1fffff,((a0>>>21)|(a1<<11))&0x1fffff,a1>>>10];
    for(var t=0;t<tCount;t++){
      var key=keys[t],slot=Math.imul(key^0x9e3779b9,0x85ebca6b)&mask;
      while(th[t][slot]!==-1&&tk[t][slot]!==key)slot=(slot+1)&mask;
      var j=th[t][slot];
      while(j!==-1){
        if(seen2[j]!==u){seen2[j]=u;var d=pop32(a0^u0[j]);if(d<=maxDist&&d+pop32(a1^u1[j])<=maxDist)dsuUnion(p,rk,u,j);}
        j=tn[j*tCount+t];
      }
      tk[t][slot]=key;tn[u*tCount+t]=th[t][slot];th[t][slot]=u;
    }
  }
  return p;
}
function runDHashBatch(count,hs,rgba,widths,heights,offsets){
  var wph=Math.ceil((hs*hs)/32),out=new Uint32Array(count*wph),gw=hs+1,gh=hs;
  for(var idx=0;idx<count;idx++){
    var base=offsets[idx],w=widths[idx],h=heights[idx],wo=idx*wph,bit=0;
    if(w<=0||h<=0)continue;
    if(w===gw&&h===gh){
      for(var y=0;y<gh;y++){
        var off=base+y*gw*4,prev=299*rgba[off]+587*rgba[off+1]+114*rgba[off+2];off+=4;
        for(var x=0;x<hs;x++){var cur=299*rgba[off]+587*rgba[off+1]+114*rgba[off+2];if(prev<cur)out[wo+(bit>>>5)]|=1<<(bit&31);prev=cur;off+=4;bit++;}
      }
    }else{
      var lums=new Float64Array(gw*gh),sx=w/gw,sy=h/gh;
      for(var gy=0;gy<gh;gy++){
        var y0=Math.floor(gy*sy),y1=Math.min(h,Math.max(y0+1,Math.ceil((gy+1)*sy)));
        for(var gx=0;gx<gw;gx++){
          var x0=Math.floor(gx*sx),x1=Math.min(w,Math.max(x0+1,Math.ceil((gx+1)*sx))),sum=0,cnt=0;
          for(var py=y0;py<y1;py++){var off=base+(py*w+x0)*4;for(var px=x0;px<x1;px++){sum+=299*rgba[off]+587*rgba[off+1]+114*rgba[off+2];off+=4;cnt++;}}
          lums[gy*gw+gx]=cnt>0?sum/cnt:0;
        }
      }
      for(var y=0;y<gh;y++){var row=y*gw;for(var x=0;x<hs;x++,bit++)if(lums[row+x]<lums[row+x+1])out[wo+(bit>>>5)]|=1<<(bit&31);}
    }
  }
  return out;
}
self.onmessage=function(ev){
  var m=ev.data;
  try{
    if(m.op==='ping'){self.postMessage({id:m.id,ok:true});return;}
    if(m.op==='mih64'){var parent=runMih64(m.n,m.u0,m.u1,m.maxDist);self.postMessage({id:m.id,ok:true,parent:parent},[parent.buffer]);return;}
    if(m.op==='dhash'){var hashes=runDHashBatch(m.count,m.hashSize,m.rgba,m.widths,m.heights,m.offsets);self.postMessage({id:m.id,ok:true,hashes:hashes},[hashes.buffer]);return;}
  }catch(e){self.postMessage({id:m.id,ok:false,error:String(e&&e.message||e)});}
};`;

interface WorkerLike {
  postMessage(msg: unknown, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((ev: MessageEvent) => void) | null;
  onerror: ((ev: ErrorEvent) => void) | null;
}

export interface MihWorkerInput { n: number; u0: Uint32Array; u1: Uint32Array; maxDist: number; }
export interface ComputeWorkerPoolOptions { idleTimeoutMs?: number; forceWorker?: boolean; }

interface PendingJob { resolve: (data: Record<string, unknown>) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout>; }

/**
 * Lazy, Trusted-Types-safe Transferable Web Worker pool for 64-bit MIH and dHash compute,
 * with zero-error fallback to main-thread execution whenever Workers/CSP are unavailable.
 */
export class ComputeWorkerPool {
  private readonly idleTimeoutMs: number;
  private readonly forceWorker: boolean;
  private worker: WorkerLike | null = null;
  private blobUrl: string | null = null;
  private workerBlocked = false;
  private fallbackReason: string | undefined;
  private nextJobId = 1;
  private jobsOffloaded = 0;
  private totalWorkerMs = 0;
  private readonly pending = new Map<number, PendingJob>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options?: ComputeWorkerPoolOptions) {
    this.idleTimeoutMs = options?.idleTimeoutMs ?? 30_000;
    this.forceWorker = options?.forceWorker === true;
  }

  public getStats(): ComputeWorkerStats {
    return {
      mode: this.worker && !this.workerBlocked ? 'worker' : 'main-thread',
      activeWorkers: this.worker ? 1 : 0,
      jobsOffloaded: this.jobsOffloaded,
      totalWorkerMs: Math.round(this.totalWorkerMs),
      ...(this.fallbackReason ? { fallbackReason: this.fallbackReason } : {}),
    };
  }

  private bumpIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (!this.worker || this.idleTimeoutMs <= 0) return;
    this.idleTimer = setTimeout(() => { if (this.pending.size === 0) this.terminate(); }, this.idleTimeoutMs);
    (this.idleTimer as unknown as { unref?: () => void }).unref?.();
  }

  private ensureWorker(): WorkerLike | null {
    if (this.workerBlocked) return null;
    if (this.worker) { this.bumpIdle(); return this.worker; }

    const g = globalThis as unknown as {
      Worker?: new (url: string) => WorkerLike;
      Blob?: typeof Blob;
      URL?: typeof URL;
      trustedTypes?: { createPolicy?: (name: string, rules: { createScriptURL: (u: string) => string }) => { createScriptURL: (u: string) => unknown } };
      __gptbWorkerTT?: { createScriptURL: (u: string) => unknown };
    };

    if (typeof g.Worker !== 'function' || typeof g.Blob !== 'function' || typeof g.URL?.createObjectURL !== 'function') {
      this.workerBlocked = true;
      this.fallbackReason = 'Web Worker / Blob API unavailable';
      return null;
    }

    // Pages enforcing strict nonce + TrustedTypes CSP reject blob: workers without worker-src blob:;
    // only skip blob worker creation when TrustedTypes AND a nonce-gated script CSP are both active.
    const hasStrictNonceCsp = typeof document !== 'undefined' && Array.from(document.scripts).some((s) => Boolean(s.nonce));
    if (!this.forceWorker && typeof g.trustedTypes !== 'undefined' && hasStrictNonceCsp) {
      this.workerBlocked = true;
      this.fallbackReason = 'TrustedTypes nonce CSP active — using main-thread fast kernel';
      return null;
    }

    try {
      const blob = new g.Blob([WORKER_SOURCE], { type: 'application/javascript' });
      const rawUrl = g.URL.createObjectURL(blob);
      this.blobUrl = rawUrl;
      let scriptUrl: unknown = rawUrl;
      if (g.trustedTypes?.createPolicy) {
        const policy = g.__gptbWorkerTT ?? (g.__gptbWorkerTT = g.trustedTypes.createPolicy('gptb_worker', {
          createScriptURL: (u: string) => (u.startsWith('blob:') ? u : ''),
        }));
        scriptUrl = policy.createScriptURL(rawUrl);
      }
      const w = new g.Worker(scriptUrl as string);
      w.onmessage = (ev: MessageEvent) => {
        const msg = (ev?.data ?? {}) as Record<string, unknown>;
        const job = this.pending.get(Number(msg.id));
        if (!job) return;
        this.pending.delete(Number(msg.id));
        clearTimeout(job.timer);
        if (msg.ok) job.resolve(msg);
        else job.reject(new Error(String(msg.error ?? 'Worker error')));
        this.bumpIdle();
      };
      w.onerror = () => {
        this.workerBlocked = true;
        this.fallbackReason = 'Worker blocked by runtime CSP or execution error';
        this.failPendingAndCleanup('Worker blocked');
      };
      this.worker = w;
      this.bumpIdle();
      return w;
    } catch (err) {
      this.workerBlocked = true;
      this.fallbackReason = errorMessage(err);
      this.terminate();
      return null;
    }
  }

  private failPendingAndCleanup(reason: string): void {
    for (const [id, job] of this.pending) {
      clearTimeout(job.timer);
      job.reject(new Error(reason));
      this.pending.delete(id);
    }
    this.terminate();
  }

  private runJob(payload: Record<string, unknown>, transfer: Transferable[]): Promise<Record<string, unknown>> {
    const w = this.ensureWorker();
    if (!w) return Promise.reject(new Error(this.fallbackReason ?? 'Worker unavailable'));
    const id = this.nextJobId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.workerBlocked = true;
        this.fallbackReason = 'Worker timed out';
        this.terminate();
        reject(new Error('Worker timed out'));
      }, 5000);
      (timer as unknown as { unref?: () => void }).unref?.();
      this.pending.set(id, { resolve, reject, timer });
      try {
        w.postMessage({ ...payload, id }, transfer);
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        this.workerBlocked = true;
        this.fallbackReason = errorMessage(err);
        this.terminate();
        reject(new Error(this.fallbackReason));
      }
    });
  }

  public async runMih64(input: MihWorkerInput, mainFallback: () => Int32Array): Promise<{ parent: Int32Array; usedWorker: boolean }> {
    const t0 = Date.now();
    if (!this.workerBlocked) {
      try {
        const u0Copy = new Uint32Array(input.u0);
        const u1Copy = new Uint32Array(input.u1);
        const res = await this.runJob(
          { op: 'mih64', n: input.n, u0: u0Copy, u1: u1Copy, maxDist: input.maxDist },
          [u0Copy.buffer, u1Copy.buffer]
        );
        if (res.parent instanceof Int32Array) {
          this.jobsOffloaded++;
          this.totalWorkerMs += Math.max(0, Date.now() - t0);
          return { parent: res.parent, usedWorker: true };
        }
      } catch {
        // Transparent fallback to main-thread fast kernel
      }
    }
    return { parent: mainFallback(), usedWorker: false };
  }

  public terminate(): void {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    if (this.worker) { try { this.worker.terminate(); } catch { /* ignore */ } this.worker = null; }
    if (this.blobUrl && typeof URL?.revokeObjectURL === 'function') {
      try { URL.revokeObjectURL(this.blobUrl); } catch { /* ignore */ }
      this.blobUrl = null;
    }
    for (const [id, job] of this.pending) {
      clearTimeout(job.timer);
      job.reject(new Error('Worker terminated'));
      this.pending.delete(id);
    }
  }
}

let defaultPool: ComputeWorkerPool | null = null;
export function getDefaultWorkerPool(): ComputeWorkerPool {
  return defaultPool ?? (defaultPool = new ComputeWorkerPool());
}
