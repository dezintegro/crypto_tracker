import { Injectable } from "@nestjs/common";
import { withReference } from "@crypto-tracker/domain/assets";
import { toMinorUnitsFromText } from "@crypto-tracker/domain/decimal";
import { sourceTitles } from "@crypto-tracker/domain/sources";
import type { Asset, Holding, Snapshot } from "@crypto-tracker/domain/types";
import { PrismaService } from "../prisma/prisma.service";
import { WatchlistService } from "../watchlist/watchlist.service";
import { PortfolioConfigService } from "./portfolio-config.service";

/**
 * Масштаб, в котором количества возвращаются из базы. В базе они лежат
 * десятичным числом без масштаба, и восстановить исходный неоткуда —
 * `decimals` туда не уезжают (ADR-0003).
 *
 * Восемнадцати знаков хватает любому Активу наших Источников, и главное:
 * масштаб у ВСЕХ восстановленных Холдингов один, поэтому их количества
 * сравнимы между собой напрямую. Разные масштабы в одной истории означали бы,
 * что два одинаковых количества выглядят разными числами.
 */
export const RESTORED_DECIMALS = 18;

/** Снимок в истории без его содержимого: всё, что нужно выбору Базы. */
export type SnapshotPointer = { id: string; at: Date };

/**
 * Чтение истории. Снимок восстанавливается настолько, насколько это вообще
 * возможно: количество и цена — точно, потому что они хранятся; всё
 * остальное — из справочника, потому что интерпретация принадлежит ему
 * (ADR-0006).
 *
 * Актив, которого в справочнике нет — обнаруженный в рантайме токен пары
 * или монета биржи, — восстанавливается по своему ключу и сохранённому
 * символу. Это единственное, что о нём вообще известно, и это честно.
 */
@Injectable()
export class SnapshotStoreService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly watchlist: WatchlistService,
    private readonly config: PortfolioConfigService,
  ) {}

  /**
   * Указатели истории не моложе указанного момента, от свежих к старым:
   * только идентификатор и время. Выбору Базы больше ничего не нужно,
   * а поднимать ради сравнения дат Холдинги всех Снимков значило бы читать
   * всю историю Портфеля на каждое открытие дашборда.
   *
   * Условие здесь то же, что у `chooseBaseline`, — «не моложе границы»,
   * включительно, — потому и граница приходит из домена готовой. Без границы
   * это просто хвост истории: нужен, когда спрашивают последний Снимок.
   */
  async pointers(userId: string, until?: Date, limit = 1): Promise<SnapshotPointer[]> {
    const rows = await this.prisma.snapshot.findMany({
      where: { userId, ...(until === undefined ? {} : { takenAt: { lte: until } }) },
      orderBy: { takenAt: "desc" },
      take: limit,
      select: { id: true, takenAt: true },
    });
    return rows.map((row) => ({ id: row.id, at: row.takenAt }));
  }

  /** Момент последнего Снимка. Нужен порогу свежести: снимать или отдать готовый. */
  async latestMoment(userId: string): Promise<Date | undefined> {
    const row = await this.prisma.snapshot.findFirst({
      where: { userId },
      orderBy: { takenAt: "desc" },
      select: { takenAt: true },
    });
    return row?.takenAt;
  }

  /** Последний Снимок владельца. Ничего нет — это не ошибка, а пустая история. */
  async latest(userId: string): Promise<Snapshot | undefined> {
    const row = await this.prisma.snapshot.findFirst({
      where: { userId },
      orderBy: { takenAt: "desc" },
      include: { holdings: true, prices: true },
    });
    return row === null ? undefined : this.restore(userId, row);
  }

  async byId(userId: string, id: string): Promise<Snapshot | undefined> {
    const row = await this.prisma.snapshot.findFirst({
      where: { id, userId },
      include: { holdings: true, prices: true },
    });
    return row === null ? undefined : this.restore(userId, row);
  }

  private async restore(
    userId: string,
    row: {
      takenAt: Date;
      totalUsd: { toString(): string };
      holdings: Array<{
        sourceId: string;
        sourceKind: string;
        address: string | null;
        account: string | null;
        assetKey: string;
        symbol: string;
        /**
         * `toString()` у Decimal переходит на экспоненциальную запись
         * («1e-7») на малых величинах, а `toFixed()` — никогда. Пыль
         * на счету — обычное дело, и разбирать её обязаны те же правила,
         * что и целый ETH.
         */
        amount: { toFixed(): string };
      }>;
      prices: Array<{ assetKey: string; priceUsd: { toString(): string }; origin: string }>;
    },
  ): Promise<Snapshot> {
    // Ярлык Кошелька и название Источника подставляются при чтении, а не
    // хранятся: переименование Кошелька применяется ко всей истории, потому
    // что Кошелёк остался тем же Кошельком (ADR-0009).
    const wallets = await this.walletLabels(userId);
    const titles = await this.sourceTitles(userId);
    const known = referenceAssets();
    const prices = new Map(row.prices.map((price) => [price.assetKey, Number(price.priceUsd)]));
    // Кто дал цену — хранится, поэтому и восстанавливается: без этого список
    // ADR-0012 приезжал бы на фронт всегда пустым, а `origin` был бы колонкой,
    // в которую только пишут.
    const venuePriced = new Set(
      row.prices.filter((price) => price.origin === "venue").map((price) => price.assetKey),
    );

    const holdings: Holding[] = row.holdings.map((holding) => {
      const asset = restoreAsset(known, holding.assetKey, holding.symbol);
      const decimal = holding.amount.toFixed();
      const amount = restoreAmount(decimal);
      const priceUsd = prices.get(holding.assetKey);
      return {
        sourceId: holding.sourceId,
        // Источник, которого в сегодняшней конфигурации уже нет, подписан
        // своим идентификатором: выдумать ему название неоткуда, а прятать
        // строку истории из-за отключённого Источника нельзя.
        sourceTitle: titles.get(holding.sourceId) ?? holding.sourceId,
        sourceKind: holding.sourceKind as Holding["sourceKind"],
        ...(holding.address === null ? {} : { address: holding.address }),
        ...(holding.address === null || wallets.get(holding.address) === undefined
          ? {}
          : { wallet: wallets.get(holding.address) }),
        ...(holding.account === null ? {} : { account: holding.account }),
        asset,
        amount,
        priceUsd,
        valueUsd:
          priceUsd === undefined ? undefined : Number(decimal) * priceUsd,
      };
    });

    return {
      at: row.takenAt,
      holdings,
      totalValueUsd: Number(row.totalUsd),
      // История хранит только полные Снимки, поэтому недоступных Источников
      // и отказов источника цен в ней не бывает по построению (ADR-0011).
      unavailableSources: [],
      unpricedAssets: [
        ...new Set(
          row.holdings
            .filter((holding) => !prices.has(holding.assetKey))
            .map((holding) => holding.symbol),
        ),
      ],
      venuePricedAssets: [
        ...new Set(
          row.holdings
            .filter((holding) => venuePriced.has(holding.assetKey))
            .map((holding) => holding.symbol),
        ),
      ],
      priceFailures: [],
    };
  }

  /**
   * Названия Источников по сегодняшней конфигурации. Как и ярлык Кошелька,
   * подпись не хранится: Источник остался тем же Источником, и его
   * переименование применяется ко всей истории. Берутся у домена целиком,
   * включая выключенные Источники: Холдинг в истории от того, что Источник
   * сегодня выключен, подписи не теряет.
   */
  private async sourceTitles(userId: string): Promise<Map<string, string>> {
    // Без ключей площадок: подпись Источника секрета не требует, а доставать
    // его на каждое открытие истории значило бы ронять её всю при смене
    // ключа шифрования.
    return sourceTitles(await this.config.withoutCredentials(userId));
  }

  private async walletLabels(userId: string): Promise<Map<string, string>> {
    const view = await this.watchlist.list(userId);
    const labels = new Map<string, string>();
    for (const entry of view.entries) {
      if (entry.wallet !== undefined) labels.set(entry.address, entry.wallet);
    }
    return labels;
  }
}

