// @vitest-environment happy-dom
/**
 * Coupon insight (leftover-pages canvas board, #4237): the coupon, four
 * totals, the confirmed redemptions paged in the address, and Record a
 * confirmed redemption for Coupon manage.
 */
import React from "react";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider, onlineManager } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeQueryClient } from "@/lib/query/queryClient";
import type {
  CouponInsightRedemption,
  CouponInsightsResponse,
} from "@/lib/api/couponInsightsApi";

const api = vi.hoisted(() => ({
  get: vi.fn(),
  record: vi.fn(),
  perms: {
    apiRole: "support" as string | undefined,
    granted: ["coupon:manage"] as string[],
  },
}));

vi.mock("@/lib/api/couponInsightsApi", () => ({
  getCouponInsights: api.get,
  recordCouponRedemption: api.record,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: api.perms.apiRole,
    can: (permission: string) => api.perms.granted.includes(permission),
  }),
}));

vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);

import { address, startAt } from "../testing/addressHistory";
import CouponInsightPage from "./CouponInsightPage";
import { releaseRedemption } from "./couponInsightHeld";

const NOON = new Date(2026, 11, 2, 12, 0).toISOString();

function redemptionRow(n: number): CouponInsightRedemption {
  return {
    id: `r${n}`,
    referenceId: `lazada-order-${n}`,
    status: "redeemed",
    usedAt: NOON,
  };
}

function answer(
  over: Partial<CouponInsightsResponse["redemptions"]> = {},
): CouponInsightsResponse {
  return {
    coupon: {
      code: "GGC1212",
      discount: 10,
      id: "cp1",
      name: "Lazada 12.12 extra 10%",
      offerName: "Lazada TH",
    },
    metrics: {
      codeCopies: 1137,
      copyRate: 13.5,
      detailViews: 8420,
      usageAmount: 212,
      usageUnit: "redemptions",
    },
    redemptions: {
      data: [redemptionRow(1), redemptionRow(2)],
      limit: 25,
      page: 1,
      total: 212,
      totalPages: 9,
      ...over,
    },
  };
}

const PATH = "/coupon/cp1/insight";

function query() {
  return new URL(address(), "http://admin.test").searchParams;
}

/** The app's own client, retries and all, with only the wait zeroed. */
function appClient() {
  const client = makeQueryClient();
  client.setDefaultOptions({
    queries: { ...client.getDefaultOptions().queries, retryDelay: 0 },
  });
  return client;
}

