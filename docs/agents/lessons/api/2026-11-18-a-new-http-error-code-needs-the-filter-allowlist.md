# A new HTTP error code reaches the client only from the filter's allowlist

- Lesson: `SanitisedExceptionFilter` passes an exception's `code` only when it is listed (`common/feature-error-codes.ts` for feature codes), and `sanitised-exception.filter.spec.ts` pins that list and checks the API throws each code. A new coded refusal (`409 DAILY_POINTS_RUN_IN_PROGRESS`) needs the code in both lists in the same commit, or the client gets a 409 with no `code`. Check this before a brief's file list is final.
- Why: Fronk's answer for #6403 named the 409's code, but the brief's file list did not include the filter's allowlist; without it the body would have been `{ statusCode, message, timestamp, path }` only.
- Source: #6403 (fix first: the daily points fence, `apps/api/src/common/feature-error-codes.ts`)
