# Lighter Robinhood и Robinhood Chain — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Трекер видит перп-счёт на Lighter Robinhood (`api.rh.lighter.xyz`) и кошелёк в сети Robinhood Chain.

**Architecture:** `lighterSource` параметризуется деплоем и собирается дважды — `lighter` и `lighter-rh`, каждый за своим флагом `perpDexes`. Robinhood Chain — ещё одна запись `NetworkConfig` в справочнике; существующий `evmSource` читает её мультиколлом без изменений кода.

**Tech Stack:** TypeScript, pnpm-монорепо (`packages/domain`, `apps/web` — Vite/React, `apps/api` — NestJS/Prisma), Vitest, viem.

**Spec:** `.scratch/lighter-robinhood/spec.md`

## Global Constraints

- id Источника `lighter-rh`, название «Lighter Robinhood», вид `perp-dex`.
- API Lighter Robinhood: `https://api.rh.lighter.xyz/api/v1`; обычный Lighter остаётся `https://mainnet.zklighter.elliot.ai/api/v1`.
- Ключ Актива на площадке — `<id деплоя>:<symbol>` (`lighter:USDC`, `lighter-rh:USDG`); `venue` котировки — название деплоя.
- Сеть: id `robinhood`, название «Robinhood Chain», RPC `https://rpc.mainnet.chain.robinhood.com`, платформа CoinGecko `robinhood`.
- USDG: контракт `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`, 6 знаков, CoinGecko `global-dollar`, Базовый актив `USDG`, стабильный.
- Флаг в Списке — ключ `"lighter-rh"` в `perpDexes`; отсутствие ключа в старом JSON читается как `false`.
- Серверная часть этапа 3 не трогается, кроме одного списка `PERP_DEXES`. Миграции нет.
- Комментарии в коде — по-русски, в стиле окружающего кода (объясняют «почему»).

## Review Focus

- Старый Список в localStorage без ключа `lighter-rh` — открывается, флаг выключен, ничего не падает (тест в Task 3).
- Адреса нет на Lighter Robinhood (код 21100 со статусом 400) — ноль Холдингов, Источник не в «не ответивших» (тест в Task 1).
- Lighter Robinhood недоступен — обычный Lighter и Сети по-прежнему в Снимке (тест в Task 1).
- Один и тот же symbol на двух деплоях (`NVDA`, `USDC`) — две разные строки, ключи не сливаются (тест в Task 1).
- Включение галочки на странице Адресов пересобирает Снимок — ключ состава в `App.tsx` учитывает флаг (проверка в браузере, Task 4).

---

### Task 1: Lighter параметризован деплоем, Источник `lighter-rh`

**Files:**
- Modify: `packages/domain/src/types.ts` (тип `Config.perpDexes`, ~359)
- Modify: `packages/domain/src/sources.ts` (Lighter ~1512–1720, `SOURCE_TITLES` ~1968, `listSources` ~2044–2065)
- Modify: `packages/domain/src/assets.ts` (`perpBases` ~702, `runtimeVenues` ~761, `stableSymbols` ~574)
- Test: `packages/domain/src/buildSnapshot.test.ts` (рядом с `describe` перп-дексов, ~2140–2250)

**Interfaces:**
- Produces: `export const PERP_DEX_IDS = ["hyperliquid", "lighter", "lighter-rh"] as const;` и `export type PerpDexId = (typeof PERP_DEX_IDS)[number];` в `types.ts`. `Config.perpDexes` — `Partial<Record<PerpDexId, boolean>> & { addresses?: … }` (поле `addresses` остаётся как есть).
- Produces: `SOURCE_TITLES["lighter-rh"] === "Lighter Robinhood"`.