function renderPage(client = appClient()) {
  return render(
    <QueryClientProvider client={client}>
      <CouponInsightPage couponId="cp1" />
    </QueryClientProvider>,
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/**
 * A failed answer as the admin client hands it on: the interceptor rejects
 * with the response itself (`lib/axios/client.ts`), so `status` is on top,
 * which is what the query client's retry rule reads.
 */
function httpError(
  status: number,
  message: string,
  headers: Record<string, string> = {},
) {
  return { status, data: { message }, headers };
}

beforeEach(() => {
  api.get.mockReset().mockResolvedValue(answer());
  api.record.mockReset();
  api.perms.apiRole = "support";
  api.perms.granted = ["coupon:manage"];
  startAt(PATH);
});

afterEach(() => {
  cleanup();
  // A held redemption outlives the page on purpose; tests start clean.
  releaseRedemption("cp1");
});

describe("CouponInsightPage", () => {
  it("draws the coupon, the four totals as the server sent them, and the uses", async () => {
    renderPage();
    expect(
      await screen.findByRole("heading", { level: 1, name: "Coupon insight" }),
    ).toBeTruthy();
    await screen.findByText("Lazada 12.12 extra 10%");
    const coupon = document.querySelector<HTMLElement>(
      'section[aria-label="Coupon"]',
    );
    if (!coupon) throw new Error("No coupon section");
    expect(within(coupon).getByText("Lazada TH")).toBeTruthy();
    expect(within(coupon).getByText("Lazada 12.12 extra 10%")).toBeTruthy();
    expect(within(coupon).getByText("GGC1212")).toBeTruthy();
    expect(
      within(coupon).getByRole("button", { name: "Copy coupon code" }),
    ).toBeTruthy();

    expect(screen.getByText("8,420")).toBeTruthy();
    expect(screen.getByText("1,137")).toBeTruthy();
    // A percentage already: never multiplied again.
    expect(screen.getByText("13.5%")).toBeTruthy();
    expect(screen.getByText("212")).toBeTruthy();
    expect(screen.getByText(/No money value is shown/)).toBeTruthy();

    const table = screen.getByRole("table", { name: "Confirmed redemptions" });
    for (const header of ["Reference", "Date", "Status"]) {
      expect(
        within(table).getByRole("columnheader", { name: header }),
      ).toBeTruthy();
    }
    expect(within(table).getByText("lazada-order-1")).toBeTruthy();
    expect(within(table).getAllByText("02/12/2026 · 12:00").length).toBe(2);
    expect(within(table).getAllByText("Confirmed").length).toBe(2);
    // Each copy button names the reference it copies.
    expect(
      within(table).getByRole("button", {
        name: "Copy reference lazada-order-1",
      }),
    ).toBeTruthy();
    expect(
      within(table).getByRole("button", {
        name: "Copy reference lazada-order-2",
      }),
    ).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith("cp1", { limit: 25, page: 1 });
  });

  it("reads the page and size in the address, and a new size goes back to page 1", async () => {
    startAt(`${PATH}?page=3&size=50`);
    renderPage();
    await screen.findByText("lazada-order-1");
    expect(api.get).toHaveBeenLastCalledWith("cp1", { limit: 50, page: 3 });
    await userEvent.selectOptions(screen.getByLabelText(/Show/), "10");
    await waitFor(() =>
      expect(api.get).toHaveBeenLastCalledWith("cp1", { limit: 10, page: 1 }),
    );
    expect(query().get("size")).toBe("10");
    expect(query().get("page")).toBeNull();
  });

  it("reads again on every visit, even with a fresh copy cached", async () => {
    const client = appClient();
    const view = () => (
      <QueryClientProvider client={client}>
        <CouponInsightPage couponId="cp1" />
      </QueryClientProvider>
    );
    const first = render(view());
    await screen.findByText("lazada-order-1");
    first.unmount();
    render(view());
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
  });

  it("a new size on page 1 reads again at that size", async () => {
    startAt(`${PATH}?size=50`);
    renderPage();
    await screen.findByText("lazada-order-1");
    await userEvent.selectOptions(screen.getByLabelText(/Show/), "10");
    await waitFor(() =>
      expect(api.get).toHaveBeenLastCalledWith("cp1", { limit: 10, page: 1 }),
    );
  });

  it("drops a size the page would never write", async () => {
    startAt(`${PATH}?size=7`);
    renderPage();
    await screen.findByText("lazada-order-1");
    await waitFor(() => expect(query().get("size")).toBeNull());
  });

  it("given no uses > the empty state, and no table", async () => {
    api.get.mockResolvedValue(answer({ data: [], total: 0, totalPages: 0 }));
    renderPage();
    expect(
      await screen.findByText("No confirmed redemptions yet"),
    ).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("given a refusal > the server's words and no Try again", async () => {
    api.get.mockRejectedValue(httpError(403, "Not your country."));
    renderPage();
    expect(await screen.findByText(/Not your country\./)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    // Retrying cannot change a refusal: the list was asked once.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(api.get).toHaveBeenCalledTimes(1);
  });

  it("given a server error > Try again reads again, never the empty state", async () => {
    api.get.mockRejectedValue(httpError(500, "Boom"));
    renderPage();
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByText("No confirmed redemptions yet")).toBeNull();
    api.get.mockResolvedValue(answer());
    await userEvent.click(retry);
    expect(await screen.findByText("lazada-order-1")).toBeTruthy();
  });

  it("given a new page from a page with rows > the table stays drawn while it loads", async () => {
    renderPage();
    await screen.findByText("lazada-order-1");
    const next = deferred<ReturnType<typeof answer>>();
    api.get.mockReturnValue(next.promise);
    await userEvent.click(
      within(screen.getByRole("navigation", { name: /pages$/ })).getByRole(
        "button",
        { name: /Next/ },
      ),
    );
    await waitFor(() =>
      expect(api.get).toHaveBeenLastCalledWith("cp1", { limit: 25, page: 2 }),
    );
    // The last page's rows stay until the new page answers: no loading
    // block in their place, so focus can stay on Next.
    expect(
      screen.getByRole("table", { name: "Confirmed redemptions" }),
    ).toBeTruthy();
    expect(screen.queryByText("Loading confirmed redemptions")).toBeNull();
    await act(async () => {
      next.resolve(answer({ data: [redemptionRow(26)], page: 2 }));
    });
    expect(await screen.findByText("lazada-order-26")).toBeTruthy();
  });

  it("given a new page from an empty page > loading, never the empty state or an empty table", async () => {
    startAt(`${PATH}?page=2`);
    const first = deferred<ReturnType<typeof answer>>();
    api.get.mockImplementation((_id: string, { page }: { page: number }) =>
      page === 2
        ? Promise.resolve(answer({ data: [], total: 0, totalPages: 0 }))
        : first.promise,
    );
    renderPage();
    await screen.findByText("No confirmed redemptions yet");
    await act(async () => {
      window.history.pushState({}, "", PATH);
    });
    await waitFor(() =>
      expect(api.get).toHaveBeenLastCalledWith("cp1", { limit: 25, page: 1 }),
    );
    // Page 2's empty answer is still held while page 1 reads: it never
    // answers for page 1.
    expect(screen.getByText("Loading confirmed redemptions")).toBeTruthy();
    expect(screen.queryByText("No confirmed redemptions yet")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    await act(async () => {
      first.resolve(answer());
    });
    expect(await screen.findByText("lazada-order-1")).toBeTruthy();
  });

  it("given no Coupon manage > no Record form", async () => {
    api.perms.granted = [];
    renderPage();
    await screen.findByText("lazada-order-1");
    expect(screen.queryByRole("form")).toBeNull();
  });

  it("given a Viewer with Coupon manage > still no Record form (the API's support floor)", async () => {
    api.perms.apiRole = "viewer";
    renderPage();
    await screen.findByText("lazada-order-1");
    expect(screen.queryByRole("form")).toBeNull();
  });
});

describe("CouponInsightPage: Record a confirmed redemption", () => {
  async function form() {
    return screen.findByRole("form", {
      name: "Record a confirmed redemption",
    });
  }

  it("refuses a bad reference before sending and focuses it", async () => {
    renderPage();
    const f = await form();
    const field = within(f).getByLabelText("Reference ID");
    await userEvent.type(field, "a b");
    await userEvent.click(
      within(f).getByRole("button", { name: "Record redemption" }),
    );
    expect(
      within(f).getByText(
        "Use 3 to 128 letters, digits, dots, dashes, underscores or colons.",
      ),
    ).toBeTruthy();
    expect(document.activeElement).toBe(field);
    expect(api.record).not.toHaveBeenCalled();
  });

  it("records once, reads again, says what the server did and focuses the message", async () => {
    let resolve!: (value: { recorded: boolean }) => void;
    api.record.mockReturnValue(
      new Promise((res) => {
        resolve = res;
      }),
    );
    startAt(`${PATH}?page=2`);
    renderPage();
    const f = await form();
    await userEvent.type(
      within(f).getByLabelText("Reference ID"),
      " lazada-order-99 ",
    );
    const button = within(f).getByRole("button", {
      name: "Record redemption",
    });
    await userEvent.click(button);
    await userEvent.click(button);
    expect(api.record).toHaveBeenCalledTimes(1);
    const [id, input] = api.record.mock.calls[0] ?? [];
    expect(id).toBe("cp1");
    expect(input.referenceId).toBe("lazada-order-99");
    expect(Number.isNaN(Date.parse(input.occurredAt))).toBe(false);

    const reads = api.get.mock.calls.length;
    await act(async () => {
      resolve({ recorded: true });
    });
    const notice = await within(f).findByText(
      "Redemption lazada-order-99 recorded.",
    );
    expect(api.get.mock.calls.length).toBeGreaterThan(reads);
    await waitFor(() =>
      expect(document.activeElement).toBe(notice.closest("[tabindex]")),
    );
    // The new use is newest: the list goes back to page 1.
    await waitFor(() => expect(query().get("page")).toBeNull());
    expect(
      (within(f).getByLabelText("Reference ID") as HTMLInputElement).value,
    ).toBe("");
  });

  it("on page 1, says it worked only after the totals were read again", async () => {
    api.record.mockResolvedValue({ recorded: true });
    renderPage();
    const f = await form();
    const reread = deferred<ReturnType<typeof answer>>();
    api.get.mockReturnValue(reread.promise);
    await userEvent.type(within(f).getByLabelText("Reference ID"), "p1-ref");
    const button = within(f).getByRole("button", {
      name: "Record redemption",
    }) as HTMLButtonElement;
    await userEvent.click(button);
    await waitFor(() => expect(api.get).toHaveBeenCalled());
    // The read has not answered: no claim yet, and no second write.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(within(f).queryByText(/p1-ref recorded/)).toBeNull();
    expect(
      (
        within(f).getByRole("button", {
          name: "Recording…",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    await act(async () => {
      reread.resolve(answer());
    });
    await within(f).findByText("Redemption p1-ref recorded.");
  });

  it("while a save runs, a revisit cannot send another", async () => {
    const late = deferred<{ recorded: boolean }>();
    api.record.mockReturnValue(late.promise);
    const client = appClient();
    const view = renderPage(client);
    const f = await form();
    await userEvent.type(within(f).getByLabelText("Reference ID"), "first");
    await userEvent.click(
      within(f).getByRole("button", { name: "Record redemption" }),
    );
    view.unmount();
    renderPage(client);
    const again = await form();
    const button = within(again).getByRole("button", {
      name: "Recording…",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(
      (within(again).getByLabelText("Reference ID") as HTMLInputElement)
        .disabled,
    ).toBe(true);
    await userEvent.click(button);
    expect(api.record).toHaveBeenCalledTimes(1);
    await act(async () => {
      late.resolve({ recorded: true });
    });
    await waitFor(() =>
      expect(
        (
          within(again).getByRole("button", {
            name: "Record redemption",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
  });

  it("says plainly when the server already had that reference", async () => {
    api.record.mockResolvedValue({ recorded: false });
    renderPage();
    const f = await form();
    await userEvent.type(within(f).getByLabelText("Reference ID"), "dup-1");
    await userEvent.click(
      within(f).getByRole("button", { name: "Record redemption" }),
    );
    expect(
      await within(f).findByText(
        "Redemption dup-1 was already recorded; nothing was added.",
      ),
    ).toBeTruthy();
  });

  it("given no answer > Try again resends the same reference", async () => {
    api.record
      .mockRejectedValueOnce(httpError(503, "Down"))
      .mockResolvedValueOnce({ recorded: true });
    renderPage();
    const f = await form();
    await userEvent.type(within(f).getByLabelText("Reference ID"), "ref-503");
    await userEvent.click(
      within(f).getByRole("button", { name: "Record redemption" }),
    );
    expect(await within(f).findByRole("alert")).toBeTruthy();
    await userEvent.click(within(f).getByRole("button", { name: "Try again" }));
    await within(f).findByText("Redemption ref-503 recorded.");
    expect(api.record).toHaveBeenCalledTimes(2);
    expect(api.record.mock.calls[1]?.[1].referenceId).toBe("ref-503");
    // The confirmed retry releases the hold.
    expect(
      (
        within(f).getByRole("button", {
          name: "Record redemption",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it("given no clear answer > holds that redemption, across a revisit, until the list is read again", async () => {
    api.record.mockRejectedValue(httpError(502, "Bad gateway"));
    const client = appClient();
    const view = renderPage(client);
    const f = await form();
    await userEvent.type(within(f).getByLabelText("Reference ID"), "ref-502");
    await userEvent.click(
      within(f).getByRole("button", { name: "Record redemption" }),
    );
    expect(await within(f).findByRole("alert")).toBeTruthy();
    // It may have been recorded: no new redemption, and the fields keep
    // exactly what was sent.
    const reference = within(f).getByLabelText(
      "Reference ID",
    ) as HTMLInputElement;
    expect(reference.disabled).toBe(true);
    expect(reference.value).toBe("ref-502");
    expect(
      (
        within(f).getByRole("button", {
          name: "Record redemption",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    // Leaving and coming back keeps the hold and says why.
    view.unmount();
    renderPage(client);
    const again = await form();
    expect(
      await within(again).findByText(/ref-502 got no clear answer/),
    ).toBeTruthy();
    expect(
      (within(again).getByLabelText("Reference ID") as HTMLInputElement).value,
    ).toBe("ref-502");

    // A read that keeps failing keeps it held.
    api.get.mockRejectedValue(httpError(503, "Down"));
    await userEvent.click(
      within(again).getByRole("button", { name: "Read the list again" }),
    );
    await waitFor(() => expect(api.get.mock.calls.length).toBeGreaterThan(2));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    // The failed read shows its own error, and the hold is kept.
    const tryAgain = await screen.findByRole("button", { name: "Try again" });
    api.get.mockResolvedValue(answer());
    await userEvent.click(tryAgain);
    const back = await form();
    expect(
      (within(back).getByLabelText("Reference ID") as HTMLInputElement)
        .disabled,
    ).toBe(true);
    expect(within(back).getByText(/ref-502 got no clear answer/)).toBeTruthy();

    // A good read without the reference on the page keeps it held: it may
    // be recorded on another page, or not at all. Send it again instead.
    await userEvent.click(
      within(back).getByRole("button", { name: "Read the list again" }),
    );
    const absent = await within(back).findByText(
      /ref-502 is not on this page of the list\. Send it again/,
    );
    expect(document.activeElement).toBe(absent);
    expect(
      (within(back).getByLabelText("Reference ID") as HTMLInputElement)
        .disabled,
    ).toBe(true);

    // With the reference in the list, it was recorded: the hold goes, and
    // focus lands on the words that say so.
    api.get.mockResolvedValue(
      answer({
        data: [
          { ...redemptionRow(9), referenceId: "ref-502" },
          redemptionRow(1),
        ],
      }),
    );
    await userEvent.click(
      within(back).getByRole("button", { name: "Read the list again" }),
    );
    const found = await within(back).findByText(
      "ref-502 is in the list, so it was recorded.",
    );
    expect(document.activeElement).toBe(found.closest("[tabindex]"));
    expect(
      (within(back).getByLabelText("Reference ID") as HTMLInputElement)
        .disabled,
    ).toBe(false);
    expect(screen.queryByText(/got no clear answer/)).toBeNull();
    expect(api.record).toHaveBeenCalledTimes(1);
  });

  it("given a rate limit > the fields keep what was sent until the automatic resend", async () => {
    api.record.mockRejectedValue(
      httpError(429, "Too many requests", { "retry-after": "60" }),
    );
    renderPage(appClient());
    const f = await form();
    await userEvent.type(within(f).getByLabelText("Reference ID"), "ref-429");
    await userEvent.click(
      within(f).getByRole("button", { name: "Record redemption" }),
    );
    await waitFor(() => expect(api.record).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(
        (within(f).getByLabelText("Reference ID") as HTMLInputElement).disabled,
      ).toBe(true),
    );
    expect(
      (within(f).getByLabelText("Reference ID") as HTMLInputElement).value,
    ).toBe("ref-429");
  });

  it("given a rate limit, then a revisit > says it was not recorded, keeps it, and Send it again sends it", async () => {
    const busy = httpError(429, "Too many requests", { "retry-after": "60" });
    api.record
      .mockRejectedValueOnce(busy)
      .mockResolvedValueOnce({ recorded: true });
    const client = appClient();
    const view = renderPage(client);
    const f = await form();
    await userEvent.type(within(f).getByLabelText("Reference ID"), "ref-429");
    await userEvent.click(
      within(f).getByRole("button", { name: "Record redemption" }),
    );
    await waitFor(() => expect(api.record).toHaveBeenCalledTimes(1));
    view.unmount();
    renderPage(client);
    const again = await form();
    expect(
      await within(again).findByText(/ref-429 was not recorded/),
    ).toBeTruthy();
    const box = within(again).getByLabelText(
      "Reference ID",
    ) as HTMLInputElement;
    expect(box.value).toBe("ref-429");
    expect(box.disabled).toBe(true);
    expect(
      (
        within(again).getByRole("button", {
          name: "Record redemption",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    await userEvent.click(
      within(again).getByRole("button", { name: "Send it again" }),
    );
    await waitFor(() => expect(api.record).toHaveBeenCalledTimes(2));
    expect(api.record.mock.calls[1]?.[1]).toEqual(
      api.record.mock.calls[0]?.[1],
    );
    // The resend completed: its confirmation shows, the form opens again,
    // and only then is the turned-away notice gone for good.
    expect(
      await within(again).findByText("Redemption ref-429 recorded."),
    ).toBeTruthy();
    await waitFor(() => expect(box.disabled).toBe(false));
    expect(box.value).toBe("");
    expect(within(again).queryByText(/was not recorded/)).toBeNull();
  });

  it("given a rate-limited redemption set aside > the form opens empty, focused", async () => {
    api.record.mockRejectedValueOnce(
      httpError(429, "Too many requests", { "retry-after": "60" }),
    );
    const client = appClient();
    const view = renderPage(client);
    const f = await form();
    await userEvent.type(within(f).getByLabelText("Reference ID"), "ref-429");
    await userEvent.click(
      within(f).getByRole("button", { name: "Record redemption" }),
    );
    await waitFor(() => expect(api.record).toHaveBeenCalledTimes(1));
    view.unmount();
    renderPage(client);
    const again = await form();
    await userEvent.click(
      await within(again).findByRole("button", { name: "Set it aside" }),
    );
    const box = within(again).getByLabelText(
      "Reference ID",
    ) as HTMLInputElement;
    expect(box.value).toBe("");
    expect(box.disabled).toBe(false);
    expect(document.activeElement).toBe(box);
    expect(api.record).toHaveBeenCalledTimes(1);
  });

  it("given a held redemption, Read the list again offline > still held, and it says so", async () => {
    api.record.mockRejectedValue(httpError(502, "Bad gateway"));
    renderPage(appClient());
    const f = await form();
    await userEvent.type(within(f).getByLabelText("Reference ID"), "ref-off");
    await userEvent.click(
      within(f).getByRole("button", { name: "Record redemption" }),
    );
    const read = await within(f).findByRole("button", {
      name: "Read the list again",
    });
    onlineManager.setOnline(false);
    try {
      await userEvent.click(read);
      expect(
        await within(f).findByText(/The list could not be read/),
      ).toBeTruthy();
      expect(
        (within(f).getByLabelText("Reference ID") as HTMLInputElement).disabled,
      ).toBe(true);
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it("given a held redemption after a revisit > Send it again resends exactly it", async () => {
    api.record
      .mockRejectedValueOnce(httpError(504, "Timeout"))
      .mockResolvedValueOnce({ recorded: false });
    const client = appClient();
    const view = renderPage(client);
    const f = await form();
    await userEvent.type(within(f).getByLabelText("Reference ID"), "ref-504");
    await userEvent.click(
      within(f).getByRole("button", { name: "Record redemption" }),
    );
    await within(f).findByRole("alert");
    view.unmount();
    renderPage(client);
    const again = await form();
    await userEvent.click(
      await within(again).findByRole("button", { name: "Send it again" }),
    );
    await within(again).findByText(
      "Redemption ref-504 was already recorded; nothing was added.",
    );
    expect(api.record).toHaveBeenCalledTimes(2);
    expect(api.record.mock.calls[1]?.[1]).toEqual(
      api.record.mock.calls[0]?.[1],
    );
  });

  /**
   * A check started on page 2, then a revisit on page 1 while it was still
   * reading. Page 1 already lists the held reference.
   */
  async function checkLeftPendingOnPage2() {
    api.record.mockRejectedValueOnce(httpError(502, "Bad gateway"));
    startAt(`${PATH}?page=2`);
    const client = appClient();
    const view = renderPage(client);
    const f = await form();
    await userEvent.type(within(f).getByLabelText("Reference ID"), "ref-old");
    await userEvent.click(
      within(f).getByRole("button", { name: "Record redemption" }),
    );
    await within(f).findByText(/ref-old got no clear answer/);

    const page2 = deferred<ReturnType<typeof answer>>();
    const withOld = answer({
      data: [{ ...redemptionRow(9), referenceId: "ref-old" }, redemptionRow(1)],
    });
    api.get.mockImplementation((_id: string, { page }: { page: number }) =>
      page === 2 ? page2.promise : Promise.resolve(withOld),
    );
    await userEvent.click(
      within(f).getByRole("button", { name: "Read the list again" }),
    );
    await waitFor(() =>
      expect(api.get).toHaveBeenLastCalledWith("cp1", { limit: 25, page: 2 }),
    );
    view.unmount();
    startAt(PATH);
    renderPage(client);
    const again = await form();
    await within(again).findByText(/ref-old got no clear answer/);
    await screen.findByText("ref-old");
    return { again, page2, withOld };
  }

  it("given a check still reading when a revisit settles that redemption and holds a new one > the late check never releases the new one", async () => {
    const { again, page2, withOld } = await checkLeftPendingOnPage2();
    // The revisit settles ref-old, then a new redemption gets no clear answer.
    api.record.mockResolvedValueOnce({ recorded: false });
    await userEvent.click(
      within(again).getByRole("button", { name: "Send it again" }),
    );
    await within(again).findByText(
      "Redemption ref-old was already recorded; nothing was added.",
    );
    api.record.mockRejectedValueOnce(httpError(502, "Bad gateway"));
    await userEvent.type(
      within(again).getByLabelText("Reference ID"),
      "ref-new",
    );
    await userEvent.click(
      within(again).getByRole("button", { name: "Record redemption" }),
    );
    await within(again).findByText(/ref-new got no clear answer/);

    // The old check's own page does list ref-old: it was recorded, but the
    // hold it started from is gone, and ref-new's must stay.
    await act(async () => {
      page2.resolve(withOld);
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(within(again).getByText(/ref-new got no clear answer/)).toBeTruthy();
    const box = within(again).getByLabelText(
      "Reference ID",
    ) as HTMLInputElement;
    expect(box.disabled).toBe(true);
    expect(box.value).toBe("ref-new");
  });

  it("given a check still reading when a revisit shows another page > only the page it read can release the hold", async () => {
    const { again, page2 } = await checkLeftPendingOnPage2();
    // Page 2, the page the check read, does not list ref-old; page 1, on
    // screen now, does. Page 1 never answers for that check.
    await act(async () => {
      page2.resolve(answer());
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(within(again).getByText(/ref-old got no clear answer/)).toBeTruthy();
    expect(
      (within(again).getByLabelText("Reference ID") as HTMLInputElement)
        .disabled,
    ).toBe(true);
    // The revisit's own check reads page 1 and releases it.
    await userEvent.click(
      within(again).getByRole("button", { name: "Read the list again" }),
    );
    expect(
      await within(again).findByText(
        "ref-old is in the list, so it was recorded.",
      ),
    ).toBeTruthy();
    expect(api.record).toHaveBeenCalledTimes(1);
  });
  it("given a confirmed save whose re-read of this page fails > the form stays with its words, and the error shows above the list", async () => {
    api.record.mockResolvedValue({ recorded: true });
    renderPage();
    const f = await form();
    await userEvent.type(within(f).getByLabelText("Reference ID"), "ref-ok");
    api.get.mockRejectedValue(httpError(500, "Boom"));
    await userEvent.click(
      within(f).getByRole("button", { name: "Record redemption" }),
    );
    // The last answer stays drawn, and the form with it; the words say the
    // list and Usage are from before the save (#7483 review round 3).
    const told = await within(f).findByText(
      "Redemption ref-ok recorded. The list could not be read again to show it.",
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(told.closest("[tabindex]")),
    );
    expect(screen.getByRole("form")).toBe(f);
    expect(screen.getByText("lazada-order-1")).toBeTruthy();
    const box = within(f).getByLabelText("Reference ID") as HTMLInputElement;
    expect(box.disabled).toBe(false);
    expect(box.value).toBe("");
    // Try again reads the list; focus goes to its heading, never to body.
    api.get.mockResolvedValue(answer());
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull(),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("heading", {
          level: 2,
          name: /^Confirmed redemptions/,
        }),
      ),
    );
    // The list now shows it: the words lose the suffix.
    expect(within(f).getByText("Redemption ref-ok recorded.")).toBeTruthy();
    expect(api.record).toHaveBeenCalledTimes(1);
  });

  it("given a confirmed save whose re-read is refused > the server's words above the list, no Try again", async () => {
    api.record.mockResolvedValue({ recorded: true });
    renderPage();
    const f = await form();
    await userEvent.type(within(f).getByLabelText("Reference ID"), "ref-403");
    api.get.mockRejectedValue(httpError(403, "Not your country."));
    await userEvent.click(
      within(f).getByRole("button", { name: "Record redemption" }),
    );
    await within(f).findByText(
      "Redemption ref-403 recorded. The list could not be read again to show it.",
    );
    expect(screen.getByText(/Not your country\./)).toBeTruthy();
    // Retrying cannot change a refusal (#7483 review round 3).
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.getByText("lazada-order-1")).toBeTruthy();
  });

  it("given a failed Try again on a re-read > a later read that answers never pulls focus to the list heading", async () => {
    const client = appClient();
    renderPage(client);
    await screen.findByText("lazada-order-1");
    // A read again of this page fails: the last answer stays drawn.
    api.get.mockRejectedValue(httpError(500, "Boom"));
    await act(async () => {
      await client.refetchQueries({ queryKey: ["coupon-insights", "cp1"] });
    });
    const retry = await screen.findByRole("button", { name: "Try again" });
    // Try again fails too, and its read is over.
    const asked = api.get.mock.calls.length;
    await userEvent.click(retry);
    await waitFor(() => {
      expect(api.get.mock.calls.length).toBeGreaterThan(asked);
      expect(client.isFetching()).toBe(0);
    });
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    // The admin moves on, outside the page body (as to the menu).
    const elsewhere = document.createElement("button");
    elsewhere.textContent = "Elsewhere";
    document.body.append(elsewhere);
    try {
      elsewhere.focus();
      api.get.mockResolvedValue(answer());
      // A read the admin did not ask for (focus or reconnect) answers.
      await act(async () => {
        await client.refetchQueries({ queryKey: ["coupon-insights", "cp1"] });
      });
      await waitFor(() =>
        expect(screen.queryByRole("button", { name: "Try again" })).toBeNull(),
      );
      expect(document.activeElement).toBe(elsewhere);
    } finally {
      elsewhere.remove();
    }
  });

  /** On page 2, a save goes back to page 1, whose read fails: nothing to draw. */
  async function savedThenPage1Fails(client = appClient()) {
    startAt(`${PATH}?page=2`);
    let page1Fails = true;
    api.get.mockImplementation((_id: string, { page }: { page: number }) =>
      page === 1 && page1Fails
        ? Promise.reject(httpError(500, "Boom"))
        : Promise.resolve(answer()),
    );
    api.record.mockResolvedValue({ recorded: true });
    renderPage(client);
    const f = await form();
    await userEvent.type(within(f).getByLabelText("Reference ID"), "ref-ok");
    await userEvent.click(
      within(f).getByRole("button", { name: "Record redemption" }),
    );
    const told = await screen.findByText(
      "Redemption ref-ok recorded. The list could not be read again to show it.",
    );
    expect(screen.queryByRole("form")).toBeNull();
    return {
      told,
      client,
      fixPage1: () => {
        page1Fails = false;
      },
    };
  }

  it("given a confirmed save whose re-read has nothing to draw > still says it was recorded, and Try again opens the form with it", async () => {
    const { told, fixPage1 } = await savedThenPage1Fails();
    await waitFor(() =>
      expect(document.activeElement).toBe(told.closest("[tabindex]")),
    );
    fixPage1();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    const back = await form();
    expect(within(back).getByText("Redemption ref-ok recorded.")).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("heading", {
          level: 2,
          name: /^Confirmed redemptions/,
        }),
      ),
    );
    const box = within(back).getByLabelText("Reference ID") as HTMLInputElement;
    expect(box.disabled).toBe(false);
    expect(box.value).toBe("");
    expect(screen.queryByText(/got no clear answer/)).toBeNull();
    expect(api.record).toHaveBeenCalledTimes(1);
  });

  it("given a receipt drawn again by a later read > it never takes focus from where the admin is", async () => {
    const { told, client, fixPage1 } = await savedThenPage1Fails();
    await waitFor(() =>
      expect(document.activeElement).toBe(told.closest("[tabindex]")),
    );
    // The admin moves on, outside the page body (as to the menu).
    const elsewhere = document.createElement("button");
    elsewhere.textContent = "Elsewhere";
    document.body.append(elsewhere);
    try {
      elsewhere.focus();
      fixPage1();
      // A read the admin did not ask for (focus or reconnect) answers.
      await act(async () => {
        await client.refetchQueries({ queryKey: ["coupon-insights", "cp1"] });
      });
      const back = await form();
      expect(
        within(back).getByText("Redemption ref-ok recorded."),
      ).toBeTruthy();
      expect(document.activeElement).toBe(elsewhere);
    } finally {
      elsewhere.remove();
    }
  });

  it("given a save, then a page whose read fails > the save's words are gone and focus stays off them", async () => {
    api.record.mockResolvedValue({ recorded: true });
    renderPage();
    const f = await form();
    await userEvent.type(within(f).getByLabelText("Reference ID"), "ref-pg");
    await userEvent.click(
      within(f).getByRole("button", { name: "Record redemption" }),
    );
    await within(f).findByText("Redemption ref-pg recorded.");
    api.get.mockImplementation((_id: string, { page }: { page: number }) =>
      page === 2
        ? Promise.reject(httpError(500, "Boom"))
        : Promise.resolve(answer()),
    );
    await userEvent.click(
      within(screen.getByRole("navigation", { name: /pages$/ })).getByRole(
        "button",
        { name: /Next/ },
      ),
    );
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByText(/ref-pg recorded/)).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(
      document.activeElement?.closest('[role="status"]')?.textContent ?? "",
    ).not.toMatch(/recorded/);
    expect(retry).toBeTruthy();
  });

  it("given a save, then a new Show size > the save's words are gone", async () => {
    api.record.mockResolvedValue({ recorded: true });
    renderPage();
    const f = await form();
    await userEvent.type(within(f).getByLabelText("Reference ID"), "ref-size");
    await userEvent.click(
      within(f).getByRole("button", { name: "Record redemption" }),
    );
    await within(f).findByText("Redemption ref-size recorded.");
    await userEvent.selectOptions(screen.getByLabelText(/Show/), "10");
    await waitFor(() =>
      expect(api.get).toHaveBeenLastCalledWith("cp1", { limit: 10, page: 1 }),
    );
    await waitFor(() =>
      expect(screen.queryByText(/ref-size recorded/)).toBeNull(),
    );
  });

  it("given a held redemption, a failed Read the list again > the form and its notice stay, and focus lands on what it means", async () => {
    api.record.mockRejectedValue(httpError(502, "Bad gateway"));
    renderPage();
    const f = await form();
    await userEvent.type(within(f).getByLabelText("Reference ID"), "ref-hold");
    await userEvent.click(
      within(f).getByRole("button", { name: "Record redemption" }),
    );
    await within(f).findByText(/ref-hold got no clear answer/);
    api.get.mockRejectedValue(httpError(503, "Down"));
    await userEvent.click(
      within(f).getByRole("button", { name: "Read the list again" }),
    );
    const words = await within(f).findByText(
      "The list could not be read again, so it is still not known whether ref-hold was recorded.",
    );
    expect(screen.getByRole("form")).toBe(f);
    expect(within(f).getByText(/ref-hold got no clear answer/)).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(words);
    expect(
      (within(f).getByLabelText("Reference ID") as HTMLInputElement).disabled,
    ).toBe(true);
    expect(api.record).toHaveBeenCalledTimes(1);
  });

  it("given a second save > the first save's words go as soon as it is sent", async () => {
    api.record.mockResolvedValueOnce({ recorded: true });
    renderPage();
    const f = await form();
    await userEvent.type(within(f).getByLabelText("Reference ID"), "first-1");
    await userEvent.click(
      within(f).getByRole("button", { name: "Record redemption" }),
    );
    await within(f).findByText("Redemption first-1 recorded.");
    const second = deferred<{ recorded: boolean }>();
    api.record.mockReturnValueOnce(second.promise);
    await userEvent.type(within(f).getByLabelText("Reference ID"), "second-2");
    await userEvent.click(
      within(f).getByRole("button", { name: "Record redemption" }),
    );
    await waitFor(() => expect(api.record).toHaveBeenCalledTimes(2));
    // Still running: the first save's words no longer stand for this one.
    expect(within(f).queryByText("Redemption first-1 recorded.")).toBeNull();
    await act(async () => {
      second.resolve({ recorded: false });
    });
    expect(
      await within(f).findByText(
        "Redemption second-2 was already recorded; nothing was added.",
      ),
    ).toBeTruthy();
  });

  it("given a refusal > nothing is held, here or after a revisit", async () => {
    api.record.mockRejectedValue(httpError(403, "Not your country."));
    const client = appClient();
    const view = renderPage(client);
    const f = await form();
    await userEvent.type(within(f).getByLabelText("Reference ID"), "ref-403");
    await userEvent.click(
      within(f).getByRole("button", { name: "Record redemption" }),
    );
    expect(await within(f).findByText(/Not your country\./)).toBeTruthy();
    // A refusal saved nothing: no hold, and the form stays open as typed.
    const box = within(f).getByLabelText("Reference ID") as HTMLInputElement;
    expect(box.disabled).toBe(false);
    expect(box.value).toBe("ref-403");
    expect(within(f).queryByText(/got no clear answer/)).toBeNull();
    view.unmount();
    renderPage(client);
    const again = await form();
    const fresh = within(again).getByLabelText(
      "Reference ID",
    ) as HTMLInputElement;
    expect(fresh.disabled).toBe(false);
    expect(fresh.value).toBe("");
    expect(within(again).queryByText(/got no clear answer/)).toBeNull();
    expect(api.record).toHaveBeenCalledTimes(1);
  });

  it("given a held redemption, while Read the list again runs > both buttons are off and nothing is sent", async () => {
    api.record.mockRejectedValueOnce(httpError(502, "Bad gateway"));
    const client = appClient();
    const view = renderPage(client);
    const f = await form();
    await userEvent.type(within(f).getByLabelText("Reference ID"), "ref-run");
    await userEvent.click(
      within(f).getByRole("button", { name: "Record redemption" }),
    );
    await within(f).findByRole("alert");
    // After a revisit the notice offers both Read the list again and Send it again.
    view.unmount();
    renderPage(client);
    const again = await form();
    const send = (await within(again).findByRole("button", {
      name: "Send it again",
    })) as HTMLButtonElement;
    const reading = deferred<ReturnType<typeof answer>>();
    api.get.mockReturnValue(reading.promise);
    await userEvent.click(
      within(again).getByRole("button", { name: "Read the list again" }),
    );
    const read = (await within(again).findByRole("button", {
      name: "Reading…",
    })) as HTMLButtonElement;
    expect(read.disabled).toBe(true);
    expect(send.disabled).toBe(true);
    await userEvent.click(send);
    expect(api.record).toHaveBeenCalledTimes(1);
    await act(async () => {
      reading.resolve(answer());
    });
    await waitFor(() => expect(send.disabled).toBe(false));
  });

  it("given a turned-away redemption resent and refused > the turned-away notice goes and the form opens", async () => {
    api.record
      .mockRejectedValueOnce(
        httpError(429, "Too many requests", { "retry-after": "60" }),
      )
      .mockRejectedValueOnce(httpError(400, "occurredAt is in the future."));
    const client = appClient();
    const view = renderPage(client);
    const f = await form();
    await userEvent.type(within(f).getByLabelText("Reference ID"), "ref-429");
    await userEvent.click(
      within(f).getByRole("button", { name: "Record redemption" }),
    );
    await waitFor(() => expect(api.record).toHaveBeenCalledTimes(1));
    view.unmount();
    renderPage(client);
    const again = await form();
    await within(again).findByText(/ref-429 was not recorded/);
    await userEvent.click(
      within(again).getByRole("button", { name: "Send it again" }),
    );
    expect(
      await within(again).findByText(/occurredAt is in the future\./),
    ).toBeTruthy();
    expect(api.record).toHaveBeenCalledTimes(2);
    // Any answer but a rate limit settles the turned-away redemption: the
    // refusal shows, and the form is open again.
    expect(within(again).queryByText(/was not recorded/)).toBeNull();
    const box = within(again).getByLabelText(
      "Reference ID",
    ) as HTMLInputElement;
    expect(box.disabled).toBe(false);
    expect(
      (
        within(again).getByRole("button", {
          name: "Record redemption",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });
});
