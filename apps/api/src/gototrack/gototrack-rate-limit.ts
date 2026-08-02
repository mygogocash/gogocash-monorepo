/**
 * Both `POST /gototrack/activate` (GototrackController) and
 * `POST /agent/v1/gototrack/activate-cashback` (GototrackAgentController)
 * delegate to the same `GototrackService.activate`, which reaches the same
 * paid `InvolveService.createAffiliate` mint that `/involve/create-affiliate`
 * throttles.
 *
 * `RateLimitGuard` normally keys its per-IP bucket on `req.route.path`, and
 * these two controllers sit at different Express paths — so without the
 * explicit `key` below, importing the same constant object would NOT be
 * enough to make the budget actually shared; each route would still get its
 * own independent 10/min bucket (20/min combined to the provider). Setting
 * `key` here pins both routes to one bucket, so the 10/min ceiling this
 * constant documents is the real combined ceiling, not just a per-route one.
 */
export const ACTIVATE_RATE_LIMIT = {
  windowMs: 60_000,
  max: 10,
  key: 'gototrack:activate-mint',
} as const;

/**
 * #972 defect 2 — `POST /gototrack/detect` is an authenticated Mongo WRITE that
 * carried no server-side bound at all. The only thing limiting its volume was a
 * 5-minute per-package cooldown in the client
 * (`apps/app/src/gototrack/detectionRunner.ts`), which any caller holding a
 * valid token can simply not implement. Every accepted call also runs a
 * full-catalogue in-memory match, so the cost is a document plus a collection
 * read — the cheapest way to pressure the Atlas M0 tier.
 *
 * Sized from the real client cadence rather than a round number: with a 5-minute
 * per-package cooldown, a device switching between even half a dozen merchant
 * apps posts single-digit calls per minute. 30/min leaves generous headroom for
 * a legitimate burst (fresh install, several apps opened back to back, a retry
 * after a dropped response) while cutting unbounded writes dead.
 *
 * The explicit `key` follows the reasoning above: it keeps the budget legible as
 * one named bucket rather than an implicit per-route-path one, so a later second
 * detect surface shares this ceiling instead of silently doubling it.
 */
export const DETECT_RATE_LIMIT = {
  windowMs: 60_000,
  max: 30,
  key: 'gototrack:detect-write',
} as const;
