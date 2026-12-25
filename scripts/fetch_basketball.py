#!/usr/bin/env python3
"""Server-side basketball schedules and results for YaPaYCiN."""
import concurrent.futures, json, os, re, sys, time, urllib.parse, urllib.request
from html.parser import HTMLParser
from html import unescape
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

ESPN_BASE="https://site.api.espn.com/apis/site/v2/sports/basketball"
EURO="https://api-live.euroleague.net/v2/competitions"
TR=ZoneInfo("Europe/Istanbul")
CN=ZoneInfo("Asia/Shanghai")
XINGYUN="https://xingyunzhibo.com/en/leagues/cba"
HEADERS={"Accept":"application/json","User-Agent":"Mozilla/5.0 (compatible; YaPaYCiN/1.0)"}
ESPN_LEAGUES={
 "nba":("nba","NBA"),"wnba":("wnba","WNBA"),"nbl":("nbl","Avustralya NBL"),
 "nbag":("nba-development","NBA G League"),"ncaam":("mens-college-basketball","NCAA Erkekler"),
 "ncaaw":("womens-college-basketball","NCAA Kadınlar"),
}

def get_json(url,timeout=25):
 req=urllib.request.Request(url,headers=HEADERS)
 with urllib.request.urlopen(req,timeout=timeout) as res:
  if res.status!=200:raise RuntimeError("HTTP "+str(res.status))
  return json.loads(res.read().decode("utf-8-sig"))

def local_date(value,fallback):
 if not value:return fallback,""
 try:
  dt=datetime.fromisoformat(str(value).replace("Z","+00:00"))
  if dt.tzinfo is None:dt=dt.replace(tzinfo=timezone.utc)
  dt=dt.astimezone(TR);return dt.date().isoformat(),dt.strftime("%H:%M")
 except Exception:return fallback,""

def number(value):
 try:return float(value) if value not in (None,"") else None
 except Exception:return None

def espn_rows(payload,requested,key,label):
 out=[]
 for e in payload.get("events",[]) if isinstance(payload,dict) else []:
  comps=e.get("competitions") or [];comp=comps[0] if comps else {}
  teams=comp.get("competitors") or []
  h=next((x for x in teams if x.get("homeAway")=="home"),None)
  a=next((x for x in teams if x.get("homeAway")=="away"),None)
  if not h or not a:continue
  d,t=local_date(e.get("date"),requested)
  st=(e.get("status") or {}).get("type") or (comp.get("status") or {}).get("type") or {}
  ht=h.get("team") or {};at=a.get("team") or {}
  out.append({"id":(str(e.get("id") or "") if key=="nba" else key+"_"+str(e.get("id") or "")),"date":d,"time":t,
   "home":ht.get("displayName") or ht.get("name") or "","away":at.get("displayName") or at.get("name") or "",
   "homeId":key+"_"+str(ht.get("id") or ""),"awayId":key+"_"+str(at.get("id") or ""),
   "homeScore":number(h.get("score")),"awayScore":number(a.get("score")),
   "completed":st.get("completed") is True or st.get("state")=="post","state":st.get("state") or "",
   "league":label,"source":"ESPN"})
 return [x for x in out if x["id"] and x["home"] and x["away"]]


class MatchLinkParser(HTMLParser):
 def __init__(self):
  super().__init__();self.rows=[];self.current=None
 def handle_starttag(self,tag,attrs):
  if tag=="a":
   attrs=dict(attrs);href=attrs.get("href","")
   if "/en/matches/" in href:self.current={"href":href,"text":attrs.get("aria-label") or attrs.get("title") or ""}
 def handle_data(self,data):
  if self.current is not None:self.current["text"]+=" "+data
 def handle_endtag(self,tag):
  if tag=="a" and self.current is not None:
   self.current["text"]=" ".join(self.current["text"].split());self.rows.append(self.current);self.current=None

