// @vitest-environment happy-dom
import { createElement, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import { offerTermsHistoryQueryKey } from "@/lib/offerTermsHistory";
import type { Offer } from "@/types/api";

const mocks = vi.hoisted(() => ({
  fetcher: vi.fn(),
  patch: vi.fn(),
  getBrandPage: vi.fn(),
  approveOffer: vi.fn(),
  rejectOffer: vi.fn(),
  apiRole: "viewer" as string,
  perms: new Set<string>(),
  rules: null as unknown,
  rulesRead: "done" as "done" | "pending" | "error",
}));

vi.mock("@/lib/axios/client", () => ({
  default: { patch: mocks.patch, get: vi.fn() },
  fetcher: mocks.fetcher,
}));
vi.mock("@/lib/api", () => ({
  apiClient: {
    getBrandPage: mocks.getBrandPage,
    approveOffer: mocks.approveOffer,
    rejectOffer: mocks.rejectOffer,
  },
}));
vi.mock("@/lib/api/programmeRulesApi", () => ({
  useProgrammeRules: () => ({
    data: mocks.rulesRead === "done" ? mocks.rules : undefined,
    isPending: mocks.rulesRead === "pending",
    isError: mocks.rulesRead === "error",
    error: mocks.rulesRead === "error" ? new Error("Network Error") : null,
  }),
  useRecordProgrammeRules: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
  }),
}));
vi.mock("@/lib/api/activityApi", () => ({
  listAdminActivity: async () => ({ data: [] }),
}));
vi.mock("@/hooks/useSystemFeePercent", () => ({
  useSystemFeePercent: () => ({
    feePercent: 30,
    isFallback: false,
    isPending: false,
  }),
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: mocks.apiRole,
    countrySet: "all",
    isHq: true,
    can: (permission: string) => mocks.perms.has(permission),
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams("country=TH"),
  usePathname: () => "/brands/offer-1",
}));
vi.mock("./CashbackTermsHistory", () => ({
  default: (props: {
    offerId: string;
    maxCap: number | null;
    memberRate: number | null;
  }) =>
    createElement(
      "div",
      { "data-testid": "cashback-terms-history" },
      // #5438 review round 3, M1: no currency prop; each version carries its own.
      `${props.offerId}|${String(props.maxCap)}|${String(props.memberRate)}|${Object.keys(props).sort().join(",")}`,
    ),
}));

import { FRAME_ICON_PATHS } from "../../frame/frameIcons";
import { PageCrumbsProvider } from "../../frame/pageCrumbs";
import ProgramPage from "./ProgramPage";

function offer(over: Partial<Offer> = {}): Offer {
  return {
    _id: "66f1c2a9e4b07d3a1c5e8f20",
    offer_id: 5031,
    offer_name: "Shopee TH - CPS",
    offer_name_display: "Shopee TH - CPS",
    tracking_link: "https://invl.me/cl000001",
    lookup_value: "shopee_th",
    countries: "Thailand",
    countries_iso: ["TH"],
    currency: "THB",
    categories: "Marketplace",
    commissions: [{ Commission: "21.43%" }],
    disabled: false,
    status: "approved",
    commission_store: 7,
    max_cap: null,
    all_product_types: true,
    product_types: [],
    competitor_rates: [],
    cashback_allowed: true,
    brand_id: "brand-1",
    source: "involve",
    deeplink_store_id: "shopee_cps",
    merchant_domains: ["shopee.co.th"],
    tracking_period_mode: "auto",
    tracking_mode: "auto",
    confirm_mode: "auto",
    flow_type: "three_step",
    validation_terms: 30,
    payment_terms: 45,
    tracking_period: {
      tracking_days: 30,
      confirm_days: 45,
      source: "partner",
      tracking_source: "partner",
      confirm_source: "partner",
      flow_type: "three_step",
    },
    logo: "",
    logo_desktop: "",
    ...over,
  } as Offer;
}

/**
 * What a screen reader announces as the element's description: the text its
 * `aria-describedby` points at. A `title` alone is not counted (#5512).
 */
