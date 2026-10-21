import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Same seams the sibling `customer-missing-orders.render` suite mocks — expo-localization
// reaches for a native global happy-dom does not provide, and the API client is not the
// behaviour under test here.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: vi.fn(),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({
    _id: "missing-orders-user",
    access_token: "missing-orders-user-token",
  }),
}));

// The claim list only mounts against a real backend (it renders nothing on fixtures), and
// the render harness defaults to fixtures. Pointed at a backend here so the "Under review"
// sub-section is exercised for real rather than passing on an empty tab.
vi.mock("@mobile/config/env", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/config/env")>();
  return {
    ...actual,
    getMobileEnv: () => ({
      ...actual.getMobileEnv(),
      accountDataSource: "backend",
      apiUrl: "https://api-staging.gogocash.co",
    }),
  };
});

import { CustomerMissingOrdersScreen } from "@mobile/screens/CustomerMissingOrdersScreen";
import { ToastProvider } from "@mobile/components/Toast";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { webMissingOrdersPage } from "@mobile/design/webDesignParity";

/*
 * Founder call 2026-08-14: Missing Orders splits into two sub-sections behind the shared
 * section tabs — "Create new" (the claim form and everything that supports filling it in)
 * and "Under review" (the claims already submitted).
 *
 * Only the claim-history card moves; the quick cards and FAQ stay with the form, because
 * they exist to help someone fill it in.
 *
 * The page title and its description sit ABOVE the tabs and stay on both, so a member
 * always knows which page they are on.
 */
function renderMissingOrders() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  // The claim rows consume useToast() for the order-id copy control, and useToast throws
  // without a provider — the app mounts one globally in AppProviders, so a direct mount
  // has to supply it too. Same pattern the other useToast-backed render suites use.
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ToastProvider, null, createElement(CustomerMissingOrdersScreen)),
    ),
  );
}

beforeEach(() => {
  vi.mocked(getSharedMobileApiClient).mockReset();
  vi.mocked(getSharedMobileApiClient).mockResolvedValue({
    // #1093 — the claim form's brand list comes from GET /offer/claim-brands (every
    // brand, live or not), so that path has to answer with a catalog rather than the
    // profile payload every other GET returns.
    get: vi.fn((path: string) =>
      path.startsWith("/offer/claim-brands")
        ? Promise.resolve({
            data: [{ id: "offer-shopee", brand: "Shopee", live: true }],
          })
        : Promise.resolve({ _id: "u1", provider: "phone" }),
    ),
    post: vi.fn(() =>
      Promise.resolve({ data: [], limit: 10, page: 1, total: 0, totalPages: 0 }),
    ),
    postFormData: vi.fn(),
  } as never);
});

const missingOrdersSource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../screens/CustomerMissingOrdersScreen.tsx",
  ),
  "utf8",
);

/** Pull one `StyleSheet.create` entry's body, comments stripped. */
function styleBody(source: string, name: string): string {
  // A style built from a shared helper is one line — `name: sectionHeaderStyle(colors),` —
  // with no `{` to open a block. Checked first, because the block pattern below would
  // otherwise run past it to the next `},` and report a NEIGHBOUR's declarations as this
  // style's.
  const shared = source.match(new RegExp(`\\n\\s{2,6}${name}: [A-Za-z][^\\n]*,\\n`));
  if (shared) return shared[0].trim();

  const match = source.match(
    new RegExp(`\\n\\s{2,6}${name}: \\{([\\s\\S]*?)\\n\\s{2,6}\\},`),
  );
  if (!match) throw new Error(`style "${name}" not found`);
  return match[1]
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (line) =>
        line &&
        !line.startsWith("//") &&
        !line.startsWith("*") &&
        !line.startsWith("/*"),
    )
    .join(" ");
}

/** The one declaration under test, e.g. "padding: 16,". */
function declaration(body: string, property: string): string {
  const match = body.match(new RegExp(`\\b${property}: ([^,]+),`));
  if (!match) throw new Error(`"${property}" not declared in: ${body}`);
  return match[1].trim();
}

/** The topics this screen renders as cards — support is the shared Contact Support card. */
const SHORTCUT_TOPICS = webMissingOrdersPage.quickCards.filter(
  (card) => card.icon !== "support",
);

