import json, sys
label, path = sys.argv[1], sys.argv[2]
raw = open(path, encoding="utf-8").read()
try:
    d = json.loads(raw)
except Exception:
    print(f"[{label}] не JSON: {raw[:300]!r}"); sys.exit()
if d.get("retCode") != 0:
    print(f"[{label}] ОШИБКА retCode={d.get('retCode')} retMsg={d.get('retMsg')!r}"); sys.exit()
r = d.get("result") or {}
if label == "key":
    perms = {k: v for k, v in (r.get("permissions") or {}).items() if v}
    print(f"[key] readOnly={r.get('readOnly')} ips={r.get('ips')} deadlineDay={r.get('deadlineDay')} expiredAt={r.get('expiredAt')}")
    print(f"[key] непустые права: {perms}")
    print(f"[key] Earn выдан: {bool((r.get('permissions') or {}).get('Earn'))}")
    print(f"[key] Withdraw присутствует: {'Withdraw' in ((r.get('permissions') or {}).get('Wallet') or [])}")
elif label == "overview":
    print(f"[overview] ответил. totalEquity задан: {bool(r.get('totalEquity'))}")
    for acc in r.get("list") or []:
        rows = list(acc.get("coinDetail") or [])
        cats = [c.get("category") for c in (acc.get("categories") or [])]
        for c in acc.get("categories") or []:
            rows += list(c.get("coinDetail") or [])
        coins = sorted({x.get("coin") for x in rows if x.get("equity") not in (None, "", "0")})
        neg = sorted({x.get("coin") for x in rows if str(x.get("equity") or "0").startswith("-")})
        units = sorted({(x.get("extMap") or {}).get("equityUnit") for x in rows if (x.get("extMap") or {}).get("equityUnit")})
        if coins:
            print(f"  {acc.get('accountType')}: монет={len(coins)} {coins}"
                  + (f" категории={cats}" if cats else "")
                  + (f" equityUnit={units}" if units else "")
                  + (f" ОТРИЦАТЕЛЬНЫЕ={neg}" if neg else ""))
elif label == "earn":
    print(f"[earn] ответил, позиций: {len(r.get('list') or [])}")
elif label == "uta":
    for acc in r.get("list") or []:
        rows = acc.get("coin") or []
        def nz(c, f):
            v = c.get(f)
            try: return v not in (None, "") and float(v) != 0
            except ValueError: return False
        pnl = [c["coin"] for c in rows if nz(c, "unrealisedPnl")]
        brw = [c["coin"] for c in rows if nz(c, "spotBorrow")]
        coins = sorted({c.get("coin") for c in rows})
        print(f"[uta] монет={len(rows)} {coins}")
        print(f"[uta] ненулевой unrealisedPnl: {pnl or 'нет'}; ненулевой spotBorrow: {brw or 'нет'}")
