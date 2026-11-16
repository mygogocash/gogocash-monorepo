# State of the PostHog deletion queue (#6645)

Read this before you run `scripts/ops/posthog-deletion-queue-state.mjs`, or when
ticket #6645 asks whether the requests to delete erased members from the
analytics provider are waiting, done or failed.

To run the drain itself by hand, see [posthog-deletion-drain.md](posthog-deletion-drain.md) (#6645 step 4b).

## What it reads and prints

It reads one collection, `posthog_person_deletions`, which holds one row per
erased member whose deletion was asked of the provider. It runs one aggregation
and writes nothing. The aggregation drops every identifying field before it
counts: no `_id`, `distinct_id`, `user_id_hash`, error text or lease token is
ever read into the process. What is printed is counts, statuses from a fixed
list and ages in whole days (rounded down). There is no per-row output and no
verbose or debug mode.

The output is a short table and the same data as one JSON block:

- `total`, and `by_status` for `pending`, `leased`, `completed`, `failed` and
  `suppressed`, plus `other` for any status outside that list (a count only).
- `waiting` (pending or leased): the count, the age in days of the oldest and
  newest `requested_at`, how many are older than 14 and than 7 days (strictly
  more), how many have a provider job (`request_sent`) and how many have none
  (`request_never_sent`), the highest `attempts` and how many have 8 or more.
- `failed`: the count and the age of the oldest `requested_at`.
- `done` (suppressed or completed): the count, `request_sent` and
  `request_never_sent`, and the age of the oldest and newest `completed_at`.
- `rows_without_requested_at`: rows with no usable request date.

An example with made-up numbers:

```json
{
  "collection": "posthog_person_deletions",
  "generated_at": "2026-11-16T03:00:00.000Z",
  "total": 120,
  "by_status": {
    "pending": 18,
    "leased": 1,
    "completed": 90,
    "failed": 3,
    "suppressed": 8,
    "other": 0
  },
  "waiting": {
    "count": 19,
    "oldest_requested_age_days": 31,
    "newest_requested_age_days": 0,
    "older_than_14_days": 12,
    "older_than_7_days": 15,
    "request_sent": 4,
    "request_never_sent": 15,
    "max_attempts": 9,
    "with_attempts_at_least_8": 5
  },
  "failed": { "count": 3, "oldest_requested_age_days": 40 },
  "done": {
    "count": 98,
    "request_sent": 90,
    "request_never_sent": 8,
    "oldest_completed_age_days": 60,
    "newest_completed_age_days": 1
  },
  "rows_without_requested_at": 0
}
```

## How to read it

- `waiting.request_never_sent` above zero together with
  `waiting.older_than_14_days` above zero: deletion requests are not reaching the
  provider.
- `waiting.request_sent` above zero with a high `oldest_requested_age_days`: the
  request was sent but the provider has not confirmed it.
- `waiting.with_attempts_at_least_8` above zero: rows have retried many times.
- `failed.count` above zero: requests that gave up.
- `done.request_never_sent` above zero: rows were closed without a request ever
  being sent to the provider.
- `by_status.other` or `rows_without_requested_at` above zero: data outside the
  schema, to be looked at separately.

## Who runs it, and how

A person runs it: the operator on the gate machine (#6306), on the founder's go
for that run. An agent never runs it against production.

Run it from the gate machine only, never from a shared or borrowed machine.

Use a connection string of a user that holds only the `read` role on that one
database (`{ role: "read", db: "<database>" }`). Never use the application's own
connection string: it can write. Better still, create a user for this run whose
role allows only `find` on `posthog_person_deletions`, and drop that user when
the run is done. This is the second line of defence: the script has no write
call, but it relies on the user being unable to write, and it prints one line to
stderr saying so. A connection string that switches off a TLS check
(`tlsInsecure`, `tlsAllowInvalidCertificates`, `tlsAllowInvalidHostnames`) is
refused. The string goes in `MONGO_URI`, never in an argument. Use the standard
`mongodb://` string that lists the hosts. A `mongodb+srv://` string is refused.
The run refuses to start unless the target is typed back from your own records:

```bash
read -rs MONGO_URI && export MONGO_URI   # paste the string, press Enter; nothing is echoed
node scripts/ops/posthog-deletion-queue-state.mjs --confirm-target=<hosts>/<database>
unset MONGO_URI
```

Never type the connection string on a command line, put it in a file in the
repo, or paste it into chat or an issue. The `--confirm-target` flag holds only
hosts and a database name. A refusal or a failure never repeats anything taken
from the connection string: it prints a fixed sentence, or the error code of a
failed run, and exits with 2 (a usage refusal) or 1 (a failure).

How the target is compared: hosts lower-cased, a trailing dot removed, the
default port 27017 made explicit, and the host list compared as a set; the
database is compared exactly. `--max-time-ms=<n>` changes the query limit
(default 20000). The read uses `readPreference=secondaryPreferred` and a client
socket timeout as a backstop.

Two things to know when reading the numbers. The read prefers a secondary, so a
row written in the last seconds may be missing. `older_than_7_days` and
`older_than_14_days` count a row once it is more than that many days old to the
millisecond, while the ages are whole days rounded down: a row 7 days and one
hour old is in `older_than_7_days` and shows an age of 7.

Paste the output on #6645. It holds no member identifier, so it is safe to paste.

## When this tool ends

It is a one-off for step 1 of #6645. It is retired with that ticket.