def xingyun_rows(rows):
 out=[];date_re=re.compile(r"([A-Z][a-z]{2} \d{1,2}, \d{4}),?\s+(\d{1,2}:\d{2})")
 for item in rows:
  text=unescape(item.get("text",""));m=date_re.search(text)
  if not m:continue
  try:dt=datetime.strptime(m.group(1)+" "+m.group(2),"%b %d, %Y %H:%M").replace(tzinfo=CN).astimezone(TR)
  except Exception:continue
  rest=text[m.end():].strip()
  rest=re.sub(r"^(Chinese Basketball Association|CBA)\s*","",rest,flags=re.I)
  rest=re.sub(r"\s+(Match details|Take a look)$","",rest,flags=re.I).strip()
  status="pre"
  for word,state in (("In progress","in"),("Live now","in"),("Final","post"),("Finished","post"),("Upcoming","pre"),("Status updating","in"),("Postponed","postponed"),("Cancelled","cancelled")):
   if re.search(r"\b"+re.escape(word)+r"\b",rest,re.I):
    status=state;rest=re.sub(r"\s*"+re.escape(word)+r"\s*$","",rest,flags=re.I).strip();break
  home=away="";hs=aws=None
  score=re.match(r"^(.*?)\s+(\d{1,3})\s*:\s*(\d{1,3})\s+(.*)$",rest)
  if score:home=score.group(1).strip();hs=float(score.group(2));aws=float(score.group(3));away=score.group(4).strip()
  else:
   pair=re.split(r"\s+[—–-]\s+",rest,maxsplit=1)
   if len(pair)==2:home,away=pair[0].strip(),pair[1].strip()
  home=re.sub(r"\s+(Final|In progress|Live now|Upcoming|Status updating|Postponed|Cancelled)$","",home,flags=re.I).strip()
  away=re.sub(r"\s+(Final|In progress|Live now|Upcoming|Status updating|Postponed|Cancelled)$","",away,flags=re.I).strip()
  if not home or not away:continue
  completed=status=="post" and hs is not None and aws is not None
  slug=item.get("href","").rstrip("/").split("/")[-1]
  out.append({"id":"cba_"+slug,"date":dt.date().isoformat(),"time":dt.strftime("%H:%M"),"home":home,"away":away,
   "homeId":"cba_"+home.lower(),"awayId":"cba_"+away.lower(),"homeScore":hs,"awayScore":aws,
   "completed":completed,"state":status,"league":"Çin CBA","source":"Xingyun Live"})
 return out

def fetch_cba_xingyun():
 all_rows={};errors=[]
 for page in range(1,10):
  url=XINGYUN+("?page="+str(page) if page>1 else "")
  try:
   req=urllib.request.Request(url,headers={**HEADERS,"Accept":"text/html,application/xhtml+xml"})
   with urllib.request.urlopen(req,timeout=25) as res:
    if res.status!=200:raise RuntimeError("HTTP "+str(res.status))
    body=res.read().decode("utf-8","replace")
   parser=MatchLinkParser();parser.feed(body);rows=xingyun_rows(parser.rows)
   for row in rows:all_rows[row["id"]]=row
   print(f"Xingyun CBA page {page}: {len(rows)} kayıt")
   if not rows:break
   time.sleep(0.4)
  except Exception as e:
   errors.append({"source":"cba","page":page,"error":str(e)});print("XINGYUN_CBA_ERROR",page,str(e));break
 return list(all_rows.values()),errors

def euro_rows(payload,league,season):
 out=[]
 for g in payload.get("data",[]) if isinstance(payload,dict) else []:
  l=g.get("local") or {};r=g.get("road") or {};lc=l.get("club") or {};rc=r.get("club") or {}
  home=str(lc.get("name") or lc.get("clubName") or g.get("local_club_name") or g.get("localClubName") or "").strip()
  away=str(rc.get("name") or rc.get("clubName") or g.get("road_club_name") or g.get("roadClubName") or "").strip()
  raw=str(g.get("localDate") or g.get("local_date") or g.get("date") or g.get("utcDate") or g.get("utc_date") or "").strip();d=raw[:10]
  if "/" in raw:
   p=raw.split("/")
   if len(p)==3 and len(p[2])==4:d=p[2]+"-"+p[1].zfill(2)+"-"+p[0].zfill(2)
  hs=number(l.get("score",g.get("local_score")));aws=number(r.get("score",g.get("road_score")))
  st=str(g.get("gameStatus") or g.get("game_status") or "").strip().lower()
  final_status=st in ("result","finished","finish","final","ended","completed","played","post","ft") or any(w in st for w in ("finish","final","result","ended","completed"))
  has_score=hs is not None and aws is not None and (hs>0 or aws>0)
  played=has_score and (g.get("played") is True or final_status or (bool(d) and d<datetime.now(TR).date().isoformat()))
  clock=str(g.get("hour") or g.get("localTime") or g.get("local_time") or "")
  if not clock and "T" in raw:clock=raw.split("T",1)[1][:5]
  code=str(g.get("gameCode") or g.get("game_code") or g.get("identifier") or g.get("id") or "")
  label="EuroLeague" if league=="euroleague" else "EuroCup"
  out.append({"id":f"{league}_{season}_{code}","date":d,"time":clock,"home":home,"away":away,
   "homeId":league+"_"+str(lc.get("code") or lc.get("clubCode") or g.get("local_club_code") or home),
   "awayId":league+"_"+str(rc.get("code") or rc.get("clubCode") or g.get("road_club_code") or away),
   "homeScore":hs,"awayScore":aws,"completed":played,"state":"post" if played else "pre","league":label,"source":"EuroLeague Basketball"})
 return [x for x in out if x["id"] and x["date"] and x["home"] and x["away"]]

