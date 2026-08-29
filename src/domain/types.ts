/** Единственная точка, через которую в систему входит внешний мир. */
export type Transport = (url: string, init?: TransportInit) => Promise<unknown>;

export type TransportInit = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
};

/** То, чем владеют: нативная монета Сети либо токен. */
export type Asset = {
  symbol: string;
  decimals: number;
  coingeckoId: string;
};

/** Он-чейн Источник: балансы читаются его узлом. */
export type NetworkConfig = {
  id: string;
  rpcUrl: string;
  nativeAsset: Asset;
};

export type Config = {
  evmAddress: string;
  networks: NetworkConfig[];
};

/** Спотовый остаток: сколько Актива лежит на Адресе в Источнике. */
export type Holding = {
  sourceId: string;
  address: string;
  asset: Asset;
  /** Целое число в минимальных единицах Актива (ADR-0003). */
  amount: bigint;
  priceUsd: number | undefined;
  valueUsd: number | undefined;
};

/** Состояние Портфеля на момент времени. */
export type Snapshot = {
  at: Date;
  holdings: Holding[];
  /** Стоимость Портфеля: сумма стоимостей Холдингов с известной ценой. */
  totalValueUsd: number;
};
