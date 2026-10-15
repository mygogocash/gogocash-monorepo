# @gogocash/edge-kit

Shared building blocks for the GoGoCash Cloudflare Workers ([approved migration program](../../docs/migration/approved-program.md), P1).

## Redaction (P1 item 7)

Workers that see secret URLs keep traces off. A URL that must be recorded in a log, a trace or an error report goes through `redactUrl` first.

| Export | What it does |
| --- | --- |
| `sanitiseLogUrl(url)` | `apps/api/src/common/sanitise-log-url.ts`, byte for byte. Every query value becomes `[redacted]` and names are kept. The Involve postback authenticates with `?token=`, and a denylist of names would fail silently the next time a secret arrives under a new name. |
| `redactUrl(url)` | `sanitiseLogUrl`, then any Telegram bot token in a path (`/bot<id>:<secret>`, with the colon literal or `%3A`) becomes `/bot[redacted]`. |

**Proof:** `test/redact.spec.ts` plants a fresh canary token in every place a secret can sit:
- query values: raw, percent-encoded, base64, repeated, behind `Bearer `, before a fragment
- Telegram bot paths: absolute and relative, with a literal or encoded colon, upper case

It then runs the program's **W0 canary-token scan** (`scripts/migration/lib/canary-scan.mjs`) over the output. The scan finds nothing in the redacted file, and finds the token in a control file. Three deliberate bugs each fail it: an unhandled encoded colon, no bot redaction, and query values kept. The port is also compared with the API's own `sanitiseLogUrl` on a corpus.

**Parity fuzz:** the same spec runs a seeded fuzz (mulberry32, seeds 1, 7, 42 and 0xc0ffee, 5,000 URLs each) against the API's `sanitiseLogUrl`. Every URL must agree. Three planted slips (the last `?` instead of the first, a bare `?` for an empty query, and `;` as a pair separator) must each be caught, which shows the corpus has the power to see them. `redactUrl` equals `sanitiseLogUrl` off bot paths and is idempotent.

**Consumers:** the Workers take the sanitiser from here and keep no copy. `packages/workers-kernel/src/http/url.ts` re-exports both functions, `src/admin/envelope.ts` imports `sanitiseLogUrl`, the admin-api deny line uses `redactUrl`, and the gateway's `infra/cloudflare/gateway/brakes.mjs` imports `sanitiseLogUrl` for its brake envelope. Changes here re-run the gateway's tests in the delivery job and in pre-push.

**No-fork guards:** each guard fails if a Worker source in its scope splits a query on `=` or writes `=[redacted]` itself, and each runs in the CI job whose path filter covers what it scans.
- `test/redact.spec.ts` scans `apps/admin-api/src`, `apps/customer-api/src`, `packages/admin-mcp/src` and `packages/workers-kernel/src`. It runs in the packages job.
- `infra/cloudflare/gateway/brakes.test.mjs` scans `infra/cloudflare`. It runs in the delivery job.

Not scanned: `apps/app/edge`, `apps/admin/synthetic-api` and `apps/admin` (OpenNext). None of them writes a URL to a log line or an envelope today. A Worker that starts doing so imports this package, and its scan joins the job that its own sources trigger.

**Known limit, shared with the API:** a secret sent as a bare query **name** (`?<secret>`) is kept, because names are kept. Never put a secret in a parameter name.
