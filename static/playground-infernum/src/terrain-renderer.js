(() => {
  "use strict";

  const BIOMES=["steppe","forest","mountain"];
  const BIOME_TINT={steppe:[92,68,54],forest:[92,62,107],mountain:[84,89,101]};
  const INITIAL="#080609";
  const project=(x,y,height=0)=>[(x-y)*23,(x+y)*11.5-height];
  const unproject=(x,y)=>[(x/23+y/11.5)/2,(y/11.5-x/23)/2];
  const clamp=(value,min,max)=>Math.min(max,Math.max(min,value));
  const gray=value=>`rgb(${value},${value},${value})`;
  const rgba=(r,g,b,a)=>`rgba(${r},${g},${b},${a})`;
  const tileKey=(x,y)=>x+","+y;

  function poly(ctx,points) {
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (let i=1;i<points.length;i++) ctx.lineTo(...points[i]);
    ctx.closePath();
  }
  function softened(ctx,points) {
    ctx.beginPath();
    const near=(a,b)=>[a[0]*.78+b[0]*.22,a[1]*.78+b[1]*.22];
    ctx.moveTo(...near(points[0],points.at(-1)));
    points.forEach((point,index)=>{
      const after=points[(index+1)%points.length];
      ctx.quadraticCurveTo(...point,...near(point,after));
      ctx.lineTo(...near(after,point));
    });
    ctx.closePath();
  }
  function stroke(ctx,points,width,color) {
    if (points.length<2) return;
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (let i=1;i<points.length;i++) ctx.lineTo(...points[i]);
    ctx.strokeStyle=color;
    ctx.lineWidth=width;
    ctx.stroke();
  }
  function bounds(points) {
    let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
    for (const [x,y] of points) {
      left=Math.min(left,x);top=Math.min(top,y);right=Math.max(right,x);bottom=Math.max(bottom,y);
    }
    return {left,top,right,bottom};
  }
  function overlaps(a,b) { return a.left<=b.right && a.right>=b.left && a.top<=b.bottom && a.bottom>=b.top; }
  function slopeShade(east,south) {
    return clamp((south-east)*.018,-.53,.39);
  }
  function textureMoment(x,y) {
    return Math.sin(x*.17+y*.09)+Math.cos(y*.14-x*.065)*.72;
  }
  function blendedWeights(a,b,c,fallback) {
    if (!a || !b || !c || Array.isArray(a)) return fallback || {steppe:1};
    return Object.fromEntries(BIOMES.map(name=>[name,((a[name] || 0)+(b[name] || 0)+(c[name] || 0))/3]));
  }
  function makeTile(tile,chunk,index,size) {
    const {x,y}=tile;
    const span=size+1;
    const indexTop=Math.floor(index/size)*span+index%size;
    const indices=[indexTop,indexTop+1,indexTop+span+1,indexTop+span];
    const heights=indices.map(i=>chunk.vertices?.[i] ?? tile.height ?? 0);
    const source=[[x-.5,y-.5],[x+.5,y-.5],[x+.5,y+.5],[x-.5,y+.5]];
    const projected=source.map(([u,v],i)=>project(u,v,heights[i]));
    const colors=(a,b,c)=>blendedWeights(...[a,b,c].map(i=>chunk.vertexWeights?.[indices[i]]),tile.weights);
    return {
      kind:"ground", depth:x+y-.48, bounds:bounds(projected), tile, projected,
      triangles:[
        {points:[projected[0],projected[1],projected[2]], weights:colors(0,1,2),
          shade:slopeShade(heights[1]-heights[0],heights[2]-heights[1])},
        {points:[projected[0],projected[2],projected[3]], weights:colors(0,2,3),
          shade:slopeShade(heights[2]-heights[3],heights[3]-heights[0])},
      ],
    };
  }

  function ribbon(points) {
    if (points.length<2) return [];
    const sections=points.map((curr,i)=>{
      const prev=points[i-1] || curr;
      const next=points[i+1] || curr;
      const dx=next.x-prev.x;
      const dy=next.y-prev.y;
      const len=Math.hypot(dx,dy) || 1;
      const head=Math.min(1,.29+i*.28);
      const variance=1+.09*Math.sin(curr.x*.84+curr.y*.73)+.038*Math.sin(curr.x*2.7-curr.y*1.63);
      const half=Number(curr.width ?? 1)*.5*head*variance;
      return {x:curr.x,y:curr.y,h:curr.height || 0,u:-dy/len*half,v:dx/len*half,width:half};
    });
    const edges=(entry,ratio,side)=>project(entry.x+entry.u*ratio*side,entry.y+entry.v*ratio*side,entry.h);
    const end=sections.at(-1);
    const source=sections[0], next=sections[1];
    const length=Math.hypot(source.x-next.x,source.y-next.y) || 1;
    const tip=project(source.x+(source.x-next.x)*source.width/length,
      source.y+(source.y-next.y)*source.width/length,source.h);
    const endTip=project(end.x,end.y,end.h);
    const contour=ratio=>[tip,...sections.map(s=>edges(s,ratio,-1)),
      endTip,...[...sections].reverse().map(s=>edges(s,ratio,1))];
    const outside=contour(1.18);
    const interior=contour(1);
    const center=sections.map(p=>project(p.x,p.y,p.h));
    const sparks=sections.filter((_,index)=>index%5===3).map((p,index)=>({
      from:edges(p,.46+(index%3)*.10,index%2?1:-1), intensity:.24+(index%4)*.06,
    }));
    return [{kind:"river",bounds:bounds(outside),outside,interior,center,sparks}];
  }
  function lakeFaces(lake) {
    const height=lake.height || 0;
    const contour=(lake.polygon || []).map(([x,y])=>project(x,y,height));
    return contour.length<3?[]:[{kind:"lake",bounds:bounds(contour),interior:contour}];
  }
  function cascadeFall(fall) {
    const {top,bottom}=fall;
    const p=project(bottom.x,bottom.y,top.height);
    const q=project(bottom.x,bottom.y,bottom.height);
    const width=clamp((fall.width || 1)*15,14,54);
    const drop=Math.max(1,q[1]-p[1]);
    const fallHeight=drop+5;
    const ribbons=width>26 ? [
      [p[0]-width*.48,p[1]+.5,width*.58,fallHeight],
      [p[0]-width*.04,p[1]-.5,width*.55,fallHeight+1.5],
    ] : [[p[0]-width*.5,p[1],width,fallHeight]];
    return {kind:"fall",depth:bottom.x+bottom.y-.12,
      bounds:{left:p[0]-width/2,right:p[0]+width/2,top:p[1]-1,bottom:q[1]+7},ribbons,p,q,id:fall.id};
  }

  class TerrainRenderer {
    constructor(canvas,effects,catalog,atlas,buildings) {
      this.canvas=canvas;
      this.effects=effects;
      this.ctx=canvas.getContext("2d",{alpha:false});
      this.fx=effects.getContext("2d");
      this.catalog=catalog || {entries:[],materials:{}};
      this.atlas=atlas;
      this.buildings=buildings;
      this.assets=new Map(this.catalog.entries.map(entry=>[entry.id,entry]));
      this.materials=new Map();
      this.mesh=new WeakMap();
      this.terrainBands=new WeakMap();
      this.water=new WeakMap();
      this.waterTypes=new Map();
      this.view={x:0,y:0,zoom:.8,width:0,height:0,dpr:1};
      this.statistics={paintMs:0,drawnTiles:0,drawnProps:0,drawnWater:0,animationFPS:0,animationMs:0,
        pendingBands:0,rasterBytes:0};
      this.frameToken=0;
      this.flowPaths=[];
      this.falls=[];
      this.reduced=matchMedia("(prefers-reduced-motion: reduce)");
      this.effectTime=0;
      this.frames=[];
      this.activeWirePaths=[];
    }

    resize() {
      const width=this.canvas.clientWidth,height=this.canvas.clientHeight;
      const dpr=Math.min(devicePixelRatio || 1,1.5);
      Object.assign(this.view,{width,height,dpr});
      for (const node of [this.canvas,this.effects]) {
        node.width=Math.round(width*dpr);
        node.height=Math.round(height*dpr);
      }
    }
    toScreen(x,y,height=0) {
      const [a,b]=project(x,y,height);
      return [this.view.x+a*this.view.zoom,this.view.y+b*this.view.zoom];
    }
    downscreen(x,y) {
      return [(x-this.view.x)/this.view.zoom,(y-this.view.y)/this.view.zoom];
    }
    focus(x,y,height=0,zoom=this.view.zoom) {
      this.view.zoom=zoom;
      const [u,v]=project(x,y,height);
      this.view.x=this.view.width*.5-u*zoom;
      this.view.y=this.view.height*.53-v*zoom;
    }
    zoom(factor,x=this.view.width/2,y=this.view.height/2) {
      const v=this.view;
      const next=clamp(v.zoom*factor,.27,2.4);
      v.x=x+(v.x-x)*next/v.zoom;
      v.y=y+(v.y-y)*next/v.zoom;
      v.zoom=next;
    }
    pan(dx,dy) { this.view.x+=dx;this.view.y+=dy; }
    extent(inset=0) {
      const [left,top]=this.downscreen(-inset,-inset);
      const [right,bottom]=this.downscreen(this.view.width+inset,this.view.height+inset);
      return {left,top,right,bottom};
    }
    chunkList(size=12) {
      const {left,top,right,bottom}=this.extent(42);
      const center=unproject((left+right)/2,(top+bottom)/2);
      const points=[[left,top],[right,top],[left,bottom+255],[right,bottom+255]].map(p=>unproject(...p));
      const minX=Math.floor(Math.min(...points.map(([x])=>x))/size)-1;
      const maxX=Math.floor(Math.max(...points.map(([x])=>x))/size)+1;
      const minY=Math.floor(Math.min(...points.map(([,y])=>y))/size)-1;
      const maxY=Math.floor(Math.max(...points.map(([,y])=>y))/size)+1;
      const wanted=[];
      for (let y=minY;y<=maxY;y++) {
        for (let x=minX;x<=maxX;x++) {
          wanted.push([x,y]);
        }
      }
      const rank=([x,y])=>(x+.5-center[0]/size)**2+(y+.5-center[1]/size)**2;
      return wanted.sort((a,b)=>rank(a)-rank(b)).slice(0,64);
    }
    source(id) {
      const asset=this.assets.get(id);
      return asset?.rect && this.atlas?.naturalWidth ? asset : null;
    }
    cropped(id) {
      const asset=this.source(id);
      if (!asset) return null;
      const [, ,width,height]=asset.rect;
      const canvas=document.createElement("canvas");
      canvas.width=width;
      canvas.height=height;
      const ctx=canvas.getContext("2d");
      ctx.drawImage(this.atlas,...asset.rect,0,0,width,height);
      return canvas;
    }
    pattern(id) {
      if (!id) return null;
      if (this.materials.has(id)) return this.materials.get(id);
      const canvas=this.cropped(id);
      const pattern=canvas ? this.ctx.createPattern(canvas,"repeat") : null;
      if (pattern) {
        const zoom=id.startsWith("lava") ? .52 : .66;
        pattern.setTransform(new DOMMatrix().scale(zoom));
      }
      this.materials.set(id,pattern);
      return pattern;
    }
    material(name,x,y) {
      const keys=this.catalog.materials[name] || [];
      if (!keys.length) return null;
      const phase=textureMoment(x,y);
      const index=clamp(Math.floor((phase+1.75)*keys.length/3.5),0,keys.length-1);
      return this.pattern(keys[index]);
    }
    page(chunk) {
      const prior=this.mesh.get(chunk);
      if (prior) return prior;
      const size=Math.sqrt(chunk.tiles.length);
      const layers=chunk.tiles.map((tile,index)=>makeTile(tile,chunk,index,size));
      for (const prop of chunk.decor || chunk.decorations || []) {
        const asset=this.source(prop.asset);
        if (!asset) continue;
        const anchor=asset.anchor || [asset.rect[2]*.5,asset.rect[3]];
        const px=asset.rect[2];
        const py=asset.rect[3];
        const width=prop.width || asset.drawWidth || px;
        const height=prop.height || width*py/px;
        const terrainHeight=prop.elevationPx ?? prop.elevation ?? 0;
        const [x,y]=project(prop.x,prop.y,terrainHeight);
        const left=x-anchor[0]*width/px;
        const top=y-anchor[1]*height/py;
        layers.push({kind:"prop",depth:prop.x+prop.y+.12,bounds:{left,top,right:left+width,bottom:top+height},
          prop,asset,left,top,width,height});
      }
      this.mesh.set(chunk,layers);
      return layers;
    }
    bands(chunk) {
      if (this.terrainBands.has(chunk)) return this.terrainBands.get(chunk);
      const groups=new Map();
      for (const tile of this.page(chunk)) {
        if (tile.kind!=="ground") continue;
        const key=Math.floor(tile.depth/3);
        const layer=groups.get(key) || [];
        layer.push(tile);
        groups.set(key,layer);
      }
      const bands=[...groups.entries()].map(([key,tiles])=>{
        const extent=bounds(tiles.flatMap(item=>item.projected));
        extent.left=Math.floor(extent.left)-1;
        extent.top=Math.floor(extent.top)-1;
        extent.right=Math.ceil(extent.right)+1;
        extent.bottom=Math.ceil(extent.bottom)+1;
        return {kind:"band",depth:key*3+1.5,bounds:extent,tiles,overlay:null,image:null};
      });
      this.terrainBands.set(chunk,bands);
      return bands;
    }
    bake(band,overlay) {
      const {left,top,right,bottom}=band.bounds;
      const source=band.image || document.createElement("canvas");
      const scale=.74;
      source.width=Math.max(1,Math.ceil((right-left)*scale));
      source.height=Math.max(1,Math.ceil((bottom-top)*scale));
      const primary=this.ctx;
      const target=source.getContext("2d");
      target.setTransform(scale,0,0,scale,-left*scale,-top*scale);
      target.imageSmoothingEnabled=false;
      this.ctx=target;
      for (const tile of band.tiles) this.paintGround(tile,overlay);
      this.ctx=primary;
      band.image=source;
      band.overlay=overlay;
    }
    feature(entry,kind) {
      const cached=this.water.get(entry);
      if (cached) return cached;
      const current=kind==="river" ? ribbon(entry.points || []) : kind==="lake" ? lakeFaces(entry) : [cascadeFall(entry)];
      this.water.set(entry,current);
      return current;
    }
    mapFeatures(chunks) {
      const maps={river:new Map(),lake:new Map(),fall:new Map()};
      for (const chunk of chunks) {
        for (const [key,label] of [["river","rivers"],["lake","lakes"],["fall","waterfalls"]]) {
          for (const item of chunk.hydrology?.[label] || []) {
            if (!maps[key].has(item.id)) maps[key].set(item.id,item);
          }
        }
      }
      return maps;
    }

    paintGround(drawable,overlay) {
      const {ctx}=this;
      const {tile,projected,triangles}=drawable;
      // The opaque underpaint closes sub-pixel gaps in the height mesh.
      poly(ctx,projected);
      ctx.fillStyle="#31252c";
      ctx.fill();
      for (const {points,weights,shade} of triangles) {
        poly(ctx,points);
        const order=BIOMES.map(name=>[name,weights[name] || 0]).filter(([,mass])=>mass>.025)
          .sort((a,b)=>a[1]-b[1]);
        let total=0;
        for (const [name,mass] of order) {
          total+=mass;
          ctx.globalAlpha=mass/total;
          const [r,g,b]=BIOME_TINT[name];
          ctx.fillStyle=this.material(name,tile.x,tile.y) || rgba(r,g,b,1);
          ctx.fill();
        }
        ctx.globalAlpha=1;
        const slope=Number(tile.slope || 0);
        const lower=clamp(shade-(slope>2.2 ? .05 : 0),-.4,.26);
        ctx.fillStyle=lower<0 ? rgba(12,7,10,-lower) : rgba(205,174,154,lower);
        ctx.fill();
        if (slope>2.2) {
          const steep=this.material("slope",tile.x,tile.y);
          if (steep) {
            ctx.globalAlpha=clamp((slope-2.2)*.058,0,.4);
            ctx.fillStyle=steep;
            ctx.fill();
            ctx.globalAlpha=1;
          }
        }
      }
      if (tile.bank) {
        poly(ctx,projected);
        ctx.fillStyle=rgba(26,12,17,.4);
        ctx.fill();
      }
      if (overlay) this.debug(drawable,overlay);
    }
    debug({tile,projected},overlay) {
      const {ctx}=this;
      poly(ctx,projected);
      if (overlay==="height") {
        const level=clamp(Math.round(75+(tile.height || 0)*.62),45,225);
        ctx.globalAlpha=.73;
        ctx.fillStyle=gray(level);
      }
      if (overlay==="biome") {
        const {forest=0,steppe=0,mountain=0}=tile.weights || {};
        ctx.fillStyle=rgba(150*forest+202*steppe+115*mountain,77*forest+155*steppe+155*mountain,
          203*forest+78*steppe+190*mountain,.72);
      }
      if (overlay==="flow") ctx.fillStyle=tile.lava ? rgba(195,48,30,.8) : tile.bank ? rgba(202,132,48,.65) : rgba(18,13,22,.55);
      if (overlay==="buildable") ctx.fillStyle=tile.buildable ? rgba(103,173,124,.65)
        : tile.walkable ? rgba(204,157,92,.42) : rgba(147,41,52,.67);
      ctx.fill();
      ctx.globalAlpha=1;
    }
    paintWater(item,overlay) {
      const {ctx}=this;
      if (item.kind==="fall") {
        this.fallFrame(ctx,item,"fall-1");
        const [x,y]=item.q;
        [12,7,3].forEach((radius,index)=>{
          ctx.beginPath();
          ctx.ellipse(x,y+1,radius,radius*.32,0,0,2*Math.PI);
          ctx.strokeStyle=["#73292477","#b2472d91","#f97b4ca8"][index];
          ctx.lineWidth=1.2;
          ctx.stroke();
        });
        return;
      }
      if (item.outside) {
        softened(ctx,item.outside);
        ctx.fillStyle="#27141a66";
        ctx.fill();
      }
      softened(ctx,item.interior);
      ctx.fillStyle="#48181c";
      ctx.fill();
      const pattern=this.material("lava",0,0);
      if (pattern) {
        ctx.fillStyle=pattern;
        ctx.globalAlpha=.94;
        ctx.fill();
        ctx.globalAlpha=1;
      }
      if (item.kind==="river") {
        ctx.save();
        ctx.clip();
        for (const {from:[x,y],intensity} of item.sparks) {
          ctx.fillStyle=rgba(207,64,38,intensity);
          ctx.fillRect(x-2,y,4,1.2);
          ctx.fillStyle=rgba(251,127,49,intensity*.84);
          ctx.fillRect(x,y-1.6,2.1,1.7);
        }
        ctx.restore();
      }
      if (overlay==="flow" && item.center) stroke(ctx,item.center,1.7,"#ffbf6f");
    }
    fallFrame(ctx,item,id,alpha=1) {
      const frame=this.source(id);
      if (!frame) return;
      ctx.globalAlpha=alpha;
      for (const destination of item.ribbons) {
        ctx.drawImage(this.atlas,...frame.rect,...destination);
      }
      ctx.globalAlpha=1;
    }
    projectionOf(building) {
      return project(building.x,building.y,building.elevationPx || 0);
    }
    footprintOf(building) {
      const {x,y}=building;
      const [width,height]=building.footprint || [building.size,building.size];
      return [[x-width/2,y-height/2],[x+width/2,y-height/2],
        [x+width/2,y+height/2],[x-width/2,y+height/2]].map(([u,v])=>project(u,v,building.elevationPx || 0));
    }
    routeLayers(routes,city,scope) {
      const layers=[];
      let fault;
      const mode=city.runtimeState?.mode;
      if (mode==="fault") fault=routes.find(route=>route.type==="request")?.id;
      for (const route of routes) {
        if (scope && route.from!==scope && route.to!==scope) continue;
        const path=route.visualPoints?.length ? route.visualPoints : route.points?.map(([x,y])=>project(x,y));
        if (!path || path.length<2) continue;
        const color=route.id===fault?"#d46c5b":route.type==="response"?"#83c1e9":"#f2bd66";
        const activity=route.id===fault?"fault":mode || "idle";
        for (let i=1;i<path.length;i++) {
          const a=path[i-1],b=path[i];
          const point=route.points?.[Math.min(i,route.points.length-1)];
          const depth=point ? point[0]+point[1]+.3 : (a[1]+b[1])/23+.3;
          layers.push({kind:"wire",depth,bounds:bounds([a,b]),points:[a,b],color,activity});
        }
        if (activity==="transfer") this.activeWirePaths.push({path,color});
      }
      return layers;
    }
    buildingLayer(building,topology) {
      const service=topology?.services?.find(entry=>entry.id===building.id);
      const shade=this.buildings[service?.asset];
      const [x,y]=this.projectionOf(building);
      const width=building.width || service?.width || 105;
      const height=building.height || service?.height || (shade ? width*shade.height/shade.width : 95);
      const base=y+building.size*3.4;
      return {kind:"building",depth:building.x+building.y+building.size*.38,bounds:
        {left:x-width*.5,top:base-height,right:x+width*.5,bottom:base+15},
      x,y,base,width,height,building,service,shade};
    }
    paintBuilding(item,selected) {
      const {ctx}=this;
      const {building,x,base,width,height,shade,service}=item;
      const outline=this.footprintOf(building);
      poly(ctx,outline);
      ctx.fillStyle="#140b11a0";
      ctx.fill();
      ctx.strokeStyle=building.id===selected?"#eac182":"#8a6e53";
      ctx.lineWidth=building.id===selected?1.9:1;
      ctx.stroke();
      if (shade?.naturalWidth) {
        ctx.drawImage(shade,Math.round(x-width/2),Math.round(base-height),Math.round(width),Math.round(height));
      } else if (building.id==="internet") {
        ctx.save();
        ctx.translate(x,base);
        const s=width/100;
        ctx.scale(s,s);
        const portal=[
          [[-43,0],[-36,-62],[-18,-83],[18,-83],[36,-62],[43,0],[0,17]],
          [[-29,-3],[-25,-53],[-12,-69],[12,-69],[25,-53],[29,-3],[0,7]],
        ];
        portal.forEach((shape,i)=>{
          poly(ctx,shape);
          ctx.fillStyle=i ? "#1c3e60" : "#24283b";
          ctx.fill();
          ctx.strokeStyle=i ? "#a3cceb" : "#4d799f";
          ctx.lineWidth=i ? 2 : 1.6;
          ctx.stroke();
        });
        for (let i=0;i<17;i++) {
          ctx.fillStyle=i%4 ? "#57a1ce" : "#a8dbef";
          ctx.fillRect((43*i)%35-17,-12-(23*i)%43,i%3+1,2);
        }
        ctx.restore();
      }
      (service?.units || []).slice(0,3).forEach((_,index)=>{
        const u=x+width*.25+index*6;
        ctx.fillStyle="#140c10";
        ctx.fillRect(u-1,base,6,9);
        ctx.fillStyle="#ba915d";
        ctx.fillRect(u+1,base+1,2,2);
        ctx.fillRect(u,base+4,4,4);
      });
    }
    render(chunks,{city,layout,selected,overlay="",scope=""}={}) {
      const start=performance.now();
      const {ctx,view}=this;
      ctx.setTransform(view.dpr,0,0,view.dpr,0,0);
      ctx.fillStyle=INITIAL;
      ctx.fillRect(0,0,view.width,view.height);
      ctx.translate(view.x,view.y);
      ctx.scale(view.zoom,view.zoom);
      ctx.imageSmoothingEnabled=false;
      const extent=this.extent(8);
      const active=Array.from(chunks || []);
      const layers=[];
      const terrain=[];
      const waters=[];
      this.activeWirePaths=[];
      this.flowPaths=[];
      this.falls=[];
      this.statistics.drawnTiles=0;
      this.statistics.drawnProps=0;
      this.statistics.drawnWater=0;
      this.statistics.pendingBands=0;
      this.statistics.rasterBytes=0;
      let baked=0;
      for (const chunk of active) {
        for (const band of this.bands(chunk)) {
          if (!overlaps(extent,band.bounds)) continue;
          if (!band.image || band.overlay!==overlay) {
            if (baked && performance.now()-start>16) {
              this.statistics.pendingBands++;
              continue;
            }
            this.bake(band,overlay);
            baked++;
          }
          terrain.push(band);
        }
        for (const item of this.page(chunk)) {
          if (item.kind==="ground") continue;
          if (!overlaps(extent,item.bounds)) continue;
          if (item.kind==="prop" && (overlay || view.zoom<.55 && item.width<34)) continue;
          layers.push(item);
        }
      }
      const water=this.mapFeatures(active);
      for (const [kind,list] of Object.entries(water)) {
        for (const entry of list.values()) {
          const shapes=this.feature(entry,kind).filter(item=>overlaps(extent,item.bounds));
          if (!shapes.length) continue;
          (kind==="fall"?layers:waters).push(...shapes);
          if (kind==="river") this.flowPaths.push(entry.points.map(point=>project(point.x,point.y,point.height || 0)));
          if (kind==="fall") this.falls.push(...shapes);
        }
      }
      if (layout && city) {
        layers.push(...this.routeLayers(layout.routes || [],city,scope).filter(item=>overlaps(extent,item.bounds)));
        layers.push(...layout.buildings.map(item=>this.buildingLayer(item,city.topologySnapshot))
          .filter(item=>overlaps(extent,item.bounds)));
      }
      const order={fall:2,wire:3,prop:4,building:5};
      terrain.sort((a,b)=>a.depth-b.depth);
      layers.sort((a,b)=>a.depth-b.depth || order[a.kind]-order[b.kind]);
      ctx.lineJoin="round";
      ctx.lineCap="round";
      for (const item of terrain) {
        const {left,top,right,bottom}=item.bounds;
        ctx.drawImage(item.image,left,top,right-left,bottom-top);
        this.statistics.drawnTiles+=item.tiles.length;
        this.statistics.rasterBytes+=item.image.width*item.image.height*4;
      }
      for (const item of waters) {
        this.paintWater(item,overlay);
        this.statistics.drawnWater++;
      }
      for (const item of layers) {
        if (item.kind==="prop") {
          ctx.drawImage(this.atlas,...item.asset.rect,item.left,item.top,item.width,item.height);
          this.statistics.drawnProps++;
        } else if (item.kind==="building") this.paintBuilding(item,selected);
        else if (item.kind==="wire") {
          if (item.activity==="fault") ctx.setLineDash([5,4]);
          stroke(ctx,item.points,3.8,"#100a11");
          stroke(ctx,item.points,1.55,item.color);
          ctx.setLineDash([]);
        } else {
          this.paintWater(item,overlay);
          this.statistics.drawnWater++;
        }
      }
      this.statistics.paintMs=performance.now()-start;
      this.animation();
    }
    indicator(ctx,path,phase,color,effect) {
      if (path.length<2) return;
      const position=phase*(path.length-1);
      const i=Math.floor(position);
      const a=path[i],b=path[Math.min(i+1,path.length-1)];
      const progress=position-i;
      const x=a[0]+(b[0]-a[0])*progress;
      const y=a[1]+(b[1]-a[1])*progress;
      ctx.fillStyle=color;
      if (!effect) {
        ctx.fillRect(x,y,3.8,1.55);
        return;
      }
      ctx.save();
      ctx.translate(x,y);
      ctx.rotate(Math.atan2(b[1]-a[1],b[0]-a[0]));
      poly(ctx,[[4,0],[-3,-2],[-1,0],[-3,2]]);
      ctx.fill();
      ctx.restore();
    }
    animation() {
      if (this.frameToken) return;
      if (this.reduced.matches && !this.activeWirePaths.length) {
        this.fx.clearRect(0,0,this.effects.width,this.effects.height);
        return;
      }
      const tick=time=>{
        this.frameToken=0;
        const interval=time-this.effectTime;
        if (interval>=33 || this.reduced.matches) {
          this.paintEffects(time);
          if (this.effectTime && interval<250) {
            this.frames.push(interval);
            if (this.frames.length>20) this.frames.shift();
            this.statistics.animationFPS=1000/(this.frames.reduce((a,b)=>a+b,0)/this.frames.length);
          }
          this.effectTime=time;
        }
        if (!this.reduced.matches && (this.flowPaths.length || this.falls.length || this.activeWirePaths.length)) {
          this.frameToken=requestAnimationFrame(tick);
        }
      };
      this.frameToken=requestAnimationFrame(tick);
    }
    paintEffects(time) {
      const start=performance.now();
      const {fx,view}=this;
      fx.setTransform(view.dpr,0,0,view.dpr,0,0);
      fx.clearRect(0,0,view.width,view.height);
      fx.translate(view.x,view.y);
      fx.scale(view.zoom,view.zoom);
      fx.imageSmoothingEnabled=false;
      this.flowPaths.forEach((path,index)=>{
        this.indicator(fx,path,(time/9000+index*.17)%1,"#e17b5b95",false);
        this.indicator(fx,path,(time/9000+index*.17+.56)%1,"#d44b36c0",false);
      });
      for (const fall of this.falls) {
        this.fallFrame(fx,fall,"fall-2",.22+(Math.sin(time/130)+1)*.09);
      }
      this.activeWirePaths.forEach(({path,color},index)=>
        this.indicator(fx,path,(time/3500+index*.127)%1,color,true));
      this.statistics.animationMs=performance.now()-start;
    }
    tileAt(x,y,maps) {
      const projected=this.downscreen(x,y);
      let best;
      for (const chunk of maps || []) {
        for (const item of this.page(chunk)) {
          if (item.kind!=="ground" || best && item.depth<best.depth ||
              !overlaps(item.bounds,{left:projected[0],right:projected[0],top:projected[1],bottom:projected[1]})) continue;
          if (contains(item.projected,projected)) best=item;
        }
      }
      return best?.tile;
    }
  }

  function contains(points,[x,y]) {
    let status=false;
    for (let i=0,j=points.length-1;i<points.length;j=i++) {
      const [u,v]=points[i], [a,b]=points[j];
      if ((v>y)!==(b>y) && x<(a-u)*(y-v)/(b-v)+u) status=!status;
    }
    return status;
  }
  globalThis.TerrainRenderer=TerrainRenderer;
  globalThis.TerrainProjection=Object.freeze({project,unproject,contains,tileKey});
})();
