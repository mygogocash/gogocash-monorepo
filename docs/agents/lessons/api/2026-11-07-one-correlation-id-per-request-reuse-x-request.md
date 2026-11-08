# One correlation id per request: reuse `x-request-id`, never log a caller's value raw

- Lesson: The API already sets `x-request-id` on every response (`assignRequestId`, first middleware in main.ts). A log line that needs it reads `requestIdOf(req)` or `currentRequestId()` (`common/request-id.ts`); never add a second correlation middleware, and never log a caller-sent id without `normalizeRequestId` from `@gogocash/contracts` (UUID only). The context opened in that first middleware reaches the guards, the handler and the filter, a JSON body that arrives in parts included, so no second "re-enter after the body parser" middleware is needed (a mutant that removed one survived).
- Why: A raw header value is free text a client controls: a line break or `level=error` in it forges log lines, and an email or phone number in it puts personal data in the logs. Two middlewares would also give one request two ids.
- Source: #5710 (E2)
