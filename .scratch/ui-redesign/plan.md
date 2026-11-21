# Редизайн главной и боковой панели — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Главная, боковая панель и Адреса выглядят и ведут себя так, как в утверждённых макетах: одна модель строки, числа без шумных нулей, пыль свёрнута, Адреса стали модалкой, у всего значимого есть тултип.

**Architecture:** Всё решаемое без DOM — форматирование чисел, подписи строк, отделение пыли, подсказка о ярлыках, разбор маршрутов, круг тем, разбор текста тултипа — выносится в чистые функции с тестами Vitest (среда `node`, DOM-тестов в проекте нет). Компоненты React собираются поверх них. Общие для страницы вещи — тултип, тост, копирование Адреса, поведение диалога (фокус, Escape, блокировка прокрутки) — живут по одному разу в `apps/web/src/ui/`. Правильность разметки проверяется в браузере по правилу «UI checks» из `CLAUDE.md`.

**Tech Stack:** TypeScript, React 19, Vite 6, Vitest 3, обычный CSS (`apps/web/src/styles.css`), домен — `@crypto-tracker/domain` исходниками.

**Spec:** `.scratch/ui-redesign/spec.md`. Макеты — источник истины для расстояний, кеглей и порядка блоков:
- главная, панель и модалка: https://claude.ai/code/artifact/dfa3f7a8-c417-4154-a049-81547a10c395
- панель, пять состояний: https://claude.ai/code/artifact/a4a9d1d0-3d28-46b1-a7ff-d03fcf462b62

Макеты читаются инструментом Artifact (`action: "read"`), не WebFetch. CSS-правила макетов переносятся в `styles.css` на существующие токены; новых токенов три: `--ink-faint`, `--line-soft`, `--row-hover`, плюс `--tip-bg`/`--tip-ink`, `--scrim`, `--shadow`. Значения для обеих тем — из макета главной.

## Global Constraints

- Границы: стоимость `0 < v < 0,01` → `«<0,01 $»`; доля `0 < s < 0,001` → `«<0,1 %»`. Правило общее для главной и панели.
- Пыль: Место (или форма, или Сеть Адреса) с `valueUsd < 0.01` **или** `valueUsd / стоимость строки < 0.001`. Место без цены (`valueUsd === undefined`) пылью не бывает никогда — прятать неоценённое значит тихо занижать.
- Количество — значимыми цифрами, усечением, а не округлением (показанное количество не больше настоящего, `format.ts`): `≥ 1` — не больше двух знаков после запятой, хвостовые нули убраны (`1 019,72`, `1 210`, `667`); `< 1` — две значащие цифры (`0,0061`, `0,00023`, `0,001`). Считается по `bigint`, без `number`.
- Хвост Источников на главной: Источники с долей `< 0.01` уходят в «Остальные N»; та же свёртка определяет панель `#/sources/others` и крошку «Остальные» в панели Источника.
- Тримап: имя у плитки от `w ≥ 56 && h ≥ 28`; число от `w ≥ 70 && h ≥ 46`; доля к числу от `w ≥ 130`.
- Круг темы: системная → тёмная → светлая → системная. `aria-label` и тултип: «Тема: системная» и т. д.
- Анимации: вход панели и модалки 160–180 мс; всё движение выключено под `@media (prefers-reduced-motion: reduce)`.
- Зазоры главной задаёт только `.dashboard { gap }` (`DASHBOARD_GAP_PX = 16`). Новые блоки кладутся в колонку без `margin-top`. Модалка и панель — вне колонки.
- Маршруты панели не меняются. `#/addresses` теперь открывает модалку поверх главной; добавляются `#/addresses/label` (фокус в первое пустое поле ярлыка) и `#/addresses/label/<Адрес>` (фокус в поле этого Адреса).
- Тексты интерфейса и комментарии в коде — по-русски, в стиле окружающего кода (объясняют «почему»). Термины словаря — с большой буквы: Актив, Адрес, Источник, Сеть, Место, Снимок, Кошелёк, Портфель.
- Домен (`packages/domain`) и сервер (`apps/api`) не трогаются.

## Review Focus

- Место без цены рядом с копеечными Местами: остаётся видимой строкой с «без цены», в пыль не уходит (тест в Task 2).
- EVM-Адрес в Списке записан с контрольной суммой, а в Снимке строчными: строка модалки всё равно находит свою стоимость и Источники (тест в Task 2).
- Пересборка Снимка при открытой панели или модалке: фокус не прыгает на крестик заново, ввод в поле ярлыка не теряется (браузерная проверка в Task 5 и Task 6; `useDialog` срабатывает только на монтировании).
- Подпись «5 мин назад» стареет сама, без пересборки (браузерная проверка в Task 4, `useNow`).
- Источник, у Мест которого несколько Адресов: строки под суммой нет, Адрес стоит в подписи каждой строки (тест в Task 2).

---

### Task 1: Числа и моменты

**Files:**
- Modify: `apps/web/src/format.ts`
- Create: `apps/web/src/format.test.ts`

