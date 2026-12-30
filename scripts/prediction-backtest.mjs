import { chromium } from "playwright";
import { writeFile } from "node:fs/promises";

const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
const context = await browser.newContext({ timezoneId: "Europe/Istanbul" });
try {
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", error => { throw error; });
  page.on("console", message => { if (message.type() === "log") console.log(message.text()); });
  await page.goto("http://127.0.0.1:4173/index.html", {
    waitUntil: "domcontentloaded",
    timeout: 120_000
  });
  await page.waitForFunction(() =>
    Array.isArray(HISTORY) && HISTORY.length > 0 &&
    footballIndexesReady === true &&
    typeof predictFootball === "function",
    null,
    { timeout: 15 * 60 * 1000 }
  );

  const report = await page.evaluate(async () => {
    // Train only on the middle chronological slice before evaluating the untouched final quarter.
    // This ensures the blind report measures the actual learned model, not its untrained defaults.
    const liveTraining = await trainLiveModelCalibration(true);
    if (!liveTraining) throw new Error("Canlı model eğitimi tamamlanamadı: " + liveModelCalibrationStatus);
    const protectedLeagueAliases = [
      ["Türkiye","Turkey","Türkiye"],["Almanya","Germany","Deutschland"],
      ["İngiltere","England","United Kingdom"],["İspanya","Spain","España"],
      ["Fransa","France","France"],["Hollanda","Netherlands","The Netherlands"],
      ["Belçika","Belgium","Belgium"],["İsveç","Sweden","Sweden"],
      ["Norveç","Norway","Norway"],["İsviçre","Switzerland","Switzerland"]
    ];
    const leagueProtectionCases = protectedLeagueAliases.flatMap(([localName,englishName,alternateName])=>[
      {match:{country:localName,league_id:"THA_TEST"},expected:false},
      {match:{country_name:englishName,league_id:"TWN_TEST"},expected:false},
      {match:{nation:alternateName},expected:false}
    ]);
    leagueProtectionCases.push(
      ...["TUR","DEU","ENG","ESP","FRA","NLD","BEL","SWE","NOR","CHE"].map(country_code=>({
        match:{country_code,league_id:"THA_TEST"},expected:false
      })),
      {match:{country:"Thailand",league_id:"THA_TEST"},expected:true},
      {match:{country:"Taiwan",league_id:"TWN_TEST"},expected:true},
      {match:{country:"Tayland"},expected:true},
      {match:{country:"Tayvan"},expected:true}
    );
    const leagueProtectionTests=leagueProtectionCases.map(({match,expected})=>({
      country:match.country,
      expectedExcluded:expected,
      actualExcluded:predictionLeagueExcluded(match),
      passed:predictionLeagueExcluded(match)===expected
    }));
    if(leagueProtectionTests.some(test=>!test.passed)){
      throw new Error("Lig koruma regresyon testi başarısız: "+JSON.stringify(leagueProtectionTests));
    }
    const diagnostics = {
      historyLength: HISTORY.length,
      liveModelTraining: {
        status: liveModelCalibrationStatus,
        sampleCount: liveTraining.sampleCount,
        weights: liveTraining.weights,
        marketSampleCounts: liveTraining.marketSampleCounts,
        calibratedMarkets: Object.keys(liveTraining.markets || {})
      },
      leagueProtectionTests,
      leagueProtectionTestsPassed:leagueProtectionTests.length,
      sample: HISTORY.slice(0, 3).map(m => ({ date:m.date, ft_home:m.ft_home, ft_away:m.ft_away, keys:Object.keys(m||{}) }))
    };
    const all = HISTORY.filter(m => {
      const date = String(m.date || "").slice(0, 10);
      return date.length === 10 && Number.isFinite(Date.parse(date + "T00:00:00Z")) &&
        m.ft_home !== null && m.ft_home !== undefined && m.ft_home !== "" &&
        m.ft_away !== null && m.ft_away !== undefined && m.ft_away !== "" &&
        Number.isFinite(Number(m.ft_home)) && Number.isFinite(Number(m.ft_away)) &&
        Number(m.ft_home) >= 0 && Number(m.ft_away) >= 0;
    }).sort((a,b) => String(a.date).localeCompare(String(b.date)));
    const start = Math.floor(all.length * .75);
    const candidates = all.slice(start);
    // Deterministic, evenly spaced sample across the entire final chronological quarter.
    // Full 11k+ runs kept Chromium busy for many minutes; 3,000 retains chronological
    // coverage across all periods while keeping the audit practical on GitHub Actions.
    const MAX_BACKTEST_MATCHES = 3000;
    const test = candidates.length <= MAX_BACKTEST_MATCHES
      ? candidates
      : Array.from({length: MAX_BACKTEST_MATCHES}, (_, index) =>
          candidates[Math.floor((index + 0.5) * candidates.length / MAX_BACKTEST_MATCHES)]
        );
    const markets = {
      result1: { label:"Maç sonucu 1", kind:"binary" },
      resultX: { label:"Maç sonucu X", kind:"binary" },
      result2: { label:"Maç sonucu 2", kind:"binary" },
      under15: { label:"1,5 Alt", kind:"binary" },
      btts: { label:"KG Var", kind:"binary" },
      over25: { label:"2,5 Üst", kind:"binary" },
      over35: { label:"3,5 Üst", kind:"binary" },
      over45: { label:"4,5 Üst", kind:"binary" },
      six: { label:"6+ Gol", kind:"binary" },
      homeGoal: { label:"Ev sahibi 0,5 gol üstü", kind:"binary" },
      awayGoal: { label:"Deplasman 0,5 gol üstü", kind:"binary" },
      firstOver15: { label:"İY 1,5 Üst", kind:"binary" },
      firstBtts: { label:"İY KG Var", kind:"binary" },
      secondBtts: { label:"2. Yarı KG Var", kind:"binary" }
    };
    const makeBucket = () => ({
      n:0, correct:0, brier:0, logLoss:0, probability:0, actual:0,
      thresholds:[.50,.55,.60,.65,.70,.75,.80].map(min=>({min,n:0,correct:0,brier:0,probability:0,actual:0}))
    });
    const groups = new Map();
    // Uygulamadaki kalite/örneklem ön elemesine uyan maç başına tek model adayı.
    // Tarihsel İddaa oran arşivi olmadığı için bu bölüm oran eşleşmesini değil,
    // modelin tek ana seçiminin gerçekleşmesini ölçer.
    const premiumMainPick = { matches:0, correct:0, brier:0, meanProbability:0, markets:{}, probabilityBands:[.50,.55,.60,.65,.70,.75,.80].map(min=>({min,n:0,correct:0,brier:0,probability:0})), calibrationBuckets:[[0,.50],[.50,.60],[.60,.70],[.70,.80],[.80,.90],[.90,1.000001]].map(([min,max])=>({min,max,n:0,actual:0,probability:0,brier:0})), folds:Array.from({length:3},(_,i)=>({fold:i+1,n:0,correct:0,brier:0,probability:0,bands:[.60,.65,.70,.75,.80].map(min=>({min,n:0,correct:0,brier:0,probability:0}))})), marketBands:{} };
    const noBttsMainPick={matches:0,correct:0,brier:0,meanProbability:0,markets:{}};
    // Adil karşılaştırma: iki sistemin de geçerli tahmin üretebildiği aynı maçları ayrıca ölç.
    const pairedBaseline={matches:0,correct:0,brier:0,meanProbability:0,markets:{}};
    const pairedWithoutBtts={matches:0,correct:0,brier:0,meanProbability:0,markets:{}};
    const pairedFolds=Array.from({length:3},(_,i)=>({
      fold:i+1,
      baseline:{matches:0,correct:0,brier:0,meanProbability:0,markets:{}},
      withoutBtts:{matches:0,correct:0,brier:0,meanProbability:0,markets:{}}
    }));
    const agreementGroups = new Map();
    const leagueGroups = new Map();
    // Premium ana seçimleri lig bazında ayrıca raporla; küçük örneklemleri eleme kararı için kullanma.
    const leaguePremiumPicks = new Map();
    const foldGroups = Array.from({length:3}, (_, index) => ({
      fold:index+1, startDate:null, endDate:null, matches:0,
      markets:Object.fromEntries(Object.keys(markets).map(k=>[k,makeBucket()]))
    }));
    const makeGroup = key => ({quality:key,markets:Object.fromEntries(Object.keys(markets).map(k=>[k,makeBucket()])),matches:0});
    const ensure = key => {
      if(!groups.has(key))groups.set(key,makeGroup(key));
      return groups.get(key);
    };
    const agreementBand = value => {
      if(!Number.isFinite(value))return "Bilinmiyor";
      if(value<.40)return "<0,40";
      if(value<.60)return "0,40–0,59";
      if(value<.70)return "0,60–0,69";
      if(value<.80)return "0,70–0,79";
      if(value<.85)return "0,80–0,84";
      if(value<.90)return "0,85–0,89";
      if(value<.95)return "0,90–0,94";
      if(value<.98)return "0,95–0,97";
      return "0,98–1,00";
    };
    const ensureAgreement = key => {
      if(!agreementGroups.has(key))agreementGroups.set(key,makeGroup(key));
      return agreementGroups.get(key);
    };
    const ensureLeague = key => {
      if(!leagueGroups.has(key))leagueGroups.set(key,makeGroup(key));
      return leagueGroups.get(key);
    };
    const update = (bucket,p,y) => {
      if(!Number.isFinite(p)||p<0||p>1||![0,1].includes(y))return;
      bucket.n++;bucket.correct+=((p>=.5)===Boolean(y))?1:0;
      bucket.brier+=(p-y)**2;
      bucket.logLoss-=Math.log(Math.max(1e-9,Math.min(1-1e-9,y?p:1-p)));
      bucket.probability+=p;bucket.actual+=y;
      for(const threshold of bucket.thresholds)if(p>=threshold.min){threshold.n++;threshold.correct+=y?1:0;threshold.brier+=(p-y)**2;threshold.probability+=p;threshold.actual+=y;}
    };
    const outcome=(h,a)=>h>a?"1":h<a?"2":"X";
    for(let i=0;i<test.length;i++){
      const m=test[i];
      const fold=foldGroups[Math.min(2,Math.floor(i*3/test.length))];
      let t;
      try{t=predictFootball(m)}catch{continue}
      if(!t)continue;
      fold.startDate ??= m.date;
      fold.endDate=m.date;
      fold.matches++;
      const quality=t.fallbackModel?"Yedek":(t.quality||"Bilinmiyor");
      if(!t.fallbackModel&&quality==="İyi"&&Number(t.homeSamples)>=5&&Number(t.awaySamples)>=5){
        const picks=typeof footballPickCandidates==="function"?footballPickCandidates(t):[];
        const pick=picks[0];
        const noBttsPick=picks.filter(x=>x.key!=="btts")[0]||null;
        const scorePick=(candidate,target)=>{
          if(!candidate)return;
          const fh=Number(m.ft_home),fa=Number(m.ft_away);
          const htOk=m.ht_home!==null&&m.ht_home!==undefined&&m.ht_home!==""&&m.ht_away!==null&&m.ht_away!==""&&Number.isFinite(Number(m.ht_home))&&Number.isFinite(Number(m.ht_away))&&fh>=Number(m.ht_home)&&fa>=Number(m.ht_away);
          const hh=Number(m.ht_home),ha=Number(m.ht_away),sh=fh-hh,sa=fa-ha;
          const outcomes={result:candidate.label==="1"?(fh>fa?1:0):candidate.label==="X"?(fh===fa?1:0):(fh<fa?1:0),over25:fh+fa>=3?1:0,over35:fh+fa>=4?1:0,six:fh+fa>=6?1:0,btts:fh>0&&fa>0?1:0,firstOver15:htOk&&hh+ha>=2?1:0,first:htOk&&hh>0&&ha>0?1:0,second:htOk&&sh>0&&sa>0?1:0};
          if(outcomes[candidate.key]===undefined||(["firstOver15","first","second"].includes(candidate.key)&&!htOk))return;
          const y=candidate.key==="btts"&&/Yok/i.test(candidate.label)?1-outcomes[candidate.key]:outcomes[candidate.key],p=Number(candidate.prob);
          if(!Number.isFinite(p)||p<0||p>1)return;
          target.matches++;target.correct+=((p>=.5)===(y===1))?1:0;target.brier+=(p-y)**2;target.meanProbability+=p;
          target.markets[candidate.key]??={n:0,correct:0,brier:0,probability:0,label:candidate.label};
          const b=target.markets[candidate.key];b.n++;b.correct+=((p>=.5)===(y===1))?1:0;b.brier+=(p-y)**2;b.probability+=p;
        };
        scorePick(noBttsPick,noBttsMainPick);
        const canScorePick=(candidate,match)=>{
          if(!candidate)return false;
          const fh=Number(match.ft_home),fa=Number(match.ft_away);
          const htOk=match.ht_home!==null&&match.ht_home!==undefined&&match.ht_home!==""&&match.ht_away!==null&&match.ht_away!==""&&Number.isFinite(Number(match.ht_home))&&Number.isFinite(Number(match.ht_away))&&fh>=Number(match.ht_home)&&fa>=Number(match.ht_away);
          const validKeys=["result","over25","over35","six","btts","firstOver15","first","second"];
          return validKeys.includes(candidate.key)&&(!["firstOver15","first","second"].includes(candidate.key)||htOk)&&Number.isFinite(Number(candidate.prob))&&Number(candidate.prob)>=0&&Number(candidate.prob)<=1;
        };
        if(pick&&noBttsPick&&canScorePick(pick,m)&&canScorePick(noBttsPick,m)){
          scorePick(pick,pairedBaseline);
          scorePick(noBttsPick,pairedWithoutBtts);
          const pairedFold=pairedFolds[Math.min(2,Math.floor(i*3/test.length))];
          scorePick(pick,pairedFold.baseline);
          scorePick(noBttsPick,pairedFold.withoutBtts);
        }
        if(pick){
          let actual=null;
          const fh=Number(m.ft_home),fa=Number(m.ft_away);
          const htOk=m.ht_home!==null&&m.ht_home!==undefined&&m.ht_home!==""&&m.ht_away!==null&&m.ht_away!==""&&Number.isFinite(Number(m.ht_home))&&Number.isFinite(Number(m.ht_away))&&fh>=Number(m.ht_home)&&fa>=Number(m.ht_away);
          const hh=Number(m.ht_home),ha=Number(m.ht_away);
          const secondHome=fh-hh,secondAway=fa-ha;
          const outcomeByKey={
            result:pick.label==="1"?(fh>fa?1:0):pick.label==="X"?(fh===fa?1:0):(fh<fa?1:0),
            over25:fh+fa>=3?1:0,over35:fh+fa>=4?1:0,six:fh+fa>=6?1:0,
            btts:fh>0&&fa>0?1:0,
            firstOver15:htOk&&hh+ha>=2?1:0,
            first:htOk&&hh>0&&ha>0?1:0,
            second:htOk&&secondHome>0&&secondAway>0?1:0
          };
          const y=outcomeByKey[pick.key];
          const isBttsNo=pick.key==="btts"&&/Yok/i.test(pick.label);
          if(y!==undefined&&(pick.key!=="firstOver15"&&pick.key!=="first"&&pick.key!=="second"||htOk)){
            const actualPick=isBttsNo?1-y:y,p=Number(pick.prob);
            if(Number.isFinite(p)&&p>=0&&p<=1){
              premiumMainPick.matches++;
              premiumMainPick.correct+=((p>=.5)===(actualPick===1))?1:0;
              premiumMainPick.brier+=(p-actualPick)**2;
              premiumMainPick.meanProbability+=p;
              const calibrationBucket=premiumMainPick.calibrationBuckets.find(bucket=>p>=bucket.min&&p<bucket.max);
              if(calibrationBucket){calibrationBucket.n++;calibrationBucket.actual+=actualPick;calibrationBucket.probability+=p;calibrationBucket.brier+=(p-actualPick)**2;}
              for(const band of premiumMainPick.probabilityBands)if(p>=band.min){band.n++;band.correct+=((p>=.5)===(actualPick===1))?1:0;band.brier+=(p-actualPick)**2;band.probability+=p;}
              const foldPick=premiumMainPick.folds[Math.min(2,Math.floor(i*3/test.length))];foldPick.n++;foldPick.correct+=((p>=.5)===(actualPick===1))?1:0;foldPick.brier+=(p-actualPick)**2;foldPick.probability+=p;
              for(const band of foldPick.bands)if(p>=band.min){band.n++;band.correct+=((p>=.5)===(actualPick===1))?1:0;band.brier+=(p-actualPick)**2;band.probability+=p;}
              const mk=pick.key;
              premiumMainPick.marketBands[mk]??={label:pick.label,bands:[.60,.65,.70,.75,.80].map(min=>({min,n:0,correct:0,brier:0,probability:0})),calibrationBuckets:[[0,.50],[.50,.60],[.60,.70],[.70,.80],[.80,.90],[.90,1.000001]].map(([min,max])=>({min,max,n:0,actual:0,probability:0,brier:0})),folds:Array.from({length:3},(_,index)=>({fold:index+1,n:0,actual:0,probability:0,brier:0}))};
              const marketFold=premiumMainPick.marketBands[mk].folds[Math.min(2,Math.floor(i*3/test.length))];
              marketFold.n++;marketFold.actual+=actualPick;marketFold.probability+=p;marketFold.brier+=(p-actualPick)**2;
              const marketCalibrationBucket=premiumMainPick.marketBands[mk].calibrationBuckets.find(bucket=>p>=bucket.min&&p<bucket.max);
              if(marketCalibrationBucket){marketCalibrationBucket.n++;marketCalibrationBucket.actual+=actualPick;marketCalibrationBucket.probability+=p;marketCalibrationBucket.brier+=(p-actualPick)**2;}
              for(const band of premiumMainPick.marketBands[mk].bands)if(p>=band.min){band.n++;band.correct+=((p>=.5)===(actualPick===1))?1:0;band.brier+=(p-actualPick)**2;band.probability+=p;}
              premiumMainPick.markets[mk]??={n:0,correct:0,brier:0,probability:0,actual:0,label:pick.label};
              const b=premiumMainPick.markets[mk];b.n++;b.correct+=((p>=.5)===(actualPick===1))?1:0;b.brier+=(p-actualPick)**2;b.probability+=p;b.actual+=actualPick;
              const leagueLabelForPick=typeof finishedMatchesLeagueName==="function"?finishedMatchesLeagueName(m):String(m.league||m.league_name||m.competition||"Lig bilgisi yok");
              const leagueIdForPick=String(m.league_id||m.leagueId||"BILINMIYOR");
              const countryForPick=typeof countryInfo==="function"?countryInfo(m):{name:"Bilinmiyor"};
              const leaguePickKey=leagueIdForPick+" | "+leagueLabelForPick;
              if(!leaguePremiumPicks.has(leaguePickKey))leaguePremiumPicks.set(leaguePickKey,{leagueId:leagueIdForPick,league:leagueLabelForPick,country:countryForPick.name,n:0,correct:0,brier:0,probability:0,actual:0,folds:Array.from({length:3},(_,index)=>({fold:index+1,n:0,correct:0,brier:0,probability:0,actual:0})),markets:{}});
              const lp=leaguePremiumPicks.get(leaguePickKey);
              lp.n++;lp.correct+=((p>=.5)===(actualPick===1))?1:0;lp.brier+=(p-actualPick)**2;lp.probability+=p;lp.actual+=actualPick;
              const leagueFold=lp.folds[Math.min(2,Math.floor(i*3/test.length))];
              leagueFold.n++;leagueFold.correct+=((p>=.5)===(actualPick===1))?1:0;leagueFold.brier+=(p-actualPick)**2;leagueFold.probability+=p;leagueFold.actual+=actualPick;
              lp.markets[mk]??={n:0,correct:0,brier:0,probability:0,actual:0,label:pick.label};
              const lpm=lp.markets[mk];lpm.n++;lpm.correct+=((p>=.5)===(actualPick===1))?1:0;lpm.brier+=(p-actualPick)**2;lpm.probability+=p;lpm.actual+=actualPick;
            }
          }
        }
      }
      const group=ensure(quality);group.matches++;
      const agreementKey=agreementBand(Number(t.marketAgreement));
      const agreementGroup=ensureAgreement(agreementKey);agreementGroup.matches++;
      const leagueLabel=typeof finishedMatchesLeagueName==="function"?finishedMatchesLeagueName(m):String(m.league||m.league_name||m.competition||"Lig bilgisi yok");
      const leagueKey=String(m.league_id||m.leagueId||"BILINMIYOR")+" | "+leagueLabel;
      const leagueGroup=ensureLeague(leagueKey);leagueGroup.quality=leagueLabel;leagueGroup.matches++;
      const h=Number(m.ft_home),a=Number(m.ft_away),goals=h+a;
      const htValid=m.ht_home!==null&&m.ht_home!==undefined&&m.ht_home!==""&&m.ht_away!==null&&m.ht_away!==""&&Number.isFinite(Number(m.ht_home))&&Number.isFinite(Number(m.ht_away))&&h>=Number(m.ht_home)&&a>=Number(m.ht_away);
      const pOver45=predictionOverProbability(Number(t.expectedHome),Number(t.expectedAway),5);
      const pUnder15=1-predictionOverProbability(Number(t.expectedHome),Number(t.expectedAway),2);
      const items=[
        ["result1",t.one,h>a?1:0],["resultX",t.draw,h===a?1:0],["result2",t.two,h<a?1:0],
        ["under15",pUnder15,goals<=1?1:0],["btts",t.btts,h>0&&a>0?1:0],
        ["over25",t.over25,goals>=3?1:0],["over35",t.over35,goals>=4?1:0],
        ["over45",pOver45,goals>=5?1:0],["six",t.six,goals>=6?1:0],
        ["homeGoal",1-Math.exp(-Number(t.expectedHome)),h>=1?1:0],
        ["awayGoal",1-Math.exp(-Number(t.expectedAway)),a>=1?1:0]
      ];
      if(htValid){
        const hh=Number(m.ht_home),ha=Number(m.ht_away),sh=h-hh,sa=a-ha;
        items.push(["firstOver15",t.firstOver15,hh+ha>=2?1:0]);
        items.push(["firstBtts",t.first,hh>0&&ha>0?1:0]);
        items.push(["secondBtts",t.second,sh>0&&sa>0?1:0]);
      }
      for(const [key,p,y] of items){
        update(group.markets[key],Number(p),y);
        update(agreementGroup.markets[key],Number(p),y);
        update(fold.markets[key],Number(p),y);
        update(leagueGroup.markets[key],Number(p),y);
      }
      if(i%25===0 || i===test.length-1) console.log(`Kör test ilerleme: ${i+1}/${test.length} maç`);
      if(i%10===9)await new Promise(resolve=>setTimeout(resolve,0));
    }
    const calibrationStatus=(n,gap)=>n<30?"ÖRNEKLEM YETERSİZ":gap>10?"AŞIRI İYİMSER":gap>5?"DİKKAT":"DENGELİ";
    const calibrationStatusCases=[
      {n:29,gap:30,expected:"ÖRNEKLEM YETERSİZ"},
      {n:30,gap:10.01,expected:"AŞIRI İYİMSER"},
      {n:30,gap:10,expected:"DİKKAT"},
      {n:30,gap:5.01,expected:"DİKKAT"},
      {n:30,gap:5,expected:"DENGELİ"},
      {n:100,gap:-2,expected:"DENGELİ"}
    ];
    for(const testCase of calibrationStatusCases){
      const actual=calibrationStatus(testCase.n,testCase.gap);
      if(actual!==testCase.expected)throw new Error("Kalibrasyon eşik testi başarısız: "+JSON.stringify({...testCase,actual}));
    }
    const assessCalibrationTrend=folds=>{
      const eligible=folds.filter(fold=>fold.n>=30);
      const overconfident=eligible.filter(fold=>(fold.probability-fold.actual)/fold.n*100>5).length;
      return eligible.length<2?"YETERSİZ DÖNEM VERİSİ":overconfident>=2?"SÜREKLİ AŞIRI İYİMSERLİK":overconfident===1?"DÖNEMSEL AŞIRI İYİMSERLİK":"BELİRGİN AŞIRI İYİMSERLİK YOK";
    };
    const trendCases=[
      {folds:[{n:20,probability:18,actual:8},{n:40,probability:30,actual:20}],expected:"YETERSİZ DÖNEM VERİSİ"},
      {folds:[{n:40,probability:32,actual:20},{n:50,probability:40,actual:25},{n:20,probability:18,actual:8}],expected:"SÜREKLİ AŞIRI İYİMSERLİK"},
      {folds:[{n:40,probability:32,actual:20},{n:50,probability:30,actual:28},{n:20,probability:18,actual:8}],expected:"DÖNEMSEL AŞIRI İYİMSERLİK"},
      {folds:[{n:40,probability:22,actual:20},{n:50,probability:27.5,actual:25},{n:20,probability:18,actual:8}],expected:"BELİRGİN AŞIRI İYİMSERLİK YOK"}
    ];
    for(const testCase of trendCases){
      const actual=assessCalibrationTrend(testCase.folds);
      if(actual!==testCase.expected)throw new Error("Market dönem eğilimi testi başarısız: "+JSON.stringify({...testCase,actual}));
    }
    const wilson95=(correct,n)=>{
      if(!n)return null;
      const z=1.96,phat=correct/n,den=1+z*z/n;
      const center=(phat+z*z/(2*n))/den;
      const margin=z*Math.sqrt((phat*(1-phat)+z*z/(4*n))/n)/den;
      return {lower:Number(((center-margin)*100).toFixed(2)),upper:Number(((center+margin)*100).toFixed(2))};
    };
    const finishBucket=b=>({
      n:b.n,
      hitRate:b.n?Number((b.correct/b.n*100).toFixed(2)):null,
      brier:b.n?Number((b.brier/b.n).toFixed(4)):null,
      logLoss:b.n?Number((b.logLoss/b.n).toFixed(4)):null,
      meanProbability:b.n?Number((b.probability/b.n*100).toFixed(2)):null,
      actualRate:b.n?Number((b.actual/b.n*100).toFixed(2)):null,
      calibrationGap:b.n?Number(((b.probability-b.actual)/b.n*100).toFixed(2)):null,
      thresholds:b.thresholds.map(x=>({minProbability:x.min,n:x.n,precision:x.n?Number((x.actual/x.n*100).toFixed(2)):null,brier:x.n?Number((x.brier/x.n).toFixed(4)):null,meanProbability:x.n?Number((x.probability/x.n*100).toFixed(2)):null,actualRate:x.n?Number((x.actual/x.n*100).toFixed(2)):null,calibrationGap:x.n?Number(((x.probability-x.actual)/x.n*100).toFixed(2)):null,confidence:x.n<30?"Yetersiz örneklem":x.n<60?"Ön değerlendirme":"Daha güçlü örneklem"}))
    });
    const marketBandReports=Object.fromEntries(Object.entries(premiumMainPick.marketBands).map(([key,market])=>{
      const folds=market.folds.map(fold=>({
        fold:fold.fold,n:fold.n,
        actualRate:fold.n?Number((fold.actual/fold.n*100).toFixed(2)):null,
        meanProbability:fold.n?Number((fold.probability/fold.n*100).toFixed(2)):null,
        calibrationGap:fold.n?Number(((fold.probability-fold.actual)/fold.n*100).toFixed(2)):null,
        calibrationStatus:calibrationStatus(fold.n,(fold.probability-fold.actual)/Math.max(1,fold.n)*100),
        brier:fold.n?Number((fold.brier/fold.n).toFixed(4)):null
      }));
      const trendAssessment=assessCalibrationTrend(market.folds);
      const bands=market.bands.map(bucket=>({minProbability:bucket.min,n:bucket.n,hitRate:bucket.n?Number((bucket.correct/bucket.n*100).toFixed(2)):null,brier:bucket.n?Number((bucket.brier/bucket.n).toFixed(4)):null,meanProbability:bucket.n?Number((bucket.probability/bucket.n*100).toFixed(2)):null}));
      const calibrationBuckets=market.calibrationBuckets.map(bucket=>({
        range:bucket.min===0?"0–50%":bucket.max>1?"90–100%":Math.round(bucket.min*100)+"–"+Math.round(bucket.max*100)+"%",
        n:bucket.n,actualRate:bucket.n?Number((bucket.actual/bucket.n*100).toFixed(2)):null,
        meanProbability:bucket.n?Number((bucket.probability/bucket.n*100).toFixed(2)):null,
        calibrationGap:bucket.n?Number(((bucket.probability-bucket.actual)/bucket.n*100).toFixed(2)):null,
        calibrationStatus:calibrationStatus(bucket.n,(bucket.probability-bucket.actual)/Math.max(1,bucket.n)*100),
        brier:bucket.n?Number((bucket.brier/bucket.n).toFixed(4)):null,wilson95:wilson95(bucket.actual,bucket.n)
      }));
      return [key,{label:market.label,bands,calibrationBuckets,folds,trendAssessment}];
    }));
    return {
      schemaVersion:1,appVersion:APP_VERSION,historyUpdated:HISTORY_DATA_UPDATED,
      diagnostics,totalValidHistory:all.length,testStartDate:test[0]?.date||null,testEndDate:test.at(-1)?.date||null,
      testedMatches:test.length,method:"Kronolojik kör test: son %25 zaman diliminden en fazla 3.000 maç, tüm döneme eşit aralıklı örnekleme; her maç yalnızca maç tarihinden önceki geçmişle tahmin edildi.",
      groups:[...groups.values()].map(g=>({quality:g.quality,matches:g.matches,markets:Object.fromEntries(Object.entries(g.markets).map(([k,v])=>[k,finishBucket(v)]))})),
      marketAgreementGroups:[...agreementGroups.values()].map(g=>({agreementBand:g.quality,matches:g.matches,markets:Object.fromEntries(Object.entries(g.markets).map(([k,v])=>[k,finishBucket(v)]))})),
      leagueGroups:[...leagueGroups.values()].map(g=>({league:g.quality,matches:g.matches,markets:Object.fromEntries(Object.entries(g.markets).map(([k,v])=>[k,finishBucket(v)]))})).sort((a,b)=>b.matches-a.matches),
      leaguePremiumMainPicks:[...leaguePremiumPicks.values()].map(g=>({leagueId:g.leagueId,league:g.league,country:g.country,n:g.n,hitRate:Number((g.correct/g.n*100).toFixed(2)),wilson95:wilson95(g.correct,g.n),brier:Number((g.brier/g.n).toFixed(4)),meanProbability:Number((g.probability/g.n*100).toFixed(2)),actualRate:Number((g.actual/g.n*100).toFixed(2)),calibrationGap:Number(((g.probability-g.actual)/g.n*100).toFixed(2)),confidence:g.n<10?"Yetersiz örneklem":g.n<30?"Ön değerlendirme":g.n<60?"Orta örneklem":"Daha güçlü örneklem",folds:g.folds.map(f=>({fold:f.fold,n:f.n,hitRate:f.n?Number((f.correct/f.n*100).toFixed(2)):null,brier:f.n?Number((f.brier/f.n).toFixed(4)):null,meanProbability:f.n?Number((f.probability/f.n*100).toFixed(2)):null,actualRate:f.n?Number((f.actual/f.n*100).toFixed(2)):null,calibrationGap:f.n?Number(((f.probability-f.actual)/f.n*100).toFixed(2)):null})),markets:Object.fromEntries(Object.entries(g.markets).map(([k,b])=>[k,{label:b.label,n:b.n,hitRate:Number((b.correct/b.n*100).toFixed(2)),wilson95:wilson95(b.correct,b.n),brier:Number((b.brier/b.n).toFixed(4)),meanProbability:Number((b.probability/b.n*100).toFixed(2)),actualRate:Number((b.actual/b.n*100).toFixed(2)),calibrationGap:Number(((b.probability-b.actual)/b.n*100).toFixed(2))}]))})).sort((a,b)=>b.n-a.n),
      chronologicalFolds:foldGroups.map(f=>({fold:f.fold,startDate:f.startDate,endDate:f.endDate,matches:f.matches,markets:Object.fromEntries(Object.entries(f.markets).map(([k,v])=>[k,finishBucket(v)]))})),
      premiumMainPick:{
        method:"Maç başına tek model adayı; yalnızca fallback olmayan, kalite İyi ve ev/deplasman örneklemi en az 5 olan maçlar. Tarihsel İddaa oranı arşivi olmadığı için resmî oran eşleşmesi bu testte yeniden oynatılmamıştır.",
        matches:premiumMainPick.matches,
        hitRate:premiumMainPick.matches?Number((premiumMainPick.correct/premiumMainPick.matches*100).toFixed(2)):null,
        wilson95:wilson95(premiumMainPick.correct,premiumMainPick.matches),
        brier:premiumMainPick.matches?Number((premiumMainPick.brier/premiumMainPick.matches).toFixed(4)):null,
        meanProbability:premiumMainPick.matches?Number((premiumMainPick.meanProbability/premiumMainPick.matches*100).toFixed(2)):null,
        markets:Object.fromEntries(Object.entries(premiumMainPick.markets).map(([k,b])=>[k,{label:b.label,n:b.n,precision:Number((b.actual/b.n*100).toFixed(2)),hitRate:Number((b.correct/b.n*100).toFixed(2)),wilson95:wilson95(b.correct,b.n),brier:Number((b.brier/b.n).toFixed(4)),meanProbability:Number((b.probability/b.n*100).toFixed(2))}])),
        probabilityBands:premiumMainPick.probabilityBands.map(b=>({minProbability:b.min,n:b.n,hitRate:b.n?Number((b.correct/b.n*100).toFixed(2)):null,wilson95:wilson95(b.correct,b.n),brier:b.n?Number((b.brier/b.n).toFixed(4)):null,meanProbability:b.n?Number((b.probability/b.n*100).toFixed(2)):null})),
        calibrationBuckets:premiumMainPick.calibrationBuckets.map(b=>({range:b.min===0?"0–50%":(b.max>1?"90–100%":Math.round(b.min*100)+"–"+Math.round(b.max*100)+"%"),minProbability:b.min,maxProbability:b.max>1?1:b.max,n:b.n,actualRate:b.n?Number((b.actual/b.n*100).toFixed(2)):null,meanProbability:b.n?Number((b.probability/b.n*100).toFixed(2)):null,calibrationGap:b.n?Number(((b.probability-b.actual)/b.n*100).toFixed(2)):null,calibrationStatus:calibrationStatus(b.n,(b.probability-b.actual)/b.n*100),brier:b.n?Number((b.brier/b.n).toFixed(4)):null,wilson95:wilson95(b.actual,b.n)})),
        chronologicalFolds:premiumMainPick.folds.map(b=>({fold:b.fold,n:b.n,hitRate:b.n?Number((b.correct/b.n*100).toFixed(2)):null,brier:b.n?Number((b.brier/b.n).toFixed(4)):null,meanProbability:b.n?Number((b.probability/b.n*100).toFixed(2)):null,bands:b.bands.map(x=>({minProbability:x.min,n:x.n,hitRate:x.n?Number((x.correct/x.n*100).toFixed(2)):null,wilson95:wilson95(x.correct,x.n),brier:x.n?Number((x.brier/x.n).toFixed(4)):null,meanProbability:x.n?Number((x.probability/x.n*100).toFixed(2)):null}))})),
        marketBands:marketBandReports
      },
      counterfactualWithoutBtts:{
        method:"Aynı geçmiş maçlar ve aynı aday eşikleri; yalnızca KG Var/KG Yok otomatik ana seçim listesinden çıkarılarak en yüksek kalan aday seçildi. Canlı kod değişikliği değildir.",
        matches:noBttsMainPick.matches,
        hitRate:noBttsMainPick.matches?Number((noBttsMainPick.correct/noBttsMainPick.matches*100).toFixed(2)):null,
        brier:noBttsMainPick.matches?Number((noBttsMainPick.brier/noBttsMainPick.matches).toFixed(4)):null,
        meanProbability:noBttsMainPick.matches?Number((noBttsMainPick.meanProbability/noBttsMainPick.matches*100).toFixed(2)):null,
        markets:Object.fromEntries(Object.entries(noBttsMainPick.markets).map(([k,b])=>[k,{label:b.label,n:b.n,hitRate:Number((b.correct/b.n*100).toFixed(2)),brier:Number((b.brier/b.n).toFixed(4)),meanProbability:Number((b.probability/b.n*100).toFixed(2))}]))
      },
      pairedComparison:{
        method:"Yalnızca hem mevcut sistemin hem KG'siz sistemin geçerli tahmin üretebildiği aynı maçlar; bire bir karşılaştırma.",
        matches:Math.min(pairedBaseline.matches,pairedWithoutBtts.matches),
        baseline:{
          matches:pairedBaseline.matches,
          hitRate:pairedBaseline.matches?Number((pairedBaseline.correct/pairedBaseline.matches*100).toFixed(2)):null,
          brier:pairedBaseline.matches?Number((pairedBaseline.brier/pairedBaseline.matches).toFixed(4)):null,
          meanProbability:pairedBaseline.matches?Number((pairedBaseline.meanProbability/pairedBaseline.matches*100).toFixed(2)):null
        },
        withoutBtts:{
          matches:pairedWithoutBtts.matches,
          hitRate:pairedWithoutBtts.matches?Number((pairedWithoutBtts.correct/pairedWithoutBtts.matches*100).toFixed(2)):null,
          brier:pairedWithoutBtts.matches?Number((pairedWithoutBtts.brier/pairedWithoutBtts.matches).toFixed(4)):null,
          meanProbability:pairedWithoutBtts.matches?Number((pairedWithoutBtts.meanProbability/pairedWithoutBtts.matches*100).toFixed(2)):null
        },
        chronologicalFolds:pairedFolds.map(f=>({
          fold:f.fold,
          baseline:{matches:f.baseline.matches,hitRate:f.baseline.matches?Number((f.baseline.correct/f.baseline.matches*100).toFixed(2)):null,brier:f.baseline.matches?Number((f.baseline.brier/f.baseline.matches).toFixed(4)):null},
          withoutBtts:{matches:f.withoutBtts.matches,hitRate:f.withoutBtts.matches?Number((f.withoutBtts.correct/f.withoutBtts.matches*100).toFixed(2)):null,brier:f.withoutBtts.matches?Number((f.withoutBtts.brier/f.withoutBtts.matches).toFixed(4)):null}
        }))
      }
    };
  });
  if (!report.testedMatches || !report.groups.length) {
    throw new Error("Kronolojik kör test geçerli maç bulamadı; boş test başarılı sayılmayacak.");
  }
  // Kalibrasyon uyarılarının hem genel hem market bazında eksiksiz üretildiğini doğrula.
  const validCalibrationStatuses = new Set(["ÖRNEKLEM YETERSİZ","AŞIRI İYİMSER","DİKKAT","DENGELİ"]);
  const summarizeCalibration = buckets => {
    const summary = { total: buckets.length, "ÖRNEKLEM YETERSİZ":0, "AŞIRI İYİMSER":0, "DİKKAT":0, "DENGELİ":0 };
    for (const bucket of buckets) {
      if (!validCalibrationStatuses.has(bucket.calibrationStatus)) {
        throw new Error("Geçersiz kalibrasyon durumu: " + JSON.stringify(bucket));
      }
      summary[bucket.calibrationStatus]++;
    }
    return summary;
  };
  for (const [marketKey, market] of Object.entries(report.premiumMainPick.marketBands)) {
    const foldCount = market.folds.reduce((sum, fold) => sum + fold.n, 0);
    const marketCount = market.calibrationBuckets.reduce((sum, bucket) => sum + bucket.n, 0);
    if (foldCount !== marketCount) throw new Error("Market fold toplamı kalibrasyon toplamıyla uyuşmuyor: " + marketKey);
    if (!["YETERSİZ DÖNEM VERİSİ","SÜREKLİ AŞIRI İYİMSERLİK","DÖNEMSEL AŞIRI İYİMSERLİK","BELİRGİN AŞIRI İYİMSERLİK YOK"].includes((()=>{const eligible=market.folds.filter(fold=>fold.n>=30);const overconfident=eligible.filter(fold=>(fold.probability-fold.actual)/fold.n*100>5).length;return eligible.length<2?"YETERSİZ DÖNEM VERİSİ":overconfident>=2?"SÜREKLİ AŞIRI İYİMSERLİK":overconfident===1?"DÖNEMSEL AŞIRI İYİMSERLİK":"BELİRGİN AŞIRI İYİMSERLİK YOK";})())) throw new Error("Market dönem değerlendirmesi geçersiz: " + marketKey);
  }
  const overallCalibration = summarizeCalibration(report.premiumMainPick.calibrationBuckets);
  const marketCalibration = Object.fromEntries(Object.entries(report.premiumMainPick.marketBands).map(([key, market]) => {
    if (!Array.isArray(market.calibrationBuckets) || market.calibrationBuckets.length !== 6) {
      throw new Error("Market kalibrasyon aralıkları eksik: " + key);
    }
    return [key, summarizeCalibration(market.calibrationBuckets)];
  }));
  report.premiumMainPick.calibrationStatusSummary = { overall: overallCalibration, markets: marketCalibration };
  console.log("Kalibrasyon durum özeti:", JSON.stringify(report.premiumMainPick.calibrationStatusSummary));
  await writeFile("prediction-backtest-report.json",JSON.stringify(report,null,2),"utf8");
  console.log("Premium tahmin kör testi tamamlandı:",JSON.stringify({
    appVersion:report.appVersion,
    testedMatches:report.testedMatches,
    testStartDate:report.testStartDate,
    testEndDate:report.testEndDate,
    groups:report.groups.map(g=>({quality:g.quality,matches:g.matches}))
  },null,2));
  console.log(JSON.stringify(report,null,2));
} finally {
  await context.close();
  await browser.close();
}
