// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import EditQuestRoute from "@/app/(admin)/(others-pages)/quest/[questId]/edit/page";

// The route reaches the redesigned page through its lazy wrapper (#7485).
vi.mock("@/redesign/edit-quest/EditQuestLazy", () => ({
  default: function MockEditQuestPage({ questId }: { questId: string }) {
    return <div data-testid="edit-quest-redesign">{questId}</div>;
  },
}));

vi.mock("@/app/(admin)/(others-pages)/quest/QuestPageClient", () => ({
  default: function MockClassic() {
    return <div data-testid="edit-quest-classic">Classic edit quest</div>;
  },
}));

vi.mock("@/components/common/PageBreadCrumb", () => ({
  default: function Breadcrumb() {
    return <div>breadcrumb</div>;
  },
}));

vi.mock("@/components/quest/QuestSubNav", () => ({
  default: function SubNav() {
    return <div>subnav</div>;
  },
}));

vi.mock("@/lib/nextAppPageProps", () => ({
  awaitPageDynamicProps: async () => undefined,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("/quest/<id>/edit: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=edit-quest > the redesigned page, for that quest", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,edit-quest");
    const ui = await EditQuestRoute({
      params: Promise.resolve({ questId: "q42" }),
      searchParams: Promise.resolve({}),
    });
    render(ui);
    expect(screen.getByTestId("edit-quest-redesign").textContent).toBe("q42");
    expect(screen.queryByTestId("edit-quest-classic")).toBeNull();
  });

  it("given the piece off > the classic page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,create-quest");
    const ui = await EditQuestRoute({
      params: Promise.resolve({ questId: "q42" }),
      searchParams: Promise.resolve({}),
    });
    render(ui);
    expect(screen.getByTestId("edit-quest-classic")).toBeTruthy();
    expect(screen.queryByTestId("edit-quest-redesign")).toBeNull();
  });

  it('given "all" > still the classic page, which keeps revisions and backup brands (#7489 review)', async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const ui = await EditQuestRoute({
      params: Promise.resolve({ questId: "q42" }),
      searchParams: Promise.resolve({}),
    });
    render(ui);
    expect(screen.getByTestId("edit-quest-classic")).toBeTruthy();
    expect(screen.queryByTestId("edit-quest-redesign")).toBeNull();
  });

  it('given "none" with it > the classic page', async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "edit-quest,none");
    const ui = await EditQuestRoute({
      params: Promise.resolve({ questId: "q42" }),
      searchParams: Promise.resolve({}),
    });
    render(ui);
    expect(screen.getByTestId("edit-quest-classic")).toBeTruthy();
  });
});
