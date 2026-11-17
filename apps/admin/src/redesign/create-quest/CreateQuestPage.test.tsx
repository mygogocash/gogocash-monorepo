// @vitest-environment happy-dom
/**
 * Create quest redesign (#4249): one render test per drawn state 1A–1E,
 * plus viewer permission and refused launch.
 */
import React from "react";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { questListQueryKey } from "@/lib/query/questQueries";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

const api = vi.hoisted(() => ({
  fetchQuestManagementCapabilities: vi.fn(),
  launchCreateQuest: vi.fn(),
}));

const nav = vi.hoisted(() => ({
  push: vi.fn(),
  ready: false,
  building: false,
}));

const perms = vi.hoisted(() => ({
  role: "super_admin" as string,
  canMutateGlobal: true,
  denied: new Set<string>(),
}));

vi.mock("./createQuestApi", () => ({
  fetchQuestManagementCapabilities: api.fetchQuestManagementCapabilities,
}));

vi.mock("./createQuestModel", async () => {
  const actual =
    await vi.importActual<typeof import("./createQuestModel")>(
      "./createQuestModel",
    );
  const fixtures = await vi.importActual<
    typeof import("./createQuestFixtures")
  >("./createQuestFixtures");
  return {
    ...actual,
    emptyCreateQuestDraft: (
      ...args: Parameters<typeof actual.emptyCreateQuestDraft>
    ) => {
      if (!nav.ready || nav.building)
        return actual.emptyCreateQuestDraft(...args);
      nav.building = true;
      try {
        return fixtures.fixtureDraftReadyToLaunch();
      } finally {
        nav.building = false;
      }
    },
  };
});

vi.mock("./createQuestLaunch", async () => {
  const actual = await vi.importActual<typeof import("./createQuestLaunch")>(
    "./createQuestLaunch",
  );
  return {
    ...actual,
    launchCreateQuest: api.launchCreateQuest,
  };
});

const apiRoleOf = vi.hoisted(
  () => (role: string) =>
    ({ viewer: "viewer", admin: "approver", super_admin: "superadmin" })[
      role
    ] ?? "viewer",
);

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: nav.push }),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: {
      user: {
        email:
          perms.role === "viewer" ? "analyst@gogocash.co" : "admin@gogocash.co",
        role: perms.role,
        apiRole: apiRoleOf(perms.role),
      },
    },
  }),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) => !perms.denied.has(permission),
    canMutateGlobal: perms.canMutateGlobal,
    apiRole: apiRoleOf(perms.role),
    role: perms.role,
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import CreateQuestPage, { CreateQuestLaunchStep } from "./CreateQuestPage";
import {
  FIXTURE_LAUNCH_REFUSED,
  fixtureDraftReadyToLaunch,
} from "./createQuestFixtures";

function renderPage(client = makeTestQueryClient()) {
  return render(
    <QueryClientProvider client={client}>
      <CreateQuestPage />
    </QueryClientProvider>,
  );
}

async function goToStep(
  user: ReturnType<typeof userEvent.setup>,
  label: string,
) {
  await user.click(screen.getByRole("button", { name: label }));
}

beforeEach(() => {
  nav.ready = false;
  perms.role = "super_admin";
  perms.canMutateGlobal = true;
  perms.denied.clear();
  api.fetchQuestManagementCapabilities.mockResolvedValue({
    direct_create_enabled: true,
  });
  api.launchCreateQuest.mockResolvedValue({ questId: "q-new" });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("CreateQuestPage: drawn states", () => {
  it("1A Create quest, step 1 about the quest", async () => {
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("heading", { level: 1, name: "Create quest" }),
      ).toBeTruthy();
    });
    expect(screen.getByText("About the quest")).toBeTruthy();
    expect(screen.getByText("GoGoQuest monthly")).toBeTruthy();
    expect(screen.getByText("Sponsor quest")).toBeTruthy();
    expect(screen.getByLabelText("Name")).toBeTruthy();
    expect(screen.getByLabelText("Starts")).toBeTruthy();
    expect(screen.getByLabelText("Ends")).toBeTruthy();
    expect(screen.getByLabelText("Audience")).toBeTruthy();
    expect(
      screen.getByText(/Main and Left in Thai and English are required/i),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Next: tasks" })).toBeTruthy();
  });

  it("1B Step 2 tasks", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Next: tasks" })).toBeTruthy();
    });
    await goToStep(user, "Next: tasks");
    expect(screen.getByText(/At least 5 brands to launch/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a brand" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Next: prizes" })).toBeTruthy();
  });

  it("1C Step 3 prizes", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Next: tasks" })).toBeTruthy();
    });
    await goToStep(user, "Next: tasks");
    await goToStep(user, "Next: prizes");
    expect(screen.getByText(/Prize pool/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a rank" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Next: check and launch" }),
    ).toBeTruthy();
  });

  it("1D Step 4 check and launch", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Next: tasks" })).toBeTruthy();
    });
    await goToStep(user, "Next: tasks");
    await goToStep(user, "Next: prizes");
    await goToStep(user, "Next: check and launch");
    expect(screen.getAllByText("About the quest").length).toBeGreaterThan(0);
    expect(
      screen.getAllByRole("button", { name: "Edit" }).length,
    ).toBeGreaterThan(0);
    expect(screen.getByText(/At the start, who can join/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Launch quest" })).toBeTruthy();
  });

  it("1E Cannot launch: pictures missing", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Next: tasks" })).toBeTruthy();
    });
    await goToStep(user, "Next: tasks");
    await goToStep(user, "Next: prizes");
    await goToStep(user, "Next: check and launch");
    expect(screen.getByText("Cannot launch: pictures missing")).toBeTruthy();
    expect(screen.getByText(/Main · Thai/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Launch quest" })).toBeDisabled();
  });
});

