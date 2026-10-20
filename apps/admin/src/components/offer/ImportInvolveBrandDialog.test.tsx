// @vitest-environment happy-dom
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import ImportInvolveBrandDialog from "./ImportInvolveBrandDialog";

const mocks = vi.hoisted(() => ({
  importInvolveOffer: vi.fn(),
  push: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  apiClient: { importInvolveOffer: mocks.importInvolveOffer },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push }),
}));

vi.mock("react-hot-toast", () => ({
  default: { success: mocks.toastSuccess, error: mocks.toastError },
}));

function renderDialog(onClose = vi.fn()) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ImportInvolveBrandDialog, { isOpen: true, onClose }),
    ),
  );
  return { onClose, invalidate };
}

describe("ImportInvolveBrandDialog (#2885)", () => {
  beforeEach(() => {
    mocks.importInvolveOffer.mockReset();
    mocks.push.mockReset();
    mocks.toastSuccess.mockReset();
    mocks.toastError.mockReset();
  });
  afterEach(() => cleanup());

  it("refuses an id that is not a whole number without calling the API", async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.type(screen.getByLabelText("Involve offer ID"), "51a6");
    await user.click(screen.getByRole("button", { name: "Import brand" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Enter the Involve offer ID as digits only",
    );
    expect(mocks.importInvolveOffer).not.toHaveBeenCalled();
  });

  it("confirms only after the API imports the draft, then opens it for naming and review", async () => {
    const user = userEvent.setup();
    mocks.importInvolveOffer.mockResolvedValue({
      outcome: "imported",
      offer: {
        _id: "draft-5120",
        offer_id: 5120,
        status: "pending_review",
        name: "Makro PRO (TH)",
      },
    });
    const { onClose, invalidate } = renderDialog();

    await user.type(screen.getByLabelText("Involve offer ID"), " 5120 ");
    await user.click(screen.getByRole("button", { name: "Import brand" }));

    await waitFor(() =>
      expect(mocks.push).toHaveBeenCalledWith("/brands/draft-5120"),
    );
    expect(mocks.importInvolveOffer).toHaveBeenCalledWith(5120);
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      expect.stringContaining("Makro PRO (TH)"),
    );
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      expect.stringContaining("draft"),
    );
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["offers", "list"] });
    expect(onClose).toHaveBeenCalled();
  });

  it("opens the existing brand instead of creating a second one", async () => {
    const user = userEvent.setup();
    mocks.importInvolveOffer.mockResolvedValue({
      outcome: "already_in_admin",
      offer: {
        _id: "offer-5116",
        offer_id: 5116,
        status: "pending_review",
        name: null,
      },
    });
    renderDialog();

    await user.type(screen.getByLabelText("Involve offer ID"), "5116");
    await user.click(screen.getByRole("button", { name: "Import brand" }));

    await waitFor(() =>
      expect(mocks.push).toHaveBeenCalledWith("/brands/offer-5116"),
    );
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      expect.stringContaining("already in admin"),
    );
  });

  it("shows the API's reason and stays open when the import fails", async () => {
    const user = userEvent.setup();
    mocks.importInvolveOffer.mockRejectedValue({
      status: 404,
      message:
        "Involve does not list offer 999 for our account. Nothing was saved.",
    });
    const { onClose } = renderDialog();

    await user.type(screen.getByLabelText("Involve offer ID"), "999");
    await user.click(screen.getByRole("button", { name: "Import brand" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Involve does not list offer 999 for our account.",
    );
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
