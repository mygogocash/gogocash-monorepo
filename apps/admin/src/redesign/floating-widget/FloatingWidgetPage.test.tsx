// @vitest-environment happy-dom
/**
 * Floating widget redesign (#4245): one render test per drawn state 1A–1E,
 * plus the viewer permission gate.
 */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  fetchAdminFloatingWidgets: vi.fn(),
  saveAdminFloatingWidgets: vi.fn(),
  uploadFloatingWidgetMedia: vi.fn(),
}));

const feature = vi.hoisted(() => ({
  data: [
    {
      key: "floating_widget",
      label: "Floating bubble on the app home",
      enabled: true,
      whenOff: "Members see no bubble.",
    },
  ] as Array<{
    key: string;
    label: string;
    enabled: boolean;
    whenOff: string;
  }>,
}));

const perms = vi.hoisted(() => ({
  role: "admin" as string,
  canMutateGlobal: true,
  denied: new Set<string>(),
}));

vi.mock("@/lib/floatingWidgetApi", () => ({
  fetchAdminFloatingWidgets: api.fetchAdminFloatingWidgets,
  saveAdminFloatingWidgets: api.saveAdminFloatingWidgets,
  uploadFloatingWidgetMedia: api.uploadFloatingWidgetMedia,
}));

vi.mock("@/lib/api/featureStatusApi", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/api/featureStatusApi")
  >("@/lib/api/featureStatusApi");
  return {
    ...actual,
    useFeatureStatus: () => ({
      data: feature.data,
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    }),
  };
});

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: {
      user: {
        email:
          perms.role === "viewer" ? "analyst@gogocash.co" : "admin@gogocash.co",
        role: perms.role,
        apiRole: perms.role === "viewer" ? "viewer" : "approver",
      },
    },
  }),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) => !perms.denied.has(permission),
    canMutateGlobal: perms.canMutateGlobal,
    apiRole: perms.role === "viewer" ? "viewer" : "approver",
    role: perms.role,
    countrySet: "all",
  }),
}));

vi.mock("@/hooks/useLiveMarketFilterOptions", () => ({
  useLiveMarketFilterOptions: () => ({
    countries: [],
    options: [
      { value: "TH", label: "Thailand" },
      { value: "VN", label: "Vietnam" },
    ],
    loading: false,
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams("market=TH"),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import FloatingWidgetPage from "./FloatingWidgetPage";
import { FIXTURE_ADMIN_SET } from "./widgetFixtures";

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <FloatingWidgetPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.role = "admin";
  perms.canMutateGlobal = true;
  perms.denied.clear();
  feature.data = [
    {
      key: "floating_widget",
      label: "Floating bubble on the app home",
      enabled: true,
      whenOff: "Members see no bubble.",
    },
  ];
  api.fetchAdminFloatingWidgets.mockResolvedValue([...FIXTURE_ADMIN_SET]);
  api.saveAdminFloatingWidgets.mockResolvedValue([...FIXTURE_ADMIN_SET]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("FloatingWidgetPage: drawn states", () => {
  it("1A Floating widget", async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Songkran gift")).toBeTruthy();
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "Floating widget" }),
    ).toBeTruthy();
    expect(screen.getByText("Invite friends")).toBeTruthy();
    expect(screen.getByText("Showing")).toBeTruthy();
    expect(screen.getByText("Switched off")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a bubble" })).toBeTruthy();
    expect(
      screen.getByLabelText(/Home screen preview, Thailand/i),
    ).toBeTruthy();
  });

  it("1B A bubble on edit mode", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Edit Songkran gift" }),
      ).toBeTruthy();
    });
    await user.click(
      screen.getByRole("button", { name: "Edit Songkran gift" }),
    );
    const panel = screen.getByRole("dialog", { name: "Songkran gift" });
    expect(panel.className).toContain("w-[440px]");
    expect(within(panel).getByLabelText("Name")).toHaveValue("Songkran gift");
    expect(within(panel).getByRole("switch", { name: "On" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(within(panel).getByRole("button", { name: "Remove" })).toBeTruthy();
  });

  it("1C Remove a bubble", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Edit Songkran gift" }),
      ).toBeTruthy();
    });
    await user.click(
      screen.getByRole("button", { name: "Edit Songkran gift" }),
    );
    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(
      screen.getByRole("heading", { name: "Remove Songkran gift?" }),
    ).toBeTruthy();
    await user.click(
      screen.getByRole("button", { name: "Remove Songkran gift" }),
    );
    await waitFor(() => {
      expect(screen.queryByText("Songkran gift")).toBeNull();
    });
    expect(screen.getByLabelText("Unsaved changes")).toBeTruthy();
  });

  it("1D Unsaved changes", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Edit Invite friends" }),
      ).toBeTruthy();
    });
    await user.click(
      screen.getByRole("button", { name: "Edit Invite friends" }),
    );
    const name = screen.getByLabelText("Name");
    await user.clear(name);
    await user.type(name, "Invite pals");
    expect(screen.getByLabelText("Unsaved changes")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Save bubbles for Thailand" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Discard" })).toBeTruthy();
  });

  it("1E Switched off for the whole app", async () => {
    feature.data = [
      {
        key: "floating_widget",
        label: "Floating bubble on the app home",
        enabled: false,
        whenOff: "Members see no bubble.",
      },
    ];
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Songkran gift")).toBeTruthy();
    });
    expect(
      screen.getByText("Switched off: Floating bubble on the app home"),
    ).toBeTruthy();
  });
});

describe("FloatingWidgetPage: permissions and switch edges", () => {
  it("viewer analyst@gogocash.co sees no edit or decision control", async () => {
    perms.role = "viewer";
    perms.denied.add("banner:manage");
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Songkran gift")).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: "Add a bubble" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Edit Songkran gift" }),
    ).toBeNull();
  });

  it("a server refusal shows its words", async () => {
    const user = userEvent.setup();
    api.saveAdminFloatingWidgets.mockRejectedValue({
      response: { data: { message: "This market is read only." } },
    });
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Edit Songkran gift" }),
      ).toBeTruthy();
    });
    await user.click(
      screen.getByRole("button", { name: "Edit Songkran gift" }),
    );
    await user.type(screen.getByLabelText("Name"), "!");
    await user.click(
      screen.getByRole("button", { name: "Save bubbles for Thailand" }),
    );
    await waitFor(() => {
      expect(screen.getByText("This market is read only.")).toBeTruthy();
    });
  });

  it("at three bubbles Add a bubble is off with its reason", async () => {
    api.fetchAdminFloatingWidgets.mockResolvedValue([
      ...FIXTURE_ADMIN_SET,
      {
        ...FIXTURE_ADMIN_SET[0],
        widgetId: "fw3",
        label: "Third bubble",
        priority: 25,
      },
    ]);
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Third bubble")).toBeTruthy();
    });
    expect(screen.getByRole("button", { name: "Add a bubble" })).toBeDisabled();
    expect(screen.getByText(/The set is full \(3\)/i)).toBeTruthy();
  });

  it("Esc closes the edit panel", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Edit Songkran gift" }),
      ).toBeTruthy();
    });
    await user.click(
      screen.getByRole("button", { name: "Edit Songkran gift" }),
    );
    expect(screen.getByRole("dialog", { name: "Songkran gift" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Songkran gift" }),
      ).toBeNull();
    });
  });
});