const CREATE_TAB = webMissingOrdersPage.sectionTabs.create;
const REVIEW_TAB = webMissingOrdersPage.sectionTabs.review;

/** The claim-history card — the one block that moves to the second sub-section. */
const HISTORY_HEADING = "Your missing conversions";
/** A field that only exists on the claim form. */
const FORM_FIELD_HINT = "Choose the partner where you completed the order.";
/** The FAQ block's own heading — read from the design source so a reword cannot rot this. */
const FAQ_HEADING = webMissingOrdersPage.faqTitle;

describe("Missing Orders — two sub-sections", () => {
  it("tabs > given the page opens > then both sub-sections are offered", async () => {
    renderMissingOrders();

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: CREATE_TAB })).toBeTruthy();
    });
    expect(screen.getByRole("tab", { name: REVIEW_TAB })).toBeTruthy();
  });

  it("page header > given either sub-section > then the title and description stay put", async () => {
    renderMissingOrders();

    await waitFor(() => {
      expect(screen.getByText(webMissingOrdersPage.intro)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("tab", { name: REVIEW_TAB }));

    // Survives the switch — it describes the page, not the form.
    expect(screen.getByText(webMissingOrdersPage.intro)).toBeTruthy();
  });

  it("default > given the page opens > then the form shows and the claim list does not", async () => {
    renderMissingOrders();

    await waitFor(() => {
      expect(screen.getByText(FORM_FIELD_HINT)).toBeTruthy();
    });
    expect(screen.queryByText(HISTORY_HEADING)).toBeNull();
  });

  it("switching > given Under review is picked > then the claim list replaces the form", async () => {
    renderMissingOrders();

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: REVIEW_TAB })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("tab", { name: REVIEW_TAB }));

    await waitFor(() => {
      expect(screen.getByText(HISTORY_HEADING)).toBeTruthy();
    });
    expect(screen.queryByText(FORM_FIELD_HINT)).toBeNull();
  });

  it("switching back > given Create new is picked again > then the form returns", async () => {
    renderMissingOrders();

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: REVIEW_TAB })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("tab", { name: REVIEW_TAB }));
    await waitFor(() => {
      expect(screen.getByText(HISTORY_HEADING)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("tab", { name: CREATE_TAB }));

    await waitFor(() => {
      expect(screen.getByText(FORM_FIELD_HINT)).toBeTruthy();
    });
    expect(screen.queryByText(HISTORY_HEADING)).toBeNull();
  });

  /*
   * Source signal, not a driven submit. Filing a claim end-to-end needs the backend brand
   * catalog resolved through `useClaimBrandOptions` before the store select even mounts,
   * which this harness does not stand up; the sibling `customer-missing-orders.render`
   * suite owns the submit path itself. What is asserted here is the wiring that suite
   * cannot see: that BOTH success paths report upward, and that the screen answers by
   * moving to the claim list.
   */
  it("after submit > given a claim is filed > then the screen moves to the claim list", () => {
    // Both branches — the live backend one and the fixture one. Missing either leaves the
    // member sitting on a finished form in that mode, silently.
    expect(missingOrdersSource.match(/\n\s*onSubmitted\(\);/g)).toHaveLength(2);
    // ...and what the screen does with it.
    expect(missingOrdersSource).toContain(
      'onSubmitted={() => setSection("review")}',
    );
  });

  /*
   * Founder call 2026-08-14: the claim form is ONE framed section, not loose blocks on the
   * sheet — the same card the claim list already sits in.
   *
   * This does not reopen #1432 (which removed a card that duplicated the page's own
   * surface): since the page adopted the locked layout, the surface IS the sheet, so a
   * card here is the page's first card, not a card drawn on an identical card.
   *
   * Ordering assertion in the shape `profile-subpage-frame` uses: the frame has to OPEN
   * before the first section and CLOSE after the submit row, or the blocks the founder
   * pointed at are not actually inside one frame.
   */
  it("form frame > given the founder's three blocks > then one card holds all of them", () => {
    const frameStart = missingOrdersSource.indexOf("<View style={styles.formCard}>");
    const sections = missingOrdersSource.indexOf("<View style={styles.sectionStack}>");
    const footer = missingOrdersSource.indexOf("styles.formFooter,");

    expect(frameStart).toBeGreaterThan(-1);
    expect(sections).toBeGreaterThan(frameStart);
    expect(footer).toBeGreaterThan(sections);

    // Carries real chrome.
    //
    // This used to be asserted by comparing it against the claim-history card, so the
    // page could not grow two card languages that nearly matched. That partner is gone —
    // founder call 2026-08-14 removed the frame around the claim list — so the values are
    // pinned directly rather than to a sibling that no longer draws a card.
    const card = styleBody(missingOrdersSource, "formCard");
    const CARD_CHROME: Record<string, string> = {
      backgroundColor: "colors.card",
      borderColor: "colors.border",
      borderRadius: "24",
      borderWidth: "1",
      padding: "16",
    };

    for (const [property, expected] of Object.entries(CARD_CHROME)) {
      expect(declaration(card, property), `formCard > ${property}`).toBe(
        expected,
      );
    }
  });

  /*
   * Founder call 2026-08-14, design A with three amendments: plain-text heading (no icon),
   * an icon per rule as in design D, and a readable text colour.
   *
   * The rules used to be three quiet bullets buried inside the form, below the fields they
   * govern — read only by someone already finished. They now lead the sub-section, above
   * the form, where they can still change what a member does.
   */
  describe("pre-submit notice", () => {
    it("shows the shortened rules above the form, and the buried bullets are gone", async () => {
      renderMissingOrders();

      await waitFor(() => {
        expect(
          screen.getByText(webMissingOrdersPage.submitNotice.title),
        ).toBeTruthy();
      });
      for (const rule of webMissingOrdersPage.submitNotice.rules) {
        expect(screen.getByText(rule)).toBeTruthy();
      }
      // The long originals must not ALSO render, or the page states each rule twice.
      for (const bullet of webMissingOrdersPage.bullets) {
        expect(screen.queryByText(bullet)).toBeNull();
      }
    });

    it("sits above the claim form, which is the whole point of moving it", () => {
      const notice = missingOrdersSource.indexOf(
        "<MissingOrdersSubmitNotice />",
      );
      const card = missingOrdersSource.indexOf(
        "<View style={styles.formCard}>",
      );

      expect(notice).toBeGreaterThan(-1);
      expect(card).toBeGreaterThan(notice);
    });

    it("belongs to Create new only — there is nothing to warn about on a filed claim", async () => {
      renderMissingOrders();

      await waitFor(() => {
        expect(
          screen.getByText(webMissingOrdersPage.submitNotice.title),
        ).toBeTruthy();
      });

      fireEvent.click(screen.getByRole("tab", { name: REVIEW_TAB }));

      await waitFor(() => {
        expect(
          screen.queryByText(webMissingOrdersPage.submitNotice.title),
        ).toBeNull();
      });
    });

    it("the rule text is readable, not the soft grey it started as", () => {
      // Measured on the panel fill: the design's original `textSoft` is 2.76:1 in light
      // and 2.55:1 in dark — both under the 4.5:1 that body text needs. `ink` is 10.7:1
      // and 10.2:1. Pinned because "make it readable" is a requirement, not a preference.
      const body = styleBody(missingOrdersSource, "submitNoticeText");

      expect(declaration(body, "color")).toBe("colors.ink");
      expect(body).not.toContain("colors.textSoft");
    });

    it("heading is plain text and each rule carries its own icon", () => {
      // Design A's header glyph was dropped and D's per-row glyphs kept.
      const header = styleBody(missingOrdersSource, "submitNoticeHeader");

      expect(header).not.toContain("flexDirection");
      expect(missingOrdersSource).toMatch(
        /submitNoticeRow[\s\S]{0,400}?<Glyph/,
      );
    });
  });

  /*
   * Founder call 2026-08-14: Clear Data becomes a red text button and moves under the
   * "Your purchase" description, where the fields it clears actually begin.
   *
   * It shipped `disabled` with no handler — a control that had never done anything. Made
   * to look live, it had to BE live, so the founder wired it up (no confirm step: their
   * call, taken knowing a mis-tap loses what was typed).
   */
  describe("Clear Data", () => {
    it("sits under the purchase description, above the first field", async () => {
      renderMissingOrders();

      await waitFor(() => {
        expect(screen.getByText(FORM_FIELD_HINT)).toBeTruthy();
      });

      const description = screen.getByText(
        webMissingOrdersPage.sections[0].help,
      );
      const clear = screen.getByText(
        webMissingOrdersPage.clearActionLabel,
      );
      const firstField = screen.getByPlaceholderText("Order ID *");

      // Node.DOCUMENT_POSITION_FOLLOWING === 4: the argument comes after the subject.
      expect(description.compareDocumentPosition(clear) & 4).toBeTruthy();
      expect(clear.compareDocumentPosition(firstField) & 4).toBeTruthy();
    });

    it("is a red underlined text button, not the grey dead one", () => {
      const body = styleBody(missingOrdersSource, "clearDataText");

      expect(declaration(body, "color")).toBe("colors.danger");
      expect(declaration(body, "textDecorationLine")).toBe('"underline"');
      // The disabled shell it used to live in is gone.
      expect(missingOrdersSource).not.toMatch(
        /<Pressable\s+disabled\s+style=\{\[styles\.outlineButton/,
      );
    });

    it("clears what has been typed", async () => {
      renderMissingOrders();

      await waitFor(() => {
        expect(screen.getByPlaceholderText("Order ID *")).toBeTruthy();
      });

      const orderId = screen.getByPlaceholderText(
        "Order ID *",
      ) as HTMLInputElement;
      const amount = screen.getByPlaceholderText(
        "Purchase Amount in THB *",
      ) as HTMLInputElement;
      fireEvent.change(orderId, { target: { value: "GC-2026-0001" } });
      fireEvent.change(amount, { target: { value: "1200" } });
      expect(orderId.value).toBe("GC-2026-0001");

      fireEvent.click(screen.getByText(webMissingOrdersPage.clearActionLabel));

      await waitFor(() => {
        expect(orderId.value).toBe("");
      });
      expect(amount.value).toBe("");
    });
  });

  /*
   * Founder call 2026-08-14: all three help topics carry the shortcut-card design, each
   * with its own artwork from the owner's rendered PNG set.
   *
   * Cashback went first, alone, because only its artwork existed — the other two waited
   * rather than borrow a picture that was not theirs. The rest of the set arrived the same
   * day, so the old card is gone entirely.
   *
   * The artwork is the owner's render, not vector: three passes of hand-drawn SVG got close
   * and never matched, and "exactly the same as the reference" was the brief.
   */
  describe("shortcut cards", () => {
    it("every help topic renders one, carrying its own artwork", async () => {
      const { container } = renderMissingOrders();

      await waitFor(() => {
        expect(screen.getByText(FORM_FIELD_HINT)).toBeTruthy();
      });

      // The harness aliases every asset import to one stub, so the filenames are pinned at
      // the import and their arrival on screen is counted here.
      for (const asset of [
        "shortcut-card-cashback.png",
        "shortcut-card-terms.png",
      ]) {
        expect(missingOrdersSource).toContain(`from "../../assets/${asset}"`);
      }
      // Two topics here + the Contact Support card, which is its own shared component.
      expect(container.querySelectorAll("img").length).toBeGreaterThanOrEqual(
        SHORTCUT_TOPICS.length + 1,
      );
    });

    it("the three sit in ONE group, evenly spaced", async () => {
      renderMissingOrders();

      await waitFor(() => {
        expect(screen.getByText(FORM_FIELD_HINT)).toBeTruthy();
      });

      // Founder call 2026-08-14: Contact Support was a separate block above the topic
      // cards, so it sat a page-gap away from two cards that were a smaller gap apart —
      // three identical cards in two different rhythms. Same parent, one gap.
      const cards = ["Contact Support", "How to get Cashback", "Read our Terms of Service"]
        .map((name) =>
          screen
            .getAllByRole("link")
            .find((link) => link.getAttribute("aria-label") === name),
        );

      expect(cards.every(Boolean)).toBe(true);
      const [first, ...rest] = cards;
      for (const card of rest) {
        expect(card!.parentElement).toBe(first!.parentElement);
      }
    });

    it("the old quick card is gone, not left beside them", () => {
      expect(missingOrdersSource).toContain("<ShortcutCard");
      // The plural container remains — it is the singular per-topic card that went.
      expect(missingOrdersSource).not.toMatch(/function MissingOrdersQuickCard\(/);
      expect(missingOrdersSource).not.toMatch(/<MissingOrdersQuickCard\s/);
      // Its art band and per-topic glyph switch went with it.
      expect(missingOrdersSource).not.toContain("quickCardArtGradient");
      expect(missingOrdersSource).not.toContain("renderQuickCardIcon");
    });

    it("each is announced as one control, with its own name", async () => {
      renderMissingOrders();

      await waitFor(() => {
        expect(screen.getByText(FORM_FIELD_HINT)).toBeTruthy();
      });

      // Read the labels directly rather than through a role-name matcher, so this says
      // exactly what it means: these controls, by these names.
      const labels = screen
        .getAllByRole("link")
        .map((link) => link.getAttribute("aria-label"));

      for (const card of SHORTCUT_TOPICS) {
        expect(labels).toContain(`${card.title} ${card.accent}`);
      }
      // The support topic is NOT one of them: it is the shared Contact Support card now,
      // a few rows above, so rendering it here too would duplicate it.
      expect(labels).not.toContain("Contact Team Support");
      expect(labels).toContain("Contact Support");
    });

    it("artwork is matched to its topic, not indexed by position", () => {
      // Position-indexed art silently mismatches the moment the catalog order changes.
      expect(missingOrdersSource).toMatch(
        /SHORTCUT_CARD_ART[\s\S]{0,200}shopping[\s\S]{0,200}terms/,
      );
    });
  });

  /*
   * Founder call 2026-08-14: the first form section is "Create Missing Order", at the size
   * Personal Information's panel heading uses.
   *
   * The size is READ from that panel rather than re-typed, so retuning the heading it was
   * matched to retunes this one with it. Both of this page's section headings move — they
   * are siblings, and one at 24 beside one at 16 would read as a mistake.
   */
  describe("section heading", () => {
    it("names the thing being created", () => {
      expect(webMissingOrdersPage.sections[0].title).toBe("Create Missing Order");
    });

    it("renders it, and the old wording is gone", async () => {
      renderMissingOrders();

      await waitFor(() => {
        expect(screen.getByText("Create Missing Order")).toBeTruthy();
      });
      expect(screen.queryByText("Your purchase")).toBeNull();
    });

    it("matches Personal Information's heading — now the same style, not the same numbers", () => {
      // This used to compare scraped fontSize/fontWeight between the two. Both headings now
      // wear the app-wide locked section header (see section-header-lock), which is a
      // STRONGER guarantee than matching numbers: there is one declaration, so they cannot
      // drift apart at all. Asserted on both sides so neither can quietly leave the lock.
      const panel = readFileSync(
        resolve(
          dirname(fileURLToPath(import.meta.url)),
          "../components/ProfileInfoPanel.tsx",
        ),
        "utf8",
      );

      expect(styleBody(panel, "infoTitle")).toContain("sectionHeaderStyle(colors)");
      expect(styleBody(missingOrdersSource, "sectionTitle")).toContain(
        "sectionHeaderStyle(colors)",
      );
    });

    it("the claim-list heading is the same heading, not a near-match", () => {
      // Founder call 2026-08-14. It was 20/700 against the form section's 24/500 — two
      // headings on one page, one bolder and smaller than the other. They are now the same
      // shared style, so the pair cannot drift apart again.
      for (const name of ["sectionTitle", "claimHistoryTitle"]) {
        expect(styleBody(missingOrdersSource, name), name).toContain(
          "sectionHeaderStyle(colors)",
        );
      }
    });

    it("the new wording carries Thai — tc() resolves by the English string", async () => {
      // Rewording drops the old Thai silently: tc() looks the ENGLISH text up, so a title
      // that is not in the catalog renders English to Thai members with nothing failing.
      const { EN_VALUE_TO_KEY, MESSAGES } = await import("@mobile/i18n/messages");
      const key = EN_VALUE_TO_KEY.get("Create Missing Order");

      expect(key).toBeDefined();
      expect(MESSAGES.th[key!]).not.toBe("Create Missing Order");
    });
  });

  /*
   * Founder call 2026-08-14 on the claim rows: the order ID is the thing a member has to
   * quote to support, so it gets a copy control; and the date leads the meta row with the
   * amount trailing it.
   */
  describe("claim row", () => {
    it("offers a copy control for the order ID, using the app's one clipboard path", () => {
      // Reuses `copyToClipboard` + the shared toast rather than a fourth private copy
      // implementation — screens used to call navigator.clipboard directly, which is a
      // silent no-op on native.
      expect(missingOrdersSource).toContain(
        'from "@mobile/lib/clipboard"',
      );
      expect(missingOrdersSource).toContain("useToast");
      expect(missingOrdersSource).toContain(
        "webMissingOrdersPage.claimOrderIdCopyAria",
      );
    });

    it("the copy control is named for assistive tech, and its copy has Thai", async () => {
      const { EN_VALUE_TO_KEY, MESSAGES } = await import("@mobile/i18n/messages");

      for (const english of [
        webMissingOrdersPage.claimOrderIdCopyAria,
        webMissingOrdersPage.claimOrderIdCopiedToast,
      ]) {
        const key = EN_VALUE_TO_KEY.get(english);
        expect(key, english).toBeDefined();
        expect(MESSAGES.th[key!], english).not.toBe(english);
      }
    });

    it("its three lines are evenly spaced", () => {
      // Founder call 2026-08-14. The merchant sat 3 from the order id while the id sat 10
      // from the date/amount row — three stacked lines in two rhythms. Read from the card
      // rather than re-typed, so the pair cannot drift apart again.
      const card = styleBody(missingOrdersSource, "claimCard");
      const identity = styleBody(missingOrdersSource, "claimCardIdentity");

      expect(declaration(identity, "gap")).toBe(declaration(card, "gap"));
    });

    it("the date leads the meta row and the amount trails it", () => {
      const metaRow = missingOrdersSource.indexOf("styles.claimMetaRow");
      const date = missingOrdersSource.indexOf("purchaseDate.slice(0, 10)", metaRow);
      // #3106: the amount is cut before it is formatted.
      const amount = missingOrdersSource.indexOf(
        "cutMoney2(claim.orderAmount).toLocaleString",
        metaRow,
      );

      expect(metaRow).toBeGreaterThan(-1);
      expect(date).toBeGreaterThan(metaRow);
      expect(amount).toBeGreaterThan(date);
    });
  });

  it("the helpers stay with the form, because they exist to help fill it in", async () => {
    renderMissingOrders();

    await waitFor(() => {
      expect(screen.getByText(FORM_FIELD_HINT)).toBeTruthy();
    });

    // Quick cards + FAQ — founder call: only the claim list moves. The cards' own copy is
    // svg text now, which this harness stubs out, so the CONTROL is what gets asserted.
    expect(
      screen.getByRole("link", { name: "Read our Terms of Service" }),
    ).toBeTruthy();
    expect(screen.getByText("What is GoGoCash?")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: REVIEW_TAB }));

    await waitFor(() => {
      expect(
        screen.queryByRole("link", { name: "Read our Terms of Service" }),
      ).toBeNull();
    });
    expect(screen.queryByText("What is GoGoCash?")).toBeNull();
  });

  /*
   * Owner call 2026-08-15: the FAQ answers the question a member arrives with — "why is my
   * order missing?" — so it reads before the shortcut cards, which are where they go NEXT
   * once the FAQ has not settled it. The order was cards-then-FAQ.
   *
   * Asserted on the rendered document rather than on source line numbers: what matters is
   * what a member scrolls past, and a source-index check would still pass if either section
   * were wrapped, hoisted, or moved behind a conditional.
   */
  it("reading order > given the form is filled in > then the FAQ comes before the shortcut cards", async () => {
    renderMissingOrders();

    await waitFor(() => {
      expect(screen.getByText(FAQ_HEADING)).toBeTruthy();
    });

    const faq = screen.getByText(FAQ_HEADING);
    const firstCard = screen.getByRole("link", { name: "Contact Support" });

    expect(
      faq.compareDocumentPosition(firstCard) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      "the FAQ heading is rendered ahead of the first shortcut card",
    ).toBeTruthy();
  });
});
