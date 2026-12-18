import { chromium } from "playwright";
import { writeFile } from "node:fs/promises";

const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(30_000);
  await page.goto("http://127.0.0.1:4173/index.html", { waitUntil: "domcontentloaded", timeout: 120_000 });
  await page.waitForFunction(() =>
    Array.isArray(HISTORY) && HISTORY.length > 0 &&
    footballIndexesReady === true &&
    typeof isIYMSMajorLeague === "function" &&
    typeof scoreMarketAlgorithm === "function",
    null, { timeout: 12 * 60 * 1000 }
  );

  const report = await page.evaluate(async () => {
    const codes = ["1/1","1/X","1/2","X/1","X/X","X/2","2/1","2/X","2/2"];
    const leagues = new Map();
    const global = { total:0, scored:0, skippedNoModel:0, brier:0, logLoss:0, hits:0, topProb:0, confidenceBins:Array.from({length:5},(_,i)=>({from:i*.2,to:(i+1)*.2,n:0,confidence:0,accuracy:0})) };
    const valid = HISTORY.filter(m =>
      isIYMSMajorLeague(m) &&
      /^\\d{4}-\\d{2}-\\d{2}$/.test(String(m.date||"")) &&
      [m.ht_home,m.ht_away,m.ft_home,m.ft_away].every(v=>v!==null&&v!==undefined&&v!==""&&Number.isFinite(Number(v))) &&
      Number(m.ft_home)>=Number(m.ht_home) && Number(m.ft_away)>=Number(m.ht_away)
    ).sort((a,b)=>String(a.date).localeCompare(String(b.date)));

    const outcome = (h,a) => h>a ? "1" : h<a ? "2" : "X";
    for(let i=0;i<valid.length;i++){
      const m=valid[i];
      let bucket=leagues.get(m.league_id);
      if(!bucket){bucket={leagueId:m.league_id,league:m.league||m.league_name||m.league_id,total:0,scored:0,skippedNoModel:0,brier:0,logLoss:0,hits:0,topProb:0};leagues.set(m.league_id,bucket)}
      bucket.total++; global.total++;
      try{
        const t=predictFootball(m,"iyms");
        const result=scoreMarketAlgorithm(m,t,true);
        const dist=result?.pairDistribution;
        if(!Array.isArray(dist)||!dist.length){bucket.skippedNoModel++;global.skippedNoModel++;continue}
        const p=Object.fromEntries(codes.map(k=>[k,0]));
        for(const row of dist){
          const parts=String(row.score||"").split(" / ");
          if(parts.length!==2)continue;
          const ht=parts[0].split("-").map(Number),ft=parts[1].split("-").map(Number);
          if(ht.length!==2||ft.length!==2||![...ht,...ft].every(Number.isFinite))continue;
          const code=outcome(ht[0],ht[1])+"/"+outcome(ft[0],ft[1]);
          if(Object.prototype.hasOwnProperty.call(p,code))p[code]+=Number(row.prob||0);
        }
        const sum=Object.values(p).reduce((a,b)=>a+b,0);
        if(!(sum>0)){bucket.skippedNoModel++;global.skippedNoModel++;continue}
        for(const k of codes)p[k]/=sum;
        const actual=outcome(Number(m.ht_home),Number(m.ht_away))+"/"+outcome(Number(m.ft_home),Number(m.ft_away));
        const best=codes.reduce((a,k)=>p[k]>p[a]?k:a,codes[0]);
        let brier=0;
        for(const k of codes)brier+=(p[k]-(k===actual?1:0))**2;
        const confidence=p[best],hit=best===actual;
        bucket.scored++;global.scored++;
        bucket.brier+=brier;global.brier+=brier;
        bucket.logLoss-=Math.log(Math.max(1e-9,p[actual]));global.logLoss-=Math.log(Math.max(1e-9,p[actual]));
        bucket.hits+=hit?1:0;global.hits+=hit?1:0;
        bucket.topProb+=confidence;global.topProb+=confidence;
        const bi=Math.min(4,Math.floor(confidence*5));
        const bin=global.confidenceBins[bi];bin.n++;bin.confidence+=confidence;bin.accuracy+=hit?1:0;
      }catch(e){bucket.skippedNoModel++;global.skippedNoModel++}
      if(i%50===49)await new Promise(r=>setTimeout(r,0));
    }
    const finish=x=>({...x,accuracy:x.scored?x.hits/x.scored:null,brierScore:x.scored?x.brier/x.scored:null,logLoss:x.scored?x.logLoss/x.scored:null,meanTopProbability:x.scored?x.topProb/x.scored:null});
    return {
      schemaVersion:1,appVersion:APP_VERSION,historyUpdated:HISTORY_DATA_UPDATED,historyCount:HISTORY.length,
      generatedAt:new Date().toISOString(),method:"Walk-forward: her maç yalnızca maç tarihinden önceki kayıtlarla tahmin edildi; dokuz sınıflı İY/MS Brier skoru (ortalama kare hata toplamı).",
      overall:finish(global),
      calibration:global.confidenceBins.filter(x=>x.n).map(x=>({range:(x.from*100).toFixed(0)+"-"+(x.to*100).toFixed(0)+"%",count:x.n,meanConfidence:x.confidence/x.n,accuracy:x.accuracy/x.n})),
      leagues:[...leagues.values()].map(finish).sort((a,b)=>String(a.league).localeCompare(String(b.league),"tr"))
    };
  });
  await writeFile("iyms-backtest-report.json", JSON.stringify(report,null,2), "utf8");
  console.log(JSON.stringify(report,null,2));
} finally { await browser.close(); }
