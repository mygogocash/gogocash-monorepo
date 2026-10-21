import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  mapBrandCatalogToMissingOrderShops,
  resolveMissingOrderHistoryQueryKey,
  submitMissingOrder,
} from "../account/missingOrderResource";
import * as missingOrderResource from "../account/missingOrderResource";
import { ApiError, createMobileApiClient } from "../api/client";
import { translateCopy } from "../i18n/messages";

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: vi.fn(),
}));

const { getSharedMobileApiClient } = await import("@mobile/api/sharedClient");

const requestIdentity = {
  accessToken: "backend-user-a",
  accountId: "user-a",
};

describe("mapBrandCatalogToMissingOrderShops", () => {
  it("given live brands > then maps offer ids and appends Other option", () => {
    expect(
      mapBrandCatalogToMissingOrderShops([
        { id: "offer-1", name: "Shopee" },
        { id: "offer-2", name: "Lazada" },
      ]),
    ).toEqual([
      { id: "offer-1", label: "Shopee" },
      { id: "offer-2", label: "Lazada" },
      { id: "other", label: "Other (enter brand name)" },
    ]);
  });
});

describe("missing-order history account cache", () => {
  it("uses different keys for A and B so cached claim details cannot cross accounts", () => {
    const keyA = resolveMissingOrderHistoryQueryKey(
      "https://api.example.com",
      requestIdentity,
    );
    const keyB = resolveMissingOrderHistoryQueryKey(
      "https://api.example.com",
      { accessToken: "backend-user-b", accountId: "user-b" },
    );

    expect(keyA).not.toEqual(keyB);
  });
});

