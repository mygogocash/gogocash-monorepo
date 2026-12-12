import { expect, type Page } from "@playwright/test";

import {
  nodeKeepsTag,
  openAt,
  resizeTo,
  SIZES,
  tagNode,
  test,
} from "./desktop-line-support";

/**
 * What a member has done on a page survives the window crossing a layout line
 * and coming back: the 1024 dp desktop line, and the 768 dp profile rail line.
 * Typed words, an open sheet, a chosen tab or topic, a step of a form.
 *
 * The crossing is a resize of one open page. There is no reload: a reload
 * would lose state in any design. Each test names the merged fix it proves.
 *
 * Some pages are the same React tree on both sides of a line, so their nodes
 * are the very same elements afterwards (the "same node" tests). Others draw a
 * phone guide below 1024 and a different desktop page from it, so only the
 * state, not the node, can carry across.
 */

const BELOW = SIZES.w1023;
const DESKTOP = SIZES.w1024;

test.describe("the same node on both sides of a line", () => {
  // #9006: the root chrome used to return a different element above and below
  // 1024, so every routed screen under it was rebuilt at the crossing.
  const desktopLine = [
    { name: "Notifications", route: "/notifications", node: "notifications-guide-screen" },
    { name: "All services", route: "/services", node: "guide-services-screen" },
    { name: "Search", route: "/search", node: "search-guide-screen" },
    { name: "MyCashback", route: "/profile/mycashback", node: "mycashback-setup-content" },
  ];
  for (const { name, node, route } of desktopLine) {
    test(`${name} is not rebuilt at 1024 (#9006)`, async ({ page }) => {
      await openAt(page, route, BELOW);
      const screen = page.getByTestId(node);
      await expect(screen).toBeVisible();
      await tagNode(screen, "desktop-line");

      await resizeTo(page, DESKTOP);
      await expect(page.getByTestId("desktop-route-chrome")).toBeVisible();
      expect(await nodeKeepsTag(screen, "desktop-line")).toBe(true);

      await resizeTo(page, BELOW);
      await expect(page.getByTestId("desktop-route-chrome")).toHaveCount(0);
      expect(await nodeKeepsTag(screen, "desktop-line")).toBe(true);
    });
  }

  // #9012: the account page shell used to wrap its page in a different element
  // once the profile rail showed (768 wide with 600 of height). Quest and
  // Personal information show no rail there and were never rebuilt, so they are
  // not listed. The rail's own test id came with the fix, so the rail is found
  // by its Profile row, which is there with and without the fix.
  const railRow = (page: Page) =>
    page.getByRole("button", { exact: true, name: "Profile" });
  const railLine = [
    { name: "Profile", route: "/profile", node: "guide-profile-name" },
    { name: "Wallet", route: "/wallet", node: "guide-wallet-title" },
    { name: "MyCashback", route: "/profile/mycashback", node: "mycashback-setup-content" },
  ];
  for (const { name, node, route } of railLine) {
    test(`${name} is not rebuilt when the profile rail comes and goes (#9012)`, async ({
      page,
    }) => {
      await openAt(page, route, SIZES.w767);
      const body = page.getByTestId(node);
      await expect(body).toBeVisible();
      await expect(railRow(page)).toHaveCount(0);
      await tagNode(body, "rail-line");

      await resizeTo(page, SIZES.w802);
      await expect(railRow(page)).toHaveCount(1);
      expect(await nodeKeepsTag(body, "rail-line")).toBe(true);

      await resizeTo(page, SIZES.w767);
      await expect(railRow(page)).toHaveCount(0);
      expect(await nodeKeepsTag(body, "rail-line")).toBe(true);
    });
  }
});

test.describe("a page that opens at desktop width and has no desktop page goes home", () => {
  // #9062 and #9074 kept this: only a visit that starts at 1024 or more goes
  // home. Crossing 1024 with the page open must not.
  for (const route of ["/search", "/services"]) {
    test(`${route} at 1024 goes home`, async ({ page }) => {
      await openAt(page, route, DESKTOP);
      await expect(page).toHaveURL(/\/$/);
    });
  }
});