/**
 * Количество из базы в минимальные единицы общего масштаба.
 *
 * `toMinorUnitsFromText` лишние знаки отбрасывает молча — и правильно делает:
 * площадка вправе назвать больше знаков, чем есть у Актива. Но здесь текст
 * пришёл из НАШЕЙ базы, куда его положил `toDecimalText` по числу знаков
 * Актива. Знаков больше общего масштаба означает, что записанное количество
 * прочитать обратно нельзя, — а тихое усечение здесь занизило бы остаток
 * владельца и выглядело бы как убыль в Диффе.
 */
function restoreAmount(text: string): bigint {
  const fraction = text.split(".")[1] ?? "";
  if (fraction.length > RESTORED_DECIMALS) {
    throw new Error(
      `Количество в базе точнее общего масштаба истории (${fraction.length} знаков против ${RESTORED_DECIMALS}): ${text}`,
    );
  }
  return toMinorUnitsFromText(text, RESTORED_DECIMALS);
}

/** Справочник по ключу Актива: то, что приложение знает о нём сегодня. */
function referenceAssets(): Map<string, Asset> {
  const { config } = withReference({});
  const index = new Map<string, Asset>();
  for (const network of config.networks) {
    index.set(network.nativeAsset.key, network.nativeAsset);
    for (const token of network.tokens) index.set(token.key, token);
  }
  for (const table of [config.tronTokens, config.solanaTokens, config.tonTokens]) {
    for (const token of table ?? []) index.set(token.key, token);
  }
  return index;
}

/**
 * Актив восстановленного Холдинга. Масштаб задаётся общим для всей истории,
 * а не берётся из справочника: количество в базе лежит десятичным числом,
 * и подставить чужой масштаб значило бы прочитать его неверно.
 */
function restoreAsset(known: Map<string, Asset>, key: string, symbol: string): Asset {
  const reference = known.get(key);
  if (reference !== undefined) {
    return { ...reference, decimals: RESTORED_DECIMALS };
  }
  // Актив, обнаруженный в рантайме и в справочник не попавший: известны
  // только ключ и символ, и выдумывать остальное нельзя.
  return { key, symbol, decimals: RESTORED_DECIMALS, stable: false, price: { kind: "unknown" } };
}
