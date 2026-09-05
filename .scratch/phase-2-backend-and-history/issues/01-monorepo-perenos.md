# 01: Монорепо и переезд домена в общий пакет

**What to build:** Репозиторий превращается в монорепо pnpm с `apps/web`,
`apps/api` и `packages/domain`. Домен целиком переезжает в общий пакет, фронт
продолжает работать на нём же. Коммит содержит только перемещения и правку
путей импорта — ни одного изменения в логике.

**Blocked by:** —

**Status:** ready-for-agent

- [x] `pnpm-workspace.yaml` объявляет `apps/*` и `packages/*`
- [x] `apps/web` — сегодняшний фронт целиком: `App.tsx`, `main.tsx`,
      `dashboard/`, `format.ts`, `styles.css`, `theme.ts`, `watchlistStore.ts`,
      `config*.ts`, `index.html`, `vite.config.ts`
- [x] `packages/domain` — `types.ts`, `decimal.ts`, `sources.ts`, `prices.ts`,
      `retry.ts`, `watchlist.ts`, `base58.ts`, `bech32.ts`, `solanaAddress.ts`,
      `tonAddress.ts`, `tronAddress.ts`, `slices.ts`, `assets.ts`,
      `buildSnapshot.ts` вместе со своими тестами
- [x] `apps/api` — пустой каркас Nest, поднимается и отвечает на health-check
- [x] `pnpm test` и `pnpm typecheck` проходят из корня и покрывают оба пакета
- [x] `pnpm dev` поднимает фронт как раньше, дашборд собирает Снимок
- [x] Проверка по разделу «UI checks» в `CLAUDE.md`: страница выглядит
      как до переезда
- [x] В диффе нет содержательных правок — только перемещения и пути импорта