**Interfaces:**
- Produces:
  - `formatUsd(valueUsd: number): string` — прежняя, плюс граница `«<0,01 $»`.
  - `formatShare(share: number): string` — прежняя, плюс граница `«<0,1 %»`.
  - `formatQuantity(amount: bigint, decimals: number): string` — значимые цифры по Global Constraints.
  - `sumAmounts(parts: { amount: bigint; decimals: number }[]): { amount: bigint; decimals: number }` — приводит к наибольшему `decimals` умножением на `10n ** BigInt(разница)` и складывает.
  - `formatAgo(at: Date, now: Date): string` — `< 60 с` → «только что»; `< 60 мин` → «N мин назад»; `< 24 ч` → «N ч назад»; дальше — `formatSnapshotMoment(at)`.
  - `formatSnapshotMoment(at: Date): string` — «5 сентября в 23:47» (`toLocaleDateString("ru-RU", { day: "numeric", month: "long" })` + `" в "` + часы:минуты с ведущим нулём).
  - `formatAmount` и `formatMoment` остаются без изменений.

- [ ] **Step 1: Write the failing tests** в `format.test.ts`. Пробел-разделитель разрядов — неразрывный, в ожиданиях писать ` `; знак валюты отделён тоже неразрывным (как отдаёт `toLocaleString`) — сравнивать через `.replace(/\s/g, " ")`.
  - `formatUsd`: `0.004` → `"<0,01 $"`; `0.01` → `"0,01 $"`; `0` → `"0,00 $"`; `1019.72` → `"1 019,72 $"`; `-5` → `"-5,00 $"` (граница только для положительных).
  - `formatShare`: `0.0004` → `"<0,1 %"`; `0.001` → `"0,1 %"`; `0` → `"0,0 %"`; `0.593` → `"59,3 %"`.
  - `formatQuantity`: `(1019720000n, 6)` → `"1 019,72"`; `(1210000000n, 6)` → `"1 210"`; `(6116n, 6)` → `"0,0061"`; `(230n, 6)` → `"0,00023"`; `(1000n, 6)` → `"0,001"`; `(667_000000000000000000n, 18)` → `"667"`; `(1_999n, 3)` → `"1,99"` (усечение, не `"2"`); `(0n, 6)` → `"0"`; `(5n, 0)` → `"5"`.
  - `sumAmounts`: `[{1_000000n, 6}, {1_00000000n, 8}]` → `{ amount: 2_00000000n, decimals: 8 }`; `[]` → `{ amount: 0n, decimals: 0 }`.
  - `formatAgo`: разница 30 с → «только что»; 5 мин → «5 мин назад»; 3 ч → «3 ч назад»; 2 дня → то же, что `formatSnapshotMoment(at)`.
  - `formatSnapshotMoment(new Date(2026, 8, 5, 23, 47))` → «5 сентября в 23:47»; `new Date(2026, 8, 5, 9, 5)` → «5 сентября в 09:05».

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm --filter @crypto-tracker/web test -- format`
Expected: FAIL — `formatQuantity`, `sumAmounts`, `formatAgo`, `formatSnapshotMoment` не экспортируются, границы не соблюдены.

- [ ] **Step 3: Implement** в `format.ts`. `formatQuantity` работает над строкой цифр, как `formatAmount`: при целой части `> 0` — `formatAmount(amount, decimals, 2)`; иначе индекс первой ненулевой цифры дроби `i`, дробь режется до `i + 2` знаков, хвостовые нули убираются. Знак «−» — как в `formatAmount`.

- [ ] **Step 4: Run tests** — `pnpm --filter @crypto-tracker/web test -- format`, PASS.

- [ ] **Step 5: Commit** — `feat: числа без шумных нулей — значимые цифры и «<0,01 $»`

---

### Task 2: Модель строки, пыль и подсказки — чистые функции

**Files:**
- Create: `apps/web/src/dashboard/rowModel.ts`, `apps/web/src/dashboard/rowModel.test.ts`
- Modify: `apps/web/src/dashboard/fold.ts`, `apps/web/src/dashboard/fold.test.ts`
- Modify: `apps/web/src/dashboard/routes.ts`, `apps/web/src/dashboard/routes.test.ts`
- Modify: `apps/web/src/theme.ts`
- Create: `apps/web/src/theme.test.ts`
- Create: `apps/web/src/ui/tip.ts`, `apps/web/src/ui/tip.test.ts`

**Interfaces:**
- Consumes: типы `AssetPlace`, `AssetRow`, `AddressRow`, `SourceRow` из `@crypto-tracker/domain/slices`; `WatchedEntry` из `@crypto-tracker/domain/watchlist`; `kindTitle`, `shortAddress`, `sourceTitles` из `dashboard/details.tsx` (переезжают в `rowModel.ts`, `details.tsx` удаляется в Task 5 — до тех пор `details.tsx` реэкспортирует их из `rowModel.ts`).
- Produces (`rowModel.ts`):
  - `plural(count: number, one: string, few: string, many: string): string` — переезжает из `Drawer.tsx` без изменений («1 форма», «2 формы», «5 форм»).
  - `nameList(names: string[], max = 4): string` — без повторов; `> max` → «a, b, c, d и ещё N».
  - `kindTitle`, `shortAddress`, `sourceTitles` — переезжают как есть.
  - `DUST_USD = 0.01`, `DUST_SHARE = 0.001`.
  - `isDust(valueUsd: number | undefined, rowValueUsd: number): boolean`.
  - `splitDust<T>(items: T[], valueOf: (item: T) => number | undefined, rowValueUsd: number): { kept: T[]; dust: T[]; dustValueUsd: number }`.
  - `assetSub(row: AssetRow): string` — «Ethereum, Tron, TON · стабильный»; при `forms.length > 1` — «2 формы · Solana, Hyperliquid»; Источники — `nameList` по Местам не-пыли; в конец «часть без цены», если `hasUnpriced`.
  - `addressSub(row: AddressRow): string` — `nameList` Источников не-пыли · `nameList` символов Активов не-пыли («Ethereum · USDT, ETH»); у строки без Адреса первым идёт `kindTitle(row.sourceKind)` («биржа · USDT, BTC»); «часть без цены» в конец.
  - `addressTitle(row: AddressRow): { text: string; mono: boolean }` — ярлык Кошелька; иначе `shortAddress(address)` с `mono: true`; иначе `row.title`.
  - `sourceSub(row: SourceRow): string` — `kindTitle` · `nameList` символов Мест не-пыли («он-чейн · USDT, ETH, VSN»).
  - `singleAddress(places: AssetPlace[]): string | undefined` — Адрес, если он один и есть у всех Мест.
  - `assetIdentityByKey(rows: AssetRow[]): Map<string, string>` — `place.assetKey` → `row.identity`; нужна панели Источника, чтобы символ вёл в панель Актива.
  - `labelNudge(entries: WatchedEntry[]): { text: string; link: string } | undefined` — нет Адресов без ярлыка → `undefined`; все без ярлыка → `{ text: "Ни у одного Адреса нет ярлыка Кошелька.", link: "Дать ярлыки" }`; один → `{ "У 1 Адреса нет ярлыка Кошелька.", "Дать ярлык" }`; N → `{ "У N Адресов нет ярлыка Кошелька.", "Дать ярлыки" }`. Хвост фразы «, и строки станут читаться словами.» дописывает разметка.
  - `entrySummary(entry: WatchedEntry, rows: AddressRow[]): { valueUsd: number; sources: string } | undefined` — строка разреза для Адреса Списка; EVM сравнивается без учёта регистра, остальные семейства — точно.
- Produces (`fold.ts`): `SOURCE_MIN_SHARE = 0.01`; `foldSmall<Row extends { valueUsd: number; share: number }>(rows: Row[], minShare: number): Folded<Row>`; `foldSources<Row …>(rows: Row[]): Folded<Row>` = `foldSmall(rows, SOURCE_MIN_SHARE)`.
- Produces (`routes.ts`): `ADDRESSES_ROUTE = "#/addresses"`; `addressesRoute(focus?: "first" | string): string` → `#/addresses`, `#/addresses/label`, `#/addresses/label/<encodeURIComponent(Адрес)>`; `parseAddresses(hash: string): { focus?: "first" | string } | undefined`. `#/addresses/others` по-прежнему разбирает `parseDrawer`, а не `parseAddresses`.
- Produces (`theme.ts`): `nextTheme(theme: Theme): Theme`; `THEMES[].title` — строчными («системная», «тёмная», «светлая»), их больше никто не показывает с большой буквы.
- Produces (`ui/tip.ts`): текст тултипа — строка `"Главное|k:тихая строка|k:ещё одна"`; `parseTip(raw: string): { main: string; keys: string[] }`.

