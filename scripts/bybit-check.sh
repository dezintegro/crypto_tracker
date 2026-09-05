#!/usr/bin/env bash
# Проверка ключа Bybit. Не печатает ни одной суммы — только вердикт.
# Запуск:  BYBIT_API_KEY=... BYBIT_API_SECRET=... bash bybit-check.sh
set -u
: "${BYBIT_API_KEY:?нужна переменная BYBIT_API_KEY}"
: "${BYBIT_API_SECRET:?нужна переменная BYBIT_API_SECRET}"
HOST="${BYBIT_HOST:-https://api.bybit.com}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

check() { # check <label> <queryString> <path>
  local ts qs sign out
  ts=$(($(date +%s) * 1000)); qs="$2"; out="$TMP/$1.json"
  sign=$(printf '%s%s5000%s' "$ts" "$BYBIT_API_KEY" "$qs" \
    | openssl dgst -sha256 -hmac "$BYBIT_API_SECRET" -hex | sed 's/^.* //')
  curl -s --max-time 30 "$HOST$3${qs:+?$qs}" \
    -H "X-BAPI-API-KEY: $BYBIT_API_KEY" -H "X-BAPI-TIMESTAMP: $ts" \
    -H "X-BAPI-RECV-WINDOW: 5000" -H "X-BAPI-SIGN: $sign" -o "$out"
  python3 "$HERE/bybit-summarize.py" "$1" "$out"
}

echo "=== 1. Права ключа ==="
check key "" /v5/user/query-api
echo; echo "=== 2. Обзор счетов ==="
check overview "" /v5/asset/asset-overview
echo; echo "=== 3. Earn ==="
check earn "category=FlexibleSaving" /v5/earn/position
echo; echo "=== 4. UTA: открытые позиции и заём ==="
check uta "accountType=UNIFIED" /v5/account/wallet-balance
