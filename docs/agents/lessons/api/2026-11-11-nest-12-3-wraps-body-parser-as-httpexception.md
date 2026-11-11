# Nest 12.3 wraps a body-parser refusal as HttpException and keeps the original error on cause

- Lesson: When a catch-all exception filter sanitises body-parser's 413 and 415 refusals, recognise both the raw http-errors object (`expose: true`, `status`/`statusCode`, `type`) and a Nest `HttpException` whose `cause` is that object. Answer with the fixed copy (`Request body is too large`, `Unsupported request body encoding`) and keep `type` on the warn line (`entity.too.large`, `encoding.unsupported`).
- Why: `@nestjs/platform-express` 12.3 `ExpressAdapter.mapException` turns an exposed 4xx http-error into `new HttpException(error.message, error.statusCode, { cause: error })`. A filter that skips every `HttpException` then sends body-parser's raw message and never writes the warn line.
- Source: #6129