- [ ] **Step 1: Write the failing tests.** Конструкторы строк для тестов — маленькие фабрики в начале `rowModel.test.ts` (`place({ sourceTitle, valueUsd, address?, assetKey?, symbol? })`), не копии Снимка.
  - `rowModel.test.ts`:
    - `isDust`: `(0.004, 100)` → true; `(0.05, 100)` → true (0,05 % строки); `(0.1, 100)` → false; `(undefined, 100)` → false; `(0.01, 5)` → false.
    - `splitDust`: Места `[1019.72, 0.005, undefined, 0.0001]` при строке `1019.73` → `kept` — первое и без цены, `dust` — два, `dustValueUsd ≈ 0.0051`.
    - `nameList(["a","b","a"])` → «a, b»; шесть имён при `max = 4` → «a, b, c, d и ещё 2».
    - `assetSub`: одна форма, Места Ethereum 1 019 $, Tron 1 210 $, Arbitrum One 0,005 $, стабильный → «Ethereum, Tron · стабильный»; две формы с Местами Solana и Hyperliquid → «2 формы · Solana, Hyperliquid».
    - `addressSub`: Адрес с Источниками Ethereum (1 048 $) и Base (0,004 $), Активами USDT и ETH → «Ethereum · USDT, ETH»; строка биржи (`sourceKind: "exchange"`) → начинается с «биржа · ».
    - `addressTitle`: с ярлыком «холодный» → `{ text: "холодный", mono: false }`; без ярлыка `0xcafecAfecAfecafecaFecaFEcaFecAfecafEcaFe` → `{ text: "0xcafe…caFe", mono: true }`.
    - `singleAddress`: два Места на одном Адресе → этот Адрес; на двух разных → `undefined`; одно Место без Адреса → `undefined`.
    - `labelNudge`: все три случая и `undefined` по контракту выше; пустой Список → `undefined`.
    - `entrySummary`: Список с `0xcafecAfecAfe…caFe`, разрез с `0xcafecafecafe…cafe` → находится; TON-Адрес другим регистром → `undefined`.
  - `fold.test.ts`: `foldSources` над долями `[0.6, 0.3, 0.05, 0.009, 0.001]` → `top` длины 3, в хвосте 2, `share ≈ 0.01`.
  - `routes.test.ts`: `parseAddresses("#/addresses")` → `{}`; `"#/addresses/label"` → `{ focus: "first" }`; `addressesRoute("0xAb")` разбирается обратно в `{ focus: "0xAb" }`; `"#/addresses/others"` → `undefined`; `"#/"` → `undefined`.
  - `theme.test.ts`: `nextTheme("system") === "dark"`, `"dark"` → `"light"`, `"light"` → `"system"`.
  - `tip.test.ts`: `parseTip("Стабильные — 1 $|k:USDT, USDC")` → `{ main: "Стабильные — 1 $", keys: ["USDT, USDC"] }`; `parseTip("k:Открыть панель")` → `{ main: "", keys: ["Открыть панель"] }`.

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm --filter @crypto-tracker/web test`
Expected: новые тесты FAIL (модулей и функций нет); прежние — PASS.

- [ ] **Step 3: Implement** функции по контрактам выше. `details.tsx` и `Drawer.tsx` импортируют `plural`, `kindTitle`, `shortAddress`, `sourceTitles` из `rowModel.ts`, `App.tsx` — `ADDRESSES_ROUTE` из `routes.ts` (вместо собственной константы). Поведение страницы в этой задаче не меняется.

- [ ] **Step 4: Run tests and typecheck** — `pnpm --filter @crypto-tracker/web test && pnpm --filter @crypto-tracker/web typecheck`, PASS.

- [ ] **Step 5: Commit** — `feat: модель строки и пыль — подписи, пороги и подсказка о ярлыках`

---

### Task 3: Тултип, тост, копирование Адреса и поведение диалога

**Files:**
- Create: `apps/web/src/ui/Tooltip.tsx`, `apps/web/src/ui/toast.tsx`, `apps/web/src/ui/CopyAddress.tsx`, `apps/web/src/ui/useDialog.ts`
- Modify: `apps/web/src/App.tsx` (смонтировать `<Tooltip />` и `<Toaster />` один раз в корне), `apps/web/src/styles.css` (блоки «тултип» и «тост» из макета главной, новые токены из Architecture)

**Interfaces:**
- Consumes: `parseTip` из Task 2; `shortAddress` из `rowModel.ts`; `HOME_ROUTE` из `routes.ts`.
- Produces:
  - `<Tooltip />` — один на страницу. Слушает `mouseover`/`mousemove` на `document`, ищет ближайший `[data-tip]`, рисует `parseTip` нодами React (без `innerHTML`), держится у курсора со сдвигом `+14/+16` и не вылезает за окно (логика — как `mousemove` в скрипте макета главной). `role="tooltip"`.
  - `toast(message: string): void` и `<Toaster />` — `toast` шлёт `CustomEvent("app:toast")` на `window`, `Toaster` показывает последнее сообщение 1800 мс внизу по центру, `role="status"`.
  - `<CopyAddress address: string; short?: boolean />` — кнопка `.copy`: моноширинный текст (`shortAddress` при `short`, по умолчанию `true`), `data-tip={`${address}|k:Нажмите, чтобы скопировать`}`, по клику `navigator.clipboard?.writeText(address)` и `toast("Адрес скопирован")`; если буфер недоступен — `toast("Буфер обмена недоступен")`.
  - `useDialog(initialFocus: RefObject<HTMLElement | null>): void` — на монтировании запоминает `document.activeElement`, фокусирует `initialFocus.current`, ставит `document.body.style.overflow = "hidden"`, вешает `Escape` → `window.location.hash = HOME_ROUTE`; на размонтировании возвращает прокрутку и фокус (если элемент ещё в документе). Эффект с пустыми зависимостями: перерисовка от пересборки Снимка фокус не трогает.

- [ ] **Step 1: Implement** четыре модуля и стили. Тесты не пишутся: логика, которую можно проверить без DOM, вынесена в `parseTip` (Task 2); остальное — работа с документом, её проверяет браузер.

- [ ] **Step 2: Temporary wiring for the check.** Повесить `data-tip="Проверка|k:тихая строка"` на заголовок `h1` главной и вызвать `toast("Проверка")` по клику на него. Убрать перед коммитом.

- [ ] **Step 3: Browser check.** `pnpm dev`, открыть страницу, навести на заголовок: тултип у курсора, вторая строка тусклее, у правого края окна тултип перескакивает влево. Клик: тост внизу, исчезает через ~2 с. Обе темы: тултип тёмный на светлой и светлый на тёмной. В консоли нет `[ui-check]`.

- [ ] **Step 4: Typecheck and tests** — `pnpm --filter @crypto-tracker/web typecheck && pnpm --filter @crypto-tracker/web test`, PASS.

- [ ] **Step 5: Commit** (без временной проводки) — `feat: один тултип на страницу, тост и копирование Адреса`

---

### Task 4: Главная — шапка, сумма, виджеты, тримап

**Files:**
- Modify: `apps/web/src/App.tsx`, `apps/web/src/dashboard/TotalCard.tsx`, `apps/web/src/dashboard/ThemeToggle.tsx`, `apps/web/src/dashboard/ShareWidget.tsx`, `apps/web/src/dashboard/BarWidget.tsx`, `apps/web/src/dashboard/Donut.tsx`, `apps/web/src/dashboard/TreemapWidget.tsx`, `apps/web/src/styles.css`
- Create: `apps/web/src/ui/useNow.ts`

**Interfaces:**
- Consumes: Task 1 (`formatAgo`, `formatSnapshotMoment`, `formatUsd`, `formatShare`), Task 2 (`assetSub`, `addressSub`, `addressTitle`, `sourceSub`, `nameList`, `plural`, `labelNudge`, `foldSources`, `nextTheme`, `addressesRoute`), Task 3 (`toast`, `data-tip`).
- Produces:
  - `useNow(intervalMs = 30_000): Date`.
  - `ShareRow` получает `mono?: boolean` (имя моноширинным) и `tip?: string` (вторая строка тултипа); `sub` становится `string`.
  - `TreemapRow` получает `sub?: string`; `TreemapView` — третий вид `{ id: "source", title: "По Источнику", rows, othersHref: drawerRoute({ kind: "source-others" }) }`.
  - `BarWidget` получает `othersHref?: string` и `fold?: (rows: ShareRow[]) => Folded<ShareRow>`; без `fold` рисует все строки, как раньше.
  - `TotalCard` получает `at?: Date`.
  - `ThemeToggle` — одна кнопка-иконка 38×38 (`aria-label` и `data-tip` «Тема: <title>|k:Нажатие переключает по кругу»), по клику `onChange(nextTheme(theme))`; иконки — три SVG (половина круга для системной, луна, солнце).

- [ ] **Step 1: Шапка.** Слева только `h1` «Портфель» (строка «Снимок собран …» уходит в карточку суммы). Справа по порядку макета: «Адреса N» (ссылка на `ADDRESSES_ROUTE`), «Обновить» с `.ago` = `formatAgo(shown.at, useNow())` (или «Снимка ещё нет») и спиннером вместо `.ago` при `isLoading`, `data-tip` «Снимок собран <formatSnapshotMoment>|k:Пересобрать Снимок по всем Адресам»; иконка темы. Кнопка «Обновить» во время сборки не нажимается. Ручное обновление после успеха вызывает `toast("Снимок пересобран")`: `refresh` принимает `{ manual?: boolean }`, авто-пересборка по правке Списка тоста не даёт.

- [ ] **Step 2: Карточка суммы.** Слева сумма 46 px (приглушается при `busy`, как сейчас), справа столбиком: «Снимок собран <formatSnapshotMoment(at)>» и, пока `previous` нет, серый прочерк с текстом «прошлого Снимка нет» и `data-tip="Разница появится вместе с историей Снимков"`. С `previous` — прежняя `Delta`.

- [ ] **Step 3: Строка одной модели** в `ShareWidget` и `BarWidget`: сетка `12px | minmax(0,1fr) | auto | 4.2em`, мин. высота 44 px; имя жирно (`.name`, моноширинно при `mono`), под ним `.sub`; справа стоимость и доля; ничего не переносится (`ellipsis`). При наведении строка подсвечивается, на месте доли появляется стрелка «раскрыть». Строка «Остальные N» — тусклое имя со счётчиком, подпись — `nameList` имён хвоста. Классы и размеры — по блоку «строки одной модели» макета главной.

- [ ] **Step 4: Донат ↔ строки.** `ShareWidget` держит `hotKey: string | undefined`. Наведение на сектор или строку ставит ключ; `Donut` получает `hotKey` и при нём приглушает остальные секторы до 0,35 и утолщает горячий до 17; строка с этим ключом подсвечена. Уход мыши с виджета сбрасывает. `<title>` в секторах заменяется на `data-tip` «<имя> — <стоимость> · <доля>|k:<sub>».

- [ ] **Step 5: Полосы.** Сегменты стабильности, вида Источника и Источников получают `data-tip`: «Стабильные — <$> · <%>|k:<nameList символов стабильных Активов>» (волатильные — так же); «Он-чейн — …|k:<nameList Источников этого вида>». Строки вида Источника: подпись «9 Сетей» (`plural(n, "Сеть", "Сети", "Сетей")`) у он-чейна и `nameList` у остальных. Виджет «По Источнику» вызывается с `fold={foldSources}` и `othersHref={drawerRoute({ kind: "source-others" })}`, строки подписаны `sourceSub`.

- [ ] **Step 6: Подписи строк** Активов и Адресов в `App.tsx` — `assetSub`/`addressSub`/`addressTitle`; прежние локальные `assetSub` и сборка `sub` у `addressRows` удаляются. У строки Адреса без ярлыка `tip` — полный Адрес.

- [ ] **Step 7: Подсказка о ярлыках** под строками виджета «По Адресу»: `labelNudge(stored.list.entries)`; если есть — `<p className="nudge">{text} <a href={addressesRoute("first")}>{link}</a>, и строки станут читаться словами.</p>`. Это не блок колонки, а часть карточки — правило зазоров её не касается.

- [ ] **Step 8: Тримап.** Третий вид «По Источнику» из `slices.source.rows` с `sub = sourceSub(row)`. Подпись плитки в верхнем левом углу; пороги имени, числа и доли — из Global Constraints; у плитки «Остальные · N» имя и сумма по тем же порогам. Плитки хвоста (`rank ≥ 5` и «Остальные») — класс `dim`, текст `var(--ink)` в светлой теме и белый в тёмной. `title` у плиток заменяется на `data-tip` «<имя> — <$> · <%>|k:<sub или «Открыть панель»>». Высота карты 320 px.

- [ ] **Step 9: Микровзаимодействия** в `styles.css`: спиннер (12 px, 700 мс), подсветка строки 120 мс, `@media (prefers-reduced-motion: reduce)` гасит `animation` и `transition` у всего.

- [ ] **Step 10: Typecheck and tests** — `pnpm --filter @crypto-tracker/web typecheck && pnpm --filter @crypto-tracker/web test`, PASS.

- [ ] **Step 11: Browser check** по «UI checks» из `CLAUDE.md`: страница целиком в тёмной и светлой теме, сверка с макетом главной; нет `[ui-check]` в консоли; через 1–2 минуты после загрузки «только что» сменилось на «1 мин назад» без пересборки; переключение темы проходит три состояния по кругу; хвост Источников свёрнут и ведёт в `#/sources/others`; тримап переключается на третий вид.

