import { useEffect, useRef } from "react";
import type { RefObject } from "react";
import { manualHoldingAmountText, manualReplacements } from "@crypto-tracker/domain/manual";
import type { ManualHolding } from "@crypto-tracker/domain/manual";
import { KEY_TITLES, presentKeyNames } from "./keyStore";
import type { BrowserKeys, KeyName } from "./keyStore";
import type { TransferLinkData } from "./transferLink";
import { plural } from "./dashboard/rowModel";

export type ImportOutcome = {
  added: number;
  known: number;
  replacedKeys: KeyName[];
  keysFailed: boolean;
  manualAdded: number;
  manualReplaced: number;
  manualFailed: boolean;
};

export type ImportDialogState =
  | { kind: "confirm"; data: TransferLinkData }
  | { kind: "result"; data: TransferLinkData; outcome: ImportOutcome }
  | { kind: "corrupted" }
  | { kind: "newer" };

/**
 * Окно подтверждения переноса Списка по ссылке.
 *
 * Список и ключи не меняются, пока владелец не нажмёт «Принять». Данные
 * ссылки к этому моменту уже убраны из адресной строки (это делает App
 * через history.replaceState), поэтому попасть в закладки или историю
 * браузера они не могут.
 */
export function ImportDialog({
  state,
  currentKeys,
  currentManual,
  onAccept,
  onClose,
}: {
  state: ImportDialogState;
  currentKeys: BrowserKeys;
  currentManual: ManualHolding[];
  onAccept: (data: TransferLinkData) => void;
  onClose: () => void;
}) {
  const rejectButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const dismiss = useRef(onClose);
  dismiss.current = onClose;

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        dismiss.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      if (opener !== undefined && opener.isConnected) {
        opener.focus();
      }
    };
  }, []);

  useEffect(() => {
    if (state.kind === "confirm") {
      rejectButton.current?.focus();
    } else {
      closeButton.current?.focus();
    }
  }, [state.kind]);

  return (
    <div className="modal-root">
      <div className="scrim" aria-hidden="true" />
      <div
        className="modal import-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Перенос Списка"
      >
        <div className="head">
          <span className="now">Перенос Списка</span>
        </div>
        <div className="import-dialog">
          {state.kind === "confirm" && (
            <Confirm
              data={state.data}
              currentKeys={currentKeys}
              currentManual={currentManual}
              rejectRef={rejectButton}
              onAccept={() => onAccept(state.data)}
              onReject={onClose}
            />
          )}
          {state.kind === "result" && (
            <Result state={state} closeRef={closeButton} onClose={onClose} />
          )}
          {state.kind === "corrupted" && (
            <>
              <p className="import-lead">Ссылка повреждена, ничего не изменилось.</p>
              <div className="import-actions">
                <button ref={closeButton} type="button" className="primary" onClick={onClose}>
                  Закрыть
                </button>
              </div>
            </>
          )}
          {state.kind === "newer" && (
            <>
              <p className="import-lead">Ссылка из более новой версии трекера.</p>
              <div className="import-actions">
                <button ref={closeButton} type="button" className="primary" onClick={onClose}>
                  Закрыть
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Confirm({
  data,
  currentKeys,
  currentManual,
  rejectRef,
  onAccept,
  onReject,
}: {
  data: TransferLinkData;
  currentKeys: BrowserKeys;
  currentManual: ManualHolding[];
  rejectRef: RefObject<HTMLButtonElement | null>;
  onAccept: () => void;
  onReject: () => void;
}) {
  const incomingKeys = data.keys === undefined ? [] : presentKeyNames(data.keys);
  const replaced = incomingKeys.filter((name) => currentKeys[name] !== undefined);
  const replacedManual = manualReplacements(currentManual, data.manual);

  return (
    <>
      <p className="import-lead">Ссылка приносит {plural(data.list.entries.length, "Адрес", "Адреса", "Адресов")}.</p>
      {incomingKeys.length > 0 && (
        <p className="hint">и ключи: {titles(incomingKeys)}</p>
      )}
      {data.manual.length > 0 && (
        <p className="hint">
          и ручные остатки: {data.manual.map(manualText).join("; ")}
        </p>
      )}
      {replaced.length > 0 && (
        <p className="alert" role="alert">
          Ключи из ссылки заменят имеющиеся: {titles(replaced)}.
        </p>
      )}
      {replacedManual.length > 0 && (
        <p className="alert" role="alert">
          Ручные остатки из ссылки заменят имеющиеся: {replacedManual.map(manualText).join("; ")}.
        </p>
      )}
      {data.dropped.length > 0 && (
        <p className="alert" role="alert">
          В ссылке не удалось прочитать {data.dropped.length} {records(data.dropped.length)}:{" "}
          {data.dropped.join(", ")}. Если это ваши Адреса, после принятия заведите их заново —
          иначе их средства в сумму не войдут.
        </p>
      )}
      <div className="import-actions">
        <button ref={rejectRef} type="button" onClick={onReject}>
          Не принимать
        </button>
        <button type="button" className="primary" onClick={onAccept}>
          Принять
        </button>
      </div>
    </>
  );
}

function Result({
  state,
  closeRef,
  onClose,
}: {
  state: Extract<ImportDialogState, { kind: "result" }>;
  closeRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const { data, outcome } = state;
  const incomingKeys = data.keys === undefined ? [] : presentKeyNames(data.keys);

  return (
    <>
      <p className="import-lead">
        Прибавилось Адресов: {outcome.added}. Уже было: {outcome.known}.
      </p>
      {incomingKeys.length > 0 && !outcome.keysFailed && (
        <p className="hint">
          {outcome.replacedKeys.length > 0
            ? `Ключи из ссылки заменили имеющиеся: ${titles(outcome.replacedKeys)}.`
            : `Ключи из ссылки сохранены: ${titles(incomingKeys)}.`}
        </p>
      )}
      {outcome.keysFailed && (
        <p className="alert" role="alert">
          Не удалось сохранить ключи: браузер не даёт сохранить данные сайта. Ключи из ссылки не
          применены.
        </p>
      )}
      {data.manual.length > 0 && !outcome.manualFailed && (
        <p className="hint">
          Ручные остатки: добавлено {outcome.manualAdded}, заменено {outcome.manualReplaced}.
        </p>
      )}
      {outcome.manualFailed && (
        <p className="alert" role="alert">
          Не удалось сохранить ручные остатки: браузер не даёт сохранить данные сайта. Ручные
          остатки из ссылки не применены.
        </p>
      )}
      {data.dropped.length > 0 && (
        <p className="alert" role="alert">
          Не удалось прочитать {data.dropped.length} {records(data.dropped.length)}:{" "}
          {data.dropped.join(", ")}. Заведите их заново, если это ваши Адреса.
        </p>
      )}
      <div className="import-actions">
        <button ref={closeRef} type="button" className="primary" onClick={onClose}>
          Закрыть
        </button>
      </div>
    </>
  );
}

function titles(names: KeyName[]): string {
  return names.map((name) => KEY_TITLES[name]).join(", ");
}

function manualText(entry: ManualHolding): string {
  return `${entry.source}: ${manualHoldingAmountText(entry)}`;
}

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
