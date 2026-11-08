# ToastStack

Messages about background events, stacked at most 3 high: a failure that needs a decision stays until dismissed, an info message closes on its own.

## When to use

- A background event the admin did not just press: a refresh that failed, an export that finished, a retry that is waiting.

Not for:

- The result of the page's own action: ErrorLine, where the admin acted.
- "Saved" after a save on the page: the Toast card.

## What you provide

- `toasts`: the page's list, kept in state and changed only with `pushToast`. Each toast has an `id`; the same id again replaces that toast and announces it again.
  - `{ id, tone: "info", title, text? }`: title in sentence case, past tense ("Export ready").
  - `{ id, tone: "error", subject, error, op?, scope?, onRetry?, onCheck?, onReload?, listHref? }`: `subject` (required) names what failed as a short noun phrase in sentence case ("Export of October payouts", "Brands list refresh"), drawn first, above ErrorLine's words for its case. The admin did not just press it, so nothing else on the page says what failed, and two failures would read the same without it.
- **A toast object is one message.** A new object is a new message: its words are read again and its 5 seconds or its wait start again. Keep the objects in state; never build the list in render (with `onRetry` closures, say), where every render makes new objects, so an info toast never closes and a wait never ends.
- `onDismiss(id)`: called when a toast closes; the page removes it.
- `pushToast(list, toast)`: adds or replaces a toast. Info toasts make room so at most 3 are on screen, the oldest first (the new one too when the other places are all errors). An error is never dropped: a fourth waits behind the three on screen, under a line that says how many wait ("1 more message is waiting. Close one to see it."), and shows when one is closed.

## How long a toast stays

- Info: about 5 seconds. It waits while the pointer or focus is inside it and resumes with the time left.
- A failure that needs a decision (validation, refused, not found, conflict, a 5xx, no answer, session expired): until it is dismissed.
- A wait the kit ends itself: a rate limit tries again when its countdown ends, offline tries again when the browser is back; then it closes. A wait held behind the three on screen still runs its retry off screen and then closes; one that gets a place first starts its countdown again there.
- A button in a toast runs the page's handler, then closes the toast. Two controls are the exception and never close it: the Ref row's copy button (below), because copying is not an answer to the failure, and "Report this problem" (the ReportProblem card, #5710 E3), under every error toast's words, which opens its own panel and copies the report with the toast's subject as "What failed".
- The same id again keeps the box and its buttons (focus inside stays) and draws the words anew, so they are read again; its wait or its 5 seconds start again.

## Anatomy and sizes

- Phone: full width less 16px each side, 16px above the phone dock: the box sits at `bottom-[var(--admin-dock-height,0px)]`, the height the frame publishes on the window's root below 768px (#5707), and the toasts sit in its 16px padding. The stack is drawn at the body, so a variable set only on the frame's own box would not reach it. Desktop (`lg`): 420px wide, 80px from the top under the frame's top bar, 24px from the right; the dock is 0 there and the toasts stack from the top.
- The box is never taller than the room above the dock (`max-h-[calc(100dvh-var(--admin-dock-height,0px)-2rem)]`) and scrolls inside (`overflow-y-auto`), so on a landscape phone (844 × 390), with three decision toasts, or with a "Report this problem" panel open, Close and Copy for AI stay reachable. The padding leaves the toasts' shadow room in the scroller, and the box still lets the pointer through around them.
- Each toast is the Toast card's box: `surface`, 1px `line`, `radius-xl`, `shadow-dialog`, padding 14px 10px 14px 16px, and a 36px Close message button (the kit's action and close size, checklist rule 8).
- Info: the 20px `accent` tick. A wait: the 20px `notice-ink` clock. A failure: its subject in `caption` medium `ink-muted`, then its title in `body` bold `danger`, a refusal's in `ink-muted`.
- An error toast whose answer carried the API's correlation id shows "Ref: <id>" under the support code, with a 36px copy button named "Copy reference", as ErrorLine does (#5710 E2).
- No motion. Light and dark values both reach 4.5:1.

## Keyboard and screen readers

- Two live regions are always in the page, drawn at the body: an alert for failures that need a decision, and a polite status for info toasts and waits. Both are `aria-atomic="false"`, so a new toast is read alone, not with every toast already there.
- A toast's "Report this problem" is `aria-live="off"` inside the region, and says its outcome in a status outside both regions, so its panel is never read as an alert.
- No toast ever takes focus.
- A toast's Ref is never read aloud with it: the Ref's text is hidden from screen readers, which reach it as the copy button's description, so a new toast reads its subject, words and code, not a 36-character id.
- Focus never falls to the body (#5710 round 3): when a toast closes or is replaced while focus is inside it (a button pressed, a wait that retried on its own, the page's own change), focus moves to the same toast's Close message if it is still there, else the next toast's (the one before when it was the last), else the page's main panel, focusable for that one move. Focus the page's handler moved itself stays put.

## Source

- `apps/admin/src/redesign/ui/ToastStack.tsx` and its test (#5710).