- [ ] **Step 12: Commit** — `feat: главная в новой модели строки — шапка, сумма с моментом, тримап по Источнику`

---

### Task 5: Боковая панель

**Files:**
- Modify: `apps/web/src/dashboard/Drawer.tsx`, `apps/web/src/styles.css`
- Create: `apps/web/src/dashboard/PanelRows.tsx`
- Delete: `apps/web/src/dashboard/details.tsx` (всё нужное уже в `rowModel.ts` и `PanelRows.tsx`)

**Interfaces:**
- Consumes: Task 1 (`formatQuantity`, `sumAmounts`, `formatUsd`, `formatShare`), Task 2 (`splitDust`, `isDust`, `singleAddress`, `assetIdentityByKey`, `addressTitle`, `foldSources`, `plural`, `addressesRoute`), Task 3 (`CopyAddress`, `useDialog`).
- Produces (`PanelRows.tsx`):
  - `<PanelRow name: ReactNode; sub?: ReactNode; valueUsd: number | undefined; amount?: string; share?: number />` — сетка `minmax(0,1fr) | auto`, мин. высота 52 px; справа жирно стоимость (`«без цены»` при `undefined`, класс `lt` для `«<0,01 $»`), под ней мелко `amount`; с `share` — третья колонка доли (панель «Остальные»).
  - `<FormSection color: string; title: string; valueUsd: number; amount: string />` — заголовок формы с цветной точкой; следующий за ним список сдвинут на 16 px.
  - `<Dust summary: string; valueUsd: number>{children}</Dust>` — `details.dust` со стрелкой, в `summary` фраза и сумма.
  - `DrawerSlices` получает поле `assetIdentity: Map<string, string>` — `App.tsx` считает его через `assetIdentityByKey(slices.asset.rows)` в том же `useMemo`.

