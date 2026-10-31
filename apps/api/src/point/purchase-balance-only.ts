/**
 * #3100 slice 3: purchase GGQ points that credit the member's balance only.
 *
 * The founder's rule (2 and 30 Oct 2026): closed leaderboard months stay
 * frozen, so the points the nightly payout repair pays go to balances only.
 * `getPoint` sums every `type: 'add'` row whatever its action, so these rows
 * raise the balance in full. The legacy monthly leaderboard leaves this action
 * out, and the live quest scoring reads only `action: 'purchase'` rows, so no
 * leaderboard month moves.
 *
 * No imports on purpose: `point.service.ts` and the payout writer chain both
 * read it, and an import cycle into PointService would break Nest injection.
 */
export const PURCHASE_BALANCE_ONLY_ACTION = 'purchase_balance_only';

/**
 * Both purchase credit actions, for the readers that must see every credit a
 * purchase received: the already-paid check, the owed audit, the legacy reward
 * reconciliation and the admin dashboard. Spread it into a Mongo filter
 * (`[...PURCHASE_CREDIT_ACTIONS]`), because Mongoose mutates filters in place.
 */
export const PURCHASE_CREDIT_ACTIONS: readonly string[] = Object.freeze([
  'purchase',
  PURCHASE_BALANCE_ONLY_ACTION,
]);
