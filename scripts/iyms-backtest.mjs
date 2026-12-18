import { chromium } from "playwright";

const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", error => { throw error; });
  await page.goto("http://127.0.0.1:4173/index.html", { waitUntil: "domcontentloaded", timeout: 120_000 });
  await page.waitForFunction(() =>
    Array.isArray(HISTORY) && HISTORY.length > 0 &&
    footballIndexesReady === true &&
    typeof scoreMarketAlgorithm === "function" &&
    typeof predictFootball === "function",
    null, { timeout: 15 * 60 * 1000 }
  );

  const report = await page.evaluate(async () => {
    const data = await (await fetch("./iyms-veri.json", { cache: "no-store" })).json();
    const allowed = new Set([
      "TUR_1_super-lig", "ENG_1_premier-league", "ESP_1_la-liga",
      "GER_1_bundesliga", "ITA_1_serie-a", "FRA_1_ligue-1"
    ]);
    const codes = ["1/1","1/X","1/2","X/1","X/X","X/2","2/1","2/X","2/2"];
    const outcome = (a,b) => a>b ? "1" : a<b ? "2" : "X";
    const rows = data.matches.filter(m => allowed.has(m.league_id) &&
      Number.isFinite(Number(m.ht_home)) && Number.isFinite(Number(m.ht_away)) &&
      Number.isFinite(Number(m.ft_home)) && Number.isFinite(Number(m.ft_away)) &&
      Number(m.ft_home)>=Number(m.ht_home) && Number(m.ft_away)>=Number(m.ht_away)
    ).sort((a,b) => String(a.date).localeCompare(String(b.date)));

    const originalCalibrator = window.calibratePairScenario;
    const calibrateWithPasses = passes => function(pairMap, firstL, fullHome, fullAway) {
      if(!pairMap?.size||!firstL||!Number.isFinite(firstL.home)||!Number.isFinite(firstL.away)||!Number.isFinite(fullHome)||!Number.isFinite(fullAway))return pairMap;
      const firstTarget=scorePoissonCandidates(Math.max(.03,Math.min(5,firstL.home)),Math.max(.03,Math.min(5,firstL.away)),6);
      const fullTarget=scorePoissonCandidates(Math.max(.05,Math.min(5,fullHome)),Math.max(.05,Math.min(5,fullAway)),8);
      const records=[...pairMap.keys()].map(key=>{const parts=key.split(" / ");return {key,first:parts[0],full:parts[1]}});
      const fit=(field,target)=>{
        const current=new Map();
        for(const row of records){const p=pairMap.get(row.key),score=row[field];current.set(score,(current.get(score)||0)+p)}
        let targetTotal=0;current.forEach((_,score)=>targetTotal+=target.get(score)||0);
        if(!targetTotal)return;
        const currentTotal=[...current.values()].reduce((a,b)=>a+b,0);
        for(const row of records){
          const p=pairMap.get(row.key),score=row[field],now=current.get(score)||0,want=(target.get(score)||0)/targetTotal;
          pairMap.set(row.key,now>0?p*(want/(now/currentTotal)):0);
        }
        const total=[...pairMap.values()].reduce((a,b)=>a+b,0);
        if(total)pairMap.forEach((p,key)=>pairMap.set(key,p/total));
      };
      for(let i=0;i<passes;i++){fit("first",firstTarget);fit("full",fullTarget)}
      return pairMap;
    };

    const evaluateVariant = passes => {
      window.calibratePairScenario = calibrateWithPasses(passes);
      const total={n:0,top:0,brier:0,logLoss:0,noModel:0};
      const perLeague={};
      const bins=Array.from({length:5},()=>({n:0,p:0,y:0}));
      for(const m of rows){
        const actual=outcome(Number(m.ht_home),Number(m.ht_away))+"/"+outcome(Number(m.ft_home),Number(m.ft_away));
        const t=predictFootball(m,"iyms"),result=scoreMarketAlgorithm(m,t,true);
        if(!result?.pairDistribution?.length){total.noModel++;continue}
        const probs=Object.fromEntries(codes.map(c=>[c,0]));
        for(const item of result.pairDistribution){
          const parts=String(item.score||"").split(" / ");if(parts.length!==2)continue;
          const h=parts[0].split("-").map(Number),f=parts[1].split("-").map(Number);
          if(h.length!==2||f.length!==2||![...h,...f].every(Number.isFinite))continue;
          const code=outcome(h[0],h[1])+"/"+outcome(f[0],f[1]);
          if(code in probs)probs[code]+=Number(item.prob||0);
        }
        const sum=Object.values(probs).reduce((a,b)=>a+b,0);
        if(!(sum>0)){total.noModel++;continue}
        for(const c of codes)probs[c]/=sum;
        const predicted=codes.reduce((best,c)=>probs[c]>probs[best]?c:best,codes[0]);
        const brier=codes.reduce((v,c)=>v+(probs[c]-(c===actual?1:0))**2,0);
        const p=Math.max(1e-9,Math.min(1-1e-9,probs[actual]));
        total.n++;total.top+=predicted===actual?1:0;total.brier+=brier;total.logLoss-=Math.log(p);
        const confidence=probs[predicted],bin=Math.min(4,Math.floor(confidence*5));
        bins[bin].n++;bins[bin].p+=confidence;bins[bin].y+=predicted===actual?1:0;
        const g=perLeague[m.league_id]||(perLeague[m.league_id]={n:0,top:0,brier:0,logLoss:0});
        g.n++;g.top+=predicted===actual?1:0;g.brier+=brier;g.logLoss-=Math.log(p);
      }
      const pct=x=>Number((100*x).toFixed(2));
      const finish=g=>({test:g.n,top1Accuracy:g.n?pct(g.top/g.n):null,multiclassBrier:g.n?Number((g.brier/g.n).toFixed(4)):null,logLoss:g.n?Number((g.logLoss/g.n).toFixed(4)):null});
      return {
        calibrationPasses:passes,overall:finish(total),notPredictable:total.noModel,
        leagues:Object.fromEntries(Object.entries(perLeague).map(([k,v])=>[k,finish(v)])),
        confidenceBins:bins.map((b,i)=>({range:`${i*20}-${(i+1)*20}%`,n:b.n,avgConfidence:b.n?pct(b.p/b.n):null,accuracy:b.n?pct(b.y/b.n):null}))
      };
    };

    const variants=[];
    for(const passes of [0,1,3,5,7,10])variants.push(evaluateVariant(passes));
    window.calibratePairScenario=originalCalibrator;
    return {
      appVersion:APP_VERSION,historyUpdated:HISTORY_DATA_UPDATED,historyCount:HISTORY.length,
      iymsDataUpdated:data.updated_at,eligibleMatches:rows.length,
      experiment:"Aynı 839 kronolojik maçta yalnızca kalibrasyon tur sayısı değiştirildi; canlı uygulama kodu değiştirilmedi.",
      variants
    };
  });
  console.log(JSON.stringify(report,null,2));
  const { writeFile } = await import("node:fs/promises");
  await writeFile("iyms-backtest.json",JSON.stringify(report,null,2),"utf8");
} finally { await browser.close(); }

// V624 araştırması: aynı maçlarda 0/1/3/5/7/10 kalibrasyon turu karşılaştırması.
