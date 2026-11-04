// @vitest-environment happy-dom
/**
 * Withdrawal processing time (redesign Fee page): the section on its own, with
 * the API layer mocked. Whether the section shows at all, and who may edit it,
 * is tested on the page in FeeStructurePage.test.tsx.
 */
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { feeSaveBody } from "@/components/fee/withdrawProcessingDays";
import type { ResponseFee } from "@/types/api";

import ProcessingTimeSection from "./ProcessingTimeSection";
import { toFeeStructure } from "./feeModel";

const api = vi.hoisted(() => ({ patchFee: vi.fn() }));

vi.mock("@/lib/api", () => ({ default: api, apiClient: api }));

const liveFee: ResponseFee = {
  _id: "fee-1",
  system: 30,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-10-02T09:42:00.000Z"),
  __v: 0,
  minimum_withdraw_thb: 50,
  minimum_withdraw_usd: 5,
  fee_withdraw_thb: 20,
  fee_withdraw_usd: 1,
  global_withdraw_fee: 20,
  global_minimum_withdraw: 50,
  global_withdraw_currency: "THB",
  global_max_cap_mode: "percent",
  global_max_cap_percent: 30,
  referral_bonus_percent: 10,
  withdraw_regions: [],
};

type Options = {
  canEdit?: boolean;
  editing?: boolean;
  from?: number;
  to?: number;
};

function renderSection({
  canEdit = true,
  editing = false,
  from = 3,
  to = 5,
}: Options = {}) {
  const callbacks = {
    onEdit: vi.fn(),
    onCancel: vi.fn(),
    onSaved: vi.fn(),
  };
  render(
    <ProcessingTimeSection
      fee={toFeeStructure(liveFee)}
      processingDays={{ from, to }}
      canEdit={canEdit}
      editing={editing}
      onEdit={callbacks.onEdit}
      onCancel={callbacks.onCancel}
      onSaved={callbacks.onSaved}
    />,
  );
  return callbacks;
}

function region() {
  return screen.getByRole("region", { name: "Withdrawal processing time" });
}

async function settle() {
  await act(async () => {});
}

/** Types the new From and To, then ticks the box, the way an admin does. */
async function typeDays(from: string, to: string) {
  const fromInput = screen.getByRole("spinbutton", { name: "From" });
  await userEvent.clear(fromInput);
  await userEvent.type(fromInput, from);
  const toInput = screen.getByRole("spinbutton", { name: "To" });
  await userEvent.clear(toInput);
  await userEvent.type(toInput, to);
}

beforeEach(() => {
  api.patchFee.mockImplementation(async (_id: string, body: object) => ({
    ...liveFee,
    ...body,
  }));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ProcessingTimeSection: read", () => {
  it("shows the stored range in business days, with an Edit button for an admin who may edit", () => {
    renderSection({ from: 3, to: 5 });
    expect(within(region()).getByText("3 to 5 business days")).toBeTruthy();
    expect(
      within(region()).getByRole("button", {
        name: "Edit withdrawal processing time",
      }),
    ).toBeTruthy();
  });
});

