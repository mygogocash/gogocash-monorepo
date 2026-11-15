# Cloudflare container tests (#6354, S0.20)

Three tests for retiring Railway later: the round trip from a Cloudflare
container to Neon, whether a container stays up for 72 hours, and whether the
API and the worker fit in 1 GiB or 4 GiB. One Worker, one Durable Object, one
container. Not part of the product; nothing in `apps/` or `packages/` imports
it. Results go in [RESULTS.md](RESULTS.md) and the S0.20 section of
[the evidence file](../../docs/migration/stage-0-evidence.md).

| File | What it is |
| --- | --- |
| `wrangler.jsonc` | The Worker, two cron triggers, one container (`basic`, Asia-Pacific only, one instance), the Durable Object that owns it |
| `src/worker.js` | The Worker and the `ProbeContainer` Durable Object |
| `src/logic.js` | Schedules, probe targets, routes, and how beats and probe runs are counted (no Cloudflare runtime) |
| `container/Dockerfile`, `container/server.mjs` | The container: the API's pinned Node image, built-ins only, a heartbeat and the #6339 probe |
| `copy-probe.mjs` | Copies `scripts/migration/neon-tcp-probe.mjs` into `container/` (ignored by git) and prints its SHA-256 |
| `test/*.test.mjs` | `npm test` (45 tests, no account, no network beyond 127.0.0.1). `test/worker.test.mjs` runs `src/worker.js` with the runtime replaced by `test/fakes.mjs` (SQLite from `node:sqlite`, a fake container) |

## How it works

- **Every minute** (`* * * * *`) the Durable Object starts the container if it is
  not running and asks it for `/heartbeat`. It stores the minute, the boot id and
  start time of the process that answered, where Cloudflare placed it
  (`CLOUDFLARE_LOCATION`, `CLOUDFLARE_REGION`, `CLOUDFLARE_COUNTRY_A2`), and the
  memory the process sees. A restart is a change of boot id between two answered
  beats. A missed minute has no answered beat: either no row (the trigger or the
  Durable Object did not run) or a failed one (the container did not answer).
- **After each new boot, and every six hours** (`0 */6 * * *`), the container runs
  the #6339 probe, byte for byte (SHA-256 `a8794f4a…5064204`, the S0.2a file),
  against the pooled and direct Neon hosts on port 5432: 300 TCP connects, the
  first 20 not counted. Results are stored as `pooled` and `direct`; the host
  names are given at deploy time with `--var` and are never returned. A target
  that errors (a DNS failure, for example) is counted in its label's `errors`
  and makes its run a failed run; it does not blank the numbers of good runs.
- **One probe at a time.** A probe asked for while one runs (a boot probe takes
  about 32 s at 3.5 ms, longer from further away) is skipped and leaves no row;
  so is one the container refuses with 409 because a probe is still running
  there after the Durable Object restarted.
- **Every request to the container has a deadline** (45 s for a heartbeat, 5 min
  for a probe). The deadline aborts a request that is already running: the fetch
  gets the signal, and a race ends the wait even if the fetch ignores it.
- **END_AT** (an ISO time ending in `Z` or a `±hh:mm` offset, given at deploy
  time with `--var`, at most seven days ahead): after it, a beat stops the container and starts nothing, so a missed
  delete stops the container bill. Without a valid END_AT nothing starts and each
  beat records why.
- **`GET /results`** (optionally `?from=…&to=…`, ISO times or milliseconds),
  **`/results/beats`** and **`/results/probes`** read what is stored. They never
  start the container or run a probe; everything else is 404 or 405. `to` is cut
  at the last whole minute, so a checkpoint before the window ends shows only
  the minutes that have passed. They share one rate limit (below).
