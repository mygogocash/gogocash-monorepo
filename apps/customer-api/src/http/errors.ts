/**
 * Nest's HttpException, as far as SanitisedExceptionFilter reads one: a
 * status and the message the client may see. Anything else a route throws
 * answers 500 "Internal server error" and never shows its own text.
 */
export class HttpError extends Error {
  readonly status: number;
  /** Written to the log line after the status; never sent to the client. */
  readonly logDetail: string | undefined;

  constructor(status: number, message: string, logDetail?: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.logDetail = logDetail;
  }
}
