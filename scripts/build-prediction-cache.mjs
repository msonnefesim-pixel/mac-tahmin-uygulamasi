import { chromium } from "playwright";
import { writeFile } from "node:fs/promises";

const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
const context = await browser.newContext({ timezoneId: "Europe/Istanbul" });
try {
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", error => { throw error; });
  await page.goto("http://127.0.0.1:4173/index.html", {
    waitUntil: "domcontentloaded",
    timeout: 120_000
  });

  await page.waitForFunction(() =>
    Array.isArray(FIXTURES) && FIXTURES.length > 0 &&
    Array.isArray(HISTORY) && HISTORY.length > 0 &&
    footballIndexesReady === true,
    null,
    { timeout: 15 * 60 * 1000 }
  );

  await page.evaluate(() => {
    if (!iddaaYuklendi && !iddaaLoading) iddaaBaslat();
  });
  await page.waitForFunction(() =>
    iddaaYuklendi === true && Array.isArray(IDDAA_EVENTS) && IDDAA_EVENTS.length > 0,
    null,
    { timeout: 8 * 60 * 1000 }
  );

  // Build today's two home-screen coupons once on CI, not on the user's phone.
  const homeCoupons = await page.evaluate(async () => {
    const date = today();
    document.getElementById("couponTarih").value = date;
    await kuponlariYenile();
    const day = cArchive()[date] || {};
    const pack = key => (Array.isArray(day[key]) ? day[key].slice(0, 3) : []).map(item => ({
      date: item.date || date,
      time: item.time || "",
      home: item.home || "",
      away: item.away || "",
      pick: item.pick || "",
      prob: Number(item.prob)
    }));
    return {
      schemaVersion: 1,
      appVersion: APP_VERSION,
      date,
      generatedAt: new Date().toISOString(),
      banko: pack("banko"),
      mixed: pack("mixed")
    };
  });

  await writeFile("home-coupons.json", JSON.stringify(homeCoupons), "utf8");
  console.log("Anasayfa kuponları hazırlandı:", {
    date: homeCoupons.date,
    safeCount: homeCoupons.banko.length,
    mixedCount: homeCoupons.mixed.length
  });

  const cache = await page.evaluate(async () => {
    const start = today();
    // V846: Bugün ve yarın ayrı günlük görünümler olarak hazırlanır.
    // Böylece tarih seçici sonraki güne geçtiğinde telefonda ağır canlı hesaplama başlamaz.
    const targetDates = [start, dateAdd(start, 1)];
    const upcomingDates = new Set(FIXTURES.filter(m => {
      const d = String(m.date || "").slice(0, 10);
      const time = String(m.time || "").trim();
      if (!targetDates.includes(d) || !/^\d{1,2}:\d{2}$/.test(time)) return false;
      const kickoff = Date.parse(d + "T" + time + ":00+03:00");
      return Number.isFinite(kickoff) && kickoff > Date.now();
    }).map(m => String(m.date || "").slice(0, 10)));
    const dates = targetDates.filter(date => upcomingDates.has(date));
    console.log("Önbellek fikstür taraması (bugün + yarın):", { targetDates, fixtures: FIXTURES.length, upcomingDates: [...upcomingDates], dates });

    const views = {};
    const list = document.getElementById("predictionsList");
    const dateInput = document.getElementById("predictionsDate");
    const marketSelect = document.getElementById("predictionsMarket");
    const includeTomorrow = document.getElementById("predictionsIncludeTomorrow");
    if (!list || !dateInput || !marketSelect || !includeTomorrow) {
      throw new Error("Tahminler ekranı veya tarih kapsamı denetimi bulunamadı.");
    }

    activeTabName = "predictions";
    for (const date of dates) {
      dateInput.value = date;
      marketSelect.value = "all";
      // Uygulamanın güncel görünüm anahtarı bugün + yarın kapsamını ve
      // league-exclusion-v2 sürümünü içeriyor. Üretim de aynı görünümü kurmalı.
      includeTomorrow.checked = false;
      predictionPreloadReadyKey = "";
      await tahminlerRender(true);

      const expectedKey = date + "|all|single-day|league-exclusion-v2";
      const saved = JSON.parse(localStorage.getItem("yapaycinPredictionsViewV1") || "null");
      // Yalnızca güncel anahtarla oluşturulmuş, önizleme olmayan HTML'i al.
      const renderedHtml = saved?.key === expectedKey && saved.html
        ? saved.html
        : list.dataset.viewKey === expectedKey && list.dataset.previewOnly !== "1"
          ? list.innerHTML
          : "";
      if (!renderedHtml) {
        throw new Error(
          "Tahmin önbelleği üretilemedi: " + date +
          " (beklenen görünüm: " + expectedKey +
          ", ekrandaki görünüm: " + String(list.dataset.viewKey || "yok") +
          ", önizleme: " + String(list.dataset.previewOnly || "yok") + ")"
        );
      }
      const holder = document.createElement("div");
      holder.innerHTML = renderedHtml;
      const predictionCount = holder.querySelectorAll("[data-prediction-row='1']").length;
      views[expectedKey] = {
        html: renderedHtml,
        count: predictionCount
      };
    }

    return {
      schemaVersion: 1,
      appVersion: APP_VERSION,
      historyUpdated: HISTORY_DATA_UPDATED,
      iddaaUpdatedAt: iddaaSourceUpdatedAt,
      generatedAt: new Date().toISOString(),
      dateCount: dates.length,
      views
    };
  });

  if (!cache.historyUpdated || !cache.iddaaUpdatedAt) {
    throw new Error("Tahmin önbelleği veri sürüm bilgileri eksik.");
  }
  const total = Object.values(cache.views).reduce((n, view) => n + view.count, 0);
  if (!cache.dateCount || !Object.keys(cache.views).length || !total) {
    throw new Error("Tahmin önbelleği boş üretildi; geçerli maç/tahmin bulunamadı. Boş önbellek yayınlanmayacak.");
  }
  await writeFile("prediction-cache.json", JSON.stringify(cache), "utf8");
  console.log("Premium tahmin önbelleği üretildi:", {
    appVersion: cache.appVersion,
    dateCount: cache.dateCount,
    dateViews: Object.keys(cache.views).length,
    renderedPredictions: total,
    historyUpdated: cache.historyUpdated,
    iddaaUpdatedAt: cache.iddaaUpdatedAt
  });
} finally {
  await context.close();
  await browser.close();
}
