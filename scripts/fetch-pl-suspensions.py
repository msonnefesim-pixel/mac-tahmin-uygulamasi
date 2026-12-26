#!/usr/bin/env python3
"""Fetch the Premier League's published suspended-player table into a static JSON file."""
import json
import os
import re
import sys
import urllib.request
from datetime import datetime, timezone
from html.parser import HTMLParser

URL = "https://www.premierleague.com/en/news/4425344?%24web_only=true"

class Tables(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.tables=[]; self.table=None; self.row=None; self.cell=None
    def handle_starttag(self, tag, attrs):
        if tag == "table":
            self.table=[]
        elif tag == "tr" and self.table is not None:
            self.row=[]
        elif tag in ("th","td") and self.row is not None:
            self.cell=[]
    def handle_data(self, data):
        if self.cell is not None: self.cell.append(data)
    def handle_endtag(self, tag):
        if tag in ("th","td") and self.cell is not None:
            self.row.append(" ".join(" ".join(self.cell).split())); self.cell=None
        elif tag == "tr" and self.row is not None:
            if self.row: self.table.append(self.row)
            self.row=None
        elif tag == "table" and self.table is not None:
            self.tables.append(self.table); self.table=None

def norm(s):
    return re.sub(r"[^a-z]", "", s.lower())

def main():
    req=urllib.request.Request(URL, headers={"User-Agent":"Mozilla/5.0 YaPaYCiN-MacAnaliz/1.0"})
    with urllib.request.urlopen(req, timeout=25) as response:
        if response.status != 200: raise RuntimeError("Premier League sayfası HTTP " + str(response.status))
        html=response.read().decode("utf-8","replace")
    parser=Tables(); parser.feed(html)
    clubs={"NFO":"Nottingham Forest","BRE":"Brentford","FUL":"Fulham","LEE":"Leeds United","LIV":"Liverpool","NEW":"Newcastle United","AVL":"Aston Villa","HUL":"Hull City","ARS":"Arsenal","BOU":"Bournemouth","BHA":"Brighton","CHE":"Chelsea","COV":"Coventry City","CRY":"Crystal Palace","EVE":"Everton","IPS":"Ipswich Town","MCI":"Manchester City","MUN":"Manchester United","SUN":"Sunderland","TOT":"Tottenham Hotspur"}
    found=None
    for table in parser.tables:
        if not table: continue
        header=[norm(x) for x in table[0]]
        if "player" in header and "club" in header and ("suspendedfor" in header or "suspended" in header):
            found=(header,table[1:]); break
    if not found: raise RuntimeError("Resmî sayfada 'Players suspended' tablosu bulunamadı; mevcut JSON korunuyor.")
    header,rows=found
    pi=header.index("player"); ci=header.index("club")
    si=header.index("suspendedfor") if "suspendedfor" in header else header.index("suspended")
    players=[]
    for row in rows:
        if max(pi,ci,si)>=len(row): continue
        name,club,matchweek=row[pi].strip(),row[ci].strip().upper(),row[si].strip()
        if not name or not re.fullmatch(r"[A-Z]{3}",club): continue
        players.append({"name":name,"club":club,"clubName":clubs.get(club,club),"matchweek":matchweek,"status":"Cezalı"})
    if not players: raise RuntimeError("Resmî ceza tablosu bulundu ancak oyuncu kaydı çıkarılamadı; mevcut JSON korunuyor.")
    payload={"source":"Premier League resmî ceza listesi","sourceUrl":URL,"updatedAt":datetime.now(timezone.utc).isoformat(),"players":players}
    path="premier-league-suspensions.json"
    with open(path,"w",encoding="utf-8") as f: json.dump(payload,f,ensure_ascii=False,indent=2)
    print("Resmî ceza listesi kaydedildi:",len(players),"oyuncu")

if __name__=="__main__":
    try: main()
    except Exception as exc:
        print("HATA:",exc,file=sys.stderr); sys.exit(1)
