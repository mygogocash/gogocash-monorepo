// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/axios/client", () => ({ default: api, fetcher: vi.fn() }));
vi.mock("@/lib/query/offersQueries", () => ({
  fetchOffersList: vi.fn(async () => ({ data: [], total: 0 })),
  offersListQueryKey: () => ["offers"],
}));
vi.mock("@/components/form/date-picker", () => ({
  default: ({ id, ariaLabel }: { id: string; ariaLabel?: string }) => (
    <input aria-label={ariaLabel} data-testid={id} readOnly />
  ),
}));

import FormCoupon from "./FormCoupon";
import { COUPON_FORM_DEFAULTS } from "@/lib/couponForm";
import {
  ADMIN_HEADER_BOTTOM_CSS_VAR,
  ADMIN_SIDEBAR_RIGHT_CSS_VAR,
} from "@/lib/adminResponsive";
import type { CouponRequestForm } from "@/types/coupon";

let queryClient: QueryClient;

function Harness() {
  const [form, setForm] = useState<CouponRequestForm>({
    ...COUPON_FORM_DEFAULTS,
  });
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

/**
 * Owner, 2026-09-05: the editor used to be a full-screen sheet: it painted over the menu
 * bar and the header, so every other route disappeared while a coupon was
 * open. The owner asked for the same chrome as every other admin screen.
 */
describe("FormCoupon page chrome", () => {
  it("given the editor is open > then it does not cover the whole viewport", () => {
    render(<Harness />);

    const dialog = screen.getByRole("dialog");
    const shell = dialog.parentElement;
    expect(shell).not.toBeNull();
    expect(shell?.className).not.toContain("inset-0");
    expect(dialog.className).not.toContain("inset-0");
  });

  it("given the editor is open > then it starts below the header and beside the sidebar", () => {
    render(<Harness />);

    const shell = screen.getByRole("dialog").parentElement;
    expect(shell?.className).toContain(ADMIN_HEADER_BOTTOM_CSS_VAR);
    expect(shell?.className).toContain(ADMIN_SIDEBAR_RIGHT_CSS_VAR);
  });

  it("given the editor is open > then the page behind can still scroll its own chrome", () => {
    render(<Harness />);

    // A full-screen sheet froze the body. With the menu bar and header still on
    // screen they have to stay usable, so the body must not be locked.
    expect(document.body.style.overflow).not.toBe("hidden");
  });

  it("given the editor is open > then the form itself is unchanged", () => {
    render(<Harness />);

    expect(screen.getByText("COUPON CATEGORY")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Brand coupon/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save Changes" })).toBeTruthy();
  });
});