describe("submitMissingOrder", () => {
  beforeEach(() => {
    vi.mocked(getSharedMobileApiClient).mockReset();
  });

  it("given metadata only > then posts multipart via shared client (401 teardown path)", async () => {
    const postFormData = vi.fn().mockResolvedValue({ ok: true });
    vi.mocked(getSharedMobileApiClient).mockResolvedValue({
      postFormData,
    } as never);

    await submitMissingOrder({
      amount: "100",
      apiUrl: "https://api.example.com",
      files: [],
      note: "missing cashback",
      offerId: "offer-1",
      orderId: "ORD-9",
      purchaseDate: "2026-01-15",
      requestIdentity,
    });

    expect(getSharedMobileApiClient).toHaveBeenCalledWith(
      "https://api.example.com",
    );
    expect(postFormData).toHaveBeenCalledWith(
      "/offer/saveMissingOrder",
      expect.any(FormData),
      { expectedSessionIdentity: requestIdentity },
    );
  });

  it("given A starts a claim after B owns the store > then sends no multipart request", async () => {
    const fetchImpl = vi.fn();
    const client = createMobileApiClient({
      baseUrl: "https://api.example.com",
      fetchImpl: fetchImpl as typeof fetch,
      sessionStore: {
        clearSession: vi.fn(),
        getSession: vi.fn(async () => ({
          _id: "user-b",
          access_token: "backend-user-b",
        })),
        setSession: vi.fn(),
      },
    });
    vi.mocked(getSharedMobileApiClient).mockResolvedValue(client);

    await expect(
      submitMissingOrder({
        amount: "100",
        apiUrl: "https://api.example.com",
        files: [],
        note: "A's order",
        offerId: "offer-1",
        orderId: "ORDER-A",
        purchaseDate: "2026-01-15",
        requestIdentity,
      }),
    ).rejects.toMatchObject({ code: "SESSION_CHANGED" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("given evidence > then fails closed before session or file network I/O with exact API-compatible copy", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const caught = await submitMissingOrder({
      amount: "100",
      apiUrl: "https://api.example.com",
      files: [{ name: "receipt.jpg", uri: "blob:receipt" }],
      note: "missing cashback",
      offerId: "offer-1",
      orderId: "ORD-9",
      purchaseDate: "2026-01-15",
      requestIdentity,
    }).catch((error) => error);

    expect(caught).toBeInstanceOf(ApiError);
    expect(caught).toMatchObject({
      status: 503,
      message:
        "Secure evidence uploads are temporarily unavailable. Submit this claim without attachments.",
    });
    expect(missingOrderResource.formatMissingOrderApiError(caught)).toBe(
      "HTTP 503: Secure evidence uploads are temporarily unavailable. Submit this claim without attachments.",
    );
    expect(getSharedMobileApiClient).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("given no session store > then throws before fetch", async () => {
    vi.mocked(getSharedMobileApiClient).mockResolvedValue(null);

    await expect(
      submitMissingOrder({
        amount: "100",
        apiUrl: "https://api.example.com",
        files: [],
        note: "",
        offerId: "offer-1",
        orderId: "ORD-9",
        purchaseDate: "2026-01-15",
        requestIdentity,
      }),
    ).rejects.toThrow("No mobile session store is available.");
  });
});

describe("canonical missing-order resource contract", () => {
  beforeEach(() => {
    vi.mocked(getSharedMobileApiClient).mockReset();
  });

  it("exports customer list and exact API error helpers", () => {
    expect(typeof missingOrderResource.listMissingOrders).toBe("function");
    expect(typeof missingOrderResource.formatMissingOrderApiError).toBe(
      "function",
    );
  });

  it.each([
    // #3115 (owner decision 2 Oct 2026): Submitted (filed) → Reviewing (the
    // team sent it to the partner) → Confirmed / Rejected (the partner's record).
    ["pending", "Submitted"],
    ["under_review", "Reviewing"],
    ["approved", "Confirmed"],
    ["rejected", "Rejected"],
  ] as const)(
    "formats %s as the customer-visible workflow status",
    (status, label) => {
      expect(typeof missingOrderResource.formatMissingOrderStatus).toBe(
        "function",
      );
      expect(missingOrderResource.formatMissingOrderStatus(status)).toBe(label);
    },
  );

  it("lists canonical claims without injecting fallback rows into an empty response", async () => {
    const post = vi.fn().mockResolvedValue({
      data: [],
      page: 1,
      limit: 10,
      total: 0,
      totalPages: 0,
    });
    vi.mocked(getSharedMobileApiClient).mockResolvedValue({ post } as never);

    await expect(
      missingOrderResource.listMissingOrders({
        apiUrl: "https://api.example.com",
        page: 1,
        limit: 10,
        search: "ORDER-9",
        requestIdentity,
      }),
    ).resolves.toEqual({
      data: [],
      page: 1,
      limit: 10,
      total: 0,
      totalPages: 0,
    });
    expect(post).toHaveBeenCalledWith(
      "/offer/missing-order",
      {
        page: 1,
        limit: 10,
        search: "ORDER-9",
      },
      undefined,
      { expectedSessionIdentity: requestIdentity },
    );
  });

  it("preserves a specific API failure and formats its exact status and detail", async () => {
    const failure = new ApiError("Evidence reference is required", 422);
    const post = vi.fn().mockRejectedValue(failure);
    vi.mocked(getSharedMobileApiClient).mockResolvedValue({ post } as never);

    const caught = await missingOrderResource
      .listMissingOrders({
        apiUrl: "https://api.example.com",
        page: 1,
        limit: 10,
        requestIdentity,
      })
      .catch((error) => error);

    expect(caught).toBe(failure);
    expect(missingOrderResource.formatMissingOrderApiError(caught)).toBe(
      "HTTP 422: Evidence reference is required",
    );
  });
});

/**
 * #3094 — repeat claims. The API answers 409 MISSING_ORDER_ALREADY_TRACKED
 * (with a closed-set tracked_status) or MISSING_ORDER_ALREADY_CLAIMED instead
 * of filing a claim the partner rejects as a duplicate. The member sees the
 * tracked status in plain words, in their language, and no retry: filing the
 * same order again cannot succeed.
 */
describe("repeat missing-order claims (#3094)", () => {
  function tracked(trackedStatus?: "approved" | "pending" | "rejected") {
    return new ApiError(
      "We already tracked this order.",
      409,
      "MISSING_ORDER_ALREADY_TRACKED",
      undefined,
      undefined,
      trackedStatus === undefined ? undefined : { trackedStatus },
    );
  }

  it.each([
    [
      "approved",
      "We already tracked this order. Its cashback is in your Wallet.",
    ],
    [
      "pending",
      "We already tracked this order. It is waiting for the shop's confirmation.",
    ],
    [
      "rejected",
      "We already tracked this order, but the shop did not approve it, so a claim cannot change it.",
    ],
  ] as const)(
    "ALREADY_TRACKED %s > status-specific copy, no HTTP prefix",
    (status, copy) => {
      expect(
        missingOrderResource.formatMissingOrderApiError(tracked(status)),
      ).toBe(copy);
    },
  );

  it("ALREADY_TRACKED without a readable status > a status-free line", () => {
    expect(missingOrderResource.formatMissingOrderApiError(tracked())).toBe(
      "We already tracked this order. You can follow it in your Wallet.",
    );
  });

  it("ALREADY_CLAIMED > tells the member they already filed it", () => {
    expect(
      missingOrderResource.formatMissingOrderApiError(
        new ApiError("dup", 409, "MISSING_ORDER_ALREADY_CLAIMED"),
      ),
    ).toBe("You already filed a claim for this order.");
  });

  it("other 409s keep today's wording", () => {
    expect(
      missingOrderResource.formatMissingOrderApiError(
        new ApiError("Session changed", 409, "SESSION_CHANGED"),
      ),
    ).toBe("HTTP 409: Session changed");
  });

  it("only the two repeat codes count as a repeat claim (no retry offered)", () => {
    expect(
      missingOrderResource.isMissingOrderRepeatClaimError(tracked("approved")),
    ).toBe(true);
    expect(
      missingOrderResource.isMissingOrderRepeatClaimError(
        new ApiError("dup", 409, "MISSING_ORDER_ALREADY_CLAIMED"),
      ),
    ).toBe(true);
    expect(
      missingOrderResource.isMissingOrderRepeatClaimError(
        new ApiError("Session changed", 409, "SESSION_CHANGED"),
      ),
    ).toBe(false);
    expect(
      missingOrderResource.isMissingOrderRepeatClaimError(new Error("boom")),
    ).toBe(false);
  });

  it.each([
    [
      "We already tracked this order. Its cashback is in your Wallet.",
      "เราบันทึกคำสั่งซื้อนี้ไว้แล้ว เงินคืนของคำสั่งซื้อนี้อยู่ในกระเป๋าเงินของคุณ",
      "Chúng tôi đã ghi nhận đơn hàng này. Khoản hoàn tiền của đơn đã có trong Ví của bạn.",
    ],
    [
      "We already tracked this order. It is waiting for the shop's confirmation.",
      "เราบันทึกคำสั่งซื้อนี้ไว้แล้ว และกำลังรอการยืนยันจากร้านค้า",
      "Chúng tôi đã ghi nhận đơn hàng này. Đơn đang chờ cửa hàng xác nhận.",
    ],
    [
      "We already tracked this order, but the shop did not approve it, so a claim cannot change it.",
      "เราบันทึกคำสั่งซื้อนี้ไว้แล้ว แต่ร้านค้าไม่อนุมัติ การส่งคำร้องจึงเปลี่ยนผลนี้ไม่ได้",
      "Chúng tôi đã ghi nhận đơn hàng này, nhưng cửa hàng không duyệt, nên gửi yêu cầu cũng không thay đổi được kết quả.",
    ],
    [
      "We already tracked this order. You can follow it in your Wallet.",
      "เราบันทึกคำสั่งซื้อนี้ไว้แล้ว คุณติดตามสถานะได้ในกระเป๋าเงินของคุณ",
      "Chúng tôi đã ghi nhận đơn hàng này. Bạn có thể theo dõi đơn trong Ví của bạn.",
    ],
    [
      "You already filed a claim for this order.",
      "คุณส่งคำร้องสำหรับคำสั่งซื้อนี้ไปแล้ว",
      "Bạn đã gửi yêu cầu cho đơn hàng này rồi.",
    ],
  ])("ships Thai and Vietnamese for %p", (english, th, vi) => {
    expect(translateCopy(english, "th")).toBe(th);
    expect(translateCopy(english, "vi")).toBe(vi);
  });
});
