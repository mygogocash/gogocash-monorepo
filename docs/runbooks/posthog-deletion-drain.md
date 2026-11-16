# Run the PostHog deletion drain by hand (#6645)

Read this before you run `apps/api/scripts/posthog-deletion-drain.ts`, or when
the daily report says to run the privacy deletion drain.

## What it is for

When a member is erased, one row in `posthog_person_deletions` tracks the
deletion of that member's person and events at the analytics provider (PostHog).
The drain moves each row along: it asks the provider to delete, then checks the
provider's own status rows until they say the deletion completed.

The provider's personal API key must never be stored on the hosting platform:
not in a variable, not in a file, not in an argument, not in a log. So in
production nothing runs the drain by itself. A person runs this command by
hand, inside the worker's container, and gives it the key for that one run.

The command has three modes. Each production step needs the owner's go:

| Mode            | What it does                                                                                            | Read or write                                      |
| --------------- | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `status`        | prints the queue's numbers                                                                              | read                                               |
| `rearm --apply` | sends the rows the old code ended without a check back to `pending`                                     | write to the queue's rows, no call to the provider |
| `run --apply`   | claims due rows and advances them at the provider: asks it to delete erased members' persons and events | calls the provider                                 |

Every mode is a dry run unless `--apply` and `--confirm-target=<hosts>/<database>`
are both given and the target equals the one parsed from `MONGO_URI`.
`status` never writes and refuses `--apply`. The command takes no scheduler lock
and reads no cron switch: two drains at once are safe, because every claim is a
lease on the row.

Output is counts and fixed labels only. It never prints a row id, a member id, a
hash, a person UUID, the key, the connection string's user or password, or any
error text from the provider or the database. Anything it prints is safe to
paste on #6645.

## Who runs it

