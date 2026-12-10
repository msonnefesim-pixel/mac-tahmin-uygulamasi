#!/usr/bin/env python3
"""Fetch real popular football match play counts from the public popular-bets page."""
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from playwright.sync_api import sync_playwright

URL = "https://www.bilyoner.com/iddaa/populer-bahisler"
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"

def norm(value):
    value = (value or "").lower().replace("ı", "i").replace("İ", "i")
    return re.sub(r"[^a-z0-9]+", "", value)

def count_value(value):
    try:
        return int(value.replace(".", "").replace(",", "").replace("+", ""))
    except ValueError:
        return 0

def load_fixtures():
    fixtures = []
    bulletin = json.loads(Path("iddaa.json").read_text(encoding="utf-8"))
    comps = {str(x.get("i", x.get("cid", x.get("id", "")))): x for x in bulletin.get("competitions", [])}
    for event in bulletin.get("events", []):
        home, away = event.get("hn", ""), event.get("an", "")
        kickoff = float(event.get("d") or 0)
        if kickoff and kickoff < 1000000000000:
            kickoff *= 1000
        if home and away:
            comp = comps.get(str(event.get("ci")), {}) or {}
            fixtures.append({"home": home, "away": away, "kickoff": int(kickoff), "competition": comp.get("n", "")})
    return fixtures

def fixture_in_text(text, fixtures):
    normalized = norm(text)
    candidates = []
    for fixture in fixtures:
        home, away = norm(fixture["home"]), norm(fixture["away"])
        if len(home) < 4 or len(away) < 4:
            continue
        if (home in normalized or normalized in home) and (away in normalized or normalized in away):
            candidates.append(fixture)
    if not candidates:
        return None
    candidates.sort(key=lambda x: len(norm(x["home"])) + len(norm(x["away"])), reverse=True)
    return candidates[0]

def parse_rows(texts, fixtures):
    found = []
    unique_texts = sorted({re.sub(r"\s+", " ", t).strip() for t in texts if t and len(t.strip()) < 900}, key=len)
    for text in unique_texts:
        count_match = re.search(r"([\d.]+\+?)\s*kez", text, re.I)
        if not count_match:
            continue
        fixture = fixture_in_text(text, fixtures)
        if not fixture:
            continue
        count_text = count_match.group(1)
        found.append({
            "home": fixture["home"], "away": fixture["away"],
            "play_count": count_value(count_text),
            "play_count_text": count_text + " kez",
            "market": "", "selection": "", "date_text": "",
            "kickoff": fixture["kickoff"], "competition": fixture["competition"]
        })
    return found

def deduplicate_matches(rows):
    grouped = {}
    for row in rows:
        key = tuple(sorted((norm(row["home"]), norm(row["away"]))))
        if not key[0] or not key[1]:
            continue
        previous = grouped.get(key)
        if previous is None or row["play_count"] > previous["play_count"]:
            grouped[key] = row
    return sorted(grouped.values(), key=lambda x: x["play_count"], reverse=True)[:20]

def main():
    fixtures = load_fixtures()
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page(user_agent=UA, locale="tr-TR")
        page.goto(URL, wait_until="domcontentloaded", timeout=60000)
        try:
            page.get_by_role("link", name=re.compile("^Futbol$", re.I)).first.click(timeout=5000)
        except Exception:
            pass
        page.wait_for_timeout(9000)
        texts = page.locator("body").evaluate("""body => {
          const nodes = [...document.querySelectorAll('tr,[role=row],article,li,div')];
          return nodes.map(el => (el.innerText || '').trim())
            .filter(t => t && t.length < 900 && /\\d[\\d.]*\\+?\\s*kez/i.test(t));
        }""")
        body_text = page.locator("body").inner_text()
        browser.close()
    rows = parse_rows(texts, fixtures)
    if not rows:
        rows = parse_rows(body_text.splitlines(), fixtures)
    matches = deduplicate_matches(rows)
    if not matches:
        print("Sayfada doğrulanmış maç adıyla eşleşen oynanma sayısı bulunamadı.", file=sys.stderr)
        print("Sayfa metni (tanılama):", body_text[:5000], file=sys.stderr)
        raise RuntimeError("Popüler maç verisi doğrulanamadı; eski veri dosyası korunacak.")
    result = {
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "source_updated": "Canlı kaynak",
        "source_scope": "Erişilebilen popüler tercih verisi; tüm platformların toplamı değildir.",
        "matches": matches
    }
    Path("popular-bets.json.tmp").write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    Path("popular-bets.json.tmp").replace("popular-bets.json")
    print(f"Gerçek oynanma sayısıyla {len(matches)} farklı futbol maçı alındı.")
    for row in matches[:5]:
        print(f'{row["home"]} - {row["away"]}: {row["play_count_text"]}')

if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        sys.exit(1)