describe("CreateQuestPage: permissions", () => {
  it("viewer analyst@gogocash.co sees no launch control", async () => {
    perms.role = "viewer";
    perms.denied.add("quest:manage");
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("heading", { level: 1, name: "Create quest" }),
      ).toBeTruthy();
    });
    expect(
      screen.getByText(/Only a Super Admin can launch a quest/i),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Launch quest" })).toBeNull();
  });

  it("CreateQuestPage > given an HQ Admin with quest:manage > then the steps are read only and there is no Launch, because only a Super Admin can save a quest (#6549)", async () => {
    perms.role = "admin";
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("heading", { level: 1, name: "Create quest" }),
      ).toBeTruthy();
    });
    expect(
      screen.getByText(/Only a Super Admin can launch a quest/i),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Launch quest" })).toBeNull();
    expect(api.fetchQuestManagementCapabilities).not.toHaveBeenCalled();
  });

  it("a refused Launch shows its words and keeps the form", () => {
    render(
      <CreateQuestLaunchStep
        draft={fixtureDraftReadyToLaunch()}
        readOnly={false}
        busy={false}
        error={FIXTURE_LAUNCH_REFUSED}
        onEdit={() => {}}
        onLaunch={() => {}}
      />,
    );
    expect(screen.getByText(FIXTURE_LAUNCH_REFUSED)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Launch quest" })).toBeTruthy();
    expect(
      screen.getAllByText(/GoGoQuest monthly|GGQ November/i).length,
    ).toBeGreaterThan(0);
  });

  it("direct creation off shows the classic words", async () => {
    api.fetchQuestManagementCapabilities.mockResolvedValue({
      direct_create_enabled: false,
    });
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByText(/Direct Quest creation is disabled/i),
      ).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: "Launch quest" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Back to quest list" }),
    ).toBeTruthy();
  });
});

describe("CreateQuestPage: after Launch (#5128)", () => {
  it("opens the new quest's edit page, a route the app has", async () => {
    nav.ready = true;
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Next: tasks" })).toBeTruthy();
    });
    await goToStep(user, "Next: tasks");
    await goToStep(user, "Next: prizes");
    await goToStep(user, "Next: check and launch");
    await user.click(screen.getByRole("button", { name: "Launch quest" }));
    await waitFor(() => expect(nav.push).toHaveBeenCalledTimes(1));
    expect(nav.push).toHaveBeenCalledWith("/quest/q-new/edit");
  });

  it("the edit page finds the new quest even when the quest list was cached before Launch", async () => {
    nav.ready = true;
    const stale = [{ _id: "q-old" }];
    const fresh = [{ _id: "q-new" }, { _id: "q-old" }];
    const client = makeTestQueryClient();
    client.setQueryData(questListQueryKey, stale);
    const fetchList = vi.fn().mockResolvedValue(fresh);

    // What the classic editor does on mount: read the list by the same key.
    function EditorProbe() {
      const q = useQuery<{ _id: string }[]>({
        queryKey: questListQueryKey,
        queryFn: fetchList,
      });
      const found = q.data?.some((quest) => quest._id === "q-new");
      return <p>{found ? "found q-new" : "Quest not found"}</p>;
    }
    nav.push.mockImplementation(() => {
      render(
        <QueryClientProvider client={client}>
          <EditorProbe />
        </QueryClientProvider>,
      );
    });

    const user = userEvent.setup();
    renderPage(client);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Next: tasks" })).toBeTruthy();
    });
    await goToStep(user, "Next: tasks");
    await goToStep(user, "Next: prizes");
    await goToStep(user, "Next: check and launch");
    await user.click(screen.getByRole("button", { name: "Launch quest" }));
    await waitFor(() => expect(screen.getByText("found q-new")).toBeTruthy());
    expect(fetchList).toHaveBeenCalled();
  });
});
