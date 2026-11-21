import { shortAddress } from "../dashboard/rowModel";
import { toast } from "./toast";

/**
 * Адрес, который копируется кликом. Сокращённая запись читается глазом,
 * полная — в тултипе и в буфере: сверять Адрес владелец будет с кошельком,
 * а не с экраном.
 */
export function CopyAddress({ address, short = true }: { address: string; short?: boolean }) {
  const copy = (): void => {
    const clipboard = navigator.clipboard as Clipboard | undefined;
    if (clipboard === undefined) {
      toast("Буфер обмена недоступен");
      return;
    }
    clipboard.writeText(address).then(
      () => toast("Адрес скопирован"),
      () => toast("Буфер обмена недоступен"),
    );
  };
  return (
    <button
      type="button"
      className="copy mono"
      data-tip={`${address}|k:Нажмите, чтобы скопировать`}
      onClick={(event) => {
        // Адрес стоит и внутри ссылок строк: клик копирует, а не уводит.
        event.preventDefault();
        event.stopPropagation();
        copy();
      }}
    >
      {short ? shortAddress(address) : address}
    </button>
  );
}
