/**
 * Canonical `aff_sub` sentinel for a logged-out (guest) affiliate click.
 *
 * `aff_sub` is a wire protocol with a third party in the middle: the customer
 * app writes it onto the outbound tracking link, Involve stores it against the
 * click, and echoes it back on the conversion postback, where the API parses it
 * to decide who to credit. Nothing in that round trip validates the string, so a
 * rename on one side does not fail — attribution just silently mis-files
 * forever. Hence one canonical spelling.
 *
 * Real users are identified by a 24-hex Mongo ObjectId, so "guest" can never
 * collide with one: it marks traffic that is deliberately unattributable rather
 * than traffic we failed to attribute. Keeping the two apart is the whole point
 * (see UNATTRIBUTED_GUEST_REASON vs UNATTRIBUTED_LINK_REASON in
 * apps/api/src/involve/postback-attribution.ts).
 *
 * Producer: `appendUserAffSub` (apps/app/src/api/affiliateDeeplink.ts).
 * Consumer: `isGuestAffSub` (apps/api/src/withdraw/conversion-user-id.util.ts),
 * which keeps a runtime copy because the API's SWC build cannot load this
 * source-consumed package — parity is enforced by
 * apps/api/src/withdraw/guest-aff-sub.contract-parity.spec.ts.
 */
export const GUEST_AFF_SUB_ID = "guest";
