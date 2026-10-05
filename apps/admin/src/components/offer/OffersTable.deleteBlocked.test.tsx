// @vitest-environment happy-dom
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Offer } from "@/types/api";
import OffersTable from "./OffersTable";

const mocks = vi.hoisted(() => ({
  fetchOffersList: vi.fn(),
  deleteOffer: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  permissions: { apiRole: "superadmin" as string | undefined },
}));

vi.mock("@/lib/query/offersQueries", () => ({
  fetchOffersList: mocks.fetchOffersList,
  offersListQueryKey: (query: unknown) => ["offers", "list", query],
}));

vi.mock("@/lib/api", () => ({
  apiClient: { deleteOffer: mocks.deleteOffer, updateListOffer: vi.fn() },
}));

vi.mock("@/lib/appLinks", () => ({
  appLinks: { offer: (id: string) => `https://app.example/open/offer/${id}` },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("react-hot-toast", () => ({
  default: { error: mocks.toastError, success: mocks.toastSuccess },
}));

vi.mock("@/components/common/RemoteOrBlobImage", () => ({
  RemoteOrBlobImage: () => null,
}));

vi.mock("./FormOffer", () => ({ default: () => null }));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    countrySet: "all" as const,
    canMutateGlobal: true,
    isHq: true,
    apiRole: mocks.permissions.apiRole,
    can: (permission: string) => permission === "brands:manage",
  }),
}));

/** The API's 409 message for a line with history (#3112), shown as is. */
const BLOCKED_MESSAGE =
  "This programme cannot be deleted because it has orders and Shop now taps. Deleting it would break those records. Switch it Off instead: members stop seeing it and its history stays.";

/** What apiClient throws for a Nest 409 (Error + status + code). */
function blockedError() {
  return Object.assign(new Error(BLOCKED_MESSAGE), {
    status: 409,
    code: "OFFER_DELETE_BLOCKED",
  });
}

const liveOffer = {
  _id: "offer-348",
  offer_id: 348,
  offer_name: "Merchant One",
  offer_name_display: "Merchant One Thailand",
  categories: "Shopping",
  countries: "Thailand",
  commission_store: 7,
  disabled: false,
  mintability: { mintable: true },
} as unknown as Offer;

function renderTable(offer: Offer = liveOffer) {
  mocks.fetchOffersList.mockResolvedValue({
    data: [offer],
    page: 1,
    limit: 10,
    total: 1,
    totalPages: 1,
  });
  const setOpenModal = vi.fn();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(OffersTable, { openModal: false, setOpenModal }),
    ),
  );
  return { setOpenModal };
}

/** Row menu → Delete → type DELETE → Permanently delete. */
async function confirmDelete() {
  await screen.findByText("Merchant One Thailand");
  fireEvent.click(screen.getAllByRole("button", { name: /Actions/ })[0]);
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
  await userEvent.type(screen.getByRole("textbox"), "DELETE");
  await userEvent.click(
    screen.getByRole("button", { name: "Permanently delete" }),
  );
}

beforeEach(() => {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: 1280,
  });
  mocks.fetchOffersList.mockReset();
  mocks.deleteOffer.mockReset();
  mocks.toastError.mockReset();
  mocks.toastSuccess.mockReset();
  mocks.permissions = { apiRole: "superadmin" };
});

afterEach(cleanup);

describe("OffersTable delete blocked by history (#3112)", () => {
  it("given a line with orders or taps > shows the API's reason and offers to open it to switch off", async () => {
    mocks.deleteOffer.mockRejectedValue(blockedError());
    const { setOpenModal } = renderTable();

    await confirmDelete();

    expect(mocks.deleteOffer).toHaveBeenCalledWith("offer-348");
    expect(await screen.findByRole("alert")).toHaveTextContent(BLOCKED_MESSAGE);
    expect(
      screen.getByText("“Merchant One Thailand” can’t be deleted"),
    ).toBeInTheDocument();
    // The delete confirm is gone and nothing claims it was deleted.
    expect(screen.queryByRole("button", { name: "Permanently delete" })).toBe(
      null,
    );
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    expect(mocks.toastError).not.toHaveBeenCalled();

    await userEvent.click(
      screen.getByRole("button", { name: "Open to switch off" }),
    );
    expect(setOpenModal).toHaveBeenCalledWith(liveOffer);
  });

  it("given an approver, who cannot edit > shows the reason and who can switch it off", async () => {
    mocks.permissions = { apiRole: "approver" };
    mocks.deleteOffer.mockRejectedValue(blockedError());
    renderTable();

    await confirmDelete();

    expect(await screen.findByRole("alert")).toHaveTextContent(BLOCKED_MESSAGE);
    expect(
      screen.getByText("Ask a Super Admin to switch it off."),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Open to switch off" }),
    ).toBeNull();
  });

  it("given a line that is already off > says nothing else is needed", async () => {
    mocks.deleteOffer.mockRejectedValue(blockedError());
    renderTable({ ...liveOffer, disabled: true } as Offer);

    await confirmDelete();

    expect(await screen.findByRole("alert")).toHaveTextContent(BLOCKED_MESSAGE);
    expect(
      screen.getByText(/It is already switched off, so members don’t see it/),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Open to switch off" }),
    ).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("given any other refusal > keeps the toast with the API's words", async () => {
    mocks.deleteOffer.mockRejectedValue(
      Object.assign(
        new Error("Provider-bound manual offers must be disabled, not deleted"),
        { status: 409 },
      ),
    );
    renderTable();

    await confirmDelete();

    await vi.waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "Provider-bound manual offers must be disabled, not deleted",
      ),
    );
    expect(screen.queryByText(/can’t be deleted/)).toBeNull();
  });

  it("given no history > deletes as before", async () => {
    mocks.deleteOffer.mockResolvedValue({
      message: "Offer deleted successfully",
    });
    renderTable();

    await confirmDelete();

    await vi.waitFor(() =>
      expect(mocks.toastSuccess).toHaveBeenCalledWith(
        "Deleted “Merchant One Thailand”.",
      ),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