test.describe("FAQs (#9064)", () => {
  test("words typed and a question opened on the phone guide come back", async ({
    page,
  }) => {
    await openAt(page, "/faqs", BELOW);
    const search = page.getByPlaceholder("Search questions");
    await search.fill("What is GoGoCash");
    const question = page.getByRole("button", { name: "What is GoGoCash?" });
    await question.click();
    await expect(question).toHaveAttribute("aria-expanded", "true");

    await resizeTo(page, DESKTOP);
    await expect(page.getByTestId("desktop-route-chrome")).toBeVisible();
    await expect(page.getByTestId("faqs-guide")).toHaveCount(0);

    await resizeTo(page, BELOW);
    await expect(page.getByTestId("faqs-guide")).toBeVisible();
    await expect(search).toHaveValue("What is GoGoCash");
    await expect(question).toHaveAttribute("aria-expanded", "true");
  });

  test("a topic picked on the phone guide is still picked", async ({ page }) => {
    await openAt(page, "/faqs", BELOW);
    await page.getByRole("button", { name: "GoGoPass" }).click();
    await expect(
      page.getByRole("heading", { name: "GoGoPass membership" }),
    ).toBeVisible();

    await resizeTo(page, DESKTOP);
    await expect(page.getByTestId("desktop-route-chrome")).toBeVisible();
    await resizeTo(page, BELOW);

    await expect(
      page.getByRole("button", { name: "GoGoPass" }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(
      page.getByRole("heading", { name: "GoGoPass membership" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Earning cashback" }),
    ).toHaveCount(0);
  });

  test("a question opened on the desktop page is still open", async ({ page }) => {
    await openAt(page, "/faqs", DESKTOP);
    const cashback = page.getByTestId("faq-group-cashback");
    const second = cashback.getByTestId("faq-question-1");
    await second.click();
    await expect(second).toHaveAttribute("aria-expanded", "true");
    await expect(cashback.getByTestId("faq-question-0")).toHaveAttribute(
      "aria-expanded",
      "false",
    );

    await resizeTo(page, BELOW);
    await expect(page.getByTestId("faqs-guide")).toBeVisible();
    await resizeTo(page, DESKTOP);

    await expect(second).toHaveAttribute("aria-expanded", "true");
    await expect(cashback.getByTestId("faq-question-0")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });
});

test.describe("directory guides keep an open sort sheet (#9072, #9076)", () => {
  const pages = [
    { guide: "shops-guide-screen", name: "Shops", route: "/shops" },
    { guide: "shops-guide-screen", name: "Brands", route: "/brand" },
    { guide: "shops-guide-screen", name: "a category", route: "/category/Travel" },
    { guide: "discover-guide-screen", name: "Discover", route: "/discover" },
  ];
  for (const { guide, name, route } of pages) {
    test(`${name}: the sheet is open again after the window crosses 1024 and back`, async ({
      page,
    }) => {
      await openAt(page, route, BELOW);
      await page.getByTestId("shops-sort-button").click();
      await expect(page.getByTestId("shops-sort-sheet")).toBeVisible();

      await resizeTo(page, DESKTOP);
      await expect(page.getByTestId("desktop-route-chrome")).toBeVisible();
      await expect(page.getByTestId(guide)).toHaveCount(0);
      await expect(page.getByTestId("shops-sort-sheet")).toHaveCount(0);

      await resizeTo(page, BELOW);
      await expect(page.getByTestId(guide)).toBeVisible();
      await expect(page.getByTestId("shops-sort-sheet")).toBeVisible();
    });

    // A guard: this also held before #9072. The sheet must not come back open.
    test(`${name}: a sort picked closes the sheet for good`, async ({ page }) => {
      await openAt(page, route, BELOW);
      await page.getByTestId("shops-sort-button").click();
      await page
        .getByTestId("shops-sort-sheet")
        .getByTestId(/^shops-option-/)
        .first()
        .click();
      await expect(page.getByTestId("shops-sort-sheet")).toHaveCount(0);

      await resizeTo(page, DESKTOP);
      await expect(page.getByTestId("desktop-route-chrome")).toBeVisible();
      await resizeTo(page, BELOW);
      await expect(page.getByTestId(guide)).toBeVisible();
      await expect(page.getByTestId("shops-sort-sheet")).toHaveCount(0);
    });

    // #9076: the page stays mounted under the page the member goes to, so a
    // sheet kept open through the widening used to be drawn again, still open,
    // when the window narrowed while the member was elsewhere.
    test(`${name}: a sheet left open is closed once the member has gone elsewhere`, async ({
      page,
    }) => {
      await openAt(page, route, BELOW);
      await page.getByTestId("shops-sort-button").click();
      await expect(page.getByTestId("shops-sort-sheet")).toBeVisible();

      await resizeTo(page, DESKTOP);
      const header = page.getByTestId("desktop-route-chrome");
      await expect(header).toBeVisible();
      await header.locator('a[href="/quest"]').first().click();
      await expect(page).toHaveURL(/\/quest$/);

      await resizeTo(page, BELOW);
      await expect(page.getByTestId("guide-quest-title")).toBeVisible();
      await expect(page.getByTestId("shops-sort-sheet")).toHaveCount(0);
    });
  }
});

test.describe("My Rating Score (#9066)", () => {
  test("the What you get tab is still the tab", async ({ page }) => {
    await openAt(page, "/credit-score", BELOW);
    const perks = page.getByRole("tab", { name: "What you get" });
    await perks.click();
    await expect(perks).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("score-guide-perks-Bronze")).toBeVisible();

    await resizeTo(page, DESKTOP);
    await expect(page.getByTestId("desktop-route-chrome")).toBeVisible();
    await expect(page.getByTestId("score-guide-screen")).toHaveCount(0);

    await resizeTo(page, BELOW);
    await expect(perks).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("score-guide-perks-Bronze")).toBeVisible();
    await expect(page.getByTestId("score-guide-todo")).toHaveCount(0);
  });
});

test.describe("All services and Search keep their words and mode (#9074, #9062)", () => {
  test("Edit stays open on All services, and the page does not go home", async ({
    page,
  }) => {
    await openAt(page, "/services", BELOW);
    await page.getByRole("button", { name: "Edit" }).click();
    await expect(page.getByTestId("guide-services-editing")).toBeVisible();

    await resizeTo(page, DESKTOP);
    await expect(page.getByTestId("desktop-route-chrome")).toBeVisible();
    await expect(page).toHaveURL(/\/services$/);
    await expect(page.getByTestId("guide-services-editing")).toBeVisible();

    await resizeTo(page, BELOW);
    await expect(page.getByTestId("guide-services-editing")).toBeVisible();
    await expect(page).toHaveURL(/\/services$/);
  });

  test("words typed into Search are still there, and the page does not go home", async ({
    page,
  }) => {
    await openAt(page, "/search", BELOW);
    const words = page.getByTestId("mobile-search-input");
    await words.fill("Shopee");

    await resizeTo(page, DESKTOP);
    await expect(page.getByTestId("desktop-route-chrome")).toBeVisible();
    await expect(page).toHaveURL(/\/search$/);
    await expect(words).toHaveValue("Shopee");

    await resizeTo(page, BELOW);
    await expect(words).toHaveValue("Shopee");
    await expect(page).toHaveURL(/\/search$/);
  });
});

test.describe("saved, wallet and invite lists keep their place", () => {
  test("Favourites: the Shops tab and a search (#9060)", async ({ page }) => {
    await openAt(page, "/favorite", BELOW);
    await page.getByRole("tab", { name: "Shops" }).click();
    const guideSearch = page.getByLabel("Search partners");
    await guideSearch.fill("box");

    await resizeTo(page, DESKTOP);
    await expect(page.getByTestId("desktop-route-chrome")).toBeVisible();
    await expect(page.getByPlaceholder("Search brands", { exact: true })).toHaveValue("box");

    await resizeTo(page, BELOW);
    await expect(page.getByRole("tab", { name: "Shops" })).toHaveAttribute("aria-selected", "true");
    await expect(guideSearch).toHaveValue("box");
  });

  test("Wallet: a search and the Earned tab (#9056)", async ({ page }) => {
    await openAt(page, "/wallet", BELOW);
    const guideSearch = page.getByPlaceholder("Search shop or transaction ID");
    await guideSearch.fill("Glow");
    await page.getByRole("tab", { name: "Earned" }).click();

    await resizeTo(page, DESKTOP);
    await expect(page.getByTestId("desktop-route-chrome")).toBeVisible();
    await expect(page.getByPlaceholder("Search", { exact: true })).toHaveValue("Glow");
    await expect(page.getByRole("tab", { name: "Earning Transactions" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    await resizeTo(page, BELOW);
    await expect(guideSearch).toHaveValue("Glow");
    await expect(page.getByRole("tab", { name: "Earned" })).toHaveAttribute("aria-selected", "true");
  });

  test("Invite friends: the friends filter on the guide is the page's tab (#9058)", async ({
    page,
  }) => {
    await openAt(page, "/referral", BELOW);
    await page.getByRole("tab", { name: "My friends" }).click();
    const chip = page.getByRole("button", { name: "Created Account" });
    await chip.click();
    await expect(chip).toHaveAttribute("aria-pressed", "true");

    await resizeTo(page, DESKTOP);
    await expect(page.getByTestId("desktop-route-chrome")).toBeVisible();
    await expect(page.getByRole("tab", { name: "Created Account" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    await resizeTo(page, BELOW);
    await expect(page.getByRole("tab", { name: "My friends" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(chip).toHaveAttribute("aria-pressed", "true");
  });

  test("Invite friends: a search on the desktop page is kept (#9058)", async ({ page }) => {
    await openAt(page, "/referral", DESKTOP);
    await page.getByRole("tab", { name: "Shopped with Us" }).click();
    const search = page.getByPlaceholder("Search", { exact: true });
    await search.fill("friend_0");

    await resizeTo(page, BELOW);
    await page.getByRole("tab", { name: "My friends" }).click();
    await expect(page.getByRole("button", { name: "Shopped with Us" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await resizeTo(page, DESKTOP);
    await expect(page.getByRole("tab", { name: "Shopped with Us" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(search).toHaveValue("friend_0");
  });
});

test.describe("the legal pages keep the language the member chose to read in (#9070)", () => {
  const articles = [
    { article: "privacy-notice-article", name: "Privacy Notice", route: "/privacy-notice" },
    { article: "terms-of-service-article", name: "Terms of Service", route: "/terms-of-service" },
  ];
  for (const { article, name, route } of articles) {
    test(`${name}: Thai stays picked across 1024 and back`, async ({ page }) => {
      const readsIn = async () => {
        const text = (await page.getByTestId(article).textContent()) ?? "";
        const thai = text.match(/[\u0e00-\u0e7f]/g)?.length ?? 0;
        const latin = text.match(/[A-Za-z]/g)?.length ?? 0;
        return thai > latin ? "th" : "en";
      };
      await openAt(page, route, BELOW);
      const thai = page.getByRole("tab", { name: "ไทย" });
      await thai.click();
      await expect(thai).toHaveAttribute("aria-selected", "true");
      await expect.poll(readsIn).toBe("th");

      await resizeTo(page, DESKTOP);
      await expect(page.getByTestId("account-profile-rail")).toBeVisible();
      await expect(thai).toHaveAttribute("aria-selected", "true");
      await expect.poll(readsIn).toBe("th");

      await resizeTo(page, BELOW);
      await expect(page.getByTestId("account-profile-rail")).toHaveCount(0);
      await expect(thai).toHaveAttribute("aria-selected", "true");
      await expect.poll(readsIn).toBe("th");
    });
  }
});

test.describe("forms keep what the member typed, and the step they are on", () => {
  // None of these presses a final button (Save, Withdraw, Submit, Delete).

  // A filled floating-label field on the wide page drops its placeholder and
  // has no label of its own. Each field is read under the label text of the
  // wrapper that holds it (the nearest ancestor with text, minus a required
  // star), as { label: value }, so a value in the wrong field does not pass.
  const wideFieldValues = (page: Page) =>
    page.locator("input, textarea").evaluateAll((fields) => {
      const found: Record<string, string> = {};
      for (const field of fields) {
        let holder = field.parentElement;
        for (let hops = 0; holder && hops < 4 && !holder.innerText.trim(); hops++) {
          holder = holder.parentElement;
        }
        const label = (holder?.innerText ?? "")
          .replace(/\s+/g, " ")
          .replace(/\s*\*$/, "")
          .trim();
        if (label) {
          found[label] = (field as HTMLInputElement).value;
        }
      }
      return found;
    });

  test("Missing orders: a claim typed on the phone page is on the wide page (#9022)", async ({
    page,
  }) => {
    await openAt(page, "/missing-orders", BELOW);
    await page.getByRole("button", { name: /^Store or marketplace/ }).click();
    await page.getByRole("button", { exact: true, name: "Shopee" }).click();
    const orderId = page.getByLabel("Order ID", { exact: true });
    await orderId.fill("GC-2026-0001");
    await page.getByLabel("Purchase Amount in THB", { exact: true }).fill("1250");
    await page.getByLabel("Purchase Date", { exact: true }).fill("2026-10-01");

    await resizeTo(page, DESKTOP);
    await expect(page.getByTestId("desktop-route-chrome")).toBeVisible();
    await expect(page.getByTestId("missing-guide-fill")).toHaveCount(0);
    await expect.poll(() => wideFieldValues(page)).toMatchObject({
      "Order ID": "GC-2026-0001",
      "Purchase Amount in THB": "1250",
      "Purchase Date": "2026-10-01",
    });
    await expect(
      page.getByRole("button", { name: /^Store or marketplace.*Shopee/ }),
    ).toBeVisible();

    await resizeTo(page, BELOW);
    await expect(page.getByTestId("missing-guide-fill")).toBeVisible();
    await expect(orderId).toHaveValue("GC-2026-0001");
    await expect(page.getByLabel("Purchase Amount in THB", { exact: true })).toHaveValue("1250");
    await expect(page.getByLabel("Purchase Date", { exact: true })).toHaveValue("2026-10-01");
    await expect(
      page.getByRole("button", { name: /^Store or marketplace, Shopee/ }),
    ).toBeVisible();
  });

  test("Delete account: the typed word is still typed (#9044)", async ({ page }) => {
    await openAt(page, "/language", BELOW);
    await page.getByRole("button", { exact: true, name: "Delete account" }).click();
    await expect(page.getByTestId("delete-guide-screen")).toBeVisible();
    const typed = page.getByLabel("Type DELETE to confirm");
    await typed.fill("DELETE");

    await resizeTo(page, DESKTOP);
    await expect(page.getByTestId("desktop-route-chrome")).toBeVisible();
    await expect(page.getByTestId("delete-guide-screen")).toHaveCount(0);
    await expect(page.getByTestId("deletion-closure-payout")).toBeVisible();
    await expect(typed).toHaveValue("DELETE");

    await resizeTo(page, BELOW);
    await expect(page.getByTestId("delete-guide-screen")).toBeVisible();
    await expect(typed).toHaveValue("DELETE");
  });

  test("Payout method: the bank step and its typed boxes are the wide form's (#9052)", async ({
    page,
  }) => {
    await openAt(page, "/method/create", BELOW);
    await page.getByTestId("method-kind-bank").click();
    await expect(page.getByTestId("method-bank-picker")).toBeVisible();
    const number = page.getByLabel("Account Number", { exact: true });
    const thaiName = page.getByLabel("Account name (Thai)", { exact: true });
    const englishName = page.getByLabel("Account name (English)", { exact: true });
    await number.fill("1234567890");
    await thaiName.fill("สมชาย ใจดี");
    await englishName.fill("Somchai Jaidee");

    await resizeTo(page, DESKTOP);
    await expect(page.getByTestId("desktop-route-chrome")).toBeVisible();
    await expect(page.getByTestId("method-guide-screen")).toHaveCount(0);
    await expect(page.getByPlaceholder("Select bank (e.g. SCB, Kasikorn)")).toBeVisible();
    await expect.poll(() => wideFieldValues(page)).toMatchObject({
      "Account Number": "1234567890",
      "Account Owner Name": "สมชาย ใจดี",
      "Owner English Name": "Somchai Jaidee",
    });

    await resizeTo(page, BELOW);
    await expect(page.getByTestId("method-bank-picker")).toBeVisible();
    await expect(number).toHaveValue("1234567890");
    await expect(thaiName).toHaveValue("สมชาย ใจดี");
    await expect(englishName).toHaveValue("Somchai Jaidee");
  });

  test("Payout method: a kind picked on the wide form is the form the phone opens on (#9052)", async ({
    page,
  }) => {
    await openAt(page, "/method/create", BELOW);
    await page.getByTestId("method-kind-bank").click();
    await expect(page.getByTestId("method-bank-picker")).toBeVisible();

    await resizeTo(page, DESKTOP);
    await expect(page.getByTestId("desktop-route-chrome")).toBeVisible();
    await page.getByRole("tab", { exact: true, name: "PromptPay" }).click();
    await expect(page.getByPlaceholder("Phone number or 13-digit ID")).toBeVisible();

    await resizeTo(page, BELOW);
    await expect(page.getByTestId("method-guide-screen")).toBeVisible();
    await expect(page.getByLabel("PromptPay Code")).toBeVisible();
    await expect(page.getByTestId("method-bank-picker")).toHaveCount(0);
  });

  // Guards, not proofs of #9025 and #9029: their own cases need a crypto wallet
  // or a server that asks for proof, which the fixtures do not have. What these
  // keep is the rule they share (D1 c): the member's own pick of a saved
  // account, and the amount, stay at every width. The fixtures hold two
  // accounts, Kasikorn (the default) and Bangkok, so the pick is the second one:
  // a default that refilled the pick would show.
  test("Withdraw: an amount and a non-default account picked on the phone page are on the wide page", async ({
    page,
  }) => {
    await openAt(page, "/withdraw", BELOW);
    await expect(page.getByTestId("withdraw-guide-screen")).toBeVisible();
    await page.getByRole("button", { exact: true, name: "฿500" }).click();
    const phoneAmount = page.getByLabel("Amount", { exact: true });
    await expect(phoneAmount).toHaveValue(/^500(\.00)?$/);
    await page.getByRole("button", { name: /^Withdraw to account/ }).click();
    await page.getByRole("option", { exact: true, name: "Bangkok Bank ****3210" }).click();
    const phoneAccount = page.getByRole("button", {
      name: /^Withdraw to account: Bangkok Bank/,
    });
    await expect(phoneAccount).toBeVisible();

    await resizeTo(page, DESKTOP);
    await expect(page.getByTestId("desktop-route-chrome")).toBeVisible();
    await expect(page.getByTestId("withdraw-guide-screen")).toHaveCount(0);
    await expect(page.getByLabel("Enter Amount to Withdraw")).toHaveValue(/^500(\.00)?$/);
    await expect(
      page.getByRole("button", { name: /^Select your bank: Bangkok Bank/ }),
    ).toBeVisible();

    await resizeTo(page, BELOW);
    await expect(page.getByTestId("withdraw-guide-screen")).toBeVisible();
    await expect(phoneAmount).toHaveValue(/^500(\.00)?$/);
    await expect(phoneAccount).toBeVisible();
  });

  test("Withdraw: a non-default account picked on the wide page is the phone page's", async ({
    page,
  }) => {
    await openAt(page, "/withdraw", DESKTOP);
    await expect(page.getByTestId("desktop-route-chrome")).toBeVisible();
    await page.getByTestId("withdraw-bank-select").click();
    await page.getByRole("button", { exact: true, name: "Bangkok Bank" }).click();
    const wideAccount = page.getByRole("button", {
      name: /^Select your bank: Bangkok Bank/,
    });
    await expect(wideAccount).toBeVisible();

    await resizeTo(page, BELOW);
    await expect(page.getByTestId("withdraw-guide-screen")).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^Withdraw to account: Bangkok Bank/ }),
    ).toBeVisible();

    await resizeTo(page, DESKTOP);
    await expect(page.getByTestId("desktop-route-chrome")).toBeVisible();
    await expect(wideAccount).toBeVisible();
  });
});

test.describe("Personal information keeps an open edit and its typing (D3)", () => {
  // Design H's page below 1024 holds no copy of its own: the screen holds the
  // open card and each changed field above its width switch. From 1024 today's
  // page shows and does not open in edit mode, so the edit waits above the
  // switch for the way back. Nothing here presses Save.
  test("a name typed in My information on the phone page is still typed in the open card", async ({
    page,
  }) => {
    await openAt(page, "/profile/info", BELOW);
    await page.getByRole("button", { exact: true, name: "Edit My information" }).click();
    const card = page.getByTestId("profile-info-my-info-edit");
    await expect(card).toBeVisible();
    const name = card.getByTestId("profile-info-name-input");
    await name.fill("Somchai J.");

    await resizeTo(page, DESKTOP);
    await expect(page.getByTestId("desktop-route-chrome")).toBeVisible();
    await expect(card).toHaveCount(0);

    await resizeTo(page, BELOW);
    await expect(card).toBeVisible();
    await expect(name).toHaveValue("Somchai J.");

    // Memory only: the typing is in neither browser store after the crossing.
    const stored = await page.evaluate(() =>
      [window.localStorage, window.sessionStorage]
        .flatMap((store) =>
          Array.from({ length: store.length }, (_, index) => {
            const key = store.key(index) ?? "";
            return `${key}=${store.getItem(key) ?? ""}`;
          }),
        )
        .join("\n"),
    );
    expect(stored).not.toContain("Somchai J.");
  });
});