- **No credential anywhere.** The container receives no variable from the Worker
  (only the runtime's own), logs in to nothing and sends nothing after a TCP
  connect. `test/config.test.mjs` fails on a connection string, a database URL
  variable or a variable passed to `start()`.

## What the configuration relies on (Cloudflare docs, read 15 Nov 2026)

- **Scheduling policy: `default`.** Placement constraints exist only there.
  [Wrangler configuration, Containers](https://developers.cloudflare.com/workers/wrangler/configuration/#containers):
  "A `durable_object` entry accepts only the following options. Wrangler rejects
  every other Container application field for this policy, including `image`,
  `instance_type`, `max_instances`, rollout settings, and placement constraints."
  The cost: [Scheduling Policies](https://developers.cloudflare.com/containers/configuration/scheduling-policy/)
  (updated 4 Nov 2026): "The `default` scheduling policy is deprecated." and
  "The `durable_object` scheduling policy is in public beta." So a container
  restricted to Asia-Pacific today needs the deprecated policy. That is a finding
  for D8, recorded in RESULTS.md.
- **`instance_type: "basic"`** is 1/4 vCPU, 1 GiB, 4 GB disk
  ([Limits and Instance Types](https://developers.cloudflare.com/containers/platform/limits/),
  updated 12 Nov 2026). The wrangler reference lists `"lite"`, `"basic"`,
  `"standard-1"` … `"standard-4"` for the `default` policy.
- **`constraints.regions: ["APAC"]`**: [Placement](https://developers.cloudflare.com/containers/concepts/placement/)
  (updated 1 Oct 2026), "Use the `regions` constraint to limit container placement
  to specific geographic areas", with `APAC` = Asia Pacific. A region, not a city.
- **`max_instances: 1`**: "The maximum number of concurrent container instances"
  (wrangler reference). One Durable Object name (`s0-20`) means one instance.
- **`exports` with `"storage": "sqlite"`** and the binding: [Wrangler configuration for Containers](https://developers.cloudflare.com/containers/configuration/wrangler/)
  (updated 12 Oct 2026), "A new Container application requires a Container
  definition, a Durable Object binding, and a Durable Object class export", and
  "Do not configure `exports` and `migrations` together."
- **The Durable Object Container API** instead of the `Container` class package:
  [Durable Object Container API](https://developers.cloudflare.com/containers/api/durable-object-container/)
  (updated 9 Nov 2026). "With the `default` scheduling policy, call
  `container.start()` without options"; options are "optional for applications
  that use the `default` scheduling policy", and `enableInternet` is "Required
  when you pass `options`" (the probe needs outbound TCP). `start()` "returns
  before the container is ready to accept requests", hence the retry loop on
  `getTcpPort(8080).fetch()`. No npm runtime dependency.
- **`setInactivityTimeout(15 minutes)`** after each start and in the constructor:
  "Without a timeout, Cloudflare stops the container shortly after the Durable
  Object becomes inactive" and "A Durable Object that restarts, for example after
  a deploy, starts without one. Set the timeout after `start()`, and set it again
  in the constructor when the container is already running." Maximum 6 hours.
  Fifteen minutes means a few missed beats do not stop the container; the
  staying-up test then measures Cloudflare's stops, not our own idle stop.
- **Location variables**: [Environment Variables](https://developers.cloudflare.com/containers/configuration/environment-variables/)
  (updated 9 Nov 2026), "`CLOUDFLARE_LOCATION` - a name of a location the
  container is placed in", "`CLOUDFLARE_REGION` - a region name",
  "`CLOUDFLARE_COUNTRY_A2`". `wrangler containers instances <APP_ID>` also prints
  each instance's location.
- **Why a container may restart**: [FAQ](https://developers.cloudflare.com/containers/faq/)
  (updated 9 Nov 2026), "a host server restart happens on an irregular cadence.
  Cloudflare does not guarantee that any container instance will run for a set
  period." The platform "Sends `SIGTERM` to the main process … Waits up to 15
  minutes … Sends `SIGKILL`". The server logs one `sigterm` line, so a platform
  stop shows in the container logs. Also "If you run out of memory, your
  instance will throw an Out of Memory (OOM) error and will be restarted.
  Containers do not use swap memory."
- **Placement after a restart**: [Lifecycle of a Container](https://developers.cloudflare.com/containers/concepts/architecture/),
  "once that container instance stops and restarts, future requests could be
  routed to a *different* location", which is why a probe runs after every boot.
- **Cron triggers**: [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/),
  `triggers.crons`, five-field expressions, UTC; "may take several minutes (up to
  15 minutes) to propagate … Scheduled invocations can be missed until
  propagation completes". The 72-hour window therefore starts at the first whole
  hour after the first beat. `controller.cron` tells the two schedules apart
  ([scheduled handler](https://developers.cloudflare.com/workers/runtime-apis/handlers/scheduled/)).
  Paid limits: 30 s CPU and 15 min wall time per cron invocation
  ([Workers limits](https://developers.cloudflare.com/workers/platform/limits/)).
- **`getByName("s0-20", { locationHint: "apac-se" })`**: [Namespace API](https://developers.cloudflare.com/durable-objects/api/namespace/)
  (`getByName` takes "the same keys as the options for `get`, including
  `locationHint`") and [Data location](https://developers.cloudflare.com/durable-objects/reference/data-location/)
  (`apac-se` = Southeast Asia-Pacific; "Hints are a best effort and not a
  guarantee"). Neon is in AWS `ap-southeast-1`. The container start request comes
  from the Durable Object, so the hint steers where in APAC the container starts,
  without any guarantee.
- **SQLite storage**: `ctx.storage.sql.exec(query, ...bindings)` with
  `.toArray()` and `.one()` ([SQLite storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)).
- **Logs**: `observability.enabled: true` at the root also applies to the
  container ([FAQ](https://developers.cloudflare.com/containers/faq/)); retained
  seven days. Not needed for the measurements, which come from `/results`.
- **`ratelimits`** ([Rate Limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/),
  updated 12 Nov 2026; "You must use version 4.36.0 or later of the Wrangler
  CLI"): `namespace_id` "A string containing a positive integer that uniquely
  defines this rate limiting namespace within your Cloudflare account" (`6354`),
  `simple.limit` 30 and `simple.period` 60 ("Must be either `10` or `60`"). One
  shared key, `results`: the readers are the phase 2 commands, not users. The
  limit is approximate and per location ("Rate limits are approximate and apply
  separately in each Cloudflare location"). `wrangler deploy --dry-run` lists
  the binding as `env.RESULTS_LIMITER (30 requests/60s)`.
- **What the public address risks.** It returns beat times, boot ids,
  locations and probe numbers under labels: no host name, no credential. A
  request over the limit gets 429 before the Durable Object is called, so
  abuse costs Worker requests only: Workers Paid includes 10 million a month,
  then 0.30 USD per million ([Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/),
  updated 13 Nov 2026). Accepted for a 72-hour test; the address is deleted
  with the Worker.

## Proven locally (no account, no login)

- `npm test`: 45 of 45 pass, also with `TZ=UTC` (see the PR for the red runs
  before the code).
- `npm run deploy:dry-run` (`wrangler deploy --dry-run`) with no Cloudflare
  variable set: the bundle builds (17.56 KiB), the image builds from
  `container/Dockerfile` (Docker is needed even in dry-run mode), the Durable
  Object, the rate limit and the container listed.
- On the first version (before the review fixes, no END_AT, no rate limit):
  `wrangler dev --local` with Docker (colima), hosts set to `localhost` so the
  probe connects to nothing outside: the first beat started the container and
  ran the boot probe (280 refused connects per label, no host in the output); a
  beat two minutes later found the same boot and counted one missed minute;
  after `docker kill --signal SIGTERM` the container logged `sigterm`, the next
  beat started a new boot, and `/results` counted one restart and a second boot
  probe; the six-hour cron ran a probe; `/` gave 404, `POST /results` 405,
  `?from=yesterday` 400. Local runs report `loc01`/`REGN`/`XX` as the location.
  The review fixes are covered by `test/worker.test.mjs`, not by a second local
  container run.

## Phase 2: the token (Fronk creates it; the builder never sees the value)

**It cannot be limited to this one Worker.** An API token policy takes only
three resource types: "API token policies support three resource types: `User`,
`Account`, and `Zone`" ([Create tokens via API](https://developers.cloudflare.com/fundamentals/api/how-to/create-via-api/),
updated 28 Sep 2026), and "Include a single account or all accounts". The
resource-scoped roles that exist are member roles, in beta, and none is for
Workers or Containers ([Roles](https://developers.cloudflare.com/fundamentals/manage-members/roles/#resource-scoped-roles),
updated 12 Oct 2026). So the token can touch every Worker and every container
application in the account, including the deployed `gogocash-admin-mcp` Worker.
The limits that are possible: one account, an expiry, and the client IP.

**Fronk's decision** (15 Nov 2026, #6354 comment 6887199030): "Account token,
restricted". The token is limited to the GoGoCash account, has only the two
permissions below, expires, is IP-filtered to the Mac Studio, is made in the
dashboard only after this PR's fresh review passes, lives in an owner-only
file, is never printed, and is deleted after the container application, the
Worker and the image are deleted.

The record names it a token of Fronk's profile limited to the account (My
Profile > API Tokens > Create Token > Create Custom Token, Account resources:
Include the GoGoCash account). That is the safe kind here: Containers is not in
the compatibility matrix of account-owned tokens ([Account API tokens](https://developers.cloudflare.com/fundamentals/api/get-started/account-owned-tokens/#compatibility-matrix),
updated 23 Oct 2026). If an account-owned token (Manage Account > Account API
tokens) is made instead, step 0 below (`wrangler containers list`) shows
whether it works for Containers before anything is created.

| Policy | Permission | Why |
| --- | --- | --- |
| Account (the GoGoCash account only) | **Workers Scripts: Edit** | Upload the Worker and its Durable Object class, set the two cron triggers, turn on the workers.dev address, delete the Worker. The API reference lists `Workers Scripts Write` as the accepted permission for [script upload](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/methods/update/), [cron schedules](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/schedules/methods/update/), [the workers.dev subdomain](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/subdomain/methods/create/) and [script delete](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/methods/delete/); [Durable Object namespace list](https://developers.cloudflare.com/api/resources/durable_objects/subresources/namespaces/methods/list/) accepts Read or Write. |
| Account (the GoGoCash account only) | **Containers: Edit** | Create the container application, push the image to the Cloudflare registry, list instances, delete the application and the image. "Containers Edit: Grants write access to Containers" ([permissions](https://developers.cloudflare.com/fundamentals/api/reference/permissions/), updated 30 Oct 2026); the API reference names it `Workers Containers Write` for [application delete](https://developers.cloudflare.com/api/resources/containers/subresources/applications/methods/delete/) and Write or Read for [instance list](https://developers.cloudflare.com/api/resources/containers/subresources/applications/subresources/instances/methods/list/). Wrangler 4.158.0 sends every container call, registry credentials included, to `/accounts/{id}/containers/…` (`getAPIUrl` in `node_modules/wrangler/wrangler-dist/cli.js`). |
| Optional, Account | Workers Tail: Read | Only for `wrangler tail` while debugging. The measurements come from `/results` over HTTPS with no token. |

Not needed when `CLOUDFLARE_ACCOUNT_ID` is set: Account Settings Read, User
Details Read and Memberships Read, which the "Edit Cloudflare Workers" template
adds. Wrangler reads `/accounts` and `/memberships` only to find the account id
("You can also skip this account check by … setting the value of
CLOUDFLARE_ACCOUNT_ID", wrangler 4.158.0). Not Cloudchamber: wrangler uses the
`cloudchamber` API only for `wrangler cloudchamber` commands.

Restrictions ([Restrict tokens](https://developers.cloudflare.com/fundamentals/api/how-to/restrict-tokens/)):
**TTL** end date = **the UTC date of the deploy + 5** ("Dates selected are
defined as 00:00 UTC of that day", so the token lives at least four full days
after the deploy: the 76 hours to END_AT, plus a day for the delete), and
**Client IP Address Filtering** "Is in" the Mac Studio's public IP. The token
arrives through the secret dialog into a file with mode 600, never on a command
line, never in chat.

The rate-limit binding is part of the Worker upload, so no third permission is
expected for it (not verified until the deploy).

## Phase 2: the commands (gate machine, after the token exists)

```sh
cd spikes/cf-container-tests
npm ci --ignore-scripts --no-audit --no-fund
colima start                                   # wrangler builds the image with Docker
export CLOUDFLARE_ACCOUNT_ID=<account id>      # not a secret
set +x; read -r CLOUDFLARE_API_TOKEN < <token file>; export CLOUDFLARE_API_TOKEN

# 0. Checks before anything is created
npx wrangler containers list                   # expect no application: proves the token and that nothing else is there
node copy-probe.mjs                            # sha256 must be a8794f4acd67ccc7218f404021ef01e598ddabae97bf4ed83823a698d5064204

# 1. Deploy (host names from #6339, host part only). END_AT = now + 76 hours:
#    the window starts at most about 75 minutes after the deploy (cron
#    propagation, then the next whole hour) and lasts 72 hours.
END_AT=$(node -e 'console.log(new Date(Date.now() + 76 * 3600e3).toISOString())'); echo "END_AT=$END_AT"
npx wrangler deploy --var PROBE_POOLED_HOST:<pooled host> --var PROBE_DIRECT_HOST:<direct host> --var END_AT:"$END_AT"
#    note the workers.dev URL it prints as $URL, and the deploy time
npx wrangler containers list                   # note the application id as $APP
```

After END_AT the container stops even if the delete below is missed; the
Worker's cron keeps calling the Durable Object once a minute until the Worker
is deleted (requests within the plan's included ones).

If the account has no workers.dev subdomain yet, wrangler asks "Would you like
to register a workers.dev subdomain now?" (a non-interactive run stops there);
answer in the terminal.

**Measurements over 72 hours.** Save every output in the session folder outside
the repo.

```sh
# Within 20 minutes of the deploy: the first beat and the boot probe
curl -s "$URL/results" | tee <session>/s0-20-first.json
npx wrangler containers instances "$APP" --json      # Cloudflare's own location for the instance
# The window: from the first whole hour after the first beat ($FROM, ISO) to $FROM + 72 h - 1 min ($TO)
# Every 24 hours, a checkpoint ($TO is cut at the last whole minute, so only passed minutes count)
curl -s "$URL/results?from=$FROM&to=$TO" > <session>/s0-20-<n>h.json
# At $TO + 1 minute: the three results
curl -s "$URL/results?from=$FROM&to=$TO" > <session>/s0-20-results.json
curl -s "$URL/results/beats"  > <session>/s0-20-beats.json
curl -s "$URL/results/probes" > <session>/s0-20-probes.json
npx wrangler containers instances "$APP" --json > <session>/s0-20-instances.json
```

1. Round trip: `probes.by_label.pooled` and `.direct` (p50 spread, worst p95,
   maximum) and `probes.locations`.
2. Staying up: `beats.restarts`, `beats.missed` (`no_row` and `failed`),
   `beats.boots` (each boot's location and lifetime).
3. Memory fit: S0.1's reading of the highest memory the API and the worker used
   last month, against 1 GiB and 4 GiB. Not in the evidence file yet (S0.1 is
   Fronk's step); without it this result stays pending.

**Delete, in this order** (`wrangler delete` alone leaves the container
running: in a non-interactive shell it only warns "Delete … with: wrangler
containers delete <id>", wrangler 4.158.0):

```sh
npx wrangler containers delete "$APP"          # the application and its instances
npx wrangler delete --force                    # the Worker (name from wrangler.jsonc), its triggers and workers.dev address
npx wrangler containers images list            # note the cf-container-tests-s0-20-probecontainer tag
npx wrangler containers images delete cf-container-tests-s0-20-probecontainer:<tag>
npx wrangler containers list; npx wrangler containers images list   # both without this test
curl -s -o /dev/null -w '%{http_code}\n' "$URL/results"             # no longer 200
unset CLOUDFLARE_API_TOKEN; rm <token file>; colima stop
```

Then Fronk deletes the token (My Profile > API Tokens, or Manage Account >
Account API tokens if it was made there) and the builder records the deletion
and the revocation on #6354.

## Cost

[Pricing](https://developers.cloudflare.com/containers/platform/pricing/):
memory and disk are billed at the provisioned size while the instance runs, CPU
on active use, with 25 GiB-hours of memory, 200 GB-hours of disk and 375
vCPU-minutes included in Workers Paid each month. For 72 hours of `basic`:
memory (72 − 25) GiB-h × 3,600 × 0.0000025 = 0.42 USD; disk (288 − 200) GB-h ×
3,600 × 0.00000007 = 0.02 USD; CPU between 0 (idle) and 0.85 USD (a full quarter
vCPU for 72 hours). About 0.45 to 1.30 USD, within the Plan's "about 2 USD".
The 4,320 cron runs and Durable Object requests are within the plan's included
requests. END_AT caps the container part if the delete is late.

## Not verified

- That the deprecated `default` policy still creates a new application on this
  account. The docs call it deprecated, not removed; `wrangler deploy --dry-run`
  validates the configuration but does not call the API.
- That a workers.dev subdomain exists on the account.
- That deleting the Worker removes its Durable Object namespace and stored rows
  (the rows hold beat times, boot ids and probe numbers, no credential).
- The registry-credentials endpoint lists no accepted permission in the API
  reference; Containers Edit is taken to cover it because wrangler's login asks
  only `containers:write` for every container command.
- Anything about the `durable_object` policy: this test does not run it.
- That the Containers runtime's `getTcpPort().fetch()` honours an abort signal.
  The deadline holds either way: the Durable Object stops waiting through a
  race, though an ignored request may run on in the container.
- That `destroy()` after END_AT stops billing at once; the docs say charges stop
  "after the container instance goes to sleep".
