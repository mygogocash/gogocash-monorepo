import { translateCopy } from "@mobile/i18n/messages";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// CustomerMissingOrdersScreen -> AccountPageShell -> CustomerDesktopHeader ->
// CustomerLocaleRegionControl -> i18n/LocaleProvider pulls in expo-localization
// (-> expo-modules-core), which reaches for the native `expo` global that does
// not exist under happy-dom (`__DEV__ is not defined`). Device locale is not the
// behavior under test, so mock the module at the seam — the same pattern the
// customer-auth render test uses.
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

import { CustomerMissingOrdersScreen } from "@mobile/screens/CustomerMissingOrdersScreen";
import { ToastProvider } from "@mobile/components/Toast";
import { ApiError } from "@mobile/api/client";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { webMissingOrdersPage } from "@mobile/design/webDesignParity";

// Wave B (cluster B2) per-screen UX adoption for the missing-order CLAIM form. This is
// the RENDER suite: it MOUNTS the screen (react-native -> react-native-web, happy-dom)
// to prove the long multi-field form still renders after wrapping, AND reads the screen
// source to assert a behavior/source signal for each applied Wave A foundation
// (KeyboardAwareScreen — the keyboard-occlusion fix that matters most on this long form;
// haptics on submit success + validation failure; hitSlop on the small icon-only
// buttons). Skeleton/RefreshControl are intentionally NOT adopted here — this is a form,
// not a data list.
const missingOrdersSource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../screens/CustomerMissingOrdersScreen.tsx",
  ),
  "utf8",
);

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

// #1093 — the claim form's brand list comes from GET /offer/claim-brands (every
// brand, live or not), not the public browse list.
const CLAIM_BRANDS_PATH = "/offer/claim-brands";

function backendClient({
  catalog = {
    data: [
      { id: "live-offer-1", brand: "Live Merchant", live: true },
      { id: "retired-offer-1", brand: "Retired Merchant", live: false },
    ],
  },
  catalogError,
  catalogPending = false,
  claims = { data: [], limit: 10, page: 1, total: 0, totalPages: 0 },
  claimsError,
  claimsPending = false,
}: {
  catalog?: unknown;
  catalogError?: Error;
  catalogPending?: boolean;
  claims?: unknown;
  claimsError?: Error;
  claimsPending?: boolean;
} = {}) {
  const get = vi.fn((path: string) => {
    if (path.startsWith(CLAIM_BRANDS_PATH)) {
      if (catalogPending) return new Promise(() => undefined);
      if (catalogError) return Promise.reject(catalogError);
      return Promise.resolve(catalog);
    }
    // #1012 — GET /user/profile returns `_id` (+ provider), not `id`.
    return Promise.resolve({ _id: "live-user-1", provider: "phone" });
  });
  const post = vi.fn(() => {
    if (claimsPending) return new Promise(() => undefined);
    if (claimsError) return Promise.reject(claimsError);
    return Promise.resolve(claims);
  });
  const client = { get, post, postFormData: vi.fn() };
  vi.mocked(getSharedMobileApiClient).mockResolvedValue(client as never);
  return client;
}

/*
 * The claim list moved behind the "Under review" sub-section on 2026-08-14 (the page split
 * into Create new / Under review). These tests are about what the list renders, not about
 * where it lives, so they open that sub-section first — the assertions below are unchanged.
 */
async function openClaimList() {
  fireEvent.click(
    await screen.findByRole("tab", {
      name: webMissingOrdersPage.sectionTabs.review,
    }),
  );
}

