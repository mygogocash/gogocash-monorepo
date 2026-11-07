# ReportProblem

"Report this problem" under every error line and in every error toast: Copy for AI copies a report an AI can diagnose from, with personal data removed. Nothing is sent anywhere.

## When to use

- You do not place it yourself. ErrorLine and ToastStack draw it for every case, a refusal and a wait included.
- To give an AI the same report from somewhere else (E7's Send to Super Admin), call `buildProblemReport(input, readReportEnvironment(admin))` from `redesign/ui/problemReport.ts`. Never build a second report.

Not for:

- Telling the admin what happened: that is the line's or the toast's own words.
- Sending anything. E7 adds Send to Super Admin to this panel, and it sends only when the admin presses it.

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
- The panel opens under it in the flow, full width, so it fits a phone-width toast and a dialog: Copy for AI (`secondary` `sm`, 36px, the copy icon), one caption line in `ink-muted` ("Copies a report for an AI to read, with personal data removed. Nothing is sent."), and the outcome line.
- When the browser refuses the clipboard, a read-only box shows the report in `caption` mono, focused and selected, to copy by hand.
- No motion.

## Keyboard and screen readers

- The toggle is a disclosure button (`aria-expanded`, `aria-controls`); on a decision line it sits outside the line's alert, so the alert reads only the case.
- The outcome ("Copied. Paste it into your AI chat." or "Could not copy. Select the report below and copy it.") is a `role="status"` that is on the page from when the panel opens. In a toast or a wait line, which sit in a live region, the part is `aria-live="off"` and its status sits outside the region (`ReportOutcomeSlot`), so opening the panel, its caption and a refused copy's report are never read as part of an alert, and no status nests in one.
- Escape closes the panel and puts focus back on the toggle, inside a `Dialog` or a `DetailPanel` too: the open part carries `data-owns-escape` (`ownsEscape.ts`), which the dialog's Escape gives way to, so the next Escape closes the dialog and its draft is never lost. A press in a toast never closes the toast.
- In the toast stack, the stack is never taller than the room above the dock and scrolls inside, so on a landscape phone or with the panel open, Close and Copy for AI stay reachable.
- A new error in the same place (a toast replaced under its id) keeps the panel open and forgets "Copied".

## Source

- `apps/admin/src/redesign/ui/ReportProblem.tsx`, `problemReport.ts` and their tests; `apps/admin/src/lib/diagnostics/redact.ts`, `problemLog.ts` and `installProblemLog.ts` (#5710 E3).
