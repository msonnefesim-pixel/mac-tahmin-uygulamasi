#!/usr/bin/env python3
"""Fetch the public Iddaa sportsbook bulletin for the YaPaYCiN static site."""
import json
import os
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

BASE = "https://sportsbookv2.iddaa.com/sportsbook"
# İddaa spor kimlikleri: 1=futbol, 2=basketbol.
SPORTS = (1, 2)

HEADERS = {
    "Accept": "application/json, text/plain, */*",
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36",
    "Referer": "https://www.iddaa.com/",
    "Origin": "https://www.iddaa.com",
}

def get_json(url):
    last_error = None
    for attempt in range(4):
        try:
            request = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(request, timeout=35) as response:
                if response.status != 200:
                    raise RuntimeError(f"HTTP {response.status}")
                raw = response.read()
            data = json.loads(raw.decode("utf-8-sig"))
            if not isinstance(data, dict):
                raise RuntimeError("Beklenmeyen JSON biçimi")
            return data
        except Exception as exc:
            last_error = exc
            if attempt < 3:
                time.sleep(2 ** attempt)
    raise RuntimeError(f"Kaynak okunamadı: {url}: {last_error}")

def extract(payload, keys):
    data = payload.get("data")
    if isinstance(data, list):
        return data
    if isinstance(data, dict):
        for key in keys:
            value = data.get(key)
            if isinstance(value, list):
                return value
    return []

def fetch_event_detail(event):
    """The events list contains only the basic markets; event detail includes the full market bulletin."""
    event_time = float(event.get("d") or 0)
    now = time.time()
    # Detailed markets are requested for matches starting in the next 36 hours.
    if not event.get("i") or event_time <= now or event_time - now > 36 * 3600:
        event["_detail_status"] = "not_required"
        return event, False
    url = BASE + "/event/" + str(event["i"])
    try:
        request = urllib.request.Request(url, headers=HEADERS)
        with urllib.request.urlopen(request, timeout=12) as response:
            payload = json.loads(response.read().decode("utf-8-sig"))
        data = payload.get("data") if isinstance(payload, dict) else None
        markets = data.get("m") if isinstance(data, dict) else None
        if payload.get("isSuccess") and isinstance(markets, list) and markets:
            event["m"] = markets
            event["_detail_status"] = "ok"
            return event, True
    except Exception as exc:
        print(f"Detay market alınamadı ({event.get('i')}): {exc}")
    event["_detail_status"] = "failed"
    return event, False

def main():
    events = []
    competitions = []
    sport_counts = {}
    # Her spor dalını ayrı endpoint çağrısıyla al; yalnızca st=1 kullanmak
    # basketbol bültenini tamamen dışarıda bırakıyordu.
    for sport_id in SPORTS:
        events_url = f"{BASE}/events?st={sport_id}&type=0&version=0"
        competitions_url = f"{BASE}/competitions?st={sport_id}"
        events_payload = get_json(events_url)
        comps_payload = get_json(competitions_url)
        sport_events = extract(events_payload, ("events",))
        sport_competitions = extract(comps_payload, ("competitions",))
        if not isinstance(sport_events, list):
            raise RuntimeError(f"İddaa spor {sport_id} etkinlik yanıtı geçersiz; mevcut dosya korunacak.")
        recognizable = [event for event in sport_events if isinstance(event, dict) and event.get("hn") and event.get("an")]
        if sport_events and not recognizable:
            raise RuntimeError(f"İddaa spor {sport_id} bülteninde takım adı bulunamadı; mevcut dosya korunacak.")
        for event in recognizable:
            event["sid"] = sport_id
        for competition in sport_competitions:
            if isinstance(competition, dict):
                competition["sid"] = sport_id
        events.extend(recognizable)
        competitions.extend(x for x in sport_competitions if isinstance(x, dict))
        sport_counts[str(sport_id)] = len(recognizable)
        print(f"İddaa spor {sport_id}: {len(recognizable)} etkinlik, {len(sport_competitions)} lig kaydı.")

    if not events:
        raise RuntimeError("İddaa etkinlik listesi boş; mevcut dosya korunacak.")
    unique = {}
    for event in events:
        unique[(str(event.get("sid", "")), str(event.get("i", "")))] = event
    events = list(unique.values())
    detailed_count = 0
    with ThreadPoolExecutor(max_workers=12) as pool:
        for event, detailed in pool.map(fetch_event_detail, events):
            if detailed:
                detailed_count += 1
    print(f"Detaylı market bülteni: {detailed_count} maç için alındı.")
    result = {
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "source": "sportsbookv2.iddaa.com",
        "events": events,
        "competitions": competitions,
        "event_count": len(events),
        "sport_event_counts": sport_counts,
    }
    temp = "iddaa.json.tmp"
    with open(temp, "w", encoding="utf-8") as file:
        json.dump(result, file, ensure_ascii=False, separators=(",", ":"))
    os.replace(temp, "iddaa.json")
    print(f"İddaa bülteni alındı: {len(events)} etkinlik, {len(competitions)} lig/kupa kaydı.")

if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"ERROR: {error}", file=sys.stderr)
        sys.exit(1)
