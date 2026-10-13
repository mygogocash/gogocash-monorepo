/**
 * Nest's HttpException, as the admin guard ports throw it. The ports throw
 * where Nest's guards throw, and `sanitisedErrorBody` (envelope.ts) reads the
 * exception the way SanitisedExceptionFilter reads Nest's, so one try/catch
 * around the ported pipeline gives the same status and body as Nest.
 *
 * Source: @nestjs/common HttpException. `getResponse()` is the body the
 * exception was built with: a string argument to a built-in exception becomes
 * `{message, error, statusCode}`, an object argument is kept as given.
 */
export class NestHttpException extends Error {
  override readonly name = "NestHttpException";
  /**
   * Response headers the throwing guard set before it threw. Only
   * MaintenanceGuard does (`Retry-After`); Nest keeps them on the error
   * response. Names are lowercase.
   */
  readonly headers: Readonly<Record<string, string>>;

  constructor(
    readonly response: string | Readonly<Record<string, unknown>>,
    readonly status: number,
    headers: Readonly<Record<string, string>> = {},
  ) {
    // HttpException.initMessage: the string body, else a string `message`.
    super(typeof response === "string" ? response : typeof response.message === "string" ? response.message : "Http Exception");
    this.headers = headers;
  }

  getStatus(): number {
    return this.status;
  }

  getResponse(): string | Readonly<Record<string, unknown>> {
    return this.response;
  }
}

const ERROR_NAMES: Readonly<Record<number, string>> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  503: "Service Unavailable",
};

/** `new UnauthorizedException(message)` and its siblings: the body HttpException.createBody builds. */
export function builtInException(status: 400 | 401 | 403 | 503, message: string): NestHttpException {
  return new NestHttpException({ message, error: ERROR_NAMES[status], statusCode: status }, status);
}

export const unauthorizedException = (message: string) => builtInException(401, message);
export const forbiddenException = (message: string) => builtInException(403, message);
export const serviceUnavailableException = (message: string) => builtInException(503, message);
