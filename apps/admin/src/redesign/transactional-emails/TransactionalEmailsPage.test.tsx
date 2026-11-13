// @vitest-environment happy-dom
/**
 * Page 79 (#4271): one render test per drawn state — 1A Transactional emails,
 * 1B A message opened, 1C Could not load — plus the viewer gate.
 */
import type { ComponentProps } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AdminV2EmailCatalogEvent,
  AdminV2EmailCatalogResponse,
  AdminV2EmailSystemEmail,
} from "@gogocash/contracts";

const api = vi.hoisted(() => ({
  getEmailCatalog: vi.fn(),
  getEmailCounts: vi.fn(),
}));
vi.mock("@/lib/api/adminV2SettingsInboxStoreApi", () => ({
  getEmailCatalog: api.getEmailCatalog,
}));
// #5723 slice 2.3: the counts are their own read; still loading unless a
// test answers them.
vi.mock("@/lib/api/adminEmailCountsApi", () => ({
  getEmailCounts: api.getEmailCounts,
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

vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);

import { address, lagAddress, startAt } from "../testing/addressHistory";
import TransactionalEmailsPage from "./TransactionalEmailsPage";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

function words(locale: "en" | "th" | "vi", subject: string) {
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
  vi: string,
  sentByCode = true,
): AdminV2EmailCatalogEvent {
  return {
    key,
    label,
    category,
    channels,
    always_send: alwaysSend,
    sent_by_code: sentByCode,
    words: { en: words("en", en), th: words("th", th), vi: words("vi", vi) },
  };
}

/** The API's system emails (#5723), as `GET /admin/emails/catalog` sends them. */
const SYSTEM: AdminV2EmailSystemEmail[] = [
  {
    key: "otp.email_verification",
    label: "Email verification code",
    audience: "member",
    when: "A member asks for a code to verify an email address, as LINE sign-up does.",
    languages: ["en"],
    sent_by_code: true,
  },
  {
    key: "otp.mycashback_claim",
    label: "MyCashback claim code",
    audience: "member",
    when: "A member asks for a code to claim their MyCashback balance by email.",
    languages: ["en"],
    sent_by_code: true,
  },
  {
    key: "otp.contact_change",
    label: "Contact change code",
    audience: "member",
    when: "An approver starts a change to a member's email, and the member gets a code to confirm it.",
    languages: ["en"],
    sent_by_code: true,
  },
  {
    key: "otp.mycashback_link",
    label: "MyCashback link code",
    audience: "member",
    when: "An operator links a MyCashback balance to a member's account, and the member gets a code to give that operator.",
    languages: ["en"],
    sent_by_code: true,
  },
  {
    key: "campaign.email",
    label: "Campaign email",
    audience: "member",
    when: "An admin sends a campaign with email on; it reaches members who verified their email and turned email on.",
    languages: ["en", "th", "vi"],
    sent_by_code: true,
  },
  {
    key: "pdpa.data_export",
    label: "Personal data export",
    audience: "member",
    when: "A member asks for a copy of their data; the email carries the file or a link to it.",
    languages: ["en", "th"],
    sent_by_code: true,
  },
  {
    key: "beta.invite",
    label: "Closed beta invite",
    audience: "member",
    when: "A Super Admin invites testers to the closed beta on Google Play.",
    languages: ["en", "th"],
    sent_by_code: true,
  },
  {
    key: "admin.invite",
    label: "Admin invite",
    audience: "admin",
    when: "An approver or a higher role invites someone to GoGoCash Admin.",
    languages: ["en"],
    sent_by_code: true,
  },
  {
    key: "admin.password_reset",
    label: "Admin password reset",
    audience: "admin",
    when: "An admin asks to reset their GoGoCash Admin password from the sign-in page.",
    languages: ["en"],
    sent_by_code: true,
  },
];

/** A whole catalog answer in the server's shape. */
function catalog(
  events: AdminV2EmailCatalogEvent[],
  system: AdminV2EmailSystemEmail[] = SYSTEM,
): AdminV2EmailCatalogResponse {
  return { events, system_emails: system, ops_alert_count: 37 };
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
    "Đã ghi nhận 1,290.00 THB hoàn tiền cho đơn hàng của bạn",
  ),
  message(
    "cashback.confirmed",
    "Cashback confirmed",
    "money",
    ["email", "push", "line"],
    false,
    "Your 1,290.00 THB cashback is confirmed",
    "เงินคืน 1,290.00 THB ของคุณได้รับการยืนยันแล้ว",
    "Khoản hoàn tiền 1,290.00 THB của bạn đã được xác nhận",
    false,
  ),
  message(
    "withdrawal.requested",
    "Withdrawal requested",
    "money",
    ["email", "line"],
    false,
    "We received your 1,290.00 THB withdrawal request",
    "เราได้รับคำขอถอนเงิน 1,290.00 THB ของคุณแล้ว",
    "Chúng tôi đã nhận yêu cầu rút 1,290.00 THB của bạn",
  ),
  message(
    "withdrawal.approved",
    "Withdrawal approved",
    "money",
    ["email", "push", "line"],
    false,
    "Your 1,290.00 THB withdrawal is approved",
    "อนุมัติการถอนเงิน 1,290.00 THB ของคุณแล้ว",
    "Yêu cầu rút 1,290.00 THB của bạn đã được duyệt",
  ),
  message(
    "withdrawal.paid",
    "Withdrawal paid",
    "money",
    ["email", "push", "line"],
    false,
    "We paid out your 1,290.00 THB withdrawal",
    "เราโอนเงินที่ถอน 1,290.00 THB ให้คุณแล้ว",
    "Chúng tôi đã chi trả khoản rút 1,290.00 THB của bạn",
  ),
  message(
    "withdrawal.rejected",
    "Withdrawal rejected",
    "money",
    ["email", "push", "line"],
    false,
    "Your 1,290.00 THB withdrawal could not be completed",
    "ไม่สามารถดำเนินการถอนเงิน 1,290.00 THB ของคุณได้",
    "Không thể hoàn tất yêu cầu rút 1,290.00 THB của bạn",
  ),
  message(
    "withdrawal.returned",
    "Withdrawal returned by the bank",
    "money",
    ["email", "push", "line"],
    false,
    "Your 1,290.00 THB withdrawal came back from your bank",
    "ยอดถอน 1,290.00 THB ของคุณถูกธนาคารตีกลับ",
    "Khoản rút 1,290.00 THB đã bị ngân hàng hoàn lại",
  ),
  message(
    "quest.points_earned",
    "Quest points earned",
    "rewards",
    ["email", "push", "line"],
    false,
    "You earned 120 points",
    "คุณได้รับ 120 คะแนน",
    "Bạn đã nhận 120 điểm",
  ),
  message(
    "referral.friend_joined",
    "Invited friend joined",
    "rewards",
    ["email", "push", "line"],
    false,
    "Your friend joined GoGoCash",
    "เพื่อนของคุณเข้าร่วม GoGoCash แล้ว",
    "Bạn bè của bạn đã tham gia GoGoCash",
  ),
  message(
    "referral.bonus_credited",
    "Referral bonus credited",
    "rewards",
    ["email", "push", "line"],
    false,
    "Your referral earned you 1,290.00 THB cashback",
    "การแนะนำเพื่อนทำให้คุณได้รับเงินคืน 1,290.00 THB",
    "Giới thiệu bạn bè mang về cho bạn 1,290.00 THB hoàn tiền",
  ),
  message(
    "security.email_changed",
    "Account email changed",
    "security",
    ["email", "line"],
    true,
    "Your GoGoCash account email was changed",
    "อีเมลของบัญชี GoGoCash ของคุณถูกเปลี่ยนแปลง",
    "Email tài khoản GoGoCash của bạn đã được thay đổi",
  ),
  message(
    "security.new_sign_in",
    "New sign-in",
    "security",
    ["email", "line"],
    true,
    "New sign-in to your GoGoCash account",
    "มีการเข้าสู่ระบบบัญชี GoGoCash ของคุณ",
    "Có phiên đăng nhập mới vào tài khoản GoGoCash của bạn",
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

const CATALOG = "/notifications?tab=catalog";

beforeEach(() => {
  startAt(CATALOG);
  api.getEmailCatalog.mockResolvedValue(catalog(TWELVE));
  api.getEmailCounts.mockReturnValue(new Promise(() => {}));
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
    api.getEmailCatalog.mockResolvedValue(catalog(withoutWords));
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
          vi: words("vi", "Đã ghi nhận 1,290.00 THB hoàn tiền"),
        },
      },
    ];
    api.getEmailCatalog.mockResolvedValue(catalog(englishOnlyThaiSlot));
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

describe("TransactionalEmailsPage: catalog truth (#5723)", () => {
  function eventRow(label: string) {
    return screen.getByRole("button", { name: new RegExp(`^${label}\\b`) });
  }

  it("1A marks only the message the server does not send as Not sent yet", async () => {
    renderPage();
    await screen.findByText("Cashback confirmed");
    expect(screen.getAllByText("Not sent yet")).toHaveLength(1);
    expect(
      within(eventRow("Cashback confirmed")).getByText("Not sent yet"),
    ).toBeTruthy();
    expect(
      within(eventRow("Cashback tracked")).queryByText("Not sent yet"),
    ).toBeNull();
  });

  it("1A follows the server's flag, not the event key", async () => {
    const flipped = TWELVE.map((event) => ({
      ...event,
      sent_by_code: event.key === "withdrawal.paid" ? false : true,
    }));
    api.getEmailCatalog.mockResolvedValue(catalog(flipped));
    renderPage();
    await screen.findByText("Withdrawal paid");
    expect(screen.getAllByText("Not sent yet")).toHaveLength(1);
    expect(
      within(eventRow("Withdrawal paid")).getByText("Not sent yet"),
    ).toBeTruthy();
    expect(
      within(eventRow("Cashback confirmed")).queryByText("Not sent yet"),
    ).toBeNull();
  });

  it("1B an unsent message says so in the panel", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Cashback confirmed");
    await user.click(eventRow("Cashback confirmed"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Sent by the server")).toBeTruthy();
    expect(
      within(dialog).getByText("Not sent yet. Nothing in the server sends it."),
    ).toBeTruthy();
    expect(within(dialog).getAllByText("Not sent yet").length).toBe(1);
  });

  it("1B a sent message says Yes and carries no Not sent yet pill", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Withdrawal paid");
    await user.click(eventRow("Withdrawal paid"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Sent by the server")).toBeTruthy();
    expect(within(dialog).getByText("Yes")).toBeTruthy();
    expect(within(dialog).queryByText("Not sent yet")).toBeNull();
  });

  it("1B shows the Vietnamese words the server sent", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Withdrawal paid");
    await user.click(eventRow("Withdrawal paid"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Vietnamese")).toBeTruthy();
    expect(
      within(dialog).getAllByText(
        "Chúng tôi đã chi trả khoản rút 1,290.00 THB của bạn",
      ).length,
    ).toBeGreaterThan(0);
  });

  it("1B never shows English as Vietnamese", async () => {
    const user = userEvent.setup();
    const englishInVi = [
      {
        ...TWELVE[4]!,
        words: {
          ...TWELVE[4]!.words,
          vi: words("en", "We paid out your 1,290.00 THB withdrawal"),
        },
      },
    ];
    api.getEmailCatalog.mockResolvedValue(catalog(englishInVi));
    renderPage();
    await screen.findByText("Withdrawal paid");
    await user.click(eventRow("Withdrawal paid"));
    expect(
      await screen.findByText("Vietnamese words are not written yet."),
    ).toBeTruthy();
    expect(screen.queryByText("Vietnamese")).toBeNull();
  });

  it("System emails: each one once, with who gets it and its languages", async () => {
    renderPage();
    expect(
      await screen.findByRole("heading", { name: "System emails" }),
    ).toBeTruthy();
    const section = screen
      .getByRole("heading", { name: "System emails" })
      .closest("section")!;
    for (const email of SYSTEM) {
      expect(within(section).getAllByText(email.label)).toHaveLength(1);
      expect(within(section).getByText(email.when)).toBeTruthy();
    }
    const row = (label: string) =>
      within(section).getByText(label).closest("li")!;
    expect(
      within(row("Personal data export")).getByText(
        "Members · English and Thai",
      ),
    ).toBeTruthy();
    expect(
      within(row("Campaign email")).getByText(
        "Members · English, Thai and Vietnamese",
      ),
    ).toBeTruthy();
    expect(
      within(row("Admin invite")).getByText("Admins · English"),
    ).toBeTruthy();
    expect(within(section).queryByText("Not sent yet")).toBeNull();
  });

  it("System emails: an unsent one is marked Not sent yet", async () => {
    const system = SYSTEM.map((email) =>
      email.key === "beta.invite" ? { ...email, sent_by_code: false } : email,
    );
    api.getEmailCatalog.mockResolvedValue(catalog(TWELVE, system));
    renderPage();
    const section = (
      await screen.findByRole("heading", { name: "System emails" })
    ).closest("section")!;
    const beta = within(section).getByText("Closed beta invite").closest("li")!;
    expect(within(beta).getByText("Not sent yet")).toBeTruthy();
    expect(within(section).getAllByText("Not sent yet")).toHaveLength(1);
  });

  it("Ops alerts: the server's count and a link to Alert routing", async () => {
    renderPage();
    const section = (
      await screen.findByRole("heading", { name: "System emails" })
    ).closest("section")!;
    expect(within(section).getByText("Ops alerts")).toBeTruthy();
    expect(
      within(section).getByText(/37 kinds of ops alert email go to admins\./),
    ).toBeTruthy();
    const link = within(section).getByRole("link", {
      name: "Open Alert routing",
    });
    expect(link.getAttribute("href")).toBe("/notifications?tab=ops");
  });

  it("every email appears once: the events, the system emails and one ops line", async () => {
    renderPage();
    await screen.findByText("Cashback tracked");
    for (const label of [
      ...TWELVE.map((event) => event.label),
      ...SYSTEM.map((email) => email.label),
      "Ops alerts",
    ]) {
      expect(screen.getAllByText(label), label).toHaveLength(1);
    }
  });

  it("an empty catalog draws No transactional messages (review L1)", async () => {
    api.getEmailCatalog.mockResolvedValue(catalog([], []));
    renderPage();
    expect(await screen.findByText("No transactional messages")).toBeTruthy();
    expect(
      screen.getByText("The server returned an empty catalog."),
    ).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "System emails" })).toBeNull();
  });

  it("no events but system emails: the system rows draw, never the empty state (review L1)", async () => {
    api.getEmailCatalog.mockResolvedValue(catalog([], SYSTEM));
    renderPage();
    const section = (
      await screen.findByRole("heading", { name: "System emails" })
    ).closest("section")!;
    for (const email of SYSTEM) {
      expect(within(section).getByText(email.label)).toBeTruthy();
    }
    expect(within(section).getByText("Ops alerts")).toBeTruthy();
    expect(screen.queryByText("No transactional messages")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Money" })).toBeNull();
  });

  it("an older server with no events and no system list draws the empty state", async () => {
    api.getEmailCatalog.mockResolvedValue({ events: [] });
    renderPage();
    expect(await screen.findByText("No transactional messages")).toBeTruthy();
    expect(screen.queryByText("Waiting on the server")).toBeNull();
  });

  it("an older server without the #5723 fields: no Not sent yet claim, no system rows, no count", async () => {
    const user = userEvent.setup();
    const older = TWELVE.map((event) => {
      const {
        sent_by_code: _sent,
        words: { vi: _vi, ...words },
        ...rest
      } = event;
      return { ...rest, words } as unknown as AdminV2EmailCatalogEvent;
    });
    api.getEmailCatalog.mockResolvedValue({ events: older });
    renderPage();
    await screen.findByText("Cashback confirmed");
    expect(screen.queryByText("Not sent yet")).toBeNull();
    expect(screen.queryByText("Email verification code")).toBeNull();
    // The System emails part waits on the server instead of reading as "none"
    // (review L2); the Ops alerts line still links to Alert routing.
    const section = screen
      .getByRole("heading", { name: "System emails" })
      .closest("section")!;
    expect(within(section).getByText("Waiting on the server")).toBeTruthy();
    expect(
      within(section).getByRole("link", { name: "Open Alert routing" }),
    ).toBeTruthy();
    expect(screen.getByText(/^Ops alert emails go to admins\./)).toBeTruthy();
    await user.click(eventRow("Cashback confirmed"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByText("Sent by the server")).toBeNull();
    expect(
      within(dialog).getByText("Vietnamese words are not available yet."),
    ).toBeTruthy();
  });

  it("a 403 shows the server's words with no Try again", async () => {
    // The roles guard's words, as the admin client rejects with them.
    const refused =
      "You don't have permission for this action. Ask an administrator if you need access.";
    api.getEmailCatalog.mockRejectedValue({
      status: 403,
      data: {
        statusCode: 403,
        message: refused,
        timestamp: "2026-11-07T05:00:00.000Z",
        path: "/admin/emails/catalog",
      },
    });
    renderPage();
    const refusal = await screen.findByRole("alert");
    expect(refusal.textContent).toBe(refused);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(
      screen.queryByText("Could not load transactional emails"),
    ).toBeNull();
  });

  it("a 500 still offers Try again, and Try again reads again", async () => {
    const user = userEvent.setup();
    api.getEmailCatalog.mockRejectedValueOnce({
      status: 500,
      data: { statusCode: 500, message: "Internal server error" },
    });
    renderPage();
    const retry = await screen.findByRole("button", { name: "Try again" });
    await user.click(retry);
    expect(await screen.findByText("Cashback tracked")).toBeTruthy();
    expect(api.getEmailCatalog).toHaveBeenCalledTimes(2);
  });

  it("a Try again that comes back refused puts focus on the refusal, never the page body", async () => {
    const user = userEvent.setup();
    api.getEmailCatalog
      .mockRejectedValueOnce({
        status: 500,
        data: { statusCode: 500, message: "Internal server error" },
      })
      .mockRejectedValueOnce({
        status: 403,
        data: { statusCode: 403, message: "No access to notifications." },
      });
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    const refusal = await screen.findByRole("alert");
    expect(refusal.textContent).toBe("No access to notifications.");
    expect(document.activeElement).toBe(refusal);
    expect(document.activeElement).not.toBe(document.body);
  });
});

describe("TransactionalEmailsPage: 30-day counts (#5723 slice 2.3)", () => {
  const zero = {
    sent: 0,
    failed: 0,
    failed_by_kind: [],
    no_outcome: 0,
    last_sent_at: null,
  };

  it("draws each message's last 30 days under the catalog's name, after the messages and before System emails", async () => {
    api.getEmailCounts.mockResolvedValue({
      window: {
        days: 30,
        from: "2026-10-08T17:00:00.000Z",
        to: "2026-11-07T02:30:00.000Z",
        time_zone: "Asia/Bangkok",
      },
      rows: TWELVE.flatMap((event) =>
        [...event.channels, "in_app" as const].map((channel) => ({
          ledger: "member" as const,
          event_key: event.key,
          channel,
          ...zero,
          ...(event.key === "withdrawal.paid" && channel === "email"
            ? { sent: 42 }
            : {}),
        })),
      ),
      skips_recorded: false,
    });
    renderPage();
    const table = await screen.findByRole("table", { name: "Last 30 days" });
    const titles = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByRole("cell")[0].textContent);
    expect(titles).toEqual(TWELVE.map((event) => event.label));
    expect(within(table).getByText("42 sent")).toBeTruthy();

    const order = screen
      .getAllByRole("heading", { level: 2 })
      .map((heading) => heading.textContent);
    expect(order.indexOf("Last 30 days")).toBeGreaterThan(0);
    expect(order.indexOf("Last 30 days")).toBe(
      order.indexOf("System emails") - 1,
    );
  });

  // #5813: until the server's skip counter is set up the page draws skips as
  // "Waiting on the server"; once it is, the same page shows them by reason.
  it("draws skips by reason in place of Waiting on the server once the server counts them", async () => {
    const counts = (recorded: boolean) => ({
      window: {
        days: 30,
        from: "2026-10-08T17:00:00.000Z",
        to: "2026-11-07T02:30:00.000Z",
        time_zone: "Asia/Bangkok",
      },
      rows: TWELVE.flatMap((event) =>
        [...event.channels, "in_app" as const].map((channel) => ({
          ledger: "member" as const,
          event_key: event.key,
          channel,
          ...zero,
          ...(event.key === "withdrawal.paid" && channel === "email"
            ? { sent: 42 }
            : {}),
          ...(recorded
            ? {
                skipped_by_reason:
                  event.key === "withdrawal.paid" && channel === "email"
                    ? [
                        { reason: "opted_out" as const, count: 1204 },
                        { reason: "no_verified_email" as const, count: 46 },
                      ]
                    : [],
              }
            : {}),
        })),
      ),
      skips_recorded: recorded,
      ...(recorded ? { skips_since: "2026-10-09" } : {}),
    });

    api.getEmailCounts.mockResolvedValue(counts(false));
    const waiting = renderPage();
    await screen.findByRole("table", { name: "Last 30 days" });
    expect(screen.getByText("Waiting on the server")).toBeTruthy();
    expect(screen.getByText("Skipped, by reason")).toBeTruthy();
    waiting.unmount();

    api.getEmailCounts.mockResolvedValue(counts(true));
    renderPage();
    const table = await screen.findByRole("table", { name: "Last 30 days" });
    expect(screen.queryByText("Waiting on the server")).toBeNull();
    expect(screen.queryByText("Skipped, by reason")).toBeNull();
    expect(
      within(table).getByText(
        "1,250 skipped: 1,204 opted out, 46 no verified email",
      ),
    ).toBeTruthy();
    // Still between the messages and System emails.
    const order = screen
      .getAllByRole("heading", { level: 2 })
      .map((heading) => heading.textContent);
    expect(order.indexOf("Last 30 days")).toBe(
      order.indexOf("System emails") - 1,
    );
  });

  it("keeps the message list when the counts are refused, and says why in the server's words", async () => {
    api.getEmailCounts.mockRejectedValue({
      status: 403,
      data: {
        statusCode: 403,
        code: "EMAIL_COUNTS_COUNTRY_SCOPED",
        message:
          "Email counts cover every country, so only head office can see them.",
      },
    });
    renderPage();
    expect(
      await screen.findByText(
        "Email counts cover every country, so only head office can see them.",
      ),
    ).toBeTruthy();
    expect(screen.getAllByText("Cashback tracked")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
});

describe("Transactional emails keeps the open message in the address (#5707 S13)", () => {
  it("a copied link opens that message and keeps the route tab", async () => {
    startAt(`${CATALOG}&message=cashback.tracked`);
    renderPage();
    expect(
      await screen.findByRole("dialog", { name: "Cashback tracked" }),
    ).toBeTruthy();
    expect(address()).toBe(`${CATALOG}&message=cashback.tracked`);
  });

  it("opening a message adds one entry, and Back closes it without dropping tab", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Cashback tracked");
    const before = window.history.length;

    await user.click(screen.getByRole("button", { name: /Cashback tracked/i }));

    expect(
      await screen.findByRole("dialog", { name: "Cashback tracked" }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(address()).toBe(`${CATALOG}&message=cashback.tracked`),
    );
    expect(window.history.length).toBe(before + 1);

    await act(async () => {
      window.history.back();
    });

    await waitFor(() => {
      expect(address()).toBe(CATALOG);
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("opening a second message rewrites that entry, so one Back closes the panel", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Cashback tracked");
    const before = window.history.length;

    await user.click(screen.getByRole("button", { name: /Cashback tracked/i }));
    await screen.findByRole("dialog", { name: "Cashback tracked" });
    await user.click(screen.getByRole("button", { name: /New sign-in/i }));

    expect(
      await screen.findByRole("dialog", { name: "New sign-in" }),
    ).toBeTruthy();
    expect(address()).toBe(`${CATALOG}&message=security.new_sign_in`);
    expect(window.history.length).toBe(before + 1);

    await act(async () => {
      window.history.back();
    });
    await waitFor(() => {
      expect(address()).toBe(CATALOG);
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("Close on a copied link stays on the catalog and drops only the message", async () => {
    const user = userEvent.setup();
    // Arrived by a link from another page, so a wrong Back would not read as
    // the catalog (happy-dom keeps an earlier test's entries).
    startAt("/elsewhere");
    window.history.pushState({}, "", `${CATALOG}&message=cashback.tracked`);
    renderPage();
    const before = window.history.length;
    await user.click(
      await screen.findByRole("button", { name: "Close message" }),
    );
    await waitFor(() => expect(address()).toBe(CATALOG));
    expect(window.history.length).toBe(before);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not write the closed default into the address", async () => {
    renderPage();
    await screen.findByRole("heading", { name: "Transactional emails" });
    expect(address()).toBe(CATALOG);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("drops a message the catalog does not have and keeps tab", async () => {
    startAt(`${CATALOG}&message=not-in-catalog`);
    renderPage();
    await screen.findByText("Cashback tracked");
    await waitFor(() => expect(address()).toBe(CATALOG));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("leaves a bad open to the address kit and keeps tab and the message", async () => {
    startAt(
      `${CATALOG}&message=cashback.tracked&open=${encodeURIComponent("ada@example.com")}`,
    );
    renderPage();
    expect(
      await screen.findByRole("dialog", { name: "Cashback tracked" }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(address()).toBe(`${CATALOG}&message=cashback.tracked`),
    );
  });

  type User = ReturnType<typeof userEvent.setup>;
  const panel = () =>
    screen.queryByRole("dialog", { name: "Cashback tracked" });

  /** Opens Cashback tracked from its row, as an admin does. */
  async function openFromRow(user: User) {
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: /Cashback tracked/i }),
    );
    await screen.findByRole("dialog", { name: "Cashback tracked" });
  }

  it.each<[string, (user: User) => Promise<void> | void]>([
    ["opened here", () => {}],
    [
      "after Back and Forward",
      () => {
        act(() => window.history.back());
        act(() => window.history.forward());
      },
    ],
    [
      "after a remount",
      () => {
        cleanup();
        renderPage();
      },
    ],
    [
      "after a second message rewrote the entry",
      (user) =>
        user.click(screen.getByRole("button", { name: /New sign-in/i })),
    ],
  ])(
    "Close steps Back, so Forward brings the message back (%s)",
    async (_how, move) => {
      const user = userEvent.setup();
      await openFromRow(user);
      await move(user);
      const close = await screen.findByRole("button", {
        name: "Close message",
      });
      const opened = address();
      await user.click(close);
      await waitFor(() => expect(address()).toBe(CATALOG));
      expect(screen.queryByRole("dialog")).toBeNull();
      act(() => window.history.forward());
      expect(address()).toBe(opened);
      expect(await screen.findByRole("dialog")).toBeTruthy();
    },
  );

  it("once Back has landed, the same message opened again closes with Back again", async () => {
    const user = userEvent.setup();
    await openFromRow(user);
    await user.click(screen.getByRole("button", { name: "Close message" }));
    await waitFor(() => expect(address()).toBe(CATALOG));
    await user.click(
      await screen.findByRole("button", { name: /Cashback tracked/i }),
    );
    await screen.findByRole("dialog", { name: "Cashback tracked" });
    await user.click(screen.getByRole("button", { name: "Close message" }));
    await waitFor(() => expect(address()).toBe(CATALOG));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Close takes the panel away at once, before the browser's Back reaches the page", async () => {
    await openFromRow(userEvent.setup());
    lagAddress();
    fireEvent.click(screen.getByRole("button", { name: "Close message" }));
    expect(panel()).toBeNull();
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(address()).toBe(CATALOG);
    expect(panel()).toBeNull();
  });

  it("a tap that does not focus the row (Safari) gets focus back on Close", async () => {
    renderPage();
    const row = await screen.findByRole("button", {
      name: /Cashback tracked/i,
    });
    // Next applies the push a task after the press, and a Safari tap never
    // focuses the row, so the panel opens with no opener of its own.
    lagAddress();
    fireEvent.click(row);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(panel()).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close message" }));
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(row);
  });

  it("a copied link with a second message opened still closes in place, never Back off the page", async () => {
    const user = userEvent.setup();
    // Arrived by a link from another page: an entry the page did not push, and
    // an entry before it that is not the catalog, so a wrong Back shows.
    startAt("/elsewhere");
    window.history.pushState({}, "", `${CATALOG}&message=cashback.tracked`);
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: /New sign-in/i }),
    );
    await user.click(
      await screen.findByRole("button", { name: "Close message" }),
    );
    await waitFor(() => expect(address()).toBe(CATALOG));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a catalog answer with no events list draws the empty page and drops a copied link's message", async () => {
    api.getEmailCatalog.mockResolvedValue({});
    startAt(`${CATALOG}&message=cashback.tracked`);
    renderPage();
    expect(await screen.findByText("No transactional messages")).toBeTruthy();
    await waitFor(() => expect(address()).toBe(CATALOG));
  });
});
