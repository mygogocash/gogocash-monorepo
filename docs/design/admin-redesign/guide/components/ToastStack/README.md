# ToastStack

Messages about background events, stacked at most 3 high: a failure that needs a decision stays until dismissed, an info message closes on its own.

## When to use

- A background event the admin did not just press: a refresh that failed, an export that finished, a retry that is waiting.

Not for:

- The result of the page's own action: ErrorLine, where the admin acted.
- "Saved" after a save on the page: the Toast card.

## What you provide

- `toasts`: the page's list. Each toast has an `id`; the same id again replaces that toast and announces it again.
  - `{ id, tone: "info", title, text? }`: title in sentence case, past tense ("Export ready").
  - `{ id, tone: "error", error, op?, onRetry?, onCheck?, onReload?, listHref? }`: drawn with ErrorLine's words for its case.
- `onDismiss(id)`: called when a toast closes; the page removes it.
- `pushToast(list, toast)`: adds or replaces a toast and keeps at most 3. The oldest info toast goes first, then the oldest of the rest; the newest always stays.

## How long a toast stays

- Info: about 5 seconds. It waits while the pointer or focus is inside it and resumes with the time left.
- A failure that needs a decision (validation, refused, not found, conflict, a 5xx, no answer, session expired): until it is dismissed.
- A wait the kit ends itself: a rate limit tries again when its countdown ends, offline tries again when the browser is back; then it closes.
- A button in a toast runs the page's handler, then closes the toast.

## Anatomy and sizes

- Phone: full width less 16px each side, above the phone dock (`bottom` 5.5rem plus the safe area). Desktop (`lg`): 420px wide, 80px from the top under the frame's top bar, 24px from the right.
- Each toast is the Toast card's box: `surface`, 1px `line`, `radius-xl`, `shadow-dialog`, padding 14px 10px 14px 16px, and a 28px Close message button.
- Info: the 20px `accent` tick. A wait: the 20px `notice-ink` clock. A failure: its title in `body` bold `danger`, a refusal's in `ink-muted`.
- No motion. Light and dark values both reach 4.5:1.

## Keyboard and screen readers

- Two live regions are always in the page, drawn at the body: an alert for failures that need a decision, and a polite status for info toasts and waits.
- No toast ever takes focus.

## Source

- `apps/admin/src/redesign/ui/ToastStack.tsx` and its test (#5710).