- [ ] **Step 1: Каркас.** `Drawer`: `useDialog(closeRef)`; шапка `.head` прилипает (`position: sticky; top: 0`, фон панели, нижняя линия `--line-soft`): крошка разреза тусклым текстом (ссылкой только «Остальные»), «/», текущее имя, крестик 40×40 с `ref={closeRef}`. Подложка — кнопка `.scrim`, по клику `HOME_ROUTE`. Тело — колонка с `gap: 18px`. Вход панели 180 мс. Под `@media (max-width: 640px)` панель — нижний лист: `top: auto; left: 0; width: 100%; max-height: 85vh; border-radius: 14px 14px 0 0`, вход снизу.

- [ ] **Step 2: Заголовок** (общий `Hero`): имя 20 px с тегом рядом, сумма 34 px, под ней одна строка `.meta` через « · »:
  - Актив: тег «стабильный» (`data-tip="Курс держится у доллара|k:Считается в стабильной части Портфеля"`), «часть без цены» тегом при `hasUnpriced`; meta — доля Портфеля · `formatQuantity` суммы (`sumAmounts` по Местам) и символ.
  - Источник: тег `kindTitle` (у перп-декса `data-tip="Читается по Адресу без ключей"`); meta — доля · «счёт <CopyAddress>», если `singleAddress(row.places)` есть.
  - Адрес: с ярлыком — имя ярлык, в meta доля · `<CopyAddress>`; без ярлыка — имя `<CopyAddress>` (17 px, моноширинно), meta — доля · ссылка «Дать ярлык Кошельку» на `addressesRoute(row.address)`; строка биржи — имя `row.title`, тег `kindTitle(row.sourceKind)`, без ссылки. Тег «он-чейн»/«перп-декс» у Адреса — если все его Источники одного вида.
  - Остальные: без имени, meta — доля · «N Активов за верхушкой разреза» (для Источников и Адресов — свои существительные).

