# RefusalLine

One look for a read the server refused (a 403): the admin's role or markets do not cover it, and trying again cannot change the answer.

## When to use

- A list, a panel section or a receipt whose read came back 403. It takes the place of Could not load.
- Check with `isRefusal(error)` from `redesign/ui/refusal.ts`, the redesign's one 403 check. A page never keeps its own copy in any shape (a declaration, an arrow, a method or an inline `=== 403`), and no other helper is named `isRefusal` or `refusalWords`; `refusal.test.ts` pins both.

Not for:

- Any other failed read: a 400, 404, 429, 5xx, an edge page, a timeout or no answer. Those can read differently next time, so they keep StateBlock's Could not load and Try again.
- A refused save. ErrorLine draws it under the action with this line and the support code.

## What you provide

- `error`: what the read failed with. The line shows the server's words, or the app's plain no-permission line when the 403 carries none (`refusalWords`), never "The server did not answer." and never axios's own "Request failed with status code 403".
- `ref`, from `useRefusalFocus(refused)`, when the page offers Try again before the refusal. Call the hook's `retried` from Try again.

## Anatomy and sizes

- One line in `body` `ink-muted`, no margin. Never the `danger` colour, which goes with Could not load and its Try again.
- No button.

## States

- Announced as an alert, as Could not load is.
- It can take focus (`tabIndex={-1}`). When Try again comes back refused, the button goes, so focus moves to the line rather than the page body. Focus the admin has moved since stays where it is, and a refusal on the first read takes none.

## Source

- `apps/admin/src/redesign/ui/RefusalLine.tsx`, `apps/admin/src/redesign/ui/refusal.ts` and their tests (#5363).
- Pages 46 (Invite funnel) and 47 (Invite claims) draw their refused list with it, the member hub its refused reads, and Product access (tab 29) its refused page read.
