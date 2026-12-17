"use strict";

const TerrainGeography = (() => {
  const VERSION = 1;
  const SECTOR_ANGLE = 2*Math.PI/3;
  const TURN = 2*Math.PI;
  const ROTATION = -Math.PI/12;
  const BIOMES = ["steppe","forest","mountain"];
  const AXES = [[1,0],[0,1],[-1,0],[0,-1]];
  const clamp = (value, low=0, high=1) => Math.min(high,Math.max(low,value));
  const mix = (from,to,amount) => from+(to-from)*amount;

  function smooth(from,to,value) {
    const t=clamp((value-from)/(to-from));
    return t*t*(3-2*t);
  }

  function hash(seed,x,y,stream=0) {
    let word=Math.imul(x+18313,0x68e31da4)^Math.imul(y+71239,0x1b56c4e9)^Math.imul(seed+379*stream,0x2c1b3c6d);
    word=Math.imul(word^word>>>15,0x85ebca6b);
    return ((word^word>>>13)>>>0)/4294967296;
  }

  function noise(seed,x,y,scale,stream) {
    const ax=x/scale,ay=y/scale;
    const i=Math.floor(ax),j=Math.floor(ay),u=smooth(0,1,ax-i),v=smooth(0,1,ay-j);
    return mix(mix(hash(seed,i,j,stream),hash(seed,i+1,j,stream),u),
      mix(hash(seed,i,j+1,stream),hash(seed,i+1,j+1,stream),u),v);
  }

  function fbm(seed,x,y,scale,stream) {
    return .57*noise(seed,x,y,scale,stream)+.27*noise(seed,x,y,scale/2,stream+1)+.16*noise(seed,x,y,scale/4,stream+2);
  }

  function wrap(angle) {return ((angle%TURN)+TURN)%TURN}

  function biomeWeights(world,x,y) {
    const radius=Math.hypot(x,y),seed=world.seed;
    const amplitude=(world.config?.warp ?? 5)*(1-Math.exp(-radius/13));
    const tx=x+amplitude*(2*noise(seed,x,y,29,101)-1);
    const ty=y+amplitude*(2*noise(seed,x,y,31,104)-1);
    const angle=Math.atan2(ty,tx),length=Math.hypot(tx,ty);
    const rotation=world.config?.rotation ?? ROTATION,blend=world.config?.blendWidth ?? 5.5;
    const raw=BIOMES.map((_,i)=>{
      const direction=rotation+(i+.5)*SECTOR_ANGLE;
      const difference=Math.abs(wrap(angle-direction+Math.PI)-Math.PI);
      return smooth(-blend,blend,length*Math.sin(SECTOR_ANGLE/2-difference));
    });
    const sum=raw.reduce((total,weight)=>total+weight,0);
    return {steppe:raw[0]/sum,forest:raw[1]/sum,mountain:raw[2]/sum};
  }

  function originHeight(world,x,y,weights=biomeWeights(world,x,y)) {
    const seed=world.seed;
    const basin=fbm(seed,x,y,35,3);
    const fine=fbm(seed,x,y,7,9);
    const steppe=11+12*basin+2.7*fine;
    const forest=19+31*fbm(seed,x,y,26,17)+4.8*fine;
    const flex=(noise(seed,x,y,31,47)-.5)*12;
    const folds=fbm(seed,x+y*.45+flex,y*.77-flex,27,51);
    const ridge=(1-Math.abs(2*folds-1))**2.5;
    const gorge=(1-Math.abs(2*noise(seed,x*.75-y*.58,y*.72,19,57)-1))**6;
    const uplift=28+123*ridge*fbm(seed,x,y,46,61)+21*noise(seed,x,y,12,65)-32*gorge;
    const mountain=clamp(uplift,16,154);
    return steppe*weights.steppe+forest*weights.forest+mountain*weights.mountain;
  }

  function protectedDistance(world,x,y) {
    if (!world.cityAnchor) return Infinity;
    const [cx,cy]=world.cityAnchor;
    return Math.hypot(x-cx,y-cy);
  }

  function height(world,x,y,weights=biomeWeights(world,x,y)) {
    const original=originHeight(world,x,y,weights);
    const distance=protectedDistance(world,x,y);
    const radius=world.protectedRadius;
    if (!(distance<radius*1.22)) return original;
    const seed=world.seed;
    const scallop=.90+.18*noise(seed,x,y,13,81);
    const shaping=1-smooth(radius*.66,radius*1.23,distance/scallop);
    const [cx,cy]=world.cityAnchor;
    const soft=world.cityHeight+(fbm(seed,x,y,21,89)-.5)*3+(x-cx)*.021+(y-cy)*.032;
    return mix(original,soft,shaping);
  }

  function slope(world,x,y,at=height(world,x,y)) {
    return Math.max(...AXES.map(([dx,dy])=>Math.abs(height(world,x+dx,y+dy)-at)));
  }

  function cityReserve(world,footprints,requiredArea) {
    const [cx,cy]=world.cityAnchor,radius=world.protectedRadius;
    const seen=new Set(),allowed=new Set(),connected=[[cx,cy]];
    const key=(x,y)=>`${x},${y}`;
    for (let y=cy-radius;y<=cy+radius;y++) for (let x=cx-radius;x<=cx+radius;x++) {
      const radiusAt=protectedDistance(world,x,y);
      if (radiusAt<radius-1&&biomeWeights(world,x,y).steppe>=.79&&slope(world,x,y)<=3.4) allowed.add(key(x,y));
    }
    if (!allowed.has(key(cx,cy))) return {eligibleArea:0,requiredArea,footprints:{},exitCount:0};
    seen.add(key(cx,cy));
    for (const [x,y] of connected) for (const [dx,dy] of AXES) {
      const ref=key(x+dx,y+dy);
      if (allowed.has(ref)&&!seen.has(ref)) {
        seen.add(ref);connected.push([x+dx,y+dy]);
      }
    }
    const counts={};
    for (const [w,h] of footprints) {
      const halfX=Math.floor(w/2),halfY=Math.floor(h/2);
      let total=0;
      for (let y=cy-radius+halfY;y<cy+radius;y+=h+1) for (let x=cx-radius+halfX;x<cx+radius;x+=w+1) {
        let valid=true;
        for (let dy=-halfY;dy<=halfY&&valid;dy++) for (let dx=-halfX;dx<=halfX;dx++) {
          if (!seen.has(key(x+dx,y+dy))) {valid=false;break}
        }
        if (valid) total++;
      }
      counts[`${w}x${h}`]=total;
    }
    const exitCount=AXES.filter(([dx,dy])=>Array.from({length:radius-1},(_,i)=>i)
      .every((i)=>seen.has(key(cx+dx*i,cy+dy*i)))).length;
    return {eligibleArea:seen.size,requiredArea,footprints:counts,exitCount};
  }

  function create(seed,options={}) {
    if (!Number.isInteger(seed)||seed<0||seed>4294967295) throw new RangeError("Terrain seed must be an integer from 0 to 4294967295");
    const requiredArea=Math.ceil(((options.occupiedArea??79)+(options.reservedArea??24))/(options.targetDensity??.35));
    const footprints=options.footprints??[[3,3],[5,5]];
    const protectedRadius=Math.max(12,Math.ceil(Math.sqrt(requiredArea/Math.PI))+3);
    const config={rotation:ROTATION,sectorAngle:SECTOR_ANGLE,blendWidth:5.5,warp:5,targetDensity:options.targetDensity??.35};
    const world={seed,version:VERSION,chunkSize:12,worldOrigin:[0,0],protectedRadius,config};
    const start=Math.ceil((protectedRadius+config.blendWidth)/Math.sin(SECTOR_ANGLE/2));
    const angle=config.rotation+SECTOR_ANGLE/2;
    const turn=(hash(seed,0,0,91)-.5)*.11;
    for (let ring=start;ring<=start+14;ring+=2) {
      for (const drift of [0,.08,-.08,.15,-.15]) {
        const heading=angle+turn+drift;
        const x=Math.round(Math.cos(heading)*ring),y=Math.round(Math.sin(heading)*ring);
        const city={...world,cityAnchor:[x,y],cityHeight:clamp(originHeight(world,x,y),14,23)};
        const reserve=cityReserve(city,footprints,requiredArea);
        if (reserve.eligibleArea>=requiredArea&&reserve.exitCount>=3&&Object.values(reserve.footprints).every((count)=>count>=3)) {
          return {...city,reserve};
        }
      }
    }
    throw new Error("No connected steppe city reserve was found");
  }

  return {version:VERSION,biomes:BIOMES,hash,noise,fbm,mix,smooth,clamp,biomeWeights,originHeight,height,slope,protectedDistance,create};
})();
