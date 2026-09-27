import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";

import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import {
  mobileSessionMatchesIdentity,
  resolveMobileSessionAccountScope,
  resolveMobileSessionIdentity,
} from "@mobile/auth/session";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";
import { createWithdrawApi } from "@mobile/withdraw/api";

import {
  parseGoGoPassWithdrawWaiverQuote,
  type GoGoPassUpsellAudience,
  type GoGoPassWithdrawWaiverQuote,
} from "./gogoPassUpsellModel";

/** Typing pause before asking the server; one quote per settled amount. */
const QUOTE_DEBOUNCE_MS = 300;

function useSettledValue<T>(value: T, delayMs: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return settled;
}

/**
 * A member's real waiver for THIS withdrawal, from the same server quote the
 * coupon field uses (`POST /withdraw/preview-fee`, no coupon). The server
 * decides whether a waiver slot is free; the app only shows the answer. Read
 * only: previewing never spends a slot.
 *
 * Returns null unless the quote is a validated GoGoPass waiver for exactly the
 * amount on screen, so a late answer for an old amount can never stick. A
 * failed or refused quote (below minimum, no waiver left) is simply null and
 * the screen keeps its local fee. Nothing is logged.
 */
export function useGoGoPassWithdrawWaiverQuote(input: {
  readonly amountSatang: number | null;
  readonly audience: GoGoPassUpsellAudience;
  readonly couponApplied: boolean;
  readonly currency: string;
  readonly method: string;
}): GoGoPassWithdrawWaiverQuote | null {
  const env = useMemo(() => getMobileEnv(), []);
  const session = useMobileSessionSnapshot();
  const identity = useMemo(
    () => resolveMobileSessionIdentity(session),
    [session?._id, session?.access_token],
  );
  const scope = resolveMobileSessionAccountScope(session);
  const settledAmount = useSettledValue(input.amountSatang, QUOTE_DEBOUNCE_MS);
  const enabled =
    input.audience.kind === "member" &&
    !input.couponApplied &&
    input.currency === "THB" &&
    input.method === "bank_transfer" &&
    input.amountSatang !== null &&
    input.amountSatang > 0 &&
    settledAmount === input.amountSatang &&
    env.accountDataSource === "backend" &&
    identity !== null &&
    scope !== null;

  const query = useQuery({
    enabled,
    gcTime: 60_000,
    queryKey: ["gogopass-withdraw-waiver-quote", env.apiUrl, scope ?? "anon", settledAmount],
    queryFn: async () => {
      const amountSatang = settledAmount ?? 0;
      const [client, sessionStore] = await Promise.all([
        getSharedMobileApiClient(env.apiUrl),
        getSharedSessionStore(),
      ]);
      if (!client || !sessionStore || !identity) {
        throw new Error("GoGoPass waiver quote needs a signed-in session.");
      }
      const payload = await createWithdrawApi(client, identity).previewFee({
        amount: amountSatang / 100,
        currency: "THB",
        method: "bank_transfer",
      });
      if (!mobileSessionMatchesIdentity(await sessionStore.getSession(), identity)) {
        throw new Error("The signed-in account changed before the waiver quote.");
      }
      return parseGoGoPassWithdrawWaiverQuote(payload, { amountSatang });
    },
    retry: false,
    staleTime: 15_000,
  });

  const quote = enabled ? (query.data ?? null) : null;
  return quote && quote.amountSatang === input.amountSatang ? quote : null;
}
