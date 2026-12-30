const APP_VERSION = new URL(self.location.href).searchParams.get("v") || "694";
const CACHE_NAME = "yapaycin-mac-analiz-v" + APP_VERSION;

const FILES_TO_CACHE = ["./","./index.html","./manifest.json","./prediction-cache.json","./home-coupons.json","./yapaycin_mac_analiz_1024x1024.png","./icon.svg","./icon-192-pal.png","./icon-512-pal.png"];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(FILES_TO_CACHE)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", event => {
  event.waitUntil((async()=>{
    const keys=await caches.keys(),current=await caches.open(CACHE_NAME);
    // Yeni sürüme geçerken büyük veri dosyalarının eski önbelleğini koru.
    for(const key of keys){
      if(key===CACHE_NAME)continue;
      try{
        const old=await caches.open(key);
        for(const path of ["./iddaa.json","./data.json.gz","./data.json","./spor-toto.json","./popular-bets.json","./odds-history.json","./basketball.json","./fixtures.json","./fixtures.json.gz","./history.json","./history.json.gz","./prediction-cache.json","./home-coupons.json"]){
          const request=new Request(new URL(path,self.registration.scope).href);
          if(!await current.match(request)){
            const response=await old.match(request);
            if(response)await current.put(request,response);
          }
        }
      }catch(error){console.warn("Önbellek aktarımı:",error)}
    }
    await Promise.all((await caches.keys()).filter(key=>key!==CACHE_NAME).map(key=>caches.delete(key)));
    await self.clients.claim();
  })());
});
self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  if (event.request.mode === "navigate") {
    // Ana sayfada once agdan guncel surumu al; ag yoksa son onbellegi kullan.
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const response = await fetch(event.request, { cache: "no-store" });
        if (response.ok) {
          await cache.put(event.request, response.clone());
          await cache.put("./", response.clone());
          await cache.put("./index.html", response.clone());
        }
        return response;
      } catch (e) {
        const cached = await cache.match(event.request) || await cache.match("./") || await cache.match("./index.html");
        return cached || Response.error();
      }
    })());
    return;
  }


  if (url.pathname.endsWith("/prediction-cache.json")) {
    event.respondWith((async()=>{
      const cache=await caches.open(CACHE_NAME);
      const baseRequest=new Request(url.origin+url.pathname);
      const cached=await cache.match(baseRequest);
      if(cached){
        // Kurulumda indirilen son hazır tahminleri hemen göster; yenisini arkada al.
        event.waitUntil(fetch(event.request,{cache:"no-store"}).then(async response=>{
          if(response.ok)await cache.put(baseRequest,response.clone());
        }).catch(()=>{}));
        return cached;
      }
      const fresh=await fetch(event.request,{cache:"no-store"});
      if(fresh.ok)await cache.put(baseRequest,fresh.clone());
      return fresh;
    })());
    return;
  }

  if (url.pathname.endsWith("/odds-history.json")) {
    event.respondWith((async()=>{
      const cache=await caches.open(CACHE_NAME);
      const baseRequest=new Request(url.origin+url.pathname);
      try{
        const fresh=await fetch(event.request,{cache:"no-store"});
        if(fresh.ok)await cache.put(baseRequest,fresh.clone());
        return fresh;
      }catch(error){
        return (await cache.match(baseRequest))||Response.error();
      }
    })());
    return;
  }

  if (url.pathname.endsWith("/period-analysis.json")) {
    event.respondWith((async()=>{
      const cache=await caches.open(CACHE_NAME);
      const baseRequest=new Request(url.origin+url.pathname);
      try{
        const fresh=await fetch(event.request,{cache:"no-store"});
        if(fresh.ok)await cache.put(baseRequest,fresh.clone());
        return fresh;
      }catch(error){
        return (await cache.match(baseRequest))||Response.error();
      }
    })());
    return;
  }

  if (url.pathname.endsWith("/spor-toto.json")) {
    event.respondWith(fetch(event.request, { cache: "no-store" }).then(async response => {
      if (response.ok) {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(new Request(url.origin + url.pathname), response.clone());
      }
      return response;
    }).catch(async () => {
      const cache = await caches.open(CACHE_NAME);
      return (await cache.match(new Request(url.origin + url.pathname))) || Response.error();
    }));
    return;
  }

  if (url.pathname.endsWith("/popular-bets.json")) {
    event.respondWith((async()=>{
      const cache=await caches.open(CACHE_NAME);
      const baseRequest=new Request(url.origin+url.pathname);
      try{
        const fresh=await fetch(event.request,{cache:"no-store"});
        if(fresh.ok)await cache.put(baseRequest,fresh.clone());
        return fresh;
      }catch(error){
        return (await cache.match(baseRequest))||Response.error();
      }
    })());
    return;
  }

  if (url.pathname.endsWith("/basketball.json")) {
    event.respondWith((async()=>{
      const cache=await caches.open(CACHE_NAME);
      const baseRequest=new Request(url.origin+url.pathname);
      try{
        const fresh=await fetch(event.request,{cache:"no-store"});
        if(fresh.ok)await cache.put(baseRequest,fresh.clone());
        return fresh;
      }catch(error){
        return (await cache.match(baseRequest))||Response.error();
      }
    })());
    return;
  }

  if (url.pathname.endsWith("/iddaa.json")) {
    event.respondWith((async()=>{
      const cache=await caches.open(CACHE_NAME);
      const baseRequest=new Request(url.origin+url.pathname);
      const cached=await cache.match(baseRequest);
      if(cached){
        // Önce kayıtlı bülteni döndür; ağ güncellemesi kullanıcıyı bekletmesin.
        event.waitUntil(fetch(event.request,{cache:"no-store"}).then(async response=>{
          if(response.ok)await cache.put(baseRequest,response.clone());
        }).catch(()=>{}));
        return cached;
      }
      const response=await fetch(event.request,{cache:"no-store"});
      if(response.ok)await cache.put(baseRequest,response.clone());
      return response;
    })());
    return;
  }

  if (url.pathname.endsWith("/data.json") || url.pathname.endsWith("/data.json.gz") || url.pathname.endsWith("/fixtures.json") || url.pathname.endsWith("/fixtures.json.gz") || url.pathname.endsWith("/history.json") || url.pathname.endsWith("/history.json.gz")) {
    const cachePromise = caches.open(CACHE_NAME);
    const baseRequest = new Request(url.origin + url.pathname);
    // V465: Normal açılışta da önce güncel veriyi ağdan al; eski önbellek
    // maç listesini günlerce geride bırakmasın. Ağ yoksa kayıtlı veri kullanılır.
    event.respondWith((async () => {
      const cache = await cachePromise;
      try {
        const fresh = await fetch(event.request, { cache: "no-store" });
        if (fresh.ok) await cache.put(baseRequest, fresh.clone());
        return fresh;
      } catch (e) {
        return (await cache.match(baseRequest)) || Response.error();
      }
    })());
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(event.request);
    if (cached) return cached;
    try {
      const response = await fetch(event.request);
      if (response.ok && /\\.(html|json|png|css|js|svg)$/.test(url.pathname)) cache.put(event.request, response.clone());
      return response;
    } catch (e) { return Response.error(); }
  })());
});
