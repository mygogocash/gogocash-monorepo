// @vitest-environment happy-dom
/**
 * Page 75 · 1B (#4267): a partner opened — actions with how we check, rank,
 * what members get and the most, plus test and live keys.
 */
import type { ComponentProps } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  expectCardParts,
  expectCards,
  usePhoneWindow,
} from "@/redesign/testing/stackedCards";

const api = vi.hoisted(() => ({
  getPartner: vi.fn(),
  listPartnerCredentials: vi.fn(),
  issuePartnerCredential: vi.fn(),
  revokePartnerCredential: vi.fn(),
}));

vi.mock("@/lib/api/partnersApi", () => api);
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) => permission === "partner:credentials",
  }),
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: ComponentProps<"a"> & { href: string }) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import { FRAME_ICON_PATHS } from "../frame/frameIcons";
import PartnerAppPage from "./PartnerAppPage";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

const PARTNER = {
  partner_key: "minipay",
  display_name: "MiniPay",
  status: "draft" as const,
  identity: { primary: "wallet_address" as const },
  auth_mode: "hmac",
  actions: [
    {
      action_key: "signup",
      verification_mode: "first_party" as const,
      rank_bearing: false,
      value_kind: "count" as const,
      settlement_hold_hours: 0,
      per_user_cap: 1,
      enabled: true,
    },
    {
      action_key: "transfer",
      verification_mode: "chain_receipt" as const,
      rank_bearing: true,
      value_kind: "amount_minor" as const,
      settlement_hold_hours: 0,
      per_user_cap: null,
      enabled: true,
    },
  ],
  deeplink_key: "minipay",
  daily_point_cap: null,
  config_revision: 2,
  chain_config: null,
  ingest_limits: {
    max_batch: 100,
    max_body_bytes: 262_144,
    replay_window_hours: 24,
  },
};

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <PartnerAppPage partnerKey="minipay" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  api.getPartner.mockReset().mockResolvedValue(PARTNER);
  api.listPartnerCredentials.mockReset().mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
});

describe("PartnerAppPage (#4267 · 1B)", () => {
  it("1B A partner opened: actions, how we check, rank, what members get, the most, and keys", async () => {
    renderPage();
    expect(
      await screen.findByRole("heading", { name: "MiniPay" }),
    ).toBeTruthy();
    expect(screen.getByText("Draft")).toBeTruthy();
    expect(screen.getByText(/minipay · Settings version 2/)).toBeTruthy();
    expect(screen.getByText("Signed requests")).toBeTruthy();
    expect(screen.getByText("Wallet address")).toBeTruthy();

    const table = await screen.findByRole("table", { name: "Actions" });
    expect(
      within(table).getByRole("columnheader", { name: "Action" }),
    ).toBeTruthy();
    expect(
      within(table).getByRole("columnheader", { name: "How we check" }),
    ).toBeTruthy();
    expect(
      within(table).getByRole("columnheader", { name: "Rank" }),
    ).toBeTruthy();
    expect(
      within(table).getByRole("columnheader", { name: "What members get" }),
    ).toBeTruthy();
    expect(
      within(table).getByRole("columnheader", { name: "The most" }),
    ).toBeTruthy();
    expect(within(table).getByText("signup")).toBeTruthy();
    expect(within(table).getByText("We check")).toBeTruthy();
    expect(within(table).getByText("transfer")).toBeTruthy();
    expect(within(table).getByText("Chain receipt")).toBeTruthy();
    expect(within(table).getByText("Amount")).toBeTruthy();

    expect(screen.getByText("Test keys")).toBeTruthy();
    expect(screen.getByText("Live keys")).toBeTruthy();
    expect(screen.getByText("No test keys yet.")).toBeTruthy();
    expect(screen.getByText("No live keys yet.")).toBeTruthy();
    expectBackLink();
  });

  it("given the partner cannot be read > then the back link still draws the arrow icon, not a text arrow", async () => {
    api.getPartner.mockReset().mockRejectedValue(new Error("Timed out"));
    renderPage();
    await screen.findByText(/Timed out/);
    expectBackLink();
  });
});

/**
 * #5739 I1: the back link draws the kit's `arrowLeft`, hidden, as every other
 * redesign back link does; its name is the words alone, with no "←" read out.
 */
function expectBackLink() {
  const link = screen.getByRole("link", { name: "Partner apps" });
  expect(link).toHaveAttribute("href", "/partners");
  const icon = link.querySelector("svg");
  expect(icon).toHaveAttribute("aria-hidden", "true");
  expect(icon?.querySelector("path")).toHaveAttribute(
    "d",
    FRAME_ICON_PATHS.arrowLeft,
  );
  expect(link.textContent).toBe("Partner apps");
}

describe("PartnerAppPage actions below 768px (#5707 S12)", () => {
  usePhoneWindow();

  it("draws each action as a card with how we check, rank, what members get and the most, and no More details that only repeats its name", async () => {
    renderPage();
    await screen.findByRole("list", { name: "Actions" });
    const cards = expectCards("Actions", "Action signup");
    for (const card of cards) {
      expectCardParts(card, {
        facts: ["How we check", "Rank", "What members get", "The most"],
        folded: [],
      });
    }
    expect(within(cards[0]).getByText("We check")).toBeTruthy();
    expect(within(cards[1]).getByText("Chain receipt")).toBeTruthy();
  });
});
