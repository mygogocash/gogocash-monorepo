// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  AdminV2BrandSwitchedOff,
  AdminV2BrandSwitchResponse,
} from "@gogocash/contracts";

import SwitchOffSection from "./SwitchOffSection";

/**
 * #3981: "Switch off brand" asks why (required, saved to Platform activity
 * under the admin's name), keeps the programs, and a switched-off brand is
 * switched on again from the same frame. A refusal shows the API's words.
 */

const REASON = "Partner contract paused until 01/11/2026";

const OFF: AdminV2BrandSwitchedOff = {
  reason: REASON,
  by: "nok.s",
  at: "2026-10-30T09:15:00.000Z",
  program_count: 6,
};

function renderSection(
  over: Partial<Parameters<typeof SwitchOffSection>[0]> = {},
) {
  const onSwitch =
    vi.fn<
      (input: {
        on: boolean;
        reason?: string;
      }) => Promise<AdminV2BrandSwitchResponse>
    >();
  const onDone = vi.fn();
  render(
    <SwitchOffSection
      brandName="Shopee TH"
      programCount={7}
      switchedOff={null}
      onSwitch={onSwitch}
      onDone={onDone}
      {...over}
    />,
  );
  return { onSwitch, onDone };
}

afterEach(() => {
  cleanup();
});

