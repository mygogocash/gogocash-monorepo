// @vitest-environment happy-dom
/**
 * Page 38, Terms by category (#4226): one test per drawn state (1A to 1G),
 * the viewer, the server's refusal, the brand count that is never 0, and the
 * 50,000-character limit counted the server's way.
 */
import React from "react";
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
import {
  expectCardParts,
  expectCards,
  usePhoneWindow,
} from "@/redesign/testing/stackedCards";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import type { ResCategoryList } from "@/types/category";

import type { CategoryPolicyEntry } from "./termsModel";

const api = vi.hoisted(() => ({
  listTermsCategories: vi.fn(),
  listCategoryPolicies: vi.fn(),
  listTermsBrandCounts: vi.fn(),
  saveCategoryTerms: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  can: true,
  canMutateGlobal: true as boolean | undefined,
  ready: true,
}));

vi.mock("./termsApi", () => ({
  TERMS_COUNT_TIMEOUT_MS: 5_000,
  listTermsCategories: api.listTermsCategories,
  listCategoryPolicies: api.listCategoryPolicies,
  listTermsBrandCounts: api.listTermsBrandCounts,
  saveCategoryTerms: api.saveCategoryTerms,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => perms.can,
    canMutateGlobal: perms.canMutateGlobal,
    role: perms.can ? "admin" : "viewer",
    ready: perms.ready,
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import TermsPage from "./TermsPage";

function category(
  id: string,
  name: string,
  extra: Partial<ResCategoryList> = {},
): ResCategoryList {
  return {
    _id: id,
    name,
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-01T00:00:00.000Z",
    ...extra,
  };
}

const CATEGORIES: ResCategoryList[] = [
  category("cat-fashion", "Fashion", { icon_key: "fashion" }),
  category("cat-travel", "Travel"),
  category("cat-sports", "Sports"),
];

const POLICIES: CategoryPolicyEntry[] = [
  {
    category_id: "cat-fashion",
    terms: {
      primary_locale: "en",
      translations: {
        en: "Rewards need advertiser approval.",
        th: "ต้องรอร้านค้าอนุมัติ",
      },
    },
    banner: { primary_locale: "en", translations: { en: "Shop and earn" } },
    updatedAt: "2026-10-18T09:30:00.000Z",
  },
  {
    category_id: "cat-travel",
    terms: {
      primary_locale: "en",
      translations: { en: "Book through GoGoCash." },
    },
    updatedAt: "2026-09-15T02:00:00.000Z",
  },
];

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <TermsPage />
    </QueryClientProvider>,
  );
}

async function openEditor(name: string) {
  const user = userEvent.setup();
  renderPage();
  const edit = await screen.findByRole("button", {
    name: `Edit terms for ${name}`,
  });
  await user.click(edit);
  // Edit reads the server's copy first, then opens.
  const dialog = await screen.findByRole("dialog", { name: `Terms: ${name}` });
  return { user, dialog, edit };
}

function termsBox(dialog: HTMLElement) {
  return within(dialog).getByLabelText(
    "Terms members read (Markdown)",
  ) as HTMLTextAreaElement;
}

/** POLICIES with Fashion's saved Thai replaced. */
function policiesWithFashionThai(th: string): CategoryPolicyEntry[] {
  return POLICIES.map((policy) =>
    policy.category_id === "cat-fashion"
      ? {
          ...policy,
          terms: {
            primary_locale: "en",
            translations: { en: "Rewards need advertiser approval.", th },
          },
        }
      : { ...policy },
  );
}

beforeEach(() => {
  perms.can = true;
  perms.canMutateGlobal = true;
  perms.ready = true;
  api.listTermsCategories.mockResolvedValue([...CATEGORIES]);
  api.listCategoryPolicies.mockResolvedValue(
    POLICIES.map((policy) => ({ ...policy })),
  );
  api.listTermsBrandCounts.mockResolvedValue({
    "cat-fashion": 12,
    "cat-travel": 1,
    "cat-sports": 0,
  });
  api.saveCategoryTerms.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("TermsPage: drawn states", () => {
  it("1A Terms by category: frames, the list and Edit", async () => {
    renderPage();
    expect(
      screen.getByRole("heading", { level: 1, name: "Terms by category" }),
    ).toBeTruthy();
    const table = await screen.findByRole("table", {
      name: "Terms by category",
    });
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(4);

    const fashion = rows[1];
    expect(within(fashion).getByText("Fashion")).toBeTruthy();
    expect(within(fashion).getByText("Written")).toBeTruthy();
    expect(
      within(fashion).getByText("4 words · updated 18/10/2026"),
    ).toBeTruthy();
    expect(within(fashion).getByText("English, Thai")).toBeTruthy();
    expect(
      within(fashion).getByRole("button", { name: "Edit terms for Fashion" }),
    ).toBeTruthy();

    const sports = rows[3];
    expect(within(sports).getByText("Not written yet")).toBeTruthy();

    const written = screen.getByRole("button", { name: /Terms written/ });
    expect(written.getAttribute("aria-pressed")).toBe("false");
    expect(written.textContent).toContain("2");
    const notWritten = screen.getByRole("button", {
      name: /Not written yet/,
    });
    expect(notWritten.textContent).toContain("1");
    expect(
      screen.getByText("3 categories, the same as Category."),
    ).toBeTruthy();
  });

  it("1A a frame filters the list and a second press shows every category", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("table", { name: "Terms by category" });
    const notWritten = screen.getByRole("button", { name: /Not written yet/ });
    await user.click(notWritten);
    expect(notWritten.getAttribute("aria-pressed")).toBe("true");
    const table = screen.getByRole("table", { name: "Terms by category" });
    expect(within(table).getAllByRole("row")).toHaveLength(2);
    expect(within(table).getByText("Sports")).toBeTruthy();
    await user.click(notWritten);
    expect(within(table).getAllByRole("row")).toHaveLength(4);
  });

  it("1A search narrows the list by category name", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("table", { name: "Terms by category" });
    await user.type(
      screen.getByRole("searchbox", { name: "Search categories" }),
      "trav",
    );
    const table = screen.getByRole("table", { name: "Terms by category" });
    expect(within(table).getAllByRole("row")).toHaveLength(2);
    expect(within(table).getByText("Travel")).toBeTruthy();
  });

  it("1B Terms on edit mode: language switch, Markdown, count and brand count", async () => {
    const { user, dialog } = await openEditor("Fashion");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const language = within(dialog).getByRole("group", { name: "Language" });
    const thai = within(language).getByRole("button", { name: "ไทย · Thai" });
    expect(thai.getAttribute("aria-pressed")).toBe("true");
    expect(termsBox(dialog).value).toBe("ต้องรอร้านค้าอนุมัติ");
    expect(
      within(dialog).getByText("20 of 50,000 characters for Thai."),
    ).toBeTruthy();
    expect(
      await within(dialog).findByText("12 brands on these terms"),
    ).toBeTruthy();

    // Vietnamese is drawn, greyed: the server's language list has no "vi".
    expect(within(dialog).getByText("Waiting on the server")).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Tiếng Việt" })).toBe(
      null,
    );

    await user.click(within(language).getByRole("button", { name: "English" }));
    expect(termsBox(dialog).value).toBe("Rewards need advertiser approval.");
    expect(
      within(dialog).getByText("33 of 50,000 characters for English."),
    ).toBeTruthy();
    expect(
      (within(dialog).getByLabelText("Banner text") as HTMLInputElement).value,
    ).toBe("Shop and earn");
    expect(
      within(dialog).getByRole("button", { name: "Save terms" }),
    ).toBeDisabled();
  });

  it("1C Unsaved changes: closing keeps the text and the bar saves or discards it", async () => {
    const { user, dialog, edit } = await openEditor("Fashion");
    fireEvent.change(termsBox(dialog), {
      target: { value: "ต้องรอร้านค้าอนุมัติก่อน" },
    });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(edit).toHaveFocus();

    const bar = screen.getByRole("region", { name: "Unsaved changes" });
    expect(within(bar).getByText("1 unsaved change")).toBeTruthy();
    expect(
      within(bar).getByRole("button", { name: "Save terms for Fashion" }),
    ).toBeTruthy();

    await user.click(edit);
    expect(termsBox(screen.getByRole("dialog")).value).toBe(
      "ต้องรอร้านค้าอนุมัติก่อน",
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    await user.click(
      within(screen.getByRole("region", { name: "Unsaved changes" })).getByRole(
        "button",
        { name: "Discard" },
      ),
    );
    expect(screen.queryByRole("region", { name: "Unsaved changes" })).toBe(
      null,
    );
    await user.click(edit);
    expect(termsBox(await screen.findByRole("dialog")).value).toBe(
      "ต้องรอร้านค้าอนุมัติ",
    );
  });

  it("1C another Edit asks before the unsaved text is dropped", async () => {
    const { user, dialog } = await openEditor("Fashion");
    fireEvent.change(termsBox(dialog), { target: { value: "Changed" } });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await user.click(
      screen.getByRole("button", { name: "Edit terms for Travel" }),
    );
    const confirm = screen.getByRole("dialog", {
      name: "Discard the unsaved terms?",
    });
    await user.click(
      within(confirm).getByRole("button", { name: "Discard and edit Travel" }),
    );
    const travel = await screen.findByRole("dialog", {
      name: "Terms: Travel",
    });
    expect(termsBox(travel).value).toBe("");
    expect(screen.queryByRole("region", { name: "Unsaved changes" })).toBe(
      null,
    );
  });

  it("1D Saved: one aggregate write, the toast names the languages", async () => {
    const { user, dialog } = await openEditor("Fashion");
    fireEvent.change(termsBox(dialog), {
      target: { value: "ข้อตกลงใหม่" },
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Save terms" }),
    );

    await waitFor(() => {
      expect(api.saveCategoryTerms).toHaveBeenCalledTimes(1);
    });
    const input = api.saveCategoryTerms.mock.calls[0][0];
    expect(input).toMatchObject({
      categoryId: "cat-fashion",
      categoryName: "Fashion",
      iconKey: "fashion",
      defaultBanner: null,
      policy: {
        category_id: "cat-fashion",
        terms: {
          primary_locale: "en",
          translations: {
            en: "Rewards need advertiser approval.",
            th: "ข้อตกลงใหม่",
          },
          content_source: "custom",
          template_id: null,
        },
      },
    });
    expect(input.policy.banner).toBeUndefined();
    expect(input.requestKey).toMatch(/^policy-save-/);

    expect(await screen.findByText("Terms saved for Fashion")).toBeTruthy();
    expect(
      screen.getByText(
        "In Thai and English. Brands that picked this category earlier keep their saved copy.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    // Read on load, on Edit, right before the write, and once after it.
    expect(api.listCategoryPolicies).toHaveBeenCalledTimes(4);
  });

  it("1E Text too long: 50,001 characters never reach the server", async () => {
    const { user, dialog } = await openEditor("Travel");
    await user.click(
      within(dialog).getByRole("button", { name: "ไทย · Thai" }),
    );
    fireEvent.change(termsBox(dialog), {
      target: { value: "a".repeat(50_001) },
    });
    expect(
      within(dialog).getByText(
        "50,001 of 50,000 characters for Thai. 1 too many.",
      ),
    ).toBeTruthy();
    await user.click(
      within(dialog).getByRole("button", { name: "Save terms" }),
    );

    expect(api.saveCategoryTerms).not.toHaveBeenCalled();
    const tooLong = screen.getByRole("dialog", { name: "Terms: Travel" });
    expect(
      within(tooLong).getByText("The Thai text is too long to save."),
    ).toBeTruthy();
    expect(within(tooLong).getByText("Too long")).toBeTruthy();
    expect(
      within(tooLong).getByText(
        "50,001 characters. The limit is 50,000 for each language. Shorten it, or move the long parts to the brand's own page.",
      ),
    ).toBeTruthy();
    const back = within(tooLong).getByRole("button", {
      name: "Back to the text",
    });
    expect(back).toHaveFocus();
    await user.click(back);
    expect(termsBox(screen.getByRole("dialog"))).toHaveFocus();
  });

  it("1E counts Thai marks the server's way (String length)", async () => {
    const { user, dialog } = await openEditor("Travel");
    // 25,001 readable characters, 50,002 to String.length.
    fireEvent.change(termsBox(dialog), {
      target: { value: "กิ".repeat(25_001) },
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Save terms" }),
    );
    expect(api.saveCategoryTerms).not.toHaveBeenCalled();
    expect(screen.getByText("The Thai text is too long to save.")).toBeTruthy();
  });

  it("1E exactly 50,000 characters saves", async () => {
    const { user, dialog } = await openEditor("Travel");
    fireEvent.change(termsBox(dialog), {
      target: { value: "a".repeat(50_000) },
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Save terms" }),
    );
    await waitFor(() => {
      expect(api.saveCategoryTerms).toHaveBeenCalledTimes(1);
    });
  });

  it("1F Loading: grey blocks, no list", () => {
    api.listTermsCategories.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByText("Loading terms")).toBeTruthy();
    expect(screen.getByText("Loading categories")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("button", { name: /Terms written/ })).toBeNull();
  });

  it("1G Could not load: the server's words and Try again", async () => {
    const user = userEvent.setup();
    api.listCategoryPolicies.mockRejectedValueOnce({
      response: { data: { message: "The server did not answer." } },
    });
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Could not load the terms")).toBeTruthy();
    expect(within(alert).getByText("The server did not answer.")).toBeTruthy();
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("table", { name: "Terms by category" }),
    ).toBeTruthy();
  });
});

describe("TermsPage: rules around the boards", () => {
  it("a failed brand count says Could not load, never 0", async () => {
    api.listTermsBrandCounts.mockRejectedValue(new Error("timeout"));
    const { dialog } = await openEditor("Fashion");
    expect(
      await within(dialog).findByText("Brands on these terms: could not load"),
    ).toBeTruthy();
    expect(within(dialog).queryByText(/^0 brands/)).toBeNull();
  });

  it("a real zero is shown as 0 brands", async () => {
    const { dialog } = await openEditor("Sports");
    expect(
      await within(dialog).findByText("0 brands on these terms"),
    ).toBeTruthy();
  });

  it("a viewer reads the list with no Edit and no save bar", async () => {
    perms.can = false;
    renderPage();
    const table = await screen.findByRole("table", {
      name: "Terms by category",
    });
    expect(within(table).getByText("Fashion")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Edit terms/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Save/ })).toBeNull();
  });

  it("a country team cannot edit worldwide terms", async () => {
    perms.canMutateGlobal = false;
    renderPage();
    await screen.findByRole("table", { name: "Terms by category" });
    expect(screen.queryByRole("button", { name: /^Edit terms/ })).toBeNull();
  });

  it("the server's refusal shows its words and keeps the text", async () => {
    api.saveCategoryTerms.mockRejectedValueOnce({
      response: {
        status: 403,
        data: { message: "Country-scoped admins cannot change global policy" },
      },
    });
    const { user, dialog } = await openEditor("Fashion");
    fireEvent.change(termsBox(dialog), { target: { value: "ใหม่" } });
    await user.click(
      within(dialog).getByRole("button", { name: "Save terms" }),
    );
    expect(
      await within(dialog).findByText(
        "Country-scoped admins cannot change global policy",
      ),
    ).toBeTruthy();
    expect(termsBox(dialog).value).toBe("ใหม่");
    expect(screen.queryByText("Terms saved for Fashion")).toBeNull();
  });

  it("a retry after a refusal reuses the same request key", async () => {
    api.saveCategoryTerms.mockRejectedValueOnce(new Error("Network Error"));
    const { user, dialog } = await openEditor("Fashion");
    fireEvent.change(termsBox(dialog), { target: { value: "ใหม่" } });
    const save = within(dialog).getByRole("button", { name: "Save terms" });
    await user.click(save);
    await within(dialog).findByRole("alert");
    await user.click(save);
    await waitFor(() => {
      expect(api.saveCategoryTerms).toHaveBeenCalledTimes(2);
    });
    expect(api.saveCategoryTerms.mock.calls[1][0].requestKey).toBe(
      api.saveCategoryTerms.mock.calls[0][0].requestKey,
    );
  });

  it("emptying every language of written terms is refused before any write", async () => {
    const { user, dialog } = await openEditor("Travel");
    await user.click(within(dialog).getByRole("button", { name: "English" }));
    fireEvent.change(termsBox(dialog), { target: { value: "" } });
    await user.click(
      within(dialog).getByRole("button", { name: "Save terms" }),
    );
    expect(
      await within(dialog).findByText(
        "Write the terms in at least one language before you save.",
      ),
    ).toBeTruthy();
    expect(api.saveCategoryTerms).not.toHaveBeenCalled();
  });

  it("Close and focus: the close button names itself and returns focus", async () => {
    const { user, dialog, edit } = await openEditor("Travel");
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(edit).toHaveFocus();
    expect(screen.queryByRole("region", { name: "Unsaved changes" })).toBe(
      null,
    );
  });
});

describe("TermsPage: a save never undoes newer text (review round 1, finding 1)", () => {
  it("Edit stays off until the list shows the saved copy, so the next save keeps it", async () => {
    const { user, dialog } = await openEditor("Fashion");
    let release: () => void = () => {};
    // From the write on, the server holds the new Thai and answers the list late.
    api.saveCategoryTerms.mockImplementationOnce(async () => {
      api.listCategoryPolicies.mockImplementation(
        () =>
          new Promise((resolve) => {
            release = () => resolve(policiesWithFashionThai("ใหม่ล่าสุด"));
          }),
      );
    });
    fireEvent.change(termsBox(dialog), { target: { value: "ใหม่ล่าสุด" } });
    await user.click(
      within(dialog).getByRole("button", { name: "Save terms" }),
    );
    await waitFor(() => {
      expect(api.saveCategoryTerms).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByText("Terms saved for Fashion")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Edit terms for Fashion" }),
    ).toBeDisabled();

    release();
    expect(await screen.findByText("Terms saved for Fashion")).toBeTruthy();
    api.listCategoryPolicies.mockResolvedValue(
      policiesWithFashionThai("ใหม่ล่าสุด"),
    );

    await user.click(
      screen.getByRole("button", { name: "Edit terms for Fashion" }),
    );
    const again = await screen.findByRole("dialog", {
      name: "Terms: Fashion",
    });
    expect(termsBox(again).value).toBe("ใหม่ล่าสุด");
    await user.click(within(again).getByRole("button", { name: "English" }));
    fireEvent.change(termsBox(again), { target: { value: "New English" } });
    await user.click(within(again).getByRole("button", { name: "Save terms" }));
    await waitFor(() => {
      expect(api.saveCategoryTerms).toHaveBeenCalledTimes(2);
    });
    expect(
      api.saveCategoryTerms.mock.calls[1][0].policy.terms.translations,
    ).toEqual({ en: "New English", th: "ใหม่ล่าสุด" });
  });

  it("Edit starts from the server's copy, not the one this tab loaded", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("table", { name: "Terms by category" });
    // Since the page loaded, Category renamed Fashion and another admin saved Thai.
    api.listTermsCategories.mockResolvedValue([
      category("cat-fashion", "Fashion & Beauty", { icon_key: "beauty" }),
      CATEGORIES[1],
      CATEGORIES[2],
    ]);
    api.listCategoryPolicies.mockResolvedValue(
      policiesWithFashionThai("ข้อความจากแอดมินอื่น"),
    );
    await user.click(
      screen.getByRole("button", { name: "Edit terms for Fashion" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Terms: Fashion & Beauty",
    });
    expect(termsBox(dialog).value).toBe("ข้อความจากแอดมินอื่น");
  });

  it("a save reads the server again and lays only the changed boxes over it", async () => {
    const { user, dialog } = await openEditor("Fashion");
    // While the pop-up is open: a rename and new icon on Category, new Thai elsewhere.
    api.listTermsCategories.mockResolvedValue([
      category("cat-fashion", "Fashion & Beauty", { icon_key: "beauty" }),
      CATEGORIES[1],
      CATEGORIES[2],
    ]);
    api.listCategoryPolicies.mockResolvedValue(
      policiesWithFashionThai("ไทยจากอีกแท็บ"),
    );
    await user.click(within(dialog).getByRole("button", { name: "English" }));
    fireEvent.change(termsBox(dialog), { target: { value: "New English" } });
    await user.click(
      within(dialog).getByRole("button", { name: "Save terms" }),
    );
    await waitFor(() => {
      expect(api.saveCategoryTerms).toHaveBeenCalledTimes(1);
    });
    const input = api.saveCategoryTerms.mock.calls[0][0];
    expect(input.categoryName).toBe("Fashion & Beauty");
    expect(input.iconKey).toBe("beauty");
    expect(input.policy.terms.translations).toEqual({
      en: "New English",
      th: "ไทยจากอีกแท็บ",
    });
    expect(
      await screen.findByText("Terms saved for Fashion & Beauty"),
    ).toBeTruthy();
  });

  it("a box the server changed after Edit is refused, never overwritten", async () => {
    const { user, dialog } = await openEditor("Fashion");
    api.listCategoryPolicies.mockResolvedValue(
      policiesWithFashionThai("ไทยจากอีกแท็บ"),
    );
    fireEvent.change(termsBox(dialog), { target: { value: "ไทยของฉัน" } });
    await user.click(
      within(dialog).getByRole("button", { name: "Save terms" }),
    );
    expect(
      await within(dialog).findByText(
        "The saved Thai terms changed after you pressed Edit. Copy your text, press Discard, and press Edit again to start from the saved copy.",
      ),
    ).toBeTruthy();
    expect(api.saveCategoryTerms).not.toHaveBeenCalled();
    expect(termsBox(dialog).value).toBe("ไทยของฉัน");
  });

  it("when the server's copy cannot be read, nothing is written and its words show", async () => {
    const { user, dialog } = await openEditor("Fashion");
    api.listCategoryPolicies.mockRejectedValueOnce({
      response: { data: { message: "Policy list is down." } },
    });
    fireEvent.change(termsBox(dialog), { target: { value: "ใหม่" } });
    await user.click(
      within(dialog).getByRole("button", { name: "Save terms" }),
    );
    expect(
      await within(dialog).findByText("Policy list is down."),
    ).toBeTruthy();
    expect(api.saveCategoryTerms).not.toHaveBeenCalled();
    expect(termsBox(dialog).value).toBe("ใหม่");
  });

  it("a category retired after Edit is refused", async () => {
    const { user, dialog } = await openEditor("Fashion");
    api.listTermsCategories.mockResolvedValue([CATEGORIES[1], CATEGORIES[2]]);
    fireEvent.change(termsBox(dialog), { target: { value: "ใหม่" } });
    await user.click(
      within(dialog).getByRole("button", { name: "Save terms" }),
    );
    expect(
      await screen.findByText(
        "This category is no longer active on Category, so its terms cannot be saved here.",
      ),
    ).toBeTruthy();
    expect(api.saveCategoryTerms).not.toHaveBeenCalled();
  });

  it("finding 5: a name a save would rewrite is refused before any write", async () => {
    api.listTermsCategories.mockResolvedValue([
      category("cat-fashion", "Food  &  Drink"),
      CATEGORIES[1],
    ]);
    const user = userEvent.setup();
    renderPage();
    // Accessible names fold runs of spaces, so match the start only.
    await user.click(
      await screen.findByRole("button", { name: /^Edit terms for Food/ }),
    );
    const dialog = await screen.findByRole("dialog", { name: /^Terms: Food/ });
    fireEvent.change(termsBox(dialog), { target: { value: "ใหม่" } });
    await user.click(
      within(dialog).getByRole("button", { name: "Save terms" }),
    );
    // Read the alert's own text: a text matcher would fold the double spaces.
    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toBe(
      "Saving terms here would rename “Food  &  Drink” to “Food & Drink”. Rename it on Category first.",
    );
    expect(api.saveCategoryTerms).not.toHaveBeenCalled();
  });
});

describe("TermsPage: each rule has its own test (review round 1, finding 3)", () => {
  it("M1 a failed category list is Could not load, never No categories yet", async () => {
    api.listTermsCategories.mockRejectedValueOnce({
      response: { data: { message: "Category list is down." } },
    });
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Category list is down.")).toBeTruthy();
    expect(screen.queryByText("No categories yet")).toBeNull();
  });

  it("M2 while the terms load, no category is drawn as Not written yet", async () => {
    api.listCategoryPolicies.mockReturnValue(new Promise(() => {}));
    renderPage();
    await waitFor(() => {
      expect(api.listTermsCategories).toHaveBeenCalled();
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText("Loading terms")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText("Not written yet")).toBeNull();
  });

  it("M3 a category missing from the summary is a dash, never 0 brands", async () => {
    api.listTermsBrandCounts.mockResolvedValue({ "cat-travel": 1 });
    const { dialog } = await openEditor("Fashion");
    expect(
      await within(dialog).findByText("Brands on these terms: —"),
    ).toBeTruthy();
    expect(within(dialog).queryByText(/^0 brands/)).toBeNull();
  });

  it("M4 Escape does not close the pop-up while it saves", async () => {
    api.saveCategoryTerms.mockReturnValue(new Promise(() => {}));
    const { user, dialog } = await openEditor("Fashion");
    fireEvent.change(termsBox(dialog), { target: { value: "ใหม่" } });
    await user.click(
      within(dialog).getByRole("button", { name: "Save terms" }),
    );
    await within(dialog).findByRole("button", { name: "Saving…" });
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "Terms: Fashion" })).toBeTruthy();
  });

  it("M5 a refusal of a save from the unsaved bar reopens the pop-up with the server's words", async () => {
    api.saveCategoryTerms.mockRejectedValueOnce({
      response: { status: 409, data: { message: "Category is busy." } },
    });
    const { user, dialog } = await openEditor("Fashion");
    fireEvent.change(termsBox(dialog), { target: { value: "ใหม่" } });
    await user.keyboard("{Escape}");
    await user.click(
      screen.getByRole("button", { name: "Save terms for Fashion" }),
    );
    const again = await screen.findByRole("dialog", {
      name: "Terms: Fashion",
    });
    expect(await within(again).findByText("Category is busy.")).toBeTruthy();
    expect(termsBox(again).value).toBe("ใหม่");
  });

  it("M6 too-long English while Thai is shown switches the pop-up to English", async () => {
    const { user, dialog } = await openEditor("Travel");
    await user.click(within(dialog).getByRole("button", { name: "English" }));
    fireEvent.change(termsBox(dialog), {
      target: { value: "a".repeat(50_001) },
    });
    await user.click(
      within(dialog).getByRole("button", { name: "ไทย · Thai" }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Save terms" }),
    );
    expect(
      screen.getByText("The English text is too long to save."),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Back to the text" }));
    const back = screen.getByRole("dialog");
    expect(
      within(back)
        .getByRole("button", { name: "English" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(termsBox(back).value).toHaveLength(50_001);
  });

  it("M7 a viewer is told the list is read-only", async () => {
    perms.can = false;
    renderPage();
    await screen.findByRole("table", { name: "Terms by category" });
    expect(
      screen.getByText(
        "You can read this list. Changing terms needs worldwide Brands access.",
      ),
    ).toBeTruthy();
  });

  it("M8 closing with no changes leaves nothing to save behind", async () => {
    const { user, dialog } = await openEditor("Fashion");
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("region", { name: "Unsaved changes" })).toBe(
      null,
    );
    await user.click(
      screen.getByRole("button", { name: "Edit terms for Travel" }),
    );
    expect(
      await screen.findByRole("dialog", { name: "Terms: Travel" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("dialog", { name: "Discard the unsaved terms?" }),
    ).toBeNull();
  });
});

describe("TermsPage: the lower findings of review round 1", () => {
  it("finding 4: Escape after a refusal from the bar returns focus to the bar's Save", async () => {
    api.saveCategoryTerms.mockRejectedValueOnce({
      response: { status: 409, data: { message: "Category is busy." } },
    });
    const { user, dialog } = await openEditor("Travel");
    fireEvent.change(termsBox(dialog), { target: { value: "ใหม่" } });
    await user.keyboard("{Escape}");
    await user.click(
      screen.getByRole("button", { name: "Save terms for Travel" }),
    );
    const again = await screen.findByRole("dialog", {
      name: "Terms: Travel",
    });
    await within(again).findByText("Category is busy.");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Save terms for Travel" }),
    ).toHaveFocus();
  });

  it("finding 4: Escape after 1E from the bar returns focus to the bar's Save", async () => {
    const { user, dialog } = await openEditor("Travel");
    fireEvent.change(termsBox(dialog), {
      target: { value: "a".repeat(50_001) },
    });
    await user.keyboard("{Escape}");
    await user.click(
      screen.getByRole("button", { name: "Save terms for Travel" }),
    );
    expect(
      screen.getByRole("button", { name: "Back to the text" }),
    ).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(
      screen.getByRole("button", { name: "Save terms for Travel" }),
    ).toHaveFocus();
  });

  it("finding 6: the brand count is read only once Edit is pressed", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("table", { name: "Terms by category" });
    expect(api.listTermsBrandCounts).not.toHaveBeenCalled();
    await user.click(
      screen.getByRole("button", { name: "Edit terms for Fashion" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Terms: Fashion",
    });
    expect(
      await within(dialog).findByText("12 brands on these terms"),
    ).toBeTruthy();
    expect(api.listTermsBrandCounts).toHaveBeenCalledTimes(1);
  });

  it("finding 6: a viewer never reads the brand count", async () => {
    perms.can = false;
    renderPage();
    await screen.findByRole("table", { name: "Terms by category" });
    expect(api.listTermsBrandCounts).not.toHaveBeenCalled();
  });

  it("finding 8: no read-only note while the session is still loading", async () => {
    perms.can = false;
    perms.ready = false;
    renderPage();
    await screen.findByRole("table", { name: "Terms by category" });
    expect(screen.queryByText(/You can read this list/)).toBeNull();
  });
});

describe("TermsPage: the classic tab stays one press away (review round 1, finding 2)", () => {
  it("a writer gets the classic Policy tab for Retire, Delete content, templates and other languages", async () => {
    renderPage();
    await screen.findByRole("table", { name: "Terms by category" });
    expect(
      screen.getByText(
        /Retire a category, delete its content, start from a template, or change Japanese, Korean or Chinese terms on the/,
      ),
    ).toBeTruthy();
    const link = screen.getByRole("link", { name: "classic Policy tab" });
    expect(link.getAttribute("href")).toBe("/brands?tab=policy&classic=1");
  });
});

describe("TermsPage: each round-1 rule has its own test (review round 2, finding 1)", () => {
  it("R1 a picture-only save sends the picked file as the banner", async () => {
    const { user, dialog } = await openEditor("Fashion");
    const file = new File([new Uint8Array([1, 2, 3])], "banner.png", {
      type: "image/png",
    });
    await user.upload(
      within(dialog).getByLabelText("Banner picture") as HTMLInputElement,
      file,
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Save terms" }),
    );
    await waitFor(() => {
      expect(api.saveCategoryTerms).toHaveBeenCalledTimes(1);
    });
    expect(api.saveCategoryTerms.mock.calls[0][0].defaultBanner).toBe(file);
    expect(await screen.findByText("Terms saved for Fashion")).toBeTruthy();
  });

  it("R8 after a save there is nothing left to save", async () => {
    const { user, dialog } = await openEditor("Fashion");
    fireEvent.change(termsBox(dialog), { target: { value: "ใหม่" } });
    await user.click(
      within(dialog).getByRole("button", { name: "Save terms" }),
    );
    expect(await screen.findByText("Terms saved for Fashion")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("region", { name: "Unsaved changes" })).toBe(
      null,
    );
  });

  it("R12 R13 R16 while a save runs, nothing in the pop-up can change", async () => {
    api.saveCategoryTerms.mockReturnValue(new Promise(() => {}));
    const { user, dialog } = await openEditor("Fashion");
    fireEvent.change(termsBox(dialog), { target: { value: "ใหม่" } });
    await user.click(
      within(dialog).getByRole("button", { name: "Save terms" }),
    );
    await within(dialog).findByRole("button", { name: "Saving…" });
    expect(
      within(dialog).getByRole("button", { name: "Close" }),
    ).toBeDisabled();
    expect(
      within(dialog).getByRole("button", { name: "Cancel" }),
    ).toBeDisabled();
    expect(
      within(dialog).getByRole("button", { name: "ไทย · Thai" }),
    ).toBeDisabled();
    expect(
      within(dialog).getByRole("button", { name: "English" }),
    ).toBeDisabled();
    expect(termsBox(dialog)).toBeDisabled();
    expect(within(dialog).getByLabelText("Banner text")).toBeDisabled();
    expect(within(dialog).getByLabelText("Banner picture")).toBeDisabled();
    expect(
      within(dialog).queryByRole("button", { name: /banner picture/ }),
    ).toBeNull();
  });

  it("R14 a retry with changed text gets a new request key", async () => {
    api.saveCategoryTerms.mockRejectedValueOnce(new Error("Network Error"));
    const { user, dialog } = await openEditor("Fashion");
    fireEvent.change(termsBox(dialog), { target: { value: "ใหม่" } });
    await user.click(
      within(dialog).getByRole("button", { name: "Save terms" }),
    );
    await within(dialog).findByRole("alert");
    fireEvent.change(termsBox(dialog), { target: { value: "ใหม่กว่า" } });
    await user.click(
      within(dialog).getByRole("button", { name: "Save terms" }),
    );
    await waitFor(() => {
      expect(api.saveCategoryTerms).toHaveBeenCalledTimes(2);
    });
    const [first, second] = api.saveCategoryTerms.mock.calls.map(
      (call) => call[0],
    );
    expect(second.policy.terms.translations.th).toBe("ใหม่กว่า");
    expect(second.requestKey).toMatch(/^policy-save-/);
    expect(second.requestKey).not.toBe(first.requestKey);
  });

  it("R3 opening moves focus to the terms box", async () => {
    const { dialog } = await openEditor("Fashion");
    expect(termsBox(dialog)).toHaveFocus();
  });

  it("#5210 a focus move behind the pop-up (Cmd/Ctrl+K, a script) comes back to the terms box", async () => {
    const { dialog } = await openEditor("Fashion");
    expect(termsBox(dialog)).toHaveFocus();
    screen.getByRole("button", { name: "Edit terms for Travel" }).focus();
    expect(termsBox(dialog)).toHaveFocus();
  });

  it("R2 Tab and Shift+Tab stay inside the pop-up", async () => {
    const { user, dialog } = await openEditor("Fashion");
    fireEvent.change(termsBox(dialog), { target: { value: "ใหม่" } });
    const close = within(dialog).getByRole("button", { name: "Close" });
    const save = within(dialog).getByRole("button", { name: "Save terms" });
    save.focus();
    await user.tab();
    expect(close).toHaveFocus();
    await user.tab({ shift: true });
    expect(save).toHaveFocus();
  });

  it("R18 when Edit cannot read the server, it opens on the copy on screen", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("table", { name: "Terms by category" });
    api.listCategoryPolicies.mockRejectedValueOnce(new Error("Network Error"));
    await user.click(
      screen.getByRole("button", { name: "Edit terms for Fashion" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Terms: Fashion",
    });
    expect(termsBox(dialog).value).toBe("ต้องรอร้านค้าอนุมัติ");
  });

  it("R4 every Edit starts in Thai", async () => {
    const { user, dialog } = await openEditor("Fashion");
    await user.click(within(dialog).getByRole("button", { name: "English" }));
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await user.click(
      screen.getByRole("button", { name: "Edit terms for Travel" }),
    );
    const travel = await screen.findByRole("dialog", {
      name: "Terms: Travel",
    });
    expect(
      within(travel)
        .getByRole("button", { name: "ไทย · Thai" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("R5 typing clears a refusal that no longer applies", async () => {
    api.saveCategoryTerms.mockRejectedValueOnce({
      response: { status: 409, data: { message: "Category is busy." } },
    });
    const { user, dialog } = await openEditor("Fashion");
    fireEvent.change(termsBox(dialog), { target: { value: "ใหม่" } });
    await user.click(
      within(dialog).getByRole("button", { name: "Save terms" }),
    );
    expect(await within(dialog).findByText("Category is busy.")).toBeTruthy();
    fireEvent.change(termsBox(dialog), { target: { value: "ใหม่อีก" } });
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });
});

describe("TermsPage: the lower findings of review round 2", () => {
  it("finding 5 (and R7): the pressed Edit says Opening…, and no other Edit can start", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("table", { name: "Terms by category" });
    let release: () => void = () => {};
    api.listCategoryPolicies.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(POLICIES.map((policy) => ({ ...policy })));
        }),
    );
    const fashion = screen.getByRole("button", {
      name: "Edit terms for Fashion",
    });
    const travel = screen.getByRole("button", {
      name: "Edit terms for Travel",
    });
    await user.click(fashion);
    expect(fashion.textContent).toBe("Opening…");
    expect(fashion.getAttribute("aria-busy")).toBe("true");
    // The pressed Edit stays on, so a browser keeps focus on it (finding 4).
    expect(fashion).not.toBeDisabled();
    expect(fashion).toHaveFocus();
    expect(travel.textContent).toBe("Edit");
    expect(travel.getAttribute("aria-busy")).toBeNull();
    expect(travel).toBeDisabled();
    // A second press on the opening Edit, and a press on another, do nothing.
    await user.click(fashion);
    fireEvent.click(travel);

    release();
    expect(
      await screen.findByRole("dialog", { name: "Terms: Fashion" }),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Terms: Travel" })).toBeNull();
    // Read on load and once for the one Edit.
    expect(api.listCategoryPolicies).toHaveBeenCalledTimes(2);
    expect(fashion.textContent).toBe("Edit");
  });

  it("finding 2: Discard and edit drops the old draft at once, so the bar cannot save it", async () => {
    const { user, dialog } = await openEditor("Fashion");
    fireEvent.change(termsBox(dialog), { target: { value: "DISCARDED" } });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    let release: () => void = () => {};
    api.listCategoryPolicies.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(POLICIES.map((policy) => ({ ...policy })));
        }),
    );
    await user.click(
      screen.getByRole("button", { name: "Edit terms for Travel" }),
    );
    await user.click(
      within(
        screen.getByRole("dialog", { name: "Discard the unsaved terms?" }),
      ).getByRole("button", { name: "Discard and edit Travel" }),
    );
    // Travel's read is still out: the discarded Fashion draft is gone already.
    expect(screen.queryByRole("region", { name: "Unsaved changes" })).toBe(
      null,
    );
    expect(
      screen.queryByRole("button", { name: "Save terms for Fashion" }),
    ).toBeNull();

    release();
    const travel = await screen.findByRole("dialog", {
      name: "Terms: Travel",
    });
    fireEvent.change(termsBox(travel), { target: { value: "Travel draft" } });
    expect(termsBox(travel).value).toBe("Travel draft");
    expect(api.saveCategoryTerms).not.toHaveBeenCalled();
  });

  it("finding 3: terms deleted on the classic tab after Edit are named, not 'write the terms'", async () => {
    const { user, dialog } = await openEditor("Fashion");
    api.listCategoryPolicies.mockResolvedValue(
      POLICIES.filter((policy) => policy.category_id !== "cat-fashion").map(
        (policy) => ({ ...policy }),
      ),
    );
    fireEvent.change(within(dialog).getByLabelText("Banner text"), {
      target: { value: "ช้อปรับเงินคืน" },
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Save terms" }),
    );
    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toBe(
      "The saved terms were deleted after you pressed Edit. Copy your text, press Discard, and press Edit again to start from the saved copy.",
    );
    expect(api.saveCategoryTerms).not.toHaveBeenCalled();
  });

  it("finding 4: focus stays in the pop-up while it saves and comes back to Save after a refusal", async () => {
    let refuse: (reason: unknown) => void = () => {};
    api.saveCategoryTerms.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          refuse = reject;
        }),
    );
    const { user, dialog } = await openEditor("Fashion");
    fireEvent.change(termsBox(dialog), { target: { value: "ใหม่" } });
    await user.click(
      within(dialog).getByRole("button", { name: "Save terms" }),
    );
    await waitFor(() => {
      expect(api.saveCategoryTerms).toHaveBeenCalledTimes(1);
    });
    // The pressed Save is off now; focus is on the pop-up, not a dead button.
    expect(dialog).toHaveFocus();

    refuse({
      response: { status: 409, data: { message: "Category is busy." } },
    });
    expect(await within(dialog).findByText("Category is busy.")).toBeTruthy();
    expect(
      within(dialog).getByRole("button", { name: "Save terms" }),
    ).toHaveFocus();
  });

  it("finding 4: after a save, focus goes back to the row's Edit once it is on again", async () => {
    const { user, dialog, edit } = await openEditor("Fashion");
    const disabledWhenFocused: boolean[] = [];
    const focus = HTMLElement.prototype.focus;
    const spy = vi
      .spyOn(HTMLElement.prototype, "focus")
      .mockImplementation(function (this: HTMLElement, options) {
        if (this === edit) {
          disabledWhenFocused.push((this as HTMLButtonElement).disabled);
        }
        return focus.call(this, options);
      });
    try {
      fireEvent.change(termsBox(dialog), { target: { value: "ใหม่" } });
      await user.click(
        within(dialog).getByRole("button", { name: "Save terms" }),
      );
      expect(await screen.findByText("Terms saved for Fashion")).toBeTruthy();
    } finally {
      spy.mockRestore();
    }
    // A browser will not focus a disabled button: focus would land on <body>.
    expect(disabledWhenFocused).toEqual([false]);
    expect(edit).toHaveFocus();
  });
});

describe("TermsPage below 768px (#5707 S12)", () => {
  usePhoneWindow();

  it("draws each category as a card with its terms, languages and Edit button, and no More details that only repeats its name", async () => {
    renderPage();
    await screen.findByRole("list", { name: "Terms by category" });
    const cards = expectCards("Terms by category", "Fashion");
    expect(cards).toHaveLength(3);
    expectCardParts(cards[0], {
      facts: ["Terms", "Languages"],
      folded: [],
      action: "Edit terms for Fashion",
    });
    expect(within(cards[0]).getByText("Written")).toBeTruthy();
    expect(within(cards[0]).getByText("English, Thai")).toBeTruthy();
    expect(within(cards[2]).getByText("Not written yet")).toBeTruthy();
  });

  it("a viewer's cards have no Edit button and no empty action group", async () => {
    perms.can = false;
    renderPage();
    await screen.findByRole("list", { name: "Terms by category" });
    const cards = expectCards("Terms by category", "Fashion");
    expectCardParts(cards[0], { facts: ["Terms", "Languages"], folded: [] });
    expect(
      screen.queryByRole("button", { name: /^Edit terms for/ }),
    ).toBeNull();
    expect(
      within(cards[0]).queryByRole("group", { name: /^Actions for/ }),
    ).toBeNull();
  });
});
