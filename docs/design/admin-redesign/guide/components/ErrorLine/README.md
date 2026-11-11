# ErrorLine

What the page's own action came back with, drawn where the admin acted: one component for every failure, with one copy rule per case.

## When to use

- Under a form, a dialog or a panel action when its write (or the page's own read) fails. Hand it the error as the client rejected it.
- For a failure of something the admin did not just press (a background refresh, an export that finished elsewhere), use ToastStack.

Not for:

- A list that could not load: StateBlock's Could not load, or RefusalLine for a 403.
- "It worked": a green Notice confirmation or a Toast.

## The cases

The kit reads the error into one case (`describeError` in `redesign/ui/errorCases.ts`) and draws it the same way on every page.

| Case                                                                                                                             | What the admin reads                                                                                                                                | Offered                                                                                                           |
| -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Validation 400, 422 and other 4xx                                                                                                | "Not done: Nickname needs a fix." and the server's words; focus moves to the field                                                                  | Fix and send again with the page's own button                                                                     |
| Refused 403                                                                                                                      | The server's own words in the grey RefusalLine                                                                                                      | Nothing: no Try again                                                                                             |
| Not found 404, 410 (and a 401 "User not found")                                                                                  | "It was moved or removed." and the server's words                                                                                                   | Back to the list (`listHref`)                                                                                     |
| Conflict 409, 412                                                                                                                | "Someone changed it since you opened it."                                                                                                           | Reload (`onReload`), not Try again                                                                                |
| A 409 `REQUEST_KEY_REUSED`, `IDEMPOTENCY_KEY_REUSED` or `BRAND_JOIN_REQUEST_REUSED` (the key went out before with other details) | "Not done: an earlier try sent other details." and "Reload to see whether that was saved, then send again."                                         | Reload (`onReload`); the next send gets a new key                                                                 |
| A 409 `OPERATION_FAILED_EARLIER` (a money operation's earlier run under this id stopped or failed)                               | "An earlier try of this change did not finish." and the server's words                                                                              | Reload (`onReload`); the next send gets a new key                                                                 |
| Rate limited 429                                                                                                                 | "Too many requests right now." and "Trying again in 12 s", counted down from `Retry-After` or `retry_after_seconds` (30 s when neither, 1 to 300 s) | It tries again on its own (`onRetry`)                                                                             |
| Server 5xx whose code says it refused before writing (`REFUSED_BEFORE_WRITE` in `errorCases.ts`)                                 | "Not done. Nothing was saved." and the server's words                                                                                               | Try again (`onRetry`)                                                                                             |
| The same refusal after an earlier try under the same key got no clear answer (`scope`)                                           | "Not done this time. An earlier try may have been saved." then the server's words and "Check whether it was saved before you try again."            | Check if it was saved (`onCheck`), then Try again with the same request key                                       |
| A plain conflict 409, 412 or a not found 404, 410 after an earlier try under the same key got no clear answer (`scope`)          | "Not done this time. An earlier try may have been saved." then the server's words and "Check whether it was saved before you try again."            | Reload (`onReload`) for a conflict, Back to the list (`listHref`) for a not found; the next send gets a new key   |
| Any other 5xx the server wrote                                                                                                   | "The server had a problem. It may have been saved." then the server's words and "Check whether it was saved before you try again."                  | Check if it was saved (`onCheck`), then Try again with the same request key                                       |
| A 409 `IN_FLIGHT` or `OPERATION_IN_PROGRESS` (the request, or another admin's run on the record, still running)                  | "It is still running." and the server's words ("Check whether it was saved before you try again." when it sent none)                                | Check if it was saved (`onCheck`), then Try again with the same request key                                       |
| A 409 `REQUEST_ALREADY_SAVED` (the write was saved, but its record could not be read back)                                       | "It was already saved." and the server's words ("Reload to see it before you send it again." when it sent none)                                     | Check if it was saved (`onCheck`) only: Try again would send the same key and meet the same answer. The key stays |
| No answer: a timeout, 408, 502, 504, a 5xx with no API answer, no connection, an empty 200 (`EmptyAnswerError`)                  | "No answer came back. It may have been saved." and "Check whether it was saved before you try again."                                               | Check if it was saved (`onCheck`), then Try again with the same request key                                       |
| Offline (no answer while the browser is offline)                                                                                 | "You are offline." and "It tries again when you are back online." ("Try again when you are back online." when the page gives no `onRetry`)          | It tries again on its own when the browser is back                                                                |
| Session expired 401                                                                                                              | "Your session ended." and "Sign in again. Your draft stays on this page." (a read: "Sign in again.")                                                | Sign in (a new tab, so the draft stays), then Try again                                                           |

A 5xx on a write says "Nothing was saved" only when its code proves the server refused before writing: the API answers 500 for a media write that committed and then failed, and the error filter's "Internal server error" stands in for any unhandled throw, one after the commit included. Add a code to `REFUSED_BEFORE_WRITE` only when every path that sends it refuses before its first write.

A retry under a kept key can meet a refusal made before writing (Give rewards switched off in between, say). That is true of this try only, so pass the action's `scope` (the one you hand `requestKey`): the line then says "Not done this time. An earlier try may have been saved." instead of "Nothing was saved." The same goes for a plain conflict or a not found under that key: a path that does not replay its key answers the retry with what its own earlier try did ("A brand with this name already exists"), so the line never says "Someone changed it" or "It was moved or removed." then.

A read (`op="read"`) never mentions saving: "Could not load. The server had a problem." (any 5xx the server wrote, a 502 or 504 it sends for a partner that did not answer included, with its words) and "Could not load. No answer came back."

**Session expired: not adopted yet.** Both shared clients still leave the page on a 401 (`lib/api.ts` and `lib/axios/client.ts` call `window.location.assign("/signin?...")`) before a page can draw this line, so the draft is lost. No page adopts the session case (E5 of #5710) until those clients let a redesign page opt out of the redirect.

Every case shows a support code under the words, in `caption` mono `ink-faint`: "HTTP 409 · OFFER_CHANGED", "HTTP 500", "No answer · timed out", "Offline". No case ever reads "Something went wrong" or axios's own English ("Request failed with status code 500"); `npm run lint:redesign-guards` refuses both in `src/redesign`.

**Ref (#5710 E2).** When the failed answer carries the API's correlation id (`x-request-id`, which the API sets on every response and writes on its log lines for that request), the line shows "Ref: 3f2b8c1e-9d4a-4e6b-8a7c-1d2e3f4a5b6c" under the support code, with a 36px copy button named "Copy reference" and described by the Ref, so support can find the request in the server's log. The kit reads the id from the response headers, from `requestId` on `apiClient`'s error (every apiClient method that turns an axios failure into an error keeps it), or from an empty 200 thrown as `new EmptyAnswerError(res)` with its response. It draws the id only when it is a UUID (`normalizeRequestId` in `@gogocash/contracts`): no answer, offline, or a header that is anything else draws no Ref. The admin proxy makes an id for every request it sends to the API, so its own 502 when the API cannot be reached, and an edge 502 or 504, carry one too. The id holds no personal data, and it wraps anywhere on a phone.

A live region never reads the id aloud: a failure draws the Ref outside its alert, so the alert reads the words and the code; inside a wait line (its status region, or its focus slot) the Ref's text is hidden from screen readers, which reach it as the copy button's description.

## What you provide

- `error`: what the action failed with; null draws nothing. A new error object is a new line, so the same failure twice is announced twice. **Keep the line on the page and pass `error={null}`**: never `{error ? <ErrorLine error={error} /> : null}` or `{error && <ErrorLine ... />}`. Mounted only once there is an error, its status region arrives together with a wait's words, which is often not read (`npm run lint:redesign-guards` refuses both, rule `error-line-mounted`).
- `scope`: the request key's scope when the write sent `requestKey(scope)`, so a refusal after an earlier unclear try says so.
- `op`: `write` (default) or `read`.
- `fields` and `onFixField`: the fields the page draws, as the server names them, with their labels (`{ nickname: "Nickname" }`), and a function that focuses one.
- `onRetry`, `onCheck`, `onReload`, `listHref`: what the page can do. The kit shows only what fits the case.

## Report this problem

Every line, a refusal and a wait included, ends with "Report this problem" (the ReportProblem card, #5710 E3): Copy for AI copies a redacted report of this error to the clipboard, and nothing is sent anywhere. The report's Request id is the line's Ref, read from the same places (the header, `requestId` on `apiClient`'s error, or `EmptyAnswerError`). The page passes nothing extra; mark the page's personal data with `data-personal` so the report removes it and the screenshot (#5710 E4, Add a screenshot) covers it.

## Request keys

`requestKey(scope)` gives the key to send with a write, the same one on every send until `settleRequestKey(scope, error?)` settles it. A success, or an error the admin fixes before sending again, starts a new key; no answer, a 5xx, a 409 `IN_FLIGHT`, `OPERATION_IN_PROGRESS` or `REQUEST_ALREADY_SAVED`, a rate limit, offline and signed out keep it, so a retry is the same request to the server and a money operation never runs twice. A send with no clear answer is remembered on the scope until it settles, for the `scope` words above. The scope names the action and its record (`"merge:" + memberId`), and the key survives a remount.

## Anatomy and sizes

- A failure: the title in `body` `danger` (500), the detail in `body` `ink-muted`, the code below, the Ref row (when there is an id: the Ref in the code's style and its 36px copy button, 2px apart) 2px under it, then the buttons (kit `Button` `secondary` `sm`, 36px) in a row 8px below, then "Report this problem".
- A refusal: the RefusalLine (`body` `ink-muted`, never `danger`), the code, the Ref row and "Report this problem".
- A wait (rate limited, offline): the amber Notice (`rule`), every part in `notice-ink`.
- No motion. Light and dark values both reach 4.5:1 (`errorKitContrast.test.tsx`).

## Keyboard and screen readers

- Focus never falls to the body (#5710 round 3): when the line goes while focus is on it or its buttons (the page clears the error as its Try again runs, or a focused wait retried on its own), focus moves to the dialog the line sits in, else the page's main panel, focusable for that one move. The next line that arrives takes focus from there.
- A failure is `role="alert"`. A wait goes into a `role="status"` region that is on the page from the first render (screen-reader-only while empty, never hidden), with no role of its own, so it is read even though it appears without taking focus. Whether the wait takes focus is decided once its update is on the page (the press may have hidden Save or turned it off with `disabled={busy}`), before it is placed and before paint, so a wait that takes focus never passes through the region. A rate limit's countdown is read once ("It tries again on its own in 12 seconds."); the ticking number is hidden from screen readers.
- Validation focuses the field the server named. Any other case takes focus (`tabIndex={-1}`) only when the pressed control is gone or turned off; it never takes focus from a control. A wait that takes focus is drawn in its own slot outside the status region, so it is read once.

## Source

- `apps/admin/src/redesign/ui/ErrorLine.tsx`, `errorCases.ts` and their tests (#5710).
