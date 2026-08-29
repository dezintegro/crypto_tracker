/** Единственная точка, через которую в систему входит внешний мир. */
export type Transport = (url: string, init?: TransportInit) => Promise<unknown>;

/**
 * Часть контракта transport: неуспешный ответ доносит статус и тело.
 * Без них читалка не отличит «аккаунта нет» от «Источник недоступен».
 *
 * Опознаётся по форме, а не по классу: transport инжектируемый, и обёртка
 * с логом, транспорт из воркера или вторая копия модуля после сборки дадут
 * ошибку другого класса с теми же полями.
 */
export type TransportError = Error & { status: number; body: unknown };

export function isTransportError(cause: unknown): cause is TransportError {
  return (
    cause instanceof Error &&
    typeof (cause as Partial<TransportError>).status === "number" &&
    "body" in cause
  );
}

export type TransportInit = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
};

/** Как узнать цену Актива в Базовой валюте. */
export type PriceRef =
  | { kind: "coin"; id: string }
  | { kind: "contract"; platform: string; contract: string }
  /**
   * Цена, известная без запроса: количество уже выражено в Базовой валюте
   * либо котировку отдал сам Источник вместе с остатком (так делает Lighter).
   * Оценка остаётся одна на всех, отдельного пути мимо неё не заводится.
   */
  | { kind: "fixed"; priceUsd: number }
  /**
   * Цена Актива системе неизвестна и спрашивать её негде: у Актива нет
   * проверенного идентификатора в источнике цен. Актив попадает в Снимок
   * с количеством и без стоимости и виден в unpricedAssets — сумма занижена
   * явно, а не оценена наугад по совпадению symbol.
   */
  | { kind: "unknown" };

/** То, чем владеют: нативная монета Сети либо токен. */
export type Asset = {
  /**
   * Ключ агрегации поперёк Источников. Не symbol: нативный и мостовой USDC
   * на Optimism отдают одинаковые symbol и name, различает их только ключ.
   */
  key: string;
  symbol: string;
  decimals: number;
  /** Объявленное назначение, а не наблюдаемое свойство цены. */
  stable: boolean;
  price: PriceRef;
};

/** Актив, заданный адресом контракта. */
export type TokenAsset = Asset & { contract: string };

/** Вид Источника определяет способ чтения, а не оформление. */
export type SourceKind = "onchain" | "perp-dex" | "exchange";

/** Прочитанное количество: Холдинг до оценки в Базовой валюте. */
export type Reading = {
  asset: Asset;
  /** Целое число в минимальных единицах Актива (ADR-0003). */
  amount: bigint;
  /** У биржи Адреса нет. */
  address?: string;
};

export type ReadContext = {
  transport: Transport;
  signal: AbortSignal;
};

/** Место, где могут лежать средства, вместе со способом их прочитать. */
export type Source = {
  id: string;
  title: string;
  kind: SourceKind;
  read: (context: ReadContext) => Promise<Reading[]>;
};

/** Спотовый остаток: сколько Актива лежит на Адресе в Источнике. */
export type Holding = {
  sourceId: string;
  sourceKind: SourceKind;
  address?: string;
  asset: Asset;
  amount: bigint;
  priceUsd: number | undefined;
  valueUsd: number | undefined;
};

/** Состояние Портфеля на момент времени. */
export type Snapshot = {
  at: Date;
  holdings: Holding[];
  totalValueUsd: number;
  /**
   * Источники, которые не удалось опросить. Пустой список означает, что
   * данные полные. Снимок честно говорит, чего в нём не хватает.
   */
  unavailableSources: Unavailable[];
  /**
   * Активы, попавшие в Снимок с количеством, но без стоимости: источник цен
   * их не отдал. Пока список непуст, сумма занижена — и это видно.
   */
  unpricedAssets: string[];
};

export type Unavailable = {
  sourceId: string;
  title: string;
  reason: string;
};

// ─────────── конфигурация ───────────

export type NetworkConfig = {
  id: string;
  title: string;
  rpcUrl: string;
  nativeAsset: Asset;
  /** Отслеживаемые токены Сети. Список фиксирован: индексатор не используется (ADR-0002). */
  tokens: TokenAsset[];
  /** Выключенная Сеть не опрашивается вовсе. */
  enabled?: boolean;
};

export type Config = {
  evmAddress: string;
  networks: NetworkConfig[];
  /**
   * Отслеживаемый Адрес в Bitcoin — ровно один. Деривация производных адресов
   * из xpub в объём не входит, поэтому здесь именно адрес, а не расширенный
   * ключ. Незаданное значение — выключенный Источник, а не недоступный.
   */
  bitcoinAddress?: string;
  /**
   * Остаток на Bybit в Базовой валюте, вписанный владельцем руками: приватные
   * эндпоинты Bybit требуют HMAC-подписи секретом, а секрету в браузере не
   * место (ADR-0001). Незаданное значение — выключенный Источник, а не
   * недоступный: Полнота от этого не страдает.
   */
  bybitHoldingUsd?: number;
  /**
   * Символы Активов, объявленные владельцем стабильными. Стабильность —
   * заявленное назначение, а не наблюдаемое свойство цены (CONTEXT.md).
   * Для Активов Сетей флаг задаётся прямо на Активе; здесь — для Источников,
   * состав Активов которых заранее не известен.
   */
  stableSymbols?: string[];
  /**
   * Перп-дексы, читаемые по тому же evmAddress и без ключей. Читается только
   * спот: открытые позиции, плечо, нереализованный PnL и фандинг в Снимок
   * не попадают. Невключённый Источник — выключенный, а не недоступный:
   * его нет в списке вовсе и Полноту он не портит.
   */
  perpDexes?: { hyperliquid?: boolean; lighter?: boolean };
};
