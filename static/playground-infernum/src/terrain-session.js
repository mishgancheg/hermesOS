'use strict';

class TerrainSession {
  constructor(seed = 120) {
    this.onChange = () => {};
    this.generation = 0;
    this.requestId = 0;
    this.terrainWorker = null;
    this.citySession = null;
    this.pending = null;
    this.filling = false;
    this.explored = new Map();
    this.wanted = new Map();
    this.saving = null;
    this.threshold = 5;
    this.saveThreshold = adaptivePreference(value=>{
      this.threshold=value;
      this.citySession?.setThreshold(value,false);
    },'workbench.infernum.terrain.threshold');
    this.state = {
      seed,world:null,worldOrigin:[0,0],cityAnchor:null,features:[],chunks:new Map(),city:null,cityVisible:true,
      busy:true, error:'',statistics:{planMs:null,chunkMs:null,activeChunks:0,residentChunks:0,exploredChunks:0,chunkBytes:0},
    };
  }

  publish(changes) {
    this.state = {...this.state,...changes};
    this.onChange(this.state);
  }

  request(action, payload = {}) {
    return new Promise((resolve,reject) => {
      const worker = this.terrainWorker ||= adaptiveWorker();
      const id = ++this.requestId;
      this.pending={resolve,reject};
      worker.onmessage = ({data}) => {
        if (worker !== this.terrainWorker || data.id !== id) return;
        this.pending=null;
        if (data.error) reject(new Error(data.error));
        else resolve(data.result);
      };
      worker.onerror = event => {
        if (worker !== this.terrainWorker) return;
        worker.terminate();
        this.terrainWorker=null;
        this.pending=null;
        reject(new Error(event.message || 'Ошибка генератора ландшафта.'));
      };
      worker.postMessage({action,id,seed:this.state.seed,...payload});
    });
  }

  persistExploration() {
    if (!this.exploration) return;
    this.exploration.save(JSON.stringify({version:this.state.world?.version, chunks:[...this.explored.values()]}));
  }

  destroy() {
    if (this.saving) this.persistExploration();
    clearTimeout(this.saving);
    this.saving=null;
    this.generation++;
    this.terrainWorker?.terminate();
    this.terrainWorker=null;
    this.pending?.resolve(null);
    this.pending=null;
    this.citySession?.stopWorker();
    this.citySession=null;
    this.filling=false;
  }

  async reset(seed = this.state.seed) {
    if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) return;
    this.destroy();
    const generation = this.generation;
    this.explored=new Map();
    this.wanted=new Map();
    this.exploration=adaptiveLayouts(`terrain:explore:${seed}`);
    this.publish({seed,busy:true,world:null,cityAnchor:null,features:[],chunks:new Map(),city:null,error:'',
      statistics:{planMs:null,chunkMs:null,activeChunks:0,residentChunks:0,exploredChunks:0,chunkBytes:0}});
    try {
      const [plan,raw] = await Promise.all([this.request('terrain.plan'),this.exploration.read()]);
      if (!plan || generation !== this.generation) return;
      try {
        const saved=raw&&JSON.parse(raw);
        if (saved?.version===plan.world.version) {
          for (const pair of saved.chunks) {
            if (Array.isArray(pair)&&pair.length===2&&pair.every(Number.isSafeInteger)) this.explored.set(pair.join(','),pair);
          }
        }
      } catch { /* An unavailable saved exploration starts at the city. */ }
      const {world,features,planMs}=plan;
      this.publish({world, features, worldOrigin:world.worldOrigin, cityAnchor:world.cityAnchor,busy:false,
        statistics:{...this.state.statistics,planMs,exploredChunks:this.explored.size}});
      if (this.state.cityVisible) void this.ensureCity();
    } catch (error) {
      if (generation === this.generation) this.publish({busy:false,error:`Ландшафт не открыт. ${error.message}`});
    }
  }

  setViewport(pairs) {
    if (!this.state.world) return;
    const next=new Map(pairs.slice(0,81).map(pair=>[pair.join(','),pair]));
    if (next.size === this.wanted.size && [...next.keys()].every(id=>this.wanted.has(id)) && !this.state.error) return;
    this.wanted=next;
    for (const [id,pair] of next) {
      if (this.explored.has(id)) continue;
      this.explored.set(id,pair);
    }
    clearTimeout(this.saving);
    this.saving=setTimeout(()=>{this.saving=null;this.persistExploration();},220);
    void this.fillViewport();
  }

  async fillViewport() {
    if (this.filling) return;
    this.filling=true;
    const generation=this.generation;
    try {
      while (generation === this.generation) {
        const missing=[...this.wanted].filter(([id])=>!this.state.chunks.has(id)).slice(0,5);
        if (!missing.length) break;
        const batch=await this.request('terrain.chunks',{positions:missing.map(([,pair])=>pair)});
        if (!batch || generation !== this.generation) return;
        const chunks=new Map(this.state.chunks);
        for (const chunk of batch.chunks) chunks.set(`${chunk.cx},${chunk.cy}`,chunk);
        for (const id of chunks.keys()) {
          if (chunks.size<=100) break;
          if (!this.wanted.has(id)) chunks.delete(id);
        }
        const statistics={...this.state.statistics,chunkMs:batch.chunkMs,activeChunks:this.wanted.size,
          residentChunks:chunks.size, exploredChunks:this.explored.size,
          chunkBytes:this.state.statistics.chunkBytes || JSON.stringify(batch.chunks[0]).length};
        this.publish({chunks,statistics,error:''});
      }
    } catch (error) {
      if (generation===this.generation) this.publish({error:`Участок не загружен. ${error.message}`});
    } finally {
      if (generation===this.generation) this.filling=false;
    }
  }

  async ensureCity() {
    if (this.citySession || !this.state.world) return;
    const generation=this.generation;
    const city=new AdaptiveSession('A',{seed:this.state.seed,layouts:key=>adaptiveLayouts(`terrain:${key}`),
      preference:update=>{
        update(this.threshold);
        return value=>{this.threshold=value;this.saveThreshold(value);};
      },
      spawn:()=>{
        if (generation!==this.generation) throw new Error('В мире уже сменился seed.');
        return adaptiveWorker();
      },
    });
    this.citySession=city;
    city.onChange=state=>{
      if (this.generation===generation) this.publish({city:state});
    };
    await city.start();
  }

  setCityVisible(cityVisible) {
    this.publish({cityVisible});
    if (cityVisible) void this.ensureCity();
  }

  resetCity(mode) { return this.citySession?.reset(mode); }
  previewCity() { return this.citySession?.preview(); }
  applyCity() { return this.citySession?.apply(); }
  cancelCity() { this.citySession?.cancel(); }
  undoCity() { return this.citySession?.undo(); }
  deferCity() { this.citySession?.defer(); }
  setCityThreshold(value) { return this.citySession?.setThreshold(value); }
  setCityActivity(value) { this.citySession?.setActivity(value); }
}
