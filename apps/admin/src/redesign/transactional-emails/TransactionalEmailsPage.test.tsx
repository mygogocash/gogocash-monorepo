// @vitest-environment happy-dom
/**
 * Page 79 (#4271): one render test per drawn state — 1A Transactional emails,
 * 1B A message opened, 1C Could not load — plus the viewer gate.
 */
import type { ComponentProps } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminV2EmailCatalogEvent } from "@gogocash/contracts";

const api = vi.hoisted(() => ({ getEmailCatalog: vi.fn() }));
vi.mock("@/lib/api/adminV2SettingsInboxStoreApi", () => ({
  getEmailCatalog: api.getEmailCatalog,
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

import TransactionalEmailsPage from "./TransactionalEmailsPage";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

function words(locale: "en" | "th", subject: string) {
  return {
    locale,
    subject,
    lines: [subject],
    push: { title: subject, body: subject },
  };
}

function message(
  key: string,
  label: string,
  category: AdminV2EmailCatalogEvent["category"],
  channels: AdminV2EmailCatalogEvent["channels"],
  alwaysSend: boolean,
  en: string,
  th: string,
): AdminV2EmailCatalogEvent {
  return {
    key,
    label,
    category,
    channels,
    always_send: alwaysSend,
    words: { en: words("en", en), th: words("th", th) },
  };
}

/** The twelve messages from the issue write-up (27 Oct). */
const TWELVE: AdminV2EmailCatalogEvent[] = [
  message(
    "cashback.tracked",
    "Cashback tracked",
    "money",
    ["email", "line"],
    false,
    "We tracked 1,290.00 THB cashback on your purchase",
    "เราบันทึกเงินคืน 1,290.00 THB จากการซื้อของคุณแล้ว",
  ),
  message(
    "cashback.confirmed",
    "Cashback confirmed",
    "money",
    ["email", "push", "line"],
    false,
    "Your 1,290.00 THB cashback is confirmed",
    "เงินคืน 1,290.00 THB ของคุณได้รับการยืนยันแล้ว",
  ),
  message(
    "withdrawal.requested",
    "Withdrawal requested",
    "money",
    ["email", "line"],
    false,
    "We received your 1,290.00 THB withdrawal request",
    "เราได้รับคำขอถอนเงิน 1,290.00 THB ของคุณแล้ว",
  ),
  message(
    "withdrawal.approved",
    "Withdrawal approved",
    "money",
    ["email", "push", "line"],
    false,
    "Your 1,290.00 THB withdrawal is approved",
    "อนุมัติการถอนเงิน 1,290.00 THB ของคุณแล้ว",
  ),
  message(
    "withdrawal.paid",
    "Withdrawal paid",
    "money",
    ["email", "push", "line"],
    false,
    "We paid out your 1,290.00 THB withdrawal",
    "เราโอนเงินที่ถอน 1,290.00 THB ให้คุณแล้ว",
  ),
  message(
    "withdrawal.rejected",
    "Withdrawal rejected",
    "money",
    ["email", "push", "line"],
    false,
    "Your 1,290.00 THB withdrawal could not be completed",
    "ไม่สามารถดำเนินการถอนเงิน 1,290.00 THB ของคุณได้",
  ),
  message(
    "withdrawal.returned",
    "Withdrawal returned by the bank",
    "money",
    ["email", "push", "line"],
    false,
    "Your 1,290.00 THB withdrawal came back from your bank",
    "ยอดถอน 1,290.00 THB ของคุณถูกธนาคารตีกลับ",
  ),
  message(
    "quest.points_earned",
    "Quest points earned",
    "rewards",
    ["email", "push", "line"],
    false,
    "You earned 120 points",
    "คุณได้รับ 120 คะแนน",
  ),
  message(
    "referral.friend_joined",
    "Invited friend joined",
    "rewards",
    ["email", "push", "line"],
    false,
    "Your friend joined GoGoCash",
    "เพื่อนของคุณเข้าร่วม GoGoCash แล้ว",
  ),
  message(
    "referral.bonus_credited",
    "Referral bonus credited",
    "rewards",
    ["email", "push", "line"],
    false,
    "Your referral earned you 1,290.00 THB cashback",
    "การแนะนำเพื่อนทำให้คุณได้รับเงินคืน 1,290.00 THB",
  ),
  message(
    "security.email_changed",
    "Account email changed",
    "security",
    ["email", "line"],
    true,
    "Your GoGoCash account email was changed",
    "อีเมลของบัญชี GoGoCash ของคุณถูกเปลี่ยนแปลง",
  ),
  message(
    "security.new_sign_in",
    "New sign-in",
    "security",
    ["email", "line"],
    true,
    "New sign-in to your GoGoCash account",
    "มีการเข้าสู่ระบบบัญชี GoGoCash ของคุณ",
  ),
];

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <TransactionalEmailsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  api.getEmailCatalog.mockResolvedValue({ events: TWELVE });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("TransactionalEmailsPage: drawn states (#4271)", () => {
  it("1A Transactional emails — Money, Rewards, Safety; Always sent on Safety", async () => {
    renderPage();
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Transactional emails",
      }),
    ).toBeTruthy();
    expect(await screen.findByText("Cashback tracked")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Money" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Rewards" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Safety" })).toBeTruthy();
    expect(screen.getAllByText("Email and LINE").length).toBeGreaterThan(0);
    expect(screen.getByText("Quest points earned")).toBeTruthy();
    expect(screen.getAllByText("Always sent")).toHaveLength(2);
    expect(screen.getByText("Account email changed")).toBeTruthy();
    expect(screen.getByText("New sign-in")).toBeTruthy();
  });

  it("1B A message opened — when, channels, Thai and English words", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Cashback tracked");
    await user.click(screen.getByRole("button", { name: /Cashback tracked/i }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Members can turn it off")).toBeTruthy();
    expect(within(dialog).getByText("Email and LINE")).toBeTruthy();
    expect(within(dialog).getByText("English")).toBeTruthy();
    expect(within(dialog).getByText("Thai")).toBeTruthy();
    expect(
      within(dialog).getAllByText(
        "We tracked 1,290.00 THB cashback on your purchase",
      ).length,
    ).toBeGreaterThan(0);
    expect(
      within(dialog).getAllByText(
        "เราบันทึกเงินคืน 1,290.00 THB จากการซื้อของคุณแล้ว",
      ).length,
    ).toBeGreaterThan(0);
  });

  it("1B words waiting on the server when BE-21 is not live yet", async () => {
    const user = userEvent.setup();
    const withoutWords = TWELVE.map((event) => {
      const { words: _words, ...rest } = event;
      return rest as unknown as AdminV2EmailCatalogEvent;
    });
    api.getEmailCatalog.mockResolvedValue({ events: withoutWords });
    renderPage();
    await screen.findByText("New sign-in");
    await user.click(screen.getByRole("button", { name: /New sign-in/i }));
    expect(await screen.findByText("Waiting on the server")).toBeTruthy();
  });

  it("1B says Thai is not written yet instead of showing English as Thai", async () => {
    const user = userEvent.setup();
    const englishOnlyThaiSlot: AdminV2EmailCatalogEvent[] = [
      {
        ...TWELVE[0]!,
        words: {
          en: words("en", "We tracked 1,290.00 THB cashback on your purchase"),
          th: words("en", "We tracked 1,290.00 THB cashback on your purchase"),
        },
      },
    ];
    api.getEmailCatalog.mockResolvedValue({ events: englishOnlyThaiSlot });
    renderPage();
    await screen.findByText("Cashback tracked");
    await user.click(screen.getByRole("button", { name: /Cashback tracked/i }));
    expect(
      await screen.findByText("Thai words are not written yet."),
    ).toBeTruthy();
    expect(screen.queryByText("Waiting on the server")).toBeNull();
  });

  it("1C Could not load", async () => {
    api.getEmailCatalog.mockRejectedValue({
      message: "Catalog is temporarily unavailable.",
    });
    renderPage();
    expect(
      await screen.findByText("Could not load transactional emails"),
    ).toBeTruthy();
    expect(
      screen.getByText("Catalog is temporarily unavailable."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("a viewer sees no edit or decision control; the list still loads", async () => {
    renderPage();
    await screen.findByText("Cashback tracked");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    // Row openers only — no Save / Edit.
    expect(
      screen.queryByRole("button", {
        name: /\b(save|edit|delete|send)\b/i,
      }),
    ).toBeNull();
  });
});