def merge_rows(old_rows,fresh_rows,refresh_dates,today):
 kept=[]
 for x in old_rows:
  if not isinstance(x,dict) or x.get("date") in refresh_dates:continue
  try:d=datetime.strptime(x.get("date",""),"%Y-%m-%d").date()
  except Exception:continue
  if today-timedelta(days=60)<=d<=today+timedelta(days=3):
   row=dict(x)
   if row.get("league")=="NBA" and str(row.get("id","")).startswith("nba_"):row["id"]=str(row["id"])[4:]
   kept.append(row)
 by_id={x["id"]:x for x in kept if x.get("id")}
 for x in fresh_rows:
  if x.get("id"):by_id[x["id"]]=x
 return sorted(by_id.values(),key=lambda x:(x.get("date",""),x.get("time",""),x.get("home","")))

def main():
 today=datetime.now(TR).date();today_s=today.isoformat()
 days=[(today+timedelta(days=n)).isoformat() for n in range(-21,3)]
 try:
  with open("basketball.json","r",encoding="utf-8") as f:old=json.load(f)
 except Exception:old={}
 if not isinstance(old,dict):old={}
 initialized=old.get("sources_initialized",{}) if isinstance(old.get("sources_initialized"),dict) else {}
 errors=[];source_days_ok={};source_days_failed={};all_data={}
 jobs=[]
 for key,(slug,label) in ESPN_LEAGUES.items():
  refresh=days if not initialized.get(key) else days[-3:]
  source_days_ok[key]=0;source_days_failed[key]=0
  for day in refresh:jobs.append((key,slug,label,day))
 def fetch_espn(job):
  key,slug,label,day=job
  params={"dates":day.replace("-",""),"limit":400 if slug in ("mens-college-basketball","womens-college-basketball") else 500,"region":"us","lang":"en"}
  if slug in ("mens-college-basketball","womens-college-basketball"):params["groups"]="50"
  url=ESPN_BASE+"/"+slug+"/scoreboard?"+urllib.parse.urlencode(params)
  return key,day,espn_rows(get_json(url),day,key,label)
 fresh={k:[] for k in ESPN_LEAGUES};refresh_dates={k:set() for k in ESPN_LEAGUES}
 with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
  futures={pool.submit(fetch_espn,j):j for j in jobs}
  for f in concurrent.futures.as_completed(futures):
   key,slug,label,day=futures[f]
   try:
    k,d,rows=f.result();refresh_dates[k].add(d);fresh[k].extend(rows);source_days_ok[k]+=1
   except Exception as e:
    source_days_failed[key]+=1;errors.append({"source":key,"date":day,"error":str(e)})
 for key in ESPN_LEAGUES:
  if source_days_ok[key]>0 and source_days_failed[key]==0:initialized[key]=True
  old_rows=old.get(key,[]) if isinstance(old.get(key),list) else []
  all_data[key]=merge_rows(old_rows,fresh[key],refresh_dates[key],today)
 cba_rows,cba_errors=fetch_cba_xingyun()
 errors.extend(cba_errors)
 if cba_rows:initialized["cba"]=True
 all_data["cba"]=merge_rows(old.get("cba",[]) if isinstance(old.get("cba"),list) else [],cba_rows,set(x["date"] for x in cba_rows),today)
 start=today.year if today.month>=7 else today.year-1;euro={}
 for league,code in (("euroleague","E"),("eurocup","U")):
  season=f"{code}{start}";url=f"{EURO}/{code}/seasons/{season}/games?limit=500&offset=0"
  try:
   payload=get_json(url,35)
   if not isinstance(payload,dict) or not isinstance(payload.get("data"),list):raise RuntimeError("Unexpected response shape")
   euro[league]=euro_rows(payload,league,season);initialized[league]=True
  except Exception as e:
   euro[league]=old.get(league,[]) if isinstance(old.get(league),list) else []
   errors.append({"source":league,"error":str(e)})
 result={"updated_at":datetime.now(timezone.utc).isoformat(),"target_date":today_s,**all_data,
  "euroleague":euro.get("euroleague",[]),"eurocup":euro.get("eurocup",[]),
  "source_days_ok":source_days_ok,"source_days_failed":source_days_failed,
  "sources_initialized":initialized,"source_errors":errors}
 with open("basketball.json.tmp","w",encoding="utf-8") as f:json.dump(result,f,ensure_ascii=False,separators=(",",":"))
 os.replace("basketball.json.tmp","basketball.json")
 for key,(slug,label) in ESPN_LEAGUES.items():print(f"{label}: {len(result[key])} maç; gün başarılı {source_days_ok[key]}, başarısız {source_days_failed[key]}")
 print(f"EuroLeague: {len(result['euroleague'])} maç; EuroCup: {len(result['eurocup'])} maç")
 for e in errors[:40]:print("SOURCE_ERROR",json.dumps(e,ensure_ascii=False))
 print("basketball.json bytes:",os.path.getsize("basketball.json"))

if __name__=="__main__":
 try:main()
 except Exception as e:print("ERROR:",e,file=sys.stderr);sys.exit(1)
