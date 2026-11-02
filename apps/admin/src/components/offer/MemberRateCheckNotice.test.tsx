// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { MemberRateCheck } from "@/lib/api";
import { MemberRateCheckNotice } from "./MemberRateCheckNotice";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
}));

vi.mock("@/lib/axios/client", () => ({
  default: { get: mocks.get },
}));

const respond = (data: unknown) => mocks.get.mockResolvedValue({ data });

function check(patch: Partial<MemberRateCheck>): MemberRateCheck {
  return {
    fee_percent: 30,
    member_share_percent: 70,
    has_member_rate: true,
    above_partner: false,
    status: "ok",
    percent_ceiling: 2.94,
    amount_ceilings: {},
    findings: [],
    ...patch,
  };
}

function renderNotice(offerId: string | undefined) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemberRateCheckNotice offerId={offerId} savedKey="[2.94,[]]" />
    </QueryClientProvider>,
  );
}

// #3112 S4: the brand page shows the server's member-rate rule. It never
// computes the rule itself and never blocks a save.
describe("MemberRateCheckNotice", () => {
  afterEach(() => {
    cleanup();
    mocks.get.mockReset();
  });

  it("given a member rate above partner x 70% > then it names each value and its ceiling", async () => {
    respond(
      check({
        above_partner: true,
        status: "over_ceiling",
        findings: [
          {
            field: "commission_store",
            member: "4.9%",
            ceiling: "2.94%",
            fix: "Set commission_store to at most 2.94%.",
          },
          {
            field: "product_type:Hotels",
            member: "3%",
            ceiling: "2.94%",
            fix: "Set product_type:Hotels to at most 2.94%.",
          },
        ],
      }),
    );

    renderNotice("offer-1");

    expect(
      await screen.findByText(
        "Member rate is above partner × 70%, cut to 2 decimals. It is saved as entered and flagged in the activity log.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Cashback 4.9% (at most 2.94%)")).toBeTruthy();
    expect(screen.getByText("Hotels 3% (at most 2.94%)")).toBeTruthy();
    expect(mocks.get).toHaveBeenCalledWith(
      "/admin/offer/offer-1/member-rate-check",
    );
  });

  // #4939 AC 12: while the API refuses saves above the limit, the warning
  // says so instead of "saved as entered".
  it("given the API refuses saves above the limit > then the warning ends that new saves above it are refused", async () => {
    respond(
      check({
        above_partner: true,
        status: "over_ceiling",
        refuses_above: true,
        findings: [
          {
            field: "commission_store",
            member: "4.9%",
            ceiling: "2.94%",
            fix: "Set commission_store to at most 2.94%.",
          },
        ],
      }),
    );

    renderNotice("offer-1");

    expect(
      await screen.findByText(
        "Member rate is above partner × 70%, cut to 2 decimals. New saves above it are refused.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Cashback 4.9% (at most 2.94%)")).toBeTruthy();
  });

  it("given a fixed amount typed as a percent while saves above the limit are refused > then the warning says both", async () => {
    respond(
      check({
        above_partner: true,
        status: "fixed_amount_shown_as_percent",
        refuses_above: true,
        findings: [
          {
            field: "commission_store",
            member: "100%",
            ceiling: "14.7%",
            fix: "Set commission_store to at most 14.7%.",
          },
        ],
      }),
    );

    renderNotice("offer-1");

    expect(
      await screen.findByText(
        "Member rate is above partner × 70%. The partner pays fixed amounts: an amount may have been typed as a percent. New saves above it are refused.",
      ),
    ).toBeTruthy();
  });

  it("given no member rate > then it says the programme cannot go live yet", async () => {
    respond(check({ has_member_rate: false, status: "ok" }));

    renderNotice("offer-1");

    expect(
      await screen.findByText(
        "No member rate yet. This programme cannot go live until its Cashback is set.",
      ),
    ).toBeTruthy();
  });

  it("given a member rate within the ceiling > then it shows nothing", async () => {
    respond(check({}));

    const { container } = renderNotice("offer-1");

    await waitFor(() => expect(mocks.get).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it.each([
    ["a mock-mode answer", () => respond({ data: [] })],
    ["a failed read", () => mocks.get.mockRejectedValue(new Error("404"))],
  ])("given %s > then it shows nothing", async (_label, arrange) => {
    arrange();

    const { container } = renderNotice("offer-1");

    await waitFor(() => expect(mocks.get).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("given no offer yet > then it does not read", () => {
    renderNotice(undefined);

    expect(mocks.get).not.toHaveBeenCalled();
  });
});
