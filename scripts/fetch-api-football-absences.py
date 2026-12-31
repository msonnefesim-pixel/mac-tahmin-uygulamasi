#!/usr/bin/env python3
"""Fetch daily injury/suspension reports for five major European leagues.

The API key is read only from the GitHub Actions secret. The key is never
printed or written to the generated JSON.
"""
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

LEAGUES = {
    39: {"name": "Premier League", "slug": "eng.1"},
    140: {"name": "La Liga", "slug": "esp.1"},
    135: {"name": "Serie A", "slug": "ita.1"},
    78: {"name": "Bundesliga", "slug": "ger.1"},
    61: {"name": "Ligue 1", "slug": "fra.1"},
}
BASE_URL = "https://v3.football.api-sports.io/injuries"
OUTPUT = Path("api-football-absences.json")


# API-Football Free plan only exposes historical injury seasons.
# Keep the fetch within the documented free-plan window; do not repeatedly
# request a season the account cannot access.
FREE_PLAN_SEASON = 2024


def classify(player):
    kind = str(player.get("type") or "").strip()
    reason = str(player.get("reason") or "").strip()
    text = (kind + " " + reason).casefold()
    if "suspend" in text or "ban" in text or "red card" in text or "yellow card" in text:
        status = "Cezalı"
    elif "question" in text or "doubt" in text or "late fitness" in text:
        status = "Şüpheli"
    elif "injur" in text or "ill" in text or reason:
        status = "Sakat"
    else:
        status = "Bilinmiyor"
    return status, reason or kind


def fetch_league(league_id, league, season, key):
    params = urllib.parse.urlencode({"league": league_id, "season": season})
    request = urllib.request.Request(
        BASE_URL + "?" + params,
        headers={"x-apisports-key": key, "Accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(request, timeout=25) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        return {"status": "unavailable", "error": "HTTP " + str(error.code), "teams": {}}
    except Exception as error:
        return {"status": "unavailable", "error": type(error).__name__, "teams": {}}

    if payload.get("errors"):
        # API error details contain request diagnostics, never the API key.
        safe_errors = payload.get("errors")
        if isinstance(safe_errors, (dict, list)):
            safe_errors = json.dumps(safe_errors, ensure_ascii=False)
        return {"status": "unavailable", "error": str(safe_errors)[:500], "teams": {}}
    rows = payload.get("response")
    if not isinstance(rows, list):
        return {"status": "unavailable", "error": "Geçersiz API yanıtı", "teams": {}}

    teams = {}
    for row in rows:
        player = row.get("player") or {}
        team = row.get("team") or {}
        name = str(player.get("name") or "").strip()
        team_name = str(team.get("name") or "").strip()
        if not name or not team_name:
            continue
        status, detail = classify(player)
        team_key = team_name.casefold()
        entry = teams.setdefault(team_key, {"name": team_name, "players": []})
        entry["players"].append({
            "name": name,
            "status": status,
            "detail": detail,
            "type": str(player.get("type") or ""),
            "fixture_date": str((row.get("fixture") or {}).get("date") or ""),
        })

    for entry in teams.values():
        seen = set()
        unique = []
        for player in entry["players"]:
            identity = (player["name"].casefold(), player["status"], player["detail"].casefold())
            if identity not in seen:
                seen.add(identity)
                unique.append(player)
        entry["players"] = unique

    return {
        "status": "ok",
        "results": payload.get("results", len(rows)),
        "teams": teams,
    }


def main():
    key = os.environ.get("API_FOOTBALL_KEY", "").strip()
    if not key:
        print("HATA: API_FOOTBALL_KEY GitHub Secret eksik.")
        return 1

    now = datetime.now(ZoneInfo("Europe/Istanbul"))
    season = FREE_PLAN_SEASON
    data = {
        "source": "API-Football",
        "updated": now.isoformat(),
        "season": season,
        "daily_request_budget": 5,
        "leagues": {},
    }
    failures = 0
    for league_id, league in LEAGUES.items():
        result = fetch_league(league_id, league, season, key)
        data["leagues"][str(league_id)] = {
            "name": league["name"],
            "slug": league["slug"],
            **result,
        }
        if result["status"] != "ok":
            failures += 1
        print(league["name"] + ": " + ("OK" if result["status"] == "ok" else "veri alınamadı — " + str(result.get("error", "bilinmeyen hata"))))

    OUTPUT.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print("Sezon:", season, "| Toplam lig:", len(LEAGUES), "| Başarısız lig:", failures, "| API çağrısı: en fazla 5")
    # Preserve partial results but fail the workflow so a partial refresh is visible.
    return 1 if failures == len(LEAGUES) else 0


if __name__ == "__main__":
    sys.exit(main())
