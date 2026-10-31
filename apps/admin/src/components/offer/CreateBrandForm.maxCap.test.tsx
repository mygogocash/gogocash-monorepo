// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import toast from "react-hot-toast";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { apiClient } from "@/lib/api";
import CreateBrandForm from "./CreateBrandForm";

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => true,
    canAny: () => true,
    ready: true,
    role: "editor",
    rolesLoaded: true,
  }),
}));
vi.mock("@/hooks/useDataSession", () => ({
  useDataSession: () => ({ user: { email: "admin@gogocash.co" } }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/api", () => ({
  apiClient: {
    createBrandFromAffiliate: vi.fn(),
    getFee: vi.fn().mockResolvedValue([{ system: 30 }]),
  },
}));
vi.mock("@/lib/axios/client", () => ({
  fetcher: vi.fn().mockResolvedValue([]),
}));
vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));

function renderForm() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <CreateBrandForm />
    </QueryClientProvider>,
  );
}

function fillRequiredFields() {
  fireEvent.change(document.getElementById("create-brand-name")!, {
    target: { value: "Cap Brand" },
  });
  fireEvent.change(document.getElementById("create-brand-tracking")!, {
    target: { value: "https://partner.example/track?aff=1" },
  });
}

function setPayCurrency(value: string) {
  fireEvent.change(document.getElementById("create-brand-currency")!, {
    target: { value },
  });
}

function maxCapSwitch() {
  return screen.getByRole("switch", { name: "Max cap" });
}

function amountBox() {
  return screen.getByRole("textbox", { name: "Max cap amount" });
}

async function submit() {
  fireEvent.click(screen.getByRole("button", { name: "Create brand" }));
}

function sentBody(call = 0): FormData | undefined {
  return vi.mocked(apiClient.createBrandFromAffiliate).mock.calls[call]?.[0] as
    FormData | undefined;
}

const OFF_COPY = "Off: no shop cap, so the platform-wide safety cap applies.";
const DOT_MESSAGE =
  "Use a dot for decimals and no thousands separator, for example 7.5 or 1000.";

