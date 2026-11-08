// @vitest-environment happy-dom
/**
 * No-offer brands redesign (#4217): boards 1A–1E plus Super Admin gate.
 */
import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  expectCardParts,
  expectCards,
  usePhoneWindow,
} from "@/redesign/testing/stackedCards";

const api = vi.hoisted(() => ({
  listNoOfferBrands: vi.fn(),
  findPartnerCampaign: vi.fn(),
  linkProgramToBrand: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  apiRole: "superadmin" as string | undefined,
  role: "super_admin" as string,
}));

vi.mock("./noOfferApi", () => ({
  listNoOfferBrands: api.listNoOfferBrands,
  findPartnerCampaign: api.findPartnerCampaign,
  linkProgramToBrand: api.linkProgramToBrand,
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: {
      user: {
        email:
          perms.role === "viewer" ? "analyst@gogocash.co" : "admin@gogocash.co",
        role: perms.role,
        apiRole: perms.apiRole,
      },
    },
  }),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => true,
    canMutateGlobal: true,
    apiRole: perms.apiRole,
    role: perms.role,
    ready: true,
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: vi.fn(),
    push: vi.fn(),
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import NoOfferBrandsPage from "./NoOfferBrandsPage";
import {
  FIXTURE_COULD_NOT_LOAD,
  FIXTURE_EMPTY_LIST,
  FIXTURE_FIND_LINK,
  FIXTURE_FOUND_PROGRAM,
  FIXTURE_NO_OFFER_LIST,
} from "./noOfferFixtures";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

function renderPage(props?: { initialLinkBrandId?: string }) {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <NoOfferBrandsPage {...props} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.apiRole = "superadmin";
  perms.role = "super_admin";
  api.listNoOfferBrands.mockResolvedValue({ ...FIXTURE_NO_OFFER_LIST });
  api.findPartnerCampaign.mockResolvedValue({ ...FIXTURE_FOUND_PROGRAM });
  api.linkProgramToBrand.mockResolvedValue({ _id: "offer-4242" });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("NoOfferBrandsPage: drawn states", () => {
  it("1A No-offer brands", async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Aisle")).toBeTruthy();
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "No-offer brands" }),
    ).toBeTruthy();
    expect(screen.getByText("GoMining")).toBeTruthy();
    expect(screen.getByText("/shop/aisle")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Link many from an Impact file" }),
    ).toHaveAttribute("href", "/brands/bulk-attach-tracking");
    expect(
      screen.getByRole("radio", { name: "No program yet" }),
    ).toHaveAttribute("aria-checked", "true");
    expect(
      screen.getByRole("button", { name: "Link a program for Aisle" }),
    ).toBeTruthy();
    expect(api.listNoOfferBrands).toHaveBeenCalledWith(
      expect.objectContaining({ filter: "No program yet" }),
    );
  });

  it("1A Show on page 1 reads page 1 again at the size picked, and from page 2 goes back to page 1 (#5812 review M2)", async () => {
    api.listNoOfferBrands.mockResolvedValue({
      ...FIXTURE_NO_OFFER_LIST,
      total: 120,
      totalPages: 5,
    });
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Aisle");
    const lastRead = () => api.listNoOfferBrands.mock.calls.at(-1)?.[0];
    expect(lastRead()).toMatchObject({ page: 1, limit: 25 });
    await user.selectOptions(screen.getByLabelText("Show"), "50");
    await waitFor(() =>
      expect(lastRead()).toMatchObject({ page: 1, limit: 50 }),
    );
    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(lastRead()).toMatchObject({ page: 2, limit: 50 }),
    );
    await user.selectOptions(screen.getByLabelText("Show"), "10");
    await waitFor(() =>
      expect(lastRead()).toMatchObject({ page: 1, limit: 10 }),
    );
  });

  it("1B Link a program", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Link a program for Aisle" }),
      ).toBeTruthy();
    });
    await user.click(
      screen.getByRole("button", { name: "Link a program for Aisle" }),
    );
    const panel = screen.getByRole("dialog", { name: "Link a program" });
    expect(panel.className).toContain("w-[440px]");
    expect(
      within(panel).getByText(/once linked it moves to Brands/i),
    ).toBeTruthy();
    expect(within(panel).getByLabelText("Tracking link")).toBeTruthy();
    expect(
      within(panel).getByRole("button", { name: "Find the partner program" }),
    ).toBeTruthy();
    expect(within(panel).getByText("Waiting on the server")).toBeTruthy();
    expect(
      within(panel).getByRole("button", { name: "Link program" }),
    ).toBeTruthy();

    await user.type(
      within(panel).getByLabelText("Tracking link"),
      FIXTURE_FIND_LINK,
    );
    await user.click(
      within(panel).getByRole("button", { name: "Find the partner program" }),
    );
    await waitFor(() => {
      expect(api.findPartnerCampaign).toHaveBeenCalledWith({
        partner: "involve",
        link: FIXTURE_FIND_LINK,
      });
    });
    await waitFor(() => {
      expect(within(panel).getByTestId("found-program-card")).toBeTruthy();
    });
    expect(within(panel).getByText("Shopee TH - CPS")).toBeTruthy();
    expect(within(panel).getByText("4242")).toBeTruthy();

    await user.click(
      within(panel).getByRole("button", { name: "Link program" }),
    );
    await waitFor(() => {
      expect(api.linkProgramToBrand).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(screen.getByText(/Linked Aisle/i)).toBeTruthy();
    });
  });

  it("1C None left", async () => {
    api.listNoOfferBrands.mockResolvedValue({ ...FIXTURE_EMPTY_LIST });
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("None left")).toBeTruthy();
    });
    expect(
      screen.getByText(/Every brand already has a partner program/i),
    ).toBeTruthy();
  });

  // The list keeps the last answer while the next loads. On All brands that
  // answer is No program yet's, so its emptiness is not this filter's, and
  // the page waits instead of saying no brand exists (#5812 review r3, M1).
  it("1C None left, then All brands > the loading rows while All brands reads, never No brands yet (#5812 review r3, M1)", async () => {
    let all: (value: typeof FIXTURE_NO_OFFER_LIST) => void = () => {};
    api.listNoOfferBrands.mockImplementation((query: { filter: string }) =>
      query.filter === "All brands"
        ? new Promise((resolve) => {
            all = resolve;
          })
        : Promise.resolve({ ...FIXTURE_EMPTY_LIST }),
    );
    renderPage();
    expect(await screen.findByText("None left")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "All brands" }));
    await waitFor(() =>
      expect(api.listNoOfferBrands).toHaveBeenLastCalledWith(
        expect.objectContaining({ filter: "All brands" }),
      ),
    );
    expect(screen.queryByText("No brands yet")).toBeNull();
    expect(screen.queryByText("None left")).toBeNull();
    expect(screen.getByText("Loading no-offer brands")).toBeTruthy();
    await act(async () => all({ ...FIXTURE_NO_OFFER_LIST }));
    expect(
      await screen.findByRole("table", { name: "All brands" }),
    ).toBeTruthy();
    expect(screen.queryByText("Loading no-offer brands")).toBeNull();
  });

  it("1D Loading", () => {
    api.listNoOfferBrands.mockReturnValue(new Promise(() => undefined));
    renderPage();
    expect(screen.getByText("Loading no-offer brands")).toBeTruthy();
  });

  it("1E Could not load", async () => {
    api.listNoOfferBrands.mockRejectedValue(new Error(FIXTURE_COULD_NOT_LOAD));
    renderPage();
    await waitFor(() => {
      expect(screen.getByText(/Could not load no-offer brands/i)).toBeTruthy();
    });
    expect(screen.getByText(FIXTURE_COULD_NOT_LOAD)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Try again/i })).toBeTruthy();
  });

  it("viewer analyst@gogocash.co sees no Link a program control", async () => {
    perms.apiRole = "viewer";
    perms.role = "viewer";
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Aisle")).toBeTruthy();
    });
    expect(
      screen.queryByRole("button", { name: /Link a program/i }),
    ).toBeNull();
    expect(
      screen.getByText(/Linking a program needs a Super Admin/i),
    ).toBeTruthy();
  });

  it("a server refusal on Link shows the server's words", async () => {
    const user = userEvent.setup();
    api.linkProgramToBrand.mockRejectedValue(
      new Error("Only a Super Admin can attach integrations."),
    );
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Link a program for Aisle" }),
      ).toBeTruthy();
    });
    await user.click(
      screen.getByRole("button", { name: "Link a program for Aisle" }),
    );
    const panel = screen.getByRole("dialog", { name: "Link a program" });
    await user.type(
      within(panel).getByLabelText("Tracking link"),
      "https://example.com/track",
    );
    await user.click(
      within(panel).getByRole("button", { name: "Link program" }),
    );
    await waitFor(() => {
      expect(
        within(panel).getByText("Only a Super Admin can attach integrations."),
      ).toBeTruthy();
    });
  });
});

describe("NoOfferBrandsPage below 768px (#5707 S12)", () => {
  usePhoneWindow();

  it("draws each brand as an h2 card with its shop page and Link a program button", async () => {
    renderPage();
    await screen.findByRole("list", { name: "No program yet" });
    const cards = expectCards("No program yet", "Aisle", 2);
    expectCardParts(cards[0], {
      facts: ["Shop page", "Brand"],
      folded: [],
      action: "Link a program for Aisle",
    });
    expect(within(cards[0]).getByText("/shop/aisle")).toBeTruthy();
  });

  it("a viewer's card has no Link a program button", async () => {
    perms.apiRole = "viewer";
    perms.role = "viewer";
    renderPage();
    await screen.findByRole("list", { name: "No program yet" });
    expect(
      screen.queryByRole("button", { name: /^Link a program for/ }),
    ).toBeNull();
  });
});
