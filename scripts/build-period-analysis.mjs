import { chromium } from "playwright";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";

const reportPath = "period-analysis.json";
const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(30_000);
  let rejectPageError;
  const pageError = new Promise((_, reject) => { rejectPageError = reject; });
  page.on("pageerror", error => {
    const message = "Browser page error: " + error.message;
    console.error(message);
    rejectPageError(new Error(message));
  });
  await page.goto("http://127.0.0.1:4173/index.html", { waitUntil: "domcontentloaded", timeout: 120_000 });

  await page.waitForFunction(() =>
    typeof testleriHesaplaLegacy === "function" &&
    Array.isArray(HISTORY) && HISTORY.length > 0 &&
    footballIndexesReady === true &&
    typeof HISTORY_DATA_UPDATED === "string" && HISTORY_DATA_UPDATED.length > 0,
    null,
    { timeout: 12 * 60 * 1000 }
  );

  const sourceHtml = await readFile("index.html", "utf8");
  const analysisRevision = createHash("sha256").update(sourceHtml).digest("hex");
  const meta = await page.evaluate(() => ({
    appVersion: APP_VERSION,
    dataUpdated: HISTORY_DATA_UPDATED,
    historyCount: HISTORY.length
  }));
  meta.analysisRevision = analysisRevision;

  try {
    const old = JSON.parse(await readFile(reportPath, "utf8"));
    const reusable = old.dataUpdated === meta.dataUpdated &&
      old.historyCount === meta.historyCount &&
      old.analysisRevision === meta.analysisRevision &&
      old.html && old.html.length > 100;
    if (reusable) {
      if (old.appVersion !== meta.appVersion) {
        old.appVersion = meta.appVersion;
        await writeFile(reportPath, JSON.stringify(old), "utf8");
        console.log("Geçmiş veri zaman damgası ve maç sayısı değişmedi; mevcut doğrulanmış merkezi rapor yeni uygulama sürümüne bağlandı, ağır hesaplama atlandı.", meta);
      } else {
        console.log("Merkezi rapor zaten güncel; yeniden hesaplama atlandı.", meta);
      }
      process.exitCode = 0;
    } else {
      throw new Error("Rapor güncel değil.");
    }
    if (process.exitCode === 0) {
      await browser.close();
      process.exit();
    }
  } catch {}

  console.log("Merkezi geçmiş model testi başlıyor:", meta);
  await page.evaluate(() => testleriHesaplaLegacy(true));
  // GitHub Actions günlüklerinde hesaplamanın gerçekten ilerleyip ilerlemediğini görünür kıl.
  const heartbeat = setInterval(async () => {
    try {
      const status = await page.evaluate(() => ({
        running: analysisRunning,
        text: document.getElementById("analizDurum")?.textContent || "",
        reportBytes: document.getElementById("donemAnalizleri")?.innerHTML.length || 0
      }));
      console.log("Geçmiş test ilerleme nabzı:", status);
    } catch (error) {
      console.warn("İlerleme nabzı okunamadı:", error.message);
    }
  }, 15000);
  try {
    await Promise.race([
      page.waitForFunction(() =>
        analysisRunning === false &&
        document.getElementById("analizDurum")?.textContent.includes("Analiz tamamlandı.") &&
        document.getElementById("donemAnalizleri")?.innerHTML.length > 100,
        null,
        { timeout: 60 * 60 * 1000 }
      ),
      pageError
    ]);
  } finally {
    clearInterval(heartbeat);
  }

  const report = await page.evaluate(() => ({
    schemaVersion: 1,
    appVersion: APP_VERSION,
    dataUpdated: HISTORY_DATA_UPDATED,
    historyCount: HISTORY.length,
    generatedAt: new Date().toISOString(),
    html: document.getElementById("donemAnalizleri").innerHTML
  }));
  report.analysisRevision = meta.analysisRevision;
  if (!report.html || report.html.length < 100) {
    throw new Error("Analiz tamamlandı ancak rapor içeriği boş.");
  }
  await writeFile(reportPath, JSON.stringify(report), "utf8");
  console.log("Merkezi rapor üretildi:", {
    appVersion: report.appVersion,
    dataUpdated: report.dataUpdated,
    historyCount: report.historyCount,
    htmlBytes: Buffer.byteLength(report.html)
  });
} finally {
  await browser.close();
}
