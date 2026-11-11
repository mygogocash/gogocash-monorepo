# ReportProblem

"Report this problem" under every error line and in every error toast: Copy for AI copies a report an AI can diagnose from, with personal data removed. Copy sends nothing anywhere. Send to Super Admin (E7) emails the same report, only when the admin presses it, and only while an address is set.

## When to use

- You do not place it yourself. ErrorLine and ToastStack draw it for every case, a refusal and a wait included.
- To give the same report to anything else, call `buildProblemReport(input, readReportEnvironment(admin))` from `redesign/ui/problemReport.ts` (`delivery: "send"` for a report that is emailed, so its own sentence never says it was only copied). Never build a second report, and never write a second redaction.

Not for:

- Telling the admin what happened: that is the line's or the toast's own words.
- Sending anything on its own. Nothing leaves the browser until the admin presses Send to Super Admin.

## Send to Super Admin (E7)

The button sits next to Copy for AI (`secondary` `sm`, 36px, the chat icon) and shows only while the server says an address is set.

- **Whether it shows.** Each time the panel opens it asks `GET /admin/problem-reports/availability` (`{ available }`, never the address). Any failure, a refusal included, reads as not set: Send is hidden and Copy for AI still works, with its own caption. The answer before the first read is the last one, so Send does not flash. Saving the address on Alert routing makes the next open ask again.
- **Where the address comes from.** The "Problem report email" setting on Alert routing (`alert-routing/ProblemReportEmailCard.tsx`): a head-office Super Admin reads, saves and removes it; a Super Admin who is a region lead or a country team reads it with a note and no controls; every other role sees only "An address is set." or "No address is set." The API stays the enforcement (403 `GLOBAL_SETTING_COUNTRY_SCOPED`).
- **What it posts.** `POST /admin/problem-reports` with the report text and three facts: the page's route template, the API error code and the request id, each only in the shape the API checks. The API checks the redaction again and refuses a body that still holds an email, a phone number, a token or a member id (422 `PROBLEM_REPORT_NOT_REDACTED`), a body over 12,000 characters (413), and more than 5 an hour per admin or 50 a day for everyone (429). It keeps one minimal record (admin id, time, route template, error code, request id) and one Platform activity row, never the report.
- **States.** _Sending_: the button says "Sending…", is `aria-disabled` (never `disabled`, so focus stays on it) and ignores presses; the status says "Sending to a Super Admin…". _Sent_: "Sent to a Super Admin."; the button stays focused and `aria-disabled`, so the same report is not sent twice. _Could not send_: "Could not send." and the server's own words, then the support code ("HTTP 503 · PROBLEM_REPORT_SEND_FAILED") and "Ref: <id>" of the failed call with the 36px "Copy reference" button; the button can be pressed again. A timeout, a gateway answer or an empty one says the report may have been sent, never "Nothing was sent" (`describeSendFailure` in `problemReportSend.ts`).
- Starting Send clears "Copied." and Copy for AI after a send adds its words to "Sent to a Super Admin.". A new error on the line starts clean.

## What the report holds

A Markdown block, in this order:

- The error: what failed (a toast's subject), the action (`write` or `read`), the case (`conflict`, `noAnswer` and so on), the words and the details the line showed (the server's own words, such as a 400's "email must be an email", when it showed them), the support code, the HTTP status, the API's error code, the request id (`x-request-id`, kept only when it is a UUID or `req_` and base32, shapes no phone, id or name fits) and the failing call, when the call log tagged it.
- Where and when: the page's route template (`/members/:id?tab=…`), the time in Bangkok, the admin build (read once from the admin's own public `/env-manifest.json` when the panel opens; "not known" under `next dev`, which writes none), the admin's API role and scope kind (`hq`, `region` or `country`, never the markets), the design mix, whether the API is real or mock, the browser and its system in a few words ("Chrome 142 on macOS"), the viewport and the theme.
- The last 5 API calls through the admin's axios clients as they were when the error came, so the refetches after a failed write never push the failing call out: time, method, route template, status (or why no answer came) and duration. Never a body, a header, a query value or a raw id.
- The last 5 console errors: the first line of each, redacted whole and then cut to at most 200 characters at a word; an object passed to `console.error` reads `[object]`, never its contents. A React or Next.js docs link keeps its error number (`https://react.dev/errors/418`), never its query values.

