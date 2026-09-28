import { useEffect, useMemo, type ReactNode } from "react";

import {
  resolveGoGoPassQuestMoment,
  resolveGoGoPassWithdrawUpsell,
  resolveGoGoPassWithdrawWaiverLine,
  type GoGoPassQuestMoment,
  type GoGoPassQuestMomentRow,
  type GoGoPassWithdrawWaiverLine,
  type GoGoPassWithdrawWaiverQuote,
} from "./gogoPassUpsellModel";
import { GoGoPassWithdrawUpsellCard, type GoGoPassUpsellEvent } from "./GoGoPassUpsellRows";
import { useGoGoPassUpsellAudience } from "./useGoGoPassUpsellAudience";
import { useGoGoPassWithdrawWaiverQuote } from "./useGoGoPassWithdrawWaiverQuote";

/*
 * The two screen-facing moments. Screens render these only when
 * `isGoGoPassUpsellBuildEnabled()` is true, so with the flag off none of the
 * hooks below (app-chrome, status, quote, cap storage) ever run.
 */

/** A member's server-quoted waiver for the amount on screen, plus its line item. */
export type GoGoPassWithdrawWaiver = {
  readonly line: GoGoPassWithdrawWaiverLine;
  readonly quote: GoGoPassWithdrawWaiverQuote;
};

/**
 * Withdrawal-fee moment. Renders the prospect row in place and reports a
 * member's validated waiver quote to the screen, which shows it as the fee
 * line item (the same way it already shows a coupon's server quote). Reports
 * null whenever there is no waiver for exactly this amount, and on unmount.
 */
export function GoGoPassWithdrawMoment({
  amountSatang,
  baseFeeSatang,
  couponApplied,
  currency,
  method,
  onEvent,
  onWaiver,
}: {
  /** The entered THB amount in satang, only while the local quote is valid. */
  readonly amountSatang: number | null;
  /** This withdrawal's base fee in satang (admin-set, before any discount). */
  readonly baseFeeSatang: number | null;
  readonly couponApplied: boolean;
  readonly currency: string;
  readonly method: string;
  readonly onEvent?: (event: GoGoPassUpsellEvent) => void;
  readonly onWaiver: (waiver: GoGoPassWithdrawWaiver | null) => void;
}) {
  const audience = useGoGoPassUpsellAudience();
  const quote = useGoGoPassWithdrawWaiverQuote({
    amountSatang,
    audience,
    couponApplied,
    currency,
    method,
  });
  // Both inputs are referentially stable while their data is unchanged (the
  // audience is memoised, the quote is react-query data), so the screen is
  // told only when the waiver really changes.
  const waiver = useMemo((): GoGoPassWithdrawWaiver | null => {
    const line = resolveGoGoPassWithdrawWaiverLine({ audience, quote });
    return quote && line ? { line, quote } : null;
  }, [audience, quote]);

  useEffect(() => {
    onWaiver(waiver);
  }, [onWaiver, waiver]);
  useEffect(() => () => onWaiver(null), [onWaiver]);

  const upsell = resolveGoGoPassWithdrawUpsell({
    audience,
    baseFeeSatang,
    couponApplied,
    currency,
    method,
  });
  return <GoGoPassWithdrawUpsellCard onEvent={onEvent} upsell={upsell} />;
}

/**
 * Quest-award moment as a render prop: the task list renders its rows with
 * the member bonus lines and the single prospect row this moment resolves.
 */
export function GoGoPassQuestMoments({
  children,
  rows,
}: {
  readonly children: (moment: GoGoPassQuestMoment) => ReactNode;
  readonly rows: readonly GoGoPassQuestMomentRow[];
}) {
  const audience = useGoGoPassUpsellAudience();
  return <>{children(resolveGoGoPassQuestMoment({ audience, rows }))}</>;
}