- [ ] **Step 3: Актив.** Места делятся `splitDust(row.places, p => p.valueUsd, row.valueUsd)`. Формы — секциями (`FormSection`, цвет `seriesColor(rank)`, заголовок «<символ формы> · <sourceTitles Мест формы>»), только если форм больше одной и вторая форма не пыль (`!isDust(forms[1].valueUsd, row.valueUsd)`); иначе Места не-пыли идут одним списком. Полоса форм — только если `forms[1].valueUsd / row.valueUsd ≥ 0.01`; легенда удаляется. Строка Места: имя — Источник (плюс « · <account>», если есть), подпись — ярлык Кошелька или `<CopyAddress>`; справа стоимость и `formatQuantity` с символом формы. Пыль: `Dust` с фразой «Ещё <plural(n, "Место", "Места", "Мест")>» + « в <plural(m, "форме", "формах", "формах")>», если пыль лежит в формах, которых нет среди показанных; внутри — секции по формам.

- [ ] **Step 4: Источник.** Места делятся так же. Строка: имя — символ ссылкой `drawerRoute({ kind: "asset", identity })` по `assetIdentity.get(place.assetKey)` (без ссылки, если не нашлось); подпись — «<доля внутри Источника> Источника» · Адрес Места (только если `singleAddress` нет) · «стабильный»; справа стоимость и количество. Пыль — «Ещё N Мест». Крошка «Остальные» и хвост `#/sources/others` — по `foldSources`, не по `foldTail`.

