/** Единственная точка, через которую в систему входит внешний мир. */
export type Transport = (url: string, init?: TransportInit) => Promise<unknown>;

export type TransportInit = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
};

/** Как узнать цену Актива в Базовой валюте. */
export type PriceRef =
  | { kind: "coin"; id: string }
  | { kind: "contract"; platform: string; contract: string };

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
};
