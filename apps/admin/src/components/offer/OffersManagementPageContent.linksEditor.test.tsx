// @vitest-environment happy-dom

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useState, type ComponentType } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  params: new URLSearchParams("view=links"),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => mocks.params,
}));

vi.mock("next/dynamic", () => ({
  default: (loader: () => Promise<ComponentType<Record<string, unknown>>>) =>
    function Dynamic(props: Record<string, unknown>) {
      const [Loaded, setLoaded] = useState<ComponentType<
        Record<string, unknown>
      > | null>(null);
      useEffect(() => {
        void loader().then((component) => setLoaded(() => component));
      }, []);
      return Loaded ? <Loaded {...props} /> : null;
    },
}));

vi.mock("@/components/common/PageBreadCrumb", () => ({
  default: () => null,
}));

vi.mock("./OffersManagementTabs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./OffersManagementTabs")>()),
  default: () => null,
}));

vi.mock("@/components/brand/BrandsByCountry", () => ({
  default: () => <p>Brands by country</p>,
}));

vi.mock("./OffersTable", () => ({
  default: ({
    openModal,
    setOpenModal,
  }: {
    openModal: unknown;
    setOpenModal: (next: unknown) => void;
  }) => (
    <div>
      <button type="button" onClick={() => setOpenModal({ _id: "o-1" })}>
        Open editor
      </button>
      <p>{openModal ? "Editor open" : "Editor closed"}</p>
    </div>
  ),
}));

import OffersManagementPageContent from "./OffersManagementPageContent";

describe("OffersManagementPageContent > links list editor", () => {
  afterEach(() => {
    cleanup();
    mocks.params = new URLSearchParams("view=links");
  });

  it("given the editor is open and the admin goes back to brands by country > then coming back shows the list, not an empty editor", async () => {
    const { rerender } = render(<OffersManagementPageContent />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Open editor" }),
    );
    expect(screen.getByText("Editor open")).toBeInTheDocument();

    mocks.params = new URLSearchParams();
    rerender(<OffersManagementPageContent />);
    expect(await screen.findByText("Brands by country")).toBeInTheDocument();

    mocks.params = new URLSearchParams("view=links");
    rerender(<OffersManagementPageContent />);

    expect(await screen.findByText("Editor closed")).toBeInTheDocument();
  });
});
