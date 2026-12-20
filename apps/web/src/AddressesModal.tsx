import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, RefObject } from "react";
import {
  FAMILIES,
  FAMILY_TITLES,
  addAddress,
  checkAddress,
  detectFamilies,
  guessFamily,
  encodeWatchlist,
  decodeWatchlist,
  mergeWatchlists,
  removeAddress,
  setPerp,
  setWallet,
} from "@crypto-tracker/domain/watchlist";
import { SOURCE_TITLES } from "@crypto-tracker/domain/sources";
import { PERP_DEX_IDS } from "@crypto-tracker/domain/types";
import { config } from "./config";
import type { AddressRow } from "@crypto-tracker/domain/slices";
import type { Family, WatchedEntry, Watchlist } from "@crypto-tracker/domain/watchlist";
import {
  MANUAL_ASSET_OPTIONS,
  addManualHolding,
  manualAssetOf,
  removeManualHolding,
} from "@crypto-tracker/domain/manual";
import type { ManualAssetId, ManualHolding, ManualHoldingDraft } from "@crypto-tracker/domain/manual";
import {
  canSend,
  importMessage,
  ownerLine,
  readApiAccess,
  sendImport,
} from "./watchlistImport";
import type { ApiAccess, ImportState, ServerImport } from "./watchlistImport";
import { formatMoment, formatUsd } from "./format";
import { HOME_ROUTE } from "./dashboard/routes";
import type { AddressesFocus } from "./dashboard/routes";
import { entrySummary, findEntry } from "./dashboard/rowModel";
import { CopyAddress } from "./ui/CopyAddress";
import { toast } from "./ui/toast";
import { useDialog } from "./ui/useDialog";
import {
  KEY_NAMES,
  KEY_TITLES,
  normalizeKey,
  presentKeyNames,
  setBrowserKey,
} from "./keyStore";
import type { BrowserKeys, KeyName } from "./keyStore";
import { createTransferLink } from "./transferLink";
import { newManualHoldingId } from "./manualStore";

/**
 * Модалка ведения Списка отслеживания поверх главной. Адреса владельца —
 * это данные, а не настройка сборки, поэтому они заводятся здесь, а не
 * правкой файла (ADR-0005). Список стоит первым: ради него модалку и
 * открывают; копия Списка и восстановление — в подвале.
 *
 * Всё, что модалка умеет, — менять значение Списка и отдавать его наверх.
 * Хранилища она не знает; сеть знает ровно в одном месте — при переезде
 * Списка на сервер (ADR-0009), и это единственный запрос, который она делает.
 */
