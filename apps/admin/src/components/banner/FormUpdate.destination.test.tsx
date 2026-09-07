// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { BannerRequestForm } from "@/types/banner";
import FormUpdate from "./FormUpdate";
import { buildBannerSlotFormState } from "./bannerFormPayload";

vi.mock("@/lib/axios/client", () => ({
  default: { post: vi.fn() },
  fetcher: vi.fn(async () => []),
}));

vi.mock("@/lib/query/offersQueries", () => ({
  fetchOffersList: vi.fn(async () => ({
    data: [
      {
        _id: "6512ab34cd56ef7890123456",
        offer_name: "Traveloka",
        offer_name_display: "Traveloka",
        countries: "TH",
      },
    ],
    page: 1,
    limit: 30,
    total: 1,
    totalPages: 1,
  })),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => true,
    canAny: () => true,
    canMutateGlobal: true,
    ready: true,
    role: "editor",
    rolesLoaded: true,
  }),
}));

vi.mock("@/hooks/useObjectUrl", () => ({ useObjectUrl: () => "blob:preview" }));

vi.mock("../ui/modal", () => ({
  Modal: ({
    children,
    isOpen,
  }: {
    children: React.ReactNode;
    isOpen: boolean;
  }) => (isOpen ? <div>{children}</div> : null),
}));

vi.mock("react-hot-toast", () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));

afterEach(cleanup);

function makeForm(patch: Partial<BannerRequestForm> = {}): BannerRequestForm {
  return {
    id: "5",
    image_1: null,
    image_2: null,
    image_3: null,
    image_4: null,
    image_5: null,
    link_1: "",
    link_2: "",
    link_3: "",
    link_4: "",
    link_5: "",
    link_kind_1: "external",
    link_kind_2: "external",
    link_kind_3: "external",
    link_kind_4: "external",
    link_kind_5: "external",
    enabled_1: true,
    enabled_2: true,
    enabled_3: true,
    enabled_4: true,
    enabled_5: true,
    start_date_1: "",
    start_date_2: "",
    start_date_3: "",
    start_date_4: "",
    start_date_5: "",
    end_date_1: "",
    end_date_2: "",
    end_date_3: "",
    end_date_4: "",
    end_date_5: "",
    end_forever_1: true,
    end_forever_2: true,
    end_forever_3: true,
    end_forever_4: true,
    end_forever_5: true,
    ...patch,
  };
}

function Harness({ initialForm }: { initialForm: BannerRequestForm }) {
  const [form, setForm] = useState(initialForm);
  const [isLoading, setIsLoading] = useState(false);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return (
    <QueryClientProvider client={client}>
      <FormUpdate
        fetchData={vi.fn()}
        form={form}
        isLoading={isLoading}
        openModal
        setForm={setForm}
        setIsLoading={setIsLoading}
        setOpenModal={vi.fn()}
      />
    </QueryClientProvider>
  );
}

describe("Banner destination editor", () => {
  /*
   * The reported bug: pick "Specific brand", save, reopen — and the modal was
   * back on "Paste outside link". Reopening is exactly this render, with the
   * slot's saved values already hydrated.
   */
  it("given a slot saved as an in-app destination > then it reopens on the in-app mode", () => {
    // Hydrate the way the real editor does, straight from an API document, so
    // this covers the whole save-then-reopen path rather than a hand-built form.
    const reopened = buildBannerSlotFormState(
      {
        image_1: null,
        image_2: null,
        image_3: null,
        image_4: null,
        image_5: "hero-5",
        link_1: "",
        link_2: "",
        link_3: "",
        link_4: "",
        link_5: "shop:6512ab34cd56ef7890123456",
        link_kind_5: "app",
      },
      5,
    );

    render(<Harness initialForm={reopened} />);

    const appMode = screen.getByLabelText(
      "Select live page or location",
    ) as HTMLInputElement;
    const externalMode = screen.getByLabelText(
      "Paste outside link",
    ) as HTMLInputElement;

    expect(appMode.checked).toBe(true);
    expect(externalMode.checked).toBe(false);
  });

  it("given a saved in-app destination > then the page select shows the saved key", () => {
    render(
      <Harness
        initialForm={makeForm({
          link_5: "shop:6512ab34cd56ef7890123456",
          link_kind_5: "app",
        })}
      />,
    );

    const select = screen.getByDisplayValue("Specific brand");
    expect(select).toBeTruthy();
  });

  it("given Specific brand is selected > then the id field is a searchable brand picker, not a freeform box", () => {
    render(<Harness initialForm={makeForm({ link_kind_5: "app" })} />);

    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "shop" },
    });

    // The old freeform box asked the admin to paste an id by hand.
    expect(screen.queryByPlaceholderText("Brand / category / round id")).toBe(
      null,
    );
    expect(screen.getByPlaceholderText("Search a brand…")).toBeTruthy();
  });

  it("given Specific category is selected > then a category picker is shown", () => {
    render(<Harness initialForm={makeForm({ link_kind_5: "app" })} />);

    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "category" },
    });

    expect(screen.getByPlaceholderText("Search a category…")).toBeTruthy();
  });

  it("given a brand is not chosen yet > then it prompts instead of showing the red error", () => {
    render(<Harness initialForm={makeForm({ link_kind_5: "app" })} />);

    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "shop" },
    });

    expect(
      screen.getByText("Choose a brand to finish this destination."),
    ).toBeTruthy();
    expect(
      screen.queryByText(/This destination is not one the app can open/),
    ).toBe(null);
  });

  it("given a fixed page destination > then no id field is shown at all", () => {
    render(
      <Harness
        initialForm={makeForm({ link_kind_5: "app", link_5: "quest" })}
      />,
    );

    expect(screen.queryByPlaceholderText("Search a brand…")).toBe(null);
    expect(screen.queryByPlaceholderText("Search a category…")).toBe(null);
  });
});
