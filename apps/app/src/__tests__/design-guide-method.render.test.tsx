import { createElement } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * Add payout method, design B (owner picked 2026-10-09, canvas
 * "เพิ่มช่องทางการรับเงิน" B1–B2 + the bank list sheet): choose where the
 * money goes first (PromptPay recommended, bank, crypto), then fill only that
 * kind's boxes. The bank is picked from a list, never typed.
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

// #6058: the moment each pick plays (the picks below are pinned at the end of the file).
const playHaptic = vi.hoisted(() => vi.fn());
vi.mock("@mobile/lib/hapticMoment", () => ({ playHaptic }));

// The icon stub drops colour; these probes write each icon's colour onto the element.
vi.mock("@mobile/theme/icons", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/theme/icons")>();
  const { View } = await import("react-native");
  const probe = (icon: string) =>
    function IconProbe({ color }: { color?: string }) {
      return createElement(View as never, { dataSet: { color, icon } });
    };
  return { ...actual, DeviceMobile: probe("DeviceMobile"), Landmark: probe("Landmark"), Wallet: probe("Wallet") };
});

import {
  MethodGuide,
  type MethodGuideProps,
} from "@mobile/screens/guide/method/MethodGuide";

function props(overrides: Partial<MethodGuideProps> = {}): MethodGuideProps {
  return {
    kinds: ["bank", "promptpay", "crypto"],
    kind: "bank",
    editing: false,
    onChooseKind: vi.fn(),
    onLeave: vi.fn(),
    bank: {
      name: "",
      onPickBank: vi.fn(),
      accountNo: "",
      onAccountNo: vi.fn(),
      ownerTh: "",
      onOwnerTh: vi.fn(),
      ownerEn: "",
      onOwnerEn: vi.fn(),
    },
    promptpay: {
      idType: "phone",
      onIdType: vi.fn(),
      code: "",
      onCode: vi.fn(),
      ownerTh: "",
      onOwnerTh: vi.fn(),
      ownerEn: "",
      onOwnerEn: vi.fn(),
    },
    crypto: { address: "", onAddress: vi.fn() },
    isDefault: false,
    onToggleDefault: vi.fn(),
    canSave: false,
    onSave: vi.fn(),
    errors: [],
    successText: "",
    ...overrides,
  };
}

function renderGuide(overrides: Partial<MethodGuideProps> = {}) {
  const value = props(overrides);
  const view = render(createElement(MethodGuide, value));
  return { value, view };
}

function isDisabled(element: HTMLElement): boolean {
  return element.getAttribute("aria-disabled") === "true";
}

/** Hex → the channel list a computed colour reports (react-native-web writes rgb() or rgba(…, 1.00)). */
const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
};
const channels = (css: string) => (css.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => String(Math.round(Number(v)))).join(",");

