#!/usr/bin/env python3
"""Henter kurser og kurshistorik fra Yahoo Finance og skriver data/prices.json.

Kører på GitHub Actions (serverside, så der er ingen CORS-problemer).
Hvis en kilde fejler, beholdes de gamle data for det papir, og en advarsel gemmes,
så appen kan vise den.
"""
import datetime as dt
import json
import pathlib
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
INSTRUMENTS = ROOT / "data" / "instruments.json"
OUT = ROOT / "data" / "prices.json"
START = dt.date(2020, 1, 1)
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0 Safari/537.36")
HOSTS = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"]
FX_PAIRS = {"USD": "USDDKK=X", "EUR": "EURDKK=X", "GBP": "GBPDKK=X"}
EXCH_PREF = [".DE", ".CO", ".AS", ".MI", ".PA", ".L", ".SW", ".F"]


def http_json(path, tries=3):
    last = None
    for attempt in range(tries):
        host = HOSTS[attempt % len(HOSTS)]
        req = urllib.request.Request(f"https://{host}{path}", headers={"User-Agent": UA, "Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.load(r)
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"{path}: {last}")


def fetch_chart(symbol):
    p1 = int(dt.datetime.combine(START, dt.time()).replace(tzinfo=dt.timezone.utc).timestamp())
    p2 = int(time.time()) + 86400
    q = urllib.parse.quote(symbol, safe="")
    j = http_json(f"/v8/finance/chart/{q}?period1={p1}&period2={p2}&interval=1d&includePrePost=false")
    res = (j.get("chart") or {}).get("result")
    if not res:
        raise RuntimeError(f"{symbol}: tomt svar ({(j.get('chart') or {}).get('error')})")
    res = res[0]
    meta = res["meta"]
    off = meta.get("gmtoffset", 0)
    ts = res.get("timestamp") or []
    closes = (res["indicators"]["quote"][0].get("close")) or []
    cur = meta.get("currency")
    scale = 1.0
    if cur == "GBp":
        cur, scale = "GBP", 0.01
    days, vals = [], []
    for t, c in zip(ts, closes):
        if c is None:
            continue
        d = dt.datetime.fromtimestamp(t + off, dt.timezone.utc).date().isoformat()
        if days and days[-1] == d:
            vals[-1] = c * scale
        else:
            days.append(d)
            vals.append(c * scale)
    # Seneste kurs fra meta er friskere end dagens bar
    rp, rt = meta.get("regularMarketPrice"), meta.get("regularMarketTime")
    last_iso = None
    if rp is not None and rt:
        d = dt.datetime.fromtimestamp(rt + off, dt.timezone.utc).date().isoformat()
        rp = rp * scale
        if days and days[-1] == d:
            vals[-1] = rp
        elif not days or d > days[-1]:
            days.append(d)
            vals.append(rp)
        last_iso = dt.datetime.fromtimestamp(rt, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    if not days:
        raise RuntimeError(f"{symbol}: ingen kurser")
    return {
        "symbol": symbol,
        "name": meta.get("longName") or meta.get("shortName") or symbol,
        "currency": cur,
        "exchange": meta.get("exchangeName"),
        "t": last_iso,
        "d": days,
        "c": [round(v, 6) for v in vals],
    }


def search_symbols(isin):
    q = urllib.parse.quote(isin, safe="")
    j = http_json(f"/v1/finance/search?q={q}&quotesCount=10&newsCount=0&listsCount=0")
    out = []
    for it in j.get("quotes", []):
        if it.get("quoteType") in ("ETF", "EQUITY", "MUTUALFUND") and it.get("symbol"):
            out.append(it["symbol"])

    def rank(s):
        for i, suf in enumerate(EXCH_PREF):
            if s.endswith(suf):
                return i
        return len(EXCH_PREF) + (0 if "." not in s else 1)

    return sorted(out, key=rank)


def resolve(inst, old):
    """Prøv: gemt symbol, ticker-hint, derefter ISIN-søgning. Første med rigtig valuta vinder."""
    cands = []
    if old and old.get("symbol"):
        cands.append(old["symbol"])
    if inst.get("ticker"):
        cands.append(inst["ticker"])
    tried_search = False
    seen = set()
    errors = []
    best = None
    i = 0
    while True:
        if i >= len(cands):
            if tried_search:
                break
            tried_search = True
            try:
                cands += search_symbols(inst["isin"])
            except Exception as e:  # noqa: BLE001
                errors.append(f"søgning: {e}")
            continue
        sym = cands[i]
        i += 1
        if sym in seen:
            continue
        seen.add(sym)
        try:
            data = fetch_chart(sym)
            time.sleep(0.4)
        except Exception as e:  # noqa: BLE001
            errors.append(str(e))
            continue
        if data["currency"] != inst["currency"]:
            errors.append(f"{sym}: valuta {data['currency']} (ønsket {inst['currency']})")
            continue
        if len(data["d"]) >= 200:
            return data, errors
        if best is None or len(data["d"]) > len(best["d"]):
            best = data  # kort historik: prøv andre børser og behold den bedste
    return best, errors


def main():
    instruments = json.loads(INSTRUMENTS.read_text())
    old = {}
    if OUT.exists():
        try:
            old = json.loads(OUT.read_text())
        except Exception:  # noqa: BLE001
            old = {}
    old_syms = old.get("symbols", {})
    old_fx = old.get("fx", {})

    new = {"updated": None, "fx": {}, "symbols": {}, "warnings": []}
    warnings = new["warnings"]

    for cur in sorted({i["currency"] for i in instruments if i["currency"] != "DKK"}):
        pair = FX_PAIRS.get(cur)
        try:
            if not pair:
                raise RuntimeError(f"ukendt valuta {cur}")
            d = fetch_chart(pair)
            new["fx"][cur] = {"d": d["d"], "c": d["c"]}
            time.sleep(0.4)
        except Exception as e:  # noqa: BLE001
            warnings.append(f"Valutakurs {cur}/DKK kunne ikke hentes ({e}). Bruger gamle data.")
            if cur in old_fx:
                new["fx"][cur] = old_fx[cur]

    for inst in instruments:
        isin = inst["isin"]
        data, errors = resolve(inst, old_syms.get(isin))
        if data:
            new["symbols"][isin] = data
        else:
            msg = f"{isin}: ingen kurs fundet ({'; '.join(errors[-3:]) or 'ingen kandidater'})"
            warnings.append(msg)
            print(msg, file=sys.stderr)
            if isin in old_syms:
                new["symbols"][isin] = old_syms[isin]

    # Kun opdater tidsstemplet, hvis data faktisk er ændret
    body_new = {k: v for k, v in new.items() if k != "updated"}
    body_old = {k: v for k, v in old.items() if k != "updated"}
    if body_new == body_old:
        new["updated"] = old.get("updated")
        print("Ingen nye kurser.")
    else:
        newest = [s.get("t") for s in new["symbols"].values() if s.get("t")]
        new["updated"] = max(newest) if newest else dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    def dump_series(obj):
        return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))

    lines = ["{", f'"updated":{json.dumps(new["updated"])},', f'"warnings":{dump_series(new["warnings"])},', '"fx":{']
    lines.append(",\n".join(f"{json.dumps(k)}:{dump_series(v)}" for k, v in new["fx"].items()))
    lines.append("},")
    lines.append('"symbols":{')
    lines.append(",\n".join(f"{json.dumps(k)}:{dump_series(v)}" for k, v in new["symbols"].items()))
    lines.append("}")
    lines.append("}")
    OUT.write_text("\n".join(lines) + "\n")
    print(f"Skrev {OUT} ({len(new['symbols'])} papirer, {len(warnings)} advarsler)")
    if not new["symbols"]:
        sys.exit(1)


if __name__ == "__main__":
    main()