// #2849: the Create brand form's Max cap is a switch, the same one the brand
// edit card uses (FormOffer.maxCap.test.tsx).
describe("CreateBrandForm > Max cap switch (#2849)", () => {
  beforeEach(() => {
    vi.mocked(apiClient.createBrandFromAffiliate)
      .mockReset()
      .mockResolvedValue({ _id: "new-offer" } as never);
    vi.mocked(toast.error).mockClear();
  });
  afterEach(cleanup);

  it("given a new brand > then Max cap starts Off, says only the platform-wide safety cap applies, and shows no amount box", () => {
    renderForm();

    expect(maxCapSwitch()).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText(OFF_COPY)).toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: "Max cap amount" }),
    ).toBeNull();
  });

  it("given Max cap is left Off > then the create sends no cap", async () => {
    renderForm();
    fillRequiredFields();

    await submit();

    await waitFor(() =>
      expect(apiClient.createBrandFromAffiliate).toHaveBeenCalledTimes(1),
    );
    expect(sentBody()?.has("max_cap")).toBe(false);
  });

  it("given an amount typed and the switch turned back Off > then the create sends no cap", async () => {
    renderForm();
    fillRequiredFields();
    await userEvent.click(maxCapSwitch());
    await userEvent.type(amountBox(), "50");

    await userEvent.click(maxCapSwitch());
    expect(screen.getByText(OFF_COPY)).toBeInTheDocument();
    await submit();

    await waitFor(() =>
      expect(apiClient.createBrandFromAffiliate).toHaveBeenCalledTimes(1),
    );
    expect(sentBody()?.has("max_cap")).toBe(false);
  });

  it("given the switch is On with 50 > then the create sends 50", async () => {
    renderForm();
    fillRequiredFields();
    await userEvent.click(maxCapSwitch());
    await userEvent.type(amountBox(), "50");

    await submit();

    await waitFor(() =>
      expect(apiClient.createBrandFromAffiliate).toHaveBeenCalledTimes(1),
    );
    expect(sentBody()?.get("max_cap")).toBe("50");
  });

  it("given a decimal amount like 7.5 > then the create sends the exact amount", async () => {
    renderForm();
    fillRequiredFields();
    await userEvent.click(maxCapSwitch());
    await userEvent.type(amountBox(), "7.5");

    expect(amountBox()).toHaveValue("7.5");
    await submit();

    await waitFor(() =>
      expect(apiClient.createBrandFromAffiliate).toHaveBeenCalledTimes(1),
    );
    expect(sentBody()?.get("max_cap")).toBe("7.5");
  });

  it("given '5abc' pasted into the amount > then it is not read as 5, and the create is refused with nothing sent", async () => {
    renderForm();
    fillRequiredFields();
    await userEvent.click(maxCapSwitch());

    fireEvent.change(amountBox(), { target: { value: "5abc" } });
    expect(amountBox()).toHaveValue("");
    await submit();

    expect(toast.error).toHaveBeenCalledWith(
      "Enter a Max cap above 0, or switch Max cap Off.",
    );
    expect(apiClient.createBrandFromAffiliate).not.toHaveBeenCalled();
  });

  it("given more than two decimals or a second dot > then the amount box does not take it", async () => {
    renderForm();
    await userEvent.click(maxCapSwitch());

    fireEvent.change(amountBox(), { target: { value: "1.234" } });
    expect(amountBox()).toHaveValue("");
    fireEvent.change(amountBox(), { target: { value: "1.2.3" } });
    expect(amountBox()).toHaveValue("");
  });

  // #2849: a comma is the decimal mark on a comma keyboard. It is shown as
  // typed and never dropped or turned into a dot, so "7,5" cannot read as 75.
  it("given a comma typed as the decimal mark ('7,5') > then the box shows 7,5 with the dot message, and Create is refused with nothing sent", async () => {
    renderForm();
    fillRequiredFields();
    await userEvent.click(maxCapSwitch());

    await userEvent.type(amountBox(), "7,5");

    expect(amountBox()).toHaveValue("7,5");
    expect(screen.getByText(DOT_MESSAGE)).toBeInTheDocument();
    await submit();

    expect(toast.error).toHaveBeenCalledWith(DOT_MESSAGE);
    expect(apiClient.createBrandFromAffiliate).not.toHaveBeenCalled();
  });

  it("given '7,5' pasted into an empty box > then the box shows 7,5 with the dot message, and Create is refused with nothing sent", async () => {
    renderForm();
    fillRequiredFields();
    await userEvent.click(maxCapSwitch());

    fireEvent.change(amountBox(), { target: { value: "7,5" } });

    expect(amountBox()).toHaveValue("7,5");
    expect(screen.getByText(DOT_MESSAGE)).toBeInTheDocument();
    await submit();

    expect(toast.error).toHaveBeenCalledWith(DOT_MESSAGE);
    expect(apiClient.createBrandFromAffiliate).not.toHaveBeenCalled();
  });

  it("given '1,000' typed > then the box shows 1,000 with the dot message, and Create is refused, so nothing is saved as 1 or 1000", async () => {
    renderForm();
    fillRequiredFields();
    await userEvent.click(maxCapSwitch());

    await userEvent.type(amountBox(), "1,000");

    expect(amountBox()).toHaveValue("1,000");
    expect(screen.getByText(DOT_MESSAGE)).toBeInTheDocument();
    await submit();

    expect(toast.error).toHaveBeenCalledWith(DOT_MESSAGE);
    expect(apiClient.createBrandFromAffiliate).not.toHaveBeenCalled();
  });

  it("given '7,5' pasted into an empty box > when the admin selects all and types 7.5 > then the message goes, and Create sends 7.5, never 0.5", async () => {
    renderForm();
    fillRequiredFields();
    await userEvent.click(maxCapSwitch());
    fireEvent.change(amountBox(), { target: { value: "7,5" } });
    expect(amountBox()).toHaveValue("7,5");

    await userEvent.type(amountBox(), "7.5", {
      initialSelectionStart: 0,
      initialSelectionEnd: 3,
    });

    expect(amountBox()).toHaveValue("7.5");
    expect(screen.queryByText(DOT_MESSAGE)).toBeNull();
    await submit();

    await waitFor(() =>
      expect(apiClient.createBrandFromAffiliate).toHaveBeenCalledTimes(1),
    );
    expect(sentBody()?.get("max_cap")).toBe("7.5");
  });

  it("given '7,5' in the box > when the admin backspaces twice > then '7,' keeps the message and '7' clears it", async () => {
    renderForm();
    fillRequiredFields();
    await userEvent.click(maxCapSwitch());
    fireEvent.change(amountBox(), { target: { value: "7,5" } });
    expect(amountBox()).toHaveValue("7,5");

    await userEvent.type(amountBox(), "{Backspace}", {
      initialSelectionStart: 3,
      initialSelectionEnd: 3,
    });
    expect(amountBox()).toHaveValue("7,");
    expect(screen.getByText(DOT_MESSAGE)).toBeInTheDocument();

    await userEvent.type(amountBox(), "{Backspace}", {
      initialSelectionStart: 2,
      initialSelectionEnd: 2,
    });
    expect(amountBox()).toHaveValue("7");
    expect(screen.queryByText(DOT_MESSAGE)).toBeNull();
  });

  it("given '7,5' in the box > when the switch goes Off and then On > then the box is empty with no message, and digits type in", async () => {
    renderForm();
    fillRequiredFields();
    await userEvent.click(maxCapSwitch());
    await userEvent.type(amountBox(), "7,5");
    expect(screen.getByText(DOT_MESSAGE)).toBeInTheDocument();

    await userEvent.click(maxCapSwitch());
    await userEvent.click(maxCapSwitch());

    expect(amountBox()).toHaveValue("");
    expect(screen.queryByText(DOT_MESSAGE)).toBeNull();
    await userEvent.type(amountBox(), "75");
    expect(amountBox()).toHaveValue("75");
    await submit();

    await waitFor(() =>
      expect(apiClient.createBrandFromAffiliate).toHaveBeenCalledTimes(1),
    );
    expect(sentBody()?.get("max_cap")).toBe("75");
  });

  it("given the switch is On with 0 or no amount > then the create is refused with a plain message and nothing sent", async () => {
    for (const typed of ["", "0", "0.00"]) {
      vi.mocked(toast.error).mockClear();
      const view = renderForm();
      fillRequiredFields();
      await userEvent.click(maxCapSwitch());
      if (typed) fireEvent.change(amountBox(), { target: { value: typed } });

      await submit();

      expect(toast.error).toHaveBeenCalledWith(
        "Enter a Max cap above 0, or switch Max cap Off.",
      );
      expect(apiClient.createBrandFromAffiliate).not.toHaveBeenCalled();
      view.unmount();
    }
  });

  it("given the shop pays in THB, or no currency is set > then the amount is labelled THB", async () => {
    renderForm();
    await userEvent.click(maxCapSwitch());

    expect(
      screen.getByTestId("create-brand-max-cap-currency"),
    ).toHaveTextContent("THB");
    setPayCurrency("");
    expect(
      screen.getByTestId("create-brand-max-cap-currency"),
    ).toHaveTextContent("THB");
  });

  it("given the shop pays in another currency > then the amount is labelled USD, the money that purchase is paid in", async () => {
    renderForm();
    await userEvent.click(maxCapSwitch());

    setPayCurrency("SGD");

    expect(
      screen.getByTestId("create-brand-max-cap-currency"),
    ).toHaveTextContent("USD");
  });

  it("given Save and add another country is on and a cap was saved > then the next variant starts Off with no amount and sends no cap", async () => {
    renderForm();
    fillRequiredFields();
    await userEvent.click(document.getElementById("create-brand-add-another")!);
    await userEvent.click(maxCapSwitch());
    await userEvent.type(amountBox(), "50");

    fireEvent.click(screen.getByRole("button", { name: "Save & add another" }));

    await waitFor(() =>
      expect(apiClient.createBrandFromAffiliate).toHaveBeenCalledTimes(1),
    );
    expect(sentBody()?.get("max_cap")).toBe("50");
    await waitFor(() =>
      expect(maxCapSwitch()).toHaveAttribute("aria-checked", "false"),
    );
    expect(
      screen.queryByRole("textbox", { name: "Max cap amount" }),
    ).toBeNull();
    await userEvent.click(maxCapSwitch());
    expect(amountBox()).toHaveValue("");
    await userEvent.click(maxCapSwitch());

    fillRequiredFields();
    fireEvent.click(screen.getByRole("button", { name: "Save & add another" }));

    await waitFor(() =>
      expect(apiClient.createBrandFromAffiliate).toHaveBeenCalledTimes(2),
    );
    expect(sentBody(1)?.has("max_cap")).toBe(false);
  });
});
