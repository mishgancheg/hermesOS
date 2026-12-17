(() => {
  "use strict";

  const {project,contains}=TerrainProjection;
  const colors={request:"#e9b367",response:"#86bddd"};
  const poly=(path,points)=>{
    path.moveTo(...points[0]);
    for (const point of points.slice(1)) path.lineTo(...point);
    path.closePath();
  };
  const inView=(a,b)=>a.left<=b.right && a.right>=b.left && a.top<=b.bottom && a.bottom>=b.top;
  const stamp=({x,y})=>Math.abs(Math.imul(Math.round(x*117),73)^Math.imul(Math.round(y*107),317));
  function directArrow(ctx,path,phase,color,size) {
    const position=phase*(path.length-1);
    const i=Math.min(Math.floor(position),path.length-2);
    const a=path[i],b=path[i+1];
    ctx.save();
    ctx.translate(a[0]+(b[0]-a[0])*(position-i),a[1]+(b[1]-a[1])*(position-i));
    ctx.rotate(Math.atan2(b[1]-a[1],b[0]-a[0]));
    ctx.scale(size,size);
    ctx.beginPath();
    poly(ctx,[[5,0],[-4,-3],[-1,0],[-4,3]]);
    ctx.fillStyle=color;
    ctx.fill();
    ctx.restore();
  }

  function routePath(route) {
    return route.visualPoints?.length ? route.visualPoints : route.points?.map(([x,y])=>project(x,y));
  }

  class P3MapRenderer extends TerrainRenderer {
    constructor(screen,catalog,atlas,buildings) {
      super(document.createElement("canvas"),document.createElement("canvas"),catalog,atlas,buildings);
      this.screen=screen;
      this.output=screen.getContext("2d",{alpha:false});
      this.masks=new WeakMap();
      this.active=false;
      this.model={};
      this.drawnRoutes=[];
    }

    resize() {
      const {clientWidth:width,clientHeight:height}=this.screen;
      if (!width || !height) return;
      const dpr=Math.min(devicePixelRatio || 1,1.35);
      Object.assign(this.view,{width,height,dpr});
      for (const canvas of [this.canvas,this.screen]) {
        canvas.width=Math.round(width*dpr);
        canvas.height=Math.round(height*dpr);
      }
    }

    deactivate() {
      this.active=false;
      cancelAnimationFrame(this.frameToken);
      this.frameToken=0;
    }

    prepare(chunks,frontier) {
      if (frontier!==this.frontier) {
        this.masks=new WeakMap();
        this.frontier=frontier;
      }
      const fog=new Path2D();
      const terrain=[];
      const extent=this.extent(36);
      for (const chunk of chunks) {
        let entry=this.masks.get(chunk);
        if (!entry) {
          const visible=item=>!frontier || P3Frontier.visible(frontier,item.tile.x,item.tile.y);
          const path=new Path2D();
          const bands=[];
          for (const band of this.bands(chunk)) {
            const tiles=band.tiles.filter(visible);
            if (!tiles.length) continue;
            bands.push(tiles.length===band.tiles.length ? band : {...band,tiles,image:null});
            for (const item of tiles) poly(path,item.projected);
          }
          const props=this.page(chunk).filter(item=>item.kind==="prop" &&
            (!frontier || P3Frontier.visible(frontier,Math.round(item.prop.x),Math.round(item.prop.y))));
          entry={path,bands,props};
          this.masks.set(chunk,entry);
        }
        fog.addPath(entry.path);
        terrain.push(...entry.bands.filter(item=>inView(item.bounds,extent)));
      }
      terrain.sort((a,b)=>a.depth-b.depth);
      return {terrain,fog,extent};
    }

    render(chunks,model) {
      const started=performance.now();
      const {ctx,view}=this;
      const {prefs,city,layout,frontier,selected,wire,scoped,placement}=model;
      this.model=model;
      this.active=true;
      this.drawnRoutes=[];
      this.activeWirePaths=[];
      this.flowPaths=[];
      this.falls=[];
      Object.assign(this.statistics,{drawnTiles:0,drawnProps:0,pendingBands:0,drawnWater:0});
      ctx.setTransform(view.dpr,0,0,view.dpr,0,0);
      ctx.fillStyle="#100b10";
      ctx.fillRect(0,0,view.width,view.height);
      ctx.translate(view.x,view.y);
      ctx.scale(view.zoom,view.zoom);
      ctx.imageSmoothingEnabled=false;
      ctx.lineJoin="round";
      ctx.lineCap="round";
      const {terrain,fog,extent}=this.prepare(chunks,frontier);
      let baked=0;
      for (const band of terrain) {
        if (!band.image) {
          if (baked && performance.now()-started>8) {
            this.statistics.pendingBands++;
            continue;
          }
          this.bake(band,"");
          baked++;
        }
        const {left,top,right,bottom}=band.bounds;
        ctx.drawImage(band.image,left,top,right-left,bottom-top);
        this.statistics.drawnTiles+=band.tiles.length;
      }
      this.fog=fog;
      ctx.save();
      ctx.clip(fog);
      if (terrain.length) this.paintHydrology(chunks,extent);
      this.paintRoutes(layout?.routes || [],city,prefs,selected,wire,scoped);
      ctx.restore();
      const density={low:16,standard:49,high:88}[prefs.detail];
      const props=chunks.flatMap(chunk=>this.masks.get(chunk)?.props || [])
        .filter(item=>inView(item.bounds,extent) && stamp(item.prop)%100<density &&
          (view.zoom>.58 || item.width>=34));
      const buildings=(layout?.buildings || [])
        .filter(item=>!frontier || P3Frontier.visible(frontier,item.x,item.y))
        .map(item=>this.buildingLayer(item,city?.topologySnapshot))
        .filter(item=>inView(item.bounds,extent));
      const front=[...props,...this.falls,...buildings].sort((a,b)=>a.depth-b.depth);
      for (const item of front) {
        if (item.kind==="prop") {
          ctx.globalAlpha=.58;
          ctx.drawImage(this.atlas,...item.asset.rect,item.left,item.top,item.width,item.height);
          ctx.globalAlpha=1;
          this.statistics.drawnProps++;
        } else if (item.kind==="fall") {
          ctx.save();
          ctx.clip(fog);
          this.paintWater(item,"");
          ctx.restore();
        } else {
          if (item.building.id==="internet" && prefs.glow) this.portalGlow(item);
          this.paintBuilding(item,selected);
        }
      }
      if (placement) this.paintPlacement(placement);
      this.statistics.paintMs=performance.now()-started;
      this.composite(performance.now());
      this.animate();
    }

    portalGlow({x,base,width}) {
      const ctx=this.ctx;
      ctx.save();
      ctx.translate(x,base-12);
      ctx.scale(1,.50);
      const halo=ctx.createRadialGradient(0,0,0,0,0,width*.82);
      halo.addColorStop(0,"#7da9c25c");
      halo.addColorStop(.52,"#638fac28");
      halo.addColorStop(1,"#54799300");
      ctx.fillStyle=halo;
      ctx.fillRect(-width,-width,width*2,width*2);
      ctx.restore();
    }

    paintHydrology(chunks,extent) {
      const {river,lake,fall}=this.mapFeatures(chunks);
      for (const [kind,list] of [["river",river],["lake",lake],["fall",fall]]) {
        for (const entry of list.values()) {
          const shapes=this.feature(entry,kind).filter(shape=>inView(shape.bounds,extent));
          if (!shapes.length) continue;
          if (kind==="river") this.flowPaths.push(entry.points.map(point=>project(point.x,point.y,point.height || 0)));
          if (kind==="fall") this.falls.push(...shapes);
          else for (const shape of shapes) this.paintWater(shape,"");
          this.statistics.drawnWater+=shapes.length;
        }
      }
    }

    paintRoutes(routes,city,prefs,selected,wire,scoped) {
      if (prefs.wires==="hidden") return;
      const {ctx}=this;
      for (const route of routes) {
        if ((scoped || prefs.wires==="related") && route.from!==selected && route.to!==selected) continue;
        const path=routePath(route);
        if (!path || path.length<2) continue;
        const status=city?.runtimeState?.edges?.[route.id]?.status;
        const color=colors[route.type] || colors.request;
        const isSelected=route.id===wire;
        ctx.beginPath();
        ctx.moveTo(...path[0]);
        for (const point of path.slice(1)) ctx.lineTo(...point);
        ctx.setLineDash(status==="fault" ? [6,4] : []);
        ctx.strokeStyle="#130c12";
        ctx.lineWidth=2+2*prefs.wireWidth;
        ctx.stroke();
        ctx.strokeStyle=color;
        ctx.globalAlpha=isSelected ? 1 : .79;
        ctx.lineWidth=(isSelected?2.45:1.55)*prefs.wireWidth;
        ctx.stroke();
        ctx.globalAlpha=1;
        ctx.setLineDash([]);
        directArrow(ctx,path,.68,color,isSelected?1.14:.82);
        if (status==="fault") directArrow(ctx,path,.35,"#cf6c60",.84);
        if (status==="transfer" || status==="active") this.activeWirePaths.push({path,color});
        this.drawnRoutes.push({route,path});
      }
    }

    paintPlacement(site) {
      const {ctx}=this;
      ctx.beginPath();
      poly(ctx,this.footprintOf(site));
      ctx.fillStyle=site.ok?"#b69a5158":"#8c202065";
      ctx.strokeStyle=site.ok?"#dfbf7d":"#df8171";
      ctx.lineWidth=2.2;
      ctx.fill();
      ctx.stroke();
    }

    buildingLayer(building,topology) {
      const layer=super.buildingLayer(building,topology);
      if (building.planned) layer.shade=this.buildings[building.asset];
      if (building.id==="internet" && this.buildings.internet) layer.shade=this.buildings.internet;
      return layer;
    }

    composite(time) {
      const {output:ctx,view,model}=this;
      const {prefs}=model;
      ctx.setTransform(1,0,0,1,0,0);
      ctx.drawImage(this.canvas,0,0);
      if (!prefs.animations) return;
      ctx.save();
      ctx.setTransform(view.dpr,0,0,view.dpr,0,0);
      ctx.translate(view.x,view.y);
      ctx.scale(view.zoom,view.zoom);
      ctx.clip(this.fog);
      if (prefs.decorParticles) {
        this.flowPaths.forEach((path,index)=>this.indicator(ctx,path,(time/9000+index*.17)%1,
          prefs.glow?"#ef8567a0":"#af554c60",false));
        if (prefs.glow) {
          for (const fall of this.falls) this.fallFrame(ctx,fall,"fall-2",.22+(Math.sin(time/130)+1)*.09);
        }
      }
      if (prefs.flowParticles) {
        ctx.globalAlpha=prefs.pulseIntensity;
        this.activeWirePaths.forEach(({path,color},index)=>directArrow(ctx,path,(time/3500+index*.127)%1,color,1.3));
      }
      ctx.restore();
    }

    animate() {
      if (this.frameToken || !this.active) return;
      const {prefs}=this.model;
      if (!prefs?.animations || !(prefs.decorParticles && (this.flowPaths.length || this.falls.length) ||
        prefs.flowParticles && this.activeWirePaths.length)) return;
      this.frameToken=requestAnimationFrame(time=>{
        this.frameToken=0;
        if (!this.active || document.hidden) return;
        if (time-this.effectTime>=1000/prefs.fps-1) {
          this.composite(time);
          this.effectTime=time;
        }
        this.animate();
      });
    }

    hitBuilding(x,y,layout) {
      const point=this.downscreen(x,y);
      return [...(layout?.buildings || [])].reverse().find(item=>{
        const layer=this.buildingLayer(item,this.model.city?.topologySnapshot);
        const {left,right,top,bottom}=layer.bounds;
        return contains(this.footprintOf(item),point) ||
          point[0]>left+layer.width*.22 && point[0]<right-layer.width*.22 &&
          point[1]>top+10 && point[1]<bottom;
      });
    }

    hitWire(x,y) {
      const [u,v]=this.downscreen(x,y);
      let distance=9/this.view.zoom;
      let best;
      for (const {route,path} of this.drawnRoutes) {
        for (let i=1;i<path.length;i++) {
          const [a,b]=path[i-1],[c,d]=path[i];
          const dx=c-a,dy=d-b;
          const ratio=Math.max(0,Math.min(1,((u-a)*dx+(v-b)*dy)/(dx*dx+dy*dy || 1)));
          const gap=Math.hypot(u-(a+dx*ratio),v-(b+dy*ratio));
          if (gap<distance) {
            best=route;
            distance=gap;
          }
        }
      }
      return best;
    }
  }
  globalThis.P3MapRenderer=P3MapRenderer;
})();
