const APP_VERSION = new URL(self.location.href).searchParams.get("v") || "861";
const CACHE_NAME = "yapaycin-mac-analiz-v" + APP_VERSION;

const FILES_TO_CACHE = [
  "./", "./index.html", "./manifest.json", "./prediction-cache.json",
  "./yapaycin_mac_analiz_1024x1024.png", "./icon.svg",
  "./icon-192-pal.png", "./icon-512-pal.png"
];

// Ücretli ekranların ilk açılışında gereken hazır veri dosyaları.
// Bunlar tahmin üretmez; mevcut kaynakların son başarılı yanıtlarını saklar.
const WARM_DATA_FILES = [
  "./prediction-cache.json",
  "./basketball.json",
  "./period-analysis.json",
  "./iddaa.json",
  "./data.json.gz",
  "./data.json",
  "./fixtures.json.gz",
  "./fixtures.json",
  "./history.json.gz",
  "./history.json",
  "./odds-history.json",
  "./spor-toto.json",
  "./popular-bets.json",
  "./home-coupons.json"
];

const STALE_WHILE_REVALIDATE = new Set([
  "prediction-cache.json", "basketball.json", "period-analysis.json",
  "iddaa.json", "data.json.gz", "data.json", "fixtures.json.gz",
  "fixtures.json", "history.json.gz", "history.json", "odds-history.json",
  "spor-toto.json", "popular-bets.json", "home-coupons.json"
]);

function cacheKey(url) {
  return new Request(url.origin + url.pathname, { method: "GET" });
}

async function refreshInBackground(request, cache, key) {
  try {
    const response = await fetch(request, { cache: "no-store" });
    if (response && response.ok) await cache.put(key, response.clone());
  } catch (_) {
    // Ağ yoksa son başarılı kopya korunur.
  }
}

async function warmDataCache() {
  const cache = await caches.open(CACHE_NAME);
  await Promise.allSettled(WARM_DATA_FILES.map(async path => {
    const url = new URL(path, self.registration.scope);
    const key = cacheKey(url);
    if (await cache.match(key)) {
      // Kayıtlı veri kullanıcıya hazır; taze kopya arkadan güncellenir.
      await refreshInBackground(new Request(url.href, { cache: "no-store" }), cache, key);
      return;
    }
    await refreshInBackground(new Request(url.href, { cache: "no-store" }), cache, key);
  }));
}

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await Promise.allSettled(FILES_TO_CACHE.map(async path => {
      const request = new Request(new URL(path, self.registration.scope).href);
      const response = await fetch(request, { cache: "no-store" });
      if (response.ok) await cache.put(request, response);
    }));
    // İlk kurulumda da veri deposunu ısıt; tek bir kaynak hatası kurulumu bozmaz.
    await warmDataCache();
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const current = await caches.open(CACHE_NAME);
    // Önceki sürümdeki son başarılı maç verilerini yeni sürüme taşı.
    for (const key of keys) {
      if (key === CACHE_NAME) continue;
      try {
        const old = await caches.open(key);
        for (const path of WARM_DATA_FILES) {
          const url = new URL(path, self.registration.scope);
          const request = cacheKey(url);
          if (!await current.match(request)) {
            const response = await old.match(request);
            if (response) await current.put(request, response);
          }
        }
      } catch (error) {
        console.warn("Önbellek aktarımı:", error);
      }
    }
    await Promise.all((await caches.keys())
      .filter(key => key !== CACHE_NAME)
      .map(key => caches.delete(key)));
    await self.clients.claim();
    // Mevcut önbellek varsa kullanıcıyı bekletmeden arka planda yenile.
    await warmDataCache();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const key = cacheKey(url);
      const cached = await cache.match(request) || await cache.match(key)
        || await cache.match(new URL("./", self.registration.scope).href)
        || await cache.match(new URL("./index.html", self.registration.scope).href);
      if (cached) {
        event.waitUntil(refreshInBackground(request, cache, key));
        return cached;
      }
      const response = await fetch(request, { cache: "no-store" });
      if (response.ok) await cache.put(key, response.clone());
      return response;
    })());
    return;
  }

  const fileName = url.pathname.split("/").pop();
  if (STALE_WHILE_REVALIDATE.has(fileName)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const key = cacheKey(url);
      const cached = await cache.match(key);
      if (cached) {
        event.waitUntil(refreshInBackground(request, cache, key));
        return cached;
      }
      const response = await fetch(request, { cache: "no-store" });
      if (response.ok) await cache.put(key, response.clone());
      return response;
    })());
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request);
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok && /\.(html|json|png|css|js|svg)$/.test(url.pathname)) {
      await cache.put(request, response.clone());
    }
    return response;
  })());
});
