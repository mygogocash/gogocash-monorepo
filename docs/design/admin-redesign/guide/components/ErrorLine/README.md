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

| Case                                                                                                            | What the admin reads                                                                                                                                | Offered                                                                     |
| --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Validation 400, 422 and other 4xx                                                                               | "Not done: Nickname needs a fix." and the server's words; focus moves to the field                                                                  | Fix and send again with the page's own button                               |
| Refused 403                                                                                                     | The server's own words in the grey RefusalLine                                                                                                      | Nothing: no Try again                                                       |
| Not found 404, 410 (and a 401 "User not found")                                                                 | "It was moved or removed." and the server's words                                                                                                   | Back to the list (`listHref`)                                               |
| Conflict 409, 412                                                                                               | "Someone changed it since you opened it."                                                                                                           | Reload (`onReload`), not Try again                                          |
| A 409 `REQUEST_KEY_REUSED` (the key went out before with other details)                                         | "Not done: an earlier try sent other details." and "Reload to see whether that was saved, then send again."                                         | Reload (`onReload`); the next send gets a new key                           |
| Rate limited 429                                                                                                | "Too many requests right now." and "Trying again in 12 s", counted down from `Retry-After` or `retry_after_seconds` (30 s when neither, 1 to 300 s) | It tries again on its own (`onRetry`)                                       |
| Server 5xx whose code says it refused before writing (`REFUSED_BEFORE_WRITE` in `errorCases.ts`)                | "Not done. Nothing was saved." and the server's words                                                                                               | Try again (`onRetry`)                                                       |
| Any other 5xx the server wrote                                                                                  | "The server had a problem. It may have been saved." then the server's words and "Check whether it was saved before you try again."                  | Check if it was saved (`onCheck`), then Try again with the same request key |
| A 409 `IN_FLIGHT` (the same request is still running)                                                           | "It is still being saved." and "Check whether it was saved before you try again."                                                                   | Check if it was saved (`onCheck`), then Try again with the same request key |
| No answer: a timeout, 408, 502, 504, a 5xx with no API answer, no connection, an empty 200 (`EmptyAnswerError`) | "No answer came back. It may have been saved." and "Check whether it was saved before you try again."                                               | Check if it was saved (`onCheck`), then Try again with the same request key |
| Offline (no answer while the browser is offline)                                                                | "You are offline." and "It tries again when you are back online." ("Try again when you are back online." when the page gives no `onRetry`)          | It tries again on its own when the browser is back                          |
| Session expired 401                                                                                             | "Your session ended." and "Sign in again. Your draft stays on this page." (a read: "Sign in again.")                                                | Sign in (a new tab, so the draft stays), then Try again                     |

A 5xx on a write says "Nothing was saved" only when its code proves the server refused before writing: the API answers 500 for a media write that committed and then failed, and the error filter's "Internal server error" stands in for any unhandled throw, one after the commit included. Add a code to `REFUSED_BEFORE_WRITE` only when every path that sends it refuses before its first write.

A read (`op="read"`) never mentions saving: "Could not load. The server had a problem." and "Could not load. No answer came back."

**Session expired: not adopted yet.** Both shared clients still leave the page on a 401 (`lib/api.ts` and `lib/axios/client.ts` call `window.location.assign("/signin?...")`) before a page can draw this line, so the draft is lost. No page adopts the session case (E5 of #5710) until those clients let a redesign page opt out of the redirect.

Every case shows a support code under the words, in `caption` mono `ink-faint`: "HTTP 409 · OFFER_CHANGED", "HTTP 500", "No answer · timed out", "Offline". No case ever reads "Something went wrong" or axios's own English ("Request failed with status code 500"); `npm run lint:redesign-guards` refuses both in `src/redesign`.

## What you provide

- `error`: what the action failed with; null draws nothing. A new error object is a new line, so the same failure twice is announced twice.
- `op`: `write` (default) or `read`.
- `fields` and `onFixField`: the fields the page draws, as the server names them, with their labels (`{ nickname: "Nickname" }`), and a function that focuses one.
- `onRetry`, `onCheck`, `onReload`, `listHref`: what the page can do. The kit shows only what fits the case.

## Request keys

`requestKey(scope)` gives the key to send with a write, the same one on every send until `settleRequestKey(scope, error?)` settles it. A success, or an error the admin fixes before sending again, starts a new key; no answer, a 5xx, a 409 `IN_FLIGHT`, a rate limit, offline and signed out keep it, so a retry is the same request to the server. The scope names the action and its record (`"merge:" + memberId`), and the key survives a remount.

## Anatomy and sizes

- A failure: the title in `body` `danger` (500), the detail in `body` `ink-muted`, the code below, then the buttons (kit `Button` `secondary` `sm`, 36px) in a row 8px below.
- A refusal: the RefusalLine (`body` `ink-muted`, never `danger`) and the code.
- A wait (rate limited, offline): the amber Notice (`rule`), every part in `notice-ink`.
- No motion. Light and dark values both reach 4.5:1 (`errorKitContrast.test.tsx`).

## Keyboard and screen readers

- A failure is `role="alert"`. A wait goes into a `role="status"` region that is on the page from the first render (screen-reader-only while empty, never hidden), with no role of its own, so it is read even though it appears without taking focus. A rate limit's countdown is read once ("It tries again on its own in 12 seconds."); the ticking number is hidden from screen readers.
- Validation focuses the field the server named. Any other case takes focus (`tabIndex={-1}`) only when the pressed control is gone or turned off; it never takes focus from a control. A wait that takes focus is drawn in its own slot outside the status region, so it is read once.

## Source

- `apps/admin/src/redesign/ui/ErrorLine.tsx`, `errorCases.ts` and their tests (#5710).
