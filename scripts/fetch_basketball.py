#!/usr/bin/env python3
"""Server-side basketball schedule snapshot for YaPaYCiN."""
import concurrent.futures, json, os, sys, urllib.parse, urllib.request
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

ESPN="https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard"
EURO="https://api-live.euroleague.net/v2/competitions"
TR=ZoneInfo("Europe/Istanbul")
HEADERS={"Accept":"application/json","User-Agent":"Mozilla/5.0 (compatible; YaPaYCiN/1.0)"}

def get_json(url, timeout=25):
    req=urllib.request.Request(url,headers=HEADERS)
    with urllib.request.urlopen(req,timeout=timeout) as res:
        if res.status!=200: raise RuntimeError("HTTP "+str(res.status))
        return json.loads(res.read().decode("utf-8-sig"))

def local_date(value, fallback):
    if not value:return fallback,""
    try:
        dt=datetime.fromisoformat(str(value).replace("Z","+00:00"))
        if dt.tzinfo is None:dt=dt.replace(tzinfo=timezone.utc)
        dt=dt.astimezone(TR)
        return dt.date().isoformat(),dt.strftime("%H:%M")
    except Exception:return fallback,""

def nba_rows(payload, requested):
    out=[]
    for e in payload.get("events",[]) if isinstance(payload,dict) else []:
        comps=e.get("competitions") or []
        comp=comps[0] if comps else {}
        teams=comp.get("competitors") or []
        h=next((x for x in teams if x.get("homeAway")=="home"),None)
        a=next((x for x in teams if x.get("homeAway")=="away"),None)
        if not h or not a:continue
        d,t=local_date(e.get("date"),requested)
        st=(e.get("status") or {}).get("type") or (comp.get("status") or {}).get("type") or {}
        def score(x):
            try:return float(x.get("score")) if x.get("score") not in (None,"") else None
            except Exception:return None
        ht=h.get("team") or {};at=a.get("team") or {}
        out.append({"id":str(e.get("id") or ""),"date":d,"time":t,"home":ht.get("displayName") or ht.get("name") or "","away":at.get("displayName") or at.get("name") or "","homeId":str(ht.get("id") or ""),"awayId":str(at.get("id") or ""),"homeScore":score(h),"awayScore":score(a),"completed":st.get("completed") is True or st.get("state")=="post","state":st.get("state") or "","league":"NBA","source":"ESPN"})
    return [x for x in out if x["id"] and x["home"] and x["away"]]

def euro_rows(payload, league, season):
    out=[]
    for g in payload.get("data",[]) if isinstance(payload,dict) else []:
        l=g.get("local") or {};r=g.get("road") or {};lc=l.get("club") or {};rc=r.get("club") or {}
        home=str(lc.get("name") or lc.get("clubName") or g.get("local_club_name") or g.get("localClubName") or "").strip()
        away=str(rc.get("name") or rc.get("clubName") or g.get("road_club_name") or g.get("roadClubName") or "").strip()
        raw=str(g.get("localDate") or g.get("local_date") or g.get("date") or g.get("utcDate") or g.get("utc_date") or "").strip()
        d=raw[:10]
        if "/" in raw:
            p=raw.split("/")
            if len(p)==3 and len(p[2])==4:d=p[2]+"-"+p[1].zfill(2)+"-"+p[0].zfill(2)
        def score(v):
            try:return float(v) if v not in (None,"") else None
            except Exception:return None
        hs=score(l.get("score",g.get("local_score")));aws=score(r.get("score",g.get("road_score")))
        st=str(g.get("gameStatus") or g.get("game_status") or "").strip().lower()
        # The EuroLeague feed sometimes marks scheduled 0-0 games as "played".
        # Never treat an empty 0-0 scoreboard as a completed result.
        final_status=(
            st in ("result","finished","finish","final","ended","completed","played","post","ft")
            or any(word in st for word in ("finish","final","result","ended","completed"))
        )
        has_real_score=hs is not None and aws is not None and (hs>0 or aws>0)
        before_today=bool(d) and d < datetime.now(TR).date().isoformat()
        played=has_real_score and (g.get("played") is True or final_status or before_today)
        clock=str(g.get("hour") or g.get("localTime") or g.get("local_time") or "")
        if not clock and "T" in raw:clock=raw.split("T",1)[1][:5]
        code=str(g.get("gameCode") or g.get("game_code") or g.get("identifier") or g.get("id") or "")
        out.append({"id":f"{league}_{season}_{code}","date":d,"time":clock,"home":home,"away":away,"homeId":league+"_"+str(lc.get("code") or lc.get("clubCode") or g.get("local_club_code") or home),"awayId":league+"_"+str(rc.get("code") or rc.get("clubCode") or g.get("road_club_code") or away),"homeScore":hs,"awayScore":aws,"completed":played,"state":"post" if played else "pre","league":"EuroLeague" if league=="euroleague" else "EuroCup","source":"EuroLeague Basketball"})
    return [x for x in out if x["id"] and x["date"] and x["home"] and x["away"]]

def main():
    today=datetime.now(TR).date()
    days=[(today+timedelta(days=n)).isoformat() for n in range(-21,3)]
    nba={};errors=[]
    def fetch(day):
        q=urllib.parse.urlencode({"dates":day.replace("-",""),"limit":500,"region":"us","lang":"en"})
        return day,nba_rows(get_json(ESPN+"?"+q),day)
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        fs={pool.submit(fetch,d):d for d in days}
        for f in concurrent.futures.as_completed(fs):
            d=fs[f]
            try:k,v=f.result();nba[k]=v
            except Exception as e:errors.append({"source":"NBA/ESPN","date":d,"error":str(e)})
    start=today.year if today.month>=7 else today.year-1
    euro={}
    for league,code in (("euroleague","E"),("eurocup","U")):
        season=f"{code}{start}"
        url=f"{EURO}/{code}/seasons/{season}/games?limit=500&offset=0"
        try:
            payload=get_json(url,35)
            if not isinstance(payload,dict) or not isinstance(payload.get("data"),list):raise RuntimeError("Unexpected response shape")
            euro[league]=euro_rows(payload,league,season)
        except Exception as e:
            euro[league]=[];errors.append({"source":league,"error":str(e)})
    result={"updated_at":datetime.now(timezone.utc).isoformat(),"target_date":today.isoformat(),"nba":[x for d in sorted(nba) for x in nba[d]],"euroleague":euro.get("euroleague",[]),"eurocup":euro.get("eurocup",[]),"nba_days_ok":len(nba),"nba_days_failed":len(days)-len(nba),"source_errors":errors}
    with open("basketball.json.tmp","w",encoding="utf-8") as f:json.dump(result,f,ensure_ascii=False,separators=(",",":"))
    os.replace("basketball.json.tmp","basketball.json")
    print(f"NBA: {len(result['nba'])} maç; başarılı gün {len(nba)}/{len(days)}")
    print(f"EuroLeague: {len(result['euroleague'])} maç; EuroCup: {len(result['eurocup'])} maç")
    for e in errors[:25]:print("SOURCE_ERROR",json.dumps(e,ensure_ascii=False))
    print("basketball.json bytes:",os.path.getsize("basketball.json"))

if __name__=="__main__":
    try:main()
    except Exception as e:print("ERROR:",e,file=sys.stderr);sys.exit(1)
