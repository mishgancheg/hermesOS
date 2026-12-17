(() => {
  "use strict";

  const preferences={
    mapArt:"renewed",detail:"standard",glow:true,decorParticles:true,animations:true,fps:30,
    uiScale:100,labels:"contextual",panSpeed:1,zoomSensitivity:1,smoothing:true,
    wires:"all",wireWidth:1,flowParticles:true,pulseIntensity:.85,endpointLabels:true,
  };
  const enums={
    mapArt:["classic","renewed"],detail:["low","standard","high"],fps:[30,60],
    labels:["all","contextual","minimal"],wires:["all","related","hidden"],
  };
  const ranges={uiScale:[75,150],panSpeed:[.5,2],zoomSensitivity:[.5,2],wireWidth:[.65,2.4],pulseIntensity:[.2,1]};

  function validate(key,value) {
    if (enums[key]) return enums[key].includes(value) ? value : preferences[key];
    if (ranges[key]) {
      const [min,max]=ranges[key];
      return typeof value==="number" && Number.isFinite(value) ? Math.min(max,Math.max(min,value)) : preferences[key];
    }
    return typeof preferences[key]==="boolean" && typeof value==="boolean" ? value : preferences[key];
  }

  class P3Preferences {
    constructor(storage=adaptiveLayouts("p3:preferences")) {
      this.storage=storage;
      this.state={...preferences};
    }
    async read() {
      try {
        const saved=JSON.parse(await this.storage.read());
        if (saved?.version!==1) return this.state;
        this.state=Object.fromEntries(Object.keys(preferences).map(key=>[key,validate(key,saved.values?.[key])]));
      } catch { /* Invalid data falls back to defaults. */ }
      return this.state;
    }
    set(key,value) {
      if (!Object.hasOwn(preferences,key)) return this.state;
      this.state={...this.state,[key]:validate(key,value)};
      this.storage.save(JSON.stringify({version:1,values:this.state}));
      return this.state;
    }
  }
  globalThis.P3Preferences=P3Preferences;
})();
