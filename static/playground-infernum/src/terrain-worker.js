'use strict';

const handleTerrainCity = self.onmessage;

self.onmessage = event => {
  const {action,id,seed,positions} = event.data;
  if (action !== 'terrain.plan' && action !== 'terrain.chunks') {
    handleTerrainCity(event);
    return;
  }
  try {
    const started = performance.now();
    const world = TerrainCity.terrain(seed);
    if (action === 'terrain.plan') {
      const features = TerrainWorld.landmarks(world);
      self.postMessage({id, result:{world,features,planMs:performance.now()-started}});
      return;
    }
    const chunks = positions.map(([cx,cy]) => {
      const chunk = TerrainWorld.chunk(world,cx,cy);
      return {...chunk,decor:TerrainDecor.chunk(world,cx,cy)};
    });
    self.postMessage({id, result:{chunks,chunkMs:(performance.now()-started)/chunks.length}});
  } catch (error) {
    self.postMessage({id,error:error.message});
  }
};