- [ ] **Step 1: Write the failing tests** в `buildSnapshot.test.ts`, новый `describe("Lighter Robinhood")`. Фейковый transport — `perpTransport` с ключами маршрутов по хосту+пути (`"rh.lighter.xyz/api/v1/account"`, `"rh.lighter.xyz/api/v1/assetDetails"`), чтобы маршруты двух деплоев не путались. Ответ аккаунта — как `lighterAccount`, но `asset_id: 3, symbol: "USDG", balance: "0.000000", locked_balance: "0.000000", margin_balance: "1141.380152"`; описание — `{ asset_id: 3, symbol: "USDG", decimals: 6, index_price: "1.000000" }`. Тесты:
  - `читает маржу USDG по API Robinhood`: конфиг `perpDexes: { "lighter-rh": true }`; один Холдинг, `sourceId === "lighter-rh"`, `asset.key === "lighter-rh:USDG"`, `asset.stable === true`, `asset.base === "USDG"`, `asset.price` = `{ kind: "fixed", priceUsd: 1, venue: "Lighter Robinhood" }`, `amount === 1_141_380_152n`; все запросы из `log` идут на `api.rh.lighter.xyz`.
  - `аккаунта нет — ноль Холдингов, а не отказ`: `/account` бросает `TransportError` со статусом 400 и телом `{ code: 21100 }` (как в существующем тесте Lighter на этот случай); `holdings` пусты, `unavailableSources` пуст.
  - `обычный Lighter и Robinhood — разные строки`: оба флага, оба деплоя отдают `NVDA` (asset_id разный: 110 и 9, `index_price` "153.6"); ключи `lighter:NVDA` и `lighter-rh:NVDA`, два Холдинга.
  - `отказ Robinhood не роняет обычный Lighter`: маршрут RH бросает; Холдинг `lighter` есть, `unavailableSources` — `["lighter-rh"]`.
  - `включён без Адресов — честный отказ`: `perpDexes: { "lighter-rh": true, addresses: [] }` при пустом `evmAddresses`; `unavailableSources[0].sourceId === "lighter-rh"`, причина содержит «не задан ни один EVM-Адрес».

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm --filter @crypto-tracker/domain test -- buildSnapshot`
Expected: новые тесты FAIL (Источника `lighter-rh` нет); существующие — PASS.

- [ ] **Step 3: Implement.**
  - `sources.ts`: `type LighterDeployment = { id: "lighter" | "lighter-rh"; title: string; api: string }`; две константы `LIGHTER` и `LIGHTER_ROBINHOOD` вместо `LIGHTER_API`. `lighterAccounts`, `lighterDetails` получают деплой первым параметром; `lighterSource(deployment, addresses, stableSymbols)`. Ключ — `${deployment.id}:${symbol}`, `venue: deployment.title`, тексты ошибок называют `deployment.title`.
  - `listSources`: ветка для `lighter-rh` тем же образцом, что для `lighter`.
  - `assets.ts`: `runtimeVenues["lighter-rh"]` = та же запись, что `lighter`; `perpBases.USDG = "USDG"`; `"USDG"` в конец `stableSymbols`. Комментарии к `perpBases`/`stableSymbols` дополнить одной строкой про USDG (маржа Lighter Robinhood, эмитент Paxos, с USDC не сливается).

- [ ] **Step 4: Run all domain tests**

Run: `pnpm --filter @crypto-tracker/domain test && pnpm --filter @crypto-tracker/domain typecheck`
Expected: PASS, включая все прежние тесты Lighter (регрессия параметризации).

- [ ] **Step 5: Commit** — `feat: Lighter Robinhood — второй деплой Lighter отдельным Источником`

---

### Task 2: Сеть Robinhood Chain в справочнике

**Files:**
- Modify: `packages/domain/src/assets.ts` (новая `const robinhood: NetworkConfig` перед `networks`, массив `networks` ~567)
- Test: `packages/domain/src/assets.test.ts`

**Interfaces:**
- Consumes: помощники `usd(platform, contract, symbol, decimals, coin, base)` и `volatile(platform, contract, symbol, decimals, coin)` из `assets.ts`.
- Produces: `networks` содержит запись с `id: "robinhood"` последней.

- [ ] **Step 1: Resolve token ids.** Для каждого `l1_address` из `GET https://api.rh.lighter.xyz/api/v1/assetDetails`, кроме USDG и записей без адреса, запросить `GET https://api.coingecko.com/api/v3/coins/robinhood/contract/{адрес}` (пауза ~2.5 с между запросами — лимит бесплатного API) и вызвать `symbol()`/`decimals()` на `https://rpc.mainnet.chain.robinhood.com`. Скрипт — в scratchpad, не в репозитории. В справочник идут только токены, у которых CoinGecko вернул `id` и symbol на чейне совпал с Lighter. Пропущенные — перечислить в комментарии над списком с причиной.

- [ ] **Step 2: Write the failing test** в `assets.test.ts`, `describe("Robinhood Chain")`:
  - запись `robinhood` есть в `networks`, `rpcUrl === "https://rpc.mainnet.chain.robinhood.com"`, нативная — `key: "coin:ethereum"`, `base: "ETH"`;
  - USDG: `contract === "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168"`, `decimals === 6`, `stable === true`, `base === "USDG"`, `price` = `{ kind: "coin", id: "global-dollar" }`;
  - NVDA: `contract === "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC"`, `decimals === 18`, `stable === false`, `price.id === "nvidia-robinhood-tokenized-stock"`;
  - все ключи токенов Сети уникальны и начинаются с `robinhood:`.

- [ ] **Step 3: Run to verify it fails**

Run: `pnpm --filter @crypto-tracker/domain test -- assets`
Expected: FAIL — записи `robinhood` нет.

