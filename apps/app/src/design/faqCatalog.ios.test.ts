import { describe, expect, it, vi } from "vitest";

// The catalog reads the platform once, at load: pretend this is the iOS app.
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return { ...actual, Platform: { ...actual.Platform, OS: "ios" } };
});

import { MEMBERSHIP_FAQ_ITEMS, customerFaqGroups } from "./faqCatalog";

describe("FAQ catalog on iOS (#5116, App Review 2.3.10)", () => {
  it("no membership answer names Google Play, on the membership page or in the FAQs", () => {
    const answers = [
      ...MEMBERSHIP_FAQ_ITEMS.map((item) => item.answer),
      ...customerFaqGroups().flatMap((group) => group.items.map((item) => item.answer)),
    ];
    expect(answers.filter((answer) => /Google Play|Play Store/i.test(answer))).toEqual([]);
    expect(answers).toContain(
      "No. Deleting your GoGoCash account does not cancel App Store or web subscription billing. Manage or cancel the subscription first.",
    );
  });
});