- [ ] **Step 5: Адрес.** Под заголовком — ряд чипов «В каких Сетях»: цветная точка (`seriesColor(rank)`, у пыльной Сети — `--series-other`), имя, жирная стоимость; без отступа сверху сверх `gap`. Строки — Активы Адреса; в каждом Активе Места делятся `splitDust(asset.places, …, row.valueUsd)`: строка Актива показывает сумму и количество Мест не-пыли, подпись — `nameList` их Сетей · «стабильный»; имя — символ ссылкой в панель Актива. Пыльные Места всех Активов — в одном `Dust`: «Ещё N Мест на <nameList Сетей>», строки внутри — символ, подпись «<Сеть>».

- [ ] **Step 6: Остальные.** `PanelRow` с `share`: имя ссылкой, подпись — `assetSub`/`sourceSub`/`addressSub` строки.

- [ ] **Step 7: Typecheck and tests** — `pnpm --filter @crypto-tracker/web typecheck && pnpm --filter @crypto-tracker/web test`, PASS.

- [ ] **Step 8: Browser check:** открыть панели USDT, Lighter, Адрес без ярлыка, «Остальные» Активов и Источников, сверить с макетом панели в обеих темах. Шапка прилипает при прокрутке длинной панели; фокус на крестике при открытии и на исходной строке после Escape; фон не прокручивается; клик по Адресу копирует и показывает тост; пыль раскрывается. Нажать «Обновить» при открытой панели — фокус не перескакивает. Ширина окна 400 px — нижний лист.

- [ ] **Step 9: Commit** — `feat: панель детализации — одна колонка чисел, свёрнутая пыль, прилипающая шапка`

---

### Task 6: Адреса — модалка вместо страницы

**Files:**
- Create: `apps/web/src/AddressesModal.tsx` (из `AddressesPage.tsx`)
- Delete: `apps/web/src/AddressesPage.tsx`
- Modify: `apps/web/src/App.tsx`, `apps/web/src/styles.css`

**Interfaces:**
- Consumes: Task 2 (`parseAddresses`, `entrySummary`, `nameList`), Task 3 (`useDialog`, `CopyAddress`, `toast`), Task 1 (`formatUsd`).
- Produces: `AddressesModal` с пропсами `AddressesPage` без `onBack`, плюс `focus?: "first" | string` и `rows: AddressRow[] | undefined` (строки разреза по Адресу для подписи стоимостью и Источниками).

- [ ] **Step 1: Маршрут.** `App.tsx` больше не возвращается рано на `#/addresses`: главная рисуется всегда, а при `parseAddresses(route) !== undefined` поверх неё — `AddressesModal` (вне `.dashboard`). Ссылки на `ADDRESSES_ROUTE` в шапке и в заметке о пустом Списке остаются.

