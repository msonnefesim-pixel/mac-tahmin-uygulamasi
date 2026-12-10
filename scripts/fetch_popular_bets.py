#!/usr/bin/env python3
"""Fetch real popular football match play counts from the public popular-bets page."""
import json
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

from playwright.sync_api import sync_playwright

URL = "https://www.bilyoner.com/iddaa/populer-bahisler"
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"

def norm(value):
    value = (value or "").lower().replace("ı", "i").replace("İ", "i")
    return re.sub(r"[^a-z0-9]+", "", value)

def count_value(value):
    raw = value.replace(".", "").replace(",", "").replace("+", "")
    try:
        return int(raw)
    except ValueError:
        return 0

def parse_rows(texts):
    found = []
    for text in texts:
        text = re.sub(r"\s+", " ", text).strip()
        if not text:
            continue
        count_match = re.search(r"([\d.]+\+?)\s*kez\s*oynand[ıi]", text, re.I)
        if not count_match:
            count_match = re.search(r"([\d.]+\+?)\s*kez", text, re.I)
        if not count_match:
            continue
        teams = re.search(r"([^|\n]{2,80}?)\s+[–—-]\s+([^|\n]{2,80}?)(?=\s+(?:Maç Sonucu|Alt/?Üst|Karşılıklı|Bugün|Yarın|\d{1,2}:\d{2})|$)", text, re.I)
        if not teams:
            continue
        home, away = teams.group(1).strip(), teams.group(2).strip()
        if len(home) > 65 or len(away) > 65:
            continue
        count_text = count_match.group(1)
        before = text[:teams.start()].strip()
        after = text[teams.end():].strip()
        date_match = re.search(r"(Bugün|Yarın|\d{1,2}\s+[A-Za-zÇĞİÖŞÜçğıöşü]+)", before, re.I)
        time_match = re.search(r"\b([01]?\d|2[0-3]):[0-5]\d\b", text)
        market = ""
        selection = ""
        parts = [p.strip() for p in re.split(r"\s{2,}|\|", after) if p.strip()]
        for part in parts:
            if re.search(r"\b\d+[.,]\d{2}\b", part) or re.search(r"kez\s*oynand", part, re.I):
                continue
            if not market:
                market = part[:90]
            elif not selection:
                selection = part[:60]
                break
        found.append({
            "home": home, "away": away,
            "play_count": count_value(count_text),
            "play_count_text": count_text + "+ kez" if count_text.endswith("+") else count_text + " kez",
            "market": market, "selection": selection,
            "date_text": " ".join(x for x in [date_match.group(1) if date_match else "", time_match.group(0) if time_match else ""] if x).strip()
        })
    return found

def enrich(rows):
    fixtures = []
    try:
        bulletin = json.loads(Path("iddaa.json").read_text(encoding="utf-8"))
        comps = {str(c.get("i", c.get("cid", c.get("id", "")))): c for c in bulletin.get("competitions", [])}
        for event in bulletin.get("events", []):
            kickoff = float(event.get("d") or 0)
            if kickoff and kickoff < 1000000000000:
                kickoff *= 1000
            fixtures.append({
                "home": event.get("hn", ""), "away": event.get("an", ""),
                "kickoff": int(kickoff), "competition": (comps.get(str(event.get("ci")), {}) or {}).get("n", "")
            })
    except Exception:
        pass
    for row in rows:
        match = next((f for f in fixtures if norm(f["home"]) == norm(row["home"]) and norm(f["away"]) == norm(row["away"])), None)
        if not match:
            match = next((f for f in fixtures if norm(f["home"]) == norm(row["away"]) and norm(f["away"]) == norm(row["home"])), None)
        if match:
            row["kickoff"] = match["kickoff"]
            row["competition"] = match["competition"]
        else:
            row["kickoff"] = 0
            row["competition"] = ""
    # A match can appear several times because different markets are popular.
    # Keep the largest verified count to avoid adding overlapping coupon counts.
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
            .filter(t => t && t.length < 1200 && /\\d[\\d.]*\\+?\\s*kez/i.test(t) && /oynand[ıi]/i.test(t));
        }""")
        body_text = page.locator("body").inner_text()
        browser.close()
    rows = parse_rows(texts)
    if not rows:
        rows = parse_rows(body_text.splitlines())
    matches = enrich(rows)
    if not matches:
        print("Sayfada oynanma sayısı içeren futbol maç satırı bulunamadı.", file=sys.stderr)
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
