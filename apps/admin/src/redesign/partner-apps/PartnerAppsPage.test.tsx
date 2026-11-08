// @vitest-environment happy-dom
/**
 * Page 75 (#4267): list boards — 1A Partner apps, 1C A new key shown once,
 * 1D Revoke a key, 1E No partners yet — plus the viewer gate. Secrets must
 * never appear outside KeyShownOnce.
 */
import type { ComponentProps } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  listPartners: vi.fn(),
  listPartnerCredentials: vi.fn(),
  issuePartnerCredential: vi.fn(),
  revokePartnerCredential: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  can: vi.fn((permission: string) => permission === "partner:credentials"),
}));

vi.mock("@/lib/api/partnersApi", () => api);
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ can: perms.can }),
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

import PartnerAppsPage from "./PartnerAppsPage";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import { MotionReadyProbe, waitForMotion } from "@/redesign/testing/motion";
import MotionRoot from "@/redesign/ui/MotionRoot";

const MINIPAY = {
  partner_key: "minipay",
  display_name: "MiniPay",
  status: "draft" as const,
  identity: { primary: "wallet_address" as const },
  auth_mode: "hmac",
  actions: Array.from({ length: 8 }, (_, index) => ({
    action_key: `action_${index}`,
    verification_mode: "first_party" as const,
    rank_bearing: false,
    value_kind: "count" as const,
    settlement_hold_hours: 0,
    per_user_cap: 1,
    enabled: true,
  })),
  deeplink_key: "minipay",
  daily_point_cap: null,
  config_revision: 0,
  chain_config: null,
  ingest_limits: {
    max_batch: 100,
    max_body_bytes: 262_144,
    replay_window_hours: 24,
  },
};

const TEST_KEY = {
  partner_key: "minipay",
  credential_id: "pk_mock_abcdef12",
  env: "sandbox" as const,
  status: "active" as const,
  created_at: "2026-10-28T07:05:00.000Z",
  last_used_at: null,
};

const SECRET = "sk_mock_only_shown_once_zzzz";

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <PartnerAppsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  api.listPartners.mockReset().mockResolvedValue([MINIPAY]);
  api.listPartnerCredentials.mockReset().mockResolvedValue([TEST_KEY]);
  api.issuePartnerCredential.mockReset();
  api.revokePartnerCredential.mockReset();
  perms.can.mockImplementation(
    (permission: string) => permission === "partner:credentials",
  );
});

afterEach(() => {
  cleanup();
});

