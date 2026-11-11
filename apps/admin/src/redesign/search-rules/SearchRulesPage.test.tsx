// @vitest-environment happy-dom
/**
 * Search redesign (#4222): one render test per drawn state 1A–1F,
 * plus the viewer permission gate.
 */
import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FIXTURE_RULES_1A } from "./searchRulesFixtures";

const api = vi.hoisted(() => ({
  getSearchRules: vi.fn(),
  postSearchRule: vi.fn(),
  putSearchRule: vi.fn(),
  deleteSearchRule: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  manage: true,
  role: "admin" as string,
}));

vi.mock("@/lib/api/adminModulesApi", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/adminModulesApi")>();
  return {
    ...actual,
    getSearchRules: api.getSearchRules,
    postSearchRule: api.postSearchRule,
    putSearchRule: api.putSearchRule,
    deleteSearchRule: api.deleteSearchRule,
  };
});

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) =>
      permission === "brands:manage" ? perms.manage : true,
    role: perms.role,
  }),
}));

// ErrorLine draws "Report this problem", which reads SessionContext (#5790).
vi.mock("next-auth/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-auth/react")>()),
  useSession: () => ({
    data: {
      user: {
        email:
          perms.role === "viewer" ? "analyst@gogocash.co" : "admin@gogocash.co",
        role: perms.role,
      },
    },
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@/lib/query/offersQueries", () => ({
  offersListQueryKey: () => ["offers", "list"],
  fetchOffersList: vi.fn().mockResolvedValue({
    data: [],
    page: 1,
    limit: 12,
    total: 0,
    totalPages: 0,
  }),
}));

import SearchRulesPage from "./SearchRulesPage";
import { SEARCH_RULES_QUERY_KEY } from "./searchRulesModel";

import { httpFailure } from "@/redesign/testing/errorKit";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

