#!/usr/bin/env python3
"""Build a shared, compact history of verified official bulletin odds."""
import json
import os
import sys
from datetime import datetime, timezone, timedelta

SOURCE = "iddaa.json"
TARGET = "odds-history.json"
MAX_ITEMS = 50000
KEEP_DAYS = 10
MIN_CHANGE = 0.005

def iso_now():
    return datetime.now(timezone.utc).isoformat()

def parse_time(value):
    try:
        number = float(value or 0)
        if number > 10**12:
            number /= 1000
        if number <= 0:
            return None
        return datetime.fromtimestamp(number, timezone.utc)
    except (TypeError, ValueError, OverflowError):
        return None

def main():
    with open(SOURCE, encoding="utf-8") as f:
        bulletin = json.load(f)
    if not isinstance(bulletin, dict) or not isinstance(bulletin.get("events"), list):
        raise RuntimeError("Resmî oran bülteni beklenen biçimde değil.")

    try:
        with open(TARGET, encoding="utf-8") as f:
            archive = json.load(f)
    except FileNotFoundError:
        archive = {"schemaVersion": 1, "source": "sportsbookv2.iddaa.com", "updated_at": None, "items": {}}

    if not isinstance(archive, dict) or not isinstance(archive.get("items"), dict):
        raise RuntimeError("Oran geçmişi arşivi bozuk; mevcut dosya korunacak.")

    items = archive["items"]
    now = datetime.now(timezone.utc)
    now_text = now.isoformat()
    competitions = bulletin.get("competitions") or []
    comp_by_id = {}
    for comp in competitions:
        if not isinstance(comp, dict):
            continue
        for field in ("i", "cid", "id"):
            if comp.get(field) is not None:
                comp_by_id[str(comp[field])] = comp

    added = 0
    changed = 0
    inspected = 0
    # Preserve the official source sport identifier (1=football, 2=basketball)
    # on every archived odds row, including records collected before this update.
    sport_by_event = {}
    for event in bulletin["events"]:
        if isinstance(event, dict) and event.get("i") is not None:
            sport_by_event[str(event.get("i"))] = int(event.get("sid") or 1)

    for row in items.values():
        if isinstance(row, dict):
            row["sport_id"] = sport_by_event.get(str(row.get("event_id") or ""), int(row.get("sport_id") or 1))

    for event in bulletin["events"]:
        if not isinstance(event, dict):
            continue
        event_id = event.get("i")
        home = str(event.get("hn") or "").strip()
        away = str(event.get("an") or "").strip()
        kickoff = parse_time(event.get("d"))
        if not event_id or not home or not away or not kickoff:
            continue
        # The source provides detailed markets only for upcoming fixtures.
        if kickoff < now - timedelta(hours=2) or kickoff > now + timedelta(days=3):
            continue
        comp = comp_by_id.get(str(event.get("ci") or ""), {})
        league = str(comp.get("n") or comp.get("sn") or comp.get("name") or "Lig bilgisi yok")
        country = str(comp.get("cid") or comp.get("country") or "")
        markets = event.get("m") if isinstance(event.get("m"), list) else []

        for market in markets:
            if not isinstance(market, dict) or not isinstance(market.get("o"), list):
                continue
            market_type = str(market.get("t") or "")
            market_subtype = str(market.get("st") or "")
            line = str(market.get("sov") or "")
            market_id = str(market.get("i") or "")
            for outcome in market["o"]:
                if not isinstance(outcome, dict):
                    continue
                try:
                    odd = float(outcome.get("odd"))
                except (TypeError, ValueError):
                    continue
                if odd <= 1 or odd > 10000:
                    continue
                outcome_no = str(outcome.get("no") or "")
                outcome_name = str(outcome.get("n") or outcome.get("name") or outcome_no or "Seçenek")
                key = "|".join((str(event_id), market_type, market_subtype, line, outcome_no, outcome_name))
                inspected += 1
                row = items.get(key)
                if not isinstance(row, dict):
                    row = {
                        "event_id": str(event_id),
                        "sport_id": int(event.get("sid") or 1),
                        "kickoff": kickoff.isoformat(),
                        "home": home,
                        "away": away,
                        "league": league,
                        "country": country,
                        "market_id": market_id,
                        "market_type": market_type,
                        "market_subtype": market_subtype,
                        "line": line,
                        "outcome": outcome_name,
                        "points": []
                    }
                    items[key] = row
                row.update({
                    "sport_id": int(event.get("sid") or 1),
                    "kickoff": kickoff.isoformat(),
                    "home": home,
                    "away": away,
                    "league": league,
                    "country": country,
                    "market_id": market_id,
                    "market_type": market_type,
                    "market_subtype": market_subtype,
                    "line": line,
                    "outcome": outcome_name
                })
                points = row.get("points")
                if not isinstance(points, list):
                    points = []
                    row["points"] = points
                last_odd = None
                if points and isinstance(points[-1], dict):
                    try:
                        last_odd = float(points[-1].get("odd"))
                    except (TypeError, ValueError):
                        pass
                if last_odd is None:
                    points.append({"at": now_text, "odd": round(odd, 3)})
                    added += 1
                elif abs(last_odd - odd) >= MIN_CHANGE:
                    points.append({"at": now_text, "odd": round(odd, 3)})
                    changed += 1

    # Keep recent movement history, including a short post-match window.
    cutoff = now - timedelta(days=KEEP_DAYS)
    expired = []
    for key, row in items.items():
        if not isinstance(row, dict):
            expired.append(key)
            continue
        points = row.get("points") or []
        last_at = None
        if points and isinstance(points[-1], dict):
            try:
                last_at = datetime.fromisoformat(str(points[-1].get("at")).replace("Z", "+00:00"))
            except (TypeError, ValueError):
                pass
        kickoff = None
        try:
            kickoff = datetime.fromisoformat(str(row.get("kickoff")).replace("Z", "+00:00"))
        except (TypeError, ValueError):
            pass
        if (last_at and last_at < cutoff) or (kickoff and kickoff < now - timedelta(hours=24)):
            expired.append(key)
    for key in expired:
        items.pop(key, None)

    # Bound archive size on unusually busy days; retain the most recently updated keys.
    if len(items) > MAX_ITEMS:
        ordered = sorted(items.items(), key=lambda pair: (pair[1].get("points") or [{}])[-1].get("at", ""))
        for key, _ in ordered[:len(items) - MAX_ITEMS]:
            items.pop(key, None)

    # Refresh the successful-check timestamp on every completed bulletin scan,
    # even when no odds moved; otherwise the UI falsely reports a stale archive.
    archive["schemaVersion"] = 1
    archive["source"] = "sportsbookv2.iddaa.com"
    archive["updated_at"] = now_text
    archive["tracked_options"] = len(items)
    archive["changed_options"] = sum(1 for row in items.values() if len(row.get("points") or []) > 1)
    temp = TARGET + ".tmp"
    with open(temp, "w", encoding="utf-8") as f:
        json.dump(archive, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(temp, TARGET)

    print(f"Oran geçmişi: {len(items)} seçenek, {added} ilk kayıt, {changed} yeni hareket, {expired.__len__()} süresi dolan kayıt temizlendi; {inspected} oran kontrol edildi.")

if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"ERROR: {error}", file=sys.stderr)
        sys.exit(1)
