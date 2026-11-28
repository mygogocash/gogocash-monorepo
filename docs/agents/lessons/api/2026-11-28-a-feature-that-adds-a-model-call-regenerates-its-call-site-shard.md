# A feature PR that adds a model call regenerates that file's call-site shard

- Lesson: When a change adds a model call such as `this.users.findOne(...)` or `this.threads.find(...)` (a feature too, not only a migration Part), run the plain `npm run audit:call-sites -w gogocash-api` (no `--totals`), commit the shard it rewrites, and run `npm test -w gogocash-api -- src/audit` before the push. The pre-push gate runs only typecheck and `lint:ci` for the API, so it cannot catch a stale shard.
- Why: #7149 added two calls (`findNewestLineChat` in the thread adapter, `planLateMessengerReply` in the service) without their shards. CI's `api · tests (shard 1/3)` then failed 5 inventory tests (stale shard, module sums) at every head, so the CI gate was never green until the two shards were regenerated.
- Source: #7149 (review `7149-3e69dcd`, M1)