describe("PartnerAppsPage (#4267)", () => {
  it("1A Partner apps: MiniPay card with Signed requests, actions, settings version, See actions, masked test key", async () => {
    renderPage();
    expect(
      await screen.findByRole("heading", { name: "Partner apps" }),
    ).toBeTruthy();
    const card = await screen.findByRole("article");
    expect(within(card).getByRole("heading", { name: "MiniPay" })).toBeTruthy();
    expect(within(card).getByText("Draft")).toBeTruthy();
    expect(within(card).getByText(/Signed requests/)).toBeTruthy();
    expect(within(card).getByText(/8 actions/)).toBeTruthy();
    expect(within(card).getByText(/Settings version 0/)).toBeTruthy();
    expect(
      within(card).getByRole("link", { name: "See actions" }),
    ).toHaveAttribute("href", "/partners/minipay");
    expect(await within(card).findByText("Test keys")).toBeTruthy();
    expect(within(card).getByText("Live keys")).toBeTruthy();
    expect(await within(card).findByText("pk_moc••••ef12")).toBeTruthy();
    expect(within(card).getByText(/Never used/)).toBeTruthy();
    expect(
      within(card).getByRole("button", { name: "Make a test key" }),
    ).toBeTruthy();
    expect(
      within(card).getByRole("button", { name: "Make a live key" }),
    ).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Revoke" })).toBeTruthy();
    expect(screen.queryByText("Seed MiniPay draft")).toBeNull();
    expect(screen.queryByText(SECRET)).toBeNull();
    expect(screen.queryByText("pk_mock_abcdef12")).toBeNull();
  });

  it("1E No partners yet: empty state, and Seed MiniPay stays hidden", async () => {
    api.listPartners.mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText("No partners yet")).toBeTruthy();
    expect(screen.queryByText("Seed MiniPay draft")).toBeNull();
    expect(screen.queryByRole("button", { name: /Make a/ })).toBeNull();
  });

  it("1C A new key, shown once: Copy and the tick before Done; secret never stays on the page", async () => {
    const user = userEvent.setup();
    api.issuePartnerCredential.mockResolvedValue({
      ...TEST_KEY,
      credential_id: "pk_mock_newkey99",
      plaintext_secret: SECRET,
    });
    renderPage();
    await screen.findByRole("button", { name: "Make a test key" });
    await user.click(screen.getByRole("button", { name: "Make a test key" }));

    expect(
      await screen.findByRole("heading", { name: "New test key for MiniPay" }),
    ).toBeTruthy();
    expect(screen.getByText(SECRET)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy the key" })).toBeTruthy();
    const done = screen.getByRole("button", { name: "Done" });
    expect(done).toBeDisabled();
    await user.click(
      screen.getByRole("checkbox", {
        name: /I copied the key and kept it somewhere safe/,
      }),
    );
    expect(done).not.toBeDisabled();
    await user.click(done);
    expect(screen.queryByText(SECRET)).toBeNull();
    expect(
      screen.queryByRole("heading", { name: "New test key for MiniPay" }),
    ).toBeNull();
  });

  it("1D Revoke a key: ConfirmDialog asks first", async () => {
    const user = userEvent.setup();
    api.revokePartnerCredential.mockResolvedValue({
      ...TEST_KEY,
      status: "revoked",
    });
    renderPage();
    await screen.findByRole("button", { name: "Revoke" });
    await user.click(screen.getByRole("button", { name: "Revoke" }));
    expect(
      await screen.findByRole("heading", { name: "Revoke this test key?" }),
    ).toBeTruthy();
    expect(
      screen.getByText(/Anything still using it will stop working/),
    ).toBeTruthy();
    expect(api.revokePartnerCredential).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Revoke key" }));
    expect(api.revokePartnerCredential).toHaveBeenCalledWith(
      "minipay",
      "pk_mock_abcdef12",
    );
  });

  it("a viewer sees the partner card but no make or revoke controls", async () => {
    perms.can.mockReturnValue(false);
    renderPage();
    const card = await screen.findByRole("article");
    expect(within(card).getByText("MiniPay")).toBeTruthy();
    expect(await within(card).findByText("pk_moc••••ef12")).toBeTruthy();
    expect(
      within(card).queryByRole("button", { name: "Make a test key" }),
    ).toBeNull();
    expect(
      within(card).queryByRole("button", { name: "Make a live key" }),
    ).toBeNull();
    expect(within(card).queryByRole("button", { name: "Revoke" })).toBeNull();
  });
});

describe("PartnerAppsPage in the frame's motion (#5709 M2)", () => {
  it("1C in a loaded motion root > Done plays the key dialog's exit: focus is back on Make a test key at once, the leaving dialog is inert and hidden, and the secret leaves the page once it has faded", async () => {
    const user = userEvent.setup();
    api.issuePartnerCredential.mockResolvedValue({
      ...TEST_KEY,
      credential_id: "pk_mock_newkey99",
      plaintext_secret: SECRET,
    });
    render(
      <QueryClientProvider client={makeTestQueryClient()}>
        <MotionRoot>
          <MotionReadyProbe />
          <PartnerAppsPage />
        </MotionRoot>
      </QueryClientProvider>,
    );
    await waitForMotion();
    const make = await screen.findByRole("button", { name: "Make a test key" });
    await user.click(make);
    const dialog = await screen.findByRole("dialog", {
      name: "New test key for MiniPay",
    });
    await user.click(
      screen.getByRole("checkbox", {
        name: /I copied the key and kept it somewhere safe/,
      }),
    );
    // A press with no frame of motion between it and the checks below.
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(make).toHaveFocus();
    expect(dialog.isConnected).toBe(true);
    expect(dialog.parentElement?.hasAttribute("inert")).toBe(true);
    expect(dialog.parentElement?.getAttribute("aria-hidden")).toBe("true");
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(dialog.isConnected).toBe(false), {
      timeout: 5000,
    });
    expect(screen.queryByText(SECRET)).toBeNull();
    expect(document.body.textContent).not.toContain(SECRET);
  });
});
