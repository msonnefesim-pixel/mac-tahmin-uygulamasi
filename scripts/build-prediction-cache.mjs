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

  const cache = await page.evaluate(async () => {
    const start = today();
    const end = dateAdd(start, 7);
    const upcoming = FIXTURES.filter(m => {
      const d = String(m.date || "").slice(0, 10);
      const time = String(m.time || "").trim();
      if (d < start || d > end || !/^\d{1,2}:\d{2}$/.test(time)) return false;
      const kickoff = Date.parse(d + "T" + time + ":00+03:00");
      return Number.isFinite(kickoff) && kickoff > Date.now();
    });
    const dates = [...new Set(upcoming.map(m => String(m.date).slice(0, 10)))].sort();
    console.log("Önbellek fikstür taraması:", { start, end, fixtures: FIXTURES.length, upcoming: upcoming.length, dates });
    if (!dates.length) throw new Error("Gelecek yedi gün için saatli fikstür bulunamadı; önbellek boş yayımlanmayacak.");

    const views = {};
    const list = document.getElementById("predictionsList");
    const dateInput = document.getElementById("predictionsDate");
    const marketSelect = document.getElementById("predictionsMarket");
    if (!dateInput || !marketSelect) throw new Error("Tahminler ekranı bulunamadı.");

    activeTabName = "predictions";
    for (const date of dates) {
      dateInput.value = date;
      marketSelect.value = "all";
      predictionPreloadReadyKey = "";
      await tahminlerRender(true);

      const saved = JSON.parse(localStorage.getItem("yapaycinPredictionsViewV1") || "null");
      // Tahminler zaten statik önbellekten ekrana geldiyse localStorage kaydı bulunmayabilir.
      // Üretim betiği hem yeni hesaplanan görünümü hem de doğrulanmış ekrandaki görünümü alır.
      const renderedHtml = saved?.key === date + "|all|league-exclusion-v1" && saved.html
        ? saved.html
        : list.dataset.viewKey === date + "|all|league-exclusion-v1" && list.dataset.previewOnly !== "1"
          ? list.innerHTML
          : "";
      if (!renderedHtml) {
        throw new Error("Tahmin önbelleği üretilemedi: " + date);
      }
      const holder = document.createElement("div");
      holder.innerHTML = renderedHtml;
      const predictionCount = holder.querySelectorAll("[data-prediction-row='1']").length;
      views[date + "|all|league-exclusion-v1"] = {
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