- [ ] **Step 2: Каркас модалки.** Подложка-кнопка, окно `min(760px, 100%)`, `max-height: calc(100vh - 48px)`, своя прокрутка, вход 180 мс. Шапка — «Адреса <count>» · «что отслеживается и где искать средства» · крестик 40×40. `useDialog(ref)`: при `focus === "first"` — первое пустое поле ярлыка, при Адресе — поле этого Адреса (`data-label-for` у `input`), иначе крестик.

- [ ] **Step 3: Порядок тела** сверху вниз (стили — блок «модалка Адресов» макета главной):
  1. Предупреждения `canPersist` и `dropped` — как были.
  2. «Завести» одной строкой: сетка `minmax(0,1fr) 110px 150px auto`, кнопка `primary`; причина отказа и подсказка о семействе — под строкой, как были.
  3. Группы по Семейству — только непустые; заголовок `h3` с счётчиком; у EVM подсказка «Каждый Адрес проверяется во всех EVM-Сетях и на перп-дексах». Пустой Список — одна строка «Адресов пока нет — заведите первый выше».
  4. Перп-дексы одной строкой: «Перп-дексы без ключей:» и тумблеры `.switch` по `PERP_DEX_IDS`; подсказка о числе отмеченных Адресов и предупреждение «ни одного EVM-Адреса» — под строкой, как были.
  5. `Handover` — без изменений, если он не прячется сам.
  6. Подвал над верхней линией: «Список хранится в этом браузере и больше нигде.» (или прежний вариант при `serverImport`) + ссылка «Отменить последнюю правку» с `data-tip="Вернуть Список к N Адресам, каким он был до последней правки"` (только при `previous`); справа кнопки «Снять копию» (копирует `encodeWatchlist(list)` в буфер, `toast("Копия Списка в буфере")`, и раскрывает поле только для чтения с тем же текстом) и «Восстановить» (раскрывает поле ввода с кнопкой «Восстановить из копии» и прежним отчётом о слиянии).

- [ ] **Step 4: Строка Адреса** — сетка `minmax(0,1fr) 160px auto auto`: полная запись `<CopyAddress short={false}>`, под ней мелко «<formatUsd> · <sources>» из `entrySummary` (нет в Снимке — подпись не рисуется); тег «не читается» — как был; поле ярлыка правится на месте (`placeholder="ярлык Кошелька"`, `data-label-for={entry.address}`, `data-tip="Ярлык подписывает Адрес и виден сразу, без похода в сеть"`); тумблер «перп-счёт» у EVM при включённом перп-дексе — всегда виден у включённого, у выключенного только при наведении и `:focus-within` строки (`visibility`, не `display`, чтобы колонка не прыгала); «Убрать» — тихая ссылка, подтверждение в строке — как было. На ширине `≤ 640px` поле ярлыка уходит на свою строку.

- [ ] **Step 5: Typecheck and tests** — `pnpm --filter @crypto-tracker/web typecheck && pnpm --filter @crypto-tracker/web test`, PASS.

- [ ] **Step 6: Browser check:** «Адреса» в шапке открывает модалку с фокусом на крестике; ссылка подсказки под Адресами — с фокусом в первом пустом ярлыке; «Дать ярлык Кошельку» в панели Адреса — в поле этого Адреса. Ввести ярлык: строка главной под модалкой сразу подписана словом, Снимок не пересобирается, фокус из поля не уходит. Escape, крестик и клик мимо закрывают модалку и возвращают фокус. Завести и убрать тестовый Адрес; «Отменить последнюю правку» возвращает его. «Снять копию» → «Восстановить» той же копией даёт «ничего не прибавилось». Перезагрузка на `#/addresses` открывает модалку. Обе темы, нет `[ui-check]`.

- [ ] **Step 7: Commit** — `feat: Адреса — модалка поверх главной с ярлыками на месте`

---

### Task 7: Документы и итоговая проверка

**Files:**
- Modify: `.scratch/ui-redesign/spec.md` (`Status:`), `.scratch/dashboard-widgets/spec.md` (`Status:`), `README.md` (если описывает страницу Адресов или переключатель темы — проверить `grep -n "Адрес\|тем" README.md`)

- [ ] **Step 1:** В `ui-redesign/spec.md` — `Status: done`; в «Открытое» дописать отклонения реализации от макета, если они были (например, заголовок секции формы называет Сети формы, а не «мост», — у формы в разрезе нет признака моста). В `dashboard-widgets/spec.md` — `Status: done` с одной строкой «продолжение — `.scratch/ui-redesign/spec.md`».
- [ ] **Step 2:** Полный прогон — `pnpm typecheck && pnpm test`, PASS.
- [ ] **Step 3:** Финальная проверка в браузере по всем четырём пунктам «UI checks» из `CLAUDE.md`, обе темы, плюс `prefers-reduced-motion` (DevTools → Rendering → Emulate): панель и модалка появляются без анимации.
- [ ] **Step 4: Commit** — `docs: редизайн главной сделан — статусы спек`