## What it never holds

Emails, phones, member and user ids, tokens, cookies, amounts, request bodies, query values, and every name a page marks. Every free-text value passes through `redactForReport` (`lib/diagnostics/redact.ts`), the one redaction function:

- Patterns remove emails, phone numbers and other numbers of 8 digits or more (`user_0812345678` too), IPv4 addresses, ObjectIds, UUIDs and long hex, JWTs, bearer values, long random strings, `token=` style pairs, cookie and authorization headers, query values and amounts (with a currency or baht, grouped, with two decimals, or after a money word: "Withdraw 500").
- Each value is redacted whole before it is cut to a length: a value cut first (an email at the 200th character) matches no pattern, and its part would stay.
- A name has no shape a pattern can find, so the page names it: **mark every element that shows personal data with `data-personal`** (MemberCell's username does). Each marked value is removed wherever it appears, whole and word by word, in any case, on every row of a long list. The signed-in admin's own name (word by word), email and id are removed too. A value that is a role, route or test-account word ("Admin", "test", "support") is never removed: it hides no one, and removing it would wipe `/admin/` and `super_admin` out of every line.
- The two logs redact as they keep, with the values marked at that moment, and the report redacts again with the values marked when it is copied. A name marked at either moment is removed; a name no page marked is not. Marking every place a page shows a name is #5710 E5.
- The two logs run only in the browser with at least one redesign piece on (`problemLogWanted` in `lib/diagnostics/problemLog.ts`). With `NEXT_PUBLIC_ADMIN_DESIGN_MIX` unset, the classic admin keeps `console.error` and its clients untouched. They live in the tab's memory only, the last 20 of each.

## Anatomy and sizes

- The toggle: a `text` Button with the 16px flag icon and a 36px target (`min-h-9`), under the line's buttons, or under a toast's words.
- The panel opens under it in the flow, full width, so it fits a phone-width toast and a dialog: Copy for AI (`secondary` `sm`, 36px, the copy icon) and, when an address is set, Send to Super Admin beside it (wrapping under it on a phone), one caption line in `ink-muted` ("Copies a report for an AI to read, with personal data removed. Nothing is sent." while no address is set; with one, it also says what Send does and that nothing is sent unless it is pressed), the outcome line, and a failed send's support code and Ref.
- When the browser refuses the clipboard, a read-only box shows the report in `caption` mono, focused and selected, to copy by hand.
- No motion.

## Keyboard and screen readers

- The toggle is a disclosure button (`aria-expanded`, `aria-controls`); on a decision line it sits outside the line's alert, so the alert reads only the case.
- The outcome ("Copied. Paste it into your AI chat.", "Could not copy. Select the report below and copy it.", "Sending to a Super Admin…", "Sent to a Super Admin." or "Could not send. <words>") is a `role="status"` that is on the page from when the panel opens. In a toast or a wait line, which sit in a live region, the part is `aria-live="off"` and its status sits outside the region (`ReportOutcomeSlot`), so opening the panel, its caption and a refused copy's report are never read as part of an alert, and no status nests in one.
- Escape closes the panel and puts focus back on the toggle, inside a `Dialog` or a `DetailPanel` too: the open part carries `data-owns-escape` (`ownsEscape.ts`), which the dialog's Escape gives way to, so the next Escape closes the dialog and its draft is never lost. A press in a toast never closes the toast.
- In the toast stack, the stack is never taller than the room above the dock and scrolls inside, so on a landscape phone or with the panel open, Close and Copy for AI stay reachable.
- A new error in the same place (a toast replaced under its id) keeps the panel open and forgets "Copied".

## Source

- `apps/admin/src/redesign/ui/ReportProblem.tsx`, `problemReport.ts` and their tests; `apps/admin/src/lib/diagnostics/redact.ts`, `problemLog.ts` and `installProblemLog.ts` (#5710 E3).
- Send to Super Admin (#5710 E7): `redesign/ui/problemReportSend.ts`, `lib/problemReportsApi.ts`, `alert-routing/ProblemReportEmailCard.tsx`, the contract `packages/contracts/src/admin-v2-problem-reports.ts` (routes, limits, codes, words and `findProblemReportLeaks`), and the API's `apps/api/src/problem-report/`. `lib/diagnostics/reportLeaks.contract.test.ts` keeps the API's check and `redactForReport` agreeing.
