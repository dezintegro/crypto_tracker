# 01: Монорепо и переезд домена в общий пакет

**What to build:** Репозиторий превращается в монорепо pnpm с `apps/web`,
`apps/api` и `packages/domain`. Домен целиком переезжает в общий пакет, фронт
продолжает работать на нём же. Коммит содержит только перемещения и правку
путей импорта — ни одного изменения в логике.

**Blocked by:** —

**Status:** ready-for-agent

- [ ] `pnpm-workspace.yaml` объявляет `apps/*` и `packages/*`
- [ ] `apps/web` — сегодняшний фронт целиком: `App.tsx`, `main.tsx`,
      `dashboard/`, `format.ts`, `styles.css`, `theme.ts`, `watchlistStore.ts`,
      `config*.ts`, `index.html`, `vite.config.ts`
- [ ] `packages/domain` — `types.ts`, `decimal.ts`, `sources.ts`, `prices.ts`,
      `retry.ts`, `watchlist.ts`, `base58.ts`, `bech32.ts`, `solanaAddress.ts`,
      `tonAddress.ts`, `tronAddress.ts`, `slices.ts`, `assets.ts`,
      `buildSnapshot.ts` вместе со своими тестами
- [ ] `apps/api` — пустой каркас Nest, поднимается и отвечает на health-check
- [ ] `pnpm test` и `pnpm typecheck` проходят из корня и покрывают оба пакета
- [ ] `pnpm dev` поднимает фронт как раньше, дашборд собирает Снимок
- [ ] Проверка по разделу «UI checks» в `CLAUDE.md`: страница выглядит
      как до переезда
- [ ] В диффе нет содержательных правок — только перемещения и пути импорта
