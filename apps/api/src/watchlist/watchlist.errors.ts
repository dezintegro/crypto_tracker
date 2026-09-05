import { type ArgumentsHost, Catch, type ExceptionFilter, HttpStatus } from "@nestjs/common";

/**
 * Отказ Списка отслеживания с названной причиной.
 *
 * Своя ошибка, а не исключение Nest, по одной причине: Список читает не только
 * HTTP — сборка Снимка спрашивает его напрямую, — и сервис, бросающий
 * `BadRequestException`, привязал бы домен к транспорту. Код ответа
 * проставляется на границе, фильтром ниже.
 */
export type RejectionKind =
  /** Запись нельзя понять: непонятное тело или нечитаемый Адрес. */
  | "invalid"
  /** Запись понятна, но состояние Списка ей противоречит: Адрес уже заведён. */
  | "conflict"
  /** Такой записи у этого владельца нет — включая случай «есть, но у чужого». */
  | "missing";

export class WatchlistRejected extends Error {
  constructor(
    readonly kind: RejectionKind,
    message: string,
    /** Адрес, на котором всё сломалось: в импорте их сотня, и нужен виновный. */
    readonly address?: string,
  ) {
    super(message);
    this.name = "WatchlistRejected";
  }
}

const STATUS: Record<RejectionKind, number> = {
  invalid: HttpStatus.BAD_REQUEST,
  conflict: HttpStatus.CONFLICT,
  missing: HttpStatus.NOT_FOUND,
};

/** Ответ Express без импорта его типов: нужны ровно два метода. */
type Reply = { status(code: number): { json(body: unknown): void } };

@Catch(WatchlistRejected)
export class WatchlistRejectionFilter implements ExceptionFilter<WatchlistRejected> {
  catch(exception: WatchlistRejected, host: ArgumentsHost): void {
    const status = STATUS[exception.kind];
    host
      .switchToHttp()
      .getResponse<Reply>()
      .status(status)
      .json({
        statusCode: status,
        message: exception.message,
        ...(exception.address === undefined ? {} : { address: exception.address }),
      });
  }
}