function announcedReason(element: HTMLElement): string {
  return (element.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent?.trim() ?? "")
    .join(" ");
}

/** GET /admin/programme-rules/offer/:id, rules recorded as allowing cashback. */
function rulesView(
  over: {
    status?: Record<string, unknown>;
    block?: { code: string; message: string } | null;
    current?: Record<string, unknown> | null;
  } = {},
) {
  return {
    offer: {
      id: "66f1c2a9e4b07d3a1c5e8f20",
      name: "Shopee TH - CPS",
      source: "involve",
      programme_id: "5031",
    },
    status: {
      has_rules: true,
      cashback: "allowed",
      partner_terms_cashback: null,
      go_live_block: null,
      terms_changed_since_check: false,
      recheck_due: false,
      prohibits_cashback: false,
      ...over.status,
    },
    block: over.block ?? null,
    current:
      over.current === null
        ? null
        : {
            sequence: 1,
            cashback: "allowed",
            allowed_methods: [],
            prohibited_methods: [],
            source_url: "https://partner.example/terms",
            checked_on: "2026-10-28",
            recorded_at: "2026-10-28T05:00:00.000Z",
            recorded_by_label: "nok.s",
            note: null,
            ...over.current,
          },
    partner_terms: null,
    history: [],
    methods: [],
    recheck_after_days: 31,
  };
}

const RULES_PROHIBIT = rulesView({
  status: {
    cashback: "prohibited",
    go_live_block: "PROGRAMME_RULES_PROHIBIT_CASHBACK",
    prohibits_cashback: true,
  },
  block: {
    code: "PROGRAMME_RULES_PROHIBIT_CASHBACK",
    message: "This programme's rules prohibit cashback, so it cannot go live.",
  },
  current: { cashback: "prohibited" },
});

const RULES_MISSING = rulesView({
  status: {
    has_rules: false,
    cashback: "unknown",
    go_live_block: "PROGRAMME_RULES_MISSING",
  },
  block: {
    code: "PROGRAMME_RULES_MISSING",
    message:
      "Record this programme's rules (allowed and prohibited promotion methods, from the partner's terms) before it can go live.",
  },
  current: null,
});

function renderPage(client = makeTestQueryClient()) {
  return render(
    createElement(
      QueryClientProvider,
      { client },
      createElement(ProgramPage, {
        offerId: "66f1c2a9e4b07d3a1c5e8f20",
      }) as ReactNode,
    ),
  );
}