A person runs it: the operator on the gate machine (#6306), on the owner's go
for each production step. An agent never runs it against production.

The owner gives the go in words, per step: "status", "rearm apply", "run apply".

## The key

The owner creates a personal API key at the provider:

- for the one project only, with the scopes `person:read` and `person:write`;
- if the provider offers an expiry, set the shortest;
- kept in the owner's password manager, never on the hosting platform and never
  in a file on the operator's machine.

The key reaches the command through standard input and nowhere else. It is
typed at a hidden prompt on the operator's machine, held in one shell variable
for one command, and piped in, but only after the check below has passed. After
the run the terminal's scrollback holds nothing of it, because the command never
prints it. A terminal, though, echoes what arrives on it before the command has
switched the echo off. So whether the key may be piped depends on the check in
"Before anything" below. Nobody pastes terminal output onto a ticket without
reading it first.

The command sends the key only to `https://us.posthog.com` or
`https://eu.posthog.com`. It reads the host from `POSTHOG_HOST` the way the
drain does (an unset variable, or the ingestion hosts `https://us.i.posthog.com`
and `https://eu.i.posthog.com`, give the first two) and prints it as the
`provider host:` line, next to the target. Any other host refuses `run --apply`
before the key is read. No flag or variable loosens this.

The command refuses to start `run --apply` if `POSTHOG_PERSONAL_API_KEY` is
present in the environment, even empty: a stored key breaks the rule above. It
also refuses any `--key`-like argument. If it refuses for the variable, remove
the variable from the worker service first (the owner decides when).

## The lines

Fill in the service. `P` is the Railway project id, as in the hand-off skill.
`<project id>` is the provider's project number; it is not a secret.

```bash
P=9b10473a-2831-4115-a69d-091e41f0511f   # Railway project GoGoCash
S=<worker service>                        # the service that runs the worker
E=preview                                 # then production, on the owner's go
D="cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/posthog-deletion-drain.ts"
```

### Before anything: does standard input pass through? (NOT verified)

It is NOT verified that `railway ssh` passes standard input through to the
command it starts, and it is not known whether `railway ssh` attaches a
terminal. Run this harmless line on the preview environment first:

```bash
printf x | railway ssh -p "$P" -s "$S" -e preview "wc -c"
```

The piped lines below are allowed ONLY if this printed exactly `1` and nothing
else: no `x` on a line of its own, nothing before the `1`, and the line returned
by itself.

The check holds for the environment and the service it was run against. Before
the piped line is used on production, run the same harmless line once with
`-e production` and the production service: it sends one letter and no key.

If the `x` is echoed back, or the line does not return, press Ctrl-C and use the
fallback. Do not run the piped lines: if `railway ssh` attaches a terminal, bytes
that arrive before the command switches the echo off are printed, and a piped key
would be printed on your screen and held in its scrollback.

The fallback is an interactive session. Run the command in it with no pipe. Its
standard input is then a terminal, and the command asks for the key at its own
hidden prompt. WAIT for the prompt line `Personal API key (nothing is shown as
you type):` before you type or paste anything: anything typed earlier is echoed.

```bash
railway ssh -p "$P" -s "$S" -e production      # interactive session
cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/posthog-deletion-drain.ts run --apply --project=<project id> --confirm-target=<hosts>/<database>
# wait for the prompt line, then type or paste the key and press Enter; then:
exit
```

### 1. Status (a read)

```bash
railway ssh -p "$P" -s "$S" -e "$E" "$D status"
```

The first line is the target. Take `<hosts>/<database>` from it for the steps
below. Do not type it from memory.

### 2. Re-arm (a write to the queue's rows)

Dry run first, then apply, then the dry run again:

```bash
railway ssh -p "$P" -s "$S" -e "$E" "$D rearm"
railway ssh -p "$P" -s "$S" -e "$E" "$D rearm --apply --confirm-target=<hosts>/<database>"
railway ssh -p "$P" -s "$S" -e "$E" "$D rearm"
```

The second dry run must print `would re-arm: failed 0, closed unchecked 0`.

### 3. Run (calls the provider)

Dry run first. It reads no key:

```bash
railway ssh -p "$P" -s "$S" -e "$E" "$D run --project=<project id>"
```

Then apply, with the hidden prompt. Use this piped line only after the check in
"Before anything" printed exactly `1`; otherwise use the interactive fallback. `read -rs` shows nothing as you type, and
`printf` is a shell built-in, so the key is in no process argument:

```bash
read -rs KEY; printf '%s' "$KEY" | railway ssh -p "$P" -s "$S" -e "$E" "$D run --apply --project=<project id> --confirm-target=<hosts>/<database>"; unset KEY
```

Add `--max=<n>` to limit the claims (default 25, never more than 500). Then the
status again:

```bash
railway ssh -p "$P" -s "$S" -e "$E" "$D status"
```

Paste each output on #6645. Do not paste the line with the key prompt, and do
not type the key anywhere else.

Exit code: 0 when everything asked was done. 2 when a refusal stopped it before
anything ran. 1 when any claim ended as `error`, or a call failed (the run still
finishes and prints its counts).

## What the output looks like

Numbers below are made up.

`status`:

```text
target: mongo.railway.internal:27017/gogocash
mode: status (dry run, read only)
queue
  waiting: 19
    oldest requested at: 2026-10-20T03:00:00.000Z
    older than 14 days: 12
    with errors: 2
    asked: 4
    not asked: 15
    no request date: 0
  closed proven: 90
  closed no person found: 3
  closed person gone, events unchecked: 2
  closed unchecked: 6
  failed: 3
  other: 0
rearmable now
  failed: 3
  closed unchecked: 6
```

`waiting` rows are `pending` or `leased`. `asked` rows have had a request sent
to the provider. Only `closed proven` is a proof that the provider completed the
deletion. `rearmable now` is what `rearm --apply` would take.

`rearm` (dry run, then apply):

```text
target: mongo.railway.internal:27017/gogocash
mode: rearm (dry run)
would re-arm: failed 3, closed unchecked 6
dry run: nothing was written. Add --apply and --confirm-target to re-arm.
```

```text
target: mongo.railway.internal:27017/gogocash
mode: rearm (apply)
re-armed: failed 3, closed unchecked 6
queue after
  ...the same block as status...
rearmable now
  failed: 0
  closed unchecked: 0
```

`run` (dry run, then apply):

```text
target: mongo.railway.internal:27017/gogocash
provider host: https://us.posthog.com
mode: run (dry run)
waiting: 19
would claim at most 25 time(s). No key is read in a dry run.
dry run: nothing was claimed. Add --apply and --confirm-target to run.
```

```text
target: mongo.railway.internal:27017/gogocash
provider host: https://us.posthog.com
mode: run (apply)
claims made: 5
  asked: 2
  waiting: 1
  proven: 1
  closed no person found: 0
  closed person gone, events unchecked: 0
  lost: 0
  error: 1
    error class http_5xx: 1
stopped: no row was due
queue after
  ...the same block as status, without the rearmable lines...
```

`stopped` says why the run ended: `no row was due`, `reached --max <n>`, `repeated
provider refusals` or `a claim raised an error (no detail is printed)`.

A refusal prints the target, the mode, and one `refused:` line, for example
`refused: apply requires --confirm-target=<hosts>/<database>.`

### The refusals of `run --apply`

Each stops before the key is read, prints one `refused:` line and exits 2. The
host line is printed first, so you can see what the command saw.

The host is not one of the two the key may go to (a host is not a secret, so it
is printed). Ask the owner who changed `POSTHOG_HOST`; do not run again until it
is fixed:

```text
target: mongo.railway.internal:27017/gogocash
provider host: https://attacker.example
mode: run (apply)
refused: POSTHOG_HOST resolves to https://attacker.example, which is not https://us.posthog.com or https://eu.posthog.com. The key is sent to that host, so it is not read.
```

Other host refusals: `POSTHOG_HOST is set but empty` (unset it or name the
host), and `POSTHOG_HOST in the environment handed to the command differs from
the process environment the drain reads` (a developer matter, #6645).

The key holds a character that is not printable ASCII (a stray letter, a control
character, a tab). The key is not printed. Copy it again from the password
manager:

```text
refused: the key holds a character outside printable ASCII, so it is not a key.
```

Also `refused: the key is empty.` and `refused: POSTHOG_PERSONAL_API_KEY is set in
the environment.` (see "The key").

### Repeated refusals by the provider

A wrong, expired or cut-short key makes every claim end as `http_4xx` or
`http_429`, and every claim would push one more row's retry wait out. So the run
stops after 3 claims in a row that end that way, prints `stopped: repeated
provider refusals` and exits 1. Any other outcome in between resets the count.
Do not run again until the owner has checked the key, its scopes and the project:

```text
claims made: 3
  ...
  error: 3
    error class http_4xx: 3
stopped: repeated provider refusals
```

### What each outcome means

- `asked`: a deletion request was sent and the provider's answer recorded.
- `waiting`: nothing was asked this time; the provider still works on a request,
  or the row only waits for its next check.
- `proven`: the provider's own status rows say the deletion completed. The only
  proof.
- `closed no person found`: twice, a day apart, the provider had no person for
  this member. Closed without a proof: events not tied to a person were not checked.
- `closed person gone, events unchecked`: the person is gone at the provider, but
  the deletion of the events could not be confirmed. Closed without a proof.
- `lost`: another drain took the row meanwhile; nothing more was done with it.
- `error`: the claim failed and the row was set to retry later. Counted by class.

### What each error class means, and what to do

A row is never given up on. After an error it is retried with a doubling wait
(30 seconds, up to 6 hours), so a run straight after may find `no row was due`.
`error_count` and the error on the row keep it visible in the daily report.

- `http_4xx`: the provider refused. Usually the key is wrong, expired or lacks
  `person:read` or `person:write`, or the project id is wrong. Ask the owner to
  check the key and project, then run again.
- `http_429`: the provider's rate limit. Wait, then run again with a smaller `--max`.
- `http_5xx`: the provider failed. Run again later.
- `timeout`: no answer within 5 seconds. Run again.
- `redirect`: the provider answered with a redirect. The command never follows
  one, because the key travels in a header and would go to the new address. The
  row is set to retry like any other error, and nothing about the address is
  stored or printed. Check that `POSTHOG_HOST` is the provider's real host (a
  proxy or an old address redirects), then run again. If it repeats, send it to
  a developer (#6645).
- `unexpected_answer`: the provider's answer was not the shape the code reads.
  If it repeats, send it to a developer (#6645).
- `deletion_errors`: the provider accepted the request but reported errors. Send
  it to a developer (#6645).
- `store`: a database call failed. Check the database, then run again.
- `other`: not one of the above. Send it to a developer (#6645).

## When to run again

A request asked today is proven only after the provider's weekend batch, which
can finish one to two weeks after the request. So:

- Run once now: it asks for every row not yet asked and retries the rows with an
  error.
- Run once more after the weekend, to collect the answer for the rows already
  asked. A run in between gains nothing for them.

The daily report says which: rows not yet asked, or with an error, say to run
the drain now; rows asked and waiting for the provider say to run it once after
the weekend. A row older than 14 days is a PDPA SLA breach, the limit in the
operating document.

## Preview first

Run the same three steps on preview (`E=preview`) before production: `status`,
then `rearm` (dry run, apply, dry run), then `run` (dry run, apply), then
`status`. Preview's database may hold no rows. Then the run proves only the
command path (arguments, target check, key through standard input, the
connection), and nothing about the provider. Say so when you report it.

## What is not verified

- That `railway ssh` passes standard input through to the command. Run the
  one-line check above on preview; use the interactive fallback when it fails.
- That the provider offers an expiry for personal API keys. If it does, set the
  shortest.
- That the provider's endpoints behave in production as the stand-in in the tests
  does: the tests run on 127.0.0.1 only.

## When this tool ends

It is the by-hand drain for #6645, step 4b. It is retired with that ticket.
