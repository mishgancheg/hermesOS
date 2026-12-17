"use strict";

// Terrain and collision use the same continuous field in world coordinates.
function createDistrictTerrain({seed, sector, limits, assets, iso, targets}) {
  const identity = typeof sector === "string" ? sector : sector?.id ?? "";
  let salt = seed >>> 0;
  for (const letter of identity) salt = Math.imul(salt ^ letter.codePointAt(0), 0x01000193);
  salt=Math.imul(salt ^ salt >>> 16,0x7feb352d);
  salt=Math.imul(salt ^ salt >>> 15,0x846ca68b);
  salt^=salt >>> 16;
  const {left, top, width, height} = limits;
  const project = iso([0, 0]);
  const [a, b] = iso([1, 0]).map((value, i) => value - project[i]);
  const [c, d] = iso([0, 1]).map((value, i) => value - project[i]);
  const det = a*d-b*c;
  const origin = targets[0]?.target ?? [0, 0];
  const sites = targets.map(({target: [u, v], size}) => [u, v, size / 2 + 1.45]);
  const paths = targets.slice(1).flatMap(({target: [u, v]}, index) => {
    const [ou, ov] = origin;
    const corner = index % 2 ? [u, ov] : [ou, v];
    return [segment(origin, corner), segment(corner, [u, v])];
  }).filter((item) => item.length > .1);

  function hash(x, y, stream = 0) {
    let word = Math.imul(x + 8192, 0x68e31da4) ^ Math.imul(y + 4096, 0x1b56c4e9);
    word ^= Math.imul(stream + 947, 0x165667b1) ^ salt;
    word = Math.imul(word ^ word >>> 15, 0x85ebca6b);
    return ((word ^ word >>> 13) >>> 0) / 4294967296;
  }

  function noise(x, y, lattice, stream) {
    const p = x/lattice, q = y/lattice;
    const i = Math.floor(p), j = Math.floor(q);
    const u = p-i, v = q-j;
    const px = u*u*(3-2*u), py = v*v*(3-2*v);
    const upper = hash(i,j,stream)*(1-px)+hash(i+1,j,stream)*px;
    const lower = hash(i,j+1,stream)*(1-px)+hash(i+1,j+1,stream)*px;
    return upper*(1-py)+lower*py;
  }

  function segment([u, v], [endU, endV]) {
    const horizontal = v === endV;
    const from = Math.min(horizontal ? u : v, horizontal ? endU : endV);
    const to = Math.max(horizontal ? u : v, horizontal ? endU : endV);
    return {horizontal, at:horizontal ? v : u, from, to, length:to-from};
  }

  function clearance(u, v) {
    let site = Infinity;
    for (const [su, sv, reserve] of sites) {
      site = Math.min(site,Math.max(Math.abs(su-u),Math.abs(sv-v))-reserve);
    }
    return site;
  }

  function road(u, v) {
    let distance = Infinity, route = null;
    for (const path of paths) {
      const along = path.horizontal ? u : v;
      const off = path.horizontal ? v : u;
      const dx = Math.max(0, path.from-along, along-path.to);
      const dy = Math.abs(off-path.at);
      const value = Math.max(dx,dy);
      if (value < distance) {distance=value;route=path}
    }
    return {distance,route};
  }

  function tile(x, y) {
    const dx = x-project[0], dy = y-project[1];
    return [(d*dx-c*dy)/det, (a*dy-b*dx)/det];
  }

  const halfWidth = width*.442, halfHeight = height*.39;
  const centerX = left+width*(.49+(hash(0,0,3)-.5)*.045);
  const centerY = top+height*(.48+(hash(0,0,4)-.5)*.065);
  const tilt = (hash(0,0,5)-.5)*.32;
  const fold = .64+hash(0,0,6)*.55;
  const angle = hash(0,0,7)*Math.PI*2;
  const phase = hash(0,0,8)*Math.PI*2;
  const theta = Math.atan2(Math.sin(angle)*.68,Math.cos(angle));
  const sine = Math.sin(theta), cosine = Math.cos(theta);
  const branchSide = hash(0,0,9)<.5 ? -1 : 1;
  const waterWidth = 12+hash(0,0,10)*13;
  const riverOffset = Math.hypot(halfWidth*sine,halfHeight*cosine)*(.13+hash(0,0,11)*.28);
  const shelfCenter = (hash(0,0,12)-.5)*halfWidth;
  const sampleStep=18, laneStep=9;
  const reach=Math.ceil(Math.hypot(width,height)/sampleStep);
  const lanes=Math.ceil(Math.max(halfWidth,halfHeight)/laneStep);
  const flow=routeChannel();

  function preferred(along) {
    const rise=Math.sin(along/103+phase)*(34+26*fold)+Math.sin(along/41+phase*.47)*10;
    return riverOffset+rise;
  }

  // Select a continuous channel near the meander forecast. Avoid protected
  // building sites before rendering the banks, instead of cutting holes in lava.
  function routeChannel() {
    let scores = Array(2*lanes+1).fill(0);
    const parents=[];
    for(let i=-reach;i<=reach;i++) {
      const along=i*sampleStep;
      const target=preferred(along);
      const next=new Array(scores.length);
      const originLane=new Int16Array(scores.length);
      for(let lane=0;lane<scores.length;lane++) {
        const across=(lane-lanes)*laneStep;
        const x=centerX+along*cosine-across*sine;
        const y=centerY+along*sine+across*cosine;
        let occupied=false;
        for(const offset of [-waterWidth*1.25,0,waterWidth*1.25]) {
          if(clearance(...tile(x-offset*sine,y+offset*cosine))<.32) occupied=true;
        }
        let best=Infinity, from=lane;
        for(let prior=Math.max(0,lane-3);prior<=Math.min(scores.length-1,lane+3);prior++) {
          const change=(lane-prior)**2*1.35;
          if(scores[prior]+change<best) {best=scores[prior]+change;from=prior}
        }
        next[lane]=best+(occupied?1350:0)+((across-target)/27)**2;
        originLane[lane]=from;
      }
      parents.push(originLane);
      scores=next;
    }
    let current=scores.indexOf(Math.min(...scores));
    const course=new Float32Array(parents.length);
    for(let i=parents.length-1;i>=0;i--) {
      course[i]=(current-lanes)*laneStep;
      current=parents[i][current];
    }
    return course.map((entry,i) => (entry*2+(course[i-1]??entry)+(course[i+1]??entry))/4);
  }

  function channel(x, y) {
    const dx=x-centerX, dy=y-centerY;
    const along=dx*cosine+dy*sine, across=dy*cosine-dx*sine;
    const step=along/sampleStep+reach;
    const frame=Math.floor(step), transition=step-frame;
    const course=flow[frame]*(1-transition)+flow[frame+1]*transition;
    const delta=across-course;
    let widthHere=waterWidth*(.72+noise(x,y,125,93)*.78);
    let dist=Math.abs(delta);
    const branchProgress=Math.max(0,along-shelfCenter);
    const tributary=branchSide*branchProgress*.37+Math.sin(branchProgress/32)*6;
    const arm=Math.abs(delta-tributary);
    if (branchProgress>0 && arm<dist) {
      widthHere*=.34+Math.min(.4,branchProgress/390);
      dist=arm;
    }
    return dist-widthHere;
  }

  function solid(x, y) {
    const dx=(x-centerX+(y-centerY)*tilt)/halfWidth;
    const dy=(y-centerY)/halfHeight;
    const direction=Math.atan2(dy,dx);
    const scallop=Math.sin(direction*4+phase)*.07+Math.sin(direction*7-phase*.7)*.043;
    const profile=Math.hypot(dx,dy)-scallop-.96;
    return profile+(noise(x,y,104,75)-.5)*.28+(noise(x,y,27,76)-.5)*.064;
  }

  function state(x, y, u, v) {
    const zone=clearance(u,v);
    const path=road(u,v);
    const edge=solid(x,y);
    const river=channel(x,y);
    const lava=river<0 && zone>0;
    const bridge=lava && path.distance<.79;
    const ground=edge<.055 || zone<.5 || path.distance<1.38;
    return {zone,path,edge,river,lava,bridge,ground};
  }

  function walkable([u,v]) {
    const [x,y] = iso([u,v]);
    if (x<left+20 || x>left+width-20 || y<top+16 || y>top+height-16) return false;
    const {edge,ground,zone,path,lava,bridge} = state(x,y,u,v);
    return ground && (!lava || bridge) && (edge<-.043 || zone<.15 || path.distance<1.18);
  }

  const image = document.createElement("canvas");
  image.width = Math.round(width*.58);
  image.height = Math.round(height*.58);
  const ctx=image.getContext("2d");
  const pixels=ctx.createImageData(image.width,image.height);
  const texture=rockSample();
  const strata=[[-25,-9,-5],[-6,-2,0],[4,2,4],[12,7,9]];

  function rockSample() {
    if (!assets.terrain) return null;
    const source=assets.terrain;
    const canvas=document.createElement("canvas");
    canvas.width=192;canvas.height=132;
    const sampler=canvas.getContext("2d");
    sampler.drawImage(source,source.width*.35,source.height*.35,source.width*.24,source.height*.20,0,0,192,132);
    return sampler.getImageData(0,0,192,132).data;
  }

  function mineral(ix,iy,x,y) {
    if (!texture) return (hash(ix,iy,61)-.5)*22;
    const warp = Math.floor(noise(x,y,90,66)*82);
    const tx=(ix+warp)%192,ty=(iy+warp)%132;
    const index=(ty*192+tx)*4;
    return texture[index]*.48+texture[index+1]*.27+texture[index+2]*.25-44;
  }

  function ash(ix,iy,x,y,u,v,feature) {
    const grit=mineral(ix,iy,x,y);
    const strataNoise=noise(x,y,57,51);
    const warp=noise(x,y,103,53);
    const patch=noise(x,y,23,55);
    const terraces=(Math.floor((strataNoise*2.7+warp*2)*4)%4);
    const seam=(Math.sin(x*.076+warp*15)+Math.sin(y*.089+warp*19))>1.91 ? -17 : 0;
    const fine=(hash(ix,iy,65)-.5)*12;
    const roadMix=Math.max(0,1-feature.path.distance/.91)*(feature.zone>-.6?.75:.36);
    const bank=Math.min(1,Math.max(0,(17-feature.river)/17));
    const cliff=feature.edge>-.15 && feature.zone>1 && feature.path.distance>1.15;
    const edgeDark=cliff ? -16 + strata[terraces][0] : 0;
    const rockLedge=cliff && Math.cos(y*.14+strataNoise*7)>.72 ? 16 : 0;
    const layer=patch*10+warp*14+grit*.84+fine+seam+edgeDark+rockLedge;
    return [
      37+layer+17*roadMix+bank*15,
      29+layer*.88+11*roadMix-bank*5,
      32+layer*.86+8*roadMix-bank*6,
    ];
  }

  function color(ix,iy,x,y,u,v,feature) {
    const {ground,lava,bridge,edge,zone,river,path}=feature;
    if (bridge) {
      const along=path.route.horizontal?u:v;
      const across=path.route.horizontal?v:u;
      const rib=Math.floor(along*9)%3===0;
      const rail=Math.abs(across-path.route.at)>.58;
      const weather=hash(ix,iy,2)*15+noise(x,y,27,2)*9;
      return rail ? [116+weather,81+weather,58+weather]
        : rib ? [47+weather,34+weather,30+weather] : [83+weather,60+weather,45+weather];
    }
    if (lava && (ground || edge<.105)) {
      const ridge=noise(x,y,45,87);
      const streak=Math.sin(x*.06+y*.09+ridge*17);
      const heat = Math.min(1,-river/15);
      const flare=Math.max(0,streak*.43+noise(x,y,9,89)*.85+heat*.32-.31);
      const crust=noise(x,y,8,90)>.61 && Math.sin(x*.16+y*.08+ridge*22)>.46 ? 21 : 0;
      return [Math.min(251,77+flare*147-crust),9+flare*66,14+flare*20];
    }
    if (!ground && edge>.125) return [8,6,9];
    const raw=ash(ix,iy,x,y,u,v,feature);
    const falloff=zone<.5||path.distance<1.15 ? 1 : Math.max(0,Math.min(1,(.13-edge)*5.5));
    return raw.map((entry,i) => [8,6,9][i]*(1-falloff)+entry*falloff);
  }

  for (let iy=0;iy<image.height;iy++) {
    const y=top+iy*height/image.height;
    for(let ix=0;ix<image.width;ix++) {
      const x=left+ix*width/image.width;
      const [u,v]=tile(x,y);
      const rgb=color(ix,iy,x,y,u,v,state(x,y,u,v));
      const index=(iy*image.width+ix)*4;
      pixels.data[index]=rgb[0];
      pixels.data[index+1]=rgb[1];
      pixels.data[index+2]=rgb[2];
      pixels.data[index+3]=255;
    }
  }
  ctx.putImageData(pixels,0,0);

  // Rocks and skeletal scrub are distributed by rejection with a minimum separation.
  const props=[];
  for (let i=0;i<250 && props.length<44;i++) {
    const x=left+width*(.07+hash(i,29,79)*.86);
    const y=top+height*(.06+hash(i,30,79)*.84);
    const [u,v]=tile(x,y);
    const terrain=state(x,y,u,v);
    if (terrain.lava || terrain.zone<2.1 || terrain.path.distance<1.8
        || terrain.edge<-.33 || terrain.edge>.042 || props.some(([px,py]) => Math.hypot(x-px,y-py)<27)) continue;
    props.push([x,y]);
    const px=Math.round((x-left)*image.width/width);
    const py=Math.round((y-top)*image.height/height);
    if (i%4===0) drawScrub(px,py,i);
    else drawRock(px,py,i);
  }

  function polygon(vertices,fill) {
    ctx.beginPath();
    ctx.moveTo(...vertices[0]);
    for(const point of vertices.slice(1)) ctx.lineTo(...point);
    ctx.closePath();
    ctx.fillStyle=fill;
    ctx.fill();
  }

  function drawRock(x,y,index) {
    const span=5+Math.round(hash(index,3,102)*15);
    const h=3+Math.round(hash(index,8,103)*11);
    polygon([[x-span,y],[x-span/2,y-h+3],[x+2,y-h],[x+span,y-3],[x+3,y+4]],"#242029");
    polygon([[x-span,y],[x-span/2,y-h+3],[x+2,y-h],[x-3,y-3],[x+3,y+4]],"#554349");
    polygon([[x-span/2,y-h+3],[x+2,y-h],[x+span,y-3],[x+3,y-1]],"#655159");
    for(let i=0;i<span*3;i++) {
      const px=x-Math.floor(span/2)+Math.round(hash(i,index,120)*span);
      const py=y-h+Math.round(hash(i,index,121)*h*.8);
      ctx.fillStyle=i%3===0?"#786063":"#3f333b";
      ctx.fillRect(px,py,1,1);
    }
  }

  function drawScrub(x,y,index) {
    const reach=7+Math.round(hash(index,8,102)*10);
    const frame=[[x-5,y+1],[x+4,y-2],[x+2,y-9],[x+4,y-reach],[x+1,y-14],[x-1,y-7]];
    polygon(frame,"#3d292b");
    polygon([[x+2,y-8],[x-6,y-12],[x-10,y-19],[x-5,y-14],[x+3,y-10]],"#533638");
    polygon([[x+1,y-7],[x+6,y-10],[x+10,y-15],[x+7,y-9],[x+3,y-6]],"#6c4943");
    ctx.fillStyle="#8d6150";
    ctx.fillRect(x+3,y-8,1,5);
  }

  return {image,walkable};
}