- [ ] **Step 4: Implement** запись `robinhood` по образцу `abstract`/`hyperevm`: ETH нативная, USDG через `usd("robinhood", …, "USDG", 6, "global-dollar", "USDG")`, акции через `volatile("robinhood", …, 18, <id>)`. Комментарий над записью: откуда адреса (залоги Lighter Robinhood), что сверено на чейне и в CoinGecko и что полного реестра токенов Robinhood нет (ADR-0002). Добавить в `networks`.

- [ ] **Step 5: Live check** — одноразовый скрипт в scratchpad вызывает `buildSnapshot` из собранного `packages/domain` с `evmAddresses: [{ address: "0xbeefbeefbEEfbeeFBeefbeEfBEefBeefbeEfbeef" }]` и только этой Сетью; ожидание: Холдинги ETH (~0.0015) и USDG (1), `unavailableSources` пуст.

- [ ] **Step 6: Run domain tests and typecheck** — `pnpm --filter @crypto-tracker/domain test && pnpm --filter @crypto-tracker/domain typecheck`, PASS.

- [ ] **Step 7: Commit** — `feat: Сеть Robinhood Chain — ETH, USDG и токены акций`

---

### Task 3: Флаг `lighter-rh` в Списке, на странице Адресов и в импорте

**Files:**
- Modify: `packages/domain/src/watchlist.ts` (тип ~273, умолчания ~278, `setPerpDex` ~382, зерно из конфига ~503, разбор JSON ~537–561)
- Modify: `apps/web/src/AddressesPage.tsx` (~395–434), `apps/web/src/App.tsx:61`, `apps/web/src/watchlistImport.ts:47-70`, `apps/web/src/config.example.ts:135`
- Modify: `apps/api/src/watchlist/watchlist.input.ts:19`
- Test: `packages/domain/src/watchlist.test.ts`, `apps/web/src/watchlistImport.test.ts`, `apps/api/src/watchlist/watchlist.test.ts`

**Interfaces:**
- Consumes: `PERP_DEX_IDS`, `PerpDexId` из Task 1.
- Produces: `Watchlist.perpDexes: Record<PerpDexId, boolean>`; `setPerpDex(list, dex: PerpDexId, enabled)`.

- [ ] **Step 1: Write the failing tests:**
  - `watchlist.test.ts`: `setPerpDex(list, "lighter-rh", true)` ставит только этот флаг; разбор JSON `{"entries":[],"perpDexes":{"lighter":true}}` даёт `perpDexes["lighter-rh"] === false`; экспорт→разбор сохраняет `"lighter-rh": true`; конфиг с `perpDexes: { "lighter-rh": true }` даёт Список с флагом.
  - `watchlistImport.test.ts`: тело импорта несёт `perpDexes["lighter-rh"]`.
  - `apps/api` `watchlist.test.ts`: `PUT`/импорт с `perpDexes: { "lighter-rh": true }` сохраняет флаг и отдаёт его обратно.

- [ ] **Step 2: Run to verify they fail** — `pnpm test`, новые тесты FAIL.

- [ ] **Step 3: Implement.** Везде, где перечислены `hyperliquid`/`lighter`, — перебор `PERP_DEX_IDS` вместо ручного перечня (тип, умолчания, разбор, импорт). `PERP_DEXES` в API — `= PERP_DEX_IDS` из домена. На странице Адресов — третья галочка «Lighter Robinhood» (подпись из `SOURCE_TITLES`), условие «перп-дексы включены» — `PERP_DEX_IDS.some(...)`. Ключ состава в `App.tsx` строится из всех флагов `PERP_DEX_IDS`, а не из двух букв. `config.example.ts` — `"lighter-rh": false` с однострочным комментарием.

- [ ] **Step 4: Run** — `pnpm typecheck && pnpm test`, PASS.

- [ ] **Step 5: Commit** — `feat: галочка Lighter Robinhood на странице Адресов`

---

### Task 4: Документы и проверка в браузере

**Files:**
- Modify: `README.md` (раздел про перп-дексы и Сети), `CONTEXT.md` — только если там перечислены перп-дексы или Сети поимённо.

- [ ] **Step 1: Docs.** README: Lighter Robinhood рядом с Lighter; Robinhood Chain в списке Сетей; строка о том, что при переопределённом `stableSymbols` в личном конфиге USDG дописывается руками.

- [ ] **Step 2: UI check по CLAUDE.md** — `pnpm dev`, страница Адресов: включить «Lighter Robinhood» для `0xbeef…beef`; главная: Снимок содержит Источники «Lighter Robinhood» и «Robinhood Chain», `unavailableSources` пуст; консоль без `[ui-check]`; прокрутка до конца в тёмной и светлой теме; боковая панель Актива USDG и Источника «Lighter Robinhood».

- [ ] **Step 3: Spec status** — `.scratch/lighter-robinhood/spec.md`: `**Status:** done`.

- [ ] **Step 4: Commit** — `docs: Lighter Robinhood и Robinhood Chain в README`
