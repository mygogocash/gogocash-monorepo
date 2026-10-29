import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

/*
 * #3473 (follow-up from the #4432 review): the correction panel states the last
 * day the member can update their bank details. That day is a Bangkok calendar
 * date, formatted at noon local time so it reads as the same date in every time
 * zone, in the member's language. A UTC test run cannot tell those apart from
 * the shortcuts, so these run in other zones and in Thai.
 */
const state = vi.hoisted(() => ({ locale: "en" as "en" | "th" }));

// The render harness stubs useCopy to English; read the shipped catalogs instead
// (pattern: design-guide-profile-fixes.render.test.tsx).
vi.mock("@mobile/i18n/useCopy", async () => {
  const { translateCopy } = await vi.importActual<
    typeof import("@mobile/i18n/messages")
  >("@mobile/i18n/messages");
  const tc = (
    english: string,
    values?: Readonly<Record<string, string | number>>,
  ) => translateCopy(english, state.locale, values);
  return {
    useCopy: () => tc,
    useCopyLine:
      () =>
      (line: {
        text: string;
        values?: Readonly<Record<string, string | number>>;
      }) =>
        tc(line.text, line.values),
    useActiveLocale: () => state.locale,
  };
});

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api.example.com",
  }),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({
    _id: "customer-1",
    access_token: "private-backend-jwt",
  }),
}));

import { PayoutDetailCorrectionPanel } from "@mobile/components/PayoutDetailCorrectionPanel";
import type { AwaitingPayoutCorrection } from "@mobile/withdraw/payoutDetailCorrection";

/** Due 25 Nov 00:00 Bangkok, as the job stores it: the last day is 24 Nov. */
const HOLD: AwaitingPayoutCorrection = {
  accountName: "Somchai",
  accountNumber: "12345678",
  amountNet: 500,
  bankName: "KBank",
  currency: "THB",
  expiresAt: "2026-11-24T17:00:00.000Z",
  fields: ["account_number"],
  id: "w-hold",
  note: "",
  returned: false,
};

const ENGLISH_LINE =
  "Update your bank details by 24 Nov 2026. If they are not updated in time, the request ends and the full amount, including the fee, goes back to your balance.";

const ORIGINAL_TZ = process.env.TZ;

/** Moves this test process to `zone`, and proves the move took effect. */
function inZone(zone: string, novemberOffsetMinutes: number) {
  process.env.TZ = zone;
  expect(new Date("2026-11-24T00:00:00.000Z").getTimezoneOffset()).toBe(
    novemberOffsetMinutes,
  );
}

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return createElement(QueryClientProvider, { client: queryClient }, children);
}

function deadlineLine(): string | null {
  render(
    createElement(
      wrapper,
      null,
      createElement(PayoutDetailCorrectionPanel, { rows: [HOLD] }),
    ),
  );
  return screen.getByTestId("payout-detail-correction-deadline").textContent;
}

afterEach(() => {
  state.locale = "en";
});

afterAll(() => {
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

describe("PayoutDetailCorrectionPanel deadline > off UTC and in Thai (#3473)", () => {
  it("given a member in Los Angeles (UTC-8) > then the line states 24 Nov, not 23 Nov", () => {
    inZone("America/Los_Angeles", 480);

    // A bare "2026-11-24" parses as midnight UTC: 23 Nov in Los Angeles.
    expect(deadlineLine()).toBe(ENGLISH_LINE);
  });

  it("given a member in Kiritimati (UTC+14) > then the line states 24 Nov, not 25 Nov", () => {
    inZone("Pacific/Kiritimati", -840);

    // Noon UTC, or the stored instant itself, is already 25 Nov there.
    expect(deadlineLine()).toBe(ENGLISH_LINE);
  });

  it("given a member reading Thai > then the date is written in Thai, in the Thai line", () => {
    inZone("America/Los_Angeles", 480);
    state.locale = "th";

    const line = deadlineLine();

    expect(line).toContain("ภายในวันที่ 24 พ.ย. 2569 ");
    expect(line).not.toContain("Nov");
    expect(line).not.toContain("Update your bank details");
  });
});
