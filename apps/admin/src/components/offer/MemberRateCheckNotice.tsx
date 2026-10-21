"use client";

import { useQuery } from "@tanstack/react-query";
import client from "@/lib/axios/client";
import type { MemberRateCheck } from "@/lib/api";
import {
  MEMBER_RATE_MISSING_NOTICE,
  memberRateAboveHeadline,
  memberRateAboveLines,
} from "@/lib/memberRate";

/**
 * #3112 S4: the brand page's member-rate warning. It reads the server rule
 * (`GET /admin/offer/:id/member-rate-check`, read only) and shows:
 * - that the programme has no member rate, so it cannot go live yet;
 * - each value above partner x 70% (the Fee Structure share), cut.
 *
 * `savedKey` changes when Cashback is saved, so the check is read again. A
 * failed read shows nothing: the warning is advice, and the API still refuses
 * a go-live with no member rate.
 */
export function MemberRateCheckNotice({
  offerId,
  savedKey,
}: {
  offerId: string | undefined;
  savedKey: string;
}) {
  const { data: check } = useQuery({
    queryKey: ["admin", "offer", offerId, "member-rate-check", savedKey],
    queryFn: async () => {
      const response = await client.get<MemberRateCheck>(
        `/admin/offer/${encodeURIComponent(offerId ?? "")}/member-rate-check`,
      );
      return response?.data ?? null;
    },
    enabled: Boolean(offerId),
    staleTime: 30_000,
    retry: false,
  });
  // Mock mode answers other shapes; only a real check is shown.
  if (
    !check ||
    typeof check.has_member_rate !== "boolean" ||
    !Array.isArray(check.findings)
  ) {
    return null;
  }
  const above = check.above_partner ? memberRateAboveLines(check) : [];
  if (check.has_member_rate && above.length === 0) return null;
  return (
    <div
      role="status"
      className="text-head-sm space-y-1 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-600"
    >
      {!check.has_member_rate ? <p>{MEMBER_RATE_MISSING_NOTICE}</p> : null}
      {above.length > 0 ? (
        <>
          <p>{memberRateAboveHeadline(check)}</p>
          <ul className="list-disc pl-5">
            {above.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}
