// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #5185 (founder decision, 7 Nov 2026): the Conversions page's reviewed
 * Release waits until the click proof can be read. When the server answers
 * `click_proof_unread`, the row says "Click proof could not be read. Try
 * again before releasing." and its Release becomes Try again, which sends
 * the same release again: the server reads the proof first and releases
 * only when it can. Nothing moved, so the list is not read again, and focus
 * lands on Try again. Every other refusal keeps its toast.
 */

const mocks = vi.hoisted(() => ({
  clearError: vi.fn(),
  getConversion: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
  patch: vi.fn(),
  post: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  searchParams: new URLSearchParams(),
}));

vi.mock("@/hooks/useApi", () => ({
  useApi: () => ({
    loading: false,
    error: null,
    getConversion: mocks.getConversion,
    clearError: mocks.clearError,
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
  useSearchParams: () => mocks.searchParams,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => true,
    countrySet: "all",
    canMutateGlobal: true,
    isHq: true,
  }),
}));

vi.mock("@/lib/axios/client", () => ({
  default: { patch: mocks.patch, post: mocks.post },
}));

vi.mock("react-hot-toast", () => ({
  default: { error: mocks.toastError, success: mocks.toastSuccess },
}));

import ConversionTable from "./ConversionTable";

const UNREAD = "Click proof could not be read. Try again before releasing.";

const HELD_ROW = {
  conversion_id: 670041412,
  offer_id: 42,
  aff_sub1: "user_id:65f1a2b3c4d5e6f708192a3b",
  adv_sub1: "order-1",
  adv_sub2: "",
  adv_sub3: "",
  adv_sub4: "",
  adv_sub5: "",
  datetime_conversion: "2026-11-05T03:00:00.000Z",
  conversion_status: "quarantined",
  flag_reason: "unmatched_attribution",
  original_conversion_status: "approved",
  currency: "THB",
  sale_amount: "1200",
  payout: "24",
  offer_name: "Shopee",
  createdAt: "2026-11-05T03:00:00.000Z",
  updatedAt: "2026-11-05T03:00:00.000Z",
  market: "TH",
};

const OTHER_HELD_ROW = {
  ...HELD_ROW,
  conversion_id: 670041413,
  offer_name: "Lazada",
};

const page = (data: unknown[]) => ({
  data,
  pagination: { page: 1, limit: 10, total: data.length, totalPages: 1 },
});

const RELEASE_BODY = {
  conversion_id: String(HELD_ROW.conversion_id),
};

async function renderHeld(rows: unknown[] = [HELD_ROW]) {
  mocks.getConversion.mockResolvedValue(page(rows));
  const user = userEvent.setup();
  render(<ConversionTable />);
  const releases = await screen.findAllByRole("button", {
    name: /^Release → /,
  });
  return { user, releases };
}