beforeEach(() => {
  vi.mocked(getSharedMobileApiClient).mockReset();
  backendClient();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("CustomerMissingOrdersScreen (render)", () => {
  it("mounts the claim form without throwing", () => {
    expect(() => renderMissingOrders()).not.toThrow();
    // The page title appears as the top-bar label + the form panel heading.
    expect(screen.getAllByText("Missing Orders").length).toBeGreaterThan(0);
  });

  it("renders the submit action so the keyboard-avoidance wrapper has a real CTA", () => {
    renderMissingOrders();
    expect(screen.getAllByText("Submit claim").length).toBeGreaterThan(0);
  });

  it("FAQ accordion (web parity): first answer open; tapping another question reveals its answer", () => {
    renderMissingOrders();
    // The first FAQ (who decides, owner 2026-11-04) is expanded by default → its answer is visible.
    expect(screen.getByText(/The brand you bought from confirms or rejects your cashback/)).toBeTruthy();
    // The second FAQ's answer stays hidden until its question is tapped.
    expect(screen.queryByText(/GoGoCash is a cashback platform/)).toBeNull();
    fireEvent.click(screen.getByText("What is GoGoCash?"));
    expect(screen.getByText(/GoGoCash is a cashback platform/)).toBeTruthy();
  });

  it("store field is a dropdown select (web parity): opening it and picking a shop fills the field", () => {
    renderMissingOrders();
    // The store field shows its label as the placeholder while empty.
    // The field is `required`, so MissingOrdersSelectField renders the label as
    // "Store or marketplace *". Match the label without pinning the asterisk.
    fireEvent.click(screen.getByText(/^Store or marketplace/));
    // Pick a shop from the dropdown menu.
    fireEvent.click(screen.getByRole("button", { name: "Lazada" }));
    // The chosen shop now shows in the field.
    expect(screen.getByText("Lazada")).toBeTruthy();
  });

  // #1093 — the dropdown was a plain scroll list, so users had to scroll the whole
  // brand catalog to find their merchant.
  it("store dropdown filters as you type", () => {
    renderMissingOrders();
    fireEvent.click(screen.getByText(/^Store or marketplace/));

    expect(screen.getByRole("button", { name: "Lazada" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Shopee" })).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText("Search brands"), {
      target: { value: "shop" },
    });

    expect(screen.getByRole("button", { name: "Shopee" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Lazada" })).toBeNull();
  });

  it("store dropdown says so when nothing matches, instead of showing a blank menu", () => {
    renderMissingOrders();
    fireEvent.click(screen.getByText(/^Store or marketplace/));
    fireEvent.change(screen.getByPlaceholderText("Search brands"), {
      target: { value: "zzzz-no-such-brand" },
    });

    expect(screen.getByText("No brands match your search.")).toBeTruthy();
  });

  it("store dropdown reopens unfiltered so a stale needle never hides the list", () => {
    renderMissingOrders();
    fireEvent.click(screen.getByText(/^Store or marketplace/));
    fireEvent.change(screen.getByPlaceholderText("Search brands"), {
      target: { value: "shop" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Shopee" }));
    fireEvent.click(screen.getByText(/^Store or marketplace/));

    expect(screen.getByRole("button", { name: "Lazada" })).toBeTruthy();
  });

  it("backend mode lists a retired brand as selectable, labelled No longer live", async () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    backendClient();

    renderMissingOrders();

    // The select stays disabled until the brand list resolves, so a click before
    // that is a no-op.
    await waitFor(() => {
      expect(
        screen.queryByRole("progressbar", {
          name: /Loading merchant catalog/,
        }),
      ).toBeNull();
    });
    fireEvent.click(screen.getByText(/^Store or marketplace/));
    // A claim is filed against a PAST purchase, so a disabled brand must remain
    // choosable — it just has to say what it is.
    const retired = await screen.findByRole("button", {
      name: /Retired Merchant/,
    });
    expect(screen.getByText("No longer live")).toBeTruthy();

    fireEvent.click(retired);
    expect(screen.getByText("Retired Merchant")).toBeTruthy();
  });

  it("order id is a real editable text input (web parity), not a static value row", () => {
    renderMissingOrders();
    const input = screen.getByPlaceholderText("Order ID *");
    fireEvent.change(input, { target: { value: "GC-2026-0001" } });
    expect(screen.getByDisplayValue("GC-2026-0001")).toBeTruthy();
  });

  /*
   * #1434 — the masked user-id row and its eye toggle are gone.
   *
   * It echoed an id the member cannot change and did not need to check: the
   * claim is attached to the logged-in account server-side, and the field was
   * never part of the submit payload. Asserted as an absence so the block cannot
   * quietly return, and so a reader sees this was removed on purpose rather than
   * lost in a refactor.
   */
  it("does not show the account user id block", () => {
    renderMissingOrders();
    expect(screen.queryByText("******")).toBeNull();
    expect(screen.queryByText("mock-user-001")).toBeNull();
    expect(screen.queryByLabelText("Show user ID")).toBeNull();
    expect(screen.queryByLabelText("Hide user ID")).toBeNull();
  });

  it("submitting with no screenshot shows the required-attachment validation error", () => {
    renderMissingOrders();
    // No image added yet → submit surfaces the inline validation alert (web parity: required).
    fireEvent.click(screen.getAllByText("Submit claim")[0]);
    expect(screen.getByRole("alert")).toBeTruthy();
  });

  // Owner pick A, 13 Nov 2026: while uploads are off the receipt box is
  // hidden, with no "unavailable" note.
  it("backend mode allows metadata-only claims and hides the receipt box while uploads are off", () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    try {
      renderMissingOrders();
      expect(screen.queryByText("Receipt upload unavailable")).toBeNull();
      expect(
        screen.queryByText(
          "Secure evidence uploads are temporarily unavailable. Submit this claim without attachments.",
        ),
      ).toBeNull();
      expect(screen.queryByLabelText("Add images")).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // Owner, 13 Nov 2026: with the receipt box hidden, the extra-details note
  // must not ask for a photo the member has nowhere to add.
  it("CustomerMissingOrdersScreen > given uploads are off > then the extra-details note asks for no photo", () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    try {
      renderMissingOrders();
      expect(screen.getByText("Add a note if you like.")).toBeTruthy();
      expect(translateCopy("Add a note if you like.", "th")).toBe(
        "ใส่หมายเหตุเพิ่มได้ตามสะดวก",
      );
      expect(
        screen.queryByText(/Screenshots or receipts are required/),
      ).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("CustomerMissingOrdersScreen > given uploads are on > then the extra-details note keeps the photo line", () => {
    renderMissingOrders();
    expect(
      screen.getByText(/Screenshots or receipts are required/),
    ).toBeTruthy();
  });

  it("backend mode shows explicit catalog and claim loading states without fixture merchants", async () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    backendClient({ catalogPending: true, claimsPending: true });

    renderMissingOrders();

    expect(
      await screen.findByRole("progressbar", {
        name: /Loading merchant catalog/,
      }),
    ).toBeTruthy();
    await openClaimList();
    expect(
      await screen.findByRole("progressbar", {
        name: /Loading missing conversions/,
      }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Lazada" })).toBeNull();
  });

  /*
   * A claim is a money-RECOVERY request, so a second one is not a harmless
   * repeat — it opens a duplicate case against the same order.
   *
   * `handleSubmit` set `submitting` but never READ it, and the submit control
   * only swapped its LABEL to "Loading…" while keeping `onPress` live and
   * taking no `disabled`. A double tap therefore ran the whole submit twice.
   *
   * This is a SOURCE signal, not an interaction: reaching the in-flight window
   * through the UI needs the backend merchant catalog to reach "ready" under a
   * mocked client, which nothing in this suite currently achieves — no test
   * here selects a backend brand. The two controls are found by following
   * `handleSubmit` through the JSX rather than from a list, so a third one
   * added tomorrow is covered the day it is written.
   */
  describe("double-submit guard", () => {
    function controlsCalling(handler: string): string[] {
      // Each JSX element that wires onPress to the handler, captured from the
      // element's opening tag so its other props can be inspected.
      const out: string[] = [];
      const opening = /<(\w+)([^>]*?)\/?>/g;
      let match: RegExpExecArray | null;
      while ((match = opening.exec(missingOrdersSource))) {
        if (new RegExp(`onPress=\\{${handler}\\}`).test(match[2])) {
          out.push(match[0]);
        }
      }
      return out;
    }

    it("finds the controls that submit", () => {
      // Without this the assertion below passes when the scan finds nothing.
      expect(controlsCalling("handleSubmit").length).toBeGreaterThanOrEqual(2);
    });

    it("refuses a second run while one is in flight", () => {
      const body = missingOrdersSource.slice(
        missingOrdersSource.indexOf("const handleSubmit = ()"),
        missingOrdersSource.indexOf("setSubmitting(true)"),
      );
      expect(body).toMatch(/if\s*\(submitting\)[\s\S]{0,40}return;/);
    });

    it("disables every control that submits, while one is in flight", () => {
      const undisabled = controlsCalling("handleSubmit").filter(
        (tag) => !/disabled=\{[^}]*submitting/.test(tag),
      );
      expect(undisabled).toEqual([]);
    });
  });

  it("backend catalog error exposes exact detail and retries instead of falling back to fixtures", async () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    const client = backendClient({
      catalogError: new ApiError("Catalog unavailable", 503),
    });

    renderMissingOrders();

    expect(await screen.findByText("Catalog unavailable")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Lazada" })).toBeNull();
    const callsBeforeRetry = client.get.mock.calls.filter(([path]) =>
      String(path).startsWith(CLAIM_BRANDS_PATH),
    ).length;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      const callsAfterRetry = client.get.mock.calls.filter(([path]) =>
        String(path).startsWith(CLAIM_BRANDS_PATH),
      ).length;
      expect(callsAfterRetry).toBeGreaterThan(callsBeforeRetry);
    });
  });

  it("backend true-empty catalog and claim history stay empty without fixture rows", async () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    backendClient({
      catalog: { data: [] },
      claims: { data: [], limit: 10, page: 1, total: 0, totalPages: 0 },
    });

    renderMissingOrders();

    expect(await screen.findByText("No merchants available")).toBeTruthy();
    await openClaimList();
    expect(await screen.findByText("No missing conversions yet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Lazada" })).toBeNull();
  });

  it("renders the real customer claim list with every canonical workflow status", async () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    backendClient({
      claims: {
        data: [
          {
            id: "c1",
            merchantName: "One",
            orderId: "ORDER-PENDING",
            orderAmount: 1,
            currency: "THB",
            purchaseDate: "2026-07-01T00:00:00.000Z",
            remarks: "",
            status: "pending",
            submittedDate: "2026-07-01T01:00:00.000Z",
            resolvedAt: null,
          },
          {
            id: "c2",
            merchantName: "Two",
            orderId: "ORDER-REVIEW",
            orderAmount: 2,
            currency: "THB",
            purchaseDate: "2026-07-01T00:00:00.000Z",
            remarks: "",
            status: "under_review",
            submittedDate: "2026-07-01T01:00:00.000Z",
            resolvedAt: null,
          },
          {
            id: "c3",
            merchantName: "Three",
            orderId: "ORDER-APPROVED",
            orderAmount: 3,
            currency: "THB",
            purchaseDate: "2026-07-01T00:00:00.000Z",
            remarks: "",
            status: "approved",
            submittedDate: "2026-07-01T01:00:00.000Z",
            resolvedAt: "2026-07-02T01:00:00.000Z",
          },
          {
            id: "c4",
            merchantName: "Four",
            orderId: "ORDER-REJECTED",
            orderAmount: 4,
            currency: "THB",
            purchaseDate: "2026-07-01T00:00:00.000Z",
            remarks: "",
            status: "rejected",
            submittedDate: "2026-07-01T01:00:00.000Z",
            resolvedAt: "2026-07-02T01:00:00.000Z",
          },
        ],
        limit: 10,
        page: 1,
        total: 4,
        totalPages: 1,
      },
    });

    renderMissingOrders();
    await openClaimList();

    for (const orderId of [
      "ORDER-PENDING",
      "ORDER-REVIEW",
      "ORDER-APPROVED",
      "ORDER-REJECTED",
    ]) {
      expect(await screen.findByText(orderId)).toBeTruthy();
    }
    // #3115 (owner decision 2 Oct 2026): one word per status.
    for (const status of ["Submitted", "Reviewing", "Confirmed", "Rejected"]) {
      expect(screen.getAllByText(status).length).toBeGreaterThan(0);
    }
    expect(screen.queryByText("Pending")).toBeNull();
  });

  it("prints a claim's order amount cut to 2 decimals, never rounded (#3106)", async () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    backendClient({
      claims: {
        data: [
          {
            id: "c-cut",
            merchantName: "Cut",
            orderId: "ORDER-CUT",
            orderAmount: 24.958,
            currency: "THB",
            purchaseDate: "2026-07-01T00:00:00.000Z",
            remarks: "",
            status: "pending",
            submittedDate: "2026-07-01T01:00:00.000Z",
            resolvedAt: null,
          },
        ],
        limit: 10,
        page: 1,
        total: 1,
        totalPages: 1,
      },
    });

    renderMissingOrders();
    await openClaimList();

    expect(await screen.findByText("ORDER-CUT")).toBeTruthy();
    expect(screen.getAllByText(/24\.95/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/24\.96/)).toBeNull();
  });

  it("renders exact claim-list errors with retry and uses field validation copy unrelated to attachments", async () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    const client = backendClient({
      claimsError: new ApiError("Claim history unavailable", 503),
    });

    renderMissingOrders();
    await openClaimList();

    expect(
      await screen.findByText("HTTP 503: Claim history unavailable"),
    ).toBeTruthy();
    const callsBeforeRetry = client.post.mock.calls.length;
    fireEvent.click(
      screen.getByRole("button", { name: "Retry claim history" }),
    );
    await waitFor(() =>
      expect(client.post.mock.calls.length).toBeGreaterThan(callsBeforeRetry),
    );

    // Back to the form's own sub-section for the validation half of this test.
    fireEvent.click(
      screen.getByRole("tab", {
        name: webMissingOrdersPage.sectionTabs.create,
      }),
    );
    fireEvent.click(screen.getAllByText("Submit claim")[0]);
    expect(
      screen.getByText(
        "User ID, Brand, Order ID, Amount, and Purchase date are required.",
      ),
    ).toBeTruthy();
  });
});

describe("CustomerMissingOrdersScreen — Wave B foundations adopted (source signals)", () => {
  it("keeps the keyboard off the focused field on this long form", () => {
    // The guarantee is unchanged; the owner is not. The screen used to mount
    // KeyboardAwareScreen itself. When it adopted the locked sub-page layout on
    // 2026-08-14 that moved into ProfileSubPageFrame, which mounts the SAME component
    // when a page opts in — so this now asserts the opt-in rather than the import.
    expect(missingOrdersSource).toMatch(
      /<ProfileSubPageFrame[\s\S]*?keyboardAware/,
    );
    expect(missingOrdersSource).not.toContain("<KeyboardAwareScreen");
  });

  it("plays saveLanded on a submitted claim + saveFailed on a failed submit; validation is silent", () => {
    expect(missingOrdersSource).toContain('from "@mobile/lib/hapticMoment"');
    expect(missingOrdersSource).not.toContain('from "@mobile/lib/haptics"');
    expect(missingOrdersSource).toContain('playHaptic("saveLanded")');
    // The server's refusal still buzzes (the submit catch)...
    expect(missingOrdersSource).toMatch(/setSubmitRetryAvailable\([\s\S]{0,200}\);\s*playHaptic\("saveFailed"\);/);
    // ...but the on-device field and attachment checks do not (haptic language, 2026-10-22).
    expect(missingOrdersSource).not.toMatch(/setSubmitError\(attachmentRequiredMessage\);\s*playHaptic\(/);
    expect(missingOrdersSource).not.toMatch(/setSubmitError\(MISSING_ORDER_REQUIRED_FIELDS_MESSAGE\);[\s\S]{0,80}playHaptic\(/);
    expect(missingOrdersSource).not.toMatch(/setSubmitError\(MISSING_GUIDE_REQUIRED_MESSAGE\);[\s\S]{0,80}playHaptic\(/);
  });

  it("ticks valueCopied when the claim's order ID is copied (haptic language, 2026-10-24)", () => {
    expect(missingOrdersSource).toMatch(/const copied = await copyToClipboard\(claim\.orderId\);[\s\S]{0,300}if \(copied\) playHaptic\("valueCopied"\);/);
  });

  // Owner decision, 13 Nov 2026: a refused claim shows the owner's one line
  // per problem (missing-order-submit-error.test.ts covers every line).
  it("shows the owner's line for a refused claim instead of attachment copy", () => {
    expect(missingOrdersSource).toContain("catch (error)");
    expect(missingOrdersSource).toContain(
      ": formatMissingOrderSubmitError(error)",
    );
  });

  it("gives the icon-only buttons (<44px) a hitSlop so the tap target reaches 44px", () => {
    // The back-nav chevron and the attachment add-image trigger are icon-only and
    // shorter than 44px; hitSlop expands their tappable area.
    const hitSlopCount = (missingOrdersSource.match(/hitSlop=\{/g) ?? [])
      .length;
    expect(hitSlopCount).toBeGreaterThanOrEqual(2);
  });

  it("uses MUI-style outlined inputs (web parity): text inputs + store dropdown + date field, no icon chips", () => {
    expect(missingOrdersSource).toContain("MissingOrdersTextField");
    expect(missingOrdersSource).toContain("MissingOrdersSelectField");
    expect(missingOrdersSource).toContain("MissingOrdersDateField");
    // #1434 — MissingOrdersUserIdField was deleted with the account section, so
    // the component must NOT come back as an outlined input.
    expect(missingOrdersSource).not.toContain("MissingOrdersUserIdField");
    expect(missingOrdersSource).toContain("BirthDateField");
    expect(missingOrdersSource).toContain("MISSING_ORDERS_SHOPS");
    expect(missingOrdersSource).toContain("floatLabel");
    // The old icon-chip display rows are gone.
    expect(missingOrdersSource).not.toContain("renderFieldIcon");
    expect(missingOrdersSource).not.toContain("fieldIcon:");
  });

  /*
   * #1435 — Contact Support sits AFTER the submit footer, not inside the form.
   *
   * #1343 had already moved it off a bordered button that competed with Submit
   * claim (that button also had no onPress at all); this finishes the thought by
   * taking it out of the submission flow. Asserted by ORDER rather than by
   * presence, because both placements contain the same element — only the
   * position is the fix.
   */
  it("puts Contact Support after the submit action, not between the form and Submit claim", () => {
    const footerIndex = missingOrdersSource.indexOf("styles.formFooter,");
    const supportIndex = missingOrdersSource.indexOf("<ContactSupportSection />");

    expect(footerIndex).toBeGreaterThan(-1);
    expect(supportIndex).toBeGreaterThan(footerIndex);
  });

  /*
   * #1432 — at most one container plus one nested element.
   *
   * The form used to be a card (`surface`) holding a card (`formPanel`, with the
   * same colour, border and radius) holding a card (`formSection`) holding the
   * field boxes. `formPanel` is now layout-only and sections are separated by a
   * rule, so the visible frames are the surface and the field boxes.
   */
  it("separates form sections with a divider instead of nesting another card", () => {
    expect(missingOrdersSource).toContain("formSectionDivided");
    expect(missingOrdersSource).toContain("borderTopWidth: 1");
    // formPanel keeps its spacing but no longer draws a frame of its own.
    const formPanelStyle = missingOrdersSource.slice(
      missingOrdersSource.indexOf("formPanel: {"),
      missingOrdersSource.indexOf("},", missingOrdersSource.indexOf("formPanel: {")),
    );
    expect(formPanelStyle).not.toContain("borderWidth");
    expect(formPanelStyle).not.toContain("backgroundColor");
    expect(formPanelStyle).toContain("gap");
  });

  it("store dropdown anchors under the field, Add images opens a real picker, submit shows the success modal", () => {
    // Store dropdown is anchored to the field's measured rect (web parity: <Select> opens below).
    expect(missingOrdersSource).toContain("measureInWindow");
    expect(missingOrdersSource).toContain("dropdownAnchoredMenu");
    // Add images opens a real multi-file image picker (web: <input type=file accept image multiple>).
    expect(missingOrdersSource).toContain("pickMissingOrderImages");
    expect(missingOrdersSource).toContain('input.type = "file"');
    expect(missingOrdersSource).toContain("input.multiple = true");
    // Submit shows the "Order Tracking Submitted!" success modal with Go to Wallet / Shop More!.
    expect(missingOrdersSource).toContain("setSubmittedOpen");
    expect(missingOrdersSource).toContain("Order Tracking Submitted!");
    expect(missingOrdersSource).toContain('href="/wallet"');
    expect(missingOrdersSource).toContain('href="/brand"');
  });

  it("aligns to the web design: footer LINE+submit, green pill submit, gradient quick cards, accordion FAQ", () => {
    // The LINE help button moved from the header into a top-bordered footer next to submit.
    expect(missingOrdersSource).toContain("formFooter");
    expect(missingOrdersSource).toContain("borderTopColor: colors.border");
    // Submit is a green pill (rounded-full), not a md-radius rectangle.
    expect(missingOrdersSource).toContain("borderRadius: 999");
    // The quick cards' radial mint→white→grey art wash is GONE on purpose: the three help
    // topics moved onto the owner's shortcut-card design on 2026-08-14, each carrying its
    // own rendered PNG, so the drawn art band it washed no longer exists. Asserted as an
    // absence so the wash cannot quietly return alongside the new artwork.
    expect(missingOrdersSource).not.toContain("radial-gradient");
    expect(missingOrdersSource).toContain("<ShortcutCard");
    // FAQ is a state-driven accordion (web parity), not a static first-answer.
    // The accordion's open/close state moved into the shared CustomerFaqAccordion on
    // 2026-08-14, so the screen mounts it rather than owning the toggle itself.
    expect(missingOrdersSource).toContain("<CustomerFaqAccordion");
  });
});
