import { createElement } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * FAQs, design A as picked (canvas "คำถามที่พบบ่อย", owner 2026-10-15: "A > apply
 * without showing me"): a search box and topic buttons over plain question rows
 * whose answers open underneath; search shows only the matching questions, or a
 * "nothing found" note with the chat card; below, the chat card and four rows to
 * other pages.
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 852, scale: 1, width: 393 }),
  };
});

import { customerFaqGroups } from "@mobile/design/faqCatalog";
import { FaqsGuide, type FaqsGuideProps } from "@mobile/screens/guide/faqs/FaqsGuide";

/*
 * Fixture adapted for production: its catalogue has no `os` option (gogocash-v2's
 * membershipFaqItemsForPlatform). This is the list v2 gives iOS: every group, minus
 * the one GoGoPass answer that names web billing. Drawn with the referral bonus
 * on, so the two cash-bonus answers are in it (#3101 drops them while it is off).
 */
const IOS_GROUPS = customerFaqGroups({ cashBonus: true }).map((group) =>
  group.id === "membership"
    ? { ...group, items: group.items.filter((item) => item.question !== "Does account deletion cancel my subscription?") }
    : group,
);

function props(overrides: Partial<FaqsGuideProps> = {}): FaqsGuideProps {
  return {
    chat: "line",
    groups: IOS_GROUPS,
    initialFilter: "all",
    onBack: vi.fn(),
    onChat: vi.fn(),
    onLink: vi.fn(),
    ...overrides,
  };
}

const show = (overrides: Partial<FaqsGuideProps> = {}) => {
  const p = props(overrides);
  render(createElement(FaqsGuide, p));
  return p;
};

const question = (text: string) => screen.getByRole("button", { name: text });

/** Words on a pale mint chip take the Home menu icon green (owner, 2026-10-15). */
const HOME_ICON_GREEN = "#00AA80";
/** Hex → the channel list a computed colour reports (react-native-web writes rgb() or rgba(…, 1.00)). */
const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
};
const channels = (css: string) => (css.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => String(Math.round(Number(v)))).join(",");

describe("FAQs guide · page", () => {
  it("page > the title, a search box and a button per topic", () => {
    show();
    expect(screen.getByRole("heading", { name: "FAQs" })).toBeTruthy();
    expect(screen.getByLabelText("Search questions")).toBeTruthy();
    for (const chip of ["All", "Earning cashback", "Invite friends", "GoGoPass"]) {
      expect(within(screen.getByTestId("faqs-guide-chips")).getByRole("button", { name: chip })).toBeTruthy();
    }
  });

  it("page > every group under its drawn title, with every answer closed", () => {
    show();
    expect(screen.getByRole("heading", { name: "Earning cashback" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Invite friends" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "GoGoPass membership" })).toBeTruthy();
    // +2 cashback answers: who decides and why a brand takes back (owner 2026-11-04).
    expect(screen.getAllByTestId(/^faqs-guide-question-/)).toHaveLength(12);
    expect(screen.queryByText(/rewards you when you shop/)).toBeNull();
  });

  it("question > a tap opens its answer underneath, a second tap closes it", () => {
    show();
    const row = question("What is GoGoCash?");
    expect(row.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(row);
    expect(question("What is GoGoCash?").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/rewards you when you shop with partner stores/)).toBeTruthy();
    fireEvent.click(question("What is GoGoCash?"));
    expect(screen.queryByText(/rewards you when you shop with partner stores/)).toBeNull();
  });

  it("topics > a topic button shows only that topic; All shows them all again", () => {
    show();
    const chips = screen.getByTestId("faqs-guide-chips");
    fireEvent.click(within(chips).getByRole("button", { name: "GoGoPass" }));
    expect(within(chips).getByRole("button", { name: "GoGoPass" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByRole("heading", { name: "Earning cashback" })).toBeNull();
    expect(screen.getAllByTestId(/^faqs-guide-question-/)).toHaveLength(3);
    fireEvent.click(within(chips).getByRole("button", { name: "All" }));
    expect(screen.getAllByTestId(/^faqs-guide-question-/)).toHaveLength(12);
  });

  it("topics > given the picked topic on its mint fill > its words are the Home menu icon green #00AA80 (owner, 2026-10-15)", () => {
    show();
    expect(channels(getComputedStyle(within(screen.getByTestId("faqs-guide-chips")).getByText("All")).color)).toBe(rgb(HOME_ICON_GREEN));
  });

  it("topics > given the page was opened on one topic > that topic is selected", () => {
    show({ initialFilter: "referral" });
    expect(screen.getByRole("heading", { name: "Invite friends" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "GoGoPass membership" })).toBeNull();
  });

  it("search > typing shows only the matching questions, each with its topic above, and hides the topic buttons", () => {
    show();
    fireEvent.change(screen.getByLabelText("Search questions"), { target: { value: "currency" } });
    expect(screen.queryByTestId("faqs-guide-chips")).toBeNull();
    const rows = screen.getAllByTestId(/^faqs-guide-question-/);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText("Earning cashback")).toBeTruthy();
    expect(within(rows[1]!).getByText("GoGoPass")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Go to other pages" })).toBeTruthy();
  });

  it("search > a found question still opens its answer", () => {
    show();
    fireEvent.change(screen.getByLabelText("Search questions"), { target: { value: "currency" } });
    fireEvent.click(question("What currency am I charged in?"));
    expect(screen.getByText(/All membership charges are in Thai Baht/)).toBeTruthy();
  });

  it("search > nothing found > the note and the chat card, without the other pages", () => {
    show();
    fireEvent.change(screen.getByLabelText("Search questions"), { target: { value: "coupon" } });
    expect(screen.getByText("No matching questions")).toBeTruthy();
    expect(screen.getByText("Try another word, or chat with our team")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Chat with us on LINE" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Go to other pages" })).toBeNull();
  });

  it("search > clearing it brings the topics back", () => {
    show();
    fireEvent.change(screen.getByLabelText("Search questions"), { target: { value: "coupon" } });
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getByTestId("faqs-guide-chips")).toBeTruthy();
    expect(screen.getAllByTestId(/^faqs-guide-question-/)).toHaveLength(12);
  });

  it("chat > in-app chat off > the LINE card, as drawn", () => {
    const p = show();
    expect(screen.getByRole("heading", { name: "Need more help?" })).toBeTruthy();
    expect(screen.getByText("Our team answers every question")).toBeTruthy();
    fireEvent.click(screen.getByRole("link", { name: "Chat with us on LINE" }));
    expect(p.onChat).toHaveBeenCalledTimes(1);
  });

  it("chat > in-app chat on > the same card opens the chat in the app", () => {
    const p = show({ chat: "inApp" });
    expect(screen.queryByText("Chat with us on LINE")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Chat with us" }));
    expect(screen.getByText("Ask GoGoCash Support here in the app.")).toBeTruthy();
    expect(p.onChat).toHaveBeenCalledTimes(1);
  });

  it("other pages > four rows, each opening its page", () => {
    const p = show();
    const rows: Array<[string, string]> = [
      ["How to get cashback", "cashback"],
      ["Report a missing order", "missingOrders"],
      ["Withdraw", "withdraw"],
      ["Terms of Service", "terms"],
    ];
    for (const [label, id] of rows) {
      fireEvent.click(screen.getByRole("button", { name: label }));
      expect(p.onLink).toHaveBeenLastCalledWith(id);
    }
  });

  it("back > the back button", () => {
    const p = show();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(p.onBack).toHaveBeenCalledTimes(1);
  });
});