describe("ConversionTable > Release waits for a readable click proof (#5185)", () => {
  beforeEach(() => {
    mocks.clearError.mockReset();
    mocks.replace.mockReset();
    mocks.push.mockReset();
    mocks.patch.mockReset();
    mocks.post.mockReset();
    mocks.toastError.mockReset();
    mocks.toastSuccess.mockReset();
    mocks.getConversion.mockReset();
    mocks.searchParams = new URLSearchParams();
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: 1280,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("given the server could not read the click proof > then the row says so, its Release becomes Try again with focus, and the list is not read again", async () => {
    const { user, releases } = await renderHeld();
    mocks.post.mockResolvedValueOnce({
      data: { released: false, reason: "click_proof_unread" },
    });

    await user.click(releases[0]);

    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      UNREAD,
    );
    const tryAgain = screen.getByRole("button", { name: "Try again" });
    await waitFor(() => expect(document.activeElement).toBe(tryAgain));
    expect(screen.queryByRole("button", { name: /^Release → / })).toBeNull();
    expect(mocks.post.mock.calls).toEqual([
      ["/admin/release-quarantined-conversion", RELEASE_BODY],
    ]);
    expect(mocks.getConversion).toHaveBeenCalledTimes(1);
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });

  it("given the browser dropped focus while the button was disabled > then focus is put back on Try again", async () => {
    // A browser blurs a focused button when it becomes disabled; happy-dom
    // does not (nor does its blur() on a disabled button), so the test moves
    // focus off it while the release is out.
    const { user, releases } = await renderHeld();
    let answer: (value: unknown) => void = () => undefined;
    mocks.post.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );

    await user.click(releases[0]);
    await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(1));
    const elsewhere = screen.getByRole("textbox", {
      name: "Conversion id or ids",
    });
    elsewhere.focus();
    expect(document.activeElement).toBe(elsewhere);
    answer({ data: { released: false, reason: "click_proof_unread" } });

    const tryAgain = await screen.findByRole("button", { name: "Try again" });
    await waitFor(() => expect(document.activeElement).toBe(tryAgain));
  });

  it("given Try again and the proof is read this time > then the same release is sent, it releases, the note goes and the list is read again", async () => {
    const { user, releases } = await renderHeld();
    mocks.post
      .mockResolvedValueOnce({
        data: { released: false, reason: "click_proof_unread" },
      })
      .mockResolvedValueOnce({
        data: {
          released: true,
          conversion_id: String(HELD_ROW.conversion_id),
          restored_status: "approved",
        },
      });

    await user.click(releases[0]);
    await user.click(await screen.findByRole("button", { name: "Try again" }));

    await waitFor(() =>
      expect(mocks.toastSuccess).toHaveBeenCalledWith(
        "Released — status restored to Approved.",
      ),
    );
    expect(mocks.post.mock.calls).toEqual([
      ["/admin/release-quarantined-conversion", RELEASE_BODY],
      ["/admin/release-quarantined-conversion", RELEASE_BODY],
    ]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(mocks.getConversion).toHaveBeenCalledTimes(2);
  });

  it("given Try again and the proof still cannot be read > then the note stays and focus is back on Try again", async () => {
    const { user, releases } = await renderHeld();
    mocks.post.mockResolvedValue({
      data: { released: false, reason: "click_proof_unread" },
    });

    await user.click(releases[0]);
    await user.click(await screen.findByRole("button", { name: "Try again" }));

    await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(2));
    const tryAgain = await screen.findByRole("button", { name: "Try again" });
    await waitFor(() => expect(document.activeElement).toBe(tryAgain));
    expect(screen.getByRole("alert").textContent).toBe(UNREAD);
    expect(mocks.getConversion).toHaveBeenCalledTimes(1);
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("given two held rows > then only the refused row says the proof could not be read", async () => {
    const { user, releases } = await renderHeld([HELD_ROW, OTHER_HELD_ROW]);
    mocks.post.mockResolvedValueOnce({
      data: { released: false, reason: "click_proof_unread" },
    });

    await user.click(releases[1]);

    await screen.findByRole("alert");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /^Release → / })).toHaveLength(
      1,
    );
    expect(mocks.post.mock.calls).toEqual([
      [
        "/admin/release-quarantined-conversion",
        { conversion_id: String(OTHER_HELD_ROW.conversion_id) },
      ],
    ]);
  });

  it("given a row that moved on since the refusal > then the next list read drops its note with its Release", async () => {
    const { user, releases } = await renderHeld();
    mocks.post.mockResolvedValueOnce({
      data: { released: false, reason: "click_proof_unread" },
    });
    await user.click(releases[0]);
    await screen.findByRole("alert");

    // Released elsewhere meanwhile; the admin re-syncs the row.
    mocks.patch.mockResolvedValueOnce({ data: {} });
    mocks.getConversion.mockResolvedValue(
      page([{ ...HELD_ROW, conversion_status: "approved" }]),
    );
    await user.click(screen.getByRole("button", { name: "Re-sync" }));

    await waitFor(() => expect(mocks.getConversion).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("given another refusal > then it keeps its toast, with no note and no Try again", async () => {
    const { user, releases } = await renderHeld();
    mocks.post.mockResolvedValueOnce({
      data: { released: false, reason: "lifecycle_rejected" },
    });

    await user.click(releases[0]);

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "Not released: lifecycle_rejected",
      ),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(mocks.getConversion).toHaveBeenCalledTimes(2);
  });

  it("given a failed send after an unread proof > then the note goes and the server's words are shown", async () => {
    const { user, releases } = await renderHeld();
    mocks.post
      .mockResolvedValueOnce({
        data: { released: false, reason: "click_proof_unread" },
      })
      .mockRejectedValueOnce({
        status: 403,
        data: { statusCode: 403, message: "Forbidden resource" },
      });

    await user.click(releases[0]);
    await user.click(await screen.findByRole("button", { name: "Try again" }));

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith("Forbidden resource"),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