describe("ProcessingTimeSection: edit", () => {
  it("shows the two inputs, the API's rule text and the save box in edit mode", () => {
    renderSection({ editing: true });
    expect(screen.getByRole("spinbutton", { name: "From" })).toBeTruthy();
    expect(screen.getByRole("spinbutton", { name: "To" })).toBeTruthy();
    expect(
      screen.getByText(
        "From 1 to 30 days, To 2 to 30 days, From no more than To",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("saves 4 and 7 with a PATCH body of exactly the two keys", async () => {
    const { onSaved } = renderSection({ editing: true });

    await typeDays("4", "7");
    await userEvent.click(screen.getByRole("checkbox"));
    await settle();
    await userEvent.click(
      screen.getByRole("button", { name: "Save processing time" }),
    );

    expect(api.patchFee).toHaveBeenCalledTimes(1);
    const [id, body] = api.patchFee.mock.calls[0];
    expect(id).toBe("fee-1");
    expect(body).toEqual({
      withdraw_processing_days_min: 4,
      withdraw_processing_days_max: 7,
    });
    expect(onSaved).toHaveBeenCalledWith(
      "You changed the withdrawal processing time to 4 to 7 business days.",
      expect.objectContaining({ _id: "fee-1" }),
    );
  });
});

/** An invalid value never unlocks the tick or Save, as in the sibling sections. */
function expectSaveLocked() {
  expect((screen.getByRole("checkbox") as HTMLInputElement).disabled).toBe(
    true,
  );
  expect(
    (
      screen.getByRole("button", {
        name: "Save processing time",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
}

describe("ProcessingTimeSection: invalid", () => {
  it("refuses a decimal with the API's words, and does not send", async () => {
    renderSection({ editing: true });

    await typeDays("4.5", "7");

    expect(
      screen.getByText("withdrawal processing days must be whole numbers"),
    ).toBeTruthy();
    expectSaveLocked();
    expect(api.patchFee).not.toHaveBeenCalled();
  });

  it("says both values are needed when both fields are empty", async () => {
    renderSection({ editing: true });

    await userEvent.clear(screen.getByRole("spinbutton", { name: "From" }));
    await userEvent.clear(screen.getByRole("spinbutton", { name: "To" }));

    expect(
      screen.getByText("withdrawal processing days need both from and to"),
    ).toBeTruthy();
    expectSaveLocked();
    expect(api.patchFee).not.toHaveBeenCalled();
  });

  it("shows the API's words for From above To, and does not send", async () => {
    renderSection({ editing: true });

    await typeDays("6", "5");

    expect(
      screen.getByText(
        "withdrawal processing days from cannot be more than to",
      ),
    ).toBeTruthy();
    expectSaveLocked();
    expect(api.patchFee).not.toHaveBeenCalled();
  });

  it("shows the API's words for From below 1, and does not send", async () => {
    renderSection({ editing: true });

    await typeDays("0", "5");

    expect(
      screen.getByText(
        "withdrawal processing days from must be between 1 and 30",
      ),
    ).toBeTruthy();
    expectSaveLocked();
    expect(api.patchFee).not.toHaveBeenCalled();
  });
});

describe("ProcessingTimeSection: refused", () => {
  it("shows the API's message, keeps the edit open and unticks for a retry", async () => {
    api.patchFee.mockRejectedValueOnce(
      new Error("withdrawal processing days to must be between 2 and 30"),
    );
    const { onSaved } = renderSection({ editing: true });

    await typeDays("4", "7");
    await userEvent.click(screen.getByRole("checkbox"));
    await settle();
    await userEvent.click(
      screen.getByRole("button", { name: "Save processing time" }),
    );

    expect(
      await screen.findByText(
        "The withdrawal processing time was not saved: withdrawal processing days to must be between 2 and 30",
      ),
    ).toBeTruthy();
    expect(onSaved).not.toHaveBeenCalled();
    expect(
      (screen.getByRole("spinbutton", { name: "From" }) as HTMLInputElement)
        .value,
    ).toBe("4");
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(
      false,
    );
  });
});

describe("ProcessingTimeSection: view only", () => {
  it("shows the value and no Edit button when the admin cannot edit", () => {
    renderSection({ canEdit: false, from: 3, to: 5 });
    expect(within(region()).getByText("3 to 5 business days")).toBeTruthy();
    expect(
      within(region()).queryByRole("button", { name: /^Edit/ }),
    ).toBeNull();
  });
});

describe("ProcessingTimeSection: parity with the classic form", () => {
  it("sends the same two keys and values the classic form sends for the same input", async () => {
    renderSection({ editing: true });

    const classicPayload = {
      system: 30,
      referral_bonus_percent: 10,
      global_withdraw_fee: 20,
      global_minimum_withdraw: 50,
      global_withdraw_currency: "THB",
      withdraw_processing_days_min: 3,
      withdraw_processing_days_max: 5,
    };
    const classic = feeSaveBody(
      {
        ...classicPayload,
        withdraw_processing_days_min: 4,
        withdraw_processing_days_max: 7,
      },
      true,
    );
    const expected = {
      withdraw_processing_days_min: classic.withdraw_processing_days_min,
      withdraw_processing_days_max: classic.withdraw_processing_days_max,
    };

    await typeDays("4", "7");
    await userEvent.click(screen.getByRole("checkbox"));
    await settle();
    await userEvent.click(
      screen.getByRole("button", { name: "Save processing time" }),
    );

    expect(api.patchFee.mock.calls[0][1]).toEqual(expected);
  });
});