describe("Add payout method · design B", () => {
  it("choose > given a new method > asks where to send the money: PromptPay (recommended), bank, crypto", () => {
    renderGuide();

    expect(
      screen.getByRole("heading", { name: "Where should we send your cashback?" }),
    ).toBeTruthy();
    const kinds = screen
      .getAllByTestId(/^method-kind-/)
      .map((card) => card.getAttribute("data-testid"));
    expect(kinds).toEqual([
      "method-kind-promptpay",
      "method-kind-bank",
      "method-kind-crypto",
    ]);
    expect(
      within(screen.getByTestId("method-kind-promptpay")).getByText(
        "Recommended",
      ),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Account Number")).toBeNull();
  });

  it("choose > given a market that offers only some kinds > shows only those", () => {
    renderGuide({ kinds: ["crypto", "bank"] });

    expect(screen.queryByTestId("method-kind-promptpay")).toBeNull();
    expect(screen.getByTestId("method-kind-bank")).toBeTruthy();
    expect(screen.getByTestId("method-kind-crypto")).toBeTruthy();
  });

  it("choose > given the three cards > each icon on its soft disc is the Home menu icon green #00AA80", () => {
    renderGuide();

    const colors = screen
      .getAllByTestId(/^method-kind-/)
      .map((card) => card.querySelector("[data-icon]")?.getAttribute("data-color"));
    expect(colors).toEqual(["#00AA80", "#00AA80", "#00AA80"]);
  });

  it("choose > given the Recommended tag on its mint fill > its words are the Home menu icon green #00AA80 (owner, 2026-10-15)", () => {
    renderGuide();

    const tag = within(screen.getByTestId("method-kind-promptpay")).getByText("Recommended");
    expect(channels(getComputedStyle(tag).color)).toBe(rgb("#00AA80"));
  });

  it("choose > given Bank > picks it and opens only the bank boxes", () => {
    const { value } = renderGuide();

    fireEvent.click(screen.getByTestId("method-kind-bank"));

    expect(value.onChooseKind).toHaveBeenCalledWith("bank");
    expect(screen.getByRole("heading", { name: "Bank account" })).toBeTruthy();
    expect(screen.getByLabelText("Account Number")).toBeTruthy();
    // Owner, 2026-10-14: "ชื่อบัญชี (ภาษาไทย)" and "ชื่อบัญชี (ภาษาอังกฤษ)".
    expect(screen.getByLabelText("Account name (Thai)")).toBeTruthy();
    expect(screen.getByLabelText("Account name (English)")).toBeTruthy();
    expect(screen.queryByLabelText("Account Owner Name")).toBeNull();
    expect(screen.queryByLabelText("PromptPay Code")).toBeNull();
  });

  it("form > given Back on a form reached from the choice > returns to the choice, not out", () => {
    const { value } = renderGuide();
    fireEvent.click(screen.getByTestId("method-kind-bank"));

    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(screen.getByTestId("method-kind-bank")).toBeTruthy();
    expect(value.onLeave).not.toHaveBeenCalled();
  });

  it("choose > given Back on the choice > leaves the page", () => {
    const { value } = renderGuide();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(value.onLeave).toHaveBeenCalledTimes(1);
  });

  it("form > given editing a saved method > opens straight on its form, and Back leaves", () => {
    const { value } = renderGuide({ editing: true, kind: "promptpay" });

    expect(screen.queryByTestId("method-kind-bank")).toBeNull();
    expect(screen.getByLabelText("PromptPay Code")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(value.onLeave).toHaveBeenCalledTimes(1);
  });

  it("form > given PromptPay > names its boxes as the bank's: account name in Thai and in English", () => {
    renderGuide({ editing: true, kind: "promptpay" });

    expect(screen.getByLabelText("Account name (Thai)")).toBeTruthy();
    expect(screen.getByLabelText("Account name (English)")).toBeTruthy();
    expect(screen.queryByLabelText("Owner Thai Name")).toBeNull();
  });

  // Owner, 2026-10-20 (canvas "ชื่อบัญชีรับเงิน + ชื่อจริง", B picked): a note
  // under each account-name box, so the name matches the bank account.
  const NAME_NOTE = "Please make sure the name matches the name on your bank account.";
  const follows = (first: Node, second: Node) =>
    Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

  for (const kind of ["bank", "promptpay"] as const) {
    it(`form > given ${kind} > shows the name note under each account name box`, () => {
      renderGuide({ editing: true, kind });

      const notes = screen.getAllByText(NAME_NOTE);
      expect(notes).toHaveLength(2);
      const thai = screen.getByLabelText("Account name (Thai)");
      const english = screen.getByLabelText("Account name (English)");
      expect(follows(thai, notes[0]) && follows(notes[0], english)).toBe(true);
      expect(follows(english, notes[1]) && follows(notes[1], screen.getByText("Set as Default Method"))).toBe(true);
    });
  }

  it("form > given crypto > shows no name note", () => {
    renderGuide({ editing: true, kind: "crypto" });

    expect(screen.queryByText(NAME_NOTE)).toBeNull();
  });

  it("form > given the name note > is the guide's quiet note: 12 px in Ink 2 #56605C", () => {
    renderGuide({ editing: true, kind: "bank" });

    for (const note of screen.getAllByText(NAME_NOTE)) {
      const style = getComputedStyle(note);
      expect(style.fontSize).toBe("12px");
      expect(channels(style.color)).toBe(rgb("#56605C"));
    }
  });

  it("form > given only one kind in the market > opens straight on its form", () => {
    renderGuide({ kinds: ["crypto"], kind: "crypto" });

    expect(screen.getByLabelText("Crypto Wallet Address")).toBeTruthy();
  });

  it("bank > given the bank box > opens the bank list; picking one saves its English name", () => {
    const { value } = renderGuide();
    fireEvent.click(screen.getByTestId("method-kind-bank"));

    fireEvent.click(screen.getByTestId("method-bank-picker"));
    const sheet = screen.getByTestId("method-bank-sheet");
    fireEvent.change(within(sheet).getByLabelText("Search banks"), {
      target: { value: "kasikorn" },
    });
    fireEvent.click(within(sheet).getByTestId("method-bank-kbank"));

    expect(value.bank.onPickBank).toHaveBeenCalledWith("Kasikorn Bank");
    expect(screen.queryByTestId("method-bank-sheet")).toBeNull();
  });

  it("bank > given a picked bank > the box shows its mark and name", () => {
    renderGuide({
      kind: "bank",
      editing: true,
      bank: { ...props().bank, name: "Kasikorn Bank" },
    });

    expect(screen.getByTestId("method-bank-picker").textContent).toContain(
      "Kasikorn Bank",
    );
    expect(screen.getByTestId("method-bank-mark-kbank")).toBeTruthy();
  });

  it("bank > given a name typed before the list existed > shows it as typed", () => {
    renderGuide({
      kind: "bank",
      editing: true,
      bank: { ...props().bank, name: "My old bank" },
    });

    expect(screen.getByTestId("method-bank-picker").textContent).toContain(
      "My old bank",
    );
  });

  it("promptpay > given the switch > phone or citizen ID goes to the page", () => {
    const { value } = renderGuide({ editing: true, kind: "promptpay" });

    fireEvent.click(screen.getByRole("tab", { name: "Citizen ID" }));

    expect(value.promptpay.onIdType).toHaveBeenCalledWith("citizen");
  });

  it("save > given nothing to save > Save stays off; given something > Save saves", () => {
    const { value, view } = renderGuide({ editing: true, kind: "crypto" });
    expect(isDisabled(screen.getByRole("button", { name: "Save" }))).toBe(true);
    view.unmount();

    const ready = props({ editing: true, kind: "crypto", canSave: true });
    render(createElement(MethodGuide, ready));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(ready.onSave).toHaveBeenCalledTimes(1);
    expect(value.onSave).not.toHaveBeenCalled();
  });

  it("save > given the default switch > hands the change to the page", () => {
    const { value } = renderGuide({ editing: true, kind: "crypto" });

    fireEvent.click(
      screen.getByRole("switch", { name: "Set as Default Method" }),
    );

    expect(value.onToggleDefault).toHaveBeenCalledTimes(1);
  });

  it("save > given errors or a saved line > shows them above Save", () => {
    renderGuide({
      editing: true,
      kind: "bank",
      errors: ["Account number is required."],
      successText: "Payout method saved successfully!",
    });

    expect(screen.getByRole("alert").textContent).toBe(
      "Account number is required.",
    );
    expect(screen.getByText("Payout method saved successfully!")).toBeTruthy();
  });
});

/*
 * #6058 task 4: the kind cards show no selected state, so each tap is a fresh
 * choice and ticks `segmentChange`; the bank list ticks only when the bank
 * really changes. Opening the bank sheet is silent.
 */
describe("Add payout method · pickers tick segmentChange", () => {
  it("kind > given a kind card > one tick, then the form opens", () => {
    playHaptic.mockClear();
    const { value } = renderGuide();

    fireEvent.click(screen.getByTestId("method-kind-bank"));

    expect(playHaptic.mock.calls).toEqual([["segmentChange"]]);
    expect(value.onChooseKind).toHaveBeenCalledWith("bank");
  });

  it("bank > given the bank already on then another > only the other ticks", () => {
    const { value } = renderGuide({ bank: { ...props().bank, name: "Kasikorn Bank" } });
    fireEvent.click(screen.getByTestId("method-kind-bank"));
    playHaptic.mockClear();

    fireEvent.click(screen.getByTestId("method-bank-picker"));
    expect(playHaptic).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByTestId("method-bank-sheet")).getByTestId("method-bank-kbank"));
    expect(playHaptic).not.toHaveBeenCalled();
    expect(value.bank.onPickBank).toHaveBeenLastCalledWith("Kasikorn Bank");

    fireEvent.click(screen.getByTestId("method-bank-picker"));
    fireEvent.click(within(screen.getByTestId("method-bank-sheet")).getByTestId("method-bank-scb"));
    expect(playHaptic.mock.calls).toEqual([["segmentChange"]]);
    expect(value.bank.onPickBank).toHaveBeenLastCalledWith("Siam Commercial Bank");
  });
});