export function AddressesModal({
  list,
  previous,
  dropped,
  canPersist,
  serverImport,
  keys,
  manual,
  focus,
  rows,
  onChange,
  onKeysChange,
  onManualChange,
  onImported,
}: {
  list: Watchlist;
  /** Список до последней правки: чтобы неверное движение можно было отменить. */
  previous: Watchlist | undefined;
  dropped: string[];
  canPersist: boolean;
  /** Отметка о состоявшемся переезде Списка на сервер, если он был. */
  serverImport: ServerImport | undefined;
  /** Ключи CoinGecko и toncenter, введённые в этом браузере. */
  keys: BrowserKeys;
  /** Ручные остатки: доллары и Активы на бирже без Адреса. */
  manual: ManualHolding[];
  /** Куда поставить фокус: в первое пустое поле ярлыка или в поле этого Адреса. */
  focus: AddressesFocus | undefined;
  /** Строки разреза по Адресу: стоимость и Источники под каждым Адресом. */
  rows: AddressRow[] | undefined;
  onChange: (list: Watchlist) => void;
  /** Ложь — ключ не сохранился (хранилище недоступно), это надо сказать владельцу. */
  onKeysChange: (keys: BrowserKeys) => boolean;
  onManualChange: (manual: ManualHolding[]) => void;
  onImported: (mark: ServerImport) => void;
}) {
  const close = useRef<HTMLAnchorElement>(null);
  const body = useRef<HTMLDivElement>(null);
  // Фокус в поле ярлыка, если модалку открыли ради ярлыка; иначе — крестик.
  const target = useMemo(() => {
    if (focus === undefined) {
      return undefined;
    }
    const entry =
      focus === "first"
        ? list.entries.find((candidate) => (candidate.wallet ?? "").trim() === "")
        : findEntry(list.entries, focus);
    return entry?.address;
    // Только при открытии: дальше фокус ведёт владелец.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useDialog(useFocusTarget(close, body, target));

  return (
    <div className="modal-root">
      <a className="scrim" href={HOME_ROUTE} aria-label="Закрыть" tabIndex={-1} />
      <div className="modal" role="dialog" aria-modal="true" aria-label="Адреса">
        <div className="head">
          <span className="now">
            Адреса <span className="count">{list.entries.length}</span>
          </span>
          <span className="sep">·</span>
          <span className="head-hint">что отслеживается и где искать средства</span>
          <a ref={close} className="close" href={HOME_ROUTE} aria-label="Закрыть">
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
              <path d="M3 3l8 8M11 3l-8 8" />
            </svg>
          </a>
        </div>

        <div className="modal-body" ref={body}>
          {!canPersist && (
            <p className="alert" role="alert">
              Браузер не даёт сохранять данные сайта: правки Списка и ручных остатков не переживут
              перезагрузку. Проверьте, не открыто ли окно в приватном режиме.
            </p>
          )}

          {dropped.length > 0 && (
            <p className="alert" role="alert">
              Из хранилища не удалось прочитать {dropped.length} {records(dropped.length)}:{" "}
              {dropped.join(", ")}. Если это ваши данные, заведите их заново — иначе их средства
              в сумму не войдут.
            </p>
          )}

          <AddForm list={list} onChange={onChange} />

          <Entries list={list} rows={rows} onChange={onChange} />

          <ManualHoldings manual={manual} onChange={onManualChange} />

          <PerpDexes list={list} />

          <Keys keys={keys} onChange={onKeysChange} />

          <Handover list={list} serverImport={serverImport} onImported={onImported} />

          <Footer
            list={list}
            previous={previous}
            serverImport={serverImport}
            keys={keys}
            manual={manual}
            onChange={onChange}
          />
        </div>
      </div>
    </div>
  );
}

/**
 * Куда поставить фокус при открытии. Поле ярлыка появляется в DOM вместе
 * с модалкой, поэтому ссылка на него берётся в момент, когда useDialog
 * её читает — после монтирования, — а не при первой отрисовке.
 */
function useFocusTarget(
  close: RefObject<HTMLAnchorElement | null>,
  body: RefObject<HTMLDivElement | null>,
  address: string | undefined,
): RefObject<HTMLElement | null> {
  return useMemo(
    () => ({
      get current(): HTMLElement | null {
        if (address !== undefined) {
          const field = body.current?.querySelector<HTMLElement>(`[data-label-for="${CSS.escape(address)}"]`);
          if (field !== null && field !== undefined) {
            return field;
          }
        }
        return close.current;
      },
    }),
    [address, body, close],
  );
}

/** Заведение Адреса: семейство предлагается по самой записи, но выбирает владелец. */
function AddForm({ list, onChange }: { list: Watchlist; onChange: (list: Watchlist) => void }) {
  const [address, setAddress] = useState("");
  const [wallet, setWalletDraft] = useState("");
  const [picked, setPicked] = useState<Family | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);

  const detected = useMemo(() => detectFamilies(address), [address]);
  // Пока владелец не выбрал семейство сам, берётся распознанное: угадывать
  // молча нельзя, но и спрашивать о том, что видно из записи, незачем.
  // Не прошедшая проверку запись всё равно относится к какому-то семейству,
  // и причина отказа должна быть про него, а не про EVM по умолчанию.
  const family = picked ?? detected[0] ?? guessFamily(address) ?? "evm";
  const check = address.trim() === "" ? undefined : checkAddress(family, address);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const added = addAddress(list, { family, address, wallet });
    if (!added.ok) {
      setError(added.reason);
      return;
    }
    onChange(added.list);
    setAddress("");
    setWalletDraft("");
    setPicked(undefined);
    setError(undefined);
  };

  return (
    <form className="add" onSubmit={submit}>
      <div className="add-row">
        <label className="field">
          <span>Адрес</span>
          <input
            value={address}
            onChange={(event) => {
              setAddress(event.target.value);
              setError(undefined);
            }}
            placeholder="0x…, bc1…, T…, base58 Solana или EQ…"
            spellCheck={false}
            autoComplete="off"
          />
        </label>

        <label className="field">
          <span>Семейство</span>
          <select value={family} onChange={(event) => setPicked(event.target.value as Family)}>
            {FAMILIES.map((one) => (
              <option key={one} value={one}>
                {FAMILY_TITLES[one]}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span>Кошелёк</span>
          <input
            value={wallet}
            onChange={(event) => setWalletDraft(event.target.value)}
            placeholder="холодный"
            autoComplete="off"
          />
        </label>

        <button type="submit" className="primary" disabled={check !== undefined && !check.ok}>
          Завести
        </button>
      </div>

      {/* Причина отказа называется до нажатия: опечатка видна сразу. */}
      {check !== undefined && !check.ok && (
        <p className="alert" role="alert">
          {check.reason}
        </p>
      )}
      {error !== undefined && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {picked === undefined && detected.length > 0 && (
        <p className="hint">Запись похожа на {FAMILY_TITLES[detected[0]!]} — семейство выбрано</p>
      )}
    </form>
  );
}

/**
 * Переезд Списка на сервер (ADR-0009). Разовая операция: весь Список уходит
 * одним запросом и применяется одной транзакцией — половина карты средств
 * на сервере хуже, чем её отсутствие.
 *
 * Хозяин Списка называется прямо: до переезда — этот браузер, после — сервер.
 * Умолчать об этом нельзя, иначе владелец правит здесь Список, считая, что
 * правит его у хозяина.
 */
function Handover({
  list,
  serverImport,
  onImported,
}: {
  list: Watchlist;
  serverImport: ServerImport | undefined;
  onImported: (mark: ServerImport) => void;
}) {
  // Окружение сборки за время жизни страницы не меняется.
  const access = useMemo(() => readApiAccess(import.meta.env), []);
  const [state, setState] = useState<ImportState>({ kind: "idle" });

  // Ни адреса сервера, ни следа прошлого переезда: переезжать некуда,
  // и ломающейся кнопки здесь не будет — раздела нет вовсе.
  if (access === undefined && serverImport === undefined) {
    return null;
  }

  const send = async (target: ApiAccess): Promise<void> => {
    setState({ kind: "sending" });
    const outcome = await sendImport(target, list);
    if (!outcome.ok) {
      setState({
        kind: "failed",
        reason: outcome.reason,
        ...(outcome.address === undefined ? {} : { address: outcome.address }),
      });
      return;
    }
    setState({
      kind: "done",
      ...(outcome.imported === undefined ? {} : { imported: outcome.imported }),
    });
    // Число берётся у сервера: он один знает, сколько записей у него теперь
    // живых, — Адрес, воскрешённый из удалённого, мог там уже быть.
    onImported({
      at: new Date().toISOString(),
      count: outcome.imported ?? list.entries.length,
    });
  };

  const message = importMessage(state, list.entries.length);

  return (
    <section className="handover">
      <h3>Список на сервере</h3>
      <p className="hint">
        {ownerLine(
          serverImport === undefined
            ? undefined
            : { count: serverImport.count, moment: formatMoment(new Date(serverImport.at)) },
        )}
      </p>

      {access === undefined ? (
        <p className="hint">
          Адрес сервера в этой сборке не задан — залить отсюда нечем. Пропишите{" "}
          <code>VITE_API_URL</code> и <code>VITE_API_TOKEN</code>.
        </p>
      ) : (
        <div className="add-row">
          <button
            type="button"
            onClick={() => void send(access)}
            disabled={!canSend(state, list.entries.length)}
          >
            {state.kind === "sending"
              ? "Заливаю…"
              : `Залить Список на сервер (${list.entries.length})`}
          </button>
        </div>
      )}

      {message !== undefined && (
        <p className={message.tone} role={message.tone === "alert" ? "alert" : undefined}>
          {message.text}
        </p>
      )}
    </section>
  );
}

/**
 * Подвал: где живёт Список, отмена последней правки и копия. Копия нужна
 * потому, что Список живёт в одном браузере: очистка данных сайта, другое
 * устройство — и его нет, а восстанавливать Адреса по памяти нечем.
 *
 * Копия — обычный текст, который владелец кладёт куда захочет. Файла
 * приложение не скачивает: текст в заметке или в пароль-менеджере
 * переживёт больше, чем файл в папке «Загрузки».
 */
function Footer({
  list,
  previous,
  serverImport,
  keys,
  manual,
  onChange,
}: {
  list: Watchlist;
  previous: Watchlist | undefined;
  serverImport: ServerImport | undefined;
  keys: BrowserKeys;
  manual: ManualHolding[];
  onChange: (list: Watchlist) => void;
}) {
  const [open, setOpen] = useState<"copy" | "restore" | "link" | undefined>(undefined);
  const [draft, setDraft] = useState("");
  const [report, setReport] = useState<string | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [withKeys, setWithKeys] = useState(false);
  const [link, setLink] = useState<{ url: string; withKeys: boolean } | undefined>(undefined);
  const hasKeys = presentKeyNames(keys).length > 0;
  const includeKeys = withKeys && hasKeys;

  useEffect(() => {
    if (!hasKeys) {
      setWithKeys(false);
    }
  }, [hasKeys]);

  const takeCopy = (): void => {
    setOpen("copy");
    const clipboard = navigator.clipboard as Clipboard | undefined;
    clipboard?.writeText(encodeWatchlist(list)).then(
      () => toast("Копия Списка в буфере"),
      () => undefined,
    );
  };

  const takeLink = async (): Promise<void> => {
    const targetWithKeys = includeKeys;
    const url = await createTransferLink(
      `${window.location.origin}${window.location.pathname}`,
      list,
      { keys: targetWithKeys ? keys : undefined, manual },
    );
    setOpen("link");
    setLink({ url, withKeys: targetWithKeys });
    const clipboard = navigator.clipboard as Clipboard | undefined;
    clipboard?.writeText(url).then(
      () => toast("Ссылка скопирована"),
      () => undefined,
    );
  };

  const restore = (): void => {
    const decoded = decodeWatchlist(draft.trim());
    if (decoded === undefined) {
      setFailed(true);
      setReport("Это не копия Списка: текст не разбирается.");
      return;
    }
    // Копия доклеивается, а не заменяет: она обычно старше того, что
    // в браузере, и замена стёрла бы заведённое после её снятия.
    const merged = mergeWatchlists(list, decoded.list);
    onChange(merged.list);
    setDraft("");
    setFailed(false);
    setReport(
      merged.added === 0
        ? "Всё из копии уже в Списке — ничего не прибавилось."
        : `Прибавилось Адресов: ${merged.added}. Уже было: ${merged.known}.`,
    );
  };

  return (
    <div className="modal-foot">
      <div className="foot-row">
        {/* Единственная копия Списка живёт в этом браузере: молчать об этом нельзя. */}
        <span>
          {serverImport === undefined
            ? "Список хранится в этом браузере и больше нигде."
            : "Список хранится в этом браузере, а на сервере лежит его копия — но обратно она сюда не приезжает."}
          {previous !== undefined && (
            <>
              {" "}
              <button
                type="button"
                className="link"
                onClick={() => onChange(previous)}
                data-tip={`Вернуть Список к ${previous.entries.length} Адресам, каким он был до последней правки`}
              >
                Отменить последнюю правку
              </button>
            </>
          )}
        </span>
        <span className="foot-buttons">
          <button type="button" onClick={takeCopy} data-tip="Скопировать Список текстом|k:Переносит Список между браузерами">
            Снять копию
          </button>
          <span className="transfer-cell">
            <button
              type="button"
              onClick={() => void takeLink()}
              data-tip="Ссылка переносит Список на другое устройство|k:Открыть её там и подтвердить"
            >
              Ссылка для переноса
            </button>
            <label
              className="check"
              data-disabled={!hasKeys}
              data-tip={
                hasKeys
                  ? "Добавить в ссылку ключи CoinGecko и toncenter"
                  : "Ключей нет — добавлять в ссылку нечего"
              }
            >
              <input
                type="checkbox"
                checked={includeKeys}
                disabled={!hasKeys}
                onChange={(event) => setWithKeys(event.target.checked)}
              />
              с ключами
            </label>
          </span>
          <button
            type="button"
            onClick={() => setOpen(open === "restore" ? undefined : "restore")}
            data-tip="Вставить текст копии и вернуть Адреса в Список"
          >
            Восстановить
          </button>
        </span>
      </div>

      {open === "copy" && <textarea className="backup" readOnly rows={3} value={encodeWatchlist(list)} />}

      {open === "link" && link !== undefined && (
        <>
          <textarea
            className="backup"
            readOnly
            rows={3}
            value={link.url}
            aria-label="Ссылка для переноса Списка"
          />
          {link.withKeys && (
            <p className="alert" role="alert">
              Ссылка с ключами — секрет: пересылайте только себе.
            </p>
          )}
        </>
      )}

      {open === "restore" && (
        <div className="restore">
          <textarea
            className="backup"
            rows={3}
            value={draft}
            autoFocus
            aria-label="Текст копии Списка"
            onChange={(event) => {
              setDraft(event.target.value);
              setReport(undefined);
              setFailed(false);
            }}
            placeholder={'{"entries":[…]}'}
          />
          <button type="button" onClick={restore} disabled={draft.trim() === ""}>
            Восстановить из копии
          </button>
        </div>
      )}

      {report !== undefined && (
        <p className={failed ? "alert" : "hint"} role={failed ? "alert" : undefined}>
          {report}
        </p>
      )}
    </div>
  );
}

/**
 * Ручные остатки: доллары в кассе и Активы на бирже, введённые владельцем
 * без Адреса. Живут в браузере рядом со Списком (ADR-0015), а не в
 * config.local.ts: на Pages личного файла нет, а переносить их туда нужно.
 */
function ManualHoldings({
  manual,
  onChange,
}: {
  manual: ManualHolding[];
  onChange: (manual: ManualHolding[]) => void;
}) {
  const [source, setSource] = useState("");
  const [kind, setKind] = useState<"usd" | "asset">("usd");
  const [asset, setAsset] = useState<ManualAssetId>("btc");
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const draft: ManualHoldingDraft =
      kind === "usd"
        ? { source, kind: "usd", amount }
        : { source, kind: "asset", asset, amount };
    const added = addManualHolding(manual, draft, newManualHoldingId());
    if (!added.ok) {
      setError(added.reason);
      return;
    }
    onChange(added.list);
    setAmount("");
    setError(undefined);
  };

  return (
    <section className="manual">
      <h3>Ручные остатки</h3>
      <p className="hint">
        Доллары в кассе или Активы на бирже — без Адреса и без ключей. Учитываются в Портфеле
        наравне с остальными средствами.
      </p>

      {manual.length > 0 && (
        <ul className="manual-list">
          {manual.map((entry) => (
            <ManualRow
              key={entry.id}
              entry={entry}
              manual={manual}
              onChange={onChange}
            />
          ))}
        </ul>
      )}

      <form className="manual-add" onSubmit={submit}>
        <div className="manual-add-row">
          <label className="field manual-source">
            <span>Источник</span>
            <input
              value={source}
              onChange={(event) => {
                setSource(event.target.value);
                setError(undefined);
              }}
              placeholder={kind === "usd" ? "Наличные, банк" : "Bybit"}
              autoComplete="off"
            />
          </label>

          <label className="field manual-kind">
            <span>Что</span>
            <select
              value={kind}
              onChange={(event) => {
                setKind(event.target.value as "usd" | "asset");
                setError(undefined);
              }}
            >
              <option value="usd">Доллары (USD)</option>
              <option value="asset">Актив</option>
            </select>
          </label>

          {kind === "asset" && (
            <label className="field manual-asset">
              <span>Актив</span>
              <select value={asset} onChange={(event) => setAsset(event.target.value as ManualAssetId)}>
                {MANUAL_ASSET_OPTIONS.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.symbol} — {option.title}
                  </option>
                ))}
              </select>
            </label>
          )}

          <label className="field manual-amount">
            <span>{kind === "usd" ? "Сумма, $" : "Количество"}</span>
            <input
              value={amount}
              onChange={(event) => {
                setAmount(event.target.value);
                setError(undefined);
              }}
              placeholder={kind === "usd" ? "3000" : "0.25"}
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
            />
          </label>

          <button type="submit" className="primary">
            Добавить
          </button>
        </div>

        {error !== undefined && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
      </form>
    </section>
  );
}

function ManualRow({
  entry,
  manual,
  onChange,
}: {
  entry: ManualHolding;
  manual: ManualHolding[];
  onChange: (manual: ManualHolding[]) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const subtitle =
    entry.kind === "usd"
      ? `${entry.amount} $ — доллары`
      : `${entry.amount} ${manualAssetOf(entry.asset).symbol} — актив`;

  return (
    <li className="manual-row">
      <div className="key-info">
        <div className="key-name">{entry.source}</div>
        <p className="hint">{subtitle}</p>
      </div>
      {confirming ? (
        <span className="confirm">
          <button
            type="button"
            className="danger"
            onClick={() => onChange(removeManualHolding(manual, entry.id))}
          >
            Убрать
          </button>
          <button type="button" className="link" onClick={() => setConfirming(false)}>
            Отмена
          </button>
        </span>
      ) : (
        <button type="button" className="link quiet" onClick={() => setConfirming(true)}>
          Убрать
        </button>
      )}
    </li>
  );
}

const KEY_HELP: Record<KeyName, { what: string; where: string; href: string }> = {
  coingecko: {
    what: "цены без общего лимита по IP",
    where: "CoinGecko Demo API key",
    href: "https://www.coingecko.com/en/developers/dashboard",
  },
  toncenter: {
    what: "TON: 10 запросов в секунду вместо одного",
    where: "бот @tonapibot в Telegram",
    href: "https://t.me/tonapibot",
  },
};

/**
 * Ключи CoinGecko и toncenter вводятся здесь, а не вшиваются в сборку:
 * сборка для Pages публична, и ключей в ней быть не должно. Сохранение
 * и удаление сразу запускает пересборку Снимка наверху (App), поэтому владелец
 * видит эффект, не нажимая «Обновить» сам.
 */
function Keys({
  keys,
  onChange,
}: {
  keys: BrowserKeys;
  onChange: (keys: BrowserKeys) => boolean;
}) {
  return (
    <section className="keys">
      <h3>Ключи</h3>
      {KEY_NAMES.map((name) => (
        <KeyRow key={name} name={name} keys={keys} value={keys[name]} onChange={onChange} />
      ))}
      <p className="hint">Ключи хранятся только в этом браузере</p>
    </section>
  );
}

function KeyRow({
  name,
  keys,
  value,
  onChange,
}: {
  name: KeyName;
  keys: BrowserKeys;
  value: string | undefined;
  onChange: (keys: BrowserKeys) => boolean;
}) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const help = KEY_HELP[name];

  const save = (event: FormEvent): void => {
    event.preventDefault();
    if (normalizeKey(draft) === undefined) {
      return;
    }
    if (!onChange(setBrowserKey(keys, name, draft))) {
      setError("Не удалось сохранить ключ: браузер не даёт сохранить данные сайта. Ключ не сохранён.");
      return;
    }
    setDraft("");
    setError(undefined);
  };

  const remove = (): void => {
    if (!onChange(setBrowserKey(keys, name, ""))) {
      setError("Не удалось убрать ключ: браузер не даёт сохранить данные сайта. Ключ остался.");
      return;
    }
    setError(undefined);
  };

  return (
    <div className="key-row">
      <div className="key-info">
        <div className="key-name">{KEY_TITLES[name]}</div>
        <p className="hint">
          {help.what} — <a href={help.href} target="_blank" rel="noreferrer">{help.where}</a>
        </p>
      </div>

      {value === undefined ? (
        <form className="key-form" onSubmit={save}>
          <input
            type="password"
            value={draft}
            aria-label={`Ключ ${KEY_TITLES[name]}`}
            placeholder="вставьте ключ"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setDraft(event.target.value);
              setError(undefined);
            }}
          />
          <button type="submit" disabled={draft.trim() === ""}>
            Сохранить
          </button>
        </form>
      ) : (
        <span className="key-value">
          задан, …{value.slice(-4)}
          <button type="button" onClick={remove}>
            Убрать
          </button>
        </span>
      )}

      {error !== undefined && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * Перп-дексы включены всегда, как Сети: тумблеров нет, набор площадок —
 * из справочника (файл может выключить отдельную, ADR-0013). Список решает
 * только, по каким EVM-Адресам их спрашивать.
 */
function PerpDexes({ list }: { list: Watchlist }) {
  const marked = list.entries.filter((entry) => entry.family === "evm" && entry.perp === true);
  const evmCount = list.entries.filter((entry) => entry.family === "evm").length;
  const titles = PERP_DEX_IDS.filter((dex) => config.perpDexes?.[dex] === true).map(
    (dex) => SOURCE_TITLES[dex],
  );

  return (
    <div className="perp-dexes">
      <p className="perp-row">
        {titles.length === 0
          ? "Все перп-дексы выключены в файле конфигурации."
          : `Перп-дексы без ключей: ${titles.join(", ")}.`}
      </p>
      {titles.length > 0 && (
        <p className="hint">
          {evmCount === 0
            ? "EVM-Адресов в Списке нет — спрашивать не о ком."
            : marked.length > 0
              ? `Спрашиваются по отмеченным Адресам: ${marked.length} из ${evmCount}.`
              : `Ни один Адрес не отмечен — спрашиваются все EVM-Адреса (${evmCount}). ` +
                `Счёт на перп-дексе обычно привязан к одному, и отметка экономит запросы.`}
        </p>
      )}
    </div>
  );
}

/** Что отслеживается сейчас — по семействам, в порядке заведения; пустые семейства не показываются. */
function Entries({
  list,
  rows,
  onChange,
}: {
  list: Watchlist;
  rows: AddressRow[] | undefined;
  onChange: (list: Watchlist) => void;
}) {
  const perpEnabled = PERP_DEX_IDS.some((dex) => config.perpDexes?.[dex] === true);

  if (list.entries.length === 0) {
    return <p className="empty">Адресов пока нет — заведите первый выше.</p>;
  }

  return (
    <>
      {FAMILIES.map((family) => {
        const entries = list.entries.filter((entry) => entry.family === family);
        if (entries.length === 0) {
          return null;
        }
        return (
          <section className="group" key={family}>
            <h3>
              {FAMILY_TITLES[family]} <span className="count">{entries.length}</span>
            </h3>
            {family === "evm" && <p>Каждый Адрес проверяется во всех EVM-Сетях и на перп-дексах</p>}
            <ul className="entries">
              {entries.map((entry) => (
                <EntryRow
                  key={`${entry.family}:${entry.address}`}
                  entry={entry}
                  showPerp={family === "evm" && perpEnabled}
                  rows={rows}
                  list={list}
                  onChange={onChange}
                />
              ))}
            </ul>
          </section>
        );
      })}
    </>
  );
}

function EntryRow({
  entry,
  showPerp,
  rows,
  list,
  onChange,
}: {
  entry: WatchedEntry;
  showPerp: boolean;
  rows: AddressRow[] | undefined;
  list: Watchlist;
  onChange: (list: Watchlist) => void;
}) {
  // Удаление Адреса убирает средства из суммы, поэтому спрашивается прямо
  // в строке: подтверждение видно рядом с тем, что удаляется.
  const [confirming, setConfirming] = useState(false);
  const check = checkAddress(entry.family, entry.address);
  const summary = rows === undefined ? undefined : entrySummary(entry, rows);

  return (
    <li>
      <div className="addr">
        <CopyAddress address={entry.address} short={false} />
        {!check.ok && (
          <span className="tag broken" title={check.reason}>
            не читается
          </span>
        )}
        {summary !== undefined && (
          <small>
            {formatUsd(summary.valueUsd)}
            {summary.sources !== "" && ` · ${summary.sources}`}
          </small>
        )}
      </div>

      <WalletInput
        value={entry.wallet ?? ""}
        address={entry.address}
        onCommit={(wallet) => onChange(setWallet(list, entry.family, entry.address, wallet))}
      />

      {showPerp ? (
        // Включённый тумблер виден всегда, выключенный — при наведении:
        // десять одинаковых выключенных тумблеров были бы шумом.
        <label
          className={entry.perp === true ? "switch" : "switch on-hover"}
          data-tip={
            entry.perp === true
              ? "Счёт на перп-дексе привязан к этому Адресу|k:Отметка экономит запросы"
              : "Спрашивать перп-дексы и по этому Адресу"
          }
        >
          <input
            type="checkbox"
            checked={entry.perp === true}
            onChange={(event) => onChange(setPerp(list, entry.family, entry.address, event.target.checked))}
          />
          <i aria-hidden="true" />
          перп-счёт
        </label>
      ) : (
        <span />
      )}

      {confirming ? (
        <span className="confirm">
          <button
            type="button"
            className="danger"
            onClick={() => onChange(removeAddress(list, entry.family, entry.address))}
          >
            Убрать
          </button>
          <button type="button" className="link" onClick={() => setConfirming(false)}>
            Отмена
          </button>
        </span>
      ) : (
        <button type="button" className="link quiet" onClick={() => setConfirming(true)}>
          Убрать
        </button>
      )}
    </li>
  );
}

/**
 * Поле ярлыка правится черновиком и сохраняется, когда владелец из него
 * выходит или жмёт Enter. Сохранять на каждую букву нельзя: setWallet
 * обрезает пробелы — пробел между словами исчезал бы, едва набранный, —
 * а «Отменить последнюю правку» откатывала бы одну букву.
 */
function WalletInput({
  value,
  address,
  onCommit,
}: {
  value: string;
  address: string;
  onCommit: (wallet: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  // Ярлык поменялся снаружи — отменой правки или восстановлением из копии:
  // черновик догоняет его.
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setDraft(value);
  }
  const commit = (): void => {
    if (draft.trim() !== value) {
      onCommit(draft);
    }
  };
  return (
    <input
      className="wallet-input"
      value={draft}
      placeholder="ярлык Кошелька"
      aria-label={`Ярлык Кошелька для ${address}`}
      data-label-for={address}
      data-tip="Ярлык подписывает Адрес и виден сразу, без похода в сеть"
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        // Escape закрывает модалку раньше, чем поле успеет потерять фокус:
        // ярлык сохраняется и тут, иначе набранное пропало бы.
        if (event.key === "Enter" || event.key === "Escape") {
          commit();
        }
      }}
    />
  );
}

/** Русское склонение для числа непрочитанных записей. */
function records(count: number): string {
  const tens = count % 100;
  if (tens >= 11 && tens <= 14) {
    return "записей";
  }
  const ones = count % 10;
  if (ones === 1) {
    return "запись";
  }
  return ones >= 2 && ones <= 4 ? "записи" : "записей";
}
