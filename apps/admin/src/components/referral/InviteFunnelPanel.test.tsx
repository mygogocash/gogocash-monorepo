// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { boardFunnel } from "@/redesign/invite-funnel/inviteFunnelFixtures";
import { funnelBars } from "@/redesign/invite-funnel/inviteFunnelModel";
import type { ReferralFunnel, ReferralFunnelStep } from "@/types/adminModules";

/**
 * The classic Invite funnel's two headline numbers (#5362).
 *
 * "Friends gained" is how many friends created an account, and "Opened to
 * account" is that count out of everyone who opened the link. The API pins
 * both ends to a step by name (referral-funnel.ts: FIRST_STEP is link_opened,
 * JOINED_STEP is signup_completed), never to a position in the list: since
 * #2761 the list runs on past the account to the first approved purchase, so
 * the last step counts buyers, not friends who joined.
 */

const api = vi.hoisted(() => ({ getReferralFunnel: vi.fn() }));
vi.mock("@/lib/api/adminModulesApi", () => api);

import InviteFunnelPanel from "./InviteFunnelPanel";

function step(name: string, reached: number): ReferralFunnelStep {
  return { step: name, reached, lost: 0, lostPercent: 0 };
}

function funnel(steps: ReferralFunnelStep[]): ReferralFunnel {
  return {
    range: "30d",
    steps,
    devices: [],
    deadLinks: [],
    holding: { visitors: 0, nextDeletion: null },
  };
}

/**
 * The API's ten steps in its order (apps/api/src/user/referral-visit.ts), with
 * counts chosen so every candidate reading gives a different answer: 250 of
 * 1,000 created an account (25%), 40 made a first approved purchase (4%).
 */
const TEN_STEPS = [
  step("link_opened", 1000),
  step("inviter_shown", 900),
  step("consent_shown", 800),
  step("consent_declined", 100),
  step("consent_accepted", 600),
  step("signup_started", 400),
  step("signup_completed", 250),
  step("phone_verified", 200),
  step("first_activation", 90),
  step("first_conversion_approved", 40),
];

function renderPanel() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <InviteFunnelPanel />
    </QueryClientProvider>,
  );
}

/** The figure printed under one headline label, read against its own label. */
function headline(label: string): string {
  const figure = screen.getByText(label).nextElementSibling;
  if (!figure) throw new Error(`no figure under "${label}"`);
  return figure.textContent ?? "";
}

async function settled() {
  await waitFor(() => expect(api.getReferralFunnel).toHaveBeenCalled());
  // The bars land with the answer; "Created an account" is drawn only then.
  await screen.findByText("Created an account");
}

beforeEach(() => {
  api.getReferralFunnel.mockReset();
});

afterEach(cleanup);

describe("InviteFunnelPanel headline numbers", () => {
  it("given the API's steps ending at the first approved purchase > Friends gained is the Created an account count, not the last step", async () => {
    api.getReferralFunnel.mockResolvedValue(funnel(TEN_STEPS));
    renderPanel();
    await settled();

    expect(headline("Friends gained")).toBe("250");
  });

  it("given the API's steps ending at the first approved purchase > Opened to account is accounts out of opened links, not purchases", async () => {
    api.getReferralFunnel.mockResolvedValue(funnel(TEN_STEPS));
    renderPanel();
    await settled();

    expect(headline("Opened to account")).toBe("25%");
  });

  it("given a funnel with no signup_completed step > neither number falls back to the last step", async () => {
    api.getReferralFunnel.mockResolvedValue(
      funnel([
        step("link_opened", 1000),
        step("inviter_shown", 900),
        step("first_conversion_approved", 40),
      ]),
    );
    renderPanel();
    await screen.findByText("Link worked");

    // The API's rule for a step with no rows: reached 0 (referral-funnel.ts
    // `byStep.get(step) ?? 0`), and 0 out of 1,000 opened is 0%.
    expect(headline("Friends gained")).toBe("0");
    expect(headline("Opened to account")).toBe("0%");
  });

  it("given the steps in another order > both numbers still read link_opened and signup_completed by name", async () => {
    api.getReferralFunnel.mockResolvedValue(funnel([...TEN_STEPS].reverse()));
    renderPanel();
    await settled();

    expect(headline("Friends gained")).toBe("250");
    expect(headline("Opened to account")).toBe("25%");
  });

  it("given nothing opened yet > Opened to account is a dash, never 0%", async () => {
    api.getReferralFunnel.mockResolvedValue(
      funnel(TEN_STEPS.map((row) => ({ ...row, reached: 0 }))),
    );
    renderPanel();
    await settled();

    expect(headline("Friends gained")).toBe("0");
    expect(headline("Opened to account")).toBe("—");
  });

  it("given page 46's own board funnel > the classic numbers equal page 46's Created an account bar", async () => {
    const board = boardFunnel();
    const created = funnelBars(board).find(
      (bar) => bar.step === "signup_completed",
    );
    if (!created) throw new Error("page 46 draws no Created an account bar");
    api.getReferralFunnel.mockResolvedValue(board);
    renderPanel();
    await settled();

    expect(headline("Friends gained")).toBe(created.reached.toLocaleString());
    expect(headline("Opened to account")).toBe(`${created.sharePercent}%`);
    // The figures themselves, so a change to page 46's model cannot move both
    // sides together unnoticed: 431 of 1,284 opened created an account.
    expect(headline("Friends gained")).toBe("431");
    expect(headline("Opened to account")).toBe("34%");
  });

  it("given 1 account out of 3 opened > Opened to account rounds to the nearest whole percent, as the API does", async () => {
    api.getReferralFunnel.mockResolvedValue(
      funnel([step("link_opened", 3), step("signup_completed", 1)]),
    );
    renderPanel();
    await settled();

    // 33.3%: rounding gives 33, rounding up would give 34 (referral-funnel.ts
    // percentOf is Math.round).
    expect(headline("Opened to account")).toBe("33%");
  });

  it("given a funnel with no link_opened step > Opened to account is a dash, never a share of another step", async () => {
    api.getReferralFunnel.mockResolvedValue(
      funnel([step("inviter_shown", 900), step("signup_completed", 250)]),
    );
    renderPanel();
    await settled();

    // Nobody counted as opening the link, so the rate is not measured; the
    // first row (Link worked, 900) is not the opened count.
    expect(headline("Friends gained")).toBe("250");
    expect(headline("Opened to account")).toBe("—");
  });
});
