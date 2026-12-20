/**
 * Неуспешный ответ внешнего мира вместе со статусом и телом. Часть контракта
 * Transport: читалке иногда нужно отличить «Адреса в этом Источнике нет»
 * от «Источник не ответил», а по одному тексту ошибки это неразличимо.
 *
 * Живой пример: Lighter отвечает на Адрес без аккаунта статусом 400 и телом
 * {"code":21100,"message":"account not found"}. Без тела владелец без аккаунта
 * получил бы недоступный Источник вместо честного нуля Холдингов.
 */
export class HttpError extends Error {
  readonly status: number;
  /** Разобранное тело ответа, если оно было; иначе текст или undefined. */
  readonly body: unknown;

  constructor(url: string, status: number, body: unknown, message?: string) {
    super(message ?? `Запрос к ${url} завершился со статусом ${status}`);
    this.name = "HttpError";
    this.status = status;
    this.body = body;
  }
}
