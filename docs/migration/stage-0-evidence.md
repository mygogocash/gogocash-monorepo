# Neon move, Stage 0 evidence

## S0.2a Network round trip from the API to Neon (#6339)

Not run yet. This section is filled by a second PR after the production run (p50, p95 and maximum per host and per container, the date, the region from S0.1 and the verdict).

## S0.8a Outbound calls and what guards a repeat (#6345)

Read on 14 Nov 2026 at main `04333aebf`. The list is [outbound-calls.md](outbound-calls.md), rebuilt by `npm run audit:outbound-calls -w gogocash-api` from a hand-kept table in `apps/api/src/audit/outbound-call-inventory.ts`. A test fails when a file gains or loses an outbound call without its row changing.

- **51 files** make an outbound call. Members are not paid by this code: an admin sends the money and the code records it. The one on-chain write is the record of a withdrawal, and it is claimed first and sent outside any transaction.
- **12 rows have no repeat guard** ("no key"): a repeat sends a second analytics event, a second message, a second uploaded file, or a second Stripe or Salt Edge session. None moves money. Each is a candidate ticket.
- **Five files make a call that can run while a database transaction is open.** The scan finds six paths into four of them, all reads the transaction waits for:
  - The withdrawal signature (`getSign`) reads recorded conversion ids from the chain inside its per-member transaction, with no timeout of its own.
  - Four withdrawal paths (`getSign`, `create`, `createBankTransfer`, `createManualWithdrawRequest`) compute the balance inside their transaction, and the balance fetches exchange rates when the cached ones are past their time (the exchange rate helper, then the Bank of Thailand or its fallback).
  - The quest outbox fetches a rate from Frankfurter inside its transaction for a conversion not in THB, with a 5 second limit.

  The fifth was found by reading the code, and it is not a read: when an exchange rate fetch fails inside one of those withdrawal transactions and no recent rates are kept, an alert email to the operators is started from inside the transaction and not waited for (`utils/helper.ts` to a hook registered by `fx/fx-rate-store.service.ts`, then the ops alert service and the email service). One alert is sent per currency per Bangkok day. If the transaction is rolled back, the email is still sent.

  A repeat of the reads is safe. The risk for the move is time: a slow answer keeps a transaction and its locks open. Postgres holds row locks for the whole transaction, so this matters more after the move than today. Each is a candidate ticket: read before the transaction, or pass the value in.

- **How the in-transaction paths are found:** `apps/api/src/audit/outbound-call-reach.ts` follows calls by name from the work of each transaction: a method of the same file, an imported function, or a method of a class named by the type written for the receiver. The first version of this inventory read only the text of the callback and reported none; a cross-review found three of these paths by hand.
- **Limits:**
  - The reach scan is a floor. It does not follow a callback kept in a variable or registered as a hook at start-up (the alert email above), a receiver with no written type, a bound or destructured method, a method of an object made in place (`new Client().send()`), a getter, or a call more than eight steps away. Apart from the hook, no production file uses these forms today.
  - The file scan knows a fixed set of clients. It does not match `net`, `undici`, `got` or `nodemailer` imports, a web socket, or a child process; none is used to reach another system in production today.
  - A file gets a row when it holds a call itself. A file that reaches another system only through a helper of another file (a new caller of the LINE push helper) has no row of its own: the helper's row covers it.
  - The page is generated. A change to it alone does not run the API tests in CI, so it can go stale until the next API change; the kill-switch page has the same limit.
