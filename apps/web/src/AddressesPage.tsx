import { useMemo, useState } from "react";
import type { FormEvent } from "react";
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
  setPerpDex,
  setWallet,
} from "@crypto-tracker/domain/watchlist";
import { SOURCE_TITLES } from "@crypto-tracker/domain/sources";
import { PERP_DEX_IDS } from "@crypto-tracker/domain/types";
import type { Family, WatchedEntry, Watchlist } from "@crypto-tracker/domain/watchlist";
import {
  canSend,
  importMessage,
  ownerLine,
  readApiAccess,
  sendImport,
} from "./watchlistImport";
import type { ApiAccess, ImportState, ServerImport } from "./watchlistImport";
import { formatMoment } from "./format";

/**
 * Страница ведения Списка отслеживания. Адреса владельца — это данные,
 * а не настройка сборки, поэтому они заводятся здесь, а не правкой файла
 * (ADR-0005).
 *
 * Всё, что страница умеет, — менять значение Списка и отдавать его наверх.
 * Хранилища она не знает; сеть знает ровно в одном месте — при переезде
 * Списка на сервер (ADR-0009), и это единственный запрос, который она делает.
 */
export function AddressesPage({
  list,
  previous,
  dropped,
  canPersist,
  serverImport,
  onChange,
  onImported,
  onBack,
}: {
  list: Watchlist;
  /** Список до последней правки: чтобы неверное движение можно было отменить. */
  previous: Watchlist | undefined;
  dropped: string[];
  canPersist: boolean;
  /** Отметка о состоявшемся переезде Списка на сервер, если он был. */
  serverImport: ServerImport | undefined;
  onChange: (list: Watchlist) => void;
  onImported: (mark: ServerImport) => void;
  onBack: () => void;
}) {
  return (
    <div className="app">
      <header className="top">
        <div>
          <h1>Адреса</h1>
          <p className="at">Что отслеживается и где искать средства</p>
        </div>
        <button type="button" onClick={onBack}>
          К Портфелю
        </button>
      </header>

      <div className="notes">
        {!canPersist && (
          <p className="alert" role="alert">
            Браузер не даёт сохранять данные сайта: правки Списка не переживут перезагрузку.
            Проверьте, не открыто ли окно в приватном режиме.
          </p>
        )}

        {dropped.length > 0 && (
          <p className="alert" role="alert">
            Из хранилища не удалось прочитать {dropped.length} {records(dropped.length)}:{" "}
            {dropped.join(", ")}. Если это ваши Адреса, заведите их заново — иначе их средства
            в сумму не войдут.
          </p>
        )}

        {/* Единственная копия Списка живёт в этом браузере: очистка данных
            сайта или другое устройство — и его нет. Молчать об этом нельзя. */}
        <p className="note">
          {serverImport === undefined
            ? "Список хранится в этом браузере и больше нигде."
            : "Список хранится в этом браузере, а на сервере лежит его копия — но обратно она сюда не приезжает."}{" "}
          Очистка данных сайта сотрёт его, а на другом устройстве его не будет.
          Снимите копию — она же переносит Список между браузерами.
          {previous !== undefined && (
            <>
              {" "}
              <button type="button" className="link" onClick={() => onChange(previous)}>
                Отменить последнюю правку ({previous.entries.length} Адресов)
              </button>
            </>
          )}
        </p>
      </div>

      <AddForm list={list} onChange={onChange} />

      <Backup list={list} onChange={onChange} />

      <Handover list={list} serverImport={serverImport} onImported={onImported} />

      <section className="panel wide">
        <h2>Перп-дексы</h2>
        <p className="hint">Читаются по EVM-Адресам и без ключей</p>
        <PerpDexes list={list} onChange={onChange} />
      </section>

      <Entries list={list} onChange={onChange} />
    </div>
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
    <form className="panel wide add" onSubmit={submit}>
      <h2>Завести Адрес</h2>

      <div className="add-row">
        <label className="field grow">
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

        <button type="submit" disabled={check !== undefined && !check.ok}>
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
 * Копия Списка наружу и обратно. Нужна потому, что Список живёт в одном
 * браузере: очистка данных сайта, другое устройство, чужая ошибка — и его
 * нет, а восстанавливать Адреса по памяти нечем.
 *
 * Копия — обычный текст, который владелец кладёт куда захочет. Файла
 * приложение не скачивает: текст, лежащий в заметке или в пароль-менеджере,
 * переживёт больше, чем файл в папке «Загрузки».
 */
function Backup({ list, onChange }: { list: Watchlist; onChange: (list: Watchlist) => void }) {
  const [shown, setShown] = useState(false);
  const [draft, setDraft] = useState("");
  const [report, setReport] = useState<string | undefined>(undefined);
  const [failed, setFailed] = useState(false);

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
    <section className="panel wide">
      <h2>Копия Списка</h2>
      <p className="hint">Единственная защита от очистки данных сайта</p>

      <div className="add-row">
        <button type="button" onClick={() => setShown(!shown)}>
          {shown ? "Скрыть копию" : "Снять копию"}
        </button>
        <button
          type="button"
          onClick={() => void navigator.clipboard?.writeText(encodeWatchlist(list))}
        >
          Скопировать в буфер
        </button>
      </div>

      {shown && (
        <textarea className="backup" readOnly rows={4} value={encodeWatchlist(list)} />
      )}

      <div className="add-row">
        <label className="field grow">
          <span>Восстановить из копии — вставьте сюда</span>
          <textarea
            className="backup"
            rows={3}
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              setReport(undefined);
              setFailed(false);
            }}
            placeholder={'{"entries":[…],"perpDexes":{…}}'}
          />
        </label>
        <button type="button" onClick={restore} disabled={draft.trim() === ""}>
          Восстановить
        </button>
      </div>

      {report !== undefined && (
        <p className={failed ? "alert" : "hint"} role={failed ? "alert" : undefined}>
          {report}
        </p>
      )}
    </section>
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
    <section className="panel wide">
      <h2>Список на сервере</h2>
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

function PerpDexes({ list, onChange }: { list: Watchlist; onChange: (list: Watchlist) => void }) {
  const marked = list.entries.filter((entry) => entry.family === "evm" && entry.perp === true);
  const evmCount = list.entries.filter((entry) => entry.family === "evm").length;
  const enabled = PERP_DEX_IDS.some((dex) => list.perpDexes[dex]);

  return (
    <>
      <ul className="rows switches">
        {PERP_DEX_IDS.map((dex) => (
          <li key={dex}>
            <label>
              <input
                type="checkbox"
                checked={list.perpDexes[dex]}
                onChange={(event) => onChange(setPerpDex(list, dex, event.target.checked))}
              />
              <span>{SOURCE_TITLES[dex]}</span>
            </label>
          </li>
        ))}
      </ul>

      {enabled && (
        <p className="hint">
          {marked.length > 0
            ? `Спрашиваются по отмеченным Адресам: ${marked.length} из ${evmCount}.`
            : `Ни один Адрес не отмечен — спрашиваются все EVM-Адреса (${evmCount}). ` +
              `Счёт на перп-дексе обычно привязан к одному, и отметка экономит запросы.`}
        </p>
      )}
      {enabled && evmCount === 0 && (
        <p className="alert" role="alert">
          Перп-декс включён, но ни одного EVM-Адреса в Списке нет: Источник попадёт в число
          не ответивших.
        </p>
      )}
    </>
  );
}

/** Что отслеживается сейчас — по семействам, в порядке заведения. */
function Entries({ list, onChange }: { list: Watchlist; onChange: (list: Watchlist) => void }) {
  const perpEnabled = PERP_DEX_IDS.some((dex) => list.perpDexes[dex]);

  return (
    <>
      {FAMILIES.map((family) => {
        const entries = list.entries.filter((entry) => entry.family === family);
        return (
          <section className="panel wide" key={family}>
            <h2>
              {FAMILY_TITLES[family]}{" "}
              <span className="count">{entries.length === 0 ? "—" : entries.length}</span>
            </h2>
            {family === "evm" && (
              <p className="hint">Каждый Адрес проверяется во всех включённых EVM-Сетях</p>
            )}

            {entries.length === 0 ? (
              <p className="empty">
                Адресов нет — Источники этого семейства не спрашиваются вовсе, и Полнота от них
                не страдает.
              </p>
            ) : (
              <ul className="entries">
                {entries.map((entry) => (
                  <EntryRow
                    key={`${entry.family}:${entry.address}`}
                    entry={entry}
                    showPerp={family === "evm" && perpEnabled}
                    list={list}
                    onChange={onChange}
                  />
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </>
  );
}

function EntryRow({
  entry,
  showPerp,
  list,
  onChange,
}: {
  entry: WatchedEntry;
  showPerp: boolean;
  list: Watchlist;
  onChange: (list: Watchlist) => void;
}) {
  // Удаление Адреса убирает средства из суммы, поэтому спрашивается прямо
  // в строке: подтверждение видно рядом с тем, что удаляется.
  const [confirming, setConfirming] = useState(false);
  const check = checkAddress(entry.family, entry.address);

  return (
    <li>
      <code className="addr" title={entry.address}>
        {entry.address}
      </code>

      {!check.ok && (
        <span className="tag broken" title={check.reason}>
          не читается
        </span>
      )}

      <input
        className="wallet-input"
        value={entry.wallet ?? ""}
        placeholder="без ярлыка"
        onChange={(event) =>
          onChange(setWallet(list, entry.family, entry.address, event.target.value))
        }
      />

      {showPerp && (
        <label className="perp" title="Спрашивать перп-дексы по этому Адресу">
          <input
            type="checkbox"
            checked={entry.perp === true}
            onChange={(event) =>
              onChange(setPerp(list, entry.family, entry.address, event.target.checked))
            }
          />
          <span>перп</span>
        </label>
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
        <button type="button" className="link" onClick={() => setConfirming(true)}>
          Убрать
        </button>
      )}
    </li>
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