const ABOUT = "Could not load search rules.";

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <SearchRulesPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.manage = true;
  perms.role = "admin";
  api.getSearchRules.mockResolvedValue([...FIXTURE_RULES_1A]);
  api.postSearchRule.mockResolvedValue(FIXTURE_RULES_1A[0]);
  api.putSearchRule.mockResolvedValue(FIXTURE_RULES_1A[0]);
  api.deleteSearchRule.mockResolvedValue({ success: true });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("SearchRulesPage: drawn states", () => {
  it("1A Search: frames, list, status words", async () => {
    renderPage();
    expect(
      await screen.findByRole("heading", { level: 1, name: "Search" }),
    ).toBeTruthy();
    expect(await screen.findByText("Banana Store")).toBeTruthy();
    expect(screen.getAllByText("Shows first").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Moves up").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Hidden").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Add a rule" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^Edit / })).toHaveLength(4);
  });

  it("1A no rule matches > Clear filters lets go of the treatment frame and empties the search (#5812 review M3)", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Banana Store");
    await user.click(screen.getByRole("button", { name: /^Hidden/ }));
    expect(
      screen.getByRole("button", { name: /^Hidden/, pressed: true }),
    ).toBeTruthy();
    const box = screen.getByRole("searchbox", { name: "Find a rule" });
    await user.type(box, "no such brand");
    const clear = await screen.findByRole("button", { name: "Clear filters" });
    expect(screen.getByText("No rules match that filter.")).toBeTruthy();
    await user.click(clear);
    expect(box).toHaveValue("");
    expect(
      screen.getByRole("button", { name: /^Hidden/, pressed: false }),
    ).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^Edit / })).toHaveLength(4);
    expect(screen.queryByText("No rules match that filter.")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("1B Add a rule, words clash: panel shows waiting clash box", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Banana Store");
    await user.click(screen.getByRole("button", { name: "Add a rule" }));
    const panel = await screen.findByRole("dialog", { name: "Add a rule" });
    expect(panel.className).toContain("w-[440px]");
    expect(within(panel).getByLabelText("Search words")).toBeTruthy();
    expect(within(panel).getByLabelText("What happens")).toBeTruthy();
    expect(within(panel).getByText("Waiting on the server")).toBeTruthy();
  });

  it("1C Saved: save shows Saved toast", async () => {
    const user = userEvent.setup();
    api.putSearchRule.mockResolvedValueOnce({
      ...FIXTURE_RULES_1A[0]!,
      keywords: ["banana", "กล้วย", "fresh"],
    });
    renderPage();
    await screen.findByText("Banana Store");
    await user.click(screen.getByRole("button", { name: "Edit Banana Store" }));
    const panel = await screen.findByRole("dialog", { name: "Banana Store" });
    await user.click(within(panel).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Saved")).toBeTruthy();
  });

  it("1D No rules yet", async () => {
    api.getSearchRules.mockResolvedValueOnce([]);
    renderPage();
    expect(await screen.findByText("No rules yet")).toBeTruthy();
    expect(screen.getByText(/Add a rule to choose which brands/)).toBeTruthy();
  });

  it("1E Loading", () => {
    api.getSearchRules.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByText("Loading search rules")).toBeTruthy();
  });

  it("1F Could not load", async () => {
    api.getSearchRules.mockRejectedValueOnce({
      response: { status: 500, data: { message: "search rules unavailable" } },
    });
    renderPage();
    expect(await screen.findByText(/Could not load search rules/)).toBeTruthy();
    expect(screen.getByText(/search rules unavailable/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("SearchRulesPage: permissions", () => {
  it("viewer analyst@gogocash.co sees no edit controls", async () => {
    perms.manage = false;
    perms.role = "viewer";
    renderPage();
    expect(await screen.findByText("Banana Store")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a rule" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
  });

  it("a server refusal shows its words", async () => {
    const user = userEvent.setup();
    api.putSearchRule.mockRejectedValueOnce({
      response: {
        status: 403,
        data: { message: "You cannot edit search rules in this market." },
      },
    });
    renderPage();
    await screen.findByText("Banana Store");
    await user.click(screen.getByRole("button", { name: "Edit Banana Store" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(
      await screen.findByText("You cannot edit search rules in this market."),
    ).toBeTruthy();
  });

  it("a failed refetch after a successful load shows the error and keeps the rules", async () => {
    const client = makeTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <SearchRulesPage />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Banana Store")).toBeTruthy();

    api.getSearchRules.mockRejectedValue(
      httpFailure(500, "Internal server error"),
    );
    await act(async () => {
      await client.refetchQueries({ queryKey: SEARCH_RULES_QUERY_KEY });
    });

    expect(screen.getAllByText("Banana Store").length).toBeGreaterThan(0);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(client.getQueryState(SEARCH_RULES_QUERY_KEY)?.status).toBe("error");
  });

  it("a save followed by a failed refetch does not present the stale rules as saved", async () => {
    const user = userEvent.setup();
    let reads = 0;
    api.getSearchRules.mockImplementation(() => {
      reads += 1;
      if (reads === 1) return Promise.resolve([...FIXTURE_RULES_1A]);
      return Promise.reject(httpFailure(500, "Internal server error"));
    });
    renderPage();
    await screen.findByText("Banana Store");
    await user.click(screen.getByRole("button", { name: "Edit Banana Store" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(api.putSearchRule).toHaveBeenCalledTimes(1);
    });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(screen.queryByText("Saved")).toBeNull();
    expect(screen.getAllByText("Banana Store").length).toBeGreaterThan(0);

    const dialog = screen.queryByRole("dialog", { name: "Banana Store" });
    if (dialog) {
      const saveAgain = within(dialog).queryByRole("button", { name: "Save" });
      if (saveAgain && !saveAgain.hasAttribute("disabled")) {
        await user.click(saveAgain);
      }
    } else {
      const edit = screen.queryByRole("button", { name: "Edit Banana Store" });
      if (edit) {
        await user.click(edit);
        const saveAgain = screen.queryByRole("button", { name: "Save" });
        if (saveAgain && !saveAgain.hasAttribute("disabled")) {
          await user.click(saveAgain);
        }
      }
    }
    expect(api.putSearchRule).toHaveBeenCalledTimes(1);
  });

  it("Escape closes the edit panel", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Banana Store");
    await user.click(screen.getByRole("button", { name: "Edit Banana Store" }));
    expect(
      await screen.findByRole("dialog", { name: "Banana Store" }),
    ).toBeTruthy();
    await act(async () => {
      await user.keyboard("{Escape}");
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Banana Store" })).toBeNull();
    });
  });
});