describe("ProgramPage", () => {
  beforeEach(() => {
    mocks.apiRole = "viewer";
    mocks.perms = new Set();
    mocks.rules = null;
    mocks.rulesRead = "done";
    mocks.fetcher.mockResolvedValue(offer());
    mocks.getBrandPage.mockResolvedValue({
      brand: { _id: "brand-1", name: "Shopee TH" },
      view: "TH",
      media: { logo: "" },
      programmes: [{ offer_id: "66f1c2a9e4b07d3a1c5e8f20", is_main: true }],
      link_total: 2,
    });
    mocks.patch.mockResolvedValue({ data: {} });
    mocks.approveOffer.mockResolvedValue({});
    mocks.rejectOffer.mockResolvedValue({});
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows the program and hides Edit from a viewer", async () => {
    renderPage();
    expect(
      await screen.findByRole("heading", { name: "Shopee TH - CPS" }),
    ).toBeTruthy();
    expect(screen.getByText("https://invl.me/cl000001")).toBeTruthy();
    expect(await screen.findByText("Primary")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open Shopee TH" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /edit /i })).toBeNull();
  });

  // #5705 review round 1, L2: the program's name ends the frame's breadcrumb.
  it("adds the program's name to the breadcrumb and the tab title (#5705 P2-13, P1-8)", async () => {
    const crumbs = vi.fn();
    render(
      createElement(
        PageCrumbsProvider,
        { value: crumbs },
        createElement(
          QueryClientProvider,
          { client: makeTestQueryClient() },
          createElement(ProgramPage, {
            offerId: "66f1c2a9e4b07d3a1c5e8f20",
          }),
        ),
      ),
    );
    await screen.findByRole("heading", { name: "Shopee TH - CPS", level: 1 });
    expect(crumbs).toHaveBeenLastCalledWith(["Shopee TH - CPS"]);
    expect(document.title).toBe("Shopee TH - CPS | GoGoCash Admin");
  });

  it("labels a program that took over while the Primary cannot serve as In use, not Primary (#4537 review)", async () => {
    mocks.getBrandPage.mockResolvedValue({
      brand: { _id: "brand-1", name: "Shopee TH" },
      view: "TH",
      media: { logo: "" },
      programmes: [
        { offer_id: "66f1c2a9e4b07d3a1c5e8f99", is_main: false },
        { offer_id: "66f1c2a9e4b07d3a1c5e8f20", is_main: true },
      ],
      program_order: {
        country: "TH",
        saved: true,
        primary_offer_id: "66f1c2a9e4b07d3a1c5e8f99",
        set_by: "nok.s",
        set_at: "2026-10-10T08:02:00.000Z",
      },
      link_total: 2,
    });
    renderPage();
    expect(await screen.findByText("In use")).toBeTruthy();
    expect(screen.queryByText("Primary")).toBeNull();
  });

  it("saves a tracking link through the offer patch", async () => {
    mocks.apiRole = "superadmin";
    renderPage();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Edit partner and tracking link",
      }),
    );
    fireEvent.change(screen.getByLabelText("Tracking link"), {
      target: { value: "https://invl.me/cl000099" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
    const body = mocks.patch.mock.calls[0]?.[1] as FormData;
    expect(body.get("tracking_link")).toBe("https://invl.me/cl000099");
    expect(String(mocks.patch.mock.calls[0]?.[0])).toContain(
      "/admin/update-offer/66f1c2a9e4b07d3a1c5e8f20",
    );
  });

  // #5466: only the Cashback save sends the GoGoCash fee mode, and only when
  // the admin changed it. Any other save of a Manual program sends no
  // fee_mode key, so the stored mode and the brand history stay as they are.
  it("given a Manual program > then the Live toggle and a partner link save send no fee_mode (#5466)", async () => {
    mocks.apiRole = "superadmin";
    mocks.fetcher.mockResolvedValue(
      offer({ fee_mode: "manual", commission_store: 3 }),
    );
    renderPage();

    fireEvent.click(await screen.findByRole("switch", { name: "Live" }));
    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
    const live = mocks.patch.mock.calls[0]?.[1] as FormData;
    expect(live.get("disabled")).toBe("true");
    expect(live.has("fee_mode")).toBe(false);

    // Edit opens once the program is read again after the Live save.
    const editLink = await screen.findByRole("button", {
      name: "Edit partner and tracking link",
    });
    await waitFor(() => expect(editLink).toHaveProperty("disabled", false));
    fireEvent.click(editLink);
    fireEvent.change(screen.getByLabelText("Tracking link"), {
      target: { value: "https://invl.me/cl000099" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(2));
    const link = mocks.patch.mock.calls[1]?.[1] as FormData;
    expect(link.get("tracking_link")).toBe("https://invl.me/cl000099");
    expect(link.has("fee_mode")).toBe(false);
  });

  // Review round 1, M1: after a save the page reads the program again. A
  // draft opened before that read lands starts from the values the save
  // replaced, so a later save could write them back (a Manual program
  // saved as Auto at the old rate). Every Edit stays off until it lands.
  it("given a Cashback save > then Edit stays off until the program is read again, and the draft opens on the saved values (#5466)", async () => {
    mocks.apiRole = "superadmin";
    let landRead: (program: Offer) => void = () => {};
    mocks.fetcher.mockResolvedValueOnce(offer()).mockImplementationOnce(
      () =>
        new Promise<Offer>((resolve) => {
          landRead = resolve;
        }),
    );
    renderPage();

    fireEvent.click(
      await screen.findByRole("button", { name: "Edit cashback" }),
    );
    fireEvent.change(screen.getByLabelText("GoGoCash fee"), {
      target: { value: "manual" },
    });
    fireEvent.change(screen.getByLabelText("Members get"), {
      target: { value: "6" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
    const first = mocks.patch.mock.calls[0]?.[1] as FormData;
    expect(first.get("fee_mode")).toBe("manual");
    expect(first.get("commission_store")).toBe("6");

    // The read after the save is still on its way.
    await waitFor(() => expect(mocks.fetcher).toHaveBeenCalledTimes(2));
    const editCashback = screen.getByRole("button", { name: "Edit cashback" });
    expect(editCashback).toHaveProperty("disabled", true);
    expect(editCashback.getAttribute("title")).toBe(
      "Loading the saved program.",
    );
    expect(
      screen.getByRole("button", { name: "Edit partner and tracking link" }),
    ).toHaveProperty("disabled", true);
    expect(
      screen.getByRole("button", { name: "Plan an upsize event" }),
    ).toHaveProperty("disabled", true);
    fireEvent.click(editCashback);
    expect(screen.queryByLabelText("GoGoCash fee")).toBeNull();

    landRead(offer({ fee_mode: "manual", commission_store: 6 }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Edit cashback" }),
      ).toHaveProperty("disabled", false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit cashback" }));
    expect(screen.getByLabelText("GoGoCash fee")).toHaveProperty(
      "value",
      "manual",
    );
    expect(screen.getByLabelText("Members get")).toHaveProperty("value", "6");
    fireEvent.change(screen.getByLabelText("Max cap"), {
      target: { value: "250" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(2));
    const second = mocks.patch.mock.calls[1]?.[1] as FormData;
    expect(second.has("fee_mode")).toBe(false);
    expect(second.get("commission_store")).toBe("6");
    expect(second.get("max_cap")).toBe("250");
  });

  // #5512, item 4: a disabled Edit said why only in its title, which a
  // screen reader does not reliably read and a keyboard cannot reach.
  it("given a save > then each disabled Edit announces why it is off until the program is read again (#5512)", async () => {
    mocks.apiRole = "superadmin";
    let landRead: (program: Offer) => void = () => {};
    mocks.fetcher.mockResolvedValueOnce(offer()).mockImplementationOnce(
      () =>
        new Promise<Offer>((resolve) => {
          landRead = resolve;
        }),
    );
    renderPage();

    fireEvent.click(await screen.findByRole("switch", { name: "Live" }));
    await waitFor(() => expect(mocks.fetcher).toHaveBeenCalledTimes(2));
    for (const name of [
      "Edit partner and tracking link",
      "Edit cashback",
      "Plan an upsize event",
    ]) {
      const button = screen.getByRole("button", { name });
      expect(button).toHaveProperty("disabled", true);
      expect(announcedReason(button)).toBe("Loading the saved program.");
    }

    landRead(offer({ disabled: true }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Edit cashback" }),
      ).toHaveProperty("disabled", false),
    );
    expect(
      screen
        .getByRole("button", { name: "Edit cashback" })
        .hasAttribute("aria-describedby"),
    ).toBe(false);
  });

  it("given a section open > then every other Edit announces that the open section is saved or cancelled first (#5512)", async () => {
    mocks.apiRole = "superadmin";
    renderPage();

    fireEvent.click(
      await screen.findByRole("button", {
        name: "Edit partner and tracking link",
      }),
    );
    for (const name of ["Edit cashback", "Plan an upsize event"]) {
      const button = screen.getByRole("button", { name });
      expect(button).toHaveProperty("disabled", true);
      expect(announcedReason(button)).toBe(
        "Save or cancel the open section first.",
      );
    }
  });

  it("keeps Approve off until Partner allows cashback is Yes, and Reject needs a reason", async () => {
    mocks.apiRole = "approver";
    mocks.perms = new Set(["brands:manage"]);
    mocks.fetcher.mockResolvedValue(
      offer({
        status: "pending_review",
        cashback_allowed: null,
        disabled: true,
      }),
    );
    renderPage();
    expect(
      await screen.findByRole("button", { name: "Approve" }),
    ).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("Partner allows cashback"), {
      target: { value: "yes" },
    });
    expect(screen.getByRole("button", { name: "Approve" })).toHaveProperty(
      "disabled",
      false,
    );
    expect(screen.getByRole("button", { name: "Reject" })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.change(screen.getByLabelText("Reject reason"), {
      target: { value: "The partner prohibits cashback." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    await waitFor(() =>
      expect(mocks.rejectOffer).toHaveBeenCalledWith(
        "66f1c2a9e4b07d3a1c5e8f20",
        "The partner prohibits cashback.",
      ),
    );
  });

  it("says when the program cannot be loaded", async () => {
    mocks.fetcher.mockRejectedValue(new Error("missing"));
    renderPage();
    const title = await screen.findByText("This program could not be loaded");
    // Could not load draws the warning triangle (#5739 I2).
    expect(
      title.parentElement?.querySelector("svg path")?.getAttribute("d"),
    ).toBe(FRAME_ICON_PATHS.warning);
  });

  it("shows the cashback terms history with the program's id and stored terms, and no currency of the program's: each version carries its own (#3106, #5438)", async () => {
    mocks.fetcher.mockResolvedValue(
      offer({ currency: "VND", max_cap: 25, commission_store: 7 }),
    );
    renderPage();
    expect(
      (await screen.findByTestId("cashback-terms-history")).textContent,
    ).toBe("66f1c2a9e4b07d3a1c5e8f20|25|7|maxCap,memberRate,offerId");
  });

  it("given a save on the program > then the cashback terms history is read again (#3106)", async () => {
    mocks.apiRole = "superadmin";
    const client = makeTestQueryClient();
    const historyKey = offerTermsHistoryQueryKey(
      "66f1c2a9e4b07d3a1c5e8f20",
      null,
      7,
    );
    client.setQueryData(historyKey, { data: [], total: 0 });
    renderPage(client);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Edit partner and tracking link",
      }),
    );
    fireEvent.change(screen.getByLabelText("Tracking link"), {
      target: { value: "https://invl.me/cl000099" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(client.getQueryState(historyKey)?.isInvalidated).toBe(true),
    );
  });

  // #5526: a locked Live switch said why only in its title, which a screen
  // reader does not reliably read and a disabled switch cannot take focus to
  // show. It now points aria-describedby at the same reason, as Edit does
  // since #5512, and the reason names the state the program is actually in.
  describe("the Live switch says why it is locked (#5526)", () => {
    const ANSWER_FIRST =
      "Answer \u201cPartner allows cashback\u201d before switching this on.";
    const ANSWERED_NO =
      "\u201cPartner allows cashback\u201d is No on this program, so it cannot be switched on. Change it in Program rules.";
    // Program rules has no Edit until they load, so it is not named then.
    const ANSWERED_NO_NO_RULES =
      "\u201cPartner allows cashback\u201d is No on this program, so it cannot be switched on.";
    const RULES_UNREADABLE = "Program rules block switching this on.";

    beforeEach(() => {
      mocks.apiRole = "superadmin";
    });

    it.each([
      {
        state: "cashback not answered",
        cashbackAllowed: null,
        rules: rulesView(),
        reason: ANSWER_FIRST,
      },
      {
        state: "cashback not answered, rules not available",
        cashbackAllowed: undefined,
        rules: null,
        reason: ANSWER_FIRST,
      },
      {
        state: "answered No",
        cashbackAllowed: false,
        rules: rulesView(),
        reason: ANSWERED_NO,
      },
      {
        state: "answered No, rules not available",
        cashbackAllowed: false,
        rules: null,
        reason: ANSWERED_NO_NO_RULES,
      },
      {
        state: "answered No, rules still loading",
        cashbackAllowed: false,
        rules: null,
        rulesRead: "pending" as const,
        reason: ANSWERED_NO_NO_RULES,
      },
      {
        state: "answered No, rules read failed",
        cashbackAllowed: false,
        rules: null,
        rulesRead: "error" as const,
        reason: ANSWERED_NO_NO_RULES,
      },
      {
        state: "cashback not answered, rules read failed",
        cashbackAllowed: null,
        rules: null,
        rulesRead: "error" as const,
        reason: ANSWER_FIRST,
      },
      {
        state: "the partner's rules prohibit cashback",
        cashbackAllowed: true,
        rules: RULES_PROHIBIT,
        reason:
          "This programme's rules prohibit cashback, so it cannot go live.",
      },
      {
        state: "no rules recorded",
        cashbackAllowed: true,
        rules: RULES_MISSING,
        reason:
          "Record this programme's rules (allowed and prohibited promotion methods, from the partner's terms) before it can go live.",
      },
      {
        // Recording the rules also stores the answer, so they come first.
        state: "no rules recorded and cashback not answered",
        cashbackAllowed: null,
        rules: RULES_MISSING,
        reason:
          "Record this programme's rules (allowed and prohibited promotion methods, from the partner's terms) before it can go live.",
      },
      {
        // Recording Prohibited also stores No, so this is the usual pair.
        state: "rules that prohibit cashback and answered No",
        cashbackAllowed: false,
        rules: RULES_PROHIBIT,
        reason:
          "This programme's rules prohibit cashback, so it cannot go live.",
      },
      {
        state: "no rules recorded and answered No",
        cashbackAllowed: false,
        rules: RULES_MISSING,
        reason:
          "Record this programme's rules (allowed and prohibited promotion methods, from the partner's terms) before it can go live.",
      },
      {
        state: "rules that prohibit cashback with no readable reason",
        cashbackAllowed: true,
        rules: rulesView({
          status: { prohibits_cashback: true },
          block: null,
        }),
        reason: RULES_UNREADABLE,
      },
      {
        state: "a rules block with an empty message",
        cashbackAllowed: true,
        rules: rulesView({
          status: { go_live_block: "PROGRAMME_RULES_PROHIBIT_CASHBACK" },
          block: { code: "PROGRAMME_RULES_PROHIBIT_CASHBACK", message: "" },
        }),
        reason: RULES_UNREADABLE,
      },
    ])(
      "given an Off program and $state > then the locked switch announces why",
      async ({ cashbackAllowed, rules, rulesRead, reason }) => {
        mocks.rules = rules;
        mocks.rulesRead = rulesRead ?? "done";
        mocks.fetcher.mockResolvedValue(
          offer({ disabled: true, cashback_allowed: cashbackAllowed }),
        );
        renderPage();

        const live = await screen.findByRole("switch", { name: "Live" });
        expect(live).toHaveProperty("disabled", true);
        expect(announcedReason(live)).toBe(reason);
        expect(live.getAttribute("title")).toBe(reason);
        fireEvent.click(live);
        expect(mocks.patch).not.toHaveBeenCalled();
      },
    );

    it("given an Off program that may go live > then the switch has no description", async () => {
      mocks.rules = rulesView();
      mocks.fetcher.mockResolvedValue(
        offer({ disabled: true, cashback_allowed: true }),
      );
      renderPage();

      const live = await screen.findByRole("switch", { name: "Live" });
      expect(live).toHaveProperty("disabled", false);
      expect(live.hasAttribute("aria-describedby")).toBe(false);
      expect(live.hasAttribute("title")).toBe(false);
      // No stray hidden reason for a screen reader to read in browse mode.
      expect(live.parentElement?.querySelector(".sr-only")).toBeNull();
    });

    it("given a live program with cashback not answered > then switching it off is not locked and has no description", async () => {
      mocks.rules = RULES_PROHIBIT;
      mocks.fetcher.mockResolvedValue(
        offer({ disabled: false, cashback_allowed: null }),
      );
      renderPage();

      const live = await screen.findByRole("switch", { name: "Live" });
      expect(live).toHaveProperty("disabled", false);
      expect(live.hasAttribute("aria-describedby")).toBe(false);
      expect(live.hasAttribute("title")).toBe(false);
      // No stray hidden reason for a screen reader to read in browse mode.
      expect(live.parentElement?.querySelector(".sr-only")).toBeNull();
    });
  });
});

describe("ProgramPage upsize schedule and who sets it up (#6498)", () => {
  const ENDED = {
    upsize_start_date: "2026-11-01",
    upsize_end_date: "2026-11-14",
    upsize_start_time: "00:00",
    upsize_end_time: "23:59",
    upsize_special_commission: 9,
    upsize_all_product_types: true,
  };
  const UPSIZE_URL = "/admin/offer/66f1c2a9e4b07d3a1c5e8f20/upsize";

  function asEditor() {
    mocks.apiRole = "support";
    mocks.perms = new Set(["brands:manage", "brands:view"]);
  }

  beforeEach(() => {
    // Only the clock is faked: "today" is 15 Nov 2026, the owner's report day.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 15, 10, 0));
    mocks.apiRole = "superadmin";
    mocks.perms = new Set();
    mocks.rules = null;
    mocks.rulesRead = "done";
    mocks.fetcher.mockResolvedValue(offer(ENDED));
    mocks.getBrandPage.mockResolvedValue({
      brand: { _id: "brand-1", name: "Shopee TH" },
      view: "TH",
      media: { logo: "" },
      programmes: [{ offer_id: "66f1c2a9e4b07d3a1c5e8f20", is_main: true }],
      link_total: 2,
    });
    mocks.patch.mockResolvedValue({ data: {} });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("N1: given an upsize that ended on 14 Nov > then on 15 Nov it reads Ended, never Scheduled", async () => {
    renderPage();
    expect(await screen.findByText("Ended")).toBeTruthy();
    expect(screen.getByText("Members no longer see this upsize.")).toBeTruthy();
    expect(screen.queryByText("Scheduled")).toBeNull();
  });

  it("N2: given an Editor > then the upsize can be set up but Cashback cannot, and Remove upsize goes through the upsize-only save", async () => {
    asEditor();
    renderPage();
    expect(
      await screen.findByRole("button", { name: "Edit upsize event" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit cashback" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Remove upsize" }));
    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
    expect(mocks.patch.mock.calls[0]?.[0]).toBe(UPSIZE_URL);
    const body = mocks.patch.mock.calls[0]?.[1] as FormData;
    expect(body.get("upsize_start_date")).toBe("");
    expect(body.get("upsize_end_date")).toBe("");
    expect(body.get("commission_store")).toBeNull();
  });

  it("N3: given Edit on an ended upsize > then its old dates are cleared to pick a new period", async () => {
    renderPage();
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit upsize event" }),
    );
    expect(screen.getByLabelText("Start date")).toHaveProperty("value", "");
    expect(screen.getByLabelText("End date")).toHaveProperty("value", "");
  });

  it("N4: given a start before today > then the save is refused with the reason and nothing is sent", async () => {
    renderPage();
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit upsize event" }),
    );
    fireEvent.change(screen.getByLabelText("Start date"), {
      target: { value: "10/11/2026" },
    });
    fireEvent.change(screen.getByLabelText("Start time"), {
      target: { value: "00:00" },
    });
    fireEvent.change(screen.getByLabelText("End date"), {
      target: { value: "30/11/2026" },
    });
    fireEvent.change(screen.getByLabelText("End time"), {
      target: { value: "23:59" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(
      await screen.findByText("The start is today or later."),
    ).toBeTruthy();
    expect(mocks.patch).not.toHaveBeenCalled();
  });

  it("N5: given an Editor planning 20–30 Nov > then it saves through the upsize-only save", async () => {
    asEditor();
    renderPage();
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit upsize event" }),
    );
    fireEvent.change(screen.getByLabelText("Start date"), {
      target: { value: "20/11/2026" },
    });
    fireEvent.change(screen.getByLabelText("Start time"), {
      target: { value: "00:00" },
    });
    fireEvent.change(screen.getByLabelText("End date"), {
      target: { value: "30/11/2026" },
    });
    fireEvent.change(screen.getByLabelText("End time"), {
      target: { value: "23:59" },
    });
    fireEvent.change(screen.getByLabelText("Members get"), {
      target: { value: "9" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
    expect(mocks.patch.mock.calls[0]?.[0]).toBe(UPSIZE_URL);
    const body = mocks.patch.mock.calls[0]?.[1] as FormData;
    expect(body.get("upsize_start_date")).toBe("2026-11-20");
    expect(body.get("upsize_end_date")).toBe("2026-11-30");
  });
});
