"use strict";

globalThis.AdaptiveQuality = (() => {
  const weights = Object.freeze({occ:2, cross:1, overlap:1, crowd:1, detour:1, space:1});
  const objectiveWeights = Object.freeze({links:.34, compact:.16, density:.14, visual:.24, movement:.08, growth:.04});
  const targetDensity = .35;
  const minimumGap = .75;
  const screenTolerance = 3;
  const minOverlap = 8;
  const epsilon = 1e-8;
  const project = ([x,y]) => [(x-y)*23,(x+y)*11.5];
  const squared = (point, other) => (point[0]-other[0])**2+(point[1]-other[1])**2;
  const manhattan = ([x,y],[u,v]) => Math.abs(x-u)+Math.abs(y-v);
  const clamp = (value,low=0,high=1) => Math.min(high,Math.max(low,value));
  const add = ([x,y],[u,v]) => [x+u,y+v];
  const subtract = ([x,y],[u,v]) => [x-u,y-v];
  const multiply = ([x,y],k) => [x*k,y*k];
  const cross = ([x,y],[u,v]) => x*v-y*u;
  const dot = ([x,y],[u,v]) => x*u+y*v;
  const sum = (values) => values.reduce((total,value) => total+value,0);
  const mean = (values) => values.length ? sum(values)/values.length : 0;

  function dimensions(building) {
    const footprint = building.footprint;
    return Array.isArray(footprint) ? footprint : [building.size,building.size];
  }

  function footprint(building) {
    const [width,height] = dimensions(building);
    return [building.x-width/2,building.y-height/2,building.x+width/2,building.y+height/2];
  }

  function inside([x,y],rect) {
    return x>rect[0]+epsilon && x<rect[2]-epsilon && y>rect[1]+epsilon && y<rect[3]-epsilon;
  }

  function intersects(a,b) {
    return a[0]<b[2]-epsilon && a[2]>b[0]+epsilon && a[1]<b[3]-epsilon && a[3]>b[1]+epsilon;
  }

  function siteGap(a,b) {
    const horizontal = Math.max(a[0]-b[2],b[0]-a[2],0);
    const vertical = Math.max(a[1]-b[3],b[1]-a[3],0);
    return Math.hypot(horizontal,vertical);
  }

  function localDensity(bounds,input) {
    const span=5;
    const tile=tileOf(input);
    const world=input.world;
    const chunks=exploredChunks(world);
    return mean(bounds.map(([left,top,right,bottom]) => {
      const x=(left+right)/2, y=(top+bottom)/2;
      const occupied=sum(bounds.map(([a,b,c,d]) =>
        Math.max(0,Math.min(x+span,c)-Math.max(x-span,a))*
        Math.max(0,Math.min(y+span,d)-Math.max(y-span,b))));
      let useful=(2*span)**2;
      if (tile) {
        useful=0;
        for (let u=x-span;u<x+span;u++) for (let v=y-span;v<y+span;v++) {
          if (exploredTile([u,v],world,chunks) && tile(u,v).buildable) useful++;
        }
      }
      return useful ? Math.abs(occupied/useful-targetDensity)/targetDensity : 0;
    }));
  }

  function silhouette(building) {
    if (building.silhouette) return building.silhouette;
    const [x,y] = project([building.x,building.y]);
    const width = building.width || (building.size || 2)*35;
    const height = building.height || width;
    const floor = y+(building.size || 2)*3.4;
    return [
      [x-width*.34,floor-height*.10],[x-width*.45,floor-height*.56],
      [x-width*.26,floor-height*.86],[x-width*.07,floor-height*.98],
      [x+width*.18,floor-height*.91],[x+width*.39,floor-height*.62],
      [x+width*.43,floor-height*.16],[x+width*.15,floor-height*.02],
      [x-width*.13,floor-height*.02],
    ];
  }

  function rectangle(building) {
    const [x,y] = project([building.x,building.y]);
    const textWidth = building.labelWidth ?? 0;
    if (!textWidth) return null;
    const yLabel = y-(building.elevationPx??0)+(building.labelOffset ?? (building.size===4 ? 33 : 26));
    return [x-textWidth/2,yLabel-7,x+textWidth/2,yLabel+7];
  }

  function segmentList(points) {
    let distance = 0;
    const result = [];
    for (let i=1;i<points.length;i++) {
      const a=points[i-1], b=points[i];
      const v=subtract(b,a), length=Math.hypot(...v);
      if (length<epsilon) continue;
      result.push({a,b,v,length,distance,index:i-1,
        bounds:[Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[0],b[0]),Math.max(a[1],b[1])]});
      distance+=length;
    }
    return result;
  }

  function clip(segment, polygon) {
    const orientation = Math.sign(sum(polygon.map((point,i) => cross(point,polygon[(i+1)%polygon.length]))));
    if (!orientation) return null;
    let low=0, high=1;
    for (let i=0;i<polygon.length;i++) {
      const a=polygon[i], b=polygon[(i+1)%polygon.length];
      const tangent=subtract(b,a);
      const base=orientation*cross(tangent,subtract(segment.a,a));
      const advance=orientation*cross(tangent,segment.v);
      if (Math.abs(advance)<epsilon) {
        if (base<0) return null;
        continue;
      }
      const at=-base/advance;
      if (advance>0) low=Math.max(low,at);
      else high=Math.min(high,at);
      if (high<=low) return null;
    }
    return [segment.distance+segment.length*low,segment.distance+segment.length*high];
  }

  function mergeIntervals(intervals, tolerance) {
    const merged=[];
    for (const interval of intervals.sort((a,b) => a[0]-b[0])) {
      const previous=merged.at(-1);
      if (!previous || interval[0]>previous[1]+tolerance) merged.push([...interval]);
      else previous[1]=Math.max(previous[1],interval[1]);
    }
    return merged;
  }

  function segmentsNear(left,right,tolerance) {
    const [x1,y1,x2,y2] = left.bounds;
    const [u1,v1,u2,v2] = right.bounds;
    return !(u1>x2+tolerance || u2<x1-tolerance || v1>y2+tolerance || v2<y1-tolerance);
  }

  function contact(left,right) {
    if (!segmentsNear(left,right,screenTolerance)) return null;
    const delta=subtract(right.a,left.a);
    const denominator=cross(left.v,right.v);
    if (Math.abs(denominator)/(left.length*right.length)>.075) {
      const t=cross(delta,right.v)/denominator, u=cross(delta,left.v)/denominator;
      if (t<-epsilon || t>1+epsilon || u<-epsilon || u>1+epsilon) return null;
      return {point:add(left.a,multiply(left.v,t))};
    }
    const separation=Math.max(Math.abs(cross(left.v,delta)),Math.abs(cross(left.v,subtract(right.b,left.a))))/left.length;
    if (separation>=2.2) return null;
    const scale=left.length**2;
    const start=dot(delta,left.v)/scale, end=dot(subtract(right.b,left.a),left.v)/scale;
    const low=Math.max(0,Math.min(start,end)), high=Math.min(1,Math.max(start,end));
    if ((high-low)*left.length<epsilon) return null;
    return {
      interval:[left.distance+low*left.length,left.distance+high*left.length],
      a:add(left.a,multiply(left.v,low)), b:add(left.a,multiply(left.v,high)),
    };
  }

  function sharesTerminal(a,b,point) {
    for (const fromA of [true,false]) {
      const service=fromA?a.from:a.to;
      const endA=fromA?a.visual[0]:a.visual.at(-1);
      for (const fromB of [true,false]) {
        if ((fromB?b.from:b.to)!==service) continue;
        const endB=fromB?b.visual[0]:b.visual.at(-1);
        if (squared(point,endA)<=12**2 && squared(point,endB)<=12**2) return true;
      }
    }
    return false;
  }

  function bridged(a,b,point) {
    return [...(a.bridges || []),...(b.bridges || [])].some((mark) => squared(mark,point)<=screenTolerance**2);
  }

  function touchesSpan(point,span) {
    const v=subtract(span.b,span.a), dv=squared(span.a,span.b);
    const progress=dv?clamp(dot(subtract(point,span.a),v)/dv):0;
    return squared(point,add(span.a,multiply(v,progress)))<=screenTolerance**2;
  }

  function routeDefects(a,b,issue) {
    const crossings=[], overlaps=[];
    for (const left of a.segments) for (const right of b.segments) {
      const hit=contact(left,right);
      if (!hit) continue;
      if (hit.interval) {
        if (!sharesTerminal(a,b,hit.a) || !sharesTerminal(a,b,hit.b)) overlaps.push(hit);
      } else if (!sharesTerminal(a,b,hit.point) && !bridged(a,b,hit.point)
          && !crossings.some((point) => squared(point,hit.point)<=screenTolerance**2)) {
        crossings.push(hit.point);
      }
    }
    const runs=mergeIntervals(overlaps.map((hit) => hit.interval),1);
    const conflicts=runs.filter(([start,end]) => end-start>=minOverlap);
    for (const span of conflicts) issue("overlap",{routes:[a.id,b.id],span});
    for (const point of crossings) {
      if (!overlaps.some((hit) => touchesSpan(point,hit) && conflicts.some(([s,e]) => hit.interval[0]>=s-epsilon && hit.interval[1]<=e+epsilon))) {
        issue("cross",{routes:[a.id,b.id],point});
      }
    }
  }

  function tileOf(input) {
    if (typeof input.tile==="function") return input.tile;
    if (typeof input.world?.tile==="function") return input.world.tile;
    return typeof AdaptiveEngine!=="undefined" && input.world
      ? (x,y) => AdaptiveEngine.tile(input.world,x,y) : null;
  }

  function normalizedPins(pinned) {
    return pinned instanceof Map ? [...pinned] : Object.entries(pinned || {});
  }

  function baselineKey({topology,world,pinned}) {
    const services=topology.services.map(({id,size,footprint:area,group,width,height}) =>
      [id,size,area,group,width,height]).sort((a,b) => a[0].localeCompare(b[0]));
    const edges=topology.edges.map(({id,from,to,type,endpoint,weight}) =>
      [id,from,to,type,endpoint,weight]).sort((a,b) => a[0].localeCompare(b[0]));
    const extent=world?.extent;
    const pins=normalizedPins(pinned || world?.pinned).map(([id,value]) => [
      id,Array.isArray(value)?value:[value.x,value.y],
    ]).sort((a,b) => a[0].localeCompare(b[0]));
    const constraints=[world?.seed,world?.version,world?.constraintsRevision,
      extent?[extent.minX,extent.maxX,extent.minY,extent.maxY]:null,
      (world?.exploredChunks || []).map((chunk) => Array.isArray(chunk)?chunk.join(","):String(chunk)).sort(),pins];
    return JSON.stringify([topology.version,services,edges,constraints]);
  }

  function measure(input) {
    const {topology,layout,world,previous} = input;
    const buildings=layout.buildings;
    const byId=new Map(buildings.map((item) => [item.id,item]));
    const descriptors=new Map(topology.edges.map((item) => [item.id,item]));
    const services=new Map(topology.services.map((item) => [item.id,item]));
    const polygons=buildings.map(silhouette);
    const natural=typeof AdaptiveEngine!=="undefined" ? AdaptiveEngine.obstacles?.(world)??[] : [];
    const obstructions=[...buildings.map((item,i)=>[item.id,polygons[i]]),
      ...natural.map((item)=>[item.id,item.silhouette])];
    const bounds=buildings.map(footprint);
    const labels=buildings.map(rectangle);
    const routes=layout.routes.filter((route) => route.points?.length>=2).map((route) => {
      const visual=route.visualPoints || route.points.map(project);
      const length=sum(route.points.slice(1).map((point,i) => manhattan(point,route.points[i])));
      return {...route,visual,segments:segmentList(visual),length};
    });
    const counts={occ:0,cross:0,overlap:0,crowd:0,detour:0,space:0};
    const defects=[];
    const issue=(kind,data) => {counts[kind]++;defects.push({kind,...data})};
    for (const route of routes) {
      for (const [id,polygon] of obstructions) {
        if (id===route.from || id===route.to) continue;
        const intervals=route.segments.map((seg) => clip(seg,polygon)).filter(Boolean);
        for (const span of mergeIntervals(intervals,1)) {
          if (span[1]-span[0]>=4) issue("occ",{route:route.id,building:id,span});
        }
      }
      if (Number.isFinite(route.shortestLength) && route.length>route.shortestLength*1.35+3+epsilon) {
        issue("detour",{route:route.id,length:route.length,shortest:route.shortestLength});
      }
    }
    for (const [i,a] of routes.entries()) for (let j=i+1;j<routes.length;j++) routeDefects(a,routes[j],issue);
    for (const [i,a] of buildings.entries()) for (let j=i+1;j<buildings.length;j++) {
      const b=buildings[j];
      const close=siteGap(bounds[i],bounds[j])<minimumGap;
      if (close || labels[i] && labels[j] && intersects(labels[i],labels[j])) {
        issue("crowd",{buildings:[a.id,b.id]});
      }
    }
    const distant=new Set();
    for (const {from,to} of topology.edges) {
      const a=byId.get(from), b=byId.get(to), group=services.get(from)?.group;
      if (!a || !b || !group || group!==services.get(to)?.group) continue;
      const pair=[from,to].sort();
      const id=pair.join("/");
      if (distant.has(id)) continue;
      distant.add(id);
      const span=Math.hypot(a.x-b.x,a.y-b.y);
      if (span>16+(a.size+b.size)/2) issue("space",{buildings:pair,span});
    }
    const q=sum(Object.entries(counts).map(([kind,count]) => weights[kind]*count));
    const length=sum(routes.map((route) => route.length));
    const weightedLength=sum(routes.map((route) => route.length*(descriptors.get(route.id)?.weight ?? 1)));
    const capacity=layout.buildableTiles ?? world?.buildableTiles ?? 0;
    const occupied=sum(buildings.map((building) => {
      const [width,height]=dimensions(building);
      return width*height;
    }));
    const density=capacity>0?occupied/capacity:0;
    const availableParcels=layout.availableParcels ?? null;
    const oldLayout=previous?.layout || previous || layout.previous;
    const oldBuildings=new Map((oldLayout?.buildings || []).map((item) => [item.id,item]));
    const displacements=buildings.map((building) => {
      const prior=oldBuildings.get(building.id);
      return prior ? Math.hypot(building.x-prior.x,building.y-prior.y) : 0;
    }).filter((value) => value>epsilon);
    const moved=displacements.length, maxMovement=Math.max(0,...displacements), meanMovement=mean(displacements);
    const groups=new Map();
    for (const building of buildings) {
      const group=services.get(building.id)?.group ?? "city";
      if (!groups.has(group)) groups.set(group,[]);
      groups.get(group).push(building);
    }
    const compact=mean([...groups.values()].map((members) => {
      const cx=mean(members.map(({x}) => x)), cy=mean(members.map(({y}) => y));
      return mean(members.map(({x,y}) => Math.hypot(x-cx,y-cy)));
    }));
    const area=bounds.length ? (
      (Math.max(...bounds.map((rect) => rect[2]))-Math.min(...bounds.map((rect) => rect[0]))) *
      (Math.max(...bounds.map((rect) => rect[3]))-Math.min(...bounds.map((rect) => rect[1])))
    ) : 0;
    const totalWeight=sum(routes.map((route) => descriptors.get(route.id)?.weight ?? 1));
    const explored=layout.exploredArea ?? world?.exploredArea ?? 0;
    const oldExplored=oldLayout?.exploredArea ?? previous?.world?.exploredArea ?? explored;
    const parcels=typeof availableParcels==="number" ? availableParcels
      : Object.values(availableParcels || {}).reduce((total,amount) => total+(typeof amount==="number"?amount:0),0);
    const costs={
      links: weightedLength/Math.max(1,totalWeight*8),
      compact: compact/8+Math.sqrt(area/Math.max(1,buildings.length))/18,
      density: (capacity>0 ? .4*Math.abs(density-targetDensity)/targetDensity : 0)
        + .6*localDensity(bounds,input)+counts.crowd/Math.max(1,buildings.length),
      visual: q/Math.max(1,routes.length),
      movement: sum(displacements)/Math.max(1,oldBuildings.size*8),
      growth: Math.max(0,explored-oldExplored)/Math.max(1,oldExplored)
        +(availableParcels===null?0:Math.max(0,(2-parcels)/2)),
    };
    const objective=sum(Object.entries(costs).map(([kind,cost]) => objectiveWeights[kind]*cost));
    return {q,counts,defects,objective,costs,length,weightedLength,density,availableParcels,
      moved,maxMovement,meanMovement,buildableTiles:capacity,occupied,baselineKey:baselineKey(input)};
  }

  function validPoint(point) {
    return Array.isArray(point) && point.length===2 && point.every(Number.isFinite);
  }

  function indexed(list,kind,errors) {
    const map=new Map();
    for (const entry of list) {
      if (!entry?.id || map.has(entry.id)) errors.push({kind:"duplicate",item:kind,id:entry?.id});
      else map.set(entry.id,entry);
    }
    return map;
  }

  function idsMatch(expected,actual,kind,errors) {
    for (const id of expected.keys()) if (!actual.has(id)) errors.push({kind:"missing",item:kind,id});
    for (const id of actual.keys()) if (!expected.has(id)) errors.push({kind:"unexpected",item:kind,id});
  }

  function gridSegment(a,b) {
    const [x,y]=a, [u,v]=b;
    const dx=u-x, dy=v-y;
    if (Math.abs(dx)>epsilon && Math.abs(dy)>epsilon) return null;
    const length=Math.abs(dx)+Math.abs(dy);
    const count=Math.max(1,length);
    return Array.from({length:count+1},(_,i) => [x+dx*i/count,y+dy*i/count]);
  }

  function within(point,extent) {
    return !extent || point[0]>=extent.minX && point[0]<=extent.maxX
      && point[1]>=extent.minY && point[1]<=extent.maxY;
  }

  function exploredTile(point,world,chunks) {
    if (!within(point,world?.extent)) return false;
    if (!chunks) return true;
    const [x,y]=point.map((value) => Math.floor(value/world.chunkSize));
    return chunks.has(x+","+y);
  }

  function exploredChunks(world) {
    return world?.chunkSize && world.exploredChunks
      ? new Set(world.exploredChunks.map((chunk) => chunk.join(","))) : null;
  }

  function nearPort(building,port) {
    const [x,y]=port;
    const [left,top,right,bottom]=footprint(building);
    const insideFootprint=inside(port,[left,top,right,bottom]);
    if (insideFootprint) return false;
    const dx=Math.max(left-x,x-right,0),dy=Math.max(top-y,y-bottom,0);
    return !(dx>epsilon && dy>epsilon) && dx+dy<=1.5+epsilon;
  }

  function portOf(building,edge,role) {
    const ports=building.ports;
    const matching=ports?.[edge] ?? (Array.isArray(ports) ? ports.find((port) => port.edgeId===edge || port.id===edge) : null);
    const port=matching?.[role] ?? matching?.point ?? matching;
    if (validPoint(port)) return port;
    return port && Number.isFinite(port.x) && Number.isFinite(port.y) ? [port.x,port.y] : null;
  }

  function validate(input) {
    const {topology,layout,world,pinned} = input;
    const errors=[];
    const buildings=indexed(layout.buildings,"building",errors);
    const routes=indexed(layout.routes,"route",errors);
    const services=indexed(topology.services,"service",errors);
    const endpoints=indexed(topology.edges,"edge",errors);
    idsMatch(services,buildings,"building",errors);
    idsMatch(endpoints,routes,"route",errors);
    const getTile=tileOf(input);
    const supportsFootprint=input.footprint ?? (typeof AdaptiveEngine!=="undefined" && AdaptiveEngine.footprint
      ? (x,y,size)=>AdaptiveEngine.footprint(world,x,y,size) : null);
    const chunks=exploredChunks(world);
    const rects=new Map();
    for (const building of buildings.values()) {
      const [w,h]=dimensions(building);
      const original=services.get(building.id);
      if (!Number.isInteger(building.x) || !Number.isInteger(building.y) || !Number.isInteger(w) || !Number.isInteger(h)
          || w<1 || h<1 || original && dimensions(original).some((value,i) => value!==[w,h][i])) {
        errors.push({kind:"footprint",id:building.id});
        continue;
      }
      const rect=footprint(building);
      for (const [id,other] of rects) if (intersects(rect,other)) errors.push({kind:"collision",buildings:[id,building.id]});
      rects.set(building.id,rect);
      let blocked=supportsFootprint ? !supportsFootprint(building.x,building.y,[w,h]) : false;
      for (let x=Math.floor(rect[0]+.5);x<=Math.ceil(rect[2]-.5);x++) for (let y=Math.floor(rect[1]+.5);y<=Math.ceil(rect[3]-.5);y++) {
        const tile=getTile?.(x,y);
        if (!exploredTile([x,y],world,chunks) || tile && (!tile.buildable || tile.obstacle || tile.reserved)) blocked=true;
      }
      if (blocked) errors.push({kind:"blocked-footprint",id:building.id});
    }
    const pins=new Map(normalizedPins(pinned || world?.pinned));
    if (services.has("hermes") && !pins.has("hermes")) pins.set("hermes",world?.center ?? [0,0]);
    for (const [id,value] of pins) {
      const building=buildings.get(id);
      const [x,y]=Array.isArray(value)?value:[value.x,value.y];
      if (!building || building.x!==x || building.y!==y) errors.push({kind:"pin",id});
    }
    for (const route of routes.values()) {
      const edge=endpoints.get(route.id);
      if (!edge || edge.from!==route.from || edge.to!==route.to || edge.type!==route.type
          || route.endpoint!=null && route.endpoint!==edge.endpoint) {
        errors.push({kind:"direction",id:route.id});
        continue;
      }
      const points=route.points;
      if (!Array.isArray(points) || points.length<2 || !points.every((point) => validPoint(point) && point.every(Number.isInteger))
          || route.visualPoints && (route.visualPoints.length<2 || !route.visualPoints.every(validPoint))) {
        errors.push({kind:"path",id:route.id});
        continue;
      }
      const from=buildings.get(route.from),to=buildings.get(route.to);
      if (!from || !to || !rects.has(from.id) || !rects.has(to.id)) continue;
      const start=route.sourcePort ?? route.fromPort ?? portOf(from,route.id,"from");
      const end=route.targetPort ?? route.toPort ?? portOf(to,route.id,"to");
      const listed = (building,point) => !Array.isArray(building.ports) || !building.ports.every(validPoint)
        || building.ports.some((port) => squared(port,point)<=epsilon);
      if (!nearPort(from,points[0]) || !nearPort(to,points.at(-1))
          || !listed(from,points[0]) || !listed(to,points.at(-1))
          || start && (!validPoint(start) || squared(start,points[0])>epsilon)
          || end && (!validPoint(end) || squared(end,points.at(-1))>epsilon)) {
        errors.push({kind:"ports",id:route.id});
      }
      let blocked=false;
      for (let i=1;i<points.length;i++) {
        const passage=gridSegment(points[i-1],points[i]);
        if (!passage) {blocked=true;continue}
        for (const point of passage) {
          const tile=getTile?.(...point);
          if (!exploredTile(point,world,chunks) || tile && (!tile.walkable || tile.obstacle)
              || [...rects.values()].some((rect) => inside(point,rect))) blocked=true;
        }
      }
      if (blocked) errors.push({kind:"blocked-path",id:route.id});
    }
    return {valid:errors.length===0,errors};
  }

  function disorder(current,baseline=null,threshold=5) {
    if (!Number.isFinite(threshold) || threshold<0) throw new RangeError("Invalid INFERNUM disorder threshold");
    const q=typeof current==="number"?current:current.q;
    if (!Number.isFinite(q) || q<0) throw new RangeError("Invalid INFERNUM defect score");
    if (q===0) return {d:0,proven:true,shouldOffer:false,qBest:0};
    const best=typeof baseline==="number"?baseline:baseline?.q;
    const match=typeof current==="number" || !current.baselineKey || current.baselineKey===baseline?.baselineKey;
    if (!Number.isFinite(best) || best<0 || !match) return {d:null,proven:false,shouldOffer:false,qBest:null};
    const qBest=Math.min(q,best);
    const d=q-qBest;
    return {d,proven:qBest===0 || qBest===best && baseline?.proven===true,shouldOffer:d>threshold,qBest};
  }

  return Object.freeze({measure,validate,disorder,baselineKey,project,weights,objectiveWeights,targetDensity});
})();
