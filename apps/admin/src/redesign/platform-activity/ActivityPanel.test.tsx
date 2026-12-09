// @vitest-environment happy-dom
import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { makeQueryClient } from "@/lib/query/queryClient";

const api = vi.hoisted(() => ({
  getWithdraws: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  apiClient: api,
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import ActivityPanel from "./ActivityPanel";
import { FIXTURE_WITHDRAW, FIXTURE_WITHDRAW_ROW } from "./activityFixtures";

function renderPanel() {
  const client = makeQueryClient();
  client.setDefaultOptions({
    queries: { ...client.getDefaultOptions().queries, retryDelay: 0 },
  });
  return render(
    <QueryClientProvider client={client}>
      <ActivityPanel event={FIXTURE_WITHDRAW} canViewSlip onClose={() => {}} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ActivityPanel payment slip sanitization (#151/#152/#257/#258)", () => {
  it.each(["data:image/svg+xml;base64,PHN2Zz4=", "//evil.example/slip.png"])(
    "refuses unsafe slip_file %s without rendering img or download link",
    async (slipFile) => {
      api.getWithdraws.mockResolvedValue({
        data: [{ ...FIXTURE_WITHDRAW_ROW, slip_file: slipFile }],
      });
      renderPanel();
      await waitFor(() => {
        expect(
          screen.getByText("No payment slip on this withdrawal."),
        ).toBeTruthy();
      });
      expect(screen.queryByAltText("Payment slip")).toBeNull();
      expect(screen.queryByRole("button", { name: "Save slip" })).toBeNull();
    },
  );

  it("renders raster data:image/png slip without exposing a data: download href", async () => {
    const raster = "data:image/png;base64,iVBORw0KGgo=";
    api.getWithdraws.mockResolvedValue({
      data: [{ ...FIXTURE_WITHDRAW_ROW, slip_file: raster }],
    });
    renderPanel();
    const img = await screen.findByAltText("Payment slip");
    expect(img).toHaveAttribute("src", raster);
    expect(screen.queryByRole("button", { name: "Save slip" })).toBeNull();
  });

  it("renders and downloads safe proxied withdrawal slips with noopener", async () => {
    api.getWithdraws.mockResolvedValue({
      data: [
        {
          ...FIXTURE_WITHDRAW_ROW,
          slip_file: "https://media.gogocash.co/withdraw-slips/demo.png",
        },
      ],
    });
    const realCreate = document.createElement.bind(document);
    let createdAnchor: HTMLAnchorElement | null = null;
    vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
      const el = realCreate(tag);
      if (tag === "a") {
        createdAnchor = el as HTMLAnchorElement;
        vi.spyOn(createdAnchor, "click").mockImplementation(() => {});
      }
      return el;
    });

    renderPanel();
    const img = await screen.findByAltText("Payment slip");
    expect(img.getAttribute("src")).toMatch(
      /^\/api\/backend\/admin\/stored-media\/stream\?ref=/,
    );
    fireEvent.click(screen.getByRole("button", { name: "Save slip" }));
    expect(createdAnchor).not.toBeNull();
    expect(createdAnchor!.getAttribute("href")).toBe(img.getAttribute("src"));
    expect(createdAnchor!.rel).toBe("noopener noreferrer");
    expect(createdAnchor!.download).toBe("payment-slip");
  });
});
