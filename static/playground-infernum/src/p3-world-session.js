(() => {
  "use strict";

  class P3WorldSession {
    constructor(seed,onChange) {
      this.seed=seed;
      this.onChange=onChange;
      this.pending=new Map();
      this.chunks=new Map();
      this.wanted=[];
      this.cache=adaptiveLayouts("p3:cache:"+seed);
      this.exploration=globalThis.CitadelDemolition?.storage("frontier",seed)??adaptiveLayouts("p3:frontier:"+seed);
      this.cacheStats={hits:0,generated:0,restored:0};
      this.lastCacheSave=0;
      this.worker=adaptiveWorker();
      this.count=0;
      this.worker.onmessage=({data})=>{
        const task=this.pending.get(data.id);
        if (!task) return;
        this.pending.delete(data.id);
        if (data.error) task.reject(new Error(data.error));
        else task.resolve(data.result);
      };
      this.worker.onerror=event=>{
        this.fail(event.message || "Генератор карты недоступен.");
      };
    }

    fail(message) {
      this.error=message;
      for (const task of this.pending.values()) task.reject(new Error(message));
      this.pending.clear();
      this.worker?.terminate();
      this.worker=null;
      this.onChange();
    }

    request(action,payload={}) {
      if (!this.worker) return Promise.reject(new Error(this.error || "Генератор закрыт."));
      return new Promise((resolve,reject)=>{
        const id=++this.count;
        this.pending.set(id,{resolve,reject});
        this.worker.postMessage({id,action,seed:this.seed,...payload});
      });
    }

    async start() {
      const [plan,raw,saved]=await Promise.all([
        this.request("p3.plan"),this.cache.read(),this.exploration.read(),
      ]);
      if (!this.worker) return;
      this.world=plan.world;
      this.planMs=plan.planMs;
      try { this.frontier=P3Frontier.create(this.world,JSON.parse(saved)); }
      catch { this.frontier=P3Frontier.create(this.world); }
      if (raw) {
        try {
          const result=await this.request("p3.cache.restore",{raw});
          this.cacheStats.restored=result.restored;
        } catch { /* Build missing data on demand. */ }
      }
      if (this.worker) this.onChange();
    }

    setViewport(pairs) {
      if (!this.frontier || !this.worker) return;
      const next=P3Frontier.visibleChunks(this.frontier,pairs);
      if (next.length===this.wanted.length && next.every(([x,y],i)=>x===this.wanted[i][0] && y===this.wanted[i][1])) return;
      this.wanted=next;
      this.onChange();
      if (!this.filling) void this.fill();
    }

    get visible() {
      return this.wanted.map(pair=>this.chunks.get(pair.join(","))).filter(Boolean);
    }

    async fill() {
      this.filling=true;
      try {
        while (this.worker) {
          const missing=this.wanted.filter(pair=>!this.chunks.has(pair.join(","))).slice(0,4);
          if (!missing.length) break;
          const batch=await this.request("p3.chunks",{positions:missing,frontier:this.frontier});
          if (!this.worker) return;
          if (!batch.chunks.length) break;
          for (const chunk of batch.chunks) this.chunks.set(`${chunk.cx},${chunk.cy}`,chunk);
          this.cacheStats.hits+=batch.hitCount;
          this.cacheStats.generated+=batch.generatedCount;
          for (const [id] of this.chunks) {
            if (this.chunks.size<=36) break;
            if (!this.wanted.some(pair=>pair.join(",")===id)) this.chunks.delete(id);
          }
          this.onChange();
        }
        clearTimeout(this.saving);
        if (this.cacheStats.generated!==this.lastCacheSave) this.saving=setTimeout(()=>void this.saveCache(),800);
      } catch (error) {
        if (this.worker) {
          this.error=error.message;
          this.onChange();
        }
      } finally {
        this.filling=false;
      }
    }

    async saveCache() {
      try {
        const generated=this.cacheStats.generated;
        const {raw}=await this.request("p3.cache.serialize");
        if (raw && this.worker) {
          this.cache.save(raw);
          this.lastCacheSave=generated;
        }
      } catch { /* An optional acceleration, never needed to restore progress. */ }
    }

    updateFrontier(frontier) {
      this.frontier=frontier;
      this.exploration.save(JSON.stringify(frontier));
    }

    stop() {
      clearTimeout(this.saving);
      this.worker?.terminate();
      this.worker=null;
      for (const task of this.pending.values()) task.reject(new Error("Карта закрыта."));
      this.pending.clear();
    }
  }
  globalThis.P3WorldSession=P3WorldSession;
})();
