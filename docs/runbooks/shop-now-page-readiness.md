# Shop Now page readiness (#3054)

Run this before anyone sets `SHOP_NOW_PAGE_MINT_ENABLED` on `gogocash-api`.
The command only reads. It does not turn the switch on, and it has no apply
mode.

## Before you start

- A **read-only** Mongo user. Put the URI in your shell only, never in a
  ticket or chat: `read -rs MONGO_URI && export MONGO_URI`.
- Run the command from `apps/api`.

## The command

```sh
npm run check:shop-now-page-readiness
npm run check:shop-now-page-readiness -- --json
```

`--json` prints the same verdict as data. `--dry-run` changes nothing. Any
write-looking flag (`--apply`, `--write`, `--fix`, ...) is refused and the
command exits 2 without connecting.

## How to read the output

Each programme that has a saved Shop Now page is one line:

- `PASS` — the page passes the same check the offer save and the mint use.
- `FAIL —` followed by that check's reason. Clear or replace the page in
  admin, then run the command again. Do not turn the switch on while any
  line is `FAIL`.

Then three counts:

- **Members holding a saved default link** — members who already have the
  programme's ordinary link (the one Shop now uses while the switch is off).
- **Members holding an old link with no destination** — Involve links stored
  before a destination was recorded. Counted on their own, not inside the
  first number.
- **Involve quota left** — mints still available in the current 30-day window
  (or whatever `INVOLVE_MINT_QUOTA_CAP` is set to). `uncapped` means the cap
  is `0`, which is the quota service's off switch. The sentence says whether
  that remainder covers the members who would mint a new page when the switch
  goes on. A member who already holds the saved page is not counted again. A
  page that failed is not counted, because the mint will not use it. Other
  networks do not spend the Involve quota.

The verdict is its own line:

- `READY` — every saved page passed, and the quota covers those members.
  This is the line that has to be there before the switch is set.
- `NOT READY` — the lines under it are the reasons. A run with no saved page
  is `NOT READY`: there is nothing for the switch to open.

The output is counts and programme names only. It does not print member ids,
offer ids, links, tokens or secrets.

Exit `0` means the check finished (read the verdict line). Exit `1` is a
runtime error. Exit `2` is usage, a missing `MONGO_URI`, or a refused write
flag.