describe("SwitchOffSection, while the brand is on", () => {
  it("says what switching off keeps", () => {
    renderSection();
    expect(
      screen.getByRole("heading", { name: "Switch off Shopee TH" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Members stop seeing Shopee TH and its 7 programs. Its programs, conversions and missing-conversion claims stay as they are, and you can switch it on again here.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Switch on again" }),
    ).not.toBeInTheDocument();
  });

  it("needs a reason before it switches off", async () => {
    const { onSwitch } = renderSection();
    fireEvent.click(screen.getByRole("button", { name: "Switch off brand" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Switch off Shopee TH?",
    });
    const confirm = within(dialog).getByRole("button", {
      name: "Switch off Shopee TH",
    });
    const reason = within(dialog).getByRole("textbox", { name: /Reason/ });

    expect(reason).not.toHaveAccessibleName(/optional/);
    expect(confirm).toBeDisabled();
    fireEvent.change(reason, { target: { value: "   " } });
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(onSwitch).not.toHaveBeenCalled();

    fireEvent.change(reason, { target: { value: REASON } });
    expect(confirm).toBeEnabled();
  });

  it("sends the trimmed reason, then hands the answer to the page", async () => {
    const answer: AdminV2BrandSwitchResponse = {
      id: "brand-1",
      on: false,
      programs: 6,
      switched_off: OFF,
    };
    const { onSwitch, onDone } = renderSection();
    onSwitch.mockResolvedValue(answer);
    fireEvent.click(screen.getByRole("button", { name: "Switch off brand" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Reason/ }), {
      target: { value: `  ${REASON}  ` },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Switch off Shopee TH" }),
    );

    await waitFor(() => expect(onDone).toHaveBeenCalledWith(answer));
    expect(onSwitch).toHaveBeenCalledWith({ on: false, reason: REASON });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("shows the API's words when it refuses, and stays open", async () => {
    const { onSwitch, onDone } = renderSection();
    onSwitch.mockRejectedValue(
      Object.assign(new Error("Shopee TH is already switched off."), {
        status: 409,
        code: "BRAND_ALREADY_OFF",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Switch off brand" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Reason/ }), {
      target: { value: REASON },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Switch off Shopee TH" }),
    );

    expect(
      await within(dialog).findByText("Shopee TH is already switched off."),
    ).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("waits for the brand's state before it offers the switch", () => {
    renderSection({ switchedOff: undefined });
    expect(
      screen.getByRole("button", { name: "Switch off brand" }),
    ).toBeDisabled();
  });

  it("says when the brand's state could not be read", () => {
    renderSection({
      switchedOff: undefined,
      stateError: "Could not check whether Shopee TH is switched off.",
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not check whether Shopee TH is switched off.",
    );
  });
});

describe("SwitchOffSection, while the brand is switched off", () => {
  it("says who switched it off, when and why, and offers Switch on again", () => {
    renderSection({ switchedOff: OFF });
    expect(
      screen.getByRole("heading", { name: "Shopee TH is switched off" }),
    ).toBeInTheDocument();
    expect(screen.getByText(`Reason: ${REASON}`)).toBeInTheDocument();
    expect(screen.getByText(/^Switched off by nok\.s · /)).toBeInTheDocument();
    expect(
      screen.getByText(
        "Members don't see Shopee TH or the 6 programs it hid. Its programs, conversions and missing-conversion claims are kept.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Switch on again" }),
    ).toBeEnabled();
    expect(
      screen.queryByRole("button", { name: "Switch off brand" }),
    ).not.toBeInTheDocument();
  });

  it("switches it on again, with no reason needed", async () => {
    const answer: AdminV2BrandSwitchResponse = {
      id: "brand-1",
      on: true,
      programs: 6,
      switched_off: null,
    };
    const { onSwitch, onDone } = renderSection({ switchedOff: OFF });
    onSwitch.mockResolvedValue(answer);
    fireEvent.click(screen.getByRole("button", { name: "Switch on again" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Switch Shopee TH on again?",
    });
    expect(
      within(dialog).getByText(
        "Members see Shopee TH again, with the 6 programs the switch-off hid. Programs that were off before it stay off.",
      ),
    ).toBeInTheDocument();
    const confirm = within(dialog).getByRole("button", {
      name: "Switch Shopee TH on again",
    });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);

    await waitFor(() => expect(onDone).toHaveBeenCalledWith(answer));
    expect(onSwitch).toHaveBeenCalledWith({ on: true });
  });

  it("sends a reason for switching on when one is given", async () => {
    const { onSwitch } = renderSection({ switchedOff: OFF });
    onSwitch.mockResolvedValue({
      id: "brand-1",
      on: true,
      programs: 6,
      switched_off: null,
    });
    fireEvent.click(screen.getByRole("button", { name: "Switch on again" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(
      within(dialog).getByRole("textbox", { name: /Reason \(optional\)/ }),
      { target: { value: " Contract renewed " } },
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Switch Shopee TH on again" }),
    );

    await waitFor(() =>
      expect(onSwitch).toHaveBeenCalledWith({
        on: true,
        reason: "Contract renewed",
      }),
    );
  });

  it("shows the API's words when switching on is refused", async () => {
    const { onSwitch, onDone } = renderSection({ switchedOff: OFF });
    onSwitch.mockRejectedValue(
      Object.assign(
        new Error("This record is outside your assigned markets."),
        {
          status: 403,
        },
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Switch on again" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Switch Shopee TH on again" }),
    );

    expect(
      await within(dialog).findByText(
        "This record is outside your assigned markets.",
      ),
    ).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
  });
});

describe("SwitchOffSection, for a brand deleted rather than switched off", () => {
  it("says so and offers neither switch", () => {
    renderSection({ switchedOff: null, deleted: true });
    expect(
      screen.getByRole("heading", { name: "Shopee TH is deleted" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "It was deleted, not switched off, so it cannot be switched on again here.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("SwitchOffSection after a refusal", () => {
  it("asks the page to read the state again, and the open dialog keeps the switch it was opened for", async () => {
    const onRefused = vi.fn();
    const onSwitch = vi.fn().mockRejectedValue(
      Object.assign(new Error("Shopee TH is already switched off."), {
        status: 409,
      }),
    );
    const props = {
      brandName: "Shopee TH",
      programCount: 7,
      onSwitch,
      onDone: vi.fn(),
      onRefused,
    };
    const { rerender } = render(
      <SwitchOffSection {...props} switchedOff={null} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Switch off brand" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Switch off Shopee TH?",
    });
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Reason/ }), {
      target: { value: REASON },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Switch off Shopee TH" }),
    );
    await within(dialog).findByText("Shopee TH is already switched off.");
    expect(onRefused).toHaveBeenCalledTimes(1);

    // The page reads the state again: another admin had switched it off.
    rerender(<SwitchOffSection {...props} switchedOff={OFF} />);
    expect(
      screen.getByRole("dialog", { name: "Switch off Shopee TH?" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(
      screen.getByRole("heading", { name: "Shopee TH is switched off" }),
    ).toBeInTheDocument();
  });
});
