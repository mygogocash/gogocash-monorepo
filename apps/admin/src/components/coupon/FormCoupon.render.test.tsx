// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/axios/client", () => ({ default: api, fetcher: vi.fn() }));
vi.mock("@/lib/query/offersQueries", () => ({
  fetchOffersList: vi.fn(async () => ({ data: [], total: 0 })),
  offersListQueryKey: () => ["offers"],
}));
// flatpickr drives a real calendar widget; the field under test here is which
// date inputs exist, not how the calendar behaves.
vi.mock("@/components/form/date-picker", () => ({
  default: ({ id, ariaLabel }: { id: string; ariaLabel?: string }) => (
    <input aria-label={ariaLabel} data-testid={id} readOnly />
  ),
}));

import FormCoupon from "./FormCoupon";
import { COUPON_FORM_DEFAULTS } from "@/lib/couponForm";
import type { CouponRequestForm } from "@/types/coupon";

// One client per test, torn down with it. A client built inline in the JSX is
// rebuilt on every render and its brand-search subscriptions outlive the test,
// which surfaced later in the run as "window is not defined" inside an
// unrelated node-environment test file.
let queryClient: QueryClient;

function Harness({ initial }: { initial: CouponRequestForm }) {
  const [form, setForm] = useState<CouponRequestForm>(initial);
  const [openModal, setOpenModal] = useState<boolean | CouponRequestForm>(true);
  return (
    <QueryClientProvider client={queryClient}>
      <FormCoupon
        fetchData={() => {}}
        form={form}
        isLoading={false}
        openModal={openModal}
        setForm={setForm}
        setIsLoading={() => {}}
        setOpenModal={setOpenModal}
        showOfferField
      />
    </QueryClientProvider>
  );
}

/** The heading renders with typographic quotes, so match it loosely. */
const TERMS_GROUP_HEADING = /BEHIND .READ TERMS & CONDITIONS./;

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: {
      mutations: { retry: false },
      queries: { gcTime: 0, retry: false },
    },
  });
});

afterEach(() => {
  cleanup();
  queryClient.cancelQueries();
  queryClient.unmount();
  queryClient.clear();
  vi.clearAllMocks();
});

describe("FormCoupon on screen", () => {
  it("given a new coupon > then the category step comes first and GGQ is not selectable", () => {
    render(<Harness initial={{ ...COUPON_FORM_DEFAULTS }} />);

    const ggq = screen.getByRole("button", { name: /GGQ coupon/ });
    expect(ggq).toBeDisabled();
    expect(screen.getByRole("button", { name: /Brand coupon/ })).toBeEnabled();

    // Nothing from the coupon form itself is on screen until a category is picked.
    expect(screen.queryByText("ELIGIBILITY")).toBeNull();
    expect(screen.queryByText("AVAILABLE PERIOD")).toBeNull();
  });

  it("given Brand coupon is picked > then the fields appear in the owner's order", async () => {
    render(<Harness initial={{ ...COUPON_FORM_DEFAULTS }} />);
    await userEvent.click(screen.getByRole("button", { name: /Brand coupon/ }));

    const nodes = [
      screen.getByText("BRAND NAME"),
      screen.getByText("NAME"),
      screen.getByText("DISCOUNT"),
      screen.getByText("ELIGIBILITY"),
      screen.getByText("AVAILABLE PERIOD"),
      screen.getByText(TERMS_GROUP_HEADING),
    ];

    for (let index = 1; index < nodes.length; index += 1) {
      const followsPrevious =
        nodes[index - 1].compareDocumentPosition(nodes[index]) &
        Node.DOCUMENT_POSITION_FOLLOWING;
      expect(followsPrevious).toBeTruthy();
    }
  });

  it("given Brand coupon is picked > then no start date and no time field is asked for", async () => {
    render(<Harness initial={{ ...COUPON_FORM_DEFAULTS }} />);
    await userEvent.click(screen.getByRole("button", { name: /Brand coupon/ }));

    expect(screen.getByTestId("coupon-valid-end")).toBeTruthy();
    expect(screen.queryByTestId("coupon-valid-start")).toBeNull();
    expect(screen.queryByLabelText("Start time")).toBeNull();
    expect(screen.queryByLabelText("End time")).toBeNull();
    expect(screen.getByText(/goes live as soon as you save/i)).toBeTruthy();
  });

  it("given an existing coupon > then its fields show without re-picking a category", () => {
    render(
      <Harness
        initial={{ ...COUPON_FORM_DEFAULTS, id: "coupon-1", name: "Saved" }}
      />,
    );

    expect(screen.getByText("ELIGIBILITY")).toBeTruthy();
    expect(screen.getByText("AVAILABLE PERIOD")).toBeTruthy();
  });

  it("given the terms group > then description sits behind the terms panel, not on the card", async () => {
    render(<Harness initial={{ ...COUPON_FORM_DEFAULTS }} />);
    await userEvent.click(screen.getByRole("button", { name: /Brand coupon/ }));

    expect(screen.getByText(TERMS_GROUP_HEADING)).toBeTruthy();
    expect(
      screen.getByText(/Neither of these prints on the face/i),
    ).toBeTruthy();
    expect(screen.getByText(/Do not repeat the discount/i)).toBeTruthy();
  });
});
